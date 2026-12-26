$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    $cpu = 0
    try {
        $cpu = [Math]::Round((Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average, 0)
    } catch {}

    $os = Get-CimInstance Win32_OperatingSystem
    $totalRamGb = [Math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
    $freeRamGb = [Math]::Round($os.FreePhysicalMemory / 1MB, 1)
    $usedRamGb = [Math]::Round($totalRamGb - $freeRamGb, 1)
    $ramPct = if ($totalRamGb -gt 0) { [Math]::Round(($usedRamGb / $totalRamGb) * 100, 0) } else { 0 }

    $drives = @()
    $cUsedPct = 0
    $cFreePct = 0
    foreach ($d in (Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3")) {
        $sizeGb = [Math]::Round($d.Size / 1GB, 1)
        $freeGb = [Math]::Round($d.FreeSpace / 1GB, 1)
        $freePct = if ($d.Size -gt 0) { [Math]::Round(($d.FreeSpace / $d.Size) * 100, 1) } else { 0 }
        $usedPct = [Math]::Round(100 - $freePct, 1)
        $drives += [ordered]@{ device = $d.DeviceID; sizeGb = $sizeGb; freeGb = $freeGb; freePct = $freePct; usedPct = $usedPct }
        if ($d.DeviceID -eq 'C:') { $cUsedPct = $usedPct; $cFreePct = $freePct }
    }

    $gpuName = 'Unknown GPU'
    $gpuVramGb = 0
    try {
        $gpus = Get-CimInstance Win32_VideoController | Sort-Object -Property AdapterRAM -Descending
        $g = $gpus | Select-Object -First 1
        if ($g) {
            $gpuName = [string]$g.Name
            $gpuVramGb = [Math]::Round(([double]$g.AdapterRAM) / 1GB, 1)
        }
    } catch {}

    $batteryPct = $null
    try {
        $bat = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($bat) { $batteryPct = [int]$bat.EstimatedChargeRemaining }
    } catch {}

    $data = [ordered]@{
        cpuPct     = $cpu
        ramPct     = $ramPct
        ramUsedGb  = $usedRamGb
        ramTotalGb = $totalRamGb
        diskCUsedPct = $cUsedPct
        diskCFreePct = $cFreePct
        drives     = $drives
        gpuName    = $gpuName
        gpuVramGb  = $gpuVramGb
        batteryPct = $batteryPct
    }
    Write-Result -Id 'sys_metrics' -Status 'ok' -Summary "CPU $cpu% | RAM $ramPct% | C: $cUsedPct%" -Data $data -Messages @()
} catch {
    Write-Result -Id 'sys_metrics' -Status 'error' -Summary 'Metrics query failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
