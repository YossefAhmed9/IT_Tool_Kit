param(
    [ValidateSet('All', 'Problems', 'ThirdParty', 'Unsigned')]
    [string]$Filter = 'All'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$bootCriticalPattern = '^(SCSIAdapter|HDC|DiskDrive|Net|System|Processor|ACPI|Volume|USB|Computer|Display|Keyboard|Mouse)$'

function ConvertTo-DriverDateString {
    param($Value)
    if ($null -eq $Value) { return '' }
    try {
        $dt = [datetime]$Value
        if ($dt.Year -lt 1980) { return '' }
        return $dt.ToString('yyyy-MM-dd')
    } catch {
        $s = [string]$Value
        if ($s -match '^(\d{4})(\d{2})(\d{2})') {
            return "$($Matches[1])-$($Matches[2])-$($Matches[3])"
        }
        return ''
    }
}

function ConvertTo-ProblemCodeInt {
    param(
        $PnpEntity,
        $PnpDevice
    )
    if ($null -ne $PnpEntity -and $null -ne $PnpEntity.ConfigManagerErrorCode) {
        try {
            return [int]$PnpEntity.ConfigManagerErrorCode
        } catch {}
    }
    if ($null -ne $PnpDevice) {
        $prob = $PnpDevice.Problem
        if ($null -ne $prob) {
            try {
                $num = [int]$prob
                if ($num -ge 0) { return $num }
            } catch {}
            $probStr = [string]$prob
            if ($probStr -and $probStr -ne 'CM_PROB_NONE' -and $probStr -ne '0') {
                return -1
            }
        }
        $st = [string]$PnpDevice.Status
        if ($st -and $st -ne 'OK' -and $st -ne 'Unknown') {
            return -1
        }
    }
    return 0
}

try {
    Write-Progress2 -Percent 15 -Text 'Querying signed drivers'

    $signedDrivers = @()
    $signedOk = $false
    try {
        $signedDrivers = @(Get-CimInstance -ClassName Win32_PnPSignedDriver -ErrorAction Stop)
        $signedOk = $true
    } catch {
        $signedDrivers = @()
    }

    Write-Progress2 -Percent 40 -Text 'Querying PnP device status'

    $pnpMap = @{}
    $pnpDevices = @()
    $pnpOk = $false
    if (Get-Command -Name 'Get-PnpDevice' -ErrorAction SilentlyContinue) {
        try {
            $pnpDevices = @(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue)
            $pnpOk = $true
            foreach ($dev in $pnpDevices) {
                $id = [string]$dev.InstanceId
                if (-not [string]::IsNullOrWhiteSpace($id)) {
                    $pnpMap[$id.ToUpperInvariant()] = $dev
                }
            }
        } catch {
            $pnpDevices = @()
        }
    }

    $entityMap = @{}
    $entityDevices = @()
    try {
        $entityDevices = @(Get-CimInstance -ClassName Win32_PnPEntity -ErrorAction SilentlyContinue)
        foreach ($ent in $entityDevices) {
            $id = [string]$ent.DeviceID
            if (-not [string]::IsNullOrWhiteSpace($id)) {
                $entityMap[$id.ToUpperInvariant()] = $ent
            }
        }
    } catch {
        $entityDevices = @()
    }

    if (-not $signedOk -and -not $pnpOk -and $entityDevices.Count -eq 0) {
        Write-Result -Id 'drv_inventory' -Status 'fail' `
            -Summary 'Unable to query driver or PnP device inventory on this system' `
            -Data @{ filter = $Filter; drivers = @(); totalCount = 0; problemCount = 0; unsignedCount = 0; thirdPartyCount = 0; bootCriticalCount = 0 } `
            -Messages @('Win32_PnPSignedDriver, Get-PnpDevice, and Win32_PnPEntity queries all failed.') `
            -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    Write-Progress2 -Percent 70 -Text 'Building driver inventory'

    $allRecords = New-Object System.Collections.Generic.List[object]
    $seenIds = @{}

    foreach ($drv in $signedDrivers) {
        $devId = [string]$drv.DeviceID
        $idKey = if (-not [string]::IsNullOrWhiteSpace($devId)) { $devId.ToUpperInvariant() } else { '' }
        if ($idKey) { $seenIds[$idKey] = $true }

        $pnpDev = if ($idKey -and $pnpMap.ContainsKey($idKey)) { $pnpMap[$idKey] } else { $null }
        $pnpEnt = if ($idKey -and $entityMap.ContainsKey($idKey)) { $entityMap[$idKey] } else { $null }

        $deviceName = [string]$drv.DeviceName
        if ([string]::IsNullOrWhiteSpace($deviceName)) {
            $deviceName = [string]$drv.Description
        }
        if ([string]::IsNullOrWhiteSpace($deviceName) -and $null -ne $pnpDev) {
            $deviceName = [string]$pnpDev.FriendlyName
        }
        if ([string]::IsNullOrWhiteSpace($deviceName) -and $null -ne $pnpEnt) {
            $deviceName = [string]$pnpEnt.Name
        }
        if ([string]::IsNullOrWhiteSpace($deviceName)) {
            continue
        }

        $deviceClass = [string]$drv.DeviceClass
        if ([string]::IsNullOrWhiteSpace($deviceClass) -and $null -ne $pnpDev) {
            $deviceClass = [string]$pnpDev.Class
        }
        if ([string]::IsNullOrWhiteSpace($deviceClass) -and $null -ne $pnpEnt) {
            $deviceClass = [string]$pnpEnt.PNPClass
        }

        $hardwareId = [string]$drv.HardWareID
        if ([string]::IsNullOrWhiteSpace($hardwareId) -and $null -ne $pnpEnt -and $pnpEnt.HardwareID) {
            $hwArr = @($pnpEnt.HardwareID)
            if ($hwArr.Count -gt 0) { $hardwareId = [string]$hwArr[0] }
        }

        $status = ''
        if ($null -ne $pnpDev -and -not [string]::IsNullOrWhiteSpace([string]$pnpDev.Status)) {
            $status = [string]$pnpDev.Status
        } elseif ($null -ne $pnpEnt -and -not [string]::IsNullOrWhiteSpace([string]$pnpEnt.Status)) {
            $status = [string]$pnpEnt.Status
        } else {
            $status = 'Unknown'
        }

        $problemCode = ConvertTo-ProblemCodeInt -PnpEntity $pnpEnt -PnpDevice $pnpDev
        $infName = [string]$drv.InfName
        $isSigned = $false
        if ($null -ne $drv.IsSigned) {
            $isSigned = [bool]$drv.IsSigned
        }
        $signer = [string]$drv.Signer
        $isThirdParty = ($infName -like 'oem*.inf')
        $bootCritical = [bool]($deviceClass -match $bootCriticalPattern)

        $allRecords.Add([ordered]@{
            deviceName   = $deviceName
            deviceClass  = $deviceClass
            hardwareId   = $hardwareId
            provider     = [string]$drv.DriverProviderName
            version      = [string]$drv.DriverVersion
            driverDate   = ConvertTo-DriverDateString -Value $drv.DriverDate
            status       = $status
            problemCode  = $problemCode
            isSigned     = $isSigned
            signer       = $signer
            infName      = $infName
            isThirdParty = [bool]$isThirdParty
            bootCritical = $bootCritical
        })
    }

    # Include PnP devices missing from Win32_PnPSignedDriver (e.g., devices without installed drivers)
    if ($pnpOk) {
        foreach ($dev in $pnpDevices) {
            $id = [string]$dev.InstanceId
            if ([string]::IsNullOrWhiteSpace($id)) { continue }
            $idKey = $id.ToUpperInvariant()
            if ($seenIds.ContainsKey($idKey)) { continue }
            $seenIds[$idKey] = $true

            $pnpEnt = if ($entityMap.ContainsKey($idKey)) { $entityMap[$idKey] } else { $null }
            $problemCode = ConvertTo-ProblemCodeInt -PnpEntity $pnpEnt -PnpDevice $dev
            $status = if (-not [string]::IsNullOrWhiteSpace([string]$dev.Status)) { [string]$dev.Status } else { 'Unknown' }

            # Keep only currently present devices reporting actual problems (ignore phantom/disconnected code 45)
            if (-not $dev.Present) { continue }
            if ($problemCode -eq 45 -or ($problemCode -eq 0 -and $signedOk)) { continue }

            $deviceName = if (-not [string]::IsNullOrWhiteSpace([string]$dev.FriendlyName)) {
                [string]$dev.FriendlyName
            } elseif ($null -ne $pnpEnt -and -not [string]::IsNullOrWhiteSpace([string]$pnpEnt.Name)) {
                [string]$pnpEnt.Name
            } else {
                $id
            }

            $deviceClass = [string]$dev.Class
            if ([string]::IsNullOrWhiteSpace($deviceClass) -and $null -ne $pnpEnt) {
                $deviceClass = [string]$pnpEnt.PNPClass
            }

            $hardwareId = ''
            if ($null -ne $pnpEnt -and $pnpEnt.HardwareID) {
                $hwArr = @($pnpEnt.HardwareID)
                if ($hwArr.Count -gt 0) { $hardwareId = [string]$hwArr[0] }
            }

            $allRecords.Add([ordered]@{
                deviceName   = $deviceName
                deviceClass  = $deviceClass
                hardwareId   = $hardwareId
                provider     = [string]$dev.Manufacturer
                version      = ''
                driverDate   = ''
                status       = $status
                problemCode  = $problemCode
                isSigned     = $false
                signer       = ''
                infName      = ''
                isThirdParty = $false
                bootCritical = [bool]($deviceClass -match $bootCriticalPattern)
            })
        }
    }

    $allArr = @($allRecords.ToArray())
    $totalCount = $allArr.Count
    $problemCount = @($allArr | Where-Object { $_.problemCode -ne 0 }).Count
    $unsignedCount = @($allArr | Where-Object { -not $_.isSigned }).Count
    $thirdPartyCount = @($allArr | Where-Object { $_.isThirdParty }).Count
    $bootCriticalCount = @($allArr | Where-Object { $_.bootCritical }).Count

    $filtered = switch ($Filter) {
        'Problems'   { @($allArr | Where-Object { $_.problemCode -ne 0 }) }
        'ThirdParty' { @($allArr | Where-Object { $_.isThirdParty }) }
        'Unsigned'   { @($allArr | Where-Object { -not $_.isSigned }) }
        default      { $allArr }
    }

    $sorted = @($filtered | Sort-Object -Property @{
        Expression = { if ($_.problemCode -ne 0) { 0 } else { 1 } }
    }, @{ Expression = { $_.deviceClass } }, @{ Expression = { $_.deviceName } })

    $warnings = @()
    if (-not $signedOk) {
        $warnings += 'Win32_PnPSignedDriver unavailable; results built from PnP device fallback.'
    }
    if (-not $pnpOk) {
        $warnings += 'Get-PnpDevice cmdlet unavailable; status derived from Win32_PnPEntity.'
    }
    if ($problemCount -gt 0) {
        $warnings += "$problemCount device(s) reported a non-zero problem code."
    }
    if ($unsignedCount -gt 0) {
        $warnings += "$unsignedCount driver(s) reported as unsigned or missing signature metadata."
    }

    $overallStatus = if ($problemCount -gt 0 -or $unsignedCount -gt 0) { 'warn' } else { 'ok' }
    $summary = "$totalCount drivers ($thirdPartyCount third-party, $problemCount problem, $unsignedCount unsigned, $bootCriticalCount boot-critical) [Filter: $Filter -> $($sorted.Count)]"

    Write-Progress2 -Percent 100 -Text 'Driver inventory complete'
    Write-Result -Id 'drv_inventory' -Status $overallStatus -Summary $summary `
        -Data @{
            filter            = $Filter
            totalCount        = $totalCount
            problemCount      = $problemCount
            unsignedCount     = $unsignedCount
            thirdPartyCount   = $thirdPartyCount
            bootCriticalCount = $bootCriticalCount
            returnedCount     = $sorted.Count
            drivers           = @($sorted)
        } `
        -Messages @() `
        -Warnings @($warnings) `
        -Risk 'safe' `
        -NeedsAdmin $false
} catch {
    Write-Result -Id 'drv_inventory' -Status 'fail' -Summary 'Driver inventory query failed' `
        -Data @{ filter = $Filter; drivers = @(); totalCount = 0; problemCount = 0; unsignedCount = 0; thirdPartyCount = 0; bootCriticalCount = 0 } `
        -Messages @($_.Exception.Message) `
        -Risk 'safe' `
        -NeedsAdmin $false
}
exit 0
