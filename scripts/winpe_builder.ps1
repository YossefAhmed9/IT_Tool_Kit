param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [ValidateSet('Detect', 'StageWorkspace', 'BuildIso', 'CreateUsb')]
    [string]$Operation = 'Detect',
    [string]$WorkspaceDir = '',
    [string]$IsoPath = '',
    [string]$DriversDir = '',
    [int]$DiskNumber = -1,
    [string]$ConfirmDeviceName = '',
    [ValidateSet('amd64')]
    [string]$Architecture = 'amd64'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$SCRIPT_ID = 'winpe_builder'
$ADK_DOWNLOAD_URL = 'https://learn.microsoft.com/en-us/windows-hardware/get-started/adk-install'
$UTF8_NO_BOM = New-Object System.Text.UTF8Encoding($false)

function Test-SafePathInput {
    param(
        [AllowEmptyString()]
        [string]$RawPath,
        [string]$FieldName = 'Path',
        [switch]$ForCmdExe,
        [switch]$AllowProtectedParent
    )
    $res = @{
        ok       = $false
        resolved = ''
        reason   = ''
    }
    if ([string]::IsNullOrWhiteSpace($RawPath)) {
        $res.reason = "$FieldName is required"
        return $res
    }
    if ($RawPath.IndexOf([char]0) -ge 0) {
        $res.reason = "$FieldName contains invalid null byte"
        return $res
    }
    $trimmed = $RawPath.Trim()
    if ($trimmed -match '[\x00-\x1F\x7F]') {
        $res.reason = "$FieldName contains invalid control characters"
        return $res
    }
    if ($trimmed -match '(^|[\\/])\.\.([\\/]|$)') {
        $res.reason = "$FieldName must not contain path traversal segments (..)"
        return $res
    }
    if ($ForCmdExe -and ($trimmed -match '["&|<>^%!;\`$]')) {
        $res.reason = "$FieldName contains characters disallowed for Windows command execution"
        return $res
    }
    try {
        $full = [System.IO.Path]::GetFullPath($trimmed).TrimEnd('\')
    } catch {
        $res.reason = "Invalid ${FieldName}: $($_.Exception.Message)"
        return $res
    }
    if ([string]::IsNullOrWhiteSpace($full) -or ($full -match '^[A-Za-z]:$')) {
        $res.reason = "$FieldName cannot be a bare drive root"
        return $res
    }
    if (Test-ProtectedPath -Path $full) {
        $res.reason = "$FieldName resolves to a protected system or user path"
        return $res
    }
    if (-not $AllowProtectedParent) {
        $parent = Split-Path -Parent $full
        if ($parent -and ($parent -notmatch '^[A-Za-z]:\\?$') -and (Test-ProtectedPath -Path $parent)) {
            $res.reason = "$FieldName parent resolves to a protected system or user path"
            return $res
        }
    }
    $res.ok = $true
    $res.resolved = $full
    return $res
}

function Get-AdkEnvironment {
    param(
        [string]$Arch = 'amd64'
    )
    $pf86 = ${env:ProgramFiles(x86)}
    if ([string]::IsNullOrWhiteSpace($pf86)) {
        $pf86 = 'C:\Program Files (x86)'
    }
    $adkRoot = Join-Path $pf86 'Windows Kits\10\Assessment and Deployment Kit'
    $winpeAddonRoot = Join-Path $adkRoot 'Windows Preinstallation Environment'
    $copypePath = Join-Path $winpeAddonRoot 'copype.cmd'
    $makeWinPePath = Join-Path $winpeAddonRoot 'MakeWinPEMedia.cmd'
    $dandISetEnvPath = Join-Path $adkRoot 'Deployment Tools\DandISetEnv.bat'
    $adkDismPath = Join-Path $adkRoot "Deployment Tools\$Arch\DISM\dism.exe"

    $adkInstalled = Test-Path -LiteralPath $adkRoot -PathType Container
    $winpeAddonInstalled = (Test-Path -LiteralPath $winpeAddonRoot -PathType Container) -and
                           (Test-Path -LiteralPath $copypePath -PathType Leaf) -and
                           (Test-Path -LiteralPath $makeWinPePath -PathType Leaf)

    $dismResolved = ''
    if (Test-Path -LiteralPath $adkDismPath -PathType Leaf) {
        $dismResolved = $adkDismPath
    } else {
        $cmdDism = Get-Command -Name 'dism.exe' -ErrorAction SilentlyContinue
        if ($cmdDism -and $cmdDism.Source) {
            $dismResolved = [string]$cmdDism.Source
        } else {
            $sysDism = Join-Path $env:SystemRoot 'System32\dism.exe'
            if (Test-Path -LiteralPath $sysDism -PathType Leaf) {
                $dismResolved = $sysDism
            }
        }
    }

    return [ordered]@{
        adkRoot             = $adkRoot
        adkInstalled        = [bool]$adkInstalled
        winpeAddonRoot      = $winpeAddonRoot
        winpeAddonInstalled = [bool]$winpeAddonInstalled
        dandISetEnvPath     = if (Test-Path -LiteralPath $dandISetEnvPath -PathType Leaf) { $dandISetEnvPath } else { '' }
        copypePath          = if (Test-Path -LiteralPath $copypePath -PathType Leaf) { $copypePath } else { '' }
        makeWinPePath       = if (Test-Path -LiteralPath $makeWinPePath -PathType Leaf) { $makeWinPePath } else { '' }
        dismPath            = $dismResolved
        architecture        = $Arch
        adkDownloadUrl      = $ADK_DOWNLOAD_URL
    }
}

function Get-RemovableUsbDisks {
    $disks = @()
    try {
        $rawDisks = @(Get-Disk -ErrorAction SilentlyContinue | Where-Object {
            $_.BusType -eq 'USB' -and -not $_.IsSystem -and -not $_.IsBoot
        })
        foreach ($d in $rawDisks) {
            $sizeGb = 0
            try {
                $sizeGb = [Math]::Round(([double]$d.Size / 1GB), 2)
            } catch {}
            $disks += [ordered]@{
                diskNumber        = [int]$d.Number
                friendlyName      = [string]$d.FriendlyName
                sizeGb            = $sizeGb
                busType           = [string]$d.BusType
                partitionStyle    = [string]$d.PartitionStyle
                operationalStatus = [string]$d.OperationalStatus
            }
        }
    } catch {}
    return @($disks)
}

function Get-ToolkitBuildVersion {
    $toolkitRoot = Get-ToolkitRoot
    $pkgPath = Join-Path $toolkitRoot 'package.json'
    try {
        if (Test-Path -LiteralPath $pkgPath -PathType Leaf) {
            $pkg = Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($pkg -and -not [string]::IsNullOrWhiteSpace([string]$pkg.version)) {
                return [string]$pkg.version
            }
        }
    } catch {}
    return '1.2.0'
}

function Get-OfflineStageFileList {
    $toolkitRoot = Get-ToolkitRoot
    $relList = New-Object System.Collections.Generic.List[string]
    $seen = @{}

    $fixed = @(
        'scripts/common/common.ps1',
        'scripts/diag_storage.ps1',
        'scripts/diag_hardware.ps1',
        'scripts/diag_network.ps1',
        'scripts/winpe_offline_tools.ps1',
        'scripts/drv_manage.ps1',
        'catalog/actions.json'
    )
    foreach ($rel in $fixed) {
        $key = $rel.ToLowerInvariant()
        if (-not $seen.ContainsKey($key)) {
            $seen[$key] = $true
            $relList.Add($rel)
        }
    }

    $scriptsDir = Join-Path $toolkitRoot 'scripts'
    if (Test-Path -LiteralPath $scriptsDir -PathType Container) {
        $netFiles = @(Get-ChildItem -LiteralPath $scriptsDir -Filter 'net_*.ps1' -File -ErrorAction SilentlyContinue | Sort-Object Name)
        foreach ($nf in $netFiles) {
            $rel = "scripts/$($nf.Name)"
            $key = $rel.ToLowerInvariant()
            if (-not $seen.ContainsKey($key)) {
                $seen[$key] = $true
                $relList.Add($rel)
            }
        }
    }

    $existing = @()
    $missing = @()
    foreach ($rel in $relList) {
        $winRel = $rel -replace '/', '\'
        $full = Join-Path $toolkitRoot $winRel
        if (Test-Path -LiteralPath $full -PathType Leaf) {
            $existing += $rel
        } else {
            $missing += $rel
        }
    }
    return @{
        existing = @($existing | Sort-Object)
        missing  = @($missing | Sort-Object)
    }
}

function Invoke-ValidatedCmdBatch {
    param(
        [Parameter(Mandatory = $true)]
        [string]$BatchCommandLine
    )
    $cmdExe = Join-Path $env:SystemRoot 'System32\cmd.exe'
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $cmdExe
    $psi.Arguments = "/d /s /c `"$BatchCommandLine`""
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $stdout = $proc.StandardOutput.ReadToEnd()
    $stderr = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()
    $exitCode = [int]$proc.ExitCode
    $proc.Dispose()

    return [ordered]@{
        exitCode = $exitCode
        stdout   = $stdout.Trim()
        stderr   = $stderr.Trim()
    }
}

function Assert-UsbSafetyGate {
    param(
        [int]$TargetDiskNumber,
        [string]$ProvidedConfirmName
    )
    if ($TargetDiskNumber -lt 0) {
        return @{
            ok      = $false
            summary = 'BLOCKED: DiskNumber must be a non-negative integer referencing a removable USB disk.'
            data    = @{
                blocked    = $true
                badArgs    = $true
                diskNumber = $TargetDiskNumber
            }
        }
    }

    $disk = $null
    try {
        $disk = Get-Disk -Number $TargetDiskNumber -ErrorAction SilentlyContinue
    } catch {
        $disk = $null
    }
    if ($null -eq $disk) {
        return @{
            ok      = $false
            summary = "BLOCKED: Disk $TargetDiskNumber was not found."
            data    = @{
                blocked    = $true
                diskNumber = $TargetDiskNumber
            }
        }
    }

    $busType = [string]$disk.BusType
    $isSystem = [bool]$disk.IsSystem
    $isBoot = [bool]$disk.IsBoot
    $friendlyName = ([string]$disk.FriendlyName).Trim()
    $sizeGb = 0
    try {
        $sizeGb = [Math]::Round(([double]$disk.Size / 1GB), 2)
    } catch {}

    if ($busType -ne 'USB') {
        return @{
            ok      = $false
            summary = "BLOCKED: Disk $TargetDiskNumber BusType is '$busType'. Only 'USB' removable disks are permitted."
            data    = @{
                blocked    = $true
                diskNumber = $TargetDiskNumber
                busType    = $busType
                isSystem   = $isSystem
                isBoot     = $isBoot
            }
        }
    }
    if ($isSystem) {
        return @{
            ok      = $false
            summary = "BLOCKED: Disk $TargetDiskNumber is marked as a SYSTEM disk and cannot be modified."
            data    = @{
                blocked    = $true
                diskNumber = $TargetDiskNumber
                busType    = $busType
                isSystem   = $true
                isBoot     = $isBoot
            }
        }
    }
    if ($isBoot) {
        return @{
            ok      = $false
            summary = "BLOCKED: Disk $TargetDiskNumber is marked as a BOOT disk and cannot be modified."
            data    = @{
                blocked    = $true
                diskNumber = $TargetDiskNumber
                busType    = $busType
                isSystem   = $isSystem
                isBoot     = $true
            }
        }
    }

    $confirmTrim = ''
    if ($null -ne $ProvidedConfirmName) {
        $confirmTrim = $ProvidedConfirmName.Trim()
    }
    if ([string]::IsNullOrWhiteSpace($confirmTrim) -or -not [string]::Equals($confirmTrim, $friendlyName, [System.StringComparison]::Ordinal)) {
        return @{
            ok      = $false
            summary = "BLOCKED: ConfirmDeviceName must exactly match target USB disk FriendlyName '$friendlyName'."
            data    = @{
                blocked            = $true
                badArgs            = $true
                diskNumber         = $TargetDiskNumber
                expectedDeviceName = $friendlyName
                providedDeviceName = $confirmTrim
            }
        }
    }

    return @{
        ok      = $true
        disk    = [ordered]@{
            diskNumber        = [int]$disk.Number
            friendlyName      = $friendlyName
            sizeGb            = $sizeGb
            busType           = $busType
            partitionStyle    = [string]$disk.PartitionStyle
            operationalStatus = [string]$disk.OperationalStatus
            isSystem          = $isSystem
            isBoot            = $isBoot
        }
    }
}

if ($Mode -eq 'Undo') {
    Write-Result -Id $SCRIPT_ID -Status 'unsupported' `
        -Summary 'WinPE workspace/media operations do not support automatic undo.' `
        -Data @{ operation = $Operation } -Messages @() -Changed @() -BytesFreed 0 `
        -Undo $null -Risk 'destructive' -NeedsAdmin $true
    exit 0
}

try {
    switch ($Operation) {
        'Detect' {
            Write-Progress2 -Percent 20 -Text 'Checking Windows ADK and WinPE Add-on...'
            $envInfo = Get-AdkEnvironment -Arch $Architecture
            Write-Progress2 -Percent 65 -Text 'Enumerating removable USB disks...'
            $usbDisks = @(Get-RemovableUsbDisks)
            Write-Progress2 -Percent 100 -Text 'Detection complete.'

            $summary = "ADK installed: $($envInfo.adkInstalled), WinPE Add-on: $($envInfo.winpeAddonInstalled), removable USB disk(s): $($usbDisks.Count)"
            $msgs = @()
            if (-not $envInfo.adkInstalled -or -not $envInfo.winpeAddonInstalled) {
                $msgs += "Download Windows ADK and WinPE Add-on from: $ADK_DOWNLOAD_URL"
            }
            Write-Result -Id $SCRIPT_ID -Status 'ok' -Summary $summary `
                -Data ([ordered]@{
                    adkInstalled        = [bool]$envInfo.adkInstalled
                    winpeAddonInstalled = [bool]$envInfo.winpeAddonInstalled
                    copypePath          = [string]$envInfo.copypePath
                    makeWinPePath       = [string]$envInfo.makeWinPePath
                    dismPath            = [string]$envInfo.dismPath
                    architecture        = [string]$Architecture
                    usbDisks            = @($usbDisks)
                    adkDownloadUrl      = $ADK_DOWNLOAD_URL
                }) `
                -Messages $msgs -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }

        'StageWorkspace' {
            $wsCheck = Test-SafePathInput -RawPath $WorkspaceDir -FieldName 'WorkspaceDir' -AllowProtectedParent
            if (-not $wsCheck.ok) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary $wsCheck.reason `
                    -Data @{ badArgs = $true; blocked = $true } -Messages @() -Changed @() `
                    -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            $wsResolved = $wsCheck.resolved
            $stagingDir = Join-Path $wsResolved 'ITToolkit'
            $manifestPath = Join-Path $wsResolved 'winpe_manifest.json'
            $startnetPath = Join-Path $stagingDir 'startnet.cmd'

            $driversResolved = ''
            $driverInfCount = 0
            if (-not [string]::IsNullOrWhiteSpace($DriversDir)) {
                $drvCheck = Test-SafePathInput -RawPath $DriversDir -FieldName 'DriversDir' -AllowProtectedParent
                if (-not $drvCheck.ok) {
                    Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary $drvCheck.reason `
                        -Data @{ badArgs = $true; blocked = $true } -Messages @() -Changed @() `
                        -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                    exit 0
                }
                if (-not (Test-Path -LiteralPath $drvCheck.resolved -PathType Container)) {
                    Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary "DriversDir not found: $($drvCheck.resolved)" `
                        -Data @{ badArgs = $true } -Messages @() -Changed @() `
                        -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                    exit 0
                }
                $driversResolved = $drvCheck.resolved
                $driverInfCount = @(Get-ChildItem -LiteralPath $driversResolved -Filter '*.inf' -Recurse -File -ErrorAction SilentlyContinue).Count
            }

            $fileList = Get-OfflineStageFileList
            $buildVersion = Get-ToolkitBuildVersion
            $msgs = @()
            foreach ($mf in $fileList.missing) {
                $msgs += "Skipped missing optional source file: $mf"
            }

            if ($Mode -eq 'Preview') {
                Write-Result -Id $SCRIPT_ID -Status 'ok' `
                    -Summary "Preview: would stage $($fileList.existing.Count) toolkit file(s) into $stagingDir" `
                    -Data ([ordered]@{
                        mode           = 'Preview'
                        workspaceDir   = $wsResolved
                        stagingDir     = $stagingDir
                        manifestPath   = $manifestPath
                        startnetPath   = $startnetPath
                        buildVersion   = $buildVersion
                        architecture   = $Architecture
                        fileCount      = $fileList.existing.Count
                        files          = @($fileList.existing)
                        missingFiles   = @($fileList.missing)
                        driverPackDir  = $driversResolved
                        driverInfCount = $driverInfCount
                    }) `
                    -Messages $msgs -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            Write-Progress2 -Percent 15 -Text 'Creating WinPE staging workspace...'
            $toolkitRoot = Get-ToolkitRoot
            if (-not (Test-Path -LiteralPath $wsResolved -PathType Container)) {
                New-Item -ItemType Directory -Path $wsResolved -Force | Out-Null
            }
            if (-not (Test-Path -LiteralPath $stagingDir -PathType Container)) {
                New-Item -ItemType Directory -Path $stagingDir -Force | Out-Null
            }

            $changes = @()
            $manifestFiles = @()
            $totalCount = [Math]::Max(1, $fileList.existing.Count)
            $idx = 0

            foreach ($rel in $fileList.existing) {
                $idx++
                $pct = 15 + [int](($idx / $totalCount) * 60)
                Write-Progress2 -Percent $pct -Text "Staging $rel..."

                $winRel = $rel -replace '/', '\'
                $src = Join-Path $toolkitRoot $winRel
                $dst = Join-Path $stagingDir $winRel
                $dstDir = Split-Path -Parent $dst
                if (-not (Test-Path -LiteralPath $dstDir -PathType Container)) {
                    New-Item -ItemType Directory -Path $dstDir -Force | Out-Null
                }
                Copy-Item -LiteralPath $src -Destination $dst -Force
                $fi = Get-Item -LiteralPath $dst
                $hashObj = Get-FileHash -LiteralPath $dst -Algorithm SHA256
                $manifestFiles += [ordered]@{
                    rel    = "ITToolkit/$rel"
                    sha256 = ([string]$hashObj.Hash).ToLowerInvariant()
                    bytes  = [int64]$fi.Length
                }
                $changes += (Write-Change -Type 'file' -Target $dst -Before '' -After "staged ($($fi.Length) bytes)")
            }

            Write-Progress2 -Percent 82 -Text 'Writing startnet.cmd launch script...'
            $startnetLines = @(
                '@echo off',
                'echo ======================================================',
                'echo   IT Toolkit WinPE Recovery Environment',
                'echo   Architecture: ' + $Architecture + '  Build: ' + $buildVersion,
                'echo ======================================================',
                'wpeinit',
                'set "ITTOOLKIT_DIR=%~dp0"',
                'echo Toolkit staged at: %ITTOOLKIT_DIR%',
                'echo NOTE: IT Toolkit NEVER bypasses BitLocker.',
                'echo If a target volume is locked, unlock it with a valid recovery key:',
                'echo   manage-bde -unlock C: -RecoveryPassword ^<48-digit-key^>',
                'echo.',
                'echo Offline diagnostics helper:',
                'echo   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%ITTOOLKIT_DIR%scripts\winpe_offline_tools.ps1" -Operation InspectDisksAndImages',
                'echo.'
            )
            $startnetContent = ($startnetLines -join "`r`n") + "`r`n"
            [System.IO.File]::WriteAllText($startnetPath, $startnetContent, $UTF8_NO_BOM)
            $snInfo = Get-Item -LiteralPath $startnetPath
            $snHash = Get-FileHash -LiteralPath $startnetPath -Algorithm SHA256
            $manifestFiles += [ordered]@{
                rel    = 'ITToolkit/startnet.cmd'
                sha256 = ([string]$snHash.Hash).ToLowerInvariant()
                bytes  = [int64]$snInfo.Length
            }
            $changes += (Write-Change -Type 'file' -Target $startnetPath -Before '' -After "created ($($snInfo.Length) bytes)")

            Write-Progress2 -Percent 92 -Text 'Writing winpe_manifest.json with SHA-256 hashes...'
            $stagedAt = [DateTime]::UtcNow.ToString('o')
            $manifestObj = [ordered]@{
                schemaVersion = 1
                buildVersion  = $buildVersion
                architecture  = $Architecture
                stagedAt      = $stagedAt
                driverPackDir = $driversResolved
                files         = @($manifestFiles)
            }
            $manifestJson = $manifestObj | ConvertTo-Json -Depth 6
            [System.IO.File]::WriteAllText($manifestPath, $manifestJson + "`r`n", $UTF8_NO_BOM)
            $changes += (Write-Change -Type 'file' -Target $manifestPath -Before '' -After 'created')

            Write-Progress2 -Percent 100 -Text 'WinPE workspace staged successfully.'
            Write-Result -Id $SCRIPT_ID -Status 'ok' `
                -Summary "Staged $($manifestFiles.Count) file(s) and manifest into $wsResolved" `
                -Data ([ordered]@{
                    mode           = 'Apply'
                    workspaceDir   = $wsResolved
                    stagingDir     = $stagingDir
                    manifestPath   = $manifestPath
                    startnetPath   = $startnetPath
                    buildVersion   = $buildVersion
                    architecture   = $Architecture
                    fileCount      = $manifestFiles.Count
                    driverPackDir  = $driversResolved
                    driverInfCount = $driverInfCount
                    missingFiles   = @($fileList.missing)
                    files          = @($manifestFiles)
                }) `
                -Messages $msgs -Changed $changes -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true `
                -Outputs @(
                    @{ kind = 'directory'; path = $stagingDir; label = 'stagingDir' },
                    @{ kind = 'json'; path = $manifestPath; label = 'winpe_manifest.json' },
                    @{ kind = 'file'; path = $startnetPath; label = 'startnet.cmd' }
                )
            exit 0
        }

        'BuildIso' {
            $wsCheck = Test-SafePathInput -RawPath $WorkspaceDir -FieldName 'WorkspaceDir' -ForCmdExe -AllowProtectedParent
            if (-not $wsCheck.ok) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary $wsCheck.reason `
                    -Data @{ badArgs = $true; blocked = $true } -Messages @() -Changed @() `
                    -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            $isoCheck = Test-SafePathInput -RawPath $IsoPath -FieldName 'IsoPath' -ForCmdExe -AllowProtectedParent
            if (-not $isoCheck.ok) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary $isoCheck.reason `
                    -Data @{ badArgs = $true; blocked = $true } -Messages @() -Changed @() `
                    -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            if (-not $isoCheck.resolved.ToLowerInvariant().EndsWith('.iso')) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary 'IsoPath must end with .iso' `
                    -Data @{ badArgs = $true; blocked = $true } -Messages @() -Changed @() `
                    -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            $wsResolved = $wsCheck.resolved
            $isoResolved = $isoCheck.resolved
            $envInfo = Get-AdkEnvironment -Arch $Architecture
            $cmdCopype = "copype.cmd $Architecture `"$wsResolved`""
            $cmdMakeIso = "MakeWinPEMedia.cmd /ISO `"$wsResolved`" `"$isoResolved`""

            if ($Mode -eq 'Preview') {
                $msgs = @()
                if (-not $envInfo.adkInstalled -or -not $envInfo.winpeAddonInstalled) {
                    $msgs += "Windows ADK / WinPE Add-on not detected. Install from: $ADK_DOWNLOAD_URL"
                }
                Write-Result -Id $SCRIPT_ID -Status 'ok' `
                    -Summary "Preview: ISO build plan for $isoResolved (ADK ready: $($envInfo.adkInstalled -and $envInfo.winpeAddonInstalled))" `
                    -Data ([ordered]@{
                        mode                = 'Preview'
                        workspaceDir        = $wsResolved
                        isoPath             = $isoResolved
                        architecture        = $Architecture
                        adkInstalled        = [bool]$envInfo.adkInstalled
                        winpeAddonInstalled = [bool]$envInfo.winpeAddonInstalled
                        copypePath          = [string]$envInfo.copypePath
                        makeWinPePath       = [string]$envInfo.makeWinPePath
                        commands            = @($cmdCopype, $cmdMakeIso)
                        adkDownloadUrl      = $ADK_DOWNLOAD_URL
                    }) `
                    -Messages $msgs -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            if (-not $envInfo.adkInstalled -or -not $envInfo.winpeAddonInstalled) {
                Write-Result -Id $SCRIPT_ID -Status 'unsupported' `
                    -Summary 'Windows ADK and WinPE Add-on are required to build a WinPE ISO.' `
                    -Data ([ordered]@{
                        adkInstalled        = [bool]$envInfo.adkInstalled
                        winpeAddonInstalled = [bool]$envInfo.winpeAddonInstalled
                        adkDownloadUrl      = $ADK_DOWNLOAD_URL
                        commands            = @($cmdCopype, $cmdMakeIso)
                    }) `
                    -Messages @(
                        "Install Windows ADK and the Windows PE Add-on from: $ADK_DOWNLOAD_URL",
                        'After installation, re-run BuildIso to generate the bootable ISO.'
                    ) -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            if (-not (Test-IsAdmin)) {
                Write-Result -Id $SCRIPT_ID -Status 'needs_admin' `
                    -Summary 'Administrator privileges are required to build WinPE ISO media.' `
                    -Data @{ isAdmin = $false; commands = @($cmdCopype, $cmdMakeIso) } `
                    -Messages @('Re-run as Administrator to invoke copype.cmd and MakeWinPEMedia.cmd.') `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            $envSetup = if ($envInfo.dandISetEnvPath) { "call `"$($envInfo.dandISetEnvPath)`" >nul && " } else { '' }
            $isoParent = Split-Path -Parent $isoResolved
            if ($isoParent -and -not (Test-Path -LiteralPath $isoParent -PathType Container)) {
                New-Item -ItemType Directory -Path $isoParent -Force | Out-Null
            }

            $changes = @()
            $mediaDir = Join-Path $wsResolved 'media'
            if (-not (Test-Path -LiteralPath $mediaDir -PathType Container)) {
                if (Test-Path -LiteralPath $wsResolved) {
                    Write-Result -Id $SCRIPT_ID -Status 'fail' `
                        -Summary "WorkspaceDir already exists without WinPE 'media' layout; choose a fresh folder for copype.cmd." `
                        -Data @{ workspaceDir = $wsResolved; blocked = $true } `
                        -Messages @('copype.cmd requires a non-existent target directory. Stage toolkit files into a separate folder or after copype completes.') `
                        -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                    exit 0
                }
                Write-Progress2 -Percent 25 -Text "Running copype.cmd $Architecture..."
                $copyRes = Invoke-ValidatedCmdBatch -BatchCommandLine "${envSetup}call `"$($envInfo.copypePath)`" $Architecture `"$wsResolved`""
                if ($copyRes.exitCode -ne 0) {
                    Write-Result -Id $SCRIPT_ID -Status 'fail' `
                        -Summary "copype.cmd failed with exit code $($copyRes.exitCode)" `
                        -Data @{ exitCode = $copyRes.exitCode; stdout = $copyRes.stdout; stderr = $copyRes.stderr } `
                        -Messages @($copyRes.stderr, $copyRes.stdout) -Changed @() -BytesFreed 0 `
                        -Undo $null -Risk 'destructive' -NeedsAdmin $true
                    exit 0
                }
                $changes += (Write-Change -Type 'directory' -Target $wsResolved -Before '' -After 'copype initialized')
            }

            Write-Progress2 -Percent 65 -Text 'Running MakeWinPEMedia.cmd /ISO...'
            $isoRes = Invoke-ValidatedCmdBatch -BatchCommandLine "${envSetup}call `"$($envInfo.makeWinPePath)`" /ISO /F `"$wsResolved`" `"$isoResolved`""
            if ($isoRes.exitCode -ne 0) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' `
                    -Summary "MakeWinPEMedia.cmd /ISO failed with exit code $($isoRes.exitCode)" `
                    -Data @{ exitCode = $isoRes.exitCode; stdout = $isoRes.stdout; stderr = $isoRes.stderr } `
                    -Messages @($isoRes.stderr, $isoRes.stdout) -Changed $changes -BytesFreed 0 `
                    -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            $changes += (Write-Change -Type 'file' -Target $isoResolved -Before '' -After 'WinPE ISO built')
            Write-Progress2 -Percent 100 -Text 'WinPE ISO created.'
            Write-Result -Id $SCRIPT_ID -Status 'ok' `
                -Summary "Built WinPE ISO at $isoResolved" `
                -Data ([ordered]@{
                    mode         = 'Apply'
                    workspaceDir = $wsResolved
                    isoPath      = $isoResolved
                    architecture = $Architecture
                    commands     = @($cmdCopype, $cmdMakeIso)
                }) `
                -Messages @() -Changed $changes -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true `
                -Outputs @(@{ kind = 'file'; path = $isoResolved; label = 'winpe.iso' })
            exit 0
        }

        'CreateUsb' {
            # HARD SAFETY GATE: runs identically for BOTH Preview and Apply
            $gate = Assert-UsbSafetyGate -TargetDiskNumber $DiskNumber -ProvidedConfirmName $ConfirmDeviceName
            if (-not $gate.ok) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary $gate.summary `
                    -Data $gate.data -Messages @('USB creation blocked by safety gate. No disk changes were made.') `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            $wsResolved = ''
            if (-not [string]::IsNullOrWhiteSpace($WorkspaceDir)) {
                $wsCheck = Test-SafePathInput -RawPath $WorkspaceDir -FieldName 'WorkspaceDir' -ForCmdExe -AllowProtectedParent
                if (-not $wsCheck.ok) {
                    Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary $wsCheck.reason `
                        -Data @{ badArgs = $true; blocked = $true } -Messages @() -Changed @() `
                        -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                    exit 0
                }
                $wsResolved = $wsCheck.resolved
            }

            $envInfo = Get-AdkEnvironment -Arch $Architecture
            $targetDisk = $gate.disk
            $warningMsg = "WARNING: ALL DATA on USB Disk $($targetDisk.diskNumber) ('$($targetDisk.friendlyName)', $($targetDisk.sizeGb) GB) will be permanently erased!"

            if ($Mode -eq 'Preview') {
                $driveLetters = @()
                try {
                    $parts = @(Get-Partition -DiskNumber $targetDisk.diskNumber -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter })
                    foreach ($p in $parts) {
                        $driveLetters += "$($p.DriveLetter):"
                    }
                } catch {}
                $targetArg = if ($driveLetters.Count -eq 1) { $driveLetters[0] } else { '<USB_DRIVE_LETTER>:' }
                $cmdPreview = if ($wsResolved) { "MakeWinPEMedia.cmd /UFD /F `"$wsResolved`" $targetArg" } else { "MakeWinPEMedia.cmd /UFD /F `"<WorkspaceDir>`" $targetArg" }
                $msgs = @($warningMsg)
                if (-not $wsResolved) {
                    $msgs += 'Provide WorkspaceDir before running CreateUsb in Apply mode.'
                }
                if (-not $envInfo.adkInstalled -or -not $envInfo.winpeAddonInstalled) {
                    $msgs += "Windows ADK / WinPE Add-on not detected. Install from: $ADK_DOWNLOAD_URL"
                }

                Write-Result -Id $SCRIPT_ID -Status 'ok' `
                    -Summary "Preview passed safety gate for USB Disk $($targetDisk.diskNumber) ('$($targetDisk.friendlyName)')." `
                    -Data ([ordered]@{
                        mode                = 'Preview'
                        blocked             = $false
                        disk                = $targetDisk
                        driveLetters        = @($driveLetters)
                        workspaceDir        = $wsResolved
                        command             = $cmdPreview
                        warning             = $warningMsg
                        adkInstalled        = [bool]$envInfo.adkInstalled
                        winpeAddonInstalled = [bool]$envInfo.winpeAddonInstalled
                        adkDownloadUrl      = $ADK_DOWNLOAD_URL
                    }) `
                    -Messages $msgs -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            if ([string]::IsNullOrWhiteSpace($wsResolved)) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary 'WorkspaceDir is required to create a bootable USB drive.' `
                    -Data @{ badArgs = $true; blocked = $true } -Messages @() -Changed @() `
                    -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            if (-not $envInfo.adkInstalled -or -not $envInfo.winpeAddonInstalled) {
                Write-Result -Id $SCRIPT_ID -Status 'unsupported' `
                    -Summary 'Windows ADK and WinPE Add-on are required to create bootable WinPE USB media.' `
                    -Data ([ordered]@{
                        adkInstalled        = [bool]$envInfo.adkInstalled
                        winpeAddonInstalled = [bool]$envInfo.winpeAddonInstalled
                        adkDownloadUrl      = $ADK_DOWNLOAD_URL
                    }) `
                    -Messages @("Install Windows ADK and WinPE Add-on from: $ADK_DOWNLOAD_URL") `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            if (-not (Test-IsAdmin)) {
                Write-Result -Id $SCRIPT_ID -Status 'needs_admin' `
                    -Summary 'Administrator privileges are required to create bootable WinPE USB media.' `
                    -Data @{ isAdmin = $false; disk = $targetDisk } `
                    -Messages @('Re-run as Administrator after confirming the target USB disk.') `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            if (-not (Test-Path -LiteralPath (Join-Path $wsResolved 'media') -PathType Container)) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' `
                    -Summary "WorkspaceDir does not contain a WinPE 'media' folder initialized by copype.cmd." `
                    -Data @{ workspaceDir = $wsResolved; blocked = $true } `
                    -Messages @('Run copype.cmd (or BuildIso) to initialize a WinPE media layout before running CreateUsb.') `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            $usbParts = @(Get-Partition -DiskNumber $targetDisk.diskNumber -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter })
            if ($usbParts.Count -ne 1) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' `
                    -Summary "Verified USB Disk $($targetDisk.diskNumber) must have exactly one assigned drive letter (found $($usbParts.Count))." `
                    -Data @{ blocked = $true; disk = $targetDisk; partitionCount = $usbParts.Count } `
                    -Messages @('Assign a single drive letter to the target USB flash drive before running MakeWinPEMedia.cmd /UFD.') `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            $usbDrive = "$($usbParts[0].DriveLetter):".ToUpperInvariant()
            $sysDrive = if ($env:SystemDrive) { $env:SystemDrive.TrimEnd('\').ToUpperInvariant() } else { 'C:' }
            if ($usbDrive -eq $sysDrive) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' `
                    -Summary "BLOCKED: Resolved drive letter $usbDrive matches SystemDrive." `
                    -Data @{ blocked = $true; disk = $targetDisk; driveLetter = $usbDrive } `
                    -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            Write-Progress2 -Percent 30 -Text "Formatting USB drive $usbDrive ($($targetDisk.friendlyName)) with MakeWinPEMedia..."
            $envSetup = if ($envInfo.dandISetEnvPath) { "call `"$($envInfo.dandISetEnvPath)`" >nul && " } else { '' }
            $usbRes = Invoke-ValidatedCmdBatch -BatchCommandLine "${envSetup}call `"$($envInfo.makeWinPePath)`" /UFD /F `"$wsResolved`" $usbDrive"
            if ($usbRes.exitCode -ne 0) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' `
                    -Summary "MakeWinPEMedia.cmd /UFD failed with exit code $($usbRes.exitCode)" `
                    -Data @{ exitCode = $usbRes.exitCode; stdout = $usbRes.stdout; stderr = $usbRes.stderr; disk = $targetDisk; driveLetter = $usbDrive } `
                    -Messages @($usbRes.stderr, $usbRes.stdout) -Changed @() -BytesFreed 0 `
                    -Undo $null -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            Write-Progress2 -Percent 100 -Text "Bootable WinPE USB created on $usbDrive."
            Write-Result -Id $SCRIPT_ID -Status 'ok' `
                -Summary "Created bootable WinPE USB on Disk $($targetDisk.diskNumber) ($usbDrive, '$($targetDisk.friendlyName)')." `
                -Data ([ordered]@{
                    mode         = 'Apply'
                    disk         = $targetDisk
                    driveLetter  = $usbDrive
                    workspaceDir = $wsResolved
                }) `
                -Messages @($warningMsg) `
                -Changed @((Write-Change -Type 'disk' -Target "Disk $($targetDisk.diskNumber) ($usbDrive)" -Before $targetDisk.friendlyName -After 'WinPE bootable USB')) `
                -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }
    }
} catch {
    Write-Result -Id $SCRIPT_ID -Status 'error' -Summary "winpe_builder failed: $($_.Exception.Message)" `
        -Data @{ operation = $Operation; mode = $Mode } -Messages @($_.Exception.Message) `
        -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
    exit 0
}
