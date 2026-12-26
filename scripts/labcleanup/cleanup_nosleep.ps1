param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Check', 'Apply', 'Persist', 'Remove')]
    [string]$Mode
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'common\common.ps1')

if (-not (Test-IsAdmin)) {
    Write-Result -Id 'cleanup_nosleep' -Status 'needs_admin' -Summary 'Admin required' -Data @{} -Messages @('ADMIN-LOCKED')
    exit 0
}

$markerKey = 'HKLM:\SOFTWARE\LabCleanup'
$stateDir = 'C:\ProgramData\LabCleanup'
$stateFile = Join-Path $stateDir 'state.json'

function Get-ManagedBy {
    try {
        $v = (Get-ItemProperty -Path $markerKey -Name 'ManagedBy' -ErrorAction SilentlyContinue).ManagedBy
        if ($v -eq 'ITToolkit') { return 'ITToolkit' }
    } catch {}
    return 'None'
}

function Get-PowerTimeoutMinutes {
    param([string]$SubGroup, [string]$Setting, [string]$Kind)
    $q = (& powercfg /query SCHEME_CURRENT $SubGroup $Setting 2>&1 | Out-String)
    $pat = if ($Kind -eq 'DC') { 'Current DC Power Setting Index:\s*0x([0-9a-fA-F]+)' } else { 'Current AC Power Setting Index:\s*0x([0-9a-fA-F]+)' }
    if ($q -match $pat) {
        $sec = [Convert]::ToInt32($Matches[1], 16)
        return [int][Math]::Round($sec / 60.0)
    }
    return $null
}

try {
    if ($Mode -eq 'Check') {
        $acStandby = Get-PowerTimeoutMinutes -SubGroup 'SUB_SLEEP' -Setting 'STANDBYIDLE' -Kind 'AC'
        $acZero = ($acStandby -eq 0)
        $task = Get-ScheduledTask -TaskName 'LabCleanup-Startup' -ErrorAction SilentlyContinue
        $mb = if ($acZero -or $null -ne $task) {
            $m = Get-ManagedBy
            if ($m -eq 'None') { 'Other' } else { $m }
        } else { 'None' }
        Write-Result -Id 'cleanup_nosleep' -Status 'ok' -Summary $(if ($acZero) { 'No-sleep active' } else { 'Sleep enabled' }) -Data @{
            appliedNow  = [bool]$acZero
            persistence = @{ registered = ($null -ne $task); intact = ($null -ne $task -and $task.State -ne 'Disabled'); mechanism = 'PowerCfg'; details = "AC standby: $acStandby min" }
            managedBy   = $mb
            lastRun     = (Get-Date).ToString('o')
            lastResult  = 'ok'
            version     = '1.0.0'
        } -Messages @()
    }
    elseif ($Mode -eq 'Apply' -or $Mode -eq 'Persist') {
        if ($Mode -eq 'Persist') {
            New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
            if (-not (Test-Path -LiteralPath $stateFile)) {
                $prevState = [ordered]@{
                    standbyAc = Get-PowerTimeoutMinutes -SubGroup 'SUB_SLEEP' -Setting 'STANDBYIDLE' -Kind 'AC'
                    standbyDc = Get-PowerTimeoutMinutes -SubGroup 'SUB_SLEEP' -Setting 'STANDBYIDLE' -Kind 'DC'
                    monitorAc = Get-PowerTimeoutMinutes -SubGroup 'SUB_VIDEO' -Setting 'VIDEOIDLE' -Kind 'AC'
                    monitorDc = Get-PowerTimeoutMinutes -SubGroup 'SUB_VIDEO' -Setting 'VIDEOIDLE' -Kind 'DC'
                    savedOn   = (Get-Date).ToString('o')
                }
                $prevState | ConvertTo-Json | Set-Content -LiteralPath $stateFile -Encoding UTF8
            }
        }
        & powercfg /change standby-timeout-ac 0
        & powercfg /change standby-timeout-dc 0
        & powercfg /change monitor-timeout-ac 0
        & powercfg /change monitor-timeout-dc 0
        & powercfg /change hibernate-timeout-ac 0
        & powercfg /change hibernate-timeout-dc 0
        & powercfg /hibernate off
        if ($Mode -eq 'Persist') {
            New-Item -Path $markerKey -Force | Out-Null
            Set-ItemProperty -Path $markerKey -Name 'Version' -Value '1.0.0'
            Set-ItemProperty -Path $markerKey -Name 'AppliedOn' -Value (Get-Date).ToString('o')
            Set-ItemProperty -Path $markerKey -Name 'ManagedBy' -Value 'ITToolkit'
        }
        Write-Result -Id 'cleanup_nosleep' -Status 'ok' -Summary "No-sleep $Mode succeeded" -Data @{} -Messages @()
    }
    elseif ($Mode -eq 'Remove') {
        $standbyAc = 30; $standbyDc = 15; $monitorAc = 15; $monitorDc = 10
        if (Test-Path -LiteralPath $stateFile) {
            try {
                $st = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
                if ($null -ne $st.standbyAc) { $standbyAc = [int]$st.standbyAc }
                if ($null -ne $st.standbyDc) { $standbyDc = [int]$st.standbyDc }
                if ($null -ne $st.monitorAc) { $monitorAc = [int]$st.monitorAc }
                if ($null -ne $st.monitorDc) { $monitorDc = [int]$st.monitorDc }
            } catch {}
        }
        & powercfg /change standby-timeout-ac $standbyAc
        & powercfg /change standby-timeout-dc $standbyDc
        & powercfg /change monitor-timeout-ac $monitorAc
        & powercfg /change monitor-timeout-dc $monitorDc
        & powercfg /hibernate on
        Write-Result -Id 'cleanup_nosleep' -Status 'ok' -Summary 'Previous sleep settings restored' -Data @{} -Messages @()
    }
} catch {
    Write-Result -Id 'cleanup_nosleep' -Status 'error' -Summary 'No-sleep action failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
