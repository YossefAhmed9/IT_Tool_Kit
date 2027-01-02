param(
    [string]$ProcessName = ''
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

$scriptId = 'fleet_close_app'
$criticalBlocklist = @(
    'system',
    'idle',
    'smss',
    'csrss',
    'wininit',
    'services',
    'lsass',
    'winlogon',
    'svchost',
    'dwm',
    'explorer',
    'fontdrvhost',
    'registry',
    'memory compression',
    'memorycompression'
)

try {
    if ([string]::IsNullOrWhiteSpace($ProcessName)) {
        Write-FleetResult -Id $scriptId -Status 'fail' -Summary 'Process name is required.' -Data @{
            processName    = ''
            blocked        = $false
            closedCount    = 0
            remainingCount = 0
        } -Messages @('Provide -ProcessName matching ^[A-Za-z0-9._-]{1,64}$.')
        exit 0
    }

    $trimmed = $ProcessName.Trim()
    $normalized = ($trimmed -replace '(?i)\.exe$', '').Trim()
    $normalizedLower = $normalized.ToLowerInvariant()

    if ($criticalBlocklist -contains $normalizedLower) {
        Write-FleetResult -Id $scriptId -Status 'fail' -Summary "Blocked critical Windows process '$normalized'." -Data @{
            processName    = $normalized
            blocked        = $true
            closedCount    = 0
            remainingCount = 0
        } -Messages @("Process '$normalized' is on the hard critical-process blocklist and cannot be closed remotely.")
        exit 0
    }

    if ($trimmed -notmatch '^[A-Za-z0-9._-]{1,64}$' -or [string]::IsNullOrWhiteSpace($normalized)) {
        Write-FleetResult -Id $scriptId -Status 'fail' -Summary 'Rejected invalid process name.' -Data @{
            processName    = ''
            blocked        = $false
            closedCount    = 0
            remainingCount = 0
        } -Messages @('ProcessName must match ^[A-Za-z0-9._-]{1,64}$ (optional trailing .exe).')
        exit 0
    }

    $procs = @(Get-Process -Name $normalized -ErrorAction SilentlyContinue)
    if ($procs.Count -eq 0) {
        Write-FleetResult -Id $scriptId -Status 'ok' -Summary "No running instances of '$normalized' found." -Data @{
            processName    = $normalized
            blocked        = $false
            closedCount    = 0
            remainingCount = 0
        } -Messages @()
        exit 0
    }

    $messages = New-Object System.Collections.Generic.List[string]
    $targetIds = @($procs | ForEach-Object { [int]$_.Id } | Select-Object -Unique)
    $hadWindow = $false

    foreach ($p in $procs) {
        try {
            if ($p.MainWindowHandle -ne [IntPtr]::Zero) {
                $hadWindow = $true
                [void]$p.CloseMainWindow()
            }
        } catch {
            $messages.Add("Graceful close failed for PID $($p.Id): $($_.Exception.Message)")
        }
    }

    if ($hadWindow) {
        $deadline = (Get-Date).AddSeconds(3)
        while ((Get-Date) -lt $deadline) {
            $aliveNow = @()
            foreach ($procId in $targetIds) {
                $check = Get-Process -Id $procId -ErrorAction SilentlyContinue
                if ($null -ne $check) { $aliveNow += $procId }
            }
            if ($aliveNow.Count -eq 0) { break }
            Start-Sleep -Milliseconds 300
        }
    }

    foreach ($procId in $targetIds) {
        $still = Get-Process -Id $procId -ErrorAction SilentlyContinue
        if ($null -ne $still) {
            try {
                Stop-Process -Id $procId -Force -ErrorAction Stop
            } catch {
                $messages.Add("Force stop failed for PID ${procId}: $($_.Exception.Message)")
            }
        }
    }

    Start-Sleep -Milliseconds 300

    $remainingCount = 0
    foreach ($procId in $targetIds) {
        $checkAfter = Get-Process -Id $procId -ErrorAction SilentlyContinue
        if ($null -ne $checkAfter) { $remainingCount++ }
    }

    $closedCount = $targetIds.Count - $remainingCount
    if ($closedCount -lt 0) { $closedCount = 0 }

    $status = 'ok'
    $summary = "Closed $closedCount instance(s) of '$normalized'."
    if ($remainingCount -gt 0 -and $closedCount -gt 0) {
        $status = 'warn'
        $summary = "Closed $closedCount instance(s) of '$normalized'; $remainingCount remained running."
    } elseif ($remainingCount -gt 0 -and $closedCount -eq 0) {
        $status = 'fail'
        $summary = "Could not close '$normalized'; $remainingCount instance(s) remained running."
    }

    Write-FleetResult -Id $scriptId -Status $status -Summary $summary -Data @{
        processName    = $normalized
        blocked        = $false
        closedCount    = $closedCount
        remainingCount = $remainingCount
    } -Messages @($messages.ToArray())
    exit 0
} catch {
    Write-FleetResult -Id $scriptId -Status 'error' -Summary "Failed to close process: $($_.Exception.Message)" -Data @{
        processName    = ''
        blocked        = $false
        closedCount    = 0
        remainingCount = 0
    } -Messages @($_.Exception.Message)
    exit 0
}
