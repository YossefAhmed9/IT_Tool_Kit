param(
    [Parameter(Mandatory = $true)]
    [string]$Method,
    [string]$WingetId = '',
    [string]$Command = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    $exitCode = 0
    $outLines = @()
    if ($Method -eq 'winget' -and $WingetId) {
        Write-Progress2 -Percent 25 -Text "Uninstalling $WingetId via winget"
        $out = & winget uninstall --id $WingetId --exact --silent --accept-source-agreements --disable-interactivity 2>&1
        $exitCode = $LASTEXITCODE
        $outLines = @($out | ForEach-Object { $_.ToString() } | Select-Object -Last 20)
    } elseif ($Command) {
        Write-Progress2 -Percent 25 -Text "Running uninstall command"
        $p = Start-Process -FilePath 'cmd.exe' -ArgumentList "/c $Command" -Wait -PassThru -NoNewWindow
        $exitCode = $p.ExitCode
    } else {
        Write-Result -Id 'uninstall_run' -Status 'fail' -Summary 'No uninstall method available' -Data @{} -Messages @('Missing WingetId or Command')
        exit 0
    }

    Write-Progress2 -Percent 100 -Text 'Done'
    if ($exitCode -eq 0 -or $exitCode -eq 3010) {
        Write-Result -Id 'uninstall_run' -Status 'ok' -Summary 'Uninstalled successfully' -Data @{ exitCode = $exitCode } -Messages $outLines
    } else {
        Write-Result -Id 'uninstall_run' -Status 'fail' -Summary "Uninstall failed (exit $exitCode)" -Data @{ exitCode = $exitCode } -Messages $outLines
    }
} catch {
    Write-Result -Id 'uninstall_run' -Status 'error' -Summary 'Uninstall error' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
