/**
 * Pre-import side-effect module that patches the `bindings` package so
 * sqlite3 can load its native addon when running as a pkg-built executable.
 *
 * Must be imported BEFORE "sqlite3" (ESM imports are hoisted and executed
 * in source order), so the patched `bindings` function is already cached
 * by the time sqlite3-binding.js does `require('bindings')(...)`.
 *
 * In development mode (running via node / nodemon) the sidecar .node file
 * is absent and this module is a no-op.
 */

import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

// createRequire base must work in both ESM (dev) and the esbuild-bundled CJS
// output (pkg): in the bundle `import.meta.url` is undefined but `__filename`
// is defined, in ESM dev the opposite.
const _createRequireBase = (() => {
  try {
    if (typeof __filename === "string" && __filename) return __filename;
  } catch {}
  try {
    if (import.meta && import.meta.url) return fileURLToPath(import.meta.url);
  } catch {}
  return process.cwd() + "/_preloadSqlite3Binding.js";
})();
const require_ = createRequire(_createRequireBase);

try {
  // Search order (first hit wins):
  //   1. NODE_SQLITE3_BINARY_PATH  - set by backend/bootstrap.js when running
  //      as the single-file pkg EXE after extracting to %LOCALAPPDATA%\hm-app.
  //   2. Adjacent to the executable - the older multi-file release layout
  //      where node_sqlite3.node shipped next to app.exe.
  const execDir = path.dirname(process.execPath);
  const envPath = process.env.NODE_SQLITE3_BINARY_PATH;
  const candidates = [
    envPath,
    path.join(execDir, "node_sqlite3.node"),
    path.join(execDir, "build", "Release", "node_sqlite3.node"),
  ].filter(Boolean);
  const realNodePath = candidates.find((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });
  if (realNodePath) {
    const nativeAddon = require_(realNodePath);
    let bindingsPath;
    try {
      bindingsPath = require_.resolve("bindings");
    } catch {
      bindingsPath = null;
    }
    if (bindingsPath) {
      require_.cache[bindingsPath] = {
        id: bindingsPath,
        filename: bindingsPath,
        loaded: true,
        exports: function bindingsStub() {
          return nativeAddon;
        },
      };
    }
  }
} catch {
  // Preload is best-effort; if anything goes wrong fall through to the
  // default sqlite3 loader. Packaged mode will then fail loudly the way it
  // would have without this hook.
}
