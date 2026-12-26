param(
    [string]$Target = 'www.microsoft.com',
    [int]$Port = 443,
    [int]$TimeoutMs = 2000
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

try {
    if (-not (Test-SafeHostName -Name $Target)) {
        Write-Result -Id 'net_port' -Status 'error' -Summary "Invalid target: $Target" -Data @{ badArgs = $true } -Messages @() -Risk 'safe' -NeedsAdmin $false
        exit 0
    }
    if ($Port -lt 1 -or $Port -gt 65535) {
        Write-Result -Id 'net_port' -Status 'error' -Summary "Invalid port: $Port" -Data @{ badArgs = $true } -Messages @('Port must be 1-65535.') -Risk 'safe' -NeedsAdmin $false
        exit 0
    }
    $TimeoutMs = [Math]::Max(200, [Math]::Min(15000, $TimeoutMs))

    Write-Progress2 -Percent 30 -Text "Connecting to ${Target}:$Port"
    $state = 'Error'
    $detail = ''
    $client = New-Object System.Net.Sockets.TcpClient
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        $iar = $client.BeginConnect($Target, $Port, $null, $null)
        $done = $iar.AsyncWaitHandle.WaitOne($TimeoutMs)
        if ($done) {
            try {
                $client.EndConnect($iar)
                $state = if ($client.Connected) { 'Open' } else { 'Closed' }
            } catch {
                $state = 'Closed'
                $inner = $_.Exception.InnerException
                $detail = if ($inner) { $inner.Message } else { $_.Exception.Message }
            }
        } else {
            $state = 'Filtered/Timeout'
            $detail = "No response within $TimeoutMs ms"
        }
    } catch {
        $state = 'Error'
        $inner = $_.Exception.InnerException
        $detail = if ($inner) { $inner.Message } else { $_.Exception.Message }
    } finally {
        $sw.Stop()
        $client.Close()
    }

    $ms = [Math]::Round($sw.Elapsed.TotalMilliseconds, 0)
    $st = if ($state -eq 'Open') { 'ok' } else { 'fail' }
    $summary = "${Target}:$Port is $state ($ms ms)"
    $rows = @([ordered]@{ target = $Target; port = $Port; state = $state; ms = $ms; detail = $detail })
    $test = [ordered]@{ id = 'net_port'; category = 'Network'; name = 'TCP Port'; status = $st; summary = $summary; data = @{}; messages = @() }

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'net_port' -Status $st -Summary $summary `
        -Data @{ target = $Target; port = $Port; state = $state; ms = $ms; rows = $rows; tests = @($test) } `
        -Messages $(if ($detail) { @($detail) } else { @() }) -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'net_port' -Status 'error' -Summary 'Port test failed' -Data @{} -Messages @($_.Exception.Message) -Risk 'safe' -NeedsAdmin $false
}
exit 0
