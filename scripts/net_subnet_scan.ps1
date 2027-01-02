param(
    [string]$SubnetCidr = '',
    [switch]$Authorized,
    [int]$TimeoutMs = 400,
    [int]$MaxConcurrency = 16,
    [int]$MaxSeconds = 20
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

function ConvertFrom-Int64ToIpv4 {
    param([int64]$Value)
    $a = [int](($Value -shr 24) -band 255)
    $b = [int](($Value -shr 16) -band 255)
    $c = [int](($Value -shr 8) -band 255)
    $d = [int]($Value -band 255)
    return "$a.$b.$c.$d"
}

function Resolve-ReverseHostFast {
    param(
        [string]$IpAddress,
        [int]$LookupTimeoutMs = 500
    )
    try {
        $task = [System.Net.Dns]::GetHostEntryAsync($IpAddress)
        if ($task.Wait($LookupTimeoutMs) -and -not $task.IsFaulted -and -not $task.IsCanceled -and $null -ne $task.Result) {
            $hn = [string]$task.Result.HostName
            if (-not [string]::IsNullOrWhiteSpace($hn)) { return $hn }
        }
    } catch {}
    return 'Unknown'
}

try {
    if (-not $Authorized) {
        Write-Result -Id 'net_subnet_scan' -Status 'fail' -Summary 'Subnet discovery blocked: explicit authorization required' `
            -Data @{ blocked = $true; badArgs = $true; rows = @() } -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $cidr = ([string]$SubnetCidr).Trim()
    if ($cidr -notmatch '^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})/(\d{1,2})$') {
        Write-Result -Id 'net_subnet_scan' -Status 'fail' -Summary "Subnet discovery blocked: invalid CIDR '$cidr' (expected IPv4 /24 to /32)" `
            -Data @{ blocked = $true; badArgs = $true; rows = @() } -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $o0 = [int]$Matches[1]
    $o1 = [int]$Matches[2]
    $o2 = [int]$Matches[3]
    $o3 = [int]$Matches[4]
    $prefix = [int]$Matches[5]

    if ($o0 -lt 0 -or $o0 -gt 255 -or $o1 -lt 0 -or $o1 -gt 255 -or $o2 -lt 0 -or $o2 -gt 255 -or $o3 -lt 0 -or $o3 -gt 255) {
        Write-Result -Id 'net_subnet_scan' -Status 'fail' -Summary "Subnet discovery blocked: invalid IPv4 octet in '$cidr'" `
            -Data @{ blocked = $true; badArgs = $true; rows = @() } -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ($prefix -lt 24 -or $prefix -gt 32) {
        Write-Result -Id 'net_subnet_scan' -Status 'fail' -Summary "Subnet discovery blocked: prefix /$prefix is outside allowed /24 to /32 scope" `
            -Data @{ blocked = $true; badArgs = $true; rows = @() } -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $TimeoutMs = [Math]::Max(150, [Math]::Min(3000, $TimeoutMs))
    $MaxConcurrency = [Math]::Max(1, [Math]::Min(32, $MaxConcurrency))
    $MaxSeconds = [Math]::Max(5, [Math]::Min(60, $MaxSeconds))

    $ipInt = ([int64]$o0 * 16777216) + ([int64]$o1 * 65536) + ([int64]$o2 * 256) + [int64]$o3
    $blockSize = [int64][Math]::Pow(2, 32 - $prefix)
    $netInt = [int64]([Math]::Floor($ipInt / $blockSize) * $blockSize)

    $targets = @()
    if ($prefix -eq 32) {
        $targets = @("$o0.$o1.$o2.$o3")
    } elseif ($prefix -eq 31) {
        $targets = @((ConvertFrom-Int64ToIpv4 -Value $netInt), (ConvertFrom-Int64ToIpv4 -Value ($netInt + 1)))
    } else {
        $startInt = $netInt + 1
        $endInt = $netInt + $blockSize - 2
        for ($cur = $startInt; $cur -le $endInt -and $targets.Count -lt 254; $cur++) {
            $targets += (ConvertFrom-Int64ToIpv4 -Value $cur)
        }
    }

    $totalTargets = $targets.Count
    $scannedCount = 0
    $aliveList = @()
    $timedOut = $false
    $sw = [System.Diagnostics.Stopwatch]::StartNew()

    Write-Progress2 -Percent 5 -Text "Starting authorized scan of $cidr ($totalTargets target(s))"

    for ($idx = 0; $idx -lt $totalTargets; $idx += $MaxConcurrency) {
        if ($sw.Elapsed.TotalSeconds -ge $MaxSeconds) {
            $timedOut = $true
            break
        }

        $endIdx = [Math]::Min($totalTargets - 1, $idx + $MaxConcurrency - 1)
        $batchIps = @($targets[$idx..$endIdx])
        $batchItems = @()
        $tasks = @()

        try {
            foreach ($ip in $batchIps) {
                $pingObj = $null
                try {
                    $pingObj = New-Object System.Net.NetworkInformation.Ping
                    $task = $pingObj.SendPingAsync($ip, $TimeoutMs)
                    $batchItems += @{ ip = $ip; ping = $pingObj; task = $task }
                    $tasks += $task
                } catch {
                    if ($null -ne $pingObj) {
                        try { $pingObj.Dispose() } catch {}
                    }
                    $scannedCount++
                }
            }

            if ($tasks.Count -gt 0) {
                $remainingMs = [int][Math]::Max(200, (($MaxSeconds - $sw.Elapsed.TotalSeconds) * 1000))
                $waitMs = [Math]::Min($remainingMs, $TimeoutMs + 1500)
                try {
                    $null = [System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]$tasks, $waitMs)
                } catch {}
            }

            foreach ($item in $batchItems) {
                $scannedCount++
                $t = $item.task
                if ($t.IsCompleted -and -not $t.IsFaulted -and -not $t.IsCanceled -and $null -ne $t.Result) {
                    if ($t.Result.Status -eq [System.Net.NetworkInformation.IPStatus]::Success) {
                        $aliveList += [ordered]@{
                            ip    = $item.ip
                            alive = $true
                            rttMs = [int]$t.Result.RoundtripTime
                        }
                    }
                } elseif (-not $t.IsCompleted) {
                    $timedOut = $true
                    try { $item.ping.SendAsyncCancel() } catch {}
                }
            }
        } finally {
            foreach ($item in $batchItems) {
                if ($null -ne $item.ping) {
                    try { $item.ping.Dispose() } catch {}
                }
            }
        }

        $pct = [int][Math]::Min(88, [Math]::Round(($scannedCount / [Math]::Max(1, $totalTargets)) * 88))
        Write-Progress2 -Percent $pct -Text "Scanned $scannedCount/$totalTargets host(s) ($($aliveList.Count) alive)"
    }

    Write-Progress2 -Percent 92 -Text 'Resolving ARP and reverse DNS for live hosts'
    $arpMap = @{}
    if (Get-Command -Name 'Get-NetNeighbor' -ErrorAction SilentlyContinue) {
        try {
            foreach ($n in @(Get-NetNeighbor -AddressFamily IPv4 -ErrorAction SilentlyContinue)) {
                $nIp = [string]$n.IPAddress
                $nMac = [string]$n.LinkLayerAddress
                if (-not [string]::IsNullOrWhiteSpace($nIp) -and -not [string]::IsNullOrWhiteSpace($nMac) -and $nMac -ne '00-00-00-00-00-00') {
                    $arpMap[$nIp] = $nMac
                }
            }
        } catch {}
    }

    $rows = @()
    foreach ($entry in $aliveList) {
        $mac = if ($arpMap.ContainsKey($entry.ip)) { $arpMap[$entry.ip] } else { 'Unknown' }
        $hostname = 'Unknown'
        if ($sw.Elapsed.TotalSeconds -lt $MaxSeconds) {
            $remMs = [int][Math]::Max(150, [Math]::Min(500, ($MaxSeconds - $sw.Elapsed.TotalSeconds) * 1000))
            $hostname = Resolve-ReverseHostFast -IpAddress $entry.ip -LookupTimeoutMs $remMs
        }
        $rows += [ordered]@{
            ip         = $entry.ip
            alive      = $true
            rttMs      = $entry.rttMs
            hostname   = $hostname
            macAddress = $mac
        }
    }

    $sw.Stop()
    $elapsedMs = [int]$sw.Elapsed.TotalMilliseconds
    $st = if ($timedOut) { 'warn' } else { 'ok' }
    $partNote = if ($timedOut) { ' (partial timeout)' } else { '' }
    $summary = "Scanned $scannedCount/$totalTargets host(s) in $cidr${partNote}: $($rows.Count) alive (${elapsedMs} ms)"
    $test = [ordered]@{ id = 'net_subnet_scan'; category = 'Network'; name = 'Subnet Scan'; status = $st; summary = $summary; data = @{}; messages = @() }

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'net_subnet_scan' -Status $st -Summary $summary `
        -Data @{
            subnetCidr   = $cidr
            authorized   = $true
            scannedCount = $scannedCount
            aliveCount   = $rows.Count
            totalTargets = $totalTargets
            partial      = [bool]$timedOut
            elapsedMs    = $elapsedMs
            rows         = @($rows)
            tests        = @($test)
        } `
        -Messages @() -Risk 'caution' -NeedsAdmin $false
} catch {
    Write-Result -Id 'net_subnet_scan' -Status 'error' -Summary 'Subnet scan failed' -Data @{ blocked = $false; rows = @() } -Messages @($_.Exception.Message) -Risk 'caution' -NeedsAdmin $false
}
exit 0
