param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'clean_app_caches' -Status 'unsupported' -Summary 'App caches rebuild automatically' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $false
    exit 0
}

$targets = @(
    @{ name = 'Teams (Classic)'; path = (Join-Path $env:APPDATA 'Microsoft\Teams\Cache') },
    @{ name = 'Teams (Classic Code Cache)'; path = (Join-Path $env:APPDATA 'Microsoft\Teams\Code Cache') },
    @{ name = 'Teams (Classic GPUCache)'; path = (Join-Path $env:APPDATA 'Microsoft\Teams\GPUCache') },
    @{ name = 'Teams (New WebView)'; path = (Join-Path $env:LOCALAPPDATA 'Packages\MSTeams_8wekyb3d8bbwe\LocalCache\Microsoft\MSTeams\EBWebView\Default\Cache') },
    @{ name = 'Zoom WebView'; path = (Join-Path $env:APPDATA 'Zoom\data\WebviewCache') },
    @{ name = 'Office Wef'; path = (Join-Path $env:LOCALAPPDATA 'Microsoft\Office\16.0\Wef') },
    @{ name = 'Office OTele'; path = (Join-Path $env:LOCALAPPDATA 'Microsoft\Office\OTele') },
    @{ name = 'VS Code Cache'; path = (Join-Path $env:APPDATA 'Code\Cache') },
    @{ name = 'VS Code CachedData'; path = (Join-Path $env:APPDATA 'Code\CachedData') },
    @{ name = 'VS Code Code Cache'; path = (Join-Path $env:APPDATA 'Code\Code Cache') },
    @{ name = 'VS Code GPUCache'; path = (Join-Path $env:APPDATA 'Code\GPUCache') },
    @{ name = 'Gradle Caches'; path = (Join-Path $env:USERPROFILE '.gradle\caches') },
    @{ name = 'Dart Pub Cache'; path = (Join-Path $env:LOCALAPPDATA 'Pub\Cache') }
)

try {
    $totalBytes = [int64]0
    $fileCount = 0
    $skipped = 0
    $changes = @()

    foreach ($t in $targets) {
        $p = $t.path
        if (-not (Test-Path -LiteralPath $p) -or (Test-ProtectedPath -Path $p)) { continue }
        $sz = Get-FolderSizeSafe -Path $p
        if ($Mode -eq 'Preview') {
            $totalBytes += [int64]$sz.bytes
            $fileCount += [int]$sz.fileCount
            $skipped += [int]$sz.skippedCount
            if ($sz.bytes -gt 0 -or $sz.fileCount -gt 0) {
                $changes += (Write-Change -Type 'folder' -Target $t.name -Before "$($sz.fileCount) file(s) ($([Math]::Round($sz.bytes / 1MB, 2)) MB)" -After 'Will clear')
            }
        } else {
            $tBytes = [int64]0
            $tFiles = 0
            foreach ($c in (Get-ChildItem -LiteralPath $p -Force -ErrorAction SilentlyContinue)) {
                if (Test-ProtectedPath -Path $c.FullName) { $skipped++; continue }
                $csz = Get-FolderSizeSafe -Path $c.FullName
                try {
                    Remove-Item -LiteralPath $c.FullName -Recurse -Force -ErrorAction Stop
                    $tBytes += [int64]$csz.bytes; $tFiles += [int]$csz.fileCount
                } catch { $skipped++ }
            }
            $totalBytes += $tBytes
            $fileCount += $tFiles
            if ($tFiles -gt 0) {
                $changes += (Write-Change -Type 'folder' -Target $t.name -Before "$tFiles file(s)" -After "Freed $([Math]::Round($tBytes / 1MB, 2)) MB")
            }
        }
    }

    $mb = [Math]::Round($totalBytes / 1MB, 2)
    $summary = if ($Mode -eq 'Preview') {
        "Preview: $mb MB across app caches ($fileCount file(s))"
    } else {
        "Cleared $mb MB from app caches ($fileCount file(s), $skipped skipped)"
    }
    Write-Result -Id 'clean_app_caches' -Status 'ok' -Summary $summary `
        -Data @{ fileCount = $fileCount; skippedCount = $skipped } -Messages @() `
        -Changed $changes -BytesFreed $totalBytes -Undo $null -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'clean_app_caches' -Status 'fail' -Summary 'App cache cleanup failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $false
}
exit 0
