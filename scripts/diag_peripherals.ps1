param([string]$Test = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$tests = @()
if (-not $Test -or $Test -eq 'per_printers') {
    try {
        $printers = @(Get-Printer -ErrorAction Stop)
        $bad = @($printers | Where-Object { $_.PrinterStatus -ne 'Normal' -and $_.PrinterStatus -ne 'Idle' })
        [string[]]$msgs = @($bad | ForEach-Object { "$($_.Name): $($_.PrinterStatus)" })
        $cutoff = (Get-Date).AddHours(-1)
        $stuckCount = 0
        foreach ($p in $printers) {
            try {
                $jobs = @(Get-PrintJob -PrinterName $p.Name -ErrorAction SilentlyContinue | Where-Object { $_.SubmittedTime -and $_.SubmittedTime -lt $cutoff })
                foreach ($j in $jobs) {
                    $stuckCount++
                    $msgs += "Stuck job on $($p.Name): $($j.DocumentName) ($($j.JobStatus))"
                }
            } catch {}
        }
        $st = if ($bad.Count -gt 0 -or $stuckCount -gt 0) { 'warn' } else { 'ok' }
        $tests += [ordered]@{ id = 'per_printers'; category = 'Peripherals'; name = 'Printers'; status = $st; summary = "$($printers.Count) printer(s), $($bad.Count) in error, $stuckCount stuck job(s)"; data = @{ total = $printers.Count; errorCount = $bad.Count; stuckJobs = $stuckCount }; messages = @($msgs) }
    } catch {
        $tests += [ordered]@{ id = 'per_printers'; category = 'Peripherals'; name = 'Printers'; status = 'unsupported'; summary = 'Spooler unavailable'; data = @{}; messages = @($_.Exception.Message) }
    }
}
Write-Result -Id 'diag_peripherals' -Status 'ok' -Summary "Ran $($tests.Count) peripheral tests" -Data @{ tests = $tests } -Messages @()
exit 0
