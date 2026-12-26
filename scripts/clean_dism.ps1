param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'clean_dism' -Status 'unsupported' -Summary 'DISM component store cleanup cannot be undone' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}

if (-not (Test-IsAdmin)) {
    Write-Result -Id 'clean_dism' -Status 'needs_admin' -Summary 'Admin required to analyze/clean WinSxS component store' `
        -Data @{} -Messages @('ADMIN-LOCKED') -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}

try {
    if ($Mode -eq 'Preview') {
        Write-Progress2 -Percent 25 -Text 'Analyzing WinSxS component store'
        $out = (& DISM /Online /Cleanup-Image /AnalyzeComponentStore 2>&1 | Out-String)
        $bytes = [int64]0
        if ($out -match 'Actual Size of Component Store\s*:\s*([0-9\.]+)\s*(GB|MB|KB)') {
            # Prefer reclaimable size if reported
        }
        $reclaimLine = ($out -split "`r?`n") | Where-Object { $_ -match 'Backups and Disabled Features|Reclaimable' } | Select-Object -First 1
        if ($reclaimLine -and $reclaimLine -match '([0-9\.]+)\s*(GB|MB|KB)') {
            $num = [double]$Matches[1]
            switch ($Matches[2].ToUpperInvariant()) {
                'GB' { $bytes = [int64]($num * 1GB) }
                'MB' { $bytes = [int64]($num * 1MB) }
                'KB' { $bytes = [int64]($num * 1KB) }
            }
        }
        $mb = [Math]::Round($bytes / 1MB, 1)
        $changes = @((Write-Change -Type 'command' -Target 'DISM /StartComponentCleanup' -Before "Reclaimable ~$mb MB" -After 'Remove superseded WinSxS components'))
        Write-Progress2 -Percent 100 -Text 'Preview ready'
        Write-Result -Id 'clean_dism' -Status 'ok' -Summary "Preview: ~$mb MB reclaimable in WinSxS component store" `
            -Data @{ rawMatch = [string]$reclaimLine } -Messages @() -Changed $changes -BytesFreed $bytes -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $beforeFree = [int64](Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'").FreeSpace
    Write-Progress2 -Percent 30 -Text 'Running DISM /StartComponentCleanup'
    $out = & DISM /Online /Cleanup-Image /StartComponentCleanup 2>&1
    $code = $LASTEXITCODE
    $afterFree = [int64](Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'").FreeSpace
    $freed = [int64][Math]::Max(0, $afterFree - $beforeFree)
    $mb = [Math]::Round($freed / 1MB, 1)
    $msgs = @($out | ForEach-Object { $_.ToString().Trim() } | Where-Object { $_ } | Select-Object -Last 10)
    $changes = @((Write-Change -Type 'command' -Target 'DISM /Online /Cleanup-Image /StartComponentCleanup' -Before 'previous' -After "exit=$code (~$mb MB freed)"))
    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'clean_dism' -Status $(if ($code -eq 0) { 'ok' } else { 'fail' }) `
        -Summary $(if ($code -eq 0) { "WinSxS component cleanup complete (~$mb MB freed)" } else { "DISM failed (exit $code)" }) `
        -Data @{ exitCode = $code } -Messages $msgs -Changed $changes -BytesFreed $freed -Undo $null -Risk 'caution' -NeedsAdmin $true
} catch {
    Write-Result -Id 'clean_dism' -Status 'fail' -Summary 'DISM component cleanup failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
}
exit 0
