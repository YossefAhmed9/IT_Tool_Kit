param([string]$Test = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$tests = @()
if (-not $Test -or $Test -eq 'win_activation') {
    $lic = Get-CimInstance SoftwareLicensingProduct -Filter "PartialProductKey IS NOT NULL" -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'Windows*' } | Select-Object -First 1
    $licensed = ($lic -and $lic.LicenseStatus -eq 1)
    $tests += [ordered]@{ id = 'win_activation'; category = 'Windows'; name = 'Windows Activation'; status = $(if ($licensed) { 'ok' } else { 'warn' }); summary = $(if ($licensed) { 'Licensed' } else { 'Not licensed' }); data = @{ licensed = $licensed }; messages = @() }
}
if (-not $Test -or $Test -eq 'win_updates') {
    $hf = Get-HotFix -ErrorAction SilentlyContinue | Where-Object { $_.InstalledOn } | Sort-Object -Property InstalledOn -Descending | Select-Object -First 1
    $days = if ($hf) { [Math]::Round(((Get-Date) - $hf.InstalledOn).TotalDays, 0) } else { 999 }
    $st = if ($days -gt 180) { 'fail' } elseif ($days -gt 60) { 'warn' } else { 'ok' }
    $tests += [ordered]@{ id = 'win_updates'; category = 'Windows'; name = 'Windows Updates Age'; status = $st; summary = "Last hotfix ${days} days ago"; data = @{ daysSinceUpdate = $days; hotfixId = if ($hf) { $hf.HotFixID } else { '' } }; messages = @() }
}
if (-not $Test -or $Test -eq 'win_reboot') {
    $flags = @()
    if (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') { $flags += 'CBS RebootPending' }
    if (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired') { $flags += 'WU RebootRequired' }
    $pfr = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name PendingFileRenameOperations -ErrorAction SilentlyContinue).PendingFileRenameOperations
    if ($pfr) { $flags += 'PendingFileRenameOperations' }
    $tests += [ordered]@{ id = 'win_reboot'; category = 'Windows'; name = 'Pending Reboot'; status = $(if ($flags.Count -gt 0) { 'warn' } else { 'ok' }); summary = $(if ($flags.Count -gt 0) { 'Reboot pending' } else { 'No reboot pending' }); data = @{ pending = ($flags.Count -gt 0) }; messages = $flags }
}
if (-not $Test -or $Test -eq 'win_uptime') {
    $os = Get-CimInstance Win32_OperatingSystem
    $days = [Math]::Round(((Get-Date) - $os.LastBootUpTime).TotalDays, 1)
    $st = if ($days -gt 90) { 'fail' } elseif ($days -gt 30) { 'warn' } else { 'ok' }
    $tests += [ordered]@{ id = 'win_uptime'; category = 'Windows'; name = 'System Uptime'; status = $st; summary = "${days} days"; data = @{ uptimeDays = $days }; messages = @() }
}
Write-Result -Id 'diag_windows' -Status 'ok' -Summary "Ran $($tests.Count) Windows tests" -Data @{ tests = $tests } -Messages @()
exit 0
