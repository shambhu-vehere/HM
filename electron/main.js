/**
 * Electron desktop wrapper around the existing release/app.exe backend.
 *
 * Responsibilities (intentionally minimal — the backend and frontend are NOT
 * modified, we only wrap them):
 *   1. Spawn release/app.exe as a silent background child process.
 *   2. Wait for the backend GUI port (8888) to start accepting TCP connections.
 *   3. Open a 1200x800 BrowserWindow pointing at http://localhost:8888.
 *   4. Kill the backend cleanly on quit so no orphan app.exe is left behind.
 *   5. Surface any fatal startup error via a native dialog instead of a blank
 *      white window.
 */

const { app, BrowserWindow, dialog, shell, Menu } = require("electron");
const { spawn } = require("child_process");
const net = require("net");
const path = require("path");
const fs = require("fs");

// ----- config ---------------------------------------------------------------

const GUI_PORT = 8888;
const GUI_HOST = "127.0.0.1";
const GUI_URL = `http://${GUI_HOST}:${GUI_PORT}`;
const BACKEND_START_TIMEOUT_MS = 60_000;

// ----- paths ----------------------------------------------------------------

// In dev (`npm start`), __dirname is <repo>/electron and the backend lives at
// <repo>/release/app.exe. In a packaged build, electron-builder copies the
// release/ tree into resources/ via extraResources (see package.json), so the
// backend lives at `<install>/resources/release/app.exe`.
function resolveBackendExe() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "release", "app.exe");
  }
  return path.resolve(__dirname, "..", "release", "app.exe");
}

function resolveIcon() {
  // In dev we pull the icon from the repo root. In the packaged app the
  // installer already baked the icon into the exe, so this is only used for
  // the runtime BrowserWindow icon.
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, "logo.ico")]
    : [path.resolve(__dirname, "..", "logo.ico")];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return undefined;
}

// ----- single instance ------------------------------------------------------

// Without this, double-clicking the desktop shortcut a second time would spawn
// a second app.exe and race on port 8888.
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

// ----- state ----------------------------------------------------------------

let mainWindow = null;
let backendProc = null;
let backendExitBeforeReady = false;

app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

// ----- backend process ------------------------------------------------------

function spawnBackend() {
  const exe = resolveBackendExe();
  if (!fs.existsSync(exe)) {
    return Promise.reject(
      new Error(
        "Backend executable not found.\n\nExpected at:\n  " +
          exe +
          "\n\nReinstall the application or rebuild release/app.exe."
      )
    );
  }

  return new Promise((resolve, reject) => {
    // windowsHide: true suppresses the console window that would otherwise
    // flash on spawn. stdio is piped so we can surface startup errors but we
    // never block on it.
    const child = spawn(exe, [], {
      cwd: path.dirname(exe),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      // Do NOT detach: we want the child to belong to Electron's process group
      // so app.quit() reliably terminates it via our own cleanup.
      detached: false,
    });

    child.on("error", (err) => {
      reject(new Error("Failed to launch backend:\n" + err.message));
    });

    child.on("exit", (code, signal) => {
      backendProc = null;
      // If the backend dies before the window is ready, treat it as a fatal
      // startup failure — the waitForPort loop will see backendExitBeforeReady
      // and bail out early.
      if (!mainWindow || !mainWindow.isVisible()) {
        backendExitBeforeReady = true;
      }
      console.warn(
        `[electron] backend exited code=${code} signal=${signal || "none"}`
      );
    });

    // Best-effort log capture for debugging packaged installs.
    if (child.stdout) child.stdout.on("data", (b) => process.stdout.write(b));
    if (child.stderr) child.stderr.on("data", (b) => process.stderr.write(b));

    backendProc = child;
    resolve(child);
  });
}

function killBackend() {
  const proc = backendProc;
  backendProc = null;
  if (!proc || proc.exitCode !== null) return;
  try {
    if (process.platform === "win32") {
      // taskkill with /T kills the whole tree; /F forces it. This is the only
      // reliable way to bring down app.exe + any grandchildren it spawned
      // (e.g. OpenSSH helpers launched during polling).
      spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } else {
      proc.kill("SIGTERM");
    }
  } catch (err) {
    console.warn("[electron] killBackend failed:", err.message);
  }
}

// ----- wait for port --------------------------------------------------------

function waitForPort(host, port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      if (backendExitBeforeReady) {
        return reject(
          new Error(
            "Backend process exited before it could start serving the UI."
          )
        );
      }
      const socket = new net.Socket();
      let settled = false;
      const onFail = () => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (Date.now() >= deadline) {
          reject(
            new Error(
              `Backend did not start listening on ${host}:${port} within ${
                timeoutMs / 1000
              }s.`
            )
          );
        } else {
          setTimeout(tryOnce, 400);
        }
      };
      socket.setTimeout(1000);
      socket.once("connect", () => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve();
      });
      socket.once("error", onFail);
      socket.once("timeout", onFail);
      socket.connect(port, host);
    };
    tryOnce();
  });
}

// ----- window ---------------------------------------------------------------

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    icon: resolveIcon(),
    show: false,
    autoHideMenuBar: true,
    title: "Health Monitor",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Remove the default File/Edit/View/... menu for a clean desktop feel.
  Menu.setApplicationMenu(null);
  mainWindow.setMenuBarVisibility(false);

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
  });

  mainWindow.loadURL(GUI_URL);

  // Open regular hrefs in the user's default browser, not inside the
  // app shell.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(GUI_URL)) {
      shell.openExternal(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

// ----- fatal error dialog ---------------------------------------------------

function showFatalError(err) {
  const message =
    (err && err.message) ||
    (typeof err === "string" ? err : "Unknown backend failure.");
  try {
    dialog.showErrorBox("Health Monitor — startup failed", message);
  } catch {}
}

// ----- lifecycle ------------------------------------------------------------

app.whenReady().then(async () => {
  try {
    await spawnBackend();
    await waitForPort(GUI_HOST, GUI_PORT, BACKEND_START_TIMEOUT_MS);
    createWindow();
  } catch (err) {
    showFatalError(err);
    killBackend();
    app.exit(1);
  }
});

app.on("window-all-closed", () => {
  // Standard Windows/Linux behavior: quitting the last window quits the app.
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  killBackend();
});

// Safety net: if Electron dies abnormally, still try to clean up app.exe.
process.on("exit", killBackend);
process.on("SIGINT", () => {
  killBackend();
  process.exit(0);
});
process.on("SIGTERM", () => {
  killBackend();
  process.exit(0);
});
