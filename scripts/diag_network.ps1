param([string]$Test = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

function ConvertTo-LinkMbps {
    param([string]$LinkSpeed)
    if (-not $LinkSpeed) { return $null }
    if ($LinkSpeed -match '([0-9]+(?:\.[0-9]+)?)\s*Gbps') { return [double]$Matches[1] * 1000.0 }
    if ($LinkSpeed -match '([0-9]+(?:\.[0-9]+)?)\s*Mbps') { return [double]$Matches[1] }
    if ($LinkSpeed -match '([0-9]+(?:\.[0-9]+)?)\s*Kbps') { return [double]$Matches[1] / 1000.0 }
    if ($LinkSpeed -match '([0-9]+(?:\.[0-9]+)?)\s*bps') { return [double]$Matches[1] / 1000000.0 }
    return $null
}

$tests = @()
if (-not $Test -or $Test -eq 'net_adapters') {
    $upAdapters = @(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' })
    $adapterDetails = @()
    [string[]]$msgs = @()
    $validIpCount = 0
    $apipaCount = 0
    $slowLink = $false

    foreach ($ad in $upAdapters) {
        $ipv4s = @(Get-NetIPAddress -InterfaceIndex $ad.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.IPAddress -ne '127.0.0.1' } | ForEach-Object { $_.IPAddress })
        $gw = (Get-NetRoute -InterfaceIndex $ad.ifIndex -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
            Sort-Object RouteMetric | Select-Object -First 1).NextHop
        $dns = @(Get-DnsClientServerAddress -InterfaceIndex $ad.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty ServerAddresses)
        $speedMbps = ConvertTo-LinkMbps -LinkSpeed ([string]$ad.LinkSpeed)

        foreach ($ip in $ipv4s) {
            if ($ip -like '169.254.*') { $apipaCount++ } else { $validIpCount++ }
        }
        if ($null -ne $speedMbps -and $speedMbps -gt 0 -and $speedMbps -lt 100) {
            $slowLink = $true
        }

        $ipText = if ($ipv4s.Count -gt 0) { $ipv4s -join ', ' } else { 'No IPv4' }
        $gwText = if ($gw) { $gw } else { '-' }
        $dnsText = if ($dns.Count -gt 0) { $dns -join ', ' } else { '-' }
        $msgs += "$($ad.Name): $ipText | GW $gwText | DNS $dnsText | $($ad.LinkSpeed)"

        $adapterDetails += [ordered]@{
            name      = [string]$ad.Name
            ip        = $ipText
            gateway   = $gwText
            dns       = $dnsText
            linkSpeed = [string]$ad.LinkSpeed
            speedMbps = $speedMbps
        }
    }

    if ($upAdapters.Count -eq 0 -or $validIpCount -eq 0) {
        $st = 'fail'
    } elseif ($slowLink) {
        $st = 'warn'
    } else {
        $st = 'ok'
    }

    $sum = if ($upAdapters.Count -eq 0) {
        'No active network adapters'
    } elseif ($validIpCount -eq 0 -and $apipaCount -gt 0) {
        'Active adapter has APIPA (169.254.x.x) address'
    } elseif ($validIpCount -eq 0) {
        'No valid IPv4 address on active adapters'
    } else {
        $primary = $adapterDetails | Where-Object { $_.ip -ne 'No IPv4' -and $_.ip -notlike '169.254.*' } | Select-Object -First 1
        if ($primary) { "$($primary.name): $($primary.ip) ($($primary.linkSpeed))" } else { "$($upAdapters.Count) active adapter(s)" }
    }

    $tests += [ordered]@{
        id = 'net_adapters'; category = 'Network'; name = 'Network Adapters'; status = $st; summary = $sum
        data = @{ count = $upAdapters.Count; validIpCount = $validIpCount; slowLink = $slowLink; adapters = $adapterDetails }
        messages = @($msgs)
    }
}
if (-not $Test -or $Test -eq 'net_gateway') {
    $upIndices = @(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' } | ForEach-Object { $_.ifIndex })
    $route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
        Where-Object { $upIndices.Count -eq 0 -or ($upIndices -contains $_.ifIndex) } |
        Sort-Object { [int]$_.RouteMetric + [int]$_.InterfaceMetric } | Select-Object -First 1
    $gw = if ($route) { $route.NextHop } else { $null }
    if (-not $gw) {
        $tests += [ordered]@{ id = 'net_gateway'; category = 'Network'; name = 'Gateway Ping'; status = 'fail'; summary = 'No default gateway'; data = @{}; messages = @() }
    } else {
        $replies = @(Test-Connection -ComputerName $gw -Count 4 -ErrorAction SilentlyContinue)
        $lossPct = [Math]::Round(((4 - $replies.Count) / 4.0) * 100, 0)
        $avgMs = if ($replies.Count -gt 0) { [Math]::Round(($replies | Measure-Object -Property ResponseTime -Average).Average, 1) } else { $null }
        $st = if ($lossPct -ge 100) { 'fail' } elseif ($lossPct -ge 25) { 'warn' } else { 'ok' }
        $avgTxt = if ($null -ne $avgMs) { ", avg ${avgMs}ms" } else { '' }
        $tests += [ordered]@{ id = 'net_gateway'; category = 'Network'; name = 'Gateway Ping'; status = $st; summary = "$gw ($lossPct% loss$avgTxt)"; data = @{ gateway = $gw; lossPct = $lossPct; avgMs = $avgMs }; messages = @() }
    }
}
if (-not $Test -or $Test -eq 'net_dns') {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        $null = Resolve-DnsName -Name 'microsoft.com' -Type A -ErrorAction Stop
        $sw.Stop()
        $ms = [Math]::Round($sw.Elapsed.TotalMilliseconds, 0)
        $st = if ($ms -gt 500) { 'warn' } else { 'ok' }
        $tests += [ordered]@{ id = 'net_dns'; category = 'Network'; name = 'DNS Resolution'; status = $st; summary = "microsoft.com resolved in ${ms}ms"; data = @{ ms = $ms }; messages = @() }
    } catch {
        $tests += [ordered]@{ id = 'net_dns'; category = 'Network'; name = 'DNS Resolution'; status = 'fail'; summary = 'DNS lookup failed'; data = @{}; messages = @($_.Exception.Message) }
    }
}
if (-not $Test -or $Test -eq 'net_internet') {
    $ok = $false
    [string[]]$iMsgs = @()
    try {
        $resp = Invoke-WebRequest -Uri 'http://www.msftconnecttest.com/connecttest.txt' -UseBasicParsing -TimeoutSec 5
        $ok = ($resp.StatusCode -eq 200 -and $resp.Content -match 'Microsoft Connect Test')
    } catch {
        $iMsgs = @($_.Exception.Message)
    }
    if (-not $ok) {
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
            $resp2 = Invoke-WebRequest -Uri 'https://www.microsoft.com' -Method Head -UseBasicParsing -TimeoutSec 4
            if ($resp2.StatusCode -ge 200 -and $resp2.StatusCode -lt 400) {
                $ok = $true
                $iMsgs = @('Reached https://www.microsoft.com (fallback)')
            }
        } catch {
            $iMsgs += $_.Exception.Message
        }
    }
    $tests += [ordered]@{ id = 'net_internet'; category = 'Network'; name = 'Internet Connectivity'; status = $(if ($ok) { 'ok' } else { 'fail' }); summary = $(if ($ok) { 'Online' } else { 'Offline' }); data = @{ online = $ok }; messages = @($iMsgs) }
}
if (-not $Test -or $Test -eq 'net_time') {
    try {
        $out = (& w32tm /query /status 2>&1) | Out-String
        $code = $LASTEXITCODE
        $trimmed = $out.Trim()
        if ($code -ne 0) {
            $tests += [ordered]@{ id = 'net_time'; category = 'Network'; name = 'Windows Time Sync'; status = 'warn'; summary = 'W32Time service not running'; data = @{ exitCode = $code }; messages = @($trimmed) }
        } else {
            $syncAgeDays = $null
            $st = 'ok'
            $sum = 'Time service active'
            if ($trimmed -match 'Last Successful Sync Time:\s*(.+)') {
                $rawDt = $Matches[1].Trim()
                $parsedDt = [DateTime]::MinValue
                if ([DateTime]::TryParse($rawDt, [ref]$parsedDt)) {
                    $syncAgeDays = [Math]::Round(((Get-Date) - $parsedDt).TotalDays, 1)
                    $sum = "Last sync ${syncAgeDays}d ago"
                    if ($syncAgeDays -gt 7) { $st = 'fail' }
                    elseif ($syncAgeDays -gt 1) { $st = 'warn' }
                } else {
                    $st = 'warn'
                    $sum = "Last sync: $rawDt"
                }
            }
            $tests += [ordered]@{ id = 'net_time'; category = 'Network'; name = 'Windows Time Sync'; status = $st; summary = $sum; data = @{ syncAgeDays = $syncAgeDays }; messages = @($trimmed) }
        }
    } catch {
        $tests += [ordered]@{ id = 'net_time'; category = 'Network'; name = 'Windows Time Sync'; status = 'warn'; summary = 'w32tm unavailable'; data = @{}; messages = @($_.Exception.Message) }
    }
}
Write-Result -Id 'diag_network' -Status 'ok' -Summary "Ran $($tests.Count) network tests" -Data @{ tests = $tests } -Messages @()
exit 0
