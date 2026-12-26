$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    Write-Progress2 -Percent 15 -Text 'Reading Uninstall registry keys'
    $regPaths = @(
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
    )

    $appsMap = @{}
    foreach ($rp in $regPaths) {
        $items = Get-ItemProperty -Path $rp -ErrorAction SilentlyContinue
        foreach ($it in $items) {
            if (-not $it.DisplayName) { continue }
            $name = [string]$it.DisplayName
            $key = $name.ToLowerInvariant()
            if (-not $appsMap.ContainsKey($key)) {
                $appsMap[$key] = [ordered]@{
                    name            = $name
                    version         = if ($it.DisplayVersion) { [string]$it.DisplayVersion } else { '' }
                    publisher       = if ($it.Publisher) { [string]$it.Publisher } else { '' }
                    installDate     = if ($it.InstallDate) { [string]$it.InstallDate } else { '' }
                    installLocation = if ($it.InstallLocation) { [string]$it.InstallLocation } else { '' }
                    displayIcon     = if ($it.DisplayIcon) { [string]$it.DisplayIcon } else { '' }
                    uninstallString = if ($it.UninstallString) { [string]$it.UninstallString } else { '' }
                    quietUninstall  = if ($it.QuietUninstallString) { [string]$it.QuietUninstallString } else { '' }
                    wingetId        = ''
                    source          = 'REGISTRY'
                }
            }
        }
    }

    Write-Progress2 -Percent 60 -Text 'Querying winget list'
    try {
        $wgRaw = & winget list --accept-source-agreements 2>$null
        if ($LASTEXITCODE -eq 0 -and $wgRaw) {
            $lines = $wgRaw | Where-Object { $_ -and $_.Trim().Length -gt 0 }
            $headerIdx = -1
            for ($i = 0; $i -lt $lines.Count; $i++) {
                if ($lines[$i] -match '^Name\s+Id\s+Version') {
                    $headerIdx = $i
                    break
                }
            }
            if ($headerIdx -ge 0 -and ($headerIdx + 2) -lt $lines.Count) {
                $hdr = $lines[$headerIdx]
                $idCol = $hdr.IndexOf('Id')
                $verCol = $hdr.IndexOf('Version')
                for ($i = $headerIdx + 2; $i -lt $lines.Count; $i++) {
                    $ln = $lines[$i]
                    if ($ln.Length -le $verCol) { continue }
                    $wName = $ln.Substring(0, $idCol).Trim()
                    $wId = $ln.Substring($idCol, $verCol - $idCol).Trim()
                    $rest = $ln.Substring($verCol).Trim()
                    $wVer = ($rest -split '\s+')[0]
                    if (-not $wName -or -not $wId) { continue }
                    $isTruncated = $wId.Contains([char]0x2026)
                    $isRealPkgId = (-not $isTruncated) -and (-not $wId.StartsWith('ARP\')) -and (-not $wId.StartsWith('MSIX\'))
                    $cleanWingetId = if ($isRealPkgId) { $wId } else { '' }
                    $key = $wName.ToLowerInvariant()
                    if ($appsMap.ContainsKey($key)) {
                        if ($cleanWingetId) { $appsMap[$key].wingetId = $cleanWingetId }
                    } else {
                        $appsMap[$key] = [ordered]@{
                            name              = $wName
                            version           = $wVer
                            publisher         = ''
                            installDate       = ''
                            installLocation   = ''
                            displayIcon       = ''
                            uninstallString   = ''
                            quietUninstall    = ''
                            wingetId          = $cleanWingetId
                            wingetIdTruncated = $isTruncated
                            source            = 'WINGET'
                        }
                    }
                }
            }
        }
    } catch {}

    $list = @($appsMap.Values | Sort-Object -Property name)
    Write-Progress2 -Percent 100 -Text "Found $($list.Count) apps"
    Write-Result -Id 'inv_apps' -Status 'ok' -Summary "Found $($list.Count) installed apps" -Data @{ apps = $list; count = $list.Count } -Messages @()
} catch {
    Write-Result -Id 'inv_apps' -Status 'error' -Summary 'Failed to scan installed apps' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
