param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$target = 'C:\Windows.old'

if ($Mode -eq 'Undo') {
    Write-Result -Id 'clean_winold' -Status 'unsupported' -Summary 'Deleted Windows.old cannot be undone' `
        -Data @{} -Messages @('Removing Windows.old permanently removes the previous Windows rollback option.') -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
    exit 0
}

try {
    if (-not (Test-Path -LiteralPath $target)) {
        Write-Result -Id 'clean_winold' -Status 'ok' -Summary 'Windows.old not present (0 B)' `
            -Data @{ exists = $false } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
        exit 0
    }

    $sz = Get-FolderSizeSafe -Path $target
    $mb = [Math]::Round($sz.bytes / 1MB, 1)
    $changes = @((Write-Change -Type 'folder' -Target $target -Before "$($sz.fileCount) file(s) ($mb MB)" -After $(if ($Mode -eq 'Preview') { 'Will permanently remove' } else { 'Removed' })))

    if ($Mode -eq 'Preview') {
        Write-Result -Id 'clean_winold' -Status 'ok' -Summary "Preview: Windows.old is $mb MB (permanent removal)" `
            -Data @{ exists = $true; fileCount = $sz.fileCount; skippedCount = $sz.skippedCount } `
            -Messages @('Removing Windows.old prevents rolling back to the previous Windows installation.') `
            -Changed $changes -BytesFreed $sz.bytes -Undo $null -Risk 'destructive' -NeedsAdmin $true
        exit 0
    }

    if (-not (Test-IsAdmin)) {
        Write-Result -Id 'clean_winold' -Status 'needs_admin' -Summary 'Administrator privileges required' `
            -Data @{} -Messages @('ADMIN-LOCKED') -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
        exit 0
    }

    Write-Progress2 -Percent 25 -Text 'Taking ownership of C:\Windows.old'
    & takeown /F $target /R /A /D Y 2>&1 | Out-Null
    Write-Progress2 -Percent 50 -Text 'Granting Administrators permission'
    & icacls $target /grant 'Administrators:F' /T /C /Q 2>&1 | Out-Null
    Write-Progress2 -Percent 75 -Text 'Removing C:\Windows.old'
    Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction Stop

    $stillExists = Test-Path -LiteralPath $target
    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'clean_winold' -Status $(if ($stillExists) { 'warn' } else { 'ok' }) `
        -Summary $(if ($stillExists) { 'Windows.old partially removed (some files remain)' } else { "Removed Windows.old ($mb MB freed)" }) `
        -Data @{ existsAfter = $stillExists } -Messages @() `
        -Changed $changes -BytesFreed $(if ($stillExists) { 0 } else { $sz.bytes }) -Undo $null -Risk 'destructive' -NeedsAdmin $true
} catch {
    Write-Result -Id 'clean_winold' -Status 'fail' -Summary 'Windows.old cleanup failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
}
exit 0
