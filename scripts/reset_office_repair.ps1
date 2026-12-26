param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'reset_office_repair' -Status 'unsupported' -Summary 'Office Quick Repair cannot be undone' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
    exit 0
}

try {
    $candidates = @(
        'C:\Program Files\Common Files\Microsoft Shared\ClickToRun\OfficeClickToRun.exe',
        'C:\Program Files (x86)\Common Files\Microsoft Shared\ClickToRun\OfficeClickToRun.exe'
    )
    $exe = $candidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1

    if (-not $exe) {
        Write-Result -Id 'reset_office_repair' -Status 'unsupported' -Summary 'Microsoft Office Click-to-Run not installed' `
            -Data @{ installed = $false } -Messages @('OfficeClickToRun.exe not found.') `
            -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    $platform = if ($exe -like '*Program Files (x86)*') { 'x86' } else { 'x64' }
    $changes = @((Write-Change -Type 'command' -Target $exe -Before 'Office C2R' -After "QuickRepair ($platform)"))

    if ($Mode -eq 'Preview') {
        Write-Result -Id 'reset_office_repair' -Status 'ok' -Summary "Preview: Office Click-to-Run found ($platform); ready for Quick Repair" `
            -Data @{ installed = $true; path = $exe; platform = $platform } -Messages @() `
            -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    if (-not (Test-IsAdmin)) {
        Write-Result -Id 'reset_office_repair' -Status 'needs_admin' -Summary 'Administrator privileges required' `
            -Data @{} -Messages @('ADMIN-LOCKED') -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
        exit 0
    }

    Write-Progress2 -Percent 25 -Text 'Running Office Quick Repair'
    $argsStr = "scenario=Repair platform=$platform culture=en-us RepairType=QuickRepair DisplayLevel=False"
    $p = Start-Process -FilePath $exe -ArgumentList $argsStr -Wait -PassThru -NoNewWindow
    $code = $p.ExitCode
    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'reset_office_repair' -Status $(if ($code -eq 0) { 'ok' } else { 'fail' }) `
        -Summary $(if ($code -eq 0) { 'Office Quick Repair completed' } else { "Office Quick Repair failed (exit $code)" }) `
        -Data @{ exitCode = $code; platform = $platform } -Messages @() `
        -Changed $changes -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
} catch {
    Write-Result -Id 'reset_office_repair' -Status 'fail' -Summary 'Office repair failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $true
}
exit 0
