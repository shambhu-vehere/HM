/**
 * Builds a single self-contained Windows executable at release/app.exe.
 *
 * Everything the backend needs at runtime is embedded:
 *   - compiled React GUI        (frontend/dist)        -> backend/.embedded/frontend/dist/
 *   - top-level config.yml      (project root)         -> backend/.embedded/config.yml
 *   - seed JSON data            (backend/data)         -> bundled via pkg.assets "data/**"
 *   - sqlite3 JS + native       (backend/node_modules) -> bundled via pkg.assets + pkg.scripts
 *
 * Staging into backend/.embedded/ keeps every pkg asset path inside the
 * package.json root, which pkg resolves most reliably. At runtime
 * backend/bootstrap.js extracts the non-JS resources to
 * %LOCALAPPDATA%\hm-app on first launch and sets env vars so the rest of
 * the backend keeps using its existing filesystem code paths.
 *
 * Resulting deliverable: release/app.exe (plus README.txt). No other files
 * need to ship with it.
 */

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
const EMBEDDED_DIR = path.join(BACKEND_DIR, ".embedded");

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
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
}

rmrf(RELEASE_DIR);
ensureDir(RELEASE_DIR);

console.log("== Building frontend ==");
const frontendNodeModules = path.join(FRONTEND_DIR, "node_modules");
if (!fs.existsSync(frontendNodeModules)) run(`npm ci --prefix "${FRONTEND_DIR}"`);
run(`npm --prefix "${FRONTEND_DIR}" run build`);

console.log("== Building backend single-file EXE ==");
const backendNodeModules = path.join(BACKEND_DIR, "node_modules");
if (!fs.existsSync(backendNodeModules)) run(`npm ci --prefix "${BACKEND_DIR}"`);

const hasPkg = fs.existsSync(path.join(BACKEND_DIR, "node_modules", ".bin", "pkg"));
const hasEsbuild = fs.existsSync(path.join(BACKEND_DIR, "node_modules", ".bin", "esbuild"));
if (!hasPkg || !hasEsbuild) {
  console.log(" Installing build tools (pkg + esbuild)...");
  run(`npm install -D pkg esbuild --prefix "${BACKEND_DIR}"`);
}

// --- Stage embedded assets inside backend/.embedded/ -----------------------
// pkg resolves asset glob patterns relative to package.json; paths that climb
// above the package root (e.g. "../frontend/dist/**") produce unpredictable
// snapshot layouts. Copying into backend/.embedded/ keeps everything inside.
console.log("== Staging embedded resources ==");
rmrf(EMBEDDED_DIR);
ensureDir(EMBEDDED_DIR);

// Compiled GUI
if (!fs.existsSync(FRONTEND_DIST_DIR)) {
  throw new Error(`frontend/dist not found at: ${FRONTEND_DIST_DIR}`);
}
copyDir(FRONTEND_DIST_DIR, path.join(EMBEDDED_DIR, "frontend", "dist"));

// Top-level config.yml
const rootConfigYml = path.join(ROOT_DIR, "config.yml");
if (fs.existsSync(rootConfigYml)) {
  copyFile(rootConfigYml, path.join(EMBEDDED_DIR, "config.yml"));
} else {
  console.warn(` config.yml missing at ${rootConfigYml}; skipping embed`);
}

// --- Bundle backend JS with esbuild ---------------------------------------
// pkg's bytecode engine only snapshots CommonJS, so esbuild must emit CJS.
// backend/index.js therefore must NOT use top-level await; the boot sequence
// lives inside an async chain gated on `_startupReady` (see backend/index.js).
//
// sqlite3 + bindings are marked external so that:
//   (a) their absolute build-time paths aren't baked into the bundle, and
//   (b) pkg can resolve require("sqlite3") within the snapshot node_modules
//       tree (included via pkg.assets + pkg.scripts), letting the bindings
//       loader find backend/node_modules/sqlite3/build/Release/node_sqlite3.node.
const entryJs = path.join(BACKEND_DIR, ".pkg-entry.cjs");
run(
  `"${path.join(BACKEND_DIR, "node_modules", ".bin", "esbuild")}" "${path.join(
    BACKEND_DIR,
    "index.js"
  )}" --bundle --platform=node --format=cjs --target=node18 --outfile="${entryJs}" --external:cpu-features --external:sqlite3 --external:bindings`
);

// --- Package as a single EXE ----------------------------------------------
//
// IMPORTANT: pkg only processes the `pkg.assets` / `pkg.scripts` block from
// package.json when it is invoked as `pkg .` or `pkg package.json` (see the
// official README's "Config" section - "Just be sure to call `pkg package.json`
// or `pkg .` to make use of `package.json` configuration"). Passing an entry
// file path directly skips the config entirely. To use `pkg .` we temporarily
// point package.json's `bin` at our generated CJS entry, then restore it.
const outExe = path.join(RELEASE_DIR, "app.exe");
const pkgJsonPath = path.join(BACKEND_DIR, "package.json");
const pkgJsonOriginal = fs.readFileSync(pkgJsonPath, "utf-8");
const pkgJsonObj = JSON.parse(pkgJsonOriginal);
const pkgJsonPatched = { ...pkgJsonObj, bin: ".pkg-entry.cjs" };
fs.writeFileSync(
  pkgJsonPath,
  JSON.stringify(pkgJsonPatched, null, 2) + "\n",
  "utf-8"
);

try {
  const pkgPath = path.join(BACKEND_DIR, "node_modules", ".bin", "pkg");
  // Fall-back target chain: if node18 snapshot isn't cached locally, pkg will
  // try to download it. Older snapshots act as fallback on constrained envs.
  const pkgTargets = ["node18-win-x64", "node16-win-x64", "node14-win-x64"];
  let lastErr;
  for (const target of pkgTargets) {
    try {
      console.log(`== Building pkg (${target}) ==`);
      run(`"${pkgPath}" -t ${target} --compress Brotli --output "${outExe}" .`, {
        cwd: BACKEND_DIR,
      });
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      console.warn(`pkg target failed: ${target}`);
    }
  }
  if (lastErr) throw lastErr;
} finally {
  // Restore original package.json no matter what.
  fs.writeFileSync(pkgJsonPath, pkgJsonOriginal, "utf-8");
}

// --- Readme + cleanup ------------------------------------------------------
const readme = `Single-file Windows executable built on ${new Date().toISOString()}

Usage:
  Double-click app.exe, or run from command line.

On first launch the app extracts embedded resources
(frontend, sqlite3 native binding, config, JSON data)
to: %LOCALAPPDATA%\\hm-app

Then open http://localhost:8888 in a browser and log in with admin / 123.

Environment overrides (optional):
  RESET_DB_ON_START=1     wipe monitor.db on launch
  VEHERE_BACKEND_DIR=...  override extraction/data directory
  GUI_DIST_DIR=...        serve a different GUI build
`;
fs.writeFileSync(path.join(RELEASE_DIR, "README.txt"), readme, "utf-8");

// Keep the repo clean: staging dir and bundled entry exist only during build.
try {
  fs.unlinkSync(entryJs);
} catch {}
rmrf(EMBEDDED_DIR);

console.log("== Release created ==");
console.log(outExe);
