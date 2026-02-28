# Trippie - Runner Script
# Called by Windows Task Scheduler daily

Set-Location $PSScriptRoot

# Ensure logs directory exists
$logsDir = Join-Path $PSScriptRoot "logs"
New-Item -ItemType Directory -Force -Path $logsDir | Out-Null

# Timestamped log file
$timestamp = Get-Date -Format "yyyy-MM-dd_HH-mm-ss"
$logFile = Join-Path $logsDir "run_$timestamp.log"

Write-Host "Trippie starting at $timestamp"
Write-Host "Log file: $logFile"

# Run the orchestrator, tee output to log file
npx tsx orchestrator.ts 2>&1 | Tee-Object -FilePath $logFile

$exitCode = $LASTEXITCODE
Write-Host "Agent finished with exit code: $exitCode"

# Rotate logs - keep last 30
Get-ChildItem $logsDir -Filter "run_*.log" |
    Sort-Object LastWriteTime -Descending |
    Select-Object -Skip 30 |
    Remove-Item -Force

exit $exitCode
