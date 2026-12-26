param(
    [string]$Test = '',
    [string]$DriversRoot = '',
    [string]$DriverSource = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

function Test-EndpointsParallel {
    param(
        [object[]]$Endpoints,
        [int]$TimeoutMs = 2000
    )
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $probes = @()
    $out = @{}

    try {
        foreach ($ep in $Endpoints) {
            $entry = @{
                key    = [string]$ep.key
                label  = [string]$ep.label
                host   = [string]$ep.host
                client = $null
                ar     = $null
                ok     = $false
            }
            try {
                $client = New-Object System.Net.Sockets.TcpClient
                $entry.client = $client
                $entry.ar = $client.BeginConnect([string]$ep.host, 443, $null, $null)
            } catch {
                $entry.ok = $false
            }
            $probes += $entry
        }

        while ($sw.ElapsedMilliseconds -lt $TimeoutMs) {
            $pending = $false
            foreach ($p in $probes) {
                if ($null -ne $p.ar -and -not $p.ar.IsCompleted) {
                    $pending = $true
                    break
                }
            }
            if (-not $pending) { break }
            Start-Sleep -Milliseconds 40
        }

        foreach ($p in $probes) {
            if ($null -ne $p.ar -and $p.ar.IsCompleted -and $null -ne $p.client) {
                try {
                    $p.client.EndConnect($p.ar)
                    $p.ok = [bool]$p.client.Connected
                } catch {
                    $p.ok = $false
                }
            } else {
                $p.ok = $false
            }
            $out[$p.key] = [bool]$p.ok
        }
    } finally {
        foreach ($p in $probes) {
            if ($null -ne $p.client) {
                try { $p.client.Close() } catch {}
                try { $p.client.Dispose() } catch {}
            }
        }
    }

    return $out
}

function Get-UsbDriverInfCount {
    param([string]$ExplicitRoot = '')
    $rawRoots = @($ExplicitRoot, [string]$env:PORTABLE_EXECUTABLE_DIR, (Get-ToolkitRoot))
    $seenRoots = @{}
    $total = 0
    foreach ($r in $rawRoots) {
        if ([string]::IsNullOrWhiteSpace($r)) { continue }
        try { $full = [System.IO.Path]::GetFullPath($r).TrimEnd('\') } catch { continue }
        $cands = @($full)
        if ((Split-Path -Leaf $full).ToLowerInvariant() -eq 'dist') {
            $parent = Split-Path -Parent $full
            if ($parent) { $cands += $parent }
        }
        foreach ($c in $cands) {
            foreach ($rel in @('drivers', 'installers\drivers')) {
                $d = Join-Path $c $rel
                $dk = $d.ToLowerInvariant()
                if ($seenRoots.ContainsKey($dk)) { continue }
                $seenRoots[$dk] = $true
                if (Test-Path -LiteralPath $d -PathType Container) {
                    $infs = @(Get-ChildItem -LiteralPath $d -Filter '*.inf' -Recurse -File -ErrorAction SilentlyContinue)
                    $total += $infs.Count
                }
            }
        }
    }
    return [int]$total
}

function Test-DriverSourceHttp {
    param([string]$Url)
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch {}
    $headers = @{ 'User-Agent' = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ITToolkit/1.2' }
    $probeUrl = ([string]$Url).Trim()
    $isGitHubApi = $false
    if ($probeUrl -match '^https://github\.com/([^/]+)/([^/]+)/blob/(.+)$') {
        $probeUrl = "https://raw.githubusercontent.com/$($Matches[1])/$($Matches[2])/$($Matches[3])"
    } elseif ($probeUrl -match '^https://github\.com/([^/]+)/([^/]+)/releases/tag/([^/?#]+)') {
        $probeUrl = "https://api.github.com/repos/$($Matches[1])/$($Matches[2])/releases/tags/$($Matches[3])"
        $isGitHubApi = $true
    } elseif ($probeUrl -match '^https://github\.com/([^/]+)/([^/]+?)(?:\.git)?(?:/releases(?:/latest)?)?/?$') {
        $probeUrl = "https://api.github.com/repos/$($Matches[1])/$($Matches[2])/releases/latest"
        $isGitHubApi = $true
    } elseif ($probeUrl -match '^https://api\.github\.com/repos/[^/]+/[^/]+/releases/') {
        $isGitHubApi = $true
    }
    try {
        if ($isGitHubApi) {
            $resp = Invoke-WebRequest -Uri $probeUrl -Method Get -UseBasicParsing -TimeoutSec 6 -Headers $headers -ErrorAction Stop
            return @{ reachable = ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 400); detail = "GitHub API HTTP $($resp.StatusCode)" }
        }
        $resp = Invoke-WebRequest -Uri $probeUrl -Method Head -UseBasicParsing -TimeoutSec 4 -Headers $headers -ErrorAction Stop
        return @{ reachable = ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 400); detail = "HTTP $($resp.StatusCode)" }
    } catch {
        $statusCode = $null
        try {
            if ($_.Exception.Response -and $_.Exception.Response.StatusCode) {
                $statusCode = [int]$_.Exception.Response.StatusCode
            }
        } catch {}
        if ($statusCode -eq 405 -and -not $isGitHubApi) {
            try {
                $resp2 = Invoke-WebRequest -Uri $probeUrl -Method Get -UseBasicParsing -TimeoutSec 4 -Headers $headers -ErrorAction Stop
                return @{ reachable = ($resp2.StatusCode -ge 200 -and $resp2.StatusCode -lt 400); detail = "HTTP $($resp2.StatusCode) (GET fallback)" }
            } catch {
                return @{ reachable = $false; detail = $_.Exception.Message }
            }
        }
        return @{ reachable = $false; detail = $_.Exception.Message }
    }
}

function Get-GraphicsAdaptersInfo {
    $adapters = @()
    $seen = @{}

    $pnpMap = @{}
    $pnpDevices = @()
    try {
        $pnpDevices = @(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object {
            $_.Class -eq 'Display' -or ($_.Class -eq 'Unknown' -and $_.FriendlyName -match 'Video|VGA|Display|3D')
        })
        foreach ($d in $pnpDevices) {
            if ($d.InstanceId) {
                $pnpMap[$d.InstanceId.ToUpperInvariant()] = $d
            }
        }
    } catch {}

    $cimGpus = @()
    try {
        $cimGpus = @(Get-CimInstance -ClassName Win32_VideoController -ErrorAction SilentlyContinue)
    } catch {}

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

    $script:adaptersList = @()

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

$tests = @()
$adapters = @()
if (-not $Test -or $Test -in @('drv_gpu_vendors', 'drv_display_res', 'drv_gpu')) {
    $adapters = @(Get-GraphicsAdaptersInfo)
}

if (-not $Test -or $Test -eq 'drv_problem') {
    $bad = @(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.Status -ne 'OK' })
    $sorted = @($bad | Sort-Object -Property @{
        Expression = {
            if ($_.Class -eq 'Display' -or $_.FriendlyName -match 'Video|VGA|Display|3D') { 0 } else { 1 }
        }
    }, FriendlyName)
    $st = if ($sorted.Count -ge 3) { 'fail' } elseif ($sorted.Count -ge 1) { 'warn' } else { 'ok' }
    $msgs = @($sorted | Select-Object -First 10 | ForEach-Object { "$($_.FriendlyName) [$($_.Class)] ($($_.Status))" })
    $tests += [ordered]@{
        id       = 'drv_problem'
        category = 'Drivers'
        name     = 'Problem PnP Devices'
        status   = $st
        summary  = "$($sorted.Count) device(s) with errors"
        data     = @{ problemCount = $sorted.Count }
        messages = @($msgs)
    }
}

if (-not $Test -or $Test -eq 'drv_gpu_vendors') {
    $hasIntel = @($adapters | Where-Object { $_.vendor -eq 'Intel' }).Count -gt 0
    $hasAmd = @($adapters | Where-Object { $_.vendor -eq 'AMD' }).Count -gt 0
    $hasNvidia = @($adapters | Where-Object { $_.vendor -eq 'NVIDIA' }).Count -gt 0
    $missing = @($adapters | Where-Object { $_.state -eq 'MISSING_DRIVER' })
    $broken = @($adapters | Where-Object { $_.state -in @('ERROR_DEVICE', 'DISABLED') })
    $outdated = @($adapters | Where-Object { $_.state -eq 'OUTDATED' })

    $missingVendors = @($missing | ForEach-Object { $_.vendor } | Select-Object -Unique)
    $detectedVendors = @($adapters | ForEach-Object { $_.vendor } | Select-Object -Unique)

    $msgs = @()
    foreach ($a in $adapters) {
        $verTxt = if ($a.driverVersion) { "v$($a.driverVersion)" } else { 'no driver' }
        $dtTxt = if ($a.driverDate) { " ($($a.driverDate))" } else { '' }
        $pciTxt = if ($a.pciId) { "PCI $($a.pciId)" } else { 'PCI unknown' }
        $msgs += "[$($a.vendor)] $($a.name) | $pciTxt | $verTxt$dtTxt | $($a.resolution) | $($a.state)"
    }

    if ($adapters.Count -eq 0) {
        $st = 'fail'
        $sum = 'No graphics adapter detected'
    } elseif ($missing.Count -gt 0) {
        $st = 'fail'
        $first = $missing[0]
        $pciNote = if ($first.pciId) { " ($($first.pciId))" } else { '' }
        $sum = "MISSING DRIVER: $($missingVendors -join ' + ')$pciNote using $($first.name)"
        $msgs += 'Run Repair -> Fix Graphics Drivers (Intel / AMD), or drop extracted .inf drivers into drivers\intel\ or drivers\amd\ on the USB for 1-click offline install.'
    } elseif ($broken.Count -gt 0) {
        $st = 'fail'
        $first = $broken[0]
        $sum = "GPU DRIVER ERROR: $($first.vendor) $($first.name) (Code $($first.errorCode))"
        $msgs += 'Run Repair -> Fix Graphics Drivers (Intel / AMD) to re-enable or repair the display adapter.'
    } elseif ($outdated.Count -gt 0) {
        $st = 'warn'
        $sum = "$($detectedVendors -join ' + ') graphics driver(s) outdated ($($outdated.Count) >3y old)"
    } else {
        $st = 'ok'
        $names = ($adapters | ForEach-Object { $_.name }) -join ', '
        $sum = "$($detectedVendors -join ' + ') graphics driver(s) OK ($names)"
    }

    $tests += [ordered]@{
        id       = 'drv_gpu_vendors'
        category = 'Drivers'
        name     = 'Intel / AMD / GPU Graphics Drivers'
        status   = $st
        summary  = $sum
        data     = @{
            gpuCount             = $adapters.Count
            hasIntel             = [bool]$hasIntel
            hasAmd               = [bool]$hasAmd
            hasNvidia            = [bool]$hasNvidia
            missingDriverVendors = @($missingVendors)
            basicAdapterCount    = $missing.Count
            errorAdapterCount    = $broken.Count
            adapters             = @($adapters)
        }
        messages = @($msgs)
    }
}

if (-not $Test -or $Test -eq 'drv_display_res') {
    $dpi = 96
    try {
        $wm = Get-ItemProperty -Path 'HKCU:\Control Panel\Desktop\WindowMetrics' -ErrorAction SilentlyContinue
        if ($wm -and $null -ne $wm.AppliedDPI) {
            $parsedDpi = [int]$wm.AppliedDPI
            if ($parsedDpi -ge 72 -and $parsedDpi -le 480) { $dpi = $parsedDpi }
        }
    } catch {}
    $scalePct = [Math]::Round(($dpi / 96.0) * 100)

    $active = @($adapters | Where-Object { $_.width -gt 0 -and $_.height -gt 0 })
    $hasMissing = @($adapters | Where-Object { $_.state -eq 'MISSING_DRIVER' }).Count -gt 0

    $msgs = @("Applied DPI: $dpi (${scalePct}% scaling)")
    foreach ($a in $active) {
        $msgs += "$($a.name): $($a.resolution)"
    }

    if ($active.Count -eq 0) {
        $st = 'ok'
        $sum = "No active local monitor resolution reported (${scalePct}% scale)"
        $w = 0; $h = 0; $hz = 0
    } else {
        $primary = $active[0]
        $w = [int]$primary.width
        $h = [int]$primary.height
        $hz = [int]$primary.refreshHz
        if ($w -le 1024 -and $hasMissing) {
            $st = 'fail'
            $sum = "Low fallback resolution (${w}x${h}) - missing graphics driver (causes giant icons)"
        } elseif ($w -le 1024) {
            $st = 'warn'
            $sum = "Low resolution (${w}x${h} @ ${scalePct}% scale) - check graphics driver or display settings"
        } elseif ($w -le 1920 -and $scalePct -ge 175) {
            $st = 'warn'
            $sum = "${w}x${h} at ${scalePct}% DPI scaling (icons may look oversized)"
        } else {
            $st = 'ok'
            $hzTxt = if ($hz -gt 0) { " @ ${hz}Hz" } else { '' }
            $sum = "${w}x${h}${hzTxt} (${scalePct}% scale)"
        }
    }

    $tests += [ordered]@{
        id       = 'drv_display_res'
        category = 'Drivers'
        name     = 'Display Resolution & Scaling'
        status   = $st
        summary  = $sum
        data     = @{
            width    = $w
            height   = $h
            refreshHz = $hz
            dpi      = $dpi
            scalePct = $scalePct
            activeCount = $active.Count
        }
        messages = @($msgs)
    }
}

if (-not $Test -or $Test -eq 'drv_gpu') {
    $worst = 'ok'
    $msgs = @()
    $sum = 'No GPU found'
    if ($adapters.Count -eq 0) {
        $worst = 'fail'
    } else {
        $summaries = @()
        foreach ($a in $adapters) {
            if ($a.state -eq 'MISSING_DRIVER' -or $a.driverYear -eq 2006) {
                $worst = 'fail'
                $verTxt = if ($a.driverVersion) { "v$($a.driverVersion)" } else { 'no driver' }
                $dtTxt = if ($a.driverDate) { " ($($a.driverDate))" } else { ' (date unknown)' }
                $msgs += "$($a.name) $verTxt$dtTxt - MISSING/BASIC DRIVER"
                $summaries += "$($a.vendor): MISSING"
            } elseif ($null -ne $a.ageYears) {
                $msgs += "$($a.name) v$($a.driverVersion) ($($a.ageYears)y old)"
                if ($a.ageYears -gt 2 -and $worst -ne 'fail') { $worst = 'warn' }
                $summaries += "$($a.name) ($($a.ageYears)y)"
            } else {
                $verTxt = if ($a.driverVersion) { "v$($a.driverVersion)" } else { 'no driver' }
                $msgs += "$($a.name) $verTxt (driver date unknown)"
                if ($worst -eq 'ok') { $worst = 'warn' }
                $summaries += "$($a.name) (unknown age)"
            }
        }
        $sum = $summaries -join ' | '
    }
    $tests += [ordered]@{
        id       = 'drv_gpu'
        category = 'Drivers'
        name     = 'GPU Driver Age'
        status   = $worst
        summary  = $sum
        data     = @{ gpuCount = $adapters.Count }
        messages = @($msgs)
    }
}

if (-not $Test -or $Test -eq 'drv_sources') {
    $officialEndpoints = @(
        @{ key = 'windows_update'; label = 'Windows Update'; host = 'download.windowsupdate.com'; group = 'official' },
        @{ key = 'ms_catalog';     label = 'Microsoft Update Catalog'; host = 'catalog.update.microsoft.com'; group = 'official' },
        @{ key = 'intel';          label = 'Intel Downloads'; host = 'downloadmirror.intel.com'; group = 'official' },
        @{ key = 'amd';            label = 'AMD Drivers'; host = 'drivers.amd.com'; group = 'official' },
        @{ key = 'dell';           label = 'Dell Drivers'; host = 'downloads.dell.com'; group = 'official' },
        @{ key = 'hp';             label = 'HP Drivers'; host = 'ftp.hp.com'; group = 'official' },
        @{ key = 'lenovo';         label = 'Lenovo Drivers'; host = 'download.lenovo.com'; group = 'official' }
    )
    $mirrorAndGitHubEndpoints = @(
        @{ key = 'github';          label = 'GitHub'; host = 'github.com'; group = 'github' },
        @{ key = 'github_api';      label = 'GitHub API / Releases'; host = 'api.github.com'; group = 'github' },
        @{ key = 'github_raw';      label = 'GitHub Raw'; host = 'raw.githubusercontent.com'; group = 'github' },
        @{ key = 'github_cdn';      label = 'GitHub Release Downloads'; host = 'objects.githubusercontent.com'; group = 'github' },
        @{ key = 'techpowerup';     label = 'TechPowerUp Mirror'; host = 'www.techpowerup.com'; group = 'mirror' },
        @{ key = 'majorgeeks';      label = 'MajorGeeks Mirror'; host = 'www.majorgeeks.com'; group = 'mirror' },
        @{ key = 'station_drivers'; label = 'Station-Drivers Mirror'; host = 'www.station-drivers.com'; group = 'mirror' },
        @{ key = 'sourceforge';     label = 'SourceForge / SDIO Mirror'; host = 'sourceforge.net'; group = 'mirror' }
    )
    $endpoints = @($officialEndpoints + $mirrorAndGitHubEndpoints)
    $epResults = Test-EndpointsParallel -Endpoints $endpoints -TimeoutMs 2000
    $epMap = [ordered]@{}
    $reachable = @()
    $blocked = @()
    $officialReachCount = 0
    $altReachCount = 0
    $githubReachable = $false
    $mirrorReachable = $false
    $msgs = @('--- Official Sources ---')

    foreach ($ep in $officialEndpoints) {
        $ok = [bool]$epResults[$ep.key]
        $epMap[$ep.key] = $ok
        if ($ok) {
            $officialReachCount++
            $reachable += $ep.key
            $msgs += "[REACHABLE] $($ep.label) ($($ep.host):443)"
        } else {
            $blocked += $ep.key
            $msgs += "[BLOCKED]   $($ep.label) ($($ep.host):443)"
        }
    }

    $msgs += '--- GitHub & Mirror Sources ---'
    foreach ($ep in $mirrorAndGitHubEndpoints) {
        $ok = [bool]$epResults[$ep.key]
        $epMap[$ep.key] = $ok
        if ($ok) {
            $altReachCount++
            $reachable += $ep.key
            if ($ep.group -eq 'github') { $githubReachable = $true }
            if ($ep.group -eq 'mirror') { $mirrorReachable = $true }
            $msgs += "[REACHABLE] $($ep.label) ($($ep.host):443)"
        } else {
            $blocked += $ep.key
            $msgs += "[BLOCKED]   $($ep.label) ($($ep.host):443)"
        }
    }

    $officialReachable = ($officialReachCount -gt 0)

    if ($githubReachable -or $mirrorReachable) {
        $msgs += '--- Direct Mirror & GitHub Links ---'
        if ($epMap['techpowerup']) {
            $msgs += 'TechPowerUp Intel: https://www.techpowerup.com/download/intel-graphics-drivers/'
            $msgs += 'TechPowerUp AMD: https://www.techpowerup.com/download/amd-radeon-graphics-drivers/'
            $msgs += 'TechPowerUp NVIDIA: https://www.techpowerup.com/download/nvidia-geforce-graphics-drivers/'
        }
        if ($epMap['majorgeeks']) {
            $msgs += 'MajorGeeks Intel: https://www.majorgeeks.com/files/details/intel_graphics_driver_for_windows_10.html'
            $msgs += 'MajorGeeks AMD: https://www.majorgeeks.com/files/details/amd_auto_detect_and_install_radeon_graphics_drivers.html'
        }
        if ($epMap['station_drivers']) {
            $msgs += 'Station-Drivers: https://www.station-drivers.com/'
        }
        if ($epMap['sourceforge']) {
            $msgs += 'Snappy Driver Installer Origin: https://sourceforge.net/projects/snappy-driver-installer-origin/files/'
        }
        if ($githubReachable) {
            $msgs += 'OpenDriverUpdater (GitHub): https://github.com/OpenDriverUpdater/OpenDriverUpdater/releases'
            $msgs += 'Driver Store Explorer (GitHub): https://github.com/lostindark/DriverStoreExplorer/releases'
            $msgs += 'TinyNvidiaUpdateChecker (GitHub): https://github.com/HawaiiBeach/TinyNvidiaUpdateChecker/releases'
            $msgs += 'Radeon Software Slimmer (GitHub): https://github.com/GSDragoon/RadeonSoftwareSlimmer/releases'
        }
    }

    $usbInfTotal = Get-UsbDriverInfCount -ExplicitRoot $DriversRoot
    $sourceConfigured = -not [string]::IsNullOrWhiteSpace($DriverSource)
    $sourceReachable = $false
    $sourceInfCount = 0
    $sourceNote = 'not set'

    if ($sourceConfigured) {
        if ($DriverSource -match '^https?://') {
            $hr = Test-DriverSourceHttp -Url $DriverSource
            $sourceReachable = [bool]$hr.reachable
            $sourceNote = if ($sourceReachable) { "REACHABLE ($($hr.detail))" } else { "BLOCKED/UNREACHABLE ($($hr.detail))" }
            $msgs += "[CAMPUS URL] $DriverSource -> $sourceNote"
        } else {
            try {
                if (Test-Path -LiteralPath $DriverSource -PathType Container) {
                    $sourceReachable = $true
                    $allInfs = @(Get-ChildItem -LiteralPath $DriverSource -Filter '*.inf' -Recurse -File -ErrorAction SilentlyContinue)
                    $sourceInfCount = $allInfs.Count
                    $sourceNote = "REACHABLE ($sourceInfCount .inf)"
                    $msgs += "[CAMPUS SHARE] $DriverSource -> $sourceNote"
                } else {
                    $sourceReachable = $false
                    $sourceNote = 'UNREACHABLE'
                    $msgs += "[CAMPUS SHARE] $DriverSource -> UNREACHABLE"
                }
            } catch {
                $sourceReachable = $false
                $sourceNote = "ERROR ($($_.Exception.Message))"
                $msgs += "[CAMPUS SHARE] $DriverSource -> $sourceNote"
            }
        }
    } else {
        $msgs += '[CAMPUS SOURCE] Not configured (set in Settings -> Campus driver source)'
    }
    $msgs += "[USB OFFLINE] $usbInfTotal .inf file(s) found under drivers\\"

    $st = if ($sourceConfigured -and -not $sourceReachable) {
        'warn'
    } elseif ($usbInfTotal -eq 0 -and $reachable.Count -eq 0 -and -not $sourceReachable) {
        'warn'
    } else {
        'ok'
    }

    $sum = if ($sourceConfigured -and $sourceReachable) {
        "Official $officialReachCount/$($officialEndpoints.Count) | Mirrors/GitHub $altReachCount/$($mirrorAndGitHubEndpoints.Count) - Campus source $sourceNote"
    } else {
        "Official $officialReachCount/$($officialEndpoints.Count) | Mirrors/GitHub $altReachCount/$($mirrorAndGitHubEndpoints.Count) (Campus: $sourceNote | USB: $usbInfTotal .inf)"
    }

    $tests += [ordered]@{
        id       = 'drv_sources'
        category = 'Drivers'
        name     = 'Campus Driver Sources Reachability'
        status   = $st
        summary  = $sum
        data     = @{
            driverSource          = $DriverSource
            driverSourceReachable = [bool]$sourceReachable
            driverSourceInfCount  = [int]$sourceInfCount
            usbInfTotal           = [int]$usbInfTotal
            officialReachable     = [bool]$officialReachable
            mirrorReachable       = [bool]$mirrorReachable
            githubReachable       = [bool]$githubReachable
            endpoints             = $epMap
            reachableSources      = @($reachable)
            blockedSources        = @($blocked)
        }
        messages = @($msgs)
    }
}

Write-Result -Id 'diag_drivers' -Status 'ok' -Summary "Ran $($tests.Count) driver tests" -Data @{ tests = $tests } -Messages @()
exit 0
