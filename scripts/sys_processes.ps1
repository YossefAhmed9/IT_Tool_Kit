param(
    [int]$InspectPid = 0
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

$criticalNames = @(
    'system', 'idle', 'registry', 'memory compression', 'smss', 'csrss',
    'wininit', 'services', 'lsass', 'winlogon', 'fontdrvhost', 'dwm',
    'svchost', 'explorer'
)

function Test-ProcessSuspended {
    param([System.Diagnostics.Process]$Proc)
    if ($null -eq $Proc) { return $false }
    try {
        $threads = @($Proc.Threads)
        if ($threads.Count -eq 0) { return $false }
        foreach ($th in $threads) {
            if ($th.ThreadState -ne [System.Diagnostics.ThreadState]::Wait -or
                $th.WaitReason -ne [System.Diagnostics.ThreadWaitReason]::Suspended) {
                return $false
            }
        }
        return $true
    } catch {
        return $false
    }
}

function ConvertTo-TruncatedText {
    param(
        [AllowEmptyString()]
        [string]$Text,
        [int]$MaxLen = 260
    )
    if ([string]::IsNullOrEmpty($Text)) { return '' }
    if ($Text.Length -le $MaxLen) { return $Text }
    return $Text.Substring(0, $MaxLen - 3) + '...'
}

try {
    if ($InspectPid -gt 0) {
        $cim = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $InspectPid" -ErrorAction SilentlyContinue
        $proc = Get-Process -Id $InspectPid -ErrorAction SilentlyContinue
        if ($null -eq $cim -and $null -eq $proc) {
            Write-Result -Id 'sys_processes' -Status 'fail' -Summary "Process PID $InspectPid not found" -Data @{} -Messages @()
            exit 0
        }

        $name = if ($cim -and $cim.Name) { [string]$cim.Name } elseif ($proc) { "$($proc.ProcessName).exe" } else { "PID $InspectPid" }
        $ppid = if ($cim) { [int]$cim.ParentProcessId } else { 0 }
        $parentName = ''
        if ($ppid -gt 0) {
            $parentCim = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $ppid" -ErrorAction SilentlyContinue
            if ($parentCim -and $parentCim.Name) { $parentName = [string]$parentCim.Name }
        }

        $exePath = if ($cim -and $cim.ExecutablePath) { [string]$cim.ExecutablePath } else { '' }
        if (-not $exePath -and $proc) {
            try { $exePath = [string]$proc.MainModule.FileName } catch {}
        }
        $commandLine = if ($cim -and $cim.CommandLine) { [string]$cim.CommandLine } else { '' }
        $ramMb = if ($proc) { [Math]::Round($proc.WorkingSet64 / 1MB, 1) } elseif ($cim) { [Math]::Round([double]$cim.WorkingSetSize / 1MB, 1) } else { 0 }
        $cpuSec = 0
        $threads = if ($cim) { [int]$cim.ThreadCount } else { 0 }
        $handles = if ($cim) { [int]$cim.HandleCount } else { 0 }
        $priority = ''
        $startTime = ''
        $isSuspended = $false
        if ($proc) {
            try { $cpuSec = [Math]::Round([double]$proc.CPU, 2) } catch {}
            try { $threads = [int]$proc.Threads.Count } catch {}
            try { $handles = [int]$proc.HandleCount } catch {}
            try { $priority = [string]$proc.PriorityClass } catch {}
            try { $startTime = $proc.StartTime.ToString('yyyy-MM-dd HH:mm:ss') } catch {}
            $isSuspended = Test-ProcessSuspended -Proc $proc
        }

        $owner = ''
        if ($cim) {
            try {
                $ownRes = Invoke-CimMethod -InputObject $cim -MethodName GetOwner -ErrorAction SilentlyContinue
                if ($ownRes -and $ownRes.ReturnValue -eq 0 -and $ownRes.User) {
                    $owner = if ($ownRes.Domain) { "$($ownRes.Domain)\$($ownRes.User)" } else { [string]$ownRes.User }
                }
            } catch {}
        }

        $company = ''
        $fileVersion = ''
        $signatureStatus = 'Unknown'
        $signatureSigner = ''
        if ($exePath -and (Test-Path -LiteralPath $exePath -PathType Leaf)) {
            try {
                $vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exePath)
                if ($vi.CompanyName) { $company = [string]$vi.CompanyName }
                if ($vi.FileVersion) { $fileVersion = [string]$vi.FileVersion }
            } catch {}
            try {
                $sig = Get-AuthenticodeSignature -LiteralPath $exePath -ErrorAction Stop
                $signatureStatus = [string]$sig.Status
                if ($sig.SignerCertificate -and $sig.SignerCertificate.Subject) {
                    $signatureSigner = [string]$sig.SignerCertificate.Subject
                }
            } catch {
                $signatureStatus = 'Unknown'
            }
        }

        $childPids = @()
        try {
            $children = @(Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId = $InspectPid" -ErrorAction SilentlyContinue)
            $childPids = @($children | ForEach-Object { [int]$_.ProcessId })
        } catch {}

        $tcpPorts = @()
        try {
            $conns = @(Get-NetTCPConnection -OwningProcess $InspectPid -ErrorAction SilentlyContinue)
            foreach ($c in $conns) {
                if ($tcpPorts.Count -ge 40) { break }
                $tcpPorts += "$($c.LocalAddress):$($c.LocalPort) -> $($c.RemoteAddress):$($c.RemotePort) ($($c.State))"
            }
        } catch {}

        $baseLower = ([System.IO.Path]::GetFileNameWithoutExtension($name)).ToLowerInvariant()
        $isCritical = ($InspectPid -in @(0, 4)) -or ($criticalNames -contains $baseLower) -or ($criticalNames -contains $name.ToLowerInvariant())

        $info = [ordered]@{
            pid             = $InspectPid
            ppid            = $ppid
            parentName      = $parentName
            name            = $name
            exePath         = $exePath
            commandLine     = $commandLine
            ramMb           = $ramMb
            cpuSec          = $cpuSec
            threads         = $threads
            handles         = $handles
            priority        = $priority
            startTime       = $startTime
            isSuspended     = $isSuspended
            isCritical      = $isCritical
            owner           = $owner
            company         = $company
            fileVersion     = $fileVersion
            signatureStatus = $signatureStatus
            signatureSigner = $signatureSigner
            childPids       = @($childPids)
            tcpPorts        = @($tcpPorts)
        }

        Write-Result -Id 'sys_processes' -Status 'ok' -Summary "Inspected $name (PID $InspectPid)" -Data @{ process = $info } -Messages @()
        exit 0
    }

    $cimProcs = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)
    $procMap = @{}
    foreach ($gp in (Get-Process -ErrorAction SilentlyContinue)) {
        $procMap[[int]$gp.Id] = $gp
    }

    $list = @()
    foreach ($c in $cimProcs) {
        $pidVal = [int]$c.ProcessId
        $pName = if ($c.Name) { [string]$c.Name } else { "PID $pidVal" }
        $gp = $procMap[$pidVal]
        $ramMb = if ($gp) { [Math]::Round($gp.WorkingSet64 / 1MB, 1) } else { [Math]::Round([double]$c.WorkingSetSize / 1MB, 1) }
        $cpuSec = 0
        $threads = [int]$c.ThreadCount
        $handles = [int]$c.HandleCount
        $priority = ''
        $isSuspended = $false
        if ($gp) {
            try { $cpuSec = [Math]::Round([double]$gp.CPU, 2) } catch {}
            try { $priority = [string]$gp.PriorityClass } catch {}
            $isSuspended = Test-ProcessSuspended -Proc $gp
        }
        $baseLower = ([System.IO.Path]::GetFileNameWithoutExtension($pName)).ToLowerInvariant()
        $isCritical = ($pidVal -in @(0, 4)) -or ($criticalNames -contains $baseLower) -or ($criticalNames -contains $pName.ToLowerInvariant())

        $list += [ordered]@{
            pid         = $pidVal
            ppid        = [int]$c.ParentProcessId
            name        = $pName
            ramMb       = $ramMb
            cpuSec      = $cpuSec
            threads     = $threads
            handles     = $handles
            priority    = $priority
            exePath     = if ($c.ExecutablePath) { [string]$c.ExecutablePath } else { '' }
            commandLine = ConvertTo-TruncatedText -Text ([string]$c.CommandLine) -MaxLen 260
            isSuspended = $isSuspended
            isCritical  = $isCritical
        }
    }

    $sorted = @($list | Sort-Object -Property @{ Expression = { [double]$_.ramMb }; Descending = $true } | Select-Object -First 400)
    Write-Result -Id 'sys_processes' -Status 'ok' -Summary "Listed $($sorted.Count) processes" -Data @{ count = $sorted.Count; processes = @($sorted) } -Messages @()
} catch {
    Write-Result -Id 'sys_processes' -Status 'fail' -Summary 'Failed to enumerate processes' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
