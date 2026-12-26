param(
    [Parameter(Mandatory = $true)]
    [string]$AppId,
    [string]$RulesPath = '',
    [string]$CatalogPath = '',
    [string]$WingetId = '',
    [string]$InstallLocation = '',
    [string]$DisplayIcon = '',
    [string]$InstalledVersion = '',
    [switch]$Online
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

function Test-CrashHistory {
    param([string]$ExeName, [int]$Days = 30)
    $start = (Get-Date).AddDays(-$Days)
    $count = 0
    try {
        $evts = Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = @(1000, 1002); StartTime = $start } -ErrorAction SilentlyContinue
        foreach ($e in $evts) {
            if ($e.Message -and $e.Message.IndexOf($ExeName, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
                $count++
            }
        }
    } catch {}
    if ($count -eq 0) { return @{ status = 'PASS'; message = "0 crashes for $ExeName in $Days days" } }
    if ($count -lt 10) { return @{ status = 'WARN'; message = "$count crashes for $ExeName in $Days days" } }
    return @{ status = 'FAIL'; message = "$count crashes for $ExeName in $Days days" }
}

try {
    $checksOut = @()
    $rule = $null
    if ($RulesPath -and (Test-Path -LiteralPath $RulesPath)) {
        $rulesJson = Get-Content -LiteralPath $RulesPath -Raw | ConvertFrom-Json
        $rule = $rulesJson.rules | Where-Object { $_.appId -eq $AppId } | Select-Object -First 1
    }

    if ($rule) {
        foreach ($chk in $rule.checks) {
            $type = [string]$chk.type
            switch ($type) {
                'exeExists' {
                    $p = [Environment]::ExpandEnvironmentVariables([string]$chk.path)
                    if (Test-Path -LiteralPath $p -PathType Leaf) {
                        $checksOut += [ordered]@{ type = $type; status = 'PASS'; message = "Found $p" }
                    } else {
                        $checksOut += [ordered]@{ type = $type; status = 'FAIL'; message = "exe missing: $p" }
                    }
                }
                'pathExists' {
                    $p = [Environment]::ExpandEnvironmentVariables([string]$chk.path)
                    if (Test-Path -LiteralPath $p) {
                        $checksOut += [ordered]@{ type = $type; status = 'PASS'; message = "Exists: $p" }
                    } else {
                        $checksOut += [ordered]@{ type = $type; status = 'FAIL'; message = "Missing path: $p" }
                    }
                }
                'registryValue' {
                    try {
                        $val = (Get-ItemProperty -Path $chk.key -Name $chk.name -ErrorAction Stop).($chk.name)
                        if ([string]$val -eq [string]$chk.expect) {
                            $checksOut += [ordered]@{ type = $type; status = 'PASS'; message = "$($chk.name) matches" }
                        } else {
                            $checksOut += [ordered]@{ type = $type; status = 'FAIL'; message = "$($chk.name)='$val', expected '$($chk.expect)'" }
                        }
                    } catch {
                        $checksOut += [ordered]@{ type = $type; status = 'FAIL'; message = "Missing registry value $($chk.key)\$($chk.name)" }
                    }
                }
                'command' {
                    $timeoutSec = if ($chk.timeoutSec) { [int]$chk.timeoutSec } else { 10 }
                    try {
                        $psi = New-Object System.Diagnostics.ProcessStartInfo
                        $psi.FileName = 'cmd.exe'
                        $psi.Arguments = "/c $($chk.cmd) $($chk.args)"
                        $psi.RedirectStandardOutput = $true
                        $psi.RedirectStandardError = $true
                        $psi.UseShellExecute = $false
                        $psi.CreateNoWindow = $true
                        $proc = [System.Diagnostics.Process]::Start($psi)
                        if ($proc.WaitForExit($timeoutSec * 1000)) {
                            $out = $proc.StandardOutput.ReadToEnd() + $proc.StandardError.ReadToEnd()
                            if ($proc.ExitCode -eq 0 -and (-not $chk.expectContains -or $out.Contains([string]$chk.expectContains))) {
                                $checksOut += [ordered]@{ type = $type; status = 'PASS'; message = "$($chk.cmd) ok" }
                            } else {
                                $checksOut += [ordered]@{ type = $type; status = 'FAIL'; message = "$($chk.cmd) exit $($proc.ExitCode)" }
                            }
                        } else {
                            try { $proc.Kill() } catch {}
                            $checksOut += [ordered]@{ type = $type; status = 'WARN'; message = "$($chk.cmd) timed out (${timeoutSec}s)" }
                        }
                    } catch {
                        $checksOut += [ordered]@{ type = $type; status = 'FAIL'; message = $_.Exception.Message }
                    }
                }
                'service' {
                    $svc = Get-Service -Name $chk.name -ErrorAction SilentlyContinue
                    if ($svc -and ([string]$svc.Status -eq [string]$chk.expectedState)) {
                        $checksOut += [ordered]@{ type = $type; status = 'PASS'; message = "Service $($chk.name) is $($svc.Status)" }
                    } else {
                        $checksOut += [ordered]@{ type = $type; status = 'FAIL'; message = "Service $($chk.name) missing or wrong state" }
                    }
                }
                'crashHistory' {
                    $days = if ($chk.days) { [int]$chk.days } else { 30 }
                    $r = Test-CrashHistory -ExeName ([string]$chk.exeName) -Days $days
                    $checksOut += [ordered]@{ type = $type; status = $r.status; message = $r.message }
                }
                'dependency' {
                    $depId = [string]$chk.appId
                    $catFile = if ($CatalogPath -and (Test-Path -LiteralPath $CatalogPath)) { $CatalogPath } else { Join-Path (Get-ToolkitRoot) 'catalog\apps.json' }
                    $depFound = $false
                    if (Test-Path -LiteralPath $catFile) {
                        try {
                            $catJson = Get-Content -LiteralPath $catFile -Raw | ConvertFrom-Json
                            $depApp = $catJson.apps | Where-Object { $_.id -eq $depId } | Select-Object -First 1
                            if ($depApp -and $depApp.detect) {
                                foreach ($ep in $depApp.detect.exePaths) {
                                    $exp = [Environment]::ExpandEnvironmentVariables([string]$ep)
                                    if ($exp -and (Test-Path -LiteralPath $exp)) { $depFound = $true; break }
                                }
                                if (-not $depFound -and $depApp.detect.registryDisplayName) {
                                    $glob = [string]$depApp.detect.registryDisplayName
                                    foreach ($rp in @(
                                        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
                                        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
                                        'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
                                    )) {
                                        $hit = Get-ItemProperty -Path $rp -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and $_.DisplayName -like $glob } | Select-Object -First 1
                                        if ($hit) { $depFound = $true; break }
                                    }
                                }
                            }
                        } catch {}
                    }
                    if ($depFound) {
                        $checksOut += [ordered]@{ type = $type; status = 'PASS'; message = "Dependency $depId is installed" }
                    } else {
                        $checksOut += [ordered]@{ type = $type; status = 'FAIL'; message = "Dependency $depId is missing" }
                    }
                }
                'versionAtLeast' {
                    try {
                        if ($InstalledVersion -and ([version]$InstalledVersion -ge [version]$chk.min)) {
                            $checksOut += [ordered]@{ type = $type; status = 'PASS'; message = "Version $InstalledVersion >= $($chk.min)" }
                        } else {
                            $checksOut += [ordered]@{ type = $type; status = 'FAIL'; message = "Version $InstalledVersion < $($chk.min)" }
                        }
                    } catch {
                        $checksOut += [ordered]@{ type = $type; status = 'WARN'; message = "Could not compare version $InstalledVersion" }
                    }
                }
                'outdated' {
                    if ($Online -and $WingetId) {
                        try {
                            $up = & winget upgrade --id $WingetId --accept-source-agreements 2>$null | Out-String
                            if ($up -and $up.Contains($WingetId)) {
                                $checksOut += [ordered]@{ type = $type; status = 'WARN'; message = "Newer version available via winget ($WingetId)" }
                            } else {
                                $checksOut += [ordered]@{ type = $type; status = 'PASS'; message = 'Up to date' }
                            }
                        } catch {}
                    }
                }
            }
        }
    } else {
        # Generic 3 checks for apps without a rule
        $cleanIcon = if ($DisplayIcon) { ($DisplayIcon -split ',')[0].Trim('"') } else { '' }
        $loc = if ($InstallLocation) { $InstallLocation.Trim('"') } else { $cleanIcon }
        if ($loc) {
            if (Test-Path -LiteralPath $loc) {
                $checksOut += [ordered]@{ type = 'pathExists'; status = 'PASS'; message = "Install path exists: $loc" }
            } else {
                $checksOut += [ordered]@{ type = 'pathExists'; status = 'FAIL'; message = "Install path missing: $loc" }
            }
        }
        if ($cleanIcon -and $cleanIcon.ToLowerInvariant().EndsWith('.exe')) {
            if (Test-Path -LiteralPath $cleanIcon -PathType Leaf) {
                $checksOut += [ordered]@{ type = 'exeExists'; status = 'PASS'; message = "Main exe exists: $cleanIcon" }
            } else {
                $checksOut += [ordered]@{ type = 'exeExists'; status = 'FAIL'; message = "exe missing: $cleanIcon" }
            }
            $exeLeaf = Split-Path -Leaf $cleanIcon
            $cr = Test-CrashHistory -ExeName $exeLeaf -Days 30
            $checksOut += [ordered]@{ type = 'crashHistory'; status = $cr.status; message = $cr.message }
        }
    }

    $health = 'UNKNOWN'
    if ($checksOut.Count -gt 0) {
        if ($checksOut | Where-Object { $_.status -eq 'FAIL' }) { $health = 'BROKEN' }
        elseif ($checksOut | Where-Object { $_.status -eq 'WARN' }) { $health = 'WARNING' }
        else { $health = 'HEALTHY' }
    }

    $fixAction = if ($rule -and $rule.fix) { [string]$rule.fix } else { 'none' }
    $statusOut = if ($health -eq 'BROKEN') { 'fail' } elseif ($health -eq 'WARNING') { 'warn' } else { 'ok' }

    Write-Result -Id 'inv_health' -Status $statusOut -Summary "$AppId is $health" -Data @{
        appId  = $AppId
        health = $health
        fix    = $fixAction
        checks = @($checksOut)
    } -Messages @()
} catch {
    Write-Result -Id 'inv_health' -Status 'error' -Summary "Health check error for $AppId" -Data @{} -Messages @($_.Exception.Message)
}
exit 0
