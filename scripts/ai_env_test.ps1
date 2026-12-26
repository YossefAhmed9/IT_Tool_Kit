param(
    [Parameter(Mandatory = $true)]
    [string]$Template,
    [string]$Root = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    $tkRoot = Get-ToolkitRoot
    $envRoot = if ($Root) { $Root } elseif (Test-IsAdmin) { 'C:\AIEnvs' } else { Join-Path $env:LOCALAPPDATA 'AIEnvs' }
    $venvPy = Join-Path $envRoot "$Template\Scripts\python.exe"
    $smoke = Join-Path $tkRoot "scripts\ai\smoke_$Template.py"

    if (-not (Test-Path -LiteralPath $venvPy)) {
        Write-Result -Id 'ai_env_test' -Status 'fail' -Summary "Environment $Template not created" -Data @{} -Messages @("Missing $venvPy")
        exit 0
    }
    if (-not (Test-Path -LiteralPath $smoke)) {
        Write-Result -Id 'ai_env_test' -Status 'fail' -Summary "Smoke test missing for $Template" -Data @{} -Messages @("Missing $smoke")
        exit 0
    }

    $out = (& $venvPy $smoke 2>&1) | Select-Object -Last 1
    $parsed = $out | ConvertFrom-Json
    $st = if ($parsed.ok) { 'ok' } else { 'fail' }
    Write-Result -Id 'ai_env_test' -Status $st -Summary "Smoke test $($Template): $st" -Data @{ template = $Template; smoke = $parsed } -Messages @()
} catch {
    Write-Result -Id 'ai_env_test' -Status 'error' -Summary 'Smoke test error' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
