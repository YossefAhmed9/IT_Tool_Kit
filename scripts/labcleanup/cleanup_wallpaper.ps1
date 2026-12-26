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
    Write-Result -Id 'cleanup_wallpaper' -Status 'needs_admin' -Summary 'Admin required' -Data @{} -Messages @('ADMIN-LOCKED')
    exit 0
}

$tkRoot = Get-ToolkitRoot
$extRoot = [string]$env:PORTABLE_EXECUTABLE_DIR
$destDir = Get-LabCleanupDir
$destImg = Join-Path $destDir 'wallpaper.jpg'
$polKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\System'
$cspKey = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\PersonalizationCSP'
$markerKey = Get-LabCleanupMarkerKey

try {
    $resolved = Resolve-LabImageSource -Kind 'wallpaper' -ToolkitRoot $tkRoot -ExternalRoot $extRoot

    if ($Mode -eq 'Check') {
        $polVal = (Get-ItemProperty -Path $polKey -Name 'Wallpaper' -ErrorAction SilentlyContinue).Wallpaper
        $cspVal = (Get-ItemProperty -Path $cspKey -Name 'DesktopImagePath' -ErrorAction SilentlyContinue).DesktopImagePath
        $registered = ($polVal -eq $destImg) -or ($cspVal -eq $destImg)
        $intact = $registered -and (Test-Path -LiteralPath $destImg -PathType Leaf)
        $currDeskVal = (Get-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name 'WallPaper' -ErrorAction SilentlyContinue).WallPaper
        $appliedNow = $intact -or ($currDeskVal -eq $destImg)
        $mb = if ($appliedNow -or $registered) {
            $m = Get-LabCleanupManagedBy
            if ($m -eq 'None') { 'Other' } else { $m }
        } else { 'None' }
        $assetExists = [bool]$resolved.found
        $lastResult = if (-not $resolved.found -and -not $appliedNow) {
            'Missing campus and default Windows wallpaper'
        } elseif ($resolved.isFallback) {
            if ($appliedNow) { 'ok (default Windows wallpaper)' } else { 'Fallback ready: default Windows wallpaper' }
        } else {
            'ok'
        }
        Write-Result -Id 'cleanup_wallpaper' -Status 'ok' -Summary 'Wallpaper check complete' -Data @{
            appliedNow    = [bool]$appliedNow
            assetExists   = [bool]$assetExists
            usingFallback = [bool]$resolved.isFallback
            source        = [string]$resolved.source
            sourcePath    = [string]$resolved.path
            persistence   = @{ registered = [bool]$registered; intact = [bool]$intact; mechanism = 'RegistryPolicy'; details = [string]$(if ($polVal) { $polVal } else { $cspVal }) }
            managedBy     = $mb
            lastRun       = (Get-Date).ToString('o')
            lastResult    = $lastResult
            version       = '1.1.0'
        } -Messages @()
    }
    elseif ($Mode -eq 'Apply' -or $Mode -eq 'Persist') {
        if (-not $resolved.found) {
            Write-Result -Id 'cleanup_wallpaper' -Status 'fail' -Summary 'Missing campus and default Windows wallpaper' -Data @{} -Messages @("Place wallpaper.jpg in $(Join-Path $tkRoot 'assets\campus\wallpaper.jpg')")
            exit 0
        }
        New-Item -ItemType Directory -Force -Path $destDir | Out-Null
        $null = Copy-FileIfDifferent -Source $resolved.path -Destination $destImg

        Set-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name 'WallPaper' -Value $destImg
        Set-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name 'WallpaperStyle' -Value '10'
        Set-ItemProperty -Path 'HKCU:\Control Panel\Desktop' -Name 'TileWallpaper' -Value '0'

        if ($Mode -eq 'Persist') {
            New-Item -Path $polKey -Force | Out-Null
            Set-ItemProperty -Path $polKey -Name 'Wallpaper' -Value $destImg
            Set-ItemProperty -Path $polKey -Name 'WallpaperStyle' -Value '10'

            New-Item -Path $cspKey -Force | Out-Null
            Set-ItemProperty -Path $cspKey -Name 'DesktopImageStatus' -Type DWord -Value 1
            Set-ItemProperty -Path $cspKey -Name 'DesktopImagePath' -Value $destImg
            Set-ItemProperty -Path $cspKey -Name 'DesktopImageUrl' -Value $destImg

            Set-AllUsersWallpaperRegistry -ImagePath $destImg -Persist
            Set-LabCleanupMarker
            Set-ItemProperty -Path $markerKey -Name 'WallpaperSource' -Value ([string]$resolved.source)
        }

        $null = Invoke-RefreshDesktopWallpaper -ImagePath $destImg
        $srcDesc = if ($resolved.isFallback) { 'default Windows wallpaper fallback' } else { 'campus wallpaper' }
        Write-Result -Id 'cleanup_wallpaper' -Status 'ok' -Summary "Wallpaper $Mode succeeded ($srcDesc)" -Data @{
            usingFallback = [bool]$resolved.isFallback
            source        = [string]$resolved.source
            sourcePath    = [string]$resolved.path
        } -Messages @()
    }
    elseif ($Mode -eq 'Remove') {
        Remove-ItemProperty -Path $polKey -Name 'Wallpaper' -ErrorAction SilentlyContinue
        Remove-ItemProperty -Path $polKey -Name 'WallpaperStyle' -ErrorAction SilentlyContinue
        Remove-ItemProperty -Path $cspKey -Name 'DesktopImageStatus' -ErrorAction SilentlyContinue
        Remove-ItemProperty -Path $cspKey -Name 'DesktopImagePath' -ErrorAction SilentlyContinue
        Remove-ItemProperty -Path $cspKey -Name 'DesktopImageUrl' -ErrorAction SilentlyContinue
        Set-AllUsersWallpaperRegistry -Remove
        $null = Invoke-RefreshDesktopWallpaper -ImagePath ''
        Write-Result -Id 'cleanup_wallpaper' -Status 'ok' -Summary 'Wallpaper policy removed' -Data @{} -Messages @()
    }
} catch {
    Write-Result -Id 'cleanup_wallpaper' -Status 'error' -Summary 'Wallpaper action failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
