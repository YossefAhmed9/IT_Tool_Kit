param([string]$Test = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$tests = @()
if (-not $Test -or $Test -eq 'evt_errors') {
    $since = (Get-Date).AddDays(-7)
    $sysErr = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Level = @(1, 2); StartTime = $since } -ErrorAction SilentlyContinue).Count
    $appErr = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Level = @(1, 2); StartTime = $since } -ErrorAction SilentlyContinue).Count
    $tot = $sysErr + $appErr
    $st = if ($tot -ge 200) { 'fail' } elseif ($tot -ge 50) { 'warn' } else { 'ok' }
    $tests += [ordered]@{ id = 'evt_errors'; category = 'Events'; name = 'System/App Errors (7d)'; status = $st; summary = "$tot errors ($sysErr System, $appErr App)"; data = @{ total = $tot; system = $sysErr; application = $appErr }; messages = @() }
}
if (-not $Test -or $Test -eq 'evt_bsod') {
    $since = (Get-Date).AddDays(-30)
    $kp = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = 41; StartTime = $since } -ErrorAction SilentlyContinue).Count
    $wer = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WER-SystemErrorReporting'; Id = 1001; StartTime = $since } -ErrorAction SilentlyContinue).Count
    $tot = $kp + $wer
    $st = if ($tot -ge 3) { 'fail' } elseif ($tot -ge 1) { 'warn' } else { 'ok' }
    $tests += [ordered]@{ id = 'evt_bsod'; category = 'Events'; name = 'BSOD / Unexpected Shutdown (30d)'; status = $st; summary = "$tot event(s) (KP41: $kp, WER1001: $wer)"; data = @{ total = $tot; kernelPower41 = $kp; bugcheck1001 = $wer }; messages = @() }
}
if (-not $Test -or $Test -eq 'evt_disk') {
    $since = (Get-Date).AddDays(-30)
    $d1 = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'disk'; Id = @(7, 11, 51); StartTime = $since } -ErrorAction SilentlyContinue).Count
    $d2 = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Ntfs'; Id = 55; StartTime = $since } -ErrorAction SilentlyContinue).Count
    $tot = $d1 + $d2
    $st = if ($tot -ge 5) { 'fail' } elseif ($tot -ge 1) { 'warn' } else { 'ok' }
    $tests += [ordered]@{ id = 'evt_disk'; category = 'Events'; name = 'Disk / NTFS Errors (30d)'; status = $st; summary = "$tot error(s)"; data = @{ total = $tot; disk = $d1; ntfs = $d2 }; messages = @() }
}
Write-Result -Id 'diag_events' -Status 'ok' -Summary "Ran $($tests.Count) event tests" -Data @{ tests = $tests } -Messages @()
exit 0
