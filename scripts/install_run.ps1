param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('winget', 'offline', 'portable', 'url')]
    [string]$Method,
    [string]$File = '',
    [string]$Args = '',
    [string]$WingetId = '',
    [string]$Url = '',
    [string]$Scope = 'user',
    [string]$Dest = '',
    [string]$AppId = '',
    [switch]$Shortcut
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

function Expand-ZipArchiveSafe {
    param(
        [Parameter(Mandatory = $true)][string]$ZipPath,
        [Parameter(Mandatory = $true)][string]$DestinationPath
    )
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $destFull = [System.IO.Path]::GetFullPath($DestinationPath).TrimEnd('\') + '\'
    New-Item -ItemType Directory -Force -Path $destFull | Out-Null
    $zip = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
        foreach ($entry in $zip.Entries) {
            $rel = ($entry.FullName -replace '/', '\').TrimStart('\')
            if ([string]::IsNullOrWhiteSpace($rel)) { continue }
            $targetPath = [System.IO.Path]::GetFullPath((Join-Path $destFull $rel))
            if (-not $targetPath.StartsWith($destFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                throw "Unsafe zip entry path: $($entry.FullName)"
            }
            if ($entry.FullName.EndsWith('/') -or $entry.FullName.EndsWith('\') -or [string]::IsNullOrEmpty($entry.Name)) {
                New-Item -ItemType Directory -Force -Path $targetPath | Out-Null
            } else {
                $parent = Split-Path -Parent $targetPath
                if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
                [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $targetPath, $true)
            }
        }
    } finally {
        $zip.Dispose()
    }
}

try {
    if ($Scope -eq 'machine' -and -not (Test-IsAdmin)) {
        Write-Result -Id 'install_run' -Status 'needs_admin' -Summary 'Administrator privileges required' -Data @{ exitCode = -1 } -Messages @('ADMIN-LOCKED')
        exit 0
    }

    # Check system drive free space (< 2 GB blocks installs per spec)
    try {
        $sysDrive = if ($env:SystemDrive) { $env:SystemDrive } else { 'C:' }
        $disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$sysDrive'" -ErrorAction SilentlyContinue
        if ($disk -and $null -ne $disk.FreeSpace -and ($disk.FreeSpace / 1GB) -lt 2.0) {
            $freeGb = [Math]::Round($disk.FreeSpace / 1GB, 2)
            Write-Result -Id 'install_run' -Status 'fail' -Summary 'LOW DISK SPACE' -Data @{ exitCode = 112; freeGb = $freeGb } -Messages @("LOW DISK SPACE: only ${freeGb} GB free on $sysDrive (minimum 2 GB required)")
            exit 0
        }
    } catch {}

    $exitCode = 0
    $outputLines = @()

    if ($Method -eq 'winget') {
        Write-Progress2 -Percent 15 -Text "Running winget install $WingetId"
        $wgArgs = @(
            'install', '--id', $WingetId, '--exact', '--silent',
            '--accept-package-agreements', '--accept-source-agreements',
            '--disable-interactivity'
        )
        if (-not [string]::IsNullOrWhiteSpace($Scope)) {
            $wgArgs += @('--scope', $Scope)
        }
        $out = & winget @wgArgs 2>&1
        $exitCode = $LASTEXITCODE
        $outputLines = @($out | ForEach-Object { $_.ToString() } | Select-Object -Last 20)
        # 0x8A15002B (-1978335189) = already installed with no newer version available
        if ($exitCode -eq -1978335189) {
            Write-Progress2 -Percent 100 -Text 'Already installed / up to date'
            Write-Result -Id 'install_run' -Status 'ok' -Summary 'Already installed / up to date' -Data @{ exitCode = 0; alreadyInstalled = $true; restartRequired = $false } -Messages $outputLines
            exit 0
        }
    }
    elseif ($Method -eq 'offline' -or $Method -eq 'url') {
        if (-not (Test-Path -LiteralPath $File)) {
            Write-Result -Id 'install_run' -Status 'fail' -Summary 'Installer file not found' -Data @{ exitCode = 2 } -Messages @("FILE MISSING: $File")
            exit 0
        }
        Write-Progress2 -Percent 25 -Text "Running installer $(Split-Path -Leaf $File)"
        $ext = [System.IO.Path]::GetExtension($File).ToLowerInvariant()
        if ($ext -eq '.zip') {
            $targetDir = if ($Dest) { [Environment]::ExpandEnvironmentVariables($Dest) } else { Join-Path $env:LOCALAPPDATA "ITToolkitApps\$AppId" }
            Write-Progress2 -Percent 40 -Text "Extracting to $targetDir"
            New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
            Expand-ZipArchiveSafe -ZipPath $File -DestinationPath $targetDir
            if ($Shortcut) {
                $exe = Get-ChildItem -Path $targetDir -Filter '*.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($exe) {
                    $wsh = New-Object -ComObject WScript.Shell
                    $lnkPath = Join-Path ([Environment]::GetFolderPath('Desktop')) "$AppId.lnk"
                    $sc = $wsh.CreateShortcut($lnkPath)
                    $sc.TargetPath = $exe.FullName
                    $sc.WorkingDirectory = $exe.DirectoryName
                    $sc.Save()
                }
            }
            $exitCode = 0
        } elseif ($Args -eq '--copy-portable') {
            $targetDir = if ($Dest) { [Environment]::ExpandEnvironmentVariables($Dest) } else { Join-Path $env:LOCALAPPDATA "ITToolkitApps\$AppId" }
            Write-Progress2 -Percent 40 -Text "Staging portable tool in $targetDir"
            New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
            $leaf = Split-Path -Leaf $File
            if (-not [string]::IsNullOrWhiteSpace($AppId) -and $leaf.StartsWith("${AppId}_", [System.StringComparison]::OrdinalIgnoreCase)) {
                $leaf = $leaf.Substring($AppId.Length + 1)
            }
            $destExe = Join-Path $targetDir $leaf
            Copy-Item -LiteralPath $File -Destination $destExe -Force
            if ($Shortcut) {
                $wsh = New-Object -ComObject WScript.Shell
                $lnkName = [System.IO.Path]::GetFileNameWithoutExtension($leaf)
                $lnkPath = Join-Path ([Environment]::GetFolderPath('Desktop')) "$lnkName.lnk"
                $sc = $wsh.CreateShortcut($lnkPath)
                $sc.TargetPath = $destExe
                $sc.WorkingDirectory = $targetDir
                $sc.Save()
            }
            $exitCode = 0
        } else {
            $retries = 0
            do {
                if ($ext -eq '.msi') {
                    $msiArgs = "/i `"$File`" /qn /norestart $Args".Trim()
                    $p = Start-Process -FilePath 'msiexec.exe' -ArgumentList $msiArgs -Wait -PassThru -NoNewWindow
                } else {
                    if (-not [string]::IsNullOrWhiteSpace($Args)) {
                        $p = Start-Process -FilePath $File -ArgumentList $Args -Wait -PassThru -NoNewWindow
                    } else {
                        $p = Start-Process -FilePath $File -Wait -PassThru -NoNewWindow
                    }
                }
                $exitCode = $p.ExitCode
                if ($exitCode -eq 1618 -and $retries -lt 3) {
                    $retries++
                    Write-Progress2 -Percent 40 -Text "Another install running (1618), retrying $retries/3 in 30s..."
                    Start-Sleep -Seconds 30
                } else {
                    break
                }
            } while ($true)
        }
    }
    elseif ($Method -eq 'portable') {
        if (-not (Test-Path -LiteralPath $File)) {
            Write-Result -Id 'install_run' -Status 'fail' -Summary 'Portable archive not found' -Data @{ exitCode = 2 } -Messages @("FILE MISSING: $File")
            exit 0
        }
        $targetDir = if ($Dest) { [Environment]::ExpandEnvironmentVariables($Dest) } else { Join-Path $env:LOCALAPPDATA "ITToolkitApps\$AppId" }
        Write-Progress2 -Percent 30 -Text "Extracting to $targetDir"
        New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
        Expand-ZipArchiveSafe -ZipPath $File -DestinationPath $targetDir
        if ($Shortcut) {
            $exe = Get-ChildItem -Path $targetDir -Filter '*.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($exe) {
                $wsh = New-Object -ComObject WScript.Shell
                $lnkPath = Join-Path ([Environment]::GetFolderPath('Desktop')) "$AppId.lnk"
                $sc = $wsh.CreateShortcut($lnkPath)
                $sc.TargetPath = $exe.FullName
                $sc.WorkingDirectory = $exe.DirectoryName
                $sc.Save()
            }
        }
        $exitCode = 0
    }

    Write-Progress2 -Percent 100 -Text 'Install step finished'
    $restartRequired = ($exitCode -eq 3010 -or $exitCode -eq 1641)
    if ($exitCode -eq 0 -or $restartRequired) {
        $summary = if ($restartRequired) { 'Installed (RESTART REQUIRED)' } else { 'Installed successfully' }
        Write-Result -Id 'install_run' -Status 'ok' -Summary $summary -Data @{ exitCode = $exitCode; restartRequired = $restartRequired } -Messages $outputLines
    } elseif ($exitCode -eq 1602) {
        Write-Result -Id 'install_run' -Status 'warn' -Summary 'Cancelled by user (1602)' -Data @{ exitCode = $exitCode; cancelled = $true } -Messages $outputLines
    } elseif ($exitCode -eq 225 -or $exitCode -eq -2147024671) {
        Write-Result -Id 'install_run' -Status 'fail' -Summary "PROCESS FAILED: CHECK ANTIVIRUS (exit code $exitCode)" -Data @{ exitCode = $exitCode; antivirusSuspected = $true } -Messages $outputLines
    } else {
        Write-Result -Id 'install_run' -Status 'fail' -Summary "Install failed (exit code $exitCode)" -Data @{ exitCode = $exitCode } -Messages $outputLines
    }
} catch {
    $errMsg = $_.Exception.Message
    if ($errMsg -match 'virus|potentially unwanted') {
        Write-Result -Id 'install_run' -Status 'fail' -Summary 'PROCESS FAILED: CHECK ANTIVIRUS' -Data @{ exitCode = -2147024671; antivirusSuspected = $true } -Messages @($errMsg)
    } else {
        Write-Result -Id 'install_run' -Status 'error' -Summary 'Installer execution error' -Data @{ exitCode = -1 } -Messages @($errMsg)
    }
}
exit 0
