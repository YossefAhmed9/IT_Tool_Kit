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
    Write-Result -Id 'cleanup_lockscreen' -Status 'needs_admin' -Summary 'Admin required' -Data @{} -Messages @('ADMIN-LOCKED')
    exit 0
}

$tkRoot = Get-ToolkitRoot
$extRoot = [string]$env:PORTABLE_EXECUTABLE_DIR
$destDir = Get-LabCleanupDir
$destImg = Join-Path $destDir 'lockscreen.jpg'
$polKey = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Personalization'
$cspKey = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\PersonalizationCSP'
$cloudKey = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\CloudContent'
$markerKey = Get-LabCleanupMarkerKey

try {
    $resolved = Resolve-LabImageSource -Kind 'lockscreen' -ToolkitRoot $tkRoot -ExternalRoot $extRoot

    if ($Mode -eq 'Check') {
        $val = (Get-ItemProperty -Path $polKey -Name 'LockScreenImage' -ErrorAction SilentlyContinue).LockScreenImage
        $registered = ($val -eq $destImg)
        $intact = $registered -and (Test-Path -LiteralPath $destImg -PathType Leaf)
        $mb = if ($registered) {
            $m = Get-LabCleanupManagedBy
            if ($m -eq 'None') { 'Other' } else { $m }
        } else { 'None' }
        $assetExists = [bool]$resolved.found
        $lastResult = if (-not $resolved.found -and -not $intact) {
            'Missing campus and default Windows wallpaper'
        } elseif ($resolved.isFallback) {
            if ($intact) { 'ok (default Windows wallpaper)' } else { 'Fallback ready: default Windows wallpaper' }
        } else {
            'ok'
        }
        Write-Result -Id 'cleanup_lockscreen' -Status 'ok' -Summary 'Lock screen check complete' -Data @{
            appliedNow    = [bool]$intact
            assetExists   = [bool]$assetExists
            usingFallback = [bool]$resolved.isFallback
            source        = [string]$resolved.source
            sourcePath    = [string]$resolved.path
            persistence   = @{ registered = [bool]$registered; intact = [bool]$intact; mechanism = 'RegistryPolicy'; details = [string]$val }
            managedBy     = $mb
            lastRun       = (Get-Date).ToString('o')
            lastResult    = $lastResult
            version       = '1.1.0'
        } -Messages @()
    }
    elseif ($Mode -eq 'Apply' -or $Mode -eq 'Persist') {
        if (-not $resolved.found) {
            Write-Result -Id 'cleanup_lockscreen' -Status 'fail' -Summary 'Missing campus and default Windows wallpaper' -Data @{} -Messages @("Place lockscreen.jpg in $(Join-Path $tkRoot 'assets\campus\lockscreen.jpg')")
            exit 0
        }
        New-Item -ItemType Directory -Force -Path $destDir | Out-Null
        $null = Copy-FileIfDifferent -Source $resolved.path -Destination $destImg

        New-Item -Path $polKey -Force | Out-Null
        Set-ItemProperty -Path $polKey -Name 'LockScreenImage' -Value $destImg
        Set-ItemProperty -Path $polKey -Name 'NoLockScreenSlideshow' -Type DWord -Value 1

        New-Item -Path $cspKey -Force | Out-Null
        Set-ItemProperty -Path $cspKey -Name 'LockScreenImageStatus' -Type DWord -Value 1
        Set-ItemProperty -Path $cspKey -Name 'LockScreenImagePath' -Value $destImg
        Set-ItemProperty -Path $cspKey -Name 'LockScreenImageUrl' -Value $destImg

        New-Item -Path $cloudKey -Force | Out-Null
        Set-ItemProperty -Path $cloudKey -Name 'DisableWindowsSpotlightFeatures' -Type DWord -Value 1

        Set-AllUsersSpotlightLockBlock

        if ($Mode -eq 'Persist') {
            Set-LabCleanupMarker
            Set-ItemProperty -Path $markerKey -Name 'LockScreenSource' -Value ([string]$resolved.source)
        }

        $srcDesc = if ($resolved.isFallback) { 'default Windows wallpaper fallback' } else { 'campus lock screen' }
        Write-Result -Id 'cleanup_lockscreen' -Status 'ok' -Summary "Lock screen $Mode succeeded ($srcDesc)" -Data @{
            usingFallback = [bool]$resolved.isFallback
            source        = [string]$resolved.source
            sourcePath    = [string]$resolved.path
        } -Messages @()
    }
    elseif ($Mode -eq 'Remove') {
        Remove-ItemProperty -Path $polKey -Name 'LockScreenImage' -ErrorAction SilentlyContinue
        Remove-ItemProperty -Path $polKey -Name 'NoLockScreenSlideshow' -ErrorAction SilentlyContinue
        Remove-ItemProperty -Path $cspKey -Name 'LockScreenImageStatus' -ErrorAction SilentlyContinue
        Remove-ItemProperty -Path $cspKey -Name 'LockScreenImagePath' -ErrorAction SilentlyContinue
        Remove-ItemProperty -Path $cspKey -Name 'LockScreenImageUrl' -ErrorAction SilentlyContinue
        Remove-ItemProperty -Path $cloudKey -Name 'DisableWindowsSpotlightFeatures' -ErrorAction SilentlyContinue
        Set-AllUsersSpotlightLockBlock -Remove
        Write-Result -Id 'cleanup_lockscreen' -Status 'ok' -Summary 'Lock screen policy removed' -Data @{} -Messages @()
    }
} catch {
    Write-Result -Id 'cleanup_lockscreen' -Status 'error' -Summary 'Lock screen action failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
