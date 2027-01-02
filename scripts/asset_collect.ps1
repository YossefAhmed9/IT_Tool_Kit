$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

function Get-SafeAssetString {
    param(
        [AllowNull()]
        $Value,
        [switch]$IsUuid
    )
    if ($null -eq $Value) { return 'Unknown' }
    $s = ([string]$Value).Trim()
    if ([string]::IsNullOrWhiteSpace($s)) { return 'Unknown' }

    $lower = $s.ToLowerInvariant()
    $placeholders = @(
        'to be filled by o.e.m.',
        'to be filled by oem',
        'default string',
        'system serial number',
        'system product name',
        'system manufacturer',
        'chassis serial number',
        'base board serial number',
        'not specified',
        'not applicable',
        'none',
        'unknown',
        'o.e.m.',
        'oem',
        'n/a',
        'invalid',
        '0',
        'empty'
    )
    if ($placeholders -contains $lower) { return 'Unknown' }
    if ($IsUuid) {
        if ($lower -eq '00000000-0000-0000-0000-000000000000' -or
            $lower -eq 'ffffffff-ffff-ffff-ffff-ffffffffffff' -or
            $lower -match '^0+$' -or
            $lower -match '^f+$') {
            return 'Unknown'
        }
    }
    return $s
}

$warnings = @()

Write-Progress2 -Percent 5 -Text 'Collecting identity and hardware summary'

$computerName = 'Unknown'
if (-not [string]::IsNullOrWhiteSpace($env:COMPUTERNAME)) {
    $computerName = ([string]$env:COMPUTERNAME).Trim()
} else {
    try {
        $computerName = Get-SafeAssetString -Value ([Environment]::MachineName)
    } catch {
        $computerName = 'Unknown'
    }
}

$manufacturer = 'Unknown'
$model = 'Unknown'
$ramGb = 'Unknown'
$domainOrWorkgroup = 'Unknown'
$partOfDomain = $false
$cs = $null
try {
    $cs = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop
    if ($cs) {
        $manufacturer = Get-SafeAssetString -Value $cs.Manufacturer
        $model = Get-SafeAssetString -Value $cs.Model
        if ($null -ne $cs.PartOfDomain) {
            $partOfDomain = [bool]$cs.PartOfDomain
        }
        $rawDom = if ($partOfDomain) { $cs.Domain } else { $cs.Workgroup }
        $domainOrWorkgroup = Get-SafeAssetString -Value $rawDom
        if ($null -ne $cs.TotalPhysicalMemory -and [double]$cs.TotalPhysicalMemory -gt 0) {
            $ramGb = [Math]::Round([double]$cs.TotalPhysicalMemory / 1GB, 1)
        }
    }
} catch {
    $warnings += "Win32_ComputerSystem unavailable: $($_.Exception.Message)"
}

Write-Progress2 -Percent 15 -Text 'Collecting BIOS identifiers'

$serialNumber = 'Unknown'
try {
    $bios = Get-CimInstance -ClassName Win32_BIOS -ErrorAction Stop
    if ($bios) {
        $serialNumber = Get-SafeAssetString -Value $bios.SerialNumber
    }
} catch {
    $warnings += "Win32_BIOS unavailable: $($_.Exception.Message)"
}

$biosUuid = 'Unknown'
try {
    $csp = Get-CimInstance -ClassName Win32_ComputerSystemProduct -ErrorAction Stop
    if ($csp) {
        $biosUuid = Get-SafeAssetString -Value $csp.UUID -IsUuid
    }
} catch {
    $warnings += "Win32_ComputerSystemProduct unavailable: $($_.Exception.Message)"
}

Write-Progress2 -Percent 25 -Text 'Collecting CPU information'

$cpu = [ordered]@{
    name              = 'Unknown'
    cores             = 'Unknown'
    logicalProcessors = 'Unknown'
}
try {
    $procs = @(Get-CimInstance -ClassName Win32_Processor -ErrorAction Stop)
    if ($procs.Count -gt 0) {
        $cpuName = Get-SafeAssetString -Value $procs[0].Name
        $totalCores = 0
        $totalLogical = 0
        $hasCores = $false
        $hasLogical = $false
        foreach ($p in $procs) {
            if ($null -ne $p.NumberOfCores) {
                $totalCores += [int]$p.NumberOfCores
                $hasCores = $true
            }
            if ($null -ne $p.NumberOfLogicalProcessors) {
                $totalLogical += [int]$p.NumberOfLogicalProcessors
                $hasLogical = $true
            }
        }
        $cpu = [ordered]@{
            name              = $cpuName
            cores             = if ($hasCores) { $totalCores } else { 'Unknown' }
            logicalProcessors = if ($hasLogical) { $totalLogical } else { 'Unknown' }
        }
    }
} catch {
    $warnings += "Win32_Processor unavailable: $($_.Exception.Message)"
}

Write-Progress2 -Percent 35 -Text 'Collecting storage summary'

$storageSummary = @()
try {
    $drives = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=3' -ErrorAction Stop | Sort-Object -Property DeviceID)
    foreach ($d in $drives) {
        $driveLetter = Get-SafeAssetString -Value $d.DeviceID
        $label = if ($null -ne $d.VolumeName) { ([string]$d.VolumeName).Trim() } else { '' }
        $fileSystem = Get-SafeAssetString -Value $d.FileSystem
        $totalGb = 'Unknown'
        $freeGb = 'Unknown'
        $freePct = 'Unknown'
        if ($null -ne $d.Size -and [double]$d.Size -gt 0) {
            $sizeBytes = [double]$d.Size
            $freeBytes = if ($null -ne $d.FreeSpace -and [double]$d.FreeSpace -ge 0) { [double]$d.FreeSpace } else { 0.0 }
            $totalGb = [Math]::Round($sizeBytes / 1GB, 1)
            $freeGb = [Math]::Round($freeBytes / 1GB, 1)
            $freePct = [Math]::Round(($freeBytes / $sizeBytes) * 100.0, 1)
        }
        $storageSummary += [ordered]@{
            driveLetter = $driveLetter
            label       = $label
            totalGb     = $totalGb
            freeGb      = $freeGb
            freePct     = $freePct
            fileSystem  = $fileSystem
        }
    }
} catch {
    $warnings += "Win32_LogicalDisk unavailable: $($_.Exception.Message)"
}

Write-Progress2 -Percent 45 -Text 'Collecting GPU summary'

$gpus = @()
try {
    $videoControllers = @(Get-CimInstance -ClassName Win32_VideoController -ErrorAction Stop)
    foreach ($g in $videoControllers) {
        $ramMb = 'Unknown'
        if ($null -ne $g.AdapterRAM -and [double]$g.AdapterRAM -gt 0) {
            $ramMb = [Math]::Round([double]$g.AdapterRAM / 1MB, 0)
        }
        $gpus += [ordered]@{
            name          = Get-SafeAssetString -Value $g.Name
            driverVersion = Get-SafeAssetString -Value $g.DriverVersion
            adapterRamMb  = $ramMb
        }
    }
} catch {
    $warnings += "Win32_VideoController unavailable: $($_.Exception.Message)"
}

Write-Progress2 -Percent 55 -Text 'Collecting network adapters'

$networkAdapters = @()
try {
    $ipMap = @{}
    try {
        $ipv4s = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop)
        foreach ($ip in $ipv4s) {
            if ($null -eq $ip.InterfaceIndex) { continue }
            $addr = [string]$ip.IPAddress
            if ([string]::IsNullOrWhiteSpace($addr) -or $addr.StartsWith('127.')) { continue }
            $idx = [int]$ip.InterfaceIndex
            if (-not $ipMap.ContainsKey($idx)) {
                $ipMap[$idx] = @()
            }
            $ipMap[$idx] += $addr
        }
    } catch {
        $warnings += "Get-NetIPAddress unavailable: $($_.Exception.Message)"
    }

    $adapters = @(Get-NetAdapter -ErrorAction Stop | Sort-Object -Property Name)
    foreach ($nic in $adapters) {
        $ipv4 = ''
        if ($null -ne $nic.ifIndex -and $ipMap.ContainsKey([int]$nic.ifIndex)) {
            $ipv4 = ($ipMap[[int]$nic.ifIndex] -join ', ')
        }
        $networkAdapters += [ordered]@{
            name       = Get-SafeAssetString -Value $nic.Name
            status     = Get-SafeAssetString -Value $nic.Status
            macAddress = Get-SafeAssetString -Value $nic.MacAddress
            linkSpeed  = Get-SafeAssetString -Value $nic.LinkSpeed
            ipv4       = if ($ipv4) { $ipv4 } else { 'Unknown' }
        }
    }
} catch {
    $warnings += "Get-NetAdapter unavailable, falling back to WMI: $($_.Exception.Message)"
    try {
        $wmiNics = @(Get-CimInstance -ClassName Win32_NetworkAdapterConfiguration -Filter 'IPEnabled=True' -ErrorAction Stop)
        foreach ($wn in $wmiNics) {
            $v4 = ''
            if ($wn.IPAddress) {
                $v4List = @($wn.IPAddress | Where-Object { $_ -and $_ -match '^\d{1,3}(\.\d{1,3}){3}$' -and -not $_.StartsWith('127.') })
                $v4 = $v4List -join ', '
            }
            $networkAdapters += [ordered]@{
                name       = Get-SafeAssetString -Value $wn.Description
                status     = 'Up'
                macAddress = Get-SafeAssetString -Value $wn.MACAddress
                linkSpeed  = 'Unknown'
                ipv4       = if ($v4) { $v4 } else { 'Unknown' }
            }
        }
    } catch {
        $warnings += "Win32_NetworkAdapterConfiguration unavailable: $($_.Exception.Message)"
    }
}

Write-Progress2 -Percent 68 -Text 'Collecting OS and activation state'

$osEdition = 'Unknown'
$osVersion = 'Unknown'
$osBuild = 'Unknown'
$osArchitecture = 'Unknown'
$osCaption = 'Unknown'
try {
    $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
    if ($os) {
        $osVersion = Get-SafeAssetString -Value $os.Version
        $osBuild = Get-SafeAssetString -Value $os.BuildNumber
        $osArchitecture = Get-SafeAssetString -Value $os.OSArchitecture
        $osCaption = Get-SafeAssetString -Value $os.Caption
        if ($ramGb -eq 'Unknown' -and $null -ne $os.TotalVisibleMemorySize -and [double]$os.TotalVisibleMemorySize -gt 0) {
            $ramGb = [Math]::Round(([double]$os.TotalVisibleMemorySize * 1KB) / 1GB, 1)
        }
    }
} catch {
    $warnings += "Win32_OperatingSystem unavailable: $($_.Exception.Message)"
}

try {
    $cv = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction Stop
    if ($cv) {
        if ($cv.PSObject.Properties['EditionID'] -and -not [string]::IsNullOrWhiteSpace([string]$cv.EditionID)) {
            $osEdition = ([string]$cv.EditionID).Trim()
        } elseif ($cv.PSObject.Properties['ProductName'] -and -not [string]::IsNullOrWhiteSpace([string]$cv.ProductName)) {
            $osEdition = ([string]$cv.ProductName).Trim()
        }
    }
} catch {
    $warnings += "CurrentVersion registry unavailable: $($_.Exception.Message)"
}

$activationState = 'Unknown'
try {
    $lic = Get-CimInstance -ClassName SoftwareLicensingProduct -Filter "ApplicationID='55c92734-d682-4d71-983e-d6ec3f16059f' AND PartialProductKey IS NOT NULL" -ErrorAction Stop | Select-Object -First 1
    if ($null -ne $lic -and $null -ne $lic.LicenseStatus) {
        $ls = [int]$lic.LicenseStatus
        switch ($ls) {
            1 { $activationState = 'Licensed' }
            0 { $activationState = 'Unlicensed' }
            5 { $activationState = 'Unlicensed' }
            2 { $activationState = 'Grace' }
            3 { $activationState = 'Grace' }
            4 { $activationState = 'Grace' }
            6 { $activationState = 'Grace' }
            default { $activationState = 'Unknown' }
        }
    }
} catch {
    $warnings += "SoftwareLicensingProduct unavailable: $($_.Exception.Message)"
}

Write-Progress2 -Percent 80 -Text 'Counting installed applications'

$installedAppsCount = 'Unknown'
$appNames = @{}
$anyHiveOk = $false
$regPaths = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
foreach ($rp in $regPaths) {
    try {
        $items = @(Get-ItemProperty -Path $rp -ErrorAction SilentlyContinue)
        $anyHiveOk = $true
        foreach ($it in $items) {
            if ($null -eq $it) { continue }
            if (-not $it.PSObject.Properties['DisplayName']) { continue }
            $disp = [string]$it.DisplayName
            if ([string]::IsNullOrWhiteSpace($disp)) { continue }
            $key = $disp.Trim().ToLowerInvariant()
            if (-not $appNames.ContainsKey($key)) {
                $appNames[$key] = $true
            }
        }
    } catch {
        $warnings += "Uninstall registry query failed for ${rp}: $($_.Exception.Message)"
    }
}
if ($anyHiveOk) {
    $installedAppsCount = $appNames.Count
}

Write-Progress2 -Percent 90 -Text 'Checking PnP driver counts'

$driverCount = 'Unknown'
$problemDriverCount = 'Unknown'
try {
    $pnpDevices = @(Get-PnpDevice -ErrorAction Stop)
    $driverCount = $pnpDevices.Count
    $prob = 0
    foreach ($dev in $pnpDevices) {
        $st = if ($null -ne $dev.Status) { [string]$dev.Status } else { '' }
        $errCode = 0
        if ($dev.PSObject.Properties['ConfigManagerErrorCode'] -and $null -ne $dev.ConfigManagerErrorCode) {
            try { $errCode = [int]$dev.ConfigManagerErrorCode } catch { $errCode = 0 }
        }
        if ($st -eq 'Error' -or $st -eq 'Degraded' -or ($errCode -ne 0 -and $st -ne 'Unknown')) {
            $prob++
        }
    }
    $problemDriverCount = $prob
} catch {
    $warnings += "Get-PnpDevice unavailable, falling back to Win32_PnPSignedDriver: $($_.Exception.Message)"
    try {
        $signed = @(Get-CimInstance -ClassName Win32_PnPSignedDriver -ErrorAction Stop)
        $driverCount = $signed.Count
    } catch {
        $warnings += "Win32_PnPSignedDriver unavailable: $($_.Exception.Message)"
    }
}

$data = [ordered]@{
    collectedAt        = [DateTime]::UtcNow.ToString('o')
    computerName       = $computerName
    manufacturer       = $manufacturer
    model              = $model
    serialNumber       = $serialNumber
    biosUuid           = $biosUuid
    cpu                = $cpu
    ramGb              = $ramGb
    storageSummary     = @($storageSummary)
    gpus               = @($gpus)
    networkAdapters    = @($networkAdapters)
    osEdition          = $osEdition
    osCaption          = $osCaption
    osVersion          = $osVersion
    osBuild            = $osBuild
    osArchitecture     = $osArchitecture
    activationState    = $activationState
    installedAppsCount = $installedAppsCount
    driverCount        = $driverCount
    problemDriverCount = $problemDriverCount
    domainOrWorkgroup  = $domainOrWorkgroup
    partOfDomain       = [bool]$partOfDomain
}

$ramLabel = if ($ramGb -eq 'Unknown') { 'Unknown RAM' } else { "$ramGb GB RAM" }
$summary = "$computerName ($osEdition, $ramLabel, $installedAppsCount apps)"

Write-Progress2 -Percent 100 -Text 'Asset collection complete'
Write-Result -Id 'asset_collect' -Status 'ok' -Summary $summary -Data $data -Messages $warnings -Risk 'safe' -NeedsAdmin $false
exit 0
