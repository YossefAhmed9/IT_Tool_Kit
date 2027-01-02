param([string]$Test = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$script:cachedLocalAdmins = $null

function Get-LocalAdminAccounts {
    if ($null -ne $script:cachedLocalAdmins) {
        return $script:cachedLocalAdmins
    }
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

    $script:cachedLocalAdmins = @{
        enabled        = @($enabled)
        disabled       = @($disabled)
        domainMembers  = @($domainMembers)
        unresolvedSids = @($unresolvedSids)
    }
    return $script:cachedLocalAdmins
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

$tests = @()
$cs = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction SilentlyContinue
$partOfDomain = [bool]($cs -and $cs.PartOfDomain)
$domain = if ($partOfDomain) { [string]$cs.Domain } else { '' }
$workgroup = if ($cs -and -not $partOfDomain) { [string]$cs.Workgroup } else { '' }
$pcName = if ($cs -and $cs.Name) { [string]$cs.Name } else { [string]$env:COMPUTERNAME }
$isAdmin = Test-IsAdmin

$dcInfo = @{ dcHost = ''; netbios = ''; method = ''; error = '' }
if ($partOfDomain -and (-not $Test -or $Test -in @('dom_membership', 'dom_dc_reach', 'dom_time_skew'))) {
    $dcInfo = Find-DomainController -Domain $domain
}
$netbios = if ($dcInfo.netbios) { $dcInfo.netbios } elseif ($domain) { ($domain.Split('.')[0]).ToUpperInvariant() } else { '' }

if (-not $Test -or $Test -eq 'dom_membership') {
    $currentUser = "$($env:USERDOMAIN)\$($env:USERNAME)"
    $cachedLogons = $null
    try {
        $clRaw = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' -Name 'CachedLogonsCount' -ErrorAction SilentlyContinue).CachedLogonsCount
        if ($null -ne $clRaw -and "$clRaw" -match '^\d+$') { $cachedLogons = [int]$clRaw }
    } catch {}
    $klistCount = $null
    $prevEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $kOut = (& klist 2>&1) | Out-String
        if ($kOut -match 'Cached Tickets:\s*\((\d+)\)') { $klistCount = [int]$Matches[1] }
    } catch {} finally {
        $ErrorActionPreference = $prevEap
    }
    if (-not $partOfDomain) {
        $tests += [ordered]@{
            id       = 'dom_membership'
            category = 'Domain'
            name     = 'Domain Membership & UAC Format'
            status   = 'ok'
            summary  = "Workgroup ($workgroup) - not domain-joined"
            data     = @{
                partOfDomain        = $false
                domainOrWorkgroup   = $workgroup
                pcName              = $pcName
                currentUser         = $currentUser
                isAdmin             = $isAdmin
                cachedLogonsCount   = $cachedLogons
                kerberosTicketCount = $klistCount
            }
            messages = @(
                "Current user: $currentUser (local Workgroup: $workgroup)",
                "CachedLogonsCount: $(if ($null -ne $cachedLogons) { $cachedLogons } else { 'unknown' }) | Kerberos tickets: $(if ($null -ne $klistCount) { $klistCount } else { 'unknown' })"
            )
        }
    } else {
        $localAdminsPreview = Get-LocalAdminAccounts
        $localHint = if ($localAdminsPreview.enabled.Count -gt 0) { ".\$($localAdminsPreview.enabled[0])" } else { '.\LocalAdmin' }
        $tests += [ordered]@{
            id       = 'dom_membership'
            category = 'Domain'
            name     = 'Domain Membership & UAC Format'
            status   = 'ok'
            summary  = "Domain: $domain (User: $currentUser)"
            data     = @{
                partOfDomain        = $true
                domain              = $domain
                netbios             = $netbios
                pcName              = $pcName
                currentUser         = $currentUser
                isAdmin             = $isAdmin
                cachedLogonsCount   = $cachedLogons
                kerberosTicketCount = $klistCount
                uacDomainFormat     = "$netbios\AdminUser"
                uacUpnFormat        = "AdminUser@$domain"
                uacLocalFormat      = $localHint
            }
            messages = @(
                "UAC domain format: $netbios\<AdminUser>  or  <AdminUser>@$domain",
                "UAC local break-glass format: $localHint (bypasses domain completely)",
                "CachedLogonsCount: $(if ($null -ne $cachedLogons) { $cachedLogons } else { 'unknown' }) $(if ($cachedLogons -eq 0) { '(offline cached logon BLOCKED by GPO)' } else { '(offline cached logon allowed)' }) | Kerberos tickets: $(if ($null -ne $klistCount) { $klistCount } else { 'unknown' })"
            )
        }
    }
}

if (-not $Test -or $Test -eq 'dom_dc_reach') {
    if (-not $partOfDomain) {
        $tests += [ordered]@{
            id       = 'dom_dc_reach'
            category = 'Domain'
            name     = 'Domain Controller & DNS'
            status   = 'unsupported'
            summary  = 'Not domain-joined (skipped)'
            data     = @{ partOfDomain = $false }
            messages = @()
        }
    } else {
        $publicDnsList = @('8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9')
        $dnsServers = @()
        $publicDnsFound = @()
        $publicDnsAdapters = @()
        try {
            $upAdapters = @(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' })
            foreach ($ad in $upAdapters) {
                $addrs = @(Get-DnsClientServerAddress -InterfaceIndex $ad.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                    Select-Object -ExpandProperty ServerAddresses)
                $adHasPub = $false
                foreach ($ip in $addrs) {
                    $ipStr = [string]$ip
                    if ($ipStr -and ($dnsServers -notcontains $ipStr)) { $dnsServers += $ipStr }
                    if ($publicDnsList -contains $ipStr) {
                        $adHasPub = $true
                        if ($publicDnsFound -notcontains $ipStr) { $publicDnsFound += $ipStr }
                    }
                }
                if ($adHasPub -and ($publicDnsAdapters -notcontains [string]$ad.Name)) {
                    $publicDnsAdapters += [string]$ad.Name
                }
            }
        } catch {}

        $dcHost = $dcInfo.dcHost
        $ports = [ordered]@{}
        $msgs = @()
        $msgs += "Configured IPv4 DNS: $(if ($dnsServers.Count -gt 0) { $dnsServers -join ', ' } else { 'None' })"
        if ($publicDnsFound.Count -gt 0) {
            $msgs += "WARNING: Public DNS found ($($publicDnsFound -join ', ')) on $($publicDnsAdapters -join ', ') - may cause random domain login failures. Use [ FIX DOMAIN ] to reset to DHCP."
        }

        if (-not $dcHost) {
            $msgs += "Failed to locate a Domain Controller for $domain via DNS SRV or nltest."
            if ($dcInfo.error) { $msgs += $dcInfo.error }
            $tests += [ordered]@{
                id       = 'dom_dc_reach'
                category = 'Domain'
                name     = 'Domain Controller & DNS'
                status   = 'fail'
                summary  = "No Domain Controller found for $domain"
                data     = @{
                    domain            = $domain
                    dcHost            = ''
                    dnsServers        = @($dnsServers)
                    publicDnsFound    = @($publicDnsFound)
                    publicDnsAdapters = @($publicDnsAdapters)
                    ports             = $ports
                }
                messages = @($msgs)
            }
        } else {
            foreach ($p in @(53, 88, 123, 389, 445)) {
                $ports["$p"] = Test-TcpPortFast -HostName $dcHost -Port $p -TimeoutMs 1500
            }
            $msgs += "DC: $dcHost (via $($dcInfo.method))"
            $msgs += "TCP ports: 53=$($ports['53']), 88=$($ports['88']), 123=$($ports['123']), 389=$($ports['389']), 445=$($ports['445'])"

            $st = 'ok'
            $sum = "DC $dcHost reachable (Kerberos/LDAP OK)"
            if (-not $ports['88'] -or -not $ports['389']) {
                $st = 'fail'
                $sum = "DC $dcHost unreachable on Kerberos(88)/LDAP(389)"
            } elseif ($publicDnsFound.Count -gt 0) {
                $st = 'warn'
                $sum = "DC OK, but public DNS detected ($($publicDnsFound -join ', '))"
            } elseif (-not $ports['53'] -or -not $ports['445']) {
                $st = 'warn'
                $sum = "DC $dcHost reachable, but port 53/445 blocked"
            }

            $tests += [ordered]@{
                id       = 'dom_dc_reach'
                category = 'Domain'
                name     = 'Domain Controller & DNS'
                status   = $st
                summary  = $sum
                data     = @{
                    domain            = $domain
                    dcHost            = $dcHost
                    method            = $dcInfo.method
                    dnsServers        = @($dnsServers)
                    publicDnsFound    = @($publicDnsFound)
                    publicDnsAdapters = @($publicDnsAdapters)
                    ports             = $ports
                }
                messages = @($msgs)
            }
        }
    }
}

if (-not $Test -or $Test -eq 'dom_trust') {
    $services = [ordered]@{}
    foreach ($sn in @('Dnscache', 'LanmanWorkstation', 'Netlogon', 'W32Time', 'WinRM')) {
        try {
            $svc = Get-Service -Name $sn -ErrorAction SilentlyContinue
            if ($null -ne $svc) {
                $services[$sn] = [ordered]@{ status = [string]$svc.Status; startType = [string]$svc.StartType }
            } else {
                $services[$sn] = [ordered]@{ status = 'Missing'; startType = 'Unknown' }
            }
        } catch {
            $services[$sn] = [ordered]@{ status = 'Unknown'; startType = 'Unknown' }
        }
    }

    if (-not $partOfDomain) {
        $tests += [ordered]@{
            id       = 'dom_trust'
            category = 'Domain'
            name     = 'Domain Trust & Secure Channel'
            status   = 'unsupported'
            summary  = 'Not domain-joined (skipped)'
            data     = @{ partOfDomain = $false; services = $services }
            messages = @()
        }
    } else {
        $svcAlerts = @()
        $netlogonDown = ($services.Netlogon.status -ne 'Running')
        $w32Down = ($services.W32Time.status -ne 'Running')
        if ($netlogonDown) { $svcAlerts += "Netlogon service is $($services.Netlogon.status) ($($services.Netlogon.startType))" }
        if ($w32Down) { $svcAlerts += "W32Time service is $($services.W32Time.status) ($($services.W32Time.startType))" }

        $nlEvents = @()
        try {
            $nlEvents = @(Get-WinEvent -FilterHashtable @{
                LogName      = 'System'
                ProviderName = 'NETLOGON'
                StartTime    = (Get-Date).AddDays(-14)
            } -MaxEvents 25 -ErrorAction Stop)
        } catch {
            $nlEvents = @()
        }

        $trustFailIds = @(5722, 5723, 3210, 5805)
        $foundTrustIds = @()
        $found5719 = $false
        $eventMsgs = @()
        foreach ($ev in $nlEvents) {
            if ($trustFailIds -contains $ev.Id) {
                if ($foundTrustIds -notcontains $ev.Id) { $foundTrustIds += $ev.Id }
                $msgSummary = Format-EventMessageSummary -Message ([string]$ev.Message)
                if ($eventMsgs.Count -lt 5) {
                    $eventMsgs += "[$($ev.TimeCreated.ToString('yyyy-MM-dd HH:mm'))] Event $($ev.Id): $msgSummary"
                }
            } elseif ($ev.Id -eq 5719) {
                $found5719 = $true
                if ($eventMsgs.Count -lt 5) {
                    $msgSummary = Format-EventMessageSummary -Message ([string]$ev.Message)
                    $eventMsgs += "[$($ev.TimeCreated.ToString('yyyy-MM-dd HH:mm'))] Event 5719: $msgSummary"
                }
            }
        }

        if ($isAdmin) {
            $scErr = $null
            $healthy = $false
            try {
                $healthy = [bool](Test-ComputerSecureChannel -ErrorVariable scErr -ErrorAction SilentlyContinue)
            } catch {
                $healthy = $false
            }
            if ($healthy) {
                $tests += [ordered]@{
                    id       = 'dom_trust'
                    category = 'Domain'
                    name     = 'Domain Trust & Secure Channel'
                    status   = if ($netlogonDown) { 'warn' } else { 'ok' }
                    summary  = if ($netlogonDown) { 'Secure channel OK, but Netlogon service is not running' } else { 'Secure channel verified healthy' }
                    data     = @{
                        trustHealthy     = $true
                        netlogonTrustIds = @($foundTrustIds)
                        netlogon5719     = $found5719
                        services         = $services
                    }
                    messages = @($svcAlerts + $eventMsgs)
                }
            } else {
                $msgs = @($svcAlerts)
                if ($scErr) {
                    foreach ($e in $scErr) { $msgs += [string]$e.Exception.Message }
                }
                $msgs += $eventMsgs
                $tests += [ordered]@{
                    id       = 'dom_trust'
                    category = 'Domain'
                    name     = 'Domain Trust & Secure Channel'
                    status   = 'fail'
                    summary  = 'TRUST BROKEN - run Repair -> Domain Trust Repair'
                    data     = @{
                        trustHealthy     = $false
                        netlogonTrustIds = @($foundTrustIds)
                        netlogon5719     = $found5719
                        services         = $services
                    }
                    messages = @($msgs)
                }
            }
        } else {
            if ($foundTrustIds.Count -gt 0 -or $netlogonDown) {
                $msgs = @(
                    'Open [ FIX DOMAIN ] (Multi-Method Domain Solver) to repair without local UAC:',
                    '1) User-Mode Quick Fix (flush DNS + Kerberos purge), 2) AD LDAP Check & Re-Enable PC directly on DC, 3) Remote WinRM Fix, 4) Export JARVIS / Offline Fix Bundle.'
                ) + $svcAlerts + $eventMsgs
                $failReason = if ($foundTrustIds.Count -gt 0) {
                    "Trust failure in NETLOGON log (IDs: $($foundTrustIds -join ', '))"
                } else {
                    "Netlogon service is $($services.Netlogon.status) - domain trust cannot authenticate"
                }
                $tests += [ordered]@{
                    id       = 'dom_trust'
                    category = 'Domain'
                    name     = 'Domain Trust & Secure Channel'
                    status   = if ($foundTrustIds.Count -gt 0) { 'fail' } else { 'warn' }
                    summary  = $failReason
                    data     = @{
                        trustHealthy     = if ($foundTrustIds.Count -gt 0) { $false } else { $null }
                        netlogonTrustIds = @($foundTrustIds)
                        netlogon5719     = $found5719
                        services         = $services
                    }
                    messages = @($msgs)
                }
            } elseif ($found5719) {
                $msgs = @(
                    'Live secure-channel test requires admin (trustHealthy is null while running as USER).',
                    'Open [ FIX DOMAIN ] (Multi-Method Domain Solver) for LDAP check, Remote WinRM, User-Mode Quick Fix, or Export JARVIS Bundle.'
                ) + $svcAlerts + $eventMsgs
                $tests += [ordered]@{
                    id       = 'dom_trust'
                    category = 'Domain'
                    name     = 'Domain Trust & Secure Channel'
                    status   = 'warn'
                    summary  = 'NETLOGON Event 5719 (DC unreachable at boot - use [ FIX DOMAIN ] to inspect)'
                    data     = @{
                        trustHealthy     = $null
                        netlogonTrustIds = @()
                        netlogon5719     = $true
                        services         = $services
                    }
                    messages = @($msgs)
                }
            } else {
                $msgs = @('Open [ FIX DOMAIN ] to check AD computer object via LDAP, run User Quick Fix, Remote WinRM, or export an offline fix bundle.') + $svcAlerts
                $tests += [ordered]@{
                    id       = 'dom_trust'
                    category = 'Domain'
                    name     = 'Domain Trust & Secure Channel'
                    status   = if ($w32Down) { 'warn' } else { 'needs_admin' }
                    summary  = if ($w32Down) { "W32Time is $($services.W32Time.status) (no NETLOGON trust errors in last 14d)" } else { 'No NETLOGON trust errors in last 14d (use [ FIX DOMAIN ] for LDAP/remote check)' }
                    data     = @{
                        trustHealthy     = $null
                        netlogonTrustIds = @()
                        netlogon5719     = $false
                        services         = $services
                    }
                    messages = @($msgs)
                }
            }
        }
    }
}

if (-not $Test -or $Test -eq 'dom_time_skew') {
    if (-not $partOfDomain) {
        $tests += [ordered]@{
            id       = 'dom_time_skew'
            category = 'Domain'
            name     = 'Kerberos Clock Skew'
            status   = 'unsupported'
            summary  = 'Not domain-joined (skipped)'
            data     = @{ partOfDomain = $false }
            messages = @()
        }
    } elseif (-not $dcInfo.dcHost) {
        $tests += [ordered]@{
            id       = 'dom_time_skew'
            category = 'Domain'
            name     = 'Kerberos Clock Skew'
            status   = 'fail'
            summary  = 'No Domain Controller reachable for clock check'
            data     = @{ dcHost = '' }
            messages = @()
        }
    } else {
        $skew = Get-ClockSkewVsHost -HostName $dcInfo.dcHost
        if ($skew.ok) {
            $offsetSec = $skew.offsetSec
            $absSec = $skew.absSec
            $formatted = Format-ClockSkew -OffsetSec $offsetSec -TargetHost $dcInfo.dcHost
            $direction = if ($absSec -lt 1) { 'in_sync' } elseif ($offsetSec -lt 0) { 'ahead' } else { 'behind' }
            $st = if ($absSec -ge 240) { 'fail' } elseif ($absSec -ge 60) { 'warn' } else { 'ok' }
            $sum = if ($absSec -ge 300) {
                "Clock skew $formatted exceeds Kerberos 5-min limit"
            } elseif ($absSec -ge 240) {
                "Clock skew $formatted nears Kerberos 5-min limit"
            } elseif ($absSec -ge 60) {
                "Clock skew $formatted"
            } else {
                "Clock offset vs $($dcInfo.dcHost): ${offsetSec}s"
            }
            $msgs = @()
            if ($st -in @('fail', 'warn')) {
                if ($isAdmin) {
                    $msgs += "Run Repair -> Force Time Sync or Domain Trust Repair to resync with $($dcInfo.dcHost)."
                } else {
                    $msgs += "Open [ FIX DOMAIN ] (Multi-Method Domain Solver) to fix clock without local UAC via Remote WinRM, JARVIS SYSTEM one-liner, or BIOS/UEFI clock."
                }
            }
            if ($skew.raw) { $msgs += $skew.raw }
            $localNow = Get-Date
            $dcApprox = $localNow.AddSeconds($offsetSec)
            $tzId = ''
            try { $tzId = [string](Get-TimeZone).Id } catch {}
            $tests += [ordered]@{
                id       = 'dom_time_skew'
                category = 'Domain'
                name     = 'Kerberos Clock Skew'
                status   = $st
                summary  = $sum
                data     = @{
                    dcHost     = $dcInfo.dcHost
                    offsetSec  = $offsetSec
                    absSec     = $absSec
                    direction  = $direction
                    humanSkew  = $formatted
                    method     = $skew.method
                    localTime  = $localNow.ToString('yyyy-MM-dd HH:mm:ss')
                    dcTime     = $dcApprox.ToString('yyyy-MM-dd HH:mm:ss')
                    timeZoneId = $tzId
                }
                messages = @($msgs)
            }
        } else {
            $msgs = if ($skew.raw) { @($skew.raw) } else { @() }
            $tests += [ordered]@{
                id       = 'dom_time_skew'
                category = 'Domain'
                name     = 'Kerberos Clock Skew'
                status   = 'warn'
                summary  = "Could not measure clock skew vs $($dcInfo.dcHost)"
                data     = @{ dcHost = $dcInfo.dcHost }
                messages = $msgs
            }
        }
    }
}

if (-not $Test -or $Test -eq 'dom_local_admins') {
    $la = Get-LocalAdminAccounts
    $lapsConfigured = (Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\LAPS') -or
        (Test-Path -LiteralPath 'HKLM:\SOFTWARE\Policies\Microsoft Services\AdmPwd')
    $enabledFormatted = @($la.enabled | ForEach-Object { ".\$_" })
    if ($partOfDomain -and $la.enabled.Count -eq 0) {
        $tests += [ordered]@{
            id       = 'dom_local_admins'
            category = 'Domain'
            name     = 'Local Break-Glass Admins'
            status   = 'warn'
            summary  = 'No enabled local admin found (lockout risk if domain breaks)'
            data     = @{
                enabled            = @($la.enabled)
                disabled           = @($la.disabled)
                domainMemberCount  = $la.domainMembers.Count
                unresolvedSidCount = $la.unresolvedSids.Count
                lapsConfigured     = [bool]$lapsConfigured
            }
            messages = @(
                "Disabled local admin(s): $(if ($la.disabled.Count -gt 0) { $la.disabled -join ', ' } else { 'None' })",
                "Windows LAPS configured: $lapsConfigured",
                "Domain/external members: $($la.domainMembers.Count), Unresolved SIDs: $($la.unresolvedSids.Count)"
            )
        }
    } else {
        $sum = if ($la.enabled.Count -gt 0) {
            "$($la.enabled.Count) enabled local admin(s): $($enabledFormatted -join ', ')"
        } else {
            'No enabled local admin found'
        }
        $tests += [ordered]@{
            id       = 'dom_local_admins'
            category = 'Domain'
            name     = 'Local Break-Glass Admins'
            status   = 'ok'
            summary  = $sum
            data     = @{
                enabled            = @($la.enabled)
                disabled           = @($la.disabled)
                domainMemberCount  = $la.domainMembers.Count
                unresolvedSidCount = $la.unresolvedSids.Count
                lapsConfigured     = [bool]$lapsConfigured
            }
            messages = @(
                "Use .\<name> at UAC prompts to elevate locally without contacting the domain.",
                "Disabled local admin(s): $(if ($la.disabled.Count -gt 0) { $la.disabled -join ', ' } else { 'None' })",
                "Windows LAPS configured: $lapsConfigured",
                "Domain/external members: $($la.domainMembers.Count), Unresolved SIDs: $($la.unresolvedSids.Count)"
            )
        }
    }
}

Write-Result -Id 'diag_domain' -Status 'ok' -Summary "Ran $($tests.Count) domain tests" -Data @{ tests = $tests } -Messages @()
exit 0
