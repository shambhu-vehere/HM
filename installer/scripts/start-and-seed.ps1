<#
.SYNOPSIS
  Starts the Vehere-HM-ES service, waits until Elasticsearch is healthy, then
  starts the Vehere-HM-API service. The backend will seed the default admin
  user on first boot (migrateUsersFromJsonIfNeeded).

  NEVER exits non-zero: we always let the Inno Setup wizard complete so the
  install directory isn't rolled back. All failures are captured to
  {AppDir}\logs\postinstall.log so the user can inspect them afterwards.
#>
param([Parameter(Mandatory=$true)][string]$AppDir)

$ErrorActionPreference = "Continue"

$esService  = "Vehere-HM-ES"
$apiService = "Vehere-HM-API"
$logFile = Join-Path $AppDir "logs\postinstall.log"
New-Item -ItemType Directory -Force -Path (Split-Path $logFile) | Out-Null

function Log($msg) {
  $line = "[{0}] {1}" -f (Get-Date -Format "HH:mm:ss"), $msg
  Write-Host $line
  Add-Content -Path $logFile -Value $line
}

Log "--- start-and-seed.ps1 starting ---"
Log "AppDir: $AppDir"

# Step 1: Start Elasticsearch
try {
  Log "Starting $esService..."
  Start-Service -Name $esService -ErrorAction Stop
  Log "$esService status: $((Get-Service $esService).Status)"
} catch {
  Log "FAILED to start $esService : $($_.Exception.Message)"
  Log "Services registered: $(Get-Service Vehere-HM-* -ErrorAction SilentlyContinue | ForEach-Object { $_.Name } | Join-String -Separator ',')"
}

# Step 2: Wait for ES to be healthy
$deadline = (Get-Date).AddMinutes(3)
$healthy = $false
Log "Waiting up to 3 min for http://127.0.0.1:9200/_cluster/health ..."
while ((Get-Date) -lt $deadline) {
  try {
    $res = Invoke-WebRequest -Uri "http://127.0.0.1:9200/_cluster/health" -UseBasicParsing -TimeoutSec 3
    if ($res.StatusCode -eq 200) { $healthy = $true; break }
  } catch {}
  Start-Sleep -Seconds 2
}
if ($healthy) {
  Log "Elasticsearch healthy on 9200."
} else {
  Log "WARNING: Elasticsearch did not become healthy within 3 min. Backend will retry on its own."
}

# Step 3: Start backend API
try {
  Log "Starting $apiService..."
  Start-Service -Name $apiService -ErrorAction Stop
  Log "$apiService status: $((Get-Service $apiService).Status)"
} catch {
  Log "FAILED to start $apiService : $($_.Exception.Message)"
}

# Step 4: Wait briefly for backend to listen on 7777
$deadline = (Get-Date).AddSeconds(30)
$apiUp = $false
Log "Waiting up to 30s for backend on port 7777..."
while ((Get-Date) -lt $deadline) {
  try {
    $null = Invoke-WebRequest -Uri "http://127.0.0.1:7777" -UseBasicParsing -TimeoutSec 2
    $apiUp = $true; break
  } catch {}
  Start-Sleep -Seconds 2
}
if ($apiUp) {
  Log "SUCCESS: backend listening on http://localhost:7777 . Default login: admin / 123"
} else {
  Log "WARNING: backend not responding on 7777 yet."
  Log "Check: Get-Content '$AppDir\logs\vehere-hm-api-stderr.log' -Tail 40"
}

Log "--- start-and-seed.ps1 done ---"
# Always exit 0 so Inno Setup completes and leaves the install directory in place.
exit 0
