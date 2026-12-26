param(
    [string]$Root = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    $envRoot = if ($Root) { $Root } elseif (Test-IsAdmin) { 'C:\AIEnvs' } else { Join-Path $env:LOCALAPPDATA 'AIEnvs' }
    $templates = @('ml_basic', 'dl_cpu', 'dl_cuda', 'nlp', 'cv')
    $envs = @()
    foreach ($id in $templates) {
        $dir = Join-Path $envRoot $id
        $py = Join-Path $dir 'Scripts\python.exe'
        $exists = Test-Path -LiteralPath $py -PathType Leaf
        $envs += [ordered]@{
            id        = $id
            exists    = $exists
            path      = $dir
            pythonExe = if ($exists) { $py } else { '' }
        }
    }
    Write-Result -Id 'ai_env_list' -Status 'ok' -Summary "Checked $($templates.Count) environment templates" -Data @{
        envRoot = $envRoot
        envs    = @($envs)
    } -Messages @()
} catch {
    Write-Result -Id 'ai_env_list' -Status 'error' -Summary 'Failed to list environments' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
