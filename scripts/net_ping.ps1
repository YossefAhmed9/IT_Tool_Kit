param(
    [string]$Target = '',
    [int]$Count = 4,
    [int]$TimeoutMs = 2000
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

try {
    if ([string]::IsNullOrWhiteSpace($Target)) {
        $route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
            Sort-Object { [int]$_.RouteMetric + [int]$_.InterfaceMetric } | Select-Object -First 1
        $Target = if ($route) { [string]$route.NextHop } else { '8.8.8.8' }
    }
    if (-not (Test-SafeHostName -Name $Target)) {
        Write-Result -Id 'net_ping' -Status 'error' -Summary "Invalid target: $Target" -Data @{ badArgs = $true } `
            -Messages @('Use a hostname or IP address.') -Risk 'safe' -NeedsAdmin $false
        exit 0
    }
    $Count = [Math]::Max(1, [Math]::Min(20, $Count))
    $TimeoutMs = [Math]::Max(200, [Math]::Min(10000, $TimeoutMs))

    $rows = @()
    $times = @()
    $pingObj = $null
    try {
        $pingObj = New-Object System.Net.NetworkInformation.Ping
    } catch {
        $pingObj = $null
    }

    try {
        for ($i = 1; $i -le $Count; $i++) {
            Write-Progress2 -Percent ([int](($i / $Count) * 90)) -Text "Ping $i/$Count to $Target"
            $replied = $false
            $ms = $null
            $addr = $Target
            $replyStatus = 'Timeout'

            if ($null -ne $pingObj) {
                try {
                    $reply = $pingObj.Send($Target, $TimeoutMs)
                    if ($null -ne $reply -and $reply.Status -eq [System.Net.NetworkInformation.IPStatus]::Success) {
                        $replied = $true
                        $ms = [int]$reply.RoundtripTime
                        if ($null -ne $reply.Address) { $addr = $reply.Address.ToString() }
                        $replyStatus = 'Reply'
                    } elseif ($null -ne $reply) {
                        $replyStatus = [string]$reply.Status
                    }
                } catch {
                    $r = Test-Connection -ComputerName $Target -Count 1 -ErrorAction SilentlyContinue
                    if ($r) {
                        $replied = $true
                        $ms = [int]$r.ResponseTime
                        $addr = if ($r.IPV4Address) { [string]$r.IPV4Address } else { [string]$r.Address }
                        $replyStatus = 'Reply'
                    }
                }
            } else {
                $r = Test-Connection -ComputerName $Target -Count 1 -ErrorAction SilentlyContinue
                if ($r) {
                    $replied = $true
                    $ms = [int]$r.ResponseTime
                    $addr = if ($r.IPV4Address) { [string]$r.IPV4Address } else { [string]$r.Address }
                    $replyStatus = 'Reply'
                }
            }

            if ($replied) {
                $times += $ms
                $rows += [ordered]@{ seq = $i; address = $addr; timeMs = $ms; status = $replyStatus }
            } else {
                $rows += [ordered]@{ seq = $i; address = $Target; timeMs = $null; status = $replyStatus }
            }
        }
    } finally {
        if ($null -ne $pingObj) {
            try { $pingObj.Dispose() } catch {}
        }
    }

    $recv = $times.Count
    $loss = [Math]::Round((($Count - $recv) / $Count) * 100, 0)
    $avg = $null; $min = $null; $max = $null
    if ($recv -gt 0) {
        $m = $times | Measure-Object -Average -Minimum -Maximum
        $avg = [Math]::Round($m.Average, 1); $min = [int]$m.Minimum; $max = [int]$m.Maximum
    }
    $st = if ($loss -ge 100) { 'fail' } elseif ($loss -ge 25) { 'warn' } else { 'ok' }
    $avgText = if ($null -ne $avg) { ", avg ${avg} ms" } else { '' }
    $summary = "${Target}: $recv/$Count replies, $loss% loss$avgText"
    $test = [ordered]@{ id = 'net_ping'; category = 'Network'; name = 'Ping'; status = $st; summary = $summary; data = @{}; messages = @() }

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'net_ping' -Status $st -Summary $summary `
        -Data @{ target = $Target; sent = $Count; received = $recv; timeoutMs = $TimeoutMs; lossPct = $loss; avgMs = $avg; minMs = $min; maxMs = $max; rows = @($rows); tests = @($test) } `
        -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'net_ping' -Status 'error' -Summary 'Ping failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
