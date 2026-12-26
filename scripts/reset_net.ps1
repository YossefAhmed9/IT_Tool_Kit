param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [string]$UndoJson = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    if ($Mode -eq 'Preview') {
        Write-Progress2 -Percent 25 -Text 'Inspecting network stack and DNS cache'
        $adapters = @(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' })
        $dnsCount = 0
        try { $dnsCount = @(Get-DnsClientCache -ErrorAction SilentlyContinue).Count } catch {}
        $changes = @(
            (Write-Change -Type 'command' -Target 'netsh winsock reset' -Before "$($adapters.Count) active adapter(s)" -After 'Winsock catalog reset on reboot'),
            (Write-Change -Type 'command' -Target 'netsh int ip reset' -Before 'Current TCP/IP stack' -After 'TCP/IP stack reset on reboot'),
            (Write-Change -Type 'command' -Target 'ipconfig /flushdns' -Before "$dnsCount cached DNS record(s)" -After '0 cached DNS records')
        )
        Write-Progress2 -Percent 100 -Text 'Preview ready'
        Write-Result -Id 'net_reset' -Status 'ok' -Summary "Preview: will reset Winsock, IP stack, and flush $dnsCount DNS cache entries (restart required)" `
            -Data @{ activeAdapters = $adapters.Count; dnsCacheEntries = $dnsCount; restartRequired = $true } `
            -Messages @('A reboot is required after applying net_reset.') `
            -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if ($Mode -eq 'Undo') {
        Write-Result -Id 'net_reset' -Status 'unsupported' -Summary 'Network stack resets cannot be automatically undone' `
            -Data @{} -Messages @('Winsock and TCP/IP resets do not provide an automated rollback.') `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if (-not (Test-IsAdmin)) {
        Write-Result -Id 'net_reset' -Status 'needs_admin' -Summary 'Administrator privileges required' `
            -Data @{} -Messages @('ADMIN-LOCKED') -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    Write-Progress2 -Percent 25 -Text 'Resetting Winsock catalog'
    $o1 = (& netsh winsock reset 2>&1 | Out-String).Trim(); $c1 = $LASTEXITCODE
    Write-Progress2 -Percent 60 -Text 'Resetting TCP/IP stack'
    $o2 = (& netsh int ip reset 2>&1 | Out-String).Trim(); $c2 = $LASTEXITCODE
    Write-Progress2 -Percent 85 -Text 'Flushing DNS cache'
    $o3 = (& ipconfig /flushdns 2>&1 | Out-String).Trim(); $c3 = $LASTEXITCODE

    $msgs = @()
    if ($o1) { $msgs += $o1 }
    if ($o2) { $msgs += $o2 }
    if ($o3) { $msgs += $o3 }
    $changes = @(
        (Write-Change -Type 'command' -Target 'netsh winsock reset' -Before 'previous' -After "exit=$c1"),
        (Write-Change -Type 'command' -Target 'netsh int ip reset' -Before 'previous' -After "exit=$c2"),
        (Write-Change -Type 'command' -Target 'ipconfig /flushdns' -Before 'cached' -After "exit=$c3")
    )
    $failed = ($c1 -ne 0 -or $c2 -ne 0 -or $c3 -ne 0)
    Write-Progress2 -Percent 100 -Text $(if ($failed) { 'Failed' } else { 'Completed' })
    Write-Result -Id 'net_reset' -Status $(if ($failed) { 'fail' } else { 'ok' }) `
        -Summary $(if ($failed) { 'Network stack reset returned an error' } else { 'Network stack reset complete (RESTART REQUIRED)' }) `
        -Data @{ action = 'net_reset'; restartRequired = $true } `
        -Messages @($msgs) -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
} catch {
    Write-Result -Id 'net_reset' -Status 'fail' -Summary 'Network stack reset failed' -Data @{} -Messages @($_.Exception.Message) -Changed @() -Risk 'caution' -NeedsAdmin $true
}
exit 0
