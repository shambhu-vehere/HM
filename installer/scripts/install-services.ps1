<#
.SYNOPSIS
  Install (or reinstall) Vehere-HM-ES and Vehere-HM-API as Windows Services
  using NSSM. Both are set to start automatically at boot.
#>
param([Parameter(Mandatory=$true)][string]$AppDir)

$ErrorActionPreference = "Stop"

$nssm     = Join-Path $AppDir "nssm\nssm.exe"
$esExe    = Join-Path $AppDir "elasticsearch\bin\elasticsearch.bat"
$nodeExe  = Join-Path $AppDir "nodejs\node.exe"
$backendJs = Join-Path $AppDir "backend\index.js"
$backendDir = Join-Path $AppDir "backend"

$esService  = "Vehere-HM-ES"
$apiService = "Vehere-HM-API"

function Remove-ServiceIfExists($name) {
  if (Get-Service -Name $name -ErrorAction SilentlyContinue) {
    & $nssm stop $name confirm 2>$null | Out-Null
    & $nssm remove $name confirm | Out-Null
  }
}

Remove-ServiceIfExists $esService
Remove-ServiceIfExists $apiService

# --- Elasticsearch service ---
& $nssm install $esService $esExe | Out-Null
& $nssm set $esService AppDirectory (Join-Path $AppDir "elasticsearch") | Out-Null
& $nssm set $esService DisplayName "Vehere-HM Elasticsearch" | Out-Null
& $nssm set $esService Description "Standalone Elasticsearch for Vehere-HM (bundled by installer)" | Out-Null
& $nssm set $esService Start SERVICE_AUTO_START | Out-Null
& $nssm set $esService AppStdout (Join-Path $AppDir "logs\elasticsearch-stdout.log") | Out-Null
& $nssm set $esService AppStderr (Join-Path $AppDir "logs\elasticsearch-stderr.log") | Out-Null
& $nssm set $esService AppRotateFiles 1 | Out-Null
& $nssm set $esService AppRotateBytes 10485760 | Out-Null

# --- Backend service ---
& $nssm install $apiService $nodeExe $backendJs | Out-Null
& $nssm set $apiService AppDirectory $backendDir | Out-Null
& $nssm set $apiService DisplayName "Vehere-HM API + GUI" | Out-Null
& $nssm set $apiService Description "Vehere-HM backend (serves GUI + REST API + Socket.IO)" | Out-Null
& $nssm set $apiService Start SERVICE_AUTO_START | Out-Null
& $nssm set $apiService DependOnService $esService | Out-Null
& $nssm set $apiService AppStdout (Join-Path $AppDir "logs\vehere-hm-api-stdout.log") | Out-Null
& $nssm set $apiService AppStderr (Join-Path $AppDir "logs\vehere-hm-api-stderr.log") | Out-Null
& $nssm set $apiService AppRotateFiles 1 | Out-Null
& $nssm set $apiService AppRotateBytes 10485760 | Out-Null

# Pass backend\.env (if present) to the service process. Previously populated
# by setup-es.ps1 for ES credentials; kept for generic app config overrides.
$envFile = Join-Path $AppDir "backend\.env"
if (Test-Path $envFile) {
  $pairs = Get-Content $envFile | Where-Object { $_ -and -not $_.StartsWith("#") -and $_.Contains("=") }
  $joined = ($pairs -join "`0") + "`0"
  & $nssm set $apiService AppEnvironmentExtra $joined | Out-Null
}

Write-Host "Installed services: $esService and $apiService"
