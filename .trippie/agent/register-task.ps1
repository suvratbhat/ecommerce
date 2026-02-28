# Register Trippie as a Windows Scheduled Task
# Run this script as Administrator

$taskName = "Trippie"
$agentDir = $PSScriptRoot
$scriptPath = Join-Path $agentDir "run-agent.ps1"

# Check if task already exists
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing) {
    Write-Host "Task '$taskName' already exists. Removing..."
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
}

# Create the action
$action = New-ScheduledTaskAction `
    -Execute "powershell.exe" `
    -Argument "-ExecutionPolicy Bypass -NonInteractive -File `"$scriptPath`"" `
    -WorkingDirectory $agentDir

# Daily trigger at 2:00 AM
$trigger = New-ScheduledTaskTrigger -Daily -At 2:00AM

# Settings
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Hours 4) `
    -RestartCount 2 `
    -RestartInterval (New-TimeSpan -Minutes 5)

# Register
Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Description "Trippie - autonomous coding agent that implements roadmap features daily using Claude Code CLI" `
    -RunLevel Highest

Write-Host ""
Write-Host "Scheduled task '$taskName' registered successfully!" -ForegroundColor Green
Write-Host "Schedule: Daily at 2:00 AM"
Write-Host "Time limit: 4 hours"
Write-Host ""
Write-Host "To run manually: Start-ScheduledTask -TaskName '$taskName'"
Write-Host "To check status: Get-ScheduledTask -TaskName '$taskName'"
Write-Host "To remove: Unregister-ScheduledTask -TaskName '$taskName'"
