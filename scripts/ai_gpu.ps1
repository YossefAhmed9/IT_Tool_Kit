$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    $smi = Get-Command 'nvidia-smi' -ErrorAction SilentlyContinue
    if (-not $smi) {
        Write-Result -Id 'ai_gpu' -Status 'unsupported' -Summary 'NO NVIDIA GPU: use the dl_cpu environment' -Data @{ hasNvidia = $false } -Messages @('NO NVIDIA GPU: use the dl_cpu environment')
        exit 0
    }
    $csv = (& nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader 2>&1) | Select-Object -First 1
    if ($LASTEXITCODE -ne 0) {
        Write-Result -Id 'ai_gpu' -Status 'fail' -Summary 'nvidia-smi failed' -Data @{ hasNvidia = $false } -Messages @([string]$csv)
        exit 0
    }
    $parts = ([string]$csv) -split ','
    $name = $parts[0].Trim()
    $drv = if ($parts.Count -gt 1) { $parts[1].Trim() } else { '' }
    $vram = if ($parts.Count -gt 2) { $parts[2].Trim() } else { '' }

    $fullSmi = (& nvidia-smi 2>&1) | Out-String
    $cudaMax = ''
    if ($fullSmi -match 'CUDA Version:\s*([0-9\.]+)') { $cudaMax = $Matches[1] }

    $cudaToolkit = ''
    try {
        $nvcc = (& nvcc --version 2>$null) | Out-String
        if ($nvcc -match 'release\s+([0-9\.]+)') { $cudaToolkit = $Matches[1] }
    } catch {}
    if (-not $cudaToolkit -and $env:CUDA_PATH) { $cudaToolkit = Split-Path -Leaf $env:CUDA_PATH }

    $hasCudnn = $false
    if ($env:CUDA_PATH) {
        $hasCudnn = @(Get-ChildItem -Path (Join-Path $env:CUDA_PATH 'bin') -Filter 'cudnn64_*.dll' -ErrorAction SilentlyContinue).Count -gt 0
    }

    $compatPath = Join-Path (Get-ToolkitRoot) 'catalog\gpu_compat.json'
    $compatEmpty = $true
    $recommendedTag = ''
    if (Test-Path $compatPath) {
        $cj = Get-Content $compatPath -Raw | ConvertFrom-Json
        if ($cj.rows -and $cj.rows.Count -gt 0) {
            $compatEmpty = $false
            foreach ($r in $cj.rows) {
                try {
                    if ([version]$drv -ge [version]$r.minDriverWindows) { $recommendedTag = [string]$r.torchCudaTag }
                } catch {}
            }
        }
    }

    $msgs = @()
    if ($compatEmpty) { $msgs += 'COMPAT TABLE EMPTY' }
    $st = if (-not $compatEmpty -and -not $recommendedTag) { 'warn' } else { 'ok' }

    Write-Result -Id 'ai_gpu' -Status $st -Summary "$name ($vram) | Driver $drv" -Data @{
        hasNvidia      = $true
        name           = $name
        driverVersion  = $drv
        vram           = $vram
        driverMaxCuda  = $cudaMax
        cudaToolkit    = $cudaToolkit
        hasCudnn       = $hasCudnn
        compatEmpty    = $compatEmpty
        recommendedTag = $recommendedTag
    } -Messages $msgs
} catch {
    Write-Result -Id 'ai_gpu' -Status 'error' -Summary 'GPU check failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
