param(
    [string]$Operation = 'CheckUpdates',
    [string]$PackageId = '',
    [string]$Version = '',
    [string]$Query = '',
    [string]$Silent = 'true',
    [string]$Offline = 'false'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$validOps = @('CheckUpdates', 'Search', 'Install', 'Upgrade', 'Uninstall', 'Pin', 'Unpin')

function Test-SafePackageId {
    param([string]$Id)
    if ([string]::IsNullOrWhiteSpace($Id)) { return $false }
    return ($Id -match '^[A-Za-z0-9._+-]{2,128}$')
}

function Parse-WingetTable {
    param([string[]]$Lines)
    $rows = @()
    $sepIdx = -1
    for ($i = 0; $i -lt $Lines.Count; $i++) {
        if ($Lines[$i] -match '^-{5,}') {
            $sepIdx = $i
            break
        }
    }
    if ($sepIdx -le 0) { return $rows }

    $header = $Lines[$sepIdx - 1]
    $idStart = $header.IndexOf('Id')
    $verStart = $header.IndexOf('Version')
    $availStart = $header.IndexOf('Available')
    $srcStart = $header.IndexOf('Source')
    if ($idStart -lt 0) { return $rows }

    for ($j = $sepIdx + 1; $j -lt $Lines.Count; $j++) {
        $ln = $Lines[$j]
        if ([string]::IsNullOrWhiteSpace($ln)) { continue }
        if ($ln -match '^\d+\s+upgrades?\s+available') { break }
        if ($ln.Length -le $idStart) { continue }

        $name = $ln.Substring(0, [Math]::Min($idStart, $ln.Length)).Trim()
        $idEnd = if ($verStart -gt $idStart) { [Math]::Min($verStart, $ln.Length) } else { $ln.Length }
        $id = $ln.Substring($idStart, $idEnd - $idStart).Trim()
        if (-not $id) { continue }

        $installed = ''
        $available = ''
        $source = 'winget'

        if ($verStart -gt 0 -and $ln.Length -gt $verStart) {
            $verEnd = if ($availStart -gt $verStart) { [Math]::Min($availStart, $ln.Length) } elseif ($srcStart -gt $verStart) { [Math]::Min($srcStart, $ln.Length) } else { $ln.Length }
            $installed = $ln.Substring($verStart, $verEnd - $verStart).Trim()
        }
        if ($availStart -gt 0 -and $ln.Length -gt $availStart) {
            $availEnd = if ($srcStart -gt $availStart) { [Math]::Min($srcStart, $ln.Length) } else { $ln.Length }
            $available = $ln.Substring($availStart, $availEnd - $availStart).Trim()
        }
        if ($srcStart -gt 0 -and $ln.Length -gt $srcStart) {
            $source = $ln.Substring($srcStart).Trim()
        }

        $rows += [ordered]@{
            id               = $id
            name             = if ($name) { $name } else { $id }
            installedVersion = $installed
            availableVersion = $available
            source           = if ($source) { $source } else { 'winget' }
            publisher        = 'Third-party (verify source)'
        }
    }
    return $rows
}

try {
    if ($validOps -notcontains $Operation) {
        Write-Result -Id 'pkg_winget' -Status 'error' -Summary "Invalid operation: $Operation" -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $isOffline = @('true', '1', 'yes') -contains $Offline.Trim().ToLowerInvariant()
    if ($isOffline) {
        Write-Result -Id 'pkg_winget' -Status 'fail' -Summary 'WinGet disabled in Offline Mode' -Data @{ offline = $true; rows = @() } `
            -Messages @('Use the trusted local/offline package source when disconnected.') -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
    if (-not $winget) {
        Write-Result -Id 'pkg_winget' -Status 'unsupported' -Summary 'WinGet is not installed on this PC' -Data @{ rows = @() } `
            -Messages @('Install App Installer from Microsoft Store or use offline installers.') -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    $isSilent = @('true', '1', 'yes') -contains $Silent.Trim().ToLowerInvariant()
    $sw = [System.Diagnostics.Stopwatch]::StartNew()

    if ($Operation -eq 'CheckUpdates') {
        $out = @(& $winget.Source upgrade --accept-source-agreements 2>&1 | ForEach-Object { [string]$_ })
        $code = $LASTEXITCODE
        $sw.Stop()
        $rows = @(Parse-WingetTable -Lines $out)
        Write-Result -Id 'pkg_winget' -Status 'ok' -Summary "$($rows.Count) WinGet update(s) detected" `
            -Data @{ rows = $rows; exitCode = $code; durationMs = [int]$sw.ElapsedMilliseconds; restartRequired = $false } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'Search') {
        if ([string]::IsNullOrWhiteSpace($Query) -or $Query -match '[;|&$`<>]') {
            Write-Result -Id 'pkg_winget' -Status 'error' -Summary 'Invalid search query' -Data @{ badArgs = $true } -Messages @() -Risk 'safe' -NeedsAdmin $false
            exit 0
        }
        $out = @(& $winget.Source search --accept-source-agreements $Query.Trim() 2>&1 | ForEach-Object { [string]$_ })
        $code = $LASTEXITCODE
        $sw.Stop()
        $rows = @(Parse-WingetTable -Lines $out)
        Write-Result -Id 'pkg_winget' -Status 'ok' -Summary "$($rows.Count) WinGet match(es) for '$Query'" `
            -Data @{ rows = $rows; exitCode = $code; durationMs = [int]$sw.ElapsedMilliseconds } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if (-not (Test-SafePackageId -Id $PackageId)) {
        Write-Result -Id 'pkg_winget' -Status 'error' -Summary "Invalid PackageId: $PackageId" -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $wgArgs = @()
    if ($Operation -eq 'Install') {
        $wgArgs = @('install', '--id', $PackageId, '--exact', '--accept-source-agreements', '--accept-package-agreements')
        if ($Version) { $wgArgs += @('--version', $Version) }
        if ($isSilent) { $wgArgs += '--silent' }
    } elseif ($Operation -eq 'Upgrade') {
        $wgArgs = @('upgrade', '--id', $PackageId, '--exact', '--accept-source-agreements', '--accept-package-agreements')
        if ($Version) { $wgArgs += @('--version', $Version) }
        if ($isSilent) { $wgArgs += '--silent' }
    } elseif ($Operation -eq 'Uninstall') {
        $wgArgs = @('uninstall', '--id', $PackageId, '--exact', '--accept-source-agreements')
        if ($isSilent) { $wgArgs += '--silent' }
    } elseif ($Operation -eq 'Pin') {
        $wgArgs = @('pin', 'add', '--id', $PackageId, '--exact')
        if ($Version) { $wgArgs += @('--version', $Version) }
    } elseif ($Operation -eq 'Unpin') {
        $wgArgs = @('pin', 'remove', '--id', $PackageId, '--exact')
    }

    $out = (& $winget.Source @wgArgs 2>&1 | Out-String).Trim()
    $code = $LASTEXITCODE
    $sw.Stop()
    $restartRequired = ($code -eq 3010 -or $out -match 'reboot|restart required')
    $st = if ($code -eq 0 -or $code -eq 3010) { 'ok' } else { 'fail' }
    $summary = "winget $Operation $PackageId exit=$code$(if ($restartRequired) { ' (restart required)' })"

    Write-Result -Id 'pkg_winget' -Status $st -Summary $summary `
        -Data @{ packageId = $PackageId; operation = $Operation; version = $Version; exitCode = $code; restartRequired = [bool]$restartRequired; durationMs = [int]$sw.ElapsedMilliseconds } `
        -Messages $(if ($out) { @($out.Substring(0, [Math]::Min(1500, $out.Length))) } else { @() }) -Risk 'caution' -NeedsAdmin $false
} catch {
    Write-Result -Id 'pkg_winget' -Status 'error' -Summary 'WinGet operation failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'caution' -NeedsAdmin $false
}
exit 0
