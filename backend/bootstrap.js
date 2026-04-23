/**
 * Single-file-exe bootstrap.
 *
 * Runs as the very first import from `backend/index.js`. In dev mode (plain
 * node / nodemon) `process.pkg` is undefined and this module is a complete
 * no-op. When the backend is launched from the pkg-built single `app.exe`,
 * it extracts embedded resources to a persistent writable directory and
 * configures environment variables so the rest of the app can keep using
 * the same filesystem lookups it does in dev mode.
 *
 * What gets extracted on first launch
 *   node_sqlite3.node                  (native addon - cannot run from pkg snapshot)
 *   config.yml                         (top-level config, read by index.js)
 *   data/*.json                        (seed configs: important-services.json, etc)
 *   frontend/dist/**\/*                 (compiled GUI served on :8888)
 *
 * Where:    %LOCALAPPDATA%\hm-app     (falls back to %APPDATA%, then os.tmpdir())
 *
 * Re-extraction:
 *   A marker file `.extracted-<EXTRACT_VERSION>` guards the destination. Bumping
 *   EXTRACT_VERSION below forces every installed copy to re-extract on the next
 *   launch (use this whenever bundled assets change).
 *
 * Env vars set for downstream code (matches legacy run.bat behavior):
 *   VEHERE_BACKEND_DIR   -> extract dir                  (db.js, config readers)
 *   VEHERE_ROOT_DIR      -> extract dir                  (index.js config.yml lookup)
 *   SERVE_GUI_DIST       -> "true"                       (index.js static server)
 *   GUI_DIST_DIR         -> <extract>/frontend/dist      (index.js GUI path)
 *   NODE_SQLITE3_BINARY_PATH -> <extract>/node_sqlite3.node  (preload hook)
 *
 * This file is intentionally self-contained: no imports from other project
 * modules, no top-level await, no async anything. It must finish before any
 * import below it in index.js starts evaluating.
 */

import fs from "fs";
import os from "os";
import path from "path";

const EXTRACT_VERSION = "1";

// `process.pkg` is set by pkg at runtime inside the bundled binary. In dev
// mode (node/nodemon/esbuild-watch) it is undefined, so the whole block
// below is skipped and the rest of the app keeps working against the real
// filesystem the way it always has.
const isPkg = typeof process.pkg !== "undefined";

if (isPkg) {
  try {
    runBootstrap();
  } catch (err) {
    // Bootstrap should never crash the app. Log and fall through - if critical
    // resources are missing the server-side code that needs them will surface
    // its own clearer error afterward (e.g. "config.yml not found").
    try {
      console.error("[bootstrap] extraction failed:", err && err.message ? err.message : err);
    } catch {}
  }
}

function runBootstrap() {
  const base =
    process.env.LOCALAPPDATA ||
    process.env.APPDATA ||
    os.tmpdir();
  const extractDir = path.join(base, "hm-app");
  const marker = path.join(extractDir, ".extracted-v" + EXTRACT_VERSION);

  // `__dirname` is defined because esbuild emits CJS, which pkg then executes
  // inside its snapshot. Resolves to the snapshot path for backend/.
  const snapshotBackend = __dirname;
  const snapshotRoot = path.dirname(snapshotBackend);

  ensureDir(extractDir);

  if (!fs.existsSync(marker)) {
    // 1. Native sqlite3 binding. pkg packs this into the snapshot via
    //    backend/package.json's pkg.assets, but .node files can only be loaded
    //    by Node from a real filesystem path, so we copy the bytes out.
    copyFile(
      path.join(
        snapshotBackend,
        "node_modules",
        "sqlite3",
        "build",
        "Release",
        "node_sqlite3.node"
      ),
      path.join(extractDir, "node_sqlite3.node")
    );

    // 2. Top-level config.yml. Shipped via backend/package.json's pkg.assets
    //    as `../config.yml` (staged into backend/.embedded/ at build time to
    //    keep pkg asset paths inside the package root).
    copyFile(
      path.join(snapshotBackend, ".embedded", "config.yml"),
      path.join(extractDir, "config.yml")
    );

    // 3. Seed JSON configs under backend/data/ (important-services.json, etc).
    //    pkg.assets already includes "data/**".
    copyDirRecursive(
      path.join(snapshotBackend, "data"),
      path.join(extractDir, "data")
    );

    // 4. Compiled React GUI. Staged into backend/.embedded/frontend/dist/ at
    //    build time for the same pkg-asset-scope reason.
    copyDirRecursive(
      path.join(snapshotBackend, ".embedded", "frontend", "dist"),
      path.join(extractDir, "frontend", "dist")
    );

    try {
      fs.writeFileSync(marker, new Date().toISOString());
    } catch {}
  }

  // Configure the rest of the backend to read from the extract dir.
  process.env.VEHERE_BACKEND_DIR = extractDir;
  process.env.VEHERE_ROOT_DIR = extractDir;
  process.env.SERVE_GUI_DIST = process.env.SERVE_GUI_DIST || "true";
  process.env.GUI_DIST_DIR =
    process.env.GUI_DIST_DIR || path.join(extractDir, "frontend", "dist");
  process.env.NODE_SQLITE3_BINARY_PATH = path.join(
    extractDir,
    "node_sqlite3.node"
  );

  // Some code paths read config via relative paths against process.cwd().
  // Match the legacy run.bat behavior (`cd /d %VEHERE_BACKEND_DIR%`) so those
  // keep working without modification.
  try {
    process.chdir(extractDir);
  } catch {}
}

// ---------- helpers ---------------------------------------------------------

function ensureDir(p) {
  try {
    fs.mkdirSync(p, { recursive: true });
  } catch (err) {
    if (!err || err.code !== "EEXIST") throw err;
  }
}

function copyFile(src, dest) {
  try {
    // fs.existsSync works for pkg snapshot paths (pkg patches fs).
    if (!fs.existsSync(src)) {
      console.warn("[bootstrap] missing snapshot source:", src);
      return;
    }
  } catch {
    return;
  }
  ensureDir(path.dirname(dest));
  // readFileSync also works against snapshot paths. writeFileSync targets the
  // real filesystem at `dest`.
  const buf = fs.readFileSync(src);
  fs.writeFileSync(dest, buf);
}

function copyDirRecursive(src, dest) {
  let entries;
  try {
    entries = fs.readdirSync(src, { withFileTypes: true });
  } catch (err) {
    console.warn(
      "[bootstrap] could not read snapshot dir:",
      src,
      err && err.message ? err.message : err
    );
    return;
  }
  ensureDir(dest);
  for (const entry of entries) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else if (entry.isFile()) {
      copyFile(s, d);
    }
    // Symlinks and other types are ignored — pkg doesn't emit them anyway.
  }
}
