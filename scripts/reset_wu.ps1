param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$UndoJson = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$svcs = @('wuauserv', 'bits', 'cryptsvc')
$sdPath = 'C:\Windows\SoftwareDistribution'
$catPath = 'C:\Windows\System32\catroot2'

try {
    if ($Mode -eq 'Preview') {
        Write-Progress2 -Percent 20 -Text 'Inspecting Windows Update services and cache folders'
        $svcStates = @{}
        foreach ($s in $svcs) {
            $obj = Get-Service -Name $s -ErrorAction SilentlyContinue
            $svcStates[$s] = if ($obj) { [string]$obj.Status } else { 'Missing' }
        }
        $sdSize = Get-FolderSizeSafe -Path $sdPath
        $catSize = Get-FolderSizeSafe -Path $catPath
        $totalBytes = [int64]($sdSize.bytes + $catSize.bytes)
        $totalMb = [Math]::Round($totalBytes / 1MB, 1)

        $changes = @(
            (Write-Change -Type 'service' -Target 'wuauserv,bits,cryptsvc' -Before 'running/current' -After 'stop, rename caches, start'),
            (Write-Change -Type 'folder' -Target $sdPath -Before "$($sdSize.fileCount) files ($([Math]::Round($sdSize.bytes / 1MB, 1)) MB)" -After 'Rename to SoftwareDistribution.old.<timestamp>'),
            (Write-Change -Type 'folder' -Target $catPath -Before "$($catSize.fileCount) files ($([Math]::Round($catSize.bytes / 1MB, 1)) MB)" -After 'Rename to catroot2.old.<timestamp>')
        )
        Write-Progress2 -Percent 100 -Text 'Preview ready'
        Write-Result -Id 'wu_reset' -Status 'ok' -Summary "Preview: will reset Windows Update caches (~${totalMb} MB)" `
            -Data @{
                services                  = $svcStates
                softwareDistributionBytes = [int64]$sdSize.bytes
                catroot2Bytes             = [int64]$catSize.bytes
                skippedFiles              = ($sdSize.skippedCount + $catSize.skippedCount)
            } `
            -Messages @("Estimated cache size: ${totalMb} MB") `
            -Changed $changes -BytesFreed $totalBytes -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if (-not (Test-IsAdmin)) {
        Write-Result -Id 'wu_reset' -Status 'needs_admin' -Summary 'Administrator privileges required' `
            -Data @{} -Messages @('ADMIN-LOCKED') -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Mode -eq 'Undo') {
        if ([string]::IsNullOrWhiteSpace($UndoJson)) {
            Write-Result -Id 'wu_reset' -Status 'fail' -Summary 'No undo snapshot provided for wu_reset' -Data @{} -Messages @('Missing UndoJson') -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $undoData = $UndoJson | ConvertFrom-Json
        $changes = @()
        Write-Progress2 -Percent 20 -Text 'Stopping Windows Update services'
        foreach ($s in $svcs) { Stop-Service -Name $s -Force -ErrorAction SilentlyContinue }
        if ($undoData.softwareDistributionOld -and (Test-Path -LiteralPath $undoData.softwareDistributionOld)) {
            if (Test-Path -LiteralPath $sdPath) { Remove-Item -LiteralPath $sdPath -Recurse -Force -ErrorAction SilentlyContinue }
            Rename-Item -LiteralPath $undoData.softwareDistributionOld -NewName 'SoftwareDistribution' -Force
            $changes += (Write-Change -Type 'folder' -Target $sdPath -Before $undoData.softwareDistributionOld -After $sdPath)
        }
        if ($undoData.catroot2Old -and (Test-Path -LiteralPath $undoData.catroot2Old)) {
            if (Test-Path -LiteralPath $catPath) { Remove-Item -LiteralPath $catPath -Recurse -Force -ErrorAction SilentlyContinue }
            Rename-Item -LiteralPath $undoData.catroot2Old -NewName 'catroot2' -Force
            $changes += (Write-Change -Type 'folder' -Target $catPath -Before $undoData.catroot2Old -After $catPath)
        }
        foreach ($s in $svcs) { Start-Service -Name $s -ErrorAction SilentlyContinue }
        Write-Progress2 -Percent 100 -Text 'Undo completed'
        Write-Result -Id 'wu_reset' -Status 'ok' -Summary 'Restored previous Windows Update cache folders' -Data @{ action = 'wu_reset' } -Messages @('Previous cache folders restored.') -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    # Apply mode
    $stamp = Get-Date -Format 'yyyyMMddHHmmss'
    $sdOld = ''
    $catOld = ''
    $changes = @()
    $bytesMoved = [int64]0

    Write-Progress2 -Percent 20 -Text 'Stopping wuauserv, bits, cryptsvc'
    foreach ($s in $svcs) { Stop-Service -Name $s -Force -ErrorAction SilentlyContinue }

    Write-Progress2 -Percent 55 -Text 'Renaming SoftwareDistribution and catroot2'
    if (Test-Path -LiteralPath $sdPath) {
        $sdSz = Get-FolderSizeSafe -Path $sdPath
        $bytesMoved += [int64]$sdSz.bytes
        $sdOld = "$sdPath.old.$stamp"
        Rename-Item -LiteralPath $sdPath -NewName "SoftwareDistribution.old.$stamp" -Force -ErrorAction Stop
        $changes += (Write-Change -Type 'folder' -Target $sdPath -Before $sdPath -After $sdOld)
    }
    if (Test-Path -LiteralPath $catPath) {
        $catSz = Get-FolderSizeSafe -Path $catPath
        $bytesMoved += [int64]$catSz.bytes
        $catOld = "$catPath.old.$stamp"
        Rename-Item -LiteralPath $catPath -NewName "catroot2.old.$stamp" -Force -ErrorAction Stop
        $changes += (Write-Change -Type 'folder' -Target $catPath -Before $catPath -After $catOld)
    }

    Write-Progress2 -Percent 85 -Text 'Starting wuauserv, bits, cryptsvc'
    foreach ($s in $svcs) { Start-Service -Name $s -ErrorAction SilentlyContinue }

    $undoObj = @{ softwareDistributionOld = $sdOld; catroot2Old = $catOld }
    Write-Progress2 -Percent 100 -Text 'Completed'
    Write-Result -Id 'wu_reset' -Status 'ok' -Summary 'Windows Update components reset' -Data @{ action = 'wu_reset' } `
        -Messages @('SoftwareDistribution and catroot2 renamed and services restarted.') `
        -Changed $changes -BytesFreed $bytesMoved -Undo $undoObj -Risk 'caution' -NeedsAdmin $true
} catch {
    foreach ($s in $svcs) { Start-Service -Name $s -ErrorAction SilentlyContinue }
    Write-Result -Id 'wu_reset' -Status 'fail' -Summary 'Windows Update reset failed' -Data @{} -Messages @($_.Exception.Message) -Changed @() -Risk 'caution' -NeedsAdmin $true
}
exit 0
