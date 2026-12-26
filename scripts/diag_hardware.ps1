param([string]$Test = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$tests = @()
if (-not $Test -or $Test -eq 'hw_info') {
    try {
        $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
        $bios = Get-CimInstance Win32_BIOS | Select-Object -First 1
        $board = Get-CimInstance Win32_BaseBoard | Select-Object -First 1
        $gpu = Get-CimInstance Win32_VideoController | Select-Object -First 1
        $ramGb = [Math]::Round(((Get-CimInstance Win32_PhysicalMemory | Measure-Object -Property Capacity -Sum).Sum) / 1GB, 1)
        $biosAgeYears = if ($bios.ReleaseDate) { [Math]::Round(((Get-Date) - $bios.ReleaseDate).TotalDays / 365.25, 1) } else { 0 }
        $st = if ($biosAgeYears -gt 5) { 'warn' } else { 'ok' }
        [string[]]$hwMsgs = @()
        if ($st -eq 'warn') { $hwMsgs = @("BIOS is older than 5 years (${biosAgeYears}y)") }
        $tests += [ordered]@{
            id = 'hw_info'; category = 'Hardware'; name = 'Hardware Info'; status = $st
            summary = "$($cpu.Name) | ${ramGb}GB RAM | BIOS age ${biosAgeYears}y"
            data = @{ cpu = [string]$cpu.Name; cores = $cpu.NumberOfCores; ramGb = $ramGb; gpu = [string]$gpu.Name; board = [string]$board.Product; biosDate = [string]$bios.ReleaseDate; biosAgeYears = $biosAgeYears }
            messages = $hwMsgs
        }
    } catch {
        $tests += [ordered]@{ id = 'hw_info'; category = 'Hardware'; name = 'Hardware Info'; status = 'error'; summary = 'Failed'; data = @{}; messages = @($_.Exception.Message) }
    }
}
if (-not $Test -or $Test -eq 'hw_temp') {
    if (-not (Test-IsAdmin)) {
        $tests += [ordered]@{ id = 'hw_temp'; category = 'Hardware'; name = 'CPU Temperature'; status = 'needs_admin'; summary = 'Admin required'; data = @{}; messages = @('Requires administrator') }
    } else {
        try {
            $zones = Get-CimInstance -Namespace 'root/wmi' -ClassName 'MSAcpi_ThermalZoneTemperature' -ErrorAction Stop
            $maxC = [Math]::Round((($zones | Measure-Object -Property CurrentTemperature -Maximum).Maximum / 10.0) - 273.15, 1)
            $st = if ($maxC -ge 95) { 'fail' } elseif ($maxC -ge 85) { 'warn' } else { 'ok' }
            $tests += [ordered]@{ id = 'hw_temp'; category = 'Hardware'; name = 'CPU Temperature'; status = $st; summary = "${maxC} C"; data = @{ maxTempC = $maxC }; messages = @() }
        } catch {
            $tests += [ordered]@{ id = 'hw_temp'; category = 'Hardware'; name = 'CPU Temperature'; status = 'unsupported'; summary = 'Thermal sensor not exposed'; data = @{}; messages = @($_.Exception.Message) }
        }
    }
}
Write-Result -Id 'diag_hardware' -Status 'ok' -Summary "Ran $($tests.Count) hardware tests" -Data @{ tests = $tests } -Messages @()
exit 0
