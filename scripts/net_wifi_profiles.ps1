$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

# Lists saved Wi-Fi profiles and the current connection metadata.
# Security guarantee: never accesses, requests, or returns stored Wi-Fi credentials.
try {
    Write-Progress2 -Percent 25 -Text 'Reading saved Wi-Fi profiles'
    $profOut = (& netsh.exe wlan show profiles 2>&1 | Out-String)
    $profCode = $LASTEXITCODE
    if ($profCode -ne 0 -or $profOut -match 'wlansvc|is not running|no wireless interface') {
        Write-Result -Id 'net_wifi_profiles' -Status 'unsupported' -Summary 'No Wi-Fi adapter or WLAN AutoConfig service not running' `
            -Data @{
                rows = @()
                profiles = @()
                adapterName = 'Unknown'
                connectedSsid = ''
                signalPct = $null
                interfaceState = 'Unknown'
                radioType = 'Unknown'
                channel = 'Unknown'
                receiveRate = 'Unknown'
                transmitRate = 'Unknown'
            } `
            -Messages @($profOut.Trim()) -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    $profiles = @()
    foreach ($ln in ($profOut -split "`r?`n")) {
        if ($ln -match '^\s*(?:All )?User Profile\s*:\s*(.+?)\s*$') { $profiles += $Matches[1] }
    }

    Write-Progress2 -Percent 60 -Text 'Reading current Wi-Fi connection'
    $ifOut = (& netsh.exe wlan show interfaces 2>&1 | Out-String)
    $adapterName = 'Unknown'
    $ssid = ''
    $signal = $null
    $ifState = 'Unknown'
    $radioType = 'Unknown'
    $channel = 'Unknown'
    $receiveRate = 'Unknown'
    $transmitRate = 'Unknown'

    foreach ($ln in ($ifOut -split "`r?`n")) {
        if ($ln -match '^\s*Name\s*:\s*(.+?)\s*$' -and $adapterName -eq 'Unknown') { $adapterName = $Matches[1] }
        elseif ($ln -match '^\s*SSID\s*:\s*(.+?)\s*$' -and -not $ssid) { $ssid = $Matches[1] }
        elseif ($ln -match '^\s*Signal\s*:\s*(\d+)%' -and $null -eq $signal) { $signal = [int]$Matches[1] }
        elseif ($ln -match '^\s*State\s*:\s*(.+?)\s*$' -and $ifState -eq 'Unknown') { $ifState = $Matches[1] }
        elseif ($ln -match '^\s*Radio type\s*:\s*(.+?)\s*$' -and $radioType -eq 'Unknown') { $radioType = $Matches[1] }
        elseif ($ln -match '^\s*Channel\s*:\s*(.+?)\s*$' -and $channel -eq 'Unknown') { $channel = $Matches[1] }
        elseif ($ln -match '^\s*Receive rate \(Mbps\)\s*:\s*(.+?)\s*$' -and $receiveRate -eq 'Unknown') { $receiveRate = $Matches[1] }
        elseif ($ln -match '^\s*Transmit rate \(Mbps\)\s*:\s*(.+?)\s*$' -and $transmitRate -eq 'Unknown') { $transmitRate = $Matches[1] }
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
        -Data @{
            profiles = @($profiles)
            adapterName = $adapterName
            connectedSsid = $ssid
            signalPct = $signal
            interfaceState = $ifState
            radioType = $radioType
            channel = $channel
            receiveRate = $receiveRate
            transmitRate = $transmitRate
            rows = $rows
            tests = @($test)
        } `
        -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'net_wifi_profiles' -Status 'error' -Summary 'Wi-Fi profile listing failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
