param(
    [string]$Name = 'microsoft.com',
    [string]$Server = ''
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

    Write-Progress2 -Percent 30 -Text "Resolving $Name"
    $p = @{ Name = $Name; Type = 'A'; DnsOnly = $true; ErrorAction = 'Stop' }
    if (-not [string]::IsNullOrWhiteSpace($Server)) { $p['Server'] = $Server }

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        $recs = @(Resolve-DnsName @p)
        $sw.Stop()
        $ms = [Math]::Round($sw.Elapsed.TotalMilliseconds, 0)
        $rows = @($recs | Where-Object { @('A', 'AAAA', 'CNAME') -contains [string]$_.Type } | ForEach-Object {
            $val = if ($_.IPAddress) { [string]$_.IPAddress } elseif ($_.NameHost) { [string]$_.NameHost } else { '' }
            [ordered]@{ name = [string]$_.Name; type = [string]$_.Type; value = $val; ttl = [int]$_.TTL }
        })
        $st = if ($rows.Count -eq 0) { 'warn' } elseif ($ms -gt 500) { 'warn' } else { 'ok' }
        $via = if ($Server) { $Server } else { 'system DNS' }
        $summary = "$Name resolved via $via in ${ms} ms ($($rows.Count) record(s))"
        $test = [ordered]@{ id = 'net_dns_lookup'; category = 'Network'; name = 'DNS Lookup'; status = $st; summary = $summary; data = @{}; messages = @() }
        Write-Result -Id 'net_dns' -Status $st -Summary $summary `
            -Data @{ name = $Name; server = $Server; ms = $ms; configuredServers = @($configured); rows = @($rows); tests = @($test) } `
            -Messages @() -Risk 'safe' -NeedsAdmin $false
    } catch {
        $summary = "DNS lookup for $Name failed"
        $test = [ordered]@{ id = 'net_dns_lookup'; category = 'Network'; name = 'DNS Lookup'; status = 'fail'; summary = $summary; data = @{}; messages = @() }
        Write-Result -Id 'net_dns' -Status 'fail' -Summary $summary `
            -Data @{ name = $Name; server = $Server; configuredServers = @($configured); rows = @(); tests = @($test) } `
            -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
    }
} catch {
    Write-Result -Id 'net_dns' -Status 'error' -Summary 'DNS tool failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
