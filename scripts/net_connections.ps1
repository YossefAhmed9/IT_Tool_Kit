param(
    [ValidateSet('All', 'Listening', 'Established')]
    [string]$StateFilter = 'All',
    [int]$Limit = 250
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

try {
    $Limit = [Math]::Max(10, [Math]::Min(1000, $Limit))
    $hasTcp = [bool](Get-Command -Name 'Get-NetTCPConnection' -ErrorAction SilentlyContinue)
    $hasUdp = [bool](Get-Command -Name 'Get-NetUDPEndpoint' -ErrorAction SilentlyContinue)

    if (-not $hasTcp -and -not $hasUdp) {
        $test = [ordered]@{ id = 'net_connections'; category = 'Network'; name = 'Connections'; status = 'unsupported'; summary = 'TCP/UDP connection cmdlets are unavailable on this host'; data = @{}; messages = @() }
        Write-Result -Id 'net_connections' -Status 'unsupported' -Summary 'TCP/UDP connection cmdlets are unavailable on this host' `
            -Data @{ stateFilter = $StateFilter; limit = $Limit; listeningCount = 0; establishedCount = 0; totalCount = 0; truncated = $false; rows = @(); tests = @($test) } `
            -Messages @('Neither Get-NetTCPConnection nor Get-NetUDPEndpoint is available.') -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    Write-Progress2 -Percent 20 -Text 'Mapping running process IDs'
    $procMap = @{}
    foreach ($p in @(Get-Process -ErrorAction SilentlyContinue)) {
        try {
            $procMap[[int]$p.Id] = if (-not [string]::IsNullOrWhiteSpace([string]$p.ProcessName)) { [string]$p.ProcessName } else { 'Unknown' }
        } catch {}
    }

    $allRows = @()
    $listeningCount = 0
    $establishedCount = 0

    if ($hasTcp) {
        Write-Progress2 -Percent 50 -Text 'Querying TCP connections'
        $tcpList = @(Get-NetTCPConnection -ErrorAction SilentlyContinue)
        foreach ($t in $tcpList) {
            $stName = if ($null -ne $t.State) { [string]$t.State } else { 'Unknown' }
            if ($stName -eq 'Listen') { $listeningCount++ }
            elseif ($stName -eq 'Established') { $establishedCount++ }

            $include = $false
            if ($StateFilter -eq 'All') { $include = $true }
            elseif ($StateFilter -eq 'Listening' -and $stName -eq 'Listen') { $include = $true }
            elseif ($StateFilter -eq 'Established' -and $stName -eq 'Established') { $include = $true }

            if (-not $include) { continue }

            $ownerPid = if ($null -ne $t.OwningProcess) { [int]$t.OwningProcess } else { -1 }
            $procName = if ($procMap.ContainsKey($ownerPid)) { $procMap[$ownerPid] } else { 'Unknown' }
            $allRows += [ordered]@{
                protocol      = 'TCP'
                localAddress  = if (-not [string]::IsNullOrWhiteSpace([string]$t.LocalAddress)) { [string]$t.LocalAddress } else { 'Unknown' }
                localPort     = if ($null -ne $t.LocalPort) { [int]$t.LocalPort } else { 0 }
                remoteAddress = if (-not [string]::IsNullOrWhiteSpace([string]$t.RemoteAddress)) { [string]$t.RemoteAddress } else { 'Unknown' }
                remotePort    = if ($null -ne $t.RemotePort) { [int]$t.RemotePort } else { 0 }
                state         = $stName
                pid           = $ownerPid
                processName   = $procName
            }
        }
    }

    if ($hasUdp -and $StateFilter -ne 'Established') {
        Write-Progress2 -Percent 75 -Text 'Querying UDP endpoints'
        $udpList = @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue)
        foreach ($u in $udpList) {
            $listeningCount++
            $ownerPid = if ($null -ne $u.OwningProcess) { [int]$u.OwningProcess } else { -1 }
            $procName = if ($procMap.ContainsKey($ownerPid)) { $procMap[$ownerPid] } else { 'Unknown' }
            $allRows += [ordered]@{
                protocol      = 'UDP'
                localAddress  = if (-not [string]::IsNullOrWhiteSpace([string]$u.LocalAddress)) { [string]$u.LocalAddress } else { 'Unknown' }
                localPort     = if ($null -ne $u.LocalPort) { [int]$u.LocalPort } else { 0 }
                remoteAddress = '*'
                remotePort    = 0
                state         = 'Listen'
                pid           = $ownerPid
                processName   = $procName
            }
        }
    } elseif ($hasUdp) {
        # Keep accurate listening count even when filtered to Established only
        $udpCount = @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue).Count
        $listeningCount += $udpCount
    }

    $sortedRows = @($allRows | Sort-Object -Property @{ Expression = { $_.protocol } }, @{ Expression = { $_.state } }, @{ Expression = { [int]$_.localPort } })
    $totalCount = $sortedRows.Count
    $truncated = [bool]($totalCount -gt $Limit)
    $outRows = if ($truncated) { @($sortedRows | Select-Object -First $Limit) } else { @($sortedRows) }

    $truncText = if ($truncated) { " (showing first $Limit)" } else { '' }
    $summary = "$totalCount connection(s) [$StateFilter]$truncText - $listeningCount listening, $establishedCount established"
    $test = [ordered]@{ id = 'net_connections'; category = 'Network'; name = 'Active Connections'; status = 'ok'; summary = $summary; data = @{}; messages = @() }

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'net_connections' -Status 'ok' -Summary $summary `
        -Data @{
            stateFilter      = $StateFilter
            limit            = $Limit
            listeningCount   = $listeningCount
            establishedCount = $establishedCount
            totalCount       = $totalCount
            truncated        = $truncated
            rows             = @($outRows)
            tests            = @($test)
        } `
        -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'net_connections' -Status 'error' -Summary 'Failed to query network connections' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
