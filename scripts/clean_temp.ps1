param(
    [ValidateSet('Preview', 'Apply', 'Undo')]
    [string]$Mode = 'Preview',
    [int]$MinAgeDays = 1
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'common\common.ps1')

if ($Mode -eq 'Undo') {
    Write-Result -Id 'clean_temp' -Status 'unsupported' -Summary 'Deleted temp files cannot be undone' `
        -Data @{} -Messages @('Permanent deletion is not reversible.') -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
    exit 0
}

try {
    $roots = @()
    if ($env:TEMP) { $roots += $env:TEMP }
    $isAdmin = Test-IsAdmin
    if ($isAdmin -and $env:ITTOOLKIT_CLEAN_TEMP_USER_ONLY -ne '1' -and (Test-Path -LiteralPath 'C:\Windows\Temp')) {
        $roots += 'C:\Windows\Temp'
    }
    $roots = @($roots | Select-Object -Unique)

    # Hard refusal if any root itself is a protected path (e.g., redirected TEMP -> Documents)
    foreach ($r in $roots) {
        if (Test-ProtectedPath -Path $r) {
            Write-Result -Id 'clean_temp' -Status 'fail' -Summary "BLOCKED: protected path $r" `
                -Data @{ blockedPath = $r } -Messages @("Refused to clean protected path: $r") `
                -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
            exit 0
        }
    }

    $cutoff = if ($MinAgeDays -le 0) { (Get-Date).AddYears(10) } else { (Get-Date).AddDays(-$MinAgeDays) }
    $totalBytes = [int64]0
    $fileCount = 0
    $skippedCount = 0
    $changes = @()

    Write-Progress2 -Percent 20 -Text "Scanning temp folders (older than $MinAgeDays day(s))"
    foreach ($root in $roots) {
        if (-not (Test-Path -LiteralPath $root)) { continue }
        $rootBytes = [int64]0
        $rootFiles = 0
        $stack = New-Object System.Collections.Generic.Stack[string]
        $stack.Push($root)
        $dirsToPrune = New-Object System.Collections.Generic.List[string]

        while ($stack.Count -gt 0) {
            $cur = $stack.Pop()
            if (Test-ProtectedPath -Path $cur) { $skippedCount++; continue }
            try {
                foreach ($entry in [System.IO.Directory]::EnumerateFileSystemEntries($cur)) {
                    try {
                        $attr = [System.IO.File]::GetAttributes($entry)
                        if (($attr -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                            $skippedCount++
                            continue
                        }
                        if (Test-ProtectedPath -Path $entry) {
                            $skippedCount++
                            continue
                        }
                        if (($attr -band [System.IO.FileAttributes]::Directory) -ne 0) {
                            $stack.Push($entry)
                            if ($entry -ne $root) { $dirsToPrune.Add($entry) }
                        } else {
                            $fi = New-Object System.IO.FileInfo($entry)
                            if ($fi.LastWriteTime -lt $cutoff) {
                                $len = [int64]$fi.Length
                                if ($Mode -eq 'Preview') {
                                    $rootBytes += $len
                                    $rootFiles++
                                } else {
                                    try {
                                        Remove-Item -LiteralPath $entry -Force -ErrorAction Stop
                                        $rootBytes += $len
                                        $rootFiles++
                                    } catch {
                                        $skippedCount++
                                    }
                                }
                            }
                        }
                    } catch {
                        $skippedCount++
                    }
                }
            } catch {
                $skippedCount++
            }
        }

        if ($Mode -eq 'Apply') {
            # Remove empty old subdirectories deepest-first
            for ($i = $dirsToPrune.Count - 1; $i -ge 0; $i--) {
                $d = $dirsToPrune[$i]
                try {
                    $di = New-Object System.IO.DirectoryInfo($d)
                    if ($di.Exists -and $di.LastWriteTime -lt $cutoff -and @(Get-ChildItem -LiteralPath $d -Force -ErrorAction SilentlyContinue).Count -eq 0) {
                        Remove-Item -LiteralPath $d -Force -ErrorAction Stop
                    }
                } catch {}
            }
        }

        $totalBytes += $rootBytes
        $fileCount += $rootFiles
        $mb = [Math]::Round($rootBytes / 1MB, 2)
        $changes += (Write-Change -Type 'folder' -Target $root -Before "$rootFiles file(s) ($mb MB)" -After $(if ($Mode -eq 'Preview') { 'Will delete' } else { 'Cleaned' }))
    }

    $totalMb = [Math]::Round($totalBytes / 1MB, 2)
    $summary = if ($Mode -eq 'Preview') {
        "Preview: $fileCount temp file(s) ($totalMb MB) eligible (>$MinAgeDays d)"
    } else {
        "Deleted $fileCount temp file(s) ($totalMb MB freed, $skippedCount skipped)"
    }
    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'clean_temp' -Status 'ok' -Summary $summary `
        -Data @{ roots = $roots; fileCount = $fileCount; skippedCount = $skippedCount; minAgeDays = $MinAgeDays } `
        -Messages $(if ($skippedCount -gt 0) { @("Skipped $skippedCount locked/protected item(s).") } else { @() }) `
        -Changed $changes -BytesFreed $totalBytes -Undo $null -Risk 'caution' -NeedsAdmin $false
} catch {
    Write-Result -Id 'clean_temp' -Status 'fail' -Summary 'Temp cleanup failed' `
        -Data @{} -Messages @($_.Exception.Message) -Changed @() -BytesFreed 0 -Undo $null -Risk 'caution' -NeedsAdmin $false
}
exit 0
