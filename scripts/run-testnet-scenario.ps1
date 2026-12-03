$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$cast = Join-Path $env:USERPROFILE '.foundry/bin/cast.exe'
$keystore = Join-Path $env:USERPROFILE '.foundry/keystores/catchup'
$base = 'https://base-sepolia-rpc.publicnode.com'
$lasna = 'https://lasna-rpc.rnk.dev'
$deploy = Get-Content -Raw -LiteralPath broadcast/testnet-session.json | ConvertFrom-Json
if ($deploy.phase -ne 'deployed') { throw 'The vault and scheduler must be deployed first.' }
$file = 'broadcast/testnet-scenario.json'
if (Test-Path -LiteralPath $file) { throw 'An existing scenario journal requires inspection before another live run.' }
$state = [ordered]@{
    phase = 'awaiting-signature'
    vault = $deploy.vault
    token = $deploy.token
    family = '0xcA7c4A0400000000000000000000000000000001'.ToLowerInvariant()
    service = '0xcA7c4A0400000000000000000000000000000002'.ToLowerInvariant()
}
function Update-State([string]$phase) {
    $state.phase = $phase
    $state | ConvertTo-Json | Set-Content -LiteralPath $file -Encoding utf8
}
function Send-Step([string]$rpc,[string]$target,[string]$abi,[string[]]$values = @()) {
    Write-Host "Signing $abi. Enter the catchup password at the Foundry prompt."
    $body = & $cast send $target $abi @values --rpc-url $rpc --keystore $keystore --from $deploy.owner --json
    if ($LASTEXITCODE -ne 0) { throw "Transaction failed for $abi" }
    $receipt = ($body -join [Environment]::NewLine) | ConvertFrom-Json
    if ($receipt.status -notin '0x1',1) { throw "Transaction did not succeed for $abi" }
    return $receipt
}
function Base-Head {
    $body = & $cast block latest --rpc-url $base --json
    if ($LASTEXITCODE -ne 0) { throw 'Could not read Base head' }
    return (($body -join [Environment]::NewLine) | ConvertFrom-Json)
}
function Parse-HexNumber([string]$value) {
    return [Convert]::ToInt64($value.Substring(2),16)
}
Update-State 'awaiting-signature'
try {
    Remove-Item Env:ETH_PASSWORD -ErrorAction SilentlyContinue
    Update-State 'arming'
    $state.start = (Parse-HexNumber (Base-Head).timestamp) + 150
    $state.period = 90
    $state.grace = 25
    $setPlan = 'setPlan(uint8,address,uint128,uint64,uint64,uint64,uint64,uint128)'
    $state.armFamily = (Send-Step $base $deploy.vault $setPlan @('0',$state.family,'30000000000000000000',"$($state.start)",'90','25','172800','30000000000000000000')).transactionHash
    Update-State 'arming'
    $state.armService = (Send-Step $base $deploy.vault $setPlan @('1',$state.service,'20000000000000000000',"$($state.start)",'90','25','0','0')).transactionHash
    $state.pause = (Send-Step $lasna $deploy.reactive 'pause()').transactionHash
    Update-State 'canceling-service'
    $state.cancel = (Send-Step $base $deploy.vault 'cancelPlan(uint8)' @('1')).transactionHash
    $state.beforeBlock = Parse-HexNumber (Base-Head).number
    Update-State 'awaiting-second-missed-period'
    $resumeAt = $state.start + $state.period + $state.grace + 4
    Write-Host "Service cancelled. Waiting for the second period and grace to pass before resuming."
    do {
        $now = Parse-HexNumber (Base-Head).timestamp
        if ($now -lt $resumeAt) { Start-Sleep -Seconds 5 }
    } while ($now -lt $resumeAt)
    Update-State 'resuming'
    $state.resume = (Send-Step $lasna $deploy.reactive 'resume()').transactionHash
    Update-State 'resumed'
    Write-Host 'Scheduler resumed. The next usable cron tick will be verified from chain reads.'
} catch {
    $state.error = $_.Exception.Message
    Update-State 'failed'
    Write-Host $state.error
} finally {
    Remove-Item Env:ETH_PASSWORD -ErrorAction SilentlyContinue
}
