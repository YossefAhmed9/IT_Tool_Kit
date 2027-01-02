param([int]$Days = 30)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

try {
    $Days = [Math]::Max(1, [Math]::Min(365, $Days))
    $dumps = @()
    $miniDir = 'C:\Windows\Minidump'
    if (Test-Path -LiteralPath $miniDir) {
        foreach ($f in @(Get-ChildItem -Path $miniDir -Filter '*.dmp' -ErrorAction SilentlyContinue)) {
            $dumps += [ordered]@{ name = $f.Name; path = $f.FullName; sizeBytes = [int64]$f.Length; lastWrite = $f.LastWriteTimeUtc.ToString('o') }
        }
    }
    $memDump = 'C:\Windows\MEMORY.DMP'
    if (Test-Path -LiteralPath $memDump) {
        $mf = Get-Item -LiteralPath $memDump -ErrorAction SilentlyContinue
        if ($mf) {
            $dumps += [ordered]@{ name = $mf.Name; path = $mf.FullName; sizeBytes = [int64]$mf.Length; lastWrite = $mf.LastWriteTimeUtc.ToString('o') }
        }
    }

    $events = @()
    $since = (Get-Date).AddDays(-$Days)
    try {
        $evRaw = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = @(1001, 41); StartTime = $since } -MaxEvents 20 -ErrorAction SilentlyContinue)
        foreach ($ev in $evRaw) {
            $events += [ordered]@{
                id      = [int]$ev.Id
                time    = $ev.TimeCreated.ToUniversalTime().ToString('o')
                source  = [string]$ev.ProviderName
                summary = Format-EventMessageSummary -Message ([string]$ev.Message)
            }
        }
    } catch {}

    $st = if ($dumps.Count -gt 0 -or $events.Count -gt 0) { 'warn' } else { 'ok' }
    Write-Result -Id 'adv_minidump' -Status $st -Summary "$($dumps.Count) crash dump(s), $($events.Count) BugCheck/KP41 event(s) in last ${Days}d" `
        -Data @{ dumpCount = $dumps.Count; eventCount = $events.Count; dumps = @($dumps); events = @($events) } -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'adv_minidump' -Status 'error' -Summary 'Crash dump inspection failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
