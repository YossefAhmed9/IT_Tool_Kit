param(
    [string]$Operation = 'Inventory',
    [string]$Mode = 'Preview',
    [string]$PrinterName = '',
    [string]$HostName = '',
    [string]$DriverName = '',
    [int]$PortNumber = 9100,
    [int]$JobId = 0,
    [string]$ConfirmQueueClear = 'false'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$validOps = @('Inventory', 'ListJobs', 'ClearJob', 'ClearQueue', 'TestConnectivity', 'AddNetworkPrinter', 'RemovePrinter', 'SetDefault', 'TestPage')

function Test-PrinterTcp {
    param([string]$Target, [int]$Port, [int]$TimeoutMs = 1500)
    $c = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $c.BeginConnect($Target, $Port, $null, $null)
        if (-not $iar.AsyncWaitHandle.WaitOne($TimeoutMs)) { return $false }
        $c.EndConnect($iar)
        return $c.Connected
    } catch { return $false } finally { $c.Close() }
}

try {
    if ($validOps -notcontains $Operation) {
        Write-Result -Id 'hw_printers' -Status 'error' -Summary "Invalid operation: $Operation" -Data @{ badArgs = $true } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'Inventory') {
        $spooler = Get-Service -Name Spooler -ErrorAction SilentlyContinue
        $spoolerState = if ($spooler) { [string]$spooler.Status } else { 'Unknown' }
        $printers = @(Get-Printer -ErrorAction SilentlyContinue)
        $rows = @()
        foreach ($p in $printers) {
            $jobCount = 0
            try { $jobCount = @(Get-PrintJob -PrinterName $p.Name -ErrorAction SilentlyContinue).Count } catch {}
            $rows += [ordered]@{
                name        = [string]$p.Name
                driverName  = [string]$p.DriverName
                portName    = [string]$p.PortName
                status      = [string]$p.PrinterStatus
                jobCount    = $jobCount
                isShared    = [bool]$p.Shared
                isDefault   = [bool]$p.Default
            }
        }
        Write-Result -Id 'hw_printers' -Status 'ok' -Summary "$($rows.Count) printer(s) inventoried (Spooler: $spoolerState)" `
            -Data @{ spoolerState = $spoolerState; totalCount = $rows.Count; rows = @($rows) } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'TestConnectivity') {
        $target = $HostName.Trim()
        if (-not (Test-SafeHostName -Name $target)) {
            Write-Result -Id 'hw_printers' -Status 'error' -Summary "Invalid printer host: $HostName" -Data @{ badArgs = $true } -Messages @() -Risk 'safe' -NeedsAdmin $false
            exit 0
        }
        $spooler = Get-Service -Name Spooler -ErrorAction SilentlyContinue
        $spoolerState = if ($spooler) { [string]$spooler.Status } else { 'Unknown' }
        $pingOk = [bool](Test-Connection -ComputerName $target -Count 2 -Quiet -ErrorAction SilentlyContinue)
        $openPorts = @()
        foreach ($pp in @(9100, 631, 515)) {
            if (Test-PrinterTcp -Target $target -Port $pp) { $openPorts += $pp }
        }
        $driverPresent = $false
        if ($DriverName) {
            $driverPresent = (@(Get-PrinterDriver -Name $DriverName -ErrorAction SilentlyContinue).Count -gt 0)
        }
        $st = if ($openPorts.Count -gt 0 -and $spoolerState -eq 'Running') { 'ok' } elseif ($pingOk) { 'warn' } else { 'fail' }
        Write-Result -Id 'hw_printers' -Status $st -Summary "${target}: Ping=$pingOk, Ports=$($openPorts -join ','), Spooler=$spoolerState" `
            -Data @{
                host          = $target
                pingOk        = $pingOk
                openPorts     = @($openPorts)
                spoolerState  = $spoolerState
                driverChecked = [bool]$DriverName
                driverPresent = $driverPresent
            } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if (-not $PrinterName) {
        Write-Result -Id 'hw_printers' -Status 'error' -Summary 'PrinterName is required' -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'ListJobs') {
        $jobs = @(Get-PrintJob -PrinterName $PrinterName -ErrorAction SilentlyContinue)
        $rows = @($jobs | ForEach-Object {
            [ordered]@{
                id        = [int]$_.Id
                document  = [string]$_.DocumentName
                user      = [string]$_.UserName
                status    = [string]$_.JobStatus
                pages     = [int]$_.TotalPages
                submitted = if ($_.SubmittedTime) { $_.SubmittedTime.ToString('o') } else { 'Unknown' }
            }
        })
        Write-Result -Id 'hw_printers' -Status 'ok' -Summary "$($rows.Count) job(s) in queue for $PrinterName" `
            -Data @{ printer = $PrinterName; rows = @($rows) } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'ClearQueue') {
        $confirmed = @('true', '1', 'yes') -contains $ConfirmQueueClear.Trim().ToLowerInvariant()
        if ($Mode -eq 'Apply' -and -not $confirmed) {
            Write-Result -Id 'hw_printers' -Status 'error' -Summary 'Clearing entire queue requires explicit confirmation' -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        $jobs = @(Get-PrintJob -PrinterName $PrinterName -ErrorAction SilentlyContinue)
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'hw_printers' -Status 'ok' -Summary "Preview: would cancel $($jobs.Count) job(s) on $PrinterName" `
                -Data @{ printer = $PrinterName; jobCount = $jobs.Count } -Changed @((Write-Change -Type 'print_queue' -Target $PrinterName -Before "$($jobs.Count) jobs" -After '0 jobs')) -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        foreach ($j in $jobs) {
            Remove-PrintJob -PrinterName $PrinterName -ID $j.Id -ErrorAction SilentlyContinue
        }
        $remaining = @(Get-PrintJob -PrinterName $PrinterName -ErrorAction SilentlyContinue).Count
        Write-Result -Id 'hw_printers' -Status $(if ($remaining -eq 0) { 'ok' } else { 'warn' }) -Summary "Cleared queue on $PrinterName ($remaining remaining)" `
            -Data @{ printer = $PrinterName; cleared = ($jobs.Count - $remaining); remaining = $remaining } -Messages @() -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'ClearJob') {
        if ($JobId -le 0) {
            Write-Result -Id 'hw_printers' -Status 'error' -Summary 'Valid JobId is required' -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'hw_printers' -Status 'ok' -Summary "Preview: would remove job $JobId from $PrinterName" -Data @{ printer = $PrinterName; jobId = $JobId } -Messages @() -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        Remove-PrintJob -PrinterName $PrinterName -ID $JobId -ErrorAction Stop
        Write-Result -Id 'hw_printers' -Status 'ok' -Summary "Removed print job $JobId from $PrinterName" -Data @{ printer = $PrinterName; jobId = $JobId } -Messages @() -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'SetDefault') {
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'hw_printers' -Status 'ok' -Summary "Preview: would set '$PrinterName' as default printer" -Data @{} -Messages @() -Risk 'safe' -NeedsAdmin $false
            exit 0
        }
        $pObj = Get-CimInstance -ClassName Win32_Printer -Filter "Name='$($PrinterName.Replace("'", "''"))'" -ErrorAction Stop
        Invoke-CimMethod -InputObject $pObj -MethodName SetDefaultPrinter | Out-Null
        Write-Result -Id 'hw_printers' -Status 'ok' -Summary "Set '$PrinterName' as default printer" -Data @{ printer = $PrinterName } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'TestPage') {
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'hw_printers' -Status 'ok' -Summary "Preview: would send test page to '$PrinterName'" -Data @{} -Messages @() -Risk 'safe' -NeedsAdmin $false
            exit 0
        }
        $pObj = Get-CimInstance -ClassName Win32_Printer -Filter "Name='$($PrinterName.Replace("'", "''"))'" -ErrorAction Stop
        $r = Invoke-CimMethod -InputObject $pObj -MethodName PrintTestPage
        Write-Result -Id 'hw_printers' -Status 'ok' -Summary "Sent test page to '$PrinterName' (return=$($r.ReturnValue))" -Data @{ printer = $PrinterName; returnValue = $r.ReturnValue } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'AddNetworkPrinter') {
        if (-not (Test-SafeHostName -Name $HostName) -or -not $DriverName) {
            Write-Result -Id 'hw_printers' -Status 'error' -Summary 'Valid HostName and DriverName are required' -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $portName = "IP_${HostName}_${PortNumber}"
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'hw_printers' -Status 'ok' -Summary "Preview: would add printer '$PrinterName' at ${HostName}:$PortNumber ($DriverName)" -Data @{} -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'hw_printers' -Status 'needs_admin' -Summary 'Administrator privileges required to add printer' -Data @{} -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (-not (Get-PrinterPort -Name $portName -ErrorAction SilentlyContinue)) {
            Add-PrinterPort -Name $portName -PrinterHostAddress $HostName -PortNumber $PortNumber -ErrorAction Stop
        }
        Add-Printer -Name $PrinterName -DriverName $DriverName -PortName $portName -ErrorAction Stop
        Write-Result -Id 'hw_printers' -Status 'ok' -Summary "Added network printer '$PrinterName'" -Data @{ printer = $PrinterName; portName = $portName } -Messages @() -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'RemovePrinter') {
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'hw_printers' -Status 'ok' -Summary "Preview: would remove printer '$PrinterName'" -Data @{} -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'hw_printers' -Status 'needs_admin' -Summary 'Administrator privileges required to remove printer' -Data @{} -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        Remove-Printer -Name $PrinterName -ErrorAction Stop
        Write-Result -Id 'hw_printers' -Status 'ok' -Summary "Removed printer '$PrinterName'" -Data @{ printer = $PrinterName } -Messages @() -Risk 'caution' -NeedsAdmin $true
    }
} catch {
    Write-Result -Id 'hw_printers' -Status 'error' -Summary 'Printer manager operation failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'caution' -NeedsAdmin $false
}
exit 0
