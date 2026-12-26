param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [ValidateSet('List', 'Browse', 'Restore', 'Create')]
    [string]$Operation = 'List',
    [string]$ShadowId = '',
    [string]$SubPath = '',
    [string]$RestoreDest = '',
    [string]$TestSnapshotDir = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'storage_vss' -Status 'unsupported' -Summary 'Shadow copy operations cannot be undone automatically' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}

$isTestMode = $false
$resolvedTestRoot = ''
if (-not [string]::IsNullOrWhiteSpace($TestSnapshotDir)) {
    try {
        $tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\') + '\'
        $cand = [System.IO.Path]::GetFullPath($TestSnapshotDir.Trim().Trim('"')).TrimEnd('\')
        if (-not $cand.StartsWith($tempRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw 'Outside TEMP'
        }
        $rel = $cand.Substring($tempRoot.Length)
        $firstSeg = ($rel -split '[\\/]')[0]
        if (-not $firstSeg.StartsWith('ittoolkit_vss_test_', [System.StringComparison]::OrdinalIgnoreCase)) {
            throw 'Invalid prefix'
        }
        $resolvedTestRoot = $cand
        $isTestMode = $true
    } catch {
        Write-Result -Id 'storage_vss' -Status 'fail' `
            -Summary 'BLOCKED: Invalid TestSnapshotDir (must be under %TEMP%\ittoolkit_vss_test_*)' `
            -Data @{ blocked = $true } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }
}

function Resolve-SafeSubPath {
    param([AllowEmptyString()][string]$Raw)
    if ([string]::IsNullOrWhiteSpace($Raw)) { return @{ ok = $true; value = '' } }
    $s = $Raw.Trim()
    if ($s -match '^[A-Za-z]:' -or $s.StartsWith('\\')) {
        return @{ ok = $false; value = '' }
    }
    $badChars = [System.IO.Path]::GetInvalidFileNameChars()
    $segs = @($s -split '[\\/]' | Where-Object { $_ -ne '' })
    $cleanSegs = @()
    foreach ($seg in $segs) {
        if ($seg -eq '..' -or $seg -eq '.') {
            return @{ ok = $false; value = '' }
        }
        foreach ($ch in $badChars) {
            if ($seg.IndexOf($ch) -ge 0) {
                return @{ ok = $false; value = '' }
            }
        }
        $cleanSegs += $seg
    }
    return @{ ok = $true; value = ($cleanSegs -join '\') }
}

function Test-BlockedRestoreDest {
    param([string]$DestPath)
    if ([string]::IsNullOrWhiteSpace($DestPath)) { return $true }
    try {
        $norm = [System.IO.Path]::GetFullPath($DestPath.Trim().Trim('"')).TrimEnd('\')
    } catch {
        return $true
    }
    if ($norm -match '^[A-Za-z]:$') { return $true }
    $lower = $norm.ToLowerInvariant()
    $blockedRoots = @(
        'c:\windows',
        'c:\windows\system32',
        'c:\windows\syswow64',
        'c:\program files',
        'c:\program files (x86)',
        'c:\programdata'
    )
    foreach ($br in $blockedRoots) {
        if ($lower -eq $br -or $lower.StartsWith("$br\")) {
            return $true
        }
    }
    return $false
}

$subCheck = Resolve-SafeSubPath -Raw $SubPath
if (-not $subCheck.ok) {
    Write-Result -Id 'storage_vss' -Status 'fail' `
        -Summary 'BLOCKED: Invalid SubPath (path traversal not allowed)' `
        -Data @{ blocked = $true; subPath = $SubPath } `
        -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}
$normSub = $subCheck.value
$isAdmin = Test-IsAdmin

function Get-ShadowList {
    if ($isTestMode) {
        return @([ordered]@{
            id           = 'TEST-SHADOW'
            volumeName   = $resolvedTestRoot
            driveLetter  = 'TEST:'
            deviceObject = $resolvedTestRoot
            installDate  = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
        })
    }

    $volMap = @{}
    foreach ($v in @(Get-CimInstance -ClassName Win32_Volume -ErrorAction SilentlyContinue)) {
        if ($v.DeviceID -and $v.DriveLetter) {
            $volMap[([string]$v.DeviceID).TrimEnd('\').ToLowerInvariant()] = [string]$v.DriveLetter
        }
    }
    $list = @()
    foreach ($sc in @(Get-CimInstance -ClassName Win32_ShadowCopy -ErrorAction SilentlyContinue)) {
        $vKey = ([string]$sc.VolumeName).TrimEnd('\').ToLowerInvariant()
        $dl = if ($volMap.ContainsKey($vKey)) { $volMap[$vKey] } else { '' }
        $instDate = ''
        try {
            if ($sc.InstallDate) { $instDate = ([datetime]$sc.InstallDate).ToString('yyyy-MM-dd HH:mm:ss') }
        } catch {
            $instDate = [string]$sc.InstallDate
        }
        $list += [ordered]@{
            id           = [string]$sc.ID
            volumeName   = [string]$sc.VolumeName
            driveLetter  = $dl
            deviceObject = [string]$sc.DeviceObject
            installDate  = $instDate
        }
    }
    return @($list | Sort-Object -Property installDate -Descending)
}

function Get-ShadowRootById {
    param([string]$Id)
    if ($isTestMode) { return $resolvedTestRoot }
    $all = @(Get-ShadowList)
    $match = $all | Where-Object { $_.id -eq $Id } | Select-Object -First 1
    if ($null -eq $match) { return '' }
    return [string]$match.deviceObject
}

try {
    if ($Operation -eq 'List') {
        if (-not $isTestMode -and -not $isAdmin) {
            Write-Result -Id 'storage_vss' -Status 'needs_admin' `
                -Summary 'Administrator privileges required to list Volume Shadow Copies' `
                -Data @{ isAdmin = $false; shadows = @() } `
                -Messages @('Click [ ELEVATE ] to inspect or restore from shadow copies.') `
                -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $shadows = @(Get-ShadowList)
        Write-Result -Id 'storage_vss' -Status 'ok' `
            -Summary "Found $($shadows.Count) shadow copy snapshot(s)" `
            -Data @{ isAdmin = $isAdmin; count = $shadows.Count; shadows = @($shadows) } `
            -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'Browse') {
        if (-not $isTestMode -and -not $isAdmin) {
            Write-Result -Id 'storage_vss' -Status 'needs_admin' `
                -Summary 'Administrator privileges required to browse Volume Shadow Copies' `
                -Data @{ isAdmin = $false } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $root = Get-ShadowRootById -Id $ShadowId
        if ([string]::IsNullOrWhiteSpace($root)) {
            Write-Result -Id 'storage_vss' -Status 'fail' -Summary "Shadow copy not found: $ShadowId" `
                -Data @{ shadowId = $ShadowId } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $fullDir = if ($normSub) { "$($root.TrimEnd('\'))\$normSub" } else { "$($root.TrimEnd('\'))\" }
        $di = New-Object System.IO.DirectoryInfo($fullDir)
        if (-not $di.Exists) {
            Write-Result -Id 'storage_vss' -Status 'fail' -Summary "Folder not found inside snapshot: $normSub" `
                -Data @{ shadowId = $ShadowId; subPath = $normSub } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $entries = @()
        try {
            foreach ($sub in ($di.EnumerateDirectories() | Sort-Object Name)) {
                if ($entries.Count -ge 300) { break }
                $rel = if ($normSub) { "$normSub\$($sub.Name)" } else { $sub.Name }
                $entries += [ordered]@{
                    name          = [string]$sub.Name
                    relativePath  = $rel
                    isDir         = $true
                    bytes         = [int64]0
                    lastWriteTime = $sub.LastWriteTime.ToString('yyyy-MM-dd HH:mm')
                }
            }
        } catch {}
        try {
            foreach ($fi in ($di.EnumerateFiles() | Sort-Object Name)) {
                if ($entries.Count -ge 300) { break }
                $rel = if ($normSub) { "$normSub\$($fi.Name)" } else { $fi.Name }
                $entries += [ordered]@{
                    name          = [string]$fi.Name
                    relativePath  = $rel
                    isDir         = $false
                    bytes         = [int64]$fi.Length
                    lastWriteTime = $fi.LastWriteTime.ToString('yyyy-MM-dd HH:mm')
                }
            }
        } catch {}

        $parentSub = $null
        if ($normSub) {
            $idx = $normSub.LastIndexOf('\')
            $parentSub = if ($idx -ge 0) { $normSub.Substring(0, $idx) } else { '' }
        }

        Write-Result -Id 'storage_vss' -Status 'ok' `
            -Summary "Listed $($entries.Count) item(s) in snapshot" `
            -Data @{
                shadowId      = if ($isTestMode) { 'TEST-SHADOW' } else { $ShadowId }
                subPath       = $normSub
                parentSubPath = $parentSub
                entries       = @($entries)
            } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'Restore') {
        if (-not $isTestMode -and -not $isAdmin) {
            Write-Result -Id 'storage_vss' -Status 'needs_admin' `
                -Summary 'Administrator privileges required to restore from Volume Shadow Copies' `
                -Data @{ isAdmin = $false } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if ([string]::IsNullOrWhiteSpace($normSub)) {
            Write-Result -Id 'storage_vss' -Status 'fail' -Summary 'SubPath is required to restore an item' `
                -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if (Test-BlockedRestoreDest -DestPath $RestoreDest) {
            Write-Result -Id 'storage_vss' -Status 'fail' `
                -Summary "BLOCKED: Unsafe RestoreDest '$RestoreDest' (pick a dedicated recovery folder)" `
                -Data @{ blocked = $true; restoreDest = $RestoreDest } `
                -Messages @('System folders and bare drive roots cannot be used as recovery destinations.') `
                -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $root = Get-ShadowRootById -Id $ShadowId
        if ([string]::IsNullOrWhiteSpace($root)) {
            Write-Result -Id 'storage_vss' -Status 'fail' -Summary "Shadow copy not found: $ShadowId" `
                -Data @{ shadowId = $ShadowId } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $srcPath = "$($root.TrimEnd('\'))\$normSub"
        $isDir = [System.IO.Directory]::Exists($srcPath)
        $isFile = [System.IO.File]::Exists($srcPath)
        if (-not $isDir -and -not $isFile) {
            Write-Result -Id 'storage_vss' -Status 'fail' -Summary "Item not found in snapshot: $normSub" `
                -Data @{ subPath = $normSub } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $destRoot = [System.IO.Path]::GetFullPath($RestoreDest.Trim().Trim('"'))
        $leaf = [System.IO.Path]::GetFileName($normSub)
        $targetPath = Join-Path $destRoot $leaf
        if (Test-Path -LiteralPath $targetPath) {
            $stamp = Get-Date -Format 'HHmmss'
            if ($isFile) {
                $base = [System.IO.Path]::GetFileNameWithoutExtension($leaf)
                $ext = [System.IO.Path]::GetExtension($leaf)
                $targetPath = Join-Path $destRoot "${base}_recovered_${stamp}${ext}"
            } else {
                $targetPath = Join-Path $destRoot "${leaf}_recovered_${stamp}"
            }
            if (Test-Path -LiteralPath $targetPath) {
                $suf = [Guid]::NewGuid().ToString('N').Substring(0, 4)
                $targetPath = "${targetPath}_${suf}"
            }
        }

        if ($Mode -eq 'Preview') {
            $ch = Write-Change -Type 'file' -Target $targetPath -Before 'snapshot item' -After 'would restore'
            Write-Result -Id 'storage_vss' -Status 'ok' -Summary "Preview: will restore '$leaf' to $targetPath" `
                -Data @{ subPath = $normSub; targetPath = $targetPath; isDir = $isDir } `
                -Messages @() -Changed @($ch) -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        if (-not (Test-Path -LiteralPath $destRoot)) {
            New-Item -ItemType Directory -Path $destRoot -Force | Out-Null
        }

        $filesCopied = 0
        $bytesCopied = [int64]0
        if ($isFile) {
            [System.IO.File]::Copy($srcPath, $targetPath, $false)
            $fi = New-Object System.IO.FileInfo($targetPath)
            $filesCopied = 1
            $bytesCopied = [int64]$fi.Length
        } else {
            Copy-Item -LiteralPath $srcPath -Destination $targetPath -Recurse -Force -ErrorAction Stop
            $sz = Get-FolderSizeSafe -Path $targetPath
            $filesCopied = [int]$sz.fileCount
            $bytesCopied = [int64]$sz.bytes
        }

        if (-not (Test-Path -LiteralPath $targetPath)) {
            Write-Result -Id 'storage_vss' -Status 'fail' -Summary "Restore failed: target not created ($targetPath)" `
                -Data @{ targetPath = $targetPath } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }

        $changes = @((Write-Change -Type 'file' -Target $targetPath -Before 'snapshot item' -After "restored ($filesCopied file(s))"))
        Write-Result -Id 'storage_vss' -Status 'ok' `
            -Summary "Restored '$leaf' to $targetPath ($filesCopied file(s))" `
            -Data @{ targetPath = $targetPath; filesCopied = $filesCopied; bytesCopied = $bytesCopied; isDir = $isDir } `
            -Messages @() -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Operation -eq 'Create') {
        if (-not $isAdmin) {
            Write-Result -Id 'storage_vss' -Status 'needs_admin' `
                -Summary 'Administrator privileges required to create a Volume Shadow Copy' `
                -Data @{ isAdmin = $false } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        if ($Mode -eq 'Preview') {
            $ch = Write-Change -Type 'shadow' -Target 'C:\' -Before 'existing snapshots' -After 'create ClientAccessible shadow copy'
            Write-Result -Id 'storage_vss' -Status 'ok' -Summary 'Preview: will create a new Volume Shadow Copy on C:\' `
                -Data @{} -Messages @() -Changed @($ch) -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $res = Invoke-CimMethod -ClassName Win32_ShadowCopy -MethodName Create -Arguments @{ Volume = 'C:\'; Context = 'ClientAccessible' } -ErrorAction Stop
        if ($res.ReturnValue -ne 0) {
            Write-Result -Id 'storage_vss' -Status 'fail' -Summary "Failed to create shadow copy (code=$($res.ReturnValue))" `
                -Data @{ returnValue = [int]$res.ReturnValue } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
            exit 0
        }
        $newId = [string]$res.ShadowID
        $changes = @((Write-Change -Type 'shadow' -Target "C:\ ($newId)" -Before 'none' -After 'created'))
        Write-Result -Id 'storage_vss' -Status 'ok' -Summary "Created shadow copy on C:\ ($newId)" `
            -Data @{ shadowId = $newId } -Messages @() -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }
} catch {
    Write-Result -Id 'storage_vss' -Status 'fail' -Summary "Shadow copy operation '$Operation' failed" `
        -Data @{ operation = $Operation; shadowId = $ShadowId } `
        -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
}
exit 0
