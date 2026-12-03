param([switch]$WaitForIdle)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $project
try {
    $report = 'evidence/shared-recovery-v2-deployment.json'
    if ($WaitForIdle) {
        $snapshot = Get-Content -Raw -LiteralPath $report | ConvertFrom-Json
        if ($snapshot.idle.status -eq 'pending') {
            $end = [DateTimeOffset]::FromUnixTimeSeconds(
                [long]$snapshot.latest.lasnaTimestamp + [long]$snapshot.idle.secondsRemaining)
            Write-Host "Waiting for the two-hour idle window to end at $($end.ToLocalTime())."
            while ($end -gt [DateTimeOffset]::UtcNow) {
                Start-Sleep -Seconds ([math]::Max(1, [math]::Min(30, ($end - [DateTimeOffset]::UtcNow).TotalSeconds)))
            }
        }
    }
    for ($attempt = 1; $attempt -le 5; $attempt++) {
        & python scripts/verify-shared-deployment.py --output $report
        if ($LASTEXITCODE -eq 0) {
            $snapshot = Get-Content -Raw -LiteralPath $report | ConvertFrom-Json
            if ($snapshot.idle.status -in 'pass', 'above-target') {
                & node web/run-testnet-wallet.mjs --run
                if ($LASTEXITCODE -ne 0) { throw 'The shared test matrix needs review. Check the saved receipts.' }
                return
            }
        }
        if (!$WaitForIdle -or $attempt -eq 5) { throw 'A complete idle measurement is required before starting the matrix.' }
        Start-Sleep -Seconds 15
    }
} finally {
    Pop-Location
}
