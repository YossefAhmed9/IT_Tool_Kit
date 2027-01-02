param(
    [string]$Operation = 'Inventory',
    [string]$Mode = 'Preview',
    [string]$ExportDir = '',
    [string]$PackDir = '',
    [string]$InfName = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$validOps = @('Inventory', 'ExportPack', 'ImportPack', 'CompareBackup', 'Remove')
$bootCriticalClasses = @('DiskDrive', 'SCSIAdapter', 'HDC', 'System', 'Net', 'USB', 'Volume', 'Processor')

try {
    if ($validOps -notcontains $Operation) {
        Write-Result -Id 'hw_drivers' -Status 'error' -Summary "Invalid operation: $Operation" -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'Inventory') {
        $signedDrivers = @(Get-CimInstance -ClassName Win32_PnPSignedDriver -ErrorAction SilentlyContinue)
        $problemPnp = @{}
        foreach ($pd in @(Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object { $_.Status -ne 'OK' })) {
            if ($pd.InstanceId) { $problemPnp[[string]$pd.InstanceId] = [string]$pd.Status }
        }

        $rows = @()
        $unsignedCount = 0
        $problemCount = 0
        foreach ($d in $signedDrivers) {
            if (-not $d.DeviceName -and -not $d.InfName) { continue }
            $cls = [string]$d.DeviceClass
            $devId = [string]$d.DeviceID
            $isProblem = ($devId -and $problemPnp.ContainsKey($devId))
            if ($isProblem) { $problemCount++ }
            $isSigned = [bool]$d.IsSigned
            if (-not $isSigned) { $unsignedCount++ }
            $bootCrit = ($bootCriticalClasses -contains $cls)

            $rows += [ordered]@{
                device       = if ($d.DeviceName) { [string]$d.DeviceName } else { 'Unknown' }
                hardwareId   = if ($d.HardWareID) { [string]$d.HardWareID } else { 'Unknown' }
                deviceClass  = if ($cls) { $cls } else { 'Unknown' }
                provider     = if ($d.DriverProviderName) { [string]$d.DriverProviderName } else { 'Unknown' }
                version      = if ($d.DriverVersion) { [string]$d.DriverVersion } else { 'Unknown' }
                date         = if ($d.DriverDate) { [string]$d.DriverDate } else { 'Unknown' }
                infName      = if ($d.InfName) { [string]$d.InfName } else { 'Unknown' }
                isSigned     = $isSigned
                trustState   = if ($isSigned) { 'Signed' } else { 'Unknown' }
                bootCritical = [bool]$bootCrit
                status       = if ($isProblem) { $problemPnp[$devId] } else { 'OK' }
            }
        }
        $st = if ($problemCount -gt 0) { 'warn' } else { 'ok' }
        Write-Result -Id 'hw_drivers' -Status $st -Summary "$($rows.Count) driver(s), $problemCount problem, $unsignedCount unsigned" `
            -Data @{ totalCount = $rows.Count; problemCount = $problemCount; unsignedCount = $unsignedCount; rows = @($rows) } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'ExportPack') {
        if (-not $ExportDir) {
            Write-Result -Id 'hw_drivers' -Status 'error' -Summary 'ExportDir is required' -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $cs = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction SilentlyContinue
        $mfg = if ($cs -and $cs.Manufacturer) { ($cs.Manufacturer -replace '[^A-Za-z0-9_-]', '_') } else { 'Generic' }
        $mdl = if ($cs -and $cs.Model) { ($cs.Model -replace '[^A-Za-z0-9_-]', '_') } else { 'PC' }
        $targetDir = Join-Path $ExportDir "${mfg}_${mdl}_Drivers"

        if ($Mode -eq 'Preview') {
            Write-Result -Id 'hw_drivers' -Status 'ok' -Summary "Would export third-party drivers to $targetDir" `
                -Data @{ targetDir = $targetDir } -Changed @((Write-Change -Type 'driver_export' -Target $targetDir -Before 'none' -After 'driver pack')) -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'hw_drivers' -Status 'needs_admin' -Summary 'Administrator privileges required to export drivers' -Data @{} -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
        $out = (& pnputil.exe /export-driver * $targetDir 2>&1 | Out-String).Trim()
        $code = $LASTEXITCODE
        $infs = @(Get-ChildItem -Path $targetDir -Filter '*.inf' -Recurse -ErrorAction SilentlyContinue)
        $entries = @()
        foreach ($f in $infs) {
            $hash = (Get-FileHash -Path $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
            $entries += [ordered]@{ file = $f.Name; sha256 = $hash; bytes = [int64]$f.Length }
        }
        $manifest = [ordered]@{
            schemaVersion = 1
            exportedAt    = (Get-Date).ToUniversalTime().ToString('o')
            manufacturer  = $mfg
            model         = $mdl
            infCount      = $entries.Count
            files         = $entries
        }
        $manifestPath = Join-Path $targetDir 'driver_pack_manifest.json'
        $manifest | ConvertTo-Json -Depth 5 | Set-Content -Path $manifestPath -Encoding UTF8
        $st = if ($code -eq 0) { 'ok' } else { 'warn' }
        Write-Result -Id 'hw_drivers' -Status $st -Summary "Exported $($entries.Count) driver INF(s) to $targetDir" `
            -Data @{ targetDir = $targetDir; manifestPath = $manifestPath; infCount = $entries.Count; exitCode = $code } `
            -Messages $(if ($out) { @($out.Substring(0, [Math]::Min(1200, $out.Length))) } else { @() }) -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'ImportPack') {
        if (-not $PackDir -or -not (Test-Path -LiteralPath $PackDir)) {
            Write-Result -Id 'hw_drivers' -Status 'error' -Summary 'Valid PackDir is required' -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $infs = @(Get-ChildItem -Path $PackDir -Filter '*.inf' -Recurse -ErrorAction SilentlyContinue)
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'hw_drivers' -Status 'ok' -Summary "Preview: found $($infs.Count) INF file(s) in $PackDir" `
                -Data @{ packDir = $PackDir; infCount = $infs.Count } -Changed @((Write-Change -Type 'driver_import' -Target $PackDir -Before 'backup' -After "$($infs.Count) INF(s)")) -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'hw_drivers' -Status 'needs_admin' -Summary 'Administrator privileges required to import drivers' -Data @{} -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $pattern = Join-Path $PackDir '*.inf'
        $out = (& pnputil.exe /add-driver $pattern /subdirs /install 2>&1 | Out-String).Trim()
        $code = $LASTEXITCODE
        $st = if ($code -eq 0 -or $code -eq 3010) { 'ok' } else { 'fail' }
        Write-Result -Id 'hw_drivers' -Status $st -Summary "Imported driver pack (exit=$code)" `
            -Data @{ packDir = $PackDir; exitCode = $code; infCount = $infs.Count } `
            -Messages $(if ($out) { @($out.Substring(0, [Math]::Min(1200, $out.Length))) } else { @() }) -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'Remove') {
        if (-not $InfName -or $InfName -notmatch '^oem\d+\.inf$') {
            Write-Result -Id 'hw_drivers' -Status 'error' -Summary "Invalid INF name (expected oemN.inf): $InfName" -Data @{ badArgs = $true } -Messages @() -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }
        $match = @(Get-CimInstance -ClassName Win32_PnPSignedDriver -ErrorAction SilentlyContinue | Where-Object { $_.InfName -eq $InfName })
        $isCrit = $false
        foreach ($m in $match) {
            if ($bootCriticalClasses -contains [string]$m.DeviceClass) { $isCrit = $true }
        }
        if ($isCrit) {
            Write-Result -Id 'hw_drivers' -Status 'fail' -Summary "BLOCKED: $InfName belongs to a boot-critical/network/storage device class" `
                -Data @{ blocked = $true; infName = $InfName } -Messages @('Removal of critical drivers is guarded.') -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'hw_drivers' -Status 'ok' -Summary "Preview: would remove $InfName ($($match.Count) associated device(s))" `
                -Data @{ infName = $InfName; deviceCount = $match.Count } -Changed @((Write-Change -Type 'driver_remove' -Target $InfName -Before 'installed' -After 'removed')) -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'hw_drivers' -Status 'needs_admin' -Summary 'Administrator privileges required to remove drivers' -Data @{} -Messages @() -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }
        $out = (& pnputil.exe /delete-driver $InfName 2>&1 | Out-String).Trim()
        $code = $LASTEXITCODE
        $st = if ($code -eq 0) { 'ok' } else { 'fail' }
        Write-Result -Id 'hw_drivers' -Status $st -Summary "pnputil /delete-driver $InfName exit=$code" `
            -Data @{ infName = $InfName; exitCode = $code } -Messages @($out) -Risk 'destructive' -NeedsAdmin $true
        exit 0
    }

    Write-Result -Id 'hw_drivers' -Status 'ok' -Summary 'Use HardwareEngine.compareDriverManifests for backup comparison' -Data @{} -Messages @() -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'hw_drivers' -Status 'error' -Summary 'Driver manager operation failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'caution' -NeedsAdmin $false
}
exit 0
