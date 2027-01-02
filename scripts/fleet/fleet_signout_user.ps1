param(
    [switch]$IncludeDisconnected
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Write-FleetResult {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Id,
        [Parameter(Mandatory = $true)]
        [ValidateSet('ok', 'warn', 'fail', 'error', 'unsupported')]
        [string]$Status,
        [Parameter(Mandatory = $true)]
        [string]$Summary,
        [hashtable]$Data = @{},
        [string[]]$Messages = @()
    )
    if ($null -eq $Data) { $Data = @{} }
    if ($null -eq $Messages) { $Messages = @() }
    $payload = [ordered]@{
        id       = $Id
        status   = $Status
        summary  = $Summary
        data     = $Data
        messages = @($Messages)
    }
    $json = $payload | ConvertTo-Json -Compress -Depth 6
    [Console]::Out.WriteLine("RESULT:$json")
}

function Get-SessionsFromQuser {
    param([bool]$AllowDisconnected)
    $exe = Get-Command -Name 'quser.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $exe) { return $null }

    $prevEap = $ErrorActionPreference
    $lines = @()
    $exitCode = 0
    try {
        $ErrorActionPreference = 'Continue'
        $lines = @(& $exe.Source 2>&1 | ForEach-Object { [string]$_ })
        $exitCode = [int]$LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }

    $joined = ($lines -join ' ').Trim()
    if ($exitCode -ne 0 -and $joined -match '(?i)no user exists') {
        return @()
    }
    if ($lines.Count -eq 0) {
        return @()
    }
    if ($exitCode -ne 0 -and $lines.Count -eq 1 -and $joined -notmatch '\d+\s+(Active|Disc|Disconnected)\b') {
        return $null
    }

    $ids = New-Object System.Collections.Generic.List[int]
    foreach ($line in $lines) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        if ($line -match '^\s*USERNAME\s+SESSIONNAME') { continue }
        if ($line -match '^\s*>?\s*(?<user>\S+)\s+(?:(?<session>console|rdp-tcp#\d+|\S+)\s+)?(?<id>\d{1,6})\s+(?<state>Active|Disc|Disconnected)\b') {
            $state = $Matches['state']
            $idStr = $Matches['id']
            $sessionName = if ($Matches['session']) { [string]$Matches['session'] } else { '' }
            $idVal = 0
            if (-not [int]::TryParse($idStr, [ref]$idVal)) { continue }

            $isDisc = ($state -match '^(?i)Disc')
            if ($idVal -eq 0 -and -not $AllowDisconnected) { continue }
            if ($sessionName -match '^(?i)services$' -and -not $AllowDisconnected) { continue }
            if ($isDisc -and -not $AllowDisconnected) { continue }
            if ($idVal -eq 0 -and $AllowDisconnected -and $sessionName -match '^(?i)services$') { continue }
            if (-not $ids.Contains($idVal)) {
                $ids.Add($idVal)
            }
        }
    }
    return @($ids.ToArray())
}

function Get-SessionsFromQuerySession {
    param([bool]$AllowDisconnected)
    $exe = Get-Command -Name 'query.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $exe) { return $null }

    $prevEap = $ErrorActionPreference
    $lines = @()
    $exitCode = 0
    try {
        $ErrorActionPreference = 'Continue'
        $lines = @(& $exe.Source session 2>&1 | ForEach-Object { [string]$_ })
        $exitCode = [int]$LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }

    if ($exitCode -ne 0 -and $lines.Count -le 1) { return $null }

    $ids = New-Object System.Collections.Generic.List[int]
    foreach ($line in $lines) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        if ($line -match '^\s*SESSIONNAME\s+USERNAME') { continue }
        if ($line -match '^\s*>?\s*(?<session>\S+)\s+(?<user>\S+)\s+(?<id>\d{1,6})\s+(?<state>Active|Disc|Disconnected)\b') {
            $sessionName = [string]$Matches['session']
            $state = [string]$Matches['state']
            $idStr = [string]$Matches['id']
            $idVal = 0
            if (-not [int]::TryParse($idStr, [ref]$idVal)) { continue }

            $isDisc = ($state -match '^(?i)Disc')
            if ($idVal -eq 0 -and -not $AllowDisconnected) { continue }
            if ($sessionName -match '^(?i)services$' -and -not $AllowDisconnected) { continue }
            if ($isDisc -and -not $AllowDisconnected) { continue }
            if ($idVal -eq 0 -and $sessionName -match '^(?i)services$') { continue }
            if (-not $ids.Contains($idVal)) {
                $ids.Add($idVal)
            }
        }
    }
    return @($ids.ToArray())
}

$scriptId = 'fleet_signout_user'

try {
    $logoffCmd = Get-Command -Name 'logoff.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $logoffCmd -or [string]::IsNullOrWhiteSpace($logoffCmd.Source)) {
        Write-FleetResult -Id $scriptId -Status 'unsupported' -Summary 'logoff.exe is not available on this Windows edition.' -Data @{
            signedOutSessionIds = @()
            count               = 0
        } -Messages @('Could not locate logoff.exe on PATH.')
        exit 0
    }

    $allowDisc = [bool]$IncludeDisconnected
    $targetIds = Get-SessionsFromQuser -AllowDisconnected $allowDisc
    if ($null -eq $targetIds) {
        $targetIds = Get-SessionsFromQuerySession -AllowDisconnected $allowDisc
    }

    if ($null -eq $targetIds) {
        Write-FleetResult -Id $scriptId -Status 'unsupported' -Summary 'Neither quser.exe nor query.exe session is available to enumerate sessions.' -Data @{
            signedOutSessionIds = @()
            count               = 0
        } -Messages @('Session enumeration tools are unavailable on this host.')
        exit 0
    }

    $targetIds = @($targetIds)
    if ($targetIds.Count -eq 0) {
        Write-FleetResult -Id $scriptId -Status 'ok' -Summary 'No matching interactive user sessions found to sign out.' -Data @{
            signedOutSessionIds = @()
            count               = 0
        } -Messages @()
        exit 0
    }

    $signedOut = New-Object System.Collections.Generic.List[int]
    $messages = New-Object System.Collections.Generic.List[string]
    $prevEap = $ErrorActionPreference

    foreach ($sessionId in $targetIds) {
        $idText = [string]$sessionId
        if ($idText -notmatch '^\d{1,6}$') {
            $messages.Add("Skipped invalid session ID '$idText'.")
            continue
        }
        try {
            $ErrorActionPreference = 'Continue'
            $out = @(& $logoffCmd.Source $idText 2>&1 | ForEach-Object { [string]$_ })
            $code = [int]$LASTEXITCODE
            if ($code -eq 0) {
                $signedOut.Add([int]$sessionId)
            } else {
                $detail = ($out -join ' ').Trim()
                if ([string]::IsNullOrWhiteSpace($detail)) { $detail = "exit code $code" }
                $messages.Add("Failed to sign out session ${idText}: $detail")
            }
        } catch {
            $messages.Add("Failed to sign out session ${idText}: $($_.Exception.Message)")
        } finally {
            $ErrorActionPreference = $prevEap
        }
    }

    $signedOutArr = @($signedOut.ToArray())
    $count = $signedOutArr.Count
    $status = 'ok'
    $summary = "Signed out $count user session(s)."
    if ($count -eq 0 -and $targetIds.Count -gt 0) {
        $status = 'fail'
        $summary = "Failed to sign out $($targetIds.Count) targeted session(s)."
    } elseif ($count -lt $targetIds.Count) {
        $status = 'warn'
        $summary = "Signed out $count of $($targetIds.Count) targeted session(s)."
    }

    Write-FleetResult -Id $scriptId -Status $status -Summary $summary -Data @{
        signedOutSessionIds = $signedOutArr
        count               = $count
    } -Messages @($messages.ToArray())
    exit 0
} catch {
    Write-FleetResult -Id $scriptId -Status 'error' -Summary "Failed to sign out user session(s): $($_.Exception.Message)" -Data @{
        signedOutSessionIds = @()
        count               = 0
    } -Messages @($_.Exception.Message)
    exit 0
}
