param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [ValidateSet('Inspect', 'CheckWindowsUpdates', 'InspectPackage', 'LaunchCpuBiosUpdater', 'RebootToUefi', 'BackupGpuVbios', 'LaunchGpuBiosUpdater', 'OpenWindowsUpdate')]
    [string]$Operation = 'Inspect',
    [string]$PackagePath = '',
    [string]$FlasherPath = '',
    [int]$GpuIndex = 0,
    [string]$BackupDir = '',
    [switch]$ConfirmDangerous
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$SafeFlasherRegex = '^(nvflash64?|amdvbflash|atiflash)\.exe$'
$BlockedExtensions = @('.ps1', '.bat', '.cmd', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.hta', '.scr', '.com', '.pif', '.reg', '.lnk', '.dll', '.sys')
$CpuUpdaterExts = @('.exe', '.msi', '.cab')
$RawBiosExts = @('.rom', '.bin', '.cap', '.bio', '.fd')
$GpuUpdaterExts = @('.exe', '.rom', '.bin')

$SubVendorMap = @{
    '1043' = 'ASUS'
    '1462' = 'MSI'
    '1458' = 'Gigabyte'
    '3842' = 'EVGA'
    '19DA' = 'Zotac'
    '1DA2' = 'Sapphire'
    '1682' = 'XFX'
    '148C' = 'PowerColor'
    '196E' = 'PNY'
    '1028' = 'Dell'
    '103C' = 'HP'
    '17AA' = 'Lenovo'
    '10B0' = 'Gainward'
    '1569' = 'Palit'
    '1B4C' = 'Galax'
    '1771' = 'Inno3D'
    '10DE' = 'NVIDIA'
    '1002' = 'AMD'
    '8086' = 'Intel'
}

function Test-RawBiosExtension {
    param([string]$Ext)
    $e = ([string]$Ext).ToLowerInvariant()
    if ($RawBiosExts -contains $e) { return $true }
    if ($e -match '^\.f\d{1,3}$') { return $true }
    return $false
}

function Test-SafeBiosPath {
    param(
        [string]$RawPath,
        [switch]$MustExist
    )
    if ([string]::IsNullOrWhiteSpace($RawPath)) {
        return @{ ok = $false; error = 'Path is required.' }
    }
    if ($RawPath.Length -gt 500) {
        return @{ ok = $false; error = 'Path exceeds maximum length (500 characters).' }
    }
    if ($RawPath -match '[\x00-\x1F\x7F]') {
        return @{ ok = $false; error = 'Path contains invalid control characters.' }
    }
    $trimmed = $RawPath.Trim()
    if ($trimmed -match '^(\\\\|//)') {
        return @{ ok = $false; error = 'UNC paths are not allowed. Copy the file locally first.' }
    }
    if ($trimmed -match '(^|[\\/])\.\.([\\/]|$)') {
        return @{ ok = $false; error = 'Path traversal segments (..) are not allowed.' }
    }
    try {
        $resolved = [System.IO.Path]::GetFullPath($trimmed)
    } catch {
        return @{ ok = $false; error = "Invalid path: $($_.Exception.Message)" }
    }
    if ($resolved -match '^(\\\\|//)') {
        return @{ ok = $false; error = 'Resolved UNC path is not allowed.' }
    }
    if ($MustExist -and -not (Test-Path -LiteralPath $resolved -PathType Leaf)) {
        return @{ ok = $false; error = "File not found: $resolved" }
    }
    return @{ ok = $true; path = $resolved }
}

function Test-SafeBiosDir {
    param([string]$RawDir)
    if ([string]::IsNullOrWhiteSpace($RawDir)) {
        return @{ ok = $false; error = 'Directory path is required.' }
    }
    if ($RawDir.Length -gt 500 -or $RawDir -match '[\x00-\x1F\x7F]') {
        return @{ ok = $false; error = 'Invalid directory path.' }
    }
    $trimmed = $RawDir.Trim()
    if ($trimmed -match '^(\\\\|//)') {
        return @{ ok = $false; error = 'UNC backup directories are not allowed.' }
    }
    if ($trimmed -match '(^|[\\/])\.\.([\\/]|$)') {
        return @{ ok = $false; error = 'Path traversal segments (..) are not allowed.' }
    }
    try {
        $resolved = [System.IO.Path]::GetFullPath($trimmed)
    } catch {
        return @{ ok = $false; error = "Invalid directory path: $($_.Exception.Message)" }
    }
    return @{ ok = $true; path = $resolved }
}

function Convert-RegBytesToHexRev {
    param($RawValue)
    if ($null -eq $RawValue -or -not ($RawValue -is [byte[]])) { return '' }
    $bytes = [byte[]]$RawValue
    if ($bytes.Length -ge 8) {
        $high = [BitConverter]::ToUInt32($bytes, 4)
        if ($high -ne 0) {
            return ('0x{0:X8}' -f $high)
        }
    }
    if ($bytes.Length -ge 4) {
        $low = [BitConverter]::ToUInt32($bytes, 0)
        return ('0x{0:X8}' -f $low)
    }
    return ''
}

function Convert-BiosStringValue {
    param($RawValue)
    if ($null -eq $RawValue) { return '' }
    if ($RawValue -is [string]) { return $RawValue.Trim([char]0).Trim() }
    if ($RawValue -is [string[]]) {
        $joined = (@($RawValue) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) -join ' '
        return $joined.Trim([char]0).Trim()
    }
    if ($RawValue -is [byte[]]) {
        $bytes = [byte[]]$RawValue
        if ($bytes.Length -eq 0) { return '' }
        # Detect UTF-16LE (every second byte is 0 for ASCII-range VBIOS strings)
        $isUtf16 = $false
        if ($bytes.Length -ge 4 -and $bytes.Length % 2 -eq 0) {
            $zeroOdd = 0
            $pairs = [Math]::Min(8, [int]($bytes.Length / 2))
            for ($i = 0; $i -lt $pairs; $i++) {
                if ($bytes[($i * 2) + 1] -eq 0) { $zeroOdd++ }
            }
            if ($zeroOdd -ge [Math]::Max(2, [int]($pairs * 0.75))) { $isUtf16 = $true }
        }
        $text = if ($isUtf16) {
            [System.Text.Encoding]::Unicode.GetString($bytes)
        } else {
            [System.Text.Encoding]::ASCII.GetString($bytes)
        }
        return ($text -replace "`0", '').Trim()
    }
    return ([string]$RawValue).Trim()
}

function Get-FileTrustInfo {
    param([Parameter(Mandatory = $true)][string]$FilePath)
    $item = Get-Item -LiteralPath $FilePath -ErrorAction Stop
    $ext = ([string]$item.Extension).ToLowerInvariant()
    $sha256 = ''
    try {
        $sha256 = (Get-FileHash -LiteralPath $FilePath -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    } catch {}

    $kind = 'unknown'
    if ($ext -eq '.exe') { $kind = 'updater_exe' }
    elseif ($ext -eq '.msi') { $kind = 'updater_msi' }
    elseif ($ext -eq '.cab') { $kind = 'firmware_cab' }
    elseif (Test-RawBiosExtension -Ext $ext) { $kind = 'raw_rom_image' }

    $sigStatus = 'NotApplicable'
    $sigMessage = ''
    $publisher = ''
    $thumbprint = ''
    $trustState = 'Unknown'
    $warnings = @()

    if ($ext -in @('.exe', '.msi', '.cab')) {
        try {
            $sig = Get-AuthenticodeSignature -LiteralPath $FilePath -ErrorAction Stop
            $sigStatus = [string]$sig.Status
            $sigMessage = [string]$sig.StatusMessage
            if ($sig.SignerCertificate) {
                $publisher = [string]$sig.SignerCertificate.Subject
                $thumbprint = [string]$sig.SignerCertificate.Thumbprint
            }
            if ($sigStatus -eq 'Valid') {
                $trustState = 'Signed'
            } elseif ($sigStatus -in @('HashMismatch', 'NotTrusted', 'Incompatible')) {
                $trustState = 'Invalid'
                $warnings += "Authenticode signature is INVALID ($sigStatus): $sigMessage"
            } else {
                $trustState = 'Unknown'
                $warnings += "File is unsigned or signature could not be verified ($sigStatus)."
            }
        } catch {
            $sigStatus = 'Unknown'
            $trustState = 'Unknown'
            $warnings += "Could not read Authenticode signature: $($_.Exception.Message)"
        }
    } elseif ($kind -eq 'raw_rom_image') {
        $sigStatus = 'RawImage'
        $trustState = 'Unknown'
        $warnings += 'Raw BIOS/VBIOS image files are not Authenticode-signed. Verify the SHA-256 hash against the official OEM or TechPowerUp source before flashing.'
    }

    if ($item.Length -eq 0) {
        $warnings += 'File is empty (0 bytes).'
    }

    return [ordered]@{
        path            = $FilePath
        fileName        = [string]$item.Name
        extension       = $ext
        packageKind     = $kind
        bytes           = [int64]$item.Length
        modifiedAt      = $item.LastWriteTimeUtc.ToString('o')
        sha256          = $sha256
        signatureStatus = $sigStatus
        signatureMsg    = $sigMessage
        publisher       = $publisher
        thumbprint      = $thumbprint
        trustState      = $trustState
        warnings        = @($warnings)
    }
}

function Get-PreflightInfo {
    $isAdmin = Test-IsAdmin

    # Power / battery
    $hasBattery = $false
    $onAcPower = $true
    $chargePct = $null
    try {
        $bats = @(Get-CimInstance -ClassName Win32_Battery -ErrorAction Stop)
        if ($bats.Count -gt 0) {
            $hasBattery = $true
            $b = $bats[0]
            if ($null -ne $b.EstimatedChargeRemaining) {
                $chargePct = [int]$b.EstimatedChargeRemaining
            }
            # Win32_Battery.BatteryStatus: 2=AC/Charging/Full, 6=Charging, 7=Charging+High, 8=Charging+Low, 9=Charging+Crit, 11=PartiallyCharged
            $bs = [int]$b.BatteryStatus
            $onAcPower = ($bs -in @(2, 6, 7, 8, 9, 11))
            if (-not $onAcPower) {
                try {
                    $ps = Get-CimInstance -Namespace 'root/wmi' -ClassName 'BatteryStatus' -ErrorAction SilentlyContinue | Select-Object -First 1
                    if ($ps -and $ps.PowerOnline -eq $true) { $onAcPower = $true }
                } catch {}
            }
        }
    } catch {}

    # BitLocker C:
    $bitlocker = [ordered]@{
        mountPoint       = 'C:'
        status           = 'unknown_needs_admin'
        protectionStatus = 'Unknown'
        volumeStatus     = 'Unknown'
    }
    if ($isAdmin) {
        try {
            $bv = Get-BitLockerVolume -MountPoint 'C:' -ErrorAction Stop
            $prot = [string]$bv.ProtectionStatus
            $bitlocker.protectionStatus = $prot
            $bitlocker.volumeStatus = [string]$bv.VolumeStatus
            if ($prot -eq 'On') { $bitlocker.status = 'active' }
            elseif ($prot -eq 'Off' -and [string]$bv.VolumeStatus -eq 'FullyDecrypted') { $bitlocker.status = 'not_encrypted' }
            else { $bitlocker.status = 'suspended' }
        } catch {
            if (Get-Command -Name 'manage-bde' -ErrorAction SilentlyContinue) {
                $prevEap = $ErrorActionPreference
                try {
                    $ErrorActionPreference = 'Continue'
                    $bde = ((& manage-bde -status C: 2>&1) | Out-String)
                    if ($bde -match 'Protection Status:\s*Protection On') {
                        $bitlocker.status = 'active'
                        $bitlocker.protectionStatus = 'On'
                    } elseif ($bde -match 'Conversion Status:\s*Fully Decrypted') {
                        $bitlocker.status = 'not_encrypted'
                        $bitlocker.protectionStatus = 'Off'
                    } elseif ($bde -match 'Protection Status:\s*Protection Off') {
                        $bitlocker.status = 'suspended'
                        $bitlocker.protectionStatus = 'Off'
                    }
                } catch {} finally {
                    $ErrorActionPreference = $prevEap
                }
            }
        }
    }

    # Pending reboot
    $pendingReboot = $false
    try {
        if (Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') {
            $pendingReboot = $true
        } elseif (Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired') {
            $pendingReboot = $true
        } else {
            $sm = Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name 'PendingFileRenameOperations' -ErrorAction SilentlyContinue
            if ($sm -and $sm.PendingFileRenameOperations) { $pendingReboot = $true }
        }
    } catch {}

    # Free space on C:
    $cFreeGb = 0
    try {
        $vol = Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DeviceID='C:'" -ErrorAction SilentlyContinue
        if ($vol -and $vol.FreeSpace) {
            $cFreeGb = [Math]::Round(([double]$vol.FreeSpace) / 1GB, 1)
        }
    } catch {}

    return [ordered]@{
        isAdmin       = [bool]$isAdmin
        power         = [ordered]@{
            hasBattery    = [bool]$hasBattery
            onAcPower     = [bool]$onAcPower
            chargePercent = $chargePct
        }
        bitlocker     = $bitlocker
        pendingReboot = [bool]$pendingReboot
        cFreeGb       = $cFreeGb
    }
}

function Find-GpuFlashers {
    $names = @('nvflash64.exe', 'nvflash.exe', 'amdvbflash.exe', 'atiflash.exe')
    $found = @()
    $seen = @{}
    $tkRoot = Get-ToolkitRoot
    $searchDirs = @(
        (Join-Path $tkRoot 'tools'),
        (Join-Path (Split-Path -Parent $tkRoot) 'tools')
    )
    if ($env:PORTABLE_EXECUTABLE_DIR) {
        $searchDirs += (Join-Path $env:PORTABLE_EXECUTABLE_DIR 'tools')
    }

    foreach ($n in $names) {
        try {
            $cmd = Get-Command -Name $n -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($cmd -and $cmd.Source) {
                $key = $cmd.Source.ToLowerInvariant()
                if (-not $seen.ContainsKey($key)) {
                    $seen[$key] = $true
                    $vendor = if ($n -like 'nvflash*') { 'NVIDIA' } else { 'AMD' }
                    $found += [ordered]@{ name = $n; vendor = $vendor; path = [string]$cmd.Source; source = 'PATH' }
                }
            }
        } catch {}

        foreach ($d in $searchDirs) {
            if ([string]::IsNullOrWhiteSpace($d)) { continue }
            $cand = Join-Path $d $n
            if (Test-Path -LiteralPath $cand -PathType Leaf) {
                $key = $cand.ToLowerInvariant()
                if (-not $seen.ContainsKey($key)) {
                    $seen[$key] = $true
                    $vendor = if ($n -like 'nvflash*') { 'NVIDIA' } else { 'AMD' }
                    $found += [ordered]@{ name = $n; vendor = $vendor; path = $cand; source = 'tools' }
                }
            }
        }
    }
    return @($found)
}

function Find-OemUpdaters {
    $candidates = @(
        @{ id = 'dell_dcu'; name = 'Dell Command | Update'; paths = @('C:\Program Files (x86)\Dell\CommandUpdate\dcu-cli.exe', 'C:\Program Files\Dell\CommandUpdate\dcu-cli.exe') },
        @{ id = 'lenovo_tvsu'; name = 'Lenovo System Update'; paths = @('C:\Program Files (x86)\Lenovo\System Update\tvsu.exe', 'C:\Program Files\Lenovo\System Update\tvsu.exe') },
        @{ id = 'hp_ia'; name = 'HP Image Assistant'; paths = @('C:\SWSetup\HPImageAssistant\HPImageAssistant.exe', 'C:\Program Files\HP\HPIA\HPImageAssistant.exe') },
        @{ id = 'intel_dsa'; name = 'Intel Driver & Support Assistant'; paths = @('C:\Program Files (x86)\Intel\Driver and Support Assistant\DSATray.exe') }
    )
    $found = @()
    foreach ($c in $candidates) {
        foreach ($p in $c.paths) {
            if (Test-Path -LiteralPath $p -PathType Leaf) {
                $found += [ordered]@{ id = $c.id; name = $c.name; path = $p }
                break
            }
        }
    }
    return @($found)
}

function Get-GpuInventory {
    # Query Display class registry entries for BiosString & qwMemorySize
    $regGpus = @()
    $classPath = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'
    try {
        $subKeys = @(Get-ChildItem -LiteralPath $classPath -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\d{4}$' })
        foreach ($sk in $subKeys) {
            try {
                $props = Get-ItemProperty -LiteralPath $sk.PSPath -ErrorAction SilentlyContinue
                if (-not $props) { continue }
                $vbios = Convert-BiosStringValue -RawValue $props.'HardwareInformation.BiosString'
                $qwMem = $props.'HardwareInformation.qwMemorySize'
                $vramMb = 0
                if ($null -ne $qwMem) {
                    try { $vramMb = [Math]::Round(([double]$qwMem) / 1MB, 0) } catch {}
                }
                $regGpus += [ordered]@{
                    driverDesc       = [string]$props.DriverDesc
                    matchingDeviceId = [string]$props.MatchingDeviceId
                    vbiosString      = $vbios
                    vramMb           = $vramMb
                    driverVersion    = [string]$props.DriverVersion
                    driverDate       = [string]$props.DriverDate
                }
            } catch {}
        }
    } catch {}

    # Query nvidia-smi if available
    $nvRows = @()
    try {
        $smi = Get-Command -Name 'nvidia-smi' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($smi) {
            $prevEap = $ErrorActionPreference
            try {
                $ErrorActionPreference = 'Continue'
                $lines = @(& $smi.Source --query-gpu=index,name,vbios_version,pci.bus_id,pci.sub_device_id,driver_version,memory.total --format=csv,noheader,nounits 2>$null)
                foreach ($line in $lines) {
                    $s = ([string]$line).Trim()
                    if ([string]::IsNullOrWhiteSpace($s)) { continue }
                    $parts = $s -split ','
                    if ($parts.Count -ge 7) {
                        $nvRows += [ordered]@{
                            nvidiaIndex   = [int]($parts[0].Trim())
                            name          = $parts[1].Trim()
                            vbiosVersion  = $parts[2].Trim()
                            pciBusId      = $parts[3].Trim()
                            subDeviceId   = $parts[4].Trim()
                            driverVersion = $parts[5].Trim()
                            memoryMb      = [int]($parts[6].Trim())
                        }
                    }
                }
            } catch {} finally {
                $ErrorActionPreference = $prevEap
            }
        }
    } catch {}

    $cimGpus = @()
    try {
        $cimGpus = @(Get-CimInstance -ClassName Win32_VideoController -ErrorAction SilentlyContinue)
    } catch {}

    $gpus = @()
    $idx = 0
    $nvUsed = @{}
    foreach ($g in $cimGpus) {
        $name = [string]$g.Name
        $pnpId = [string]$g.PNPDeviceID
        $drvVer = [string]$g.DriverVersion
        $drvDate = ''
        if ($g.DriverDate) {
            try { $drvDate = ([datetime]$g.DriverDate).ToString('yyyy-MM-dd') } catch {}
        }

        $venId = ''
        $devId = ''
        $subsys = ''
        $rev = ''
        if ($pnpId -match 'VEN_([0-9A-Fa-f]{4})') { $venId = $Matches[1].ToUpperInvariant() }
        if ($pnpId -match 'DEV_([0-9A-Fa-f]{4})') { $devId = $Matches[1].ToUpperInvariant() }
        if ($pnpId -match 'SUBSYS_([0-9A-Fa-f]{8})') { $subsys = $Matches[1].ToUpperInvariant() }
        if ($pnpId -match 'REV_([0-9A-Fa-f]{2})') { $rev = $Matches[1].ToUpperInvariant() }

        $vendor = 'Other'
        if ($venId -eq '10DE' -or $name -match '\bNVIDIA\b') { $vendor = 'NVIDIA' }
        elseif ($venId -eq '1002' -or $name -match '\bAMD\b|\bRadeon\b|\bATI\b') { $vendor = 'AMD' }
        elseif ($venId -eq '8086' -or $name -match '\bIntel\b') { $vendor = 'Intel' }
        elseif ($name -match 'Microsoft Basic|Standard VGA') { $vendor = 'Microsoft Basic' }

        $boardPartner = ''
        if ($subsys.Length -eq 8) {
            $subVendor = $subsys.Substring(4, 4).ToUpperInvariant()
            if ($SubVendorMap.ContainsKey($subVendor)) {
                $boardPartner = $SubVendorMap[$subVendor]
            }
        }
        if (-not $boardPartner) { $boardPartner = $vendor }

        $isIntegrated = $false
        if ($vendor -eq 'Microsoft Basic') {
            $isIntegrated = $true
        } elseif ($vendor -eq 'Intel' -and $name -notmatch '\bArc\b') {
            $isIntegrated = $true
        } elseif ($vendor -eq 'AMD' -and ($name -match 'Radeon\(TM\)\s+Graphics$|\bRadeon\s+Graphics\b|\bVega\s+\d+\b|\b7[68]0M\b|\b6[68]0M\b|\bRadeon\s+R[2-7]\s+Graphics\b')) {
            $isIntegrated = $true
        }

        $vbiosVer = ''
        $vramMb = 0
        if ($g.AdapterRAM -and $g.AdapterRAM -gt 0) {
            $vramMb = [Math]::Round(([double]$g.AdapterRAM) / 1MB, 0)
        }
        $nvidiaIdx = $null

        # Match registry entry
        $regMatch = $null
        foreach ($rg in $regGpus) {
            if ($rg.driverDesc -and $rg.driverDesc.Equals($name, [System.StringComparison]::OrdinalIgnoreCase)) {
                $regMatch = $rg
                break
            }
            if ($venId -and $devId -and $rg.matchingDeviceId -and $rg.matchingDeviceId.ToUpperInvariant().Contains("VEN_$venId&DEV_$devId")) {
                $regMatch = $rg
                break
            }
        }
        if ($regMatch) {
            if ($regMatch.vbiosString) { $vbiosVer = $regMatch.vbiosString }
            if ($regMatch.vramMb -gt $vramMb) { $vramMb = $regMatch.vramMb }
        }

        # Match nvidia-smi row for accurate VBIOS and VRAM
        if ($vendor -eq 'NVIDIA' -and $nvRows.Count -gt 0) {
            $matchedNv = $null
            foreach ($nv in $nvRows) {
                if ($nvUsed.ContainsKey($nv.nvidiaIndex)) { continue }
                if ($nv.name -and $name.ToLowerInvariant().Contains($nv.name.ToLowerInvariant())) {
                    $matchedNv = $nv
                    break
                }
            }
            if ($null -eq $matchedNv) {
                foreach ($nv in $nvRows) {
                    if (-not $nvUsed.ContainsKey($nv.nvidiaIndex)) {
                        $matchedNv = $nv
                        break
                    }
                }
            }
            if ($null -ne $matchedNv) {
                $nvUsed[$matchedNv.nvidiaIndex] = $true
                $nvidiaIdx = $matchedNv.nvidiaIndex
                if ($matchedNv.vbiosVersion) { $vbiosVer = $matchedNv.vbiosVersion }
                if ($matchedNv.memoryMb -gt 0) { $vramMb = $matchedNv.memoryMb }
            }
        }

        $gpus += [ordered]@{
            index          = $idx
            nvidiaIndex    = $nvidiaIdx
            name           = $name
            vendor         = $vendor
            boardPartner   = $boardPartner
            isIntegrated   = [bool]$isIntegrated
            vbiosVersion   = $vbiosVer
            pciVendorId    = $venId
            pciDeviceId    = $devId
            pciSubsysId    = $subsys
            pciRev         = $rev
            pnpDeviceId    = $pnpId
            driverVersion  = $drvVer
            driverDate     = $drvDate
            vramMb         = [int]$vramMb
            status         = [string]$g.Status
        }
        $idx++
    }
    return @($gpus)
}

function Get-VendorLinks {
    param(
        [string]$SysMfg,
        [string]$BoardMfg,
        [string]$CpuMfg,
        [object[]]$Gpus
    )
    $cpuLinks = @()
    $combinedSys = "$SysMfg $BoardMfg".ToLowerInvariant()
    if ($combinedSys -match 'dell') {
        $cpuLinks += [ordered]@{ label = 'Dell Support & BIOS Downloads'; url = 'https://www.dell.com/support/home/en-us?app=drivers' }
    } elseif ($combinedSys -match 'lenovo') {
        $cpuLinks += [ordered]@{ label = 'Lenovo PC Support & BIOS'; url = 'https://pcsupport.lenovo.com/' }
    } elseif ($combinedSys -match '\bhp\b|hewlett') {
        $cpuLinks += [ordered]@{ label = 'HP Software & BIOS Downloads'; url = 'https://support.hp.com/us-en/drivers' }
    } elseif ($combinedSys -match 'asus') {
        $cpuLinks += [ordered]@{ label = 'ASUS Motherboard / BIOS Support'; url = 'https://www.asus.com/support/download-center/' }
    } elseif ($combinedSys -match 'msi|micro-star') {
        $cpuLinks += [ordered]@{ label = 'MSI BIOS & Drivers Support'; url = 'https://www.msi.com/support/download' }
    } elseif ($combinedSys -match 'gigabyte') {
        $cpuLinks += [ordered]@{ label = 'Gigabyte Support & BIOS'; url = 'https://www.gigabyte.com/Support/Consumer/Download' }
    } elseif ($combinedSys -match 'asrock') {
        $cpuLinks += [ordered]@{ label = 'ASRock Support & BIOS'; url = 'https://www.asrock.com/support/index.asp' }
    } else {
        $cpuLinks += [ordered]@{ label = 'Dell Support'; url = 'https://www.dell.com/support/home/en-us?app=drivers' }
        $cpuLinks += [ordered]@{ label = 'Lenovo Support'; url = 'https://pcsupport.lenovo.com/' }
        $cpuLinks += [ordered]@{ label = 'HP Support'; url = 'https://support.hp.com/us-en/drivers' }
    }

    if ($CpuMfg -match 'Intel') {
        $cpuLinks += [ordered]@{ label = 'Intel Driver & Support Assistant'; url = 'https://www.intel.com/content/www/us/en/support/detect.html' }
    } elseif ($CpuMfg -match 'AMD') {
        $cpuLinks += [ordered]@{ label = 'AMD Chipset & Support'; url = 'https://www.amd.com/en/support/download/drivers.html' }
    }

    $gpuLinks = @()
    $vendorSet = @{}
    foreach ($g in @($Gpus)) {
        if ($g.vendor) { $vendorSet[$g.vendor.ToLowerInvariant()] = $true }
    }
    if ($vendorSet.ContainsKey('nvidia') -or $vendorSet.Count -eq 0) {
        $gpuLinks += [ordered]@{ label = 'NVIDIA Firmware Updates'; url = 'https://www.nvidia.com/en-us/drivers/' }
        $gpuLinks += [ordered]@{ label = 'NVFlash (TechPowerUp)'; url = 'https://www.techpowerup.com/download/nvidia-nvflash/' }
    }
    if ($vendorSet.ContainsKey('amd') -or $vendorSet.Count -eq 0) {
        $gpuLinks += [ordered]@{ label = 'AMD Graphics & Firmware Support'; url = 'https://www.amd.com/en/support/download/drivers.html' }
        $gpuLinks += [ordered]@{ label = 'AMDVBFlash (TechPowerUp)'; url = 'https://www.techpowerup.com/download/ati-atiflash/' }
    }
    if ($vendorSet.ContainsKey('intel')) {
        $gpuLinks += [ordered]@{ label = 'Intel Arc / Graphics Support'; url = 'https://www.intel.com/content/www/us/en/support/products/80939/graphics.html' }
    }
    $gpuLinks += [ordered]@{ label = 'TechPowerUp Verified VBIOS Collection'; url = 'https://www.techpowerup.com/vgabios/' }

    return @{
        cpuBiosLinks = @($cpuLinks)
        gpuBiosLinks = @($gpuLinks)
    }
}

function Get-FirmwareMode {
    try {
        $prop = Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control' -Name 'PEFirmwareType' -ErrorAction SilentlyContinue
        if ($null -ne $prop) {
            if ([int]$prop.PEFirmwareType -eq 2) { return 'UEFI' }
            if ([int]$prop.PEFirmwareType -eq 1) { return 'Legacy' }
        }
    } catch {}
    return 'Unknown'
}

function Get-FullInspection {
    $cpuObj = Get-CimInstance -ClassName Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
    $biosObj = Get-CimInstance -ClassName Win32_BIOS -ErrorAction SilentlyContinue | Select-Object -First 1
    $boardObj = Get-CimInstance -ClassName Win32_BaseBoard -ErrorAction SilentlyContinue | Select-Object -First 1
    $csObj = Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction SilentlyContinue | Select-Object -First 1

    $microcodeRev = ''
    try {
        $cp0 = Get-ItemProperty -LiteralPath 'HKLM:\HARDWARE\DESCRIPTION\System\CentralProcessor\0' -Name 'Update Revision' -ErrorAction SilentlyContinue
        if ($cp0 -and $cp0.'Update Revision') {
            $microcodeRev = Convert-RegBytesToHexRev -RawValue $cp0.'Update Revision'
        }
    } catch {}

    $biosDateStr = ''
    $biosAgeYears = 0
    if ($biosObj -and $biosObj.ReleaseDate) {
        try {
            $dt = [datetime]$biosObj.ReleaseDate
            $biosDateStr = $dt.ToString('yyyy-MM-dd')
            $biosAgeYears = [Math]::Round(((Get-Date) - $dt).TotalDays / 365.25, 1)
        } catch {}
    }

    $fwMode = Get-FirmwareMode
    $secureBoot = 'Unknown'
    if ($fwMode -eq 'UEFI') {
        try {
            $sb = Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\SecureBoot\State' -Name 'UEFISecureBootEnabled' -ErrorAction SilentlyContinue
            if ($null -ne $sb) {
                $secureBoot = if ([int]$sb.UEFISecureBootEnabled -eq 1) { 'Enabled' } else { 'Disabled' }
            }
        } catch {}
    }

    $tpmInfo = [ordered]@{ present = $false; enabled = $false; version = '' }
    try {
        $tpm = Get-CimInstance -Namespace 'root\cimv2\security\microsofttpm' -ClassName Win32_Tpm -ErrorAction Stop | Select-Object -First 1
        if ($tpm) {
            $tpmInfo.present = $true
            $tpmInfo.enabled = [bool]$tpm.IsEnabled_InitialValue
            $tpmInfo.version = [string]$tpm.SpecVersion
        }
    } catch {}

    # ESRT / UEFI Firmware PnP resources
    $esrt = @()
    try {
        $fwDevs = @(Get-CimInstance -ClassName Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object {
            $_.PNPClass -eq 'Firmware' -or $_.DeviceID -like 'UEFI\RES_*'
        })
        if ($fwDevs.Count -gt 0) {
            $fwDrivers = @{}
            try {
                $signed = @(Get-CimInstance -ClassName Win32_PnPSignedDriver -ErrorAction SilentlyContinue | Where-Object {
                    $_.DeviceClass -eq 'FIRMWARE' -or $_.DeviceID -like 'UEFI\RES_*'
                })
                foreach ($sd in $signed) {
                    if ($sd.DeviceID) { $fwDrivers[$sd.DeviceID.ToUpperInvariant()] = $sd }
                }
            } catch {}
            foreach ($fd in $fwDevs) {
                $key = ([string]$fd.DeviceID).ToUpperInvariant()
                $sd = if ($fwDrivers.ContainsKey($key)) { $fwDrivers[$key] } else { $null }
                $drvDate = ''
                if ($sd -and $sd.DriverDate) {
                    try { $drvDate = ([datetime]$sd.DriverDate).ToString('yyyy-MM-dd') } catch {}
                }
                $esrt += [ordered]@{
                    name          = [string]$fd.Name
                    deviceId      = [string]$fd.DeviceID
                    status        = [string]$fd.Status
                    driverVersion = if ($sd) { [string]$sd.DriverVersion } else { '' }
                    driverDate    = $drvDate
                    provider      = if ($sd) { [string]$sd.DriverProviderName } else { '' }
                }
            }
        }
    } catch {}

    $gpus = @(Get-GpuInventory)
    $flashers = @(Find-GpuFlashers)
    $oemUpdaters = @(Find-OemUpdaters)
    $preflight = Get-PreflightInfo
    $links = Get-VendorLinks -SysMfg ([string]$csObj.Manufacturer) -BoardMfg ([string]$boardObj.Manufacturer) -CpuMfg ([string]$cpuObj.Manufacturer) -Gpus $gpus

    return [ordered]@{
        cpu = [ordered]@{
            name              = [string]$cpuObj.Name
            manufacturer      = [string]$cpuObj.Manufacturer
            caption           = [string]$cpuObj.Caption
            cores             = [int]$cpuObj.NumberOfCores
            logicalProcessors = [int]$cpuObj.NumberOfLogicalProcessors
            maxClockMhz       = [int]$cpuObj.MaxClockSpeed
            socket            = [string]$cpuObj.SocketDesignation
            microcodeRevision = $microcodeRev
        }
        system = [ordered]@{
            manufacturer = [string]$csObj.Manufacturer
            model        = [string]$csObj.Model
            systemFamily = [string]$csObj.SystemFamily
            boardMfg     = [string]$boardObj.Manufacturer
            boardProduct = [string]$boardObj.Product
            boardVersion = [string]$boardObj.Version
            boardSerial  = [string]$boardObj.SerialNumber
            biosMfg      = [string]$biosObj.Manufacturer
            smbiosVer    = [string]$biosObj.SMBIOSBIOSVersion
            biosVersion  = [string]$biosObj.Version
            biosDate     = $biosDateStr
            biosAgeYears = $biosAgeYears
            serialNumber = [string]$biosObj.SerialNumber
            firmwareMode = $fwMode
            secureBoot   = $secureBoot
            tpm          = $tpmInfo
        }
        esrt         = @($esrt)
        oemUpdaters  = @($oemUpdaters)
        gpus         = @($gpus)
        flashers     = @($flashers)
        preflight    = $preflight
        cpuBiosLinks = @($links.cpuBiosLinks)
        gpuBiosLinks = @($links.gpuBiosLinks)
    }
}

try {
    if ($Mode -eq 'Undo') {
        Write-Result -Id 'pkg_bios_firmware' -Status 'unsupported' `
            -Summary 'BIOS/VBIOS firmware updates cannot be auto-undone. Restore using a saved .rom backup or OEM recovery.' `
            -Data @{ mode = $Mode; operation = $Operation } `
            -Messages @('Firmware flashing writes directly to non-volatile flash memory.') `
            -Risk 'destructive' -NeedsAdmin $false
        exit 0
    }

    if ($GpuIndex -lt 0 -or $GpuIndex -gt 15) {
        Write-Result -Id 'pkg_bios_firmware' -Status 'error' -Summary "Invalid GpuIndex: $GpuIndex (expected 0..15)." `
            -Data @{ badArgs = $true; gpuIndex = $GpuIndex } -Messages @() -Risk 'destructive' -NeedsAdmin $false
        exit 0
    }

    switch ($Operation) {
        'Inspect' {
            Write-Progress2 -Percent 25 -Text 'Reading CPU, motherboard BIOS, and microcode'
            $info = Get-FullInspection
            Write-Progress2 -Percent 100 -Text "Inspected BIOS ($($info.system.smbiosVer)) and $($info.gpus.Count) GPU(s)"
            Write-Result -Id 'pkg_bios_firmware' -Status 'ok' `
                -Summary "BIOS $($info.system.smbiosVer) ($($info.system.firmwareMode)) | CPU microcode $($info.cpu.microcodeRevision) | $($info.gpus.Count) GPU(s)" `
                -Data $info -Messages @() -Risk 'safe' -NeedsAdmin $false
            exit 0
        }

        'CheckWindowsUpdates' {
            Write-Progress2 -Percent 20 -Text 'Querying Windows Update for firmware and display drivers'
            $firmwareUpdates = @()
            $displayDriverUpdates = @()
            try {
                $session = New-Object -ComObject 'Microsoft.Update.Session'
                $searcher = $session.CreateUpdateSearcher()
                $result = $searcher.Search("IsInstalled=0 and Type='Driver' and IsHidden=0")
                foreach ($u in @($result.Updates)) {
                    $title = [string]$u.Title
                    $cls = ''
                    try { $cls = [string]$u.DriverClass } catch {}
                    $mfg = ''
                    try { $mfg = [string]$u.DriverManufacturer } catch {}
                    $ver = ''
                    try { $ver = [string]$u.DriverVerDate } catch {}
                    $entry = [ordered]@{
                        title        = $title
                        driverClass  = $cls
                        manufacturer = $mfg
                        driverDate   = $ver
                        isDownloaded = [bool]$u.IsDownloaded
                    }
                    if ("$title $cls" -match 'Firmware|BIOS|UEFI|System Firmware|Microcode') {
                        $firmwareUpdates += $entry
                    } elseif ("$title $cls" -match 'Display|Graphics|NVIDIA|AMD|Radeon|Intel.*Graphics') {
                        $displayDriverUpdates += $entry
                    }
                }
                Write-Progress2 -Percent 100 -Text "Found $($firmwareUpdates.Count) firmware and $($displayDriverUpdates.Count) display update(s)"
                Write-Result -Id 'pkg_bios_firmware' -Status 'ok' `
                    -Summary "Windows Update: $($firmwareUpdates.Count) firmware/BIOS update(s), $($displayDriverUpdates.Count) display driver update(s)." `
                    -Data @{ firmwareUpdates = @($firmwareUpdates); displayDriverUpdates = @($displayDriverUpdates) } `
                    -Messages @() -Risk 'safe' -NeedsAdmin $false
            } catch {
                Write-Result -Id 'pkg_bios_firmware' -Status 'warn' `
                    -Summary "Could not query Windows Update (offline or blocked): $($_.Exception.Message)" `
                    -Data @{ firmwareUpdates = @(); displayDriverUpdates = @(); error = $_.Exception.Message } `
                    -Messages @('Check internet connectivity or open Windows Update > Optional Updates manually.') `
                    -Risk 'safe' -NeedsAdmin $false
            }
            exit 0
        }

        'OpenWindowsUpdate' {
            if ($Mode -eq 'Preview') {
                Write-Result -Id 'pkg_bios_firmware' -Status 'ok' `
                    -Summary 'Preview: Open ms-settings:windowsupdate-optionalupdates' `
                    -Data @{ preview = $true; uri = 'ms-settings:windowsupdate-optionalupdates' } `
                    -Messages @() -Risk 'safe' -NeedsAdmin $false
                exit 0
            }
            Start-Process -FilePath 'ms-settings:windowsupdate-optionalupdates'
            Write-Result -Id 'pkg_bios_firmware' -Status 'ok' `
                -Summary 'Opened Windows Update Optional Updates.' `
                -Data @{ uri = 'ms-settings:windowsupdate-optionalupdates' } `
                -Messages @() -Changed @((Write-Change -Type 'ui' -Target 'ms-settings:windowsupdate-optionalupdates' -Before 'closed' -After 'opened')) `
                -Risk 'safe' -NeedsAdmin $false
            exit 0
        }

        'InspectPackage' {
            $check = Test-SafeBiosPath -RawPath $PackagePath -MustExist
            if (-not $check.ok) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' -Summary $check.error `
                    -Data @{ badArgs = $true; packagePath = $PackagePath } -Messages @() -Risk 'safe' -NeedsAdmin $false
                exit 0
            }
            $ext = ([System.IO.Path]::GetExtension($check.path)).ToLowerInvariant()
            if ($BlockedExtensions -contains $ext) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' -Summary "Disallowed file type '$ext'. Script and unsafe extensions are blocked." `
                    -Data @{ badArgs = $true; extension = $ext } -Messages @() -Risk 'safe' -NeedsAdmin $false
                exit 0
            }
            if (-not ($CpuUpdaterExts -contains $ext) -and -not (Test-RawBiosExtension -Ext $ext)) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' -Summary "Unsupported BIOS/firmware extension '$ext'." `
                    -Data @{ badArgs = $true; extension = $ext } -Messages @('Supported: .exe, .msi, .cab, .rom, .bin, .cap, .bio, .fd, .f*') -Risk 'safe' -NeedsAdmin $false
                exit 0
            }
            $trust = Get-FileTrustInfo -FilePath $check.path
            $st = if ($trust.trustState -eq 'Invalid') { 'warn' } else { 'ok' }
            Write-Result -Id 'pkg_bios_firmware' -Status $st `
                -Summary "Inspected $($trust.fileName) | Trust: $($trust.trustState) | SHA-256: $($trust.sha256.Substring(0, [Math]::Min(16, $trust.sha256.Length)))..." `
                -Data $trust -Messages @($trust.warnings) -Risk 'safe' -NeedsAdmin $false
            exit 0
        }

        'LaunchCpuBiosUpdater' {
            $check = Test-SafeBiosPath -RawPath $PackagePath -MustExist
            if (-not $check.ok) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' -Summary $check.error `
                    -Data @{ badArgs = $true } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            $ext = ([System.IO.Path]::GetExtension($check.path)).ToLowerInvariant()
            if ($BlockedExtensions -contains $ext) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' -Summary "Disallowed file type '$ext'." `
                    -Data @{ badArgs = $true; extension = $ext } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            if (Test-RawBiosExtension -Ext $ext) {
                $trust = Get-FileTrustInfo -FilePath $check.path
                Write-Result -Id 'pkg_bios_firmware' -Status 'warn' `
                    -Summary "Raw BIOS image '$($trust.fileName)' cannot be flashed safely from Windows." `
                    -Data $trust `
                    -Messages @(
                        'Copy this image onto a FAT32-formatted USB flash drive.',
                        'Use [ REBOOT TO UEFI SETUP ] and flash via your motherboard UEFI utility (EZ Flash / Q-Flash / M-Flash / Instant Flash).',
                        'Verify the SHA-256 hash matches the OEM download page first.'
                    ) -Risk 'destructive' -NeedsAdmin $false
                exit 0
            }
            if ($CpuUpdaterExts -notcontains $ext) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' -Summary "Unsupported CPU/System BIOS updater extension '$ext'. Expected .exe, .msi, or .cab." `
                    -Data @{ badArgs = $true; extension = $ext } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            $trust = Get-FileTrustInfo -FilePath $check.path
            if ($trust.trustState -eq 'Invalid') {
                Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
                    -Summary "Blocked: '$($trust.fileName)' has an INVALID Authenticode signature ($($trust.signatureStatus))." `
                    -Data $trust -Messages @($trust.warnings) -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            $preflight = Get-PreflightInfo
            $warnings = @($trust.warnings)
            if ($preflight.bitlocker.status -eq 'active') {
                $warnings += 'BitLocker protection is ACTIVE on C:. Suspend BitLocker for 1 reboot and export your recovery key before updating BIOS.'
            }
            if ($preflight.power.hasBattery -and -not $preflight.power.onAcPower) {
                $warnings += 'Laptop appears to be running on BATTERY. Connect AC power before updating BIOS.'
            }
            if (-not $preflight.isAdmin) {
                $warnings += 'Administrator elevation is required to launch the BIOS updater.'
            }

            $cmdPreview = switch ($ext) {
                '.exe' { "`"$($check.path)`" (interactive OEM updater UI)" }
                '.msi' { "msiexec.exe /i `"$($check.path)`"" }
                '.cab' { "expand.exe -F:* `"$($check.path)`" <temp> && pnputil.exe /add-driver <inf>" }
            }

            if ($Mode -eq 'Preview') {
                Write-Result -Id 'pkg_bios_firmware' -Status $(if ($warnings.Count -gt 0) { 'warn' } else { 'ok' }) `
                    -Summary "Preview: $cmdPreview" `
                    -Data ([ordered]@{
                        preview    = $true
                        command    = $cmdPreview
                        package    = $trust
                        preflight  = $preflight
                        warnings   = @($warnings)
                    }) -Messages @($warnings) -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            if (-not $preflight.isAdmin) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'needs_admin' `
                    -Summary 'Administrator privileges are required to launch the CPU/System BIOS updater.' `
                    -Data @{ isAdmin = $false; command = $cmdPreview } -Messages @('Click [ ELEVATE ] and try again.') -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            if (-not $ConfirmDangerous) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' `
                    -Summary 'Confirmation flag (-ConfirmDangerous) is required to launch a BIOS updater.' `
                    -Data @{ badArgs = $true } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            if ($preflight.power.hasBattery -and -not $preflight.power.onAcPower) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
                    -Summary 'Blocked: Connect AC power before launching a CPU/System BIOS update on a battery-powered PC.' `
                    -Data @{ preflight = $preflight } -Messages @('Power loss during a BIOS flash can permanently brick the motherboard.') -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            if ($ext -eq '.exe') {
                $proc = Start-Process -FilePath $check.path -PassThru
                Write-Result -Id 'pkg_bios_firmware' -Status 'ok' `
                    -Summary "Launched OEM BIOS updater '$($trust.fileName)' (PID $($proc.Id)). Follow its on-screen verification prompts." `
                    -Data @{ pid = [int]$proc.Id; package = $trust; command = $cmdPreview } `
                    -Messages @($warnings) -Changed @((Write-Change -Type 'process' -Target $check.path -Before 'idle' -After "launched PID $($proc.Id)")) `
                    -Risk 'destructive' -NeedsAdmin $true
            } elseif ($ext -eq '.msi') {
                $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', $check.path) -PassThru
                Write-Result -Id 'pkg_bios_firmware' -Status 'ok' `
                    -Summary "Launched BIOS MSI package '$($trust.fileName)' (PID $($proc.Id))." `
                    -Data @{ pid = [int]$proc.Id; package = $trust; command = $cmdPreview } `
                    -Messages @($warnings) -Changed @((Write-Change -Type 'process' -Target $check.path -Before 'idle' -After "msiexec PID $($proc.Id)")) `
                    -Risk 'destructive' -NeedsAdmin $true
            } else {
                $stageDir = Join-Path ([System.IO.Path]::GetTempPath()) ("ittoolkit_fw_" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
                New-Item -ItemType Directory -Path $stageDir -Force | Out-Null
                $prevEap = $ErrorActionPreference
                try {
                    $ErrorActionPreference = 'Continue'
                    $expOut = ((& expand.exe '-F:*' $check.path $stageDir 2>&1) | Out-String).Trim()
                    if ($LASTEXITCODE -ne 0) {
                        throw "expand.exe failed (exit $LASTEXITCODE): $expOut"
                    }
                    $infs = @(Get-ChildItem -LiteralPath $stageDir -Recurse -Filter '*.inf' -File -ErrorAction SilentlyContinue)
                    if ($infs.Count -eq 0) {
                        throw 'No .inf firmware package found inside the .cab archive.'
                    }
                    $staged = @()
                    $msgs = @()
                    foreach ($inf in $infs) {
                        $pnpOut = ((& pnputil.exe /add-driver $inf.FullName 2>&1) | Out-String).Trim()
                        $msgs += "$($inf.Name): $pnpOut"
                        if ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -eq 3010) {
                            $staged += $inf.Name
                        }
                    }
                    if ($staged.Count -eq 0) {
                        Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
                            -Summary 'Failed to stage any .inf firmware driver from the .cab archive.' `
                            -Data @{ package = $trust; stageDir = $stageDir } -Messages @($msgs) -Risk 'destructive' -NeedsAdmin $true
                    } else {
                        Write-Result -Id 'pkg_bios_firmware' -Status 'ok' `
                            -Summary "Staged $($staged.Count) firmware INF package(s) from '$($trust.fileName)'. Reboot to apply if prompted by Windows." `
                            -Data @{ package = $trust; stagedInfs = @($staged); stageDir = $stageDir } -Messages @($msgs) `
                            -Changed @((Write-Change -Type 'driver_stage' -Target $check.path -Before 'unstaged' -After ($staged -join ', '))) `
                            -Risk 'destructive' -NeedsAdmin $true
                    }
                } finally {
                    $ErrorActionPreference = $prevEap
                }
            }
            exit 0
        }

        'RebootToUefi' {
            $fwMode = Get-FirmwareMode
            if ($fwMode -ne 'UEFI') {
                Write-Result -Id 'pkg_bios_firmware' -Status 'unsupported' `
                    -Summary "Reboot to UEFI Setup is unsupported on $fwMode boot mode (requires UEFI)." `
                    -Data @{ firmwareMode = $fwMode } -Messages @('Press your OEM hotkey (F2, Del, F10, F12) during boot instead.') -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            $cmdPreview = 'shutdown.exe /r /fw /t 5'
            if ($Mode -eq 'Preview') {
                Write-Result -Id 'pkg_bios_firmware' -Status 'ok' `
                    -Summary "Preview: $cmdPreview (reboots directly into UEFI firmware settings in 5 seconds)" `
                    -Data @{ preview = $true; firmwareMode = $fwMode; command = $cmdPreview } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            if (-not (Test-IsAdmin)) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'needs_admin' `
                    -Summary 'Administrator privileges are required to reboot into UEFI Setup.' `
                    -Data @{ isAdmin = $false; command = $cmdPreview } -Messages @('Click [ ELEVATE ] and try again.') -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            if (-not $ConfirmDangerous) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' `
                    -Summary 'Confirmation flag (-ConfirmDangerous) is required to reboot to UEFI Setup.' `
                    -Data @{ badArgs = $true } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            $prevEap = $ErrorActionPreference
            try {
                $ErrorActionPreference = 'Continue'
                $out = ((& shutdown.exe /r /fw /t 5 2>&1) | Out-String).Trim()
                if ($LASTEXITCODE -ne 0) {
                    Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
                        -Summary "shutdown.exe /r /fw /t 5 failed (exit $LASTEXITCODE): $out" `
                        -Data @{ exitCode = [int]$LASTEXITCODE } -Messages @($out) -Risk 'destructive' -NeedsAdmin $true
                    exit 0
                }
            } finally {
                $ErrorActionPreference = $prevEap
            }
            Write-Result -Id 'pkg_bios_firmware' -Status 'ok' `
                -Summary 'Reboot to UEFI Setup scheduled in 5 seconds.' `
                -Data @{ command = $cmdPreview } `
                -Messages @('Save open work immediately.') `
                -Changed @((Write-Change -Type 'power' -Target 'UEFI Firmware Settings' -Before 'running' -After 'reboot scheduled (/r /fw /t 5)')) `
                -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }

        'BackupGpuVbios' {
            $gpus = @(Get-GpuInventory)
            $targetGpu = $gpus | Where-Object { $_.index -eq $GpuIndex } | Select-Object -First 1
            if ($targetGpu -and $targetGpu.isIntegrated) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' `
                    -Summary "GPU #$GpuIndex ($($targetGpu.name)) is an integrated GPU. Its VBIOS is part of the motherboard BIOS." `
                    -Data @{ badArgs = $true; gpu = $targetGpu } -Messages @() -Risk 'caution' -NeedsAdmin $true
                exit 0
            }

            $resolvedFlasher = ''
            if (-not [string]::IsNullOrWhiteSpace($FlasherPath)) {
                $fc = Test-SafeBiosPath -RawPath $FlasherPath -MustExist
                if (-not $fc.ok) {
                    Write-Result -Id 'pkg_bios_firmware' -Status 'error' -Summary $fc.error `
                        -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $true
                    exit 0
                }
                $resolvedFlasher = $fc.path
            } else {
                $detected = @(Find-GpuFlashers)
                if ($targetGpu) {
                    $vendorMatch = $detected | Where-Object { $_.vendor -eq $targetGpu.vendor } | Select-Object -First 1
                    if ($vendorMatch) { $resolvedFlasher = $vendorMatch.path }
                } elseif ($detected.Count -gt 0) {
                    $resolvedFlasher = $detected[0].path
                }
            }

            if ([string]::IsNullOrWhiteSpace($resolvedFlasher)) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' `
                    -Summary 'No GPU flasher utility (nvflash64.exe / nvflash.exe / amdvbflash.exe / atiflash.exe) was found or selected.' `
                    -Data @{ badArgs = $true } -Messages @('Download NVFlash (NVIDIA) or AMDVBFlash (AMD) and select its executable.') -Risk 'caution' -NeedsAdmin $true
                exit 0
            }

            $flasherBase = [System.IO.Path]::GetFileName($resolvedFlasher)
            if ($flasherBase -notmatch $SafeFlasherRegex) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' `
                    -Summary "Disallowed flasher executable '$flasherBase'. Allowed: nvflash.exe, nvflash64.exe, amdvbflash.exe, atiflash.exe." `
                    -Data @{ badArgs = $true; flasher = $flasherBase } -Messages @() -Risk 'caution' -NeedsAdmin $true
                exit 0
            }

            $isNvFlash = ($flasherBase -match '^nvflash64?\.exe$')
            if ($targetGpu) {
                if ($isNvFlash -and $targetGpu.vendor -ne 'NVIDIA') {
                    Write-Result -Id 'pkg_bios_firmware' -Status 'error' `
                        -Summary "Vendor mismatch: '$flasherBase' is for NVIDIA GPUs, but GPU #$GpuIndex is $($targetGpu.vendor)." `
                        -Data @{ badArgs = $true; gpu = $targetGpu } -Messages @() -Risk 'caution' -NeedsAdmin $true
                    exit 0
                }
                if (-not $isNvFlash -and $targetGpu.vendor -ne 'AMD') {
                    Write-Result -Id 'pkg_bios_firmware' -Status 'error' `
                        -Summary "Vendor mismatch: '$flasherBase' is for AMD GPUs, but GPU #$GpuIndex is $($targetGpu.vendor)." `
                        -Data @{ badArgs = $true; gpu = $targetGpu } -Messages @() -Risk 'caution' -NeedsAdmin $true
                    exit 0
                }
            }

            $effectiveDir = if (-not [string]::IsNullOrWhiteSpace($BackupDir)) { $BackupDir } else { Join-Path (Get-ToolkitRoot) 'backups\bios' }
            $dc = Test-SafeBiosDir -RawDir $effectiveDir
            if (-not $dc.ok) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' -Summary $dc.error `
                    -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $true
                exit 0
            }

            $pc = ([string]$env:COMPUTERNAME) -replace '[^A-Za-z0-9_-]', '_'
            $stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
            $outPath = Join-Path $dc.path "vbios_${pc}_gpu${GpuIndex}_${stamp}.rom"
            $toolIdx = if ($isNvFlash -and $targetGpu -and $null -ne $targetGpu.nvidiaIndex) { [int]$targetGpu.nvidiaIndex } else { $GpuIndex }
            $flashArgs = if ($isNvFlash) {
                @("--index=$toolIdx", '--save', $outPath)
            } else {
                @('-s', "$toolIdx", $outPath)
            }
            $cmdPreview = "`"$resolvedFlasher`" $($flashArgs -join ' ')"

            if ($Mode -eq 'Preview') {
                Write-Result -Id 'pkg_bios_firmware' -Status 'ok' `
                    -Summary "Preview: $cmdPreview" `
                    -Data @{ preview = $true; command = $cmdPreview; backupPath = $outPath; flasherPath = $resolvedFlasher; gpu = $targetGpu } `
                    -Messages @() -Risk 'caution' -NeedsAdmin $true
                exit 0
            }

            if (-not (Test-IsAdmin)) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'needs_admin' `
                    -Summary 'Administrator privileges are required to read/back up GPU VBIOS.' `
                    -Data @{ isAdmin = $false; command = $cmdPreview } -Messages @('Click [ ELEVATE ] and try again.') -Risk 'caution' -NeedsAdmin $true
                exit 0
            }

            if (-not (Test-Path -LiteralPath $dc.path -PathType Container)) {
                New-Item -ItemType Directory -Path $dc.path -Force | Out-Null
            }

            $prevEap = $ErrorActionPreference
            try {
                $ErrorActionPreference = 'Continue'
                $toolOut = ((& $resolvedFlasher @flashArgs 2>&1) | Out-String).Trim()
                $exitCode = [int]$LASTEXITCODE
            } finally {
                $ErrorActionPreference = $prevEap
            }

            if ($exitCode -ne 0 -or -not (Test-Path -LiteralPath $outPath -PathType Leaf)) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
                    -Summary "VBIOS backup failed (exit $exitCode)." `
                    -Data @{ exitCode = $exitCode; command = $cmdPreview; backupPath = $outPath } `
                    -Messages @($toolOut) -Risk 'caution' -NeedsAdmin $true
                exit 0
            }

            $fileItem = Get-Item -LiteralPath $outPath -ErrorAction Stop
            if ($fileItem.Length -le 0) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
                    -Summary 'VBIOS backup produced an empty file (0 bytes).' `
                    -Data @{ backupPath = $outPath; bytes = 0 } -Messages @($toolOut) -Risk 'caution' -NeedsAdmin $true
                exit 0
            }
            $sha = (Get-FileHash -LiteralPath $outPath -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
            Write-Result -Id 'pkg_bios_firmware' -Status 'ok' `
                -Summary "Saved GPU #$GpuIndex VBIOS backup ($($fileItem.Length) bytes) to $outPath" `
                -Data @{ backupPath = $outPath; bytes = [int64]$fileItem.Length; sha256 = $sha; command = $cmdPreview } `
                -Messages @("SHA-256: $sha") `
                -Changed @((Write-Change -Type 'file' -Target $outPath -Before 'missing' -After "$($fileItem.Length) bytes VBIOS backup")) `
                -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        'LaunchGpuBiosUpdater' {
            $check = Test-SafeBiosPath -RawPath $PackagePath -MustExist
            if (-not $check.ok) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' -Summary $check.error `
                    -Data @{ badArgs = $true } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            $ext = ([System.IO.Path]::GetExtension($check.path)).ToLowerInvariant()
            if ($BlockedExtensions -contains $ext -or ($GpuUpdaterExts -notcontains $ext)) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' `
                    -Summary "Unsupported GPU BIOS updater extension '$ext'. Expected .exe, .rom, or .bin." `
                    -Data @{ badArgs = $true; extension = $ext } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            $preflight = Get-PreflightInfo
            $trust = Get-FileTrustInfo -FilePath $check.path
            $warnings = @($trust.warnings)
            if ($preflight.power.hasBattery -and -not $preflight.power.onAcPower) {
                $warnings += 'Laptop appears to be running on BATTERY. Connect AC power before flashing GPU firmware.'
            }
            if (-not $preflight.isAdmin) {
                $warnings += 'Administrator elevation is required to launch the GPU firmware updater.'
            }

            if ($ext -eq '.exe') {
                if ($trust.trustState -eq 'Invalid') {
                    Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
                        -Summary "Blocked: '$($trust.fileName)' has an INVALID Authenticode signature ($($trust.signatureStatus))." `
                        -Data $trust -Messages @($trust.warnings) -Risk 'destructive' -NeedsAdmin $true
                    exit 0
                }
                $cmdPreview = "`"$($check.path)`" (interactive GPU vendor firmware utility)"
                if ($Mode -eq 'Preview') {
                    Write-Result -Id 'pkg_bios_firmware' -Status $(if ($warnings.Count -gt 0) { 'warn' } else { 'ok' }) `
                        -Summary "Preview: $cmdPreview" `
                        -Data ([ordered]@{ preview = $true; command = $cmdPreview; package = $trust; preflight = $preflight; warnings = @($warnings) }) `
                        -Messages @($warnings) -Risk 'destructive' -NeedsAdmin $true
                    exit 0
                }
                if (-not $preflight.isAdmin) {
                    Write-Result -Id 'pkg_bios_firmware' -Status 'needs_admin' `
                        -Summary 'Administrator privileges are required to launch the GPU firmware updater.' `
                        -Data @{ isAdmin = $false; command = $cmdPreview } -Messages @('Click [ ELEVATE ] and try again.') -Risk 'destructive' -NeedsAdmin $true
                    exit 0
                }
                if (-not $ConfirmDangerous) {
                    Write-Result -Id 'pkg_bios_firmware' -Status 'error' `
                        -Summary 'Confirmation flag (-ConfirmDangerous) is required to launch a GPU firmware updater.' `
                        -Data @{ badArgs = $true } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                    exit 0
                }
                if ($preflight.power.hasBattery -and -not $preflight.power.onAcPower) {
                    Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
                        -Summary 'Blocked: Connect AC power before updating GPU firmware on a battery-powered PC.' `
                        -Data @{ preflight = $preflight } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                    exit 0
                }
                $proc = Start-Process -FilePath $check.path -PassThru
                Write-Result -Id 'pkg_bios_firmware' -Status 'ok' `
                    -Summary "Launched GPU firmware updater '$($trust.fileName)' (PID $($proc.Id))." `
                    -Data @{ pid = [int]$proc.Id; package = $trust; command = $cmdPreview } `
                    -Messages @($warnings) -Changed @((Write-Change -Type 'process' -Target $check.path -Before 'idle' -After "launched PID $($proc.Id)")) `
                    -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            # Raw .rom / .bin requires validated flasher and target discrete GPU check
            $gpus = @(Get-GpuInventory)
            $targetGpu = $gpus | Where-Object { $_.index -eq $GpuIndex } | Select-Object -First 1
            if ($null -eq $targetGpu) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' -Summary "Target GPU #$GpuIndex was not found." `
                    -Data @{ badArgs = $true; gpuIndex = $GpuIndex } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            if ($targetGpu.isIntegrated) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
                    -Summary "Blocked: GPU #$GpuIndex ($($targetGpu.name)) is an integrated GPU. Update its firmware via Motherboard BIOS instead." `
                    -Data @{ gpu = $targetGpu } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            $fc = Test-SafeBiosPath -RawPath $FlasherPath -MustExist
            if (-not $fc.ok) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' -Summary "Flasher required for raw ROM: $($fc.error)" `
                    -Data @{ badArgs = $true } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            $flasherBase = [System.IO.Path]::GetFileName($fc.path)
            if ($flasherBase -notmatch $SafeFlasherRegex) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' `
                    -Summary "Disallowed flasher executable '$flasherBase'. Allowed: nvflash.exe, nvflash64.exe, amdvbflash.exe, atiflash.exe." `
                    -Data @{ badArgs = $true; flasher = $flasherBase } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            $isNvFlash = ($flasherBase -match '^nvflash64?\.exe$')
            if ($isNvFlash -and $targetGpu.vendor -ne 'NVIDIA') {
                Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
                    -Summary "Vendor mismatch blocked: '$flasherBase' is for NVIDIA GPUs, but GPU #$GpuIndex is $($targetGpu.vendor)." `
                    -Data @{ gpu = $targetGpu; flasher = $flasherBase } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            if (-not $isNvFlash -and $targetGpu.vendor -ne 'AMD') {
                Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
                    -Summary "Vendor mismatch blocked: '$flasherBase' is for AMD GPUs, but GPU #$GpuIndex is $($targetGpu.vendor)." `
                    -Data @{ gpu = $targetGpu; flasher = $flasherBase } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            $flasherTrust = Get-FileTrustInfo -FilePath $fc.path
            if ($flasherTrust.trustState -eq 'Invalid') {
                Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
                    -Summary "Blocked: Flasher '$flasherBase' has an INVALID Authenticode signature." `
                    -Data @{ flasher = $flasherTrust } -Messages @($flasherTrust.warnings) -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            $warnings += $flasherTrust.warnings

            $toolIdx = if ($isNvFlash -and $null -ne $targetGpu.nvidiaIndex) { [int]$targetGpu.nvidiaIndex } else { $GpuIndex }
            # Strictly NO mismatch override flags (-6 / -f). Let flasher enforce interactive PCI ID verification.
            $flashArgs = if ($isNvFlash) {
                @("--index=$toolIdx", $check.path)
            } else {
                @('-p', "$toolIdx", $check.path)
            }
            $cmdPreview = "`"$($fc.path)`" $($flashArgs -join ' ')"

            if ($Mode -eq 'Preview') {
                Write-Result -Id 'pkg_bios_firmware' -Status 'warn' `
                    -Summary "Preview: $cmdPreview" `
                    -Data ([ordered]@{
                        preview   = $true
                        command   = $cmdPreview
                        package   = $trust
                        flasher   = $flasherTrust
                        gpu       = $targetGpu
                        preflight = $preflight
                        warnings  = @($warnings)
                    }) -Messages @($warnings) -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            if (-not $preflight.isAdmin) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'needs_admin' `
                    -Summary 'Administrator privileges are required to flash GPU VBIOS.' `
                    -Data @{ isAdmin = $false; command = $cmdPreview } -Messages @('Click [ ELEVATE ] and try again.') -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            if (-not $ConfirmDangerous) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'error' `
                    -Summary 'Confirmation flag (-ConfirmDangerous) is required to launch a GPU VBIOS flash.' `
                    -Data @{ badArgs = $true } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }
            if ($preflight.power.hasBattery -and -not $preflight.power.onAcPower) {
                Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
                    -Summary 'Blocked: Connect AC power before flashing GPU VBIOS on a battery-powered PC.' `
                    -Data @{ preflight = $preflight } -Messages @() -Risk 'destructive' -NeedsAdmin $true
                exit 0
            }

            # Quote arguments containing spaces for interactive Start-Process console window
            $quotedArgs = @()
            foreach ($a in $flashArgs) {
                if ($a -match '\s') { $quotedArgs += "`"$a`"" } else { $quotedArgs += $a }
            }
            $proc = Start-Process -FilePath $fc.path -ArgumentList $quotedArgs -PassThru
            Write-Result -Id 'pkg_bios_firmware' -Status 'ok' `
                -Summary "Launched '$flasherBase' for GPU #$GpuIndex ($($targetGpu.name)) (PID $($proc.Id)). Confirm PCI ID prompts in the console." `
                -Data @{ pid = [int]$proc.Id; command = $cmdPreview; package = $trust; gpu = $targetGpu } `
                -Messages @($warnings) `
                -Changed @((Write-Change -Type 'process' -Target $cmdPreview -Before 'idle' -After "launched PID $($proc.Id)")) `
                -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }
    }
} catch {
    Write-Result -Id 'pkg_bios_firmware' -Status 'fail' `
        -Summary "BIOS/firmware operation '$Operation' failed: $($_.Exception.Message)" `
        -Data @{ operation = $Operation; mode = $Mode } `
        -Messages @($_.Exception.Message) -Risk 'destructive' -NeedsAdmin $false
    exit 0
}
