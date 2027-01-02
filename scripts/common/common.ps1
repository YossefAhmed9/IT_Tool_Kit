$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Get-ToolkitRoot {
    # $PSScriptRoot is <root>\scripts\common
    $scriptsDir = Split-Path -Parent $PSScriptRoot
    return Split-Path -Parent $scriptsDir
}

function Test-IsAdmin {
    try {
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = New-Object Security.Principal.WindowsPrincipal($identity)
        return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    } catch {
        return $false
    }
}

function Write-Progress2 {
    param(
        [Parameter(Mandatory = $true)]
        [int]$Percent,
        [Parameter(Mandatory = $true)]
        [string]$Text
    )
    $clamped = [Math]::Max(0, [Math]::Min(100, $Percent))
    [Console]::Out.WriteLine("PROGRESS:$clamped|$Text")
}

function Write-Change {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Type,
        [Parameter(Mandatory = $true)]
        [string]$Target,
        [string]$Before = '',
        [string]$After = ''
    )
    return [ordered]@{
        type   = $Type
        target = $Target
        before = $Before
        after  = $After
    }
}

function Test-ProtectedPath {
    param(
        [Parameter(Mandatory = $true)]
        [AllowEmptyString()]
        [string]$Path,
        [string[]]$ExtraAllowlist = @()
    )
    if ([string]::IsNullOrWhiteSpace($Path)) { return $true }

    try {
        $expanded = [Environment]::ExpandEnvironmentVariables($Path.Trim().Trim('"'))
        $norm = [System.IO.Path]::GetFullPath($expanded).TrimEnd('\')
    } catch {
        return $true
    }

    if ([string]::IsNullOrWhiteSpace($norm)) { return $true }

    # Block bare drive roots (e.g. C:)
    if ($norm -match '^[A-Za-z]:$') { return $true }

    $normLower = $norm.ToLowerInvariant()

    # Legitimate reset target exceptions under System32
    $allowedUnderSys32 = @(
        'c:\windows\system32\catroot2',
        'c:\windows\system32\spool\printers'
    )
    foreach ($ex in $allowedUnderSys32) {
        if ($normLower -eq $ex -or $normLower.StartsWith("$ex\")) {
            return $false
        }
    }

    # Exact critical system roots (subfolders like C:\Windows\Temp remain allowed)
    $exactRoots = @(
        'c:\windows',
        'c:\program files',
        'c:\program files (x86)',
        'c:\users',
        'c:\programdata'
    )
    if ($exactRoots -contains $normLower) { return $true }

    # Critical system binary folders (exact or any child except exceptions above)
    $prefixRoots = @(
        'c:\windows\system32',
        'c:\windows\syswow64'
    )
    foreach ($pr in $prefixRoots) {
        if ($normLower -eq $pr -or $normLower.StartsWith("$pr\")) {
            return $true
        }
    }

    # Block user personal folders under C:\Users\<account>\<folder>
    $userFolders = @(
        'documents',
        'desktop',
        'downloads',
        'pictures',
        'videos',
        'music',
        'favorites',
        'contacts',
        'saved games',
        'links'
    )
    if ($normLower -match '^[a-z]:\\users\\[^\\]+\\([^\\]+)(?:\\|$)') {
        $sub = $Matches[1]
        if (($userFolders -contains $sub) -or $sub.StartsWith('onedrive')) {
            return $true
        }
    }

    # Block exact user profile root (C:\Users\<account>)
    if ($normLower -match '^[a-z]:\\users\\[^\\]+$') {
        return $true
    }

    # Block entries from catalog/cleanup_protected_paths.json
    $protectedList = @()
    try {
        $cfgPath = Join-Path (Get-ToolkitRoot) 'catalog\cleanup_protected_paths.json'
        if (Test-Path -LiteralPath $cfgPath) {
            $cfg = Get-Content -LiteralPath $cfgPath -Raw | ConvertFrom-Json
            if ($cfg -and $cfg.protectedPaths) {
                $protectedList += @($cfg.protectedPaths)
            }
        }
    } catch {}
    if ($ExtraAllowlist) {
        $protectedList += @($ExtraAllowlist)
    }

    foreach ($entry in $protectedList) {
        if ([string]::IsNullOrWhiteSpace([string]$entry)) { continue }
        try {
            $pExp = [Environment]::ExpandEnvironmentVariables(([string]$entry).Trim().Trim('"'))
            $pNorm = [System.IO.Path]::GetFullPath($pExp).TrimEnd('\').ToLowerInvariant()
            if ($normLower -eq $pNorm -or $normLower.StartsWith("$pNorm\")) {
                return $true
            }
        } catch {}
    }

    return $false
}

if (-not ('ITToolkitFastFs' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;

public sealed class ITToolkitSizeResult
{
    public bool Exists;
    public long Bytes;
    public int FileCount;
    public int SkippedCount;
}

public static class ITToolkitFastFs
{
    public static ITToolkitSizeResult GetFolderSize(string path)
    {
        var res = new ITToolkitSizeResult();
        if (string.IsNullOrWhiteSpace(path)) return res;

        try
        {
            if (File.Exists(path))
            {
                var fi = new FileInfo(path);
                res.Exists = true;
                res.Bytes = fi.Length;
                res.FileCount = 1;
                return res;
            }
            if (!Directory.Exists(path)) return res;
        }
        catch
        {
            res.SkippedCount = 1;
            return res;
        }

        res.Exists = true;
        var stack = new Stack<string>();
        stack.Push(path);
        while (stack.Count > 0)
        {
            string current = stack.Pop();
            DirectoryInfo di;
            try
            {
                di = new DirectoryInfo(current);
            }
            catch
            {
                res.SkippedCount++;
                continue;
            }

            try
            {
                foreach (var fi in di.EnumerateFiles())
                {
                    try
                    {
                        if ((fi.Attributes & FileAttributes.ReparsePoint) != 0)
                        {
                            res.SkippedCount++;
                            continue;
                        }
                        res.Bytes += fi.Length;
                        res.FileCount++;
                    }
                    catch
                    {
                        res.SkippedCount++;
                    }
                }
            }
            catch
            {
                res.SkippedCount++;
            }

            try
            {
                foreach (var sub in di.EnumerateDirectories())
                {
                    try
                    {
                        if ((sub.Attributes & FileAttributes.ReparsePoint) != 0)
                        {
                            res.SkippedCount++;
                            continue;
                        }
                        stack.Push(sub.FullName);
                    }
                    catch
                    {
                        res.SkippedCount++;
                    }
                }
            }
            catch
            {
                res.SkippedCount++;
            }
        }
        return res;
    }
}
'@
}

function Get-FolderSizeSafe {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Path
    )
    $result = [ordered]@{
        exists       = $false
        bytes        = [int64]0
        fileCount    = 0
        skippedCount = 0
    }
    if ([string]::IsNullOrWhiteSpace($Path)) { return $result }

    $expanded = [Environment]::ExpandEnvironmentVariables($Path)
    $fast = [ITToolkitFastFs]::GetFolderSize($expanded)
    $result.exists = [bool]$fast.Exists
    $result.bytes = [int64]$fast.Bytes
    $result.fileCount = [int]$fast.FileCount
    $result.skippedCount = [int]$fast.SkippedCount
    return $result
}

function Test-SafeHostName {
    param(
        [AllowEmptyString()]
        [string]$Name
    )
    if ([string]::IsNullOrWhiteSpace($Name)) { return $false }
    return ($Name -match '^[A-Za-z0-9][A-Za-z0-9\.\-:_]{0,253}$')
}

function Format-EventMessageSummary {
    param(
        [AllowEmptyString()]
        [string]$Message,
        [int]$MaxLength = 280
    )
    if ([string]::IsNullOrWhiteSpace($Message)) { return '' }
    $lines = @($Message -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($lines.Count -eq 0) { return '' }
    $summary = $lines[0]
    if ($lines.Count -ge 2 -and ($summary.EndsWith(':') -or $summary.Length -lt 140)) {
        $summary = "$summary $($lines[1])"
    }
    if ($MaxLength -gt 3 -and $summary.Length -gt $MaxLength) {
        $summary = $summary.Substring(0, $MaxLength - 3).TrimEnd() + '...'
    }
    return $summary
}

function Format-ClockSkew {
    param(
        [double]$OffsetSec,
        [string]$TargetHost = ''
    )
    $absSec = [Math]::Round([Math]::Abs($OffsetSec), 2)
    $totalSec = [int][Math]::Round([Math]::Abs($OffsetSec))

    $days = [Math]::Floor($totalSec / 86400)
    $rem = $totalSec % 86400
    $hours = [Math]::Floor($rem / 3600)
    $rem = $rem % 3600
    $mins = [Math]::Floor($rem / 60)
    $secs = $rem % 60

    $parts = @()
    if ($days -gt 0) { $parts += "${days}d" }
    if ($hours -gt 0) { $parts += "${hours}h" }
    if ($mins -gt 0 -and $days -eq 0) { $parts += "${mins}m" }
    if ($secs -gt 0 -and $days -eq 0 -and $hours -eq 0) { $parts += "${secs}s" }
    $human = if ($parts.Count -gt 0) { $parts -join ' ' } else { '0s' }

    $dir = if ($absSec -lt 1) {
        'in sync'
    } elseif ($OffsetSec -lt 0) {
        if (-not [string]::IsNullOrWhiteSpace($TargetHost)) { "local clock ahead of $TargetHost" } else { 'local clock ahead' }
    } else {
        if (-not [string]::IsNullOrWhiteSpace($TargetHost)) { "local clock behind $TargetHost" } else { 'local clock behind' }
    }

    if ($totalSec -ge 60) {
        return "${absSec}s (~$human, $dir)"
    }
    return "${absSec}s ($dir)"
}

function Find-DomainController {
    param([string]$Domain)
    $dcHost = ''
    $netbios = ''
    $method = ''
    $err = ''

    if ([string]::IsNullOrWhiteSpace($Domain)) {
        return @{ dcHost = ''; netbios = ''; method = ''; error = 'Domain name is empty' }
    }

    try {
        $srv = @(Resolve-DnsName -Name "_ldap._tcp.dc._msdcs.$Domain" -Type SRV -ErrorAction Stop | Where-Object { $_.NameTarget })
        if ($srv.Count -gt 0) {
            $dcHost = ([string]$srv[0].NameTarget).TrimEnd('.')
            $method = 'dns_srv'
        }
    } catch {
        $err = $_.Exception.Message
    }

    $prevEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $nlOut = (& nltest "/dsgetdc:$Domain" 2>&1) | Out-String
        if ($nlOut -match 'DC:\s*\\\\([^\s\r\n]+)') {
            if (-not $dcHost) {
                $dcHost = $Matches[1].Trim().TrimEnd('.')
                $method = 'nltest'
                $err = ''
            }
        }
        if ($nlOut -match 'Dom Name:\s*([^\s\r\n]+)') {
            $netbios = $Matches[1].Trim().ToUpperInvariant()
        }
    } catch {
        if (-not $err) { $err = $_.Exception.Message }
    } finally {
        $ErrorActionPreference = $prevEap
    }

    if (-not $netbios) {
        $netbios = ($Domain.Split('.')[0]).ToUpperInvariant()
    }

    return @{
        dcHost  = $dcHost
        netbios = $netbios
        method  = $method
        error   = $err
    }
}

function Get-NtpUtcTime {
    param(
        [string]$HostName,
        [int]$TimeoutMs = 2500
    )
    if (-not (Test-SafeHostName -Name $HostName)) { return $null }
    $udp = $null
    try {
        $udp = New-Object System.Net.Sockets.UdpClient
        $udp.Client.SendTimeout = $TimeoutMs
        $udp.Client.ReceiveTimeout = $TimeoutMs
        $udp.Connect($HostName, 123)
        $req = New-Object byte[] 48
        $req[0] = 0x1B
        $t0 = [DateTime]::UtcNow
        $null = $udp.Send($req, $req.Length)
        $ep = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0)
        $resp = $udp.Receive([ref]$ep)
        $t1 = [DateTime]::UtcNow
        if ($null -eq $resp -or $resp.Length -lt 48) { return $null }
        if ($resp[1] -eq 0) { return $null }
        $intPart = [BitConverter]::ToUInt32([byte[]]@($resp[43], $resp[42], $resp[41], $resp[40]), 0)
        $fracPart = [BitConverter]::ToUInt32([byte[]]@($resp[47], $resp[46], $resp[45], $resp[44]), 0)
        if ($intPart -eq 0) { return $null }
        $ms = ([double]$intPart * 1000.0) + (([double]$fracPart * 1000.0) / 4294967296.0)
        $epoch = New-Object DateTime(1900, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
        $ntpUtc = $epoch.AddMilliseconds($ms)
        if ($ntpUtc.Year -lt 2020 -or $ntpUtc.Year -gt 2100) { return $null }
        $rttMs = ($t1 - $t0).TotalMilliseconds
        if ($rttMs -gt 0 -and $rttMs -lt $TimeoutMs) {
            $ntpUtc = $ntpUtc.AddMilliseconds($rttMs / 2.0)
        }
        return $ntpUtc
    } catch {
        return $null
    } finally {
        if ($null -ne $udp) {
            try { $udp.Close() } catch {}
            try { $udp.Dispose() } catch {}
        }
    }
}

function Get-ClockSkewVsHost {
    param(
        [string]$HostName
    )
    $result = [ordered]@{
        ok        = $false
        host      = $HostName
        offsetSec = $null
        absSec    = $null
        method    = ''
        raw       = ''
        remoteUtc = $null
    }
    if (-not (Test-SafeHostName -Name $HostName)) {
        $result.raw = 'Invalid hostname'
        return $result
    }

    $prevEap = $ErrorActionPreference
    $raw = ''
    try {
        $ErrorActionPreference = 'Continue'
        $raw = (& w32tm /stripchart "/computer:$HostName" /dataonly /samples:1 2>&1) | Out-String
    } catch {
        $raw = $_.Exception.Message
    } finally {
        $ErrorActionPreference = $prevEap
    }
    $trimmed = $raw.Trim()
    $result.raw = $trimmed

    if ($trimmed -match '([+-]\d+(?:\.\d+)?)s') {
        $offsetSec = [double]::Parse($Matches[1], [System.Globalization.CultureInfo]::InvariantCulture)
        $result.ok = $true
        $result.offsetSec = $offsetSec
        $result.absSec = [Math]::Round([Math]::Abs($offsetSec), 2)
        $result.method = 'w32tm'
        return $result
    }

    $ntpUtc = Get-NtpUtcTime -HostName $HostName -TimeoutMs 2500
    if ($null -ne $ntpUtc) {
        $offsetSec = [Math]::Round(($ntpUtc - [DateTime]::UtcNow).TotalSeconds, 2)
        $result.ok = $true
        $result.offsetSec = $offsetSec
        $result.absSec = [Math]::Round([Math]::Abs($offsetSec), 2)
        $result.method = 'sntp'
        $result.remoteUtc = $ntpUtc.ToString('o')
        if (-not $result.raw) {
            $result.raw = "SNTP response from ${HostName}: $($result.remoteUtc)"
        }
    }
    return $result
}

function Set-W32TimeUnlimitedPhase {
    param(
        [string]$RegKeyPath = 'HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Config'
    )
    $prevEap = $ErrorActionPreference
    $o1 = ''
    $o2 = ''
    $c1 = -1
    $c2 = -1
    try {
        $ErrorActionPreference = 'Continue'
        $o1 = ((& reg.exe add $RegKeyPath /v MaxPosPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f 2>&1) | Out-String).Trim()
        $c1 = $LASTEXITCODE
        $o2 = ((& reg.exe add $RegKeyPath /v MaxNegPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f 2>&1) | Out-String).Trim()
        $c2 = $LASTEXITCODE
    } catch {
        if (-not $o1) { $o1 = $_.Exception.Message }
    } finally {
        $ErrorActionPreference = $prevEap
    }
    $combined = @($o1, $o2) | Where-Object { $_ }
    return [ordered]@{
        ok      = ($c1 -eq 0 -and $c2 -eq 0)
        posExit = $c1
        negExit = $c2
        output  = ($combined -join ' | ')
    }
}

function Sync-SystemClock {
    param(
        [bool]$PartOfDomain = $false,
        [string]$DcHost = ''
    )
    $changes = @()
    $msgs = @()
    $stepped = $false
    $synced = $false
    $bootHardened = $false
    $targetHost = ''
    $beforeSec = $null
    $afterSec = $null
    $absAfterSec = $null
    $resyncExit = $null
    $resyncOutput = ''

    try {
        $w32 = Get-Service -Name 'W32Time' -ErrorAction SilentlyContinue
        if ($w32) {
            if ($w32.StartType -eq 'Disabled') {
                Set-Service -Name 'W32Time' -StartupType Manual -ErrorAction SilentlyContinue
            }
            if ($w32.Status -ne 'Running') {
                Start-Service -Name 'W32Time' -ErrorAction SilentlyContinue
            }
        }
    } catch {
        $msgs += "Could not start W32Time service: $($_.Exception.Message)"
    }

    $prevEap = $ErrorActionPreference
    if ($PartOfDomain -and $DcHost -and (Test-SafeHostName -Name $DcHost)) {
        $targetHost = $DcHost
        try {
            Set-Service -Name 'W32Time' -StartupType Automatic -ErrorAction SilentlyContinue
            $w32Now = Get-Service -Name 'W32Time' -ErrorAction SilentlyContinue
            if ($w32Now -and $w32Now.Status -ne 'Running') {
                Start-Service -Name 'W32Time' -ErrorAction SilentlyContinue
            }
        } catch {}

        $phaseRes = Set-W32TimeUnlimitedPhase
        $bootHardened = [bool]$phaseRes.ok
        if ($phaseRes.ok) {
            $changes += (Write-Change -Type 'registry' -Target 'HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Config\Max{Pos,Neg}PhaseCorrection' -Before 'default' -After '0xFFFFFFFF (unlimited boot auto-sync)')
        } elseif ($phaseRes.output) {
            $msgs += "Could not harden W32Time phase correction limits: $($phaseRes.output)"
        }

        try {
            $ErrorActionPreference = 'Continue'
            $cfgOut = ((& w32tm /config /syncfromflags:domhier /update 2>&1) | Out-String).Trim()
            $cfgExit = $LASTEXITCODE
            $changes += (Write-Change -Type 'command' -Target 'w32tm /config /syncfromflags:domhier /update' -Before $DcHost -After "exit=$cfgExit")
            if ($cfgExit -ne 0 -and $cfgOut) {
                $msgs += "w32tm domhier config (exit=$cfgExit): $cfgOut"
            }
        } catch {
            $msgs += "w32tm domhier config error: $($_.Exception.Message)"
        } finally {
            $ErrorActionPreference = $prevEap
        }

        $beforeSkew = Get-ClockSkewVsHost -HostName $DcHost
        if ($beforeSkew.ok) { $beforeSec = $beforeSkew.offsetSec }

        try {
            $ErrorActionPreference = 'Continue'
            $resyncOutput = ((& w32tm /resync /rediscover /force 2>&1) | Out-String).Trim()
            $resyncExit = $LASTEXITCODE
            $changes += (Write-Change -Type 'command' -Target 'w32tm /resync /rediscover /force' -Before $DcHost -After "exit=$resyncExit")
            if ($resyncOutput) { $msgs += $resyncOutput }
        } catch {
            $resyncOutput = $_.Exception.Message
            $resyncExit = -1
            $msgs += $resyncOutput
        } finally {
            $ErrorActionPreference = $prevEap
        }

        $afterSkew = Get-ClockSkewVsHost -HostName $DcHost
        if (($afterSkew.ok -and $afterSkew.absSec -ge 60) -or (-not $afterSkew.ok -and $resyncExit -ne 0)) {
            $dcUtc = Get-NtpUtcTime -HostName $DcHost -TimeoutMs 2500
            if ($null -eq $dcUtc -and $beforeSkew.ok) {
                $dcUtc = [DateTime]::UtcNow.AddSeconds($beforeSkew.offsetSec)
            }
            if ($null -ne $dcUtc) {
                try {
                    $localBefore = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
                    Set-Date -Date $dcUtc.ToLocalTime() -ErrorAction Stop | Out-Null
                    $localAfter = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
                    $stepped = $true
                    $changes += (Write-Change -Type 'clock' -Target $DcHost -Before $localBefore -After "$localAfter (stepped to DC NTP)")
                    $msgs += "Stepped local clock from $localBefore to $localAfter using $DcHost time."

                    $ErrorActionPreference = 'Continue'
                    $resyncOutput = ((& w32tm /resync /force 2>&1) | Out-String).Trim()
                    $resyncExit = $LASTEXITCODE
                    $changes += (Write-Change -Type 'command' -Target 'w32tm /resync /force' -Before $DcHost -After "exit=$resyncExit")
                    if ($resyncOutput) { $msgs += $resyncOutput }
                } catch {
                    $msgs += "Failed to step local clock to $DcHost time: $($_.Exception.Message)"
                } finally {
                    $ErrorActionPreference = $prevEap
                }
                $afterSkew = Get-ClockSkewVsHost -HostName $DcHost
            } else {
                try {
                    $localBefore = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
                    $ErrorActionPreference = 'Continue'
                    $netOut = ((& net time "\\$DcHost" /set /y 2>&1) | Out-String).Trim()
                    $netExit = $LASTEXITCODE
                    if ($netExit -eq 0) {
                        $localAfter = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
                        $stepped = $true
                        $changes += (Write-Change -Type 'clock' -Target "net time \\$DcHost /set /y" -Before $localBefore -After "$localAfter (exit=0)")
                        $msgs += "Stepped local clock from $localBefore to $localAfter via net time \\$DcHost."
                    } else {
                        $msgs += "net time \\$DcHost /set /y failed (exit=$netExit): $netOut"
                    }
                } catch {
                    $msgs += "net time fallback failed: $($_.Exception.Message)"
                } finally {
                    $ErrorActionPreference = $prevEap
                }
                $afterSkew = Get-ClockSkewVsHost -HostName $DcHost
            }
        }

        if ($afterSkew.ok) {
            $afterSec = $afterSkew.offsetSec
            $absAfterSec = $afterSkew.absSec
        }
        $synced = if ($afterSkew.ok) { ($afterSkew.absSec -lt 60) } else { ($resyncExit -eq 0) }
    } else {
        try {
            $ErrorActionPreference = 'Continue'
            $resyncOutput = ((& w32tm /resync /force 2>&1) | Out-String).Trim()
            $resyncExit = $LASTEXITCODE
            $changes += (Write-Change -Type 'command' -Target 'w32tm /resync /force' -Before 'workgroup' -After "exit=$resyncExit")
            if ($resyncOutput) { $msgs += $resyncOutput }
        } catch {
            $resyncOutput = $_.Exception.Message
            $resyncExit = -1
            $msgs += $resyncOutput
        } finally {
            $ErrorActionPreference = $prevEap
        }

        if ($resyncExit -ne 0) {
            $ntpHost = 'time.windows.com'
            $targetHost = $ntpHost
            $ntpUtc = Get-NtpUtcTime -HostName $ntpHost -TimeoutMs 2500
            if ($null -ne $ntpUtc) {
                $offsetSec = [Math]::Round(($ntpUtc - [DateTime]::UtcNow).TotalSeconds, 2)
                $beforeSec = $offsetSec
                if ([Math]::Abs($offsetSec) -ge 60) {
                    try {
                        $localBefore = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
                        Set-Date -Date $ntpUtc.ToLocalTime() -ErrorAction Stop | Out-Null
                        $localAfter = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
                        $stepped = $true
                        $changes += (Write-Change -Type 'clock' -Target $ntpHost -Before $localBefore -After "$localAfter (stepped to NTP)")
                        $msgs += "Stepped local clock from $localBefore to $localAfter using $ntpHost."

                        $ErrorActionPreference = 'Continue'
                        $resyncOutput = ((& w32tm /resync /force 2>&1) | Out-String).Trim()
                        $resyncExit = $LASTEXITCODE
                        $changes += (Write-Change -Type 'command' -Target 'w32tm /resync /force' -Before $ntpHost -After "exit=$resyncExit")
                        if ($resyncOutput) { $msgs += $resyncOutput }
                    } catch {
                        $msgs += "Failed to step local clock to $ntpHost time: $($_.Exception.Message)"
                    } finally {
                        $ErrorActionPreference = $prevEap
                    }
                    $afterSkew = Get-ClockSkewVsHost -HostName $ntpHost
                    if ($afterSkew.ok) {
                        $afterSec = $afterSkew.offsetSec
                        $absAfterSec = $afterSkew.absSec
                    }
                }
            }
        }
        $synced = ($resyncExit -eq 0 -or $stepped)
    }

    return [ordered]@{
        synced       = [bool]$synced
        stepped      = [bool]$stepped
        bootHardened = [bool]$bootHardened
        targetHost   = $targetHost
        beforeSec    = $beforeSec
        afterSec     = $afterSec
        absAfterSec  = $absAfterSec
        resyncExit   = $resyncExit
        resyncOutput = $resyncOutput
        changes      = @($changes)
        messages     = @($msgs)
    }
}

function Get-PolicyManagementContext {
    $isDomainJoined = $false
    $domainName = ''
    $isMdmEnrolled = $false
    $mdmProviders = @()
    $policySubkeys = @()
    $hasWinPolicies = $false
    $managementSources = @()

    try {
        $cs = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop
        if ($cs -and $cs.PartOfDomain) {
            $isDomainJoined = $true
            $domainName = [string]$cs.Domain
            $managementSources += 'ActiveDirectory'
        }
    } catch {}

    try {
        $enrollPath = 'HKLM:\SOFTWARE\Microsoft\Enrollments'
        if (Test-Path -LiteralPath $enrollPath) {
            $enrollKeys = @(Get-ChildItem -LiteralPath $enrollPath -ErrorAction SilentlyContinue)
            $providerSet = @{}
            foreach ($ek in $enrollKeys) {
                try {
                    $props = Get-ItemProperty -LiteralPath $ek.PSPath -ErrorAction SilentlyContinue
                    if ($null -eq $props) { continue }
                    $providerId = ''
                    $upn = ''
                    $enrollState = $null
                    if ($props.PSObject.Properties['ProviderID']) {
                        $providerId = [string]$props.ProviderID
                    }
                    if ($props.PSObject.Properties['UPN']) {
                        $upn = [string]$props.UPN
                    }
                    if ($props.PSObject.Properties['EnrollmentState']) {
                        $enrollState = $props.EnrollmentState
                    }
                    if (-not [string]::IsNullOrWhiteSpace($providerId)) {
                        if (($enrollState -eq 1) -or (-not [string]::IsNullOrWhiteSpace($upn))) {
                            $providerSet[$providerId] = $true
                        }
                    }
                } catch {}
            }
            if ($providerSet.Count -gt 0) {
                $isMdmEnrolled = $true
                $mdmProviders = @($providerSet.Keys | Sort-Object)
                $managementSources += 'MDM'
            }
        }
    } catch {}

    try {
        $winPolPath = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows'
        if (Test-Path -LiteralPath $winPolPath) {
            $subkeys = @(Get-ChildItem -LiteralPath $winPolPath -ErrorAction SilentlyContinue)
            if ($subkeys.Count -gt 0) {
                $hasWinPolicies = $true
                $policySubkeys = @($subkeys | ForEach-Object { [string]$_.PSChildName } | Sort-Object)
                $managementSources += 'WindowsPolicies'
            }
        }
    } catch {}

    $policyManaged = [bool]($isDomainJoined -or $isMdmEnrolled -or $hasWinPolicies)
    $note = if ($policyManaged) {
        'Managed by: ' + ($managementSources -join ', ') + '. Local changes may be overwritten on policy refresh.'
    } else {
        'No Active Directory domain, MDM enrollment, or Windows policy subkeys detected.'
    }

    return [ordered]@{
        isDomainJoined    = [bool]$isDomainJoined
        domain            = $domainName
        isMdmEnrolled     = [bool]$isMdmEnrolled
        mdmProviders      = @($mdmProviders)
        policyKeysPresent = [bool]$hasWinPolicies
        policySubkeys     = @($policySubkeys)
        policyManaged     = [bool]$policyManaged
        managementSources = @($managementSources)
        note              = $note
    }
}

function Write-Result {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Id,
        [Parameter(Mandatory = $true)]
        [ValidateSet('ok', 'warn', 'fail', 'error', 'unsupported', 'needs_admin')]
        [string]$Status,
        [Parameter(Mandatory = $true)]
        [string]$Summary,
        [hashtable]$Data = @{},
        [string[]]$Messages = @(),
        [object[]]$Changed = $null,
        [Nullable[Int64]]$BytesFreed = $null,
        [object]$Undo = $null,
        [string]$Risk = '',
        [Nullable[bool]]$NeedsAdmin = $null,
        [object[]]$Findings = $null,
        [string[]]$Warnings = $null,
        [object]$Verification = $null,
        [object[]]$Outputs = $null
    )
    if ($null -eq $Data) { $Data = @{} }
    if ($null -eq $Messages) { $Messages = @() }
    $payload = [ordered]@{
        id       = $Id
        status   = $Status
        summary  = $Summary
        data     = $Data
        messages = @($Messages)
    }
    if ($PSBoundParameters.ContainsKey('Changed') -and $null -ne $Changed) {
        $payload['changed'] = @($Changed)
    }
    if ($PSBoundParameters.ContainsKey('BytesFreed') -and $null -ne $BytesFreed) {
        $payload['bytesFreed'] = [int64]$BytesFreed
    }
    if ($PSBoundParameters.ContainsKey('Undo')) {
        $payload['undo'] = $Undo
    }
    if (-not [string]::IsNullOrWhiteSpace($Risk)) {
        $payload['risk'] = $Risk
    }
    if ($PSBoundParameters.ContainsKey('NeedsAdmin') -and $null -ne $NeedsAdmin) {
        $payload['needsAdmin'] = [bool]$NeedsAdmin
    }
    if ($PSBoundParameters.ContainsKey('Findings') -and $null -ne $Findings) {
        $payload['findings'] = @($Findings)
    }
    if ($PSBoundParameters.ContainsKey('Warnings') -and $null -ne $Warnings) {
        $payload['warnings'] = @($Warnings)
    }
    if ($PSBoundParameters.ContainsKey('Verification') -and $null -ne $Verification) {
        $payload['verification'] = $Verification
    }
    if ($PSBoundParameters.ContainsKey('Outputs') -and $null -ne $Outputs) {
        $payload['outputs'] = @($Outputs)
    }
    $json = $payload | ConvertTo-Json -Compress -Depth 6
    [Console]::Out.WriteLine("RESULT:$json")
}
