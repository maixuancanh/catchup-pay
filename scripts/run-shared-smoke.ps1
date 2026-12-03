param([string]$Account = 'catchup')

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$cast = Join-Path $env:USERPROFILE '.foundry/bin/cast.exe'
$base = 'https://base-sepolia-rpc.publicnode.com'
$lasna = 'https://lasna-rpc.rnk.dev/'
$journal = Get-Content -Raw (Join-Path $project 'broadcast/shared-testnet-recovery-v2.json') | ConvertFrom-Json
$proof = Join-Path $project 'evidence/shared-recovery-v2-smoke.json'

function Read-Cast([string[]]$Arguments) {
    $output = & $cast @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Foundry failed at $($Arguments[0])." }
    return $output -join [Environment]::NewLine
}

function Read-Call([string]$Signature, [string[]]$Arguments = @()) {
    Read-Cast (@('call', $journal.hub, $Signature, '--rpc-url', $base) + $Arguments)
}

function Send-Hub([string]$Signature, [string[]]$Arguments = @()) {
    Write-Host "Sign $Signature in Foundry."
    $raw = Read-Cast (@('send', $journal.hub, $Signature, '--rpc-url', $base, '--legacy',
        '--account', $Account, '--from', $journal.operator, '--json') + $Arguments)
    $tx = $raw | ConvertFrom-Json
    if ($tx.status -notin 1, '0x1') { throw "$Signature reverted." }
    return $tx
}

if (Test-Path -LiteralPath $proof) { throw "A smoke run is already recorded at $proof. Inspect it before repeating." }
$link = Read-Cast @('receipt', $journal.link, '--rpc-url', $lasna, '--json') | ConvertFrom-Json
$start = Read-Cast @('block', $link.blockNumber, '--rpc-url', $lasna, '--json') | ConvertFrom-Json
$head = Read-Cast @('block', 'latest', '--rpc-url', $lasna, '--json') | ConvertFrom-Json
if ([long]$head.timestamp - [long]$start.timestamp -lt 7200) {
    throw 'Wait until the two-hour idle measurement is complete before activating the first schedule.'
}
if ((Read-Call '_CALLBACK_SENDER()(address)') -ne $journal.scheduler) { throw 'Unexpected callback sender.' }
$payer = $journal.operator
$vault = Read-Call 'vaultOf(address)(address)' @($payer)
if ($vault -ne '0x0000000000000000000000000000000000000000') {
    throw "The operator already has a vault at $vault. Read its history before creating another proof."
}

Remove-Item Env:ETH_PASSWORD -ErrorAction SilentlyContinue
$claim = Send-Hub 'claimTestCredit()'
$vault = Read-Call 'vaultOf(address)(address)' @($payer)
$block = Read-Cast @('block', 'latest', '--rpc-url', $base, '--json') | ConvertFrom-Json
$due = [long]$block.timestamp + 150
$state = [ordered]@{
    release = $journal.release; hub = $journal.hub; scheduler = $journal.scheduler; payer = $payer
    vault = $vault; claim = $claim.transactionHash; start = $due; period = 240
    planId = 0; planVersion = 1; slot = 0; recipient = $payer; amountWei = '30000000000000000000'
}
$state | ConvertTo-Json | Set-Content -LiteralPath $proof -Encoding utf8
$setup = Send-Hub 'setPlan(uint8,address,uint128,uint64,uint64,uint64,uint64,uint128)' @(
    '0', $payer, $state.amountWei, "$due", '240', '60', '180', $state.amountWei
)
$state.setup = $setup.transactionHash
$state.setupBlock = $setup.blockNumber
$state | ConvertTo-Json | Set-Content -LiteralPath $proof -Encoding utf8
Write-Host "Schedule confirmed. Waiting for the automatic payout on Base Sepolia. First due at $([DateTimeOffset]::FromUnixTimeSeconds($due).ToLocalTime())."
$signature = 'SlotPaid(uint8,uint64,uint64,address,uint128,bool,uint128)'
$topic = Read-Cast @('keccak', $signature)
$word = '0x' + ('0' * 64)
$version = '0x' + ('0' * 63) + '1'
$deadline = [DateTimeOffset]::FromUnixTimeSeconds($due + 190)
do {
    $logs = Read-Cast @('logs', '--address', $vault, '--from-block', "$($setup.blockNumber)",
        '--to-block', 'latest', '--rpc-url', $base, '--json', $topic, $word, $version, $word) | ConvertFrom-Json
    if ($logs) {
        if (@($logs).Count -ne 1) { throw 'Multiple payout events for the same slot.' }
        $state.payout = @($logs)[0].transactionHash
        $state | ConvertTo-Json | Set-Content -LiteralPath $proof -Encoding utf8
        Write-Host "Payout recorded: $($state.payout)"
        $cancel = Send-Hub 'cancelPlan(uint8)' @('0')
        $state.cancel = $cancel.transactionHash
        $state | ConvertTo-Json | Set-Content -LiteralPath $proof -Encoding utf8
        return
    }
    Start-Sleep -Seconds 8
} while ([DateTimeOffset]::UtcNow -lt $deadline)
throw 'No payout found for the first slot. Inspect the retained transaction hashes before retrying.'
