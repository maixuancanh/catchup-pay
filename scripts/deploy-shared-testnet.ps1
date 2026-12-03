param(
    [string]$Account = 'catchup',
    [ValidatePattern('^[a-z0-9][a-z0-9-]*$')][string]$Release = 'recovery-v2',
    [switch]$PreflightOnly,
    [switch]$FundFromBase,
    [switch]$ActivateWeb,
    [switch]$OutageTrial
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$cast = Join-Path $env:USERPROFILE '.foundry/bin/cast.exe'
$forge = Join-Path $env:USERPROFILE '.foundry/bin/forge.exe'
$lasna = 'https://lasna-rpc.rnk.dev/'
$base = 'https://base-sepolia-rpc.publicnode.com'
$operator = '0xa66df320C12a84410E05e23c1c519c3A1C000d7e'
$system = '0x8888888888888888888888888888888888888888'
$proxy = '0x476F44b11F5C942c58f4c8E3d0300E5710743585'
$faucet = '0x2afaFD298b23b62760711756088F75B7409f5967'
$journal = Join-Path $project "broadcast/shared-testnet-$Release.json"
if ($OutageTrial -and ($Release -notin 'outage-v2', 'outage-late-v2' -or $FundFromBase -or $ActivateWeb)) {
    throw 'Use an isolated outage release with -OutageTrial.'
}
if ($Release -in 'outage-v2', 'outage-late-v2' -and !$OutageTrial) { throw 'Outage releases require -OutageTrial.' }
$requiredLasna = if ($OutageTrial -and $Release -eq 'outage-v2') { 900000000000000000 } else { 2000000000000000000 }
$reactiveDeposit = if ($OutageTrial -and $Release -eq 'outage-v2') { '0.75ether' } else { '1.5ether' }

function Invoke-Cast([string[]]$Arguments) {
    $output = & $cast @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Foundry failed at $($Arguments[0])." }
    return $output -join [Environment]::NewLine
}

function Send-Step([string]$Rpc, [string[]]$Arguments) {
    Write-Host "Sign the next shared deployment transaction at the Foundry prompt."
    $receipt = Invoke-Cast (@('send', '--account', $Account, '--from', $operator, '--rpc-url', $Rpc, '--legacy', '--json') + $Arguments) | ConvertFrom-Json
    if ($receipt.status -notin 1, '0x1') { throw 'The deployment step reverted.' }
    return $receipt
}

function Creation([string]$Name, [string]$Constructor, [string[]]$Values) {
    $artifact = Get-Content -Raw -LiteralPath (Join-Path $project "out/$Name.sol/$Name.json") | ConvertFrom-Json
    $encoded = Invoke-Cast (@('abi-encode', $Constructor) + $Values)
    return $artifact.bytecode.object + $encoded.Substring(2)
}

$schedulerBytecode = Creation 'CatchUpSharedReactive' 'constructor(address)' @($operator)
$hubTemplate = Creation 'CatchUpHub' 'constructor(address,address)' @($proxy, $operator)
$schedulerHash = Invoke-Cast @('keccak', $schedulerBytecode)
# The hub's creation calldata exceeds the Windows native command-line limit.
$hubHash = [Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData([Convert]::FromHexString($hubTemplate.Substring(2))))
if ((Invoke-Cast @('chain-id', '--rpc-url', $lasna)) -ne '5318007' -or
    (Invoke-Cast @('chain-id', '--rpc-url', $base)) -ne '84532') { throw 'Unexpected chain IDs.' }
$lasnaBalance = [bigint](Invoke-Cast @('balance', $operator, '--rpc-url', $lasna))
$baseBalance = [bigint](Invoke-Cast @('balance', $operator, '--rpc-url', $base))
Write-Host "Operator $operator. Lasna balance $lasnaBalance wei. Base Sepolia balance $baseBalance wei."
if ($PreflightOnly) {
    Invoke-Cast @('estimate', '--from', $operator, '--rpc-url', $lasna, '--create', $schedulerBytecode)
    return
}

Remove-Item Env:ETH_PASSWORD -ErrorAction SilentlyContinue
$state = if (Test-Path -LiteralPath $journal) {
    Get-Content -Raw -LiteralPath $journal | ConvertFrom-Json -AsHashtable
} else {
    [ordered]@{ operator = $operator; release = $Release; schedulerCreationHash = $schedulerHash; hubTemplateHash = $hubHash }
}
if ($state.operator -ne $operator) { throw 'The journal is for a different operator.' }
if ($state.schedulerCreationHash -ne $schedulerHash -or $state.hubTemplateHash -ne $hubHash) {
    throw 'Compiled bytecode differs from this release journal. Choose a new release name.'
}
New-Item -ItemType Directory -Path (Split-Path -Parent $journal) -Force | Out-Null
function Save-Journal {
    $temporary = "$journal.tmp"
    $state | ConvertTo-Json | Set-Content -LiteralPath $temporary -Encoding utf8
    Move-Item -LiteralPath $temporary -Destination $journal -Force
}
if ($FundFromBase -and !$state.scheduler -and $lasnaBalance -lt 2000000000000000000) {
    if (!$state.faucetTx) {
        if ($baseBalance -lt 31000000000000000) { throw 'Keep at least 0.011 ETH for Base Sepolia deployment after the 0.02 ETH faucet request.' }
        Write-Host 'Requesting 2 lREACT from the Reactive faucet for 0.02 Base Sepolia ETH.'
        $state.faucetTx = (Send-Step $base @('--value', '0.02ether', $faucet, 'request(address)', $operator)).transactionHash
        Save-Journal
    }
    Write-Host "Waiting for lREACT on Lasna. Faucet transaction: $($state.faucetTx)"
    $deadline = [DateTimeOffset]::UtcNow.AddMinutes(4)
    while ($lasnaBalance -lt 2000000000000000000 -and [DateTimeOffset]::UtcNow -lt $deadline) {
        Start-Sleep -Seconds 5
        $lasnaBalance = [bigint](Invoke-Cast @('balance', $operator, '--rpc-url', $lasna))
    }
    if ($lasnaBalance -lt 2000000000000000000) { throw 'Faucet delivery is pending. Rerun the same command to check the existing request.' }
    $baseBalance = [bigint](Invoke-Cast @('balance', $operator, '--rpc-url', $base))
}
if (!$state.scheduler -and ($lasnaBalance -lt $requiredLasna -or $baseBalance -lt 10000000000000000)) {
    throw "Start with at least $requiredLasna Lasna wei and 0.01 Base Sepolia ETH in the operator wallet."
}
if (!$state.scheduler) {
    $tx = Send-Step $lasna @('--create', $schedulerBytecode)
    $state.scheduler = $tx.contractAddress
    $state.schedulerDeploy = $tx.transactionHash
    Save-Journal
}
if (!$state.hub) {
    Write-Host 'Sign the Base Sepolia hub deployment at the Foundry prompt.'
    $output = & $forge create --root $project 'src/CatchUpHub.sol:CatchUpHub' --broadcast --json --legacy --account $Account --from $operator --rpc-url $base --constructor-args $proxy $state.scheduler
    if ($LASTEXITCODE -ne 0) { throw 'Foundry could not deploy the hub.' }
    $deployment = ($output -join [Environment]::NewLine) | ConvertFrom-Json
    $tx = Invoke-Cast @('receipt', $deployment.transactionHash, '--rpc-url', $base, '--json') | ConvertFrom-Json
    if ($tx.status -notin 1, '0x1' -or $tx.contractAddress -ne $deployment.deployedTo) {
        throw 'Base Sepolia hub deployment did not return a matching successful receipt.'
    }
    $state.hub = $tx.contractAddress
    $state.hubDeploy = $tx.transactionHash
    Save-Journal
}
if (!$state.reactiveFunding) {
    $state.reactiveFunding = (Send-Step $lasna @('--value', $reactiveDeposit, $system, 'depositTo(address)', $state.scheduler)).transactionHash
    Save-Journal
}
if (!$OutageTrial -and !$state.callbackFunding) {
    $state.callbackFunding = (Send-Step $base @('--value', '0.003ether', $proxy, 'depositTo(address)', $state.hub)).transactionHash
    Save-Journal
}
if (!$state.link) {
    $state.link = (Send-Step $lasna @($state.scheduler, 'configureHub(address)', $state.hub)).transactionHash
    Save-Journal
}
$linked = Invoke-Cast @('call', $state.scheduler, 'hub()(address)', '--rpc-url', $lasna)
$sender = Invoke-Cast @('call', $state.hub, '_CALLBACK_SENDER()(address)', '--rpc-url', $base)
if ($linked -ne $state.hub -or $sender -ne $state.scheduler) { throw 'The contracts did not link both ways.' }
if ($ActivateWeb) {
    $envFile = Join-Path $project 'web/.env.local'
    $lines = if (Test-Path -LiteralPath $envFile) {
        Get-Content -LiteralPath $envFile | Where-Object { $_ -notmatch '^VITE_CATCHUP_SHARED_HUB=' }
    }
    @($lines | Where-Object { $null -ne $_ }) + "VITE_CATCHUP_SHARED_HUB=$($state.hub)" | Set-Content -LiteralPath $envFile -Encoding utf8
}
Write-Host "Shared hub: $($state.hub). Scheduler: $($state.scheduler). Journal: $journal."
