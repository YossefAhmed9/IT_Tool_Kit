param([string]$Test = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$tests = @()
if (-not $Test -or $Test -eq 'mem_usage') {
    $os = Get-CimInstance Win32_OperatingSystem
    $total = [Math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
    $used = [Math]::Round(($os.TotalVisibleMemorySize - $os.FreePhysicalMemory) / 1MB, 1)
    $pct = if ($total -gt 0) { [Math]::Round(($used / $total) * 100, 1) } else { 0 }
    $st = if ($pct -gt 95) { 'fail' } elseif ($pct -gt 85) { 'warn' } else { 'ok' }
    $tests += [ordered]@{ id = 'mem_usage'; category = 'Memory'; name = 'RAM Usage'; status = $st; summary = "${pct}% used (${used}/${total} GB)"; data = @{ usedPct = $pct; usedGb = $used; totalGb = $total }; messages = @() }
}
if (-not $Test -or $Test -eq 'mem_top') {
    $top = Get-Process | Sort-Object -Property WorkingSet64 -Descending | Select-Object -First 5
    $msgs = @($top | ForEach-Object { "$($_.ProcessName): $([Math]::Round($_.WorkingSet64 / 1MB, 1)) MB" })
    $sumTop = if ($msgs.Count -gt 0) { $msgs[0] } else { 'None' }
    $tests += [ordered]@{ id = 'mem_top'; category = 'Memory'; name = 'Top 5 Memory Processes'; status = 'ok'; summary = $sumTop; data = @{ topCount = $msgs.Count }; messages = $msgs }
}
Write-Result -Id 'diag_memory' -Status 'ok' -Summary "Ran $($tests.Count) memory tests" -Data @{ tests = $tests } -Messages @()
exit 0
