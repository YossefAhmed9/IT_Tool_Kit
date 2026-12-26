$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    $items = @()
    try {
        $pyOut = & py -0p 2>$null
        if ($LASTEXITCODE -eq 0 -and $pyOut) {
            foreach ($ln in $pyOut) {
                if ($ln -match '^\s*-V:([^\s\*]+)\s*\*?\s*(.+)$') {
                    $items += [ordered]@{ version = $Matches[1].Trim(); path = $Matches[2].Trim(); source = 'py launcher' }
                }
            }
        }
    } catch {}

    foreach ($cmd in (Get-Command python -All -ErrorAction SilentlyContinue)) {
        $p = $cmd.Source
        if (-not $p -or $p -like '*\Microsoft\WindowsApps\*') { continue }
        if (-not ($items | Where-Object { $_.path -eq $p })) {
            $ver = ''
            try { $ver = (& $p --version 2>&1 | Out-String).Trim() } catch {}
            $items += [ordered]@{ version = $ver; path = $p; source = 'PATH' }
        }
    }

    # Standard Python installation folders not always on PATH
    $stdGlobs = @(
        "$env:LOCALAPPDATA\Programs\Python\Python*\python.exe",
        'C:\Program Files\Python*\python.exe',
        'C:\Python*\python.exe'
    )
    foreach ($g in $stdGlobs) {
        foreach ($hit in (Get-Item -Path $g -ErrorAction SilentlyContinue)) {
            $p = $hit.FullName
            if (-not ($items | Where-Object { $_.path -eq $p })) {
                $ver = ''
                try { $ver = (& $p --version 2>&1 | Out-String).Trim() } catch {}
                $items += [ordered]@{ version = $ver; path = $p; source = 'standard' }
            }
        }
    }

    foreach ($cp in @(
        "$env:USERPROFILE\miniconda3\Scripts\conda.exe",
        "$env:USERPROFILE\anaconda3\Scripts\conda.exe",
        'C:\ProgramData\miniconda3\Scripts\conda.exe',
        'C:\ProgramData\anaconda3\Scripts\conda.exe'
    )) {
        if (Test-Path -LiteralPath $cp) {
            $ver = ''
            try { $ver = (& $cp --version 2>&1 | Out-String).Trim() } catch {}
            $items += [ordered]@{ version = $ver; path = $cp; source = 'conda' }
        }
    }

    Write-Result -Id 'ai_python' -Status 'ok' -Summary "Found $($items.Count) Python/Conda install(s)" -Data @{ installs = $items } -Messages @()
} catch {
    Write-Result -Id 'ai_python' -Status 'error' -Summary 'Python scan failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
