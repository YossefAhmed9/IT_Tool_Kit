param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [ValidateSet('InspectDisksAndImages', 'OfflineDriverExport', 'CrashDumpCheck', 'BootRepairDiag', 'SafeDataCopy')]
    [string]$Operation = 'InspectDisksAndImages',
    [string]$TargetVolume = 'C:',
    [string]$OutputDir = '',
    [string]$SourcePath = '',
    [string]$DestPath = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$SCRIPT_ID = 'winpe_offline_tools'
$UTF8_NO_BOM = New-Object System.Text.UTF8Encoding($false)
$RECOVERY_KEY_PATTERN = '\b\d{6}(?:-\d{6}){7}\b'

function ConvertTo-NormalizedVolume {
    param(
        [AllowEmptyString()]
        [string]$Volume
    )
    if ([string]::IsNullOrWhiteSpace($Volume)) { return '' }
    $norm = $Volume.Trim().TrimEnd('\').ToUpperInvariant()
    if ($norm -match '^[A-Z]:$') {
        return $norm
    }
    return ''
}

function Test-VolumeBitLockerLocked {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Volume
    )
    $vol = ConvertTo-NormalizedVolume -Volume $Volume
    if (-not $vol) { return 'Unknown' }

    # Never attempt to bypass or extract BitLocker keys; read-only status check only.
    try {
        if (Get-Command -Name 'Get-BitLockerVolume' -ErrorAction SilentlyContinue) {
            $bv = Get-BitLockerVolume -MountPoint $vol -ErrorAction Stop
            if ($null -ne $bv) {
                $lockStr = [string]$bv.LockStatus
                $volStr = [string]$bv.VolumeStatus
                if ($lockStr -eq 'Locked') { return 'Locked' }
                if ($lockStr -eq 'Unlocked') {
                    if ($volStr -eq 'FullyDecrypted') { return 'Unencrypted' }
                    return 'Unlocked'
                }
            }
        }
    } catch {}

    if (Get-Command -Name 'manage-bde' -ErrorAction SilentlyContinue) {
        $prevEap = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            $raw = ((& manage-bde -status $vol 2>&1) | Out-String)
            if ($raw -match 'Lock Status:\s*(.+)') {
                $lockVal = $Matches[1].Trim()
                if ($lockVal -match '^Locked') { return 'Locked' }
                if ($lockVal -match '^Unlocked') {
                    if ($raw -match 'Conversion Status:\s*Fully Decrypted' -and $raw -match 'Percentage Encrypted:\s*0(?:\.0+)?%') {
                        return 'Unencrypted'
                    }
                    return 'Unlocked'
                }
            }
        } catch {} finally {
            $ErrorActionPreference = $prevEap
        }
    }

    return 'Unknown'
}

function Test-SafeTransferPath {
    param(
        [AllowEmptyString()]
        [string]$RawPath,
        [string]$FieldName = 'Path'
    )
    $res = @{
        ok       = $false
        resolved = ''
        isUnc    = $false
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

    $isUnc = $trimmed.StartsWith('\\')
    if ($isUnc) {
        if ($trimmed -notmatch '^\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9$._-]+(?:\\.*)?$') {
            $res.reason = "$FieldName has an invalid UNC path format"
            return $res
        }
        $res.isUnc = $true
    } elseif ($trimmed.StartsWith('//')) {
        $res.reason = "$FieldName uses invalid slash-prefix UNC format"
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
    if (-not $isUnc -and (Test-ProtectedPath -Path $full)) {
        $res.reason = "$FieldName resolves to a protected system or user path"
        return $res
    }
    $res.ok = $true
    $res.resolved = $full
    return $res
}

function Get-SafeOutputDirCheck {
    param(
        [AllowEmptyString()]
        [string]$RawPath
    )
    $check = Test-SafeTransferPath -RawPath $RawPath -FieldName 'OutputDir'
    if (-not $check.ok) { return $check }
    if ($check.resolved -match '["&|<>^%]') {
        return @{
            ok       = $false
            resolved = ''
            isUnc    = $check.isUnc
            reason   = 'OutputDir contains characters disallowed for DISM invocation'
        }
    }
    return $check
}

function Invoke-SafeCopyWalk {
    param(
        [Parameter(Mandatory = $true)]
        [string]$SourceRoot,
        [Parameter(Mandatory = $true)]
        [string]$DestRoot,
        [switch]$PerformCopy
    )
    $stats = [ordered]@{
        fileCount      = 0
        copiedCount    = 0
        totalBytes     = [int64]0
        copiedBytes    = [int64]0
        skippedReparse = 0
        skippedLocked  = 0
        failedCount    = 0
        entries        = @()
    }
    $logEntries = New-Object System.Collections.Generic.List[string]

    $srcItem = Get-Item -LiteralPath $SourceRoot -Force -ErrorAction Stop
    if (($srcItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
        $stats.skippedReparse = 1
        $logEntries.Add("SKIP_REPARSE: $SourceRoot")
        $stats.entries = @($logEntries)
        return $stats
    }

    if (-not $srcItem.PSIsContainer) {
        $stats.fileCount = 1
        $stats.totalBytes = [int64]$srcItem.Length
        if ($PerformCopy) {
            try {
                if (-not (Test-Path -LiteralPath $DestRoot -PathType Container)) {
                    New-Item -ItemType Directory -Path $DestRoot -Force | Out-Null
                }
                $targetFile = Join-Path $DestRoot $srcItem.Name
                Copy-Item -LiteralPath $srcItem.FullName -Destination $targetFile -Force -ErrorAction Stop
                $stats.copiedCount = 1
                $stats.copiedBytes = [int64]$srcItem.Length
                $logEntries.Add("COPIED: $($srcItem.Name) ($($srcItem.Length) bytes)")
            } catch {
                $stats.skippedLocked++
                $stats.failedCount++
                $safeErr = ($_.Exception.Message -replace $RECOVERY_KEY_PATTERN, '[REDACTED_RECOVERY_KEY]')
                $logEntries.Add("SKIP_ERROR: $($srcItem.Name) :: $safeErr")
            }
        }
        $stats.entries = @($logEntries)
        return $stats
    }

    $srcPrefix = $SourceRoot.TrimEnd('\') + '\'
    $stack = New-Object System.Collections.Generic.Stack[string]
    $stack.Push($SourceRoot)

    while ($stack.Count -gt 0) {
        $currentDir = $stack.Pop()
        $dirInfo = $null
        try {
            $dirInfo = New-Object System.IO.DirectoryInfo($currentDir)
        } catch {
            $stats.failedCount++
            continue
        }

        try {
            foreach ($fi in $dirInfo.EnumerateFiles()) {
                try {
                    if (($fi.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                        $stats.skippedReparse++
                        $logEntries.Add("SKIP_REPARSE: $($fi.FullName)")
                        continue
                    }
                    $rel = if ($fi.FullName.StartsWith($srcPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                        $fi.FullName.Substring($srcPrefix.Length)
                    } else {
                        $fi.Name
                    }
                    $stats.fileCount++
                    $stats.totalBytes += [int64]$fi.Length
                    if ($PerformCopy) {
                        $destFile = Join-Path $DestRoot $rel
                        $destFileDir = Split-Path -Parent $destFile
                        if (-not (Test-Path -LiteralPath $destFileDir -PathType Container)) {
                            New-Item -ItemType Directory -Path $destFileDir -Force | Out-Null
                        }
                        Copy-Item -LiteralPath $fi.FullName -Destination $destFile -Force -ErrorAction Stop
                        $stats.copiedCount++
                        $stats.copiedBytes += [int64]$fi.Length
                        $logEntries.Add("COPIED: $rel ($($fi.Length) bytes)")
                    }
                } catch {
                    $stats.skippedLocked++
                    $stats.failedCount++
                    $safeErr = ($_.Exception.Message -replace $RECOVERY_KEY_PATTERN, '[REDACTED_RECOVERY_KEY]')
                    $logEntries.Add("SKIP_LOCKED: $($fi.FullName) :: $safeErr")
                }
            }
        } catch {
            $stats.failedCount++
            $safeErr = ($_.Exception.Message -replace $RECOVERY_KEY_PATTERN, '[REDACTED_RECOVERY_KEY]')
            $logEntries.Add("DIR_ERROR: $currentDir :: $safeErr")
        }

        try {
            foreach ($sub in $dirInfo.EnumerateDirectories()) {
                try {
                    if (($sub.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                        $stats.skippedReparse++
                        $logEntries.Add("SKIP_REPARSE_DIR: $($sub.FullName)")
                        continue
                    }
                    $stack.Push($sub.FullName)
                } catch {
                    $stats.failedCount++
                }
            }
        } catch {
            $stats.failedCount++
        }
    }

    $stats.entries = @($logEntries)
    return $stats
}

if ($Mode -eq 'Undo') {
    Write-Result -Id $SCRIPT_ID -Status 'unsupported' `
        -Summary 'Offline recovery tools do not support automatic undo.' `
        -Data @{ operation = $Operation } -Messages @() -Changed @() -BytesFreed 0 `
        -Undo $null -Risk 'caution' -NeedsAdmin $false
    exit 0
}

try {
    switch ($Operation) {
        'InspectDisksAndImages' {
            Write-Progress2 -Percent 20 -Text 'Enumerating filesystem volumes...'
            $rawVols = @(Get-Volume -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter } | Sort-Object DriveLetter)
            $volumes = @()
            $warnings = @()
            $lockedCount = 0
            $offlineOsCount = 0

            $total = [Math]::Max(1, $rawVols.Count)
            $idx = 0
            foreach ($v in $rawVols) {
                $idx++
                $mp = "$($v.DriveLetter):".ToUpperInvariant()
                $pct = 20 + [int](($idx / $total) * 70)
                Write-Progress2 -Percent $pct -Text "Inspecting volume $mp..."

                $ntoskrnl = "$mp\Windows\System32\ntoskrnl.exe"
                $hasOfflineWindows = $false
                $osVersion = ''
                try {
                    $hasOfflineWindows = Test-Path -LiteralPath $ntoskrnl -PathType Leaf -ErrorAction SilentlyContinue
                    if ($hasOfflineWindows) {
                        $offlineOsCount++
                        $fvi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($ntoskrnl)
                        if ($fvi -and $fvi.ProductVersion) {
                            $osVersion = [string]$fvi.ProductVersion
                        }
                    }
                } catch {}

                $blStatus = Test-VolumeBitLockerLocked -Volume $mp
                $blLocked = ($blStatus -eq 'Locked')
                if ($blLocked) {
                    $lockedCount++
                    $warnings += "Volume $mp is BitLocker-locked. Valid recovery credentials are required before accessing protected data."
                }

                $sizeGb = 0
                $freeGb = 0
                try {
                    if ($v.Size) { $sizeGb = [Math]::Round(([double]$v.Size / 1GB), 2) }
                    if ($v.SizeRemaining) { $freeGb = [Math]::Round(([double]$v.SizeRemaining / 1GB), 2) }
                } catch {}

                $volumes += [ordered]@{
                    volume            = $mp
                    label             = [string]$v.FileSystemLabel
                    fileSystem        = [string]$v.FileSystem
                    driveType         = [string]$v.DriveType
                    healthStatus      = [string]$v.HealthStatus
                    sizeGb            = $sizeGb
                    freeGb            = $freeGb
                    hasOfflineWindows = [bool]$hasOfflineWindows
                    osVersion         = $osVersion
                    bitLockerStatus   = $blStatus
                    bitLockerLocked   = [bool]$blLocked
                }
            }

            Write-Progress2 -Percent 100 -Text 'Volume inspection complete.'
            $summary = "Inspected $($volumes.Count) volume(s): $offlineOsCount Windows image(s), $lockedCount BitLocker-locked."
            Write-Result -Id $SCRIPT_ID -Status 'ok' -Summary $summary `
                -Data ([ordered]@{
                    volumeCount          = $volumes.Count
                    offlineWindowsCount  = $offlineOsCount
                    bitLockerLockedCount = $lockedCount
                    volumes              = @($volumes)
                }) `
                -Messages @($warnings) -Warnings @($warnings) -Changed @() -BytesFreed 0 `
                -Undo $null -Risk 'caution' -NeedsAdmin $false
            exit 0
        }

        'OfflineDriverExport' {
            $vol = ConvertTo-NormalizedVolume -Volume $TargetVolume
            if (-not $vol) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary "Invalid TargetVolume '$TargetVolume' (expected e.g. C:)" `
                    -Data @{ badArgs = $true } -Messages @() -Changed @() -BytesFreed 0 `
                    -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }
            $outCheck = Get-SafeOutputDirCheck -RawPath $OutputDir
            if (-not $outCheck.ok) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary $outCheck.reason `
                    -Data @{ badArgs = $true; blocked = $true } -Messages @() -Changed @() `
                    -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }
            $outResolved = $outCheck.resolved
            $blStatus = Test-VolumeBitLockerLocked -Volume $vol
            if ($blStatus -eq 'Locked') {
                Write-Result -Id $SCRIPT_ID -Status 'fail' `
                    -Summary "BLOCKED: Source volume $vol is BitLocker-locked. Unlock with a valid recovery key first." `
                    -Data @{ blocked = $true; bitLockerLocked = $true; bitLockerStatus = $blStatus; targetVolume = $vol } `
                    -Messages @('IT Toolkit never bypasses BitLocker. Provide valid recovery credentials via manage-bde -unlock.') `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            $ntoskrnl = "$vol\Windows\System32\ntoskrnl.exe"
            $hasImage = Test-Path -LiteralPath $ntoskrnl -PathType Leaf -ErrorAction SilentlyContinue
            $isAdmin = Test-IsAdmin
            $dismPreview = "dism.exe /Image:`"$vol\`" /Export-Driver /Destination:`"$outResolved`""

            if ($Mode -eq 'Preview') {
                $msgs = @()
                if (-not $hasImage) { $msgs += "Offline Windows kernel not found at $ntoskrnl" }
                if (-not $isAdmin) { $msgs += 'Administrator privileges are required to export offline drivers in Apply mode.' }
                Write-Result -Id $SCRIPT_ID -Status 'ok' `
                    -Summary "Preview: offline driver export from $vol to $outResolved (image detected: $hasImage)" `
                    -Data ([ordered]@{
                        mode                  = 'Preview'
                        targetVolume          = $vol
                        outputDir             = $outResolved
                        offlineImageDetected  = [bool]$hasImage
                        bitLockerStatus       = $blStatus
                        isAdmin               = [bool]$isAdmin
                        command               = $dismPreview
                    }) `
                    -Messages $msgs -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            if (-not $isAdmin) {
                Write-Result -Id $SCRIPT_ID -Status 'needs_admin' `
                    -Summary 'Administrator privileges are required to run DISM offline driver export.' `
                    -Data @{ isAdmin = $false; targetVolume = $vol; outputDir = $outResolved } `
                    -Messages @('Re-run as Administrator to export drivers from the offline Windows image.') `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
                exit 0
            }
            if (-not $hasImage) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' `
                    -Summary "No offline Windows image detected on $vol (missing $ntoskrnl)." `
                    -Data @{ targetVolume = $vol; offlineImageDetected = $false } `
                    -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
                exit 0
            }

            if (-not (Test-Path -LiteralPath $outResolved -PathType Container)) {
                New-Item -ItemType Directory -Path $outResolved -Force | Out-Null
            }

            Write-Progress2 -Percent 35 -Text "Exporting offline drivers from $vol..."
            $prevEap = $ErrorActionPreference
            $dismOut = ''
            $dismExit = -1
            try {
                $ErrorActionPreference = 'Continue'
                $dismOut = ((& dism.exe "/Image:$vol\" '/Export-Driver' "/Destination:$outResolved" 2>&1) | Out-String).Trim()
                $dismExit = $LASTEXITCODE
            } finally {
                $ErrorActionPreference = $prevEap
            }

            if ($dismExit -ne 0) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' `
                    -Summary "DISM offline driver export failed (exit=$dismExit)" `
                    -Data @{ exitCode = $dismExit; targetVolume = $vol; outputDir = $outResolved; output = $dismOut } `
                    -Messages @($dismOut) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
                exit 0
            }

            $infCount = @(Get-ChildItem -LiteralPath $outResolved -Filter '*.inf' -Recurse -File -ErrorAction SilentlyContinue).Count
            Write-Progress2 -Percent 100 -Text "Exported $infCount driver INF file(s)."
            Write-Result -Id $SCRIPT_ID -Status 'ok' `
                -Summary "Exported $infCount driver INF package(s) from $vol to $outResolved" `
                -Data ([ordered]@{
                    mode         = 'Apply'
                    targetVolume = $vol
                    outputDir    = $outResolved
                    infCount     = $infCount
                    exitCode     = $dismExit
                }) `
                -Messages @() `
                -Changed @((Write-Change -Type 'directory' -Target $outResolved -Before '' -After "$infCount driver INF(s) exported")) `
                -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true `
                -Outputs @(@{ kind = 'directory'; path = $outResolved; label = 'outputDir' })
            exit 0
        }

        'CrashDumpCheck' {
            $vol = ConvertTo-NormalizedVolume -Volume $TargetVolume
            if (-not $vol) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary "Invalid TargetVolume '$TargetVolume' (expected e.g. C:)" `
                    -Data @{ badArgs = $true } -Messages @() -Changed @() -BytesFreed 0 `
                    -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }
            $blStatus = Test-VolumeBitLockerLocked -Volume $vol
            if ($blStatus -eq 'Locked') {
                Write-Result -Id $SCRIPT_ID -Status 'fail' `
                    -Summary "BLOCKED: Volume $vol is BitLocker-locked. Unlock with valid recovery credentials before inspecting crash dumps." `
                    -Data @{ blocked = $true; bitLockerLocked = $true; bitLockerStatus = $blStatus; targetVolume = $vol } `
                    -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            Write-Progress2 -Percent 30 -Text "Scanning $vol for crash dumps..."
            $minidumpDir = "$vol\Windows\Minidump"
            $memoryDumpPath = "$vol\Windows\MEMORY.DMP"
            $dumps = @()
            $totalBytes = [int64]0
            $minidumpCount = 0
            $hasMemoryDump = $false

            try {
                if (Test-Path -LiteralPath $minidumpDir -PathType Container -ErrorAction SilentlyContinue) {
                    $miniFiles = @(Get-ChildItem -LiteralPath $minidumpDir -Filter '*.dmp' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending)
                    foreach ($mf in $miniFiles) {
                        $minidumpCount++
                        $totalBytes += [int64]$mf.Length
                        $dumps += [ordered]@{
                            kind          = 'minidump'
                            name          = [string]$mf.Name
                            path          = [string]$mf.FullName
                            bytes         = [int64]$mf.Length
                            sizeMb        = [Math]::Round(([double]$mf.Length / 1MB), 2)
                            lastWriteTime = $mf.LastWriteTimeUtc.ToString('o')
                        }
                    }
                }
            } catch {}

            try {
                if (Test-Path -LiteralPath $memoryDumpPath -PathType Leaf -ErrorAction SilentlyContinue) {
                    $memFile = Get-Item -LiteralPath $memoryDumpPath -ErrorAction Stop
                    $hasMemoryDump = $true
                    $totalBytes += [int64]$memFile.Length
                    $dumps += [ordered]@{
                        kind          = 'memory_dump'
                        name          = [string]$memFile.Name
                        path          = [string]$memFile.FullName
                        bytes         = [int64]$memFile.Length
                        sizeMb        = [Math]::Round(([double]$memFile.Length / 1MB), 2)
                        lastWriteTime = $memFile.LastWriteTimeUtc.ToString('o')
                    }
                }
            } catch {}

            $totalMb = [Math]::Round(([double]$totalBytes / 1MB), 2)
            Write-Progress2 -Percent 100 -Text 'Crash dump scan complete.'
            Write-Result -Id $SCRIPT_ID -Status 'ok' `
                -Summary "Found $minidumpCount minidump(s) and memory dump=$hasMemoryDump on $vol ($totalMb MB total)." `
                -Data ([ordered]@{
                    targetVolume    = $vol
                    bitLockerStatus = $blStatus
                    minidumpCount   = $minidumpCount
                    hasMemoryDump   = [bool]$hasMemoryDump
                    totalBytes      = [int64]$totalBytes
                    totalMb         = $totalMb
                    dumps           = @($dumps)
                }) `
                -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
            exit 0
        }

        'BootRepairDiag' {
            $vol = ConvertTo-NormalizedVolume -Volume $TargetVolume
            if (-not $vol) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary "Invalid TargetVolume '$TargetVolume' (expected e.g. C:)" `
                    -Data @{ badArgs = $true } -Messages @() -Changed @() -BytesFreed 0 `
                    -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            $guidance = @(
                'Verify UEFI/Legacy boot mode matches the disk partition style (GPT for UEFI, MBR for Legacy).',
                'Check EFI System Partition boot files exist under <ESP>\EFI\Microsoft\Boot\BCD before attempting rebuild.',
                "Non-destructive inspection only: run 'bcdboot $vol\Windows /s <ESP>: /f UEFI' manually only after backing up existing BCD.",
                'If BitLocker is enabled, suspend protection or keep the 48-digit recovery key ready before changing boot configuration.'
            )

            $isAdmin = Test-IsAdmin
            if (-not $isAdmin) {
                Write-Result -Id $SCRIPT_ID -Status 'needs_admin' `
                    -Summary 'Administrator privileges are required for read-only bcdedit /enum inspection.' `
                    -Data ([ordered]@{
                        isAdmin      = $false
                        targetVolume = $vol
                        guidance     = @($guidance)
                    }) `
                    -Messages @($guidance) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
                exit 0
            }

            Write-Progress2 -Percent 35 -Text 'Running read-only bcdedit /enum...'
            $prevEap = $ErrorActionPreference
            $bcdOut = ''
            $bcdExit = -1
            try {
                $ErrorActionPreference = 'Continue'
                $bcdOut = ((& bcdedit /enum 2>&1) | Out-String).Trim()
                $bcdExit = $LASTEXITCODE
            } finally {
                $ErrorActionPreference = $prevEap
            }
            $bcdOut = $bcdOut -replace $RECOVERY_KEY_PATTERN, '[REDACTED_RECOVERY_KEY]'
            $efiBcdExists = Test-Path -LiteralPath "$vol\EFI\Microsoft\Boot\BCD" -PathType Leaf -ErrorAction SilentlyContinue
            $legacyBcdExists = Test-Path -LiteralPath "$vol\Boot\BCD" -PathType Leaf -ErrorAction SilentlyContinue

            $status = if ($bcdExit -eq 0) { 'ok' } else { 'warn' }
            $summary = if ($bcdExit -eq 0) {
                "Read-only BCD inspection succeeded for $vol (EFI BCD=$efiBcdExists, Legacy BCD=$legacyBcdExists)."
            } else {
                "bcdedit /enum returned exit code $bcdExit (read-only check)."
            }
            Write-Progress2 -Percent 100 -Text 'Boot diagnostics complete.'
            Write-Result -Id $SCRIPT_ID -Status $status -Summary $summary `
                -Data ([ordered]@{
                    isAdmin         = $true
                    targetVolume    = $vol
                    bcdExitCode     = $bcdExit
                    bcdOutput       = $bcdOut
                    efiBcdExists    = [bool]$efiBcdExists
                    legacyBcdExists = [bool]$legacyBcdExists
                    guidance        = @($guidance)
                }) `
                -Messages @($guidance) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
            exit 0
        }

        'SafeDataCopy' {
            $srcCheck = Test-SafeTransferPath -RawPath $SourcePath -FieldName 'SourcePath'
            if (-not $srcCheck.ok) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary $srcCheck.reason `
                    -Data @{ badArgs = $true; blocked = $true } -Messages @() -Changed @() `
                    -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }
            $dstCheck = Test-SafeTransferPath -RawPath $DestPath -FieldName 'DestPath'
            if (-not $dstCheck.ok) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary $dstCheck.reason `
                    -Data @{ badArgs = $true; blocked = $true } -Messages @() -Changed @() `
                    -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            $srcResolved = $srcCheck.resolved
            $dstResolved = $dstCheck.resolved

            # Reject equal or nested destination inside source (prevents infinite copy recursion)
            $srcLower = $srcResolved.ToLowerInvariant()
            $dstLower = $dstResolved.ToLowerInvariant()
            if ($srcLower -eq $dstLower -or $dstLower.StartsWith("$srcLower\")) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' `
                    -Summary 'DestPath must be distinct from and outside SourcePath.' `
                    -Data @{ badArgs = $true; blocked = $true; sourcePath = $srcResolved; destPath = $dstResolved } `
                    -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            # Check BitLocker lock state on local source volume (never bypass!)
            $blStatus = 'Unknown'
            if (-not $srcCheck.isUnc -and $srcResolved -match '^([A-Za-z]:)') {
                $srcVol = $Matches[1].ToUpperInvariant()
                $blStatus = Test-VolumeBitLockerLocked -Volume $srcVol
                if ($blStatus -eq 'Locked') {
                    Write-Result -Id $SCRIPT_ID -Status 'fail' `
                        -Summary "BLOCKED: Source volume $srcVol is BitLocker-locked. Unlock with valid recovery credentials first." `
                        -Data @{
                            blocked         = $true
                            bitLockerLocked = $true
                            bitLockerStatus = $blStatus
                            sourceVolume    = $srcVol
                            sourcePath      = $srcResolved
                        } `
                        -Messages @('IT Toolkit never bypasses BitLocker. Use manage-bde -unlock with a valid recovery key.') `
                        -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                    exit 0
                }
            }

            if (-not (Test-Path -LiteralPath $srcResolved)) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary "SourcePath not found: $srcResolved" `
                    -Data @{ badArgs = $true; sourcePath = $srcResolved } -Messages @() -Changed @() `
                    -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            $destExists = Test-Path -LiteralPath $dstResolved
            if ($destExists -and -not (Test-Path -LiteralPath $dstResolved -PathType Container)) {
                Write-Result -Id $SCRIPT_ID -Status 'fail' -Summary "DestPath exists and is not a directory: $dstResolved" `
                    -Data @{ badArgs = $true; blocked = $true; destPath = $dstResolved } -Messages @() `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            $logPath = Join-Path $dstResolved 'safe_copy.log'

            if ($Mode -eq 'Preview') {
                Write-Progress2 -Percent 30 -Text 'Calculating SafeDataCopy plan...'
                $walk = Invoke-SafeCopyWalk -SourceRoot $srcResolved -DestRoot $dstResolved
                $destWritable = $false
                try {
                    if ($destExists) {
                        $destWritable = $true
                    } else {
                        $anc = Split-Path -Parent $dstResolved
                        while ($anc -and -not (Test-Path -LiteralPath $anc)) {
                            $nextAnc = Split-Path -Parent $anc
                            if ($nextAnc -eq $anc) { break }
                            $anc = $nextAnc
                        }
                        if ($anc -and (Test-Path -LiteralPath $anc -PathType Container)) {
                            $destWritable = $true
                        }
                    }
                } catch {}

                $totalMb = [Math]::Round(([double]$walk.totalBytes / 1MB), 2)
                Write-Progress2 -Percent 100 -Text 'Preview ready.'
                Write-Result -Id $SCRIPT_ID -Status 'ok' `
                    -Summary "Preview: would copy $($walk.fileCount) file(s) ($totalMb MB) to $dstResolved" `
                    -Data ([ordered]@{
                        mode            = 'Preview'
                        sourcePath      = $srcResolved
                        destPath        = $dstResolved
                        fileCount       = $walk.fileCount
                        totalBytes      = [int64]$walk.totalBytes
                        totalMb         = $totalMb
                        skippedReparse  = $walk.skippedReparse
                        skippedErrors   = $walk.failedCount
                        destExists      = [bool]$destExists
                        destWritable    = [bool]$destWritable
                        bitLockerStatus = $blStatus
                        logPath         = $logPath
                    }) `
                    -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            Write-Progress2 -Percent 20 -Text "Copying files from $srcResolved to $dstResolved..."
            if (-not $destExists) {
                New-Item -ItemType Directory -Path $dstResolved -Force | Out-Null
            }
            $walk = Invoke-SafeCopyWalk -SourceRoot $srcResolved -DestRoot $dstResolved -PerformCopy

            $header = @(
                "IT Toolkit SafeDataCopy Log",
                "TimestampUTC: $([DateTime]::UtcNow.ToString('o'))",
                "Source: $srcResolved",
                "Destination: $dstResolved",
                "BitLockerStatus: $blStatus",
                "CopiedFiles: $($walk.copiedCount) / $($walk.fileCount)",
                "CopiedBytes: $($walk.copiedBytes)",
                "SkippedReparse: $($walk.skippedReparse)",
                "SkippedLockedOrFailed: $($walk.failedCount)",
                "---"
            )
            $logLines = @($header) + @($walk.entries)
            [System.IO.File]::WriteAllText($logPath, (($logLines -join "`r`n") + "`r`n"), $UTF8_NO_BOM)

            $status = if ($walk.failedCount -gt 0) { 'warn' } else { 'ok' }
            $copiedMb = [Math]::Round(([double]$walk.copiedBytes / 1MB), 2)
            Write-Progress2 -Percent 100 -Text 'SafeDataCopy complete.'
            Write-Result -Id $SCRIPT_ID -Status $status `
                -Summary "Copied $($walk.copiedCount)/$($walk.fileCount) file(s) ($copiedMb MB); skipped reparse=$($walk.skippedReparse), failed=$($walk.failedCount)" `
                -Data ([ordered]@{
                    mode            = 'Apply'
                    sourcePath      = $srcResolved
                    destPath        = $dstResolved
                    fileCount       = $walk.fileCount
                    copiedCount     = $walk.copiedCount
                    totalBytes      = [int64]$walk.totalBytes
                    copiedBytes     = [int64]$walk.copiedBytes
                    skippedReparse  = $walk.skippedReparse
                    skippedLocked   = $walk.skippedLocked
                    failedCount     = $walk.failedCount
                    bitLockerStatus = $blStatus
                    logPath         = $logPath
                }) `
                -Messages @() `
                -Changed @((Write-Change -Type 'directory' -Target $dstResolved -Before '' -After "copied $($walk.copiedCount) file(s)")) `
                -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false `
                -Outputs @(
                    @{ kind = 'directory'; path = $dstResolved; label = 'destPath' },
                    @{ kind = 'file'; path = $logPath; label = 'safe_copy.log' }
                )
            exit 0
        }
    }
} catch {
    Write-Result -Id $SCRIPT_ID -Status 'error' -Summary "winpe_offline_tools failed: $($_.Exception.Message)" `
        -Data @{ operation = $Operation; mode = $Mode } -Messages @($_.Exception.Message) `
        -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
    exit 0
}
