param(
    [string]$WingetId = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Write-FleetResult {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Id,
        [Parameter(Mandatory = $true)]
        [ValidateSet('ok', 'warn', 'fail', 'error', 'unsupported')]
        [string]$Status,
        [Parameter(Mandatory = $true)]
        [string]$Summary,
        [hashtable]$Data = @{},
        [string[]]$Messages = @()
    )
    if ($null -eq $Data) { $Data = @{} }
    if ($null -eq $Messages) { $Messages = @() }
    $payload = [ordered]@{
        id       = $Id
        status   = $Status
        summary  = $Summary
        data     = $Data
        messages = @($Messages)
    }
    $json = $payload | ConvertTo-Json -Compress -Depth 6
    [Console]::Out.WriteLine("RESULT:$json")
}

$scriptId = 'fleet_install_catalog_app'
$restartCodes = @(3010, 1641, -1978335215)

try {
    if ([string]::IsNullOrWhiteSpace($WingetId)) {
        Write-FleetResult -Id $scriptId -Status 'fail' -Summary 'Winget package ID is required.' -Data @{
            wingetId        = ''
            installed       = $false
            exitCode        = $null
            restartRequired = $false
        } -Messages @('Provide -WingetId matching ^[A-Za-z0-9][A-Za-z0-9.\-_+]{1,120}$.')
        exit 0
    }

    $cleanId = $WingetId.Trim()
    if ($cleanId.IndexOf([char]0) -ge 0 -or $cleanId -cnotmatch '^[A-Za-z0-9][A-Za-z0-9.\-_+]{1,120}$') {
        Write-FleetResult -Id $scriptId -Status 'fail' -Summary 'Rejected invalid Winget package ID.' -Data @{
            wingetId        = ''
            installed       = $false
            exitCode        = $null
            restartRequired = $false
        } -Messages @('WingetId must match ^[A-Za-z0-9][A-Za-z0-9.\-_+]{1,120}$.')
        exit 0
    }

    $wingetCmd = Get-Command -Name 'winget' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $wingetCmd -or [string]::IsNullOrWhiteSpace($wingetCmd.Source)) {
        Write-FleetResult -Id $scriptId -Status 'unsupported' -Summary 'winget.exe is not available in this session.' -Data @{
            wingetId        = $cleanId
            installed       = $false
            exitCode        = $null
            restartRequired = $false
        } -Messages @('Install Microsoft App Installer (winget) or verify winget.exe is on PATH for this execution context.')
        exit 0
    }

    $wingetPath = [string]$wingetCmd.Source
    $installArgs = @(
        'install',
        '--id', $cleanId,
        '--exact',
        '--silent',
        '--accept-package-agreements',
        '--accept-source-agreements'
    )

    $prevEap = $ErrorActionPreference
    $installOutput = @()
    $exitCode = 0
    try {
        $ErrorActionPreference = 'Continue'
        $installOutput = @(& $wingetPath @installArgs 2>&1 | ForEach-Object { [string]$_ })
        $exitCode = [int]$LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }

    $restartRequired = ($restartCodes -contains $exitCode)

    $listArgs = @(
        'list',
        '--id', $cleanId,
        '--exact',
        '--accept-source-agreements'
    )
    $listOutput = @()
    $verifyExitCode = -1
    try {
        $ErrorActionPreference = 'Continue'
        $listOutput = @(& $wingetPath @listArgs 2>&1 | ForEach-Object { [string]$_ })
        $verifyExitCode = [int]$LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }

    $listJoined = ($listOutput -join "`n")
    $installed = ($verifyExitCode -eq 0 -and $listJoined.IndexOf($cleanId, [StringComparison]::OrdinalIgnoreCase) -ge 0)

    $messages = New-Object System.Collections.Generic.List[string]
    $tailLines = @($installOutput | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Last 5)
    foreach ($line in $tailLines) {
        $sanitized = ($line -replace '[\x00-\x1F\x7F]', ' ').Trim()
        if ($sanitized.Length -gt 240) { $sanitized = $sanitized.Substring(0, 240) }
        if (-not [string]::IsNullOrWhiteSpace($sanitized)) {
            $messages.Add($sanitized)
        }
    }

    $status = 'fail'
    $summary = "Install of '$cleanId' failed (exit code $exitCode)."
    if ($restartRequired) {
        $status = 'warn'
        $summary = "Installed '$cleanId'; restart required (exit code $exitCode)."
    } elseif ($exitCode -eq 0 -and $installed) {
        $status = 'ok'
        $summary = "Installed and verified '$cleanId'."
    } elseif ($exitCode -eq 0 -and -not $installed) {
        $status = 'warn'
        $summary = "winget returned 0 for '$cleanId', but post-install verification did not confirm it."
    } elseif ($installed) {
        $status = 'warn'
        $summary = "'$cleanId' is present after install returned exit code $exitCode."
    }

    Write-FleetResult -Id $scriptId -Status $status -Summary $summary -Data @{
        wingetId        = $cleanId
        installed       = [bool]$installed
        exitCode        = $exitCode
        verifyExitCode  = $verifyExitCode
        restartRequired = [bool]$restartRequired
    } -Messages @($messages.ToArray())
    exit 0
} catch {
    Write-FleetResult -Id $scriptId -Status 'error' -Summary "Failed to install catalog app: $($_.Exception.Message)" -Data @{
        wingetId        = ''
        installed       = $false
        exitCode        = $null
        restartRequired = $false
    } -Messages @($_.Exception.Message)
    exit 0
}
