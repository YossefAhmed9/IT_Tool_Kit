param([string]$Test = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$tests = @()
if (-not $Test -or $Test -eq 'start_items') {
    $runCount = 0
    $folderCount = 0
    foreach ($rk in @(
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run',
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run',
        'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'
    )) {
        if (Test-Path $rk) {
            $props = (Get-ItemProperty $rk -ErrorAction SilentlyContinue).PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' }
            $runCount += @($props).Count
        }
    }
    foreach ($sf in @([Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('CommonStartup'))) {
        if ($sf -and (Test-Path -LiteralPath $sf)) {
            $folderCount += @(Get-ChildItem -LiteralPath $sf -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' }).Count
        }
    }
    $count = $runCount + $folderCount
    $st = if ($count -gt 40) { 'fail' } elseif ($count -gt 20) { 'warn' } else { 'ok' }
    $tests += [ordered]@{ id = 'start_items'; category = 'Startup'; name = 'Startup Items'; status = $st; summary = "$count item(s) ($runCount Run keys, $folderCount Startup folder)"; data = @{ count = $count; runKeys = $runCount; startupFolder = $folderCount }; messages = @() }
}
if (-not $Test -or $Test -eq 'svc_stopped') {
    $svcs = @(Get-CimInstance Win32_Service -Filter "StartMode='Auto' AND State='Stopped'" -ErrorAction SilentlyContinue | Where-Object {
        (-not $_.DelayedAutoStart) -and (-not (Test-Path "HKLM:\SYSTEM\CurrentControlSet\Services\$($_.Name)\TriggerInfo"))
    })
    $st = if ($svcs.Count -ge 8) { 'fail' } elseif ($svcs.Count -ge 3) { 'warn' } else { 'ok' }
    [string[]]$msgs = @($svcs | Select-Object -First 10 | ForEach-Object { "$($_.Name) ($($_.DisplayName))" })
    $tests += [ordered]@{ id = 'svc_stopped'; category = 'Startup'; name = 'Stopped Auto Services'; status = $st; summary = "$($svcs.Count) stopped automatic service(s)"; data = @{ count = $svcs.Count }; messages = @($msgs) }
}
Write-Result -Id 'diag_startup' -Status 'ok' -Summary "Ran $($tests.Count) startup tests" -Data @{ tests = $tests } -Messages @()
exit 0
