param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Apply',
    [ValidateSet('Status', 'Enable', 'Disable')]
    [string]$Operation = 'Status',
    [ValidateSet('Daily', 'Weekly')]
    [string]$Schedule = 'Weekly',
    [bool]$AutoInstall = $false,
    [string]$TaskName = 'ITToolkit_UpdateCheck'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$TaskNameRegex = '^[A-Za-z0-9_-]{3,64}$'

function Test-AccessDeniedError {
    param($ErrorRecord)
    if ($null -eq $ErrorRecord) { return $false }
    if ($ErrorRecord.Exception -is [System.UnauthorizedAccessException]) { return $true }
    $msg = [string]$ErrorRecord.Exception.Message
    return ($msg -match 'Access is denied|0x80070005|privilege|permission|elevation|unauthorized')
}

function Get-ScheduledTaskStatusData {
    param([string]$Name)
    $data = [ordered]@{
        taskName        = $Name
        enabled         = $false
        exists          = $false
        state           = 'absent'
        schedule        = ''
        autoInstall     = $false
        actionExecute   = ''
        actionArguments = ''
        lastRunTime     = ''
        nextRunTime     = ''
        restricted      = $false
    }

    $cmd = Get-Command -Name 'Get-ScheduledTask' -ErrorAction SilentlyContinue
    if ($null -eq $cmd) {
        $data.restricted = $true
        $data.state = 'unavailable'
        return $data
    }

    try {
        $task = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
        if ($null -eq $task) {
            return $data
        }
        $data.exists = $true
        $data.state = [string]$task.State
        $data.enabled = ($data.state -ne 'Disabled')

        if ($task.Actions -and $task.Actions.Count -gt 0) {
            $firstAction = $task.Actions[0]
            $data.actionExecute = [string]$firstAction.Execute
            $data.actionArguments = [string]$firstAction.Arguments
            if ($data.actionArguments -match 'upgrade\s+--all') {
                $data.autoInstall = $true
            }
        }

        if ($task.Triggers -and $task.Triggers.Count -gt 0) {
            $tType = $task.Triggers[0].CimClass.CimClassName
            if ($tType -match 'Daily') { $data.schedule = 'Daily' }
            elseif ($tType -match 'Weekly') { $data.schedule = 'Weekly' }
            else { $data.schedule = [string]$tType }
        }

        try {
            $info = Get-ScheduledTaskInfo -TaskName $Name -ErrorAction SilentlyContinue
            if ($info) {
                if ($info.LastRunTime -and $info.LastRunTime.Year -gt 1999) {
                    $data.lastRunTime = $info.LastRunTime.ToString('o')
                }
                if ($info.NextRunTime -and $info.NextRunTime.Year -gt 1999) {
                    $data.nextRunTime = $info.NextRunTime.ToString('o')
                }
            }
        } catch {}
    } catch {
        $data.restricted = $true
        $data.state = 'restricted'
    }

    return $data
}

try {
    if ([string]::IsNullOrWhiteSpace($TaskName) -or ($TaskName -notmatch $TaskNameRegex)) {
        Write-Result -Id 'pkg_schedule' -Status 'error' -Summary 'Invalid TaskName format.' -Data @{ badArgs = $true; taskName = $TaskName } -Messages @("TaskName must match $TaskNameRegex")
        exit 0
    }

    $toolkitRoot = Get-ToolkitRoot
    $pkgScriptPath = Join-Path $toolkitRoot 'scripts\pkg_winget.ps1'

    $actionExecute = 'powershell.exe'
    $actionArguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$pkgScriptPath`" -Mode Apply -Operation ListUpdates"
    $modeLabel = 'check only'
    $autoInstallWarning = ''

    if ($AutoInstall) {
        $actionExecute = 'winget.exe'
        $actionArguments = 'upgrade --all --silent --accept-package-agreements --accept-source-agreements --disable-interactivity'
        $modeLabel = 'auto-install updates'
        $autoInstallWarning = 'AutoInstall is enabled: unattended winget upgrade --all bypasses IT Toolkit exclusion/pin policies. Prefer check-only mode (AutoInstall=false).'
    }

    $triggerDesc = if ($Schedule -eq 'Daily') { 'Daily at 09:00' } else { 'Weekly on Sunday at 09:00' }

    if ($Mode -eq 'Undo') {
        $statusNow = Get-ScheduledTaskStatusData -Name $TaskName
        if (-not $statusNow.exists) {
            Write-Result -Id 'pkg_schedule' -Status 'ok' -Summary "Undo: scheduled task '$TaskName' does not exist." -Data $statusNow -Messages @()
            exit 0
        }
        try {
            Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
            $changes = @((Write-Change -Type 'scheduled_task' -Target $TaskName -Before 'enabled' -After 'removed'))
            Write-Result -Id 'pkg_schedule' -Status 'ok' -Summary "Undo: removed scheduled task '$TaskName'." -Data @{ taskName = $TaskName; enabled = $false; exists = $false; state = 'absent' } -Messages @() -Changed $changes
            exit 0
        } catch {
            if (Test-AccessDeniedError $_) {
                Write-Result -Id 'pkg_schedule' -Status 'needs_admin' -Summary 'Administrator privileges are required to remove the scheduled task.' -Data @{ taskName = $TaskName } -Messages @($_.Exception.Message) -NeedsAdmin $true
                exit 0
            }
            Write-Result -Id 'pkg_schedule' -Status 'fail' -Summary "Failed to remove scheduled task '$TaskName': $($_.Exception.Message)" -Data @{ taskName = $TaskName } -Messages @($_.Exception.Message)
            exit 0
        }
    }

    if ($Operation -eq 'Status') {
        Write-Progress2 -Percent 50 -Text "Inspecting scheduled task $TaskName"
        $statusData = Get-ScheduledTaskStatusData -Name $TaskName
        $summary = if ($statusData.restricted) {
            "Task Scheduler access is restricted or unavailable for '$TaskName'; reporting enabled=false."
        } elseif ($statusData.exists) {
            "Scheduled task '$TaskName' is $($statusData.state) ($($statusData.schedule))."
        } else {
            "Scheduled task '$TaskName' is not configured."
        }
        Write-Progress2 -Percent 100 -Text 'Status retrieved'
        Write-Result -Id 'pkg_schedule' -Status 'ok' -Summary $summary -Data $statusData -Messages @()
        exit 0
    }

    if ($Mode -eq 'Preview') {
        $warnings = @()
        if ($autoInstallWarning -and $Operation -eq 'Enable') { $warnings += $autoInstallWarning }
        if ($Operation -eq 'Enable') {
            $changes = @((Write-Change -Type 'scheduled_task' -Target $TaskName -Before 'absent/previous' -After "$Schedule ($modeLabel)"))
            $msgs = @(
                "TaskName: $TaskName",
                "Mode: $modeLabel",
                "Trigger: $triggerDesc",
                "Action: $actionExecute $actionArguments"
            )
            if ($autoInstallWarning) { $msgs += $autoInstallWarning }
            Write-Result -Id 'pkg_schedule' -Status $(if ($AutoInstall) { 'warn' } else { 'ok' }) -Summary "Preview: enable '$TaskName' ($Schedule, $modeLabel)." -Data @{
                preview         = $true
                operation       = $Operation
                taskName        = $TaskName
                schedule        = $Schedule
                autoInstall     = $AutoInstall
                modeLabel       = $modeLabel
                trigger         = $triggerDesc
                actionExecute   = $actionExecute
                actionArguments = $actionArguments
                warning         = $autoInstallWarning
            } -Messages $msgs -Changed $changes -Warnings $warnings
            exit 0
        } else {
            $changes = @((Write-Change -Type 'scheduled_task' -Target $TaskName -Before 'present' -After 'removed'))
            Write-Result -Id 'pkg_schedule' -Status 'ok' -Summary "Preview: disable and remove scheduled task '$TaskName'." -Data @{
                preview   = $true
                operation = $Operation
                taskName  = $TaskName
            } -Messages @("Would unregister scheduled task '$TaskName'.") -Changed $changes
            exit 0
        }
    }

    # Apply Enable / Disable
    if ($Operation -eq 'Enable') {
        Write-Progress2 -Percent 30 -Text "Registering scheduled task $TaskName ($Schedule, $modeLabel)"
        $taskCmd = Get-Command -Name 'Register-ScheduledTask' -ErrorAction SilentlyContinue
        if ($null -eq $taskCmd) {
            Write-Result -Id 'pkg_schedule' -Status 'unsupported' -Summary 'ScheduledTasks PowerShell module is not available on this system.' -Data @{ taskName = $TaskName; enabled = $false } -Messages @()
            exit 0
        }

        try {
            $action = New-ScheduledTaskAction -Execute $actionExecute -Argument $actionArguments
            $trigger = if ($Schedule -eq 'Daily') {
                New-ScheduledTaskTrigger -Daily -At '09:00'
            } else {
                New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At '09:00'
            }
            $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1)
            $desc = "IT Toolkit scheduled software update task ($modeLabel)."

            Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description $desc -Force -ErrorAction Stop | Out-Null

            $changes = @((Write-Change -Type 'scheduled_task' -Target $TaskName -Before 'absent/previous' -After "$Schedule ($modeLabel)"))
            $warnings = @()
            $msgs = @("Registered '$TaskName' ($triggerDesc, $modeLabel).")
            if ($autoInstallWarning) {
                $warnings += $autoInstallWarning
                $msgs += $autoInstallWarning
            }
            $resultStatus = if ($AutoInstall) { 'warn' } else { 'ok' }
            Write-Progress2 -Percent 100 -Text "Scheduled task $TaskName enabled"
            Write-Result -Id 'pkg_schedule' -Status $resultStatus -Summary "Enabled scheduled task '$TaskName' ($Schedule, $modeLabel)." -Data @{
                taskName        = $TaskName
                enabled         = $true
                exists          = $true
                state           = 'Ready'
                schedule        = $Schedule
                autoInstall     = $AutoInstall
                modeLabel       = $modeLabel
                trigger         = $triggerDesc
                actionExecute   = $actionExecute
                actionArguments = $actionArguments
                warning         = $autoInstallWarning
            } -Messages $msgs -Changed $changes -Warnings $warnings
            exit 0
        } catch {
            if (Test-AccessDeniedError $_) {
                Write-Result -Id 'pkg_schedule' -Status 'needs_admin' -Summary 'Administrator privileges are required to register the scheduled task.' -Data @{ taskName = $TaskName; enabled = $false } -Messages @($_.Exception.Message) -NeedsAdmin $true
                exit 0
            }
            Write-Result -Id 'pkg_schedule' -Status 'fail' -Summary "Failed to enable scheduled task '$TaskName': $($_.Exception.Message)" -Data @{ taskName = $TaskName; enabled = $false } -Messages @($_.Exception.Message)
            exit 0
        }
    }

    if ($Operation -eq 'Disable') {
        Write-Progress2 -Percent 30 -Text "Disabling scheduled task $TaskName"
        $unregCmd = Get-Command -Name 'Unregister-ScheduledTask' -ErrorAction SilentlyContinue
        if ($null -eq $unregCmd) {
            Write-Result -Id 'pkg_schedule' -Status 'unsupported' -Summary 'ScheduledTasks PowerShell module is not available on this system.' -Data @{ taskName = $TaskName; enabled = $false } -Messages @()
            exit 0
        }

        try {
            $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
            if ($null -eq $existing) {
                Write-Progress2 -Percent 100 -Text 'Task not present'
                Write-Result -Id 'pkg_schedule' -Status 'ok' -Summary "Scheduled task '$TaskName' does not exist (already disabled)." -Data @{ taskName = $TaskName; enabled = $false; exists = $false; state = 'absent' } -Messages @()
                exit 0
            }
            Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
            $changes = @((Write-Change -Type 'scheduled_task' -Target $TaskName -Before 'present' -After 'removed'))
            Write-Progress2 -Percent 100 -Text "Scheduled task $TaskName removed"
            Write-Result -Id 'pkg_schedule' -Status 'ok' -Summary "Disabled and removed scheduled task '$TaskName'." -Data @{ taskName = $TaskName; enabled = $false; exists = $false; state = 'absent' } -Messages @() -Changed $changes
            exit 0
        } catch {
            if (Test-AccessDeniedError $_) {
                Write-Result -Id 'pkg_schedule' -Status 'needs_admin' -Summary 'Administrator privileges are required to disable the scheduled task.' -Data @{ taskName = $TaskName } -Messages @($_.Exception.Message) -NeedsAdmin $true
                exit 0
            }
            Write-Result -Id 'pkg_schedule' -Status 'fail' -Summary "Failed to disable scheduled task '$TaskName': $($_.Exception.Message)" -Data @{ taskName = $TaskName } -Messages @($_.Exception.Message)
            exit 0
        }
    }
} catch {
    Write-Result -Id 'pkg_schedule' -Status 'error' -Summary "Unexpected error: $($_.Exception.Message)" -Data @{ taskName = $TaskName; operation = $Operation } -Messages @($_.Exception.Message)
    exit 0
}
