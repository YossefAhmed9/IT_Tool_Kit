param(
    [ValidateSet('System', 'Application', 'Setup')]
    [string]$LogName = 'System',
    [string]$Level = 'Error,Warning',
    [int]$Hours = 72,
    [string]$Provider = '',
    [int]$EventId = 0,
    [int]$Limit = 100
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

function Protect-EventText {
    param([AllowEmptyString()][string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return '' }
    $out = $Text -replace '\b\d{6}(?:-\d{6}){7}\b', '[REDACTED_RECOVERY_KEY]'
    $out = $out -replace 'Key\s+Content\s*:\s*.*', 'Key Content : [REDACTED]'
    return $out
}

function Get-EventCluster {
    param(
        [string]$ProviderName,
        [int]$Id
    )
    $p = if ($ProviderName) { $ProviderName.ToLowerInvariant() } else { '' }
    if ($Id -in @(41, 1001, 6008) -or $p -match 'kernel-power|wer-systemerrorreporting|bugcheck|volmgr') {
        return 'crash'
    }
    if ($p -match '^disk$|^ntfs$|storahci|stornvme|volsnap|chkdsk|partmgr|iastor|vds|refs|fat') {
        return 'disk'
    }
    if ($p -match 'tcpip|dns|dhcp|netbt|nlasvc|netwtw|ndis|wlan|winhttp|e1dexpress|e1rexpress|rt640|realtek|network|netio|bth') {
        return 'network'
    }
    if ($p -match 'windowsupdateclient|trustedinstaller|cbs|servicing|wusa|microsoft-windows-setup|msiinstaller|windows update') {
        return 'update'
    }
    if ($p -match 'security|schannel|lsa|kerberos|netlogon|windefend|defender|bitlocker|firewall|certificate|grouppolicy|smartcard') {
        return 'security'
    }
    if ($p -match 'service control manager|distributedcom|dcom|application error|application hang|perflib|\.net runtime|wmi|winmgmt') {
        return 'service'
    }
    return 'other'
}

function Get-LevelDisplayName {
    param([int]$LevelNum)
    switch ($LevelNum) {
        1 { return 'Critical' }
        2 { return 'Error' }
        3 { return 'Warning' }
        4 { return 'Information' }
        default { return "Level $LevelNum" }
    }
}

try {
    $Hours = [Math]::Max(1, [Math]::Min(720, $Hours))
    $Limit = [Math]::Max(1, [Math]::Min(500, $Limit))

    $cleanProvider = ''
    if (-not [string]::IsNullOrWhiteSpace($Provider)) {
        $cleanProvider = ($Provider -replace "`0", '').Trim()
        if ($cleanProvider.Length -gt 200) {
            $cleanProvider = $cleanProvider.Substring(0, 200)
        }
    }

    $levelMap = @{
        'critical'    = 1
        'error'       = 2
        'warning'     = 3
        'information' = 4
        'info'        = 4
    }
    $levelNums = @()
    $levelLabels = @()
    foreach ($tok in ($Level -split ',')) {
        $t = $tok.Trim().ToLowerInvariant()
        if ($levelMap.ContainsKey($t)) {
            $num = $levelMap[$t]
            if ($levelNums -notcontains $num) {
                $levelNums += $num
                $levelLabels += (Get-LevelDisplayName -LevelNum $num)
            }
        }
    }
    if ($levelNums.Count -eq 0) {
        $levelNums = @(2, 3)
        $levelLabels = @('Error', 'Warning')
    }

    Write-Progress2 -Percent 20 -Text "Querying $LogName event log (last ${Hours}h)"
    $startTime = (Get-Date).AddHours(-$Hours)
    $filter = @{
        LogName   = $LogName
        Level     = $levelNums
        StartTime = $startTime
    }
    if (-not [string]::IsNullOrWhiteSpace($cleanProvider)) {
        $filter['ProviderName'] = $cleanProvider
    }
    if ($EventId -gt 0) {
        $filter['Id'] = $EventId
    }

    $rawEvents = @()
    $warnings = @()
    try {
        $rawEvents = @(Get-WinEvent -FilterHashtable $filter -MaxEvents $Limit -ErrorAction SilentlyContinue)
    } catch {
        $warnings += "Event query warning: $($_.Exception.Message)"
    }

    Write-Progress2 -Percent 70 -Text 'Correlating events by provider and failure cluster'
    $events = @()
    $corrMap = @{}
    $criticalOrErrorCount = 0

    foreach ($ev in $rawEvents) {
        $evId = [int]$ev.Id
        $prov = [string]$ev.ProviderName
        $lvlNum = 0
        try { $lvlNum = [int]$ev.Level } catch {}
        if ($lvlNum -in @(1, 2)) { $criticalOrErrorCount++ }

        $lvlName = if ($ev.LevelDisplayName) { [string]$ev.LevelDisplayName } else { Get-LevelDisplayName -LevelNum $lvlNum }
        $timeIso = ''
        $timeTicks = [int64]0
        try {
            $utc = $ev.TimeCreated.ToUniversalTime()
            $timeIso = $utc.ToString('o')
            $timeTicks = $utc.Ticks
        } catch {}

        $rawMsg = ''
        try { $rawMsg = [string]$ev.Message } catch {}
        $msgSummary = Protect-EventText -Text (Format-EventMessageSummary -Message $rawMsg -MaxLength 240)
        $cluster = Get-EventCluster -ProviderName $prov -Id $evId

        $events += [ordered]@{
            id             = $evId
            provider       = $prov
            level          = $lvlNum
            levelName      = $lvlName
            timeCreated    = $timeIso
            cluster        = $cluster
            messageSummary = $msgSummary
        }

        $key = "$cluster|$($prov.ToLowerInvariant())"
        if (-not $corrMap.ContainsKey($key)) {
            $corrMap[$key] = @{
                cluster     = $cluster
                provider    = $prov
                count       = 0
                latestTime  = $timeIso
                latestTicks = $timeTicks
                sampleIds   = New-Object System.Collections.ArrayList
            }
        }
        $bucket = $corrMap[$key]
        $bucket.count++
        if ($timeTicks -gt $bucket.latestTicks) {
            $bucket.latestTicks = $timeTicks
            $bucket.latestTime = $timeIso
        }
        if ($bucket.sampleIds.Count -lt 5 -and ($bucket.sampleIds -notcontains $evId)) {
            [void]$bucket.sampleIds.Add($evId)
        }
    }

    $correlations = @()
    $sortedBuckets = @($corrMap.Values | Sort-Object -Property @(
        @{ Expression = { $_.count }; Descending = $true },
        @{ Expression = { $_.latestTicks }; Descending = $true }
    ))
    $maxClusterCount = 0
    foreach ($b in $sortedBuckets) {
        if ($b.count -gt $maxClusterCount) { $maxClusterCount = $b.count }
        $correlations += [ordered]@{
            cluster    = [string]$b.cluster
            provider   = [string]$b.provider
            count      = [int]$b.count
            latestTime = [string]$b.latestTime
            sampleIds  = @($b.sampleIds)
        }
    }

    $filtersOut = [ordered]@{
        logName  = $LogName
        level    = ($levelLabels -join ',')
        hours    = [int]$Hours
        provider = $cleanProvider
        eventId  = [int]$EventId
        limit    = [int]$Limit
    }

    $status = if ($criticalOrErrorCount -gt 0 -or $maxClusterCount -ge 5) { 'warn' } else { 'ok' }
    $summary = "$($events.Count) event(s) matched in $LogName (last ${Hours}h) across $($correlations.Count) provider cluster(s)"
    $messages = @()
    if ($correlations.Count -gt 0) {
        $top = $correlations[0]
        $messages += "Top cluster: [$($top.cluster)] $($top.provider) ($($top.count) event(s))"
    }

    $data = [ordered]@{
        events       = @($events)
        correlations = @($correlations)
        totalMatched = [int]$events.Count
        filters      = $filtersOut
    }

    Write-Result -Id 'diag_events_advanced' -Status $status -Summary $summary -Data $data -Messages $messages -Warnings $warnings -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'diag_events_advanced' -Status 'fail' -Summary 'Advanced event correlation diagnostic failed' `
        -Data @{ events = @(); correlations = @(); totalMatched = 0; filters = @{} } `
        -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
