param([int]$Days = 7, [int]$MaxEvents = 200)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

try {
    $Days = [Math]::Max(1, [Math]::Min(90, $Days))
    $MaxEvents = [Math]::Max(20, [Math]::Min(500, $MaxEvents))
    $since = (Get-Date).AddDays(-$Days)
    $rawEvents = @()
    foreach ($logName in @('System', 'Application')) {
        try {
            $rawEvents += @(Get-WinEvent -FilterHashtable @{ LogName = $logName; Level = @(1, 2); StartTime = $since } -MaxEvents $MaxEvents -ErrorAction SilentlyContinue)
        } catch {}
    }

    $groups = @{}
    foreach ($ev in $rawEvents) {
        $key = "$($ev.LogName)|$($ev.ProviderName)|$($ev.Id)"
        if (-not $groups.ContainsKey($key)) {
            $groups[$key] = [ordered]@{
                logName  = [string]$ev.LogName
                provider = [string]$ev.ProviderName
                eventId  = [int]$ev.Id
                count    = 0
                latest   = $ev.TimeCreated.ToUniversalTime().ToString('o')
                sample   = Format-EventMessageSummary -Message ([string]$ev.Message)
            }
        }
        $groups[$key].count++
    }

    $rows = @($groups.Values | Sort-Object -Property @{ Expression = { $_.count }; Descending = $true } | Select-Object -First 40)
    $st = if ($rawEvents.Count -gt 20) { 'warn' } else { 'ok' }
    Write-Result -Id 'adv_events' -Status $st -Summary "Correlated $($rawEvents.Count) error/critical event(s) into $($rows.Count) group(s) (${Days}d)" `
        -Data @{ days = $Days; totalEvents = $rawEvents.Count; rows = @($rows) } -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'adv_events' -Status 'error' -Summary 'Event correlation failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
