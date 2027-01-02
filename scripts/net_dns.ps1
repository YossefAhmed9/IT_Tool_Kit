param(
    [string]$Name = 'microsoft.com',
    [string]$Server = '',
    [ValidateSet('A', 'AAAA', 'CNAME', 'MX', 'TXT', 'ALL')]
    [string]$RecordType = 'A'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

try {
    if (-not (Test-SafeHostName -Name $Name)) {
        Write-Result -Id 'net_dns' -Status 'error' -Summary "Invalid name: $Name" -Data @{ badArgs = $true } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }
    if (-not [string]::IsNullOrWhiteSpace($Server) -and -not (Test-SafeHostName -Name $Server)) {
        Write-Result -Id 'net_dns' -Status 'error' -Summary "Invalid DNS server: $Server" -Data @{ badArgs = $true } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    $configured = @(Get-DnsClientServerAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.ServerAddresses } | ForEach-Object { $_.ServerAddresses } | Select-Object -Unique)

    $queryTypes = if ($RecordType -eq 'ALL') { @('A', 'AAAA', 'CNAME', 'MX', 'TXT') } else { @($RecordType) }
    $rows = @()
    $seenKeys = @{}
    $typeErrors = @()

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $idx = 0
    foreach ($qt in $queryTypes) {
        $idx++
        $pct = [int][Math]::Round(($idx / [Math]::Max(1, $queryTypes.Count)) * 85)
        Write-Progress2 -Percent $pct -Text "Resolving $Name ($qt)"
        $p = @{ Name = $Name; Type = $qt; DnsOnly = $true; ErrorAction = 'Stop' }
        if (-not [string]::IsNullOrWhiteSpace($Server)) { $p['Server'] = $Server }

        try {
            $recs = @(Resolve-DnsName @p)
            foreach ($rec in $recs) {
                $rType = [string]$rec.Type
                if (@('A', 'AAAA', 'CNAME', 'MX', 'TXT') -notcontains $rType) { continue }
                $val = ''
                if ($rType -eq 'A' -or $rType -eq 'AAAA') {
                    $val = if ($rec.IPAddress) { [string]$rec.IPAddress } else { '' }
                } elseif ($rType -eq 'CNAME') {
                    $val = if ($rec.NameHost) { [string]$rec.NameHost } else { '' }
                } elseif ($rType -eq 'MX') {
                    $val = "$($rec.Preference) $($rec.NameExchange)".Trim()
                } elseif ($rType -eq 'TXT') {
                    $val = if ($null -ne $rec.Strings) { ($rec.Strings -join ' ') } else { '' }
                }
                if ([string]::IsNullOrWhiteSpace($val)) { continue }
                $dedupKey = "$($rec.Name)|$rType|$val"
                if ($seenKeys.ContainsKey($dedupKey)) { continue }
                $seenKeys[$dedupKey] = $true
                $rows += [ordered]@{ name = [string]$rec.Name; type = $rType; value = $val; ttl = [int]$rec.TTL }
            }
        } catch {
            $typeErrors += "${qt}: $($_.Exception.Message)"
        }
    }
    $sw.Stop()
    $ms = [Math]::Round($sw.Elapsed.TotalMilliseconds, 0)

    Write-Progress2 -Percent 100 -Text 'Done'
    if ($rows.Count -eq 0 -and $typeErrors.Count -ge $queryTypes.Count) {
        $summary = "DNS lookup for $Name ($RecordType) failed"
        $test = [ordered]@{ id = 'net_dns_lookup'; category = 'Network'; name = 'DNS Lookup'; status = 'fail'; summary = $summary; data = @{}; messages = @() }
        Write-Result -Id 'net_dns' -Status 'fail' -Summary $summary `
            -Data @{ name = $Name; server = $Server; recordType = $RecordType; ms = $ms; configuredServers = @($configured); rows = @(); tests = @($test) } `
            -Messages @($typeErrors) -Risk 'safe' -NeedsAdmin $false
    } else {
        $st = if ($rows.Count -eq 0) { 'warn' } elseif ($ms -gt 500) { 'warn' } else { 'ok' }
        $via = if ($Server) { $Server } else { 'system DNS' }
        $summary = "$Name ($RecordType) resolved via $via in ${ms} ms ($($rows.Count) record(s))"
        $test = [ordered]@{ id = 'net_dns_lookup'; category = 'Network'; name = 'DNS Lookup'; status = $st; summary = $summary; data = @{}; messages = @() }
        $msgs = if ($rows.Count -eq 0 -and $typeErrors.Count -gt 0) { @($typeErrors) } else { @() }
        Write-Result -Id 'net_dns' -Status $st -Summary $summary `
            -Data @{ name = $Name; server = $Server; recordType = $RecordType; ms = $ms; configuredServers = @($configured); rows = @($rows); tests = @($test) } `
            -Messages $msgs -Risk 'safe' -NeedsAdmin $false
    }
} catch {
    Write-Result -Id 'net_dns' -Status 'error' -Summary 'DNS tool failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
