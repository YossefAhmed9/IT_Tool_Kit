param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$spoolDir = 'C:\Windows\System32\spool\PRINTERS'

if ($Mode -eq 'Undo') {
    Write-Result -Id 'reset_spooler' -Status 'unsupported' -Summary 'Cleared print queue jobs cannot be restored' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}

try {
    $svc = Get-Service -Name 'Spooler' -ErrorAction SilentlyContinue
    $svcState = if ($svc) { [string]$svc.Status } else { 'Missing' }
    $sz = Get-FolderSizeSafe -Path $spoolDir
    $mb = [Math]::Round($sz.bytes / 1MB, 2)

    if ($Mode -eq 'Preview') {
        $changes = @(
            (Write-Change -Type 'service' -Target 'Spooler' -Before $svcState -After 'Stop & restart'),
            (Write-Change -Type 'folder' -Target $spoolDir -Before "$($sz.fileCount) queued file(s) ($mb MB)" -After 'Clear queue')
        )
        Write-Result -Id 'reset_spooler' -Status 'ok' -Summary "Preview: Spooler is $svcState, $($sz.fileCount) queued file(s) ($mb MB)" `
            -Data @{ serviceStatus = $svcState; queuedFiles = $sz.fileCount } -Messages @() `
            -Changed $changes -BytesFreed $sz.bytes -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if (-not (Test-IsAdmin)) {
        Write-Result -Id 'reset_spooler' -Status 'needs_admin' -Summary 'Administrator privileges required' `
            -Data @{} -Messages @('ADMIN-LOCKED') -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }
    if (Test-ProtectedPath -Path $spoolDir) {
        Write-Result -Id 'reset_spooler' -Status 'fail' -Summary "BLOCKED: protected path $spoolDir" -Data @{} -Messages @($spoolDir) -Changed @() -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    Write-Progress2 -Percent 25 -Text 'Stopping Print Spooler'
    Stop-Service -Name 'Spooler' -Force -ErrorAction SilentlyContinue
    Write-Progress2 -Percent 55 -Text 'Clearing print queue files'
    if (Test-Path -LiteralPath $spoolDir) {
        Remove-Item -Path (Join-Path $spoolDir '*') -Force -Recurse -ErrorAction SilentlyContinue
    }
    Write-Progress2 -Percent 80 -Text 'Starting Print Spooler'
    Start-Service -Name 'Spooler' -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500

    $afterSvc = Get-Service -Name 'Spooler' -ErrorAction SilentlyContinue
    $afterState = if ($afterSvc) { [string]$afterSvc.Status } else { 'Missing' }
    $afterSz = Get-FolderSizeSafe -Path $spoolDir
    $ok = ($afterState -eq 'Running' -and $afterSz.fileCount -eq 0)
    $changes = @(
        (Write-Change -Type 'service' -Target 'Spooler' -Before $svcState -After $afterState),
        (Write-Change -Type 'folder' -Target $spoolDir -Before "$($sz.fileCount) file(s)" -After "$($afterSz.fileCount) file(s)")
    )
    Write-Progress2 -Percent 100 -Text 'Verified'
    Write-Result -Id 'reset_spooler' -Status $(if ($ok) { 'ok' } else { 'warn' }) `
        -Summary $(if ($ok) { "Spooler running & queue empty ($mb MB cleared)" } else { "Spooler=$afterState, remaining files=$($afterSz.fileCount)" }) `
        -Data @{ serviceStatus = $afterState; remainingFiles = $afterSz.fileCount } -Messages @() `
        -Changed $changes -BytesFreed ([int64][Math]::Max(0, $sz.bytes - $afterSz.bytes)) -Undo $null -Risk 'caution' -NeedsAdmin $true
} catch {
    Start-Service -Name 'Spooler' -ErrorAction SilentlyContinue
    Write-Result -Id 'reset_spooler' -Status 'fail' -Summary 'Print Spooler reset failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
}
exit 0
