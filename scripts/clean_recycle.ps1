param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'clean_recycle' -Status 'unsupported' -Summary 'Emptied Recycle Bin cannot be undone' `
        -Data @{} -Messages @() -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
    exit 0
}

function Get-RecycleBinStats {
    $bytes = [int64]0
    $count = 0
    try {
        $shell = New-Object -ComObject Shell.Application
        $bin = $shell.Namespace(0xA)
        if ($bin) {
            foreach ($item in $bin.Items()) {
                $count++
                try { $bytes += [int64]$item.Size } catch {}
            }
        }
    } catch {}
    return @{ count = $count; bytes = $bytes }
}

try {
    $before = Get-RecycleBinStats
    $beforeMb = [Math]::Round($before.bytes / 1MB, 2)

    if ($Mode -eq 'Preview') {
        $changes = @((Write-Change -Type 'recycle' -Target 'Recycle Bin (all drives)' -Before "$($before.count) item(s) ($beforeMb MB)" -After 'Will empty'))
        Write-Result -Id 'clean_recycle' -Status 'ok' -Summary "Preview: $($before.count) item(s) ($beforeMb MB) in Recycle Bin" `
            -Data @{ itemCount = $before.count } -Messages @() `
            -Changed $changes -BytesFreed $before.bytes -Undo $null -Risk 'caution' -NeedsAdmin $false
        exit 0
    }

    Write-Progress2 -Percent 40 -Text 'Emptying Recycle Bin'
    if ($before.count -gt 0) {
        Clear-RecycleBin -Force -ErrorAction SilentlyContinue
    }
    $after = Get-RecycleBinStats
    $freed = [int64][Math]::Max(0, $before.bytes - $after.bytes)
    $freedMb = [Math]::Round($freed / 1MB, 2)
    $changes = @((Write-Change -Type 'recycle' -Target 'Recycle Bin (all drives)' -Before "$($before.count) item(s) ($beforeMb MB)" -After "$($after.count) item(s) remaining"))
    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'clean_recycle' -Status 'ok' -Summary "Emptied Recycle Bin ($freedMb MB freed)" `
        -Data @{ beforeCount = $before.count; afterCount = $after.count } -Messages @() `
        -Changed $changes -BytesFreed $freed -Undo $null -Risk 'caution' -NeedsAdmin $false
} catch {
    Write-Result -Id 'clean_recycle' -Status 'fail' -Summary 'Recycle Bin cleanup failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
}
exit 0
