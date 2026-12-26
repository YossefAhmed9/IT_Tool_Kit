param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [int]$MinAgeDays = 60,
    [string]$Allowlist = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'clean_old_profiles' -Status 'unsupported' -Summary 'Deleted user profiles cannot be undone' `
        -Data @{} -Messages @('A restore point is created before Apply.') -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
    exit 0
}

try {
    # Build protected usernames list
    $protectedNames = @($env:USERNAME, 'Administrator', 'DefaultAccount', 'Guest', 'WDAGUtilityAccount', 'Public', 'Default', 'Default User', 'All Users')
    try {
        $cfgPath = Join-Path (Get-ToolkitRoot) 'catalog\cleanup_protected_paths.json'
        if (Test-Path -LiteralPath $cfgPath) {
            $cfg = Get-Content -LiteralPath $cfgPath -Raw | ConvertFrom-Json
            if ($cfg -and $cfg.protectedUsers) { $protectedNames += @($cfg.protectedUsers) }
        }
    } catch {}
    try {
        $admins = Get-LocalGroupMember -Group 'Administrators' -ErrorAction SilentlyContinue
        foreach ($adm in $admins) {
            $leaf = ($adm.Name -split '\\')[-1]
            if ($leaf) { $protectedNames += $leaf }
        }
    } catch {}
    if (-not [string]::IsNullOrWhiteSpace($Allowlist)) {
        foreach ($a in ($Allowlist -split ',')) {
            $tr = $a.Trim()
            if ($tr) { $protectedNames += $tr }
        }
    }
    $protectedSet = @($protectedNames | Where-Object { $_ } | ForEach-Object { $_.ToLowerInvariant() } | Select-Object -Unique)

    $cutoff = (Get-Date).AddDays(-[Math]::Max(1, $MinAgeDays))
    $profiles = @(Get-CimInstance Win32_UserProfile -ErrorAction SilentlyContinue | Where-Object { -not $_.Special -and -not $_.Loaded })
    $eligible = @()
    $totalBytes = [int64]0
    $changes = @()

    foreach ($prof in $profiles) {
        $lp = [string]$prof.LocalPath
        if (-not $lp) { continue }
        $acct = (Split-Path -Leaf $lp).ToLowerInvariant()
        if ($protectedSet -contains $acct) { continue }

        $lastUse = $prof.LastUseTime
        if (-not $lastUse) {
            $nt = Join-Path $lp 'NTUSER.DAT'
            if (Test-Path -LiteralPath $nt) {
                try { $lastUse = (Get-Item -LiteralPath $nt -Force -ErrorAction Stop).LastWriteTime } catch {}
            }
        }
        if (-not $lastUse -or $lastUse -ge $cutoff) { continue }

        $sz = Get-FolderSizeSafe -Path $lp
        $eligible += @{ profile = $prof; path = $lp; lastUse = $lastUse.ToString('yyyy-MM-dd'); bytes = [int64]$sz.bytes }
        $totalBytes += [int64]$sz.bytes
        $changes += (Write-Change -Type 'profile' -Target $lp -Before "Last used $($lastUse.ToString('yyyy-MM-dd')), $([Math]::Round($sz.bytes / 1MB, 1)) MB" -After $(if ($Mode -eq 'Preview') { 'Will remove profile' } else { 'Removed profile' }))
    }

    if ($Mode -eq 'Preview') {
        $mb = [Math]::Round($totalBytes / 1MB, 1)
        Write-Result -Id 'clean_old_profiles' -Status 'ok' -Summary "Preview: $($eligible.Count) stale profile(s) older than ${MinAgeDays}d (~${mb} MB)" `
            -Data @{ count = $eligible.Count; minAgeDays = $MinAgeDays } -Messages @() `
            -Changed $changes -BytesFreed $totalBytes -Undo $null -Risk 'destructive' -NeedsAdmin $true
        exit 0
    }

    if (-not (Test-IsAdmin)) {
        Write-Result -Id 'clean_old_profiles' -Status 'needs_admin' -Summary 'Administrator privileges required' `
            -Data @{} -Messages @('ADMIN-LOCKED') -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
        exit 0
    }

    $freed = [int64]0
    $removed = 0
    $msgs = @()
    foreach ($e in $eligible) {
        try {
            Remove-CimInstance -InputObject $e.profile -ErrorAction Stop
            $freed += [int64]$e.bytes
            $removed++
        } catch {
            $msgs += "Failed removing $($e.path): $($_.Exception.Message)"
        }
    }
    $mb = [Math]::Round($freed / 1MB, 1)
    Write-Result -Id 'clean_old_profiles' -Status 'ok' -Summary "Removed $removed stale profile(s) (~${mb} MB freed)" `
        -Data @{ removed = $removed; minAgeDays = $MinAgeDays } -Messages $msgs `
        -Changed $changes -BytesFreed $freed -Undo $null -Risk 'destructive' -NeedsAdmin $true
} catch {
    Write-Result -Id 'clean_old_profiles' -Status 'fail' -Summary 'Old profile cleanup failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'destructive' -NeedsAdmin $true
}
exit 0
