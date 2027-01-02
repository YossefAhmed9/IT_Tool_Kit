param(
    [string]$RunnerPath = ''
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

$scriptId = 'fleet_lab_cleanup'

try {
    $resolvedRunner = ''

    if (-not [string]::IsNullOrWhiteSpace($RunnerPath)) {
        $trimmed = $RunnerPath.Trim()
        if ($trimmed.Length -ge 2 -and $trimmed.StartsWith('"') -and $trimmed.EndsWith('"')) {
            $trimmed = $trimmed.Substring(1, $trimmed.Length - 2).Trim()
        }

        if ([string]::IsNullOrWhiteSpace($trimmed) -or
            $trimmed.IndexOf([char]0) -ge 0 -or
            $trimmed -match '[\x00-\x1F\x7F]' -or
            $trimmed -match '[&|<>^;]' -or
            $trimmed -match '(^|[\\/])\.\.([\\/]|$)') {
            Write-FleetResult -Id $scriptId -Status 'fail' -Summary 'Rejected invalid RunnerPath.' -Data @{
                runnerPath = ''
                exitCode   = $null
                logTail    = @()
            } -Messages @('RunnerPath must be a valid .ps1 file path without path traversal (..), control characters, or shell metacharacters.')
            exit 0
        }

        $ext = ''
        try { $ext = [System.IO.Path]::GetExtension($trimmed).ToLowerInvariant() } catch { $ext = '' }
        if ($ext -ne '.ps1') {
            Write-FleetResult -Id $scriptId -Status 'fail' -Summary 'RunnerPath must point to a .ps1 script.' -Data @{
                runnerPath = $trimmed
                exitCode   = $null
                logTail    = @()
            } -Messages @('Only .ps1 runner scripts are allowed.')
            exit 0
        }

        try {
            $candidate = [System.IO.Path]::GetFullPath($trimmed)
        } catch {
            Write-FleetResult -Id $scriptId -Status 'fail' -Summary 'RunnerPath is malformed.' -Data @{
                runnerPath = $trimmed
                exitCode   = $null
                logTail    = @()
            } -Messages @($_.Exception.Message)
            exit 0
        }

        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            Write-FleetResult -Id $scriptId -Status 'unsupported' -Summary 'Specified Lab Cleanup runner script was not found.' -Data @{
                runnerPath = $candidate
                exitCode   = $null
                logTail    = @()
            } -Messages @("Missing runner: $candidate. Install Lab Cleanup on the endpoint or pass a valid -RunnerPath.")
            exit 0
        }
        $resolvedRunner = $candidate
    } else {
        $candidates = New-Object System.Collections.Generic.List[string]
        $candidates.Add('C:\ProgramData\ITToolkit\LabCleanup\labcleanup_startup_runner.ps1')
        if (-not [string]::IsNullOrWhiteSpace($PSScriptRoot)) {
            try {
                $relative = Join-Path $PSScriptRoot '..\labcleanup\labcleanup_startup_runner.ps1'
                $candidates.Add([System.IO.Path]::GetFullPath($relative))
            } catch {}
        }

        foreach ($c in $candidates) {
            if (Test-Path -LiteralPath $c -PathType Leaf) {
                $resolvedRunner = $c
                break
            }
        }

        if ([string]::IsNullOrWhiteSpace($resolvedRunner)) {
            Write-FleetResult -Id $scriptId -Status 'unsupported' -Summary 'Lab Cleanup startup runner is not installed on this endpoint.' -Data @{
                runnerPath = ''
                exitCode   = $null
                logTail    = @()
            } -Messages @(
                'Expected C:\ProgramData\ITToolkit\LabCleanup\labcleanup_startup_runner.ps1 or toolkit relative ..\labcleanup\labcleanup_startup_runner.ps1.',
                'Deploy the Lab Cleanup runner first or supply an explicit -RunnerPath.'
            )
            exit 0
        }
    }

    $psExe = ''
    if ($env:SystemRoot) {
        $sysPs = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        if (Test-Path -LiteralPath $sysPs -PathType Leaf) {
            $psExe = $sysPs
        }
    }
    if ([string]::IsNullOrWhiteSpace($psExe)) {
        $cmd = Get-Command -Name 'powershell.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $cmd -and -not [string]::IsNullOrWhiteSpace($cmd.Source)) {
            $psExe = [string]$cmd.Source
        }
    }
    if ([string]::IsNullOrWhiteSpace($psExe)) {
        Write-FleetResult -Id $scriptId -Status 'unsupported' -Summary 'Windows PowerShell executable (powershell.exe) was not found.' -Data @{
            runnerPath = $resolvedRunner
            exitCode   = $null
            logTail    = @()
        } -Messages @('Unable to locate powershell.exe.')
        exit 0
    }

    $prevEap = $ErrorActionPreference
    $exitCode = 0
    try {
        $ErrorActionPreference = 'Continue'
        & $psExe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $resolvedRunner 2>&1 | Out-Null
        $exitCode = [int]$LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }

    $logCandidates = @(
        (Join-Path (Split-Path -Parent $resolvedRunner) 'startup.log'),
        'C:\ProgramData\LabCleanup\startup.log',
        'C:\ProgramData\ITToolkit\LabCleanup\startup.log'
    )
    $selectedLog = ''
    $newestWrite = [DateTime]::MinValue
    foreach ($lp in $logCandidates) {
        try {
            if (Test-Path -LiteralPath $lp -PathType Leaf) {
                $item = Get-Item -LiteralPath $lp -ErrorAction Stop
                if ($item.LastWriteTimeUtc -ge $newestWrite) {
                    $newestWrite = $item.LastWriteTimeUtc
                    $selectedLog = $item.FullName
                }
            }
        } catch {}
    }

    $logTail = @()
    if (-not [string]::IsNullOrWhiteSpace($selectedLog)) {
        try {
            $logTail = @(Get-Content -LiteralPath $selectedLog -Tail 10 -Encoding UTF8 -ErrorAction SilentlyContinue | ForEach-Object { [string]$_ })
        } catch {
            $logTail = @()
        }
    }

    $status = if ($exitCode -eq 0) { 'ok' } else { 'fail' }
    $summary = if ($exitCode -eq 0) {
        'Lab Cleanup runner completed (exit code 0).'
    } else {
        "Lab Cleanup runner exited with code $exitCode."
    }

    Write-FleetResult -Id $scriptId -Status $status -Summary $summary -Data @{
        runnerPath = $resolvedRunner
        exitCode   = $exitCode
        logPath    = $selectedLog
        logTail    = @($logTail)
    } -Messages @()
    exit 0
} catch {
    Write-FleetResult -Id $scriptId -Status 'error' -Summary "Failed to run Lab Cleanup: $($_.Exception.Message)" -Data @{
        runnerPath = ''
        exitCode   = $null
        logTail    = @()
    } -Messages @($_.Exception.Message)
    exit 0
}
