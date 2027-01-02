param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$ComputerName = '',
    [string]$TimeZoneId = '',
    [ValidateSet('', 'Balanced', 'HighPerformance', 'PowerSaver', 'LabNoSleep')]
    [string]$PowerPlan = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$ScriptId = 'prov_system_config'

$PowerPlanGuids = @{
    Balanced        = '381b4222-f694-41f0-9685-ff5bb260df2e'
    HighPerformance = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'
    PowerSaver      = 'a1841308-3541-4fab-bc81-f71556f20b4a'
    LabNoSleep      = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'
}

$GuidToPlanName = @{
    '381b4222-f694-41f0-9685-ff5bb260df2e' = 'Balanced'
    '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c' = 'HighPerformance'
    'a1841308-3541-4fab-bc81-f71556f20b4a' = 'PowerSaver'
}

function Get-PowerTimeoutMinutes {
    param(
        [string]$SubGroup,
        [string]$Setting
    )
    $prevEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $out = (& powercfg /query SCHEME_CURRENT $SubGroup $Setting 2>&1) | Out-String
        if ($out -match 'Current AC Power Setting Index:\s*0x([0-9a-fA-F]+)') {
            $seconds = [Convert]::ToInt32($Matches[1], 16)
            return [int][Math]::Round($seconds / 60.0)
        }
    } catch {}
    finally {
        $ErrorActionPreference = $prevEap
    }
    return $null
}

function Get-ActivePowerScheme {
    $guid = ''
    $name = 'Unknown'
    $planName = 'Unknown'
    $raw = ''
    $prevEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $raw = ((& powercfg /getactivescheme 2>&1) | Out-String).Trim()
        if ($raw -match '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:\s*\(([^)]*)\))?') {
            $guid = $Matches[1].ToLowerInvariant()
            if ($Matches[2]) {
                $name = $Matches[2].Trim()
            } else {
                $name = $guid
            }
            if ($GuidToPlanName.ContainsKey($guid)) {
                $planName = $GuidToPlanName[$guid]
            } else {
                $planName = 'Custom'
            }
        }
    } catch {}
    finally {
        $ErrorActionPreference = $prevEap
    }
    return @{
        guid     = $guid
        name     = $name
        planName = $planName
        raw      = $raw
    }
}

function Get-SystemConfigSnapshot {
    $pcName = [string]$env:COMPUTERNAME
    if ([string]::IsNullOrWhiteSpace($pcName)) {
        $pcName = [Environment]::MachineName
    }
    $tz = Get-TimeZone -ErrorAction Stop
    $scheme = Get-ActivePowerScheme
    $acStandby = Get-PowerTimeoutMinutes -SubGroup 'SUB_SLEEP' -Setting 'STANDBYIDLE'
    $acMonitor = Get-PowerTimeoutMinutes -SubGroup 'SUB_VIDEO' -Setting 'VIDEOIDLE'

    return @{
        computerName     = $pcName
        timeZoneId       = [string]$tz.Id
        timeZoneDisplay  = [string]$tz.DisplayName
        powerSchemeGuid  = $scheme.guid
        powerSchemeName  = $scheme.name
        powerPlan        = $scheme.planName
        acStandbyMinutes = $acStandby
        acMonitorMinutes = $acMonitor
    }
}

try {
    if ($Mode -eq 'Undo') {
        Write-Result -Id $ScriptId -Status 'unsupported' -Summary 'Undo is not supported for system configuration provisioning.' -Data @{
            mode   = 'Undo'
            reason = 'Computer rename, timezone, and power scheme changes require explicit target values to revert.'
        } -Messages @('Re-run prov_system_config.ps1 in Apply mode with explicit previous values to revert.')
        exit 0
    }

    if ($ComputerName -ne '') {
        if ($ComputerName -notmatch '^[A-Za-z0-9][A-Za-z0-9-]{0,14}\z') {
            Write-Result -Id $ScriptId -Status 'error' -Summary "Invalid ComputerName: '$ComputerName'." -Data @{
                badArgs = $true
                field   = 'ComputerName'
                mode    = $Mode
            } -Messages @('ComputerName must match ^[A-Za-z0-9][A-Za-z0-9-]{0,14}$ (1-15 ASCII letters, digits, or hyphens, starting with an alphanumeric character).')
            exit 0
        }
    }

    $canonicalTimeZone = ''
    if ($TimeZoneId -ne '') {
        if ($TimeZoneId -match '[\r\n]' -or [string]::IsNullOrWhiteSpace($TimeZoneId)) {
            Write-Result -Id $ScriptId -Status 'error' -Summary "Invalid TimeZoneId: '$TimeZoneId'." -Data @{
                badArgs = $true
                field   = 'TimeZoneId'
                mode    = $Mode
            } -Messages @('TimeZoneId must be a valid Windows time zone ID from Get-TimeZone -ListAvailable.')
            exit 0
        }
        $availableZones = @(Get-TimeZone -ListAvailable -ErrorAction Stop | Select-Object -ExpandProperty Id)
        foreach ($z in $availableZones) {
            if ([string]::Equals([string]$z, $TimeZoneId, [StringComparison]::OrdinalIgnoreCase)) {
                $canonicalTimeZone = [string]$z
                break
            }
        }
        if ([string]::IsNullOrEmpty($canonicalTimeZone)) {
            Write-Result -Id $ScriptId -Status 'error' -Summary "Unknown TimeZoneId: '$TimeZoneId'." -Data @{
                badArgs = $true
                field   = 'TimeZoneId'
                mode    = $Mode
            } -Messages @("'$TimeZoneId' was not found in Get-TimeZone -ListAvailable.")
            exit 0
        }
    }

    $current = Get-SystemConfigSnapshot
    $requested = @{
        computerName = $ComputerName
        timeZoneId   = $canonicalTimeZone
        powerPlan    = $PowerPlan
    }

    $changed = @()
    $messages = @()
    $needsRename = $false
    $needsTimeZone = $false
    $needsPowerScheme = $false
    $needsStandbyZero = $false
    $needsMonitorZero = $false
    $restartRequired = $false
    $targetPlanGuid = ''

    if ($ComputerName -ne '') {
        if (-not [string]::Equals($current.computerName, $ComputerName, [StringComparison]::OrdinalIgnoreCase)) {
            $needsRename = $true
            $restartRequired = $true
            $changed += (Write-Change -Type 'computer_name' -Target 'ComputerName' -Before $current.computerName -After "$ComputerName (pending restart)")
        } else {
            $messages += "ComputerName already set to '$($current.computerName)'."
        }
    }

    if ($canonicalTimeZone -ne '') {
        if (-not [string]::Equals($current.timeZoneId, $canonicalTimeZone, [StringComparison]::OrdinalIgnoreCase)) {
            $needsTimeZone = $true
            $changed += (Write-Change -Type 'timezone' -Target 'TimeZoneId' -Before $current.timeZoneId -After $canonicalTimeZone)
        } else {
            $messages += "TimeZone already set to '$($current.timeZoneId)'."
        }
    }

    if ($PowerPlan -ne '') {
        $targetPlanGuid = [string]$PowerPlanGuids[$PowerPlan]
        if (-not [string]::Equals($current.powerSchemeGuid, $targetPlanGuid, [StringComparison]::OrdinalIgnoreCase)) {
            $needsPowerScheme = $true
            $beforeLabel = if ($current.powerSchemeGuid) { "$($current.powerSchemeName) ($($current.powerSchemeGuid))" } else { $current.powerSchemeName }
            $changed += (Write-Change -Type 'power_plan' -Target 'PowerPlan' -Before $beforeLabel -After "$PowerPlan ($targetPlanGuid)")
        } else {
            $messages += "Power scheme already set to '$PowerPlan' ($targetPlanGuid)."
        }

        if ($PowerPlan -eq 'LabNoSleep') {
            if ($null -eq $current.acStandbyMinutes -or $current.acStandbyMinutes -ne 0) {
                $needsStandbyZero = $true
                $beforeStandby = if ($null -eq $current.acStandbyMinutes) { 'unknown' } else { "$($current.acStandbyMinutes)" }
                $changed += (Write-Change -Type 'power_setting' -Target 'AC Standby Timeout (min)' -Before $beforeStandby -After '0')
            } else {
                $messages += 'AC standby timeout already set to 0 minutes.'
            }
            if ($null -eq $current.acMonitorMinutes -or $current.acMonitorMinutes -ne 0) {
                $needsMonitorZero = $true
                $beforeMonitor = if ($null -eq $current.acMonitorMinutes) { 'unknown' } else { "$($current.acMonitorMinutes)" }
                $changed += (Write-Change -Type 'power_setting' -Target 'AC Monitor Timeout (min)' -Before $beforeMonitor -After '0')
            } else {
                $messages += 'AC monitor timeout already set to 0 minutes.'
            }
        }
    }

    if ($Mode -eq 'Preview') {
        $previewSummary = if ($changed.Count -eq 0) {
            'Preview: No system configuration changes required.'
        } elseif ($restartRequired) {
            "Preview: $($changed.Count) change(s) planned (restart required after computer rename)."
        } else {
            "Preview: $($changed.Count) change(s) planned (no restart required)."
        }
        Write-Result -Id $ScriptId -Status 'ok' -Summary $previewSummary -Data @{
            mode            = 'Preview'
            current         = $current
            requested       = $requested
            changedCount    = $changed.Count
            restartRequired = [bool]$restartRequired
        } -Changed $changed -Messages $messages
        exit 0
    }

    # Apply mode
    $hasMutations = ($needsRename -or $needsTimeZone -or $needsPowerScheme -or $needsStandbyZero -or $needsMonitorZero)
    if (-not $hasMutations) {
        $noOpSummary = if ($ComputerName -eq '' -and $canonicalTimeZone -eq '' -and $PowerPlan -eq '') {
            'No system configuration changes requested.'
        } else {
            'System configuration already matches requested settings.'
        }
        Write-Result -Id $ScriptId -Status 'ok' -Summary $noOpSummary -Data @{
            mode            = 'Apply'
            current         = $current
            requested       = $requested
            restartRequired = $false
        } -Changed @() -Messages $messages -Verification @{
            ok            = $true
            renamePending = $false
            timeZoneId    = $current.timeZoneId
            powerPlan     = $current.powerPlan
        }
        exit 0
    }

    if (-not (Test-IsAdmin)) {
        Write-Result -Id $ScriptId -Status 'needs_admin' -Summary 'Administrator privileges are required to apply system configuration changes.' -NeedsAdmin $true -Data @{
            mode            = 'Apply'
            current         = $current
            requested       = $requested
            restartRequired = [bool]$restartRequired
        } -Messages @('ADMIN-LOCKED: Re-run IT Toolkit elevated to apply computer rename, timezone, or power plan settings.')
        exit 0
    }

    $appliedChanges = @()
    $applyErrors = @()
    $renameApplied = $false

    if ($needsTimeZone) {
        Write-Progress2 -Percent 20 -Text "Setting time zone to $canonicalTimeZone"
        try {
            Set-TimeZone -Id $canonicalTimeZone -ErrorAction Stop
            $appliedChanges += (Write-Change -Type 'timezone' -Target 'TimeZoneId' -Before $current.timeZoneId -After $canonicalTimeZone)
            $messages += "Time zone set to '$canonicalTimeZone'."
        } catch {
            $applyErrors += "Failed to set time zone '$canonicalTimeZone': $($_.Exception.Message)"
        }
    }

    if ($needsPowerScheme -or $needsStandbyZero -or $needsMonitorZero) {
        Write-Progress2 -Percent 50 -Text "Applying power plan $PowerPlan"
        $prevEap = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            if ($needsPowerScheme) {
                $setOut = ((& powercfg /setactive $targetPlanGuid 2>&1) | Out-String).Trim()
                $setExit = $LASTEXITCODE
                if ($setExit -eq 0) {
                    $beforeLabel = if ($current.powerSchemeGuid) { "$($current.powerSchemeName) ($($current.powerSchemeGuid))" } else { $current.powerSchemeName }
                    $appliedChanges += (Write-Change -Type 'power_plan' -Target 'PowerPlan' -Before $beforeLabel -After "$PowerPlan ($targetPlanGuid)")
                    $messages += "Active power plan set to '$PowerPlan' ($targetPlanGuid)."
                } else {
                    $applyErrors += "powercfg /setactive $targetPlanGuid failed (exit=$setExit): $setOut"
                }
            }

            if ($needsStandbyZero) {
                $stOut = ((& powercfg /change standby-timeout-ac 0 2>&1) | Out-String).Trim()
                $stExit = $LASTEXITCODE
                if ($stExit -eq 0) {
                    $beforeStandby = if ($null -eq $current.acStandbyMinutes) { 'unknown' } else { "$($current.acStandbyMinutes)" }
                    $appliedChanges += (Write-Change -Type 'power_setting' -Target 'AC Standby Timeout (min)' -Before $beforeStandby -After '0')
                    $messages += 'AC standby timeout set to 0 minutes.'
                } else {
                    $applyErrors += "powercfg /change standby-timeout-ac 0 failed (exit=$stExit): $stOut"
                }
            }

            if ($needsMonitorZero) {
                $mnOut = ((& powercfg /change monitor-timeout-ac 0 2>&1) | Out-String).Trim()
                $mnExit = $LASTEXITCODE
                if ($mnExit -eq 0) {
                    $beforeMonitor = if ($null -eq $current.acMonitorMinutes) { 'unknown' } else { "$($current.acMonitorMinutes)" }
                    $appliedChanges += (Write-Change -Type 'power_setting' -Target 'AC Monitor Timeout (min)' -Before $beforeMonitor -After '0')
                    $messages += 'AC monitor timeout set to 0 minutes.'
                } else {
                    $applyErrors += "powercfg /change monitor-timeout-ac 0 failed (exit=$mnExit): $mnOut"
                }
            }
        } catch {
            $applyErrors += "Failed to apply power settings: $($_.Exception.Message)"
        } finally {
            $ErrorActionPreference = $prevEap
        }
    }

    if ($needsRename) {
        Write-Progress2 -Percent 80 -Text "Scheduling computer rename to $ComputerName (no restart)"
        try {
            Rename-Computer -NewName $ComputerName -ErrorAction Stop
            $renameApplied = $true
            $appliedChanges += (Write-Change -Type 'computer_name' -Target 'ComputerName' -Before $current.computerName -After "$ComputerName (pending restart)")
            $messages += "Computer renamed from '$($current.computerName)' to '$ComputerName'. Restart required to take effect."
        } catch {
            $applyErrors += "Failed to rename computer to '$ComputerName': $($_.Exception.Message)"
        }
    }

    Write-Progress2 -Percent 95 -Text 'Verifying applied system configuration'
    $after = Get-SystemConfigSnapshot
    $tzVerified = if ($canonicalTimeZone -ne '') {
        [string]::Equals($after.timeZoneId, $canonicalTimeZone, [StringComparison]::OrdinalIgnoreCase)
    } else {
        $true
    }
    $planVerified = if ($PowerPlan -ne '') {
        [string]::Equals($after.powerSchemeGuid, $targetPlanGuid, [StringComparison]::OrdinalIgnoreCase)
    } else {
        $true
    }
    $noSleepVerified = if ($PowerPlan -eq 'LabNoSleep') {
        ($after.acStandbyMinutes -eq 0 -and $after.acMonitorMinutes -eq 0)
    } else {
        $true
    }

    $allVerified = ($applyErrors.Count -eq 0 -and $tzVerified -and $planVerified -and $noSleepVerified)
    $finalStatus = if ($applyErrors.Count -gt 0) {
        'fail'
    } elseif (-not $allVerified) {
        'warn'
    } else {
        'ok'
    }

    $verification = @{
        ok               = [bool]$allVerified
        timeZoneVerified = [bool]$tzVerified
        powerPlanVerified = [bool]$planVerified
        noSleepVerified  = [bool]$noSleepVerified
        renamePending    = [bool]$renameApplied
        timeZoneId       = $after.timeZoneId
        powerSchemeGuid  = $after.powerSchemeGuid
        powerPlan        = $after.powerPlan
        acStandbyMinutes = $after.acStandbyMinutes
        acMonitorMinutes = $after.acMonitorMinutes
    }

    $allMessages = @($messages) + @($applyErrors)
    $summary = if ($applyErrors.Count -gt 0) {
        "System configuration completed with $($applyErrors.Count) error(s)."
    } elseif ($renameApplied) {
        "Applied $($appliedChanges.Count) system configuration change(s); restart required to finish computer rename to '$ComputerName'."
    } else {
        "Applied $($appliedChanges.Count) system configuration change(s) and verified."
    }

    Write-Progress2 -Percent 100 -Text 'System configuration finished'
    Write-Result -Id $ScriptId -Status $finalStatus -Summary $summary -Data @{
        mode            = 'Apply'
        before          = $current
        after           = $after
        requested       = $requested
        restartRequired = [bool]$renameApplied
        pendingName     = if ($renameApplied) { $ComputerName } else { '' }
    } -Changed $appliedChanges -Messages $allMessages -Verification $verification
} catch {
    Write-Result -Id $ScriptId -Status 'error' -Summary 'System configuration script failed.' -Data @{
        mode = $Mode
    } -Messages @($_.Exception.Message)
}
exit 0
