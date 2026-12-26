param(
    [Parameter(Mandatory = $true)]
    [string]$ExePath,
    [string]$ArgumentList = '',
    [string]$WorkingDirectory = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    $startParams = @{
        FilePath = $ExePath
        Verb     = 'RunAs'
    }
    if (-not [string]::IsNullOrWhiteSpace($ArgumentList)) {
        $startParams['ArgumentList'] = $ArgumentList
    }
    if (-not [string]::IsNullOrWhiteSpace($WorkingDirectory)) {
        $startParams['WorkingDirectory'] = $WorkingDirectory
    }
    Start-Process @startParams
    Write-Result -Id 'elevate_relaunch' -Status 'ok' -Summary 'Elevation started' -Data @{} -Messages @()
} catch {
    Write-Result -Id 'elevate_relaunch' -Status 'fail' -Summary 'Elevation declined or failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
