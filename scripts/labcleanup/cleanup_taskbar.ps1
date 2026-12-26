param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Check', 'Apply', 'Persist', 'Remove')]
    [string]$Mode
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'common\common.ps1')

if (-not (Test-IsAdmin)) {
    Write-Result -Id 'cleanup_taskbar' -Status 'needs_admin' -Summary 'Admin required' -Data @{} -Messages @('ADMIN-LOCKED')
    exit 0
}

try {
    if ($Mode -eq 'Check') {
        $task = Get-ScheduledTask -TaskName 'LabCleanup-Startup' -ErrorAction SilentlyContinue
        $intact = ($null -ne $task -and $task.State -ne 'Disabled')
        Write-Result -Id 'cleanup_taskbar' -Status 'ok' -Summary 'Taskbar check complete' -Data @{
            appliedNow  = [bool]$intact
            persistence = @{ registered = ($null -ne $task); intact = [bool]$intact; mechanism = 'StartupTask'; details = '' }
            managedBy   = if ($null -ne $task) { 'ITToolkit' } else { 'None' }
            lastRun     = (Get-Date).ToString('o')
            lastResult  = 'ok'
            version     = '1.1.0'
        } -Messages @()
    }
    elseif ($Mode -eq 'Apply' -or $Mode -eq 'Persist') {
        Stop-Process -Name 'explorer' -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 1500
        if (@(Get-Process -Name 'explorer' -ErrorAction SilentlyContinue).Count -eq 0) {
            Start-Process -FilePath 'explorer.exe'
        }
        Write-Result -Id 'cleanup_taskbar' -Status 'ok' -Summary "Taskbar refreshed ($Mode)" -Data @{} -Messages @()
    }
    elseif ($Mode -eq 'Remove') {
        Write-Result -Id 'cleanup_taskbar' -Status 'ok' -Summary 'Taskbar reset removed' -Data @{} -Messages @()
    }
} catch {
    Write-Result -Id 'cleanup_taskbar' -Status 'error' -Summary 'Taskbar action failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
