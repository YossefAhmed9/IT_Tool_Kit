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
    Write-Result -Id 'cleanup_gpu_restart' -Status 'needs_admin' -Summary 'Admin required' -Data @{} -Messages @('ADMIN-LOCKED')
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
    $adapters = @(Get-LabDisplayAdapters)

    if ($Mode -eq 'Check') {
        $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
        $markerProps = Get-ItemProperty -Path $markerKey -ErrorAction SilentlyContinue
        $gpuEnabledVal = if ($null -ne $markerProps) { $markerProps.GpuRestartEnabled } else { $null }
        $lastGpuRestart = if ($null -ne $markerProps -and $markerProps.LastGpuRestart) { [string]$markerProps.LastGpuRestart } else { '' }
        $lastGpuResult = if ($null -ne $markerProps -and $markerProps.LastGpuRestartResult) { [string]$markerProps.LastGpuRestartResult } else { '' }

        $runnerHasGpu = $false
        if (Test-Path -LiteralPath $runner -PathType Leaf) {
            try {
                $content = Get-Content -LiteralPath $runner -Raw -ErrorAction SilentlyContinue
                if ($content -match 'Restart-LabDisplayAdapters') {
                    $runnerHasGpu = $true
                }
            } catch {}
        }

        $explicitDisabled = ($null -ne $gpuEnabledVal -and [int]$gpuEnabledVal -eq 0)
        $registered = (-not $explicitDisabled) -and (($null -ne $task) -or ($null -ne $gpuEnabledVal -and [int]$gpuEnabledVal -eq 1))
        $intact = $registered -and ($null -ne $task) -and ($task.State -ne 'Disabled') -and $runnerHasGpu
        $adaptersHealthy = ($adapters.Count -eq 0) -or (@($adapters | Where-Object { $_.status -eq 'OK' }).Count -gt 0)
        $appliedNow = ($intact -and $adaptersHealthy) -or ((-not [string]::IsNullOrWhiteSpace($lastGpuRestart)) -and $adaptersHealthy)

        $mb = if ($registered -or -not [string]::IsNullOrWhiteSpace($lastGpuRestart)) {
            $m = Get-LabCleanupManagedBy
            if ($m -eq 'None') { 'Other' } else { $m }
        } else { 'None' }

        $lastRun = if (-not [string]::IsNullOrWhiteSpace($lastGpuRestart)) { $lastGpuRestart } else { (Get-Date).ToString('o') }
        $lastResult = if (-not [string]::IsNullOrWhiteSpace($lastGpuResult)) {
            $lastGpuResult
        } elseif ($intact) {
            "Ready ($($adapters.Count) adapter(s))"
        } elseif ($explicitDisabled) {
            'Disabled'
        } else {
            'Not registered on startup'
        }

        Write-Result -Id 'cleanup_gpu_restart' -Status 'ok' -Summary "GPU check complete ($($adapters.Count) adapter(s))" -Data @{
            appliedNow  = [bool]$appliedNow
            adapters    = @($adapters)
            persistence = @{ registered = [bool]$registered; intact = [bool]$intact; mechanism = 'StartupTask'; details = "$taskName (GPU restart)" }
            managedBy   = $mb
            lastRun     = $lastRun
            lastResult  = $lastResult
            version     = '1.1.0'
        } -Messages @()
    }
    elseif ($Mode -eq 'Apply') {
        $gpuRes = Restart-LabDisplayAdapters
        if (-not (Test-Path -LiteralPath $markerKey)) {
            New-Item -Path $markerKey -Force | Out-Null
        }
        Set-ItemProperty -Path $markerKey -Name 'LastGpuRestart' -Value (Get-Date).ToString('o')
        Set-ItemProperty -Path $markerKey -Name 'LastGpuRestartResult' -Value ([string]$gpuRes.summary)
        $status = if ($gpuRes.ok -and -not $gpuRes.rebootRequired) { 'ok' } else { 'warn' }
        Write-Result -Id 'cleanup_gpu_restart' -Status $status -Summary $gpuRes.summary -Data @{
            restarted      = @($gpuRes.restarted)
            failed         = @($gpuRes.failed)
            rebootRequired = [bool]$gpuRes.rebootRequired
            adapters       = @($gpuRes.adapters)
        } -Messages @($gpuRes.failed)
    }
    elseif ($Mode -eq 'Persist') {
        if (-not (Test-Path -LiteralPath $markerKey)) {
            New-Item -Path $markerKey -Force | Out-Null
        }
        Set-ItemProperty -Path $markerKey -Name 'GpuRestartEnabled' -Type DWord -Value 1
        Set-LabCleanupMarker

        $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
        $needsRegister = ($null -eq $task) -or ($task.State -eq 'Disabled') -or (-not (Test-Path -LiteralPath $runner -PathType Leaf))
        if (-not $needsRegister -and (Test-Path -LiteralPath $runnerSrc -PathType Leaf)) {
            try {
                $hDest = (Get-FileHash -LiteralPath $runner -Algorithm SHA256).Hash.ToLowerInvariant()
                $hSrc = (Get-FileHash -LiteralPath $runnerSrc -Algorithm SHA256).Hash.ToLowerInvariant()
                if ($hDest -ne $hSrc) { $needsRegister = $true }
            } catch {
                $needsRegister = $true
            }
        }
        if ($needsRegister) {
            Register-LabStartupTask -ToolkitRoot $tkRoot -ExternalRoot $extRoot -Persist
        }

        $gpuRes = Restart-LabDisplayAdapters
        Set-ItemProperty -Path $markerKey -Name 'LastGpuRestart' -Value (Get-Date).ToString('o')
        Set-ItemProperty -Path $markerKey -Name 'LastGpuRestartResult' -Value ([string]$gpuRes.summary)
        $status = if ($gpuRes.ok -and -not $gpuRes.rebootRequired) { 'ok' } else { 'warn' }
        Write-Result -Id 'cleanup_gpu_restart' -Status $status -Summary "$($gpuRes.summary) (enabled on startup)" -Data @{
            restarted      = @($gpuRes.restarted)
            failed         = @($gpuRes.failed)
            rebootRequired = [bool]$gpuRes.rebootRequired
            adapters       = @($gpuRes.adapters)
        } -Messages @($gpuRes.failed)
    }
    elseif ($Mode -eq 'Remove') {
        if (-not (Test-Path -LiteralPath $markerKey)) {
            New-Item -Path $markerKey -Force | Out-Null
        }
        Set-ItemProperty -Path $markerKey -Name 'GpuRestartEnabled' -Type DWord -Value 0
        Remove-ItemProperty -Path $markerKey -Name 'LastGpuRestart' -ErrorAction SilentlyContinue
        Remove-ItemProperty -Path $markerKey -Name 'LastGpuRestartResult' -ErrorAction SilentlyContinue
        Write-Result -Id 'cleanup_gpu_restart' -Status 'ok' -Summary 'Startup GPU restart disabled' -Data @{} -Messages @()
    }
} catch {
    Write-Result -Id 'cleanup_gpu_restart' -Status 'error' -Summary 'GPU restart action failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
