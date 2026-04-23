import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { execSync } from "child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.join(__dirname, "..");

const FRONTEND_DIR = path.join(ROOT_DIR, "frontend");
const BACKEND_DIR = path.join(ROOT_DIR, "backend");
const RELEASE_DIR = path.join(ROOT_DIR, "release");

const FRONTEND_DIST_DIR = path.join(FRONTEND_DIR, "dist");
const RELEASE_FRONTEND_DIST_DIR = path.join(RELEASE_DIR, "frontend", "dist");
const RELEASE_BACKEND_DIR = path.join(RELEASE_DIR, "backend");

function run(cmd, options = {}) {
  execSync(cmd, { stdio: "inherit", cwd: ROOT_DIR, ...options });
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function rmrf(p) {
  if (!fs.existsSync(p)) return;
  fs.rmSync(p, { recursive: true, force: true });
}

function copyDir(src, dest) {
  ensureDir(dest);
  fs.cpSync(src, dest, { recursive: true });
}

function copyFile(src, dest) {
  const dir = path.dirname(dest);
  ensureDir(dir);
  fs.copyFileSync(src, dest);
}

rmrf(RELEASE_DIR);
ensureDir(RELEASE_DIR);

console.log("== Building frontend ==");
// Install frontend deps only if needed.
const frontendNodeModules = path.join(FRONTEND_DIR, "node_modules");
if (!fs.existsSync(frontendNodeModules)) run(`npm ci --prefix "${FRONTEND_DIR}"`);
run(`npm --prefix "${FRONTEND_DIR}" run build`);

console.log("== Building backend EXE ==");
const backendNodeModules = path.join(BACKEND_DIR, "node_modules");
if (!fs.existsSync(backendNodeModules)) run(`npm ci --prefix "${BACKEND_DIR}"`);

// Ensure build tools exist in backend devDependencies.
const hasPkg = fs.existsSync(path.join(BACKEND_DIR, "node_modules", ".bin", "pkg"));
const hasEsbuild = fs.existsSync(path.join(BACKEND_DIR, "node_modules", ".bin", "esbuild"));
if (!hasPkg || !hasEsbuild) {
  console.log(" Installing build tools (pkg + esbuild)...");
  run(`npm install -D pkg esbuild --prefix "${BACKEND_DIR}"`);
}

const tmpDir = path.join(ROOT_DIR, "scripts", ".tmp-pkg");
rmrf(tmpDir);
ensureDir(tmpDir);

const entryJs = path.join(tmpDir, "entry.js");
run(
  `"${path.join(BACKEND_DIR, "node_modules", ".bin", "esbuild")}" "${path.join(
    BACKEND_DIR,
    "index.js"
  )}" --bundle --platform=node --format=cjs --target=node20 --outfile="${entryJs}" --external:cpu-features`
);

ensureDir(RELEASE_BACKEND_DIR);
const outExeWin = path.join(RELEASE_BACKEND_DIR, "vhmbe.exe");
const outExeLinux = path.join(RELEASE_BACKEND_DIR, "vhmbe");

{
  const pkgPath = path.join(BACKEND_DIR, "node_modules", ".bin", "pkg");
  // pkg uses prebuilt Node snapshots, so it does not require Windows build tools.
  // We keep the app behavior unchanged (async + concurrency are inside the JS code).
  const pkgTargets = ["node18-win-x64", "node16-win-x64", "node14-win-x64"];
  let lastErr;
  for (const target of pkgTargets) {
    try {
      console.log(`== Building pkg (${target}) ==`);
      run(`"${pkgPath}" -t ${target} --output "${outExeWin}" "${entryJs}"`, { cwd: BACKEND_DIR });
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      console.warn(`pkg target failed: ${target}`);
    }
  }
  if (lastErr) throw lastErr;
}

// Build linux binary too (for the requested naming parity).
// Note: this is cross-compiled by pkg; it doesn't require a linux host.
{
  const pkgPath = path.join(BACKEND_DIR, "node_modules", ".bin", "pkg");
  const pkgTargetsLinux = ["node18-linux-x64", "node16-linux-x64", "node14-linux-x64"];
  let lastErr;
  for (const target of pkgTargetsLinux) {
    try {
      console.log(`== Building pkg (${target}) ==`);
      run(`"${pkgPath}" -t ${target} --output "${outExeLinux}" "${entryJs}"`, { cwd: BACKEND_DIR });
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      console.warn(`pkg linux target failed: ${target}`);
    }
  }
  if (lastErr) throw lastErr;
}

console.log("== Packaging release folder ==");

// config.yml
copyFile(path.join(ROOT_DIR, "config.yml"), path.join(RELEASE_DIR, "config.yml"));

// backend/data (all JSON config)
const backendDataDir = path.join(BACKEND_DIR, "data");
const releaseDataDir = path.join(RELEASE_BACKEND_DIR, "data");
ensureDir(releaseDataDir);
for (const file of fs.readdirSync(backendDataDir)) {
  // Do not ship users.json; backend will auto-create with encrypted admin/123 at first run.
  if (file === "users.json") continue;
  const src = path.join(backendDataDir, file);
  const dest = path.join(releaseDataDir, file);
  const stat = fs.statSync(src);
  if (stat.isFile()) {
    fs.copyFileSync(src, dest);
  } else if (stat.isDirectory()) {
    // Keep existing behavior for any nested dirs (rare).
    fs.cpSync(src, dest, { recursive: true });
  }
}

// frontend/dist
if (!fs.existsSync(FRONTEND_DIST_DIR)) throw new Error(`frontend/dist not found at: ${FRONTEND_DIST_DIR}`);
copyDir(FRONTEND_DIST_DIR, RELEASE_FRONTEND_DIST_DIR);

// run scripts
const runBat = `@echo off
setlocal
set "API_PORT=7777"
set "GUI_PORT=8888"
echo Stopping older vhmbe instances (port/API+GUI)...
taskkill /FI "IMAGENAME eq vhmbe.exe" /T /F >nul 2>&1
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /r ":%API_PORT% .*LISTENING"') do taskkill /F /PID %%P >nul 2>&1
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /r ":%GUI_PORT% .*LISTENING"') do taskkill /F /PID %%P >nul 2>&1
set VEHERE_BACKEND_DIR=%~dp0backend
set VEHERE_ROOT_DIR=%~dp0
set SERVE_GUI_DIST=true
set GUI_DIST_DIR=%~dp0frontend\\dist
cd /d "%VEHERE_BACKEND_DIR%"
"%VEHERE_BACKEND_DIR%\\vhmbe.exe"
endlocal
`;
fs.writeFileSync(path.join(RELEASE_DIR, "run.bat"), runBat, "utf-8");

const runSh = `#!/usr/bin/env bash
set -euo pipefail
export VEHERE_BACKEND_DIR="$(cd "$(dirname "$0")/backend" && pwd)"
export VEHERE_ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
export SERVE_GUI_DIST=true
export GUI_DIST_DIR="$VEHERE_ROOT_DIR/frontend/dist"
cd "$VEHERE_BACKEND_DIR"
"$VEHERE_BACKEND_DIR/vhmbe"
`;
fs.writeFileSync(path.join(RELEASE_DIR, "run.sh"), runSh, "utf-8");

const readme = `Offline executable release built on ${new Date().toISOString()}

Run (Windows):
  release/run.bat

Notes:
  Backend EXE serves the compiled GUI dist when SERVE_GUI_DIST=true.
`;
fs.writeFileSync(path.join(RELEASE_DIR, "README.txt"), readme, "utf-8");

console.log("== Release created ==");
console.log(RELEASE_DIR);

// Keep repo clean: tmp bundle only needed during build.
rmrf(tmpDir);

