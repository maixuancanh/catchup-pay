param(
    [Parameter(Mandatory)][ValidatePattern('^0x[0-9a-fA-F]{40}$')][string]$Owner,
    [string]$Account = 'catchup',
    [switch]$EstimateOnly
)

$ErrorActionPreference = 'Stop'
$cast = Join-Path $env:USERPROFILE '.foundry/bin/cast.exe'
$rpc = 'https://lasna-rpc.rnk.dev/'
$project = Split-Path -Parent $PSScriptRoot
$contracts = Get-Content (Join-Path $project 'web/src/creation-bytecode.json') -Raw | ConvertFrom-Json
$arguments = & $cast abi-encode 'constructor(address)' $Owner
if ($LASTEXITCODE -ne 0) { throw 'Could not encode the scheduler owner.' }
$data = $contracts.CatchUpReactive + $arguments.Substring(2)
if ($EstimateOnly) {
    & $cast estimate --rpc-url $rpc --create $data
    if ($LASTEXITCODE -ne 0) { throw 'Could not estimate the Lasna deployment.' }
    return
}

Remove-Item Env:ETH_PASSWORD -ErrorAction SilentlyContinue
Write-Host "Deploying on Lasna with Foundry account '$Account' and scheduler owner $Owner."
Write-Host 'Enter the Foundry account password only at the Foundry prompt.'
& $cast send --legacy --account $Account --rpc-url $rpc --create $data
if ($LASTEXITCODE -ne 0) { throw 'Deployment failed. Check the output before retrying.' }
