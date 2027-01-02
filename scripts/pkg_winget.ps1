param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Apply',
    [ValidateSet('DetectSources', 'ListInstalled', 'ListUpdates', 'Install', 'Upgrade', 'Uninstall', 'Rollback')]
    [string]$Operation = 'ListUpdates',
    [string]$PackageId = '',
    [string]$Version = '',
    [string]$Source = 'winget',
    [bool]$Silent = $true,
    [bool]$DownloadOnly = $false,
    [string]$CacheDir = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$PackageIdRegex = '^[A-Za-z0-9][A-Za-z0-9.\-_+]{1,120}$'
$VersionRegex = '^[A-Za-z0-9.\-_+]{1,64}$'
$AllowedSources = @('winget', 'msstore', 'choco', 'scoop', '')

# Note: 0x8A150011 signed 32-bit int is -1978335215; -1978335189 (0x8A15002B) is also included per contract.
$RestartExitCodes = @(3010, 1641, -1978335189, -1978335215)

function Test-OfflineError {
    param([string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return $false }
    $patterns = @(
        'no internet',
        'failed when searching source',
        'cannot connect',
        'network',
        'offline',
        '0x80072ee7',
        '0x80072efd',
        '0x80072ef3',
        '0x8a15000f',
        'source could not be accessed',
        'failed to update source',
        'failed to open source',
        'internet connection',
        'host could not be resolved'
    )
    $lower = $Text.ToLowerInvariant()
    foreach ($p in $patterns) {
        if ($lower.Contains($p)) { return $true }
    }
    return $false
}

function Format-CommandPreview {
    param(
        [string]$Executable,
        [string[]]$Arguments
    )
    $parts = @($Executable)
    foreach ($arg in $Arguments) {
        $s = [string]$arg
        if ($s -match '\s') {
            $parts += '"' + $s + '"'
        } else {
            $parts += $s
        }
    }
    return ($parts -join ' ')
}

function Get-ToolSourceInfo {
    param(
        [Parameter(Mandatory = $true)][string]$Id,
        [Parameter(Mandatory = $true)][string]$CommandName,
        [bool]$ThirdParty = $false
    )
    $cmd = $null
    try {
        $cmd = Get-Command -Name $CommandName -CommandType Application, ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
    } catch {
        $cmd = $null
    }
    if ($null -eq $cmd) {
        return [ordered]@{
            id         = $Id
            available  = $false
            version    = ''
            path       = ''
            thirdParty = $ThirdParty
        }
    }

    $toolPath = if ($cmd.Source) { [string]$cmd.Source } else { [string]$cmd.Path }
    $ver = ''
    $prevEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $rawOut = @(& $toolPath --version 2>&1)
        $joined = ($rawOut | ForEach-Object { [string]$_ }) -join ' '
        $cleaned = $joined.Trim()
        if ($cleaned -match '(v?\d+\.\d+(?:\.\d+)*(?:[-+][A-Za-z0-9.]+)?)') {
            $ver = $Matches[1]
        } elseif ($cleaned.Length -gt 0 -and $cleaned.Length -le 64) {
            $ver = $cleaned
        }
    } catch {
        $ver = ''
    } finally {
        $ErrorActionPreference = $prevEap
    }

    return [ordered]@{
        id         = $Id
        available  = $true
        version    = $ver
        path       = $toolPath
        thirdParty = $ThirdParty
    }
}

function ConvertFrom-WingetTable {
    param(
        [string[]]$RawLines,
        [string]$DefaultSource = 'winget'
    )
    $packages = @()
    if ($null -eq $RawLines -or $RawLines.Count -eq 0) {
        return $packages
    }

    $cleanLines = @()
    foreach ($raw in $RawLines) {
        if ($null -eq $raw) { continue }
        $s = [string]$raw
        if ($s.Contains("`r")) {
            $segments = $s -split "`r"
            $picked = ''
            foreach ($seg in $segments) {
                $t = $seg.TrimEnd()
                if (-not [string]::IsNullOrWhiteSpace($t)) {
                    $picked = $t
                }
            }
            if ($picked) { $cleanLines += $picked }
        } else {
            $t = $s.TrimEnd()
            if (-not [string]::IsNullOrWhiteSpace($t)) {
                $cleanLines += $t
            }
        }
    }

    $sepIdx = -1
    for ($i = 1; $i -lt $cleanLines.Count; $i++) {
        $trimmed = $cleanLines[$i].Trim()
        if ($trimmed -match '^-{5,}$') {
            $sepIdx = $i
            break
        }
    }
    if ($sepIdx -lt 1) {
        return $packages
    }

    $hdr = $cleanLines[$sepIdx - 1]
    $colMatches = [regex]::Matches($hdr, '\S+')
    if ($colMatches.Count -lt 2) {
        return $packages
    }

    $cols = @()
    for ($c = 0; $c -lt $colMatches.Count; $c++) {
        $m = $colMatches[$c]
        $nextStart = if (($c + 1) -lt $colMatches.Count) { $colMatches[$c + 1].Index } else { -1 }
        $cols += [ordered]@{
            label = $m.Value.ToLowerInvariant()
            start = [int]$m.Index
            end   = [int]$nextStart
        }
    }

    $nameCol = $null
    $idCol = $null
    $verCol = $null
    $availCol = $null
    $srcCol = $null

    foreach ($col in $cols) {
        $lbl = $col.label
        if ($lbl -eq 'name' -and $null -eq $nameCol) { $nameCol = $col }
        elseif ($lbl -eq 'id' -and $null -eq $idCol) { $idCol = $col }
        elseif ($lbl -eq 'version' -and $null -eq $verCol) { $verCol = $col }
        elseif ($lbl -eq 'available' -and $null -eq $availCol) { $availCol = $col }
        elseif ($lbl -eq 'source' -and $null -eq $srcCol) { $srcCol = $col }
    }

    if ($null -eq $nameCol -and $cols.Count -ge 1) { $nameCol = $cols[0] }
    if ($null -eq $idCol -and $cols.Count -ge 2) { $idCol = $cols[1] }
    if ($null -eq $verCol -and $cols.Count -ge 3) { $verCol = $cols[2] }
    if ($null -eq $idCol) { return $packages }

    for ($i = $sepIdx + 1; $i -lt $cleanLines.Count; $i++) {
        $line = $cleanLines[$i]
        $trimmed = $line.Trim()
        if ([string]::IsNullOrWhiteSpace($trimmed)) { continue }
        if ($trimmed -match '^\d+\s+upgrades?\s+available') { continue }
        if ($trimmed -match '^No installed package') { continue }
        if ($trimmed -match '^No applicable update') { continue }
        if ($trimmed -match '^The following packages') { continue }
        if ($trimmed -match '^Also available') { continue }
        if ($trimmed -match '^\d+\s+package\(s\)\s+have\s+version') { continue }
        if ($trimmed -match '^-+$') { continue }
        if ($line.Length -le $idCol.start) { continue }

        $getField = {
            param($colDef, [string]$row)
            if ($null -eq $colDef) { return '' }
            $start = [int]$colDef.start
            if ($row.Length -le $start) { return '' }
            if ($colDef.end -gt $start -and $colDef.end -lt $row.Length) {
                return $row.Substring($start, $colDef.end - $start).Trim()
            }
            return $row.Substring($start).Trim()
        }

        $pkgName = & $getField $nameCol $line
        $pkgId = & $getField $idCol $line
        $pkgVer = & $getField $verCol $line
        $pkgAvail = & $getField $availCol $line
        $pkgSrc = & $getField $srcCol $line

        if ([string]::IsNullOrWhiteSpace($pkgId) -or $pkgId -match '^-+$') { continue }
        if ([string]::IsNullOrWhiteSpace($pkgSrc)) { $pkgSrc = $DefaultSource }

        $packages += [ordered]@{
            id               = $pkgId
            name             = if ($pkgName) { $pkgName } else { $pkgId }
            installedVersion = $pkgVer
            availableVersion = $pkgAvail
            source           = $pkgSrc
            publisher        = 'Unknown'
            architecture     = 'Unknown'
        }
    }

    return $packages
}

try {
    # Validate inputs strictly
    if (-not [string]::IsNullOrEmpty($PackageId) -and ($PackageId -notmatch $PackageIdRegex)) {
        Write-Result -Id 'pkg_winget' -Status 'error' -Summary 'Invalid PackageId format.' -Data @{ badArgs = $true; packageId = $PackageId } -Messages @("PackageId must match $PackageIdRegex")
        exit 0
    }

    if (-not [string]::IsNullOrEmpty($Version) -and ($Version -notmatch $VersionRegex)) {
        Write-Result -Id 'pkg_winget' -Status 'error' -Summary 'Invalid Version format.' -Data @{ badArgs = $true; version = $Version } -Messages @("Version must match $VersionRegex")
        exit 0
    }

    $normalizedSource = if ($null -eq $Source) { '' } else { $Source.Trim().ToLowerInvariant() }
    if ($AllowedSources -notcontains $normalizedSource) {
        Write-Result -Id 'pkg_winget' -Status 'error' -Summary "Invalid Source: $Source" -Data @{ badArgs = $true; source = $Source } -Messages @('Allowed sources: winget, msstore, choco, scoop, or empty.')
        exit 0
    }

    if ($Mode -eq 'Undo') {
        Write-Result -Id 'pkg_winget' -Status 'unsupported' -Summary 'Undo is not directly supported; use -Operation Rollback -Version <ver> where supported by the vendor/source.' -Data @{ mode = $Mode; operation = $Operation; packageId = $PackageId } -Messages @('Rollback requires an explicit target version and vendor downgrade support.')
        exit 0
    }

    if ($Operation -eq 'DetectSources') {
        Write-Progress2 -Percent 20 -Text 'Probing installed package managers'
        $sources = @(
            (Get-ToolSourceInfo -Id 'winget' -CommandName 'winget' -ThirdParty $false),
            (Get-ToolSourceInfo -Id 'choco' -CommandName 'choco' -ThirdParty $true),
            (Get-ToolSourceInfo -Id 'scoop' -CommandName 'scoop' -ThirdParty $true)
        )
        $availableCount = @($sources | Where-Object { $_.available }).Count
        Write-Progress2 -Percent 100 -Text "Detected $availableCount package manager source(s)"
        Write-Result -Id 'pkg_winget' -Status 'ok' -Summary "Detected $availableCount of $($sources.Count) package manager sources." -Data @{ sources = @($sources) } -Messages @()
        exit 0
    }

    $wingetInfo = Get-ToolSourceInfo -Id 'winget' -CommandName 'winget' -ThirdParty $false

    if ($Operation -eq 'ListInstalled' -or $Operation -eq 'ListUpdates') {
        if (-not $wingetInfo.available) {
            Write-Result -Id 'pkg_winget' -Status 'unsupported' -Summary 'winget is not installed or not available in PATH.' -Data @{ available = $false; source = 'winget'; packages = @() } -Messages @('Install Microsoft App Installer (WinGet) to query installed packages and updates.')
            exit 0
        }

        if ($Mode -eq 'Preview') {
            $previewArgs = if ($Operation -eq 'ListUpdates') {
                @('upgrade', '--include-unknown', '--accept-source-agreements', '--disable-interactivity')
            } else {
                @('list', '--accept-source-agreements', '--disable-interactivity')
            }
            $cmdPreview = Format-CommandPreview -Executable 'winget' -Arguments $previewArgs
            Write-Result -Id 'pkg_winget' -Status 'ok' -Summary "Preview: $cmdPreview" -Data @{ preview = $true; operation = $Operation; command = $cmdPreview; packages = @() } -Messages @()
            exit 0
        }

        $queryArgs = if ($Operation -eq 'ListUpdates') {
            @('upgrade', '--include-unknown', '--accept-source-agreements', '--disable-interactivity')
        } else {
            @('list', '--accept-source-agreements', '--disable-interactivity')
        }

        Write-Progress2 -Percent 30 -Text "Running winget $($queryArgs[0])"
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $prevEap = $ErrorActionPreference
        $rawOut = @()
        $exitCode = 0
        try {
            $ErrorActionPreference = 'Continue'
            $rawOut = @(& $wingetInfo.path @queryArgs 2>&1 | ForEach-Object { [string]$_ })
            $exitCode = [int]$LASTEXITCODE
        } catch {
            $rawOut = @($_.Exception.Message)
            $exitCode = -1
        } finally {
            $ErrorActionPreference = $prevEap
            $sw.Stop()
        }

        $joinedText = ($rawOut -join "`n")
        $tailMsgs = @($rawOut | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Last 15)

        if ($exitCode -ne 0 -and ($exitCode -eq -1978335189 -or $exitCode -eq -1978335212 -or $joinedText -match 'No applicable update|No installed package')) {
            Write-Progress2 -Percent 100 -Text 'No matching packages returned'
            Write-Result -Id 'pkg_winget' -Status 'ok' -Summary 'No packages or updates found.' -Data @{ operation = $Operation; source = 'winget'; packages = @(); exitCode = $exitCode; durationMs = [int64]$sw.ElapsedMilliseconds } -Messages $tailMsgs
            exit 0
        }

        if ($exitCode -ne 0 -and (Test-OfflineError -Text $joinedText)) {
            Write-Progress2 -Percent 100 -Text 'WinGet source unavailable or offline'
            Write-Result -Id 'pkg_winget' -Status 'unsupported' -Summary 'WinGet source is unreachable or offline.' -Data @{ operation = $Operation; source = 'winget'; offline = $true; packages = @(); exitCode = $exitCode; durationMs = [int64]$sw.ElapsedMilliseconds } -Messages $tailMsgs
            exit 0
        }

        $parsedPackages = @(ConvertFrom-WingetTable -RawLines $rawOut -DefaultSource 'winget')
        if ($exitCode -ne 0 -and $parsedPackages.Count -eq 0) {
            Write-Result -Id 'pkg_winget' -Status 'unsupported' -Summary "winget $($queryArgs[0]) returned exit code $exitCode." -Data @{ operation = $Operation; source = 'winget'; packages = @(); exitCode = $exitCode; durationMs = [int64]$sw.ElapsedMilliseconds } -Messages $tailMsgs
            exit 0
        }

        Write-Progress2 -Percent 100 -Text "Parsed $($parsedPackages.Count) package(s)"
        $summaryText = if ($Operation -eq 'ListUpdates') {
            "Found $($parsedPackages.Count) available package update(s)."
        } else {
            "Found $($parsedPackages.Count) installed package(s)."
        }
        Write-Result -Id 'pkg_winget' -Status 'ok' -Summary $summaryText -Data @{
            operation  = $Operation
            source     = 'winget'
            packages   = @($parsedPackages)
            exitCode   = $exitCode
            durationMs = [int64]$sw.ElapsedMilliseconds
        } -Messages $tailMsgs
        exit 0
    }

    # Mutating / package-scoped operations: Install, Upgrade, Uninstall, Rollback
    if ([string]::IsNullOrWhiteSpace($PackageId)) {
        Write-Result -Id 'pkg_winget' -Status 'error' -Summary "Operation '$Operation' requires a non-empty -PackageId." -Data @{ badArgs = $true; operation = $Operation } -Messages @('Provide a valid PackageId.')
        exit 0
    }

    if ($Operation -eq 'Rollback' -and [string]::IsNullOrWhiteSpace($Version)) {
        Write-Result -Id 'pkg_winget' -Status 'error' -Summary 'Rollback requires an explicit -Version value.' -Data @{ badArgs = $true; operation = $Operation; packageId = $PackageId } -Messages @('Specify the exact target version to roll back to.')
        exit 0
    }

    if ($DownloadOnly -and $Operation -eq 'Uninstall') {
        Write-Result -Id 'pkg_winget' -Status 'error' -Summary 'DownloadOnly is not valid for Uninstall.' -Data @{ badArgs = $true; operation = $Operation; packageId = $PackageId } -Messages @('Use DownloadOnly with Install, Upgrade, or Rollback.')
        exit 0
    }

    if ($normalizedSource -eq 'choco' -or $normalizedSource -eq 'scoop') {
        Write-Result -Id 'pkg_winget' -Status 'unsupported' -Summary "Source '$normalizedSource' is not executed by pkg_winget.ps1." -Data @{ operation = $Operation; packageId = $PackageId; source = $normalizedSource } -Messages @('pkg_winget.ps1 handles winget and msstore sources only.')
        exit 0
    }

    $resolvedCacheDir = ''
    if ($DownloadOnly) {
        if ([string]::IsNullOrWhiteSpace($CacheDir) -or $CacheDir.Contains([char]0)) {
            Write-Result -Id 'pkg_winget' -Status 'error' -Summary 'DownloadOnly requires a valid -CacheDir path.' -Data @{ badArgs = $true; operation = $Operation; packageId = $PackageId } -Messages @('Provide a non-empty writable CacheDir.')
            exit 0
        }
        try {
            $expandedCache = [Environment]::ExpandEnvironmentVariables($CacheDir.Trim())
            $resolvedCacheDir = [System.IO.Path]::GetFullPath($expandedCache)
        } catch {
            Write-Result -Id 'pkg_winget' -Status 'error' -Summary 'Invalid -CacheDir path.' -Data @{ badArgs = $true; cacheDir = $CacheDir } -Messages @($_.Exception.Message)
            exit 0
        }
        if (Test-ProtectedPath -Path $resolvedCacheDir) {
            Write-Result -Id 'pkg_winget' -Status 'error' -Summary 'Refusing to use protected system/user path as CacheDir.' -Data @{ badArgs = $true; cacheDir = $resolvedCacheDir } -Messages @('Choose a dedicated cache directory.')
            exit 0
        }
    }

    $rollbackWarning = ''
    $wArgs = @()
    if ($DownloadOnly) {
        $wArgs = @('download', '--id', $PackageId, '--exact', '--download-directory', $resolvedCacheDir, '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity')
        if ($normalizedSource) { $wArgs += @('--source', $normalizedSource) }
        if ($Version) { $wArgs += @('--version', $Version) }
        if ($Operation -eq 'Rollback') {
            $rollbackWarning = 'Rollback downloads an older explicit version. Verify vendor downgrade support before installing.'
        }
    } elseif ($Operation -eq 'Install') {
        $wArgs = @('install', '--id', $PackageId, '--exact', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity')
        if ($Silent) { $wArgs += '--silent' }
        if ($normalizedSource) { $wArgs += @('--source', $normalizedSource) }
        if ($Version) { $wArgs += @('--version', $Version) }
    } elseif ($Operation -eq 'Upgrade') {
        $wArgs = @('upgrade', '--id', $PackageId, '--exact', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity')
        if ($Silent) { $wArgs += '--silent' }
        if ($normalizedSource) { $wArgs += @('--source', $normalizedSource) }
        if ($Version) { $wArgs += @('--version', $Version) }
    } elseif ($Operation -eq 'Uninstall') {
        $wArgs = @('uninstall', '--id', $PackageId, '--exact', '--accept-source-agreements', '--disable-interactivity')
        if ($Silent) { $wArgs += '--silent' }
        if ($normalizedSource) { $wArgs += @('--source', $normalizedSource) }
        if ($Version) { $wArgs += @('--version', $Version) }
    } elseif ($Operation -eq 'Rollback') {
        $wArgs = @('install', '--id', $PackageId, '--exact', '--version', $Version, '--force', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity')
        if ($Silent) { $wArgs += '--silent' }
        if ($normalizedSource) { $wArgs += @('--source', $normalizedSource) }
        $rollbackWarning = 'Rollback attempts to install an older explicit version using --force. Not all vendors/installers support downgrades; back up application data first.'
    }

    $commandPreview = Format-CommandPreview -Executable 'winget' -Arguments $wArgs
    $afterLabel = if ($DownloadOnly) {
        "$Operation (download-only)$(if ($Version) { " $Version" } else { '' })"
    } else {
        "$Operation$(if ($Version) { " $Version" } else { '' })"
    }
    $plannedChanges = @((Write-Change -Type 'package' -Target $PackageId -Before '' -After $afterLabel))

    if ($Mode -eq 'Preview') {
        $previewMsgs = @("Planned command: $commandPreview")
        if ($rollbackWarning) { $previewMsgs += $rollbackWarning }
        Write-Result -Id 'pkg_winget' -Status 'ok' -Summary "Preview: $Operation $PackageId$(if ($Version) { " ($Version)" } else { '' })" -Data @{
            preview         = $true
            operation       = $Operation
            packageId       = $PackageId
            version         = $Version
            source          = $normalizedSource
            silent          = $Silent
            downloadOnly    = $DownloadOnly
            cacheDir        = $resolvedCacheDir
            command         = $commandPreview
            args            = @($wArgs)
            rollbackWarning = $rollbackWarning
        } -Messages $previewMsgs -Changed $plannedChanges
        exit 0
    }

    if (-not $wingetInfo.available) {
        Write-Result -Id 'pkg_winget' -Status 'unsupported' -Summary 'winget is not installed or not available in PATH.' -Data @{ available = $false; operation = $Operation; packageId = $PackageId; source = $normalizedSource } -Messages @('Install Microsoft App Installer (WinGet) to perform package operations.')
        exit 0
    }

    $startedAtUtc = [DateTime]::UtcNow.AddSeconds(-2)
    if ($DownloadOnly) {
        New-Item -ItemType Directory -Force -Path $resolvedCacheDir | Out-Null
    }

    Write-Progress2 -Percent 25 -Text "Running: $commandPreview"
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $prevEap = $ErrorActionPreference
    $rawOut = @()
    $exitCode = 0
    try {
        $ErrorActionPreference = 'Continue'
        $rawOut = @(& $wingetInfo.path @wArgs 2>&1 | ForEach-Object { [string]$_ })
        $exitCode = [int]$LASTEXITCODE
    } catch {
        $rawOut = @($_.Exception.Message)
        $exitCode = -1
    } finally {
        $ErrorActionPreference = $prevEap
        $sw.Stop()
    }

    $durationMs = [int64]$sw.ElapsedMilliseconds
    $restartRequired = ($RestartExitCodes -contains $exitCode)
    $tailMsgs = @($rawOut | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Last 25)
    if ($rollbackWarning) {
        $tailMsgs = @($rollbackWarning) + $tailMsgs
    }

    $verified = $false
    $postVersion = ''
    $downloadedFiles = @()

    if ($DownloadOnly) {
        Write-Progress2 -Percent 80 -Text 'Inspecting downloaded cache artifacts'
        if (Test-Path -LiteralPath $resolvedCacheDir) {
            $files = @(Get-ChildItem -LiteralPath $resolvedCacheDir -File -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTimeUtc -ge $startedAtUtc -and $_.Name -ne 'index.json' })
            foreach ($f in $files) {
                $downloadedFiles += [ordered]@{
                    name = [string]$f.Name
                    path = [string]$f.FullName
                    size = [int64]$f.Length
                }
            }
        }
        $verified = ($downloadedFiles.Count -gt 0)
    } else {
        Write-Progress2 -Percent 80 -Text "Verifying $PackageId state"
        $verifyOut = @()
        $verifyExit = -1
        $prevEap = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            $verifyOut = @(& $wingetInfo.path list --id $PackageId --exact --accept-source-agreements --disable-interactivity 2>&1 | ForEach-Object { [string]$_ })
            $verifyExit = [int]$LASTEXITCODE
        } catch {
            $verifyOut = @()
            $verifyExit = -1
        } finally {
            $ErrorActionPreference = $prevEap
        }

        $fallbackSrc = if ($normalizedSource) { $normalizedSource } else { 'winget' }
        $parsedPost = @(ConvertFrom-WingetTable -RawLines $verifyOut -DefaultSource $fallbackSrc)
        $matchedPkg = $parsedPost | Where-Object { $_.id -ieq $PackageId } | Select-Object -First 1

        if ($Operation -eq 'Uninstall') {
            $verified = ($null -eq $matchedPkg -and ($verifyExit -eq 0 -or $verifyExit -eq -1978335212))
            $postVersion = if ($matchedPkg) { [string]$matchedPkg.installedVersion } else { '' }
        } else {
            if ($null -ne $matchedPkg) {
                $postVersion = [string]$matchedPkg.installedVersion
                if (-not [string]::IsNullOrWhiteSpace($Version)) {
                    $verified = ($postVersion -ieq $Version -or $postVersion.StartsWith($Version))
                } else {
                    $verified = $true
                }
            }
        }
    }

    $status = 'ok'
    $summary = "$Operation completed for $PackageId."
    $warnings = @()
    if ($rollbackWarning) { $warnings += $rollbackWarning }

    if ($exitCode -ne 0 -and -not $restartRequired) {
        $status = 'fail'
        $summary = "$Operation failed for $PackageId (exit code $exitCode)."
    } elseif ($restartRequired) {
        $status = 'warn'
        $summary = "$Operation completed for $PackageId; restart required (exit code $exitCode)."
        $warnings += "Restart required after $Operation of $PackageId (exit code $exitCode)."
    } elseif (-not $verified) {
        $status = 'warn'
        $summary = "$Operation exited 0 for $PackageId, but post-action verification was partial or could not confirm version."
        $warnings += "Post-action verification did not confirm expected state for $PackageId."
    } elseif ($DownloadOnly) {
        $summary = "Downloaded $($downloadedFiles.Count) file(s) for $PackageId to cache."
    } elseif ($Operation -eq 'Uninstall') {
        $summary = "Uninstalled $PackageId and verified removal."
    } else {
        $summary = "$Operation completed for $PackageId$(if ($postVersion) { " (installed: $postVersion)" } else { '' })."
    }

    $verification = [ordered]@{
        verified    = [bool]$verified
        postVersion = $postVersion
        operation   = $Operation
        exitCode    = $exitCode
    }

    $resultChanges = if ($status -eq 'fail') { @() } else { $plannedChanges }

    Write-Progress2 -Percent 100 -Text $summary
    Write-Result -Id 'pkg_winget' -Status $status -Summary $summary -Data @{
        operation       = $Operation
        packageId       = $PackageId
        version         = $Version
        source          = $normalizedSource
        silent          = $Silent
        downloadOnly    = $DownloadOnly
        cacheDir        = $resolvedCacheDir
        downloadedFiles = @($downloadedFiles)
        exitCode        = $exitCode
        durationMs      = $durationMs
        restartRequired = [bool]$restartRequired
        verified        = [bool]$verified
        postVersion     = $postVersion
        command         = $commandPreview
        rollbackWarning = $rollbackWarning
    } -Messages $tailMsgs -Changed $resultChanges -Warnings $warnings -Verification $verification
    exit 0
} catch {
    Write-Result -Id 'pkg_winget' -Status 'error' -Summary "Unexpected error: $($_.Exception.Message)" -Data @{ operation = $Operation; packageId = $PackageId } -Messages @($_.Exception.Message)
    exit 0
}
