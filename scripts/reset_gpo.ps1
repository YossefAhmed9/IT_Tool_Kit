param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'reset_gpo' -Status 'unsupported' -Summary 'Group Policy refresh cannot be undone' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $false
    exit 0
}

try {
    $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue
    $dom = if ($cs -and $cs.PartOfDomain) { $cs.Domain } else { 'WORKGROUP' }
    $changes = @((Write-Change -Type 'command' -Target 'gpupdate /force' -Before $dom -After 'Refresh computer and user policies'))

    if ($Mode -eq 'Preview') {
        Write-Result -Id 'reset_gpo' -Status 'ok' -Summary "Preview: will run gpupdate /force ($dom)" `
            -Data @{ domain = $dom; partOfDomain = [bool]($cs.PartOfDomain); isAdmin = (Test-IsAdmin) } -Messages @() `
            -Changed $changes -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $false
        exit 0
    }

    Write-Progress2 -Percent 30 -Text 'Running gpupdate /force'
    $out = 'N' | & gpupdate /force 2>&1
    $code = $LASTEXITCODE
    $msgs = @($out | ForEach-Object { $_.ToString().Trim() } | Where-Object { $_ } | Select-Object -Last 10)
    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'reset_gpo' -Status $(if ($code -eq 0) { 'ok' } else { 'fail' }) `
        -Summary $(if ($code -eq 0) { 'Group Policy updated successfully' } else { "gpupdate failed (exit $code)" }) `
        -Data @{ exitCode = $code; domain = $dom } -Messages $msgs `
        -Changed $changes -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $false
} catch {
    Write-Result -Id 'reset_gpo' -Status 'fail' -Summary 'Group Policy refresh failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'safe' -NeedsAdmin $false
}
exit 0
