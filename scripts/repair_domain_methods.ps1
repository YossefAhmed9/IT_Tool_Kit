param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [ValidateSet('UserQuickFix', 'AdLdapCheckRepair', 'RemoteWinRM', 'ExportBundle')]
    [string]$Method = 'UserQuickFix',
    [string]$TargetComputer = '',
    [string]$TargetDomain = '',
    [string]$PcNameOverride = '',
    [string]$CheckAccount = '',
    [string]$OutputDir = '',
    [switch]$ReadCredentialsFromStdin
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

function Escape-LdapFilterValue {
    param([AllowEmptyString()][string]$Value)
    if ([string]::IsNullOrEmpty($Value)) { return '' }
    return $Value.Replace('\', '\5c').Replace('*', '\2a').Replace('(', '\28').Replace(')', '\29').Replace([string][char]0, '\00')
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

function Get-KerberosTicketCount {
    $prevEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $out = (& klist 2>&1) | Out-String
        if ($out -match 'Cached Tickets:\s*\((\d+)\)') {
            return [int]$Matches[1]
        }
    } catch {} finally {
        $ErrorActionPreference = $prevEap
    }
    return $null
}

function Get-CachedLogonsCount {
    try {
        $val = (Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' -Name 'CachedLogonsCount' -ErrorAction SilentlyContinue).CachedLogonsCount
        if ($null -ne $val -and "$val" -match '^\d+$') {
            return [int]$val
        }
    } catch {}
    return $null
}

function Get-AdServicesSnapshot {
    $svcNames = @('Dnscache', 'LanmanWorkstation', 'Netlogon', 'W32Time', 'WinRM')
    $map = [ordered]@{}
    foreach ($n in $svcNames) {
        try {
            $s = Get-Service -Name $n -ErrorAction SilentlyContinue
            if ($null -ne $s) {
                $map[$n] = [ordered]@{
                    status    = [string]$s.Status
                    startType = [string]$s.StartType
                }
            } else {
                $map[$n] = [ordered]@{
                    status    = 'Missing'
                    startType = 'Unknown'
                }
            }
        } catch {
            $map[$n] = [ordered]@{
                status    = 'Unknown'
                startType = 'Unknown'
            }
        }
    }
    return $map
}

function Get-PublicDnsInfo {
    $publicDnsList = @('8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9')
    $dnsServers = @()
    $publicDnsFound = @()
    $publicDnsAdapters = @()
    try {
        $upAdapters = @(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' })
        foreach ($ad in $upAdapters) {
            $addrs = @(Get-DnsClientServerAddress -InterfaceIndex $ad.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                Select-Object -ExpandProperty ServerAddresses)
            $adHasPublic = $false
            foreach ($ip in $addrs) {
                $ipStr = [string]$ip
                if ($ipStr -and ($dnsServers -notcontains $ipStr)) { $dnsServers += $ipStr }
                if ($publicDnsList -contains $ipStr) {
                    $adHasPublic = $true
                    if ($publicDnsFound -notcontains $ipStr) { $publicDnsFound += $ipStr }
                }
            }
            if ($adHasPublic -and ($publicDnsAdapters -notcontains [string]$ad.Name)) {
                $publicDnsAdapters += [string]$ad.Name
            }
        }
    } catch {}
    return @{
        dnsServers        = @($dnsServers)
        publicDnsFound    = @($publicDnsFound)
        publicDnsAdapters = @($publicDnsAdapters)
    }
}

function Get-AdDomainEnvironment {
    param([string]$DomainOverride = '')
    $cs = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction SilentlyContinue
    $partOfDomain = [bool]($cs -and $cs.PartOfDomain)
    $domain = if (-not [string]::IsNullOrWhiteSpace($DomainOverride)) {
        $DomainOverride.Trim()
    } elseif ($partOfDomain) {
        [string]$cs.Domain
    } else {
        ''
    }
    $pcName = if ($cs -and $cs.Name) { [string]$cs.Name } else { [string]$env:COMPUTERNAME }
    $dcInfo = @{ dcHost = ''; netbios = ''; method = ''; error = '' }
    $ports = [ordered]@{ '53' = $false; '88' = $false; '123' = $false; '389' = $false; '445' = $false }
    $clockSkew = $null
    if ($domain -and (Test-SafeHostName -Name $domain)) {
        $dcInfo = Find-DomainController -Domain $domain
        if ($dcInfo.dcHost) {
            foreach ($p in @(53, 88, 123, 389, 445)) {
                $ports["$p"] = Test-TcpPortFast -HostName $dcInfo.dcHost -Port $p -TimeoutMs 1500
            }
            $clockSkew = Get-ClockSkewVsHost -HostName $dcInfo.dcHost
        }
    }
    $dnsInfo = Get-PublicDnsInfo
    $services = Get-AdServicesSnapshot
    $cachedLogons = Get-CachedLogonsCount
    $ticketCount = Get-KerberosTicketCount

    return @{
        partOfDomain        = $partOfDomain
        domain              = $domain
        netbios             = if ($dcInfo.netbios) { $dcInfo.netbios } elseif ($domain) { ($domain.Split('.')[0]).ToUpperInvariant() } else { '' }
        pcName              = $pcName
        dcHost              = $dcInfo.dcHost
        dcMethod            = $dcInfo.method
        ports               = $ports
        dcReachable         = [bool]($dcInfo.dcHost -and $ports['88'] -and $ports['389'])
        clockSkew           = $clockSkew
        dnsServers          = @($dnsInfo.dnsServers)
        publicDnsFound      = @($dnsInfo.publicDnsFound)
        publicDnsAdapters   = @($dnsInfo.publicDnsAdapters)
        services            = $services
        cachedLogonsCount   = $cachedLogons
        kerberosTicketCount = $ticketCount
    }
}

function Read-CredentialsFromInput {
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
    return @{
        rawUser  = $rawUser
        plainPwd = $plainPwd
    }
}

function Build-DomainFixOneLiner {
    param(
        [string]$DcHost = '',
        [string]$Domain = ''
    )
    $safeDc = if (Test-SafeHostName -Name $DcHost) { $DcHost } else { 'DC-HOST' }
    $safeDom = if (Test-SafeHostName -Name $Domain) { $Domain } else { 'DOMAIN.LOCAL' }
    $psBlock = "`$pub=@('8.8.8.8','8.8.4.4','1.1.1.1','1.0.0.1','9.9.9.9');Get-NetAdapter|Where-Object Status -eq 'Up'|ForEach-Object{`$idx=`$_.ifIndex;`$d=(Get-DnsClientServerAddress -InterfaceIndex `$idx -AddressFamily IPv4 -EA 0).ServerAddresses;if(`$d|Where-Object{`$pub -contains `$_}){Set-DnsClientServerAddress -InterfaceIndex `$idx -ResetServerAddresses -EA 0}};foreach(`$s in 'Dnscache','LanmanWorkstation','Netlogon','W32Time'){Set-Service `$s -StartupType Automatic -EA 0;Start-Service `$s -EA 0};`$u=New-Object Net.Sockets.UdpClient;`$u.Client.ReceiveTimeout=2500;try{`$u.Connect('$safeDc',123);`$b=New-Object byte[] 48;`$b[0]=0x1B;`$null=`$u.Send(`$b,48);`$r=`$u.Receive([ref](New-Object Net.IPEndPoint([Net.IPAddress]::Any,0)));`$i=[BitConverter]::ToUInt32([byte[]]@(`$r[43],`$r[42],`$r[41],`$r[40]),0);Set-Date ((New-Object DateTime(1900,1,1,0,0,0,'Utc')).AddSeconds(`$i).ToLocalTime())}catch{}finally{`$u.Close()}"
    return "powershell -NoProfile -ExecutionPolicy Bypass -Command `"$psBlock`" & reg add `"HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Config`" /v MaxPosPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f & reg add `"HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Config`" /v MaxNegPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f & w32tm /config /syncfromflags:domhier /update & w32tm /resync /rediscover /force & ipconfig /flushdns & ipconfig /registerdns & klist -li 0x3e7 purge & nltest /sc_reset:$safeDom\$safeDc & gpupdate /force"
}

if ($Mode -eq 'Undo') {
    Write-Result -Id 'domain_fix_toolkit' -Status 'unsupported' -Summary 'Domain Problem Solver changes cannot be undone automatically' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
    exit 0
}

try {
    $isAdmin = Test-IsAdmin

    if ($Mode -eq 'Preview') {
        Write-Progress2 -Percent 30 -Text 'Inspecting domain health without elevation'
        $envInfo = Get-AdDomainEnvironment -DomainOverride $TargetDomain
        $issues = @()
        $recommended = @()

        if ($envInfo.partOfDomain) {
            if ($envInfo.publicDnsFound.Count -gt 0) {
                $issues += "Static public DNS detected ($($envInfo.publicDnsFound -join ', '))"
                $recommended += 'ExportBundle'
            }
            if (-not $envInfo.dcReachable) {
                $issues += 'Domain Controller unreachable on Kerberos(88)/LDAP(389)'
                $recommended += 'UserQuickFix'
            }
            if ($envInfo.services.Netlogon.status -ne 'Running') {
                $issues += "Netlogon service is $($envInfo.services.Netlogon.status)"
                $recommended += 'RemoteWinRM'
                $recommended += 'ExportBundle'
            }
            if ($envInfo.services.W32Time.status -ne 'Running') {
                $issues += "W32Time service is $($envInfo.services.W32Time.status)"
                $recommended += 'ExportBundle'
            }
            if ($envInfo.clockSkew -and $envInfo.clockSkew.ok -and $envInfo.clockSkew.absSec -ge 240) {
                $issues += "Severe clock skew: $(Format-ClockSkew -OffsetSec $envInfo.clockSkew.offsetSec -TargetHost $envInfo.dcHost)"
                $recommended += 'RemoteWinRM'
                $recommended += 'ExportBundle'
            }
            if ($envInfo.dcReachable) {
                $recommended += 'AdLdapCheckRepair'
            }
            if ($envInfo.services.WinRM.status -eq 'Running') {
                $recommended += 'RemoteWinRM'
            }
        }
        $recommended = @($recommended + @('UserQuickFix', 'ExportBundle') | Select-Object -Unique)

        $methods = @(
            @{ id = 'UserQuickFix'; label = 'User-Mode Quick Fix (0 UAC)'; description = 'Flush DNS, purge Kerberos tickets, refresh user GPO, and re-check DC/clock/services.' },
            @{ id = 'AdLdapCheckRepair'; label = 'AD LDAP Check & Re-Enable (0 Local UAC)'; description = 'Query DC directly via LDAP with Domain Admin creds to inspect/re-enable PC account and check user lockout.' },
            @{ id = 'RemoteWinRM'; label = 'Remote WinRM Fix (0 Local UAC)'; description = 'Repair DNS, AD services, clock, Kerberos, and secure channel remotely over WinRM (5985/5986).' },
            @{ id = 'ExportBundle'; label = 'Export Offline / RMM Fix Bundle (0 UAC)'; description = 'Write standalone .ps1, .cmd, JARVIS one-liner, and remote tech script (no passwords saved).' }
        )

        $changes = @($methods | ForEach-Object {
            Write-Change -Type 'method' -Target $_.id -Before 'no local UAC' -After $_.label
        })

        $msgs = @()
        if ($issues.Count -gt 0) {
            $msgs += "Detected issue(s): $($issues -join ' | ')"
        } else {
            $msgs += if ($envInfo.partOfDomain) { "Domain environment ready ($($envInfo.domain))." } else { 'PC is currently in a Workgroup (non-domain). Export/LDAP methods remain available.' }
        }
        if ($null -ne $envInfo.cachedLogonsCount) {
            $msgs += "CachedLogonsCount: $($envInfo.cachedLogonsCount) $(if ($envInfo.cachedLogonsCount -eq 0) { '(offline cached domain logon BLOCKED by GPO)' } else { '(offline cached domain logon allowed)' })"
        }
        if ($null -ne $envInfo.kerberosTicketCount) {
            $msgs += "Cached Kerberos tickets (current user): $($envInfo.kerberosTicketCount)"
        }

        $status = if ($issues.Count -gt 0) { 'warn' } else { 'ok' }
        $summary = if ($issues.Count -gt 0) {
            "Preview: $($issues.Count) domain issue(s) found — $($methods.Count) non-UAC fix methods ready"
        } else {
            "Preview: 4 non-UAC domain repair methods ready"
        }

        Write-Progress2 -Percent 100 -Text 'Done'
        Write-Result -Id 'domain_fix_toolkit' -Status $status -Summary $summary `
            -Data @{
                isAdmin             = $isAdmin
                partOfDomain        = $envInfo.partOfDomain
                domain              = $envInfo.domain
                pcName              = $envInfo.pcName
                dcHost              = $envInfo.dcHost
                dcReachable         = $envInfo.dcReachable
                ports               = $envInfo.ports
                dnsServers          = @($envInfo.dnsServers)
                publicDnsFound      = @($envInfo.publicDnsFound)
                publicDnsAdapters   = @($envInfo.publicDnsAdapters)
                services            = $envInfo.services
                cachedLogonsCount   = $envInfo.cachedLogonsCount
                kerberosTicketCount = $envInfo.kerberosTicketCount
                clockSkewSec        = if ($envInfo.clockSkew -and $envInfo.clockSkew.ok) { $envInfo.clockSkew.offsetSec } else { $null }
                clockSkewAbsSec     = if ($envInfo.clockSkew -and $envInfo.clockSkew.ok) { $envInfo.clockSkew.absSec } else { $null }
                issues              = @($issues)
                recommendedMethods  = @($recommended)
                methods             = @($methods)
            } -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    # Apply mode branches (ALL work without local elevation!)
    $prevEap = $ErrorActionPreference

    if ($Method -eq 'UserQuickFix') {
        $changes = @()
        $msgs = @()

        Write-Progress2 -Percent 20 -Text 'Flushing DNS resolver cache'
        try {
            $ErrorActionPreference = 'Continue'
            $flushOut = ((& ipconfig /flushdns 2>&1) | Out-String).Trim()
            $flushExit = $LASTEXITCODE
            $changes += (Write-Change -Type 'command' -Target 'ipconfig /flushdns' -Before 'user' -After "exit=$flushExit")
            if ($flushOut) { $msgs += "DNS flush: $flushOut" }
        } finally {
            $ErrorActionPreference = $prevEap
        }

        Write-Progress2 -Percent 45 -Text 'Purging cached user Kerberos tickets'
        try {
            $ErrorActionPreference = 'Continue'
            $kOut = ((& klist purge 2>&1) | Out-String).Trim()
            $kExit = $LASTEXITCODE
            $changes += (Write-Change -Type 'command' -Target 'klist purge' -Before 'kerberos cache' -After "exit=$kExit")
            if ($kOut) { $msgs += "Kerberos purge: $(($kOut -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -Last 2) -join ' | ')" }
        } finally {
            $ErrorActionPreference = $prevEap
        }

        Write-Progress2 -Percent 65 -Text 'Refreshing user Group Policy'
        try {
            $ErrorActionPreference = 'Continue'
            $gpOut = (('N' | & gpupdate /target:user /force 2>&1) | Out-String).Trim()
            $gpExit = $LASTEXITCODE
            $changes += (Write-Change -Type 'command' -Target 'gpupdate /target:user /force' -Before 'user GPO' -After "exit=$gpExit")
            if ($gpOut) { $msgs += "User GPO: $(($gpOut -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -Last 2) -join ' | ')" }
        } finally {
            $ErrorActionPreference = $prevEap
        }

        Write-Progress2 -Percent 85 -Text 'Re-checking DC reachability, clock skew, and AD services'
        $envAfter = Get-AdDomainEnvironment -DomainOverride $TargetDomain
        $remaining = @()
        if ($envAfter.partOfDomain) {
            if ($envAfter.publicDnsFound.Count -gt 0) {
                $remaining += "Public DNS ($($envAfter.publicDnsFound -join ', '))"
                $msgs += 'Next step: Use Method 3 (Remote WinRM) or Method 4 (Export Bundle / JARVIS) to reset static public DNS to DHCP.'
            }
            if (-not $envAfter.dcReachable) {
                $remaining += 'DC unreachable (ports 88/389)'
                $msgs += 'Next step: Check Ethernet/VLAN and internal DNS servers.'
            }
            if ($envAfter.services.Netlogon.status -ne 'Running') {
                $remaining += "Netlogon=$($envAfter.services.Netlogon.status)"
                $msgs += 'Next step: Start Netlogon via Method 3 (Remote WinRM) or Method 4 (JARVIS SYSTEM one-liner).'
            }
            if ($envAfter.services.W32Time.status -ne 'Running') {
                $remaining += "W32Time=$($envAfter.services.W32Time.status)"
            }
            if ($envAfter.clockSkew -and $envAfter.clockSkew.ok -and $envAfter.clockSkew.absSec -ge 240) {
                $skewTxt = Format-ClockSkew -OffsetSec $envAfter.clockSkew.offsetSec -TargetHost $envAfter.dcHost
                $remaining += "Clock skew ($skewTxt)"
                $msgs += 'Next step: Fix clock via Method 3 (Remote WinRM), Method 4 (JARVIS one-liner), or BIOS/UEFI clock (Method 5).'
            }
            if ($envAfter.dcReachable) {
                $msgs += 'Tip: Run Method 2 (AD LDAP Check & Re-Enable) to verify the PC computer object and user lockout directly on the DC with zero local UAC.'
            }
        }
        if ($null -ne $envAfter.cachedLogonsCount) {
            $msgs += "CachedLogonsCount: $($envAfter.cachedLogonsCount)"
        }

        $status = if ($remaining.Count -gt 0) { 'warn' } else { 'ok' }
        $summary = if ($remaining.Count -gt 0) {
            "User-mode fix ran (0 UAC), but remaining issue(s): $($remaining -join ' | ')"
        } else {
            'User-mode quick fix completed (DNS flushed, Kerberos purged, user GPO refreshed)'
        }

        Write-Progress2 -Percent 100 -Text 'Done'
        Write-Result -Id 'domain_fix_toolkit' -Status $status -Summary $summary `
            -Data @{
                method            = 'UserQuickFix'
                partOfDomain      = $envAfter.partOfDomain
                domain            = $envAfter.domain
                dcHost            = $envAfter.dcHost
                dcReachable       = $envAfter.dcReachable
                ports             = $envAfter.ports
                services          = $envAfter.services
                publicDnsFound    = @($envAfter.publicDnsFound)
                cachedLogonsCount = $envAfter.cachedLogonsCount
                clockSkewSec      = if ($envAfter.clockSkew -and $envAfter.clockSkew.ok) { $envAfter.clockSkew.offsetSec } else { $null }
                remainingIssues   = @($remaining)
            } -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ($Method -eq 'AdLdapCheckRepair') {
        $creds = Read-CredentialsFromInput
        $rawUser = $creds.rawUser
        $plainPwd = $creds.plainPwd
        try {
            if ([string]::IsNullOrWhiteSpace($rawUser) -or [string]::IsNullOrWhiteSpace($plainPwd)) {
                Write-Result -Id 'domain_fix_toolkit' -Status 'fail' `
                    -Summary 'Domain Admin credentials are required for AD LDAP check/repair' `
                    -Data @{ method = 'AdLdapCheckRepair' } -Messages @('Pass credentials via modal or ITTOOLKIT_DOMAIN_USER/ITTOOLKIT_DOMAIN_PASS.') `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            $cs = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction SilentlyContinue
            $effectiveDomain = if (-not [string]::IsNullOrWhiteSpace($TargetDomain)) { $TargetDomain.Trim() } elseif ($cs -and $cs.PartOfDomain) { [string]$cs.Domain } else { '' }
            if (-not (Test-SafeHostName -Name $effectiveDomain)) {
                Write-Result -Id 'domain_fix_toolkit' -Status 'fail' `
                    -Summary 'TargetDomain is required (PC is not domain-joined)' `
                    -Data @{ method = 'AdLdapCheckRepair' } -Messages @('Enter a valid AD domain name (e.g. campus.edu).') `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            $pcName = if (-not [string]::IsNullOrWhiteSpace($PcNameOverride)) { $PcNameOverride.Trim() } elseif ($cs -and $cs.Name) { [string]$cs.Name } else { [string]$env:COMPUTERNAME }
            Write-Progress2 -Percent 20 -Text "Locating Domain Controller for $effectiveDomain"
            $dcInfo = Find-DomainController -Domain $effectiveDomain
            if (-not $dcInfo.dcHost -or -not (Test-TcpPortFast -HostName $dcInfo.dcHost -Port 389 -TimeoutMs 2000)) {
                Write-Result -Id 'domain_fix_toolkit' -Status 'fail' `
                    -Summary "LDAP (389) unreachable on DC for $effectiveDomain" `
                    -Data @{ method = 'AdLdapCheckRepair'; domain = $effectiveDomain; dcHost = $dcInfo.dcHost } `
                    -Messages @('Check network/DNS connectivity to the Domain Controller.') `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            Add-Type -AssemblyName System.DirectoryServices
            $resolvedUser = Resolve-DomainUsername -RawUser $rawUser -Domain $effectiveDomain -NetBios $dcInfo.netbios
            $authType = [System.DirectoryServices.AuthenticationTypes]::Secure

            Write-Progress2 -Percent 40 -Text "Binding to LDAP://$($dcInfo.dcHost)/RootDSE"
            $rootDse = New-Object System.DirectoryServices.DirectoryEntry("LDAP://$($dcInfo.dcHost)/RootDSE", $resolvedUser, $plainPwd, $authType)
            $defaultNc = [string]$rootDse.Properties['defaultNamingContext'].Value
            if ([string]::IsNullOrWhiteSpace($defaultNc)) {
                throw 'LDAP bind succeeded but defaultNamingContext was empty.'
            }

            $searchRoot = New-Object System.DirectoryServices.DirectoryEntry("LDAP://$($dcInfo.dcHost)/$defaultNc", $resolvedUser, $plainPwd, $authType)
            $changes = @()
            $msgs = @("LDAP bind OK on $($dcInfo.dcHost) (0 local UAC required)")

            # 1. Inspect & repair computer account
            Write-Progress2 -Percent 60 -Text "Checking AD computer object $pcName$"
            $escPcSam = Escape-LdapFilterValue "${pcName}`$"
            $compSearcher = New-Object System.DirectoryServices.DirectorySearcher($searchRoot)
            $compSearcher.Filter = "(&(objectCategory=computer)(sAMAccountName=$escPcSam))"
            $compSearcher.PropertiesToLoad.AddRange(@('distinguishedName', 'userAccountControl', 'lockoutTime', 'pwdLastSet', 'dNSHostName'))
            $compRes = $compSearcher.FindOne()

            $computerInfo = [ordered]@{ exists = $false; name = "${pcName}`$" }
            $fixedAny = $false
            $status = 'ok'

            if ($null -eq $compRes) {
                $status = 'warn'
                $msgs += "COMPUTER MISSING IN AD: ${pcName}`$ was not found under $defaultNc (object may be deleted/renamed — restore from AD Recycle Bin or rejoin)."
            } else {
                $dn = [string]$compRes.Properties['distinguishedname'][0]
                $uac = if ($compRes.Properties['useraccountcontrol'].Count -gt 0) { [int]$compRes.Properties['useraccountcontrol'][0] } else { 0 }
                $lockTime = if ($compRes.Properties['lockouttime'].Count -gt 0) { [int64]$compRes.Properties['lockouttime'][0] } else { [int64]0 }
                $pwdLastSet = if ($compRes.Properties['pwdlastset'].Count -gt 0) { [int64]$compRes.Properties['pwdlastset'][0] } else { [int64]0 }
                $dnsHost = if ($compRes.Properties['dnshostname'].Count -gt 0) { [string]$compRes.Properties['dnshostname'][0] } else { '' }
                $isDisabled = (($uac -band 0x2) -ne 0)
                $isLocked = ($lockTime -gt 0)
                $pwdAgeDays = $null
                if ($pwdLastSet -gt 0) {
                    try {
                        $pwdDate = [DateTime]::FromFileTimeUtc($pwdLastSet)
                        $pwdAgeDays = [Math]::Round(([DateTime]::UtcNow - $pwdDate).TotalDays, 1)
                    } catch {}
                }

                if ($isDisabled -or $isLocked) {
                    $compEntry = $compRes.GetDirectoryEntry()
                    if ($isDisabled) {
                        $newUac = ($uac -bxor 0x2)
                        $compEntry.Properties['userAccountControl'].Value = $newUac
                        $compEntry.CommitChanges()
                        $isDisabled = $false
                        $fixedAny = $true
                        $changes += (Write-Change -Type 'ad_ldap' -Target $dn -Before 'disabled (UAC 0x2)' -After 'enabled in AD')
                        $msgs += "Re-enabled disabled AD computer account: $dn"
                    }
                    if ($isLocked) {
                        $compEntry.Properties['lockoutTime'].Value = 0
                        $compEntry.CommitChanges()
                        $isLocked = $false
                        $fixedAny = $true
                        $changes += (Write-Change -Type 'ad_ldap' -Target $dn -Before "locked (lockoutTime=$lockTime)" -After 'unlocked in AD')
                        $msgs += "Unlocked AD computer account: $dn"
                    }
                } else {
                    $msgs += "AD computer account OK: $dn (enabled, unlocked, pwdLastSet age: $(if ($null -ne $pwdAgeDays) { "$pwdAgeDays days" } else { 'unknown' }))"
                }

                $computerInfo = [ordered]@{
                    exists            = $true
                    name              = "${pcName}`$"
                    distinguishedName = $dn
                    enabled           = (-not $isDisabled)
                    locked            = $isLocked
                    pwdAgeDays        = $pwdAgeDays
                    dnsHostName       = $dnsHost
                }
            }

            # 2. Inspect target user (or supplied Domain Admin) for lockout / disabled / expired
            Write-Progress2 -Percent 80 -Text 'Checking user account status in AD'
            $acctToCheck = if (-not [string]::IsNullOrWhiteSpace($CheckAccount)) { $CheckAccount.Trim() } else { $rawUser.Trim() }
            $samCand = $acctToCheck
            if ($samCand.Contains('\')) { $samCand = ($samCand -split '\\')[-1] }
            if ($samCand.Contains('@')) { $samCand = ($samCand -split '@')[0] }
            $escSam = Escape-LdapFilterValue $samCand
            $escUpn = Escape-LdapFilterValue $acctToCheck

            $userSearcher = New-Object System.DirectoryServices.DirectorySearcher($searchRoot)
            $userSearcher.Filter = "(&(objectCategory=person)(objectClass=user)(|(sAMAccountName=$escSam)(userPrincipalName=$escUpn)))"
            $userSearcher.PropertiesToLoad.AddRange(@('sAMAccountName', 'distinguishedName', 'userAccountControl', 'lockoutTime', 'accountExpires'))
            $userRes = $userSearcher.FindOne()

            $userInfo = [ordered]@{ checked = $acctToCheck; found = $false }
            if ($null -ne $userRes) {
                $uSam = [string]$userRes.Properties['samaccountname'][0]
                $uDn = [string]$userRes.Properties['distinguishedname'][0]
                $uUac = if ($userRes.Properties['useraccountcontrol'].Count -gt 0) { [int]$userRes.Properties['useraccountcontrol'][0] } else { 0 }
                $uLock = if ($userRes.Properties['lockouttime'].Count -gt 0) { [int64]$userRes.Properties['lockouttime'][0] } else { [int64]0 }
                $uExp = if ($userRes.Properties['accountexpires'].Count -gt 0) { [int64]$userRes.Properties['accountexpires'][0] } else { [int64]0 }
                $uDisabled = (($uUac -band 0x2) -ne 0)
                $uLocked = ($uLock -gt 0)
                $uExpired = $false
                if ($uExp -gt 0 -and $uExp -lt [int64]::MaxValue) {
                    try {
                        $expDt = [DateTime]::FromFileTimeUtc($uExp)
                        if ($expDt -lt [DateTime]::UtcNow) { $uExpired = $true }
                    } catch {}
                }
                if ($uDisabled -or $uLocked -or $uExpired) {
                    $status = 'warn'
                    $msgs += "User '$uSam' issue in AD: disabled=$uDisabled, locked=$uLocked, expired=$uExpired"
                } else {
                    $msgs += "User '$uSam' is healthy in AD (enabled, unlocked, not expired)."
                }
                $userInfo = [ordered]@{
                    checked           = $acctToCheck
                    found             = $true
                    samAccountName    = $uSam
                    distinguishedName = $uDn
                    disabled          = $uDisabled
                    locked            = $uLocked
                    expired           = $uExpired
                }
            } else {
                $msgs += "Could not find user object '$acctToCheck' in AD search."
            }

            $summary = if (-not $computerInfo.exists) {
                "AD LDAP: computer ${pcName}`$ is MISSING in AD (needs rejoin or Recycle Bin restore)"
            } elseif ($fixedAny) {
                "AD LDAP: repaired ${pcName}`$ directly in Active Directory (0 local UAC)"
            } elseif ($status -eq 'warn') {
                "AD LDAP: verified ${pcName}`$, but user account warning detected"
            } else {
                "AD LDAP: ${pcName}`$ and user account are both healthy in Active Directory"
            }

            Write-Progress2 -Percent 100 -Text 'Done'
            Write-Result -Id 'domain_fix_toolkit' -Status $status -Summary $summary `
                -Data @{
                    method   = 'AdLdapCheckRepair'
                    domain   = $effectiveDomain
                    dcHost   = $dcInfo.dcHost
                    fixedAny = $fixedAny
                    computer = $computerInfo
                    user     = $userInfo
                } -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        } finally {
            $plainPwd = ''
        }
        exit 0
    }

    if ($Method -eq 'RemoteWinRM') {
        if (-not (Test-SafeHostName -Name $TargetComputer)) {
            Write-Result -Id 'domain_fix_toolkit' -Status 'fail' `
                -Summary "Invalid TargetComputer hostname: '$TargetComputer'" `
                -Data @{ method = 'RemoteWinRM'; blocked = $true } `
                -Messages @('Provide a valid hostname or IP address without spaces or special characters.') `
                -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
            exit 0
        }

        $creds = Read-CredentialsFromInput
        $rawUser = $creds.rawUser
        $plainPwd = $creds.plainPwd
        try {
            if ([string]::IsNullOrWhiteSpace($rawUser) -or [string]::IsNullOrWhiteSpace($plainPwd)) {
                Write-Result -Id 'domain_fix_toolkit' -Status 'fail' `
                    -Summary 'Credentials are required for Remote WinRM repair' `
                    -Data @{ method = 'RemoteWinRM'; targetComputer = $TargetComputer } `
                    -Messages @('Enter Domain Admin or remote Local Admin credentials.') `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            Write-Progress2 -Percent 20 -Text "Checking WinRM ports (5985/5986) on $TargetComputer"
            $p5985 = Test-TcpPortFast -HostName $TargetComputer -Port 5985 -TimeoutMs 2000
            $p5986 = Test-TcpPortFast -HostName $TargetComputer -Port 5986 -TimeoutMs 2000
            if (-not $p5985 -and -not $p5986) {
                Write-Result -Id 'domain_fix_toolkit' -Status 'fail' `
                    -Summary "WinRM unreachable on $TargetComputer (ports 5985/5986 closed or blocked)" `
                    -Data @{ method = 'RemoteWinRM'; targetComputer = $TargetComputer; port5985 = $false; port5986 = $false } `
                    -Messages @(
                        'WinRM may be disabled or blocked by firewall on the target PC.',
                        'Use Method 4 (Export Offline / JARVIS Fix Bundle) instead to run locally as SYSTEM via RMM.'
                    ) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                exit 0
            }

            $secPwd = ConvertTo-SecureString -String $plainPwd -AsPlainText -Force
            $plainPwd = ''
            $cred = New-Object System.Management.Automation.PSCredential($rawUser, $secPwd)

            $useSsl = (-not $p5985 -and $p5986)
            $icmParams = @{
                ComputerName = $TargetComputer
                Credential   = $cred
                ErrorAction  = 'Stop'
            }
            if ($useSsl) { $icmParams['UseSSL'] = $true }

            Write-Progress2 -Percent 45 -Text "Running remote repair on $TargetComputer"
            $remoteOut = Invoke-Command @icmParams -ArgumentList @($TargetDomain) -ScriptBlock {
                param($PassedDomain)
                $log = @()
                $pub = @('8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9')
                try {
                    Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' } | ForEach-Object {
                        $idx = $_.ifIndex
                        $addrs = @((Get-DnsClientServerAddress -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue).ServerAddresses)
                        if ($addrs | Where-Object { $pub -contains $_ }) {
                            Set-DnsClientServerAddress -InterfaceIndex $idx -ResetServerAddresses -ErrorAction SilentlyContinue
                            $log += "Reset public DNS to DHCP on $($_.Name)"
                        }
                    }
                } catch {}

                $null = & ipconfig /flushdns 2>&1
                $null = & ipconfig /registerdns 2>&1
                $log += 'Flushed and registered DNS'

                foreach ($s in 'Dnscache', 'LanmanWorkstation', 'Netlogon', 'W32Time') {
                    try {
                        Set-Service -Name $s -StartupType Automatic -ErrorAction SilentlyContinue
                        Start-Service -Name $s -ErrorAction SilentlyContinue
                    } catch {}
                }
                $log += 'Ensured Dnscache/LanmanWorkstation/Netlogon/W32Time running'

                $null = & reg.exe add 'HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Config' /v MaxPosPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f 2>&1
                $null = & reg.exe add 'HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Config' /v MaxNegPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f 2>&1
                $null = & w32tm /config /syncfromflags:domhier /update 2>&1

                $csR = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction SilentlyContinue
                $dom = if ($csR -and $csR.PartOfDomain) { [string]$csR.Domain } else { [string]$PassedDomain }
                $dcHost = ''
                if ($dom) {
                    try {
                        $srv = @(Resolve-DnsName -Name "_ldap._tcp.dc._msdcs.$dom" -Type SRV -ErrorAction Stop | Where-Object { $_.NameTarget })
                        if ($srv.Count -gt 0) { $dcHost = ([string]$srv[0].NameTarget).TrimEnd('.') }
                    } catch {}
                }

                if ($dcHost) {
                    $udp = $null
                    try {
                        $udp = New-Object System.Net.Sockets.UdpClient
                        $udp.Client.SendTimeout = 2500
                        $udp.Client.ReceiveTimeout = 2500
                        $udp.Connect($dcHost, 123)
                        $req = New-Object byte[] 48
                        $req[0] = 0x1B
                        $null = $udp.Send($req, 48)
                        $ep = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0)
                        $resp = $udp.Receive([ref]$ep)
                        if ($resp -and $resp.Length -ge 48 -and $resp[1] -ne 0) {
                            $intPart = [BitConverter]::ToUInt32([byte[]]@($resp[43], $resp[42], $resp[41], $resp[40]), 0)
                            $epoch = New-Object DateTime(1900, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
                            $dcUtc = $epoch.AddSeconds($intPart)
                            if ([Math]::Abs(($dcUtc - [DateTime]::UtcNow).TotalSeconds) -ge 60) {
                                Set-Date -Date $dcUtc.ToLocalTime() -ErrorAction Stop | Out-Null
                                $log += "Stepped remote clock to $dcHost NTP"
                            }
                        }
                    } catch {} finally {
                        if ($null -ne $udp) { try { $udp.Close(); $udp.Dispose() } catch {} }
                    }
                }
                $null = & w32tm /resync /rediscover /force 2>&1
                $null = & klist -li 0x3e7 purge 2>&1
                $log += 'Purged SYSTEM Kerberos tickets'

                $healthy = $false
                try { $healthy = [bool](Test-ComputerSecureChannel -ErrorAction SilentlyContinue) } catch {}
                if (-not $healthy) {
                    try {
                        $healthy = [bool](Test-ComputerSecureChannel -Repair -Credential $using:cred -ErrorAction SilentlyContinue)
                        if ($healthy) { $log += 'Repaired via Test-ComputerSecureChannel -Repair' }
                    } catch {}
                }
                if (-not $healthy -and $dom -and $dcHost) {
                    $null = & nltest "/sc_reset:$dom\$dcHost" 2>&1
                    try { $healthy = [bool](Test-ComputerSecureChannel -ErrorAction SilentlyContinue) } catch {}
                    if ($healthy) { $log += "Repaired via nltest /sc_reset:$dom\$dcHost" }
                }
                if (-not $healthy -and $dcHost) {
                    try {
                        Reset-ComputerMachinePassword -Server $dcHost -Credential $using:cred -ErrorAction SilentlyContinue
                        $healthy = [bool](Test-ComputerSecureChannel -ErrorAction SilentlyContinue)
                        if ($healthy) { $log += 'Repaired via Reset-ComputerMachinePassword' }
                    } catch {}
                }

                $null = ('N' | & gpupdate /force 2>&1)
                $log += 'Refreshed Group Policy'
                return [ordered]@{
                    computerName = $env:COMPUTERNAME
                    domain       = $dom
                    dcHost       = $dcHost
                    trustHealthy = $healthy
                    log          = @($log)
                }
            }

            $ok = [bool]$remoteOut.trustHealthy
            $changes = @(Write-Change -Type 'winrm' -Target $TargetComputer -Before 'remote repair' -After $(if ($ok) { 'trust healthy' } else { 'completed with warnings' }))
            Write-Progress2 -Percent 100 -Text 'Done'
            Write-Result -Id 'domain_fix_toolkit' -Status $(if ($ok) { 'ok' } else { 'warn' }) `
                -Summary $(if ($ok) { "Remote WinRM fix succeeded on $TargetComputer (secure channel healthy)" } else { "Remote WinRM fix ran on $TargetComputer, but secure channel still reports unhealthy" }) `
                -Data @{
                    method         = 'RemoteWinRM'
                    targetComputer = $TargetComputer
                    trustHealthy   = $ok
                    domain         = $remoteOut.domain
                    dcHost         = $remoteOut.dcHost
                } -Messages @($remoteOut.log) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        } finally {
            $plainPwd = ''
        }
        exit 0
    }

    if ($Method -eq 'ExportBundle') {
        Write-Progress2 -Percent 25 -Text 'Building standalone offline / RMM domain fix bundle'
        $cs = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction SilentlyContinue
        $rawPc = if (-not [string]::IsNullOrWhiteSpace($PcNameOverride)) { $PcNameOverride.Trim() } elseif ($cs -and $cs.Name) { [string]$cs.Name } else { [string]$env:COMPUTERNAME }
        $safePc = ($rawPc -replace '[^A-Za-z0-9_-]', '_')
        if ([string]::IsNullOrWhiteSpace($safePc)) { $safePc = 'PC' }

        $domain = if (-not [string]::IsNullOrWhiteSpace($TargetDomain)) { $TargetDomain.Trim() } elseif ($cs -and $cs.PartOfDomain) { [string]$cs.Domain } else { 'DOMAIN.LOCAL' }
        $dcInfo = @{ dcHost = '' }
        if (Test-SafeHostName -Name $domain) {
            $dcInfo = Find-DomainController -Domain $domain
        }
        $dcHost = if ($dcInfo.dcHost) { $dcInfo.dcHost } else { 'DC-HOST' }
        $safeDc = if (Test-SafeHostName -Name $dcHost) { $dcHost } else { 'DC-HOST' }
        $safeDom = if (Test-SafeHostName -Name $domain) { $domain } else { 'DOMAIN.LOCAL' }

        $baseOut = if (-not [string]::IsNullOrWhiteSpace($OutputDir)) {
            [System.IO.Path]::GetFullPath($OutputDir)
        } else {
            Join-Path (Get-ToolkitRoot) 'reports'
        }
        $bundleDir = Join-Path $baseOut "domain_fix_$safePc"
        New-Item -ItemType Directory -Force -Path $bundleDir | Out-Null

        $ps1Path = Join-Path $bundleDir "Fix-Domain-$safePc.ps1"
        $cmdPath = Join-Path $bundleDir 'Run-Fix-Domain.cmd'
        $oneLinerPath = Join-Path $bundleDir 'JARVIS_OneLiner.txt'
        $remotePath = Join-Path $bundleDir 'Remote_Fix_From_TechPC.ps1'

        $oneLiner = Build-DomainFixOneLiner -DcHost $safeDc -Domain $safeDom

        $ps1Content = @"
# Standalone Domain Repair Script for $safePc (generated by IT Toolkit)
# No passwords stored. Run elevated or as SYSTEM (e.g. via JARVIS / RMM).
param(
    [string]`$Domain = '$safeDom',
    [string]`$DcHost = '$safeDc',
    [switch]`$PromptCredentialForTrust
)
`$ErrorActionPreference = 'Continue'
Write-Host "=== Domain Repair for `$env:COMPUTERNAME (`$Domain / `$DcHost) ===" -ForegroundColor Cyan

# 1. Reset static public DNS back to DHCP
`$pub = @('8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9')
Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { `$_.Status -eq 'Up' } | ForEach-Object {
    `$idx = `$_.ifIndex
    `$d = @((Get-DnsClientServerAddress -InterfaceIndex `$idx -AddressFamily IPv4 -ErrorAction SilentlyContinue).ServerAddresses)
    if (`$d | Where-Object { `$pub -contains `$_ }) {
        Write-Host "Resetting public DNS on `$(`$_.Name)..."
        Set-DnsClientServerAddress -InterfaceIndex `$idx -ResetServerAddresses -ErrorAction SilentlyContinue
    }
}
ipconfig /flushdns | Out-Null
ipconfig /registerdns | Out-Null

# 2. Ensure AD client services are running
foreach (`$s in 'Dnscache', 'LanmanWorkstation', 'Netlogon', 'W32Time') {
    Set-Service -Name `$s -StartupType Automatic -ErrorAction SilentlyContinue
    Start-Service -Name `$s -ErrorAction SilentlyContinue
}

# 3. Harden W32Time & force-step clock from DC SNTP if skewed >= 60s
reg.exe add 'HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Config' /v MaxPosPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f | Out-Null
reg.exe add 'HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Config' /v MaxNegPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f | Out-Null
w32tm /config /syncfromflags:domhier /update | Out-Null

if (`$DcHost -and `$DcHost -ne 'DC-HOST') {
    `$udp = New-Object System.Net.Sockets.UdpClient
    try {
        `$udp.Client.SendTimeout = 2500
        `$udp.Client.ReceiveTimeout = 2500
        `$udp.Connect(`$DcHost, 123)
        `$req = New-Object byte[] 48
        `$req[0] = 0x1B
        `$null = `$udp.Send(`$req, 48)
        `$ep = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0)
        `$resp = `$udp.Receive([ref]`$ep)
        if (`$resp -and `$resp.Length -ge 48 -and `$resp[1] -ne 0) {
            `$intPart = [BitConverter]::ToUInt32([byte[]]@(`$resp[43], `$resp[42], `$resp[41], `$resp[40]), 0)
            `$epoch = New-Object DateTime(1900, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
            `$dcUtc = `$epoch.AddSeconds(`$intPart)
            if ([Math]::Abs((`$dcUtc - [DateTime]::UtcNow).TotalSeconds) -ge 60) {
                Write-Host "Stepping clock to `$DcHost NTP (`$(`$dcUtc.ToLocalTime()))..."
                Set-Date -Date `$dcUtc.ToLocalTime() -ErrorAction SilentlyContinue | Out-Null
            }
        }
    } catch {} finally {
        `$udp.Close()
    }
}
w32tm /resync /rediscover /force

# 4. Purge SYSTEM Kerberos tickets & reset secure channel
klist -li 0x3e7 purge
nltest /sc_reset:`$Domain\`$DcHost

`$healthy = `$false
try { `$healthy = [bool](Test-ComputerSecureChannel -ErrorAction SilentlyContinue) } catch {}
if (-not `$healthy -and `$PromptCredentialForTrust) {
    `$cred = Get-Credential -Message "Enter Domain Admin credentials to repair `$Domain trust"
    if (`$cred) {
        `$healthy = [bool](Test-ComputerSecureChannel -Repair -Credential `$cred -ErrorAction SilentlyContinue)
        if (-not `$healthy) {
            Reset-ComputerMachinePassword -Server `$DcHost -Credential `$cred -ErrorAction SilentlyContinue
            `$healthy = [bool](Test-ComputerSecureChannel -ErrorAction SilentlyContinue)
        }
    }
}

'N' | gpupdate /force
Write-Host "Secure Channel Healthy: `$healthy" -ForegroundColor `$(if (`$healthy) { 'Green' } else { 'Yellow' })
"@

        $cmdContent = @"
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Fix-Domain-$safePc.ps1" -PromptCredentialForTrust
pause
"@

        $remoteContent = @"
# Run from any working technician PC to repair $safePc over WinRM (0 local UAC on target)
param(
    [string]`$TargetComputer = '$safePc',
    [string]`$Domain = '$safeDom'
)
`$cred = Get-Credential -Message "Enter Domain Admin credentials for WinRM repair on `$TargetComputer"
if (-not `$cred) { exit 1 }

Invoke-Command -ComputerName `$TargetComputer -Credential `$cred -ArgumentList @(`$Domain) -ScriptBlock {
    param(`$Dom)
    `$pub = @('8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9')
    Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { `$_.Status -eq 'Up' } | ForEach-Object {
        `$idx = `$_.ifIndex
        `$d = @((Get-DnsClientServerAddress -InterfaceIndex `$idx -AddressFamily IPv4 -ErrorAction SilentlyContinue).ServerAddresses)
        if (`$d | Where-Object { `$pub -contains `$_ }) {
            Set-DnsClientServerAddress -InterfaceIndex `$idx -ResetServerAddresses -ErrorAction SilentlyContinue
        }
    }
    ipconfig /flushdns | Out-Null
    ipconfig /registerdns | Out-Null
    foreach (`$s in 'Dnscache', 'LanmanWorkstation', 'Netlogon', 'W32Time') {
        Set-Service -Name `$s -StartupType Automatic -ErrorAction SilentlyContinue
        Start-Service -Name `$s -ErrorAction SilentlyContinue
    }
    reg.exe add 'HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Config' /v MaxPosPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f | Out-Null
    reg.exe add 'HKLM\SYSTEM\CurrentControlSet\Services\W32Time\Config' /v MaxNegPhaseCorrection /t REG_DWORD /d 0xFFFFFFFF /f | Out-Null
    w32tm /config /syncfromflags:domhier /update | Out-Null
    w32tm /resync /rediscover /force | Out-Null
    klist -li 0x3e7 purge | Out-Null
    `$healthy = [bool](Test-ComputerSecureChannel -Repair -Credential `$using:cred -ErrorAction SilentlyContinue)
    if (-not `$healthy) {
        nltest /sc_reset:`$Dom | Out-Null
        `$healthy = [bool](Test-ComputerSecureChannel -ErrorAction SilentlyContinue)
    }
    'N' | gpupdate /force | Out-Null
    "Target=`$env:COMPUTERNAME TrustHealthy=`$healthy"
}
"@

        Set-Content -LiteralPath $ps1Path -Value $ps1Content -Encoding UTF8
        Set-Content -LiteralPath $cmdPath -Value $cmdContent -Encoding ASCII
        Set-Content -LiteralPath $oneLinerPath -Value $oneLiner -Encoding UTF8
        Set-Content -LiteralPath $remotePath -Value $remoteContent -Encoding UTF8

        $files = @($ps1Path, $cmdPath, $oneLinerPath, $remotePath)
        $changes = @($files | ForEach-Object {
            Write-Change -Type 'file' -Target $_ -Before 'not created' -After 'exported (no passwords)'
        })

        Write-Progress2 -Percent 100 -Text 'Done'
        Write-Result -Id 'domain_fix_toolkit' -Status 'ok' `
            -Summary "Exported 4 standalone domain fix files to $bundleDir" `
            -Data @{
                method         = 'ExportBundle'
                bundleDir      = $bundleDir
                files          = @($files)
                jarvisOneLiner = $oneLiner
                domain         = $safeDom
                dcHost         = $safeDc
            } -Messages @(
                "Fix-Domain-$safePc.ps1: standalone local/SYSTEM repair script",
                'Run-Fix-Domain.cmd: double-click launcher',
                'JARVIS_OneLiner.txt: single-line SYSTEM CMD command',
                'Remote_Fix_From_TechPC.ps1: run from another PC over WinRM'
            ) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }
} catch {
    Write-Result -Id 'domain_fix_toolkit' -Status 'fail' -Summary 'Domain Problem Solver failed' `
        -Data @{ method = $Method } -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
}
exit 0
