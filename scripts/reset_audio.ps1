param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$svcs = @('AudioEndpointBuilder', 'Audiosrv')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'reset_audio' -Status 'unsupported' -Summary 'Service restart does not require undo' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $true
    exit 0
}

try {
    $before = @{}
    $changes = @()
    foreach ($s in $svcs) {
        $obj = Get-Service -Name $s -ErrorAction SilentlyContinue
        $before[$s] = if ($obj) { [string]$obj.Status } else { 'Missing' }
        $changes += (Write-Change -Type 'service' -Target $s -Before $before[$s] -After 'Restart -> Running')
    }

    if ($Mode -eq 'Preview') {
        Write-Result -Id 'reset_audio' -Status 'ok' -Summary "Preview: will restart AudioEndpointBuilder ($($before.AudioEndpointBuilder)) and Audiosrv ($($before.Audiosrv))" `
            -Data @{ services = $before } -Messages @() -Changed $changes -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $true
        exit 0
    }

    if (-not (Test-IsAdmin)) {
        Write-Result -Id 'reset_audio' -Status 'needs_admin' -Summary 'Administrator privileges required' `
            -Data @{} -Messages @('ADMIN-LOCKED') -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $true
        exit 0
    }

    Write-Progress2 -Percent 30 -Text 'Restarting AudioEndpointBuilder'
    Restart-Service -Name 'AudioEndpointBuilder' -Force -ErrorAction Stop
    Write-Progress2 -Percent 65 -Text 'Restarting Audiosrv'
    Restart-Service -Name 'Audiosrv' -Force -ErrorAction Stop
    Start-Sleep -Milliseconds 500

    $after = @{}
    $allRunning = $true
    $finalChanges = @()
    foreach ($s in $svcs) {
        $obj = Get-Service -Name $s -ErrorAction SilentlyContinue
        $st = if ($obj) { [string]$obj.Status } else { 'Missing' }
        $after[$s] = $st
        if ($st -ne 'Running') { $allRunning = $false }
        $finalChanges += (Write-Change -Type 'service' -Target $s -Before $before[$s] -After $st)
    }

    Write-Progress2 -Percent 100 -Text 'Verified'
    Write-Result -Id 'reset_audio' -Status $(if ($allRunning) { 'ok' } else { 'fail' }) `
        -Summary $(if ($allRunning) { 'Audio services restarted and running' } else { 'One or more audio services failed to start' }) `
        -Data @{ services = $after } -Messages @() -Changed $finalChanges -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $true
} catch {
    Write-Result -Id 'reset_audio' -Status 'fail' -Summary 'Audio reset failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $true
}
exit 0
