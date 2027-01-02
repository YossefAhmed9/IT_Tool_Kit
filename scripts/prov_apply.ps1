param(
    [string]$Operation = 'Preflight',
    [string]$Mode = 'Preview',
    [string]$ComputerName = '',
    [string]$TimeZone = '',
    [string]$PowerPlan = 'Balanced'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$validOps = @('Preflight', 'RenameComputer', 'SetRegional', 'SetPowerPlan', 'Verify')
$planGuids = @{
    'Balanced'        = '381b4222-f694-41f0-9685-ff5bb260df2e'
    'HighPerformance' = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'
    'PowerSaver'      = 'a1841308-3541-4fab-bc81-f71556f20b4a'
}

try {
    if ($validOps -notcontains $Operation) {
        Write-Result -Id 'prov_apply' -Status 'error' -Summary "Invalid operation: $Operation" -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'Preflight' -or $Operation -eq 'Verify') {
        $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction SilentlyContinue
        $cs = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction SilentlyContinue
        $sysDrive = Get-PSDrive -Name C -ErrorAction SilentlyContinue
        $freeGb = if ($sysDrive -and $sysDrive.Free) { [Math]::Round($sysDrive.Free / 1GB, 1) } else { 0 }
        $isAdmin = Test-IsAdmin
        $ok = ($freeGb -ge 10)
        $st = if ($ok) { 'ok' } else { 'warn' }
        Write-Result -Id 'prov_apply' -Status $st -Summary "OS=$($os.Caption), C: ${freeGb}GB free, Admin=$isAdmin" `
            -Data @{
                pcName       = $env:COMPUTERNAME
                osCaption    = if ($os) { [string]$os.Caption } else { 'Unknown' }
                osBuild      = if ($os) { [string]$os.BuildNumber } else { 'Unknown' }
                manufacturer = if ($cs) { [string]$cs.Manufacturer } else { 'Unknown' }
                model        = if ($cs) { [string]$cs.Model } else { 'Unknown' }
                freeGbC      = $freeGb
                isAdmin      = $isAdmin
            } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'RenameComputer') {
        if (-not $ComputerName) {
            Write-Result -Id 'prov_apply' -Status 'ok' -Summary 'No computer rename requested (skipped)' -Data @{ skipped = $true } -Messages @() -Risk 'safe' -NeedsAdmin $false
            exit 0
        }
        if ($ComputerName -notmatch '^[A-Za-z0-9-]{1,15}$') {
            Write-Result -Id 'prov_apply' -Status 'error' -Summary "Invalid Windows computer name: $ComputerName" -Data @{ badArgs = $true } -Messages @('Must be 1-15 alphanumeric characters or hyphens.') -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'prov_apply' -Status 'ok' -Summary "Preview: would rename '$env:COMPUTERNAME' to '$ComputerName' (reboot required)" `
                -Data @{ currentName = $env:COMPUTERNAME; targetName = $ComputerName; rebootRequired = $true } -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'prov_apply' -Status 'needs_admin' -Summary 'Administrator privileges required to rename PC' -Data @{} -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        Rename-Computer -NewName $ComputerName -Force -ErrorAction Stop
        Write-Result -Id 'prov_apply' -Status 'ok' -Summary "Renamed PC to '$ComputerName' (reboot required)" `
            -Data @{ targetName = $ComputerName; rebootRequired = $true } -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'SetRegional') {
        if (-not $TimeZone) {
            Write-Result -Id 'prov_apply' -Status 'ok' -Summary 'No timezone change requested (skipped)' -Data @{ skipped = $true } -Messages @() -Risk 'safe' -NeedsAdmin $false
            exit 0
        }
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'prov_apply' -Status 'ok' -Summary "Preview: would set timezone to '$TimeZone'" -Data @{ timeZone = $TimeZone } -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'prov_apply' -Status 'needs_admin' -Summary 'Administrator privileges required to set timezone' -Data @{} -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        Set-TimeZone -Id $TimeZone -ErrorAction Stop
        Write-Result -Id 'prov_apply' -Status 'ok' -Summary "Set timezone to '$TimeZone'" -Data @{ timeZone = $TimeZone } -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'SetPowerPlan') {
        if (-not $planGuids.ContainsKey($PowerPlan)) {
            Write-Result -Id 'prov_apply' -Status 'error' -Summary "Invalid power plan: $PowerPlan" -Data @{ badArgs = $true } -Messages @('Allowed: Balanced, HighPerformance, PowerSaver') -Risk 'safe' -NeedsAdmin $true
            exit 0
        }
        $guid = $planGuids[$PowerPlan]
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'prov_apply' -Status 'ok' -Summary "Preview: would activate $PowerPlan power plan ($guid)" -Data @{ powerPlan = $PowerPlan; guid = $guid } -Risk 'safe' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'prov_apply' -Status 'needs_admin' -Summary 'Administrator privileges required to set power plan' -Data @{} -Messages @() -Risk 'safe' -NeedsAdmin $true
            exit 0
        }
        $null = & powercfg.exe /setactive $guid 2>&1
        $code = $LASTEXITCODE
        Write-Result -Id 'prov_apply' -Status $(if ($code -eq 0) { 'ok' } else { 'fail' }) -Summary "Set power plan $PowerPlan (exit=$code)" `
            -Data @{ powerPlan = $PowerPlan; guid = $guid; exitCode = $code } -Risk 'safe' -NeedsAdmin $true
    }
} catch {
    Write-Result -Id 'prov_apply' -Status 'error' -Summary 'Provisioning action failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'caution' -NeedsAdmin $false
}
exit 0
