param(
    [Parameter(Mandatory = $true)]
    [string]$Template,
    [string]$Root = '',
    [switch]$Offline
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    $tkRoot = Get-ToolkitRoot
    $envRoot = if ($Root) { $Root } elseif (Test-IsAdmin) { 'C:\AIEnvs' } else { Join-Path $env:LOCALAPPDATA 'AIEnvs' }
    $envDir = Join-Path $envRoot $Template
    $reqFile = Join-Path $tkRoot "catalog\envs\$Template.txt"

    if (-not (Test-Path -LiteralPath $reqFile)) {
        Write-Result -Id 'ai_env_create' -Status 'fail' -Summary "Template not found: $Template" -Data @{} -Messages @("Missing $reqFile")
        exit 0
    }

    Write-Progress2 -Percent 10 -Text 'Locating Python 3.12'
    $pyExe = ''
    try {
        $p = (& py -3.12 -c "import sys; print(sys.executable)" 2>$null | Out-String).Trim()
        if ($LASTEXITCODE -eq 0 -and $p -and (Test-Path -LiteralPath $p)) { $pyExe = $p }
    } catch {}
    if (-not $pyExe) {
        foreach ($cand in @("$env:LOCALAPPDATA\Programs\Python\Python312\python.exe", 'C:\Program Files\Python312\python.exe')) {
            if (Test-Path -LiteralPath $cand) { $pyExe = $cand; break }
        }
    }
    if (-not $pyExe) {
        Write-Result -Id 'ai_env_create' -Status 'fail' -Summary 'Python 3.12 not found' -Data @{} -Messages @('Install python312 first')
        exit 0
    }

    Write-Progress2 -Percent 25 -Text "Creating venv at $envDir"
    New-Item -ItemType Directory -Force -Path $envRoot | Out-Null
    & $pyExe -m venv $envDir
    $venvPy = Join-Path $envDir 'Scripts\python.exe'

    Write-Progress2 -Percent 40 -Text 'Upgrading pip'
    & $venvPy -m pip install --upgrade pip 2>&1 | Out-Null

    $effectiveReq = $reqFile
    if ($Template -eq 'dl_cuda') {
        $compatPath = Join-Path $tkRoot 'catalog\gpu_compat.json'
        $tag = ''
        $driverVer = ''
        try {
            $smi = Get-Command 'nvidia-smi' -ErrorAction SilentlyContinue
            if ($smi) {
                $drvLine = (& nvidia-smi --query-gpu=driver_version --format=csv,noheader 2>$null) | Select-Object -First 1
                if ($LASTEXITCODE -eq 0 -and $drvLine) { $driverVer = ([string]$drvLine).Trim() }
            }
        } catch {}
        if ($driverVer -and (Test-Path -LiteralPath $compatPath)) {
            $cj = Get-Content -LiteralPath $compatPath -Raw | ConvertFrom-Json
            foreach ($r in ($cj.rows | Sort-Object { [version]$_.minDriverWindows })) {
                try {
                    if ([version]$driverVer -ge [version]$r.minDriverWindows) {
                        $tag = [string]$r.torchCudaTag
                    }
                } catch {}
            }
        }
        if (-not $tag) {
            Write-Result -Id 'ai_env_create' -Status 'fail' -Summary 'NO COMPATIBLE CUDA TAG' -Data @{ driverVersion = $driverVer } -Messages @('NO COMPATIBLE CUDA TAG', $(if (-not $driverVer) { 'No NVIDIA driver detected via nvidia-smi' } else { "Driver $driverVer does not meet minimum in gpu_compat.json" }))
            exit 0
        }
        $effectiveReq = Join-Path $env:TEMP "ittoolkit_${Template}_req.txt"
        (Get-Content -LiteralPath $reqFile -Raw).Replace('{{TORCH_INDEX}}', "https://download.pytorch.org/whl/$tag") | Set-Content -LiteralPath $effectiveReq -Encoding UTF8
    }

    Write-Progress2 -Percent 65 -Text "Installing packages for $Template"
    $wheelsDir = Join-Path $tkRoot "wheels\$Template"
    if (-not $Offline) {
        $out = & $venvPy -m pip install -r $effectiveReq 2>&1
        if ($LASTEXITCODE -ne 0) {
            Write-Result -Id 'ai_env_create' -Status 'fail' -Summary 'pip install failed' -Data @{} -Messages @($out | ForEach-Object { $_.ToString() } | Select-Object -Last 20)
            exit 0
        }
    } elseif (Test-Path -LiteralPath $wheelsDir) {
        $out = & $venvPy -m pip install --no-index --find-links $wheelsDir -r $effectiveReq 2>&1
        if ($LASTEXITCODE -ne 0) {
            Write-Result -Id 'ai_env_create' -Status 'fail' -Summary 'Offline pip install failed' -Data @{} -Messages @($out | ForEach-Object { $_.ToString() } | Select-Object -Last 20)
            exit 0
        }
    } else {
        Write-Result -Id 'ai_env_create' -Status 'fail' -Summary 'NO INTERNET AND NO WHEELS' -Data @{} -Messages @('NO INTERNET AND NO WHEELS')
        exit 0
    }

    Write-Progress2 -Percent 90 -Text 'Registering Jupyter kernel'
    & $venvPy -m ipykernel install --user --name $Template --display-name "AI Lab: $Template" 2>&1 | Out-Null

    Write-Progress2 -Percent 100 -Text 'Environment ready'
    Write-Result -Id 'ai_env_create' -Status 'ok' -Summary "Created $Template at $envDir" -Data @{ template = $Template; path = $envDir } -Messages @()
} catch {
    Write-Result -Id 'ai_env_create' -Status 'error' -Summary 'Environment creation failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
