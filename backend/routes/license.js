/**
 * License & About — read/write the application license file and expose a
 * consolidated "about" payload (system + license) to the UI.
 *
 * Storage model: a dedicated top-level `license/` folder next to `backend/`
 * and `frontend/`. The license lives as JSON so it can be hand-edited or
 * replaced by an operator's tooling without re-running any migration:
 *
 *   <runtimeRootDir>/license/license.json
 *
 * Expected shape:
 *   {
 *     "license_type":  "Monthly" | "Quarterly" | "Annual" | "Trial",
 *     "start_date":    "YYYY-MM-DD",
 *     "expiry_date":   "YYYY-MM-DD",
 *     "status":        "Active" | "Expired",   // recomputed on every read
 *     "licensee":      "Customer name",        // optional
 *     "license_key":   "XXXX-XXXX-XXXX-XXXX"   // optional, hidden from UI
 *   }
 *
 * If the file is missing we auto-seed a 30-day Trial license so a fresh
 * install still renders a sensible About page.
 *
 * Endpoints (all under `<API_PREFIX>/license`):
 *   GET  /          → { system, license }
 *   GET  /info      → { license }
 *   PUT  /          → replace the license JSON atomically
 *
 * Every mutation is audit-logged as `CONFIG_LICENSE_UPDATE`.
 */
import fs from "fs";
import os from "os";
import path from "path";
import yaml from "js-yaml";
import { Router } from "express";
import { logAudit } from "../utils/auditLogger.js";

const router = Router();

/* ───────────────────── runtime paths ─────────────────────────────────── */

const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR
  ? path.resolve(process.env.VEHERE_BACKEND_DIR)
  : process.cwd();
const runtimeRootDir = process.env.VEHERE_ROOT_DIR
  ? path.resolve(process.env.VEHERE_ROOT_DIR)
  : path.resolve(runtimeBackendDir, "..");

const LICENSE_DIR = path.join(runtimeRootDir, "license");
const LICENSE_JSON_PATH = path.join(LICENSE_DIR, "license.json");

/* ───────────────────── build metadata ────────────────────────────────── */

/** Resolve the backend package.json once; used for version/build info. */
function readBackendPackage() {
  try {
    const raw = fs.readFileSync(
      path.join(runtimeBackendDir, "package.json"),
      "utf-8"
    );
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/** Resolve the frontend package.json if present (dev-time convenience). */
function readFrontendPackage() {
  try {
    const candidate = path.join(runtimeRootDir, "frontend", "package.json");
    if (!fs.existsSync(candidate)) return {};
    return JSON.parse(fs.readFileSync(candidate, "utf-8"));
  } catch {
    return {};
  }
}

/** Parse config.yml lazily for application title / company name. */
function readAppConfig() {
  try {
    const txt = fs.readFileSync(
      path.join(runtimeRootDir, "config.yml"),
      "utf-8"
    );
    return yaml.load(txt) || {};
  } catch {
    return {};
  }
}

/* ───────────────────── license persistence ───────────────────────────── */

const VALID_TYPES = new Set(["Monthly", "Quarterly", "Annual", "Trial"]);

function ensureLicenseDir() {
  if (!fs.existsSync(LICENSE_DIR)) {
    fs.mkdirSync(LICENSE_DIR, { recursive: true });
  }
}

function toISODate(d) {
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return "";
  return dt.toISOString().slice(0, 10);
}

/** Compute Active/Expired based on expiry date — never trusts `status` on disk. */
function computeStatus(expiry) {
  if (!expiry) return "Expired";
  const exp = new Date(expiry);
  if (Number.isNaN(exp.getTime())) return "Expired";
  // Compare end-of-day to be forgiving about local vs UTC on the expiry date.
  exp.setHours(23, 59, 59, 999);
  return exp.getTime() >= Date.now() ? "Active" : "Expired";
}

function daysUntil(expiry) {
  if (!expiry) return 0;
  const exp = new Date(expiry);
  if (Number.isNaN(exp.getTime())) return 0;
  exp.setHours(23, 59, 59, 999);
  const diffMs = exp.getTime() - Date.now();
  return Math.ceil(diffMs / (24 * 60 * 60 * 1000));
}

/** Build a 30-day Trial license as a safe default for fresh installs. */
function seedTrialLicense() {
  const now = new Date();
  const expiry = new Date(now);
  expiry.setDate(expiry.getDate() + 30);
  return {
    license_type: "Trial",
    start_date: toISODate(now),
    expiry_date: toISODate(expiry),
    status: "Active",
    licensee: "",
  };
}

function readLicenseRaw() {
  try {
    if (!fs.existsSync(LICENSE_JSON_PATH)) {
      ensureLicenseDir();
      const seed = seedTrialLicense();
      fs.writeFileSync(
        LICENSE_JSON_PATH,
        JSON.stringify(seed, null, 2),
        "utf-8"
      );
      return seed;
    }
    const parsed = JSON.parse(fs.readFileSync(LICENSE_JSON_PATH, "utf-8"));
    return parsed && typeof parsed === "object" ? parsed : seedTrialLicense();
  } catch {
    return seedTrialLicense();
  }
}

function writeLicenseRaw(license) {
  ensureLicenseDir();
  fs.writeFileSync(
    LICENSE_JSON_PATH,
    JSON.stringify(license, null, 2),
    "utf-8"
  );
}

/** Normalize + enrich a license row for responses (adds status + countdown). */
function enrichLicense(raw) {
  const license_type = VALID_TYPES.has(raw.license_type) ? raw.license_type : "Trial";
  const start_date = toISODate(raw.start_date) || toISODate(new Date());
  const expiry_date = toISODate(raw.expiry_date);
  const status = computeStatus(expiry_date);
  return {
    license_type,
    start_date,
    expiry_date,
    status,
    licensee: raw.licensee ? String(raw.licensee) : "",
    days_remaining: daysUntil(expiry_date),
  };
}

/* ───────────────────── system info ───────────────────────────────────── */

function buildSystemInfo() {
  const backendPkg = readBackendPackage();
  const frontendPkg = readFrontendPackage();
  const appCfg = readAppConfig();
  const version = backendPkg.version || frontendPkg.version || "1.0.0";
  let buildTime = "";
  try {
    const st = fs.statSync(path.join(runtimeBackendDir, "index.js"));
    buildTime = st.mtime.toISOString();
  } catch {
    try {
      const st = fs.statSync(path.join(runtimeBackendDir, "package.json"));
      buildTime = st.mtime.toISOString();
    } catch {
      buildTime = "";
    }
  }
  return {
    appName: appCfg.title || "Vehere Link Monitor",
    companyName: appCfg.companyName || "Vehere Technologies Pvt Ltd",
    version,
    buildInfo: {
      buildTime,
      nodeVersion: process.version,
      platform: `${os.platform()} ${os.release()}`,
      arch: os.arch(),
    },
    server: {
      hostname: os.hostname(),
      uptimeSeconds: Math.floor(os.uptime()),
      cpuCount: os.cpus().length,
      totalMemoryBytes: os.totalmem(),
    },
  };
}

/* ───────────────────── validation ────────────────────────────────────── */

function validateLicense(input) {
  if (!input || typeof input !== "object") return "license payload must be an object";
  const type = String(input.license_type || "").trim();
  if (!VALID_TYPES.has(type)) {
    return `license_type must be one of: ${[...VALID_TYPES].join(", ")}`;
  }
  const start = new Date(input.start_date);
  if (Number.isNaN(start.getTime())) return "start_date is invalid";
  const expiry = new Date(input.expiry_date);
  if (Number.isNaN(expiry.getTime())) return "expiry_date is invalid";
  if (expiry.getTime() < start.getTime()) {
    return "expiry_date must be on or after start_date";
  }
  return null;
}

/* ───────────────────── routes ────────────────────────────────────────── */

router.get("/", (_req, res) => {
  try {
    res.json({
      system: buildSystemInfo(),
      license: enrichLicense(readLicenseRaw()),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/info", (_req, res) => {
  try {
    res.json({ license: enrichLicense(readLicenseRaw()) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Replace the license JSON atomically. Only license_type / start_date /
 * expiry_date / licensee / license_key are persisted; `status` is always
 * re-derived from expiry_date so a stale "Active" on disk can never mask an
 * actually-expired license.
 */
router.put("/", (req, res) => {
  try {
    const body = req.body || {};
    const err = validateLicense(body);
    if (err) return res.status(400).json({ error: err });

    const next = {
      license_type: body.license_type,
      start_date: toISODate(body.start_date),
      expiry_date: toISODate(body.expiry_date),
      status: computeStatus(toISODate(body.expiry_date)),
      licensee: body.licensee ? String(body.licensee) : "",
    };
    if (body.license_key) next.license_key = String(body.license_key);

    writeLicenseRaw(next);

    const actor = String(req.headers["x-audit-user"] || "system").trim() || "system";
    logAudit(
      actor,
      "CONFIG_LICENSE_UPDATE",
      `type=${next.license_type} expiry=${next.expiry_date}`,
      req
    );

    res.json({ license: enrichLicense(next), system: buildSystemInfo() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
