$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'common\common.ps1')

try {
    Write-Progress2 -Percent 20 -Text 'Querying computer system'
    $cs = Get-CimInstance -ClassName Win32_ComputerSystem
    Write-Progress2 -Percent 50 -Text 'Querying operating system'
    $os = Get-CimInstance -ClassName Win32_OperatingSystem
    Write-Progress2 -Percent 80 -Text 'Querying BIOS'
    $bios = Get-CimInstance -ClassName Win32_BIOS

    $uptimeDays = 0.0
    if ($os.LastBootUpTime) {
        $uptimeDays = [Math]::Round(((Get-Date) - $os.LastBootUpTime).TotalDays, 2)
    }

    $domainOrWorkgroup = if ($cs.PartOfDomain) { $cs.Domain } else { $cs.Workgroup }
    $edition = ''
    try {
        $cv = Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction SilentlyContinue
        if ($cv -and $cv.EditionID) {
            $edition = [string]$cv.EditionID
        }
    } catch {}

    $data = [ordered]@{
        pcName            = [string]$env:COMPUTERNAME
        userName          = [string]$env:USERNAME
        isAdmin           = (Test-IsAdmin)
        partOfDomain      = [bool]$cs.PartOfDomain
        domainOrWorkgroup = [string]$domainOrWorkgroup
        osCaption         = [string]$os.Caption
        osVersion         = [string]$os.Version
        osBuild           = [string]$os.BuildNumber
        osEdition         = $edition
        uptimeDays        = $uptimeDays
        serialNumber      = [string]$bios.SerialNumber
        manufacturer      = [string]$cs.Manufacturer
        model             = [string]$cs.Model
    }

    Write-Progress2 -Percent 100 -Text 'Done'
    Write-Result -Id 'sys_identity' -Status 'ok' -Summary "$($data.pcName) ($($data.osCaption))" -Data $data -Messages @()
} catch {
    Write-Result -Id 'sys_identity' -Status 'error' -Summary 'Failed to read system identity' -Data @{} -Messages @($_.Exception.Message)
}
exit 0
