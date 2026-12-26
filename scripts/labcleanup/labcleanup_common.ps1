function Get-LabCleanupDir {
    return 'C:\ProgramData\LabCleanup'
}

function Get-LabCleanupMarkerKey {
    return 'HKLM:\SOFTWARE\LabCleanup'
}

function Get-LabCleanupManagedBy {
    try {
        $markerKey = Get-LabCleanupMarkerKey
        $item = Get-ItemProperty -Path $markerKey -Name 'ManagedBy' -ErrorAction SilentlyContinue
        if ($null -ne $item -and $item.ManagedBy -eq 'ITToolkit') {
            return 'ITToolkit'
        }
    } catch {}
    return 'None'
}

function Set-LabCleanupMarker {
    $markerKey = Get-LabCleanupMarkerKey
    if (-not (Test-Path -LiteralPath $markerKey)) {
        New-Item -Path $markerKey -Force | Out-Null
    }
    Set-ItemProperty -Path $markerKey -Name 'Version' -Value '1.1.0'
    Set-ItemProperty -Path $markerKey -Name 'AppliedOn' -Value (Get-Date).ToString('o')
    Set-ItemProperty -Path $markerKey -Name 'ManagedBy' -Value 'ITToolkit'
}

function Copy-FileIfDifferent {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Source,
        [Parameter(Mandatory = $true)]
        [string]$Destination
    )
    $parent = Split-Path -Parent $Destination
    if (-not [string]::IsNullOrWhiteSpace($parent) -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Force -Path $parent | Out-Null
    }
    $srcNorm = [System.IO.Path]::GetFullPath($Source)
    $dstNorm = [System.IO.Path]::GetFullPath($Destination)
    if ($srcNorm.Equals($dstNorm, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $false
    }
    Copy-Item -LiteralPath $srcNorm -Destination $dstNorm -Force
    return $true
}

function Get-DefaultWindowsWallpaperPath {
    param(
        [string]$WindowsWebRoot = ''
    )
    if ([string]::IsNullOrWhiteSpace($WindowsWebRoot)) {
        $sysRoot = if ($env:SystemRoot) { $env:SystemRoot } else { 'C:\Windows' }
        $WindowsWebRoot = Join-Path $sysRoot 'Web'
    }

    $testNonEmpty = {
        param([string]$Candidate)
        if ([string]::IsNullOrWhiteSpace($Candidate)) { return $false }
        try {
            if (Test-Path -LiteralPath $Candidate -PathType Leaf) {
                $fi = Get-Item -LiteralPath $Candidate -ErrorAction SilentlyContinue
                return ($null -ne $fi -and $fi.Length -gt 0)
            }
        } catch {}
        return $false
    }

    # 1. Standard default Windows wallpaper
    $p1 = Join-Path $WindowsWebRoot 'Wallpaper\Windows\img0.jpg'
    if (& $testNonEmpty $p1) { return $p1 }

    # 2. 4K UHD default wallpaper
    $p2 = Join-Path $WindowsWebRoot '4K\Wallpaper\Windows\img0_3840x2160.jpg'
    if (& $testNonEmpty $p2) { return $p2 }

    # 3. Largest img0_*.jpg under 4K\Wallpaper\Windows
    $dir4k = Join-Path $WindowsWebRoot '4K\Wallpaper\Windows'
    if (Test-Path -LiteralPath $dir4k -PathType Container) {
        $largest = Get-ChildItem -LiteralPath $dir4k -Filter 'img0_*.jpg' -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Length -gt 0 } |
            Sort-Object Length -Descending |
            Select-Object -First 1
        if ($null -ne $largest) { return $largest.FullName }
    }

    # 4. First .jpg or .png under Wallpaper\Windows
    $dirWin = Join-Path $WindowsWebRoot 'Wallpaper\Windows'
    if (Test-Path -LiteralPath $dirWin -PathType Container) {
        $firstWin = Get-ChildItem -LiteralPath $dirWin -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Length -gt 0 -and ($_.Extension -eq '.jpg' -or $_.Extension -eq '.png') } |
            Sort-Object Name |
            Select-Object -First 1
        if ($null -ne $firstWin) { return $firstWin.FullName }
    }

    # 5. Default Windows screen image
    $p5 = Join-Path $WindowsWebRoot 'Screen\img100.jpg'
    if (& $testNonEmpty $p5) { return $p5 }

    # 6. First .jpg or .png recursively under Wallpaper
    $dirWall = Join-Path $WindowsWebRoot 'Wallpaper'
    if (Test-Path -LiteralPath $dirWall -PathType Container) {
        $firstAny = Get-ChildItem -LiteralPath $dirWall -Recurse -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Length -gt 0 -and ($_.Extension -eq '.jpg' -or $_.Extension -eq '.png') } |
            Sort-Object FullName |
            Select-Object -First 1
        if ($null -ne $firstAny) { return $firstAny.FullName }
    }

    return ''
}

function Resolve-LabImageSource {
    param(
        [Parameter(Mandatory = $true)]
        [ValidateSet('wallpaper', 'lockscreen')]
        [string]$Kind,
        [string]$ToolkitRoot = '',
        [string]$ExternalRoot = '',
        [string]$WindowsWebRoot = ''
    )

    $candidates = @()
    if (-not [string]::IsNullOrWhiteSpace($ExternalRoot)) {
        $candidates += (Join-Path $ExternalRoot "assets\campus\$Kind.jpg")
        $candidates += (Join-Path $ExternalRoot "assets\campus\$Kind.png")
    }
    if (-not [string]::IsNullOrWhiteSpace($ToolkitRoot)) {
        $candidates += (Join-Path $ToolkitRoot "assets\campus\$Kind.jpg")
        $candidates += (Join-Path $ToolkitRoot "assets\campus\$Kind.png")
    }

    foreach ($cand in $candidates) {
        try {
            if (Test-Path -LiteralPath $cand -PathType Leaf) {
                $fi = Get-Item -LiteralPath $cand -ErrorAction SilentlyContinue
                if ($null -ne $fi -and $fi.Length -gt 0) {
                    return @{
                        found      = $true
                        path       = $fi.FullName
                        source     = 'campus'
                        isFallback = $false
                    }
                }
            }
        } catch {}
    }

    $fallback = Get-DefaultWindowsWallpaperPath -WindowsWebRoot $WindowsWebRoot
    if (-not [string]::IsNullOrWhiteSpace($fallback)) {
        return @{
            found      = $true
            path       = $fallback
            source     = 'windows_default'
            isFallback = $true
        }
    }

    return @{
        found      = $false
        path       = ''
        source     = 'none'
        isFallback = $true
    }
}

function Invoke-RefreshDesktopWallpaper {
    param(
        [string]$ImagePath = ''
    )
    try {
        if ([System.Diagnostics.Process]::GetCurrentProcess().SessionId -le 0) {
            return $false
        }
    } catch {
        return $false
    }

    try {
        if (-not ('LabCleanupWin32' -as [type])) {
            Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class LabCleanupWin32
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool SystemParametersInfoW(uint uiAction, uint uiParam, string pvParam, uint fWinIni);
}
'@
        }
        $SPI_SETDESKWALLPAPER = [uint32]0x0014
        $SPIF_UPDATEINIFILE_SENDCHANGE = [uint32]0x03
        $ok = [LabCleanupWin32]::SystemParametersInfoW($SPI_SETDESKWALLPAPER, [uint32]0, $ImagePath, $SPIF_UPDATEINIFILE_SENDCHANGE)
        if ($ok) { return $true }
    } catch {}

    $prevEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        & RUNDLL32.EXE user32.dll,UpdatePerUserSystemParameters 1, True 2>&1 | Out-Null
        return $true
    } catch {
        return $false
    } finally {
        $ErrorActionPreference = $prevEap
    }
}

function Invoke-RegExe {
    param(
        [Parameter(Mandatory = $true)]
        [string[]]$Arguments
    )
    $prevEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        & reg.exe @Arguments 2>&1 | Out-Null
        return $LASTEXITCODE
    } catch {
        return -1
    } finally {
        $ErrorActionPreference = $prevEap
    }
}

function Set-AllUsersWallpaperRegistry {
    param(
        [string]$ImagePath = '',
        [switch]$Persist,
        [switch]$Remove
    )

    $applyHive = {
        param([string]$RootPrefix, [string]$ProfilePath)
        if ($Remove) {
            $null = Invoke-RegExe @('delete', "$RootPrefix\Software\Microsoft\Windows\CurrentVersion\Policies\System", '/v', 'Wallpaper', '/f')
            $null = Invoke-RegExe @('delete', "$RootPrefix\Software\Microsoft\Windows\CurrentVersion\Policies\System", '/v', 'WallpaperStyle', '/f')
        } else {
            if ([string]::IsNullOrWhiteSpace($ImagePath)) { return }
            $null = Invoke-RegExe @('add', "$RootPrefix\Control Panel\Desktop", '/v', 'WallPaper', '/t', 'REG_SZ', '/d', $ImagePath, '/f')
            $null = Invoke-RegExe @('add', "$RootPrefix\Control Panel\Desktop", '/v', 'WallpaperStyle', '/t', 'REG_SZ', '/d', '10', '/f')
            $null = Invoke-RegExe @('add', "$RootPrefix\Control Panel\Desktop", '/v', 'TileWallpaper', '/t', 'REG_SZ', '/d', '0', '/f')
            if ($Persist) {
                $null = Invoke-RegExe @('add', "$RootPrefix\Software\Microsoft\Windows\CurrentVersion\Policies\System", '/v', 'Wallpaper', '/t', 'REG_SZ', '/d', $ImagePath, '/f')
                $null = Invoke-RegExe @('add', "$RootPrefix\Software\Microsoft\Windows\CurrentVersion\Policies\System", '/v', 'WallpaperStyle', '/t', 'REG_SZ', '/d', '10', '/f')
            }
        }
    }

    $clearOfflineThemeCache = {
        param([string]$ProfilePath)
        if ([string]::IsNullOrWhiteSpace($ProfilePath)) { return }
        $themesDir = Join-Path $ProfilePath 'AppData\Roaming\Microsoft\Windows\Themes'
        $transcoded = Join-Path $themesDir 'TranscodedWallpaper'
        try {
            if (Test-Path -LiteralPath $transcoded -PathType Leaf) {
                Remove-Item -LiteralPath $transcoded -Force -ErrorAction SilentlyContinue
            }
        } catch {}
        $cachedDir = Join-Path $themesDir 'CachedFiles'
        try {
            if (Test-Path -LiteralPath $cachedDir -PathType Container) {
                Get-ChildItem -LiteralPath $cachedDir -File -ErrorAction SilentlyContinue | ForEach-Object {
                    Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
                }
            }
        } catch {}
    }

    $profileListKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList'
    $profiles = @()
    try {
        $profiles = @(Get-ChildItem -Path $profileListKey -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^S-1-5-21-' })
    } catch {}

    foreach ($p in $profiles) {
        $sid = $p.PSChildName
        try {
            $profProps = Get-ItemProperty -Path $p.PSPath -Name 'ProfileImagePath' -ErrorAction SilentlyContinue
            $profilePath = if ($null -ne $profProps -and $profProps.ProfileImagePath) {
                [Environment]::ExpandEnvironmentVariables([string]$profProps.ProfileImagePath)
            } else { '' }

            if (Test-Path -Path "Registry::HKEY_USERS\$sid") {
                & $applyHive "HKU\$sid" $profilePath
            } elseif (-not [string]::IsNullOrWhiteSpace($profilePath)) {
                $ntuser = Join-Path $profilePath 'NTUSER.DAT'
                if (Test-Path -LiteralPath $ntuser -PathType Leaf) {
                    $null = Invoke-RegExe @('unload', 'HKU\LabCleanupTemp')
                    $loaded = $false
                    try {
                        $rc = Invoke-RegExe @('load', 'HKU\LabCleanupTemp', $ntuser)
                        if ($rc -eq 0) {
                            $loaded = $true
                            & $applyHive 'HKU\LabCleanupTemp' $profilePath
                            if (-not $Remove) {
                                & $clearOfflineThemeCache $profilePath
                            }
                        }
                    } finally {
                        if ($loaded) {
                            $null = Invoke-RegExe @('unload', 'HKU\LabCleanupTemp')
                        }
                    }
                }
            }
        } catch {}
    }

    # Default user profile template (C:\Users\Default\NTUSER.DAT)
    try {
        $defaultNtuser = 'C:\Users\Default\NTUSER.DAT'
        if (Test-Path -LiteralPath $defaultNtuser -PathType Leaf) {
            $null = Invoke-RegExe @('unload', 'HKU\LabCleanupTemp')
            $loaded = $false
            try {
                $rc = Invoke-RegExe @('load', 'HKU\LabCleanupTemp', $defaultNtuser)
                if ($rc -eq 0) {
                    $loaded = $true
                    & $applyHive 'HKU\LabCleanupTemp' 'C:\Users\Default'
                    if (-not $Remove) {
                        & $clearOfflineThemeCache 'C:\Users\Default'
                    }
                }
            } finally {
                if ($loaded) {
                    $null = Invoke-RegExe @('unload', 'HKU\LabCleanupTemp')
                }
            }
        }
    } catch {}
}

function Set-AllUsersSpotlightLockBlock {
    param(
        [switch]$Remove
    )

    $applyCdm = {
        param([string]$RootPrefix)
        $sub = "$RootPrefix\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager"
        if ($Remove) {
            $null = Invoke-RegExe @('delete', $sub, '/v', 'RotatingLockScreenEnabled', '/f')
            $null = Invoke-RegExe @('delete', $sub, '/v', 'RotatingLockScreenOverlayEnabled', '/f')
        } else {
            $null = Invoke-RegExe @('add', $sub, '/v', 'RotatingLockScreenEnabled', '/t', 'REG_DWORD', '/d', '0', '/f')
            $null = Invoke-RegExe @('add', $sub, '/v', 'RotatingLockScreenOverlayEnabled', '/t', 'REG_DWORD', '/d', '0', '/f')
        }
    }

    try { & $applyCdm 'HKCU' } catch {}

    try {
        $loadedSids = @(Get-ChildItem -Path 'Registry::HKEY_USERS' -ErrorAction SilentlyContinue |
            Where-Object { $_.PSChildName -match '^S-1-5-21-' -and $_.PSChildName -notmatch '_Classes$' } |
            ForEach-Object { $_.PSChildName })
        foreach ($sid in $loadedSids) {
            try { & $applyCdm "HKU\$sid" } catch {}
        }
    } catch {}
}

function Get-LabDisplayAdapters {
    $result = @()
    try {
        $devices = @(Get-PnpDevice -Class Display -PresentOnly -ErrorAction SilentlyContinue)
        foreach ($d in $devices) {
            $name = [string]$d.FriendlyName
            $inst = [string]$d.InstanceId
            if ($name -match 'Remote Display|RDPUDD|Mirror|Indirect Display') { continue }
            if ($inst -match '^(SWD\\|ROOT\\RDP)') { continue }
            $prob = ''
            try {
                if ($null -ne $d.Problem) { $prob = [string]$d.Problem }
            } catch {}
            $result += [ordered]@{
                friendlyName = $name
                instanceId   = $inst
                status       = [string]$d.Status
                problem      = $prob
            }
        }
    } catch {}
    return @($result)
}

function Restart-LabDisplayAdapters {
    $adapters = @(Get-LabDisplayAdapters)
    if ($adapters.Count -eq 0) {
        return @{
            ok             = $true
            restarted      = @()
            rebootRequired = $false
            failed         = @()
            adapters       = @()
            summary        = 'No physical display adapters detected'
        }
    }

    $restarted = @()
    $failed = @()
    $rebootRequired = $false
    $prevEap = $ErrorActionPreference

    foreach ($dev in $adapters) {
        $id = [string]$dev.instanceId
        $name = [string]$dev.friendlyName
        if ([string]::IsNullOrWhiteSpace($id)) {
            $failed += "$name (missing InstanceId)"
            continue
        }

        $code = -1
        try {
            $ErrorActionPreference = 'Continue'
            & pnputil.exe /restart-device "$id" 2>&1 | Out-Null
            $code = $LASTEXITCODE
        } catch {
            $code = -1
        } finally {
            $ErrorActionPreference = $prevEap
        }

        if ($code -eq 0) {
            $restarted += "$name (pnputil)"
        } elseif ($code -eq 3010) {
            $rebootRequired = $true
            $restarted += "$name (reboot required)"
        } else {
            try {
                try {
                    Disable-PnpDevice -InstanceId $id -Confirm:$false -ErrorAction Stop
                    Start-Sleep -Milliseconds 1500
                } finally {
                    Enable-PnpDevice -InstanceId $id -Confirm:$false -ErrorAction SilentlyContinue
                }
                $restarted += "$name (disable/enable)"
            } catch {
                $failed += "$name ($($_.Exception.Message))"
            }
        }

        # Safety post-check: ensure adapter is never left disabled/error if recoverable
        Start-Sleep -Milliseconds 1000
        try {
            $after = Get-PnpDevice -InstanceId $id -ErrorAction SilentlyContinue
            if ($null -ne $after -and [string]$after.Status -ne 'OK') {
                Enable-PnpDevice -InstanceId $id -Confirm:$false -ErrorAction SilentlyContinue
            }
        } catch {}
    }

    $finalAdapters = @(Get-LabDisplayAdapters)
    $ok = ($failed.Count -eq 0)
    $summary = if ($rebootRequired) {
        "Restarted $($restarted.Count) adapter(s) (reboot required to finish)"
    } elseif ($ok) {
        "Restarted $($restarted.Count) display adapter(s)"
    } else {
        "Restarted $($restarted.Count) adapter(s), $($failed.Count) failed"
    }

    return @{
        ok             = [bool]$ok
        restarted      = @($restarted)
        rebootRequired = [bool]$rebootRequired
        failed         = @($failed)
        adapters       = @($finalAdapters)
        summary        = $summary
    }
}

function Register-LabStartupTask {
    param(
        [Parameter(Mandatory = $true)]
        [string]$ToolkitRoot,
        [string]$ExternalRoot = '',
        [switch]$Persist
    )

    $taskName = 'LabCleanup-Startup'
    $destDir = Get-LabCleanupDir
    $recycleDir = Join-Path $destDir 'Recycle'
    $runnerSrc = Join-Path $ToolkitRoot 'scripts\labcleanup\labcleanup_startup_runner.ps1'
    $runnerDest = Join-Path $destDir 'run_startup.ps1'
    $markerKey = Get-LabCleanupMarkerKey

    if (-not (Test-Path -LiteralPath $runnerSrc -PathType Leaf)) {
        throw "Missing startup runner template: $runnerSrc"
    }

    New-Item -ItemType Directory -Force -Path $destDir | Out-Null
    New-Item -ItemType Directory -Force -Path $recycleDir | Out-Null

    # Copy allowed desktop items catalog so startup task has no USB dependency
    $allowedSrc = Join-Path $ToolkitRoot 'catalog\cleanup_allowed_items.json'
    $allowedDest = Join-Path $destDir 'cleanup_allowed_items.json'
    if (Test-Path -LiteralPath $allowedSrc -PathType Leaf) {
        $null = Copy-FileIfDifferent -Source $allowedSrc -Destination $allowedDest
    }

    # Stage wallpaper and lockscreen images if missing or campus image is supplied
    foreach ($kind in @('wallpaper', 'lockscreen')) {
        $destImg = Join-Path $destDir "$kind.jpg"
        $resolved = Resolve-LabImageSource -Kind $kind -ToolkitRoot $ToolkitRoot -ExternalRoot $ExternalRoot
        $destMissingOrEmpty = $true
        if (Test-Path -LiteralPath $destImg -PathType Leaf) {
            $fi = Get-Item -LiteralPath $destImg -ErrorAction SilentlyContinue
            if ($null -ne $fi -and $fi.Length -gt 0) { $destMissingOrEmpty = $false }
        }
        if ($resolved.found -and ($destMissingOrEmpty -or $resolved.source -eq 'campus')) {
            $null = Copy-FileIfDifferent -Source $resolved.path -Destination $destImg
        }
    }

    # Deploy standalone startup runner script
    $null = Copy-FileIfDifferent -Source $runnerSrc -Destination $runnerDest

    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$runnerDest`""
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew
    $desc = 'IT Toolkit Lab Cleanup: resets wallpaper, lockscreen, desktop, power settings, and restarts GPU on every startup.'
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description $desc -Force | Out-Null

    if (-not (Test-Path -LiteralPath $markerKey)) {
        New-Item -Path $markerKey -Force | Out-Null
    }
    $existingGpu = Get-ItemProperty -Path $markerKey -Name 'GpuRestartEnabled' -ErrorAction SilentlyContinue
    if ($null -eq $existingGpu -or $null -eq $existingGpu.GpuRestartEnabled) {
        Set-ItemProperty -Path $markerKey -Name 'GpuRestartEnabled' -Type DWord -Value 1
    }

    if ($Persist) {
        Set-LabCleanupMarker
    }
}
