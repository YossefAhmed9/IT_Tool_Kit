param([string]$Test = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$tests = @()
if (-not $Test -or $Test -eq 'st_space') {
    $drives = Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3"
    $worst = 'ok'; $parts = @(); $msgs = @()
    foreach ($d in $drives) {
        $freePct = if ($d.Size -gt 0) { [Math]::Round(($d.FreeSpace / $d.Size) * 100, 1) } else { 0 }
        $parts += "$($d.DeviceID) $freePct% free"
        if ($freePct -lt 5) { $worst = 'fail'; $msgs += "$($d.DeviceID) below 5% free" }
        elseif ($freePct -lt 15 -and $worst -ne 'fail') { $worst = 'warn'; $msgs += "$($d.DeviceID) below 15% free" }
    }
    $tests += [ordered]@{ id = 'st_space'; category = 'Storage'; name = 'Disk Free Space'; status = $worst; summary = ($parts -join ', '); data = @{ summary = ($parts -join ', ') }; messages = $msgs }
}
if (-not $Test -or $Test -eq 'st_smart') {
    if (-not (Test-IsAdmin)) {
        $tests += [ordered]@{ id = 'st_smart'; category = 'Storage'; name = 'Disk SMART Health'; status = 'needs_admin'; summary = 'Admin required'; data = @{}; messages = @('Requires administrator') }
    } else {
        try {
            $disks = Get-PhysicalDisk
            $worst = 'ok'; $msgs = @()
            foreach ($dk in $disks) {
                $msgs += "$($dk.FriendlyName): $($dk.HealthStatus)"
                if ($dk.HealthStatus -eq 'Unhealthy') { $worst = 'fail' }
                elseif ($dk.HealthStatus -eq 'Warning' -and $worst -ne 'fail') { $worst = 'warn' }
            }
            $tests += [ordered]@{ id = 'st_smart'; category = 'Storage'; name = 'Disk SMART Health'; status = $worst; summary = "$($disks.Count) physical disk(s) checked"; data = @{ count = $disks.Count }; messages = $msgs }
        } catch {
            $tests += [ordered]@{ id = 'st_smart'; category = 'Storage'; name = 'Disk SMART Health'; status = 'unsupported'; summary = 'Get-PhysicalDisk unavailable'; data = @{}; messages = @($_.Exception.Message) }
        }
    }
}
if ($Test -eq 'st_speed') {
    # Runs only when user explicitly clicks it
    $tmp = Join-Path $env:TEMP "ittoolkit_bench_$([Guid]::NewGuid().ToString('N')).bin"
    try {
        $bytes = New-Object byte[] (256 * 1MB)
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        [System.IO.File]::WriteAllBytes($tmp, $bytes)
        $sw.Stop()
        $wMbps = [Math]::Round(256.0 / [Math]::Max(0.01, $sw.Elapsed.TotalSeconds), 1)
        $sw.Restart()
        $null = [System.IO.File]::ReadAllBytes($tmp)
        $sw.Stop()
        $rMbps = [Math]::Round(256.0 / [Math]::Max(0.01, $sw.Elapsed.TotalSeconds), 1)
        $minSpd = [Math]::Min($wMbps, $rMbps)
        $st = if ($minSpd -lt 20) { 'fail' } elseif ($minSpd -lt 50) { 'warn' } else { 'ok' }
        $tests += [ordered]@{ id = 'st_speed'; category = 'Storage'; name = 'Disk Speed (256MB)'; status = $st; summary = "Write ${wMbps} MB/s | Read ${rMbps} MB/s"; data = @{ writeMBs = $wMbps; readMBs = $rMbps }; messages = @() }
    } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    }
}
Write-Result -Id 'diag_storage' -Status 'ok' -Summary "Ran $($tests.Count) storage tests" -Data @{ tests = $tests } -Messages @()
exit 0
