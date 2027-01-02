$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

function Find-DebuggerBinary {
    $candidates = @('cdb.exe', 'windbg.exe')
    foreach ($name in $candidates) {
        try {
            $cmd = Get-Command -Name $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source -PathType Leaf)) {
                return [string]$cmd.Source
            }
        } catch {}
    }

    $pf86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
    $pf64 = [Environment]::GetEnvironmentVariable('ProgramFiles')
    $kitRoots = @()
    if (-not [string]::IsNullOrWhiteSpace($pf86)) {
        $kitRoots += (Join-Path $pf86 'Windows Kits\10\Debuggers')
        $kitRoots += (Join-Path $pf86 'Windows Kits\11\Debuggers')
    }
    if (-not [string]::IsNullOrWhiteSpace($pf64)) {
        $kitRoots += (Join-Path $pf64 'Windows Kits\10\Debuggers')
        $kitRoots += (Join-Path $pf64 'Windows Kits\11\Debuggers')
    }

    $archs = @('x64', 'x86', 'arm64')
    foreach ($root in $kitRoots) {
        foreach ($arch in $archs) {
            foreach ($bin in $candidates) {
                $full = Join-Path (Join-Path $root $arch) $bin
                try {
                    if (Test-Path -LiteralPath $full -PathType Leaf) {
                        return [string]$full
                    }
                } catch {}
            }
        }
    }

    return ''
}

function Protect-CrashSummaryText {
    param([AllowEmptyString()][string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return '' }
    $out = $Text -replace '\b\d{6}(?:-\d{6}){7}\b', '[REDACTED_RECOVERY_KEY]'
    $out = $out -replace 'Key\s+Content\s*:\s*.*', 'Key Content : [REDACTED]'
    return $out
}

try {
    Write-Progress2 -Percent 15 -Text 'Checking Windows crash dump locations'

    $dumps = @()
    $warnings = @()
    $messages = @()
    $dumpAccess = 'Accessible'
    $accessDeniedPaths = @()

    $minidumpDir = 'C:\Windows\Minidump'
    try {
        if (Test-Path -LiteralPath $minidumpDir -ErrorAction Stop) {
            $miniFiles = @(Get-ChildItem -LiteralPath $minidumpDir -Filter '*.dmp' -File -ErrorAction Stop | Sort-Object -Property LastWriteTimeUtc -Descending)
            foreach ($f in $miniFiles) {
                $dumps += [ordered]@{
                    fileName   = [string]$f.Name
                    path       = [string]$f.FullName
                    sizeMb     = [Math]::Round($f.Length / 1MB, 2)
                    modifiedAt = $f.LastWriteTimeUtc.ToString('o')
                    kind       = 'minidump'
                }
            }
        }
    } catch [System.UnauthorizedAccessException] {
        $dumpAccess = 'Unknown'
        $accessDeniedPaths += $minidumpDir
        $warnings += "Access denied reading $minidumpDir (elevation may be required to inspect minidumps)."
    } catch {
        $errMsg = $_.Exception.Message
        if ($errMsg -match 'Access.*denied|Unauthorized') {
            $dumpAccess = 'Unknown'
            $accessDeniedPaths += $minidumpDir
            $warnings += "Access denied reading $minidumpDir (elevation may be required to inspect minidumps)."
        } else {
            $dumpAccess = 'Unknown'
            $warnings += "Could not inspect ${minidumpDir}: $errMsg"
        }
    }

    $memoryDmpPath = 'C:\Windows\MEMORY.DMP'
    try {
        if (Test-Path -LiteralPath $memoryDmpPath -ErrorAction Stop) {
            $memItem = Get-Item -LiteralPath $memoryDmpPath -ErrorAction Stop
            if ($memItem -and -not $memItem.PSIsContainer) {
                $dumps += [ordered]@{
                    fileName   = [string]$memItem.Name
                    path       = [string]$memItem.FullName
                    sizeMb     = [Math]::Round($memItem.Length / 1MB, 2)
                    modifiedAt = $memItem.LastWriteTimeUtc.ToString('o')
                    kind       = 'full_dump'
                }
            }
        }
    } catch [System.UnauthorizedAccessException] {
        $dumpAccess = 'Unknown'
        $accessDeniedPaths += $memoryDmpPath
        $warnings += "Access denied reading $memoryDmpPath (elevation may be required to inspect full memory dump)."
    } catch {
        $errMsg = $_.Exception.Message
        if ($errMsg -match 'Access.*denied|Unauthorized') {
            $dumpAccess = 'Unknown'
            $accessDeniedPaths += $memoryDmpPath
            $warnings += "Access denied reading $memoryDmpPath (elevation may be required to inspect full memory dump)."
        } else {
            $dumpAccess = 'Unknown'
            $warnings += "Could not inspect ${memoryDmpPath}: $errMsg"
        }
    }

    Write-Progress2 -Percent 55 -Text 'Querying recent crash and unexpected shutdown events (30d)'
    $events = @()
    $bugcheck1001Count = 0
    $kernelPower41Count = 0
    $unexpectedShutdown6008Count = 0
    $eventAccess = 'Accessible'
    $since = (Get-Date).AddDays(-30)

    try {
        $rawEvents = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = @(41, 1001, 6008); StartTime = $since } -MaxEvents 50 -ErrorAction SilentlyContinue)
        foreach ($ev in $rawEvents) {
            $evId = [int]$ev.Id
            if ($evId -eq 1001) { $bugcheck1001Count++ }
            elseif ($evId -eq 41) { $kernelPower41Count++ }
            elseif ($evId -eq 6008) { $unexpectedShutdown6008Count++ }

            $rawMsg = ''
            try { $rawMsg = [string]$ev.Message } catch {}
            $summaryTxt = Protect-CrashSummaryText -Text (Format-EventMessageSummary -Message $rawMsg -MaxLength 240)
            $timeIso = ''
            try { $timeIso = $ev.TimeCreated.ToUniversalTime().ToString('o') } catch {}

            $events += [ordered]@{
                id             = $evId
                provider       = [string]$ev.ProviderName
                level          = [string]$ev.LevelDisplayName
                timeCreated    = $timeIso
                messageSummary = $summaryTxt
            }
        }
    } catch {
        $eventAccess = 'Unknown'
        $warnings += "Could not query System crash events: $($_.Exception.Message)"
    }

    Write-Progress2 -Percent 85 -Text 'Detecting Windows Debugging Tools (cdb.exe / windbg.exe)'
    $cdbPath = Find-DebuggerBinary
    $cdbAvailable = -not [string]::IsNullOrWhiteSpace($cdbPath)

    $hasIssues = ($dumps.Count -gt 0 -or $bugcheck1001Count -gt 0 -or $kernelPower41Count -gt 0)
    $status = if ($hasIssues) { 'warn' } else { 'ok' }

    if ($dumps.Count -gt 0) {
        $messages += "Found $($dumps.Count) crash dump file(s)."
    } elseif ($dumpAccess -eq 'Unknown') {
        $messages += 'Dump folder access is Unknown (permission restricted or unavailable).'
    } else {
        $messages += 'No crash dump files found.'
    }
    $messages += "30d events: BugCheck(1001)=$bugcheck1001Count, Kernel-Power(41)=$kernelPower41Count, Shutdown(6008)=$unexpectedShutdown6008Count."
    if ($cdbAvailable) {
        $messages += "Debugger detected: $cdbPath"
    } else {
        $messages += 'Debugger (cdb.exe / windbg.exe) not found on PATH or Windows Kits.'
    }

    $summary = if ($hasIssues) {
        "Detected $($dumps.Count) dump(s), KP41: $kernelPower41Count, BugCheck 1001: $bugcheck1001Count (30d)"
    } elseif ($dumpAccess -eq 'Unknown') {
        "No crash events found (30d); dump access Unknown"
    } else {
        'No crash dumps or BugCheck/KP41 events in the last 30 days'
    }

    $data = [ordered]@{
        dumpCount                   = $dumps.Count
        dumpAccess                  = $dumpAccess
        accessDeniedPaths           = @($accessDeniedPaths)
        dumps                       = @($dumps)
        eventAccess                 = $eventAccess
        eventCount                  = $events.Count
        bugcheck1001Count           = $bugcheck1001Count
        kernelPower41Count          = $kernelPower41Count
        unexpectedShutdown6008Count = $unexpectedShutdown6008Count
        events                      = @($events)
        cdbAvailable                = [bool]$cdbAvailable
        cdbPath                     = $cdbPath
        windowDays                  = 30
    }

    Write-Result -Id 'diag_crash_dumps' -Status $status -Summary $summary -Data $data -Messages $messages -Warnings $warnings -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'diag_crash_dumps' -Status 'fail' -Summary 'Crash dump diagnostic failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
