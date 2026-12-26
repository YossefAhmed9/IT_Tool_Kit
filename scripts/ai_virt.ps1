$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    $virtEnabled = $false
    try {
        $proc = Get-CimInstance Win32_Processor | Select-Object -First 1
        $virtEnabled = [bool]$proc.VirtualizationFirmwareEnabled
    } catch {}

    $env:WSL_UTF8 = '1'
    $wslStatus = ''
    try { $wslStatus = ((& wsl --status 2>&1 | Out-String) -replace "`0", '').Trim() } catch {}
    $wslList = ''
    try { $wslList = ((& wsl -l -v 2>&1 | Out-String) -replace "`0", '').Trim() } catch {}

    $dockerVer = ''
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = 'docker'
        $psi.Arguments = "version --format `"{{.Server.Version}}`""
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $p = [System.Diagnostics.Process]::Start($psi)
        if ($p.WaitForExit(10000) -and $p.ExitCode -eq 0) {
            $dockerVer = $p.StandardOutput.ReadToEnd().Trim()
        } else {
            try { $p.Kill() } catch {}
        }
    } catch {}

    Write-Result -Id 'ai_virt' -Status 'ok' -Summary "Virt=$virtEnabled | Docker=$(if ($dockerVer) { $dockerVer } else { 'stopped/missing' })" -Data @{
        virtualizationFirmwareEnabled = $virtEnabled
        wslStatus                     = $wslStatus
        wslDistros                    = $wslList
        dockerServerVersion           = $dockerVer
    } -Messages @()
} catch {
    Write-Result -Id 'ai_virt' -Status 'error' -Summary 'WSL/Docker check failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
