$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    $isAdmin = Test-IsAdmin

    # Execution policy check (MachinePolicy / UserPolicy)
    $scriptsBlocked = $false
    try {
        $policies = Get-ExecutionPolicy -List
        foreach ($pol in $policies) {
            if (($pol.Scope -eq 'MachinePolicy' -or $pol.Scope -eq 'UserPolicy') -and ($pol.ExecutionPolicy -eq 'Restricted' -or $pol.ExecutionPolicy -eq 'AllSigned')) {
                $scriptsBlocked = $true
            }
        }
    } catch {}

    # Winget check
    $wingetAvailable = $false
    $wingetVersion = ''
    try {
        $wgOut = & winget --version 2>$null
        if ($LASTEXITCODE -eq 0 -and $wgOut) {
            $wingetAvailable = $true
            $wingetVersion = ($wgOut | Out-String).Trim()
        }
    } catch {}

    # Internet check (NCSI HTTP endpoint first, TLS 1.2 HTTPS fallback)
    $internetUp = $false
    try {
        $resp = Invoke-WebRequest -Uri 'http://www.msftconnecttest.com/connecttest.txt' -UseBasicParsing -TimeoutSec 4
        if ($resp.StatusCode -eq 200 -and ($resp.Content -match 'Microsoft Connect Test')) {
            $internetUp = $true
        }
    } catch {}
    if (-not $internetUp) {
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
            $resp2 = Invoke-WebRequest -Uri 'https://www.microsoft.com' -Method Head -UseBasicParsing -TimeoutSec 3
            if ($resp2.StatusCode -ge 200 -and $resp2.StatusCode -lt 400) {
                $internetUp = $true
            }
        } catch {}
    }

    # System drive free space (GB)
    $systemDriveFreeGb = $null
    try {
        $sysDrive = if ($env:SystemDrive) { $env:SystemDrive } else { 'C:' }
        $disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$sysDrive'" -ErrorAction SilentlyContinue
        if ($disk -and $null -ne $disk.FreeSpace) {
            $systemDriveFreeGb = [Math]::Round($disk.FreeSpace / 1GB, 2)
        }
    } catch {}

    # Pending reboot detection
    $pendingReboot = $false
    try {
        if (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') {
            $pendingReboot = $true
        } elseif (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired') {
            $pendingReboot = $true
        } else {
            $pfr = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name PendingFileRenameOperations -ErrorAction SilentlyContinue).PendingFileRenameOperations
            if ($pfr) { $pendingReboot = $true }
        }
    } catch {}

    $data = [ordered]@{
        isAdmin           = $isAdmin
        scriptsBlocked    = $scriptsBlocked
        wingetAvailable   = $wingetAvailable
        wingetVersion     = $wingetVersion
        internetUp        = $internetUp
        systemDriveFreeGb = $systemDriveFreeGb
        pendingReboot     = $pendingReboot
        pcName            = [string]$env:COMPUTERNAME
        userName          = [string]$env:USERNAME
    }

    Write-Result -Id 'sys_status' -Status 'ok' -Summary 'System status collected' -Data $data -Messages @()
} catch {
    Write-Result -Id 'sys_status' -Status 'error' -Summary 'Failed to check system status' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
