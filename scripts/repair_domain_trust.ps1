param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$TargetDomain = '',
    [string]$OUPath = '',
    [string]$AllowFallbackUnjoin = 'false',
    [switch]$ReadCredentialsFromStdin
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$doFallback = ($AllowFallbackUnjoin -eq 'true' -or $AllowFallbackUnjoin -eq '1')

function Get-LocalAdminAccounts {
    $enabled = @()
    $disabled = @()
    $domainMembers = @()
    $unresolvedSids = @()
    $pcLower = ([string]$env:COMPUTERNAME).ToLowerInvariant()

    $localUsers = @{}
    try {
        $cimUsers = @(Get-CimInstance -ClassName Win32_UserAccount -Filter 'LocalAccount = True' -ErrorAction SilentlyContinue)
        foreach ($u in $cimUsers) {
            if ($u.Name) {
                $localUsers[$u.Name.ToLowerInvariant()] = [ordered]@{
                    Name     = [string]$u.Name
                    Disabled = [bool]$u.Disabled
                    Lockout  = [bool]$u.Lockout
                }
            }
        }
    } catch {}

    try {
        $group = [ADSI]'WinNT://./Administrators,group'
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
            if ($leaf -match '^S-1-5-\d+') {
                $unresolvedSids += $leaf
                continue
            }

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

            if ($isLocalRef) {
                $key = $leaf.ToLowerInvariant()
                if ($localUsers.ContainsKey($key)) {
                    $info = $localUsers[$key]
                    if (-not $info.Disabled -and -not $info.Lockout) {
                        if ($enabled -notcontains $info.Name) { $enabled += $info.Name }
                    } else {
                        if ($disabled -notcontains $info.Name) { $disabled += $info.Name }
                    }
                } else {
                    if ($enabled -notcontains $leaf) { $enabled += $leaf }
                }
            } else {
                $domainMembers += ($parts -join '\')
            }
        }
    } catch {}

    return @{
        enabled        = @($enabled)
        disabled       = @($disabled)
        domainMembers  = @($domainMembers)
        unresolvedSids = @($unresolvedSids)
    }
}

function Test-TcpPortFast {
    param(
        [string]$HostName,
        [int]$Port,
        [int]$TimeoutMs = 1500
    )
    if ([string]::IsNullOrWhiteSpace($HostName)) { return $false }
    $client = $null
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $ar = $client.BeginConnect($HostName, $Port, $null, $null)
        if (-not $ar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
            return $false
        }
        $client.EndConnect($ar)
        return $true
    } catch {
        return $false
    } finally {
        if ($null -ne $client) {
            try { $client.Close() } catch {}
            try { $client.Dispose() } catch {}
        }
    }
}

function Resolve-DomainUsername {
    param(
        [string]$RawUser,
        [string]$Domain,
        [string]$NetBios
    )
    $u = ([string]$RawUser).Trim()
    if (-not $u) { return '' }
    if ($u.Contains('\') -or $u.Contains('@')) { return $u }
    if ($Domain -and $Domain.Contains('.')) { return "$u@$Domain" }
    if ($NetBios) { return "$NetBios\$u" }
    return $u
}

function Get-NetlogonErrorIds {
    $ids = @()
    $watchIds = @(5719, 5722, 5723, 3210, 5805)
    try {
        $events = @(Get-WinEvent -FilterHashtable @{
            LogName      = 'System'
            ProviderName = 'NETLOGON'
            StartTime    = (Get-Date).AddDays(-14)
        } -MaxEvents 25 -ErrorAction Stop)
        foreach ($ev in $events) {
            if (($watchIds -contains $ev.Id) -and ($ids -notcontains $ev.Id)) {
                $ids += [int]$ev.Id
            }
        }
    } catch {}
    return @($ids)
}

if ($Mode -eq 'Undo') {
    Write-Result -Id 'repair_domain_trust' -Status 'unsupported' -Summary 'Domain trust repair cannot be undone' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}

try {
    $cs = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop
    $partOfDomain = [bool]$cs.PartOfDomain
    $domain = if ($partOfDomain) { [string]$cs.Domain } else { [string]$TargetDomain }
    $pcName = if ($cs.Name) { [string]$cs.Name } else { [string]$env:COMPUTERNAME }
    $isAdmin = Test-IsAdmin
    $localAdmins = Get-LocalAdminAccounts
    $enabledLocalAdmins = @($localAdmins.enabled)

    if ($Mode -eq 'Preview') {
        Write-Progress2 -Percent 25 -Text 'Inspecting domain status and local admins'
        $dcInfo = @{ dcHost = ''; netbios = ''; method = ''; error = '' }
        $dcReachable = $false
        if ($domain -and (Test-SafeHostName -Name $domain)) {
            $dcInfo = Find-DomainController -Domain $domain
            if ($dcInfo.dcHost) {
                $p88 = Test-TcpPortFast -HostName $dcInfo.dcHost -Port 88 -TimeoutMs 1500
                $p389 = Test-TcpPortFast -HostName $dcInfo.dcHost -Port 389 -TimeoutMs 1500
                $dcReachable = ($p88 -and $p389)
            }
        }

        $nlErrorIds = @()
        $trustHealthy = $null
        $clockSkew = $null
        if ($partOfDomain) {
            $nlErrorIds = Get-NetlogonErrorIds
            if ($dcInfo.dcHost -and $dcReachable) {
                $clockSkew = Get-ClockSkewVsHost -HostName $dcInfo.dcHost
            }
            if ($isAdmin) {
                try {
                    $trustHealthy = [bool](Test-ComputerSecureChannel -ErrorAction SilentlyContinue)
                } catch {
                    $trustHealthy = $false
                }
            }
        }

        $changes = @()
        if ($partOfDomain) {
            $changes += (Write-Change -Type 'command' -Target 'ipconfig /flushdns' -Before $domain -After 'Clear DNS cache')
            $changes += (Write-Change -Type 'command' -Target 'w32tm /resync /rediscover /force' -Before $domain -After 'Enable W32Time Automatic + unlimited phase correction & sync clock with DC (hard-step via DC NTP if skew >= 60s)')
            $changes += (Write-Change -Type 'command' -Target 'Test-ComputerSecureChannel -Repair' -Before $domain -After 'Repair AD trust in-place (0 reboots)')
            $changes += (Write-Change -Type 'command' -Target 'gpupdate /force' -Before $domain -After 'Refresh Group Policy')
            if ($doFallback) {
                $changes += (Write-Change -Type 'command' -Target 'Remove-Computer -WorkgroupName WORKGROUP' -Before $domain -After 'Fallback unjoin ONLY if in-place repair fails and local admin exists')
            }
        } else {
            $domLabel = if ($domain) { $domain } else { '<TargetDomain>' }
            $changes += (Write-Change -Type 'command' -Target 'ipconfig /flushdns' -Before 'WORKGROUP' -After 'Clear DNS cache')
            $changes += (Write-Change -Type 'command' -Target "Add-Computer -DomainName $domLabel" -Before 'WORKGROUP' -After 'Join/rejoin domain (reboot required)')
        }

        $msgs = @()
        if ($clockSkew -and $clockSkew.ok -and $clockSkew.absSec -ge 60) {
            $msgs += "Clock skew detected: $(Format-ClockSkew -OffsetSec $clockSkew.offsetSec -TargetHost $dcInfo.dcHost). Apply will force-sync to $($dcInfo.dcHost)."
        }
        if ($enabledLocalAdmins.Count -gt 0) {
            $fmt = ($enabledLocalAdmins | ForEach-Object { ".\$_" }) -join ', '
            $msgs += "Enabled local admin(s): $fmt"
        } elseif ($localAdmins.disabled.Count -gt 0) {
            $dfmt = ($localAdmins.disabled | ForEach-Object { ".\$_" }) -join ', '
            $msgs += "Enabled local admin(s): None detected. Existing disabled local admin(s): $dfmt — use Repair -> Enable Existing Local Admin."
        } else {
            $msgs += 'Enabled local admin(s): None detected'
        }

        if (-not $isAdmin) {
            if ($enabledLocalAdmins.Count -gt 0) {
                $msgs += "UAC rejecting domain admin? Click [ ELEVATE ] and type .\$($enabledLocalAdmins[0]) (or unplug Ethernet, sign in as cached domain admin, plug Ethernet back in)."
            } else {
                $msgs += 'No enabled local admin detected. Unplug Ethernet, sign in interactively with a previously used domain admin (cached logon), plug Ethernet back in, then elevate.'
            }
        }

        if ($doFallback -and $partOfDomain -and $enabledLocalAdmins.Count -eq 0) {
            $msgs += 'Fallback unjoin will be BLOCKED because no enabled local administrator account was found.'
        }

        $hasTrustErrors = ($nlErrorIds | Where-Object { $_ -in @(5722, 5723, 3210, 5805) }).Count -gt 0
        $severeSkew = [bool]($clockSkew -and $clockSkew.ok -and $clockSkew.absSec -ge 240)
        $previewWarn = $partOfDomain -and (
            (-not $dcReachable) -or
            ($trustHealthy -eq $false) -or
            $hasTrustErrors -or
            $severeSkew -or
            ($doFallback -and $enabledLocalAdmins.Count -eq 0)
        )
        $status = if ($previewWarn) { 'warn' } else { 'ok' }
        $summary = if (-not $partOfDomain) {
            if ($domain) { "Preview: PC in WORKGROUP - ready to join $domain (reboot required)" } else { 'Preview: PC in WORKGROUP - enter TargetDomain when running Apply' }
        } elseif ($trustHealthy -eq $false) {
            "Preview: trust broken on $domain - will repair in-place (0 reboots)"
        } elseif (-not $dcReachable) {
            "Preview: DC unreachable for $domain - check DNS/network before repair"
        } elseif ($severeSkew) {
            "Preview: severe clock skew $(Format-ClockSkew -OffsetSec $clockSkew.offsetSec -TargetHost $dcInfo.dcHost) - Apply will force-sync clock & verify trust"
        } else {
            "Preview: will verify/repair domain trust on $domain (0 reboots)"
        }

        Write-Progress2 -Percent 100 -Text 'Done'
        Write-Result -Id 'repair_domain_trust' -Status $status -Summary $summary `
            -Data @{
                partOfDomain       = $partOfDomain
                domain             = $domain
                pcName             = $pcName
                isAdmin            = $isAdmin
                dcHost             = $dcInfo.dcHost
                dcReachable        = $dcReachable
                enabledLocalAdmins  = @($enabledLocalAdmins)
                disabledLocalAdmins = @($localAdmins.disabled)
                trustHealthy       = $trustHealthy
                netlogonErrorIds   = @($nlErrorIds)
                clockSkewSec       = if ($clockSkew -and $clockSkew.ok) { $clockSkew.offsetSec } else { $null }
                clockSkewAbsSec    = if ($clockSkew -and $clockSkew.ok) { $clockSkew.absSec } else { $null }
            } -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    # Apply mode
    if (-not $isAdmin) {
        $msgs = @()
        if ($enabledLocalAdmins.Count -gt 0) {
            $msgs += "Click [ ELEVATE ] and sign in with .\$($enabledLocalAdmins[0]) (or unplug Ethernet, sign in as cached domain admin, plug Ethernet back in)."
        } else {
            $msgs += 'No enabled local admin detected. Unplug Ethernet, sign in interactively with a cached domain admin, plug Ethernet back in, then elevate.'
        }
        Write-Result -Id 'repair_domain_trust' -Status 'needs_admin' -Summary 'Administrator privileges required to repair domain trust' `
            -Data @{ partOfDomain = $partOfDomain; domain = $domain; enabledLocalAdmins = @($enabledLocalAdmins) } `
            -Messages @($msgs) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $rawUser = ''
    $plainPwd = ''
    if ($ReadCredentialsFromStdin) {
        $rawStdin = [Console]::In.ReadToEnd()
        if (-not [string]::IsNullOrWhiteSpace($rawStdin)) {
            $credObj = $rawStdin | ConvertFrom-Json
            $rawStdin = $null
            if ($credObj) {
                $rawUser = [string]$credObj.username
                $plainPwd = [string]$credObj.password
                $credObj.password = ''
                $credObj = $null
            }
        }
    } elseif (-not [string]::IsNullOrWhiteSpace($env:ITTOOLKIT_DOMAIN_USER) -and -not [string]::IsNullOrWhiteSpace($env:ITTOOLKIT_DOMAIN_PASS)) {
        $rawUser = [string]$env:ITTOOLKIT_DOMAIN_USER
        $plainPwd = [string]$env:ITTOOLKIT_DOMAIN_PASS
    }

    if ([string]::IsNullOrWhiteSpace($rawUser) -or [string]::IsNullOrWhiteSpace($plainPwd)) {
        $plainPwd = ''
        Write-Result -Id 'repair_domain_trust' -Status 'fail' `
            -Summary 'Domain credentials are required (pass via UI modal or ITTOOLKIT_DOMAIN_USER/ITTOOLKIT_DOMAIN_PASS env vars)' `
            -Data @{ partOfDomain = $partOfDomain; domain = $domain } -Messages @() `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $changes = @()
    $prevEap = $ErrorActionPreference

    # Workgroup branch: join/rejoin domain
    if (-not $partOfDomain) {
        if (-not (Test-SafeHostName -Name $TargetDomain)) {
            $plainPwd = ''
            Write-Result -Id 'repair_domain_trust' -Status 'fail' `
                -Summary 'PC is in a Workgroup - specify TargetDomain to join' `
                -Data @{ partOfDomain = $false } -Messages @() `
                -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        Write-Progress2 -Percent 20 -Text 'Flushing DNS cache'
        try {
            $ErrorActionPreference = 'Continue'
            $null = & ipconfig /flushdns 2>&1
            $changes += (Write-Change -Type 'command' -Target 'ipconfig /flushdns' -Before 'WORKGROUP' -After 'DNS cache flushed')
        } finally {
            $ErrorActionPreference = $prevEap
        }

        Write-Progress2 -Percent 40 -Text "Checking Domain Controller for $TargetDomain"
        $dcInfo = Find-DomainController -Domain $TargetDomain
        $p88 = if ($dcInfo.dcHost) { Test-TcpPortFast -HostName $dcInfo.dcHost -Port 88 -TimeoutMs 1500 } else { $false }
        $p389 = if ($dcInfo.dcHost) { Test-TcpPortFast -HostName $dcInfo.dcHost -Port 389 -TimeoutMs 1500 } else { $false }
        if (-not $dcInfo.dcHost -or -not $p88 -or -not $p389) {
            $plainPwd = ''
            Write-Result -Id 'repair_domain_trust' -Status 'fail' `
                -Summary "Domain Controller unreachable for $TargetDomain - check DNS/network before joining" `
                -Data @{ partOfDomain = $false; targetDomain = $TargetDomain; dcHost = $dcInfo.dcHost } `
                -Messages @("Ensure adapter DNS points to internal DC DNS servers only (not 8.8.8.8/1.1.1.1).") `
                -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $resolvedUser = Resolve-DomainUsername -RawUser $rawUser -Domain $TargetDomain -NetBios $dcInfo.netbios
        $secPwd = ConvertTo-SecureString -String $plainPwd -AsPlainText -Force
        $plainPwd = ''
        $cred = New-Object System.Management.Automation.PSCredential($resolvedUser, $secPwd)

        Write-Progress2 -Percent 70 -Text "Joining domain $TargetDomain"
        $addParams = @{
            DomainName  = $TargetDomain
            Credential  = $cred
            Force       = $true
            PassThru    = $true
            ErrorAction = 'Stop'
        }
        if (-not [string]::IsNullOrWhiteSpace($OUPath)) {
            $addParams['OUPath'] = $OUPath.Trim()
        }
        $null = Add-Computer @addParams
        $changes += (Write-Change -Type 'domain' -Target $TargetDomain -Before 'WORKGROUP' -After 'Joined (reboot required)')

        Write-Progress2 -Percent 100 -Text 'Done'
        Write-Result -Id 'repair_domain_trust' -Status 'ok' `
            -Summary "Joined domain $TargetDomain - reboot required" `
            -Data @{ restartRequired = $true; joinedDomain = $TargetDomain; partOfDomain = $true } `
            -Messages @('Restart the PC to complete joining the domain.') `
            -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    # Domain-joined branch: in-place trust repair (0 reboots)
    Write-Progress2 -Percent 15 -Text 'Flushing DNS cache'
    try {
        $ErrorActionPreference = 'Continue'
        $null = & ipconfig /flushdns 2>&1
        $changes += (Write-Change -Type 'command' -Target 'ipconfig /flushdns' -Before $domain -After 'DNS cache flushed')
    } finally {
        $ErrorActionPreference = $prevEap
    }

    Write-Progress2 -Percent 30 -Text 'Checking Domain Controller reachability'
    $dcInfo = Find-DomainController -Domain $domain
    $p88 = if ($dcInfo.dcHost) { Test-TcpPortFast -HostName $dcInfo.dcHost -Port 88 -TimeoutMs 1500 } else { $false }
    $p389 = if ($dcInfo.dcHost) { Test-TcpPortFast -HostName $dcInfo.dcHost -Port 389 -TimeoutMs 1500 } else { $false }
    if (-not $dcInfo.dcHost -or -not $p88 -or -not $p389) {
        $plainPwd = ''
        Write-Result -Id 'repair_domain_trust' -Status 'fail' `
            -Summary "Domain Controller unreachable for $domain - fix network/DNS before repairing trust" `
            -Data @{ partOfDomain = $true; domain = $domain; dcHost = $dcInfo.dcHost; dcReachable = $false } `
            -Messages @('Check Ethernet cable, VLAN, and ensure DHCP hands out internal DC DNS servers only.') `
            -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    Write-Progress2 -Percent 45 -Text 'Synchronizing clock with Domain Controller'
    $clockRes = Sync-SystemClock -PartOfDomain $true -DcHost $dcInfo.dcHost
    if ($clockRes.changes.Count -gt 0) {
        $changes += @($clockRes.changes)
    }

    Write-Progress2 -Percent 60 -Text 'Testing domain secure channel'
    $alreadyOk = $false
    try {
        $alreadyOk = [bool](Test-ComputerSecureChannel -ErrorAction SilentlyContinue)
    } catch {
        $alreadyOk = $false
    }
    if ($alreadyOk) {
        $plainPwd = ''
        $gpExit = $null
        $gpOut = ''
        try {
            $ErrorActionPreference = 'Continue'
            $gpOut = (('N' | & gpupdate /force 2>&1) | Out-String).Trim()
            $gpExit = $LASTEXITCODE
            $changes += (Write-Change -Type 'command' -Target 'gpupdate /force' -Before $domain -After "exit=$gpExit")
        } finally {
            $ErrorActionPreference = $prevEap
        }
        $outMsgs = @($clockRes.messages)
        if ($gpExit -ne 0) {
            $outMsgs += if ($gpOut) { "gpupdate /force exited with ${gpExit}: $gpOut" } else { "gpupdate /force exited with ${gpExit}." }
        }
        $dataOut = @{
            repairedInPlace    = $false
            trustHealthy       = $true
            restartRequired    = $false
            domain             = $domain
            clockSynced        = [bool]$clockRes.synced
            clockStepped       = [bool]$clockRes.stepped
            clockSkewBeforeSec = $clockRes.beforeSec
            clockSkewAfterSec  = $clockRes.afterSec
        }
        if (-not $clockRes.synced) {
            $st = if ($null -ne $clockRes.absAfterSec -and $clockRes.absAfterSec -ge 240) { 'fail' } else { 'warn' }
            $skewNote = if ($null -ne $clockRes.afterSec) { " ($(Format-ClockSkew -OffsetSec $clockRes.afterSec -TargetHost $dcInfo.dcHost))" } else { '' }
            $sum = "Domain trust is healthy ($domain), but clock sync failed$skewNote"
        } else {
            $clockNote = if ($clockRes.stepped) { 'clock stepped to DC NTP' } else { 'clock synced' }
            $gpoNote = if ($gpExit -eq 0) { 'GPO refreshed' } else { "GPO exit=$gpExit" }
            $st = if ($gpExit -eq 0) { 'ok' } else { 'warn' }
            $sum = "Domain trust is already healthy ($domain); DNS flushed, $clockNote & $gpoNote"
            $outMsgs += 'If UAC still rejects credentials, check username format (DOMAIN\user or user@domain) and verify the account is not locked out in AD.'
        }
        Write-Progress2 -Percent 100 -Text 'Done'
        Write-Result -Id 'repair_domain_trust' -Status $st -Summary $sum `
            -Data $dataOut -Messages @($outMsgs) `
            -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    Write-Progress2 -Percent 75 -Text 'Repairing secure channel in-place (0 reboots)'
    $resolvedUser = Resolve-DomainUsername -RawUser $rawUser -Domain $domain -NetBios $dcInfo.netbios
    $secPwd = ConvertTo-SecureString -String $plainPwd -AsPlainText -Force
    $plainPwd = ''
    $cred = New-Object System.Management.Automation.PSCredential($resolvedUser, $secPwd)

    $repairErr = $null
    $repaired = $false
    $verified = $false
    try {
        $repaired = [bool](Test-ComputerSecureChannel -Repair -Credential $cred -ErrorVariable repairErr -ErrorAction SilentlyContinue)
    } catch {
        $repaired = $false
    }
    try {
        $verified = [bool](Test-ComputerSecureChannel -ErrorAction SilentlyContinue)
    } catch {
        $verified = $false
    }

    if ($repaired -or $verified) {
        $changes += (Write-Change -Type 'domain' -Target $domain -Before 'trust broken' -After 'repaired in-place')
        Write-Progress2 -Percent 90 -Text 'Refreshing Group Policy'
        $gpExit = $null
        $gpOut = ''
        try {
            $ErrorActionPreference = 'Continue'
            $gpOut = (('N' | & gpupdate /force 2>&1) | Out-String).Trim()
            $gpExit = $LASTEXITCODE
            $changes += (Write-Change -Type 'command' -Target 'gpupdate /force' -Before $domain -After "exit=$gpExit")
        } finally {
            $ErrorActionPreference = $prevEap
        }
        $outMsgs = @($clockRes.messages)
        if ($gpExit -ne 0) {
            $outMsgs += if ($gpOut) { "gpupdate /force exited with ${gpExit}: $gpOut" } else { "gpupdate /force exited with ${gpExit}." }
        }
        $clockNote = if (-not $clockRes.synced) { 'clock sync failed' } elseif ($clockRes.stepped) { 'clock stepped to DC NTP' } else { 'clock synced' }
        $gpoNote = if ($gpExit -eq 0) { 'GPO refreshed' } else { "GPO exit=$gpExit" }
        if (-not $clockRes.synced -and $null -ne $clockRes.absAfterSec -and $clockRes.absAfterSec -ge 240) {
            $st = 'warn'
            $sum = "Domain trust repaired in-place ($domain), but clock skew remains high ($(Format-ClockSkew -OffsetSec $clockRes.afterSec -TargetHost $dcInfo.dcHost))"
        } elseif (-not $clockRes.synced -or $gpExit -ne 0) {
            $st = 'warn'
            $sum = "Domain trust repaired in-place ($domain) - $clockNote, $gpoNote"
        } else {
            $st = 'ok'
            $sum = "Domain trust repaired in-place ($domain) - no reboot required ($clockNote, $gpoNote)"
            $outMsgs += 'You can now run elevated apps using domain admin credentials.'
        }
        Write-Progress2 -Percent 100 -Text 'Done'
        Write-Result -Id 'repair_domain_trust' -Status $st -Summary $sum `
            -Data @{
                repairedInPlace    = $true
                trustHealthy       = $true
                restartRequired    = $false
                domain             = $domain
                clockSynced        = [bool]$clockRes.synced
                clockStepped       = [bool]$clockRes.stepped
                clockSkewBeforeSec = $clockRes.beforeSec
                clockSkewAfterSec  = $clockRes.afterSec
            } -Messages @($outMsgs) `
            -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    # In-place repair failed
    $errMsgs = @()
    if (-not $clockRes.synced -and $clockRes.messages.Count -gt 0) {
        $errMsgs += @($clockRes.messages)
    }
    if ($repairErr) {
        foreach ($e in $repairErr) {
            if ($e -and $e.Exception -and $e.Exception.Message) {
                $errMsgs += [string]$e.Exception.Message
            }
        }
    }

    if (-not $doFallback) {
        $errMsgs += 'Verify the account has permission to reset computer accounts, or re-run with "Fallback: Unjoin to Workgroup" checked if the AD computer object was deleted.'
        Write-Result -Id 'repair_domain_trust' -Status 'fail' `
            -Summary "In-place domain trust repair failed ($domain)" `
            -Data @{
                repairedInPlace    = $false
                trustHealthy       = $false
                domain             = $domain
                enabledLocalAdmins  = @($enabledLocalAdmins)
                disabledLocalAdmins = @($localAdmins.disabled)
                clockSynced        = [bool]$clockRes.synced
                clockStepped       = [bool]$clockRes.stepped
                clockSkewBeforeSec = $clockRes.beforeSec
                clockSkewAfterSec  = $clockRes.afterSec
            } -Messages @($errMsgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    # Critical lockout guard before fallback unjoin
    if ($enabledLocalAdmins.Count -eq 0) {
        Write-Result -Id 'repair_domain_trust' -Status 'fail' `
            -Summary 'BLOCKED: No enabled local administrator account - refusing to unjoin to prevent lockout' `
            -Data @{
                lockoutBlocked     = $true
                domain             = $domain
                enabledLocalAdmins = @()
                clockSynced        = [bool]$clockRes.synced
                clockStepped       = [bool]$clockRes.stepped
                clockSkewBeforeSec = $clockRes.beforeSec
                clockSkewAfterSec  = $clockRes.afterSec
            } -Messages @($errMsgs + 'Create/enable a local admin account before using fallback unjoin.') `
            -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    Write-Progress2 -Percent 85 -Text 'In-place repair failed - falling back to Workgroup unjoin'
    try {
        $null = Remove-Computer -UnjoinDomainCredential $cred -WorkgroupName 'WORKGROUP' -Force -PassThru -ErrorAction Stop
        $changes += (Write-Change -Type 'domain' -Target $domain -Before $domain -After 'WORKGROUP (unjoined)')
    } catch {
        $null = Remove-Computer -WorkgroupName 'WORKGROUP' -Force -PassThru -ErrorAction Stop
        $changes += (Write-Change -Type 'domain' -Target $domain -Before $domain -After 'WORKGROUP (local unjoin)')
        $errMsgs += "AD-authenticated unjoin failed; performed local-only unjoin: $($_.Exception.Message)"
    }

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'repair_domain_trust' -Status 'warn' `
        -Summary "Unjoined from $domain to WORKGROUP - reboot, log in as .\$($enabledLocalAdmins[0]), then run Domain Trust Repair again to rejoin" `
        -Data @{ restartRequired = $true; unjoinedFrom = $domain; partOfDomain = $false; enabledLocalAdmins = @($enabledLocalAdmins) } `
        -Messages @($errMsgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
} catch {
    $plainPwd = ''
    Write-Result -Id 'repair_domain_trust' -Status 'fail' -Summary 'Domain trust repair failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
}
exit 0
