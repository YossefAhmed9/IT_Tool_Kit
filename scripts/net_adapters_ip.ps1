$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

function ConvertFrom-PrefixLengthToMask {
    param([int]$PrefixLength)
    if ($PrefixLength -lt 0 -or $PrefixLength -gt 32) { return 'Unknown' }
    $octets = @()
    $rem = $PrefixLength
    for ($i = 0; $i -lt 4; $i++) {
        $bits = [Math]::Max(0, [Math]::Min(8, $rem))
        if ($bits -eq 0) {
            $octets += 0
        } elseif ($bits -eq 8) {
            $octets += 255
        } else {
            $octets += (256 - [int][Math]::Pow(2, 8 - $bits))
        }
        $rem -= $bits
    }
    return ($octets -join '.')
}

function Test-IsValidRoutableOrLanIpv4 {
    param([string]$IpAddress)
    if ([string]::IsNullOrWhiteSpace($IpAddress)) { return $false }
    if ($IpAddress -match '^169\.254\.') { return $false }
    if ($IpAddress -match '^127\.') { return $false }
    if ($IpAddress -eq '0.0.0.0') { return $false }
    return $true
}

try {
    if (-not (Get-Command -Name 'Get-NetAdapter' -ErrorAction SilentlyContinue)) {
        $test = [ordered]@{ id = 'net_adapters_ip'; category = 'Network'; name = 'Adapters & IP'; status = 'unsupported'; summary = 'Get-NetAdapter cmdlet is unavailable on this host'; data = @{}; messages = @() }
        Write-Result -Id 'net_adapters_ip' -Status 'unsupported' -Summary 'Get-NetAdapter cmdlet is unavailable on this host' `
            -Data @{ adapters = @(); routes = @(); upCount = 0; totalCount = 0; offline = $true; tests = @($test) } `
            -Messages @('NetAdapter PowerShell module not found.') -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    Write-Progress2 -Percent 20 -Text 'Enumerating network adapters'
    $rawAdapters = @(Get-NetAdapter -ErrorAction SilentlyContinue | Sort-Object -Property @{ Expression = { if ($_.Status -eq 'Up') { 0 } else { 1 } } }, Name)
    if ($rawAdapters.Count -eq 0) {
        $test = [ordered]@{ id = 'net_adapters_ip'; category = 'Network'; name = 'Adapters & IP'; status = 'fail'; summary = 'No network adapters found'; data = @{}; messages = @() }
        Write-Result -Id 'net_adapters_ip' -Status 'fail' -Summary 'No network adapters found' `
            -Data @{ adapters = @(); routes = @(); upCount = 0; totalCount = 0; offline = $true; tests = @($test) } `
            -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    Write-Progress2 -Percent 45 -Text 'Reading IP addresses, gateways, DHCP, and DNS'
    $ip4ByIdx = @{}
    foreach ($addr in @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue)) {
        $key = [int]$addr.InterfaceIndex
        if (-not $ip4ByIdx.ContainsKey($key)) { $ip4ByIdx[$key] = @() }
        $ip4ByIdx[$key] += $addr
    }

    $ip6ByIdx = @{}
    foreach ($addr in @(Get-NetIPAddress -AddressFamily IPv6 -ErrorAction SilentlyContinue)) {
        $key = [int]$addr.InterfaceIndex
        if (-not $ip6ByIdx.ContainsKey($key)) { $ip6ByIdx[$key] = @() }
        if ($addr.IPAddress) { $ip6ByIdx[$key] += [string]$addr.IPAddress }
    }

    $dhcpByIdx = @{}
    foreach ($ipIf in @(Get-NetIPInterface -AddressFamily IPv4 -ErrorAction SilentlyContinue)) {
        $key = [int]$ipIf.InterfaceIndex
        $dhcpVal = [string]$ipIf.Dhcp
        $dhcpByIdx[$key] = if ($dhcpVal -eq 'Enabled') { 'Enabled' } elseif ($dhcpVal -eq 'Disabled') { 'Disabled' } else { 'Unknown' }
    }

    $dnsByIdx = @{}
    foreach ($dns in @(Get-DnsClientServerAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue)) {
        $key = [int]$dns.InterfaceIndex
        if ($dns.ServerAddresses) {
            $dnsByIdx[$key] = @($dns.ServerAddresses | ForEach-Object { [string]$_ } | Where-Object { $_ } | Select-Object -Unique)
        }
    }

    Write-Progress2 -Percent 70 -Text 'Reading IPv4 routing table'
    $allRoutes = @(Get-NetRoute -AddressFamily IPv4 -ErrorAction SilentlyContinue)
    $gwByIdx = @{}
    foreach ($rt in $allRoutes) {
        if ($rt.DestinationPrefix -eq '0.0.0.0/0' -and $rt.NextHop -and [string]$rt.NextHop -ne '0.0.0.0') {
            $key = [int]$rt.InterfaceIndex
            if (-not $gwByIdx.ContainsKey($key)) { $gwByIdx[$key] = @() }
            $nh = [string]$rt.NextHop
            if ($gwByIdx[$key] -notcontains $nh) { $gwByIdx[$key] += $nh }
        }
    }

    $routes = @($allRoutes |
        Sort-Object -Property @{ Expression = { [int]$_.RouteMetric + [int]$_.InterfaceMetric } }, @{ Expression = { [int]$_.RouteMetric } } |
        Select-Object -First 100 |
        ForEach-Object {
            [ordered]@{
                destination    = if ($_.DestinationPrefix) { [string]$_.DestinationPrefix } else { 'Unknown' }
                nextHop        = if ($_.NextHop) { [string]$_.NextHop } else { 'Unknown' }
                interfaceAlias = if ($_.InterfaceAlias) { [string]$_.InterfaceAlias } else { 'Unknown' }
                routeMetric    = [int]$_.RouteMetric
                protocol       = if ($_.Protocol) { [string]$_.Protocol } else { 'Unknown' }
            }
        })

    $adapters = @()
    $upCount = 0
    $validIpCount = 0
    foreach ($ad in $rawAdapters) {
        $idx = [int]$ad.ifIndex
        $statusStr = if (-not [string]::IsNullOrWhiteSpace([string]$ad.Status)) { [string]$ad.Status } else { 'Unknown' }
        if ($statusStr -eq 'Up') { $upCount++ }

        $ip4Objs = if ($ip4ByIdx.ContainsKey($idx)) { @($ip4ByIdx[$idx]) } else { @() }
        $ip4List = @($ip4Objs | ForEach-Object { [string]$_.IPAddress } | Where-Object { $_ })
        $hasValidIp = $false
        foreach ($ipStr in $ip4List) {
            if (Test-IsValidRoutableOrLanIpv4 -IpAddress $ipStr) {
                $hasValidIp = $true
                break
            }
        }
        if ($hasValidIp -and $statusStr -eq 'Up') { $validIpCount++ }

        $prefixLen = 'Unknown'
        $subnetMask = 'Unknown'
        if ($ip4Objs.Count -gt 0 -and $null -ne $ip4Objs[0].PrefixLength) {
            $prefixLen = [int]$ip4Objs[0].PrefixLength
            $subnetMask = ConvertFrom-PrefixLengthToMask -PrefixLength $prefixLen
        }

        $ip6List = if ($ip6ByIdx.ContainsKey($idx)) { @($ip6ByIdx[$idx]) } else { @() }
        $ipv6Val = if ($ip6List.Count -gt 0) { $ip6List -join ', ' } else { 'Unknown' }
        $gwList = if ($gwByIdx.ContainsKey($idx)) { @($gwByIdx[$idx]) } else { @() }
        $gwVal = if ($gwList.Count -gt 0) { $gwList -join ', ' } else { 'Unknown' }
        $dhcpVal = if ($dhcpByIdx.ContainsKey($idx)) { $dhcpByIdx[$idx] } else { 'Unknown' }
        $dnsList = if ($dnsByIdx.ContainsKey($idx)) { @($dnsByIdx[$idx]) } else { @() }

        $adapters += [ordered]@{
            ifIndex      = $idx
            name         = if (-not [string]::IsNullOrWhiteSpace([string]$ad.Name)) { [string]$ad.Name } else { 'Unknown' }
            description  = if (-not [string]::IsNullOrWhiteSpace([string]$ad.InterfaceDescription)) { [string]$ad.InterfaceDescription } else { 'Unknown' }
            status       = $statusStr
            macAddress   = if (-not [string]::IsNullOrWhiteSpace([string]$ad.MacAddress)) { [string]$ad.MacAddress } else { 'Unknown' }
            linkSpeed    = if (-not [string]::IsNullOrWhiteSpace([string]$ad.LinkSpeed)) { [string]$ad.LinkSpeed } else { 'Unknown' }
            ipv4         = if ($ip4List.Count -gt 0) { @($ip4List) } else { 'Unknown' }
            subnetMask   = $subnetMask
            prefixLength = $prefixLen
            ipv6         = $ipv6Val
            gateway      = $gwVal
            dhcpEnabled  = $dhcpVal
            dnsServers   = @($dnsList)
        }
    }

    $totalCount = $adapters.Count
    $offline = [bool]($validIpCount -eq 0)
    $st = if ($validIpCount -gt 0) { 'ok' } else { 'warn' }
    $summary = if ($offline) {
        "$totalCount adapter(s) found ($upCount up), offline / no valid IPv4"
    } else {
        "$upCount/$totalCount adapter(s) up, $validIpCount with valid IPv4, $($routes.Count) route(s)"
    }
    $test = [ordered]@{ id = 'net_adapters_ip'; category = 'Network'; name = 'Adapters & IP'; status = $st; summary = $summary; data = @{}; messages = @() }

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'net_adapters_ip' -Status $st -Summary $summary `
        -Data @{
            adapters   = @($adapters)
            routes     = @($routes)
            upCount    = $upCount
            totalCount = $totalCount
            offline    = $offline
            tests      = @($test)
        } `
        -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'net_adapters_ip' -Status 'error' -Summary 'Failed to inspect network adapters' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
