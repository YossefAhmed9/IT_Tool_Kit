param(
    [Parameter(Mandatory = $true)]
    [string]$Template,
    [string]$Root = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    if ($Template -notmatch '^[a-zA-Z0-9_-]+$') {
        Write-Result -Id 'ai_env_delete' -Status 'fail' -Summary 'Invalid template name' -Data @{} -Messages @($Template)
        exit 0
    }

    $envRoot = if ($Root) { $Root } elseif (Test-IsAdmin) { 'C:\AIEnvs' } else { Join-Path $env:LOCALAPPDATA 'AIEnvs' }
    $resolvedRoot = [System.IO.Path]::GetFullPath($envRoot).TrimEnd('\') + '\'
    $envDir = [System.IO.Path]::GetFullPath((Join-Path $envRoot $Template))

    if (-not $envDir.StartsWith($resolvedRoot, [StringComparison]::OrdinalIgnoreCase)) {
        Write-Result -Id 'ai_env_delete' -Status 'fail' -Summary 'Refusing to delete path outside env root' -Data @{} -Messages @($envDir)
        exit 0
    }

    $msgs = @()
    if (Test-Path -LiteralPath $envDir) {
        Write-Progress2 -Percent 30 -Text "Removing $envDir"
        Remove-Item -LiteralPath $envDir -Recurse -Force
        $msgs += "Removed $envDir"
    } else {
        $msgs += "Environment folder did not exist: $envDir"
    }

    # Unregister Jupyter kernel if jupyter is available
    try {
        $jup = Get-Command 'jupyter' -ErrorAction SilentlyContinue
        if ($jup) {
            & jupyter kernelspec remove -f $Template 2>&1 | Out-Null
            if ($LASTEXITCODE -eq 0) { $msgs += "Removed Jupyter kernel '$Template'" }
        }
    } catch {}

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'ai_env_delete' -Status 'ok' -Summary "Deleted environment $Template" -Data @{ template = $Template; path = $envDir } -Messages @($msgs)
} catch {
    Write-Result -Id 'ai_env_delete' -Status 'error' -Summary "Failed to delete environment $Template" -Data @{} -Messages @($_.Exception.Message)
}
exit 0
