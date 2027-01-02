param(
    [int]$TopCount = 25
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    $TopCount = [Math]::Max(5, [Math]::Min(100, $TopCount))
    $warnings = @()
    $messages = @()

    Write-Progress2 -Percent 20 -Text 'Collecting physical memory metrics'
    $totalMb = 'Unknown'
    $usedMb = 'Unknown'
    $freeMb = 'Unknown'
    $usedPct = 'Unknown'

    try {
        $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
        if ($os -and $null -ne $os.TotalVisibleMemorySize -and $os.TotalVisibleMemorySize -gt 0) {
            $totKb = [double]$os.TotalVisibleMemorySize
            $freeKb = [double]$os.FreePhysicalMemory
            $usedKb = [Math]::Max(0.0, $totKb - $freeKb)
            $totalMb = [Math]::Round($totKb / 1024.0, 1)
            $freeMb = [Math]::Round($freeKb / 1024.0, 1)
            $usedMb = [Math]::Round($usedKb / 1024.0, 1)
            $usedPct = [Math]::Round(($usedKb / $totKb) * 100.0, 1)
        } else {
            $warnings += 'Physical memory totals were not reported by Win32_OperatingSystem.'
        }
    } catch {
        $warnings += "Failed to query Win32_OperatingSystem: $($_.Exception.Message)"
    }

    Write-Progress2 -Percent 50 -Text 'Collecting commit charge and kernel pool metrics'
    $commitUsedMb = 'Unknown'
    $commitLimitMb = 'Unknown'
    $commitPct = 'Unknown'
    $poolPagedMb = 'Unknown'
    $poolNonpagedMb = 'Unknown'

    $ctrLoaded = $false
    try {
        $ctrPaths = @(
            '\Memory\Committed Bytes',
            '\Memory\Commit Limit',
            '\Memory\Pool Paged Bytes',
            '\Memory\Pool Nonpaged Bytes'
        )
        $samples = (Get-Counter -Counter $ctrPaths -ErrorAction Stop).CounterSamples
        foreach ($s in $samples) {
            $p = [string]$s.Path
            if ($p -match 'committed bytes$') {
                $commitUsedMb = [Math]::Round([double]$s.CookedValue / 1MB, 1)
            } elseif ($p -match 'commit limit$') {
                $commitLimitMb = [Math]::Round([double]$s.CookedValue / 1MB, 1)
            } elseif ($p -match 'pool paged bytes$') {
                $poolPagedMb = [Math]::Round([double]$s.CookedValue / 1MB, 1)
            } elseif ($p -match 'pool nonpaged bytes$') {
                $poolNonpagedMb = [Math]::Round([double]$s.CookedValue / 1MB, 1)
            }
        }
        $ctrLoaded = $true
    } catch {
        $warnings += 'Performance counter query unavailable; falling back to PerfOS CIM.'
    }

    if (-not $ctrLoaded) {
        try {
            $perf = Get-CimInstance -ClassName Win32_PerfFormattedData_PerfOS_Memory -OperationTimeoutSec 4 -ErrorAction Stop
            if ($null -ne $perf) {
                if ($null -ne $perf.CommittedBytes) {
                    $commitUsedMb = [Math]::Round([double]$perf.CommittedBytes / 1MB, 1)
                }
                if ($null -ne $perf.CommitLimit) {
                    $commitLimitMb = [Math]::Round([double]$perf.CommitLimit / 1MB, 1)
                }
                if ($null -ne $perf.PoolPagedBytes) {
                    $poolPagedMb = [Math]::Round([double]$perf.PoolPagedBytes / 1MB, 1)
                }
                if ($null -ne $perf.PoolNonpagedBytes) {
                    $poolNonpagedMb = [Math]::Round([double]$perf.PoolNonpagedBytes / 1MB, 1)
                }
            }
        } catch {
            $warnings += "Kernel pool and commit charge counters are unavailable: $($_.Exception.Message)"
        }
    }

    if (($commitUsedMb -is [double] -or $commitUsedMb -is [int]) -and ($commitLimitMb -is [double] -or $commitLimitMb -is [int]) -and $commitLimitMb -gt 0) {
        $commitPct = [Math]::Round(([double]$commitUsedMb / [double]$commitLimitMb) * 100.0, 1)
    }

    Write-Progress2 -Percent 80 -Text "Listing top $TopCount processes by Working Set"
    $processes = @()
    try {
        $topProcs = @(Get-Process -ErrorAction SilentlyContinue | Sort-Object -Property WorkingSet64 -Descending | Select-Object -First $TopCount)
        foreach ($proc in $topProcs) {
            $wsMb = 0.0
            $privMb = 'Unknown'
            $pagedMb = 'Unknown'
            $handles = 'Unknown'
            $threads = 'Unknown'
            try { $wsMb = [Math]::Round([double]$proc.WorkingSet64 / 1MB, 1) } catch {}
            try { $privMb = [Math]::Round([double]$proc.PrivateMemorySize64 / 1MB, 1) } catch {}
            try { $pagedMb = [Math]::Round([double]$proc.PagedMemorySize64 / 1MB, 1) } catch {}
            try { $handles = [int]$proc.HandleCount } catch {}
            try { $threads = [int]$proc.Threads.Count } catch {}

            $processes += [ordered]@{
                pid          = [int]$proc.Id
                name         = [string]$proc.ProcessName
                workingSetMb = $wsMb
                privateMb    = $privMb
                pagedMb      = $pagedMb
                handles      = $handles
                threads      = $threads
            }
        }
    } catch {
        $warnings += "Failed to enumerate processes: $($_.Exception.Message)"
    }

    $status = 'ok'
    if ($usedPct -is [double] -or $usedPct -is [int]) {
        if ($usedPct -ge 95) {
            $status = 'fail'
        } elseif ($usedPct -ge 85) {
            $status = 'warn'
        }
    }
    if ($status -eq 'ok' -and ($commitPct -is [double] -or $commitPct -is [int]) -and $commitPct -ge 85) {
        $status = 'warn'
    }

    $ramText = if ($usedPct -ne 'Unknown') {
        "${usedPct}% physical used (${usedMb}/${totalMb} MB)"
    } else {
        'Physical RAM usage Unknown'
    }
    $poolText = "Commit: $commitUsedMb/$commitLimitMb MB | Paged Pool: $poolPagedMb MB | Non-Paged Pool: $poolNonpagedMb MB"
    $summary = "$ramText; top $($processes.Count) processes captured"
    $messages += $ramText
    $messages += $poolText

    $data = [ordered]@{
        totalMb        = $totalMb
        usedMb         = $usedMb
        freeMb         = $freeMb
        usedPct        = $usedPct
        commitUsedMb   = $commitUsedMb
        commitLimitMb  = $commitLimitMb
        commitPct      = $commitPct
        poolPagedMb    = $poolPagedMb
        poolNonpagedMb = $poolNonpagedMb
        topCount       = $processes.Count
        processes      = @($processes)
    }

    Write-Result -Id 'diag_ram_analysis' -Status $status -Summary $summary -Data $data -Messages $messages -Warnings $warnings -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'diag_ram_analysis' -Status 'fail' -Summary 'RAM analysis diagnostic failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
