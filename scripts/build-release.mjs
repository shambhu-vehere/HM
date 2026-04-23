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
  ensureDir(path.dirname(dest));
  fs.cpSync(src, dest, { recursive: true });
}

function maybeInstall(subdir) {
  const nodeModulesDir = path.join(subdir, "node_modules");
  if (fs.existsSync(nodeModulesDir)) return;
  run(`npm ci --prefix "${subdir}"`);
}

function maybeInstallWithDev(subdir) {
  const nodeModulesDir = path.join(subdir, "node_modules");
  if (fs.existsSync(nodeModulesDir)) return;
  run(`npm ci --prefix "${subdir}"`);
}

rmrf(RELEASE_DIR);
ensureDir(RELEASE_DIR);

console.log("== Building frontend ==");
maybeInstallWithDev(FRONTEND_DIR);
run(`npm --prefix "${FRONTEND_DIR}" run build`);

console.log("== Installing backend deps ==");
// Backend is ESM and loads JSON/YAML from disk; we keep dependencies in the release folder.
maybeInstall(BACKEND_DIR);

console.log("== Packaging release folder ==");
// Copy config.yml so the release runs out-of-the-box.
const configPath = path.join(ROOT_DIR, "config.yml");
if (fs.existsSync(configPath)) copyDir(configPath, path.join(RELEASE_DIR, "config.yml"));

// Frontend: only dist assets (no source code).
if (fs.existsSync(FRONTEND_DIST_DIR)) {
  ensureDir(RELEASE_FRONTEND_DIST_DIR);
  fs.cpSync(FRONTEND_DIST_DIR, RELEASE_FRONTEND_DIST_DIR, { recursive: true });
} else {
  throw new Error(`frontend/dist not found at: ${FRONTEND_DIST_DIR}`);
}

// Backend: copy the whole backend folder (including node_modules) so production can run offline.
// The backend package.json has `"backend": "file:"` which creates a symlink under node_modules (often broken on other machines).
// Copying that symlink can fail with EPERM on Windows. Skipping it is safe because the code does not import `"backend"`.
const backendSelfDepDir = path.join(BACKEND_DIR, "node_modules", "backend");
try {
  // Remove the problematic self-symlink to avoid EPERM during copying.
  fs.rmSync(backendSelfDepDir, { recursive: true, force: true });
} catch (_) {}

fs.cpSync(BACKEND_DIR, RELEASE_BACKEND_DIR, { recursive: true });

// Security: do not ship users.json with password material.
// Backend will auto-create encrypted default users on first run.
try {
  fs.rmSync(path.join(RELEASE_BACKEND_DIR, "data", "users.json"), { force: true });
} catch (_) {}

// Ensure runtime will serve the GUI dist from the same backend process.
const runBat = `@echo off\r\nsetlocal\r\nset SERVE_GUI_DIST=true\r\ncd /d \"%~dp0\\\\backend\"\r\nnode index.js\r\n`;
fs.writeFileSync(path.join(RELEASE_DIR, "run.bat"), runBat, "utf-8");

const runSh = `#!/usr/bin/env bash
set -euo pipefail
export SERVE_GUI_DIST=true
cd "$(dirname "$0")/backend"
node index.js
`;
fs.writeFileSync(path.join(RELEASE_DIR, "run.sh"), runSh, "utf-8");

const releaseReadme = `Offline release built on ${new Date().toISOString()}\n\nRun:\n  release/run.bat\n\nNote:\n  Backend serves the compiled GUI from frontend/dist when SERVE_GUI_DIST=true.\n`;
fs.writeFileSync(path.join(RELEASE_DIR, "README.txt"), releaseReadme, "utf-8");

console.log("== Release created ==");
console.log(RELEASE_DIR);

