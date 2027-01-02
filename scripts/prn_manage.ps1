param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Apply',
    [ValidateSet('List', 'TestConnectivity', 'ListJobs', 'ClearJob', 'ClearQueue', 'RestartSpooler', 'AddNetworkPrinter', 'RemovePrinter', 'InstallDriver', 'SetDefault', 'PrintTestPage')]
    [string]$Operation = 'List',
    [string]$PrinterName = '',
    [string]$HostAddress = '',
    [int]$PortNumber = 9100,
    [string]$DriverName = '',
    [int]$JobId = 0,
    [switch]$ConfirmClearQueue,
    [switch]$ConfirmSpoolerRestart
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

function Test-SafePrinterText {
    param(
        [AllowEmptyString()]
        [string]$Value,
        [int]$MaxLength = 220
    )
    if ([string]::IsNullOrWhiteSpace($Value)) { return $false }
    if ($Value.Length -gt $MaxLength) { return $false }
    if ($Value -match '[\x00-\x1F\x7F]') { return $false }
    return $true
}

function Test-ValidPortNumber {
    param([int]$Port)
    return ($Port -ge 1 -and $Port -le 65535)
}

function Get-SpoolerState {
    try {
        $svc = Get-Service -Name 'Spooler' -ErrorAction SilentlyContinue
        if ($null -eq $svc) {
            return @{ exists = $false; status = 'Missing'; running = $false; startType = 'Unknown' }
        }
        $st = [string]$svc.Status
        return @{
            exists    = $true
            status    = $st
            running   = ($st -eq 'Running')
            startType = [string]$svc.StartType
        }
    } catch {
        return @{ exists = $false; status = 'Unknown'; running = $false; startType = 'Unknown' }
    }
}

function Test-TcpPortFast {
    param(
        [string]$TargetHost,
        [int]$Port,
        [int]$TimeoutMs = 1500
    )
    $client = $null
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $ar = $client.BeginConnect($TargetHost, $Port, $null, $null)
        if ($ar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
            $client.EndConnect($ar)
            return [bool]$client.Connected
        }
        return $false
    } catch {
        return $false
    } finally {
        if ($null -ne $client) {
            try { $client.Close() } catch {}
            try { $client.Dispose() } catch {}
        }
    }
}

function Get-NormalizedPrinters {
    $spooler = Get-SpoolerState
    $portHostMap = @{}
    $wmiMap = @{}
    $wmiList = @()
    $getPrinters = @()

    try {
        $wmiList = @(Get-CimInstance -ClassName Win32_Printer -ErrorAction SilentlyContinue)
        foreach ($wp in $wmiList) {
            if (-not [string]::IsNullOrWhiteSpace([string]$wp.Name)) {
                $wmiMap[([string]$wp.Name).ToLowerInvariant()] = $wp
            }
        }
    } catch {}

    if ($spooler.running -and (Get-Command -Name 'Get-PrinterPort' -ErrorAction SilentlyContinue)) {
        try {
            foreach ($pt in @(Get-PrinterPort -ErrorAction SilentlyContinue)) {
                $pName = [string]$pt.Name
                $hAddr = ''
                if ($pt.PSObject.Properties['PrinterHostAddress']) {
                    $hAddr = [string]$pt.PrinterHostAddress
                }
                if (-not [string]::IsNullOrWhiteSpace($pName)) {
                    $portHostMap[$pName.ToLowerInvariant()] = $hAddr
                }
            }
        } catch {}
    }

    if ($spooler.running -and (Get-Command -Name 'Get-Printer' -ErrorAction SilentlyContinue)) {
        try {
            $getPrinters = @(Get-Printer -ErrorAction SilentlyContinue)
        } catch {}
    }

    $results = @()
    $seen = @{}

    foreach ($gp in $getPrinters) {
        $name = [string]$gp.Name
        if ([string]::IsNullOrWhiteSpace($name)) { continue }
        $key = $name.ToLowerInvariant()
        $seen[$key] = $true

        $wp = if ($wmiMap.ContainsKey($key)) { $wmiMap[$key] } else { $null }
        $portName = [string]$gp.PortName
        $portKey = if (-not [string]::IsNullOrWhiteSpace($portName)) { $portName.ToLowerInvariant() } else { '' }
        $hostAddr = if ($portKey -and $portHostMap.ContainsKey($portKey)) { [string]$portHostMap[$portKey] } else { '' }
        if ([string]::IsNullOrWhiteSpace($hostAddr) -and $portName -match '^IP_([A-Za-z0-9.\-:]+?)(?:_\d+)?$') {
            $hostAddr = $Matches[1]
        }

        $isDefault = if ($null -ne $wp) { [bool]$wp.Default } else { $false }
        $printerState = if ($null -ne $wp -and $null -ne $wp.PrinterState) { [int]$wp.PrinterState } else { 0 }
        $isNetwork = if ($null -ne $wp) { [bool]$wp.Network } else { -not [string]::IsNullOrWhiteSpace($hostAddr) -or $name.StartsWith('\\') }
        $jobCount = 0
        if ($null -ne $gp.JobCount) {
            try { $jobCount = [int]$gp.JobCount } catch {}
        }

        $results += [ordered]@{
            name         = $name
            driverName   = [string]$gp.DriverName
            portName     = $portName
            hostAddress  = $hostAddr
            status       = [string]$gp.PrinterStatus
            printerState = $printerState
            jobCount     = $jobCount
            isDefault    = $isDefault
            shared       = [bool]$gp.Shared
            isNetwork    = $isNetwork
        }
    }

    foreach ($wp in $wmiList) {
        $name = [string]$wp.Name
        if ([string]::IsNullOrWhiteSpace($name)) { continue }
        $key = $name.ToLowerInvariant()
        if ($seen.ContainsKey($key)) { continue }
        $seen[$key] = $true

        $portName = [string]$wp.PortName
        $hostAddr = ''
        if ($portName -match '^IP_([A-Za-z0-9.\-:]+?)(?:_\d+)?$') {
            $hostAddr = $Matches[1]
        }
        $statusText = switch ([string]$wp.PrinterStatus) {
            '1' { 'Other' }
            '2' { 'Unknown' }
            '3' { 'Normal' }
            '4' { 'Printing' }
            '5' { 'Warmup' }
            '6' { 'StoppedPrinting' }
            '7' { 'Offline' }
            default { [string]$wp.Status }
        }
        $results += [ordered]@{
            name         = $name
            driverName   = [string]$wp.DriverName
            portName     = $portName
            hostAddress  = $hostAddr
            status       = $statusText
            printerState = if ($null -ne $wp.PrinterState) { [int]$wp.PrinterState } else { 0 }
            jobCount     = 0
            isDefault    = [bool]$wp.Default
            shared       = [bool]$wp.Shared
            isNetwork    = [bool]$wp.Network
        }
    }

    return @{
        spooler  = $spooler
        printers = @($results | Sort-Object -Property @{ Expression = { if ($_.isDefault) { 0 } else { 1 } } }, @{ Expression = { $_.name } })
    }
}

function Get-AllQueuedJobCount {
    $total = 0
    $perPrinter = @()
    $spooler = Get-SpoolerState
    if (-not $spooler.running -or -not (Get-Command -Name 'Get-Printer' -ErrorAction SilentlyContinue)) {
        return @{ total = 0; printers = @() }
    }
    try {
        foreach ($p in @(Get-Printer -ErrorAction SilentlyContinue)) {
            $cnt = 0
            try {
                $jobs = @(Get-PrintJob -PrinterName ([string]$p.Name) -ErrorAction SilentlyContinue)
                $cnt = $jobs.Count
            } catch {
                if ($null -ne $p.JobCount) {
                    try { $cnt = [int]$p.JobCount } catch {}
                }
            }
            if ($cnt -gt 0) {
                $total += $cnt
                $perPrinter += [ordered]@{ name = [string]$p.Name; jobCount = $cnt }
            }
        }
    } catch {}
    return @{ total = $total; printers = @($perPrinter) }
}

if ($Mode -eq 'Undo') {
    Write-Result -Id 'prn_manage' -Status 'unsupported' `
        -Summary 'Printer management operations do not support automated Undo' `
        -Data @{ operation = $Operation } -Messages @() -Changed @() -Undo $null -Risk 'caution' -NeedsAdmin $false
    exit 0
}

try {
    if ($Operation -eq 'List') {
        $info = Get-NormalizedPrinters
        $spooler = $info.spooler
        $printers = @($info.printers)
        $warnings = @()
        if (-not $spooler.running) {
            $warnings += "Print Spooler service is $($spooler.status); printer list may be incomplete."
        }
        $st = if ($spooler.running) { 'ok' } else { 'warn' }
        $sum = if ($spooler.running) {
            "$($printers.Count) printer(s) found (Spooler: $($spooler.status))"
        } else {
            "Print Spooler is $($spooler.status) ($($printers.Count) cached printer(s))"
        }
        Write-Result -Id 'prn_manage' -Status $st -Summary $sum `
            -Data @{
                operation      = 'List'
                printers       = @($printers)
                printerCount   = $printers.Count
                spoolerRunning = [bool]$spooler.running
                spoolerStatus  = [string]$spooler.status
            } `
            -Messages @() -Warnings @($warnings) -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'TestConnectivity') {
        if (-not (Test-ValidPortNumber -Port $PortNumber)) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary "Invalid port number: $PortNumber (must be 1..65535)" `
                -Data @{ operation = 'TestConnectivity'; badArgs = $true } `
                -Messages @('PortNumber must be between 1 and 65535.') -Risk 'safe' -NeedsAdmin $false
            exit 0
        }

        $targetHost = $HostAddress.Trim()
        $safePrinterName = $PrinterName.Trim()
        if (-not [string]::IsNullOrWhiteSpace($safePrinterName) -and -not (Test-SafePrinterText -Value $safePrinterName)) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary 'Invalid PrinterName' `
                -Data @{ operation = 'TestConnectivity'; badArgs = $true } `
                -Messages @('PrinterName contains invalid characters or exceeds maximum length.') -Risk 'safe' -NeedsAdmin $false
            exit 0
        }

        $spooler = Get-SpoolerState
        if ([string]::IsNullOrWhiteSpace($targetHost) -and $safePrinterName -and $spooler.running) {
            try {
                $prn = Get-Printer -Name $safePrinterName -ErrorAction SilentlyContinue
                if ($prn -and $prn.PortName) {
                    $pt = Get-PrinterPort -Name ([string]$prn.PortName) -ErrorAction SilentlyContinue
                    if ($pt -and $pt.PSObject.Properties['PrinterHostAddress'] -and $pt.PrinterHostAddress) {
                        $targetHost = ([string]$pt.PrinterHostAddress).Trim()
                    }
                }
            } catch {}
        }

        $checks = @()

        # Check 1: Network Reachability (ping + TCP ports)
        if (-not [string]::IsNullOrWhiteSpace($targetHost)) {
            if (-not (Test-SafeHostName -Name $targetHost)) {
                Write-Result -Id 'prn_manage' -Status 'fail' -Summary "Invalid HostAddress: '$targetHost'" `
                    -Data @{ operation = 'TestConnectivity'; badArgs = $true; hostAddress = $targetHost } `
                    -Messages @('HostAddress failed hostname/IP safety validation.') -Risk 'safe' -NeedsAdmin $false
                exit 0
            }

            $pingOk = $false
            try {
                $pingOk = [bool](Test-Connection -ComputerName $targetHost -Count 1 -Quiet -ErrorAction SilentlyContinue)
            } catch {
                $pingOk = $false
            }

            $probePorts = @($PortNumber)
            foreach ($stdPort in @(9100, 631, 515)) {
                if ($probePorts -notcontains $stdPort) { $probePorts += $stdPort }
            }
            $portResults = @()
            $openPorts = @()
            foreach ($pp in $probePorts) {
                $open = Test-TcpPortFast -TargetHost $targetHost -Port $pp -TimeoutMs 1200
                $portResults += [ordered]@{ port = [int]$pp; open = [bool]$open }
                if ($open) { $openPorts += $pp }
            }

            $netStatus = if ($openPorts.Count -gt 0) { 'ok' } elseif ($pingOk) { 'warn' } else { 'fail' }
            $netSum = if ($openPorts.Count -gt 0) {
                "$targetHost reachable (ping=$pingOk, open TCP: $($openPorts -join ', '))"
            } elseif ($pingOk) {
                "$targetHost responds to ping, but TCP ports ($($probePorts -join '/')) are closed/filtered"
            } else {
                "$targetHost unreachable (ping failed, no TCP printer ports open)"
            }
            $checks += [ordered]@{
                id      = 'network_reachability'
                name    = 'Network Reachability'
                status  = $netStatus
                summary = $netSum
                data    = [ordered]@{
                    hostAddress = $targetHost
                    pingOk      = $pingOk
                    openPorts   = @($openPorts)
                    ports       = @($portResults)
                }
            }
        } else {
            $checks += [ordered]@{
                id      = 'network_reachability'
                name    = 'Network Reachability'
                status  = 'warn'
                summary = 'No HostAddress provided or resolved from printer port'
                data    = [ordered]@{ hostAddress = ''; pingOk = $false; openPorts = @(); ports = @() }
            }
        }

        # Check 2: Print Spooler Service State
        $spoolStatus = if ($spooler.running) { 'ok' } else { 'fail' }
        $checks += [ordered]@{
            id      = 'spooler_service'
            name    = 'Print Spooler Service'
            status  = $spoolStatus
            summary = "Spooler service status: $($spooler.status) (startType: $($spooler.startType))"
            data    = [ordered]@{
                running   = [bool]$spooler.running
                status    = [string]$spooler.status
                startType = [string]$spooler.startType
            }
        }

        # Check 3: Printer Queue & Driver State
        if ($safePrinterName) {
            if (-not $spooler.running) {
                $checks += [ordered]@{
                    id      = 'queue_driver_state'
                    name    = 'Printer Queue & Driver State'
                    status  = 'fail'
                    summary = "Cannot inspect '$safePrinterName' queue while Print Spooler is $($spooler.status)"
                    data    = [ordered]@{ printerName = $safePrinterName; exists = $false }
                }
            } else {
                $prnObj = Get-Printer -Name $safePrinterName -ErrorAction SilentlyContinue
                if ($null -eq $prnObj) {
                    $checks += [ordered]@{
                        id      = 'queue_driver_state'
                        name    = 'Printer Queue & Driver State'
                        status  = 'fail'
                        summary = "Printer '$safePrinterName' not found on this computer"
                        data    = [ordered]@{ printerName = $safePrinterName; exists = $false }
                    }
                } else {
                    $drvObj = $null
                    try { $drvObj = Get-PrinterDriver -Name ([string]$prnObj.DriverName) -ErrorAction SilentlyContinue } catch {}
                    $jobCount = 0
                    try { $jobCount = @(Get-PrintJob -PrinterName $safePrinterName -ErrorAction SilentlyContinue).Count } catch {}
                    $pStatus = [string]$prnObj.PrinterStatus
                    $drvOk = ($null -ne $drvObj)
                    $qStatus = if (-not $drvOk -or $pStatus -match 'Error|Offline|PaperJam|PaperOut|NotAvailable') {
                        'warn'
                    } else {
                        'ok'
                    }
                    $checks += [ordered]@{
                        id      = 'queue_driver_state'
                        name    = 'Printer Queue & Driver State'
                        status  = $qStatus
                        summary = "'$safePrinterName': status=$pStatus, driverInstalled=$drvOk ($($prnObj.DriverName)), queuedJobs=$jobCount"
                        data    = [ordered]@{
                            printerName     = $safePrinterName
                            exists          = $true
                            printerStatus   = $pStatus
                            driverName      = [string]$prnObj.DriverName
                            driverInstalled = $drvOk
                            portName        = [string]$prnObj.PortName
                            jobCount        = $jobCount
                        }
                    }
                }
            }
        } else {
            $checks += [ordered]@{
                id      = 'queue_driver_state'
                name    = 'Printer Queue & Driver State'
                status  = if ($spooler.running) { 'ok' } else { 'warn' }
                summary = 'No PrinterName specified; queue & driver check skipped'
                data    = [ordered]@{ printerName = ''; skipped = $true }
            }
        }

        $hasFail = @($checks | Where-Object { $_.status -eq 'fail' }).Count -gt 0
        $hasWarn = @($checks | Where-Object { $_.status -eq 'warn' }).Count -gt 0
        $overall = if ($hasFail) { 'fail' } elseif ($hasWarn) { 'warn' } else { 'ok' }
        $passCount = @($checks | Where-Object { $_.status -eq 'ok' }).Count

        Write-Result -Id 'prn_manage' -Status $overall `
            -Summary "Printer connectivity checks: $passCount/$($checks.Count) OK" `
            -Data @{
                operation   = 'TestConnectivity'
                hostAddress = $targetHost
                portNumber  = $PortNumber
                printerName = $safePrinterName
                checks      = @($checks)
            } `
            -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'ListJobs') {
        $safePrinterName = $PrinterName.Trim()
        if (-not (Test-SafePrinterText -Value $safePrinterName)) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary 'Valid PrinterName is required for ListJobs' `
                -Data @{ operation = 'ListJobs'; badArgs = $true } -Messages @() -Risk 'safe' -NeedsAdmin $false
            exit 0
        }
        $spooler = Get-SpoolerState
        if (-not $spooler.running) {
            Write-Result -Id 'prn_manage' -Status 'warn' -Summary "Print Spooler is $($spooler.status); cannot list print jobs" `
                -Data @{ operation = 'ListJobs'; printerName = $safePrinterName; spoolerRunning = $false; jobs = @(); jobCount = 0 } `
                -Messages @() -Risk 'safe' -NeedsAdmin $false
            exit 0
        }
        $rawJobs = @(Get-PrintJob -PrinterName $safePrinterName -ErrorAction Stop)
        $jobs = @($rawJobs | ForEach-Object {
            $subStr = ''
            if ($null -ne $_.SubmittedTime) {
                try { $subStr = ([datetime]$_.SubmittedTime).ToString('o') } catch {}
            }
            [ordered]@{
                id            = [int]$_.Id
                documentName  = [string]$_.DocumentName
                userName      = [string]$_.UserName
                jobStatus     = [string]$_.JobStatus
                totalPages    = [int]$_.TotalPages
                pagesPrinted  = [int]$_.PagesPrinted
                size          = [int64]$_.Size
                submittedTime = $subStr
            }
        })
        Write-Result -Id 'prn_manage' -Status 'ok' `
            -Summary "$($jobs.Count) print job(s) queued on '$safePrinterName'" `
            -Data @{
                operation      = 'ListJobs'
                printerName    = $safePrinterName
                spoolerRunning = $true
                jobCount       = $jobs.Count
                jobs           = @($jobs)
            } `
            -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'ClearJob') {
        $safePrinterName = $PrinterName.Trim()
        if (-not (Test-SafePrinterText -Value $safePrinterName) -or $JobId -le 0) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary 'Valid PrinterName and JobId (> 0) are required for ClearJob' `
                -Data @{ operation = 'ClearJob'; badArgs = $true; printerName = $safePrinterName; jobId = $JobId } `
                -Messages @() -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        $job = Get-PrintJob -PrinterName $safePrinterName -ID $JobId -ErrorAction SilentlyContinue
        if ($null -eq $job) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary "Print job $JobId not found on '$safePrinterName'" `
                -Data @{ operation = 'ClearJob'; printerName = $safePrinterName; jobId = $JobId } `
                -Messages @() -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        if ($Mode -eq 'Preview') {
            $changes = @(
                (Write-Change -Type 'print_job' -Target "$safePrinterName #$JobId" -Before "$($job.DocumentName) ($($job.UserName))" -After 'Remove job')
            )
            Write-Result -Id 'prn_manage' -Status 'ok' `
                -Summary "Preview: Remove job #$JobId ('$($job.DocumentName)') from '$safePrinterName'" `
                -Data @{ operation = 'ClearJob'; printerName = $safePrinterName; jobId = $JobId; documentName = [string]$job.DocumentName; userName = [string]$job.UserName } `
                -Messages @() -Changed $changes -Risk 'caution' -NeedsAdmin $false
            exit 0
        }

        Remove-PrintJob -PrinterName $safePrinterName -ID $JobId -ErrorAction Stop
        Start-Sleep -Milliseconds 300
        $afterJob = Get-PrintJob -PrinterName $safePrinterName -ID $JobId -ErrorAction SilentlyContinue
        $removed = ($null -eq $afterJob)
        $changes = @(
            (Write-Change -Type 'print_job' -Target "$safePrinterName #$JobId" -Before "$($job.DocumentName)" -After $(if ($removed) { 'removed' } else { 'still present' }))
        )
        Write-Result -Id 'prn_manage' -Status $(if ($removed) { 'ok' } else { 'warn' }) `
            -Summary $(if ($removed) { "Removed print job #$JobId from '$safePrinterName'" } else { "Job #$JobId still appears queued on '$safePrinterName'" }) `
            -Data @{ operation = 'ClearJob'; printerName = $safePrinterName; jobId = $JobId; removed = $removed } `
            -Messages @() -Changed $changes -Verification ([ordered]@{ jobPresent = (-not $removed) }) -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'ClearQueue') {
        $safePrinterName = $PrinterName.Trim()
        if (-not (Test-SafePrinterText -Value $safePrinterName)) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary 'Valid PrinterName is required for ClearQueue' `
                -Data @{ operation = 'ClearQueue'; badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        $jobs = @(Get-PrintJob -PrinterName $safePrinterName -ErrorAction SilentlyContinue)
        if ($Mode -eq 'Preview') {
            $changes = @(
                (Write-Change -Type 'print_queue' -Target $safePrinterName -Before "$($jobs.Count) queued job(s)" -After '0 queued jobs (clear all)')
            )
            $warnings = @()
            if ($jobs.Count -gt 0) {
                $warnings += "All $($jobs.Count) queued job(s) on '$safePrinterName' will be permanently deleted."
            }
            Write-Result -Id 'prn_manage' -Status 'ok' `
                -Summary "Preview: Clear $($jobs.Count) queued job(s) from '$safePrinterName'" `
                -Data @{ operation = 'ClearQueue'; printerName = $safePrinterName; jobCount = $jobs.Count } `
                -Messages @() -Warnings @($warnings) -Changed $changes -Risk 'caution' -NeedsAdmin $false
            exit 0
        }

        if (-not $ConfirmClearQueue) {
            Write-Result -Id 'prn_manage' -Status 'fail' `
                -Summary "BLOCKED: ClearQueue on '$safePrinterName' requires -ConfirmClearQueue" `
                -Data @{ operation = 'ClearQueue'; blocked = $true; printerName = $safePrinterName; jobCount = $jobs.Count } `
                -Messages @('Explicit -ConfirmClearQueue switch is required to delete all queued jobs.') -Changed @() -Risk 'caution' -NeedsAdmin $false
            exit 0
        }

        foreach ($j in $jobs) {
            Remove-PrintJob -PrinterName $safePrinterName -ID ([int]$j.Id) -ErrorAction Stop
        }
        Start-Sleep -Milliseconds 300
        $remaining = @(Get-PrintJob -PrinterName $safePrinterName -ErrorAction SilentlyContinue).Count
        $changes = @(
            (Write-Change -Type 'print_queue' -Target $safePrinterName -Before "$($jobs.Count) job(s)" -After "$remaining job(s)")
        )
        Write-Result -Id 'prn_manage' -Status $(if ($remaining -eq 0) { 'ok' } else { 'warn' }) `
            -Summary $(if ($remaining -eq 0) { "Cleared $($jobs.Count) job(s) from '$safePrinterName'" } else { "Remaining jobs on '$safePrinterName': $remaining" }) `
            -Data @{ operation = 'ClearQueue'; printerName = $safePrinterName; clearedCount = [Math]::Max(0, $jobs.Count - $remaining); remainingCount = $remaining } `
            -Messages @() -Changed $changes -Verification ([ordered]@{ remainingJobs = $remaining }) -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'RestartSpooler') {
        $spooler = Get-SpoolerState
        $activeJobs = Get-AllQueuedJobCount
        $warnings = @()
        if ($activeJobs.total -gt 0) {
            $warnings += "Restarting Print Spooler may disrupt $($activeJobs.total) active print job(s) across $($activeJobs.printers.Count) printer(s)."
        }

        if ($Mode -eq 'Preview') {
            $changes = @(
                (Write-Change -Type 'service' -Target 'Spooler' -Before $spooler.status -After 'Restart service')
            )
            Write-Result -Id 'prn_manage' -Status $(if ($activeJobs.total -gt 0) { 'warn' } else { 'ok' }) `
                -Summary "Preview: Restart Spooler (current: $($spooler.status), active jobs: $($activeJobs.total))" `
                -Data @{
                    operation      = 'RestartSpooler'
                    spoolerStatus  = $spooler.status
                    activeJobCount = $activeJobs.total
                    activePrinters = @($activeJobs.printers)
                } `
                -Messages @() -Warnings @($warnings) -Changed $changes -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        if (-not $ConfirmSpoolerRestart) {
            Write-Result -Id 'prn_manage' -Status 'fail' `
                -Summary 'BLOCKED: RestartSpooler requires -ConfirmSpoolerRestart' `
                -Data @{
                    operation      = 'RestartSpooler'
                    blocked        = $true
                    spoolerStatus  = $spooler.status
                    activeJobCount = $activeJobs.total
                } `
                -Messages @('Explicit -ConfirmSpoolerRestart switch is required to restart Print Spooler.') -Warnings @($warnings) -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'prn_manage' -Status 'needs_admin' -Summary 'Administrator privileges required to restart Print Spooler' `
                -Data @{ operation = 'RestartSpooler' } -Messages @('ADMIN-LOCKED') -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        Write-Progress2 -Percent 30 -Text 'Restarting Print Spooler service'
        Restart-Service -Name 'Spooler' -Force -ErrorAction Stop
        $after = Get-SpoolerState
        for ($i = 0; $i -lt 10 -and -not $after.running; $i++) {
            Start-Sleep -Milliseconds 400
            $after = Get-SpoolerState
        }
        $changes = @(
            (Write-Change -Type 'service' -Target 'Spooler' -Before $spooler.status -After $after.status)
        )
        Write-Progress2 -Percent 100 -Text 'Spooler verified'
        Write-Result -Id 'prn_manage' -Status $(if ($after.running) { 'ok' } else { 'fail' }) `
            -Summary $(if ($after.running) { "Print Spooler restarted and verified Running" } else { "Print Spooler failed to reach Running state ($($after.status))" }) `
            -Data @{ operation = 'RestartSpooler'; beforeStatus = $spooler.status; afterStatus = $after.status; running = [bool]$after.running } `
            -Messages @() -Warnings @($warnings) -Changed $changes -Verification ([ordered]@{ running = [bool]$after.running; status = $after.status }) -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'AddNetworkPrinter') {
        $safeHost = $HostAddress.Trim()
        $safePrinterName = $PrinterName.Trim()
        $safeDriverName = $DriverName.Trim()
        if (-not (Test-SafeHostName -Name $safeHost) -or -not (Test-ValidPortNumber -Port $PortNumber) -or -not (Test-SafePrinterText -Value $safePrinterName) -or -not (Test-SafePrinterText -Value $safeDriverName)) {
            Write-Result -Id 'prn_manage' -Status 'fail' `
                -Summary 'AddNetworkPrinter requires valid HostAddress, PortNumber (1..65535), PrinterName, and DriverName' `
                -Data @{ operation = 'AddNetworkPrinter'; badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $portName = if ($PortNumber -eq 9100) { "IP_$safeHost" } else { "IP_${safeHost}_${PortNumber}" }
        $portExists = $null -ne (Get-PrinterPort -Name $portName -ErrorAction SilentlyContinue)
        $drvExists = $null -ne (Get-PrinterDriver -Name $safeDriverName -ErrorAction SilentlyContinue)
        $prnExists = $null -ne (Get-Printer -Name $safePrinterName -ErrorAction SilentlyContinue)

        if ($Mode -eq 'Preview') {
            $changes = @(
                (Write-Change -Type 'printer_port' -Target $portName -Before $(if ($portExists) { 'exists' } else { 'missing' }) -After "$safeHost`:$PortNumber"),
                (Write-Change -Type 'printer' -Target $safePrinterName -Before $(if ($prnExists) { 'exists' } else { 'missing' }) -After "Driver: $safeDriverName")
            )
            $warnings = @()
            if (-not $drvExists) { $warnings += "Driver '$safeDriverName' is not currently installed; run InstallDriver first." }
            if ($prnExists) { $warnings += "Printer '$safePrinterName' already exists." }
            Write-Result -Id 'prn_manage' -Status $(if (-not $drvExists -or $prnExists) { 'warn' } else { 'ok' }) `
                -Summary "Preview: Add network printer '$safePrinterName' at $safeHost`:$PortNumber ($safeDriverName)" `
                -Data @{ operation = 'AddNetworkPrinter'; printerName = $safePrinterName; hostAddress = $safeHost; portNumber = $PortNumber; portName = $portName; driverName = $safeDriverName; driverInstalled = $drvExists; portExists = $portExists; printerExists = $prnExists } `
                -Messages @() -Warnings @($warnings) -Changed $changes -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'prn_manage' -Status 'needs_admin' -Summary 'Administrator privileges required to add a network printer' `
                -Data @{ operation = 'AddNetworkPrinter'; printerName = $safePrinterName } -Messages @('ADMIN-LOCKED') -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (-not $drvExists) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary "Driver '$safeDriverName' is not installed" `
                -Data @{ operation = 'AddNetworkPrinter'; printerName = $safePrinterName; driverName = $safeDriverName } `
                -Messages @('Install the printer driver before adding the printer queue.') -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if ($prnExists) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary "Printer '$safePrinterName' already exists" `
                -Data @{ operation = 'AddNetworkPrinter'; printerName = $safePrinterName } -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        if (-not $portExists) {
            Add-PrinterPort -Name $portName -PrinterHostAddress $safeHost -PortNumber $PortNumber -ErrorAction Stop
        }
        Add-Printer -Name $safePrinterName -DriverName $safeDriverName -PortName $portName -ErrorAction Stop
        $verify = Get-Printer -Name $safePrinterName -ErrorAction SilentlyContinue
        $ok = ($null -ne $verify)
        $changes = @(
            (Write-Change -Type 'printer_port' -Target $portName -Before $(if ($portExists) { 'exists' } else { 'created' }) -After "$safeHost`:$PortNumber"),
            (Write-Change -Type 'printer' -Target $safePrinterName -Before 'absent' -After $(if ($ok) { 'added' } else { 'unverified' }))
        )
        Write-Result -Id 'prn_manage' -Status $(if ($ok) { 'ok' } else { 'fail' }) `
            -Summary $(if ($ok) { "Added network printer '$safePrinterName' on $portName" } else { "Failed to verify printer '$safePrinterName' after creation" }) `
            -Data @{ operation = 'AddNetworkPrinter'; printerName = $safePrinterName; portName = $portName; hostAddress = $safeHost; portNumber = $PortNumber; driverName = $safeDriverName } `
            -Messages @() -Changed $changes -Verification ([ordered]@{ printerExists = $ok }) -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'RemovePrinter') {
        $safePrinterName = $PrinterName.Trim()
        if (-not (Test-SafePrinterText -Value $safePrinterName)) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary 'Valid PrinterName is required for RemovePrinter' `
                -Data @{ operation = 'RemovePrinter'; badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $prn = Get-Printer -Name $safePrinterName -ErrorAction SilentlyContinue
        if ($null -eq $prn) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary "Printer '$safePrinterName' not found" `
                -Data @{ operation = 'RemovePrinter'; printerName = $safePrinterName } -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if ($Mode -eq 'Preview') {
            $changes = @(
                (Write-Change -Type 'printer' -Target $safePrinterName -Before "$($prn.DriverName) on $($prn.PortName)" -After 'Remove printer')
            )
            Write-Result -Id 'prn_manage' -Status 'ok' `
                -Summary "Preview: Remove printer '$safePrinterName'" `
                -Data @{ operation = 'RemovePrinter'; printerName = $safePrinterName; driverName = [string]$prn.DriverName; portName = [string]$prn.PortName } `
                -Messages @() -Warnings @("Removing '$safePrinterName' deletes its queue configuration.") -Changed $changes -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'prn_manage' -Status 'needs_admin' -Summary 'Administrator privileges required to remove a printer' `
                -Data @{ operation = 'RemovePrinter'; printerName = $safePrinterName } -Messages @('ADMIN-LOCKED') -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        Remove-Printer -Name $safePrinterName -ErrorAction Stop
        $afterPrn = Get-Printer -Name $safePrinterName -ErrorAction SilentlyContinue
        $removed = ($null -eq $afterPrn)
        $changes = @(
            (Write-Change -Type 'printer' -Target $safePrinterName -Before 'installed' -After $(if ($removed) { 'removed' } else { 'still present' }))
        )
        Write-Result -Id 'prn_manage' -Status $(if ($removed) { 'ok' } else { 'fail' }) `
            -Summary $(if ($removed) { "Removed printer '$safePrinterName'" } else { "Printer '$safePrinterName' still exists after removal attempt" }) `
            -Data @{ operation = 'RemovePrinter'; printerName = $safePrinterName; removed = $removed } `
            -Messages @() -Changed $changes -Verification ([ordered]@{ printerExists = (-not $removed) }) -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'InstallDriver') {
        $safeDriverName = $DriverName.Trim()
        if (-not (Test-SafePrinterText -Value $safeDriverName)) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary 'Valid DriverName is required for InstallDriver' `
                -Data @{ operation = 'InstallDriver'; badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $existing = Get-PrinterDriver -Name $safeDriverName -ErrorAction SilentlyContinue
        if ($Mode -eq 'Preview') {
            $changes = @(
                (Write-Change -Type 'printer_driver' -Target $safeDriverName -Before $(if ($existing) { 'installed' } else { 'not installed' }) -After 'Install from Windows Driver Store')
            )
            Write-Result -Id 'prn_manage' -Status 'ok' `
                -Summary $(if ($existing) { "Preview: Printer driver '$safeDriverName' is already installed" } else { "Preview: Install printer driver '$safeDriverName'" }) `
                -Data @{ operation = 'InstallDriver'; driverName = $safeDriverName; alreadyInstalled = ($null -ne $existing) } `
                -Messages @() -Changed $changes -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'prn_manage' -Status 'needs_admin' -Summary 'Administrator privileges required to install a printer driver' `
                -Data @{ operation = 'InstallDriver'; driverName = $safeDriverName } -Messages @('ADMIN-LOCKED') -Changed @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if ($null -eq $existing) {
            Add-PrinterDriver -Name $safeDriverName -ErrorAction Stop
        }
        $verify = Get-PrinterDriver -Name $safeDriverName -ErrorAction SilentlyContinue
        $ok = ($null -ne $verify)
        $changes = @(
            (Write-Change -Type 'printer_driver' -Target $safeDriverName -Before $(if ($existing) { 'installed' } else { 'absent' }) -After $(if ($ok) { 'installed' } else { 'missing' }))
        )
        Write-Result -Id 'prn_manage' -Status $(if ($ok) { 'ok' } else { 'fail' }) `
            -Summary $(if ($ok) { "Printer driver '$safeDriverName' is installed and verified" } else { "Failed to verify printer driver '$safeDriverName'" }) `
            -Data @{ operation = 'InstallDriver'; driverName = $safeDriverName; installed = $ok } `
            -Messages @() -Changed $changes -Verification ([ordered]@{ driverInstalled = $ok }) -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'SetDefault') {
        $safePrinterName = $PrinterName.Trim()
        if (-not (Test-SafePrinterText -Value $safePrinterName)) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary 'Valid PrinterName is required for SetDefault' `
                -Data @{ operation = 'SetDefault'; badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        $allWmi = @(Get-CimInstance -ClassName Win32_Printer -ErrorAction SilentlyContinue)
        $targetWmi = $allWmi | Where-Object { $_.Name -eq $safePrinterName } | Select-Object -First 1
        $currentDefault = $allWmi | Where-Object { $_.Default -eq $true } | Select-Object -First 1
        $prevDefaultName = if ($currentDefault) { [string]$currentDefault.Name } else { 'none' }

        if ($null -eq $targetWmi) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary "Printer '$safePrinterName' not found" `
                -Data @{ operation = 'SetDefault'; printerName = $safePrinterName } -Messages @() -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        if ($Mode -eq 'Preview') {
            $changes = @(
                (Write-Change -Type 'default_printer' -Target $safePrinterName -Before $prevDefaultName -After $safePrinterName)
            )
            Write-Result -Id 'prn_manage' -Status 'ok' `
                -Summary "Preview: Set default printer from '$prevDefaultName' to '$safePrinterName'" `
                -Data @{ operation = 'SetDefault'; printerName = $safePrinterName; previousDefault = $prevDefaultName } `
                -Messages @() -Changed $changes -Risk 'caution' -NeedsAdmin $false
            exit 0
        }

        $invoked = $false
        try {
            $ret = Invoke-CimMethod -InputObject $targetWmi -MethodName SetDefaultPrinter -ErrorAction Stop
            $invoked = ($null -ne $ret -and [int]$ret.ReturnValue -eq 0)
        } catch {
            $invoked = $false
        }
        if (-not $invoked) {
            $wsNet = New-Object -ComObject WScript.Network
            $wsNet.SetDefaultPrinter($safePrinterName)
        }

        $afterWmi = @(Get-CimInstance -ClassName Win32_Printer -ErrorAction SilentlyContinue) | Where-Object { $_.Name -eq $safePrinterName } | Select-Object -First 1
        $isDef = ($null -ne $afterWmi -and [bool]$afterWmi.Default)
        $changes = @(
            (Write-Change -Type 'default_printer' -Target $safePrinterName -Before $prevDefaultName -After $(if ($isDef) { $safePrinterName } else { 'unverified' }))
        )
        Write-Result -Id 'prn_manage' -Status $(if ($isDef) { 'ok' } else { 'warn' }) `
            -Summary $(if ($isDef) { "Default printer set to '$safePrinterName'" } else { "SetDefault executed but '$safePrinterName' did not verify as default" }) `
            -Data @{ operation = 'SetDefault'; printerName = $safePrinterName; previousDefault = $prevDefaultName; isDefault = $isDef } `
            -Messages @() -Changed $changes -Verification ([ordered]@{ isDefault = $isDef }) -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'PrintTestPage') {
        $safePrinterName = $PrinterName.Trim()
        if (-not (Test-SafePrinterText -Value $safePrinterName)) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary 'Valid PrinterName is required for PrintTestPage' `
                -Data @{ operation = 'PrintTestPage'; badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        $targetWmi = @(Get-CimInstance -ClassName Win32_Printer -ErrorAction SilentlyContinue) | Where-Object { $_.Name -eq $safePrinterName } | Select-Object -First 1
        if ($null -eq $targetWmi) {
            Write-Result -Id 'prn_manage' -Status 'fail' -Summary "Printer '$safePrinterName' not found" `
                -Data @{ operation = 'PrintTestPage'; printerName = $safePrinterName } -Messages @() -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        if ($Mode -eq 'Preview') {
            $changes = @(
                (Write-Change -Type 'print_test' -Target $safePrinterName -Before 'idle' -After 'Submit Windows test page')
            )
            Write-Result -Id 'prn_manage' -Status 'ok' `
                -Summary "Preview: Print test page to '$safePrinterName' ($($targetWmi.DriverName) on $($targetWmi.PortName))" `
                -Data @{ operation = 'PrintTestPage'; printerName = $safePrinterName; driverName = [string]$targetWmi.DriverName; portName = [string]$targetWmi.PortName } `
                -Messages @() -Changed $changes -Risk 'caution' -NeedsAdmin $false
            exit 0
        }

        $ret = Invoke-CimMethod -InputObject $targetWmi -MethodName PrintTestPage -ErrorAction Stop
        $code = if ($null -ne $ret -and $null -ne $ret.ReturnValue) { [int]$ret.ReturnValue } else { -1 }
        $ok = ($code -eq 0)
        $changes = @(
            (Write-Change -Type 'print_test' -Target $safePrinterName -Before 'submitted' -After "returnValue=$code")
        )
        Write-Result -Id 'prn_manage' -Status $(if ($ok) { 'ok' } else { 'fail' }) `
            -Summary $(if ($ok) { "Test page sent to '$safePrinterName'" } else { "PrintTestPage failed on '$safePrinterName' (returnValue=$code)" }) `
            -Data @{ operation = 'PrintTestPage'; printerName = $safePrinterName; returnValue = $code } `
            -Messages @() -Changed $changes -Verification ([ordered]@{ returnValue = $code }) -Risk 'caution' -NeedsAdmin $false
        exit 0
    }
} catch {
    Write-Result -Id 'prn_manage' -Status 'fail' -Summary "Printer operation '$Operation' failed" `
        -Data @{ operation = $Operation } -Messages @($_.Exception.Message) -Changed @() -Risk 'caution' -NeedsAdmin $false
}
exit 0
