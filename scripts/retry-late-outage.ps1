param([switch]$RequestTestnetFunds)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$cast = Join-Path $env:USERPROFILE '.foundry/bin/cast.exe'
$lasna = 'https://lasna-rpc.rnk.dev/'
$base = 'https://base-sepolia-rpc.publicnode.com'
$operator = '0xa66df320C12a84410E05e23c1c519c3A1C000d7e'
$system = '0x8888888888888888888888888888888888888888'
$faucet = '0x2afaFD298b23b62760711756088F75B7409f5967'
$state = Get-Content -Raw 'broadcast/shared-testnet-outage-late-v2.json' | ConvertFrom-Json
$attempt = Get-Content -Raw 'evidence/shared-outage-late-v2-interrupted.json' | ConvertFrom-Json
if (!$state.link -or $state.scheduler -ne $attempt.scheduler -or $state.hub -ne $attempt.hub -or
    !$attempt.payerCleanup -or (Test-Path 'evidence/shared-outage-late-v2.json')) {
    throw 'Expected an isolated deployment with a closed first attempt and no existing retry.'
}

function Read-LasnaBalance {
    $value = & $cast balance $operator --rpc-url $lasna
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the operator balance.' }
    return [bigint]$value
}

Remove-Item Env:ETH_PASSWORD -ErrorAction SilentlyContinue
$reserve = & $cast call $system 'reserves(address)(uint256)' $state.scheduler --rpc-url $lasna
if ($LASTEXITCODE -ne 0) { throw 'Could not read the scheduler reserve.' }
if ([bigint]($reserve -split ' ')[0] -lt 1200000000000000000) {
    $required = 1270000000000000000
    if ((Read-LasnaBalance) -lt $required -and $RequestTestnetFunds) {
        Write-Host 'Sign the request for 1 lREACT with 0.01 Base Sepolia ETH.'
        & $cast send $faucet 'request(address)' $operator --value 0.01ether --legacy --account catchup --from $operator --rpc-url $base
        if ($LASTEXITCODE -ne 0) { throw 'Faucet transaction failed.' }
        $deadline = [DateTime]::UtcNow.AddMinutes(4)
        while ((Read-LasnaBalance) -lt $required -and [DateTime]::UtcNow -lt $deadline) {
            Start-Sleep -Seconds 5
        }
    }
    if ((Read-LasnaBalance) -lt $required) { throw 'Wait for the faucet delivery or fund the operator before retrying.' }
    Write-Host 'Sign the deposit of 1.25 lREACT into the isolated Lasna scheduler.'
    & $cast send $system 'depositTo(address)' $state.scheduler --value 1.25ether --legacy --account catchup --from $operator --rpc-url $lasna
    if ($LASTEXITCODE -ne 0) { throw 'Scheduler deposit failed.' }
}

node web/run-testnet-outage.mjs after-expiry
if ($LASTEXITCODE -ne 0) { throw 'The testnet trial did not pass. Check the retry evidence before rerunning.' }
python scripts/verify-shared-outage.py after-expiry
if ($LASTEXITCODE -ne 0) { throw 'The trial finished, but independent RPC verification failed.' }
