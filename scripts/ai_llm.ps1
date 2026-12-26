$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    $ollamaVer = ''
    try {
        $v = (& ollama --version 2>$null | Out-String).Trim()
        if ($LASTEXITCODE -eq 0) { $ollamaVer = $v }
    } catch {}

    $models = @()
    $apiUp = $false
    try {
        $resp = Invoke-RestMethod -Uri 'http://localhost:11434/api/tags' -TimeoutSec 3
        $apiUp = $true
        if ($resp.models) {
            $models = @($resp.models | ForEach-Object { @{ name = $_.name; sizeGb = [Math]::Round($_.size / 1GB, 2) } })
        }
    } catch {}

    $lmStudio = Test-Path -LiteralPath "$env:LOCALAPPDATA\LM-Studio\LM Studio.exe"
    $modelsDrive = (Split-Path -Qualifier $env:USERPROFILE)
    $disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$modelsDrive'" -ErrorAction SilentlyContinue
    $freeGb = if ($disk) { [Math]::Round($disk.FreeSpace / 1GB, 1) } else { 0 }
    $st = if ($freeGb -lt 20) { 'warn' } else { 'ok' }

    Write-Result -Id 'ai_llm' -Status $st -Summary "Ollama=$(if ($ollamaVer) { $ollamaVer } else { 'not found' }), API=$apiUp, Free=${freeGb}GB" -Data @{
        ollamaVersion = $ollamaVer
        apiReachable  = $apiUp
        models        = $models
        lmStudioFound = $lmStudio
        freeSpaceGb   = $freeGb
    } -Messages $(if ($freeGb -lt 20) { @("Low disk space for LLM models (${freeGb} GB free)") } else { @() })
} catch {
    Write-Result -Id 'ai_llm' -Status 'error' -Summary 'Local LLM check failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
