<#
.SYNOPSIS
  Build a single Windows installer .exe for Vehere-HM that bundles
  Elasticsearch 8, a portable Node.js runtime, the backend, and the
  compiled frontend. The installer registers both services via NSSM and
  launches the app in the default browser.

.DESCRIPTION
  Steps:
    1. Build frontend (npm run build -> frontend/dist)
    2. Install backend prod dependencies
    3. Download (cached) Elasticsearch 8, portable Node.js, NSSM
    4. Compose installer staging directory
    5. Run Inno Setup (iscc.exe) to produce dist/Vehere-HM-Setup-<version>.exe

.PREREQUISITES
    - Node.js + npm on PATH (for building the frontend/backend)
    - Inno Setup 6 installed (iscc.exe on PATH or at the default location)

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts/build-installer.ps1
#>

param(
  [string]$EsVersion     = "8.15.3",
  [string]$NodeVersion   = "20.17.0",
  [string]$NssmVersion   = "2.24",
  [string]$Configuration = "Release",
  [switch]$SkipFrontend,
  [switch]$SkipBackend,
  [switch]$SkipDownloads
)

$ErrorActionPreference = "Stop"
$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $repoRoot

$cacheDir   = Join-Path $repoRoot ".installer-cache"
$stageDir   = Join-Path $repoRoot ".installer-stage"
$distDir    = Join-Path $repoRoot "dist"
$installerSrc = Join-Path $repoRoot "installer"

New-Item -ItemType Directory -Force -Path $cacheDir,$stageDir,$distDir | Out-Null

function Write-Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }

function Ensure-Tool($name) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if (-not $cmd) { throw "Required tool '$name' not found on PATH." }
}

function Download-ToCache($url, $outName, $minSizeMB = 1) {
  $canonicalPath = Join-Path $cacheDir $outName
  # Also check any previous "fresh-*-$outName" that succeeded on an earlier run.
  $fresh = Get-ChildItem $cacheDir -Filter "fresh-*-$outName" -ErrorAction SilentlyContinue |
    Where-Object { ($_.Length / 1MB) -ge $minSizeMB } | Sort-Object Length -Descending | Select-Object -First 1
  if ($fresh) {
    Write-Host "   using cached $($fresh.Name) ($([math]::Round($fresh.Length/1MB,2)) MB)"
    return $fresh.FullName
  }
  $outPath = $canonicalPath
  if (Test-Path $outPath) {
    $sizeMB = [math]::Round((Get-Item $outPath).Length / 1MB, 2)
    if ($sizeMB -lt $minSizeMB) {
      Write-Host "   cached file is too small ($sizeMB MB < $minSizeMB MB expected), re-downloading"
      try { Remove-Item $outPath -Force } catch {
        $outPath = Join-Path $cacheDir ("fresh-" + [Guid]::NewGuid().ToString("N").Substring(0,8) + "-" + $outName)
      }
    } else {
      Write-Host "   using cached $outName ($sizeMB MB)"
      return $outPath
    }
  }
  # Try download with a browser-like User-Agent and retries. Some mirrors (nssm.cc) 503 without UA.
  # Also allow a list of URL fallbacks separated by "|".
  $urls = @($url -split '\|')
  $lastErr = $null
  foreach ($u in $urls) {
    for ($attempt = 1; $attempt -le 3; $attempt++) {
      Write-Host "   downloading ($attempt) $u -> $(Split-Path $outPath -Leaf)"
      try {
        $wc = New-Object System.Net.WebClient
        $wc.Headers.Add("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36")
        try { $wc.DownloadFile($u, $outPath) } finally { $wc.Dispose() }
        if ((Test-Path $outPath) -and (((Get-Item $outPath).Length / 1MB) -ge $minSizeMB)) {
          $sizeMB = [math]::Round((Get-Item $outPath).Length / 1MB, 2)
          Write-Host "   downloaded $sizeMB MB"
          return $outPath
        }
        $lastErr = "downloaded file too small"
      } catch {
        $lastErr = $_.Exception.Message
        Write-Host "   attempt failed: $lastErr"
        Start-Sleep -Seconds ([math]::Min(30, 2 * $attempt))
      }
    }
  }
  throw "failed to download $outName from any URL. Last error: $lastErr"
}

function Expand-To($zipPath, $dest) {
  if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  Expand-Archive -Path $zipPath -DestinationPath $dest -Force
}

function Robo-Copy-Dir($src, $dst, [string[]]$excludeDirs = @()) {
  # robocopy handles long paths and deep trees where Copy-Item fails.
  # Exit codes 0-7 are success; >=8 is error.
  New-Item -ItemType Directory -Force -Path $dst | Out-Null
  $log = Join-Path $env:TEMP ("robocopy-" + [Guid]::NewGuid().ToString("N") + ".log")
  Write-Host "   robocopy $src -> $dst"
  if ($excludeDirs.Count -gt 0) {
    & robocopy.exe $src $dst /E /MT:8 /R:1 /W:1 /NFL /NDL /NJH /NJS /NC /NS /NP "/LOG:$log" /XD @excludeDirs *> $null
  } else {
    & robocopy.exe $src $dst /E /MT:8 /R:1 /W:1 /NFL /NDL /NJH /NJS /NC /NS /NP "/LOG:$log" *> $null
  }
  $rc = $LASTEXITCODE
  Remove-Item $log -Force -ErrorAction SilentlyContinue
  if ($rc -ge 8) { throw "robocopy failed ($rc) copying $src -> $dst" }
  $global:LASTEXITCODE = 0
}

function Safe-Remove-Dir($path) {
  if (-not (Test-Path $path)) { return }
  Write-Host "   removing $path"
  $empty = Join-Path $env:TEMP ("rm-" + [Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Force -Path $empty | Out-Null
  $log = Join-Path $env:TEMP ("robocopy-rm-" + [Guid]::NewGuid().ToString("N") + ".log")
  & robocopy.exe $empty $path /MIR /MT:8 /R:1 /W:1 /NFL /NDL /NJH /NJS /NC /NS /NP "/LOG:$log" *> $null
  Remove-Item $log -Force -ErrorAction SilentlyContinue
  Remove-Item $empty -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item $path -Recurse -Force -ErrorAction SilentlyContinue
  $global:LASTEXITCODE = 0
}

if (-not $SkipFrontend) {
  Write-Step "Building frontend"
  Ensure-Tool npm
  Push-Location (Join-Path $repoRoot "frontend")
  try {
    if (-not (Test-Path "node_modules")) {
      Write-Host "   installing frontend deps..."
      npm install
      if ($LASTEXITCODE -ne 0) { throw "npm install (frontend) failed" }
    } else {
      Write-Host "   node_modules exists, skipping install"
    }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "vite build failed" }
  } finally { Pop-Location }
}

if (-not $SkipBackend) {
  Write-Step "Installing backend production dependencies"
  Ensure-Tool npm
  Push-Location (Join-Path $repoRoot "backend")
  try {
    if (-not (Test-Path "node_modules")) {
      Write-Host "   installing backend deps..."
      npm install --omit=dev
      if ($LASTEXITCODE -ne 0) { throw "npm install (backend) failed" }
    } else {
      Write-Host "   node_modules exists, skipping install"
    }
  } finally { Pop-Location }
}

# --- Stage tree under .installer-stage\VehereHM ---
$appStage = Join-Path $stageDir "VehereHM"
Safe-Remove-Dir $appStage
New-Item -ItemType Directory -Force -Path $appStage | Out-Null

Write-Step "Copying application files"
# Exclude node_modules from the source copy - we'll install prod-only deps fresh in the staged backend.
# Also exclude data/ (runtime state) and .cache.
Robo-Copy-Dir (Join-Path $repoRoot "backend") (Join-Path $appStage "backend") @("node_modules", ".cache", "audit-logs")
Robo-Copy-Dir (Join-Path $repoRoot "frontend\dist") (Join-Path $appStage "frontend\dist")
Copy-Item -Force -Path (Join-Path $repoRoot "config.yml") -Destination $appStage
Robo-Copy-Dir (Join-Path $installerSrc "scripts") (Join-Path $appStage "installer-scripts")

Write-Step "Installing backend production dependencies into stage"
Push-Location (Join-Path $appStage "backend")
try {
  npm install --omit=dev --no-audit --no-fund --loglevel=error
  if ($LASTEXITCODE -ne 0) { throw "npm install (staged backend) failed" }
} finally { Pop-Location }

Write-Step "Pruning source maps, type declarations, tests, and docs to shrink installer"
$nm = Join-Path $appStage "backend\node_modules"
if (Test-Path $nm) {
  Get-ChildItem $nm -Recurse -Force -File -Filter "*.map" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
  Get-ChildItem $nm -Recurse -Force -File -Filter "*.d.ts" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
  Get-ChildItem $nm -Recurse -Force -File -Filter "*.md" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
  Get-ChildItem $nm -Recurse -Force -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -in @("test","tests","__tests__","example","examples",".github") } |
    ForEach-Object { Remove-Item $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
}

# --- Elasticsearch ---
if (-not $SkipDownloads) {
  Write-Step "Downloading Elasticsearch $EsVersion (bundled JDK, Windows x86_64)"
  $esZipName = "elasticsearch-$EsVersion-windows-x86_64.zip"
  $esUrl     = "https://artifacts.elastic.co/downloads/elasticsearch/$esZipName"
  $esZip     = Download-ToCache $esUrl $esZipName 400
  $esExtractRoot = Join-Path $cacheDir "es-$EsVersion"
  if (-not (Test-Path $esExtractRoot)) { Expand-To $esZip $esExtractRoot }
  $esSourceDir = (Get-ChildItem $esExtractRoot -Directory | Where-Object Name -like "elasticsearch-*").FullName
  Robo-Copy-Dir $esSourceDir (Join-Path $appStage "elasticsearch")
}

# --- Portable Node.js ---
if (-not $SkipDownloads) {
  Write-Step "Downloading portable Node.js $NodeVersion"
  $nodeZipName = "node-v$NodeVersion-win-x64.zip"
  $nodeUrl     = "https://nodejs.org/dist/v$NodeVersion/$nodeZipName"
  $nodeZip     = Download-ToCache $nodeUrl $nodeZipName 20
  $nodeExtractRoot = Join-Path $cacheDir "node-$NodeVersion"
  if (-not (Test-Path $nodeExtractRoot)) { Expand-To $nodeZip $nodeExtractRoot }
  $nodeSourceDir = (Get-ChildItem $nodeExtractRoot -Directory | Where-Object Name -like "node-v*").FullName
  Robo-Copy-Dir $nodeSourceDir (Join-Path $appStage "nodejs")
}

# --- NSSM ---
if (-not $SkipDownloads) {
  Write-Step "Downloading NSSM $NssmVersion"
  $nssmZipName = "nssm-$NssmVersion.zip"
  # Primary nssm.cc tends to 503 under WAF; use a known SourceForge mirror as fallback.
  $nssmUrl     = "https://nssm.cc/release/nssm-$NssmVersion.zip|https://sourceforge.net/projects/nssm/files/nssm-$NssmVersion.zip/download|https://kumisystems.dl.sourceforge.net/project/nssm/nssm-$NssmVersion.zip"
  # NSSM is ~340 KB legitimately, so set a much lower min size threshold.
  $nssmZip     = Download-ToCache $nssmUrl $nssmZipName 0.2
  $nssmExtractRoot = Join-Path $cacheDir "nssm-$NssmVersion-extracted"
  if (-not (Test-Path $nssmExtractRoot)) { Expand-To $nssmZip $nssmExtractRoot }
  $nssm64 = Get-ChildItem -Path $nssmExtractRoot -Filter "nssm.exe" -Recurse |
            Where-Object { $_.Directory.Name -eq "win64" } | Select-Object -First 1
  if (-not $nssm64) { throw "Could not find win64/nssm.exe inside $nssmZip" }
  New-Item -ItemType Directory -Force -Path (Join-Path $appStage "nssm") | Out-Null
  Copy-Item -Force -Path $nssm64.FullName -Destination (Join-Path $appStage "nssm\nssm.exe")
}

# --- Inno Setup compile ---
Write-Step "Compiling installer with Inno Setup"
$iscc = @(
  "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
  "C:\Program Files\Inno Setup 6\ISCC.exe",
  (Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"),
  (Join-Path $env:USERPROFILE "AppData\Local\Programs\Inno Setup 6\ISCC.exe")
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) {
  Ensure-Tool iscc
  $iscc = (Get-Command iscc).Source
}
Write-Host "   using ISCC: $iscc"

$issFile = Join-Path $installerSrc "Vehere-HM.iss"
& $iscc $issFile "/DAppStageDir=$appStage" "/DOutputDir=$distDir"
if ($LASTEXITCODE -ne 0) { throw "Inno Setup compile failed ($LASTEXITCODE)" }

Write-Step "Done"
Get-ChildItem $distDir -Filter "*.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 3 |
  ForEach-Object { Write-Host "  $($_.FullName)" }
