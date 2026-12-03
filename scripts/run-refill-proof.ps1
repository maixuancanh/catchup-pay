param(
    [Parameter(Mandatory)][string]$Vault,
    [Parameter(Mandatory)][string]$Recipient,
    [string]$Account = 'catchup',
    [switch]$PreflightOnly
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$cast = Join-Path $env:USERPROFILE '.foundry/bin/cast.exe'
$base = 'https://base-sepolia-rpc.publicnode.com'
$lasna = 'https://lasna-rpc.rnk.dev'
if ($Vault -notmatch '^0x[0-9a-fA-F]{40}$' -or $Recipient -notmatch '^0x[0-9a-fA-F]{40}$' -or $Vault -eq $Recipient) {
    throw 'Use distinct Base Sepolia vault and recipient addresses.'
}
$recorded = Get-Content -Raw -LiteralPath (Join-Path $project 'evidence/deployment.json') | ConvertFrom-Json
if ($Vault -eq $recorded.vault) { throw 'Use a dedicated personal vault for the refill comparison.' }

function Run-Cast([string[]]$Parameters, [string]$Rpc = $base) {
    $result = & $cast @Parameters --rpc-url $Rpc
    if ($LASTEXITCODE -ne 0) { throw "Foundry failed during $($Parameters[0])." }
    return ($result -join [Environment]::NewLine)
}

function Send-Step([string]$Target, [string]$Signature, [string[]]$Values) {
    Write-Host "Sign $Signature for $Target at the Foundry prompt."
    $receipt = Run-Cast (@('send', $Target, $Signature) + $Values + @('--account', $Account, '--from', $owner, '--json')) | ConvertFrom-Json
    if ($receipt.status -notin '0x1', 1) { throw "Transaction reverted for $Signature." }
    return $receipt
}

function Number([string]$HexValue) { return [Convert]::ToInt64($HexValue.Substring(2), 16) }
function Head { return Run-Cast @('block', 'latest', '--json') | ConvertFrom-Json }
function Timestamp([string]$Block) {
    return Number (Run-Cast @('block', $Block, '--json') | ConvertFrom-Json).timestamp
}
function Wait-Until([long]$Target) {
    Write-Host "Waiting until Base Sepolia timestamp $Target."
    $giveUp = [DateTimeOffset]::UtcNow.AddMinutes(20)
    do {
        if ([DateTimeOffset]::UtcNow -gt $giveUp) { throw 'Timed out waiting for Base Sepolia.' }
        $block = Head
        if ((Number $block.timestamp) -ge $Target) { return $block }
        Start-Sleep -Seconds 4
    } while ($true)
}
function Balance([string]$Holder) {
    return (Run-Cast @('call', $token, 'balanceOf(address)(uint256)', $Holder)).Split(' ')[0]
}

$owner = Run-Cast @('call', $Vault, 'owner()(address)')
$token = Run-Cast @('call', $Vault, 'token()(address)')
$scheduler = Run-Cast @('call', $Vault, '_CALLBACK_SENDER()(address)')
$proxy = Run-Cast @('call', $Vault, '_SERVICE_PROVIDER()(address)')
$system = '0x8888888888888888888888888888888888888888'
if ((Run-Cast @('call', $scheduler, 'vault()(address)') $lasna) -ne $Vault -or
    (Run-Cast @('call', $scheduler, 'paused()(bool)') $lasna) -ne 'false') {
    throw 'The Lasna scheduler must be linked to this vault and running.'
}
$null = Run-Cast @('call', $scheduler, 'idleCron()(bool)') $lasna
foreach ($feeChain in @(
    @{ rpc = $lasna; ledger = $system; target = $scheduler },
    @{ rpc = $base; ledger = $proxy; target = $Vault }
)) {
    $reserve = (Run-Cast @('call', $feeChain.ledger, 'reserves(address)(uint256)', $feeChain.target) $feeChain.rpc).Split(' ')[0]
    $debt = (Run-Cast @('call', $feeChain.ledger, 'debt(address)(uint256)', $feeChain.target) $feeChain.rpc).Split(' ')[0]
    if ($reserve -eq '0' -or $debt -ne '0') { throw "Fund callback or monitoring fees first. RPC $($feeChain.rpc)." }
}
if ($Recipient -in @($owner, $token, '0x0000000000000000000000000000000000000000')) {
    throw 'Use a separate nonzero recipient address.'
}
$planType = 'getPlan(uint8)((uint64,address,uint128,uint64,uint64,uint64,uint64,uint128,bool,uint64,bool))'
foreach ($id in '0', '1') {
    $plan = Run-Cast @('call', $Vault, $planType, $id)
    if ($plan -notmatch ', false, [0-9]+, (true|false)\)$') { throw "Plan $id must be inactive before this run." }
}
if ((Run-Cast @('call', $token, 'decimals()(uint8)')) -ne '18') { throw 'Expected an 18-decimal test token.' }
$amount = '30000000000000000000'
if (([bigint](Balance $owner) + [bigint](Balance $Vault)) -lt 2 * [bigint]$amount) {
    throw 'Need at least 60 test tokens across the vault and owner.'
}
if ($PreflightOnly) { Write-Host 'Base Sepolia vault and token preflight passed.'; exit }

$folder = Join-Path $project 'broadcast'
New-Item -ItemType Directory -Path $folder -Force | Out-Null
$file = Join-Path $folder ('refill-' + $Vault.ToLowerInvariant() + '.json')
if (Test-Path -LiteralPath $file) { throw "A journal already exists at $file." }
$state = [ordered]@{ vault = $Vault; scheduler = $scheduler; token = $token; owner = $owner; recipient = $Recipient; cases = @() }
function Save-Journal { $state | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $file -Encoding utf8 }
Save-Journal
Remove-Item Env:ETH_PASSWORD -ErrorAction SilentlyContinue

foreach ($timing in 'inside', 'after') {
    $row = [ordered]@{ timing = $timing; grace = 45; window = 240; period = 600 }
    $state.cases += $row
    Save-Journal
    $vaultBalance = Balance $Vault
    if ($vaultBalance -ne '0') {
        $row.withdraw = (Send-Step $Vault 'withdraw(address,uint256)' @($owner, $vaultBalance)).transactionHash
        Save-Journal
    }
    $row.start = (Number (Head).timestamp) + 120
    $row.arm = (Send-Step $Vault 'setPlan(uint8,address,uint128,uint64,uint64,uint64,uint64,uint128)' @(
        '0', $Recipient, $amount, "$($row.start)", "$($row.period)", "$($row.grace)", "$($row.window)", $amount
    )).transactionHash
    Save-Journal
    $delay = if ($timing -eq 'inside') { 60 } else { 255 }
    $null = Wait-Until ($row.start + $delay)
    $before = Head
    $row.before = $before.number
    $refill = Send-Step $token 'transfer(address,uint256)' @($Vault, $amount)
    $row.refill = $refill.transactionHash
    $row.refillAt = Timestamp $refill.blockNumber
    Save-Journal
    $age = $row.refillAt - $row.start
    if (($timing -eq 'inside' -and ($age -lt $row.grace -or $age -ge $row.window)) -or
        ($timing -eq 'after' -and $age -le $row.window) -or $age -ge $row.period) {
        throw 'The funding receipt missed the test window. Keep the journal for inspection.'
    }
    $row.observedThrough = (Wait-Until ($row.start + $row.window + 60)).number
    Save-Journal
    $row.cancel = (Send-Step $Vault 'cancelPlan(uint8)' @('0')).transactionHash
    Save-Journal
}

python (Join-Path $PSScriptRoot 'verify-refill-proof.py') $file
if ($LASTEXITCODE -ne 0) { throw 'The chain evidence did not meet the comparison checks.' }
