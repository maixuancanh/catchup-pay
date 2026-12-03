param([ValidatePattern('^[0-9]+(\.[0-9]{1,18})?$')][string]$Deposit = '2', [switch]$CheckOnly)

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
$gasLimit = [long][math]::Ceiling([double]$estimate * 1.25)
$gasPrice = & $cast gas-price --rpc-url $rpc
if ($LASTEXITCODE -or [bigint]$gasPrice -le 0) { throw 'Could not read the Lasna gas price.' }
if ([bigint]$operatorBalance -lt ([bigint]$depositWei + [bigint]$gasLimit * [bigint]$gasPrice)) {
    throw 'Insufficient lREACT for the deposit plus its gas limit.'
}
$nonce = & $cast nonce $journal.operator --rpc-url $rpc
if ($LASTEXITCODE) { throw 'Could not read the confirmed nonce.' }
$pending = & $cast nonce $journal.operator --block pending --rpc-url $rpc
if ($LASTEXITCODE -or $nonce -ne $pending) { throw 'Check the pending operator transaction before depositing.' }
Write-Host "Lasna deposit $Deposit lREACT | gas limit $gasLimit | gas price $gasPrice wei | nonce $nonce"
if ($CheckOnly) { return }
Write-Host 'Enter the catchup keystore password at the Foundry prompt.'
# Keep the hash even if waiting for a Lasna receipt fails.
$output = & $cast send $system 'depositTo(address)' $journal.scheduler --value $depositWei --gas-limit $gasLimit --gas-price $gasPrice --nonce $nonce --legacy --account catchup --from $journal.operator --rpc-url $rpc --async 2>&1
$sendExit = $LASTEXITCODE
if ($sendExit) { throw "Foundry send ($sendExit): $($output -join [Environment]::NewLine)" }
$hash = $output | ForEach-Object { "$_".Trim() } | Where-Object { $_ -match '^0x[0-9a-fA-F]{64}$' } | Select-Object -Last 1
if (!$hash) { throw "Check operator nonce $nonce before retrying. Foundry returned: $output" }
Write-Host "Submitted Lasna deposit $hash"
$receipt = & $cast receipt $hash --rpc-url $rpc --json
if ($LASTEXITCODE) { throw "Receipt lookup failed for $hash. Inspect this transaction before retrying." }
$tx = $receipt | ConvertFrom-Json
if ($tx.status -notin 1, '0x1') { throw "Lasna deposit reverted: $hash" }
$env:CATCHUP_LIVE_REFILL = $hash
node web/verify-live-restored.mjs
if ($LASTEXITCODE) { throw 'The new schedule did not pass verification. Inspect the recorded transactions.' }
