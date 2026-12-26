$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

# Lists saved Wi-Fi profiles and the current connection. Never reads or returns Wi-Fi keys.
try {
    Write-Progress2 -Percent 25 -Text 'Reading saved Wi-Fi profiles'
    $profOut = (& netsh.exe wlan show profiles 2>&1 | Out-String)
    $profCode = $LASTEXITCODE
    if ($profCode -ne 0 -or $profOut -match 'wlansvc|is not running|no wireless interface') {
        Write-Result -Id 'net_wifi_profiles' -Status 'unsupported' -Summary 'No Wi-Fi adapter or WLAN AutoConfig service not running' `
            -Data @{ rows = @(); profiles = @() } -Messages @($profOut.Trim()) -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    $profiles = @()
    foreach ($ln in ($profOut -split "`r?`n")) {
        if ($ln -match '^\s*(?:All )?User Profile\s*:\s*(.+?)\s*$') { $profiles += $Matches[1] }
    }

    Write-Progress2 -Percent 60 -Text 'Reading current Wi-Fi connection'
    $ifOut = (& netsh.exe wlan show interfaces 2>&1 | Out-String)
    $ssid = ''
    $signal = $null
    $ifState = ''
    foreach ($ln in ($ifOut -split "`r?`n")) {
        if ($ln -match '^\s*SSID\s*:\s*(.+?)\s*$') { $ssid = $Matches[1] }
        elseif ($ln -match '^\s*Signal\s*:\s*(\d+)%') { $signal = [int]$Matches[1] }
        elseif ($ln -match '^\s*State\s*:\s*(.+?)\s*$') { $ifState = $Matches[1] }
    }

    $rows = @($profiles | ForEach-Object {
        [ordered]@{ profile = $_; connected = $(if ($ssid -and $_ -eq $ssid) { 'Yes' } else { 'No' }) }
    })
    $connText = if ($ssid) { "connected to '$ssid'$(if ($null -ne $signal) { " ($signal% signal)" })" } else { 'not connected' }
    $summary = "$($profiles.Count) saved Wi-Fi profile(s), $connText"
    $st = if ($ssid -and $null -ne $signal -and $signal -lt 40) { 'warn' } else { 'ok' }
    $test = [ordered]@{ id = 'net_wifi'; category = 'Network'; name = 'Wi-Fi'; status = $st; summary = $summary; data = @{}; messages = @() }

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'net_wifi_profiles' -Status $st -Summary $summary `
        -Data @{ profiles = @($profiles); connectedSsid = $ssid; signalPct = $signal; interfaceState = $ifState; rows = $rows; tests = @($test) } `
        -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'net_wifi_profiles' -Status 'error' -Summary 'Wi-Fi profile listing failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
