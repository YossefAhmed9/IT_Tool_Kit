param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Check', 'Apply', 'Persist', 'Remove')]
    [string]$Mode
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'common\common.ps1')
. (Join-Path $PSScriptRoot 'labcleanup_common.ps1')

if (-not (Test-IsAdmin)) {
    Write-Result -Id 'cleanup_startup_task' -Status 'needs_admin' -Summary 'Admin required' -Data @{} -Messages @('ADMIN-LOCKED')
    exit 0
}

$tkRoot = Get-ToolkitRoot
$extRoot = [string]$env:PORTABLE_EXECUTABLE_DIR
$taskName = 'LabCleanup-Startup'
$destDir = Get-LabCleanupDir
$runner = Join-Path $destDir 'run_startup.ps1'
$runnerSrc = Join-Path $tkRoot 'scripts\labcleanup\labcleanup_startup_runner.ps1'
$markerKey = Get-LabCleanupMarkerKey

try {
    if ($Mode -eq 'Check') {
        $t = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
        $reg = ($null -ne $t)
        $isSystem = $false
        $enabled = $false
        if ($reg) {
            $enabled = ($t.State -ne 'Disabled')
            $uid = [string]$t.Principal.UserId
            $isSystem = ($uid -match 'SYSTEM' -or $uid -eq 'S-1-5-18')
        }

        $runnerExists = Test-Path -LiteralPath $runner -PathType Leaf
        $hashMatch = $false
        if ($runnerExists -and (Test-Path -LiteralPath $runnerSrc -PathType Leaf)) {
            try {
                $hDest = (Get-FileHash -LiteralPath $runner -Algorithm SHA256).Hash.ToLowerInvariant()
                $hSrc = (Get-FileHash -LiteralPath $runnerSrc -Algorithm SHA256).Hash.ToLowerInvariant()
                $hashMatch = ($hDest -eq $hSrc)
            } catch {}
        }

        $intact = $reg -and $enabled -and $isSystem -and $runnerExists -and $hashMatch
        $mb = if ($reg) {
            $m = Get-LabCleanupManagedBy
            if ($m -eq 'None') { 'Other' } else { $m }
        } else { 'None' }

        $markerProps = Get-ItemProperty -Path $markerKey -ErrorAction SilentlyContinue
        $lastRun = if ($null -ne $markerProps -and $markerProps.LastStartupRun) { [string]$markerProps.LastStartupRun } else { (Get-Date).ToString('o') }
        $lastResult = if ($reg -and -not $hashMatch) {
            'Startup script outdated — re-apply to update'
        } elseif ($reg -and -not $isSystem) {
            'Task principal is not SYSTEM'
        } elseif ($null -ne $markerProps -and $markerProps.LastStartupResult) {
            [string]$markerProps.LastStartupResult
        } else {
            'ok'
        }

        $summary = if ($intact) {
            'Startup task active (full reset + GPU restart)'
        } elseif ($reg -and -not $hashMatch) {
            'Startup task outdated'
        } elseif ($reg) {
            'Startup task drifted'
        } else {
            'Task not registered'
        }

        Write-Result -Id 'cleanup_startup_task' -Status 'ok' -Summary $summary -Data @{
            appliedNow  = [bool]$intact
            persistence = @{ registered = [bool]$reg; intact = [bool]$intact; mechanism = 'ScheduledTask'; details = $taskName }
            managedBy   = $mb
            lastRun     = $lastRun
            lastResult  = $lastResult
            version     = '1.1.0'
        } -Messages @()
    }
    elseif ($Mode -eq 'Apply' -or $Mode -eq 'Persist') {
        Register-LabStartupTask -ToolkitRoot $tkRoot -ExternalRoot $extRoot -Persist:($Mode -eq 'Persist')
        Write-Result -Id 'cleanup_startup_task' -Status 'ok' -Summary "Registered $taskName (full cleanup + GPU restart)" -Data @{} -Messages @()
    }
    elseif ($Mode -eq 'Remove') {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $runner -PathType Leaf) {
            Remove-Item -LiteralPath $runner -Force -ErrorAction SilentlyContinue
        }
        Write-Result -Id 'cleanup_startup_task' -Status 'ok' -Summary "Removed $taskName" -Data @{} -Messages @()
    }
} catch {
    Write-Result -Id 'cleanup_startup_task' -Status 'error' -Summary 'Startup task action failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
