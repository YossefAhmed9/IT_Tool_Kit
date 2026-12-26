param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$IncludeCookies = 'false',
    [string]$IncludeHistory = 'false'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$doCookies = ($IncludeCookies -eq 'true' -or $IncludeCookies -eq '1')
$doHistory = ($IncludeHistory -eq 'true' -or $IncludeHistory -eq '1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'clean_browsers' -Status 'unsupported' -Summary 'Deleted browser data cannot be undone' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
    exit 0
}

function Get-BrowserTargets {
    $defs = @(
        @{
            name  = 'chrome'
            proc  = 'chrome'
            dirs  = @(
                (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\Default\Cache'),
                (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\Default\Code Cache'),
                (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\Default\GPUCache')
            )
            cookies = @(
                (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\Default\Network\Cookies'),
                (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\Default\Cookies')
            )
            history = @(
                (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\Default\History'),
                (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\Default\History-journal')
            )
        },
        @{
            name  = 'edge'
            proc  = 'msedge'
            dirs  = @(
                (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data\Default\Cache'),
                (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data\Default\Code Cache'),
                (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data\Default\GPUCache')
            )
            cookies = @(
                (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data\Default\Network\Cookies'),
                (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data\Default\Cookies')
            )
            history = @(
                (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data\Default\History'),
                (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data\Default\History-journal')
            )
        }
    )

    $ffLocal = Join-Path $env:LOCALAPPDATA 'Mozilla\Firefox\Profiles'
    $ffRoam  = Join-Path $env:APPDATA 'Mozilla\Firefox\Profiles'
    $ffDirs = @(); $ffCookies = @(); $ffHistory = @()
    if (Test-Path -LiteralPath $ffLocal) {
        foreach ($p in (Get-ChildItem -LiteralPath $ffLocal -Directory -ErrorAction SilentlyContinue)) {
            $ffDirs += (Join-Path $p.FullName 'cache2')
        }
    }
    if (Test-Path -LiteralPath $ffRoam) {
        foreach ($p in (Get-ChildItem -LiteralPath $ffRoam -Directory -ErrorAction SilentlyContinue)) {
            $ffCookies += (Join-Path $p.FullName 'cookies.sqlite')
            # Clear formhistory.sqlite only (keep places.sqlite so bookmarks are preserved)
            $ffHistory += (Join-Path $p.FullName 'formhistory.sqlite')
        }
    }
    $defs += @{ name = 'firefox'; proc = 'firefox'; dirs = $ffDirs; cookies = $ffCookies; history = $ffHistory }
    return $defs
}

try {
    $defs = Get-BrowserTargets
    $totalBytes = [int64]0
    $fileCount = 0
    $skipped = 0
    $msgs = @()
    $changes = @()

    foreach ($b in $defs) {
        $running = [bool](Get-Process -Name $b.proc -ErrorAction SilentlyContinue)
        $targets = @($b.dirs)
        if ($doCookies) { $targets += @($b.cookies) }
        if ($doHistory) { $targets += @($b.history) }

        if ($Mode -eq 'Apply' -and $running) {
            $msgs += "Skipped $($b.name) (running)"
            continue
        }

        $bBytes = [int64]0
        $bFiles = 0
        foreach ($t in $targets) {
            if (-not $t -or -not (Test-Path -LiteralPath $t) -or (Test-ProtectedPath -Path $t)) { continue }
            $it = Get-Item -LiteralPath $t -Force -ErrorAction SilentlyContinue
            if (-not $it) { continue }
            if ($Mode -eq 'Preview') {
                $sz = Get-FolderSizeSafe -Path $t
                $bBytes += [int64]$sz.bytes
                $bFiles += [int]$sz.fileCount
            } else {
                if (-not $it.PSIsContainer) {
                    $len = [int64]$it.Length
                    try { Remove-Item -LiteralPath $t -Force -ErrorAction Stop; $bBytes += $len; $bFiles++ } catch { $skipped++ }
                } else {
                    foreach ($c in (Get-ChildItem -LiteralPath $t -Force -ErrorAction SilentlyContinue)) {
                        if (Test-ProtectedPath -Path $c.FullName) { $skipped++; continue }
                        $csz = Get-FolderSizeSafe -Path $c.FullName
                        try { Remove-Item -LiteralPath $c.FullName -Recurse -Force -ErrorAction Stop; $bBytes += [int64]$csz.bytes; $bFiles += [int]$csz.fileCount } catch { $skipped++ }
                    }
                }
            }
        }
        $totalBytes += $bBytes
        $fileCount += $bFiles
        $note = if ($running -and $Mode -eq 'Preview') { ' (running — will skip on Apply)' } else { '' }
        $changes += (Write-Change -Type 'browser' -Target "$($b.name)$note" -Before "$bFiles file(s) ($([Math]::Round($bBytes / 1MB, 2)) MB)" -After $(if ($Mode -eq 'Preview') { 'Will clean' } else { 'Cleaned' }))
    }

    $mb = [Math]::Round($totalBytes / 1MB, 2)
    $summary = if ($Mode -eq 'Preview') {
        "Preview: $mb MB browser cache$(if ($doCookies) {' +cookies'})$(if ($doHistory) {' +history'})"
    } else {
        "Cleared $mb MB from browsers ($fileCount file(s), $skipped skipped)"
    }
    Write-Result -Id 'clean_browsers' -Status 'ok' -Summary $summary `
        -Data @{ fileCount = $fileCount; skippedCount = $skipped; includeCookies = $doCookies; includeHistory = $doHistory } `
        -Messages @($msgs) -Changed $changes -BytesFreed $totalBytes -Undo $null -Risk $(if ($doCookies -or $doHistory) { 'caution' } else { 'safe' }) -NeedsAdmin $false
} catch {
    Write-Result -Id 'clean_browsers' -Status 'fail' -Summary 'Browser cleanup failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
}
exit 0
