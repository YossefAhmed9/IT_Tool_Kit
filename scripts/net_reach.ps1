param(
    [string]$Server = '',
    [string]$Printer = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

function Test-TcpOpen {
    param([string]$HostName, [int]$Port, [int]$TimeoutMs = 1500)
    $c = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $c.BeginConnect($HostName, $Port, $null, $null)
        if (-not $iar.AsyncWaitHandle.WaitOne($TimeoutMs)) { return $false }
        $c.EndConnect($iar)
        return $c.Connected
    } catch {
        return $false
    } finally {
        $c.Close()
    }
}

function Get-HostFromUnc {
    param([string]$Value)
    $v = $Value.Trim()
    $v = $v -replace '^\\\\', ''
    return (($v -split '[\\/]')[0])
}

function New-ReachTest {
    param([string]$Id, [string]$Name, [string]$Status, [string]$Summary)
    return [ordered]@{ id = $Id; category = 'Network'; name = $Name; status = $Status; summary = $Summary; data = @{}; messages = @() }
}

try {
    $tests = @()
    $rows = @()

    Write-Progress2 -Percent 15 -Text 'Checking default gateway'
    $route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
        Sort-Object { [int]$_.RouteMetric + [int]$_.InterfaceMetric } | Select-Object -First 1
    $gw = if ($route) { [string]$route.NextHop } else { '' }
    if (-not $gw) {
        $tests += (New-ReachTest -Id 'reach_gateway' -Name 'Gateway' -Status 'fail' -Summary 'No default gateway configured')
        $rows += [ordered]@{ check = 'Gateway'; target = '-'; status = 'fail'; detail = 'No default gateway' }
    } else {
        $ok = Test-Connection -ComputerName $gw -Count 2 -Quiet -ErrorAction SilentlyContinue
        $st = if ($ok) { 'ok' } else { 'fail' }
        $tests += (New-ReachTest -Id 'reach_gateway' -Name 'Gateway' -Status $st -Summary "$gw $(if ($ok) { 'responds' } else { 'does not respond' })")
        $rows += [ordered]@{ check = 'Gateway'; target = $gw; status = $st; detail = $(if ($ok) { 'Ping reply' } else { 'No ping reply' }) }
    }

    Write-Progress2 -Percent 35 -Text 'Checking DNS'
    try {
        $null = Resolve-DnsName -Name 'microsoft.com' -Type A -DnsOnly -ErrorAction Stop
        $tests += (New-ReachTest -Id 'reach_dns' -Name 'DNS' -Status 'ok' -Summary 'microsoft.com resolves')
        $rows += [ordered]@{ check = 'DNS'; target = 'microsoft.com'; status = 'ok'; detail = 'Resolved' }
    } catch {
        $tests += (New-ReachTest -Id 'reach_dns' -Name 'DNS' -Status 'fail' -Summary 'DNS resolution failed')
        $rows += [ordered]@{ check = 'DNS'; target = 'microsoft.com'; status = 'fail'; detail = $_.Exception.Message }
    }

    Write-Progress2 -Percent 55 -Text 'Checking internet'
    $online = $false
    try {
        $resp = Invoke-WebRequest -Uri 'http://www.msftconnecttest.com/connecttest.txt' -UseBasicParsing -TimeoutSec 5
        $online = ($resp.StatusCode -eq 200 -and $resp.Content -match 'Microsoft Connect Test')
    } catch {}
    $ist = if ($online) { 'ok' } else { 'fail' }
    $tests += (New-ReachTest -Id 'reach_internet' -Name 'Internet' -Status $ist -Summary $(if ($online) { 'Internet reachable' } else { 'Internet not reachable' }))
    $rows += [ordered]@{ check = 'Internet'; target = 'msftconnecttest.com'; status = $ist; detail = $(if ($online) { 'HTTP 200' } else { 'No response' }) }

    if (-not [string]::IsNullOrWhiteSpace($Server)) {
        Write-Progress2 -Percent 70 -Text 'Checking file server'
        $h = Get-HostFromUnc -Value $Server
        if (-not (Test-SafeHostName -Name $h)) {
            $tests += (New-ReachTest -Id 'reach_server' -Name 'File Server' -Status 'fail' -Summary "Invalid server: $Server")
            $rows += [ordered]@{ check = 'File Server'; target = $Server; status = 'fail'; detail = 'Invalid host name' }
        } else {
            $ping = Test-Connection -ComputerName $h -Count 2 -Quiet -ErrorAction SilentlyContinue
            $smb = Test-TcpOpen -HostName $h -Port 445
            $sst = if ($smb) { 'ok' } elseif ($ping) { 'warn' } else { 'fail' }
            $detail = "Ping=$(if ($ping) { 'yes' } else { 'no' }), SMB 445=$(if ($smb) { 'open' } else { 'closed' })"
            $tests += (New-ReachTest -Id 'reach_server' -Name 'File Server' -Status $sst -Summary "${h}: $detail")
            $rows += [ordered]@{ check = 'File Server'; target = $h; status = $sst; detail = $detail }
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($Printer)) {
        Write-Progress2 -Percent 85 -Text 'Checking printer'
        $ph = Get-HostFromUnc -Value $Printer
        if (-not (Test-SafeHostName -Name $ph)) {
            $tests += (New-ReachTest -Id 'reach_printer' -Name 'Printer' -Status 'fail' -Summary "Invalid printer host: $Printer")
            $rows += [ordered]@{ check = 'Printer'; target = $Printer; status = 'fail'; detail = 'Invalid host name' }
        } else {
            $pping = Test-Connection -ComputerName $ph -Count 2 -Quiet -ErrorAction SilentlyContinue
            $openPorts = @()
            foreach ($pp in @(9100, 631, 515)) { if (Test-TcpOpen -HostName $ph -Port $pp) { $openPorts += $pp } }
            $pst = if ($openPorts.Count -gt 0) { 'ok' } elseif ($pping) { 'warn' } else { 'fail' }
            $pdetail = "Ping=$(if ($pping) { 'yes' } else { 'no' }), open ports=$(if ($openPorts.Count) { $openPorts -join ',' } else { 'none' })"
            $tests += (New-ReachTest -Id 'reach_printer' -Name 'Printer' -Status $pst -Summary "${ph}: $pdetail")
            $rows += [ordered]@{ check = 'Printer'; target = $ph; status = $pst; detail = $pdetail }
        }
    }

    $fails = @($tests | Where-Object { $_.status -eq 'fail' }).Count
    $warns = @($tests | Where-Object { $_.status -eq 'warn' }).Count
    $overall = if ($fails -gt 0) { 'fail' } elseif ($warns -gt 0) { 'warn' } else { 'ok' }
    $okCount = $tests.Count - $fails - $warns

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'net_reach' -Status $overall -Summary "Reachability: $okCount ok, $warns warn, $fails fail" `
        -Data @{ rows = @($rows); tests = @($tests) } -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'net_reach' -Status 'error' -Summary 'Reachability check failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
