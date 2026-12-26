param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$TargetIds = '',
    [string]$UndoJson = '',
    [string]$TestHivePrefix = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$isTestMode = $false
if (-not [string]::IsNullOrWhiteSpace($TestHivePrefix)) {
    if ($TestHivePrefix -notmatch '^HKCU:\\Software\\ITToolkit_Test_[A-Za-z0-9_-]+$') {
        Write-Result -Id 'internals_policy_unlock' -Status 'fail' -Summary 'Invalid TestHivePrefix (must match HKCU:\Software\ITToolkit_Test_*)' `
            -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }
    $isTestMode = $true
}

$isAdmin = Test-IsAdmin

function Resolve-PolicyPath {
    param([string]$LogicalPath)
    if (-not $isTestMode) { return $LogicalPath }
    if ($LogicalPath.StartsWith('HKCU:\', [System.StringComparison]::OrdinalIgnoreCase)) {
        return "$TestHivePrefix\HKCU\" + $LogicalPath.Substring(6)
    }
    if ($LogicalPath.StartsWith('HKLM:\', [System.StringComparison]::OrdinalIgnoreCase)) {
        return "$TestHivePrefix\HKLM\" + $LogicalPath.Substring(6)
    }
    return $LogicalPath
}

$rules = @(
    @{ id = 'hkcu_taskmgr';      label = 'Task Manager disabled (User)';              scope = 'HKCU'; path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\System';     name = 'DisableTaskMgr';             check = 'nonzero';  tag = 'RESTRICTED' },
    @{ id = 'hklm_taskmgr';      label = 'Task Manager disabled (Machine)';           scope = 'HKLM'; path = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System';     name = 'DisableTaskMgr';             check = 'nonzero';  tag = 'RESTRICTED' },
    @{ id = 'hkcu_regedit';      label = 'Registry Editor disabled (User)';           scope = 'HKCU'; path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\System';     name = 'DisableRegistryTools';       check = 'nonzero';  tag = 'RESTRICTED' },
    @{ id = 'hklm_regedit';      label = 'Registry Editor disabled (Machine)';        scope = 'HKLM'; path = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System';     name = 'DisableRegistryTools';       check = 'nonzero';  tag = 'RESTRICTED' },
    @{ id = 'hkcu_cmd';          label = 'Command Prompt disabled (User)';            scope = 'HKCU'; path = 'HKCU:\Software\Policies\Microsoft\Windows\System';                    name = 'DisableCMD';                 check = 'nonzero';  tag = 'RESTRICTED' },
    @{ id = 'hklm_cmd';          label = 'Command Prompt disabled (Machine)';         scope = 'HKLM'; path = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\System';                    name = 'DisableCMD';                 check = 'nonzero';  tag = 'RESTRICTED' },
    @{ id = 'hkcu_ctrlpanel';    label = 'Control Panel / Settings hidden (User)';    scope = 'HKCU'; path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer';   name = 'NoControlPanel';             check = 'nonzero';  tag = 'RESTRICTED' },
    @{ id = 'hkcu_run';          label = 'Run dialog disabled (User)';                scope = 'HKCU'; path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer';   name = 'NoRun';                      check = 'nonzero';  tag = 'RESTRICTED' },
    @{ id = 'hkcu_folderopts';   label = 'Folder Options disabled (User)';            scope = 'HKCU'; path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer';   name = 'NoFolderOptions';            check = 'nonzero';  tag = 'RESTRICTED' },
    @{ id = 'hkcu_ctxmenu';      label = 'Right-click context menu disabled (User)';  scope = 'HKCU'; path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer';   name = 'NoViewContextMenu';          check = 'nonzero';  tag = 'RESTRICTED' },
    @{ id = 'hkcu_nodrives';     label = 'Drives hidden in Explorer (User)';          scope = 'HKCU'; path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer';   name = 'NoDrives';                   check = 'nonzero';  tag = 'RESTRICTED' },
    @{ id = 'hkcu_wu_access';    label = 'Windows Update access disabled (User)';     scope = 'HKCU'; path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\WindowsUpdate'; name = 'DisableWindowsUpdateAccess'; check = 'nonzero';  tag = 'RESTRICTED' },
    @{ id = 'hklm_wu_access';    label = 'Windows Update access disabled (Machine)';  scope = 'HKLM'; path = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate';             name = 'DisableWindowsUpdateAccess'; check = 'nonzero';  tag = 'RESTRICTED' },
    @{ id = 'hklm_wu_noauto';    label = 'Windows Automatic Updates disabled';        scope = 'HKLM'; path = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU';          name = 'NoAutoUpdate';               check = 'eq1';      tag = 'RESTRICTED' },
    @{ id = 'hklm_defender_off'; label = 'Microsoft Defender disabled by policy';     scope = 'HKLM'; path = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows Defender';                  name = 'DisableAntiSpyware';         check = 'eq1';      tag = 'RESTRICTED' },
    @{ id = 'ifeo_taskmgr';      label = 'IFEO Debugger hijack: taskmgr.exe';         scope = 'HKLM'; path = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe';    name = 'Debugger'; check = 'nonempty'; tag = 'HIJACKED' },
    @{ id = 'ifeo_regedit';      label = 'IFEO Debugger hijack: regedit.exe';         scope = 'HKLM'; path = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\regedit.exe';    name = 'Debugger'; check = 'nonempty'; tag = 'HIJACKED' },
    @{ id = 'ifeo_cmd';          label = 'IFEO Debugger hijack: cmd.exe';             scope = 'HKLM'; path = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\cmd.exe';        name = 'Debugger'; check = 'nonempty'; tag = 'HIJACKED' },
    @{ id = 'ifeo_powershell';   label = 'IFEO Debugger hijack: powershell.exe';      scope = 'HKLM'; path = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\powershell.exe'; name = 'Debugger'; check = 'nonempty'; tag = 'HIJACKED' },
    @{ id = 'ifeo_msconfig';     label = 'IFEO Debugger hijack: msconfig.exe';        scope = 'HKLM'; path = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\msconfig.exe';   name = 'Debugger'; check = 'nonempty'; tag = 'HIJACKED' },
    @{ id = 'ifeo_mmc';          label = 'IFEO Debugger hijack: mmc.exe';             scope = 'HKLM'; path = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\mmc.exe';        name = 'Debugger'; check = 'nonempty'; tag = 'HIJACKED' },
    @{ id = 'ifeo_explorer';     label = 'IFEO Debugger hijack: explorer.exe';        scope = 'HKLM'; path = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\explorer.exe';   name = 'Debugger'; check = 'nonempty'; tag = 'HIJACKED' }
)

function Get-EvaluatedRules {
    $evaluated = @()
    foreach ($r in $rules) {
        $realPath = Resolve-PolicyPath -LogicalPath $r.path
        $restricted = $false
        $val = $null
        $kind = ''
        if (Test-Path -LiteralPath $realPath) {
            try {
                $keyObj = Get-Item -LiteralPath $realPath -ErrorAction Stop
                $names = @($keyObj.GetValueNames())
                if ($names -contains $r.name) {
                    $rawVal = $keyObj.GetValue($r.name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
                    $kind = $keyObj.GetValueKind($r.name).ToString()
                    $val = $rawVal
                    if ($r.check -eq 'nonzero') {
                        try { $restricted = ([int64]$rawVal -ne 0) } catch { $restricted = (-not [string]::IsNullOrWhiteSpace([string]$rawVal)) }
                    } elseif ($r.check -eq 'eq1') {
                        try { $restricted = ([int64]$rawVal -eq 1) } catch { $restricted = $false }
                    } elseif ($r.check -eq 'nonempty') {
                        $restricted = (-not [string]::IsNullOrWhiteSpace([string]$rawVal))
                    }
                }
            } catch {}
        }
        $evaluated += [ordered]@{
            id         = $r.id
            label      = $r.label
            scope      = $r.scope
            path       = $realPath
            name       = $r.name
            restricted = [bool]$restricted
            statusTag  = if ($restricted) { $r.tag } else { 'CLEAN' }
            value      = if ($restricted) { $val } else { $null }
            kind       = if ($restricted) { $kind } else { '' }
            needsAdmin = ($r.scope -eq 'HKLM' -and -not $isTestMode)
        }
    }
    return @($evaluated)
}

try {
    if ($Mode -eq 'Undo') {
        if ([string]::IsNullOrWhiteSpace($UndoJson)) {
            Write-Result -Id 'internals_policy_unlock' -Status 'fail' -Summary 'UndoJson is required to restore policies' `
                -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        $undoObj = $UndoJson | ConvertFrom-Json
        $entries = @($undoObj.entries)
        $changes = @()
        $msgs = @()
        $skippedAdmin = @()

        foreach ($en in $entries) {
            if ($null -eq $en -or -not $en.path -or -not $en.name) { continue }
            $p = [string]$en.path
            $needsAdm = $p.StartsWith('HKLM:\', [System.StringComparison]::OrdinalIgnoreCase)
            if ($needsAdm -and -not $isAdmin) {
                $skippedAdmin += "$p\$($en.name)"
                continue
            }
            if (-not (Test-Path -LiteralPath $p)) {
                New-Item -Path $p -Force | Out-Null
            }
            $kind = if ($en.kind) { [string]$en.kind } else { 'String' }
            $valToWrite = switch ($kind) {
                'DWord' { [int]$en.value }
                'QWord' { [int64]$en.value }
                default { [string]$en.value }
            }
            New-ItemProperty -LiteralPath $p -Name ([string]$en.name) -Value $valToWrite -PropertyType $kind -Force | Out-Null
            $changes += (Write-Change -Type 'registry' -Target "$p\$($en.name)" -Before 'removed' -After ([string]$valToWrite))
        }

        if ($changes.Count -eq 0 -and $skippedAdmin.Count -gt 0) {
            Write-Result -Id 'internals_policy_unlock' -Status 'needs_admin' `
                -Summary "Administrator privileges required to restore $($skippedAdmin.Count) HKLM policy value(s)" `
                -Data @{ restored = 0; skippedAdmin = $skippedAdmin.Count } `
                -Messages @($skippedAdmin) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $st = if ($skippedAdmin.Count -gt 0) { 'warn' } else { 'ok' }
        Write-Result -Id 'internals_policy_unlock' -Status $st `
            -Summary "Restored $($changes.Count) policy value(s) from undo snapshot" `
            -Data @{ restored = $changes.Count; skippedAdmin = $skippedAdmin.Count } `
            -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $evaluated = @(Get-EvaluatedRules)
    $restricted = @($evaluated | Where-Object { $_.restricted })

    if ($Mode -eq 'Preview') {
        $planned = @()
        foreach ($item in $restricted) {
            $planned += (Write-Change -Type 'registry' -Target "$($item.path)\$($item.name)" -Before ([string]$item.value) -After 'remove (unlock)')
        }
        $st = if ($restricted.Count -gt 0) { 'warn' } else { 'ok' }
        $sum = if ($restricted.Count -gt 0) {
            "Detected $($restricted.Count) active Windows restriction(s) / hijack(s)"
        } else {
            'No active Windows restrictions or IFEO hijacks detected'
        }
        Write-Result -Id 'internals_policy_unlock' -Status $st -Summary $sum `
            -Data @{
                totalRules      = $evaluated.Count
                restrictedCount = $restricted.Count
                isAdmin         = $isAdmin
                rules           = @($evaluated)
            } -Messages @() -Changed $planned -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    # Apply mode
    $filterSet = @()
    if (-not [string]::IsNullOrWhiteSpace($TargetIds)) {
        $filterSet = @($TargetIds -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    }
    $targets = if ($filterSet.Count -gt 0) {
        @($restricted | Where-Object { $filterSet -contains $_.id })
    } else {
        @($restricted)
    }

    if ($targets.Count -eq 0) {
        Write-Result -Id 'internals_policy_unlock' -Status 'ok' -Summary 'No active Windows restrictions detected' `
            -Data @{ unlocked = 0; skippedAdmin = 0 } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $changes = @()
    $undoEntries = @()
    $skippedAdmin = @()
    $msgs = @()

    foreach ($t in $targets) {
        if ($t.scope -eq 'HKLM' -and -not $isAdmin -and -not $isTestMode) {
            $skippedAdmin += $t.id
            $msgs += "Skipped $($t.id) (requires Administrator privileges)."
            continue
        }
        Remove-ItemProperty -LiteralPath $t.path -Name $t.name -Force
        $undoEntries += [ordered]@{
            id    = $t.id
            path  = $t.path
            name  = $t.name
            kind  = $t.kind
            value = $t.value
        }
        $changes += (Write-Change -Type 'registry' -Target "$($t.path)\$($t.name)" -Before ([string]$t.value) -After 'removed')
    }

    if ($changes.Count -eq 0 -and $skippedAdmin.Count -gt 0) {
        Write-Result -Id 'internals_policy_unlock' -Status 'needs_admin' `
            -Summary "Administrator privileges required to unlock $($skippedAdmin.Count) HKLM restriction(s)" `
            -Data @{ unlocked = 0; skippedAdmin = $skippedAdmin.Count } `
            -Messages @($msgs) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $undoObj = @{ entries = @($undoEntries) }
    $st = if ($skippedAdmin.Count -gt 0) { 'warn' } else { 'ok' }
    $sum = "Unlocked $($changes.Count) Windows restriction(s)" + $(if ($skippedAdmin.Count -gt 0) { " ($($skippedAdmin.Count) HKLM skipped - elevate to unlock)" } else { '' })
    Write-Result -Id 'internals_policy_unlock' -Status $st -Summary $sum `
        -Data @{ unlocked = $changes.Count; skippedAdmin = $skippedAdmin.Count } `
        -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $undoObj -Risk 'caution' -NeedsAdmin $false
} catch {
    Write-Result -Id 'internals_policy_unlock' -Status 'fail' -Summary 'Policy unlock operation failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
}
exit 0
