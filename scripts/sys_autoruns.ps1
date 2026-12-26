param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$ItemId = '',
    [ValidateSet('List', 'Disable', 'Enable')]
    [string]$Operation = 'List',
    [string]$TestRunKeyPath = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'internals_autoruns' -Status 'unsupported' -Summary 'Use Enable/Disable operations to toggle autoruns entries' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
    exit 0
}

$isTestMode = $false
if (-not [string]::IsNullOrWhiteSpace($TestRunKeyPath)) {
    if ($TestRunKeyPath -notmatch '^HKCU:\\Software\\ITToolkit_Test_[A-Za-z0-9_-]+$') {
        Write-Result -Id 'internals_autoruns' -Status 'fail' -Summary 'Invalid TestRunKeyPath (must match HKCU:\Software\ITToolkit_Test_*)' `
            -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }
    $isTestMode = $true
}

$isAdmin = Test-IsAdmin

function Get-TargetExeFromCommand {
    param([string]$Cmd)
    if ([string]::IsNullOrWhiteSpace($Cmd)) { return '' }
    $trimmed = $Cmd.Trim()
    if ($trimmed.StartsWith('"')) {
        $endQuote = $trimmed.IndexOf('"', 1)
        if ($endQuote -gt 1) {
            return [Environment]::ExpandEnvironmentVariables($trimmed.Substring(1, $endQuote - 1))
        }
    }
    $firstToken = ($trimmed -split '\s+')[0]
    if (-not $firstToken) { return '' }
    return [Environment]::ExpandEnvironmentVariables($firstToken)
}

function Test-SuspiciousCommand {
    param([string]$Cmd)
    if ([string]::IsNullOrWhiteSpace($Cmd)) { return $false }
    if ($Cmd -match '(?i)powershell(?:\.exe)?\s+.*(?:-enc|-encodedcommand)\b') { return $true }
    if ($Cmd -match '(?i)(?:mshta|wscript|cscript)(?:\.exe)?\b' -and $Cmd -match '(?i)(?:%temp%|\\appdata\\local\\temp\\|\\temp\\)') { return $true }
    return $false
}

function Get-RegistryLocationEntries {
    param(
        [string]$LocId,
        [string]$ActivePath,
        [string]$BackupPath,
        [string]$Scope
    )
    $entries = @()
    foreach ($pair in @(
        @{ path = $ActivePath; enabled = $true },
        @{ path = $BackupPath; enabled = $false }
    )) {
        if (-not (Test-Path -LiteralPath $pair.path)) { continue }
        try {
            $keyObj = Get-Item -LiteralPath $pair.path -ErrorAction Stop
            foreach ($valName in @($keyObj.GetValueNames())) {
                if ([string]::IsNullOrEmpty($valName)) { continue }
                $rawVal = [string]$keyObj.GetValue($valName, '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
                $valKind = $keyObj.GetValueKind($valName).ToString()
                $targetExe = Get-TargetExeFromCommand -Cmd $rawVal
                $exists = if ($targetExe -and $targetExe -match '^[A-Za-z]:\\') { Test-Path -LiteralPath $targetExe } else { $true }
                $entries += [ordered]@{
                    id         = "reg:$LocId|$valName"
                    category   = 'Logon Registry'
                    scope      = $Scope
                    locId      = $LocId
                    location   = $pair.path
                    activePath = $ActivePath
                    backupPath = $BackupPath
                    name       = $valName
                    command    = $rawVal
                    kind       = $valKind
                    targetExe  = $targetExe
                    exists     = [bool]$exists
                    enabled    = [bool]$pair.enabled
                    suspicious = (Test-SuspiciousCommand -Cmd $rawVal)
                    canToggle  = $true
                }
            }
        } catch {}
    }
    return @($entries)
}

function Get-AllAutorunItems {
    $items = @()
    if ($isTestMode) {
        $items += Get-RegistryLocationEntries -LocId 'Test_Run' -ActivePath $TestRunKeyPath -BackupPath "${TestRunKeyPath}_ITToolkitDisabled" -Scope 'User'
        return @($items)
    }

    $regLocations = @(
        @{ id = 'HKCU_Run';     active = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run';                 backup = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run_ITToolkitDisabled';                 scope = 'User' },
        @{ id = 'HKCU_RunOnce'; active = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce';             backup = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce_ITToolkitDisabled';             scope = 'User' },
        @{ id = 'HKLM_Run';     active = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run';                 backup = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run_ITToolkitDisabled';                 scope = 'Machine' },
        @{ id = 'HKLM_RunOnce'; active = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce';             backup = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce_ITToolkitDisabled';             scope = 'Machine' },
        @{ id = 'HKLM_Run32';   active = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run';     backup = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run_ITToolkitDisabled';     scope = 'Machine' }
    )
    foreach ($loc in $regLocations) {
        $items += Get-RegistryLocationEntries -LocId $loc.id -ActivePath $loc.active -BackupPath $loc.backup -Scope $loc.scope
    }

    # Startup folders
    foreach ($sf in @(
        @{ scope = 'User';    path = [Environment]::GetFolderPath('Startup') },
        @{ scope = 'Machine'; path = [Environment]::GetFolderPath('CommonStartup') }
    )) {
        if (-not $sf.path -or -not (Test-Path -LiteralPath $sf.path)) { continue }
        try {
            $files = @(Get-ChildItem -LiteralPath $sf.path -File -Force -ErrorAction SilentlyContinue)
            foreach ($f in $files) {
                if ($f.Name.ToLowerInvariant() -eq 'desktop.ini') { continue }
                $isDisabled = $f.Name.EndsWith('.itdisabled', [System.StringComparison]::OrdinalIgnoreCase)
                $baseName = if ($isDisabled) { $f.Name.Substring(0, $f.Name.Length - '.itdisabled'.Length) } else { $f.Name }
                $items += [ordered]@{
                    id         = "file:$($sf.scope)|$baseName"
                    category   = 'Startup Folder'
                    scope      = $sf.scope
                    location   = $sf.path
                    filePath   = $f.FullName
                    baseName   = $baseName
                    name       = $baseName
                    command    = $f.FullName
                    targetExe  = $f.FullName
                    exists     = $true
                    enabled    = (-not $isDisabled)
                    suspicious = (Test-SuspiciousCommand -Cmd $f.FullName)
                    canToggle  = $true
                }
            }
        } catch {}
    }

    # Non-Microsoft Logon/Boot Scheduled Tasks
    try {
        $tasks = @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -notlike '\Microsoft\Windows\*' })
        foreach ($t in $tasks) {
            $hasLogonBoot = $false
            foreach ($tr in @($t.Triggers)) {
                $cls = ''
                try { $cls = [string]$tr.CimClass.CimClassName } catch {}
                if ($cls -in @('MSFT_TaskLogonTrigger', 'MSFT_TaskBootTrigger')) {
                    $hasLogonBoot = $true
                    break
                }
            }
            if (-not $hasLogonBoot) { continue }
            $actCmd = ''
            if ($t.Actions -and @($t.Actions).Count -gt 0) {
                $firstAct = @($t.Actions)[0]
                $actCmd = ("$($firstAct.Execute) $($firstAct.Arguments)").Trim()
            }
            $targetExe = Get-TargetExeFromCommand -Cmd $actCmd
            $exists = if ($targetExe -and $targetExe -match '^[A-Za-z]:\\') { Test-Path -LiteralPath $targetExe } else { $true }
            $items += [ordered]@{
                id         = "task:$($t.TaskPath)$($t.TaskName)"
                category   = 'Scheduled Task'
                scope      = 'Machine'
                location   = $t.TaskPath
                taskPath   = $t.TaskPath
                taskName   = $t.TaskName
                name       = $t.TaskName
                command    = $actCmd
                targetExe  = $targetExe
                exists     = [bool]$exists
                enabled    = ($t.State -ne 'Disabled')
                suspicious = (Test-SuspiciousCommand -Cmd $actCmd)
                canToggle  = $true
            }
        }
    } catch {}

    # Winlogon Shell / Userinit integrity check
    $wlPath = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
    if (Test-Path -LiteralPath $wlPath) {
        try {
            $wlProps = Get-ItemProperty -LiteralPath $wlPath -ErrorAction Stop
            $shellVal = [string]$wlProps.Shell
            $shellOk = ($shellVal.Trim().ToLowerInvariant() -eq 'explorer.exe')
            $items += [ordered]@{
                id         = 'winlogon:Shell'
                category   = 'Winlogon'
                scope      = 'Machine'
                location   = $wlPath
                name       = 'Shell'
                command    = $shellVal
                targetExe  = $shellVal
                exists     = $true
                enabled    = $true
                suspicious = (-not $shellOk)
                canToggle  = $false
            }
            $uiVal = [string]$wlProps.Userinit
            $uiNorm = $uiVal.Trim().ToLowerInvariant()
            $uiOk = ($uiNorm -eq 'c:\windows\system32\userinit.exe,') -or ($uiNorm -eq 'c:\windows\system32\userinit.exe')
            $items += [ordered]@{
                id         = 'winlogon:Userinit'
                category   = 'Winlogon'
                scope      = 'Machine'
                location   = $wlPath
                name       = 'Userinit'
                command    = $uiVal
                targetExe  = $uiVal
                exists     = $true
                enabled    = $true
                suspicious = (-not $uiOk)
                canToggle  = $false
            }
        } catch {}
    }

    return @($items)
}

try {
    $allItems = @(Get-AllAutorunItems)
    $enabledCount = @($allItems | Where-Object { $_.enabled }).Count
    $disabledCount = @($allItems | Where-Object { -not $_.enabled }).Count
    $suspiciousCount = @($allItems | Where-Object { $_.suspicious }).Count

    if ($Mode -eq 'Preview' -or $Operation -eq 'List') {
        Write-Result -Id 'internals_autoruns' -Status 'ok' `
            -Summary "Found $($allItems.Count) autorun entries ($enabledCount enabled, $disabledCount disabled, $suspiciousCount suspicious)" `
            -Data @{
                total           = $allItems.Count
                enabledCount    = $enabledCount
                disabledCount   = $disabledCount
                suspiciousCount = $suspiciousCount
                isAdmin         = $isAdmin
                items           = @($allItems)
            } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ([string]::IsNullOrWhiteSpace($ItemId)) {
        Write-Result -Id 'internals_autoruns' -Status 'fail' -Summary 'ItemId is required for Disable/Enable' `
            -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $item = $allItems | Where-Object { $_.id -eq $ItemId } | Select-Object -First 1
    if ($null -eq $item) {
        Write-Result -Id 'internals_autoruns' -Status 'fail' -Summary "Autorun entry not found: $ItemId" `
            -Data @{ itemId = $ItemId } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if (-not $item.canToggle) {
        Write-Result -Id 'internals_autoruns' -Status 'fail' -Summary "BLOCKED: Entry '$($item.name)' is read-only for safety" `
            -Data @{ itemId = $ItemId; blocked = $true } -Messages @('Winlogon Shell/Userinit entries are integrity-checked only.') `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ($item.scope -eq 'Machine' -and -not $isAdmin -and -not $isTestMode) {
        Write-Result -Id 'internals_autoruns' -Status 'needs_admin' `
            -Summary "Administrator privileges required to $Operation machine autorun '$($item.name)'" `
            -Data @{ itemId = $ItemId; scope = $item.scope } -Messages @() `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $wantEnable = ($Operation -eq 'Enable')
    if ($item.enabled -eq $wantEnable) {
        $stateTxt = if ($wantEnable) { 'enabled' } else { 'disabled' }
        Write-Result -Id 'internals_autoruns' -Status 'ok' -Summary "'$($item.name)' is already $stateTxt" `
            -Data @{ itemId = $ItemId; enabled = $wantEnable } -Messages @() `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin ($item.scope -eq 'Machine')
        exit 0
    }

    $changes = @()
    if ($item.id.StartsWith('reg:')) {
        $srcKey = if ($wantEnable) { $item.backupPath } else { $item.activePath }
        $dstKey = if ($wantEnable) { $item.activePath } else { $item.backupPath }
        if (-not (Test-Path -LiteralPath $dstKey)) {
            New-Item -Path $dstKey -Force | Out-Null
        }
        $propType = if ($item.kind) { $item.kind } else { 'String' }
        New-ItemProperty -LiteralPath $dstKey -Name $item.name -Value $item.command -PropertyType $propType -Force | Out-Null
        Remove-ItemProperty -LiteralPath $srcKey -Name $item.name -Force
        $changes += (Write-Change -Type 'registry' -Target "$dstKey\$($item.name)" -Before $(if ($wantEnable) { 'disabled' } else { 'enabled' }) -After $(if ($wantEnable) { 'enabled' } else { 'disabled' }))
    } elseif ($item.id.StartsWith('file:')) {
        $dir = $item.location
        $newName = if ($wantEnable) { $item.baseName } else { "$($item.baseName).itdisabled" }
        $dstPath = Join-Path $dir $newName
        Rename-Item -LiteralPath $item.filePath -NewName $newName -Force
        $changes += (Write-Change -Type 'file' -Target $dstPath -Before $(if ($wantEnable) { 'disabled' } else { 'enabled' }) -After $(if ($wantEnable) { 'enabled' } else { 'disabled' }))
    } elseif ($item.id.StartsWith('task:')) {
        if ($wantEnable) {
            Enable-ScheduledTask -TaskPath $item.taskPath -TaskName $item.taskName -ErrorAction Stop | Out-Null
        } else {
            Disable-ScheduledTask -TaskPath $item.taskPath -TaskName $item.taskName -ErrorAction Stop | Out-Null
        }
        $changes += (Write-Change -Type 'task' -Target "$($item.taskPath)$($item.taskName)" -Before $(if ($wantEnable) { 'disabled' } else { 'enabled' }) -After $(if ($wantEnable) { 'enabled' } else { 'disabled' }))
    }

    $verb = if ($wantEnable) { 'Enabled' } else { 'Disabled' }
    Write-Result -Id 'internals_autoruns' -Status 'ok' -Summary "$verb autorun '$($item.name)'" `
        -Data @{ itemId = $ItemId; enabled = $wantEnable; name = $item.name } `
        -Messages @() -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin ($item.scope -eq 'Machine')
} catch {
    Write-Result -Id 'internals_autoruns' -Status 'fail' -Summary "Autoruns operation '$Operation' failed" `
        -Data @{ itemId = $ItemId; operation = $Operation } `
        -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
}
exit 0
