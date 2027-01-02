param(
    [string]$AppPath = '',
    [string]$Arguments = ''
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

function Test-UnsafeString {
    param([AllowEmptyString()][string]$Value)
    if ($null -eq $Value) { return $false }
    if ($Value.IndexOf([char]0) -ge 0) { return $true }
    if ($Value -match '[\x00-\x1F\x7F]') { return $true }
    if ($Value -match '[&|<>^;]') { return $true }
    return $false
}

$scriptId = 'fleet_start_app'

try {
    if ([string]::IsNullOrWhiteSpace($AppPath)) {
        Write-FleetResult -Id $scriptId -Status 'fail' -Summary 'Application path is required.' -Data @{
            started = $false
            pid     = $null
            appPath = ''
        } -Messages @('Provide -AppPath with an executable path or plain app name such as notepad.exe.')
        exit 0
    }

    $trimmedPath = $AppPath.Trim()
    if ($trimmedPath.Length -ge 2 -and $trimmedPath.StartsWith('"') -and $trimmedPath.EndsWith('"')) {
        $trimmedPath = $trimmedPath.Substring(1, $trimmedPath.Length - 2).Trim()
    }

    if ([string]::IsNullOrWhiteSpace($trimmedPath) -or (Test-UnsafeString -Value $trimmedPath)) {
        Write-FleetResult -Id $scriptId -Status 'fail' -Summary 'Rejected unsafe application path.' -Data @{
            started = $false
            pid     = $null
            appPath = ''
            reason  = 'invalid_input'
        } -Messages @('AppPath must not be empty or contain null bytes, control characters, or shell metacharacters (& | < > ^ ;).')
        exit 0
    }

    if (-not [string]::IsNullOrEmpty($Arguments) -and (Test-UnsafeString -Value $Arguments)) {
        Write-FleetResult -Id $scriptId -Status 'fail' -Summary 'Rejected unsafe application arguments.' -Data @{
            started = $false
            pid     = $null
            appPath = ''
            reason  = 'invalid_arguments'
        } -Messages @('Arguments must not contain null bytes, control characters, or shell metacharacters (& | < > ^ ;).')
        exit 0
    }

    $resolvedPath = ''
    $hasPathChars = ($trimmedPath.IndexOf('\') -ge 0) -or ($trimmedPath.IndexOf('/') -ge 0) -or ($trimmedPath.IndexOf(':') -ge 0)

    if ($hasPathChars) {
        try {
            $candidate = [System.IO.Path]::GetFullPath($trimmedPath)
        } catch {
            Write-FleetResult -Id $scriptId -Status 'fail' -Summary 'Application path is malformed.' -Data @{
                started = $false
                pid     = $null
                appPath = $trimmedPath
                reason  = 'invalid_path'
            } -Messages @($_.Exception.Message)
            exit 0
        }

        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            Write-FleetResult -Id $scriptId -Status 'fail' -Summary 'Application executable does not exist.' -Data @{
                started = $false
                pid     = $null
                appPath = $candidate
                reason  = 'not_found'
            } -Messages @("File not found: $candidate")
            exit 0
        }
        $resolvedPath = $candidate
    } else {
        if ($trimmedPath -notmatch '^[A-Za-z0-9._-]{1,128}$') {
            Write-FleetResult -Id $scriptId -Status 'fail' -Summary 'Rejected invalid plain application name.' -Data @{
                started = $false
                pid     = $null
                appPath = ''
                reason  = 'invalid_name'
            } -Messages @('Plain app names may only contain letters, digits, dots, underscores, and hyphens.')
            exit 0
        }

        $cmd = Get-Command -Name $trimmedPath -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -eq $cmd -or [string]::IsNullOrWhiteSpace($cmd.Source)) {
            Write-FleetResult -Id $scriptId -Status 'fail' -Summary "Application '$trimmedPath' was not found on PATH." -Data @{
                started = $false
                pid     = $null
                appPath = $trimmedPath
                reason  = 'not_found'
            } -Messages @("Could not resolve '$trimmedPath' via Get-Command.")
            exit 0
        }
        $resolvedPath = [string]$cmd.Source
    }

    $startParams = @{
        FilePath    = $resolvedPath
        PassThru    = $true
        ErrorAction = 'Stop'
    }
    if (-not [string]::IsNullOrWhiteSpace($Arguments)) {
        $startParams['ArgumentList'] = $Arguments.Trim()
    }

    $proc = Start-Process @startParams
    $startedPid = $null
    if ($null -ne $proc) {
        try { $startedPid = [int]$proc.Id } catch { $startedPid = $null }
    }

    $pidNote = if ($null -ne $startedPid) { "PID $startedPid" } else { 'PID unavailable' }
    Write-FleetResult -Id $scriptId -Status 'ok' -Summary "Started '$resolvedPath' ($pidNote)." -Data @{
        started = $true
        pid     = $startedPid
        appPath = $resolvedPath
    } -Messages @()
    exit 0
} catch {
    Write-FleetResult -Id $scriptId -Status 'error' -Summary "Failed to start application: $($_.Exception.Message)" -Data @{
        started = $false
        pid     = $null
        appPath = ''
    } -Messages @($_.Exception.Message)
    exit 0
}
