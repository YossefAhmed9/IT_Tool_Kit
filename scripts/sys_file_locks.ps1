param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$TargetPath = '',
    [ValidateSet('Inspect', 'KillLockers', 'KillAndDelete')]
    [string]$Action = 'Inspect'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'internals_file_locks' -Status 'unsupported' -Summary 'File unlock/delete operations cannot be undone' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
    exit 0
}

if (-not ('ITToolkitRestartManager' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public sealed class ITToolkitLockerInfo
{
    public int Pid;
    public string AppName;
    public string ServiceName;
    public string AppType;
}

public static class ITToolkitRestartManager
{
    private const int ERROR_SUCCESS = 0;
    private const int ERROR_MORE_DATA = 234;
    private const int CCH_RM_MAX_APP_NAME = 255;
    private const int CCH_RM_MAX_SVC_NAME = 63;

    [StructLayout(LayoutKind.Sequential)]
    private struct RM_UNIQUE_PROCESS
    {
        public int dwProcessId;
        public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime;
    }

    private enum RM_APP_TYPE
    {
        RmUnknownApp = 0,
        RmMainWindow = 1,
        RmOtherWindow = 2,
        RmService = 3,
        RmExplorer = 4,
        RmConsole = 5,
        RmCritical = 1000
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct RM_PROCESS_INFO
    {
        public RM_UNIQUE_PROCESS Process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = CCH_RM_MAX_APP_NAME + 1)]
        public string strAppName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = CCH_RM_MAX_SVC_NAME + 1)]
        public string strServiceShortName;
        public RM_APP_TYPE ApplicationType;
        public uint AppStatus;
        public uint TSSessionId;
        [MarshalAs(UnmanagedType.Bool)]
        public bool bRestartable;
    }

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    private static extern int RmStartSession(out uint pSessionHandle, int dwSessionFlags, string strSessionKey);

    [DllImport("rstrtmgr.dll")]
    private static extern int RmEndSession(uint pSessionHandle);

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    private static extern int RmRegisterResources(
        uint pSessionHandle,
        uint nFiles,
        string[] rgsFileNames,
        uint nApplications,
        IntPtr rgApplications,
        uint nServices,
        string[] rgsServiceNames);

    [DllImport("rstrtmgr.dll")]
    private static extern int RmGetList(
        uint dwSessionHandle,
        out uint pnProcInfoNeeded,
        ref uint pnProcInfo,
        [In, Out] RM_PROCESS_INFO[] rgAffectedApps,
        ref uint lpdwRebootReasons);

    public static List<ITToolkitLockerInfo> GetLockingProcesses(string[] paths)
    {
        var list = new List<ITToolkitLockerInfo>();
        if (paths == null || paths.Length == 0) return list;

        uint sessionHandle = 0;
        string sessionKey = Guid.NewGuid().ToString("N");
        int startRes = RmStartSession(out sessionHandle, 0, sessionKey);
        if (startRes != ERROR_SUCCESS)
        {
            throw new InvalidOperationException("RmStartSession failed with error " + startRes);
        }

        try
        {
            int regRes = RmRegisterResources(sessionHandle, (uint)paths.Length, paths, 0, IntPtr.Zero, 0, null);
            if (regRes != ERROR_SUCCESS)
            {
                throw new InvalidOperationException("RmRegisterResources failed with error " + regRes);
            }

            uint needed = 0;
            uint count = 0;
            uint reasons = 0;
            RM_PROCESS_INFO[] infos = null;

            for (int attempt = 0; attempt < 3; attempt++)
            {
                int listRes = RmGetList(sessionHandle, out needed, ref count, infos, ref reasons);
                if (listRes == ERROR_SUCCESS)
                {
                    if (infos != null)
                    {
                        for (int i = 0; i < count; i++)
                        {
                            list.Add(new ITToolkitLockerInfo
                            {
                                Pid = infos[i].Process.dwProcessId,
                                AppName = infos[i].strAppName ?? "",
                                ServiceName = infos[i].strServiceShortName ?? "",
                                AppType = infos[i].ApplicationType.ToString()
                            });
                        }
                    }
                    break;
                }
                if (listRes == ERROR_MORE_DATA)
                {
                    count = needed;
                    infos = new RM_PROCESS_INFO[count];
                    continue;
                }
                throw new InvalidOperationException("RmGetList failed with error " + listRes);
            }
            return list;
        }
        finally
        {
            RmEndSession(sessionHandle);
        }
    }
}
'@
}

$criticalNames = @(
    'system', 'idle', 'registry', 'memory compression', 'smss', 'csrss',
    'wininit', 'services', 'lsass', 'winlogon', 'fontdrvhost'
)

function Get-LockersForPath {
    param([string]$ResolvedPath)
    $isDir = Test-Path -LiteralPath $ResolvedPath -PathType Container
    $files = @()
    if (-not $isDir) {
        $files = @($ResolvedPath)
    } else {
        $stack = New-Object System.Collections.Generic.Stack[string]
        $stack.Push($ResolvedPath)
        while ($stack.Count -gt 0 -and $files.Count -lt 150) {
            $cur = $stack.Pop()
            try {
                foreach ($f in [System.IO.Directory]::EnumerateFiles($cur)) {
                    $files += $f
                    if ($files.Count -ge 150) { break }
                }
            } catch {}
            if ($files.Count -ge 150) { break }
            try {
                foreach ($d in [System.IO.Directory]::EnumerateDirectories($cur)) {
                    $stack.Push($d)
                }
            } catch {}
        }
    }

    $seenPids = @{}
    $lockers = @()
    for ($i = 0; $i -lt $files.Count; $i += 50) {
        $end = [Math]::Min($files.Count - 1, $i + 49)
        $batch = [string[]]@($files[$i..$end])
        $raw = [ITToolkitRestartManager]::GetLockingProcesses($batch)
        foreach ($item in $raw) {
            if ($seenPids.ContainsKey($item.Pid)) { continue }
            $seenPids[$item.Pid] = $true
            $pName = ''
            $exePath = ''
            try {
                $p = Get-Process -Id $item.Pid -ErrorAction SilentlyContinue
                if ($p) {
                    $pName = [string]$p.ProcessName
                    try { $exePath = [string]$p.MainModule.FileName } catch {}
                }
            } catch {}
            if (-not $pName) { $pName = $item.AppName }
            $nameLower = ([string]$pName).ToLowerInvariant()
            $isCritical = ($item.Pid -in @(0, 4, $PID)) -or ($criticalNames -contains $nameLower)
            $isShell = ($nameLower -eq 'explorer')
            $lockers += [ordered]@{
                pid         = [int]$item.Pid
                name        = $pName
                exePath     = $exePath
                appName     = [string]$item.AppName
                serviceName = [string]$item.ServiceName
                appType     = [string]$item.AppType
                isCritical  = [bool]$isCritical
                isShell     = [bool]$isShell
            }
        }
    }

    return @{
        isDirectory  = $isDir
        filesChecked = $files.Count
        lockers      = @($lockers)
    }
}

try {
    if ([string]::IsNullOrWhiteSpace($TargetPath)) {
        Write-Result -Id 'internals_file_locks' -Status 'fail' -Summary 'TargetPath is required' `
            -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $expanded = [Environment]::ExpandEnvironmentVariables($TargetPath.Trim().Trim('"'))
    $fullPath = [System.IO.Path]::GetFullPath($expanded)

    if ($Action -eq 'KillAndDelete' -and (Test-ProtectedPath -Path $fullPath)) {
        Write-Result -Id 'internals_file_locks' -Status 'fail' `
            -Summary "BLOCKED: Refusing to delete protected path '$fullPath'" `
            -Data @{ blocked = $true; path = $fullPath } `
            -Messages @('Protected system roots and user personal folders cannot be deleted.') `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    if (-not (Test-Path -LiteralPath $fullPath)) {
        Write-Result -Id 'internals_file_locks' -Status 'fail' -Summary "Path not found: $fullPath" `
            -Data @{ path = $fullPath } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $scan = Get-LockersForPath -ResolvedPath $fullPath
    $lockers = @($scan.lockers)

    if ($Mode -eq 'Preview' -or $Action -eq 'Inspect') {
        $planned = @()
        foreach ($lk in $lockers) {
            $planned += (Write-Change -Type 'process' -Target "$($lk.name) (PID $($lk.pid))" -Before 'locking file' -After $(if ($lk.isCritical) { 'protected (skip)' } else { 'would kill' }))
        }
        if ($Action -eq 'KillAndDelete') {
            $planned += (Write-Change -Type 'file' -Target $fullPath -Before 'exists' -After 'would delete')
        }
        $sum = if ($lockers.Count -eq 0) {
            "No locking processes found for $fullPath"
        } else {
            "Found $($lockers.Count) locking process(es) on $fullPath"
        }
        Write-Result -Id 'internals_file_locks' -Status 'ok' -Summary $sum `
            -Data @{
                path         = $fullPath
                isDirectory  = $scan.isDirectory
                filesChecked = $scan.filesChecked
                lockers      = @($lockers)
            } -Messages @() -Changed $planned -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    # Apply mode (KillLockers / KillAndDelete)
    $changes = @()
    $msgs = @()
    $skippedCritical = @()
    $prevEap = $ErrorActionPreference

    foreach ($lk in $lockers) {
        if ($lk.isCritical) {
            $skippedCritical += "$($lk.name) (PID $($lk.pid))"
            $msgs += "Skipped critical OS process $($lk.name) (PID $($lk.pid))."
            continue
        }
        $lpid = [int]$lk.pid
        $killed = $false
        try {
            Stop-Process -Id $lpid -Force -ErrorAction Stop
            $killed = $true
        } catch {
            try {
                $ErrorActionPreference = 'Continue'
                $null = & taskkill /PID $lpid /F 2>&1
                if ($LASTEXITCODE -eq 0) { $killed = $true }
                else { $msgs += "Could not kill $($lk.name) (PID $lpid): $($_.Exception.Message)" }
            } finally {
                $ErrorActionPreference = $prevEap
            }
        }
        if ($killed) {
            $changes += (Write-Change -Type 'process' -Target "$($lk.name) (PID $lpid)" -Before 'locking file' -After 'killed')
        }
    }

    if ($lockers.Count -gt 0) {
        Start-Sleep -Milliseconds 400
    }

    $remaining = @()
    if (Test-Path -LiteralPath $fullPath) {
        $reScan = Get-LockersForPath -ResolvedPath $fullPath
        $remaining = @($reScan.lockers)
    }

    $deleted = $false
    if ($Action -eq 'KillAndDelete') {
        if (Test-ProtectedPath -Path $fullPath) {
            Write-Result -Id 'internals_file_locks' -Status 'fail' `
                -Summary "BLOCKED: Refusing to delete protected path '$fullPath'" `
                -Data @{ blocked = $true; path = $fullPath } `
                -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
        if (Test-Path -LiteralPath $fullPath) {
            Remove-Item -LiteralPath $fullPath -Recurse -Force -ErrorAction Stop
        }
        $deleted = (-not (Test-Path -LiteralPath $fullPath))
        if ($deleted) {
            $changes += (Write-Change -Type 'file' -Target $fullPath -Before 'exists' -After 'deleted')
        }
    }

    $st = 'ok'
    $sum = ''
    if ($Action -eq 'KillAndDelete') {
        if ($deleted) {
            $sum = "Released locks and deleted $fullPath"
        } else {
            $st = 'fail'
            $sum = "Failed to delete $fullPath ($($remaining.Count) locker(s) remain)"
        }
    } elseif ($remaining.Count -gt 0) {
        $st = 'warn'
        $sum = "Killed $($changes.Count) locker(s), $($remaining.Count) remaining on $fullPath"
    } elseif ($skippedCritical.Count -gt 0) {
        $st = 'warn'
        $sum = "Skipped critical locker(s): $($skippedCritical -join ', ')"
    } else {
        $sum = "Released $($changes.Count) locking process(es) on $fullPath"
    }

    Write-Result -Id 'internals_file_locks' -Status $st -Summary $sum `
        -Data @{
            path         = $fullPath
            isDirectory  = $scan.isDirectory
            filesChecked = $scan.filesChecked
            lockers      = @($remaining)
            deleted      = $deleted
            skippedCount = $skippedCritical.Count
        } -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
} catch {
    Write-Result -Id 'internals_file_locks' -Status 'fail' -Summary "File lock operation failed: $TargetPath" `
        -Data @{ path = $TargetPath; action = $Action } `
        -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
}
exit 0
