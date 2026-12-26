param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$MountPoint = '',
    [ValidateSet('Status', 'Suspend', 'Resume', 'ExportKey')]
    [string]$Operation = 'Status',
    [int]$RebootCount = 1,
    [string]$ExportDir = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'storage_bitlocker' -Status 'unsupported' -Summary 'Use Resume/Suspend operations to manage BitLocker state' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}

$isAdmin = Test-IsAdmin
if (-not $isAdmin) {
    Write-Result -Id 'storage_bitlocker' -Status 'needs_admin' `
        -Summary 'Administrator privileges required for BitLocker management' `
        -Data @{ isAdmin = $false; volumes = @() } `
        -Messages @('Click [ ELEVATE ] to inspect or manage BitLocker protection.') `
        -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}

function Get-BitLockerVolumeList {
    $vols = @()
    try {
        $blVols = @(Get-BitLockerVolume -ErrorAction Stop)
        foreach ($bv in $blVols) {
            $protTypes = @()
            foreach ($kp in @($bv.KeyProtector)) {
                if ($kp -and $kp.KeyProtectorType) {
                    $protTypes += [string]$kp.KeyProtectorType
                }
            }
            $vols += [ordered]@{
                mountPoint        = [string]$bv.MountPoint
                volumeStatus      = [string]$bv.VolumeStatus
                protectionStatus  = [string]$bv.ProtectionStatus
                lockStatus        = [string]$bv.LockStatus
                encryptionPct     = [double]$bv.EncryptionPercentage
                encryptionMethod  = [string]$bv.EncryptionMethod
                keyProtectorTypes = @($protTypes)
            }
        }
        return @($vols)
    } catch {}

    # Fallback: parse manage-bde -status
    if (-not (Get-Command 'manage-bde' -ErrorAction SilentlyContinue)) { return @() }
    $prevEap = $ErrorActionPreference
    $raw = ''
    try {
        $ErrorActionPreference = 'Continue'
        $raw = ((& manage-bde -status 2>&1) | Out-String)
    } catch {
        return @()
    } finally {
        $ErrorActionPreference = $prevEap
    }
    $blocks = $raw -split '(?m)^Volume\s+'
    foreach ($blk in $blocks) {
        if ($blk -notmatch '^([A-Za-z]:)') { continue }
        $mp = $Matches[1].ToUpperInvariant()
        $conv = if ($blk -match 'Conversion Status:\s*(.+)') { $Matches[1].Trim() } else { 'Unknown' }
        $pct = if ($blk -match 'Percentage Encrypted:\s*([\d\.]+)%') { [double]::Parse($Matches[1], [System.Globalization.CultureInfo]::InvariantCulture) } else { 0 }
        $meth = if ($blk -match 'Encryption Method:\s*(.+)') { $Matches[1].Trim() } else { 'None' }
        $prot = if ($blk -match 'Protection Status:\s*(.+)') { $Matches[1].Trim() } else { 'Unknown' }
        $lock = if ($blk -match 'Lock Status:\s*(.+)') { $Matches[1].Trim() } else { 'Unknown' }
        $vols += [ordered]@{
            mountPoint        = $mp
            volumeStatus      = $conv
            protectionStatus  = $prot
            lockStatus        = $lock
            encryptionPct     = $pct
            encryptionMethod  = $meth
            keyProtectorTypes = @()
        }
    }
    return @($vols)
}

try {
    if ($Mode -eq 'Preview' -or $Operation -eq 'Status') {
        $vols = @(Get-BitLockerVolumeList)
        Write-Result -Id 'storage_bitlocker' -Status 'ok' `
            -Summary "Found $($vols.Count) BitLocker volume(s)" `
            -Data @{ isAdmin = $true; volumes = @($vols) } `
            -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $mpNorm = ([string]$MountPoint).Trim().TrimEnd('\').ToUpperInvariant()
    if ($mpNorm -notmatch '^[A-Za-z]:$') {
        Write-Result -Id 'storage_bitlocker' -Status 'fail' -Summary "Invalid MountPoint '$MountPoint' (expected e.g. C:)" `
            -Data @{ isAdmin = $true; volumes = @() } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $clampedReboots = [Math]::Max(1, [Math]::Min(15, $RebootCount))
    $changes = @()
    $prevEap = $ErrorActionPreference

    switch ($Operation) {
        'Suspend' {
            try {
                Suspend-BitLocker -MountPoint $mpNorm -RebootCount $clampedReboots -ErrorAction Stop | Out-Null
            } catch {
                try {
                    $ErrorActionPreference = 'Continue'
                    $out = ((& manage-bde -protectors -disable $mpNorm -rc $clampedReboots 2>&1) | Out-String).Trim()
                    if ($LASTEXITCODE -ne 0) { throw "manage-bde failed: $out" }
                } finally {
                    $ErrorActionPreference = $prevEap
                }
            }
            $changes += (Write-Change -Type 'bitlocker' -Target $mpNorm -Before 'protected' -After "suspended ($clampedReboots reboot(s))")
            $vols = @(Get-BitLockerVolumeList)
            Write-Result -Id 'storage_bitlocker' -Status 'ok' `
                -Summary "Suspended BitLocker on $mpNorm for $clampedReboots reboot(s)" `
                -Data @{ isAdmin = $true; mountPoint = $mpNorm; rebootCount = $clampedReboots; volumes = @($vols) } `
                -Messages @() -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        }
        'Resume' {
            try {
                Resume-BitLocker -MountPoint $mpNorm -ErrorAction Stop | Out-Null
            } catch {
                try {
                    $ErrorActionPreference = 'Continue'
                    $out = ((& manage-bde -protectors -enable $mpNorm 2>&1) | Out-String).Trim()
                    if ($LASTEXITCODE -ne 0) { throw "manage-bde failed: $out" }
                } finally {
                    $ErrorActionPreference = $prevEap
                }
            }
            $changes += (Write-Change -Type 'bitlocker' -Target $mpNorm -Before 'suspended' -After 'protected (resumed)')
            $vols = @(Get-BitLockerVolumeList)
            Write-Result -Id 'storage_bitlocker' -Status 'ok' `
                -Summary "Resumed BitLocker protection on $mpNorm" `
                -Data @{ isAdmin = $true; mountPoint = $mpNorm; volumes = @($vols) } `
                -Messages @() -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        }
        'ExportKey' {
            $keyLines = @()
            try {
                $bv = Get-BitLockerVolume -MountPoint $mpNorm -ErrorAction Stop
                foreach ($kp in @($bv.KeyProtector | Where-Object { $_.KeyProtectorType -eq 'RecoveryPassword' })) {
                    if ($kp.RecoveryPassword) {
                        $keyLines += "Protector ID: $($kp.KeyProtectorId)"
                        $keyLines += "Recovery Password: $($kp.RecoveryPassword)"
                        $keyLines += ''
                    }
                }
            } catch {
                if (Get-Command 'manage-bde' -ErrorAction SilentlyContinue) {
                    try {
                        $ErrorActionPreference = 'Continue'
                        $bdeOut = ((& manage-bde -protectors -get $mpNorm -Type RecoveryPassword 2>&1) | Out-String).Trim()
                        if ($LASTEXITCODE -eq 0 -and $bdeOut -match '\d{6}-\d{6}-\d{6}-\d{6}-\d{6}-\d{6}-\d{6}-\d{6}') {
                            $keyLines += $bdeOut
                        }
                    } catch {} finally {
                        $ErrorActionPreference = $prevEap
                    }
                }
            }

            if ($keyLines.Count -eq 0) {
                Write-Result -Id 'storage_bitlocker' -Status 'warn' `
                    -Summary "No BitLocker recovery password protector found on $mpNorm" `
                    -Data @{ isAdmin = $true; mountPoint = $mpNorm } `
                    -Messages @('Verify BitLocker is enabled with a Numerical Password protector.') `
                    -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
                exit 0
            }

            $outDir = if (-not [string]::IsNullOrWhiteSpace($ExportDir)) { $ExportDir.Trim() } else { Join-Path (Get-ToolkitRoot) 'reports' }
            if (-not (Test-Path -LiteralPath $outDir)) {
                New-Item -ItemType Directory -Path $outDir -Force | Out-Null
            }
            $pc = ([string]$env:COMPUTERNAME) -replace '[^A-Za-z0-9_-]', '_'
            $drv = $mpNorm.TrimEnd(':')
            $stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
            $outPath = Join-Path $outDir "BitLocker_${pc}_${drv}_${stamp}.txt"

            $contentLines = @(
                "IT Toolkit - BitLocker Recovery Key Export",
                "Computer: $pc",
                "Volume: $mpNorm",
                "Exported: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')",
                "------------------------------------------------------------"
            ) + $keyLines
            [System.IO.File]::WriteAllLines($outPath, [string[]]$contentLines, [System.Text.Encoding]::UTF8)

            $changes += (Write-Change -Type 'file' -Target $outPath -Before 'missing' -After 'exported recovery key')
            Write-Result -Id 'storage_bitlocker' -Status 'ok' `
                -Summary "Exported BitLocker recovery key for $mpNorm to $outPath" `
                -Data @{ isAdmin = $true; mountPoint = $mpNorm; exportPath = $outPath } `
                -Messages @('Recovery password was written to file only and never logged.') `
                -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        }
    }
} catch {
    Write-Result -Id 'storage_bitlocker' -Status 'fail' -Summary "BitLocker operation '$Operation' failed" `
        -Data @{ isAdmin = $true; mountPoint = $MountPoint; operation = $Operation } `
        -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
}
exit 0
