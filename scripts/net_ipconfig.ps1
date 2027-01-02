$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

function Convert-PrefixLengthToMask {
    param([int]$PrefixLength)
    if ($PrefixLength -lt 0 -or $PrefixLength -gt 32) { return 'Unknown' }
    if ($PrefixLength -eq 0) { return '0.0.0.0' }
    $mask = [uint32]([Math]::Pow(2, 32) - [Math]::Pow(2, (32 - $PrefixLength)))
    $b1 = ($mask -shr 24) -band 0xFF
    $b2 = ($mask -shr 16) -band 0xFF
    $b3 = ($mask -shr 8) -band 0xFF
    $b4 = $mask -band 0xFF
    return "$b1.$b2.$b3.$b4"
}

try {
    Write-Progress2 -Percent 20 -Text 'Inspecting network adapters'
    $netAdapters = @(Get-NetAdapter -ErrorAction SilentlyContinue | Sort-Object -Property Status, Name)
    $adapters = @()
    $rows = @()
    $activeCount = 0

    foreach ($ad in $netAdapters) {
        $ifIdx = $ad.ifIndex
        $status = if ($ad.Status) { [string]$ad.Status } else { 'Unknown' }
        if ($status -eq 'Up') { $activeCount++ }

        $ipv4Objs = @(Get-NetIPAddress -InterfaceIndex $ifIdx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.IPAddress -and $_.IPAddress -ne '127.0.0.1' })
        $ipv4List = @($ipv4Objs | ForEach-Object { [string]$_.IPAddress })
        $maskList = @($ipv4Objs | ForEach-Object {
            if ($null -ne $_.PrefixLength) { Convert-PrefixLengthToMask -PrefixLength ([int]$_.PrefixLength) } else { 'Unknown' }
        })

        $ipv6Objs = @(Get-NetIPAddress -InterfaceIndex $ifIdx -AddressFamily IPv6 -ErrorAction SilentlyContinue |
            Where-Object { $_.IPAddress -and $_.IPAddress -ne '::1' })
        $ipv6List = @($ipv6Objs | ForEach-Object { [string]$_.IPAddress })

        $gwObj = Get-NetRoute -InterfaceIndex $ifIdx -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
            Sort-Object { [int]$_.RouteMetric + [int]$_.InterfaceMetric } | Select-Object -First 1
        $gw = if ($gwObj -and $gwObj.NextHop) { [string]$gwObj.NextHop } else { 'Unknown' }

        $ifProp = Get-NetIPInterface -InterfaceIndex $ifIdx -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -First 1
        $dhcp = 'Unknown'
        if ($null -ne $ifProp -and $null -ne $ifProp.Dhcp) {
            $dhcp = if ([string]$ifProp.Dhcp -eq 'Enabled') { 'Enabled' } else { 'Disabled' }
        }

        $dnsServers = @(Get-DnsClientServerAddress -InterfaceIndex $ifIdx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.ServerAddresses } | ForEach-Object { $_.ServerAddresses } | Select-Object -Unique)

        $mac = if ($ad.MacAddress) { [string]$ad.MacAddress } else { 'Unknown' }
        $linkSpeed = if ($ad.LinkSpeed) { [string]$ad.LinkSpeed } else { 'Unknown' }
        $desc = if ($ad.InterfaceDescription) { [string]$ad.InterfaceDescription } else { 'Unknown' }
        $ipv4Text = if ($ipv4List.Count -gt 0) { $ipv4List -join ', ' } else { 'Unknown' }
        $maskText = if ($maskList.Count -gt 0) { $maskList -join ', ' } else { 'Unknown' }
        $ipv6Text = if ($ipv6List.Count -gt 0) { $ipv6List -join ', ' } else { 'Unknown' }
        $dnsText = if ($dnsServers.Count -gt 0) { $dnsServers -join ', ' } else { 'Unknown' }

        $adapters += [ordered]@{
            name        = [string]$ad.Name
            description = $desc
            status      = $status
            macAddress  = $mac
            linkSpeed   = $linkSpeed
            ipv4        = $ipv4Text
            subnetMask  = $maskText
            ipv6        = $ipv6Text
            gateway     = $gw
            dhcpEnabled = $dhcp
            dnsServers  = @($dnsServers)
        }

        $rows += [ordered]@{
            adapter   = [string]$ad.Name
            status    = $status
            mac       = $mac
            ipv4      = $ipv4Text
            mask      = $maskText
            gateway   = $gw
            dhcp      = $dhcp
            dns       = $dnsText
            linkSpeed = $linkSpeed
        }
    }

    Write-Progress2 -Percent 70 -Text 'Reading IPv4 routing table'
    $routesRaw = @(Get-NetRoute -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Sort-Object { [int]$_.RouteMetric + [int]$_.InterfaceMetric } | Select-Object -First 40)
    $routes = @()
    foreach ($rt in $routesRaw) {
        $routes += [ordered]@{
            destination    = if ($rt.DestinationPrefix) { [string]$rt.DestinationPrefix } else { 'Unknown' }
            nextHop        = if ($rt.NextHop) { [string]$rt.NextHop } else { 'Unknown' }
            interfaceAlias = if ($rt.InterfaceAlias) { [string]$rt.InterfaceAlias } else { 'Unknown' }
            metric         = ([int]$rt.RouteMetric + [int]$rt.InterfaceMetric)
        }
    }

    $totalCount = $adapters.Count
    $st = if ($totalCount -eq 0) { 'warn' } elseif ($activeCount -eq 0) { 'warn' } else { 'ok' }
    $summary = "$activeCount/$totalCount adapter(s) connected, $($routes.Count) route(s)"
    $test = [ordered]@{ id = 'net_ipconfig'; category = 'Network'; name = 'IP Configuration'; status = $st; summary = $summary; data = @{}; messages = @() }

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'net_ipconfig' -Status $st -Summary $summary `
        -Data @{
            activeCount = $activeCount
            totalCount  = $totalCount
            adapters    = @($adapters)
            routes      = @($routes)
            rows        = @($rows)
            tests       = @($test)
        } `
        -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'net_ipconfig' -Status 'error' -Summary 'IP configuration query failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
