param(
    [string]$State = 'All',
    [int]$Limit = 250
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$validStates = @('All', 'Listen', 'Established')

try {
    $normState = $State.Trim()
    $matchedState = $validStates | Where-Object { $_.ToLowerInvariant() -eq $normState.ToLowerInvariant() } | Select-Object -First 1
    if (-not $matchedState) {
        Write-Result -Id 'net_connections' -Status 'error' -Summary "Invalid state filter: $State" -Data @{ badArgs = $true } `
            -Messages @('Allowed states: All, Listen, Established') -Risk 'safe' -NeedsAdmin $false
        exit 0
    }
    $Limit = [Math]::Max(10, [Math]::Min(1000, $Limit))

    Write-Progress2 -Percent 20 -Text 'Mapping process IDs'
    $procMap = @{}
    foreach ($p in @(Get-Process -ErrorAction SilentlyContinue)) {
        try {
            $procMap[[int]$p.Id] = [string]$p.ProcessName
        } catch {}
    }

    Write-Progress2 -Percent 50 -Text 'Reading TCP connections'
    $rows = @()
    $listeningCount = 0
    $establishedCount = 0

    $tcpList = @(Get-NetTCPConnection -ErrorAction SilentlyContinue)
    foreach ($c in $tcpList) {
        $stName = [string]$c.State
        if ($stName -eq 'Listen') { $listeningCount++ }
        elseif ($stName -eq 'Established') { $establishedCount++ }

        if ($matchedState -eq 'Listen' -and $stName -ne 'Listen') { continue }
        if ($matchedState -eq 'Established' -and $stName -ne 'Established') { continue }

        $ownerPid = [int]$c.OwningProcess
        $procName = if ($procMap.ContainsKey($ownerPid)) { $procMap[$ownerPid] } else { 'Unknown' }
        $rows += [ordered]@{
            protocol      = 'TCP'
            localAddress  = [string]$c.LocalAddress
            localPort     = [int]$c.LocalPort
            remoteAddress = [string]$c.RemoteAddress
            remotePort    = [int]$c.RemotePort
            state         = $stName
            pid           = $ownerPid
            processName   = $procName
        }
    }

    if ($matchedState -eq 'All' -or $matchedState -eq 'Listen') {
        Write-Progress2 -Percent 80 -Text 'Reading UDP endpoints'
        $udpList = @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue)
        foreach ($u in $udpList) {
            $listeningCount++
            $ownerPid = [int]$u.OwningProcess
            $procName = if ($procMap.ContainsKey($ownerPid)) { $procMap[$ownerPid] } else { 'Unknown' }
            $rows += [ordered]@{
                protocol      = 'UDP'
                localAddress  = [string]$u.LocalAddress
                localPort     = [int]$u.LocalPort
                remoteAddress = '*'
                remotePort    = 0
                state         = 'Listen'
                pid           = $ownerPid
                processName   = $procName
            }
        }
    }

    $totalCount = $rows.Count
    $displayRows = @($rows | Sort-Object -Property protocol, localPort | Select-Object -First $Limit)
    $summary = "$listeningCount listening, $establishedCount established ($($displayRows.Count)/$totalCount shown)"
    $test = [ordered]@{ id = 'net_connections'; category = 'Network'; name = 'Ports & Connections'; status = 'ok'; summary = $summary; data = @{}; messages = @() }

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'net_connections' -Status 'ok' -Summary $summary `
        -Data @{
            filterState      = $matchedState
            listeningCount   = $listeningCount
            establishedCount = $establishedCount
            totalCount       = $totalCount
            rows             = $displayRows
            tests            = @($test)
        } `
        -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'net_connections' -Status 'error' -Summary 'Connections query failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
