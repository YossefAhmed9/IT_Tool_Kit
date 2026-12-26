param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [int]$TargetPid = 0,
    [ValidateSet('Kill', 'KillTree', 'Suspend', 'Resume', 'SetPriority')]
    [string]$Operation = 'Kill',
    [ValidateSet('Idle', 'BelowNormal', 'Normal', 'AboveNormal', 'High')]
    [string]$Priority = 'Normal'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'internals_process_control' -Status 'unsupported' -Summary 'Process control actions cannot be undone' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
    exit 0
}

if ($TargetPid -le 0) {
    Write-Result -Id 'internals_process_control' -Status 'fail' -Summary 'A positive TargetPid is required' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
    exit 0
}

$criticalNames = @(
    'system', 'idle', 'registry', 'memory compression', 'smss', 'csrss',
    'wininit', 'services', 'lsass', 'winlogon', 'fontdrvhost'
)

if (-not ('ITToolkitProcControl' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public sealed class ITToolkitProcResult
{
    public bool Success;
    public int ErrorCode;
    public string Message;
}

public static class ITToolkitProcControl
{
    private const uint PROCESS_SUSPEND_RESUME = 0x0800;

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, int processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("ntdll.dll")]
    private static extern int NtSuspendProcess(IntPtr processHandle);

    [DllImport("ntdll.dll")]
    private static extern int NtResumeProcess(IntPtr processHandle);

    public static ITToolkitProcResult SetSuspended(int pid, bool suspend)
    {
        var res = new ITToolkitProcResult();
        IntPtr handle = OpenProcess(PROCESS_SUSPEND_RESUME, false, pid);
        if (handle == IntPtr.Zero)
        {
            int err = Marshal.GetLastWin32Error();
            res.Success = false;
            res.ErrorCode = err;
            res.Message = "OpenProcess failed with Win32 error " + err;
            return res;
        }
        try
        {
            int status = suspend ? NtSuspendProcess(handle) : NtResumeProcess(handle);
            if (status == 0)
            {
                res.Success = true;
                res.ErrorCode = 0;
                res.Message = suspend ? "Process suspended" : "Process resumed";
            }
            else
            {
                res.Success = false;
                res.ErrorCode = status;
                res.Message = (suspend ? "NtSuspendProcess" : "NtResumeProcess") + " returned NTSTATUS 0x" + status.ToString("X8");
            }
            return res;
        }
        finally
        {
            CloseHandle(handle);
        }
    }
}
'@
}

try {
    $proc = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
    if ($null -eq $proc) {
        Write-Result -Id 'internals_process_control' -Status 'fail' -Summary "Process PID $TargetPid not found" `
            -Data @{ pid = $TargetPid } -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $procName = [string]$proc.ProcessName
    $nameLower = $procName.ToLowerInvariant()
    $isCritical = ($TargetPid -in @(0, 4, $PID)) -or ($criticalNames -contains $nameLower)

    if ($isCritical -and $Operation -in @('Kill', 'KillTree', 'Suspend')) {
        Write-Result -Id 'internals_process_control' -Status 'fail' `
            -Summary "BLOCKED: Refusing to $Operation critical Windows process '$procName' (PID $TargetPid)" `
            -Data @{ blocked = $true; pid = $TargetPid; name = $procName; operation = $Operation } `
            -Messages @('Terminating or suspending critical OS processes causes instability or a BSOD.') `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $afterLabel = if ($Operation -eq 'SetPriority') { "SetPriority:$Priority" } else { $Operation }
    $plannedChange = Write-Change -Type 'process' -Target "$procName (PID $TargetPid)" -Before 'running' -After $afterLabel

    if ($Mode -eq 'Preview') {
        Write-Result -Id 'internals_process_control' -Status 'ok' `
            -Summary "Preview: will run $afterLabel on $procName (PID $TargetPid)" `
            -Data @{ pid = $TargetPid; name = $procName; operation = $Operation; priority = $Priority; isCritical = $isCritical } `
            -Messages @() -Changed @($plannedChange) -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    $changes = @()
    $msgs = @()
    $prevEap = $ErrorActionPreference

    switch ($Operation) {
        'Kill' {
            Stop-Process -Id $TargetPid -Force -ErrorAction Stop
            $changes += (Write-Change -Type 'process' -Target "$procName (PID $TargetPid)" -Before 'running' -After 'killed')
            Write-Result -Id 'internals_process_control' -Status 'ok' `
                -Summary "Killed $procName (PID $TargetPid)" `
                -Data @{ pid = $TargetPid; name = $procName; operation = $Operation } `
                -Messages @() -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        }
        'KillTree' {
            try {
                $ErrorActionPreference = 'Continue'
                $tkOut = ((& taskkill /PID $TargetPid /T /F 2>&1) | Out-String).Trim()
                $tkExit = $LASTEXITCODE
            } finally {
                $ErrorActionPreference = $prevEap
            }
            if ($tkOut) { $msgs += $tkOut }
            if ($tkExit -eq 0) {
                $changes += (Write-Change -Type 'process' -Target "$procName (PID $TargetPid)" -Before 'running' -After 'process tree killed')
                Write-Result -Id 'internals_process_control' -Status 'ok' `
                    -Summary "Killed process tree for $procName (PID $TargetPid)" `
                    -Data @{ pid = $TargetPid; name = $procName; operation = $Operation } `
                    -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
            } else {
                Write-Result -Id 'internals_process_control' -Status 'fail' `
                    -Summary "taskkill failed for $procName (PID $TargetPid, exit=$tkExit)" `
                    -Data @{ pid = $TargetPid; name = $procName; operation = $Operation; exitCode = $tkExit } `
                    -Messages @($msgs) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
            }
        }
        { $_ -in @('Suspend', 'Resume') } {
            $wantSuspend = ($Operation -eq 'Suspend')
            $ctrlRes = [ITToolkitProcControl]::SetSuspended($TargetPid, $wantSuspend)
            if ($ctrlRes.Success) {
                $afterState = if ($wantSuspend) { 'suspended' } else { 'resumed' }
                $changes += (Write-Change -Type 'process' -Target "$procName (PID $TargetPid)" -Before 'running' -After $afterState)
                Write-Result -Id 'internals_process_control' -Status 'ok' `
                    -Summary "$afterState $procName (PID $TargetPid)" `
                    -Data @{ pid = $TargetPid; name = $procName; operation = $Operation; suspended = $wantSuspend } `
                    -Messages @($ctrlRes.Message) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
            } else {
                $accessDenied = ($ctrlRes.ErrorCode -eq 5 -or $ctrlRes.ErrorCode -eq -1073741790)
                if ($accessDenied -and -not (Test-IsAdmin)) {
                    Write-Result -Id 'internals_process_control' -Status 'needs_admin' `
                        -Summary "Administrator privileges required to $Operation $procName (PID $TargetPid)" `
                        -Data @{ pid = $TargetPid; name = $procName; operation = $Operation; errorCode = $ctrlRes.ErrorCode } `
                        -Messages @($ctrlRes.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
                } else {
                    Write-Result -Id 'internals_process_control' -Status 'fail' `
                        -Summary "Failed to $Operation $procName (PID $TargetPid)" `
                        -Data @{ pid = $TargetPid; name = $procName; operation = $Operation; errorCode = $ctrlRes.ErrorCode } `
                        -Messages @($ctrlRes.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
                }
            }
        }
        'SetPriority' {
            $beforePri = [string]$proc.PriorityClass
            $proc.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::$Priority
            $changes += (Write-Change -Type 'process' -Target "$procName (PID $TargetPid)" -Before "priority=$beforePri" -After "priority=$Priority")
            Write-Result -Id 'internals_process_control' -Status 'ok' `
                -Summary "Set priority of $procName (PID $TargetPid) to $Priority" `
                -Data @{ pid = $TargetPid; name = $procName; operation = $Operation; beforePriority = $beforePri; priority = $Priority } `
                -Messages @() -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
        }
    }
} catch {
    $msg = $_.Exception.Message
    $isDenied = ($msg -match 'Access is denied|denied') -and -not (Test-IsAdmin)
    Write-Result -Id 'internals_process_control' -Status $(if ($isDenied) { 'needs_admin' } else { 'fail' }) `
        -Summary "Process operation '$Operation' failed on PID $TargetPid" `
        -Data @{ pid = $TargetPid; operation = $Operation } `
        -Messages @($msg) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $isDenied
}
exit 0
