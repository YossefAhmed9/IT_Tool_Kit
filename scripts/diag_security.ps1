param([string]$Test = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$tests = @()
if (-not $Test -or $Test -eq 'sec_defender') {
    try {
        $mp = Get-MpComputerStatus -ErrorAction Stop
        $sigAge = [int]$mp.AntivirusSignatureAge
        $st = 'ok'
        if (-not $mp.AntivirusEnabled -or $sigAge -gt 30) { $st = 'fail' }
        elseif (-not $mp.RealTimeProtectionEnabled -or $sigAge -gt 7) { $st = 'warn' }
        $tests += [ordered]@{ id = 'sec_defender'; category = 'Security'; name = 'Windows Defender'; status = $st; summary = "AV=$($mp.AntivirusEnabled), RTP=$($mp.RealTimeProtectionEnabled), SigAge=${sigAge}d"; data = @{ av = $mp.AntivirusEnabled; rtp = $mp.RealTimeProtectionEnabled; sigAgeDays = $sigAge }; messages = @() }
    } catch {
        $tests += [ordered]@{ id = 'sec_defender'; category = 'Security'; name = 'Windows Defender'; status = 'unsupported'; summary = 'Defender status unavailable'; data = @{}; messages = @($_.Exception.Message) }
    }
}
if (-not $Test -or $Test -eq 'sec_firewall') {
    $profs = @(Get-NetFirewallProfile -ErrorAction SilentlyContinue)
    $off = @($profs | Where-Object { -not $_.Enabled })
    $st = if ($off.Count -gt 0) { 'warn' } else { 'ok' }
    $tests += [ordered]@{ id = 'sec_firewall'; category = 'Security'; name = 'Windows Firewall'; status = $st; summary = $(if ($off.Count -gt 0) { "$($off.Count) profile(s) OFF" } else { 'All profiles enabled' }); data = @{ offCount = $off.Count }; messages = @($off | ForEach-Object { "$($_.Name) is OFF" }) }
}
if (-not $Test -or $Test -eq 'sec_admins') {
    try {
        $members = @(Get-LocalGroupMember -Group 'Administrators' -ErrorAction Stop)
        $st = if ($members.Count -gt 3) { 'warn' } else { 'ok' }
        $tests += [ordered]@{ id = 'sec_admins'; category = 'Security'; name = 'Local Administrators'; status = $st; summary = "$($members.Count) member(s)"; data = @{ count = $members.Count }; messages = @($members | ForEach-Object { $_.Name }) }
    } catch {
        $tests += [ordered]@{ id = 'sec_admins'; category = 'Security'; name = 'Local Administrators'; status = 'unsupported'; summary = 'Could not enumerate group'; data = @{}; messages = @($_.Exception.Message) }
    }
}
if (-not $Test -or $Test -eq 'sec_bitlocker') {
    if (-not (Test-IsAdmin)) {
        $tests += [ordered]@{ id = 'sec_bitlocker'; category = 'Security'; name = 'BitLocker Status'; status = 'needs_admin'; summary = 'Admin required'; data = @{}; messages = @('Requires administrator') }
    } else {
        try {
            $vols = @(Get-BitLockerVolume -ErrorAction Stop)
            $msgs = @($vols | ForEach-Object { "$($_.MountPoint): $($_.ProtectionStatus) ($($_.VolumeStatus))" })
            $tests += [ordered]@{ id = 'sec_bitlocker'; category = 'Security'; name = 'BitLocker Status'; status = 'ok'; summary = "$($vols.Count) volume(s) inspected"; data = @{ count = $vols.Count }; messages = $msgs }
        } catch {
            $tests += [ordered]@{ id = 'sec_bitlocker'; category = 'Security'; name = 'BitLocker Status'; status = 'unsupported'; summary = 'BitLocker cmdlet unavailable'; data = @{}; messages = @($_.Exception.Message) }
        }
    }
}
if (-not $Test -or $Test -eq 'sec_smb1') {
    if (-not (Test-IsAdmin)) {
        $tests += [ordered]@{ id = 'sec_smb1'; category = 'Security'; name = 'SMBv1 Feature'; status = 'needs_admin'; summary = 'Admin required'; data = @{}; messages = @('Requires administrator') }
    } else {
        try {
            $f = Get-WindowsOptionalFeature -Online -FeatureName 'SMB1Protocol' -ErrorAction Stop
            $st = if ($f.State -eq 'Enabled') { 'warn' } else { 'ok' }
            $tests += [ordered]@{ id = 'sec_smb1'; category = 'Security'; name = 'SMBv1 Feature'; status = $st; summary = "SMBv1 is $($f.State)"; data = @{ state = [string]$f.State }; messages = @() }
        } catch {
            $tests += [ordered]@{ id = 'sec_smb1'; category = 'Security'; name = 'SMBv1 Feature'; status = 'unsupported'; summary = 'Could not query SMB1Protocol'; data = @{}; messages = @($_.Exception.Message) }
        }
    }
}
Write-Result -Id 'diag_security' -Status 'ok' -Summary "Ran $($tests.Count) security tests" -Data @{ tests = $tests } -Messages @()
exit 0
