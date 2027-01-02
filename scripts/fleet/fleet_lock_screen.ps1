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

$scriptId = 'fleet_lock_screen'

try {
    $currentSessionId = 0
    try {
        $currentSessionId = [int](Get-Process -Id $PID -ErrorAction Stop).SessionId
    } catch {
        $currentSessionId = 0
    }

    $rundll32Path = ''
    $cmd = Get-Command -Name 'rundll32.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $cmd -and -not [string]::IsNullOrWhiteSpace($cmd.Source)) {
        $rundll32Path = [string]$cmd.Source
    } elseif ($env:SystemRoot) {
        $candidate = Join-Path $env:SystemRoot 'System32\rundll32.exe'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            $rundll32Path = $candidate
        }
    }

    if ([string]::IsNullOrWhiteSpace($rundll32Path)) {
        Write-FleetResult -Id $scriptId -Status 'unsupported' -Summary 'rundll32.exe was not found on this system.' -Data @{
            locked = $false
        } -Messages @('Unable to locate rundll32.exe to invoke LockWorkStation.')
        exit 0
    }

    if ($currentSessionId -eq 0) {
        Write-FleetResult -Id $scriptId -Status 'warn' -Summary 'Running in Session 0; lock screen requires an interactive user session (--runasuser).' -Data @{
            locked    = $false
            sessionId = 0
        } -Messages @('Dispatch fleet_lock_screen.ps1 with MeshCentral --runasuser so it runs inside the active desktop session.')
        exit 0
    }

    $prevEap = $ErrorActionPreference
    $exitCode = 0
    try {
        $ErrorActionPreference = 'Continue'
        & $rundll32Path 'user32.dll,LockWorkStation' 2>&1 | Out-Null
        $exitCode = [int]$LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }

    if ($exitCode -eq 0) {
        Write-FleetResult -Id $scriptId -Status 'ok' -Summary 'Workstation lock requested.' -Data @{
            locked = $true
        } -Messages @()
    } else {
        Write-FleetResult -Id $scriptId -Status 'fail' -Summary "LockWorkStation exited with code $exitCode." -Data @{
            locked   = $false
            exitCode = $exitCode
        } -Messages @("rundll32.exe exited with code $exitCode.")
    }
    exit 0
} catch {
    Write-FleetResult -Id $scriptId -Status 'error' -Summary "Failed to lock screen: $($_.Exception.Message)" -Data @{
        locked = $false
    } -Messages @($_.Exception.Message)
    exit 0
}
