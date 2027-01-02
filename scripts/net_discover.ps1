param(
    [string]$SubnetCidr = '',
    [string]$Authorized = 'false',
    [int]$TimeoutMs = 400,
    [int]$Concurrency = 16
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

function Test-PrivateIpv4Cidr {
    param([string]$Cidr)
    if ([string]::IsNullOrWhiteSpace($Cidr)) { return $null }
    if ($Cidr.Trim() -notmatch '^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})/(\d{1,2})$') { return $null }
    $o1 = [int]$Matches[1]; $o2 = [int]$Matches[2]; $o3 = [int]$Matches[3]; $o4 = [int]$Matches[4]
    $prefix = [int]$Matches[5]
    if ($o1 -gt 255 -or $o2 -gt 255 -or $o3 -gt 255 -or $o4 -gt 255) { return $null }
    if ($prefix -lt 24 -or $prefix -gt 30) { return $null }

    $isRfc1918 = ($o1 -eq 10) -or ($o1 -eq 172 -and $o2 -ge 16 -and $o2 -le 31) -or ($o1 -eq 192 -and $o2 -eq 168)
    $isLinkLocal = ($o1 -eq 169 -and $o2 -eq 254)
    if (-not ($isRfc1918 -or $isLinkLocal)) { return $null }

    [uint64]$ipInt = ([uint64]$o1 -shl 24) -bor ([uint64]$o2 -shl 16) -bor ([uint64]$o3 -shl 8) -bor [uint64]$o4
    [uint64]$mask = [uint64]([Math]::Pow(2, 32) - [Math]::Pow(2, (32 - $prefix)))
    [uint64]$netInt = $ipInt -band $mask
    [uint64]$invMask = ([uint64]0xFFFFFFFF) - $mask
    [uint64]$bcastInt = $netInt -bor $invMask
    return [ordered]@{
        netInt   = $netInt
        bcastInt = $bcastInt
        prefix   = $prefix
        cidr     = "$o1.$o2.$o3.$o4/$prefix"
    }
}

function Convert-UInt32ToIpv4 {
    param([uint64]$Val)
    return "$(($Val -shr 24) -band 0xFF).$(($Val -shr 16) -band 0xFF).$(($Val -shr 8) -band 0xFF).$($Val -band 0xFF)"
}

try {
    $authNorm = if ($Authorized) { $Authorized.Trim().ToLowerInvariant() } else { '' }
    $isAuthorized = @('true', '1', 'yes') -contains $authNorm
    if (-not $isAuthorized) {
        Write-Result -Id 'net_discover' -Status 'error' -Summary 'Authorization required for subnet discovery' -Data @{ badArgs = $true } `
            -Messages @('Pass -Authorized true only for subnets you are authorized to scan.') -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    $parsed = Test-PrivateIpv4Cidr -Cidr $SubnetCidr
    if ($null -eq $parsed) {
        Write-Result -Id 'net_discover' -Status 'error' -Summary "Invalid or disallowed subnet CIDR: $SubnetCidr" -Data @{ badArgs = $true } `
            -Messages @('Subnet must be private RFC1918 (10.x, 172.16-31.x, 192.168.x) or link-local (169.254.x) with prefix /24 to /30.') -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    $TimeoutMs = [Math]::Max(100, [Math]::Min(2000, $TimeoutMs))
    $Concurrency = [Math]::Max(1, [Math]::Min(32, $Concurrency))

    $hosts = @()
    for ([uint64]$cur = ($parsed.netInt + 1); $cur -lt $parsed.bcastInt; $cur++) {
        $hosts += (Convert-UInt32ToIpv4 -Val $cur)
    }

    $total = $hosts.Count
    $aliveRows = @()

    for ($idx = 0; $idx -lt $total; $idx += $Concurrency) {
        $end = [Math]::Min($total - 1, $idx + $Concurrency - 1)
        $pct = [int](($idx / [Math]::Max(1, $total)) * 90)
        Write-Progress2 -Percent $pct -Text "Scanning $($parsed.cidr) ($idx/$total)"

        $batch = @()
        for ($j = $idx; $j -le $end; $j++) {
            $ip = $hosts[$j]
            $p = New-Object System.Net.NetworkInformation.Ping
            try {
                $task = $p.SendPingAsync($ip, $TimeoutMs)
                $batch += [ordered]@{ ip = $ip; ping = $p; task = $task }
            } catch {
                try { $p.Dispose() } catch {}
            }
        }

        foreach ($item in $batch) {
            try {
                $completed = $item.task.Wait($TimeoutMs + 500)
                if ($completed -and $null -ne $item.task.Result -and $item.task.Result.Status -eq [System.Net.NetworkInformation.IPStatus]::Success) {
                    $aliveRows += [ordered]@{
                        ip        = $item.ip
                        rttMs     = [int]$item.task.Result.RoundtripTime
                        mac       = 'Unknown'
                        status    = 'Alive'
                    }
                }
            } catch {} finally {
                try { $item.ping.Dispose() } catch {}
            }
        }
    }

    # Enrich MAC addresses from neighbor cache (never fails the scan if unavailable)
    $macMap = @{}
    try {
        $neighbors = @(Get-NetNeighbor -AddressFamily IPv4 -ErrorAction SilentlyContinue)
        foreach ($n in $neighbors) {
            if ($n.IPAddress -and $n.LinkLayerAddress) {
                $macMap[[string]$n.IPAddress] = [string]$n.LinkLayerAddress
            }
        }
    } catch {}

    foreach ($row in $aliveRows) {
        if ($macMap.ContainsKey($row.ip) -and $macMap[$row.ip] -ne '00-00-00-00-00-00') {
            $row.mac = $macMap[$row.ip]
        }
    }

    $summary = "Scanned $total host(s) in $($parsed.cidr): $($aliveRows.Count) responding"
    $test = [ordered]@{ id = 'net_discover'; category = 'Network'; name = 'Subnet Discovery'; status = 'ok'; summary = $summary; data = @{}; messages = @() }

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'net_discover' -Status 'ok' -Summary $summary `
        -Data @{
            subnet       = $parsed.cidr
            scannedCount = $total
            aliveCount   = $aliveRows.Count
            timeoutMs    = $TimeoutMs
            concurrency  = $Concurrency
            rows         = @($aliveRows)
            tests        = @($test)
        } `
        -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'net_discover' -Status 'error' -Summary 'Subnet discovery failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
