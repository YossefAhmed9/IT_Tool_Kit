$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

try {
    $lines = @(& pnputil.exe /enum-drivers 2>&1 | ForEach-Object { [string]$_ })
    $rows = @()
    $cur = $null
    $unsigned = 0

    foreach ($ln in $lines) {
        if ($ln -match '^\s*Published Name\s*:\s*(.+?)\s*$') {
            if ($null -ne $cur) { $rows += $cur }
            $cur = [ordered]@{
                publishedName = $Matches[1]
                originalName  = 'Unknown'
                provider      = 'Unknown'
                className     = 'Unknown'
                version       = 'Unknown'
                signer        = 'Unknown'
                unsigned      = $false
            }
        } elseif ($null -ne $cur) {
            if ($ln -match '^\s*Original Name\s*:\s*(.+?)\s*$') { $cur.originalName = $Matches[1] }
            elseif ($ln -match '^\s*Provider Name\s*:\s*(.+?)\s*$') { $cur.provider = $Matches[1] }
            elseif ($ln -match '^\s*Class Name\s*:\s*(.+?)\s*$') { $cur.className = $Matches[1] }
            elseif ($ln -match '^\s*Driver Version\s*:\s*(.+?)\s*$') { $cur.version = $Matches[1] }
            elseif ($ln -match '^\s*Signer Name\s*:\s*(.+?)\s*$') {
                $cur.signer = $Matches[1]
                if ($cur.signer -match 'not digitally signed|unsigned') {
                    $cur.unsigned = $true
                    $unsigned++
                }
            }
        }
    }
    if ($null -ne $cur) { $rows += $cur }

    Write-Result -Id 'adv_driverstore' -Status $(if ($unsigned -gt 0) { 'warn' } else { 'ok' }) `
        -Summary "$($rows.Count) driver package(s) in Driver Store ($unsigned unsigned)" `
        -Data @{ totalCount = $rows.Count; unsignedCount = $unsigned; rows = @($rows) } -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'adv_driverstore' -Status 'error' -Summary 'Driver Store enumeration failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
