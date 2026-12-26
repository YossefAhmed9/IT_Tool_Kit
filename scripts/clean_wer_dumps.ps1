param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$targets = @(
    'C:\ProgramData\Microsoft\Windows\WER\ReportArchive',
    'C:\ProgramData\Microsoft\Windows\WER\ReportQueue',
    'C:\ProgramData\Microsoft\Windows\WER\Temp',
    (Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\WER\ReportArchive'),
    (Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\WER\ReportQueue'),
    'C:\Windows\Minidump',
    'C:\Windows\MEMORY.DMP'
)

if ($Mode -eq 'Undo') {
    Write-Result -Id 'clean_wer_dumps' -Status 'unsupported' -Summary 'Deleted WER reports and crash dumps cannot be undone' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $true
    exit 0
}

try {
    $totalBytes = [int64]0
    $fileCount = 0
    $skipped = 0
    $changes = @()

    foreach ($t in $targets) {
        if (-not (Test-Path -LiteralPath $t) -or (Test-ProtectedPath -Path $t)) { continue }
        $sz = Get-FolderSizeSafe -Path $t
        if ($Mode -eq 'Preview') {
            $totalBytes += [int64]$sz.bytes
            $fileCount += [int]$sz.fileCount
            $skipped += [int]$sz.skippedCount
            $changes += (Write-Change -Type 'path' -Target $t -Before "$($sz.fileCount) file(s) ($([Math]::Round($sz.bytes / 1MB, 2)) MB)" -After 'Will remove')
        }
    }

    if ($Mode -eq 'Preview') {
        $mb = [Math]::Round($totalBytes / 1MB, 2)
        Write-Result -Id 'clean_wer_dumps' -Status 'ok' -Summary "Preview: $fileCount WER/dump file(s) ($mb MB)" `
            -Data @{ fileCount = $fileCount; skippedCount = $skipped } -Messages @() `
            -Changed $changes -BytesFreed $totalBytes -Undo $null -Risk 'safe' -NeedsAdmin $true
        exit 0
    }

    if (-not (Test-IsAdmin)) {
        Write-Result -Id 'clean_wer_dumps' -Status 'needs_admin' -Summary 'Administrator privileges required' `
            -Data @{} -Messages @('ADMIN-LOCKED') -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $true
        exit 0
    }

    Write-Progress2 -Percent 30 -Text 'Removing WER reports and crash dumps'
    foreach ($t in $targets) {
        if (-not (Test-Path -LiteralPath $t) -or (Test-ProtectedPath -Path $t)) { continue }
        $it = Get-Item -LiteralPath $t -Force -ErrorAction SilentlyContinue
        if (-not $it) { continue }
        if (-not $it.PSIsContainer) {
            $len = [int64]$it.Length
            try {
                Remove-Item -LiteralPath $t -Force -ErrorAction Stop
                $totalBytes += $len; $fileCount++
                $changes += (Write-Change -Type 'file' -Target $t -Before "$([Math]::Round($len / 1MB, 2)) MB" -After 'Deleted')
            } catch { $skipped++ }
        } else {
            foreach ($child in (Get-ChildItem -LiteralPath $t -Force -ErrorAction SilentlyContinue)) {
                if (Test-ProtectedPath -Path $child.FullName) { $skipped++; continue }
                $csz = Get-FolderSizeSafe -Path $child.FullName
                try {
                    Remove-Item -LiteralPath $child.FullName -Recurse -Force -ErrorAction Stop
                    $totalBytes += [int64]$csz.bytes; $fileCount += [int]$csz.fileCount
                } catch { $skipped++ }
            }
            $changes += (Write-Change -Type 'folder' -Target $t -Before 'Contents' -After 'Cleaned')
        }
    }

    $mb = [Math]::Round($totalBytes / 1MB, 2)
    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'clean_wer_dumps' -Status 'ok' -Summary "Cleared $fileCount WER/dump file(s) ($mb MB freed, $skipped skipped)" `
        -Data @{ fileCount = $fileCount; skippedCount = $skipped } -Messages @() `
        -Changed $changes -BytesFreed $totalBytes -Undo $null -Risk 'safe' -NeedsAdmin $true
} catch {
    Write-Result -Id 'clean_wer_dumps' -Status 'fail' -Summary 'WER/dump cleanup failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $true
}
exit 0
