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

$scriptId = 'fleet_quick_status'
$messages = New-Object System.Collections.Generic.List[string]
$hasMetricError = $false

# 1. Computer name
$computerName = 'Unknown'
try {
    if (-not [string]::IsNullOrWhiteSpace($env:COMPUTERNAME)) {
        $computerName = $env:COMPUTERNAME.Trim()
    } else {
        $computerName = [System.Net.Dns]::GetHostName()
    }
} catch {
    $hasMetricError = $true
    $messages.Add("ComputerName unavailable: $($_.Exception.Message)")
}

# 2. Uptime & RAM
$uptimeHours = 'Unknown'
$ramUsedPct = 'Unknown'
try {
    $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
    if ($null -ne $os) {
        if ($null -ne $os.LastBootUpTime) {
            $uptimeHours = [Math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 2)
        } else {
            $hasMetricError = $true
        }
        $totalKb = [double]$os.TotalVisibleMemorySize
        $freeKb = [double]$os.FreePhysicalMemory
        if ($totalKb -gt 0) {
            $ramUsedPct = [Math]::Round((($totalKb - $freeKb) / $totalKb) * 100.0, 1)
        } else {
            $hasMetricError = $true
        }
    }
} catch {
    $hasMetricError = $true
    $messages.Add("OS metrics unavailable: $($_.Exception.Message)")
}

# 3. Disk C:
$diskTotalGb = 'Unknown'
$diskFreeGb = 'Unknown'
$diskFreePct = 'Unknown'
try {
    $disk = Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DeviceID='C:'" -ErrorAction Stop
    if ($null -ne $disk -and $null -ne $disk.Size -and [double]$disk.Size -gt 0) {
        $sizeBytes = [double]$disk.Size
        $freeBytes = [double]$disk.FreeSpace
        $diskTotalGb = [Math]::Round($sizeBytes / 1GB, 2)
        $diskFreeGb = [Math]::Round($freeBytes / 1GB, 2)
        $diskFreePct = [Math]::Round(($freeBytes / $sizeBytes) * 100.0, 1)
    } else {
        $hasMetricError = $true
        $messages.Add('Disk C: size unavailable.')
    }
} catch {
    try {
        $psDrive = Get-PSDrive -Name 'C' -ErrorAction Stop
        $totalBytes = [double]($psDrive.Used + $psDrive.Free)
        if ($totalBytes -gt 0) {
            $diskTotalGb = [Math]::Round($totalBytes / 1GB, 2)
            $diskFreeGb = [Math]::Round([double]$psDrive.Free / 1GB, 2)
            $diskFreePct = [Math]::Round(([double]$psDrive.Free / $totalBytes) * 100.0, 1)
        } else {
            $hasMetricError = $true
        }
    } catch {
        $hasMetricError = $true
        $messages.Add("Disk C: unavailable: $($_.Exception.Message)")
    }
}

# 4. Logged-in users
$loggedInUsers = @()
$userList = New-Object System.Collections.Generic.List[string]
$seenUsers = @{}
$quserSucceeded = $false
try {
    $quserCmd = Get-Command -Name 'quser.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $quserCmd) {
        $prevEap = $ErrorActionPreference
        $lines = @()
        $exitCode = 0
        try {
            $ErrorActionPreference = 'Continue'
            $lines = @(& $quserCmd.Source 2>&1 | ForEach-Object { [string]$_ })
            $exitCode = [int]$LASTEXITCODE
        } finally {
            $ErrorActionPreference = $prevEap
        }

        $joined = ($lines -join ' ').Trim()
        if ($exitCode -eq 0 -or $joined -match '(?i)no user exists') {
            $quserSucceeded = $true
            foreach ($line in $lines) {
                if ([string]::IsNullOrWhiteSpace($line)) { continue }
                if ($line -match '^\s*USERNAME\s+SESSIONNAME') { continue }
                if ($line -match '^\s*>?\s*(?<user>\S+)\s+(?:(?<session>console|rdp-tcp#\d+|\S+)\s+)?(?<id>\d{1,6})\s+(?<state>Active|Disc|Disconnected)\b') {
                    $u = [string]$Matches['user']
                    $uKey = $u.ToLowerInvariant()
                    if (-not [string]::IsNullOrWhiteSpace($u) -and -not $seenUsers.ContainsKey($uKey)) {
                        $seenUsers[$uKey] = $true
                        $userList.Add($u)
                    }
                }
            }
        }
    }
} catch {}

if (-not $quserSucceeded) {
    try {
        $cs = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop
        if ($null -ne $cs -and -not [string]::IsNullOrWhiteSpace([string]$cs.UserName)) {
            $u = ([string]$cs.UserName).Trim()
            $userList.Add($u)
        }
    } catch {
        $hasMetricError = $true
        $messages.Add("Logged-in users unavailable: $($_.Exception.Message)")
        $userList.Add('Unknown')
    }
}

$loggedInUsers = @($userList.ToArray())

$data = @{
    computerName  = $computerName
    uptimeHours   = $uptimeHours
    loggedInUsers = $loggedInUsers
    diskC         = @{
        totalGb = $diskTotalGb
        freeGb  = $diskFreeGb
        freePct = $diskFreePct
    }
    ramUsedPct    = $ramUsedPct
}

$status = if ($hasMetricError) { 'warn' } else { 'ok' }
$usersSummary = if ($loggedInUsers.Count -gt 0) { $loggedInUsers -join ', ' } else { 'none' }
$summary = "$computerName | Uptime: ${uptimeHours}h | C: ${diskFreeGb}/${diskTotalGb} GB free (${diskFreePct}%) | RAM: ${ramUsedPct}% used | Users: $usersSummary"

Write-FleetResult -Id $scriptId -Status $status -Summary $summary -Data $data -Messages @($messages.ToArray())
exit 0
