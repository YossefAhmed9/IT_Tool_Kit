$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

try {
    $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction SilentlyContinue
    $perf = Get-CimInstance -ClassName Win32_PerfFormattedData_PerfOS_Memory -ErrorAction SilentlyContinue
    $topProcs = @(Get-Process -ErrorAction SilentlyContinue | Sort-Object WorkingSet64 -Descending | Select-Object -First 15 | ForEach-Object {
        [ordered]@{
            name        = [string]$_.ProcessName
            pid         = [int]$_.Id
            workingMb   = [Math]::Round($_.WorkingSet64 / 1MB, 1)
            privateMb   = [Math]::Round($_.PrivateMemorySize64 / 1MB, 1)
        }
    })

    $totalMb = if ($os) { [Math]::Round($os.TotalVisibleMemorySize / 1KB, 0) } else { 0 }
    $freeMb = if ($os) { [Math]::Round($os.FreePhysicalMemory / 1KB, 0) } else { 0 }
    $usedMb = [Math]::Max(0, $totalMb - $freeMb)
    $committedMb = if ($perf) { [Math]::Round($perf.CommittedBytes / 1MB, 0) } else { 0 }
    $cacheMb = if ($perf) { [Math]::Round($perf.CacheBytes / 1MB, 0) } else { 0 }
    $poolPagedMb = if ($perf) { [Math]::Round($perf.PoolPagedBytes / 1MB, 0) } else { 0 }
    $poolNonPagedMb = if ($perf) { [Math]::Round($perf.PoolNonpagedBytes / 1MB, 0) } else { 0 }

    Write-Result -Id 'adv_rammap' -Status 'ok' -Summary "Memory: $usedMb / $totalMb MB used, Committed $committedMb MB, Cache $cacheMb MB" `
        -Data @{
            totalMb        = $totalMb
            usedMb         = $usedMb
            freeMb         = $freeMb
            committedMb    = $committedMb
            cacheMb        = $cacheMb
            poolPagedMb    = $poolPagedMb
            poolNonPagedMb = $poolNonPagedMb
            topProcesses   = @($topProcs)
        } -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'adv_rammap' -Status 'error' -Summary 'Memory breakdown failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
