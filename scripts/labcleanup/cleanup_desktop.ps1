param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Check', 'Apply', 'Persist', 'Remove')]
    [string]$Mode
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'common\common.ps1')
. (Join-Path $PSScriptRoot 'labcleanup_common.ps1')

if (-not (Test-IsAdmin)) {
    Write-Result -Id 'cleanup_desktop' -Status 'needs_admin' -Summary 'Admin required' -Data @{} -Messages @('ADMIN-LOCKED')
    exit 0
}

$tkRoot = Get-ToolkitRoot
$allowedFile = Join-Path $tkRoot 'catalog\cleanup_allowed_items.json'
$allowed = @('desktop.ini')
if (Test-Path -LiteralPath $allowedFile) {
    $j = Get-Content -LiteralPath $allowedFile -Raw | ConvertFrom-Json
    if ($j.allowedNames) { $allowed = @($j.allowedNames) }
}
$desktops = @(Get-ChildItem -Path 'C:\Users\*\Desktop' -Directory -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
if (Test-Path 'C:\Users\Public\Desktop') { $desktops += 'C:\Users\Public\Desktop' }
$desktops = $desktops | Select-Object -Unique

try {
    if ($Mode -eq 'Check') {
        $stray = 0
        foreach ($d in $desktops) {
            foreach ($it in (Get-ChildItem -LiteralPath $d -Force -ErrorAction SilentlyContinue)) {
                if ($allowed -notcontains $it.Name) { $stray++ }
            }
        }
        $task = Get-ScheduledTask -TaskName 'LabCleanup-Startup' -ErrorAction SilentlyContinue
        $intact = ($null -ne $task -and $task.State -ne 'Disabled')
        Write-Result -Id 'cleanup_desktop' -Status 'ok' -Summary "$stray stray desktop item(s)" -Data @{
            appliedNow  = ($stray -eq 0)
            persistence = @{ registered = ($null -ne $task); intact = [bool]$intact; mechanism = 'StartupTask'; details = "$stray stray" }
            managedBy   = if ($null -ne $task) { 'ITToolkit' } else { 'None' }
            lastRun     = (Get-Date).ToString('o')
            lastResult  = "$stray stray"
            version     = '1.1.0'
        } -Messages @()
    }
    elseif ($Mode -eq 'Apply' -or $Mode -eq 'Persist') {
        $destDir = Get-LabCleanupDir
        $recycle = Join-Path (Join-Path $destDir 'Recycle') (Get-Date -Format 'yyyy-MM-dd')
        New-Item -ItemType Directory -Force -Path $recycle | Out-Null
        if ($Mode -eq 'Persist' -and (Test-Path -LiteralPath $allowedFile -PathType Leaf)) {
            $null = Copy-FileIfDifferent -Source $allowedFile -Destination (Join-Path $destDir 'cleanup_allowed_items.json')
        }
        $moved = 0
        foreach ($d in $desktops) {
            foreach ($it in (Get-ChildItem -LiteralPath $d -Force -ErrorAction SilentlyContinue)) {
                if ($allowed -contains $it.Name) { continue }
                $dest = Join-Path $recycle ("$([Guid]::NewGuid().ToString('N').Substring(0,6))_$($it.Name)")
                Move-Item -LiteralPath $it.FullName -Destination $dest -Force -ErrorAction SilentlyContinue
                $moved++
            }
        }
        Write-Result -Id 'cleanup_desktop' -Status 'ok' -Summary "Moved $moved item(s) to $recycle" -Data @{ moved = $moved } -Messages @()
    }
    elseif ($Mode -eq 'Remove') {
        Write-Result -Id 'cleanup_desktop' -Status 'ok' -Summary 'Desktop cleanup has nothing to revert' -Data @{} -Messages @()
    }
} catch {
    Write-Result -Id 'cleanup_desktop' -Status 'error' -Summary 'Desktop cleanup failed' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
