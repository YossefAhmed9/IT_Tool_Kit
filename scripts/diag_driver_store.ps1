$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

function ConvertTo-ComparableVersion {
    param([AllowEmptyString()][string]$VersionText)
    if ([string]::IsNullOrWhiteSpace($VersionText)) { return [version]'0.0.0.0' }
    $clean = $VersionText.Trim()
    if ($clean -match '^(\d+)\.(\d+)(?:\.(\d+))?(?:\.(\d+))?') {
        $p1 = [int]$Matches[1]
        $p2 = [int]$Matches[2]
        $p3 = if ($Matches[3]) { [int]$Matches[3] } else { 0 }
        $p4 = if ($Matches[4]) { [int]$Matches[4] } else { 0 }
        try { return New-Object System.Version($p1, $p2, $p3, $p4) } catch {}
    }
    return [version]'0.0.0.0'
}

function ConvertTo-SortableDate {
    param([AllowEmptyString()][string]$DateText)
    if ([string]::IsNullOrWhiteSpace($DateText)) { return [datetime]::MinValue }
    $dt = [datetime]::MinValue
    if ([datetime]::TryParse($DateText.Trim(), [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::None, [ref]$dt)) {
        return $dt
    }
    if ([datetime]::TryParse($DateText.Trim(), [ref]$dt)) {
        return $dt
    }
    return [datetime]::MinValue
}

try {
    $pnputilCmd = Get-Command -Name 'pnputil.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $pnputilCmd) {
        Write-Result -Id 'diag_driver_store' -Status 'unsupported' -Summary 'pnputil.exe is not available on this host' `
            -Data @{ drivers = @(); duplicatePackages = @(); unsignedCount = 0; totalCount = 0 } `
            -Messages @('pnputil.exe not found in PATH.') -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    Write-Progress2 -Percent 20 -Text 'Enumerating Windows Driver Store packages via pnputil'
    $prevEap = $ErrorActionPreference
    $rawLines = @()
    $exitCode = -1
    try {
        $ErrorActionPreference = 'Continue'
        $rawLines = @(& $pnputilCmd.Source /enum-drivers 2>&1 | ForEach-Object { [string]$_ })
        $exitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }

    if ($exitCode -ne 0 -and $rawLines.Count -eq 0) {
        Write-Result -Id 'diag_driver_store' -Status 'fail' -Summary "pnputil /enum-drivers failed (exit $exitCode)" `
            -Data @{ drivers = @(); duplicatePackages = @(); unsignedCount = 0; totalCount = 0 } `
            -Messages @("pnputil.exe returned exit code $exitCode") -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    Write-Progress2 -Percent 60 -Text 'Parsing driver metadata and checking duplicates/signatures'
    $blocks = @()
    $current = $null

    foreach ($line in $rawLines) {
        $trimmed = $line.Trim()
        if ([string]::IsNullOrWhiteSpace($trimmed)) {
            if ($null -ne $current -and -not [string]::IsNullOrWhiteSpace($current.publishedName)) {
                $blocks += $current
            }
            $current = $null
            continue
        }

        if ($trimmed -match '^([^:]+):\s*(.*)$') {
            $key = $Matches[1].Trim().ToLowerInvariant()
            $val = $Matches[2].Trim()

            if ($key -eq 'published name') {
                if ($null -ne $current -and -not [string]::IsNullOrWhiteSpace($current.publishedName)) {
                    $blocks += $current
                }
                $current = @{
                    publishedName = $val
                    originalName  = ''
                    provider      = ''
                    class         = ''
                    date          = ''
                    version       = ''
                    signer        = ''
                }
                continue
            }

            if ($null -eq $current) { continue }

            switch ($key) {
                'original name' { $current.originalName = $val }
                'provider name' { $current.provider = $val }
                'class name' { $current.class = $val }
                'driver version' {
                    if ($val -match '^(\S+)\s+(\S+)$') {
                        $current.date = $Matches[1].Trim()
                        $current.version = $Matches[2].Trim()
                    } else {
                        $current.version = $val
                    }
                }
                'driver date and version' {
                    if ($val -match '^(\S+)\s+(\S+)$') {
                        $current.date = $Matches[1].Trim()
                        $current.version = $Matches[2].Trim()
                    } else {
                        $current.version = $val
                    }
                }
                'signer name' { $current.signer = $val }
            }
        }
    }
    if ($null -ne $current -and -not [string]::IsNullOrWhiteSpace($current.publishedName)) {
        $blocks += $current
    }

    $drivers = @()
    $unsignedCount = 0
    $groups = @{}

    foreach ($b in $blocks) {
        $signerTrimmed = if ($b.signer) { $b.signer.Trim() } else { '' }
        $isUnsigned = [string]::IsNullOrWhiteSpace($signerTrimmed) -or ($signerTrimmed -match '^(?i)not\s+signed|unsigned|none$')
        if ($isUnsigned) { $unsignedCount++ }

        $driverObj = [ordered]@{
            publishedName = [string]$b.publishedName
            originalName  = [string]$b.originalName
            provider      = [string]$b.provider
            class         = [string]$b.class
            date          = [string]$b.date
            version       = [string]$b.version
            signer        = if ($signerTrimmed) { $signerTrimmed } else { 'Not signed' }
            isSigned      = (-not $isUnsigned)
        }
        $drivers += $driverObj

        $origKey = ([string]$b.originalName).Trim().ToLowerInvariant()
        $provKey = ([string]$b.provider).Trim().ToLowerInvariant()
        $clsKey = ([string]$b.class).Trim().ToLowerInvariant()
        if ($origKey) {
            $gKey = "$origKey|$provKey|$clsKey"
            if (-not $groups.ContainsKey($gKey)) {
                $groups[$gKey] = New-Object System.Collections.ArrayList
            }
            [void]$groups[$gKey].Add($driverObj)
        }
    }

    $duplicatePackages = @()
    foreach ($gKey in ($groups.Keys | Sort-Object)) {
        $items = @($groups[$gKey])
        if ($items.Count -lt 2) { continue }

        $sortedItems = @($items | Sort-Object -Property @(
            @{ Expression = { ConvertTo-SortableDate -DateText $_.date }; Descending = $true },
            @{ Expression = { ConvertTo-ComparableVersion -VersionText $_.version }; Descending = $true },
            @{ Expression = { $_.publishedName }; Descending = $true }
        ))

        $newest = $sortedItems[0]
        $olderPublished = @()
        $pkgSummaries = @()
        for ($i = 0; $i -lt $sortedItems.Count; $i++) {
            $it = $sortedItems[$i]
            $isOlder = ($i -gt 0)
            if ($isOlder) { $olderPublished += [string]$it.publishedName }
            $pkgSummaries += [ordered]@{
                publishedName = [string]$it.publishedName
                version       = [string]$it.version
                date          = [string]$it.date
                isOlder       = [bool]$isOlder
            }
        }

        $duplicatePackages += [ordered]@{
            key                 = $gKey
            originalName        = [string]$newest.originalName
            provider            = [string]$newest.provider
            class               = [string]$newest.class
            count               = $sortedItems.Count
            newestPublishedName = [string]$newest.publishedName
            olderPublishedNames = @($olderPublished)
            packages            = @($pkgSummaries)
        }
    }

    $totalCount = $drivers.Count
    $warnings = @()
    $messages = @("Enumerated $totalCount third-party driver package(s) in Driver Store.")
    if ($duplicatePackages.Count -gt 0) {
        $warnings += "Found $($duplicatePackages.Count) driver family group(s) with duplicate older packages."
        $messages += "Duplicate groups: $($duplicatePackages.Count)"
    }
    if ($unsignedCount -gt 0) {
        $warnings += "Found $unsignedCount unsigned driver package(s)."
        $messages += "Unsigned packages: $unsignedCount"
    }
    if ($exitCode -ne 0) {
        $warnings += "pnputil exited with code $exitCode (partial output may have been returned)."
    }

    $status = if ($unsignedCount -gt 0 -or $duplicatePackages.Count -gt 0 -or $exitCode -ne 0) { 'warn' } else { 'ok' }
    $summary = "$totalCount driver package(s); $($duplicatePackages.Count) duplicate group(s); $unsignedCount unsigned"

    $data = [ordered]@{
        drivers           = @($drivers)
        duplicatePackages = @($duplicatePackages)
        unsignedCount     = [int]$unsignedCount
        totalCount        = [int]$totalCount
    }

    Write-Result -Id 'diag_driver_store' -Status $status -Summary $summary -Data $data -Messages $messages -Warnings $warnings -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'diag_driver_store' -Status 'fail' -Summary 'Driver Store diagnostic failed' `
        -Data @{ drivers = @(); duplicatePackages = @(); unsignedCount = 0; totalCount = 0 } `
        -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
