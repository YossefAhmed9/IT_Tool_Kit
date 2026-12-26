param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$edbPath = 'C:\ProgramData\Microsoft\Search\Data\Applications\Windows\Windows.edb'
$legacyIcon = Join-Path $env:LOCALAPPDATA 'IconCache.db'
$explorerDir = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\Explorer'

if ($Mode -eq 'Undo') {
    Write-Result -Id 'reset_icon_search' -Status 'unsupported' -Summary 'Icon and search index rebuilds cannot be undone' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}

try {
    $iconBytes = [int64]0
    $iconFiles = @()
    if (Test-Path -LiteralPath $legacyIcon) { $iconFiles += @(Get-Item -LiteralPath $legacyIcon -Force -ErrorAction SilentlyContinue) }
    if (Test-Path -LiteralPath $explorerDir) { $iconFiles += @(Get-ChildItem -LiteralPath $explorerDir -Filter 'iconcache_*.db' -File -Force -ErrorAction SilentlyContinue) }
    foreach ($f in $iconFiles) { $iconBytes += [int64]$f.Length }

    $ws = Get-Service -Name 'WSearch' -ErrorAction SilentlyContinue
    $wsState = if ($ws) { [string]$ws.Status } else { 'Missing' }
    $edbSz = Get-FolderSizeSafe -Path $edbPath

    if ($Mode -eq 'Preview') {
        $mb = [Math]::Round(($iconBytes + $edbSz.bytes) / 1MB, 2)
        $changes = @(
            (Write-Change -Type 'files' -Target 'IconCache.db / iconcache_*.db' -Before "$([Math]::Round($iconBytes / 1MB, 2)) MB" -After 'Delete & restart explorer'),
            (Write-Change -Type 'service' -Target 'WSearch' -Before $wsState -After 'Rebuild search index & restart')
        )
        Write-Result -Id 'reset_icon_search' -Status 'ok' -Summary "Preview: rebuild icon cache ($([Math]::Round($iconBytes / 1MB, 2)) MB) and WSearch index ($wsState)" `
            -Data @{ iconFiles = $iconFiles.Count; wsearchStatus = $wsState; edbBytes = $edbSz.bytes } -Messages @() `
            -Changed $changes -BytesFreed $iconBytes -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if (-not (Test-IsAdmin)) {
        Write-Result -Id 'reset_icon_search' -Status 'needs_admin' -Summary 'Administrator privileges required' `
            -Data @{} -Messages @('ADMIN-LOCKED') -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    Write-Progress2 -Percent 25 -Text 'Clearing icon cache and restarting Explorer'
    Stop-Process -Name 'explorer' -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
    $freed = [int64]0
    foreach ($f in $iconFiles) {
        if ($f -and -not (Test-ProtectedPath -Path $f.FullName)) {
            $len = [int64]$f.Length
            try { Remove-Item -LiteralPath $f.FullName -Force -ErrorAction Stop; $freed += $len } catch {}
        }
    }
    Start-Process -FilePath 'explorer.exe'

    Write-Progress2 -Percent 65 -Text 'Resetting Windows Search index'
    Stop-Service -Name 'WSearch' -Force -ErrorAction SilentlyContinue
    try {
        Set-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows Search' -Name 'SetupCompletedSuccessfully' -Type DWord -Value 0 -ErrorAction SilentlyContinue
    } catch {}
    Start-Service -Name 'WSearch' -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800

    $afterWs = Get-Service -Name 'WSearch' -ErrorAction SilentlyContinue
    $afterWsState = if ($afterWs) { [string]$afterWs.Status } else { 'Missing' }
    $explorerRunning = [bool](Get-Process -Name 'explorer' -ErrorAction SilentlyContinue)
    $ok = ($afterWsState -eq 'Running' -and $explorerRunning)
    $changes = @(
        (Write-Change -Type 'files' -Target 'Icon cache' -Before "$([Math]::Round($iconBytes / 1MB, 2)) MB" -After "Freed $([Math]::Round($freed / 1MB, 2)) MB"),
        (Write-Change -Type 'service' -Target 'WSearch' -Before $wsState -After "$afterWsState (index reset scheduled)")
    )
    Write-Progress2 -Percent 100 -Text 'Verified'
    Write-Result -Id 'reset_icon_search' -Status $(if ($ok) { 'ok' } else { 'warn' }) `
        -Summary $(if ($ok) { 'Icon cache cleared, Explorer & WSearch running (index rebuilding)' } else { "WSearch=$afterWsState, ExplorerRunning=$explorerRunning" }) `
        -Data @{ wsearchStatus = $afterWsState; explorerRunning = $explorerRunning } -Messages @() `
        -Changed $changes -BytesFreed $freed -Undo $null -Risk 'caution' -NeedsAdmin $true
} catch {
    Start-Service -Name 'WSearch' -ErrorAction SilentlyContinue
    Write-Result -Id 'reset_icon_search' -Status 'fail' -Summary 'Icon/Search reset failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
}
exit 0
