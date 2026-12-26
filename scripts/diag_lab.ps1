param([string]$Test = '', [string]$PresetId = 'ai_lab_standard')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$tests = @()
if (-not $Test -or $Test -eq 'lab_preset') {
    $root = Get-ToolkitRoot
    $presetsPath = Join-Path $root 'catalog\presets.json'
    $appsPath = Join-Path $root 'catalog\apps.json'
    if (-not (Test-Path $presetsPath) -or -not (Test-Path $appsPath)) {
        $tests += [ordered]@{ id = 'lab_preset'; category = 'Lab'; name = 'Lab Standard Preset'; status = 'warn'; summary = 'Catalog missing'; data = @{}; messages = @() }
    } else {
        $presets = (Get-Content $presetsPath -Raw | ConvertFrom-Json).presets
        $apps = (Get-Content $appsPath -Raw | ConvertFrom-Json).apps
        $preset = $presets | Where-Object { $_.id -eq $PresetId } | Select-Object -First 1
        $regPaths = @(
            'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
            'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
            'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
        )
        $installedNames = @()
        foreach ($rp in $regPaths) {
            $items = Get-ItemProperty -Path $rp -ErrorAction SilentlyContinue
            foreach ($it in $items) {
                if ($it.DisplayName) { $installedNames += [string]$it.DisplayName }
            }
        }
        $missing = @()
        if ($preset) {
            foreach ($aid in $preset.apps) {
                $app = $apps | Where-Object { $_.id -eq $aid } | Select-Object -First 1
                if (-not $app) { continue }
                $found = $false
                if ($app.detect -and $app.detect.exePaths) {
                    foreach ($ep in $app.detect.exePaths) {
                        $exp = [Environment]::ExpandEnvironmentVariables([string]$ep)
                        if ($exp -and (Test-Path -LiteralPath $exp)) { $found = $true; break }
                    }
                }
                if (-not $found -and $app.detect -and $app.detect.registryDisplayName) {
                    $glob = [string]$app.detect.registryDisplayName
                    if ($installedNames | Where-Object { $_ -like $glob } | Select-Object -First 1) {
                        $found = $true
                    }
                }
                if (-not $found) { $missing += $app.name }
            }
        }
        $st = if ($missing.Count -ge 3) { 'fail' } elseif ($missing.Count -ge 1) { 'warn' } else { 'ok' }
        $tests += [ordered]@{ id = 'lab_preset'; category = 'Lab'; name = "Lab Preset ($PresetId)"; status = $st; summary = "$($missing.Count) app(s) missing"; data = @{ preset = $PresetId; missingCount = $missing.Count }; messages = @($missing) }
    }
}
Write-Result -Id 'diag_lab' -Status 'ok' -Summary "Ran $($tests.Count) lab tests" -Data @{ tests = $tests } -Messages @()
exit 0
