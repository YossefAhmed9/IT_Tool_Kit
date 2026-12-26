param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$ServiceName = '',
    [ValidateSet('List', 'Start', 'Stop', 'Restart', 'SetAuto', 'SetManual', 'SetDisabled')]
    [string]$Operation = 'List'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'internals_services' -Status 'unsupported' -Summary 'Service control actions cannot be undone automatically' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}

$criticalServices = @(
    'rpcss', 'dcomlaunch', 'lsm', 'samss', 'plugplay', 'brokerinfrastructure',
    'power', 'systemeventsbroker', 'profsvc', 'cryptsvc', 'coremessagingregistrar',
    'bfe', 'mpssvc', 'eventlog', 'windefend', 'winmgmt'
)

try {
    if ($Mode -eq 'Preview' -or $Operation -eq 'List') {
        $cimSvcs = @(Get-CimInstance -ClassName Win32_Service -ErrorAction Stop)
        $list = @()
        $stoppedAutoCount = 0
        foreach ($s in $cimSvcs) {
            $nameStr = [string]$s.Name
            $isStoppedAuto = ($s.StartMode -eq 'Auto' -and $s.State -ne 'Running')
            if ($isStoppedAuto) { $stoppedAutoCount++ }
            $desc = [string]$s.Description
            if ($desc.Length -gt 200) { $desc = $desc.Substring(0, 197) + '...' }
            $list += [ordered]@{
                name          = $nameStr
                displayName   = [string]$s.DisplayName
                state         = [string]$s.State
                startMode     = [string]$s.StartMode
                pid           = [int]$s.ProcessId
                account       = [string]$s.StartName
                pathName      = [string]$s.PathName
                description   = $desc
                isStoppedAuto = [bool]$isStoppedAuto
                isCritical    = ($criticalServices -contains $nameStr.ToLowerInvariant())
            }
        }
        $sorted = @($list | Sort-Object -Property @{ Expression = { -not $_.isStoppedAuto } }, @{ Expression = { $_.displayName } })
        Write-Result -Id 'internals_services' -Status 'ok' `
            -Summary "Listed $($sorted.Count) services ($stoppedAutoCount stopped automatic)" `
            -Data @{
                count            = $sorted.Count
                stoppedAutoCount = $stoppedAutoCount
                isAdmin          = (Test-IsAdmin)
                services         = @($sorted)
            } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ([string]::IsNullOrWhiteSpace($ServiceName)) {
        Write-Result -Id 'internals_services' -Status 'fail' -Summary 'ServiceName is required' `
            -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $svcLower = $ServiceName.Trim().ToLowerInvariant()
    if (($criticalServices -contains $svcLower) -and ($Operation -in @('Stop', 'SetDisabled'))) {
        Write-Result -Id 'internals_services' -Status 'fail' `
            -Summary "BLOCKED: Refusing to $Operation critical Windows service '$ServiceName'" `
            -Data @{ blocked = $true; serviceName = $ServiceName; operation = $Operation } `
            -Messages @('Stopping or disabling core OS services can break Windows networking, security, or boot.') `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if (-not (Test-IsAdmin)) {
        Write-Result -Id 'internals_services' -Status 'needs_admin' `
            -Summary "Administrator privileges required to $Operation service '$ServiceName'" `
            -Data @{ serviceName = $ServiceName; operation = $Operation } `
            -Messages @('Click [ ELEVATE ] to manage Windows services.') `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $svc = Get-Service -Name $ServiceName -ErrorAction Stop
    $beforeState = [string]$svc.Status
    $beforeStart = [string]$svc.StartType
    $changes = @()

    switch ($Operation) {
        'Start' {
            Start-Service -Name $svc.Name -ErrorAction Stop
            $svc.Refresh()
            $changes += (Write-Change -Type 'service' -Target $svc.Name -Before $beforeState -After ([string]$svc.Status))
            $sum = "Started service $($svc.Name) ($($svc.Status))"
        }
        'Stop' {
            Stop-Service -Name $svc.Name -Force -ErrorAction Stop
            $svc.Refresh()
            $changes += (Write-Change -Type 'service' -Target $svc.Name -Before $beforeState -After ([string]$svc.Status))
            $sum = "Stopped service $($svc.Name) ($($svc.Status))"
        }
        'Restart' {
            Restart-Service -Name $svc.Name -Force -ErrorAction Stop
            $svc.Refresh()
            $changes += (Write-Change -Type 'service' -Target $svc.Name -Before $beforeState -After "restarted ($($svc.Status))")
            $sum = "Restarted service $($svc.Name) ($($svc.Status))"
        }
        'SetAuto' {
            Set-Service -Name $svc.Name -StartupType Automatic -ErrorAction Stop
            $svc.Refresh()
            $changes += (Write-Change -Type 'service' -Target $svc.Name -Before "start=$beforeStart" -After 'start=Automatic')
            $sum = "Set $($svc.Name) startup type to Automatic"
        }
        'SetManual' {
            Set-Service -Name $svc.Name -StartupType Manual -ErrorAction Stop
            $svc.Refresh()
            $changes += (Write-Change -Type 'service' -Target $svc.Name -Before "start=$beforeStart" -After 'start=Manual')
            $sum = "Set $($svc.Name) startup type to Manual"
        }
        'SetDisabled' {
            Set-Service -Name $svc.Name -StartupType Disabled -ErrorAction Stop
            $svc.Refresh()
            $changes += (Write-Change -Type 'service' -Target $svc.Name -Before "start=$beforeStart" -After 'start=Disabled')
            $sum = "Set $($svc.Name) startup type to Disabled"
        }
    }

    Write-Result -Id 'internals_services' -Status 'ok' -Summary $sum `
        -Data @{
            serviceName = [string]$svc.Name
            state       = [string]$svc.Status
            startType   = [string]$svc.StartType
            operation   = $Operation
        } -Messages @() -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
} catch {
    Write-Result -Id 'internals_services' -Status 'fail' -Summary "Service operation '$Operation' failed on '$ServiceName'" `
        -Data @{ serviceName = $ServiceName; operation = $Operation } `
        -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
}
exit 0
