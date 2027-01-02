param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [ValidateSet('Export', 'Import', 'Remove')]
    [string]$Operation = 'Export',
    [string]$PackDir = '',
    [string]$InfName = '',
    [switch]$ConfirmRemoval
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$bootCriticalRemovePattern = '^(SCSIAdapter|HDC|DiskDrive|Net|System|Processor|ACPI|Volume|USB|Computer|Keyboard|Mouse)$'
$bootCriticalListPattern = '^(SCSIAdapter|HDC|DiskDrive|Net|System|Processor|ACPI|Volume|USB|Computer|Display|Keyboard|Mouse)$'

function ConvertTo-SafeFolderSegment {
    param(
        [AllowEmptyString()]
        [string]$Value,
        [string]$Fallback = 'Unknown'
    )
    if ([string]::IsNullOrWhiteSpace($Value)) { return $Fallback }
    $clean = ($Value -replace '[^A-Za-z0-9_-]', '_').Trim('_')
    $clean = $clean -replace '_+', '_'
    if ([string]::IsNullOrWhiteSpace($clean)) { return $Fallback }
    if ($clean.Length -gt 48) { $clean = $clean.Substring(0, 48).TrimEnd('_') }
    if ([string]::IsNullOrWhiteSpace($clean)) { return $Fallback }
    return $clean
}

function Test-SafePackPath {
    param(
        [AllowEmptyString()]
        [string]$RawPath
    )
    $res = @{ ok = $false; resolved = ''; reason = '' }
    if ([string]::IsNullOrWhiteSpace($RawPath)) {
        $res.reason = 'PackDir is required'
        return $res
    }
    if ($RawPath.IndexOf([char]0) -ge 0) {
        $res.reason = 'PackDir contains invalid null character'
        return $res
    }
    $trimmed = $RawPath.Trim()
    if ($trimmed -match '[\r\n]') {
        $res.reason = 'PackDir contains invalid control characters'
        return $res
    }
    if ($trimmed -match '(^|[\\/])\.\.([\\/]|$)') {
        $res.reason = 'PackDir must not contain path traversal segments (..)'
        return $res
    }
    try {
        $full = [System.IO.Path]::GetFullPath($trimmed).TrimEnd('\')
    } catch {
        $res.reason = "Invalid PackDir path: $($_.Exception.Message)"
        return $res
    }
    if ([string]::IsNullOrWhiteSpace($full) -or ($full -match '^[A-Za-z]:$')) {
        $res.reason = 'PackDir cannot be a bare drive root'
        return $res
    }
    $res.ok = $true
    $res.resolved = $full
    return $res
}

function Get-RelativeUnixPath {
    param(
        [string]$RootDir,
        [string]$FullPath
    )
    $rootNorm = [System.IO.Path]::GetFullPath($RootDir).TrimEnd('\') + '\'
    $fullNorm = [System.IO.Path]::GetFullPath($FullPath)
    if ($fullNorm.StartsWith($rootNorm, [System.StringComparison]::OrdinalIgnoreCase)) {
        return ($fullNorm.Substring($rootNorm.Length) -replace '\\', '/')
    }
    return ([System.IO.Path]::GetFileName($fullNorm))
}

function Test-ChildPathInsideRoot {
    param(
        [string]$RootDir,
        [string]$CandidatePath
    )
    try {
        $rootFull = [System.IO.Path]::GetFullPath($RootDir).TrimEnd('\') + '\'
        $candFull = [System.IO.Path]::GetFullPath($CandidatePath)
        return $candFull.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase)
    } catch {
        return $false
    }
}

function Get-ProblemDeviceCount {
    try {
        if (Get-Command -Name 'Get-PnpDevice' -ErrorAction SilentlyContinue) {
            return @(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.Status -ne 'OK' }).Count
        }
    } catch {}
    try {
        return @(Get-CimInstance -ClassName Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object { $null -ne $_.ConfigManagerErrorCode -and [int]$_.ConfigManagerErrorCode -ne 0 }).Count
    } catch {}
    return -1
}

function Get-SystemMfgModel {
    $mfg = 'Unknown'
    $model = 'PC'
    try {
        $cs = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop
        if ($cs) {
            if (-not [string]::IsNullOrWhiteSpace([string]$cs.Manufacturer)) { $mfg = [string]$cs.Manufacturer }
            if (-not [string]::IsNullOrWhiteSpace([string]$cs.Model)) { $model = [string]$cs.Model }
        }
    } catch {}
    return @{
        manufacturer = $mfg.Trim()
        model        = $model.Trim()
        folderName   = (ConvertTo-SafeFolderSegment -Value $mfg -Fallback 'Unknown') + '_' + (ConvertTo-SafeFolderSegment -Value $model -Fallback 'PC')
    }
}

if ($Mode -eq 'Undo') {
    Write-Result -Id 'drv_manage' -Status 'unsupported' `
        -Summary 'Driver export, import, and removal operations do not support automated Undo' `
        -Data @{ operation = $Operation } -Messages @() -Changed @() -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}

try {
    if ($Operation -eq 'Export') {
        $pathCheck = Test-SafePackPath -RawPath $PackDir
        if (-not $pathCheck.ok) {
            Write-Result -Id 'drv_manage' -Status 'fail' -Summary "BLOCKED: $($pathCheck.reason)" `
                -Data @{ operation = 'Export'; blocked = $true; badArgs = $true; reason = $pathCheck.reason } `
                -Messages @($pathCheck.reason) -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $sysInfo = Get-SystemMfgModel
        $exportDir = Join-Path $pathCheck.resolved $sysInfo.folderName
        if (-not (Test-ChildPathInsideRoot -RootDir $pathCheck.resolved -CandidatePath $exportDir)) {
            Write-Result -Id 'drv_manage' -Status 'fail' -Summary 'BLOCKED: Export target escaped PackDir' `
                -Data @{ operation = 'Export'; blocked = $true; badArgs = $true } `
                -Messages @('Computed export folder is outside PackDir.') -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $oemDrivers = @()
        try {
            $signed = @(Get-CimInstance -ClassName Win32_PnPSignedDriver -ErrorAction Stop)
            foreach ($d in $signed) {
                $inf = [string]$d.InfName
                if ($inf -match '^oem\d+\.inf$') {
                    $dtStr = ''
                    if ($null -ne $d.DriverDate) {
                        try { $dtStr = ([datetime]$d.DriverDate).ToString('yyyy-MM-dd') } catch {}
                    }
                    $cls = [string]$d.DeviceClass
                    $oemDrivers += [ordered]@{
                        deviceName   = if ($d.DeviceName) { [string]$d.DeviceName } else { [string]$d.Description }
                        deviceClass  = $cls
                        hardwareId   = [string]$d.HardWareID
                        provider     = [string]$d.DriverProviderName
                        version      = [string]$d.DriverVersion
                        driverDate   = $dtStr
                        infName      = $inf.ToLowerInvariant()
                        signer       = [string]$d.Signer
                        isSigned     = [bool]$d.IsSigned
                        isThirdParty = $true
                        bootCritical = [bool]($cls -match $bootCriticalListPattern)
                    }
                }
            }
        } catch {}

        if ($Mode -eq 'Preview') {
            $changes = @(
                (Write-Change -Type 'folder' -Target $exportDir -Before 'planned export' -After "$($oemDrivers.Count) third-party OEM driver(s)")
            )
            Write-Result -Id 'drv_manage' -Status 'ok' `
                -Summary "Preview: Export $($oemDrivers.Count) third-party driver(s) for $($sysInfo.manufacturer) $($sysInfo.model) to $exportDir" `
                -Data @{
                    operation       = 'Export'
                    exportPath      = $exportDir
                    manufacturer    = $sysInfo.manufacturer
                    model           = $sysInfo.model
                    thirdPartyCount = $oemDrivers.Count
                    drivers         = @($oemDrivers)
                } `
                -Messages @('Uses pnputil.exe /export-driver * <exportDir> and writes SHA-256 driver_pack_manifest.json.') `
                -Changed $changes -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'drv_manage' -Status 'needs_admin' -Summary 'Administrator privileges required to export drivers' `
                -Data @{ operation = 'Export'; exportPath = $exportDir } `
                -Messages @('ADMIN-LOCKED') -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        if (Test-ProtectedPath -Path $exportDir) {
            Write-Result -Id 'drv_manage' -Status 'fail' -Summary "BLOCKED: Protected path $exportDir" `
                -Data @{ operation = 'Export'; blocked = $true; exportPath = $exportDir } `
                -Messages @($exportDir) -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        Write-Progress2 -Percent 15 -Text 'Creating driver pack directory'
        New-Item -ItemType Directory -Path $exportDir -Force | Out-Null

        Write-Progress2 -Percent 35 -Text 'Exporting third-party drivers via pnputil'
        $prevEap = $ErrorActionPreference
        $pnpOut = ''
        $pnpExit = -1
        try {
            $ErrorActionPreference = 'Continue'
            $pnpOut = ((& pnputil.exe /export-driver '*' $exportDir 2>&1) | Out-String).Trim()
            $pnpExit = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $prevEap
        }

        Write-Progress2 -Percent 75 -Text 'Computing SHA-256 hashes and writing manifest'
        $exportedFiles = @(Get-ChildItem -LiteralPath $exportDir -Recurse -File -ErrorAction SilentlyContinue | Where-Object {
            $_.Extension -in @('.inf', '.sys', '.cat')
        } | Sort-Object FullName)

        $infCount = @($exportedFiles | Where-Object { $_.Extension -ieq '.inf' }).Count
        $manifestFiles = @()
        $totalBytes = [int64]0
        foreach ($f in $exportedFiles) {
            $hash = ''
            try {
                $hash = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
            } catch {}
            $rel = Get-RelativeUnixPath -RootDir $exportDir -FullPath $f.FullName
            $len = [int64]$f.Length
            $totalBytes += $len
            $manifestFiles += [ordered]@{
                rel    = $rel
                sha256 = $hash
                bytes  = $len
            }
        }

        $manifestPath = Join-Path $exportDir 'driver_pack_manifest.json'
        $manifest = [ordered]@{
            schemaVersion = 1
            manufacturer  = $sysInfo.manufacturer
            model         = $sysInfo.model
            exportedAt    = (Get-Date).ToUniversalTime().ToString('o')
            driverCount   = $oemDrivers.Count
            infCount      = $infCount
            fileCount     = $manifestFiles.Count
            totalBytes    = $totalBytes
            drivers       = @($oemDrivers)
            files         = @($manifestFiles)
        }
        $manifestJson = $manifest | ConvertTo-Json -Depth 6
        [System.IO.File]::WriteAllText($manifestPath, $manifestJson + "`n", [System.Text.UTF8Encoding]::new($false))

        $status = if ($infCount -eq 0) {
            'fail'
        } elseif ($pnpExit -ne 0) {
            'warn'
        } else {
            'ok'
        }
        $summary = if ($infCount -eq 0) {
            "Driver export produced 0 .inf packages (pnputil exit=$pnpExit)"
        } elseif ($pnpExit -ne 0) {
            "Exported $infCount .inf package(s) ($($manifestFiles.Count) files) with warnings (pnputil exit=$pnpExit)"
        } else {
            "Exported $infCount .inf package(s) ($($manifestFiles.Count) files, $([Math]::Round($totalBytes / 1MB, 1)) MB) to $exportDir"
        }

        $changes = @(
            (Write-Change -Type 'folder' -Target $exportDir -Before 'new pack' -After "$infCount .inf, $($manifestFiles.Count) files"),
            (Write-Change -Type 'file' -Target $manifestPath -Before 'none' -After 'SHA-256 manifest written')
        )
        $msgs = @()
        if ($pnpOut) {
            $tail = @($pnpOut -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -Last 8)
            $msgs += $tail
        }

        Write-Progress2 -Percent 100 -Text 'Driver export complete'
        Write-Result -Id 'drv_manage' -Status $status -Summary $summary `
            -Data @{
                operation       = 'Export'
                exportPath      = $exportDir
                manifestPath    = $manifestPath
                manufacturer    = $sysInfo.manufacturer
                model           = $sysInfo.model
                thirdPartyCount = $oemDrivers.Count
                infCount        = $infCount
                fileCount       = $manifestFiles.Count
                totalBytes      = $totalBytes
                exitCode        = $pnpExit
            } `
            -Messages @($msgs) -Changed $changes -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'Import') {
        $pathCheck = Test-SafePackPath -RawPath $PackDir
        if (-not $pathCheck.ok) {
            Write-Result -Id 'drv_manage' -Status 'fail' -Summary "BLOCKED: $($pathCheck.reason)" `
                -Data @{ operation = 'Import'; blocked = $true; badArgs = $true; reason = $pathCheck.reason } `
                -Messages @($pathCheck.reason) -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $resolvedDir = $pathCheck.resolved
        if (-not (Test-Path -LiteralPath $resolvedDir -PathType Container)) {
            Write-Result -Id 'drv_manage' -Status 'fail' -Summary "Driver pack directory not found: $resolvedDir" `
                -Data @{ operation = 'Import'; blocked = $true; packDir = $resolvedDir } `
                -Messages @('Directory does not exist.') -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $infFiles = @(Get-ChildItem -LiteralPath $resolvedDir -Filter '*.inf' -Recurse -File -ErrorAction SilentlyContinue | Sort-Object FullName)
        if ($infFiles.Count -eq 0) {
            Write-Result -Id 'drv_manage' -Status 'fail' -Summary "No .inf driver packages found in $resolvedDir" `
                -Data @{ operation = 'Import'; blocked = $true; packDir = $resolvedDir; infCount = 0 } `
                -Messages @('Select a directory containing extracted .inf driver packages.') -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $manifestPath = Join-Path $resolvedDir 'driver_pack_manifest.json'
        $integrityState = 'Unknown'
        $integrityIssues = @()
        $warnings = @()
        $verifiedCount = 0
        $manifestMeta = $null

        if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
            try {
                $manifestMeta = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
                if ($null -eq $manifestMeta -or $null -eq $manifestMeta.files -or @($manifestMeta.files).Count -eq 0) {
                    $integrityState = 'Invalid'
                    $integrityIssues += 'Manifest files list is empty or malformed.'
                } else {
                    $allValid = $true
                    foreach ($entry in @($manifestMeta.files)) {
                        $rel = [string]$entry.rel
                        $expectedHash = ([string]$entry.sha256).Trim().ToLowerInvariant()
                        if ([string]::IsNullOrWhiteSpace($rel) -or $rel.IndexOf([char]0) -ge 0 -or [System.IO.Path]::IsPathRooted($rel) -or ($rel -match '(^|[\\/])\.\.([\\/]|$)')) {
                            $allValid = $false
                            $integrityIssues += "Unsafe manifest relative path: $rel"
                            continue
                        }
                        if ([string]::IsNullOrWhiteSpace($expectedHash) -or ($expectedHash -notmatch '^[a-f0-9]{64}$')) {
                            $allValid = $false
                            $integrityIssues += "Invalid SHA-256 entry for: $rel"
                            continue
                        }
                        $candidate = Join-Path $resolvedDir ($rel -replace '/', '\')
                        if (-not (Test-ChildPathInsideRoot -RootDir $resolvedDir -CandidatePath $candidate)) {
                            $allValid = $false
                            $integrityIssues += "Manifest path escapes pack directory: $rel"
                            continue
                        }
                        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
                            $allValid = $false
                            $integrityIssues += "Missing file listed in manifest: $rel"
                            continue
                        }
                        $actualHash = (Get-FileHash -LiteralPath $candidate -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
                        if ($actualHash -ne $expectedHash) {
                            $allValid = $false
                            $integrityIssues += "SHA-256 mismatch: $rel"
                            continue
                        }
                        $verifiedCount++
                    }
                    $integrityState = if ($allValid) { 'Verified' } else { 'Invalid' }
                }
            } catch {
                $integrityState = 'Invalid'
                $integrityIssues += "Failed to parse or verify driver_pack_manifest.json: $($_.Exception.Message)"
            }
        } else {
            $integrityState = 'Unknown'
            $warnings += 'Unsigned/unverified pack: driver_pack_manifest.json is missing. Verify source before installing.'
        }

        if ($integrityState -eq 'Invalid') {
            $warnings += 'Driver pack failed SHA-256 integrity verification and cannot be installed.'
        }

        $packages = @($infFiles | ForEach-Object {
            [ordered]@{
                rel   = Get-RelativeUnixPath -RootDir $resolvedDir -FullPath $_.FullName
                name  = $_.Name
                bytes = [int64]$_.Length
            }
        })

        if ($Mode -eq 'Preview') {
            $prevStatus = if ($integrityState -eq 'Invalid') { 'fail' } elseif ($integrityState -eq 'Unknown') { 'warn' } else { 'ok' }
            $prevSummary = "Preview: $($infFiles.Count) .inf package(s) in pack (integrity: $integrityState)"
            Write-Result -Id 'drv_manage' -Status $prevStatus -Summary $prevSummary `
                -Data @{
                    operation       = 'Import'
                    packDir         = $resolvedDir
                    infCount        = $infFiles.Count
                    verifiedCount   = $verifiedCount
                    integrityState  = $integrityState
                    integrityIssues = @($integrityIssues)
                    packages        = @($packages)
                } `
                -Messages @($integrityIssues) -Warnings @($warnings) -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        # Block tampered packs before executing pnputil
        if ($integrityState -eq 'Invalid') {
            Write-Result -Id 'drv_manage' -Status 'fail' `
                -Summary "BLOCKED: Driver pack failed SHA-256 integrity verification ($($integrityIssues.Count) issue(s))" `
                -Data @{
                    operation       = 'Import'
                    blocked         = $true
                    packDir         = $resolvedDir
                    integrityState  = 'Invalid'
                    integrityIssues = @($integrityIssues)
                    infCount        = $infFiles.Count
                } `
                -Messages @($integrityIssues) -Warnings @($warnings) -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'drv_manage' -Status 'needs_admin' -Summary 'Administrator privileges required to import drivers' `
                -Data @{ operation = 'Import'; packDir = $resolvedDir; integrityState = $integrityState } `
                -Messages @('ADMIN-LOCKED') -Warnings @($warnings) -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $beforeProblems = Get-ProblemDeviceCount
        Write-Progress2 -Percent 30 -Text "Installing $($infFiles.Count) driver package(s) via pnputil"
        $infGlob = Join-Path $resolvedDir '*.inf'
        $prevEap = $ErrorActionPreference
        $pnpOut = ''
        $pnpExit = -1
        try {
            $ErrorActionPreference = 'Continue'
            $pnpOut = ((& pnputil.exe /add-driver $infGlob /subdirs /install 2>&1) | Out-String).Trim()
            $pnpExit = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $prevEap
        }

        Write-Progress2 -Percent 85 -Text 'Verifying PnP device status'
        $afterProblems = Get-ProblemDeviceCount
        $rebootRequired = ($pnpExit -eq 3010)
        $status = if ($pnpExit -eq 0 -or $pnpExit -eq 259) {
            if ($integrityState -eq 'Unknown') { 'warn' } else { 'ok' }
        } elseif ($rebootRequired) {
            'warn'
        } else {
            'fail'
        }

        if ($rebootRequired) {
            $warnings += 'Windows reported a reboot is required to complete driver installation (exit 3010).'
        }
        $summary = if ($rebootRequired) {
            "Imported driver pack ($($infFiles.Count) .inf); reboot required (exit 3010)"
        } elseif ($pnpExit -eq 0 -or $pnpExit -eq 259) {
            "Imported driver pack ($($infFiles.Count) .inf, integrity: $integrityState, exit $pnpExit); problem devices: $beforeProblems -> $afterProblems"
        } else {
            "Driver import failed (pnputil exit=$pnpExit)"
        }

        $msgs = @()
        if ($pnpOut) {
            $msgs += @($pnpOut -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -Last 10)
        }
        $verification = [ordered]@{
            exitCode       = $pnpExit
            rebootRequired = $rebootRequired
            problemsBefore = $beforeProblems
            problemsAfter  = $afterProblems
        }
        $changes = @(
            (Write-Change -Type 'drivers' -Target $resolvedDir -Before "problems=$beforeProblems" -After "exit=$pnpExit, problems=$afterProblems")
        )

        Write-Progress2 -Percent 100 -Text 'Driver import complete'
        Write-Result -Id 'drv_manage' -Status $status -Summary $summary `
            -Data @{
                operation       = 'Import'
                packDir         = $resolvedDir
                infCount        = $infFiles.Count
                verifiedCount   = $verifiedCount
                integrityState  = $integrityState
                exitCode        = $pnpExit
                rebootRequired  = $rebootRequired
                problemsBefore  = $beforeProblems
                problemsAfter   = $afterProblems
            } `
            -Messages @($msgs) -Warnings @($warnings) -Changed $changes -Verification $verification -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'Remove') {
        # Strict validation: ONLY oem<digits>.inf is permitted
        $rawInf = if ($null -eq $InfName) { '' } else { $InfName.Trim() }
        if ($rawInf -cnotmatch '\A(?i)oem\d+\.inf\z') {
            Write-Result -Id 'drv_manage' -Status 'fail' `
                -Summary "BLOCKED: Invalid INF name '$rawInf'. Only oem<N>.inf third-party packages are permitted." `
                -Data @{
                    operation = 'Remove'
                    blocked   = $true
                    badArgs   = $true
                    infName   = $rawInf
                    reason    = 'INF name must strictly match ^oem<digits>.inf$'
                } `
                -Messages @('Refusing to touch built-in or malformed INF package names.') -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $cleanInf = $rawInf.ToLowerInvariant()
        $pnpMap = @{}
        if (Get-Command -Name 'Get-PnpDevice' -ErrorAction SilentlyContinue) {
            try {
                foreach ($dev in @(Get-PnpDevice -ErrorAction SilentlyContinue)) {
                    $id = [string]$dev.InstanceId
                    if (-not [string]::IsNullOrWhiteSpace($id)) {
                        $pnpMap[$id.ToUpperInvariant()] = $dev
                    }
                }
            } catch {}
        }

        $matchedDevices = @()
        $blocked = $false
        $blockReason = ''
        $signed = @()
        try {
            $signed = @(Get-CimInstance -ClassName Win32_PnPSignedDriver -ErrorAction SilentlyContinue)
        } catch {}

        foreach ($drv in $signed) {
            $drvInf = ([string]$drv.InfName).Trim().ToLowerInvariant()
            if ($drvInf -ne $cleanInf) { continue }

            $devId = [string]$drv.DeviceID
            $idKey = if (-not [string]::IsNullOrWhiteSpace($devId)) { $devId.ToUpperInvariant() } else { '' }
            $pnpDev = if ($idKey -and $pnpMap.ContainsKey($idKey)) { $pnpMap[$idKey] } else { $null }

            $devClass = [string]$drv.DeviceClass
            if ([string]::IsNullOrWhiteSpace($devClass) -and $null -ne $pnpDev) {
                $devClass = [string]$pnpDev.Class
            }
            $present = if ($null -ne $pnpDev) { [bool]$pnpDev.Present } else { $false }
            $devStatus = if ($null -ne $pnpDev) { [string]$pnpDev.Status } else { 'Unknown' }

            $isBootCritical = [bool]($devClass -match $bootCriticalRemovePattern)
            $isActive = [bool]($present -and $devStatus -eq 'OK')
            if ($isBootCritical -or $isActive) {
                $blocked = $true
                $blockReason = 'Boot-critical, storage, network, or currently required driver cannot be removed'
            }

            $matchedDevices += [ordered]@{
                deviceName   = if ($drv.DeviceName) { [string]$drv.DeviceName } else { [string]$drv.Description }
                deviceClass  = $devClass
                provider     = [string]$drv.DriverProviderName
                version      = [string]$drv.DriverVersion
                signer       = [string]$drv.Signer
                present      = $present
                status       = $devStatus
                bootCritical = $isBootCritical
                active       = $isActive
            }
        }

        $warnings = @()
        if ($blocked) {
            $warnings += $blockReason
        } elseif ($matchedDevices.Count -eq 0) {
            $warnings += "No currently bound Win32_PnPSignedDriver matched $cleanInf (may be staged/unused in Driver Store)."
        }

        if ($Mode -eq 'Preview') {
            $prevStatus = if ($blocked) { 'warn' } else { 'ok' }
            $prevSummary = if ($blocked) {
                "Preview: $cleanInf is BLOCKED ($($matchedDevices.Count) matched device(s)) - $blockReason"
            } else {
                "Preview: $cleanInf matched $($matchedDevices.Count) device(s); explicit confirmation required to delete"
            }
            Write-Result -Id 'drv_manage' -Status $prevStatus -Summary $prevSummary `
                -Data @{
                    operation      = 'Remove'
                    infName        = $cleanInf
                    blocked        = $blocked
                    reason         = $blockReason
                    matchedCount   = $matchedDevices.Count
                    matchedDevices = @($matchedDevices)
                } `
                -Messages @() -Warnings @($warnings) -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        # Hard guard: never remove boot-critical or active required drivers
        if ($blocked) {
            Write-Result -Id 'drv_manage' -Status 'fail' `
                -Summary "BLOCKED: $cleanInf - $blockReason" `
                -Data @{
                    operation      = 'Remove'
                    blocked        = $true
                    reason         = $blockReason
                    infName        = $cleanInf
                    matchedCount   = $matchedDevices.Count
                    matchedDevices = @($matchedDevices)
                } `
                -Messages @($blockReason) -Warnings @($warnings) -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        # Require explicit -ConfirmRemoval switch
        if (-not $ConfirmRemoval) {
            $confirmReason = 'Explicit -ConfirmRemoval switch is required before removing a driver package'
            Write-Result -Id 'drv_manage' -Status 'fail' `
                -Summary "BLOCKED: $cleanInf removal requires -ConfirmRemoval" `
                -Data @{
                    operation      = 'Remove'
                    blocked        = $true
                    reason         = $confirmReason
                    infName        = $cleanInf
                    matchedCount   = $matchedDevices.Count
                    matchedDevices = @($matchedDevices)
                } `
                -Messages @($confirmReason) -Warnings @($warnings) -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'drv_manage' -Status 'needs_admin' -Summary 'Administrator privileges required to remove driver package' `
                -Data @{ operation = 'Remove'; infName = $cleanInf } `
                -Messages @('ADMIN-LOCKED') -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        Write-Progress2 -Percent 35 -Text "Removing driver package $cleanInf (without /force)"
        $prevEap = $ErrorActionPreference
        $delOut = ''
        $delExit = -1
        $enumOut = ''
        try {
            $ErrorActionPreference = 'Continue'
            $delOut = ((& pnputil.exe /delete-driver $cleanInf 2>&1) | Out-String).Trim()
            $delExit = $LASTEXITCODE
            Write-Progress2 -Percent 80 -Text 'Verifying removal with pnputil /enum-drivers'
            $enumOut = ((& pnputil.exe /enum-drivers 2>&1) | Out-String)
        } finally {
            $ErrorActionPreference = $prevEap
        }

        $stillPresent = [bool]($enumOut -match ('(?im)\b' + [regex]::Escape($cleanInf) + '\b'))
        $status = if ($delExit -eq 0 -and -not $stillPresent) { 'ok' } else { 'fail' }
        $summary = if ($status -eq 'ok') {
            "Removed driver package $cleanInf and verified absent from Driver Store"
        } else {
            "Failed to remove $cleanInf (exit=$delExit, stillPresent=$stillPresent)"
        }
        $msgs = @()
        if ($delOut) {
            $msgs += @($delOut -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -Last 8)
        }
        $changes = @(
            (Write-Change -Type 'driver' -Target $cleanInf -Before 'installed' -After $(if ($stillPresent) { 'still present' } else { 'removed' }))
        )
        $verification = [ordered]@{
            exitCode     = $delExit
            stillPresent = $stillPresent
            method       = 'pnputil /enum-drivers'
        }

        Write-Progress2 -Percent 100 -Text 'Driver removal check complete'
        Write-Result -Id 'drv_manage' -Status $status -Summary $summary `
            -Data @{
                operation      = 'Remove'
                infName        = $cleanInf
                blocked        = $false
                stillPresent   = $stillPresent
                exitCode       = $delExit
                matchedDevices = @($matchedDevices)
            } `
            -Messages @($msgs) -Warnings @($warnings) -Changed $changes -Verification $verification -Risk 'caution' -NeedsAdmin $true
        exit 0
    }
} catch {
    Write-Result -Id 'drv_manage' -Status 'fail' -Summary "Driver management ($Operation) failed" `
        -Data @{ operation = $Operation; blocked = $false } `
        -Messages @($_.Exception.Message) -Changed @() -Risk 'caution' -NeedsAdmin $true
}
exit 0
