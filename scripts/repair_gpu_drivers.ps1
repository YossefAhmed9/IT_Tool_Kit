param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$UseWindowsUpdate = 'true',
    [string]$UseMicrosoftCatalog = 'true',
    [string]$DriversRoot = '',
    [string]$DriverSource = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$doWinUpdate = ($UseWindowsUpdate -eq 'true' -or $UseWindowsUpdate -eq '1')
$doMsCatalog = ($UseMicrosoftCatalog -eq 'true' -or $UseMicrosoftCatalog -eq '1')

function Get-HttpHeaders {
    return @{ 'User-Agent' = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ITToolkit/1.2' }
}

function Ensure-Tls12 {
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch {}
}

function Get-DriverMirrorLinks {
    param(
        [string[]]$Vendors = @(),
        [object[]]$Adapters = @()
    )
    $vendorSet = @{}
    foreach ($v in $Vendors) {
        if (-not [string]::IsNullOrWhiteSpace($v)) {
            $vendorSet[$v.Trim().ToLowerInvariant()] = $true
        }
    }
    $includeAll = ($vendorSet.Count -eq 0)

    $mirrors = @()
    $seenPci = @{}
    foreach ($a in $Adapters) {
        $pci = [string]$a.pciId
        if (-not [string]::IsNullOrWhiteSpace($pci) -and -not $seenPci.ContainsKey($pci)) {
            $seenPci[$pci] = $true
            $q = [Uri]::EscapeDataString("PCI\$pci")
            $mirrors += [ordered]@{
                label = "Microsoft Update Catalog ($($a.vendor) $pci)"
                url   = "https://www.catalog.update.microsoft.com/Search.aspx?q=$q"
            }
        }
    }

    if ($includeAll -or $vendorSet.ContainsKey('intel')) {
        $mirrors += [ordered]@{
            label = 'TechPowerUp Intel Mirror'
            url   = 'https://www.techpowerup.com/download/intel-graphics-drivers/'
        }
        $mirrors += [ordered]@{
            label = 'MajorGeeks Intel Mirror'
            url   = 'https://www.majorgeeks.com/files/details/intel_graphics_driver_for_windows_10.html'
        }
    }
    if ($includeAll -or $vendorSet.ContainsKey('amd')) {
        $mirrors += [ordered]@{
            label = 'TechPowerUp AMD Mirror'
            url   = 'https://www.techpowerup.com/download/amd-radeon-graphics-drivers/'
        }
        $mirrors += [ordered]@{
            label = 'MajorGeeks AMD Mirror'
            url   = 'https://www.majorgeeks.com/files/details/amd_auto_detect_and_install_radeon_graphics_drivers.html'
        }
    }
    if ($includeAll -or $vendorSet.ContainsKey('nvidia')) {
        $mirrors += [ordered]@{
            label = 'TechPowerUp NVIDIA Mirror'
            url   = 'https://www.techpowerup.com/download/nvidia-geforce-graphics-drivers/'
        }
        $mirrors += [ordered]@{
            label = 'TechPowerUp NVCleanstall'
            url   = 'https://www.techpowerup.com/download/techpowerup-nvcleanstall/'
        }
        $mirrors += [ordered]@{
            label = 'MajorGeeks NVIDIA Mirror'
            url   = 'https://www.majorgeeks.com/files/details/nvidia_geforce_drivers_for_windows_10.html'
        }
    }

    $mirrors += [ordered]@{
        label = 'Station-Drivers Mirror (Intel/AMD/NVIDIA)'
        url   = 'https://www.station-drivers.com/'
    }
    $mirrors += [ordered]@{
        label = 'Snappy Driver Installer Origin (SourceForge Mirror)'
        url   = 'https://sourceforge.net/projects/snappy-driver-installer-origin/files/'
    }

    $githubTools = @(
        [ordered]@{
            label = 'OpenDriverUpdater (GitHub - Intel/AMD/NVIDIA)'
            url   = 'https://github.com/OpenDriverUpdater/OpenDriverUpdater/releases'
        },
        [ordered]@{
            label = 'Driver Store Explorer / RAPR (GitHub)'
            url   = 'https://github.com/lostindark/DriverStoreExplorer/releases'
        },
        [ordered]@{
            label = 'TinyNvidiaUpdateChecker (GitHub - NVIDIA)'
            url   = 'https://github.com/HawaiiBeach/TinyNvidiaUpdateChecker/releases'
        },
        [ordered]@{
            label = 'Radeon Software Slimmer (GitHub - AMD)'
            url   = 'https://github.com/GSDragoon/RadeonSoftwareSlimmer/releases'
        }
    )

    return @{
        mirrors     = @($mirrors)
        githubTools = @($githubTools)
    }
}

function Resolve-CampusHttpUrl {
    param([string]$Url)
    $u = ([string]$Url).Trim()
    if ($u -match '^https://github\.com/([^/]+)/([^/]+)/blob/(.+)$') {
        return @{
            kind = 'file'
            url  = "https://raw.githubusercontent.com/$($Matches[1])/$($Matches[2])/$($Matches[3])"
        }
    }
    if ($u -match '^https://github\.com/([^/]+)/([^/]+)/releases/download/.+$') {
        return @{
            kind = 'file'
            url  = $u
        }
    }
    if ($u -match '^https://github\.com/([^/]+)/([^/]+)/releases/tag/([^/?#]+)') {
        return @{
            kind = 'github_release'
            url  = "https://api.github.com/repos/$($Matches[1])/$($Matches[2])/releases/tags/$($Matches[3])"
        }
    }
    if ($u -match '^https://github\.com/([^/]+)/([^/]+?)(?:\.git)?(?:/releases(?:/latest)?)?/?$') {
        return @{
            kind = 'github_release'
            url  = "https://api.github.com/repos/$($Matches[1])/$($Matches[2])/releases/latest"
        }
    }
    if ($u -match '^https://api\.github\.com/repos/[^/]+/[^/]+/releases/') {
        return @{
            kind = 'github_release'
            url  = $u
        }
    }
    return @{
        kind = 'file'
        url  = $u
    }
}

function Get-GraphicsAdaptersInfo {
    $seen = @{}
    $pnpMap = @{}
    $pnpDevices = @()
    try {
        $pnpDevices = @(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object {
            $_.Class -eq 'Display' -or ($_.Class -eq 'Unknown' -and $_.FriendlyName -match 'Video|VGA|Display|3D')
        })
        foreach ($d in $pnpDevices) {
            if ($d.InstanceId) { $pnpMap[$d.InstanceId.ToUpperInvariant()] = $d }
        }
    } catch {}

    $cimGpus = @()
    try {
        $cimGpus = @(Get-CimInstance -ClassName Win32_VideoController -ErrorAction SilentlyContinue)
    } catch {}

    $script:adaptersList = @()
    $addAdapter = {
        param(
            [string]$Name,
            [string]$Compat,
            [string]$InstanceId,
            [string]$DriverVersion,
            $DriverDate,
            [int]$ErrorCode,
            [string]$PnpStatus,
            [int]$Width,
            [int]$Height,
            [int]$RefreshHz
        )
        $dedupeKey = if ($InstanceId) { $InstanceId.ToUpperInvariant() } else { "NAME:$($Name.ToUpperInvariant())" }
        if ($seen.ContainsKey($dedupeKey)) { return }
        $seen[$dedupeKey] = $true

        $pciId = ''
        if ($InstanceId -match '(VEN_[0-9A-Fa-f]{4}&DEV_[0-9A-Fa-f]{4})') {
            $pciId = $Matches[1].ToUpperInvariant()
        }

        $vendor = 'Other'
        if ($pciId -match '^VEN_8086') {
            $vendor = 'Intel'
        } elseif ($pciId -match '^VEN_1002') {
            $vendor = 'AMD'
        } elseif ($pciId -match '^VEN_10DE') {
            $vendor = 'NVIDIA'
        } else {
            $combined = "$Name $Compat"
            if ($combined -match '\bIntel\b') { $vendor = 'Intel' }
            elseif ($combined -match '\bAMD\b|\bATI\b|\bRadeon\b|Advanced Micro') { $vendor = 'AMD' }
            elseif ($combined -match '\bNVIDIA\b') { $vendor = 'NVIDIA' }
            elseif ($combined -match 'Microsoft Basic|Standard VGA') { $vendor = 'Microsoft Basic' }
        }

        $driverDateStr = ''
        $driverYear = $null
        $ageYears = $null
        if ($null -ne $DriverDate) {
            try {
                $dt = [datetime]$DriverDate
                $driverDateStr = $dt.ToString('yyyy-MM-dd')
                $driverYear = $dt.Year
                $ageYears = [Math]::Round(((Get-Date) - $dt).TotalDays / 365.25, 1)
            } catch {}
        }

        $isBasicAdapter = ($Name -match 'Microsoft Basic Display|Standard VGA|Video Controller \(VGA|Basic Display') -or
            ($Compat -match 'Standard display types') -or
            ($driverYear -eq 2006) -or
            ($ErrorCode -in @(1, 18, 28))
        $isDisabled = ($ErrorCode -eq 22)
        $hasError = ($ErrorCode -ne 0 -and -not $isDisabled) -or ($PnpStatus -and $PnpStatus -ne 'OK')

        $state = if ($isBasicAdapter) {
            'MISSING_DRIVER'
        } elseif ($isDisabled) {
            'DISABLED'
        } elseif ($hasError) {
            'ERROR_DEVICE'
        } elseif ($null -ne $ageYears -and $ageYears -gt 3) {
            'OUTDATED'
        } else {
            'OK'
        }

        $resText = if ($Width -gt 0 -and $Height -gt 0) {
            if ($RefreshHz -gt 0) { "${Width}x${Height}@${RefreshHz}Hz" } else { "${Width}x${Height}" }
        } else {
            'no active display'
        }

        $script:adaptersList += [ordered]@{
            name          = $Name
            vendor        = $vendor
            pciId         = $pciId
            instanceId    = $InstanceId
            driverVersion = $DriverVersion
            driverDate    = $driverDateStr
            driverYear    = $driverYear
            ageYears      = $ageYears
            errorCode     = $ErrorCode
            pnpStatus     = $PnpStatus
            width         = $Width
            height        = $Height
            refreshHz     = $RefreshHz
            resolution    = $resText
            isBasic       = [bool]$isBasicAdapter
            state         = $state
        }
    }

    foreach ($g in $cimGpus) {
        $instId = [string]$g.PNPDeviceID
        $pnpStatus = ''
        if ($instId -and $pnpMap.ContainsKey($instId.ToUpperInvariant())) {
            $pnpStatus = [string]$pnpMap[$instId.ToUpperInvariant()].Status
        } elseif ($g.Status) {
            $pnpStatus = [string]$g.Status
        }
        $errCode = 0
        if ($null -ne $g.ConfigManagerErrorCode) {
            try { $errCode = [int]$g.ConfigManagerErrorCode } catch {}
        }
        $w = if ($null -ne $g.CurrentHorizontalResolution) { [int]$g.CurrentHorizontalResolution } else { 0 }
        $h = if ($null -ne $g.CurrentVerticalResolution) { [int]$g.CurrentVerticalResolution } else { 0 }
        $hz = if ($null -ne $g.CurrentRefreshRate) { [int]$g.CurrentRefreshRate } else { 0 }

        & $addAdapter `
            -Name ([string]$g.Name) `
            -Compat ([string]$g.AdapterCompatibility) `
            -InstanceId $instId `
            -DriverVersion ([string]$g.DriverVersion) `
            -DriverDate $g.DriverDate `
            -ErrorCode $errCode `
            -PnpStatus $pnpStatus `
            -Width $w `
            -Height $h `
            -RefreshHz $hz
    }

    foreach ($d in $pnpDevices) {
        $instId = [string]$d.InstanceId
        $name = if ($d.FriendlyName) { [string]$d.FriendlyName } else { 'Unknown Display Device' }
        $compat = [string]$d.Manufacturer
        $errCode = if ($d.Status -and $d.Status -ne 'OK') { 28 } else { 0 }
        & $addAdapter `
            -Name $name `
            -Compat $compat `
            -InstanceId $instId `
            -DriverVersion '' `
            -DriverDate $null `
            -ErrorCode $errCode `
            -PnpStatus ([string]$d.Status) `
            -Width 0 `
            -Height 0 `
            -RefreshHz 0
    }

    return @($script:adaptersList)
}

function Find-OfflineDriverFolders {
    param(
        [string]$ExplicitRoot = '',
        [string]$CampusSource = ''
    )

    $rawRoots = @($ExplicitRoot, [string]$env:PORTABLE_EXECUTABLE_DIR, (Get-ToolkitRoot))
    $bases = @()
    $seenRoots = @{}

    foreach ($r in $rawRoots) {
        if ([string]::IsNullOrWhiteSpace($r)) { continue }
        try {
            $full = [System.IO.Path]::GetFullPath($r).TrimEnd('\')
        } catch {
            continue
        }
        $candidates = @($full)
        if ((Split-Path -Leaf $full).ToLowerInvariant() -eq 'dist') {
            $parent = Split-Path -Parent $full
            if ($parent) { $candidates += $parent }
        }
        foreach ($c in $candidates) {
            $k = $c.ToLowerInvariant()
            if (-not $seenRoots.ContainsKey($k)) {
                $seenRoots[$k] = $true
                $bases += $c
            }
        }
    }

    $result = @{
        intel   = @{ dirs = @(); infCount = 0; cabFiles = @(); cabCount = 0; exeFiles = @() }
        amd     = @{ dirs = @(); infCount = 0; cabFiles = @(); cabCount = 0; exeFiles = @() }
        nvidia  = @{ dirs = @(); infCount = 0; cabFiles = @(); cabCount = 0; exeFiles = @() }
        generic = @{ dirs = @(); infCount = 0; cabFiles = @(); cabCount = 0; exeFiles = @() }
    }
    $vendorNames = @('intel', 'amd', 'nvidia')
    $seenDirs = @{}

    $addVendorDir = {
        param([string]$VendorKey, [string]$DirPath)
        if (-not (Test-Path -LiteralPath $DirPath -PathType Container)) { return }
        $dk = $DirPath.ToLowerInvariant()
        if ($seenDirs.ContainsKey($dk)) { return }
        $seenDirs[$dk] = $true
        $infs = @(Get-ChildItem -LiteralPath $DirPath -Filter '*.inf' -Recurse -File -ErrorAction SilentlyContinue)
        $cabs = @(Get-ChildItem -LiteralPath $DirPath -Filter '*.cab' -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
        $exes = @(Get-ChildItem -LiteralPath $DirPath -Filter '*.exe' -File -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
        $result[$VendorKey].dirs += $DirPath
        $result[$VendorKey].infCount += $infs.Count
        $result[$VendorKey].cabFiles += $cabs
        $result[$VendorKey].cabCount += $cabs.Count
        $result[$VendorKey].exeFiles += $exes
    }

    $addGenericDir = {
        param([string]$DirPath, [string[]]$SkipSubdirs)
        if (-not (Test-Path -LiteralPath $DirPath -PathType Container)) { return }
        $dk = $DirPath.ToLowerInvariant()
        if ($seenDirs.ContainsKey($dk)) { return }
        $seenDirs[$dk] = $true
        $topInfs = @(Get-ChildItem -LiteralPath $DirPath -Filter '*.inf' -File -ErrorAction SilentlyContinue)
        $topCabs = @(Get-ChildItem -LiteralPath $DirPath -Filter '*.cab' -File -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
        $subDirs = @(Get-ChildItem -LiteralPath $DirPath -Directory -ErrorAction SilentlyContinue | Where-Object { $SkipSubdirs -notcontains $_.Name.ToLowerInvariant() })
        $subInfs = @()
        $subCabs = @()
        foreach ($sd in $subDirs) {
            $subInfs += @(Get-ChildItem -LiteralPath $sd.FullName -Filter '*.inf' -Recurse -File -ErrorAction SilentlyContinue)
            $subCabs += @(Get-ChildItem -LiteralPath $sd.FullName -Filter '*.cab' -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
        }
        $exes = @(Get-ChildItem -LiteralPath $DirPath -Filter '*.exe' -File -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
        $allCabs = @($topCabs + $subCabs)
        $count = $topInfs.Count + $subInfs.Count
        if ($count -gt 0 -or $allCabs.Count -gt 0 -or $exes.Count -gt 0) {
            $result.generic.dirs += $DirPath
            $result.generic.infCount += $count
            $result.generic.cabFiles += $allCabs
            $result.generic.cabCount += $allCabs.Count
            $result.generic.exeFiles += $exes
        }
    }

    foreach ($base in $bases) {
        foreach ($v in $vendorNames) {
            foreach ($rel in @("drivers\$v", "installers\drivers\$v")) {
                & $addVendorDir -VendorKey $v -DirPath (Join-Path $base $rel)
            }
        }
        foreach ($rel in @('drivers', 'installers\drivers')) {
            & $addGenericDir -DirPath (Join-Path $base $rel) -SkipSubdirs $vendorNames
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($CampusSource) -and ($CampusSource -notmatch '^https?://')) {
        try {
            $csPath = $CampusSource.Trim().TrimEnd('\')
            if (Test-Path -LiteralPath $csPath -PathType Container) {
                foreach ($v in $vendorNames) {
                    & $addVendorDir -VendorKey $v -DirPath (Join-Path $csPath $v)
                    & $addVendorDir -VendorKey $v -DirPath (Join-Path $csPath "drivers\$v")
                }
                & $addGenericDir -DirPath $csPath -SkipSubdirs (@('intel', 'amd', 'nvidia', 'drivers', 'installers'))
            }
        } catch {}
    }

    return $result
}

function Test-CampusHttpSource {
    param([string]$Url)
    Ensure-Tls12
    $resolved = Resolve-CampusHttpUrl -Url $Url
    $headers = Get-HttpHeaders
    try {
        if ($resolved.kind -eq 'github_release') {
            $resp = Invoke-WebRequest -Uri $resolved.url -Method Get -UseBasicParsing -TimeoutSec 6 -Headers $headers -ErrorAction Stop
            return @{ reachable = ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 400); detail = "GitHub Release API HTTP $($resp.StatusCode)"; kind = 'github_release'; resolvedUrl = $resolved.url }
        }
        $resp = Invoke-WebRequest -Uri $resolved.url -Method Head -UseBasicParsing -TimeoutSec 4 -Headers $headers -ErrorAction Stop
        return @{ reachable = ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 400); detail = "HTTP $($resp.StatusCode)"; kind = 'file'; resolvedUrl = $resolved.url }
    } catch {
        $statusCode = $null
        try {
            if ($_.Exception.Response -and $_.Exception.Response.StatusCode) {
                $statusCode = [int]$_.Exception.Response.StatusCode
            }
        } catch {}
        if ($statusCode -eq 405 -and $resolved.kind -ne 'github_release') {
            try {
                $resp2 = Invoke-WebRequest -Uri $resolved.url -Method Get -UseBasicParsing -TimeoutSec 4 -Headers $headers -ErrorAction Stop
                return @{ reachable = ($resp2.StatusCode -ge 200 -and $resp2.StatusCode -lt 400); detail = "HTTP $($resp2.StatusCode) (GET fallback)"; kind = 'file'; resolvedUrl = $resolved.url }
            } catch {
                return @{ reachable = $false; detail = $_.Exception.Message; kind = $resolved.kind; resolvedUrl = $resolved.url }
            }
        }
        return @{ reachable = $false; detail = $_.Exception.Message; kind = $resolved.kind; resolvedUrl = $resolved.url }
    }
}

function Expand-DriverPackageAndInstall {
    param(
        [string]$PkgPath,
        [string]$ExtractDir,
        [string]$Label,
        [string]$SourceType = 'campus_http'
    )
    $changes = @()
    $messages = @()
    $restartRequired = $false
    $installedAny = $false
    $prevEap = $ErrorActionPreference

    New-Item -ItemType Directory -Force -Path $ExtractDir | Out-Null
    $ext = [System.IO.Path]::GetExtension($PkgPath).ToLowerInvariant()
    try {
        if ($ext -eq '.cab') {
            $ErrorActionPreference = 'Continue'
            $expOut = (& expand.exe "$PkgPath" -F:* "$ExtractDir" 2>&1) | Out-String
            $expCode = $LASTEXITCODE
            $ErrorActionPreference = $prevEap
            if ($expCode -ne 0) {
                $messages += "expand.exe failed for $Label (exit=$expCode): $(($expOut.Trim() -split "`r?`n" | Select-Object -Last 2) -join ' | ')"
                return @{ installedAny = $false; restartRequired = $false; changes = @($changes); messages = @($messages) }
            }
        } else {
            Expand-Archive -LiteralPath $PkgPath -DestinationPath $ExtractDir -Force -ErrorAction Stop
        }

        $infs = @(Get-ChildItem -LiteralPath $ExtractDir -Filter '*.inf' -Recurse -File -ErrorAction SilentlyContinue)
        if ($infs.Count -eq 0) {
            $messages += "$Label contained no .inf files."
            return @{ installedAny = $false; restartRequired = $false; changes = @($changes); messages = @($messages) }
        }

        $ErrorActionPreference = 'Continue'
        $out = (& pnputil.exe /add-driver "$ExtractDir\*.inf" /subdirs /install 2>&1) | Out-String
        $code = $LASTEXITCODE
        if ($code -eq 3010) {
            $restartRequired = $true
            $installedAny = $true
            $changes += (Write-Change -Type $SourceType -Target $Label -Before 'missing driver' -After 'installed (reboot required)')
        } elseif ($code -eq 0) {
            $installedAny = $true
            $changes += (Write-Change -Type $SourceType -Target $Label -Before 'missing driver' -After 'installed')
        } else {
            $changes += (Write-Change -Type $SourceType -Target $Label -Before 'missing driver' -After "exit=$code")
        }
        $summaryLine = ($out.Trim() -split "`r?`n" | Select-Object -Last 2) -join ' | '
        if ($summaryLine) { $messages += "${SourceType} [$Label]: $summaryLine" }
    } finally {
        $ErrorActionPreference = $prevEap
    }

    return @{
        installedAny    = [bool]$installedAny
        restartRequired = [bool]$restartRequired
        changes         = @($changes)
        messages        = @($messages)
    }
}

function Install-FromCampusHttpSource {
    param(
        [string]$Url,
        [string[]]$TargetVendors = @()
    )
    $changes = @()
    $messages = @()
    $restartRequired = $false
    $installedAny = $false
    $headers = Get-HttpHeaders
    $stageRoot = Join-Path (Join-Path ([System.IO.Path]::GetTempPath()) 'ITToolkit\driver_cache') ([Guid]::NewGuid().ToString('N'))

    try {
        Ensure-Tls12
        New-Item -ItemType Directory -Force -Path $stageRoot | Out-Null

        $resolved = Resolve-CampusHttpUrl -Url $Url
        $packages = @()

        if ($resolved.kind -eq 'github_release') {
            $rel = Invoke-RestMethod -Uri $resolved.url -Headers $headers -TimeoutSec 15 -ErrorAction Stop
            $assets = @($rel.assets | Where-Object { $_.browser_download_url -and ($_.name -match '\.(zip|cab)$') })
            if ($assets.Count -eq 0) {
                $messages += "GitHub release $($resolved.url) had no .zip or .cab driver assets."
                return @{ installedAny = $false; restartRequired = $false; changes = @($changes); messages = @($messages) }
            }

            $vendorPats = @()
            foreach ($tv in $TargetVendors) {
                $k = ([string]$tv).ToLowerInvariant()
                if ($k -eq 'intel') { $vendorPats += 'intel' }
                elseif ($k -eq 'amd') { $vendorPats += 'amd|radeon' }
                elseif ($k -eq 'nvidia') { $vendorPats += 'nvidia|geforce' }
            }
            $vendorPats += 'all|driver|gpu'
            $combinedPat = ($vendorPats -join '|')

            $matched = @($assets | Where-Object { $_.name -match $combinedPat })
            if ($matched.Count -eq 0 -and $assets.Count -eq 1) {
                $matched = @($assets[0])
            }
            if ($matched.Count -eq 0) {
                $messages += "GitHub release had $($assets.Count) archive(s), none matched vendors ($($TargetVendors -join ', ')): $(($assets | ForEach-Object { $_.name }) -join ', ')"
                return @{ installedAny = $false; restartRequired = $false; changes = @($changes); messages = @($messages) }
            }

            foreach ($a in $matched) {
                $packages += @{ vendor = [string]$a.name; url = [string]$a.browser_download_url; sha256 = '' }
            }
            $messages += "GitHub Release $($rel.tag_name): queued $($packages.Count) driver archive(s)."
        }
        elseif ($resolved.url -match '\.json(\?.*)?$') {
            $catResp = Invoke-WebRequest -Uri $resolved.url -UseBasicParsing -TimeoutSec 15 -Headers $headers -ErrorAction Stop
            $catObj = $catResp.Content | ConvertFrom-Json
            $lookupKeys = @()
            foreach ($tv in $TargetVendors) {
                $k = ([string]$tv).ToLowerInvariant()
                if ($k -and ($lookupKeys -notcontains $k)) { $lookupKeys += $k }
            }
            if ($lookupKeys.Count -eq 0) {
                $lookupKeys = @('intel', 'amd', 'nvidia')
            }
            $lookupKeys += 'all'

            foreach ($key in $lookupKeys) {
                $prop = $catObj.PSObject.Properties | Where-Object { $_.Name.ToLowerInvariant() -eq $key } | Select-Object -First 1
                if (-not $prop -or $null -eq $prop.Value) { continue }
                $items = if ($prop.Value -is [System.Collections.IEnumerable] -and -not ($prop.Value -is [string])) { @($prop.Value) } else { @($prop.Value) }
                foreach ($it in $items) {
                    if ($it -is [string] -and $it -match '^https?://') {
                        $packages += @{ vendor = $key; url = $it; sha256 = '' }
                    } elseif ($it.url -and ([string]$it.url) -match '^https?://') {
                        $packages += @{ vendor = $key; url = [string]$it.url; sha256 = [string]$it.sha256 }
                    }
                }
            }
            if ($packages.Count -eq 0) {
                $messages += "Campus catalog $($resolved.url) had no matching entries for: $($lookupKeys -join ', ')"
                return @{ installedAny = $false; restartRequired = $false; changes = @($changes); messages = @($messages) }
            }
        } else {
            $packages += @{ vendor = 'campus'; url = $resolved.url; sha256 = '' }
        }

        $idx = 0
        foreach ($pkg in $packages) {
            $idx++
            $cleanUrl = ($pkg.url -split '\?')[0]
            $ext = if ($cleanUrl -match '\.cab$') { '.cab' } else { '.zip' }
            $pkgPath = Join-Path $stageRoot "pkg_$idx$ext"
            $extractDir = Join-Path $stageRoot "ext_$idx"
            try {
                Invoke-WebRequest -Uri $pkg.url -OutFile $pkgPath -UseBasicParsing -TimeoutSec 120 -Headers $headers -ErrorAction Stop
                if (-not [string]::IsNullOrWhiteSpace($pkg.sha256)) {
                    $actualHash = (Get-FileHash -LiteralPath $pkgPath -Algorithm SHA256).Hash.ToLowerInvariant()
                    $expectedHash = $pkg.sha256.Trim().ToLowerInvariant()
                    if ($actualHash -ne $expectedHash) {
                        $messages += "SHA-256 mismatch for $($pkg.url) - skipped for safety."
                        continue
                    }
                }
                $expRes = Expand-DriverPackageAndInstall -PkgPath $pkgPath -ExtractDir $extractDir -Label "$($pkg.vendor) ($($pkg.url))" -SourceType 'campus_http'
                if ($expRes.installedAny) { $installedAny = $true }
                if ($expRes.restartRequired) { $restartRequired = $true }
                $changes += @($expRes.changes)
                $messages += @($expRes.messages)
            } catch {
                $messages += "Campus HTTP error ($($pkg.url)): $($_.Exception.Message)"
            }
        }
    } catch {
        $messages += "Campus driver source unavailable ($Url): $($_.Exception.Message)"
    } finally {
        if (Test-Path -LiteralPath $stageRoot) {
            Remove-Item -LiteralPath $stageRoot -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    return @{
        installedAny    = [bool]$installedAny
        restartRequired = [bool]$restartRequired
        changes         = @($changes)
        messages        = @($messages)
    }
}

function Install-FromMicrosoftCatalog {
    param([object[]]$BrokenAdapters = @())

    $changes = @()
    $messages = @()
    $restartRequired = $false
    $installedAny = $false
    $headers = Get-HttpHeaders
    $isWin11 = ([Environment]::OSVersion.Version.Build -ge 22000)
    $stageRoot = Join-Path (Join-Path ([System.IO.Path]::GetTempPath()) 'ITToolkit\mscatalog_cache') ([Guid]::NewGuid().ToString('N'))

    try {
        Ensure-Tls12
        New-Item -ItemType Directory -Force -Path $stageRoot | Out-Null

        $seenPci = @{}
        $idx = 0
        foreach ($a in $BrokenAdapters) {
            $pci = [string]$a.pciId
            if ([string]::IsNullOrWhiteSpace($pci) -or $seenPci.ContainsKey($pci)) { continue }
            $seenPci[$pci] = $true

            try {
                $q = [Uri]::EscapeDataString("PCI\$pci")
                $searchUrl = "https://www.catalog.update.microsoft.com/Search.aspx?q=$q"
                $resp = Invoke-WebRequest -Uri $searchUrl -UseBasicParsing -TimeoutSec 10 -Headers $headers -ErrorAction Stop
                $rows = [regex]::Matches($resp.Content, '<tr[^>]*id="([0-9a-fA-F\-]{36})_R\d+"[^>]*>(.*?)</tr>', [System.Text.RegularExpressions.RegexOptions]::Singleline)

                $candidates = @()
                foreach ($m in $rows) {
                    $uid = $m.Groups[1].Value
                    $cells = @([regex]::Matches($m.Groups[2].Value, '<td[^>]*>(.*?)</td>', [System.Text.RegularExpressions.RegexOptions]::Singleline) | ForEach-Object {
                        ([regex]::Replace($_.Groups[1].Value, '<[^>]+>', ' ') -replace '\s+', ' ').Trim()
                    })
                    if ($cells.Count -lt 5) { continue }
                    $title = $cells[1]
                    $products = $cells[2]
                    $cls = $cells[3]
                    $dateStr = $cells[4]

                    $isVideo = ($cls -match 'Video|Display' -or $title -match 'Display|Graphics|Radeon|GeForce|UHD|Iris|Arc|Video')
                    $isExcluded = ($title -match 'Audio|HDMI|Extension|SoftwareComponent|Firmware|Chipset|USB')
                    if (-not $isVideo -or $isExcluded) { continue }

                    $osScore = 0
                    if ($isWin11) {
                        if ($products -match 'Windows 11') { $osScore = 2 }
                        elseif ($products -match 'Windows - Client') { $osScore = 1 }
                    } else {
                        if ($products -match 'Windows 10') { $osScore = 2 }
                        elseif ($products -match 'Windows - Client') { $osScore = 1 }
                    }

                    $parsedDate = [datetime]::MinValue
                    [void][datetime]::TryParse($dateStr, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::None, [ref]$parsedDate)

                    $candidates += [PSCustomObject]@{
                        uid      = $uid
                        title    = $title
                        products = $products
                        osScore  = $osScore
                        date     = $parsedDate
                    }
                }

                if ($candidates.Count -eq 0) {
                    $messages += "Microsoft Update Catalog returned no display driver .cab for PCI\$pci."
                    continue
                }

                $best = $candidates | Sort-Object -Property @{ Expression = { $_.osScore }; Descending = $true }, @{ Expression = { $_.date }; Descending = $true } | Select-Object -First 1
                $body = @{ updateIDs = "[{`"size`":0,`"languages`":`"`",`"uidInfo`":`"$($best.uid)`",`"updateID`":`"$($best.uid)`"}]" }
                $dlResp = Invoke-WebRequest -Uri 'https://www.catalog.update.microsoft.com/DownloadDialog.aspx' -Method Post -Body $body -UseBasicParsing -TimeoutSec 10 -Headers $headers -ErrorAction Stop
                $cabMatches = [regex]::Matches($dlResp.Content, "https?://[^'""\s<>]+\.cab")
                if ($cabMatches.Count -eq 0) {
                    $messages += "Microsoft Update Catalog had no downloadable .cab URL for $($best.title) ($($best.uid))."
                    continue
                }

                $cabUrl = $cabMatches[0].Value
                $idx++
                $cabPath = Join-Path $stageRoot "mscat_$idx.cab"
                $extractDir = Join-Path $stageRoot "mscat_ext_$idx"
                $messages += "Microsoft Update Catalog [$pci]: downloading $($best.title)..."
                Invoke-WebRequest -Uri $cabUrl -OutFile $cabPath -UseBasicParsing -TimeoutSec 120 -Headers $headers -ErrorAction Stop

                $expRes = Expand-DriverPackageAndInstall -PkgPath $cabPath -ExtractDir $extractDir -Label "$($a.vendor) $pci - $($best.title)" -SourceType 'ms_catalog'
                if ($expRes.installedAny) { $installedAny = $true }
                if ($expRes.restartRequired) { $restartRequired = $true }
                $changes += @($expRes.changes)
                $messages += @($expRes.messages)
            } catch {
                $messages += "Microsoft Update Catalog unavailable for PCI\$pci`: $($_.Exception.Message)"
            }
        }
    } finally {
        if (Test-Path -LiteralPath $stageRoot) {
            Remove-Item -LiteralPath $stageRoot -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    return @{
        installedAny    = [bool]$installedAny
        restartRequired = [bool]$restartRequired
        changes         = @($changes)
        messages        = @($messages)
    }
}

if ($Mode -eq 'Undo') {
    Write-Result -Id 'repair_gpu_drivers' -Status 'unsupported' `
        -Summary 'Graphics driver changes cannot be undone automatically (use Device Manager -> Roll Back Driver if needed)' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}

try {
    $isAdmin = Test-IsAdmin
    $adapters = @(Get-GraphicsAdaptersInfo)
    $offline = Find-OfflineDriverFolders -ExplicitRoot $DriversRoot -CampusSource $DriverSource
    $offlineCounts = [ordered]@{
        intel   = [int]$offline.intel.infCount
        amd     = [int]$offline.amd.infCount
        nvidia  = [int]$offline.nvidia.infCount
        generic = [int]$offline.generic.infCount
    }
    $offlineCabCounts = [ordered]@{
        intel   = [int]$offline.intel.cabCount
        amd     = [int]$offline.amd.cabCount
        nvidia  = [int]$offline.nvidia.cabCount
        generic = [int]$offline.generic.cabCount
    }
    $totalOfflineInf = $offlineCounts.intel + $offlineCounts.amd + $offlineCounts.nvidia + $offlineCounts.generic
    $totalOfflineCab = $offlineCabCounts.intel + $offlineCabCounts.amd + $offlineCabCounts.nvidia + $offlineCabCounts.generic
    $hasOffline = ($totalOfflineInf -gt 0 -or $totalOfflineCab -gt 0)
    $effectiveRoot = if ($DriversRoot) { $DriversRoot } elseif ($env:PORTABLE_EXECUTABLE_DIR) { $env:PORTABLE_EXECUTABLE_DIR } else { Get-ToolkitRoot }

    $missing = @($adapters | Where-Object { $_.state -eq 'MISSING_DRIVER' })
    $disabled = @($adapters | Where-Object { $_.state -eq 'DISABLED' })
    $errored = @($adapters | Where-Object { $_.state -eq 'ERROR_DEVICE' })
    $missingVendors = @($missing | ForEach-Object { $_.vendor } | Select-Object -Unique)

    if ($Mode -eq 'Preview') {
        Write-Progress2 -Percent 30 -Text 'Inspecting display adapters, offline packs, mirrors, and GitHub sources'
        $changes = @()
        $msgs = @()

        foreach ($d in $disabled) {
            $changes += (Write-Change -Type 'device' -Target $d.name -Before 'DISABLED (Code 22)' -After 'Enable-PnpDevice')
        }
        foreach ($vk in @('intel', 'amd', 'nvidia', 'generic')) {
            if ($offline[$vk].infCount -gt 0) {
                $changes += (Write-Change -Type 'driver' -Target "Offline $vk ($($offline[$vk].infCount) .inf)" -Before 'USB pack' -After 'pnputil /add-driver /subdirs /install')
            }
            if ($offline[$vk].cabCount -gt 0) {
                $changes += (Write-Change -Type 'driver' -Target "Offline $vk ($($offline[$vk].cabCount) .cab)" -Before 'USB/UNC pack' -After 'expand.exe + pnputil /add-driver')
            }
        }
        $campusSourceReachable = $null
        if (-not [string]::IsNullOrWhiteSpace($DriverSource)) {
            if ($DriverSource -match '^https?://') {
                $httpChk = Test-CampusHttpSource -Url $DriverSource
                $campusSourceReachable = [bool]$httpChk.reachable
                $changes += (Write-Change -Type 'campus_http' -Target $DriverSource -Before $(if ($httpChk.kind -eq 'github_release') { 'GitHub Release' } else { 'Campus URL' }) -After $(if ($campusSourceReachable) { "Download & install ($($httpChk.detail))" } else { "Unreachable ($($httpChk.detail))" }))
                $msgs += "Campus / GitHub driver URL ($DriverSource): $(if ($campusSourceReachable) { 'REACHABLE' } else { 'UNREACHABLE' }) - $($httpChk.detail)"
            } else {
                try {
                    $campusSourceReachable = [bool](Test-Path -LiteralPath $DriverSource -PathType Container)
                } catch {
                    $campusSourceReachable = $false
                }
                $msgs += "Campus driver share ($DriverSource): $(if ($campusSourceReachable) { 'REACHABLE' } else { 'UNREACHABLE' })"
            }
        }

        $changes += (Write-Change -Type 'command' -Target 'pnputil /scan-devices' -Before 'Driver Store' -After 'Rescan & bind display drivers')
        if ($doMsCatalog) {
            $changes += (Write-Change -Type 'ms_catalog' -Target 'Microsoft Update Catalog (PCI ID)' -Before 'Missing display driver' -After 'Search, download .cab, expand & install via pnputil')
        }
        if ($doWinUpdate) {
            $changes += (Write-Change -Type 'command' -Target 'Windows Update (Drivers)' -Before 'Missing display driver' -After 'Search & install Intel/AMD/NVIDIA display drivers')
        }

        $linkAdapters = if (($missing.Count + $errored.Count + $disabled.Count) -gt 0) {
            @($missing + $errored + $disabled)
        } else {
            @($adapters)
        }
        $linkVendors = @($linkAdapters | ForEach-Object { $_.vendor } | Where-Object { $_ -in @('Intel', 'AMD', 'NVIDIA') } | Select-Object -Unique)
        $links = Get-DriverMirrorLinks -Vendors $linkVendors -Adapters $linkAdapters

        $adapterMsgs = @($adapters | ForEach-Object {
            $pciTxt = if ($_.pciId) { "PCI $($_.pciId)" } else { 'PCI unknown' }
            "[$($_.vendor)] $($_.name) | $pciTxt | $($_.resolution) | $($_.state)"
        })
        $msgs = @($adapterMsgs) + @($msgs)
        $msgs += "Offline driver folders searched under: $effectiveRoot\drivers\{intel,amd,nvidia}\"
        $msgs += "Offline .inf counts: intel=$($offlineCounts.intel), amd=$($offlineCounts.amd), nvidia=$($offlineCounts.nvidia), generic=$($offlineCounts.generic)"
        $msgs += "Offline .cab counts: intel=$($offlineCabCounts.intel), amd=$($offlineCabCounts.amd), nvidia=$($offlineCabCounts.nvidia), generic=$($offlineCabCounts.generic)"

        $needsFix = ($missing.Count -gt 0 -or $disabled.Count -gt 0 -or $errored.Count -gt 0)
        if ($needsFix -or (-not $hasOffline -and -not $campusSourceReachable)) {
            $msgs += '--- Mirror Links ---'
            foreach ($ml in $links.mirrors) { $msgs += "$($ml.label): $($ml.url)" }
            $msgs += '--- GitHub Driver Tools ---'
            foreach ($gt in $links.githubTools) { $msgs += "$($gt.label): $($gt.url)" }
            $msgs += 'Tip: Paste a GitHub Release repo URL (https://github.com/<org>/<repo>) or direct .zip/.cab/catalog.json URL into Settings -> Campus driver source.'
        }

        $status = if ($needsFix) { 'warn' } else { 'ok' }
        $summary = if ($missing.Count -gt 0) {
            "Preview: missing graphics driver detected for $($missingVendors -join ' + ') (will repair)"
        } elseif ($disabled.Count -gt 0 -or $errored.Count -gt 0) {
            "Preview: $($disabled.Count + $errored.Count) display adapter issue(s) detected (will repair)"
        } else {
            "Preview: graphics drivers appear OK ($($adapters.Count) adapter(s))"
        }

        Write-Progress2 -Percent 100 -Text 'Done'
        Write-Result -Id 'repair_gpu_drivers' -Status $status -Summary $summary `
            -Data @{
                adapters              = @($adapters)
                missingDriverVendors  = @($missingVendors)
                offlineInfCounts      = $offlineCounts
                offlineCabCounts      = $offlineCabCounts
                hasOfflineDrivers     = [bool]$hasOffline
                isAdmin               = [bool]$isAdmin
                driversRootUsed       = $effectiveRoot
                driverSource          = $DriverSource
                campusSourceReachable = $campusSourceReachable
                mirrorLinks           = @($links.mirrors)
                githubTools           = @($links.githubTools)
            } -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    # Apply mode
    if (-not $isAdmin) {
        Write-Result -Id 'repair_gpu_drivers' -Status 'needs_admin' `
            -Summary 'Administrator privileges required to install or repair graphics drivers' `
            -Data @{ adapters = @($adapters); missingDriverVendors = @($missingVendors); offlineInfCounts = $offlineCounts; offlineCabCounts = $offlineCabCounts } `
            -Messages @('Click [ ELEVATE ] in the top bar and re-run Fix Graphics Drivers.') `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $changes = @()
    $msgs = @()
    $restartRequired = $false
    $prevEap = $ErrorActionPreference

    Write-Progress2 -Percent 12 -Text 'Inspecting display adapters'
    $brokenAdapters = @($adapters | Where-Object { $_.state -in @('MISSING_DRIVER', 'DISABLED', 'ERROR_DEVICE') })
    $targetVendors = if ($brokenAdapters.Count -gt 0) {
        @($brokenAdapters | ForEach-Object { $_.vendor.ToLowerInvariant() } | Where-Object { $_ -in @('intel', 'amd', 'nvidia') } | Select-Object -Unique)
    } else {
        @($adapters | ForEach-Object { $_.vendor.ToLowerInvariant() } | Where-Object { $_ -in @('intel', 'amd', 'nvidia') } | Select-Object -Unique)
    }

    Write-Progress2 -Percent 24 -Text 'Checking for disabled display adapters'
    foreach ($d in $disabled) {
        if (-not $d.instanceId) { continue }
        try {
            Enable-PnpDevice -InstanceId $d.instanceId -Confirm:$false -ErrorAction SilentlyContinue
            $changes += (Write-Change -Type 'device' -Target $d.name -Before 'DISABLED (Code 22)' -After 'Enabled')
            $msgs += "Re-enabled display adapter: $($d.name)"
        } catch {
            $msgs += "Could not re-enable $($d.name): $($_.Exception.Message)"
        }
    }

    Write-Progress2 -Percent 36 -Text 'Checking USB/UNC offline driver packs (.inf and .cab)'
    $vendorInstallOrder = @($targetVendors) + @('generic')
    $vendorInstallOrder = @($vendorInstallOrder | Select-Object -Unique)
    foreach ($vk in $vendorInstallOrder) {
        if (-not $offline.ContainsKey($vk)) { continue }
        if ($offline[$vk].infCount -gt 0) {
            foreach ($dir in $offline[$vk].dirs) {
                try {
                    $ErrorActionPreference = 'Continue'
                    $out = (& pnputil.exe /add-driver "$dir\*.inf" /subdirs /install 2>&1) | Out-String
                    $code = $LASTEXITCODE
                    if ($code -eq 3010) {
                        $restartRequired = $true
                        $changes += (Write-Change -Type 'driver' -Target "$vk ($dir)" -Before 'offline .inf' -After 'installed (reboot required)')
                    } elseif ($code -eq 0) {
                        $changes += (Write-Change -Type 'driver' -Target "$vk ($dir)" -Before 'offline .inf' -After 'installed')
                    } elseif ($code -eq 259) {
                        $changes += (Write-Change -Type 'driver' -Target "$vk ($dir)" -Before 'offline .inf' -After 'no better match (exit 259)')
                    } else {
                        $changes += (Write-Change -Type 'driver' -Target "$vk ($dir)" -Before 'offline .inf' -After "exit=$code")
                    }
                    $summaryLine = ($out.Trim() -split "`r?`n" | Select-Object -Last 3) -join ' | '
                    if ($summaryLine) { $msgs += "pnputil [$vk]: $summaryLine" }
                } catch {
                    $msgs += "pnputil error [$vk]: $($_.Exception.Message)"
                } finally {
                    $ErrorActionPreference = $prevEap
                }
            }
        }
        if ($offline[$vk].cabCount -gt 0) {
            foreach ($cabFile in $offline[$vk].cabFiles) {
                $cabTmp = Join-Path (Join-Path ([System.IO.Path]::GetTempPath()) 'ITToolkit\offline_cab') ([Guid]::NewGuid().ToString('N'))
                try {
                    $expRes = Expand-DriverPackageAndInstall -PkgPath $cabFile -ExtractDir $cabTmp -Label "$vk ($cabFile)" -SourceType 'offline_cab'
                    if ($expRes.restartRequired) { $restartRequired = $true }
                    $changes += @($expRes.changes)
                    $msgs += @($expRes.messages)
                } catch {
                    $msgs += "Offline CAB error ($cabFile): $($_.Exception.Message)"
                } finally {
                    if (Test-Path -LiteralPath $cabTmp) {
                        Remove-Item -LiteralPath $cabTmp -Recurse -Force -ErrorAction SilentlyContinue
                    }
                }
            }
        }
    }

    Write-Progress2 -Percent 50 -Text 'Scanning PnP devices against Windows Driver Store'
    try {
        $ErrorActionPreference = 'Continue'
        $null = (& pnputil.exe /scan-devices 2>&1)
        $changes += (Write-Change -Type 'command' -Target 'pnputil /scan-devices' -Before 'PnP tree' -After "exit=$LASTEXITCODE")
    } catch {
        $msgs += "pnputil /scan-devices error: $($_.Exception.Message)"
    } finally {
        $ErrorActionPreference = $prevEap
    }

    # Re-inspect after offline drivers + PnP scan
    $adaptersAfterLocal = @(Get-GraphicsAdaptersInfo)
    $remainingBroken = @($adaptersAfterLocal | Where-Object { $_.state -in @('MISSING_DRIVER', 'ERROR_DEVICE') })

    if ($remainingBroken.Count -gt 0 -and ($DriverSource -match '^https?://')) {
        Write-Progress2 -Percent 60 -Text 'Downloading driver package from Campus / GitHub Driver Source'
        $remVendorsHttp = @($remainingBroken | ForEach-Object { $_.vendor } | Where-Object { $_ -in @('Intel', 'AMD', 'NVIDIA') } | Select-Object -Unique)
        $httpRes = Install-FromCampusHttpSource -Url $DriverSource -TargetVendors $remVendorsHttp
        if ($httpRes.restartRequired) { $restartRequired = $true }
        $changes += @($httpRes.changes)
        $msgs += @($httpRes.messages)
        $adaptersAfterLocal = @(Get-GraphicsAdaptersInfo)
        $remainingBroken = @($adaptersAfterLocal | Where-Object { $_.state -in @('MISSING_DRIVER', 'ERROR_DEVICE') })
    }

    if ($remainingBroken.Count -gt 0 -and $doMsCatalog) {
        Write-Progress2 -Percent 72 -Text 'Searching Microsoft Update Catalog by PCI Hardware ID'
        $catRes = Install-FromMicrosoftCatalog -BrokenAdapters $remainingBroken
        if ($catRes.restartRequired) { $restartRequired = $true }
        $changes += @($catRes.changes)
        $msgs += @($catRes.messages)
        $adaptersAfterLocal = @(Get-GraphicsAdaptersInfo)
        $remainingBroken = @($adaptersAfterLocal | Where-Object { $_.state -in @('MISSING_DRIVER', 'ERROR_DEVICE') })
    }

    if ($remainingBroken.Count -gt 0 -and $doWinUpdate) {
        Write-Progress2 -Percent 84 -Text 'Checking Windows Update for Intel/AMD/NVIDIA display drivers'
        $remVendors = @($remainingBroken | ForEach-Object { $_.vendor } | Where-Object { $_ -in @('Intel', 'AMD', 'NVIDIA') } | Select-Object -Unique)
        try {
            $session = New-Object -ComObject Microsoft.Update.Session
            $searcher = $session.CreateUpdateSearcher()
            $searchResult = $searcher.Search("IsInstalled=0 and Type='Driver'")
            $toInstall = New-Object -ComObject Microsoft.Update.UpdateColl
            for ($i = 0; $i -lt $searchResult.Updates.Count; $i++) {
                $u = $searchResult.Updates.Item($i)
                $title = [string]$u.Title
                $isDisplay = $title -match 'Display|Graphics|Video|UHD|Iris|HD Graphics|Arc|Radeon|Adrenalin|GeForce|VGA'
                if (-not $isDisplay) { continue }
                $vendorMatch = if ($remVendors.Count -gt 0) {
                    $pat = ($remVendors | ForEach-Object {
                        if ($_ -eq 'AMD') { 'AMD|Advanced Micro Devices|Radeon' } else { [regex]::Escape($_) }
                    }) -join '|'
                    $title -match $pat
                } else {
                    $title -match 'Intel|AMD|Advanced Micro Devices|NVIDIA'
                }
                if (-not $vendorMatch) { continue }
                if (-not $u.EulaAccepted) { $u.AcceptEula() }
                [void]$toInstall.Add($u)
            }

            if ($toInstall.Count -gt 0) {
                $msgs += "Found $($toInstall.Count) matching display driver update(s) via Windows Update."
                $downloader = $session.CreateUpdateDownloader()
                $downloader.Updates = $toInstall
                $null = $downloader.Download()

                $installer = $session.CreateUpdateInstaller()
                $installer.Updates = $toInstall
                $instRes = $installer.Install()
                if ($instRes.RebootRequired) { $restartRequired = $true }
                for ($i = 0; $i -lt $toInstall.Count; $i++) {
                    $t = [string]$toInstall.Item($i).Title
                    $rCode = $instRes.GetUpdateResult($i).ResultCode
                    $changes += (Write-Change -Type 'windows_update' -Target $t -Before 'missing driver' -After "ResultCode=$rCode")
                    $msgs += "Windows Update driver: $t (ResultCode=$rCode)"
                }
            } else {
                $msgs += 'Windows Update returned no matching Intel/AMD/NVIDIA display driver updates.'
            }
        } catch {
            $msgs += "Windows Update driver check unavailable: $($_.Exception.Message)"
        }
    }

    Write-Progress2 -Percent 95 -Text 'Verifying graphics adapters'
    $finalAdapters = @(Get-GraphicsAdaptersInfo)
    $finalBroken = @($finalAdapters | Where-Object { $_.state -in @('MISSING_DRIVER', 'ERROR_DEVICE', 'DISABLED') })
    $finalMissingVendors = @($finalBroken | ForEach-Object { $_.vendor } | Select-Object -Unique)

    Write-Progress2 -Percent 100 -Text 'Done'
    if ($finalBroken.Count -eq 0) {
        $names = ($finalAdapters | ForEach-Object { "$($_.name) ($($_.resolution))" }) -join ', '
        $sum = "Graphics drivers healthy ($names)$(if ($restartRequired) { ' - reboot required' })"
        Write-Result -Id 'repair_gpu_drivers' -Status 'ok' -Summary $sum `
            -Data @{
                adapters             = @($finalAdapters)
                missingDriverVendors = @()
                offlineInfCounts     = $offlineCounts
                offlineCabCounts     = $offlineCabCounts
                restartRequired      = [bool]$restartRequired
            } -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    } elseif ($restartRequired) {
        Write-Result -Id 'repair_gpu_drivers' -Status 'ok' `
            -Summary 'Graphics driver installed - reboot required to activate full resolution' `
            -Data @{
                adapters             = @($finalAdapters)
                missingDriverVendors = @($finalMissingVendors)
                offlineInfCounts     = $offlineCounts
                offlineCabCounts     = $offlineCabCounts
                restartRequired      = $true
            } -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    } else {
        $links = Get-DriverMirrorLinks -Vendors @($finalMissingVendors | Where-Object { $_ -in @('Intel', 'AMD', 'NVIDIA') }) -Adapters $finalBroken
        foreach ($fa in $finalBroken) {
            $msgs += "Still missing/broken: [$($fa.vendor)] $($fa.name) | PCI $($fa.pciId)"
        }
        $msgs += '--- Mirror Links (official sites may be blocked) ---'
        foreach ($ml in $links.mirrors) {
            $msgs += "$($ml.label): $($ml.url)"
        }
        $msgs += '--- GitHub Driver Tools (also in Install -> Drivers) ---'
        foreach ($gt in $links.githubTools) {
            $msgs += "$($gt.label): $($gt.url)"
        }
        $msgs += 'Tip: Paste a GitHub Release repo URL (https://github.com/<org>/<repo>) into Settings -> Campus driver source for direct .zip/.cab driver installs.'
        $msgs += "Or extract driver .inf/.cab files into $effectiveRoot\drivers\intel\, $effectiveRoot\drivers\amd\, or $effectiveRoot\drivers\nvidia\."
        Write-Result -Id 'repair_gpu_drivers' -Status 'warn' `
            -Summary "Missing graphics driver still detected for $($finalMissingVendors -join ', ') - try Mirror Links, GitHub Tools, or offline .inf/.cab packs" `
            -Data @{
                adapters             = @($finalAdapters)
                missingDriverVendors = @($finalMissingVendors)
                offlineInfCounts     = $offlineCounts
                offlineCabCounts     = $offlineCabCounts
                restartRequired      = $false
                mirrorLinks          = @($links.mirrors)
                githubTools          = @($links.githubTools)
            } -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    }
} catch {
    Write-Result -Id 'repair_gpu_drivers' -Status 'fail' -Summary 'Graphics driver repair failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
}
exit 0
