param(
    [string]$Operation = 'Status',
    [string]$StorePath = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$validOps = @('Status', 'Set', 'Delete')

try {
    if ($validOps -notcontains $Operation) {
        Write-Result -Id 'fleet_cred' -Status 'error' -Summary "Invalid operation: $Operation" -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
        exit 0
    }
    if (-not $StorePath) {
        Write-Result -Id 'fleet_cred' -Status 'error' -Summary 'StorePath is required' -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'Status') {
        $exists = Test-Path -LiteralPath $StorePath
        Write-Result -Id 'fleet_cred' -Status 'ok' -Summary "Fleet credential configured=$exists" `
            -Data @{ configured = [bool]$exists } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'Delete') {
        if (Test-Path -LiteralPath $StorePath) {
            Remove-Item -LiteralPath $StorePath -Force
        }
        Write-Result -Id 'fleet_cred' -Status 'ok' -Summary 'Fleet credential deleted' -Data @{ configured = $false } -Messages @() -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    # Read secret exclusively from stdin (never CLI args or logs)
    $secret = [Console]::In.ReadToEnd().Trim()
    if (-not $secret) {
        Write-Result -Id 'fleet_cred' -Status 'error' -Summary 'No credential payload received on stdin' -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    Add-Type -AssemblyName System.Security
    $bytes = [Text.Encoding]::UTF8.GetBytes($secret)
    $protected = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    $parent = Split-Path -Parent $StorePath
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    [IO.File]::WriteAllBytes($StorePath, $protected)

    Write-Result -Id 'fleet_cred' -Status 'ok' -Summary 'Fleet credential encrypted and saved via Windows DPAPI' `
        -Data @{ configured = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
} catch {
    Write-Result -Id 'fleet_cred' -Status 'error' -Summary 'Fleet credential operation failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'caution' -NeedsAdmin $false
}
exit 0
