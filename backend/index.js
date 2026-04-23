import express from "express";
import cors from "cors";
import { NodeSSH } from "node-ssh";
import dotenv from "dotenv";
import { createServer } from "http";
import https from "https";
import { Server } from "socket.io";
import fs from "fs";
import path from "path";
import yaml from "js-yaml";
import { EventEmitter } from "events";
import PQueue from "p-queue";
import { randomUUID } from "crypto";
import { exec as _exec } from "child_process";
import { promisify } from "util";
import { configureAudit, logAudit, cleanupOldLogs, migrateLegacyAuditCsvIfNeeded } from "./utils/auditLogger.js";
import * as users from "./utils/users.js";
import { migrateUsersFromJsonIfNeeded } from "./utils/users.js";
import auditRoutes from "./routes/audit.js";
import userRoutes from "./routes/users.js";
import rolesRoutes from "./routes/roles.js";
import configRoutes from "./routes/config.js";
import eventsRoutes from "./routes/events.js";
import alarmsRoutes from "./routes/alarms.js";
import devicesRoutes from "./routes/devices.js";
import topologyRoutes, { getTopologySnapshot } from "./routes/topology.js";
import licenseRoutes from "./routes/license.js";
import { configureAlarms, cleanupOldAlarms } from "./utils/alarmPreferences.js";
import { startDevicesPolling, triggerDevicesPoll } from "./utils/devicesPolling.js";
import { startSwitchesPolling, triggerSwitchesPoll, getSwitchStatuses, reloadSwitches } from "./utils/switchesPolling.js";
import {
  startGenericDevicesPolling,
  triggerGenericDevicesPoll,
  getGenericDevicesSnapshot,
} from "./utils/genericDevices.js";
import { initFromConfig as initPollingConfig, getPollingConfig } from "./utils/pollingConfig.js";
import { initElasticsearch, runRetentionCleanup } from "./utils/esClient.js";
import { writeMetric } from "./utils/metricsLogger.js";
import { startMetricsFlushLoop, forceFlushForShutdown } from "./utils/metricsLogger.js";
import { emitIfChanged } from "./utils/eventLogger.js";
import {
  encryptIfNeeded,
  decryptPassword,
  isEncryptedToken,
  isEncryptedTokenWithCurrentPrefix,
} from "./utils/passwordEncryption.js";

EventEmitter.defaultMaxListeners = 100;

dotenv.config({ override: true });

// Runtime directories for packaged builds.
// When running from `release/backend/vehere.exe`, `process.cwd()` should be `release/backend`.
const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR
  ? path.resolve(process.env.VEHERE_BACKEND_DIR)
  : process.cwd();
const runtimeRootDir = process.env.VEHERE_ROOT_DIR
  ? path.resolve(process.env.VEHERE_ROOT_DIR)
  : path.resolve(runtimeBackendDir, "..");

// Load config.yml (project root)
let appConfig = { api: { port: 7777, prefix: "/api", protocol: "http" }, gui: { port: 6666 } };
try {
  const configPath = path.join(runtimeRootDir, "config.yml");
  const configRaw = fs.readFileSync(configPath, "utf-8");
  appConfig = yaml.load(configRaw) || appConfig;
} catch (err) {
  console.warn(" Could not load config.yml, using defaults:", err.message);
}
const API_HOST = appConfig.api?.host ?? "127.0.0.1";
const API_PORT = appConfig.api?.port ?? 7777;
const API_PREFIX = (appConfig.api?.prefix || "/api").replace(/\/$/, "") || "/api";
const API_PROTOCOL = appConfig.api?.protocol || "http";

// Audit logger: ES-backed; configures retention + legacy CSV dir for one-time migration.
configureAudit(appConfig);
// Alarms: per-user retention preferences; defaults pulled from config.yml `alarms:` section.
configureAlarms(appConfig);
// Server polling: concurrency + refresh interval (from config.yml)
initPollingConfig(appConfig);

// Connect to Elasticsearch before starting the HTTP server. All audit/user/event/metric
// storage runs against ES; the installer deploys ES alongside the backend as a Windows
// Service, so startup waits up to elasticsearch.startup_timeout_seconds for it.
await initElasticsearch(appConfig).catch((err) => {
  console.error("\n Elasticsearch initialization failed. Backend cannot start.\n", err?.message || err);
  process.exit(1);
});
await migrateUsersFromJsonIfNeeded();
await migrateLegacyAuditCsvIfNeeded();
startMetricsFlushLoop();
setInterval(cleanupOldLogs, 60 * 60 * 1000);
setInterval(() => runRetentionCleanup().catch(() => {}), 60 * 60 * 1000);
setInterval(() => cleanupOldAlarms().catch(() => {}), 60 * 60 * 1000);
cleanupOldLogs().catch(() => {});
runRetentionCleanup().catch(() => {});
cleanupOldAlarms().catch(() => {});

const app = express();
app.use(cors());
// 2 MB body cap covers profile pictures (~1.5 MB after base64) and keeps
// arbitrarily large uploads out of Elasticsearch.
app.use(express.json({ limit: "2mb" }));
const server = createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

process.on("unhandledRejection", (reason) => {
  console.error(" Unhandled Rejection:", reason);
  logError(`Unhandled Rejection: ${reason}`);
});
process.on("uncaughtException", (err) => {
  console.error(" Uncaught Exception:", err);
  logError(`Uncaught Exception: ${err.stack || err.message}`);
});

const sshUsername = process.env.SSH_USERNAME;
const sshPassword = process.env.SSH_PASSWORD;

const logstashUsername = process.env.LOGSTASH_USERNAME;
const logstashPassword = process.env.LOGSTASH_PASSWORD;
const GRID_STYLE_PATH = path.join(runtimeBackendDir, "data", "grid-style.json");
const DEFAULT_PROBE_LOG_PATH = '/var/log/probe/"date +%a"_*.log';
const DEFAULT_PROBE_LB_LOG_PATH = "/var/log/lb/stats_*.log";

const sshInstances = [];
const probes = [];
const probeData = [];

const logstashInstances = [];
const logstashProbes = [];
const logstashData = [];

const servicesStatusData = [];
const servicesSSHInstances = {};
let servicesServers = [];

const IMPORTANT_SERVICES_PATH = path.join(runtimeBackendDir, "data", "important-services.json");

function getProbeLogPathPattern(isLb) {
  try {
    if (!fs.existsSync(GRID_STYLE_PATH)) {
      return isLb ? DEFAULT_PROBE_LB_LOG_PATH : DEFAULT_PROBE_LOG_PATH;
    }
    const raw = fs.readFileSync(GRID_STYLE_PATH, "utf-8");
    const parsed = JSON.parse(raw) || {};
    const probePath = parsed.probeLogPath != null ? String(parsed.probeLogPath) : DEFAULT_PROBE_LOG_PATH;
    const lbPath = parsed.probeLbLogPath != null ? String(parsed.probeLbLogPath) : DEFAULT_PROBE_LB_LOG_PATH;
    return isLb ? lbPath : probePath;
  } catch {
    return isLb ? DEFAULT_PROBE_LB_LOG_PATH : DEFAULT_PROBE_LOG_PATH;
  }
}

function materializeDayToken(pathPattern) {
  if (!pathPattern) return "";
  return String(pathPattern)
    .replace(/date\s*\+%a/gi, "$(date +%a)")
    .replace(/data\s*\+%a/gi, "$(date +%a)");
}

function normalizeImportantServicesList(list) {
  let changed = false;
  const valid = [];

  if (!Array.isArray(list)) return { valid, changed };

  for (const s of list) {
    if (!s || typeof s.ip !== "string" || !s.ip.trim() || !Array.isArray(s.services)) continue;
    const username = s.username != null ? String(s.username) : "";
    const rawPassword = s.password != null ? String(s.password) : "";
    const password = encryptIfNeeded(rawPassword);
    if (s.username !== username || s.password !== password) changed = true;
    valid.push({
      ip: String(s.ip).trim(),
      label: s.label != null ? String(s.label) : "",
      role: s.role != null ? String(s.role) : "",
      services: s.services,
      username,
      password,
    });
  }

  return { valid, changed };
}

function loadImportantServices() {
  try {
    if (fs.existsSync(IMPORTANT_SERVICES_PATH)) {
      const raw = fs.readFileSync(IMPORTANT_SERVICES_PATH, "utf-8");
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        const { valid, changed } = normalizeImportantServicesList(list);
        servicesServers = valid;
        if (changed) {
          fs.writeFileSync(IMPORTANT_SERVICES_PATH, JSON.stringify(valid, null, 2), "utf-8");
        }
        for (const s of servicesServers) {
          if (!servicesStatusData.some((d) => d.ip === s.ip)) {
            servicesStatusData.push({ ip: s.ip, hostname: "-", services: {} });
          }
        }
        console.log(" Important services loaded:", servicesServers.length);
      }
    }
  } catch (err) {
    console.warn(" Could not load important-services.json:", err.message);
    servicesServers = [];
  }
}

/** Reload Important Services from important-services.json (e.g. after config save). Grid and status stay in sync with the file. */
function reloadImportantServices() {
  servicesServers.length = 0;
  servicesStatusData.length = 0;
  try {
    if (fs.existsSync(IMPORTANT_SERVICES_PATH)) {
      const raw = fs.readFileSync(IMPORTANT_SERVICES_PATH, "utf-8");
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        const { valid, changed } = normalizeImportantServicesList(list);
        if (changed) {
          fs.writeFileSync(IMPORTANT_SERVICES_PATH, JSON.stringify(valid, null, 2), "utf-8");
        }
        for (const s of valid) {
          servicesServers.push(s);
          servicesStatusData.push({ ip: s.ip, hostname: "-", services: {} });
        }
        console.log(" Important services reloaded:", servicesServers.length);
      }
    }
    for (const ip of Object.keys(servicesSSHInstances)) {
      if (!servicesServers.some((s) => s.ip === ip)) {
        try {
          const ssh = servicesSSHInstances[ip];
          if (ssh && typeof ssh.disconnect === "function") ssh.disconnect();
        } catch (_) {}
        delete servicesSSHInstances[ip];
      }
    }
  } catch (err) {
    console.warn(" reloadImportantServices:", err.message);
  }
  io.emit("servicesStatus", [...servicesStatusData]);
}

loadImportantServices();

/** Per–connection-type cooldowns: same IP can be a probe, Message Transport, and Important Services with different credentials. */
const failedProbeSSHHosts = new Map();
const failedMtSSHHosts = new Map();
const failedServicesSSHHosts = new Map();
const SSH_FAIL_COOLDOWN_MS = 10 * 60 * 1000;

function shouldSkipProbeHost(host) {
  const lastFail = failedProbeSSHHosts.get(host);
  return lastFail && Date.now() - lastFail < SSH_FAIL_COOLDOWN_MS;
}
function shouldSkipMtHost(host) {
  const lastFail = failedMtSSHHosts.get(host);
  return lastFail && Date.now() - lastFail < SSH_FAIL_COOLDOWN_MS;
}
function shouldSkipServicesHost(ip) {
  const lastFail = failedServicesSSHHosts.get(ip);
  return lastFail && Date.now() - lastFail < SSH_FAIL_COOLDOWN_MS;
}

const { concurrency: queueConcurrency } = getPollingConfig();
const globalQueue = new PQueue({
  concurrency: queueConcurrency,
  interval: 500,
  intervalCap: queueConcurrency,
});

/** Serialize SSH connection attempts per host to avoid ECONNRESET from too many simultaneous connections to the same server. */
const hostConnectLocks = new Map();
async function withHostConnectLock(host, fn) {
  const prev = hostConnectLocks.get(host) || Promise.resolve();
  const run = prev
    .then(() => fn())
    .catch((err) => {
      throw err;
    });
  hostConnectLocks.set(host, run);
  return run;
}

/** Normalize exec/stderr errors for UI: short status + full path/details in tooltip. */
function normalizeExecError(errMessage) {
  const msg = String(errMessage || "");
  const pathMatch = msg.match(/'([^']+)'/);
  const pathOrFile = pathMatch ? pathMatch[1] : msg;
  if (/Permission denied/i.test(msg)) {
    return { short: "Permission denied", tooltip: pathOrFile };
  }
  if (/No such file or directory/i.test(msg)) {
    return { short: "No such file or directory", tooltip: pathOrFile || msg };
  }
  return { short: "Error", tooltip: msg || "Unknown error" };
}

const execAsync = promisify(_exec);

/**
 * Cross-platform ICMP ping reachability check.
 * Resolves true if the host answers a single ping within the timeout.
 * Does not throw — an unreachable host, a missing `ping` binary, or any exec
 * error all resolve to false.
 */
async function isHostReachable(host, timeoutMs = 2000) {
  if (!host) return false;
  const isWindows = process.platform === "win32";
  // -n 1 / -c 1 → one echo request.
  // -w ms (Windows) / -W s (Linux/macOS) → per-reply timeout.
  const cmd = isWindows
    ? `ping -n 1 -w ${timeoutMs} ${host}`
    : `ping -c 1 -W ${Math.max(1, Math.ceil(timeoutMs / 1000))} ${host}`;
  try {
    await execAsync(cmd, { timeout: timeoutMs + 1000, windowsHide: true });
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Parse stdout of /opt/filecount.sh into keys expected by the UI:
 * - recon -> count of /var/log/vehere/dpi/dpi
 * - ipdrX -> count of /var/log/vehere/dpi/ipdrX (X=0..9)
 *
 * We accept both formats:
 * - "File count at ipdr0: 123"
 * - "File count at /var/log/.../ipdr0: 123"
 * - and map "dpi" or "recon" -> "recon"
 */
function parseFileCountsOutput(output) {
  const fileCounts = {};
  const text = String(output ?? "");
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);

  // Example: File count at /var/log/vehere/dpi/ipdr3: 12
  const re = /File count at (.+?):\s*(\d+)/i;

  for (const line of lines) {
    const match = line.match(re);
    if (!match) continue;
    const keyPart = String(match[1] || "").trim();
    const count = parseInt(match[2], 10);
    if (!Number.isFinite(count)) continue;

    // Extract "ipdr3" from ".../ipdr3" or use raw keyPart if it's already a name.
    const basename = keyPart
      .split("/")
      .filter(Boolean)
      .pop()
      ?.replace(/\/+$/g, "")
      ?.trim();

    const key = (basename || keyPart).toLowerCase();

    if (key === "dpi" || key === "recon") {
      fileCounts.recon = count;
    } else {
      const m = key.match(/ipdr\s*([0-9]+)/i);
      if (m) fileCounts[`ipdr${m[1]}`] = count;
      else fileCounts[key] = count;
    }
  }

  return fileCounts;
}

const BANDWIDTH_THRESHOLD_KBPS = 1000;
const BANDWIDTH_TIMESTAMP_FILE = "./components/bandwidthTimestamps.json";
let bandwidthTimestamps = {};

try {
  const raw = fs.readFileSync(BANDWIDTH_TIMESTAMP_FILE, "utf-8");
  bandwidthTimestamps = JSON.parse(raw);
  console.log(" Loaded bandwidth timestamps");
} catch (err) {
  console.warn(
    " No previous bandwidth timestamp file found or invalid:",
    err.message
  );
  bandwidthTimestamps = {};
}

function saveBandwidthTimestamps() {
  fs.writeFileSync(
    BANDWIDTH_TIMESTAMP_FILE,
    JSON.stringify(bandwidthTimestamps, null, 2)
  );
}

const TIMESTAMP_FILE = "./components/downTimestamps.json";
let downTimestamps = {};

try {
  const raw = fs.readFileSync(TIMESTAMP_FILE, "utf-8");
  downTimestamps = JSON.parse(raw);
  console.log(" Loaded down timestamps");
} catch (err) {
  console.warn(" No previous timestamp file found or invalid:", err.message);
  downTimestamps = {};
}

function saveTimestampsToFile() {
  fs.writeFileSync(TIMESTAMP_FILE, JSON.stringify(downTimestamps, null, 2));
}

function logError(msg) {
  const formatted = `[${new Date().toISOString()}] ${msg}\n`;
  fs.appendFileSync("errorlogs.txt", formatted);
}

const PROBES_JSON_PATH = path.join(runtimeBackendDir, "data", "probes.json");
const DATA_DIR = path.join(runtimeBackendDir, "data");
const PROBE_METRICS_SCRIPTS_JSON_PATH = path.join(DATA_DIR, "probe-metrics-scripts.json");
const MT_METRICS_SCRIPTS_JSON_PATH = path.join(DATA_DIR, "mt-metrics-scripts.json");

let probeMetricsScripts = [];
let mtMetricsScripts = [];
let enabledProbeMetricsScript = null; // {id,name,scriptText,enabled}
let enabledMtMetricsScript = null; // {id,name,scriptText,enabled}

// Embedded defaults so production can run even if these files are missing.
// If the files do not exist, we create them from these defaults at startup.
const DEFAULT_PROBE_METRICS_SCRIPTS = [
  {
    id: "b96fea4e-9423-4f4b-836c-8d7e90fc1c87",
    name: "File-Count",
    enabled: true,
    scriptText: `#!/bin/bash
echo "COLS=ipdr0,ipdr1,ipdr2,ipdr3,ipdr4,ipdr5,ipdr6,ipdr7,ipdr8,ipdr9,dpi"
# Define the paths (Bash will automatically expand the [0-9] glob)
TARGETS=(/var/log/vehere/dpi/ipdr[0-9] /var/log/vehere/dpi/dpi)

# Print Header (Optional)
# echo "Label,Value"

for dir in "\${TARGETS[@]}"; do
    # Check if the directory actually exists to avoid errors
    if [ -d "$dir" ]; then
        # Extract the folder name (the "Label")
        label=$(basename "$dir")

        # Count files only (excluding directories) inside the folder
        # We use 'wc -l' to count the lines returned by 'find'
        value=$(find "$dir" -maxdepth 1 -type f | wc -l)

        echo "$label,$value"
    fi
done`,
    updatedAt: "2026-03-23T06:41:29.005Z",
  },
];

const DEFAULT_MT_METRICS_SCRIPTS = [
  {
    id: "5e1b0aca-97ae-4f68-8f37-12409ebdd0db",
    name: "default",
    enabled: true,
    scriptText: `#!/bin/bash

# Print the specific header as requested
echo "COLS=ipdr0,ipdr1,ipdr2,ipdr3,ipdr4,ipdr5,ipdr6,ipdr7,ipdr8,ipdr9,dpi,Service"

# Define the paths (Bash will automatically expand the [0-9] glob)
TARGETS=(/var/log/vehere/dpi/ipdr[0-9] /var/log/vehere/dpi/dpi)

# Check Logstash service status once (Up/Down)
if systemctl is-active --quiet logstash; then
    status="Up"
else
    status="Down"
fi
echo "Service,$status"
for dir in "\${TARGETS[@]}"; do
    # Check if the directory exists
    if [ -d "$dir" ]; then
        # Extract the folder name (e.g., ipdr0)
        label=$(basename "$dir")

        # Count files only inside the folder
        value=$(find "$dir" -maxdepth 1 -type f | wc -l)

        # Print output in Label,Value format
        echo "$label,$value"
    fi
done`,
    updatedAt: "2026-03-23T07:18:27.420Z",
  },
];

function ensureDefaultMetricsScriptsFiles() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

    if (!fs.existsSync(PROBE_METRICS_SCRIPTS_JSON_PATH)) {
      fs.writeFileSync(
        PROBE_METRICS_SCRIPTS_JSON_PATH,
        JSON.stringify(DEFAULT_PROBE_METRICS_SCRIPTS, null, 2),
        "utf-8"
      );
    }

    if (!fs.existsSync(MT_METRICS_SCRIPTS_JSON_PATH)) {
      fs.writeFileSync(
        MT_METRICS_SCRIPTS_JSON_PATH,
        JSON.stringify(DEFAULT_MT_METRICS_SCRIPTS, null, 2),
        "utf-8"
      );
    }
  } catch (err) {
    console.warn(" ensureDefaultMetricsScriptsFiles:", err.message);
  }
}

function normalizeMetricsScriptsList(input) {
  const arr = Array.isArray(input) ? input : Array.isArray(input?.scripts) ? input.scripts : [];
  const scripts = arr
    .filter((s) => s && typeof s === "object")
    .map((s) => ({
      id: s.id != null ? String(s.id) : randomUUID(),
      name: s.name != null ? String(s.name) : "",
      enabled: Boolean(s.enabled),
      scriptText:
        s.scriptText != null ? String(s.scriptText) : s.script != null ? String(s.script) : "",
      updatedAt: s.updatedAt != null ? String(s.updatedAt) : new Date().toISOString(),
    }));

  // Enforce at most one enabled (keep first enabled).
  let enabledFound = false;
  const normalized = scripts.map((s) => {
    if (!s.enabled) return s;
    if (!enabledFound) {
      enabledFound = true;
      return { ...s, enabled: true };
    }
    return { ...s, enabled: false };
  });

  return normalized;
}

function readMetricsScriptsFromFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw);
    return normalizeMetricsScriptsList(parsed);
  } catch {
    return [];
  }
}

function loadMetricsScriptsFromDisk() {
  probeMetricsScripts = readMetricsScriptsFromFile(PROBE_METRICS_SCRIPTS_JSON_PATH);
  mtMetricsScripts = readMetricsScriptsFromFile(MT_METRICS_SCRIPTS_JSON_PATH);

  enabledProbeMetricsScript = probeMetricsScripts.find((s) => s.enabled) || null;
  enabledMtMetricsScript = mtMetricsScripts.find((s) => s.enabled) || null;
}

// initial load at startup
ensureDefaultMetricsScriptsFiles();
loadMetricsScriptsFromDisk();
function migrateProbesFromConfig() {
  if (fs.existsSync(PROBES_JSON_PATH)) return;
  const list = Array.isArray(appConfig.probes) ? appConfig.probes : [];
  if (list.length === 0) return;
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const encrypted = list.map((p) => ({
      ...p,
      password: encryptIfNeeded(p?.password),
    }));
    fs.writeFileSync(PROBES_JSON_PATH, JSON.stringify(encrypted, null, 2), "utf-8");
    console.log(" Migrated probes from config.yml to probes.json");
  } catch (err) {
    console.warn(" Could not migrate probes to JSON:", err.message);
  }
}
function loadProbesFromJson() {
  migrateProbesFromConfig();
  try {
    if (fs.existsSync(PROBES_JSON_PATH)) {
      const raw = fs.readFileSync(PROBES_JSON_PATH, "utf-8");
      const list = JSON.parse(raw);
      if (Array.isArray(list) && list.length > 0) {
        let changed = false;
        const normalized = [];
        for (const p of list) {
          const host = typeof p.host === "string" ? p.host.trim() : "";
          if (!host) continue;
          const username = p.username != null ? String(p.username) : sshUsername || "";
          const passwordRaw = p.password != null ? String(p.password) : sshPassword || "";
          const passwordEnc = encryptIfNeeded(passwordRaw);
          if (passwordRaw && !isEncryptedTokenWithCurrentPrefix(passwordRaw) && passwordEnc) changed = true;
          normalized.push({ ...p, host, username, password: passwordEnc });
        }

        if (changed) {
          try {
            fs.writeFileSync(PROBES_JSON_PATH, JSON.stringify(normalized, null, 2), "utf-8");
          } catch (err) {
            console.warn(" Could not rewrite encrypted probes.json:", err.message);
          }
        }

        for (const p of normalized) {
          const host = typeof p.host === "string" ? p.host.trim() : "";
          const username = p.username != null ? String(p.username) : sshUsername || "";
          const passwordEnc = p.password != null ? String(p.password) : sshPassword || "";
          const passwordPlain = decryptPassword(passwordEnc);
          if (!username || !passwordPlain) continue;
          probes.push({ host, username, password: passwordPlain, system: p.system || "default" });
          probeData.push({
            ip: host,
            hostname: "Unknown",
            status: "Inactive",
            total: "0.00 Kbps",
            gbps_recv: "0 pps",
            recv_drop: "0 pps",
            sent: "0 pps",
            ports: ["-", "-", "-", "-"],
            services: { probe: "Inactive", recon: "Inactive" },
            fileCounts: {},
            isLb: Boolean(p.isLb),
            system: p.system || "default",
          });
        }
        return true;
      }
    }
  } catch (err) {
    console.warn(" Could not load probes.json:", err.message);
  }
  return false;
}
if (!loadProbesFromJson()) {
  for (let i = 1; i <= 50; i++) {
    const host = process.env[`SSH_HOST${i}`];
    if (host && sshUsername && sshPassword) {
      probes.push({ host, username: sshUsername, password: sshPassword, system: "default" });
      probeData.push({
        ip: host,
        hostname: "Unknown",
        status: "Inactive",
        total: "0.00 Kbps",
        gbps_recv: "0 pps",
        recv_drop: "0 pps",
        sent: "0 pps",
        ports: ["-", "-", "-", "-"],
        services: { probe: "Inactive", recon: "Inactive" },
        fileCounts: {},
        isLb: false,
        system: "default",
      });
    }
  }
}

console.log("Total probes loaded:", probes.length);
probes.forEach((p, i) => console.log(` Probe ${i + 1}: ${p.host}`));

/** Reload probes from probes.json (e.g. after config save). No restart needed. */
function reloadProbes() {
  for (let i = 0; i < sshInstances.length; i++) {
    const inst = sshInstances[i];
    if (inst && typeof inst.disconnect === "function") {
      try {
        inst.disconnect();
      } catch (_) {}
    }
  }
  sshInstances.length = 0;
  probes.length = 0;
  probeData.length = 0;
  try {
    if (fs.existsSync(PROBES_JSON_PATH)) {
      const raw = fs.readFileSync(PROBES_JSON_PATH, "utf-8");
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        let changed = false;
        const outList = [];

        // First pass: ensure probes.json stores only encrypted tokens.
        for (const p of list) {
          if (!p || typeof p !== "object") continue;
          const host = typeof p.host === "string" ? p.host.trim() : "";
          if (!host) continue;

          const username = p.username != null ? String(p.username) : sshUsername || "";
          const passwordRaw = p.password != null ? String(p.password) : sshPassword || "";
          const passwordEnc = encryptIfNeeded(passwordRaw);

          if (passwordRaw && !isEncryptedTokenWithCurrentPrefix(passwordRaw) && passwordEnc) changed = true;

          outList.push({
            ...p,
            host,
            username: p.username != null ? String(p.username) : username,
            password: passwordEnc,
          });
        }

        if (changed) {
          try {
            fs.writeFileSync(PROBES_JSON_PATH, JSON.stringify(outList, null, 2), "utf-8");
          } catch (err) {
            console.warn(" reloadProbes: could not rewrite encrypted probes.json:", err.message);
          }
        }

        // Second pass: populate in-memory arrays with decrypted passwords for SSH.
        for (const p of outList) {
          const host = typeof p.host === "string" ? p.host.trim() : "";
          const username = p.username != null ? String(p.username) : sshUsername || "";
          const passwordEnc = p.password != null ? String(p.password) : sshPassword || "";
          const passwordPlain = decryptPassword(passwordEnc);

          if (!username || !passwordPlain) continue;

          probes.push({ host, username, password: passwordPlain, system: p.system || "default" });
          probeData.push({
            ip: host,
            hostname: "Unknown",
            status: "Inactive",
            total: "0.00 Kbps",
            gbps_recv: "0 pps",
            recv_drop: "0 pps",
            sent: "0 pps",
            ports: ["-", "-", "-", "-"],
            services: { probe: "Inactive", recon: "Inactive" },
            fileCounts: {},
            isLb: Boolean(p.isLb),
            system: p.system || "default",
          });
        }

        console.log(" Probes reloaded:", probes.length);
      }
    }
  } catch (err) {
    console.warn(" reloadProbes: could not read probes.json:", err.message);
  }
  io.emit("probeData", [...probeData, ...logstashData]);
  probes.forEach((_, index) => {
    // Ping first so reloaded probes get correct Status before any SSH work.
    globalQueue.add(() => updateProbeReachability(index));
    globalQueue.add(() => connectSSH(index));
  });
}

// Message Transport: load only from message-transport.json (no env fallback)
const MESSAGE_TRANSPORT_JSON_PATH = path.join(runtimeBackendDir, "data", "message-transport.json");
function migrateMessageTransportFromConfig() {
  if (fs.existsSync(MESSAGE_TRANSPORT_JSON_PATH)) return;
  const logstash = appConfig.logstash || {};
  const hosts = Array.isArray(logstash.hosts) ? logstash.hosts.filter((h) => typeof h === "string" && h.trim()) : [];
  if (hosts.length === 0) return;
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const defaultUser = logstash.username != null ? String(logstash.username) : "";
    const defaultPass = logstash.password != null ? String(logstash.password) : "";
    const data = {
      hosts: hosts.map((host) => ({
        host,
        username: defaultUser,
        password: encryptIfNeeded(defaultPass),
      })),
    };
    fs.writeFileSync(MESSAGE_TRANSPORT_JSON_PATH, JSON.stringify(data, null, 2), "utf-8");
    console.log(" Migrated message transport from config.yml to message-transport.json");
  } catch (err) {
    console.warn(" Could not migrate message transport to JSON:", err.message);
  }
}
function loadMessageTransportFromJson() {
  migrateMessageTransportFromConfig();
  try {
    if (fs.existsSync(MESSAGE_TRANSPORT_JSON_PATH)) {
      const raw = fs.readFileSync(MESSAGE_TRANSPORT_JSON_PATH, "utf-8");
      const data = JSON.parse(raw);
      const hosts = Array.isArray(data?.hosts) ? data.hosts : [];

      // Ensure message-transport.json stores only encrypted password tokens.
      let mtChanged = false;
      const nextHosts = hosts.map((hostEntry) => {
        if (!hostEntry || typeof hostEntry !== "object") return hostEntry;
        const rawPass = hostEntry.password != null ? String(hostEntry.password) : "";
        const encPass = encryptIfNeeded(rawPass);
        if (rawPass && !isEncryptedTokenWithCurrentPrefix(rawPass) && encPass) mtChanged = true;
        return { ...hostEntry, password: encPass };
      });

      if (mtChanged) {
        try {
          fs.writeFileSync(
            MESSAGE_TRANSPORT_JSON_PATH,
            JSON.stringify({ hosts: nextHosts }, null, 2),
            "utf-8"
          );
        } catch (err) {
          console.warn(" Could not rewrite encrypted message-transport.json:", err.message);
        }
      }

      for (const hostEntry of nextHosts) {
        let h = "";
        let mtUser = logstashUsername || "";
        let mtPass = logstashPassword || "";

        if (typeof hostEntry === "string") {
          h = hostEntry.trim();
        } else if (hostEntry && typeof hostEntry === "object") {
          h = String(hostEntry.host ?? hostEntry.ip ?? hostEntry.address ?? "").trim();
          if (hostEntry.username != null) mtUser = String(hostEntry.username);
          if (hostEntry.password != null) mtPass = String(hostEntry.password);
        }

        if (!h) continue;

        // Override MT creds with per-host probe creds when the same host exists in probes.json.
        const probeMatch = probes.find((p) => String(p.host) === String(h));
        const finalUser = probeMatch?.username != null ? String(probeMatch.username) : mtUser;
        const finalPass = probeMatch?.password != null ? String(probeMatch.password) : mtPass;
        const finalPassPlain = decryptPassword(finalPass);

        const systemId = (hostEntry && typeof hostEntry === "object") ? (hostEntry.system || "default") : "default";
        logstashProbes.push({ host: h, username: finalUser, password: finalPassPlain, system: systemId });
        logstashData.push({
          ip: h,
          hostname: "Message Transport",
          status: "Inactive",
          fileCounts: {},
          isLogstash: true,
          system: systemId,
        });
      }
      return;
    }
  } catch (err) {
    console.warn(" Could not load message-transport.json:", err.message);
  }
  // No env fallback: Message Transport list comes only from message-transport.json (Configuration → Message Transport).
}
loadMessageTransportFromJson();

console.log(" Total Message Transport loaded:", logstashProbes.length);
logstashProbes.forEach((p, i) => console.log(` Message Transport ${i + 1}: ${p.host}`));

const monitorFixedServices = async (server) => {
  const { ip, services } = server;

  // ✅ Skip recently failed host (Important Services SSH only — do not block probes/MT on same IP)
  if (shouldSkipServicesHost(ip)) {
    console.warn(`⏭️ Skipping Important Services SSH for ${ip} due to previous failure.`);
    return;
  }

  const ssh = new NodeSSH();
  servicesSSHInstances[ip] = ssh;

  try {
    await withHostConnectLock(ip, async () => {
      console.log(`🔵 Connecting to fixed service server ${ip}...`);
      const user = server.username != null && String(server.username).trim() ? String(server.username).trim() : sshUsername;
      const passEnc = server.password != null && String(server.password) ? String(server.password) : sshPassword;
      const pass = decryptPassword(passEnc);
      await ssh.connect({
        host: ip,
        username: user,
        password: pass,
        keepaliveInterval: 10000,
        readyTimeout: 5000,
      });
    });

    console.log(`✅ Connected to fixed service server ${ip}`);

    const hostnameResult = await ssh.execCommand("hostname");
    const resolvedHostname = hostnameResult.stdout?.trim() || "-";

    const getSystemctlCommand = (s) => {
      if (s === "ml") return "systemctl is-active mldnnalert";
      if (s === "bp") return "systemctl is-active behaviourprofiling";
      if (s === "lid") return "systemctl is-active speechtotext.service";
      if (s === "sid") return "systemctl is-active sid.service";
      return `systemctl is-active ${s}`;
    };

    const result = await ssh.execCommand(
      services.map(getSystemctlCommand).join(" && echo SPLIT && ")
    );

    const statuses = result.stdout
      .split("SPLIT")
      .flatMap((chunk) => chunk.trim().split("\n"));

    const statusMap = {};
    services.forEach((name, idx) => {
      statusMap[name] = statuses[idx] === "active" ? "active" : "inactive";
    });

    const anyServiceDown = Object.values(statusMap).some(
      (status) => status.toLowerCase() !== "active"
    );

    if (anyServiceDown) {
      if (!downTimestamps[ip]) {
        downTimestamps[ip] = new Date().toISOString();
        saveTimestampsToFile();
      }
    } else {
      if (downTimestamps[ip]) {
        delete downTimestamps[ip];
        saveTimestampsToFile();
      }
    }

    const index = servicesStatusData.findIndex((d) => d.ip === ip);
    if (index !== -1) {
      servicesStatusData[index].services = statusMap;
      servicesStatusData[index].hostname = resolvedHostname;
    } else {
      servicesStatusData.push({
        ip,
        hostname: resolvedHostname,
        services: statusMap,
        downSince: downTimestamps[ip] || null,
      });
    }

    io.emit("servicesStatus", [...servicesStatusData]);
  } catch (err) {
    failedServicesSSHHosts.set(ip, Date.now());

    const msg = `❌ SSH failed for ${ip}: ${err.message}`;
    console.error(msg);
    logError(msg);

    const fallback = Object.fromEntries(services.map((s) => [s, "inactive"]));
    const index = servicesStatusData.findIndex((d) => d.ip === ip);
    if (index !== -1) {
      servicesStatusData[index].services = fallback;
    } else {
      servicesStatusData.push({ ip, hostname: "-", services: fallback });
    }

    io.emit("servicesStatus", servicesStatusData);
  }
};

const connectSSH = async (index) => {
  const ssh = new NodeSSH();
  sshInstances[index] = ssh;
  const host = probes[index].host;

  if (shouldSkipProbeHost(host)) {
    console.warn(`⏭️ Skipping probe SSH for ${host} due to previous failure.`);
    setRowMetricsScriptException(
      probeData[index],
      `Probe SSH skipped for cooldown window on ${host}`
    );
    io.emit("probeData", [...probeData, ...logstashData]);
    return;
  }

  try {
    await withHostConnectLock(host, async () => {
      console.log(`🔹 Connecting to SSH server ${host}...`);
      await ssh.connect({
        ...probes[index],
        keepaliveInterval: 10000,
        readyTimeout: 10000,
      });
    });

    console.log(` SSH Connected to ${host}`);

    const hostname = await executeSSHCommand(index, "hostname");
    probeData[index].hostname = hostname || "Unknown";

    monitorLogs(index);
    fetchFileCounts(index);
    updateProbeReachability(index);
    updateServiceStatus(index);

    ssh.connection.on("close", () => {
      console.warn(`🔌 SSH disconnected from ${host}`);
    });
    ssh.connection.on("error", () => {
      console.error(` SSH error on ${host}`);
    });
  } catch (err) {
    failedProbeSSHHosts.set(host, Date.now());

    const msg = ` SSH Connection Failed for ${host}: ${err.message}`;
    console.error(msg);
    logError(msg);
    setRowMetricsScriptException(probeData[index], msg);
    io.emit("probeData", [...probeData, ...logstashData]);
  }
};

const executeSSHCommand = async (index, command) => {
  try {
    if (!sshInstances[index]?.isConnected()) return null;
    const result = await sshInstances[index].execCommand(command);
    if (result.stderr) {
      logError(` SSH stderr on ${probes[index].host}: ${result.stderr}`);
      return null;
    }
    return result.stdout.trim();
  } catch (err) {
    logError(` SSH Command Error on ${probes[index].host}: ${err.message}`);
    return null;
  }
};

// The Status column is owned by updateProbeReachability (ping-based), so
// this function only updates fileCounts. Errors are logged but never leak
// into row.status or row.statusTooltip.
const fetchFileCounts = async (index) => {
  const host = probes[index].host;
  try {
    const fileExists = await executeSSHCommand(
      index,
      "[ -f /opt/filecount.sh ] && echo FOUND || echo NOT_FOUND"
    );
    if (fileExists !== "FOUND") {
      logError(` /opt/filecount.sh not found on ${host}`);
      return;
    }

    await new Promise((resolve) => {
      const execPromise = sshInstances[index].exec("/opt/filecount.sh", [], {
        onStdout(chunk) {
          const fileCounts = parseFileCountsOutput(chunk);
          probeData[index].fileCounts = fileCounts;
          io.emit("probeData", [...probeData, ...logstashData]);
        },
        onClose: resolve,
        onError: resolve,
        onStderr(chunk) {
          const text = chunk.toString();
          logError(` File Count Error on ${host}: ${text}`);
          resolve();
        },
      });
      if (execPromise && typeof execPromise.catch === "function") {
        execPromise.catch((err) => {
          logError(` fetchFileCounts crashed on ${host}: ${err.message}`);
        }).finally(() => resolve());
      }
    });
  } catch (err) {
    logError(` fetchFileCounts crashed on ${host}: ${err.message}`);
  }
};

// Like fetchFileCounts: row.status is owned by the ping-based reachability
// check, so log-tail SSH issues are logged but never surface in the UI as
// stale status text.
const monitorLogs = async (index) => {
  const host = probes[index].host;
  const isLb = Boolean(probes[index]?.isLb);
  const rawPattern = getProbeLogPathPattern(isLb);
  const logPattern = materializeDayToken(rawPattern);
  try {
    await executeSSHCommand(index, `pkill -f "tail -f ${logPattern}"`);
    const latestLog = await executeSSHCommand(
      index,
      `ls -t ${logPattern} 2>/dev/null | head -n 1`
    );
    if (!latestLog) return;

    const tailCmd = `tail -f ${latestLog}`;
    const execPromise = sshInstances[index].exec(tailCmd, [], {
      onStdout(chunk) {
        chunk
          .toString()
          .split("\n")
          .forEach((line) => parseLogLine(index, line));
      },
      onStderr(chunk) {
        logError(` Log Error on ${host}: ${chunk.toString()}`);
      },
    });
    if (execPromise && typeof execPromise.catch === "function") {
      execPromise.catch((err) => {
        logError(` Log Monitor Error (${host}): ${err.message}`);
      });
    }
  } catch (err) {
    logError(` Log Monitor Error (${host}): ${err.message}`);
  }
};
const parseLogLine = (index, line) => {
  if (!line.trim()) return;

  const bandwidthRegex =
    /Bandwidth\s+([\d'.,]+)\s*\(\s*([\d'.,]+)?[,]?\s*([\d'.,]*)?[,]?\s*([\d'.,]*)?[,]?\s*([\d'.,]*)?\)\s*Kbps/;
  const receivedRegex = /Received\s+(\d+)\s+\(/;
  const droppedRegex = /Dropped\s+(\d+)\s+\(/;
  const sentRegex = /Sent\s+(\d+)\s+\(/;

  const host = probes[index].host;

  if (bandwidthRegex.test(line)) {
    const match = line.match(bandwidthRegex);
    const total = parseFloat(match[1].replace(/'/g, "")).toFixed(2);
    const ports = [match[2], match[3], match[4], match[5]].map((v) =>
      v ? `${parseFloat(v.replace(/'/g, "")).toFixed(2)} Kbps` : "-"
    );
    probeData[index].total = `${total} Kbps`;
    probeData[index].ports = ports;

    if (total < BANDWIDTH_THRESHOLD_KBPS) {
      if (!bandwidthTimestamps[host]) {
        bandwidthTimestamps[host] = new Date().toLocaleString("en-IN");
        saveBandwidthTimestamps();
      }
    } else {
      if (bandwidthTimestamps[host]) {
        delete bandwidthTimestamps[host];
        saveBandwidthTimestamps();
      }
    }

    probeData[index].bandwidthTimestamp = bandwidthTimestamps[host] || null;
  }

  if (receivedRegex.test(line)) {
    const match = line.match(receivedRegex);
    probeData[index].gbps_recv = match[1] + " pps";
  }

  if (droppedRegex.test(line)) {
    const match = line.match(droppedRegex);
    probeData[index].recv_drop = match[1] + " pps";
  }

  if (sentRegex.test(line)) {
    const match = line.match(sentRegex);
    probeData[index].sent = match[1] + " pps";
  }

  // row.status is owned by updateProbeReachability (ICMP ping). We do NOT
  // stamp "Active" here just because log lines are flowing, so the Status
  // column cannot desync from real reachability.

  io.emit("probeData", [...probeData, ...logstashData]);
};

/**
 * Real-time reachability check for a Probe host.
 *
 * Mirrors updateLogstashReachability: the Probe Statistics / Probe File Count
 * Status column is driven strictly by an ICMP ping from the monitoring
 * server, independent of SSH, /opt/filecount.sh, log-tail stderr, or any
 * previous/cached value.
 *   ping success → "Active" (Green)
 *   ping failure → "Inactive" (Red)
 */
const updateProbeReachability = async (index) => {
  const host = probes[index]?.host;
  const row = probeData[index];
  if (!host || !row) return;
  const reachable = await isHostReachable(host);
  const next = reachable ? "Active" : "Inactive";
  const prev = row.status;
  row.status = next;
  if (row.statusTooltip !== undefined) delete row.statusTooltip;
  if (prev !== next) {
    io.emit("probeData", [...probeData, ...logstashData]);
  }
};

/**
 * Refresh the Probe / Recon service pills via systemctl over the existing
 * SSH connection. Does not touch row.status — that is owned exclusively by
 * updateProbeReachability (ping-based). If SSH is unavailable the services
 * are reported as "Inactive" without polluting the status column.
 */
const updateServiceStatus = async (index) => {
  const row = probeData[index];
  if (!row) return;
  try {
    const output = await executeSSHCommand(
      index,
      `systemctl is-active probe && systemctl is-active recon`
    );
    const [probeStatus, reconStatus] = output
      ? output.split("\n")
      : ["Inactive", "Inactive"];
    row.services.probe =
      probeStatus === "active" ? "Active" : "Inactive";
    row.services.recon =
      reconStatus === "active" ? "Active" : "Inactive";
  } catch (_) {
    row.services.probe = "Inactive";
    row.services.recon = "Inactive";
  }
  io.emit("probeData", [...probeData, ...logstashData]);
};

/**
 * Real-time reachability check for a Message Transport host.
 *
 * Status is derived strictly from an ICMP ping — it no longer depends on
 * /opt/filecount.sh, SSH connectivity, or any previous/cached status value.
 * This guarantees the Status column reflects the actual device state:
 *   ping success → "Active" (Green)
 *   ping failure → "Inactive" (Red)
 */
const updateLogstashReachability = async (index) => {
  const host = logstashProbes[index]?.host;
  const row = logstashData[index];
  if (!host || !row) return;
  const reachable = await isHostReachable(host);
  const next = reachable ? "Active" : "Inactive";
  const prev = row.status;
  row.status = next;
  // Any stale tooltip carried over from legacy script-based status paths
  // would leak irrelevant backend error text (e.g. "/opt/filecount.sh file
  // not found") into the UI, so clear it on every reachability update.
  if (row.statusTooltip !== undefined) delete row.statusTooltip;
  if (prev !== next) {
    io.emit("probeData", [...probeData, ...logstashData]);
  }
};

/** Re-check Message Transport service status using existing SSH connection (queued by global scheduler). */
const updateLogstashStatus = async (index) => {
  const ssh = logstashInstances[index];
  const host = logstashProbes[index]?.host;
  if (!ssh || !host) return;
  try {
    const statusResult = await ssh.execCommand("systemctl is-active logstash");
    if (statusResult.stderr && statusResult.stderr.trim() !== "") {
      logstashData[index].logstashServiceStatus = "-";
    } else {
      const rawStatus = (statusResult.stdout || "").trim();
      logstashData[index].logstashServiceStatus =
        rawStatus === "active" ? "Active" : "Inactive";
    }
    io.emit("probeData", [...probeData, ...logstashData]);
  } catch (err) {
    logstashData[index].logstashServiceStatus = "-";
    logError(`Message Transport status check failed on ${host}: ${err.message}`);
  }
};

const connectLogstash = async (index) => {
  const ssh = new NodeSSH();
  logstashInstances[index] = ssh;
  const host = logstashProbes[index].host;

  if (shouldSkipMtHost(host)) {
    console.warn(`⏭️ Skipping Message Transport SSH for ${host} due to previous failure.`);
    setRowMetricsScriptException(
      logstashData[index],
      `Message Transport SSH skipped for cooldown window on ${host}`
    );
    io.emit("probeData", [...probeData, ...logstashData]);
    return;
  }

  try {
    await withHostConnectLock(host, async () => {
      console.log(` Connecting to Message Transport server ${host}...`);
      await ssh.connect({
        ...logstashProbes[index],
        keepaliveInterval: 10000,
        readyTimeout: 10000,
      });
    });
    console.log(` SSH Connected to Message Transport ${host}`);

    const hostnameResult = await ssh.execCommand("hostname");
    if (hostnameResult.stdout) {
      logstashData[index].hostname = hostnameResult.stdout.trim();
    }

    try {
      const statusResult = await ssh.execCommand(
        "systemctl is-active logstash"
      );

      if (statusResult.stderr && statusResult.stderr.trim() !== "") {
        logstashData[index].logstashServiceStatus = "-";
        logError(
          `Message Transport status stderr on ${host}: ${statusResult.stderr.trim()}`
        );
      } else {
        const rawStatus = statusResult.stdout.trim();
        logstashData[index].logstashServiceStatus =
          rawStatus === "active" ? "Active" : "Inactive";
      }
    } catch (err) {
      logstashData[index].logstashServiceStatus = "-";
      logError(`Failed to check Message Transport status on ${host}: ${err.message}`);
    }

    // The Status column is driven by ICMP ping (updateLogstashReachability),
    // not by this script's outcome — so only the fileCounts payload is
    // updated here. Failures/stderr are logged but do not touch row.status
    // or row.statusTooltip, preventing stale backend error text from leaking
    // into the UI.
    await new Promise((resolve) => {
      const execPromise = ssh.exec("/opt/filecount.sh", [], {
        onStdout(chunk) {
          const fileCounts = parseFileCountsOutput(chunk);
          logstashData[index].fileCounts = fileCounts;
          io.emit("probeData", [...probeData, ...logstashData]);
        },
        onClose: resolve,
        onError: resolve,
        onStderr(chunk) {
          const text = chunk.toString();
          logError(`File Count Error on Message Transport ${host}: ${text}`);
          resolve();
        },
      });
      if (execPromise && typeof execPromise.catch === "function") {
        execPromise.catch((err) => {
          logError(`Message Transport filecount failed on ${host}: ${err.message}`);
        }).finally(() => resolve());
      }
    });
  } catch (err) {
    failedMtSSHHosts.set(host, Date.now());
    const msg = ` SSH Message Transport connection failed for ${host}: ${err.message}`;
    console.error(msg);
    logError(msg);
    setRowMetricsScriptException(logstashData[index], msg);
    io.emit("probeData", [...probeData, ...logstashData]);
  }
};

/** Reload Message Transport from message-transport.json (e.g. after config save). Clears in-memory state and re-reads file so grid stays in sync. */
function reloadMessageTransport() {
  for (let i = 0; i < logstashInstances.length; i++) {
    const inst = logstashInstances[i];
    if (inst && typeof inst.disconnect === "function") {
      try {
        inst.disconnect();
      } catch (_) {}
    }
  }
  logstashData.length = 0;
  logstashProbes.length = 0;
  logstashInstances.length = 0;

  try {
    if (fs.existsSync(MESSAGE_TRANSPORT_JSON_PATH)) {
      const raw = fs.readFileSync(MESSAGE_TRANSPORT_JSON_PATH, "utf-8");
      const data = JSON.parse(raw);
      const hosts = Array.isArray(data?.hosts) ? data.hosts : [];

      // Ensure message-transport.json stores only encrypted password tokens.
      let mtChanged = false;
      const nextHosts = hosts.map((hostEntry) => {
        if (!hostEntry || typeof hostEntry !== "object") return hostEntry;
        const rawPass = hostEntry.password != null ? String(hostEntry.password) : "";
        const encPass = encryptIfNeeded(rawPass);
        if (rawPass && !isEncryptedTokenWithCurrentPrefix(rawPass) && encPass) mtChanged = true;
        return { ...hostEntry, password: encPass };
      });

      if (mtChanged) {
        try {
          fs.writeFileSync(MESSAGE_TRANSPORT_JSON_PATH, JSON.stringify({ hosts: nextHosts }, null, 2), "utf-8");
        } catch (err) {
          console.warn(" reloadMessageTransport: could not rewrite encrypted message-transport.json:", err.message);
        }
      }

      if (nextHosts.length) {
        for (const hostEntry of nextHosts) {
          let h = "";
          let mtUser = logstashUsername || "";
          let mtPass = logstashPassword || "";

          if (typeof hostEntry === "string") {
            h = hostEntry.trim();
          } else if (hostEntry && typeof hostEntry === "object") {
            h = String(hostEntry.host ?? hostEntry.ip ?? hostEntry.address ?? "").trim();
            if (hostEntry.username != null) mtUser = String(hostEntry.username);
            if (hostEntry.password != null) mtPass = String(hostEntry.password);
          }

          if (!h) continue;

          // Override MT creds with per-host probe creds when the same host exists in probes.json.
          const probeMatch = probes.find((p) => String(p.host) === String(h));
          const finalUser = probeMatch?.username != null ? String(probeMatch.username) : mtUser;
          const finalPass = probeMatch?.password != null ? String(probeMatch.password) : mtPass;

          const finalPassPlain = decryptPassword(finalPass);
          const systemId = (hostEntry && typeof hostEntry === "object") ? (hostEntry.system || "default") : "default";
          logstashProbes.push({ host: h, username: finalUser, password: finalPassPlain, system: systemId });
          logstashData.push({
            ip: h,
            hostname: "Message Transport",
            status: "Inactive",
            fileCounts: {},
            isLogstash: true,
            system: systemId,
          });
        }
      }
    }
  } catch (err) {
    console.warn(" reloadMessageTransport: could not read message-transport.json:", err.message);
  }
  io.emit("probeData", [...probeData, ...logstashData]);
  logstashProbes.forEach((_, index) => {
    // Ping first so newly reloaded hosts get correct Status before any SSH work.
    globalQueue.add(() => updateLogstashReachability(index));
    globalQueue.add(() => connectLogstash(index));
  });
  console.log(" Message Transport reloaded:", logstashProbes.length, "host(s)");
}

/** Reload enabled custom probe metrics script(s) and clear current script metrics. */
function reloadProbeMetricsScripts() {
  loadMetricsScriptsFromDisk();
  const st = enabledProbeMetricsScript?.scriptText;
  if (!st || !String(st).trim()) {
    probeData.forEach((row) => {
      row.scriptMetrics = {};
      row.metricsScriptLiveOutput = "";
      row.metricsScriptLiveOutputAt = null;
    });
    lastProbeMetricsColumns = [];
  } else {
    const cols = parseColsDirectiveFromText(st);
    if (cols.length > 0) {
      lastProbeMetricsColumns = [...cols];
      probeData.forEach((row) => {
        row.scriptMetrics = scriptMetricsForColumnOrder(cols, {});
        row.metricsScriptLiveOutput = "";
        row.metricsScriptLiveOutputAt = null;
      });
    } else {
      probeData.forEach((row) => {
        row.scriptMetrics = {};
        row.metricsScriptLiveOutput = "";
        row.metricsScriptLiveOutputAt = null;
      });
      lastProbeMetricsColumns = [];
    }
  }
  io.emit("probeMetricsColumns", [...lastProbeMetricsColumns]);
  io.emit("probeData", [...probeData, ...logstashData]);
}

/** Reload enabled custom MT metrics script(s) and clear current script metrics. */
function reloadMtMetricsScripts() {
  loadMetricsScriptsFromDisk();
  const st = enabledMtMetricsScript?.scriptText;
  if (!st || !String(st).trim()) {
    logstashData.forEach((row) => {
      row.scriptMetrics = {};
      row.metricsScriptLiveOutput = "";
      row.metricsScriptLiveOutputAt = null;
    });
    lastMtMetricsColumns = [];
  } else {
    const cols = parseColsDirectiveFromText(st);
    if (cols.length > 0) {
      lastMtMetricsColumns = [...cols];
      logstashData.forEach((row) => {
        row.scriptMetrics = scriptMetricsForColumnOrder(cols, {});
        row.metricsScriptLiveOutput = "";
        row.metricsScriptLiveOutputAt = null;
      });
    } else {
      logstashData.forEach((row) => {
        row.scriptMetrics = {};
        row.metricsScriptLiveOutput = "";
        row.metricsScriptLiveOutputAt = null;
      });
      lastMtMetricsColumns = [];
    }
  }
  io.emit("mtMetricsColumns", [...lastMtMetricsColumns]);
  io.emit("probeData", [...probeData, ...logstashData]);
}

/**
 * Default metric column names from a line: COLS=COL1,COL2,COL3
 * (in script source or printed to stdout; case-insensitive COLS).
 */
function parseColsDirectiveFromText(text) {
  if (text == null || text === "") return [];
  const s = String(text);

  // Common case: printed line is literally `COLS=COL1,COL2,...`
  const direct = s.match(/(^|\r?\n)\s*COLS\s*=\s*([A-Za-z0-9_.-]+(?:\s*,\s*[A-Za-z0-9_.-]+)*)/i);
  if (direct?.[2]) {
    return direct[2]
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  }

  // Script source might contain: echo "COLS=COL1,COL2,..."
  const fromInline = s.match(/COLS\s*=\s*([A-Za-z0-9_.-]+(?:\s*,\s*[A-Za-z0-9_.-]+)*)/i);
  if (fromInline?.[1]) {
    return fromInline[1]
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  }

  return [];
}

function appendUniqueColKeys(columnOrder, seenSet, keys) {
  if (!Array.isArray(keys)) return;
  for (const k of keys) {
    if (!k || seenSet.has(k)) continue;
    seenSet.add(k);
    columnOrder.push(k);
  }
}

/** One row of scriptMetrics: every column in order, "-" when missing. */
function scriptMetricsForColumnOrder(columnOrder, parsedMetrics) {
  const m = parsedMetrics && typeof parsedMetrics === "object" ? { ...parsedMetrics } : {};
  const out = {};
  for (const k of columnOrder) {
    const v = m[k];
    out[k] = v != null && String(v).trim() !== "" ? String(v).trim() : "-";
  }
  return out;
}

function parseColumnValueOutput(output) {
  const metrics = {};
  const keysInOrder = [];
  const seen = new Set();
  const text = String(output ?? "");
  const colsDirective = parseColsDirectiveFromText(text);
  const lines = text.split("\n").map((l) => l.trim());
  for (const line of lines) {
    if (!line) continue;
    if (/^COLS\s*=\s*.+$/i.test(line)) continue;
    const first = line.indexOf(",");
    if (first === -1) continue;
    const last = line.lastIndexOf(",");
    if (first !== last) continue; // ignore lines with 0 or >1 commas
    const key = line.slice(0, first).trim();
    const value = line.slice(first + 1).trim();
    if (!key) continue;
    metrics[key] = value;
    if (!seen.has(key)) {
      seen.add(key);
      keysInOrder.push(key);
    }
  }
  return { metrics, keysInOrder, colsDirective };
}

function buildBashFromScriptText(scriptText) {
  const b64 = Buffer.from(String(scriptText ?? ""), "utf8").toString("base64");
  // base64 output never contains single quotes; safe within single quotes
  return `echo '${b64}' | base64 -d | bash`;
}

/** Raw metrics script output for UI (per host); updated each script poll. */
function applyMetricsScriptLiveOutputFromExec(row, ex) {
  if (!ex || ex.disconnected) {
    // Preserve any earlier exception details (auth failures / connection refused / cooldown skips)
    // so the UI slide panel keeps showing the real reason.
    if (
      typeof row.metricsScriptLiveOutput === "string" &&
      row.metricsScriptLiveOutput.trim().startsWith("--- exception ---")
    ) {
      return;
    }
    row.metricsScriptLiveOutputAt = new Date().toISOString();
    row.metricsScriptLiveOutput =
      "(SSH not connected)\n\nMetrics script did not run for this host.";
    return;
  }
  const at = new Date().toISOString();
  row.metricsScriptLiveOutputAt = at;
  const parts = [];
  if (ex.stdout !== undefined && ex.stdout !== null && String(ex.stdout).trim() !== "") {
    parts.push(String(ex.stdout).trimEnd());
  }
  if (ex.stderr !== undefined && ex.stderr !== null && String(ex.stderr).trim() !== "") {
    parts.push(`--- stderr ---\n${String(ex.stderr).trimEnd()}`);
  }
  if (ex.error) {
    parts.push(`--- error ---\n${ex.error}`);
  }
  row.metricsScriptLiveOutput = parts.length > 0 ? parts.join("\n\n") : "(no output)";
}

function setRowMetricsScriptException(row, message) {
  if (!row) return;
  row.metricsScriptLiveOutputAt = new Date().toISOString();
  row.metricsScriptLiveOutput = `--- exception ---\n${String(message || "Unknown error")}`;
}

let probeMetricsRunning = false;
let mtMetricsRunning = false;
/** Last emitted dynamic column keys so new Socket.IO clients get headers (not only on script poll). */
let lastProbeMetricsColumns = [];
let lastMtMetricsColumns = [];

/** Before first metrics poll: expose COLS=… from enabled scripts as headers and "-" cells. */
function seedMetricColumnsFromColsDirectives() {
  const stP = enabledProbeMetricsScript?.scriptText;
  if (stP && String(stP).trim()) {
    const cols = parseColsDirectiveFromText(stP);
    if (cols.length > 0) {
      lastProbeMetricsColumns = [...cols];
      probeData.forEach((row) => {
        row.scriptMetrics = scriptMetricsForColumnOrder(cols, row.scriptMetrics || {});
      });
    }
  }
  const stM = enabledMtMetricsScript?.scriptText;
  if (stM && String(stM).trim()) {
    const cols = parseColsDirectiveFromText(stM);
    if (cols.length > 0) {
      lastMtMetricsColumns = [...cols];
      logstashData.forEach((row) => {
        row.scriptMetrics = scriptMetricsForColumnOrder(cols, row.scriptMetrics || {});
      });
    }
  }
}

async function runProbeMetricsScript() {
  if (probeMetricsRunning) return;
  probeMetricsRunning = true;
  try {
    const scriptText = enabledProbeMetricsScript?.scriptText;
    if (!scriptText || !String(scriptText).trim()) {
      probeData.forEach((row) => {
        row.scriptMetrics = {};
        row.metricsScriptLiveOutput = "";
        row.metricsScriptLiveOutputAt = null;
      });
      lastProbeMetricsColumns = [];
      io.emit("probeMetricsColumns", lastProbeMetricsColumns);
      io.emit("probeData", [...probeData, ...logstashData]);
      return;
    }

    const sshCommand = buildBashFromScriptText(scriptText);
    const colsFromFile = parseColsDirectiveFromText(scriptText);
    const execPerIndex = new Array(probes.length).fill(null);

    for (let index = 0; index < probes.length; index++) {
      const ssh = sshInstances[index];
      if (!ssh || typeof ssh.isConnected !== "function" || !ssh.isConnected()) {
        execPerIndex[index] = { disconnected: true };
        continue;
      }
      try {
        const result = await ssh.execCommand(sshCommand);
        execPerIndex[index] = {
          parsed: parseColumnValueOutput(result.stdout || ""),
          stdout: result.stdout || "",
          stderr: result.stderr || "",
        };
      } catch (err) {
        execPerIndex[index] = {
          parsed: { metrics: {}, keysInOrder: [], colsDirective: [] },
          stdout: "",
          stderr: "",
          error: err.message || String(err),
        };
        logError(` Probe metrics script failed on ${probes[index].host}: ${err.message}`);
      }
    }

    const columnOrder = [];
    const colSeen = new Set();
    appendUniqueColKeys(columnOrder, colSeen, colsFromFile);
    for (let index = 0; index < probes.length; index++) {
      const ex = execPerIndex[index];
      if (!ex || ex.disconnected) continue;
      const p = ex.parsed;
      appendUniqueColKeys(columnOrder, colSeen, p.colsDirective);
      appendUniqueColKeys(columnOrder, colSeen, p.keysInOrder);
    }
    for (let index = 0; index < probes.length; index++) {
      const ex = execPerIndex[index];
      if (!ex || ex.disconnected) continue;
      const p = ex.parsed;
      appendUniqueColKeys(columnOrder, colSeen, Object.keys(p.metrics));
    }

    for (let index = 0; index < probes.length; index++) {
      const ex = execPerIndex[index];
      if (!ex || ex.disconnected) {
        probeData[index].scriptMetrics =
          columnOrder.length > 0 ? scriptMetricsForColumnOrder(columnOrder, {}) : {};
        applyMetricsScriptLiveOutputFromExec(probeData[index], { disconnected: true });
      } else {
        probeData[index].scriptMetrics = scriptMetricsForColumnOrder(columnOrder, ex.parsed.metrics);
        applyMetricsScriptLiveOutputFromExec(probeData[index], ex);
      }
    }

    if (columnOrder.length > 0) {
      lastProbeMetricsColumns = columnOrder;
    }
    io.emit("probeMetricsColumns", [...lastProbeMetricsColumns]);
    io.emit("probeData", [...probeData, ...logstashData]);
  } catch (err) {
    logError(` runProbeMetricsScript crashed: ${err.message}`);
    const msg = `runProbeMetricsScript crashed: ${err.message}`;
    probeData.forEach((row) => setRowMetricsScriptException(row, msg));
    io.emit("probeData", [...probeData, ...logstashData]);
  } finally {
    probeMetricsRunning = false;
  }
}

async function runMtMetricsScript() {
  if (mtMetricsRunning) return;
  mtMetricsRunning = true;
  try {
    const scriptText = enabledMtMetricsScript?.scriptText;
    if (!scriptText || !String(scriptText).trim()) {
      logstashData.forEach((row) => {
        row.scriptMetrics = {};
        row.metricsScriptLiveOutput = "";
        row.metricsScriptLiveOutputAt = null;
      });
      lastMtMetricsColumns = [];
      io.emit("mtMetricsColumns", lastMtMetricsColumns);
      io.emit("probeData", [...probeData, ...logstashData]);
      return;
    }

    const sshCommand = buildBashFromScriptText(scriptText);
    const colsFromFile = parseColsDirectiveFromText(scriptText);
    const execPerIndex = new Array(logstashProbes.length).fill(null);

    for (let index = 0; index < logstashProbes.length; index++) {
      const ssh = logstashInstances[index];
      if (!ssh || typeof ssh.isConnected !== "function" || !ssh.isConnected()) {
        execPerIndex[index] = { disconnected: true };
        continue;
      }
      try {
        const result = await ssh.execCommand(sshCommand);
        execPerIndex[index] = {
          parsed: parseColumnValueOutput(result.stdout || ""),
          stdout: result.stdout || "",
          stderr: result.stderr || "",
        };
      } catch (err) {
        execPerIndex[index] = {
          parsed: { metrics: {}, keysInOrder: [], colsDirective: [] },
          stdout: "",
          stderr: "",
          error: err.message || String(err),
        };
        logError(` MT metrics script failed on ${logstashProbes[index].host}: ${err.message}`);
      }
    }

    const columnOrder = [];
    const colSeen = new Set();
    appendUniqueColKeys(columnOrder, colSeen, colsFromFile);
    for (let index = 0; index < logstashProbes.length; index++) {
      const ex = execPerIndex[index];
      if (!ex || ex.disconnected) continue;
      const p = ex.parsed;
      appendUniqueColKeys(columnOrder, colSeen, p.colsDirective);
      appendUniqueColKeys(columnOrder, colSeen, p.keysInOrder);
    }
    for (let index = 0; index < logstashProbes.length; index++) {
      const ex = execPerIndex[index];
      if (!ex || ex.disconnected) continue;
      const p = ex.parsed;
      appendUniqueColKeys(columnOrder, colSeen, Object.keys(p.metrics));
    }

    for (let index = 0; index < logstashProbes.length; index++) {
      const ex = execPerIndex[index];
      if (!ex || ex.disconnected) {
        logstashData[index].scriptMetrics =
          columnOrder.length > 0 ? scriptMetricsForColumnOrder(columnOrder, {}) : {};
        applyMetricsScriptLiveOutputFromExec(logstashData[index], { disconnected: true });
      } else {
        logstashData[index].scriptMetrics = scriptMetricsForColumnOrder(columnOrder, ex.parsed.metrics);
        applyMetricsScriptLiveOutputFromExec(logstashData[index], ex);
      }
    }

    if (columnOrder.length > 0) {
      lastMtMetricsColumns = columnOrder;
    }
    io.emit("mtMetricsColumns", [...lastMtMetricsColumns]);
    io.emit("probeData", [...probeData, ...logstashData]);
  } catch (err) {
    logError(` runMtMetricsScript crashed: ${err.message}`);
    const msg = `runMtMetricsScript crashed: ${err.message}`;
    logstashData.forEach((row) => setRowMetricsScriptException(row, msg));
    io.emit("probeData", [...probeData, ...logstashData]);
  } finally {
    mtMetricsRunning = false;
  }
}

// Config endpoint (no prefix) so frontend can discover API URL
app.get("/config", (req, res) => {
  const host = req.hostname || "localhost";
  res.json({
    apiUrl: `${API_PROTOCOL}://${host}:${API_PORT}${API_PREFIX}`,
    protocol: API_PROTOCOL,
    port: API_PORT,
    prefix: API_PREFIX,
  });
});

import { readRemoteFile, writeRemoteFile, discoverConfigPath } from "./utils/remoteFile.js";

const apiRouter = express.Router();

apiRouter.get("/discover-config", async (req, res) => {
  const { ip, sensor } = req.query;
  if (!ip || !sensor) return res.status(400).json({ error: "ip and sensor required" });
  try {
    const path = await discoverConfigPath(ip, sensor);
    res.json({ path });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.get("/remote-file", async (req, res) => {
  const { ip, path } = req.query;
  if (!ip || !path) return res.status(400).json({ error: "ip and path required" });
  try {
    const content = await readRemoteFile(ip, path);
    res.json({ content });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.post("/remote-file", async (req, res) => {
  const { ip, path, content } = req.body;
  if (!ip || !path) return res.status(400).json({ error: "ip and path required" });
  try {
    await writeRemoteFile(ip, path, content);
    const by = String(req.headers["x-audit-user"] || "system").trim() || "system";
    const bytes =
      typeof content === "string" ? Buffer.byteLength(content, "utf-8") : 0;
    logAudit(by, "REMOTE_FILE_WRITE", `ip=${ip} path=${path} bytes=${bytes}`, req);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.get("/log-data", (req, res) =>
  res.json([...probeData, ...logstashData])
);

apiRouter.post("/login", async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ ok: false, error: "username and password required" });
    }
    const valid = await users.verifyUser(username, password);
    if (!valid) {
      logAudit(username, "LOGIN_FAIL", "invalid credentials", req);
      return res.status(401).json({ ok: false, error: "Invalid credentials" });
    }
    logAudit(username, "LOGIN", "success", req);
    res.json({ ok: true, user: { username } });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Fire-and-forget endpoint the UI calls from its Logout button so the
// Audit Trail can show "who left when" alongside the LOGIN entries.
apiRouter.post("/logout", (req, res) => {
  const username = String(
    req.body?.username || req.headers["x-audit-user"] || ""
  ).trim();
  if (username) logAudit(username, "LOGOUT", "User signed out", req);
  res.json({ ok: true });
});

apiRouter.get("/important-services", (req, res) => {
  try {
    if (!fs.existsSync(IMPORTANT_SERVICES_PATH)) {
      return res.json([]);
    }
    const raw = fs.readFileSync(IMPORTANT_SERVICES_PATH, "utf-8");
    const list = JSON.parse(raw);
    const { valid, changed } = normalizeImportantServicesList(list);
    if (changed) {
      const dir = path.dirname(IMPORTANT_SERVICES_PATH);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(IMPORTANT_SERVICES_PATH, JSON.stringify(valid, null, 2), "utf-8");
    }
    res.json(
      valid.map((s) => ({
        ...s,
        // Return plaintext only for edit forms; at-rest remains encrypted.
        password: decryptPassword(s.password),
        system: s.system || "default",
      }))
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.put("/important-services", (req, res) => {
  try {
    const list = req.body;
    if (!Array.isArray(list)) {
      return res.status(400).json({ error: "body must be an array of { ip, label, role, services }" });
    }
    const valid = list
      .filter((s) => s && typeof s.ip === "string" && s.ip.trim() && Array.isArray(s.services))
      .map((s) => {
        const entry = {
          ip: String(s.ip).trim(),
          label: s.label != null ? String(s.label) : "",
          role: s.role != null ? String(s.role) : "",
          services: s.services,
          system: s.system || "default",
        };
        if (s.username != null) entry.username = String(s.username);
        if (s.password != null) entry.password = encryptIfNeeded(String(s.password));
        return entry;
      });
    const dir = path.dirname(IMPORTANT_SERVICES_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(IMPORTANT_SERVICES_PATH, JSON.stringify(valid, null, 2), "utf-8");
    reloadImportantServices();
    const by = String(req.headers["x-audit-user"] || "system").trim() || "system";
    logAudit(
      by,
      "IMPORTANT_SERVICES_UPDATE",
      `entries=${valid.length} ips=[${valid.map((s) => s.ip).join(",")}]`,
      req
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.use("/audit-logs", auditRoutes);
apiRouter.use("/events", eventsRoutes);
apiRouter.use("/alarms", alarmsRoutes);
apiRouter.use("/devices", devicesRoutes);
apiRouter.use("/topology", topologyRoutes);
apiRouter.use("/license", licenseRoutes);
apiRouter.use("/users", userRoutes);
apiRouter.use("/roles", rolesRoutes);
apiRouter.use("/config", configRoutes);

// Expose io to route handlers via `req.app.get("io")` so features like
// topology can broadcast `topology-data` after a persisted write.
app.set("io", io);

app.set("reloadMessageTransport", reloadMessageTransport);
app.set("reloadProbeMetricsScripts", reloadProbeMetricsScripts);
app.set("reloadMtMetricsScripts", reloadMtMetricsScripts);
app.set("reloadProbes", reloadProbes);
app.set("reloadDevices", () => {
  triggerDevicesPoll();
});
app.set("reloadSwitches", () => {
  reloadSwitches();
});
app.set("runProbeMetricsScript", runProbeMetricsScript);
app.set("runMtMetricsScript", runMtMetricsScript);
app.use(API_PREFIX, apiRouter);

// Optional GUI static serving for release/offline deployments.
// If `SERVE_GUI_DIST=true` and `frontend/dist` exists, the backend serves the compiled React app.
try {
  const frontendDistDir =
    process.env.GUI_DIST_DIR ||
    path.join(runtimeRootDir, "frontend", "dist");
  if (
    process.env.SERVE_GUI_DIST === "true" &&
    fs.existsSync(frontendDistDir) &&
    fs.statSync(frontendDistDir).isDirectory()
  ) {
    app.use(express.static(frontendDistDir));
    app.get("*", (req, res) => {
      if (req.path.startsWith(API_PREFIX)) return res.status(404).end();
      return res.sendFile(path.join(frontendDistDir, "index.html"));
    });
    console.log(` GUI served from: ${frontendDistDir}`);

    // In offline/release mode, also serve the GUI from `config.yml gui.port`
    // so users can open the configured GUI URL (e.g. https://localhost:8888).
    const guiPort = Number(appConfig?.gui?.port);
    const guiHost = appConfig?.gui?.host || "0.0.0.0";
    const apiPortNum = Number(API_PORT);

    if (Number.isFinite(guiPort) && guiPort > 0 && guiPort !== apiPortNum) {
      const guiApp = express();
      guiApp.use(express.static(frontendDistDir));
      guiApp.get("*", (req, res) => res.sendFile(path.join(frontendDistDir, "index.html")));

      const resolveGuiPath = (p) => {
        if (!p) return "";
        return path.isAbsolute(p) ? p : path.join(runtimeRootDir, p);
      };

      const guiHttps = Boolean(appConfig?.gui?.https);
      if (guiHttps) {
        const certPath = resolveGuiPath(appConfig?.gui?.certificate_path);
        const keyPath = resolveGuiPath(appConfig?.gui?.certificate_key_path);
        try {
          const cert = fs.readFileSync(certPath);
          const key = fs.readFileSync(keyPath);
          https.createServer({ cert, key }, guiApp).listen(guiPort, guiHost, (err) => {
            if (err) {
              console.warn(" GUI HTTPS server listen error; falling back to HTTP:", err.message);
              createServer(guiApp).listen(guiPort, guiHost);
              return;
            }
            console.log(` GUI served on https://${guiHost}:${guiPort}`);
          });
        } catch (err) {
          console.warn(" GUI HTTPS not available; serving GUI over HTTP instead:", err.message);
          createServer(guiApp).listen(guiPort, guiHost, () => {
            console.log(` GUI served on http://${guiHost}:${guiPort}`);
          });
        }
      } else {
        createServer(guiApp).listen(guiPort, guiHost, () => {
          console.log(` GUI served on http://${guiHost}:${guiPort}`);
        });
      }
    }
  }
} catch (err) {
  // Non-fatal; app still works as API-only.
}

io.on("connection", (socket) => {
  console.log(" New client connected");
  socket.emit("servicesStatus", [...servicesStatusData]);
  socket.emit("probeMetricsColumns", [...lastProbeMetricsColumns]);
  socket.emit("mtMetricsColumns", [...lastMtMetricsColumns]);
  socket.emit("probeData", [...probeData, ...logstashData]);
  socket.emit("switches-data", getSwitchStatuses());
  // Auxiliary device types (Storage/UPS/Packet Broker/SAN Switch) surface
  // through the unified DevicesPage view; emit the last snapshot on
  // connect so the page renders instantly.
  try {
    socket.emit("generic-devices-data", getGenericDevicesSnapshot());
  } catch (err) {
    console.warn("initial generic-devices emit failed:", err.message);
  }
  // Send the current topology snapshot so the Map page renders instantly
  // on first load without having to wait for the next broadcast.
  try {
    socket.emit("topology-data", getTopologySnapshot());
  } catch (err) {
    console.warn("initial topology snapshot emit failed:", err.message);
  }
});

startDevicesPolling(io);
startSwitchesPolling(io);
startGenericDevicesPolling(io);

server.listen(API_PORT, API_HOST, (err) => {
  if (err) {
    if (err.code === "EADDRINUSE") {
      console.error(`\n Port ${API_PORT} is already in use. Stop the other process using this port, or change api.port in config.yml.`);
      console.error(` Then restart the backend. (e.g. kill the existing node process or use a different port)\n`);
    } else {
      console.error(" Server listen error:", err.message);
    }
    process.exit(1);
    return;
  }
  console.log(` Server running on ${API_PROTOCOL}://localhost:${API_PORT}`);
  const { refreshIntervalMs } = getPollingConfig();
  console.log(` Server polling: concurrency=${queueConcurrency}, refresh=${refreshIntervalMs / 1000}s (probes + Message Transport queued in parallel)`);

  // Initial connects: all probes and Message Transport queued at once; queue runs up to `concurrency` in parallel (multithreading)
  probes.forEach((_, index) => {
    // Real-time ping-based Status resolves before any SSH/script activity,
    // so Probe Statistics / Probe File Count show accurate reachability
    // from the first render.
    globalQueue.add(() => updateProbeReachability(index));
    globalQueue.add(() => connectSSH(index));
  });
  logstashProbes.forEach((_, index) => {
    // Real-time ping-based Status resolves before any SSH/script activity,
    // so the grid shows accurate reachability from the first render.
    globalQueue.add(() => updateLogstashReachability(index));
    globalQueue.add(() => connectLogstash(index));
  });

  io.emit("servicesStatus", servicesStatusData);

  // Service checks run in parallel: all servers are queued at once; globalQueue runs up to queueConcurrency at a time
  const runInitialServiceChecks = () => {
    servicesServers.forEach((server) => {
      globalQueue
        .add(() => monitorFixedServices(server))
        .catch((err) => logError(`Initial queue failed for ${server.ip}: ${err.message}`));
    });
    io.emit("servicesStatus", servicesStatusData);
  };

  /** Snapshot current probe/MT/service state to ES (metrics + transition events). Cheap; called each tick. */
  const snapshotRuntimeToEs = () => {
    try {
      for (const row of probeData) {
        emitIfChanged({
          category: "probe",
          source: row.ip,
          target: "reachability",
          status: row.status,
          title: `Probe ${row.ip} -> ${row.status}`,
          severityMap: { Active: "info", Inactive: "critical" },
        });
        for (const [svcName, svcStatus] of Object.entries(row.services || {})) {
          emitIfChanged({
            category: "service",
            source: row.ip,
            target: svcName,
            status: svcStatus,
            title: `${row.ip} / ${svcName} -> ${svcStatus}`,
            severityMap: { Active: "info", Inactive: "critical" },
          });
          writeMetric({
            type: "service",
            source: row.ip,
            target: svcName,
            status: svcStatus,
            numeric: null,
          });
        }
        const totalMatch = typeof row.total === "string" ? row.total.match(/-?\d+(\.\d+)?/) : null;
        if (totalMatch) {
          writeMetric({
            type: "probe",
            source: row.ip,
            target: "bandwidth",
            status: row.status,
            numeric: Number(totalMatch[0]),
            unit: "Kbps",
          });
        }
        for (const [k, v] of Object.entries(row.fileCounts || {})) {
          writeMetric({
            type: "probe",
            source: row.ip,
            target: `fileCount.${k}`,
            status: row.status,
            numeric: Number(v) || 0,
            unit: "count",
          });
        }
      }
      for (const row of logstashData) {
        emitIfChanged({
          category: "mt",
          source: row.ip,
          target: "reachability",
          status: row.status,
          title: `MT ${row.ip} -> ${row.status}`,
          severityMap: { Active: "info", Inactive: "critical" },
        });
        emitIfChanged({
          category: "mt",
          source: row.ip,
          target: "logstash",
          status: row.logstashServiceStatus || "Unknown",
          severityMap: { Active: "info", Inactive: "critical" },
        });
        for (const [k, v] of Object.entries(row.fileCounts || {})) {
          writeMetric({
            type: "mt",
            source: row.ip,
            target: `fileCount.${k}`,
            status: row.status,
            numeric: Number(v) || 0,
            unit: "count",
          });
        }
      }
      for (const svc of servicesStatusData) {
        for (const [svcName, svcStatus] of Object.entries(svc.services || {})) {
          emitIfChanged({
            category: "service",
            source: svc.ip,
            target: svcName,
            status: svcStatus,
            title: `${svc.ip} / ${svcName} -> ${svcStatus}`,
            severityMap: { active: "info", inactive: "critical" },
          });
          writeMetric({
            type: "service",
            source: svc.ip,
            target: svcName,
            status: svcStatus,
            numeric: null,
          });
        }
      }
    } catch (err) {
      logError(`snapshotRuntimeToEs error: ${err.message}`);
    }
  };

  /** Single global scheduler: queue all Probe + Message Transport + LB checks, then reschedule after configured interval. */
  const scheduleAllChecks = () => {
    probes.forEach((_, index) => {
      // Real-time ping drives the Status column for Probe Statistics /
      // Probe File Count — same logic/refresh cadence as Message Transport.
      globalQueue
        .add(() => updateProbeReachability(index))
        .catch((err) => logError(`Probe reachability check failed: ${err.message}`));
      globalQueue
        .add(() => updateServiceStatus(index))
        .catch((err) => logError(`Probe status check failed: ${err.message}`));
    });
    logstashProbes.forEach((_, index) => {
      // Real-time ping drives the Status column for Message Transport.
      globalQueue
        .add(() => updateLogstashReachability(index))
        .catch((err) => logError(`Message Transport reachability check failed: ${err.message}`));
      globalQueue
        .add(() => updateLogstashStatus(index))
        .catch((err) => logError(`Message Transport status check failed: ${err.message}`));
    });
    // Run enabled custom metrics scripts (dynamic columns for File Count grids).
    if (enabledProbeMetricsScript?.scriptText && String(enabledProbeMetricsScript.scriptText).trim()) {
      globalQueue.add(() => runProbeMetricsScript()).catch((err) => logError(` Probe metrics script run failed: ${err.message}`));
    }
    if (enabledMtMetricsScript?.scriptText && String(enabledMtMetricsScript.scriptText).trim()) {
      globalQueue.add(() => runMtMetricsScript()).catch((err) => logError(` MT metrics script run failed: ${err.message}`));
    }
    servicesServers.forEach((server) => {
      globalQueue
        .add(() => monitorFixedServices(server))
        .catch((err) => logError(`Periodic queue failed for ${server.ip}: ${err.message}`));
    });
    snapshotRuntimeToEs();
    setTimeout(scheduleAllChecks, getPollingConfig().refreshIntervalMs);
  };

  runInitialServiceChecks();
  scheduleAllChecks();

  seedMetricColumnsFromColsDirectives();
  io.emit("probeMetricsColumns", [...lastProbeMetricsColumns]);
  io.emit("mtMetricsColumns", [...lastMtMetricsColumns]);
  io.emit("probeData", [...probeData, ...logstashData]);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    console.log(` Caught ${sig}, flushing metrics to Elasticsearch...`);
    try {
      await forceFlushForShutdown();
    } catch (_) {}
    process.exit(0);
  });
}
