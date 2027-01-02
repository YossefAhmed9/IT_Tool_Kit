param(
    [string]$Name = 'microsoft.com',
    [string]$Server = '',
    [string]$RecordType = 'A'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$validTypes = @('A', 'AAAA', 'CNAME', 'MX', 'TXT')

try {
    if (-not (Test-SafeHostName -Name $Name)) {
        Write-Result -Id 'net_dns' -Status 'error' -Summary "Invalid name: $Name" -Data @{ badArgs = $true } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }
    if (-not [string]::IsNullOrWhiteSpace($Server) -and -not (Test-SafeHostName -Name $Server)) {
        Write-Result -Id 'net_dns' -Status 'error' -Summary "Invalid DNS server: $Server" -Data @{ badArgs = $true } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }
    $recType = $RecordType.Trim().ToUpperInvariant()
    if ($validTypes -notcontains $recType) {
        Write-Result -Id 'net_dns' -Status 'error' -Summary "Invalid record type: $RecordType" -Data @{ badArgs = $true } `
            -Messages @('Allowed record types: A, AAAA, CNAME, MX, TXT') -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    $configured = @(Get-DnsClientServerAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.ServerAddresses } | ForEach-Object { $_.ServerAddresses } | Select-Object -Unique)

    Write-Progress2 -Percent 30 -Text "Resolving $Name ($recType)"
    $p = @{ Name = $Name; Type = $recType; DnsOnly = $true; ErrorAction = 'Stop' }
    if (-not [string]::IsNullOrWhiteSpace($Server)) { $p['Server'] = $Server }

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        $recs = @(Resolve-DnsName @p)
        $sw.Stop()
        $ms = [Math]::Round($sw.Elapsed.TotalMilliseconds, 0)
        $rows = @()
        foreach ($r in $recs) {
            $t = [string]$r.Type
            if ($validTypes -notcontains $t) { continue }
            $val = ''
            if ($t -eq 'A' -or $t -eq 'AAAA') {
                if ($r.IPAddress) { $val = [string]$r.IPAddress }
            } elseif ($t -eq 'CNAME') {
                if ($r.NameHost) { $val = [string]$r.NameHost }
            } elseif ($t -eq 'MX') {
                $pref = if ($null -ne $r.Preference) { "$($r.Preference) " } else { '' }
                $ex = if ($r.NameExchange) { [string]$r.NameExchange } else { '' }
                $val = ($pref + $ex).Trim()
            } elseif ($t -eq 'TXT') {
                if ($r.Strings) { $val = (@($r.Strings) -join ' ') }
            }
            $ttlVal = if ($null -ne $r.TTL) { [int]$r.TTL } else { 0 }
            $rows += [ordered]@{ name = [string]$r.Name; type = $t; value = $val; ttl = $ttlVal }
        }
        $st = if ($rows.Count -eq 0) { 'warn' } elseif ($ms -gt 500) { 'warn' } else { 'ok' }
        $via = if ($Server) { $Server } else { 'system DNS' }
        $summary = "$Name ($recType) resolved via $via in ${ms} ms ($($rows.Count) record(s))"
        $test = [ordered]@{ id = 'net_dns_lookup'; category = 'Network'; name = 'DNS Lookup'; status = $st; summary = $summary; data = @{}; messages = @() }
        Write-Result -Id 'net_dns' -Status $st -Summary $summary `
            -Data @{ name = $Name; server = $Server; recordType = $recType; ms = $ms; configuredServers = @($configured); rows = @($rows); tests = @($test) } `
            -Messages @() -Risk 'safe' -NeedsAdmin $false
    } catch {
        $summary = "DNS lookup for $Name ($recType) failed"
        $test = [ordered]@{ id = 'net_dns_lookup'; category = 'Network'; name = 'DNS Lookup'; status = 'fail'; summary = $summary; data = @{}; messages = @() }
        Write-Result -Id 'net_dns' -Status 'fail' -Summary $summary `
            -Data @{ name = $Name; server = $Server; recordType = $recType; configuredServers = @($configured); rows = @(); tests = @($test) } `
            -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
    }
} catch {
    Write-Result -Id 'net_dns' -Status 'error' -Summary 'DNS tool failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
