param(
    [string]$DataDir = 'C:\ProgramData\LabCleanup',
    [string]$WindowsWebRoot = '',
    [string[]]$DesktopPathsOverride = @(),
    [switch]$SkipRegistry,
    [switch]$SkipPowerCfg,
    [switch]$SkipExplorer,
    [switch]$SkipGpuRestart
)

$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

if (-not (Test-Path -LiteralPath $DataDir)) {
    New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
}

$logFile = Join-Path $DataDir 'startup.log'
$warnings = New-Object System.Collections.Generic.List[string]

function Write-StartupLog {
    param([string]$Message)
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $Message"
    try {
        Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
    } catch {}
}

# Rotate startup.log if over 256 KB
try {
    if (Test-Path -LiteralPath $logFile -PathType Leaf) {
        $li = Get-Item -LiteralPath $logFile -ErrorAction SilentlyContinue
        if ($null -ne $li -and $li.Length -gt 262144) {
            $tail = @(Get-Content -LiteralPath $logFile -Tail 500 -ErrorAction SilentlyContinue)
            Set-Content -LiteralPath $logFile -Value $tail -Encoding UTF8 -ErrorAction SilentlyContinue
        }
    }
} catch {}

Write-StartupLog '=== LabCleanup startup runner begin ==='

function Get-DefaultWindowsWallpaperInline {
    param([string]$WebRoot = '')
    if ([string]::IsNullOrWhiteSpace($WebRoot)) {
        $sysRoot = if ($env:SystemRoot) { $env:SystemRoot } else { 'C:\Windows' }
        $WebRoot = Join-Path $sysRoot 'Web'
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

    $p1 = Join-Path $WebRoot 'Wallpaper\Windows\img0.jpg'
    if (& $testNonEmpty $p1) { return $p1 }

    $p2 = Join-Path $WebRoot '4K\Wallpaper\Windows\img0_3840x2160.jpg'
    if (& $testNonEmpty $p2) { return $p2 }

    $dir4k = Join-Path $WebRoot '4K\Wallpaper\Windows'
    if (Test-Path -LiteralPath $dir4k -PathType Container) {
        $largest = Get-ChildItem -LiteralPath $dir4k -Filter 'img0_*.jpg' -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Length -gt 0 } |
            Sort-Object Length -Descending |
            Select-Object -First 1
        if ($null -ne $largest) { return $largest.FullName }
    }

    $dirWin = Join-Path $WebRoot 'Wallpaper\Windows'
    if (Test-Path -LiteralPath $dirWin -PathType Container) {
        $firstWin = Get-ChildItem -LiteralPath $dirWin -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Length -gt 0 -and ($_.Extension -eq '.jpg' -or $_.Extension -eq '.png') } |
            Sort-Object Name |
            Select-Object -First 1
        if ($null -ne $firstWin) { return $firstWin.FullName }
    }

    $p5 = Join-Path $WebRoot 'Screen\img100.jpg'
    if (& $testNonEmpty $p5) { return $p5 }

    $dirWall = Join-Path $WebRoot 'Wallpaper'
    if (Test-Path -LiteralPath $dirWall -PathType Container) {
        $firstAny = Get-ChildItem -LiteralPath $dirWall -Recurse -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Length -gt 0 -and ($_.Extension -eq '.jpg' -or $_.Extension -eq '.png') } |
            Sort-Object FullName |
            Select-Object -First 1
        if ($null -ne $firstAny) { return $firstAny.FullName }
    }

    return ''
}

function Invoke-RegExeInline {
    param([string[]]$Arguments)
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

function Get-LabDisplayAdaptersInline {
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

function Restart-LabDisplayAdaptersInline {
    $adapters = @(Get-LabDisplayAdaptersInline)
    if ($adapters.Count -eq 0) {
        return @{
            ok             = $true
            restarted      = @()
            rebootRequired = $false
            failed         = @()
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

        Start-Sleep -Milliseconds 1000
        try {
            $after = Get-PnpDevice -InstanceId $id -ErrorAction SilentlyContinue
            if ($null -ne $after -and [string]$after.Status -ne 'OK') {
                Enable-PnpDevice -InstanceId $id -Confirm:$false -ErrorAction SilentlyContinue
            }
        } catch {}
    }

    $ok = ($failed.Count -eq 0)
    $summary = if ($rebootRequired) {
        "Restarted $($restarted.Count) adapter(s) (reboot required)"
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
        summary        = $summary
    }
}

# 1. Stage / self-heal wallpaper and lockscreen images from default Windows wallpaper if missing
$wallpaperDest = Join-Path $DataDir 'wallpaper.jpg'
$lockscreenDest = Join-Path $DataDir 'lockscreen.jpg'
$defaultWall = Get-DefaultWindowsWallpaperInline -WebRoot $WindowsWebRoot

foreach ($imgTarget in @(
    @{ Label = 'wallpaper'; Path = $wallpaperDest },
    @{ Label = 'lockscreen'; Path = $lockscreenDest }
)) {
    $needsSeed = $true
    try {
        if (Test-Path -LiteralPath $imgTarget.Path -PathType Leaf) {
            $fi = Get-Item -LiteralPath $imgTarget.Path -ErrorAction SilentlyContinue
            if ($null -ne $fi -and $fi.Length -gt 0) { $needsSeed = $false }
        }
    } catch {}

    if ($needsSeed) {
        if (-not [string]::IsNullOrWhiteSpace($defaultWall)) {
            try {
                Copy-Item -LiteralPath $defaultWall -Destination $imgTarget.Path -Force -ErrorAction Stop
                Write-StartupLog "Seeded missing $($imgTarget.Label).jpg from default Windows wallpaper: $defaultWall"
            } catch {
                $msg = "Failed to copy default wallpaper to $($imgTarget.Path): $($_.Exception.Message)"
                $warnings.Add($msg)
                Write-StartupLog "WARN: $msg"
            }
        } else {
            $msg = "No $($imgTarget.Label).jpg and no default Windows wallpaper found"
            $warnings.Add($msg)
            Write-StartupLog "WARN: $msg"
        }
    }
}

# 2. Apply wallpaper & lockscreen policies across machine and all user profiles
if (-not $SkipRegistry) {
    try {
        if (Test-Path -LiteralPath $lockscreenDest -PathType Leaf) {
            $polPers = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Personalization'
            if (-not (Test-Path -LiteralPath $polPers)) { New-Item -Path $polPers -Force | Out-Null }
            Set-ItemProperty -Path $polPers -Name 'LockScreenImage' -Value $lockscreenDest
            Set-ItemProperty -Path $polPers -Name 'NoLockScreenSlideshow' -Type DWord -Value 1

            $csp = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\PersonalizationCSP'
            if (-not (Test-Path -LiteralPath $csp)) { New-Item -Path $csp -Force | Out-Null }
            Set-ItemProperty -Path $csp -Name 'LockScreenImageStatus' -Type DWord -Value 1
            Set-ItemProperty -Path $csp -Name 'LockScreenImagePath' -Value $lockscreenDest
            Set-ItemProperty -Path $csp -Name 'LockScreenImageUrl' -Value $lockscreenDest

            $cloudPol = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\CloudContent'
            if (-not (Test-Path -LiteralPath $cloudPol)) { New-Item -Path $cloudPol -Force | Out-Null }
            Set-ItemProperty -Path $cloudPol -Name 'DisableWindowsSpotlightFeatures' -Type DWord -Value 1
            Write-StartupLog "Applied lock screen policy -> $lockscreenDest"
        }
    } catch {
        $msg = "Lock screen policy failed: $($_.Exception.Message)"
        $warnings.Add($msg)
        Write-StartupLog "WARN: $msg"
    }

    try {
        if (Test-Path -LiteralPath $wallpaperDest -PathType Leaf) {
            $csp = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\PersonalizationCSP'
            if (-not (Test-Path -LiteralPath $csp)) { New-Item -Path $csp -Force | Out-Null }
            Set-ItemProperty -Path $csp -Name 'DesktopImageStatus' -Type DWord -Value 1
            Set-ItemProperty -Path $csp -Name 'DesktopImagePath' -Value $wallpaperDest
            Set-ItemProperty -Path $csp -Name 'DesktopImageUrl' -Value $wallpaperDest

            $applyWallHive = {
                param([string]$RootPrefix)
                $null = Invoke-RegExeInline @('add', "$RootPrefix\Control Panel\Desktop", '/v', 'WallPaper', '/t', 'REG_SZ', '/d', $wallpaperDest, '/f')
                $null = Invoke-RegExeInline @('add', "$RootPrefix\Control Panel\Desktop", '/v', 'WallpaperStyle', '/t', 'REG_SZ', '/d', '10', '/f')
                $null = Invoke-RegExeInline @('add', "$RootPrefix\Control Panel\Desktop", '/v', 'TileWallpaper', '/t', 'REG_SZ', '/d', '0', '/f')
                $null = Invoke-RegExeInline @('add', "$RootPrefix\Software\Microsoft\Windows\CurrentVersion\Policies\System", '/v', 'Wallpaper', '/t', 'REG_SZ', '/d', $wallpaperDest, '/f')
                $null = Invoke-RegExeInline @('add', "$RootPrefix\Software\Microsoft\Windows\CurrentVersion\Policies\System", '/v', 'WallpaperStyle', '/t', 'REG_SZ', '/d', '10', '/f')
                $null = Invoke-RegExeInline @('add', "$RootPrefix\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager", '/v', 'RotatingLockScreenEnabled', '/t', 'REG_DWORD', '/d', '0', '/f')
                $null = Invoke-RegExeInline @('add', "$RootPrefix\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager", '/v', 'RotatingLockScreenOverlayEnabled', '/t', 'REG_DWORD', '/d', '0', '/f')
            }

            $clearOfflineCache = {
                param([string]$ProfilePath)
                if ([string]::IsNullOrWhiteSpace($ProfilePath)) { return }
                $themesDir = Join-Path $ProfilePath 'AppData\Roaming\Microsoft\Windows\Themes'
                $transcoded = Join-Path $themesDir 'TranscodedWallpaper'
                if (Test-Path -LiteralPath $transcoded -PathType Leaf) {
                    Remove-Item -LiteralPath $transcoded -Force -ErrorAction SilentlyContinue
                }
                $cachedDir = Join-Path $themesDir 'CachedFiles'
                if (Test-Path -LiteralPath $cachedDir -PathType Container) {
                    Get-ChildItem -LiteralPath $cachedDir -File -ErrorAction SilentlyContinue | ForEach-Object {
                        Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
                    }
                }
            }

            $profiles = @(Get-ChildItem -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList' -ErrorAction SilentlyContinue |
                Where-Object { $_.PSChildName -match '^S-1-5-21-' })
            $profCount = 0
            foreach ($p in $profiles) {
                $sid = $p.PSChildName
                try {
                    $pp = Get-ItemProperty -Path $p.PSPath -Name 'ProfileImagePath' -ErrorAction SilentlyContinue
                    $profilePath = if ($null -ne $pp -and $pp.ProfileImagePath) {
                        [Environment]::ExpandEnvironmentVariables([string]$pp.ProfileImagePath)
                    } else { '' }

                    if (Test-Path -Path "Registry::HKEY_USERS\$sid") {
                        & $applyWallHive "HKU\$sid"
                        $profCount++
                    } elseif (-not [string]::IsNullOrWhiteSpace($profilePath)) {
                        $ntuser = Join-Path $profilePath 'NTUSER.DAT'
                        if (Test-Path -LiteralPath $ntuser -PathType Leaf) {
                            $null = Invoke-RegExeInline @('unload', 'HKU\LabCleanupTemp')
                            $loaded = $false
                            try {
                                if ((Invoke-RegExeInline @('load', 'HKU\LabCleanupTemp', $ntuser)) -eq 0) {
                                    $loaded = $true
                                    & $applyWallHive 'HKU\LabCleanupTemp'
                                    & $clearOfflineCache $profilePath
                                    $profCount++
                                }
                            } finally {
                                if ($loaded) {
                                    $null = Invoke-RegExeInline @('unload', 'HKU\LabCleanupTemp')
                                }
                            }
                        }
                    }
                } catch {}
            }

            # Default user profile
            $defaultNtuser = 'C:\Users\Default\NTUSER.DAT'
            if (Test-Path -LiteralPath $defaultNtuser -PathType Leaf) {
                $null = Invoke-RegExeInline @('unload', 'HKU\LabCleanupTemp')
                $loaded = $false
                try {
                    if ((Invoke-RegExeInline @('load', 'HKU\LabCleanupTemp', $defaultNtuser)) -eq 0) {
                        $loaded = $true
                        & $applyWallHive 'HKU\LabCleanupTemp'
                        & $clearOfflineCache 'C:\Users\Default'
                    }
                } finally {
                    if ($loaded) {
                        $null = Invoke-RegExeInline @('unload', 'HKU\LabCleanupTemp')
                    }
                }
            }

            # Refresh live desktop wallpaper only in an interactive session
            $sessionId = 0
            try { $sessionId = [System.Diagnostics.Process]::GetCurrentProcess().SessionId } catch {}
            if ($sessionId -gt 0) {
                try {
                    if (-not ('LabCleanupRunnerWin32' -as [type])) {
                        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class LabCleanupRunnerWin32
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool SystemParametersInfoW(uint uiAction, uint uiParam, string pvParam, uint fWinIni);
}
'@
                    }
                    $null = [LabCleanupRunnerWin32]::SystemParametersInfoW([uint32]0x0014, [uint32]0, $wallpaperDest, [uint32]0x03)
                } catch {}
            }
            Write-StartupLog "Applied desktop wallpaper policy -> $wallpaperDest ($profCount profile(s))"
        }
    } catch {
        $msg = "Desktop wallpaper policy failed: $($_.Exception.Message)"
        $warnings.Add($msg)
        Write-StartupLog "WARN: $msg"
    }
} else {
    Write-StartupLog 'Skipped registry policies (-SkipRegistry)'
}

# 3. Desktop cleanup (move stray items to Recycle\<yyyy-MM-dd>\)
try {
    $allowed = @('desktop.ini')
    $allowedFile = Join-Path $DataDir 'cleanup_allowed_items.json'
    if (Test-Path -LiteralPath $allowedFile -PathType Leaf) {
        try {
            $j = Get-Content -LiteralPath $allowedFile -Raw | ConvertFrom-Json
            if ($null -ne $j -and $null -ne $j.allowedNames) {
                $allowed = @($j.allowedNames)
            }
        } catch {}
    }

    if ($DesktopPathsOverride -and $DesktopPathsOverride.Count -gt 0) {
        $desktops = @($DesktopPathsOverride | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique)
    } else {
        $desktops = @(Get-ChildItem -Path 'C:\Users\*\Desktop' -Directory -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
        if (Test-Path -LiteralPath 'C:\Users\Public\Desktop' -PathType Container) {
            $desktops += 'C:\Users\Public\Desktop'
        }
        $desktops = @($desktops | Select-Object -Unique)
    }

    $recycleDir = Join-Path (Join-Path $DataDir 'Recycle') (Get-Date -Format 'yyyy-MM-dd')
    $moved = 0
    foreach ($d in $desktops) {
        if (-not (Test-Path -LiteralPath $d -PathType Container)) { continue }
        foreach ($it in @(Get-ChildItem -LiteralPath $d -Force -ErrorAction SilentlyContinue)) {
            if ($allowed -contains $it.Name) { continue }
            if (-not (Test-Path -LiteralPath $recycleDir)) {
                New-Item -ItemType Directory -Force -Path $recycleDir | Out-Null
            }
            $prefix = [Guid]::NewGuid().ToString('N').Substring(0, 6)
            $dest = Join-Path $recycleDir "${prefix}_$($it.Name)"
            try {
                Move-Item -LiteralPath $it.FullName -Destination $dest -Force -ErrorAction Stop
                $moved++
            } catch {
                Write-StartupLog "WARN: Could not move $($it.FullName): $($_.Exception.Message)"
            }
        }
    }
    Write-StartupLog "Desktop cleanup complete: moved $moved item(s)"
} catch {
    $msg = "Desktop cleanup failed: $($_.Exception.Message)"
    $warnings.Add($msg)
    Write-StartupLog "WARN: $msg"
}

# 4. Taskbar / Explorer safety (never launch explorer.exe as SYSTEM or in Session 0)
if (-not $SkipExplorer) {
    try {
        $isSystem = $false
        $sessionId = 0
        try {
            $id = [Security.Principal.WindowsIdentity]::GetCurrent()
            $isSystem = ($null -ne $id.User -and $id.User.Value -eq 'S-1-5-18')
            $sessionId = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
        } catch {}

        if ($isSystem -or $sessionId -eq 0) {
            Write-StartupLog 'Running in SYSTEM/Session 0: fresh Explorer/taskbar will initialize at user logon'
        } else {
            $exp = @(Get-Process -Name 'explorer' -ErrorAction SilentlyContinue)
            if ($exp.Count -gt 0) {
                Stop-Process -Name 'explorer' -Force -ErrorAction SilentlyContinue
                Start-Sleep -Milliseconds 1500
                $expAfter = @(Get-Process -Name 'explorer' -ErrorAction SilentlyContinue)
                if ($expAfter.Count -eq 0) {
                    Start-Process -FilePath 'explorer.exe' | Out-Null
                }
                Write-StartupLog 'Refreshed interactive Explorer shell/taskbar'
            }
        }
    } catch {
        $msg = "Explorer refresh check failed: $($_.Exception.Message)"
        $warnings.Add($msg)
        Write-StartupLog "WARN: $msg"
    }
} else {
    Write-StartupLog 'Skipped Explorer check (-SkipExplorer)'
}

# 5. No sleep / power plan
if (-not $SkipPowerCfg) {
    $prevEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        & powercfg /change standby-timeout-ac 0 2>&1 | Out-Null
        & powercfg /change standby-timeout-dc 0 2>&1 | Out-Null
        & powercfg /change monitor-timeout-ac 0 2>&1 | Out-Null
        & powercfg /change monitor-timeout-dc 0 2>&1 | Out-Null
        & powercfg /change hibernate-timeout-ac 0 2>&1 | Out-Null
        & powercfg /change hibernate-timeout-dc 0 2>&1 | Out-Null
        & powercfg /hibernate off 2>&1 | Out-Null
        Write-StartupLog 'Applied no-sleep power settings'
    } catch {
        $msg = "powercfg failed: $($_.Exception.Message)"
        $warnings.Add($msg)
        Write-StartupLog "WARN: $msg"
    } finally {
        $ErrorActionPreference = $prevEap
    }
} else {
    Write-StartupLog 'Skipped powercfg (-SkipPowerCfg)'
}

# 6. Restart GPU LAST (after all cleanup tasks finish)
$markerKey = 'HKLM:\SOFTWARE\LabCleanup'
if (-not $SkipGpuRestart) {
    $gpuEnabled = $true
    if (-not $SkipRegistry) {
        try {
            $gpuProp = Get-ItemProperty -Path $markerKey -Name 'GpuRestartEnabled' -ErrorAction SilentlyContinue
            if ($null -ne $gpuProp -and $null -ne $gpuProp.GpuRestartEnabled -and [int]$gpuProp.GpuRestartEnabled -eq 0) {
                $gpuEnabled = $false
            }
        } catch {}
    }

    if (-not $gpuEnabled) {
        Write-StartupLog 'GPU restart skipped (GpuRestartEnabled=0)'
    } else {
        Start-Sleep -Seconds 2
        try {
            $gpuRes = Restart-LabDisplayAdaptersInline
            Write-StartupLog "GPU restart: $($gpuRes.summary)"
            if (-not $gpuRes.ok) {
                $warnings.Add($gpuRes.summary)
            }
            if (-not $SkipRegistry) {
                if (-not (Test-Path -LiteralPath $markerKey)) { New-Item -Path $markerKey -Force | Out-Null }
                Set-ItemProperty -Path $markerKey -Name 'LastGpuRestart' -Value (Get-Date).ToString('o')
                Set-ItemProperty -Path $markerKey -Name 'LastGpuRestartResult' -Value ([string]$gpuRes.summary)
            }
        } catch {
            $msg = "GPU restart failed: $($_.Exception.Message)"
            $warnings.Add($msg)
            Write-StartupLog "WARN: $msg"
        }
    }
} else {
    Write-StartupLog 'Skipped GPU restart (-SkipGpuRestart)'
}

# 7. Record completion status
$finalResult = if ($warnings.Count -eq 0) { 'ok' } else { "warn: $($warnings -join '; ')" }
if (-not $SkipRegistry) {
    try {
        if (-not (Test-Path -LiteralPath $markerKey)) { New-Item -Path $markerKey -Force | Out-Null }
        Set-ItemProperty -Path $markerKey -Name 'LastStartupRun' -Value (Get-Date).ToString('o')
        Set-ItemProperty -Path $markerKey -Name 'LastStartupResult' -Value $finalResult
    } catch {}
}

Write-StartupLog "=== LabCleanup startup runner end ($finalResult) ==="
exit 0
