param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$target = 'C:\Windows\SoftwareDistribution\Download'
$svcs = @('wuauserv', 'bits')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'clean_wu_cache' -Status 'unsupported' -Summary 'Deleted Windows Update downloads cannot be undone' `
        -Data @{} -Messages @('Windows Update will re-download needed packages automatically.') -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}

try {
    $sz = Get-FolderSizeSafe -Path $target
    if ($Mode -eq 'Preview') {
        $mb = [Math]::Round($sz.bytes / 1MB, 2)
        $changes = @((Write-Change -Type 'folder' -Target $target -Before "$($sz.fileCount) file(s) ($mb MB)" -After 'Stop wuauserv/bits, clear Download cache, restart'))
        Write-Result -Id 'clean_wu_cache' -Status 'ok' -Summary "Preview: $mb MB in Windows Update Download cache" `
            -Data @{ fileCount = $sz.fileCount; skippedCount = $sz.skippedCount } `
            -Messages @() -Changed $changes -BytesFreed $sz.bytes -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if (-not (Test-IsAdmin)) {
        Write-Result -Id 'clean_wu_cache' -Status 'needs_admin' -Summary 'Administrator privileges required' `
            -Data @{} -Messages @('ADMIN-LOCKED') -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }
    if (Test-ProtectedPath -Path $target) {
        Write-Result -Id 'clean_wu_cache' -Status 'fail' -Summary "BLOCKED: protected path $target" -Data @{} -Messages @($target) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    Write-Progress2 -Percent 20 -Text 'Stopping wuauserv and bits'
    foreach ($s in $svcs) { Stop-Service -Name $s -Force -ErrorAction SilentlyContinue }

    $freed = [int64]0
    $removed = 0
    $skipped = 0
    if (Test-Path -LiteralPath $target) {
        Write-Progress2 -Percent 55 -Text 'Clearing SoftwareDistribution\Download'
        foreach ($item in (Get-ChildItem -LiteralPath $target -Force -ErrorAction SilentlyContinue)) {
            if (Test-ProtectedPath -Path $item.FullName) { $skipped++; continue }
            $isz = Get-FolderSizeSafe -Path $item.FullName
            try {
                Remove-Item -LiteralPath $item.FullName -Recurse -Force -ErrorAction Stop
                $freed += [int64]$isz.bytes
                $removed += [int]$isz.fileCount
            } catch {
                $skipped++
            }
        }
    }

    Write-Progress2 -Percent 85 -Text 'Restarting bits and wuauserv'
    Start-Service -Name 'bits' -ErrorAction SilentlyContinue
    Start-Service -Name 'wuauserv' -ErrorAction SilentlyContinue

    $svcStates = @{}
    foreach ($s in $svcs) {
        $obj = Get-Service -Name $s -ErrorAction SilentlyContinue
        $svcStates[$s] = if ($obj) { [string]$obj.Status } else { 'Missing' }
    }
    $mb = [Math]::Round($freed / 1MB, 2)
    $changes = @((Write-Change -Type 'folder' -Target $target -Before "$($sz.fileCount) file(s)" -After "Removed $removed file(s) ($mb MB)"))
    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'clean_wu_cache' -Status 'ok' -Summary "Cleared $mb MB from Windows Update cache ($skipped skipped)" `
        -Data @{ removed = $removed; skippedCount = $skipped; services = $svcStates } -Messages @() `
        -Changed $changes -BytesFreed $freed -Undo $null -Risk 'caution' -NeedsAdmin $true
} catch {
    foreach ($s in $svcs) { Start-Service -Name $s -ErrorAction SilentlyContinue }
    Write-Result -Id 'clean_wu_cache' -Status 'fail' -Summary 'Windows Update cache cleanup failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
}
exit 0
