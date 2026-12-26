param(
    [string]$Target = '8.8.8.8',
    [int]$MaxHops = 15
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

try {
    if (-not (Test-SafeHostName -Name $Target)) {
        Write-Result -Id 'net_trace' -Status 'error' -Summary "Invalid target: $Target" -Data @{ badArgs = $true } `
            -Messages @('Use a hostname or IP address.') -Risk 'safe' -NeedsAdmin $false
        exit 0
    }
    $MaxHops = [Math]::Max(1, [Math]::Min(30, $MaxHops))

    $destIp = ''
    $parsedIp = $null
    if ([System.Net.IPAddress]::TryParse($Target, [ref]$parsedIp)) {
        $destIp = $parsedIp.ToString()
    } else {
        try {
            $addrs = [System.Net.Dns]::GetHostAddresses($Target) | Where-Object { $_.AddressFamily -eq 'InterNetwork' }
            if ($addrs) { $destIp = $addrs[0].ToString() }
        } catch {}
    }

    Write-Progress2 -Percent 15 -Text "Tracing route to $Target (max $MaxHops hops)"
    $out = & tracert.exe -d -h $MaxHops -w 800 $Target 2>&1
    $rows = @()
    $responded = 0
    $lastAddr = ''
    $timePat = '(<?\d+\s+ms|\*)'
    foreach ($ln in $out) {
        $s = [string]$ln
        if ($s -match "^\s*(\d+)\s+$timePat\s+$timePat\s+$timePat\s+(.+?)\s*$") {
            $hop = [int]$Matches[1]
            $r1 = $Matches[2] -replace '\s+', ''
            $r2 = $Matches[3] -replace '\s+', ''
            $r3 = $Matches[4] -replace '\s+', ''
            $addr = $Matches[5].Trim()
            $timedOut = ($r1 -eq '*' -and $r2 -eq '*' -and $r3 -eq '*')
            if (-not $timedOut) { $responded++; $lastAddr = $addr }
            $rows += [ordered]@{ hop = $hop; rtt1 = $r1; rtt2 = $r2; rtt3 = $r3; address = $(if ($timedOut) { 'Request timed out' } else { $addr }) }
        }
    }

    $reached = ($destIp -and $lastAddr -eq $destIp)
    $st = if ($rows.Count -eq 0) { 'fail' } elseif ($reached) { 'ok' } elseif ($responded -gt 0) { 'warn' } else { 'fail' }
    $summary = if ($rows.Count -eq 0) {
        "Could not trace route to $Target"
    } elseif ($reached) {
        "Reached $Target ($destIp) in $($rows.Count) hop(s)"
    } else {
        "$Target not reached within $MaxHops hop(s) ($responded responding)"
    }
    $test = [ordered]@{ id = 'net_trace'; category = 'Network'; name = 'Trace Route'; status = $st; summary = $summary; data = @{}; messages = @() }

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'net_trace' -Status $st -Summary $summary `
        -Data @{ target = $Target; destinationIp = $destIp; hops = $rows.Count; reached = [bool]$reached; rows = @($rows); tests = @($test) } `
        -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'net_trace' -Status 'error' -Summary 'Trace route failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
