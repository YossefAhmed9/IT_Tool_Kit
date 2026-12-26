param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$cachePath = Join-Path $env:LOCALAPPDATA 'Packages\Microsoft.WindowsStore_8wekyb3d8bbwe\LocalCache'

if ($Mode -eq 'Undo') {
    Write-Result -Id 'reset_store_cache' -Status 'unsupported' -Summary 'Store cache resets cannot be undone' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $false
    exit 0
}

try {
    $sz = Get-FolderSizeSafe -Path $cachePath
    $mb = [Math]::Round($sz.bytes / 1MB, 2)
    $changes = @((Write-Change -Type 'command' -Target 'wsreset.exe' -Before "$mb MB LocalCache" -After 'Reset Microsoft Store cache'))

    if ($Mode -eq 'Preview') {
        Write-Result -Id 'reset_store_cache' -Status 'ok' -Summary "Preview: will run wsreset.exe (~$mb MB Store LocalCache)" `
            -Data @{ cacheExists = $sz.exists; fileCount = $sz.fileCount } -Messages @() `
            -Changed $changes -BytesFreed $sz.bytes -Undo $null -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    Write-Progress2 -Percent 30 -Text 'Running wsreset.exe (30s timeout)'
    $p = Start-Process -FilePath 'wsreset.exe' -PassThru -NoNewWindow
    $exited = $p.WaitForExit(30000)
    $afterSz = Get-FolderSizeSafe -Path $cachePath
    $freed = [int64][Math]::Max(0, $sz.bytes - $afterSz.bytes)
    $summary = if ($exited) { 'Microsoft Store cache reset completed' } else { 'wsreset.exe launched (still running after 30s; Store may be opening)' }
    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'reset_store_cache' -Status 'ok' -Summary $summary `
        -Data @{ exited = $exited } -Messages @() -Changed $changes -BytesFreed $freed -Undo $null -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'reset_store_cache' -Status 'fail' -Summary 'Store cache reset failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $false
}
exit 0
