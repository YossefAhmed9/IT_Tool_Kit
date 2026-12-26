$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$isAdmin = Test-IsAdmin

function Format-SafeDriveLetter {
    param($RawLetter)
    if ($null -eq $RawLetter) { return '' }
    $s = [string]$RawLetter
    if ([string]::IsNullOrEmpty($s)) { return '' }
    $ch = $s[0]
    if ([int][char]$ch -eq 0) { return '' }
    if ($ch -match '^[A-Za-z]$') {
        return "$($ch.ToString().ToUpperInvariant()):"
    }
    return ''
}

try {
    $allDisks = @(Get-Disk -ErrorAction SilentlyContinue | Sort-Object Number)
    $allPhys = @(Get-PhysicalDisk -ErrorAction SilentlyContinue)
    $allParts = @(Get-Partition -ErrorAction SilentlyContinue)
    $allVols = @(Get-CimInstance -ClassName Win32_Volume -ErrorAction SilentlyContinue)

    $physById = @{}
    foreach ($pd in $allPhys) {
        if ($null -ne $pd.DeviceId) {
            $physById[[string]$pd.DeviceId] = $pd
        }
    }

    $volByLetter = @{}
    $volumesOut = @()
    foreach ($v in $allVols) {
        $dl = Format-SafeDriveLetter -RawLetter $v.DriveLetter
        $cap = [int64]($v.Capacity)
        $free = [int64]($v.FreeSpace)
        $sizeGb = if ($cap -gt 0) { [Math]::Round($cap / 1GB, 2) } else { 0 }
        $freeGb = if ($free -gt 0) { [Math]::Round($free / 1GB, 2) } else { 0 }
        $freePct = if ($cap -gt 0) { [Math]::Round(($free / [double]$cap) * 100, 1) } else { 0 }
        $volEntry = [ordered]@{
            driveLetter = $dl
            label       = if ($v.Label) { [string]$v.Label } else { '' }
            fileSystem  = if ($v.FileSystem) { [string]$v.FileSystem } else { '' }
            sizeGb      = $sizeGb
            freeGb      = $freeGb
            freePct     = $freePct
            driveType   = [int]$v.DriveType
        }
        $volumesOut += $volEntry
        if ($dl) {
            $volByLetter[$dl] = $volEntry
        }
    }

    $failPredList = @()
    if ($isAdmin) {
        try {
            $failPredList = @(Get-CimInstance -Namespace root\wmi -ClassName MSStorageDriver_FailurePredictStatus -ErrorAction SilentlyContinue)
        } catch {
            $failPredList = @()
        }
    }

    $disksOut = @()
    $allWarnings = @()
    $overall = 'ok'

    foreach ($dk in $allDisks) {
        $num = [int]$dk.Number
        $pd = $physById[[string]$num]
        $model = if ($pd -and $pd.FriendlyName) { [string]$pd.FriendlyName } elseif ($dk.FriendlyName) { [string]$dk.FriendlyName } else { "Disk $num" }
        $mediaType = if ($pd -and $pd.MediaType) { [string]$pd.MediaType } else { 'Unspecified' }
        $busType = if ($dk.BusType) { [string]$dk.BusType } elseif ($pd -and $pd.BusType) { [string]$pd.BusType } else { 'Unknown' }
        $healthStatus = if ($dk.HealthStatus) { [string]$dk.HealthStatus } elseif ($pd -and $pd.HealthStatus) { [string]$pd.HealthStatus } else { 'Unknown' }
        $opStatus = if ($dk.OperationalStatus) { ($dk.OperationalStatus -join ', ') } else { 'Unknown' }
        $sizeBytes = [int64]$dk.Size
        $sizeGb = if ($sizeBytes -gt 0) { [Math]::Round($sizeBytes / 1GB, 2) } else { 0 }
        $allocBytes = [int64]$dk.AllocatedSize
        $unallocGb = if ($sizeBytes -gt $allocBytes) { [Math]::Round(($sizeBytes - $allocBytes) / 1GB, 2) } else { 0 }

        $diskWarnings = @()
        if ($healthStatus -eq 'Unhealthy') {
            $overall = 'fail'
            $diskWarnings += "Disk $num ($model) reports HealthStatus = Unhealthy"
        } elseif ($healthStatus -eq 'Warning') {
            if ($overall -ne 'fail') { $overall = 'warn' }
            $diskWarnings += "Disk $num ($model) reports HealthStatus = Warning"
        }

        $smartAvailable = $false
        $smart = [ordered]@{
            temperature           = $null
            wear                  = $null
            powerOnHours          = $null
            readErrorsTotal       = $null
            writeErrorsTotal      = $null
            readErrorsUncorrected = $null
            flushLatencyMax       = $null
            predictFailure        = $null
            predictReason         = $null
        }

        if ($isAdmin -and $pd) {
            try {
                $rc = Get-StorageReliabilityCounter -PhysicalDisk $pd -ErrorAction Stop
                if ($rc) {
                    $smartAvailable = $true
                    $validTemp = ($null -ne $rc.Temperature -and $rc.Temperature -gt 0 -and $rc.Temperature -le 125)
                    $validWear = ($null -ne $rc.Wear -and $rc.Wear -ge 0 -and $rc.Wear -le 100)
                    $smart.temperature = if ($validTemp) { $rc.Temperature } else { $null }
                    $smart.wear = if ($validWear) { $rc.Wear } else { $null }
                    $smart.powerOnHours = $rc.PowerOnHours
                    $smart.readErrorsTotal = $rc.ReadErrorsTotal
                    $smart.writeErrorsTotal = $rc.WriteErrorsTotal
                    $smart.readErrorsUncorrected = $rc.ReadErrorsUncorrected
                    $smart.flushLatencyMax = $rc.FlushLatencyMax

                    if ($validWear) {
                        if ($rc.Wear -ge 95) {
                            $overall = 'fail'
                            $diskWarnings += "Disk $num ($model) SSD wear critical: $($rc.Wear)%"
                        } elseif ($rc.Wear -ge 80) {
                            if ($overall -ne 'fail') { $overall = 'warn' }
                            $diskWarnings += "Disk $num ($model) SSD wear high: $($rc.Wear)%"
                        }
                    }
                    if ($validTemp) {
                        if ($rc.Temperature -ge 70) {
                            $overall = 'fail'
                            $diskWarnings += "Disk $num ($model) temperature critical: $($rc.Temperature) C"
                        } elseif ($rc.Temperature -ge 60) {
                            if ($overall -ne 'fail') { $overall = 'warn' }
                            $diskWarnings += "Disk $num ($model) temperature warm: $($rc.Temperature) C"
                        }
                    }
                    if ($null -ne $rc.ReadErrorsUncorrected -and $rc.ReadErrorsUncorrected -gt 0) {
                        if ($overall -ne 'fail') { $overall = 'warn' }
                        $diskWarnings += "Disk $num ($model) has $($rc.ReadErrorsUncorrected) uncorrected read error(s)"
                    }
                }
            } catch {}

            if ($failPredList.Count -gt 0) {
                $modelToken = ($model -replace '\s+', '').ToLowerInvariant()
                foreach ($fp in $failPredList) {
                    $instNorm = ([string]$fp.InstanceName -replace '[_\s]+', '').ToLowerInvariant()
                    $matched = ($modelToken.Length -ge 6 -and $instNorm.Contains($modelToken.Substring(0, [Math]::Min(10, $modelToken.Length))))
                    if ($matched) {
                        $smartAvailable = $true
                        $smart.predictFailure = [bool]$fp.PredictFailure
                        $smart.predictReason = $fp.Reason
                        if ($fp.PredictFailure) {
                            $overall = 'fail'
                            $diskWarnings += "Disk $num ($model) SMART predicts imminent failure (reason=$($fp.Reason))"
                        }
                        break
                    }
                }
            }
        }

        $diskParts = @($allParts | Where-Object { $_.DiskNumber -eq $num } | Sort-Object PartitionNumber)
        $partsOut = @()
        foreach ($p in $diskParts) {
            $dl = Format-SafeDriveLetter -RawLetter $p.DriveLetter
            $vol = if ($dl -and $volByLetter.ContainsKey($dl)) { $volByLetter[$dl] } else { $null }
            $pType = if ($p.Type) { [string]$p.Type } else { 'Unknown' }
            $fsName = if ($vol) { [string]$vol.fileSystem } else { '' }
            $isRaw = ($dl -and $vol -and ([string]::IsNullOrWhiteSpace($fsName) -or $fsName -eq 'RAW'))
            if ($isRaw) {
                if ($overall -ne 'fail') { $overall = 'warn' }
                $diskWarnings += "Partition $num.$($p.PartitionNumber) ($dl) appears RAW / unformatted"
            }
            $partsOut += [ordered]@{
                partitionNumber = [int]$p.PartitionNumber
                driveLetter     = $dl
                label           = if ($vol) { [string]$vol.label } else { '' }
                fileSystem      = $fsName
                type            = $pType
                sizeGb          = [Math]::Round([double]$p.Size / 1GB, 2)
                freeGb          = if ($vol) { $vol.freeGb } else { $null }
                freePct         = if ($vol) { $vol.freePct } else { $null }
                isBoot          = [bool]$p.IsBoot
                isSystem        = [bool]$p.IsSystem
                isRaw           = [bool]$isRaw
            }
        }

        $allWarnings += @($diskWarnings)
        $disksOut += [ordered]@{
            number            = $num
            model             = $model
            mediaType         = $mediaType
            busType           = $busType
            partitionStyle    = [string]$dk.PartitionStyle
            healthStatus      = $healthStatus
            operationalStatus = $opStatus
            sizeBytes         = $sizeBytes
            sizeGb            = $sizeGb
            allocatedBytes    = $allocBytes
            unallocatedGb     = $unallocGb
            smartAvailable    = [bool]$smartAvailable
            smart             = $smart
            warnings          = @($diskWarnings)
            partitions        = @($partsOut)
        }
    }

    $sum = "Found $($disksOut.Count) disk(s) and $($volumesOut.Count) volume(s)" + $(if (-not $isAdmin) { ' (elevate for SMART temp/wear)' } else { '' })
    Write-Result -Id 'storage_disks_smart' -Status $overall -Summary $sum -Data @{
        isAdmin     = $isAdmin
        diskCount   = $disksOut.Count
        volumeCount = $volumesOut.Count
        disks       = @($disksOut)
        volumes     = @($volumesOut)
    } -Messages @($allWarnings)
} catch {
    Write-Result -Id 'storage_disks_smart' -Status 'fail' -Summary 'Failed to inspect disks and SMART status' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
