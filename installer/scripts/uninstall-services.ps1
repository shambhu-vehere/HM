<#
.SYNOPSIS
  Stop and remove the Vehere-HM-* Windows Services. Called during uninstall.
#>
param([Parameter(Mandatory=$true)][string]$AppDir)

$ErrorActionPreference = "SilentlyContinue"

$nssm = Join-Path $AppDir "nssm\nssm.exe"
foreach ($svc in @("Vehere-HM-API","Vehere-HM-ES")) {
  if (Get-Service -Name $svc -ErrorAction SilentlyContinue) {
    & $nssm stop $svc confirm | Out-Null
    & $nssm remove $svc confirm | Out-Null
  }
}
