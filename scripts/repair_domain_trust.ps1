param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$TargetDomain = '',
    [string]$OUPath = '',
    [string]$AllowFallbackUnjoin = 'false',
    [string]$FixPublicDns = 'true',
    [switch]$ReadCredentialsFromStdin
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$doFallback = ($AllowFallbackUnjoin -eq 'true' -or $AllowFallbackUnjoin -eq '1')
$doFixPublicDns = ($FixPublicDns -eq 'true' -or $FixPublicDns -eq '1')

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
            if ($doFixPublicDns) {
                $changes += (Write-Change -Type 'dns' -Target 'Public DNS -> DHCP' -Before $domain -After 'Reset active NICs using 8.8.8.8/1.1.1.1 back to DHCP DNS')
            }
            $changes += (Write-Change -Type 'command' -Target 'ipconfig /flushdns & /registerdns' -Before $domain -After 'Clear DNS cache & re-register host record')
            $changes += (Write-Change -Type 'service' -Target 'Dnscache, LanmanWorkstation, Netlogon, W32Time' -Before $domain -After 'Ensure running & automatic')
            $changes += (Write-Change -Type 'command' -Target 'klist purge & klist -li 0x3e7 purge' -Before $domain -After 'Purge user & SYSTEM Kerberos ticket caches')
            $changes += (Write-Change -Type 'command' -Target 'w32tm /resync /rediscover /force' -Before $domain -After 'Enable W32Time Automatic + unlimited phase correction & sync clock with DC (hard-step via DC NTP if skew >= 60s)')
            $changes += (Write-Change -Type 'ad_ldap' -Target "$pcName`$" -Before $domain -After 'Pre-check & auto-enable/unlock computer account in AD if disabled')
            $changes += (Write-Change -Type 'command' -Target 'Test-ComputerSecureChannel -> nltest /sc_reset -> Reset-ComputerMachinePassword' -Before $domain -After '3-stage in-place AD trust repair (0 reboots)')
            $changes += (Write-Change -Type 'command' -Target 'gpupdate /force' -Before $domain -After 'Refresh Group Policy')
            if ($doFallback) {
                $changes += (Write-Change -Type 'command' -Target 'Remove-Computer -WorkgroupName WORKGROUP' -Before $domain -After 'Fallback unjoin ONLY if all 3 stages fail and local admin exists')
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

    # Domain-joined branch: progressive multi-stage trust repair (0 reboots)
    $stageMsgs = @()
    $publicDnsList = @('8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9')

    if ($doFixPublicDns) {
        Write-Progress2 -Percent 10 -Text 'Checking active adapters for static public DNS'
        try {
            $upAdapters = @(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' })
            foreach ($ad in $upAdapters) {
                $addrs = @((Get-DnsClientServerAddress -InterfaceIndex $ad.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue).ServerAddresses)
                $foundPub = @($addrs | Where-Object { $publicDnsList -contains ([string]$_) })
                if ($foundPub.Count -gt 0) {
                    Set-DnsClientServerAddress -InterfaceIndex $ad.ifIndex -ResetServerAddresses -ErrorAction SilentlyContinue
                    $changes += (Write-Change -Type 'dns' -Target $ad.Name -Before ($foundPub -join ', ') -After 'DHCP DNS reset')
                    $stageMsgs += "Reset static public DNS ($($foundPub -join ', ')) to DHCP on $($ad.Name)."
                }
            }
        } catch {
            $stageMsgs += "Public DNS reset warning: $($_.Exception.Message)"
        }
    }

    Write-Progress2 -Percent 18 -Text 'Flushing & registering DNS'
    try {
        $ErrorActionPreference = 'Continue'
        $null = & ipconfig /flushdns 2>&1
        $null = & ipconfig /registerdns 2>&1
        $changes += (Write-Change -Type 'command' -Target 'ipconfig /flushdns & /registerdns' -Before $domain -After 'DNS cache flushed & registered')
    } finally {
        $ErrorActionPreference = $prevEap
    }

    Write-Progress2 -Percent 25 -Text 'Recovering AD client services (Dnscache, LanmanWorkstation, Netlogon, W32Time)'
    foreach ($svcName in @('Dnscache', 'LanmanWorkstation', 'Netlogon', 'W32Time')) {
        try {
            $svc = Get-Service -Name $svcName -ErrorAction SilentlyContinue
            if ($null -ne $svc) {
                if ($svc.StartType -eq 'Disabled') {
                    Set-Service -Name $svcName -StartupType Automatic -ErrorAction SilentlyContinue
                    $changes += (Write-Change -Type 'service' -Target $svcName -Before 'Disabled' -After 'Automatic')
                }
                if ($svc.Status -ne 'Running') {
                    Start-Service -Name $svcName -ErrorAction SilentlyContinue
                    $changes += (Write-Change -Type 'service' -Target $svcName -Before ([string]$svc.Status) -After 'Running')
                    $stageMsgs += "Started service $svcName."
                }
            }
        } catch {
            $stageMsgs += "Service recovery warning ($svcName): $($_.Exception.Message)"
        }
    }

    Write-Progress2 -Percent 32 -Text 'Purging user and SYSTEM Kerberos ticket caches'
    try {
        $ErrorActionPreference = 'Continue'
        $null = & klist purge 2>&1
        $null = & klist -li 0x3e7 purge 2>&1
        $changes += (Write-Change -Type 'command' -Target 'klist purge & klist -li 0x3e7 purge' -Before $domain -After 'Kerberos TGT caches purged')
    } finally {
        $ErrorActionPreference = $prevEap
    }

    Write-Progress2 -Percent 40 -Text 'Checking Domain Controller reachability'
    $dcInfo = Find-DomainController -Domain $domain
    $p88 = if ($dcInfo.dcHost) { Test-TcpPortFast -HostName $dcInfo.dcHost -Port 88 -TimeoutMs 1500 } else { $false }
    $p389 = if ($dcInfo.dcHost) { Test-TcpPortFast -HostName $dcInfo.dcHost -Port 389 -TimeoutMs 1500 } else { $false }
    if (-not $dcInfo.dcHost -or -not $p88 -or -not $p389) {
        $plainPwd = ''
        Write-Result -Id 'repair_domain_trust' -Status 'fail' `
            -Summary "Domain Controller unreachable for $domain - fix network/DNS before repairing trust" `
            -Data @{ partOfDomain = $true; domain = $domain; dcHost = $dcInfo.dcHost; dcReachable = $false } `
            -Messages @($stageMsgs + 'Check Ethernet cable, VLAN, and ensure DHCP hands out internal DC DNS servers only.') `
            -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    Write-Progress2 -Percent 50 -Text 'Synchronizing clock with Domain Controller'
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
        $outMsgs = @($stageMsgs + $clockRes.messages)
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
            $sum = "Domain trust is already healthy ($domain); DNS/services/Kerberos refreshed, $clockNote & $gpoNote"
            $outMsgs += 'If UAC still rejects credentials, check username format (DOMAIN\user or user@domain) and verify the account is not locked out in AD.'
        }
        Write-Progress2 -Percent 100 -Text 'Done'
        Write-Result -Id 'repair_domain_trust' -Status $st -Summary $sum `
            -Data $dataOut -Messages @($outMsgs) `
            -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $resolvedUser = Resolve-DomainUsername -RawUser $rawUser -Domain $domain -NetBios $dcInfo.netbios

    # AD computer account LDAP pre-check & auto-enable before trust reset
    Write-Progress2 -Percent 66 -Text "Checking AD computer object $pcName`$ via LDAP"
    try {
        Add-Type -AssemblyName System.DirectoryServices
        $authType = [System.DirectoryServices.AuthenticationTypes]::Secure
        $rootDse = New-Object System.DirectoryServices.DirectoryEntry("LDAP://$($dcInfo.dcHost)/RootDSE", $resolvedUser, $plainPwd, $authType)
        $defaultNc = [string]$rootDse.Properties['defaultNamingContext'].Value
        if (-not [string]::IsNullOrWhiteSpace($defaultNc)) {
            $searchRoot = New-Object System.DirectoryServices.DirectoryEntry("LDAP://$($dcInfo.dcHost)/$defaultNc", $resolvedUser, $plainPwd, $authType)
            $escSam = ("${pcName}`$").Replace('\', '\5c').Replace('*', '\2a').Replace('(', '\28').Replace(')', '\29').Replace([string][char]0, '\00')
            $searcher = New-Object System.DirectoryServices.DirectorySearcher($searchRoot)
            $searcher.Filter = "(&(objectCategory=computer)(sAMAccountName=$escSam))"
            $searcher.PropertiesToLoad.AddRange(@('distinguishedName', 'userAccountControl', 'lockoutTime'))
            $compHit = $searcher.FindOne()
            if ($null -ne $compHit) {
                $compEntry = $compHit.GetDirectoryEntry()
                $dn = [string]$compHit.Properties['distinguishedname'][0]
                $uac = if ($compHit.Properties['useraccountcontrol'].Count -gt 0) { [int]$compHit.Properties['useraccountcontrol'][0] } else { 0 }
                $lockT = if ($compHit.Properties['lockouttime'].Count -gt 0) { [int64]$compHit.Properties['lockouttime'][0] } else { [int64]0 }
                if (($uac -band 0x2) -ne 0) {
                    $compEntry.Properties['userAccountControl'].Value = ($uac -bxor 0x2)
                    $compEntry.CommitChanges()
                    $changes += (Write-Change -Type 'ad_ldap' -Target $dn -Before 'disabled' -After 're-enabled in AD')
                    $stageMsgs += "Pre-check: re-enabled disabled AD computer object $dn."
                }
                if ($lockT -gt 0) {
                    $compEntry.Properties['lockoutTime'].Value = 0
                    $compEntry.CommitChanges()
                    $changes += (Write-Change -Type 'ad_ldap' -Target $dn -Before 'locked' -After 'unlocked in AD')
                    $stageMsgs += "Pre-check: unlocked AD computer object $dn."
                }
            }
        }
    } catch {
        $stageMsgs += "LDAP pre-check skipped: $($_.Exception.Message)"
    }

    $secPwd = ConvertTo-SecureString -String $plainPwd -AsPlainText -Force
    $plainPwd = ''
    $cred = New-Object System.Management.Automation.PSCredential($resolvedUser, $secPwd)

    # 3-stage progressive secure channel repair (0 reboots)
    $repairErr = $null
    $repairedStage = ''
    $verified = $false

    Write-Progress2 -Percent 72 -Text 'Stage 1/3: Test-ComputerSecureChannel -Repair'
    try {
        $null = Test-ComputerSecureChannel -Repair -Credential $cred -ErrorVariable repairErr -ErrorAction SilentlyContinue
        $verified = [bool](Test-ComputerSecureChannel -ErrorAction SilentlyContinue)
        if ($verified) { $repairedStage = 'Test-ComputerSecureChannel -Repair' }
    } catch {}

    if (-not $verified) {
        Write-Progress2 -Percent 78 -Text "Stage 2/3: nltest /sc_reset:$domain\$($dcInfo.dcHost)"
        try {
            $ErrorActionPreference = 'Continue'
            $nlOut = ((& nltest "/sc_reset:$domain\$($dcInfo.dcHost)" 2>&1) | Out-String).Trim()
            if ($nlOut) { $stageMsgs += "nltest /sc_reset: $nlOut" }
        } catch {} finally {
            $ErrorActionPreference = $prevEap
        }
        try {
            $verified = [bool](Test-ComputerSecureChannel -ErrorAction SilentlyContinue)
            if ($verified) { $repairedStage = "nltest /sc_reset:$domain\$($dcInfo.dcHost)" }
        } catch {}
    }

    if (-not $verified) {
        Write-Progress2 -Percent 84 -Text "Stage 3/3: Reset-ComputerMachinePassword on $($dcInfo.dcHost)"
        try {
            Reset-ComputerMachinePassword -Server $dcInfo.dcHost -Credential $cred -ErrorAction Stop
            $verified = [bool](Test-ComputerSecureChannel -ErrorAction SilentlyContinue)
            if ($verified) { $repairedStage = 'Reset-ComputerMachinePassword' }
        } catch {
            $stageMsgs += "Reset-ComputerMachinePassword failed: $($_.Exception.Message)"
        }
    }

    if ($verified) {
        $changes += (Write-Change -Type 'domain' -Target $domain -Before 'trust broken' -After "repaired in-place via $repairedStage")
        Write-Progress2 -Percent 92 -Text 'Refreshing Group Policy'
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
        $outMsgs = @($stageMsgs + $clockRes.messages)
        if ($gpExit -ne 0) {
            $outMsgs += if ($gpOut) { "gpupdate /force exited with ${gpExit}: $gpOut" } else { "gpupdate /force exited with ${gpExit}." }
        }
        $clockNote = if (-not $clockRes.synced) { 'clock sync failed' } elseif ($clockRes.stepped) { 'clock stepped to DC NTP' } else { 'clock synced' }
        $gpoNote = if ($gpExit -eq 0) { 'GPO refreshed' } else { "GPO exit=$gpExit" }
        if (-not $clockRes.synced -and $null -ne $clockRes.absAfterSec -and $clockRes.absAfterSec -ge 240) {
            $st = 'warn'
            $sum = "Domain trust repaired in-place ($domain via $repairedStage), but clock skew remains high ($(Format-ClockSkew -OffsetSec $clockRes.afterSec -TargetHost $dcInfo.dcHost))"
        } elseif (-not $clockRes.synced -or $gpExit -ne 0) {
            $st = 'warn'
            $sum = "Domain trust repaired in-place ($domain via $repairedStage) - $clockNote, $gpoNote"
        } else {
            $st = 'ok'
            $sum = "Domain trust repaired in-place ($domain via $repairedStage) - no reboot required ($clockNote, $gpoNote)"
            $outMsgs += 'You can now run elevated apps using domain admin credentials.'
        }
        Write-Progress2 -Percent 100 -Text 'Done'
        Write-Result -Id 'repair_domain_trust' -Status $st -Summary $sum `
            -Data @{
                repairedInPlace    = $true
                repairedStage      = $repairedStage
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

    # In-place repair failed across all 3 stages
    $errMsgs = @($stageMsgs)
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
