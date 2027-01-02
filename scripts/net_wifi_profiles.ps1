$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

# Lists saved Wi-Fi profiles and the current connection. STRICTLY NEVER reads or returns Wi-Fi keys (no key=clear).
try {
    Write-Progress2 -Percent 25 -Text 'Reading saved Wi-Fi profiles'
    $prevEap = $ErrorActionPreference
    $profOut = ''
    $profCode = 1
    try {
        $ErrorActionPreference = 'Continue'
        $profOut = ((& netsh.exe wlan show profiles 2>&1) | Out-String)
        $profCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }

    if ($profCode -ne 0 -or $profOut -match 'wlansvc|is not running|no wireless interface') {
        $unsupportedData = @{
            profiles          = @()
            connectedSsid     = ''
            signalPct         = $null
            interfaceState    = 'Unknown'
            adapterName       = 'Unknown'
            radioType         = 'Unknown'
            channel           = 'Unknown'
            receiveRateMbps   = 'Unknown'
            transmitRateMbps  = 'Unknown'
            authentication    = 'Unknown'
            credentialsHidden = $true
            rows              = @()
            tests             = @([ordered]@{
                id       = 'net_wifi'
                category = 'Network'
                name     = 'Wi-Fi'
                status   = 'unsupported'
                summary  = 'No Wi-Fi adapter or WLAN AutoConfig service not running'
                data     = @{}
                messages = @()
            })
        }
        Write-Result -Id 'net_wifi_profiles' -Status 'unsupported' -Summary 'No Wi-Fi adapter or WLAN AutoConfig service not running' `
            -Data $unsupportedData -Messages @($profOut.Trim()) -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    $profiles = @()
    foreach ($ln in ($profOut -split "`r?`n")) {
        if ($ln -match '^\s*(?:All )?User Profile\s*:\s*(.+?)\s*$') { $profiles += $Matches[1] }
    }

    Write-Progress2 -Percent 60 -Text 'Reading current Wi-Fi connection'
    $ifOut = ''
    $ifCode = 1
    try {
        $ErrorActionPreference = 'Continue'
        $ifOut = ((& netsh.exe wlan show interfaces 2>&1) | Out-String)
        $ifCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }

    $ssid = ''
    $signal = $null
    $ifState = ''
    $adapterName = ''
    $radioType = ''
    $channel = ''
    $receiveRateMbps = ''
    $transmitRateMbps = ''
    $authentication = ''
    $seenFirstAdapter = $false

    if ($ifCode -eq 0 -and -not ($ifOut -match 'no wireless interface|wlansvc|is not running')) {
        foreach ($ln in ($ifOut -split "`r?`n")) {
            if ($ln -match '^\s*Name\s*:\s*(.+?)\s*$') {
                if ($seenFirstAdapter) { break }
                $seenFirstAdapter = $true
                $adapterName = $Matches[1].Trim()
            } elseif ($ln -match '^\s*SSID\s*:\s*(.+?)\s*$') {
                $ssid = $Matches[1].Trim()
            } elseif ($ln -match '^\s*Signal\s*:\s*(\d+)%') {
                $signal = [int]$Matches[1]
            } elseif ($ln -match '^\s*State\s*:\s*(.+?)\s*$') {
                $ifState = $Matches[1].Trim()
            } elseif ($ln -match '^\s*Radio type\s*:\s*(.+?)\s*$') {
                $radioType = $Matches[1].Trim()
            } elseif ($ln -match '^\s*Channel\s*:\s*(.+?)\s*$') {
                $channel = $Matches[1].Trim()
            } elseif ($ln -match '^\s*Receive rate \(Mbps\)\s*:\s*(.+?)\s*$') {
                $receiveRateMbps = $Matches[1].Trim()
            } elseif ($ln -match '^\s*Transmit rate \(Mbps\)\s*:\s*(.+?)\s*$') {
                $transmitRateMbps = $Matches[1].Trim()
            } elseif ($ln -match '^\s*Authentication\s*:\s*(.+?)\s*$') {
                $authentication = $Matches[1].Trim()
            }
        }
    }

    if ([string]::IsNullOrWhiteSpace($ifState)) { $ifState = 'Unknown' }
    if ([string]::IsNullOrWhiteSpace($adapterName)) { $adapterName = 'Unknown' }
    if ([string]::IsNullOrWhiteSpace($radioType)) { $radioType = 'Unknown' }
    if ([string]::IsNullOrWhiteSpace($channel)) { $channel = 'Unknown' }
    if ([string]::IsNullOrWhiteSpace($receiveRateMbps)) { $receiveRateMbps = 'Unknown' }
    if ([string]::IsNullOrWhiteSpace($transmitRateMbps)) { $transmitRateMbps = 'Unknown' }
    if ([string]::IsNullOrWhiteSpace($authentication)) { $authentication = 'Unknown' }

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
            profiles          = @($profiles)
            connectedSsid     = $ssid
            signalPct         = $signal
            interfaceState    = $ifState
            adapterName       = $adapterName
            radioType         = $radioType
            channel           = $channel
            receiveRateMbps   = $receiveRateMbps
            transmitRateMbps  = $transmitRateMbps
            authentication    = $authentication
            credentialsHidden = $true
            rows              = $rows
            tests             = @($test)
        } `
        -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'net_wifi_profiles' -Status 'error' -Summary 'Wi-Fi profile listing failed' -Data @{ credentialsHidden = $true } -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
