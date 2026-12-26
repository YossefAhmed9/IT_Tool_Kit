param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$targets = @(
    'C:\Windows\ServiceProfiles\NetworkService\AppData\Local\Microsoft\Windows\DeliveryOptimization\Cache',
    'C:\Windows\SoftwareDistribution\DeliveryOptimization\Cache'
)

if ($Mode -eq 'Undo') {
    Write-Result -Id 'clean_delivery_opt' -Status 'unsupported' -Summary 'Deleted Delivery Optimization cache cannot be undone' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $true
    exit 0
}

try {
    $beforeBytes = [int64]0
    $fileCount = 0
    $skipped = 0
    $changes = @()
    foreach ($t in $targets) {
        $sz = Get-FolderSizeSafe -Path $t
        $beforeBytes += [int64]$sz.bytes
        $fileCount += [int]$sz.fileCount
        $skipped += [int]$sz.skippedCount
        if ($sz.exists) {
            $changes += (Write-Change -Type 'folder' -Target $t -Before "$($sz.fileCount) file(s) ($([Math]::Round($sz.bytes / 1MB, 2)) MB)" -After 'Clear Delivery Optimization cache')
        }
    }

    if ($Mode -eq 'Preview') {
        $mb = [Math]::Round($beforeBytes / 1MB, 2)
        $msgs = @()
        if (-not (Test-IsAdmin)) { $msgs += 'Run as Admin for full access to NetworkService Delivery Optimization cache.' }
        Write-Result -Id 'clean_delivery_opt' -Status 'ok' -Summary "Preview: $mb MB in Delivery Optimization cache" `
            -Data @{ fileCount = $fileCount; skippedCount = $skipped } -Messages $msgs `
            -Changed $changes -BytesFreed $beforeBytes -Undo $null -Risk 'safe' -NeedsAdmin $true
        exit 0
    }

    if (-not (Test-IsAdmin)) {
        Write-Result -Id 'clean_delivery_opt' -Status 'needs_admin' -Summary 'Administrator privileges required' `
            -Data @{} -Messages @('ADMIN-LOCKED') -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $true
        exit 0
    }

    Write-Progress2 -Percent 30 -Text 'Clearing Delivery Optimization cache'
    try {
        if (Get-Command 'Delete-DeliveryOptimizationCache' -ErrorAction SilentlyContinue) {
            Delete-DeliveryOptimizationCache -Force -ErrorAction SilentlyContinue | Out-Null
        }
    } catch {}

    foreach ($t in $targets) {
        if (-not (Test-Path -LiteralPath $t) -or (Test-ProtectedPath -Path $t)) { continue }
        foreach ($it in (Get-ChildItem -LiteralPath $t -Force -ErrorAction SilentlyContinue)) {
            if (Test-ProtectedPath -Path $it.FullName) { continue }
            try { Remove-Item -LiteralPath $it.FullName -Recurse -Force -ErrorAction Stop } catch { $skipped++ }
        }
    }

    $afterBytes = [int64]0
    foreach ($t in $targets) { $afterBytes += [int64](Get-FolderSizeSafe -Path $t).bytes }
    $freed = [int64][Math]::Max(0, $beforeBytes - $afterBytes)
    $mb = [Math]::Round($freed / 1MB, 2)
    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'clean_delivery_opt' -Status 'ok' -Summary "Cleared $mb MB from Delivery Optimization cache" `
        -Data @{ skippedCount = $skipped } -Messages @() -Changed $changes -BytesFreed $freed -Undo $null -Risk 'safe' -NeedsAdmin $true
} catch {
    Write-Result -Id 'clean_delivery_opt' -Status 'fail' -Summary 'Delivery Optimization cleanup failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $true
}
exit 0
