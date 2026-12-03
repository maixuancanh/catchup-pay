param([ValidatePattern('^[0-9]+(\.[0-9]{1,18})?$')][string]$Deposit = '2')

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$cast = Join-Path $env:USERPROFILE '.foundry/bin/cast.exe'
$rpc = 'https://lasna-rpc.rnk.dev/'
$system = '0x8888888888888888888888888888888888888888'
$journal = Get-Content -Raw 'broadcast/shared-testnet-recovery-v2.json' | ConvertFrom-Json
if ($journal.scheduler -ne '0xba3a4a2b6373be480c6393aa6b86476404f2379c' -or
    $journal.hub -ne '0xf325bc70017b8de4a0f5f109a7aeea498cac35c7') {
    throw 'Unexpected shared deployment.'
}
Remove-Item Env:ETH_PASSWORD -ErrorAction SilentlyContinue
if ((& $cast chain-id --rpc-url $rpc) -ne '5318007') { throw 'Unexpected Lasna chain ID.' }
$operatorBalance = & $cast balance $journal.operator --rpc-url $rpc
if ($LASTEXITCODE) { throw 'Could not read the operator balance.' }
$depositWei = & $cast to-wei $Deposit ether
if ($LASTEXITCODE) { throw 'Invalid deposit amount.' }
if ([bigint]$operatorBalance -le [bigint]$depositWei) {
    $available = & $cast from-wei $operatorBalance ether
    throw "The catchup wallet has $available lREACT on Lasna. Fund it with enough for the $Deposit lREACT deposit plus gas."
}
$estimate = & $cast estimate $system 'depositTo(address)' $journal.scheduler --value $depositWei --from $journal.operator --rpc-url $rpc
if ($LASTEXITCODE) { throw 'Lasna could not estimate the deposit. Check the operator balance.' }
Write-Host "Sign the Lasna deposit of $Deposit lREACT. The system will settle the scheduler debt first."
$receipt = & $cast send $system 'depositTo(address)' $journal.scheduler --value $depositWei --legacy --account catchup --from $journal.operator --rpc-url $rpc --json
if ($LASTEXITCODE) { throw 'Lasna deposit failed.' }
$tx = $receipt | ConvertFrom-Json
if ($tx.status -notin 1, '0x1') { throw 'Lasna deposit reverted.' }
$tx.transactionHash
$env:CATCHUP_LIVE_REFILL = $tx.transactionHash
node web/verify-live-restored.mjs
if ($LASTEXITCODE) { throw 'The new schedule did not pass verification. Inspect the recorded transactions.' }
