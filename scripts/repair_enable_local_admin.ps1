param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$AccountName = '',
    [string]$AddToAdmins = 'false',
    [switch]$ReadCredentialsFromStdin,
    [string]$UndoJson = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$doAddToAdmins = ($AddToAdmins -eq 'true' -or $AddToAdmins -eq '1')
$ADS_UF_ACCOUNTDISABLE = 0x0002

function Get-LocalAdminsGroupName {
    try {
        $sidObj = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')
        $ntAcct = $sidObj.Translate([System.Security.Principal.NTAccount])
        $parts = @($ntAcct.Value -split '\\')
        $leaf = [string]$parts[$parts.Count - 1]
        if (-not [string]::IsNullOrWhiteSpace($leaf)) { return $leaf }
    } catch {}
    return 'Administrators'
}

function Get-ExistingLocalAccountInventory {
    $adminGroupName = Get-LocalAdminsGroupName
    $pcLower = ([string]$env:COMPUTERNAME).ToLowerInvariant()
    $adminMemberSet = @{}

    try {
        $group = [ADSI]"WinNT://./$adminGroupName,group"
        $members = @($group.Invoke('Members'))
        foreach ($m in $members) {
            $adsPath = ''
            try {
                $adsPath = [string]$m.GetType().InvokeMember('AdsPath', 'GetProperty', $null, $m, $null)
            } catch {
                continue
            }
            if ([string]::IsNullOrWhiteSpace($adsPath)) { continue }
            $trimmed = $adsPath -replace '^WinNT://', ''
            $parts = @($trimmed -split '/')
            $leaf = [string]$parts[$parts.Count - 1]
            if ($leaf -match '^S-1-5-\d+') { continue }

            $isLocalRef = $false
            if ($parts.Count -eq 1) {
                $isLocalRef = $true
            } elseif ($parts.Count -eq 2) {
                $parent = $parts[0].ToLowerInvariant()
                if ($parent -eq $pcLower -or $parent -eq '.' -or $parent -eq 'builtin') {
                    $isLocalRef = $true
                }
            } elseif ($parts.Count -ge 3) {
                $parent = $parts[$parts.Count - 2].ToLowerInvariant()
                if ($parent -eq $pcLower) {
                    $isLocalRef = $true
                }
            }
            if ($isLocalRef -and -not [string]::IsNullOrWhiteSpace($leaf)) {
                $adminMemberSet[$leaf.ToLowerInvariant()] = $true
            }
        }
    } catch {}

    $allExisting = @{}
    $enabledAdmins = @()
    $candidates = @()

    $cimUsers = @(Get-CimInstance -ClassName Win32_UserAccount -Filter 'LocalAccount = True' -ErrorAction Stop)
    foreach ($u in $cimUsers) {
        if (-not $u.Name) { continue }
        $nameStr = [string]$u.Name
        $key = $nameStr.ToLowerInvariant()
        $sidStr = [string]$u.SID
        $isSystemExcluded = ($sidStr -match '-(501|503|504)$')
        $isBuiltInAdmin = ($sidStr -match '-500$')
        $isAdminMember = $adminMemberSet.ContainsKey($key) -or $isBuiltInAdmin
        $disabled = [bool]$u.Disabled
        $lockout = [bool]$u.Lockout

        $info = [ordered]@{
            name             = $nameStr
            sid              = $sidStr
            disabled         = $disabled
            lockout          = $lockout
            isBuiltInAdmin   = [bool]$isBuiltInAdmin
            isAdminMember    = [bool]$isAdminMember
            isSystemExcluded = [bool]$isSystemExcluded
            description      = if ($u.Description) { [string]$u.Description } else { '' }
            canEnable        = (-not $isSystemExcluded) -and ($disabled -or $lockout)
        }
        $allExisting[$key] = $info

        if ($isSystemExcluded) { continue }
        if ($isAdminMember -and -not $disabled -and -not $lockout) {
            $enabledAdmins += $nameStr
        } elseif ($disabled -or $lockout) {
            $candidates += $info
        }
    }

    $sortedCandidates = @($candidates | Sort-Object -Property `
        @{ Expression = { -not $_.isAdminMember } }, `
        @{ Expression = { -not $_.isBuiltInAdmin } }, `
        @{ Expression = { $_.name } })

    return @{
        adminGroupName = $adminGroupName
        allExisting    = $allExisting
        enabledAdmins  = @($enabledAdmins | Sort-Object)
        candidates     = @($sortedCandidates)
    }
}

$isAdmin = Test-IsAdmin

try {
    if ($Mode -eq 'Undo') {
        if ([string]::IsNullOrWhiteSpace($UndoJson)) {
            Write-Result -Id 'enable_local_admin' -Status 'fail' -Summary 'UndoJson is required to revert local account change' `
                -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (-not $isAdmin) {
            Write-Result -Id 'enable_local_admin' -Status 'needs_admin' `
                -Summary 'Administrator privileges required to undo local account change' `
                -Data @{ isAdmin = $false } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $uObj = $UndoJson | ConvertFrom-Json
        $acctName = [string]$uObj.accountName
        if ([string]::IsNullOrWhiteSpace($acctName)) {
            Write-Result -Id 'enable_local_admin' -Status 'fail' -Summary 'Undo snapshot missing accountName' `
                -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $changes = @()
        if ($uObj.wasDisabled) {
            $adsiUser = [ADSI]"WinNT://./$acctName,user"
            $flags = [int]$adsiUser.UserFlags.Value
            if (($flags -band $ADS_UF_ACCOUNTDISABLE) -eq 0) {
                $adsiUser.UserFlags = ($flags -bor $ADS_UF_ACCOUNTDISABLE)
                $adsiUser.SetInfo()
            }
            $changes += (Write-Change -Type 'account' -Target ".\$acctName" -Before 'enabled' -After 'disabled (reverted)')
        }
        if ($uObj.addedToAdmins) {
            $grpName = if ($uObj.adminGroupName) { [string]$uObj.adminGroupName } else { Get-LocalAdminsGroupName }
            $grp = [ADSI]"WinNT://./$grpName,group"
            $grp.Invoke('Remove', @("WinNT://./$acctName,user")) | Out-Null
            $changes += (Write-Change -Type 'group' -Target $grpName -Before "member .\$acctName" -After "removed .\$acctName (reverted)")
        }
        Write-Result -Id 'enable_local_admin' -Status 'ok' `
            -Summary "Reverted changes for existing local account '.\$acctName'" `
            -Data @{ accountName = $acctName } -Messages @() -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $inv = Get-ExistingLocalAccountInventory
    $candidates = @($inv.candidates)
    $enabledAdmins = @($inv.enabledAdmins)

    if ($Mode -eq 'Preview') {
        $planned = @()
        if (-not [string]::IsNullOrWhiteSpace($AccountName)) {
            $reqKey = $AccountName.Trim().ToLowerInvariant()
            $reqMatch = $inv.allExisting[$reqKey]
            if ($reqMatch -and -not $reqMatch.isSystemExcluded) {
                $afterTxt = if ($doAddToAdmins -and -not $reqMatch.isAdminMember) { 'enable/unlock & add to Administrators' } else { 'enable/unlock existing account' }
                $planned += (Write-Change -Type 'account' -Target ".\$($reqMatch.name)" -Before $(if ($reqMatch.disabled) { 'disabled' } else { 'locked' }) -After $afterTxt)
            }
        } else {
            foreach ($c in $candidates) {
                $beforeTxt = if ($c.disabled -and $c.lockout) { 'disabled & locked' } elseif ($c.disabled) { 'disabled' } else { 'locked' }
                $roleTxt = if ($c.isAdminMember) { 'existing local admin' } else { 'existing local user' }
                $planned += (Write-Change -Type 'account' -Target ".\$($c.name)" -Before "$beforeTxt ($roleTxt)" -After 'available to enable')
            }
        }

        $msgs = @('Only existing local accounts on this PC can be enabled (creating new users is disabled).')
        if ($enabledAdmins.Count -eq 0 -and $candidates.Count -gt 0) {
            $msgs += "No enabled local admin detected. Found existing disabled/locked account(s): $(($candidates | ForEach-Object { ".\$($_.name)" }) -join ', ')."
        } elseif ($enabledAdmins.Count -gt 0) {
            $msgs += "Enabled local admin(s): $(($enabledAdmins | ForEach-Object { ".\$_" }) -join ', ')."
        }

        $st = if ($enabledAdmins.Count -eq 0) { 'warn' } else { 'ok' }
        $sum = "Preview: found $($candidates.Count) disabled/locked local account(s) on this PC ($($enabledAdmins.Count) enabled local admin(s))"
        Write-Result -Id 'enable_local_admin' -Status $st -Summary $sum `
            -Data @{
                isAdmin        = $isAdmin
                adminGroupName = $inv.adminGroupName
                enabledAdmins  = @($enabledAdmins)
                candidates     = @($candidates)
            } -Messages @($msgs) -Changed $planned -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    # Apply mode — strict existence & system-account guards BEFORE admin check
    $reqName = ([string]$AccountName).Trim()
    if ([string]::IsNullOrWhiteSpace($reqName)) {
        Write-Result -Id 'enable_local_admin' -Status 'fail' `
            -Summary 'BLOCKED: AccountName is required — pick an existing local account on this PC' `
            -Data @{ blocked = $true } -Messages @('Creating new local accounts is not allowed.') `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $reqKey = $reqName.ToLowerInvariant()
    if (-not $inv.allExisting.ContainsKey($reqKey)) {
        Write-Result -Id 'enable_local_admin' -Status 'fail' `
            -Summary "BLOCKED: Account '$reqName' does not exist on this PC — creating new accounts is not allowed" `
            -Data @{ blocked = $true; notFound = $true; accountName = $reqName } `
            -Messages @('Choose one of the existing disabled/locked local accounts already present on this PC.') `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $match = $inv.allExisting[$reqKey]
    if ($match.isSystemExcluded) {
        Write-Result -Id 'enable_local_admin' -Status 'fail' `
            -Summary "BLOCKED: Refusing to enable built-in system/guest account '$($match.name)'" `
            -Data @{ blocked = $true; systemAccount = $true; accountName = $match.name; sid = $match.sid } `
            -Messages @('Guest, DefaultAccount, and WDAGUtilityAccount cannot be enabled for break-glass use.') `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if (-not $isAdmin) {
        Write-Result -Id 'enable_local_admin' -Status 'needs_admin' `
            -Summary "Administrator privileges required to enable existing local account '.\$($match.name)'" `
            -Data @{ isAdmin = $false; accountName = $match.name } `
            -Messages @('Elevate first using [ CAN''T ELEVATE? ] rescue steps, then enable this existing account.') `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $canonicalName = [string]$match.name
    $wasDisabled = [bool]$match.disabled
    $wasLocked = [bool]$match.lockout
    $wasAdminMember = [bool]$match.isAdminMember
    $plainPwd = ''

    try {
        if ($ReadCredentialsFromStdin) {
            $rawStdin = [Console]::In.ReadToEnd()
            if (-not [string]::IsNullOrWhiteSpace($rawStdin)) {
                $credObj = $rawStdin | ConvertFrom-Json
                $rawStdin = $null
                if ($credObj -and $credObj.password) {
                    $plainPwd = [string]$credObj.password
                    $credObj.password = ''
                }
                $credObj = $null
            }
        }

        $adsiUser = [ADSI]"WinNT://./$canonicalName,user"
        $changes = @()

        if (-not [string]::IsNullOrEmpty($plainPwd)) {
            $adsiUser.SetPassword($plainPwd)
            $plainPwd = ''
            $changes += (Write-Change -Type 'account' -Target ".\$canonicalName" -Before 'password unchanged' -After 'password updated')
        }

        $flags = [int]$adsiUser.UserFlags.Value
        if (($flags -band $ADS_UF_ACCOUNTDISABLE) -ne 0) {
            $adsiUser.UserFlags = ($flags -bxor $ADS_UF_ACCOUNTDISABLE)
            $adsiUser.SetInfo()
            $changes += (Write-Change -Type 'account' -Target ".\$canonicalName" -Before 'disabled' -After 'enabled')
        }

        if ($wasLocked) {
            try {
                $adsiUser.InvokeSet('IsAccountLocked', $false)
                $adsiUser.SetInfo()
                $changes += (Write-Change -Type 'account' -Target ".\$canonicalName" -Before 'locked' -After 'unlocked')
            } catch {}
        }

        $addedToAdmins = $false
        if ($doAddToAdmins -and -not $wasAdminMember) {
            $grp = [ADSI]"WinNT://./$($inv.adminGroupName),group"
            $grp.Invoke('Add', @("WinNT://./$canonicalName,user")) | Out-Null
            $addedToAdmins = $true
            $changes += (Write-Change -Type 'group' -Target $inv.adminGroupName -Before 'not member' -After "added .\$canonicalName")
        }

        # Verify enabled via Win32_UserAccount
        $safeCimName = $canonicalName.Replace("'", "''")
        $verifyUser = Get-CimInstance -ClassName Win32_UserAccount -Filter "LocalAccount = True AND Name = '$safeCimName'" -ErrorAction SilentlyContinue
        if (-not $verifyUser -or [bool]$verifyUser.Disabled) {
            Write-Result -Id 'enable_local_admin' -Status 'fail' `
                -Summary "Verification failed: '.\$canonicalName' is still disabled" `
                -Data @{ accountName = $canonicalName } -Messages @() `
                -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $undoObj = @{
            accountName    = $canonicalName
            wasDisabled    = $wasDisabled
            addedToAdmins  = $addedToAdmins
            adminGroupName = $inv.adminGroupName
        }
        $sum = "Enabled existing local account '.\$canonicalName'" + $(if ($addedToAdmins) { " and added to $($inv.adminGroupName)" } else { '' })
        Write-Result -Id 'enable_local_admin' -Status 'ok' -Summary $sum `
            -Data @{
                accountName   = $canonicalName
                wasDisabled   = $wasDisabled
                wasLocked     = $wasLocked
                addedToAdmins = $addedToAdmins
                isAdminMember = ($wasAdminMember -or $addedToAdmins)
            } `
            -Messages @("Use .\$canonicalName at UAC prompts to elevate locally without contacting the domain.") `
            -Changed $changes -BytesFreed 0 -Undo $undoObj -Risk 'caution' -NeedsAdmin $true
    } finally {
        $plainPwd = ''
    }
} catch {
    Write-Result -Id 'enable_local_admin' -Status 'fail' -Summary 'Failed to enable existing local account' `
        -Data @{ accountName = $AccountName } -Messages @($_.Exception.Message) `
        -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
}
exit 0
