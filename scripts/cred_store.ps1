<#
.SYNOPSIS
    Windows DPAPI credential store helper for IT Toolkit (CurrentUser scope).

.DESCRIPTION
    Metadata:
      needsAdmin: false
      risk: safe

    SECURITY CONTRACT:
      - Save requires -ReadSecretFromStdin and reads JSON strictly from stdin (never CLI args).
      - Save NEVER returns, logs, or echoes secret content.
      - Load returns decrypted content in RESULT data.secret ONLY for internal programmatic
        FleetEngine in-memory use. FleetEngine MUST invoke this script with silent: true and
        MUST NEVER log, persist, audit, or expose its output to UI or reports.
      - Status inspects file existence/size/mtime without reading or decrypting plaintext.
      - Delete removes the DPAPI blob file if present.
#>
param(
    [ValidateSet('Save', 'Load', 'Delete', 'Status')]
    [string]$Operation = 'Status',
    [string]$StorePath = '',
    [switch]$ReadSecretFromStdin
)

. (Join-Path $PSScriptRoot 'common\common.ps1')
[Console]::InputEncoding = [Text.Encoding]::UTF8

function Resolve-SafeStorePath {
    param(
        [AllowEmptyString()]
        [string]$RawPath
    )
    if ([string]::IsNullOrWhiteSpace($RawPath)) {
        throw 'StorePath is required.'
    }
    if ($RawPath.IndexOf([char]0) -ge 0) {
        throw 'StorePath contains invalid null character.'
    }
    $trimmed = $RawPath.Trim().Trim('"')
    if ([string]::IsNullOrWhiteSpace($trimmed)) {
        throw 'StorePath is required.'
    }
    if ($trimmed -match '^(\\\\|//)') {
        throw 'UNC paths are not allowed for credential storage.'
    }
    if ($trimmed -match '[\*\?]') {
        throw 'Wildcard characters are not allowed in StorePath.'
    }

    $expanded = [Environment]::ExpandEnvironmentVariables($trimmed)
    $resolved = [System.IO.Path]::GetFullPath($expanded)
    $noTrail = $resolved.TrimEnd('\')

    if ($noTrail -match '^[A-Za-z]:$') {
        throw 'StorePath cannot be a bare drive root.'
    }
    if (Test-ProtectedPath -Path $resolved) {
        throw 'StorePath points to a protected system or user path.'
    }
    if (Test-Path -LiteralPath $resolved -PathType Container) {
        throw 'StorePath must be a file path, not a directory.'
    }

    $parent = Split-Path -Parent $resolved
    if ([string]::IsNullOrWhiteSpace($parent)) {
        throw 'StorePath must include a valid parent directory.'
    }

    return $resolved
}

function Test-ValidSecretJson {
    param(
        [object]$Parsed
    )
    if ($null -eq $Parsed) {
        return $false
    }
    if ($Parsed -is [string]) {
        return (-not [string]::IsNullOrWhiteSpace($Parsed))
    }
    if ($Parsed -is [System.Management.Automation.PSCustomObject] -or $Parsed -is [hashtable]) {
        $props = @($Parsed.PSObject.Properties)
        if ($props.Count -eq 0) {
            return $false
        }
        $hasTokenOrPass = $false
        $hasSecret = $false
        $hasNonEmptyString = $false

        foreach ($p in $props) {
            $name = [string]$p.Name
            $val = $p.Value
            if ($name -ieq 'tokenOrPassword') {
                $hasTokenOrPass = $true
                if (-not ($val -is [string]) -or [string]::IsNullOrWhiteSpace($val)) {
                    return $false
                }
                $hasNonEmptyString = $true
            } elseif ($name -ieq 'secret') {
                $hasSecret = $true
                if (-not ($val -is [string]) -or [string]::IsNullOrWhiteSpace($val)) {
                    return $false
                }
                $hasNonEmptyString = $true
            } elseif ($val -is [string] -and -not [string]::IsNullOrWhiteSpace($val)) {
                $hasNonEmptyString = $true
            }
        }
        if ($hasTokenOrPass -or $hasSecret) {
            return $true
        }
        return $hasNonEmptyString
    }
    return $false
}

try {
    $resolvedPath = Resolve-SafeStorePath -RawPath $StorePath
} catch {
    Write-Result -Id 'cred_store' -Status 'fail' -Summary ([string]$_.Exception.Message) -Data @{ exists = $false } -Risk 'safe' -NeedsAdmin $false
    exit 0
}

switch ($Operation) {
    'Status' {
        try {
            if (Test-Path -LiteralPath $resolvedPath -PathType Leaf) {
                $fi = Get-Item -LiteralPath $resolvedPath -ErrorAction Stop
                Write-Result -Id 'cred_store' -Status 'ok' -Summary 'DPAPI credential file present.' -Data @{
                    exists    = $true
                    bytes     = [int64]$fi.Length
                    updatedAt = $fi.LastWriteTimeUtc.ToString('o')
                } -Risk 'safe' -NeedsAdmin $false
            } else {
                Write-Result -Id 'cred_store' -Status 'ok' -Summary 'No DPAPI credential file stored.' -Data @{
                    exists    = $false
                    bytes     = [int64]0
                    updatedAt = $null
                } -Risk 'safe' -NeedsAdmin $false
            }
        } catch {
            Write-Result -Id 'cred_store' -Status 'error' -Summary 'Failed to inspect credential store status.' -Data @{ exists = $false } -Risk 'safe' -NeedsAdmin $false
        }
    }

    'Delete' {
        try {
            $wasPresent = Test-Path -LiteralPath $resolvedPath -PathType Leaf
            if ($wasPresent) {
                Remove-Item -LiteralPath $resolvedPath -Force -ErrorAction Stop
            }
            $msg = if ($wasPresent) { 'DPAPI credential file deleted.' } else { 'No DPAPI credential file to delete.' }
            Write-Result -Id 'cred_store' -Status 'ok' -Summary $msg -Data @{
                exists  = $false
                deleted = $true
            } -Risk 'safe' -NeedsAdmin $false
        } catch {
            Write-Result -Id 'cred_store' -Status 'error' -Summary 'Failed to delete credential store file.' -Data @{
                exists  = (Test-Path -LiteralPath $resolvedPath -PathType Leaf)
                deleted = $false
            } -Risk 'safe' -NeedsAdmin $false
        }
    }

    'Save' {
        if (-not $ReadSecretFromStdin) {
            Write-Result -Id 'cred_store' -Status 'fail' -Summary 'Save operation requires -ReadSecretFromStdin.' -Data @{ exists = $false } -Risk 'safe' -NeedsAdmin $false
            exit 0
        }

        $rawInput = $null
        $trimmed = $null
        $parsed = $null
        $plainBytes = $null
        $encryptedBytes = $null
        $tmpPath = $null

        try {
            $rawInput = [Console]::In.ReadToEnd()
            if ([string]::IsNullOrWhiteSpace($rawInput)) {
                Write-Result -Id 'cred_store' -Status 'fail' -Summary 'Empty stdin secret payload rejected.' -Data @{ exists = $false } -Risk 'safe' -NeedsAdmin $false
                exit 0
            }

            $trimmed = $rawInput.TrimStart([char]0xFEFF).Trim()
            if ([string]::IsNullOrWhiteSpace($trimmed)) {
                Write-Result -Id 'cred_store' -Status 'fail' -Summary 'Empty stdin secret payload rejected.' -Data @{ exists = $false } -Risk 'safe' -NeedsAdmin $false
                exit 0
            }

            try {
                $parsed = $trimmed | ConvertFrom-Json -ErrorAction Stop
            } catch {
                Write-Result -Id 'cred_store' -Status 'fail' -Summary 'Invalid JSON secret payload on stdin.' -Data @{ exists = $false } -Risk 'safe' -NeedsAdmin $false
                exit 0
            }

            if (-not (Test-ValidSecretJson -Parsed $parsed)) {
                Write-Result -Id 'cred_store' -Status 'fail' -Summary 'Secret payload must be a non-empty string or JSON object with non-empty secret value.' -Data @{ exists = $false } -Risk 'safe' -NeedsAdmin $false
                exit 0
            }

            Add-Type -AssemblyName System.Security
            $plainBytes = [System.Text.Encoding]::UTF8.GetBytes($trimmed)
            $encryptedBytes = [System.Security.Cryptography.ProtectedData]::Protect(
                $plainBytes,
                $null,
                [System.Security.Cryptography.DataProtectionScope]::CurrentUser
            )

            $parentDir = Split-Path -Parent $resolvedPath
            if (-not (Test-Path -LiteralPath $parentDir -PathType Container)) {
                New-Item -ItemType Directory -Path $parentDir -Force -ErrorAction Stop | Out-Null
            }

            $tmpPath = "$resolvedPath.tmp.$([Guid]::NewGuid().ToString('N'))"
            [System.IO.File]::WriteAllBytes($tmpPath, $encryptedBytes)

            if ([System.IO.File]::Exists($resolvedPath)) {
                try {
                    [System.IO.File]::Replace($tmpPath, $resolvedPath, $null)
                } catch {
                    Move-Item -LiteralPath $tmpPath -Destination $resolvedPath -Force -ErrorAction Stop
                }
            } else {
                [System.IO.File]::Move($tmpPath, $resolvedPath)
            }
            $tmpPath = $null

            $fi = Get-Item -LiteralPath $resolvedPath -ErrorAction Stop
            Write-Result -Id 'cred_store' -Status 'ok' -Summary 'Credentials encrypted and saved with Windows DPAPI (CurrentUser).' -Data @{
                exists    = $true
                updatedAt = $fi.LastWriteTimeUtc.ToString('o')
            } -Risk 'safe' -NeedsAdmin $false
        } catch {
            Write-Result -Id 'cred_store' -Status 'error' -Summary 'Failed to encrypt or write DPAPI credential file.' -Data @{ exists = $false } -Risk 'safe' -NeedsAdmin $false
        } finally {
            if ($null -ne $tmpPath -and (Test-Path -LiteralPath $tmpPath -PathType Leaf)) {
                try { Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue } catch {}
            }
            if ($null -ne $plainBytes) {
                [Array]::Clear($plainBytes, 0, $plainBytes.Length)
            }
            $plainBytes = $null
            $encryptedBytes = $null
            $rawInput = $null
            $trimmed = $null
            $parsed = $null
        }
    }

    'Load' {
        $encryptedBytes = $null
        $plainBytes = $null
        $secret = $null

        try {
            if (-not (Test-Path -LiteralPath $resolvedPath -PathType Leaf)) {
                Write-Result -Id 'cred_store' -Status 'ok' -Summary 'No DPAPI credential file stored.' -Data @{
                    exists = $false
                    secret = $null
                } -Risk 'safe' -NeedsAdmin $false
                exit 0
            }

            Add-Type -AssemblyName System.Security
            $encryptedBytes = [System.IO.File]::ReadAllBytes($resolvedPath)
            if ($null -eq $encryptedBytes -or $encryptedBytes.Length -eq 0) {
                Write-Result -Id 'cred_store' -Status 'fail' -Summary 'DPAPI credential file is empty.' -Data @{
                    exists = $true
                    secret = $null
                } -Risk 'safe' -NeedsAdmin $false
                exit 0
            }

            $plainBytes = [System.Security.Cryptography.ProtectedData]::Unprotect(
                $encryptedBytes,
                $null,
                [System.Security.Cryptography.DataProtectionScope]::CurrentUser
            )
            $secret = [System.Text.Encoding]::UTF8.GetString($plainBytes)

            Write-Result -Id 'cred_store' -Status 'ok' -Summary 'Credentials loaded from Windows DPAPI store.' -Data @{
                exists = $true
                secret = $secret
            } -Risk 'safe' -NeedsAdmin $false
        } catch {
            Write-Result -Id 'cred_store' -Status 'fail' -Summary 'Failed to decrypt DPAPI credential file for current Windows user.' -Data @{
                exists = (Test-Path -LiteralPath $resolvedPath -PathType Leaf)
                secret = $null
            } -Risk 'safe' -NeedsAdmin $false
        } finally {
            if ($null -ne $plainBytes) {
                [Array]::Clear($plainBytes, 0, $plainBytes.Length)
            }
            $plainBytes = $null
            $encryptedBytes = $null
            $secret = $null
        }
    }
}
