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
    if (-not $partOfDomain) {
        $tests += [ordered]@{
            id       = 'dom_membership'
            category = 'Domain'
            name     = 'Domain Membership & UAC Format'
            status   = 'ok'
            summary  = "Workgroup ($workgroup) - not domain-joined"
            data     = @{
                partOfDomain      = $false
                domainOrWorkgroup = $workgroup
                pcName            = $pcName
                currentUser       = $currentUser
                isAdmin           = $isAdmin
            }
            messages = @("Current user: $currentUser (local Workgroup: $workgroup)")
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
                partOfDomain    = $true
                domain          = $domain
                netbios         = $netbios
                pcName          = $pcName
                currentUser     = $currentUser
                isAdmin         = $isAdmin
                uacDomainFormat = "$netbios\AdminUser"
                uacUpnFormat    = "AdminUser@$domain"
                uacLocalFormat  = $localHint
            }
            messages = @(
                "UAC domain format: $netbios\<AdminUser>  or  <AdminUser>@$domain",
                "UAC local break-glass format: $localHint (bypasses domain completely)"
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
        try {
            $upAdapters = @(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' })
            foreach ($ad in $upAdapters) {
                $addrs = @(Get-DnsClientServerAddress -InterfaceIndex $ad.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                    Select-Object -ExpandProperty ServerAddresses)
                foreach ($ip in $addrs) {
                    $ipStr = [string]$ip
                    if ($ipStr -and ($dnsServers -notcontains $ipStr)) { $dnsServers += $ipStr }
                    if (($publicDnsList -contains $ipStr) -and ($publicDnsFound -notcontains $ipStr)) { $publicDnsFound += $ipStr }
                }
            }
        } catch {}

        $dcHost = $dcInfo.dcHost
        $ports = [ordered]@{}
        $msgs = @()
        $msgs += "Configured IPv4 DNS: $(if ($dnsServers.Count -gt 0) { $dnsServers -join ', ' } else { 'None' })"
        if ($publicDnsFound.Count -gt 0) {
            $msgs += "WARNING: Public DNS found ($($publicDnsFound -join ', ')) - may cause random domain login failures."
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
                    domain         = $domain
                    dcHost         = ''
                    dnsServers     = @($dnsServers)
                    publicDnsFound = @($publicDnsFound)
                    ports          = $ports
                }
                messages = @($msgs)
            }
        } else {
            foreach ($p in @(53, 88, 389, 445)) {
                $ports["$p"] = Test-TcpPortFast -HostName $dcHost -Port $p -TimeoutMs 1500
            }
            $msgs += "DC: $dcHost (via $($dcInfo.method))"
            $msgs += "TCP ports: 53=$($ports['53']), 88=$($ports['88']), 389=$($ports['389']), 445=$($ports['445'])"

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
                    domain         = $domain
                    dcHost         = $dcHost
                    method         = $dcInfo.method
                    dnsServers     = @($dnsServers)
                    publicDnsFound = @($publicDnsFound)
                    ports          = $ports
                }
                messages = @($msgs)
            }
        }
    }
}

if (-not $Test -or $Test -eq 'dom_trust') {
    if (-not $partOfDomain) {
        $tests += [ordered]@{
            id       = 'dom_trust'
            category = 'Domain'
            name     = 'Domain Trust & Secure Channel'
            status   = 'unsupported'
            summary  = 'Not domain-joined (skipped)'
            data     = @{ partOfDomain = $false }
            messages = @()
        }
    } else {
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
                    status   = 'ok'
                    summary  = 'Secure channel verified healthy'
                    data     = @{
                        trustHealthy    = $true
                        netlogonTrustIds = @($foundTrustIds)
                        netlogon5719    = $found5719
                    }
                    messages = @($eventMsgs)
                }
            } else {
                $msgs = @()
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
                    }
                    messages = @($msgs)
                }
            }
        } else {
            if ($foundTrustIds.Count -gt 0) {
                $localAdminsInfo = Get-LocalAdminAccounts
                $localHint = if ($localAdminsInfo.enabled.Count -gt 0) { ".\$($localAdminsInfo.enabled[0])" } else { '.\LocalAdmin' }
                $msgs = @(
                    "Windows UAC rejects domain admin passwords when the PC's AD trust relationship is broken.",
                    "Elevate using $localHint (or unplug Ethernet, sign in with a cached domain admin, plug Ethernet back in), then run Repair -> Domain Trust Repair."
                ) + $eventMsgs
                $tests += [ordered]@{
                    id       = 'dom_trust'
                    category = 'Domain'
                    name     = 'Domain Trust & Secure Channel'
                    status   = 'fail'
                    summary  = "Trust failure in NETLOGON log (IDs: $($foundTrustIds -join ', '))"
                    data     = @{
                        trustHealthy     = $false
                        netlogonTrustIds = @($foundTrustIds)
                        netlogon5719     = $found5719
                    }
                    messages = @($msgs)
                }
            } elseif ($found5719) {
                $localAdminsInfo = Get-LocalAdminAccounts
                $localHint = if ($localAdminsInfo.enabled.Count -gt 0) { ".\$($localAdminsInfo.enabled[0])" } else { '.\LocalAdmin' }
                $msgs = @(
                    'Live secure-channel test requires admin (trustHealthy is null while running as USER).',
                    "No trust-broken events (5722/5723/3210/5805) found in last 14d; click [ ELEVATE ] (e.g. $localHint) to run Test-ComputerSecureChannel."
                ) + $eventMsgs
                $tests += [ordered]@{
                    id       = 'dom_trust'
                    category = 'Domain'
                    name     = 'Domain Trust & Secure Channel'
                    status   = 'warn'
                    summary  = 'NETLOGON Event 5719 (DC unreachable at boot - elevate to verify live trust)'
                    data     = @{
                        trustHealthy     = $null
                        netlogonTrustIds = @()
                        netlogon5719     = $true
                    }
                    messages = @($msgs)
                }
            } else {
                $tests += [ordered]@{
                    id       = 'dom_trust'
                    category = 'Domain'
                    name     = 'Domain Trust & Secure Channel'
                    status   = 'needs_admin'
                    summary  = 'No NETLOGON trust errors in last 14d (elevate for live secure-channel check)'
                    data     = @{
                        trustHealthy     = $null
                        netlogonTrustIds = @()
                        netlogon5719     = $false
                    }
                    messages = @('Run elevated to execute Test-ComputerSecureChannel directly.')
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
                    $localAdminsInfo = Get-LocalAdminAccounts
                    $localHint = if ($localAdminsInfo.enabled.Count -gt 0) { ".\$($localAdminsInfo.enabled[0])" } else { '.\LocalAdmin' }
                    $msgs += "Click [ ELEVATE ] (e.g. $localHint), then run Repair -> Force Time Sync or Domain Trust Repair to resync with $($dcInfo.dcHost)."
                }
            }
            if ($skew.raw) { $msgs += $skew.raw }
            $localNow = Get-Date
            $dcApprox = $localNow.AddSeconds($offsetSec)
            $tests += [ordered]@{
                id       = 'dom_time_skew'
                category = 'Domain'
                name     = 'Kerberos Clock Skew'
                status   = $st
                summary  = $sum
                data     = @{
                    dcHost    = $dcInfo.dcHost
                    offsetSec = $offsetSec
                    absSec    = $absSec
                    direction = $direction
                    humanSkew = $formatted
                    method    = $skew.method
                    localTime = $localNow.ToString('yyyy-MM-dd HH:mm:ss')
                    dcTime    = $dcApprox.ToString('yyyy-MM-dd HH:mm:ss')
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
            }
            messages = @(
                "Disabled local admin(s): $(if ($la.disabled.Count -gt 0) { $la.disabled -join ', ' } else { 'None' })",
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
            }
            messages = @(
                "Use .\<name> at UAC prompts to elevate locally without contacting the domain.",
                "Disabled local admin(s): $(if ($la.disabled.Count -gt 0) { $la.disabled -join ', ' } else { 'None' })",
                "Domain/external members: $($la.domainMembers.Count), Unresolved SIDs: $($la.unresolvedSids.Count)"
            )
        }
    }
}

Write-Result -Id 'diag_domain' -Status 'ok' -Summary "Ran $($tests.Count) domain tests" -Data @{ tests = $tests } -Messages @()
exit 0
