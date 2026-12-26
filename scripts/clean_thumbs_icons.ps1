param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'clean_thumbs_icons' -Status 'unsupported' -Summary 'Thumbnail and icon caches rebuild automatically' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $false
    exit 0
}

try {
    $candidates = @()
    $explorerDir = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\Explorer'
    if (Test-Path -LiteralPath $explorerDir) {
        $candidates += @(Get-ChildItem -LiteralPath $explorerDir -Filter 'thumbcache_*.db' -File -Force -ErrorAction SilentlyContinue)
        $candidates += @(Get-ChildItem -LiteralPath $explorerDir -Filter 'iconcache_*.db' -File -Force -ErrorAction SilentlyContinue)
    }
    $legacy = Join-Path $env:LOCALAPPDATA 'IconCache.db'
    if (Test-Path -LiteralPath $legacy -PathType Leaf) {
        $candidates += @(Get-Item -LiteralPath $legacy -Force -ErrorAction SilentlyContinue)
    }

    $bytes = [int64]0
    $count = 0
    $skipped = 0
    $changes = @()

    foreach ($f in $candidates) {
        if (-not $f -or (Test-ProtectedPath -Path $f.FullName)) { $skipped++; continue }
        $len = [int64]$f.Length
        if ($Mode -eq 'Preview') {
            $bytes += $len
            $count++
        } else {
            try {
                Remove-Item -LiteralPath $f.FullName -Force -ErrorAction Stop
                $bytes += $len
                $count++
            } catch {
                $skipped++
            }
        }
    }

    $mb = [Math]::Round($bytes / 1MB, 2)
    $changes += (Write-Change -Type 'files' -Target 'thumbcache_*.db / iconcache_*.db / IconCache.db' -Before "$count file(s) ($mb MB)" -After $(if ($Mode -eq 'Preview') { 'Will delete unlocked cache DBs' } else { "Deleted $count, skipped $skipped locked" }))
    $summary = if ($Mode -eq 'Preview') {
        "Preview: $count cache DB file(s) ($mb MB)"
    } else {
        "Cleared $count cache DB file(s) ($mb MB freed, $skipped locked/skipped)"
    }
    Write-Result -Id 'clean_thumbs_icons' -Status 'ok' -Summary $summary `
        -Data @{ fileCount = $count; skippedCount = $skipped } `
        -Messages $(if ($skipped -gt 0 -and $Mode -eq 'Apply') { @("Skipped $skipped file(s) currently locked by Explorer.") } else { @() }) `
        -Changed $changes -BytesFreed $bytes -Undo $null -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'clean_thumbs_icons' -Status 'fail' -Summary 'Thumbnail/icon cache cleanup failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $false
}
exit 0
