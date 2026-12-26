param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Check', 'Apply', 'Persist', 'Remove')]
    [string]$Mode
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'common\common.ps1')

if (-not (Test-IsAdmin)) {
    Write-Result -Id 'cleanup_shutdown_task' -Status 'needs_admin' -Summary 'Admin required' -Data @{} -Messages @('ADMIN-LOCKED')
    exit 0
}

$taskName = 'LabCleanup-Shutdown'
$destDir = 'C:\ProgramData\LabCleanup'
$runner = Join-Path $destDir 'run_shutdown.ps1'
$markerKey = 'HKLM:\SOFTWARE\LabCleanup'

function Get-ManagedBy {
    try {
        $v = (Get-ItemProperty -Path $markerKey -Name 'ManagedBy' -ErrorAction SilentlyContinue).ManagedBy
        if ($v -eq 'ITToolkit') { return 'ITToolkit' }
    } catch {}
    return 'None'
}

try {
    if ($Mode -eq 'Check') {
        $t = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
        $reg = ($null -ne $t)
        $intact = $reg -and ($t.State -ne 'Disabled') -and (Test-Path -LiteralPath $runner)
        $mb = if ($reg) { $m = Get-ManagedBy; if ($m -eq 'None') { 'Other' } else { $m } } else { 'None' }
        Write-Result -Id 'cleanup_shutdown_task' -Status 'ok' -Summary $(if ($intact) { 'Task active' } else { 'Task not registered' }) -Data @{
            appliedNow  = [bool]$intact
            persistence = @{ registered = [bool]$reg; intact = [bool]$intact; mechanism = 'ScheduledTask'; details = $taskName }
            managedBy   = $mb
            lastRun     = (Get-Date).ToString('o')
            lastResult  = 'ok'
            version     = '1.0.0'
        } -Messages @()
    }
    elseif ($Mode -eq 'Apply' -or $Mode -eq 'Persist') {
        New-Item -ItemType Directory -Force -Path $destDir | Out-Null
        Set-Content -LiteralPath $runner -Value "# LabCleanup Shutdown Runner`nExit 0" -Encoding UTF8
        $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$runner`""
        $trigger = New-ScheduledTaskTrigger -AtLogOn
        $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
        Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Force | Out-Null
        if ($Mode -eq 'Persist') {
            New-Item -Path $markerKey -Force | Out-Null
            Set-ItemProperty -Path $markerKey -Name 'Version' -Value '1.0.0'
            Set-ItemProperty -Path $markerKey -Name 'AppliedOn' -Value (Get-Date).ToString('o')
            Set-ItemProperty -Path $markerKey -Name 'ManagedBy' -Value 'ITToolkit'
        }
        Write-Result -Id 'cleanup_shutdown_task' -Status 'ok' -Summary "Registered $taskName" -Data @{} -Messages @()
    }
    elseif ($Mode -eq 'Remove') {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
        Write-Result -Id 'cleanup_shutdown_task' -Status 'ok' -Summary "Removed $taskName" -Data @{} -Messages @()
    }
} catch {
    Write-Result -Id 'cleanup_shutdown_task' -Status 'error' -Summary 'Shutdown task action failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
