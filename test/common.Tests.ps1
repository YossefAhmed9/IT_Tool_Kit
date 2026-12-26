$commonPath = Join-Path $PSScriptRoot '..\scripts\common\common.ps1'
. $commonPath

Describe 'common.ps1 Phase 0 helpers' {
    It 'Write-Change returns ordered hashtable with type, target, before, after' {
        $ch = Write-Change -Type 'folder' -Target 'C:\Temp\foo' -Before '10 MB' -After 'deleted'
        $ch.type   | Should Be 'folder'
        $ch.target | Should Be 'C:\Temp\foo'
        $ch.before | Should Be '10 MB'
        $ch.after  | Should Be 'deleted'
    }

    It 'Test-ProtectedPath blocks critical roots, user folders, and protected allowlist' {
        Test-ProtectedPath -Path 'C:\'                                 | Should Be $true
        Test-ProtectedPath -Path 'C:\Windows'                          | Should Be $true
        Test-ProtectedPath -Path 'C:\Windows\System32'                 | Should Be $true
        Test-ProtectedPath -Path 'C:\Windows\SysWOW64'                 | Should Be $true
        Test-ProtectedPath -Path 'C:\Users\alice'                      | Should Be $true
        Test-ProtectedPath -Path 'C:\Users\alice\Documents'            | Should Be $true
        Test-ProtectedPath -Path 'C:\Users\alice\Documents\thesis.docx'| Should Be $true
        Test-ProtectedPath -Path 'C:\Users\alice\Desktop'              | Should Be $true
        Test-ProtectedPath -Path 'C:\Users\alice\Downloads\file.pdf'   | Should Be $true
        Test-ProtectedPath -Path 'C:\Users\alice\OneDrive\notes.txt'   | Should Be $true
        Test-ProtectedPath -Path 'C:\ProgramData\LabCleanup'           | Should Be $true
        Test-ProtectedPath -Path 'C:\ProgramData\LabCleanup\wallpaper.jpg' | Should Be $true
        Test-ProtectedPath -Path 'C:\AIEnvs\ml_basic'                  | Should Be $true
        Test-ProtectedPath -Path 'c:\users\ALICE\documents\'           | Should Be $true
        Test-ProtectedPath -Path 'C:\Users\alice\Documents\..\Documents\secret.txt' | Should Be $true
        Test-ProtectedPath -Path '%USERPROFILE%\Documents'             | Should Be $true
        Test-ProtectedPath -Path '%USERPROFILE%\Desktop'               | Should Be $true
        Test-ProtectedPath -Path '%USERPROFILE%\Downloads'             | Should Be $true
        Test-ProtectedPath -Path ''                                    | Should Be $true
    }

    It 'Test-ProtectedPath allows legitimate cleanup and reset paths' {
        Test-ProtectedPath -Path "$env:TEMP\ittoolkit_safe_test"           | Should Be $false
        Test-ProtectedPath -Path 'C:\Windows\Temp\old.tmp'                 | Should Be $false
        Test-ProtectedPath -Path 'C:\Windows\SoftwareDistribution\Download'| Should Be $false
        Test-ProtectedPath -Path 'C:\Windows\System32\catroot2'            | Should Be $false
        Test-ProtectedPath -Path 'C:\Windows\System32\spool\PRINTERS\1.spl'| Should Be $false
    }

    It 'Get-FolderSizeSafe sums files and handles missing directories safely' {
        $missing = Join-Path $env:TEMP "ittoolkit_missing_$([Guid]::NewGuid().ToString('N'))"
        $mRes = Get-FolderSizeSafe -Path $missing
        $mRes.exists | Should Be $false
        $mRes.bytes  | Should Be 0

        $tmpDir = Join-Path $env:TEMP "ittoolkit_sz_$([Guid]::NewGuid().ToString('N'))"
        New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
        try {
            $b1 = [byte[]](1..100)
            $b2 = [byte[]](1..50)
            [System.IO.File]::WriteAllBytes((Join-Path $tmpDir 'a.bin'), $b1)
            [System.IO.File]::WriteAllBytes((Join-Path $tmpDir 'b.bin'), $b2)
            $sz = Get-FolderSizeSafe -Path $tmpDir
            $sz.exists    | Should Be $true
            $sz.bytes     | Should Be 150
            $sz.fileCount | Should Be 2
        } finally {
            Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    It 'Write-Result preserves v1.0 fields and appends optional Phase 0 fields' {
        $ch = @((Write-Change -Type 'command' -Target 'echo test' -Before 'a' -After 'b'))
        $jsonLine = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command ". '$commonPath'; Write-Result -Id 't1' -Status 'ok' -Summary 'done' -Data @{ k = 'v' } -Messages @('m1') -Changed @(@{ type='command'; target='x'; before='a'; after='b' }) -BytesFreed 1234 -Risk 'caution' -NeedsAdmin `$true"
        $jsonLine | Should Match '^RESULT:'
        $obj = ($jsonLine -replace '^RESULT:', '') | ConvertFrom-Json
        $obj.id         | Should Be 't1'
        $obj.status     | Should Be 'ok'
        $obj.summary    | Should Be 'done'
        $obj.bytesFreed | Should Be 1234
        $obj.risk       | Should Be 'caution'
        $obj.needsAdmin | Should Be $true
        $obj.changed.Count | Should Be 1
        $obj.messages.Count | Should Be 1
    }

    It 'Format-EventMessageSummary preserves error reason after colon and truncates cleanly' {
        $ev = "This computer was not able to set up a secure session due to the following:`r`n`r`nThere are currently no logon servers available."
        Format-EventMessageSummary -Message $ev | Should Be 'This computer was not able to set up a secure session due to the following: There are currently no logon servers available.'
        Format-EventMessageSummary -Message '' | Should Be ''
        $longMsg = ('A' * 20) + ":`n" + ('B' * 300)
        $trunc = Format-EventMessageSummary -Message $longMsg -MaxLength 80
        $trunc.Length | Should Be 80
        $trunc.EndsWith('...') | Should Be $true
    }

    It 'Format-ClockSkew formats ahead, behind, in sync, and sub-minute offsets accurately' {
        Format-ClockSkew -OffsetSec -43898.51 -TargetHost 'bua-dc1.bua.local' | Should Be '43898.51s (~12h 11m, local clock ahead of bua-dc1.bua.local)'
        Format-ClockSkew -OffsetSec 43898.51 -TargetHost 'bua-dc1.bua.local'  | Should Be '43898.51s (~12h 11m, local clock behind bua-dc1.bua.local)'
        Format-ClockSkew -OffsetSec 0.15 -TargetHost 'bua-dc1.bua.local'      | Should Be '0.15s (in sync)'
        Format-ClockSkew -OffsetSec -45.2                                     | Should Be '45.2s (local clock ahead)'
    }
}
