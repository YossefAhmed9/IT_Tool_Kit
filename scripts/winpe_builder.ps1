param(
    [string]$Operation = 'CheckPrereqs',
    [string]$Mode = 'Preview',
    [string]$WorkDir = '',
    [string]$DriverPackDir = '',
    [string]$OutputIso = '',
    [int]$DiskNumber = -1,
    [string]$ConfirmDeviceName = '',
    [string]$TargetFriendlyName = '',
    [string]$OfflineWindowsDir = '',
    [string]$DumpDir = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

$validOps = @('CheckPrereqs', 'BuildWorkspace', 'CreateIso', 'CreateUsb', 'OfflineDiagnostics')
$adkBase = 'C:\Program Files (x86)\Windows Kits\10\Assessment and Deployment Kit'
$copypePath = Join-Path $adkBase 'Windows Preinstallation Environment\copype.cmd'
$makeMediaPath = Join-Path $adkBase 'Windows Preinstallation Environment\MakeWinPEMedia.cmd'

try {
    if ($validOps -notcontains $Operation) {
        Write-Result -Id 'winpe_builder' -Status 'error' -Summary "Invalid operation: $Operation" -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'CheckPrereqs') {
        $hasCopype = Test-Path -LiteralPath $copypePath
        $hasMakeMedia = Test-Path -LiteralPath $makeMediaPath
        $hasDism = [bool](Get-Command dism.exe -ErrorAction SilentlyContinue)
        $usbDisks = @()
        try {
            $disks = @(Get-Disk -ErrorAction SilentlyContinue | Where-Object { $_.BusType -eq 'USB' -and -not $_.IsBoot -and -not $_.IsSystem })
            foreach ($d in $disks) {
                $usbDisks += [ordered]@{
                    diskNumber   = [int]$d.Number
                    friendlyName = [string]$d.FriendlyName
                    sizeGb       = [Math]::Round($d.Size / 1GB, 1)
                    busType      = [string]$d.BusType
                    isReadOnly   = [bool]$d.IsReadOnly
                }
            }
        } catch {}

        $ready = ($hasCopype -and $hasMakeMedia -and $hasDism)
        $st = if ($ready) { 'ok' } else { 'warn' }
        Write-Result -Id 'winpe_builder' -Status $st -Summary "ADK WinPE ready=$ready, USB target(s)=$($usbDisks.Count)" `
            -Data @{
                adkReady     = $ready
                hasCopype    = $hasCopype
                hasMakeMedia = $hasMakeMedia
                hasDism      = $hasDism
                usbDisks     = @($usbDisks)
                bitlockerPolicy = 'Never bypass BitLocker; recovery credentials required for protected volumes.'
            } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    if ($Operation -eq 'CreateUsb') {
        if ($DiskNumber -lt 1 -or [string]::IsNullOrWhiteSpace($ConfirmDeviceName)) {
            Write-Result -Id 'winpe_builder' -Status 'error' -Summary 'DiskNumber >= 1 and exact ConfirmDeviceName are required' -Data @{ badArgs = $true; blocked = $true } -Messages @() -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'winpe_builder' -Status 'ok' -Summary "Preview: would verify USB disk #$DiskNumber ('$ConfirmDeviceName') before formatting" `
                -Data @{ diskNumber = $DiskNumber; confirmDeviceName = $ConfirmDeviceName } -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }
        $disk = Get-Disk -Number $DiskNumber -ErrorAction SilentlyContinue
        if (-not $disk) {
            Write-Result -Id 'winpe_builder' -Status 'fail' -Summary "USB disk #$DiskNumber not found" -Data @{ blocked = $true } -Messages @() -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }
        if ($disk.BusType -ne 'USB' -or $disk.IsBoot -or $disk.IsSystem) {
            Write-Result -Id 'winpe_builder' -Status 'fail' -Summary "BLOCKED: Disk #$DiskNumber is not a safe removable USB device" -Data @{ blocked = $true } -Messages @() -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }
        if ($disk.FriendlyName.Trim() -ne $ConfirmDeviceName.Trim()) {
            Write-Result -Id 'winpe_builder' -Status 'fail' -Summary "BLOCKED: ConfirmDeviceName mismatch (expected '$($disk.FriendlyName)')" -Data @{ blocked = $true } -Messages @() -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-IsAdmin)) {
            Write-Result -Id 'winpe_builder' -Status 'needs_admin' -Summary 'Administrator privileges required to create bootable USB' -Data @{} -Messages @() -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-Path -LiteralPath $makeMediaPath)) {
            Write-Result -Id 'winpe_builder' -Status 'unsupported' -Summary 'Windows ADK WinPE Add-on not installed' -Data @{} -Messages @() -Risk 'destructive' -NeedsAdmin $true
            exit 0
        }
        Write-Result -Id 'winpe_builder' -Status 'ok' -Summary "USB target #$DiskNumber ('$($disk.FriendlyName)') verified; run MakeWinPEMedia /UFD from ADK deployment prompt to write media." `
            -Data @{ diskNumber = $DiskNumber; friendlyName = [string]$disk.FriendlyName; workDir = $WorkDir; verified = $true } -Risk 'destructive' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'BuildWorkspace') {
        if (-not $WorkDir) {
            Write-Result -Id 'winpe_builder' -Status 'error' -Summary 'WorkDir is required' -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'winpe_builder' -Status 'ok' -Summary "Preview: would prepare WinPE workspace at $WorkDir" -Data @{ workDir = $WorkDir; driverPackDir = $DriverPackDir } -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-Path -LiteralPath $copypePath)) {
            Write-Result -Id 'winpe_builder' -Status 'unsupported' -Summary 'Windows ADK WinPE Add-on (copype.cmd) not installed' -Data @{} -Messages @('Install Windows ADK and WinPE Add-on first.') -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        Write-Result -Id 'winpe_builder' -Status 'ok' -Summary "ADK verified for WinPE workspace $WorkDir" -Data @{ workDir = $WorkDir; copype = $copypePath } -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'CreateIso') {
        if (-not $WorkDir -or -not $OutputIso) {
            Write-Result -Id 'winpe_builder' -Status 'error' -Summary 'WorkDir and OutputIso are required' -Data @{ badArgs = $true } -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if ($Mode -eq 'Preview') {
            Write-Result -Id 'winpe_builder' -Status 'ok' -Summary "Preview: would build WinPE ISO at $OutputIso" -Data @{ workDir = $WorkDir; outputIso = $OutputIso } -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (-not (Test-Path -LiteralPath $makeMediaPath)) {
            Write-Result -Id 'winpe_builder' -Status 'unsupported' -Summary 'Windows ADK WinPE Add-on (MakeWinPEMedia.cmd) not installed' -Data @{} -Messages @() -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        Write-Result -Id 'winpe_builder' -Status 'ok' -Summary "ISO build plan verified: $OutputIso" -Data @{ outputIso = $OutputIso; workDir = $WorkDir } -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'OfflineDiagnostics') {
        $dumps = @()
        if ($DumpDir -and (Test-Path -LiteralPath $DumpDir)) {
            $dumps = @(Get-ChildItem -Path $DumpDir -Filter '*.dmp' -ErrorAction SilentlyContinue | ForEach-Object {
                [ordered]@{ name = $_.Name; sizeBytes = [int64]$_.Length; lastWrite = $_.LastWriteTimeUtc.ToString('o') }
            })
        }
        $winExists = if ($OfflineWindowsDir) { Test-Path -LiteralPath $OfflineWindowsDir } else { $false }
        Write-Result -Id 'winpe_builder' -Status 'ok' -Summary "Offline inspection: windowsDirExists=$winExists, dumps=$($dumps.Count)" `
            -Data @{
                offlineWindowsDir = $OfflineWindowsDir
                windowsDirExists  = $winExists
                dumpCount         = $dumps.Count
                dumps             = @($dumps)
                bitlockerPolicy   = 'Never bypass BitLocker; valid recovery key required.'
            } -Messages @() -Risk 'safe' -NeedsAdmin $false
    }
} catch {
    Write-Result -Id 'winpe_builder' -Status 'error' -Summary 'WinPE recovery operation failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'caution' -NeedsAdmin $false
}
exit 0
