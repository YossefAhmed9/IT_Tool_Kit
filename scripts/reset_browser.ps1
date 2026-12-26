param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$RemovePolicies = 'true',
    [string]$RemoveExtensions = 'false',
    [string]$UndoJson = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$doPolicies = ($RemovePolicies -eq 'true' -or $RemovePolicies -eq '1')
$doExts = ($RemoveExtensions -eq 'true' -or $RemoveExtensions -eq '1')

$policyKeys = @(
    'HKCU:\Software\Policies\Google\Chrome',
    'HKCU:\Software\Policies\Microsoft\Edge',
    'HKCU:\Software\Policies\Mozilla\Firefox'
)
if (Test-IsAdmin) {
    $policyKeys += @(
        'HKLM:\SOFTWARE\Policies\Google\Chrome',
        'HKLM:\SOFTWARE\Policies\Microsoft\Edge',
        'HKLM:\SOFTWARE\Policies\Mozilla\Firefox'
    )
}

$extDirs = @(
    @{ browser = 'chrome'; proc = 'chrome'; path = (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\Default\Extensions') },
    @{ browser = 'edge'; proc = 'msedge'; path = (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data\Default\Extensions') }
)

try {
    if ($Mode -eq 'Undo') {
        if ([string]::IsNullOrWhiteSpace($UndoJson)) {
            Write-Result -Id 'reset_browser' -Status 'fail' -Summary 'No undo snapshot provided for reset_browser' -Data @{} -Messages @() -Changed @() -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        $snap = $UndoJson | ConvertFrom-Json
        $changes = @()
        foreach ($entry in @($snap.policies)) {
            if (-not $entry.key) { continue }
            New-Item -Path $entry.key -Force | Out-Null
            foreach ($prop in $entry.values.PSObject.Properties) {
                Set-ItemProperty -Path $entry.key -Name $prop.Name -Value $prop.Value -ErrorAction SilentlyContinue
            }
            $changes += (Write-Change -Type 'registry' -Target $entry.key -Before 'removed' -After 'restored')
        }
        Write-Result -Id 'reset_browser' -Status 'ok' -Summary "Restored $($changes.Count) browser policy key(s)" `
            -Data @{} -Messages @('Note: removed extensions cannot be automatically restored.') -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $foundPolicies = @()
    foreach ($pk in $policyKeys) {
        if (Test-Path -LiteralPath $pk) {
            $props = Get-ItemProperty -Path $pk -ErrorAction SilentlyContinue
            $vals = @{}
            foreach ($p in $props.PSObject.Properties) {
                if ($p.Name -notlike 'PS*') { $vals[$p.Name] = $p.Value }
            }
            $foundPolicies += @{ key = $pk; values = $vals }
        }
    }

    $extCount = 0
    $extBytes = [int64]0
    foreach ($ed in $extDirs) {
        if (Test-Path -LiteralPath $ed.path) {
            $subs = @(Get-ChildItem -LiteralPath $ed.path -Directory -ErrorAction SilentlyContinue)
            $extCount += $subs.Count
            $extBytes += [int64](Get-FolderSizeSafe -Path $ed.path).bytes
        }
    }

    if ($Mode -eq 'Preview') {
        $changes = @()
        if ($doPolicies) {
            foreach ($fp in $foundPolicies) {
                $changes += (Write-Change -Type 'registry' -Target $fp.key -Before "$($fp.values.Count) value(s)" -After 'Remove policy key')
            }
        }
        if ($doExts) {
            $changes += (Write-Change -Type 'extensions' -Target 'Chrome/Edge Default\Extensions' -Before "$extCount extension(s)" -After 'Remove extensions')
        }
        Write-Result -Id 'reset_browser' -Status 'ok' -Summary "Preview: $($foundPolicies.Count) policy key(s), $extCount extension(s) found" `
            -Data @{ policyKeys = $foundPolicies.Count; extensions = $extCount; removePolicies = $doPolicies; removeExtensions = $doExts } `
            -Messages @() -Changed $changes -BytesFreed $(if ($doExts) { $extBytes } else { 0 }) -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    # Apply mode
    $changes = @()
    $msgs = @()
    $backupPolicies = @()
    $freed = [int64]0

    if ($doPolicies) {
        foreach ($fp in $foundPolicies) {
            $backupPolicies += $fp
            Remove-Item -Path $fp.key -Recurse -Force -ErrorAction SilentlyContinue
            $stillThere = Test-Path -LiteralPath $fp.key
            $changes += (Write-Change -Type 'registry' -Target $fp.key -Before "$($fp.values.Count) value(s)" -After $(if ($stillThere) { 'still present' } else { 'removed' }))
        }
    }

    if ($doExts) {
        foreach ($ed in $extDirs) {
            if (-not (Test-Path -LiteralPath $ed.path)) { continue }
            if (Get-Process -Name $ed.proc -ErrorAction SilentlyContinue) {
                $msgs += "Skipped $($ed.browser) extensions (browser running)"
                continue
            }
            $sz = Get-FolderSizeSafe -Path $ed.path
            if (-not (Test-ProtectedPath -Path $ed.path)) {
                Remove-Item -Path (Join-Path $ed.path '*') -Recurse -Force -ErrorAction SilentlyContinue
                $afterSz = Get-FolderSizeSafe -Path $ed.path
                $freed += [int64][Math]::Max(0, $sz.bytes - $afterSz.bytes)
                $changes += (Write-Change -Type 'extensions' -Target $ed.path -Before "$($sz.fileCount) file(s)" -After "$($afterSz.fileCount) file(s)")
            }
        }
    }

    $undoObj = if ($backupPolicies.Count -gt 0) { @{ policies = $backupPolicies } } else { $null }
    $remaining = @($policyKeys | Where-Object { $doPolicies -and (Test-Path -LiteralPath $_) }).Count
    Write-Result -Id 'reset_browser' -Status $(if ($remaining -eq 0) { 'ok' } else { 'warn' }) `
        -Summary $(if ($remaining -eq 0) { "Browser reset complete ($($backupPolicies.Count) policy key(s) removed)" } else { "$remaining policy key(s) could not be removed" }) `
        -Data @{ remainingPolicies = $remaining; removedPolicies = $backupPolicies.Count } -Messages $msgs `
        -Changed $changes -BytesFreed $freed -Undo $undoObj -Risk 'caution' -NeedsAdmin $false
} catch {
    Write-Result -Id 'reset_browser' -Status 'fail' -Summary 'Browser reset failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
}
exit 0
