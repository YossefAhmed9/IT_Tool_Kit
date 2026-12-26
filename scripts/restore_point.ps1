$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

if (-not (Test-IsAdmin)) {
    Write-Result -Id 'restore_point' -Status 'needs_admin' -Summary 'Admin required to create restore point' -Data @{} -Messages @()
    exit 0
}

try {
    Checkpoint-Computer -Description 'ITToolkit' -RestorePointType 'MODIFY_SETTINGS' -ErrorAction Stop
    Write-Result -Id 'restore_point' -Status 'ok' -Summary 'Restore point created' -Data @{} -Messages @()
} catch {
    $msg = $_.Exception.Message
    if ($msg -match '24 hours' -or $msg -match 'frequency') {
        Write-Result -Id 'restore_point' -Status 'warn' -Summary 'RESTORE POINT SKIPPED (24h limit)' -Data @{ skipped24h = $true } -Messages @($msg)
    } else {
        Write-Result -Id 'restore_point' -Status 'fail' -Summary 'Restore point creation failed' -Data @{ skipped24h = $false } -Messages @($msg)
    }
}
exit 0
