param(
    [Parameter(Mandatory = $true)]
    [string]$Action
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$adminActions = @('sfc', 'dism', 'net_reset', 'wu_reset', 'spooler_reset', 'search_restart', 'wmi_repair', 'time_sync', 'chkdsk_schedule')
if ($adminActions -contains $Action -and -not (Test-IsAdmin)) {
    Write-Result -Id "fix_$Action" -Status 'needs_admin' -Summary 'Administrator privileges required' -Data @{} -Messages @('ADMIN-LOCKED')
    exit 0
}

try {
    $msgs = @()
    $restartRequired = $false
    $failed = $false
    $extraData = @{}
    Write-Progress2 -Percent 20 -Text "Running repair: $Action"

    switch ($Action) {
        'sfc' {
            $out = & sfc /scannow 2>&1
            $code = $LASTEXITCODE
            $msgs = @($out | ForEach-Object { ($_.ToString() -replace "`0", "").Trim() } | Where-Object { $_ } | Select-Object -Last 15)
            if ($code -ne 0) { $failed = $true }
        }
        'dism' {
            $out = & DISM /Online /Cleanup-Image /RestoreHealth 2>&1
            $code = $LASTEXITCODE
            $msgs = @($out | ForEach-Object { $_.ToString().Trim() } | Where-Object { $_ } | Select-Object -Last 15)
            if ($code -ne 0) { $failed = $true }
        }
        'net_reset' {
            $o1 = (& netsh winsock reset 2>&1 | Out-String).Trim(); $c1 = $LASTEXITCODE
            $o2 = (& netsh int ip reset 2>&1 | Out-String).Trim(); $c2 = $LASTEXITCODE
            $o3 = (& ipconfig /flushdns 2>&1 | Out-String).Trim(); $c3 = $LASTEXITCODE
            if ($o1) { $msgs += $o1 }
            if ($o2) { $msgs += $o2 }
            if ($o3) { $msgs += $o3 }
            if ($c1 -ne 0 -or $c2 -ne 0 -or $c3 -ne 0) { $failed = $true }
            $restartRequired = $true
        }
        'dns_flush' {
            $out = (& ipconfig /flushdns 2>&1 | Out-String).Trim()
            $code = $LASTEXITCODE
            if ($out) { $msgs += $out }
            if ($code -ne 0) { $failed = $true }
        }
        'temp_clean' {
            $cutoff = (Get-Date).AddDays(-1)
            $removed = 0
            $dirs = @($env:TEMP)
            if (Test-IsAdmin) { $dirs += 'C:\Windows\Temp' }
            foreach ($d in $dirs) {
                if (-not (Test-Path $d)) { continue }
                Get-ChildItem -Path $d -Force -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt $cutoff } | ForEach-Object {
                    try { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction Stop; $removed++ } catch {}
                }
            }
            $msgs += "Removed $removed old temp item(s)"
        }
        'browser_cache' {
            $browsers = @(
                @{ proc = 'chrome'; paths = @("$env:LOCALAPPDATA\Google\Chrome\User Data\Default\Cache", "$env:LOCALAPPDATA\Google\Chrome\User Data\Default\Code Cache") },
                @{ proc = 'msedge'; paths = @("$env:LOCALAPPDATA\Microsoft\Edge\User Data\Default\Cache", "$env:LOCALAPPDATA\Microsoft\Edge\User Data\Default\Code Cache") }
            )
            foreach ($b in $browsers) {
                if (Get-Process -Name $b.proc -ErrorAction SilentlyContinue) {
                    $msgs += "Skipped $($b.proc) (running)"
                    continue
                }
                $clearedAny = $false
                foreach ($bp in $b.paths) {
                    if (Test-Path -LiteralPath $bp) {
                        Remove-Item -Path (Join-Path $bp '*') -Recurse -Force -ErrorAction SilentlyContinue
                        $clearedAny = $true
                    }
                }
                if ($clearedAny) { $msgs += "Cleared $($b.proc) cache" }
                else { $msgs += "No $($b.proc) cache folder found" }
            }
            # Firefox: only delete cache2 contents inside each profile folder (never delete the profile itself)
            if (Get-Process -Name 'firefox' -ErrorAction SilentlyContinue) {
                $msgs += 'Skipped firefox (running)'
            } else {
                $ffRoot = "$env:LOCALAPPDATA\Mozilla\Firefox\Profiles"
                if (Test-Path -LiteralPath $ffRoot) {
                    $ffCleared = 0
                    foreach ($prof in (Get-ChildItem -LiteralPath $ffRoot -Directory -ErrorAction SilentlyContinue)) {
                        $cache2 = Join-Path $prof.FullName 'cache2'
                        if (Test-Path -LiteralPath $cache2) {
                            Remove-Item -Path (Join-Path $cache2 '*') -Recurse -Force -ErrorAction SilentlyContinue
                            $ffCleared++
                        }
                    }
                    $msgs += "Cleared firefox cache2 in $ffCleared profile(s)"
                } else {
                    $msgs += 'No firefox profiles folder found'
                }
            }
        }
        'wu_reset' {
            $svcs = @('wuauserv', 'bits', 'cryptsvc')
            foreach ($s in $svcs) { Stop-Service -Name $s -Force -ErrorAction SilentlyContinue }
            $stamp = Get-Date -Format 'yyyyMMddHHmmss'
            if (Test-Path 'C:\Windows\SoftwareDistribution') { Rename-Item 'C:\Windows\SoftwareDistribution' "SoftwareDistribution.old.$stamp" -Force -ErrorAction SilentlyContinue }
            if (Test-Path 'C:\Windows\System32\catroot2') { Rename-Item 'C:\Windows\System32\catroot2' "catroot2.old.$stamp" -Force -ErrorAction SilentlyContinue }
            foreach ($s in $svcs) { Start-Service -Name $s -ErrorAction SilentlyContinue }
            $msgs += 'Windows Update components reset'
        }
        'spooler_reset' {
            Stop-Service -Name 'Spooler' -Force -ErrorAction SilentlyContinue
            Remove-Item -Path 'C:\Windows\System32\spool\PRINTERS\*' -Force -ErrorAction SilentlyContinue
            Start-Service -Name 'Spooler' -ErrorAction SilentlyContinue
            $msgs += 'Print Spooler reset and queue cleared'
        }
        'search_restart' {
            Restart-Service -Name 'WSearch' -Force
            $msgs += 'Windows Search service restarted'
        }
        'wmi_repair' {
            $ver = (& winmgmt /verifyrepository 2>&1 | Out-String).Trim()
            $vCode = $LASTEXITCODE
            if ($ver) { $msgs += $ver }
            if ($ver -match 'inconsistent') {
                $salv = (& winmgmt /salvagerepository 2>&1 | Out-String).Trim()
                $sCode = $LASTEXITCODE
                if ($salv) { $msgs += $salv }
                if ($sCode -ne 0) { $failed = $true }
            } elseif ($vCode -ne 0) {
                $failed = $true
            }
        }
        'store_reset' {
            $p = Start-Process -FilePath 'wsreset.exe' -PassThru -NoNewWindow
            if ($p.WaitForExit(30000)) {
                $msgs += 'Microsoft Store cache reset'
            } else {
                $msgs += 'wsreset.exe launched (still running after 30s; Store may be opening)'
            }
        }
        'icon_cache' {
            Stop-Process -Name 'explorer' -Force -ErrorAction SilentlyContinue
            Start-Sleep -Seconds 1
            Remove-Item -Path "$env:LOCALAPPDATA\IconCache.db" -Force -ErrorAction SilentlyContinue
            Remove-Item -Path "$env:LOCALAPPDATA\Microsoft\Windows\Explorer\iconcache_*.db" -Force -ErrorAction SilentlyContinue
            Start-Process -FilePath 'explorer.exe'
            $msgs += 'Icon cache cleared and Explorer restarted'
        }
        'time_sync' {
            $cs = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction SilentlyContinue
            $partOfDomain = [bool]($cs -and $cs.PartOfDomain)
            $domain = if ($partOfDomain) { [string]$cs.Domain } else { '' }
            $dcHost = ''
            if ($partOfDomain -and $domain) {
                $dcInfo = Find-DomainController -Domain $domain
                $dcHost = $dcInfo.dcHost
            }
            $syncRes = Sync-SystemClock -PartOfDomain $partOfDomain -DcHost $dcHost
            $msgs += @($syncRes.messages)
            if ($syncRes.stepped) {
                $msgs += "Clock stepped to reference time ($($syncRes.targetHost))."
            }
            if ($null -ne $syncRes.afterSec) {
                $msgs += "Final clock skew: $(Format-ClockSkew -OffsetSec $syncRes.afterSec -TargetHost $syncRes.targetHost)"
            }
            $failed = (-not $syncRes.synced)
            $extraData = @{
                clockSynced  = [bool]$syncRes.synced
                clockStepped = [bool]$syncRes.stepped
                targetHost   = $syncRes.targetHost
                beforeSec    = $syncRes.beforeSec
                afterSec     = $syncRes.afterSec
            }
        }
        'chkdsk_schedule' {
            $out = 'Y' | & chkdsk C: /f 2>&1
            $code = $LASTEXITCODE
            $msgs = @($out | ForEach-Object { $_.ToString().Trim() } | Where-Object { $_ } | Select-Object -Last 10)
            if ($code -ne 0 -and -not ($msgs -join ' ' -match 'scheduled')) {
                $failed = $true
            } else {
                $restartRequired = $true
            }
        }
        default {
            Write-Result -Id "fix_$Action" -Status 'error' -Summary "Unknown repair action: $Action" -Data @{} -Messages @()
            exit 0
        }
    }

    Write-Progress2 -Percent 100 -Text $(if ($failed) { 'Failed' } else { 'Completed' })
    $statusOut = if ($failed) { 'fail' } else { 'ok' }
    $summaryOut = if ($failed) { "Repair $Action returned an error" } else { "Completed $Action" }
    $resultData = @{ action = $Action; restartRequired = $restartRequired }
    foreach ($k in $extraData.Keys) { $resultData[$k] = $extraData[$k] }
    Write-Result -Id "fix_$Action" -Status $statusOut -Summary $summaryOut -Data $resultData -Messages @($msgs)
} catch {
    Write-Result -Id "fix_$Action" -Status 'fail' -Summary "Repair $Action failed" -Data @{ action = $Action } -Messages @($_.Exception.Message)
}
exit 0
