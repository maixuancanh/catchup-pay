$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$bin = Join-Path $env:USERPROFILE '.foundry/bin'
$forge = Join-Path $bin 'forge.exe'
$cast = Join-Path $bin 'cast.exe'
$keystore = Join-Path $env:USERPROFILE '.foundry/keystores/catchup'
$env:CATCHUP_OWNER = '0xa66df320C12a84410E05e23c1c519c3A1C000d7e'
$env:LASNA_RPC = 'https://lasna-rpc.rnk.dev'
$env:BASE_RPC = 'https://base-sepolia-rpc.publicnode.com'
$env:CATCHUP_REACT_FUNDING_WEI = '1500000000000000000'
$env:CATCHUP_CALLBACK_FUNDING_WEI = '3000000000000000'
$status = Join-Path (Get-Location) 'broadcast/testnet-session.json'
$state = [ordered]@{ phase = 'awaiting-signature'; owner = $env:CATCHUP_OWNER }
function Update-State([string]$phase) {
    $state.phase = $phase
    $state | ConvertTo-Json | Set-Content -LiteralPath $status -Encoding utf8
}
function Deploy-Step([string]$method,[string]$rpc,[int]$chain) {
    $file = "broadcast/Deploy.s.sol/$chain/$method-latest.json"
    if (Test-Path -LiteralPath $file) {
        throw "Existing broadcast journal $file. Inspect it before resuming."
    }
    Write-Host "Signing $method on chain $chain. Enter the catchup password at the Foundry prompt."
    & $forge script script/Deploy.s.sol:Deploy --sig "$method()" --rpc-url $rpc --keystore $keystore --sender $env:CATCHUP_OWNER --broadcast --slow
    if ($LASTEXITCODE -ne 0) { throw "$method failed. Check Foundry output and any broadcast journal." }
}
Update-State 'awaiting-signature'
try {
    Write-Host 'CatchUp Pay testnet deploy. Sign with the catchup keystore.'
    Remove-Item Env:ETH_PASSWORD -ErrorAction SilentlyContinue
    Deploy-Step 'deployReactive' $env:LASNA_RPC 5318007
    $reactive = Get-Content -Raw -LiteralPath 'broadcast/Deploy.s.sol/5318007/deployReactive-latest.json' | ConvertFrom-Json
    $env:CATCHUP_REACTIVE = ($reactive.transactions | Where-Object contractName -EQ CatchUpReactive | Where-Object transactionType -EQ CREATE | Select-Object -First 1).contractAddress
    if (!$env:CATCHUP_REACTIVE) { throw 'Missing scheduler address in confirmed broadcast.' }
    $state.reactive = $env:CATCHUP_REACTIVE
    Update-State 'deploying-vault'
    Deploy-Step 'deployVault' $env:BASE_RPC 84532
    $base = Get-Content -Raw -LiteralPath 'broadcast/Deploy.s.sol/84532/deployVault-latest.json' | ConvertFrom-Json
    $env:CATCHUP_VAULT = ($base.transactions | Where-Object contractName -EQ CatchUpVault | Where-Object transactionType -EQ CREATE | Select-Object -First 1).contractAddress
    $state.vault = $env:CATCHUP_VAULT
    $state.token = ($base.transactions | Where-Object contractName -EQ DemoToken | Where-Object transactionType -EQ CREATE | Select-Object -First 1).contractAddress
    if (!$state.vault -or !$state.token) { throw 'Missing vault/token addresses in confirmed broadcast.' }
    Update-State 'configuring'
    Deploy-Step 'configure' $env:LASNA_RPC 5318007
    Update-State 'deployed'
    Write-Host 'Deployment confirmed. The current state is in broadcast/testnet-session.json.'
} catch {
    $state.error = $_.Exception.Message
    Update-State 'failed'
    Write-Host $state.error
} finally {
    Remove-Item Env:ETH_PASSWORD -ErrorAction SilentlyContinue
}
