import { Router } from "express";
import fs from "fs";
import path from "path";
import yaml from "js-yaml";
import { randomUUID } from "crypto";
import { configureAudit, logAudit } from "../utils/auditLogger.js";
import {
  getPollingConfig,
  setPollingConfig,
  getPollingBounds,
} from "../utils/pollingConfig.js";
import {
  encryptIfNeeded,
  isEncryptedToken,
  isEncryptedTokenWithCurrentPrefix,
  decryptPassword,
} from "../utils/passwordEncryption.js";
import { probeSwitchPorts } from "../utils/switchesPolling.js";
import {
  DEVICE_TYPES as GENERIC_DEVICE_TYPES,
  readItems as readGenericItems,
  writeItems as writeGenericItems,
  triggerGenericDevicesPoll,
  getGenericDevicesSnapshot,
} from "../utils/genericDevices.js";

// Runtime directories for packaged builds.
// When running from `release/backend/vehere.exe`, `process.cwd()` should be `release/backend`.
const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR ? path.resolve(process.env.VEHERE_BACKEND_DIR) : process.cwd();
const ROOT_DIR = process.env.VEHERE_ROOT_DIR ? path.resolve(process.env.VEHERE_ROOT_DIR) : path.resolve(runtimeBackendDir, "..");
const CONFIG_PATH = path.join(ROOT_DIR, "config.yml");
const DATA_DIR = path.join(runtimeBackendDir, "data");
const PROBES_JSON_PATH = path.join(DATA_DIR, "probes.json");
const MESSAGE_TRANSPORT_JSON_PATH = path.join(DATA_DIR, "message-transport.json");
const PROBE_METRICS_SCRIPTS_JSON_PATH = path.join(DATA_DIR, "probe-metrics-scripts.json");
const MT_METRICS_SCRIPTS_JSON_PATH = path.join(DATA_DIR, "mt-metrics-scripts.json");
const GRID_STYLE_JSON_PATH = path.join(DATA_DIR, "grid-style.json");
const SYSTEM_JSON_PATH = path.join(DATA_DIR, "system.json");
const DEVICES_JSON_PATH = path.join(DATA_DIR, "devices.json");
const SWITCHES_JSON_PATH = path.join(DATA_DIR, "switches.json");
const SWITCH_VENDOR_PROFILES_JSON_PATH = path.join(DATA_DIR, "switch-vendor-profiles.json");

const router = Router();

/** Caller identity for audit trail. Falls back to "system" so routes invoked
 *  by internal automation are still attributable, though those are filtered
 *  out on the read path. */
function actor(req) {
  return String(req.headers["x-audit-user"] || "system").trim() || "system";
}

const DEFAULT_CERT_PATH = "/usr/local/share/ca-certificates/VEHERE.crt";
const DEFAULT_KEY_PATH = "/usr/local/share/ca-certificates/VEHERE.key";

const DEFAULT_GRID_STYLE = {
  compact: false,
  rowPaddingYPx: 6,
  cellFontSizePx: 12,
  probeLogPath: '/var/log/probe/"date +%a"_*.log',
  probeLbLogPath: "/var/log/lb/stats_*.log",
};

function readGridStyle() {
  try {
    if (!fs.existsSync(GRID_STYLE_JSON_PATH)) return { ...DEFAULT_GRID_STYLE };
    const raw = fs.readFileSync(GRID_STYLE_JSON_PATH, "utf-8");
    const parsed = JSON.parse(raw) || {};
    return {
      compact: Boolean(parsed.compact),
      rowPaddingYPx: Number.isFinite(Number(parsed.rowPaddingYPx)) ? Math.max(1, Math.min(20, Number(parsed.rowPaddingYPx))) : DEFAULT_GRID_STYLE.rowPaddingYPx,
      cellFontSizePx: Number.isFinite(Number(parsed.cellFontSizePx)) ? Math.max(8, Math.min(20, Number(parsed.cellFontSizePx))) : DEFAULT_GRID_STYLE.cellFontSizePx,
      probeLogPath: parsed.probeLogPath != null ? String(parsed.probeLogPath) : DEFAULT_GRID_STYLE.probeLogPath,
      probeLbLogPath: parsed.probeLbLogPath != null ? String(parsed.probeLbLogPath) : DEFAULT_GRID_STYLE.probeLbLogPath,
    };
  } catch {
    return { ...DEFAULT_GRID_STYLE };
  }
}

function writeGridStyle(style) {
  const dir = path.dirname(GRID_STYLE_JSON_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(GRID_STYLE_JSON_PATH, JSON.stringify(style, null, 2), "utf-8");
}

function normalizeScriptsInput(input) {
  const arr = Array.isArray(input) ? input : Array.isArray(input?.scripts) ? input.scripts : [];
  const scripts = arr
    .filter((s) => s && typeof s === "object")
    .map((s) => ({
      id: s.id != null ? String(s.id) : randomUUID(),
      name: s.name != null ? String(s.name) : "",
      enabled: Boolean(s.enabled),
      scriptText: s.scriptText != null ? String(s.scriptText) : String(s.script ?? ""),
      updatedAt: s.updatedAt != null ? String(s.updatedAt) : new Date().toISOString(),
    }));

  // Enforce: at most one enabled script. Keep the first enabled and disable the rest.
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

function readScriptsFromFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw);
    return normalizeScriptsInput(parsed);
  } catch {
    return [];
  }
}

function writeScriptsToFile(filePath, scripts) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(scripts, null, 2), "utf-8");
}

function getGuiConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, "utf-8");
    const config = yaml.load(raw) || {};
    const gui = config.gui || {};
    return {
      host: gui.host ?? "0.0.0.0",
      port: gui.port ?? 8888,
      https: gui.https !== false,
      certificate_path: gui.certificate_path ?? DEFAULT_CERT_PATH,
      certificate_key_path: gui.certificate_key_path ?? DEFAULT_KEY_PATH,
    };
  } catch {
    return {
      host: "0.0.0.0",
      port: 8888,
      https: true,
      certificate_path: DEFAULT_CERT_PATH,
      certificate_key_path: DEFAULT_KEY_PATH,
    };
  }
}

router.get("/polling", (req, res) => {
  try {
    const cfg = getPollingConfig();
    res.json({
      refresh_interval_seconds: Math.round(cfg.refreshIntervalMs / 1000),
      concurrency: cfg.concurrency,
      initial_connect_delay_ms: cfg.initialConnectDelayMs,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/polling", (req, res) => {
  try {
    const { refresh_interval_seconds, concurrency, initial_connect_delay_ms } = req.body || {};
    let raw = fs.readFileSync(CONFIG_PATH, "utf-8");
    let config = yaml.load(raw) || {};
    if (!config.server_polling) config.server_polling = {};
    if (refresh_interval_seconds != null) config.server_polling.refresh_interval_seconds = Math.max(10, Math.min(3600, Number(refresh_interval_seconds) || 60));
    if (concurrency != null) config.server_polling.concurrency = Math.max(5, Math.min(500, Number(concurrency) || 80));
    if (initial_connect_delay_ms != null) config.server_polling.initial_connect_delay_ms = Math.max(0, Math.min(5000, Number(initial_connect_delay_ms) ?? 50));
    const out = yaml.dump(config, { lineWidth: -1 });
    fs.writeFileSync(CONFIG_PATH, out, "utf-8");
    setPollingConfig({
      refresh_interval_seconds: config.server_polling.refresh_interval_seconds,
      concurrency: config.server_polling.concurrency,
      initial_connect_delay_ms: config.server_polling.initial_connect_delay_ms,
    });
    const updated = getPollingConfig();
    logAudit(
      actor(req),
      "CONFIG_POLLING_UPDATE",
      `refresh_interval_seconds=${config.server_polling.refresh_interval_seconds} concurrency=${config.server_polling.concurrency} initial_connect_delay_ms=${config.server_polling.initial_connect_delay_ms}`,
      req
    );
    res.json({
      refresh_interval_seconds: Math.round(updated.refreshIntervalMs / 1000),
      concurrency: updated.concurrency,
      initial_connect_delay_ms: updated.initialConnectDelayMs,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Core pooling — device/switch polling intervals surfaced under
 * Configuration → Notifications → Core Pooling. Stored in `config.yml` under
 * `core_polling:` and applied live via the pollingConfig hot-reload hooks
 * registered by `startDevicesPolling` / `startSwitchesPolling`.
 */
router.get("/core-polling", (req, res) => {
  try {
    const cfg = getPollingConfig();
    const bounds = getPollingBounds();
    res.json({
      devices_refresh_interval_seconds: Math.round(cfg.devicesRefreshIntervalMs / 1000),
      switches_refresh_interval_seconds: Math.round(cfg.switchesRefreshIntervalMs / 1000),
      bounds: {
        devices_refresh_interval_seconds: bounds.devices_refresh_interval_seconds,
        switches_refresh_interval_seconds: bounds.switches_refresh_interval_seconds,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/core-polling", (req, res) => {
  try {
    const { devices_refresh_interval_seconds, switches_refresh_interval_seconds } = req.body || {};
    const bounds = getPollingBounds();

    const validate = (val, field) => {
      if (val == null) return null;
      const n = Number(val);
      if (!Number.isFinite(n)) {
        throw new Error(`${field} must be a number`);
      }
      const b = bounds[field];
      if (n < b.min || n > b.max) {
        throw new Error(`${field} must be between ${b.min} and ${b.max} seconds`);
      }
      return Math.round(n);
    };

    const nextDevices = validate(devices_refresh_interval_seconds, "devices_refresh_interval_seconds");
    const nextSwitches = validate(switches_refresh_interval_seconds, "switches_refresh_interval_seconds");

    let raw = fs.readFileSync(CONFIG_PATH, "utf-8");
    let config = yaml.load(raw) || {};
    if (!config.core_polling) config.core_polling = {};
    if (nextDevices != null) config.core_polling.devices_refresh_interval_seconds = nextDevices;
    if (nextSwitches != null) config.core_polling.switches_refresh_interval_seconds = nextSwitches;

    const out = yaml.dump(config, { lineWidth: -1 });
    fs.writeFileSync(CONFIG_PATH, out, "utf-8");

    setPollingConfig({
      ...(nextDevices != null ? { devices_refresh_interval_seconds: nextDevices } : {}),
      ...(nextSwitches != null ? { switches_refresh_interval_seconds: nextSwitches } : {}),
    });
    const updated = getPollingConfig();

    logAudit(
      actor(req),
      "CONFIG_CORE_POLLING_UPDATE",
      `devices=${Math.round(updated.devicesRefreshIntervalMs / 1000)}s switches=${Math.round(updated.switchesRefreshIntervalMs / 1000)}s`,
      req
    );
    res.json({
      devices_refresh_interval_seconds: Math.round(updated.devicesRefreshIntervalMs / 1000),
      switches_refresh_interval_seconds: Math.round(updated.switchesRefreshIntervalMs / 1000),
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get("/grid-style", (req, res) => {
  try {
    res.json(readGridStyle());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/grid-style", (req, res) => {
  try {
    const { compact, rowPaddingYPx, cellFontSizePx, probeLogPath, probeLbLogPath } = req.body || {};
    const next = {
      compact: Boolean(compact),
      rowPaddingYPx: Number.isFinite(Number(rowPaddingYPx)) ? Math.max(1, Math.min(20, Number(rowPaddingYPx))) : DEFAULT_GRID_STYLE.rowPaddingYPx,
      cellFontSizePx: Number.isFinite(Number(cellFontSizePx)) ? Math.max(8, Math.min(20, Number(cellFontSizePx))) : DEFAULT_GRID_STYLE.cellFontSizePx,
      probeLogPath: String(probeLogPath ?? DEFAULT_GRID_STYLE.probeLogPath),
      probeLbLogPath: String(probeLbLogPath ?? DEFAULT_GRID_STYLE.probeLbLogPath),
    };
    writeGridStyle(next);
    logAudit(
      actor(req),
      "CONFIG_GRID_STYLE_UPDATE",
      `compact=${next.compact} rowPaddingYPx=${next.rowPaddingYPx} cellFontSizePx=${next.cellFontSizePx}`,
      req
    );
    res.json(next);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/audit", (req, res) => {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, "utf-8");
    const config = yaml.load(raw) || {};
    const audit = config.audit_trail || { retention_days: 30, log_dir: "./audit-logs" };
    res.json(audit);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/audit", (req, res) => {
  try {
    const { retention_days, log_dir } = req.body || {};
    let raw = fs.readFileSync(CONFIG_PATH, "utf-8");
    let config = yaml.load(raw) || {};
    if (!config.audit_trail) config.audit_trail = {};
    if (retention_days != null) config.audit_trail.retention_days = Math.max(1, Number(retention_days) || 30);
    if (log_dir != null) config.audit_trail.log_dir = String(log_dir);
    const out = yaml.dump(config, { lineWidth: -1 });
    fs.writeFileSync(CONFIG_PATH, out, "utf-8");
    configureAudit(config);
    logAudit(
      actor(req),
      "CONFIG_AUDIT_UPDATE",
      `retention_days=${config.audit_trail.retention_days} log_dir=${config.audit_trail.log_dir || ""}`,
      req
    );
    res.json(config.audit_trail);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/gui", (req, res) => {
  try {
    res.json(getGuiConfig());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function getLogstashConfig() {
  try {
    if (fs.existsSync(MESSAGE_TRANSPORT_JSON_PATH)) {
      const raw = fs.readFileSync(MESSAGE_TRANSPORT_JSON_PATH, "utf-8");
      const data = JSON.parse(raw) || {};

      const hosts = Array.isArray(data.hosts)
        ? data.hosts
            .map((h) => {
              if (typeof h === "string") {
                const host = h.trim();
                if (!host) return null;
                return { host, username: "", password: "", system: "default" };
              }
              if (h && typeof h === "object") {
                const host = String(h.host ?? h.ip ?? h.address ?? "").trim();
                if (!host) return null;
                return {
                  host,
                  username: h.username != null ? String(h.username) : "",
                  password: h.password != null ? String(h.password) : "",
                  system: h.system || "default",
                };
              }
              return null;
            })
            .filter(Boolean)
        : [];
      const nextHosts = hosts.map((h) => ({
        host: h.host,
        username: h.username,
        // Store only encrypted tokens at rest.
        password: encryptIfNeeded(h.password),
        system: h.system || "default",
      }));

      // If legacy plaintext exists, rewrite with encrypted tokens.
      const changed = hosts.some(
        (h, i) => !isEncryptedTokenWithCurrentPrefix(h.password) && nextHosts[i].password
      );
      if (changed) {
        fs.writeFileSync(
          MESSAGE_TRANSPORT_JSON_PATH,
          JSON.stringify({ hosts: nextHosts }, null, 2),
          "utf-8"
        );
      }

      return {
        hosts: nextHosts.map((h) => ({
          host: h.host,
          username: h.username,
          // Return plaintext only for edit forms; at-rest remains encrypted.
          password: decryptPassword(h.password),
          system: h.system || "default",
        })),
      };
    }
  } catch {
    // fall through
  }
  return { hosts: [] };
}

function getProbesConfig() {
  try {
    let list = [];
    if (fs.existsSync(PROBES_JSON_PATH)) {
      const raw = fs.readFileSync(PROBES_JSON_PATH, "utf-8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    }
    if (list.length === 0) {
      const sshUser = process.env.SSH_USERNAME || "";
      const sshPass = process.env.SSH_PASSWORD || "";
      if (sshUser && sshPass) {
        for (let i = 1; i <= 50; i++) {
          const host = process.env[`SSH_HOST${i}`];
          if (host && host.trim()) {
            list.push({
              host: host.trim(),
              username: sshUser,
              password: encryptIfNeeded(sshPass),
              isLb: false,
            });
          }
        }
      }
    }

    // Ensure stored passwords are encrypted tokens at rest.
    if (list.length > 0) {
      const nextList = list.map((p) => ({
        ...p,
        password: encryptIfNeeded(p.password),
      }));
      const changed = nextList.some(
        (p, i) => !isEncryptedTokenWithCurrentPrefix(list[i]?.password) && p.password
      );
      if (changed && fs.existsSync(PROBES_JSON_PATH)) {
        fs.writeFileSync(PROBES_JSON_PATH, JSON.stringify(nextList, null, 2), "utf-8");
      }
      list = nextList;
    }

    return {
      probes: list.map((p) => ({
        host: typeof p.host === "string" ? p.host.trim() : "",
        username: p.username != null ? String(p.username) : "",
        // Return plaintext only for edit forms; at-rest remains encrypted.
        password: decryptPassword(p.password != null ? String(p.password) : ""),
        isLb: Boolean(p.isLb),
        system: p.system || "default",
      })),
    };
  } catch {
    return { probes: [] };
  }
}

router.get("/logstash", (req, res) => {
  try {
    res.json(getLogstashConfig());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/logstash", (req, res) => {
  try {
    const { hosts } = req.body || {};
    const incomingRaw = Array.isArray(hosts) ? hosts : [];

    // Load existing entries so we can preserve creds on edit.
    let existingRaw = [];
    if (fs.existsSync(MESSAGE_TRANSPORT_JSON_PATH)) {
      try {
        const raw = fs.readFileSync(MESSAGE_TRANSPORT_JSON_PATH, "utf-8");
        const parsed = JSON.parse(raw);
        existingRaw = Array.isArray(parsed?.hosts) ? parsed.hosts : [];
      } catch {
        existingRaw = [];
      }
    }

    const existingByHost = new Map();
    for (const entry of existingRaw) {
      if (typeof entry === "string") {
        const h = entry.trim();
        if (h) existingByHost.set(h, { host: h });
      } else if (entry && typeof entry === "object") {
        const h = String(entry.host ?? entry.ip ?? entry.address ?? "").trim();
        if (!h) continue;
        existingByHost.set(h, entry);
      }
    }

    const incomingHostEntries = incomingRaw
      .map((h) => {
        if (typeof h === "string") {
          const host = h.trim();
          if (!host) return null;
          return { host, username: "", password: "", system: "default" };
        }
        if (h && typeof h === "object") {
          const host = String(h.host ?? h.ip ?? h.address ?? "").trim();
          if (!host) return null;
          return {
            host,
            username: h.username != null ? String(h.username) : "",
            password: h.password != null ? String(h.password) : "",
            system: h.system || "default",
          };
        }
        return null;
      })
      .filter(Boolean);

    const nextHosts = incomingHostEntries.map((entry) => {
      const prev = existingByHost.get(entry.host);

      const nextUsername = entry.username ? entry.username : prev?.username != null ? String(prev.username) : "";
      const nextPassword = entry.password
        ? entry.password
        : prev?.password != null
          ? String(prev.password)
          : "";

      // New entries must include a non-blank password.
      if (!prev && !nextPassword) {
        throw new Error(`Password is required for new Message Transport host: ${entry.host}`);
      }

      // On edit: GUI sends blank to mean "keep existing".
      // If existing password is already blank, we keep it blank so other fields can be saved.
      return {
        host: entry.host,
        username: nextUsername,
        // Store only encrypted tokens at rest.
        password: encryptIfNeeded(nextPassword),
        system: entry.system || "default",
      };
    });

    const data = { hosts: nextHosts };
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(MESSAGE_TRANSPORT_JSON_PATH, JSON.stringify(data, null, 2), "utf-8");
    const reload = req.app.get("reloadMessageTransport");
    if (typeof reload === "function") reload();
    logAudit(
      actor(req),
      "CONFIG_MESSAGE_TRANSPORT_UPDATE",
      `hosts=${nextHosts.length} entries=[${nextHosts.map((h) => h.host).join(",")}]`,
      req
    );
    res.json(getLogstashConfig());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/probes", (req, res) => {
  try {
    res.json(getProbesConfig());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/probes", (req, res) => {
  try {
    const { probes: incoming } = req.body || {};
    if (!Array.isArray(incoming)) {
      return res.status(400).json({ error: "probes must be an array" });
    }
    let existingList = [];
    if (fs.existsSync(PROBES_JSON_PATH)) {
      try {
        const raw = fs.readFileSync(PROBES_JSON_PATH, "utf-8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) existingList = parsed;
      } catch {
        // use []
      }
    }
    const existingByHost = new Map(existingList.map((p) => [String(p.host).trim(), p]));
    const defaultPassword = process.env.SSH_PASSWORD || "";
    const list = incoming.map((p) => {
      const host = typeof p.host === "string" ? p.host.trim() : "";
      const password = p.password != null ? String(p.password) : "";
      const existing = existingByHost.get(host);
      const isNew = !existing;
      // GUI sends blank to mean "keep existing".
      // If password was intentionally cleared for a previously-empty entry, we keep it blank.
      // For new hosts, we still require a non-blank password.
      let chosenPassword = password;
      if (!chosenPassword) {
        if (existing && Object.prototype.hasOwnProperty.call(existing, "password")) {
          chosenPassword = String(existing.password ?? "");
        } else if (defaultPassword) {
          chosenPassword = defaultPassword;
        } else if (isNew) {
          throw new Error(`Password is required for new Probe host: ${host}`);
        } else {
          chosenPassword = "";
        }
      }
      return {
        host,
        username: p.username != null ? String(p.username) : "",
        // Store only encrypted tokens at rest.
        password: encryptIfNeeded(chosenPassword),
        isLb: Boolean(p.isLb),
        system: p.system || "default",
      };
    }).filter((p) => p.host);
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(PROBES_JSON_PATH, JSON.stringify(list, null, 2), "utf-8");
    const reload = req.app.get("reloadProbes");
    if (typeof reload === "function") reload();
    logAudit(
      actor(req),
      "CONFIG_PROBES_UPDATE",
      `probes=${list.length} hosts=[${list.map((p) => p.host).join(",")}]`,
      req
    );
    res.json(getProbesConfig());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/probe-metrics-scripts", (req, res) => {
  try {
    const scripts = readScriptsFromFile(PROBE_METRICS_SCRIPTS_JSON_PATH);
    res.json({ scripts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/probe-metrics-scripts", (req, res) => {
  try {
    const scripts = normalizeScriptsInput(req.body || []);
    writeScriptsToFile(PROBE_METRICS_SCRIPTS_JSON_PATH, scripts);
    const reload = req.app.get("reloadProbeMetricsScripts");
    if (typeof reload === "function") reload();
    const run = req.app.get("runProbeMetricsScript");
    if (typeof run === "function") run();
    const enabled = scripts.find((s) => s.enabled);
    logAudit(
      actor(req),
      "CONFIG_PROBE_METRICS_SCRIPTS_UPDATE",
      `scripts=${scripts.length} enabled=${enabled ? enabled.name || enabled.id : "none"}`,
      req
    );
    res.json({ ok: true, scripts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/mt-metrics-scripts", (req, res) => {
  try {
    const scripts = readScriptsFromFile(MT_METRICS_SCRIPTS_JSON_PATH);
    res.json({ scripts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/mt-metrics-scripts", (req, res) => {
  try {
    const scripts = normalizeScriptsInput(req.body || []);
    writeScriptsToFile(MT_METRICS_SCRIPTS_JSON_PATH, scripts);
    const reload = req.app.get("reloadMtMetricsScripts");
    if (typeof reload === "function") reload();
    const run = req.app.get("runMtMetricsScript");
    if (typeof run === "function") run();
    const enabled = scripts.find((s) => s.enabled);
    logAudit(
      actor(req),
      "CONFIG_MT_METRICS_SCRIPTS_UPDATE",
      `scripts=${scripts.length} enabled=${enabled ? enabled.name || enabled.id : "none"}`,
      req
    );
    res.json({ ok: true, scripts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function readSystems() {
  try {
    if (!fs.existsSync(SYSTEM_JSON_PATH)) {
      return { systems: [{ id: "default", name: "Default System" }] };
    }
    const raw = fs.readFileSync(SYSTEM_JSON_PATH, "utf-8");
    const parsed = JSON.parse(raw) || {};
    return {
      systems: Array.isArray(parsed.systems) ? parsed.systems : [{ id: "default", name: "Default System" }],
    };
  } catch {
    return { systems: [{ id: "default", name: "Default System" }] };
  }
}

function writeSystems(systems) {
  const dir = path.dirname(SYSTEM_JSON_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(SYSTEM_JSON_PATH, JSON.stringify({ systems }, null, 2), "utf-8");
}

router.get("/systems", (req, res) => {
  try {
    res.json(readSystems());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/systems", (req, res) => {
  try {
    const { name } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: "System name is required" });
    }
    const { systems } = readSystems();
    const id = randomUUID();
    const newSystem = { id, name: String(name).trim() };
    systems.push(newSystem);
    writeSystems(systems);
    logAudit(actor(req), "SYSTEM_CREATE", `id=${newSystem.id} name=${newSystem.name}`, req);
    res.json({ ok: true, system: newSystem, systems });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/systems/:id", (req, res) => {
  try {
    const { id } = req.params;
    const { name } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: "System name is required" });
    }
    const { systems } = readSystems();
    const idx = systems.findIndex((s) => s.id === id);
    if (idx === -1) {
      return res.status(404).json({ error: "System not found" });
    }
    systems[idx].name = String(name).trim();
    writeSystems(systems);
    logAudit(actor(req), "SYSTEM_UPDATE", `id=${id} name=${systems[idx].name}`, req);
    res.json({ ok: true, system: systems[idx], systems });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/systems/:id", (req, res) => {
  try {
    const { id } = req.params;
    if (id === "default") {
      return res.status(400).json({ error: "Cannot delete the default system" });
    }
    const { systems } = readSystems();
    const idx = systems.findIndex((s) => s.id === id);
    if (idx === -1) {
      return res.status(404).json({ error: "System not found" });
    }
    const removed = systems[idx];
    systems.splice(idx, 1);
    writeSystems(systems);
    logAudit(actor(req), "SYSTEM_DELETE", `id=${removed.id} name=${removed.name || ""}`, req);
    res.json({ ok: true, systems });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/certificate", (req, res) => {
  try {
    const gui = getGuiConfig();
    const certPath = path.isAbsolute(gui.certificate_path)
      ? gui.certificate_path
      : path.join(ROOT_DIR, gui.certificate_path);
    if (!fs.existsSync(certPath)) {
      return res.status(404).json({ error: "Certificate file not found", path: gui.certificate_path });
    }
    const filename = path.basename(certPath) || "VEHERE.crt";
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/x-pem-file");
    res.sendFile(certPath);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function getDevicesConfig() {
  try {
    let list = [];
    if (fs.existsSync(DEVICES_JSON_PATH)) {
      const raw = fs.readFileSync(DEVICES_JSON_PATH, "utf-8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.devices)) {
        list = parsed.devices;
      }
    }

    // Ensure passwords are encrypted at rest
    if (list.length > 0) {
      let changed = false;
      const nextList = list.map((d) => {
        const next = { ...d };
        if (d.os && typeof d.os === "object") {
          const encPass = encryptIfNeeded(d.os.passwordEnc);
          if (encPass !== d.os.passwordEnc) changed = true;
          next.os = { ...d.os, passwordEnc: encPass };
        }
        if (d.ilo && typeof d.ilo === "object") {
          const encPass = encryptIfNeeded(d.ilo.passwordEnc);
          if (encPass !== d.ilo.passwordEnc) changed = true;
          next.ilo = { ...d.ilo, passwordEnc: encPass };
        }
        return next;
      });
      if (changed && fs.existsSync(DEVICES_JSON_PATH)) {
        fs.writeFileSync(DEVICES_JSON_PATH, JSON.stringify({ devices: nextList }, null, 2), "utf-8");
      }
      list = nextList;
    }

    return {
      devices: list.map((d) => ({
        ...d,
        os: {
          host: d.os?.host || "",
          username: d.os?.username || "",
          password: decryptPassword(d.os?.passwordEnc || ""),
        },
        ilo: {
          host: d.ilo?.host || "",
          username: d.ilo?.username || "",
          password: decryptPassword(d.ilo?.passwordEnc || ""),
        },
      })),
    };
  } catch {
    return { devices: [] };
  }
}

router.get("/devices", (req, res) => {
  try {
    res.json(getDevicesConfig());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/devices", (req, res) => {
  try {
    const { devices: incoming } = req.body || {};
    if (!Array.isArray(incoming)) {
      return res.status(400).json({ error: "devices must be an array" });
    }

    let existingList = [];
    if (fs.existsSync(DEVICES_JSON_PATH)) {
      try {
        const raw = fs.readFileSync(DEVICES_JSON_PATH, "utf-8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed?.devices)) {
          existingList = parsed.devices;
        }
      } catch {
        // use empty array
      }
    }
    const existingById = new Map(existingList.map((d) => [d.id, d]));

    const list = incoming.map((d) => {
      const existing = existingById.get(d.id);
      
      const osPass = d.os?.password;
      const osChosenPass = osPass ? osPass : existing?.os?.passwordEnc ? String(existing.os.passwordEnc) : "";

      const iloPass = d.ilo?.password;
      const iloChosenPass = iloPass ? iloPass : existing?.ilo?.passwordEnc ? String(existing.ilo.passwordEnc) : "";

      return {
        id: d.id || randomUUID(),
        name: String(d.name || "").trim(),
        system: d.system || "default",
        os: {
          host: String(d.os?.host || "").trim(),
          username: String(d.os?.username || ""),
          passwordEnc: osPass ? encryptIfNeeded(osPass) : osChosenPass,
        },
        ilo: {
          host: String(d.ilo?.host || "").trim(),
          username: String(d.ilo?.username || ""),
          passwordEnc: iloPass ? encryptIfNeeded(iloPass) : iloChosenPass,
        },
        osSensors: Array.isArray(d.osSensors)
          ? d.osSensors.map((s) => {
              if (typeof s === "string") return s;
              const entry = { name: String(s.name || "") };
              if (s.configPath) entry.configPath = String(s.configPath);
              // `targets` is used by virtual sensors (Partitions / Network
              // Ports) to scope monitoring to specific mountpoints or
              // interfaces. Preserve it verbatim so the Device view can
              // filter correctly.
              if (Array.isArray(s.targets)) {
                entry.targets = s.targets
                  .map((t) => String(t || "").trim())
                  .filter(Boolean);
              }
              return entry;
            })
          : [],
        iloSensors: Array.isArray(d.iloSensors)
          ? d.iloSensors.map((s) => (typeof s === "string" ? s : { name: String(s.name || ""), configPath: String(s.configPath || "") }))
          : [],
      };
    });

    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DEVICES_JSON_PATH, JSON.stringify({ devices: list }, null, 2), "utf-8");

    const reload = req.app.get("reloadDevices");
    if (typeof reload === "function") reload();

    logAudit(
      actor(req),
      "CONFIG_DEVICES_UPDATE",
      `devices=${list.length} names=[${list.map((d) => d.name || d.id).join(",")}]`,
      req
    );
    res.json(getDevicesConfig());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -----------------------------------------------------------------------------
// Network Switches
// -----------------------------------------------------------------------------

const DEFAULT_SWITCH_THRESHOLDS = {
  cpuWarn: 75,
  cpuCrit: 90,
  memWarn: 80,
  memCrit: 90,
  portUtilWarn: 70,
  portUtilCrit: 90,
};

function normalizePortFilter(raw) {
  const mode = raw && typeof raw.mode === "string" ? raw.mode : "all";
  const asStringArr = (v) =>
    Array.isArray(v) ? v.map((s) => String(s || "").trim()).filter(Boolean) : [];
  return {
    mode: ["all", "include", "exclude"].includes(mode) ? mode : "all",
    include: asStringArr(raw?.include),
    exclude: asStringArr(raw?.exclude),
  };
}

/**
 * Normalise the switch `sensors` array. Each entry can be either a bare
 * string (`"Uptime"`) or an object (`{name, targets?}`). `targets` is only
 * meaningful for the virtual "Network Ports" sensor — it's the ifIndex
 * whitelist for physical-port monitoring.
 */
function normalizeSwitchSensors(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const s of raw) {
    if (!s) continue;
    if (typeof s === "string") {
      const name = s.trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      out.push({ name });
      continue;
    }
    if (typeof s === "object" && s.name) {
      const name = String(s.name).trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      const entry = { name };
      if (Array.isArray(s.targets)) {
        entry.targets = s.targets
          .map((t) => String(t || "").trim())
          .filter(Boolean);
      }
      out.push(entry);
    }
  }
  return out;
}

function normalizeThresholds(raw) {
  const n = (v, d) => {
    const x = Number(v);
    return Number.isFinite(x) ? Math.max(0, Math.min(100, x)) : d;
  };
  return {
    cpuWarn: n(raw?.cpuWarn, DEFAULT_SWITCH_THRESHOLDS.cpuWarn),
    cpuCrit: n(raw?.cpuCrit, DEFAULT_SWITCH_THRESHOLDS.cpuCrit),
    memWarn: n(raw?.memWarn, DEFAULT_SWITCH_THRESHOLDS.memWarn),
    memCrit: n(raw?.memCrit, DEFAULT_SWITCH_THRESHOLDS.memCrit),
    portUtilWarn: n(raw?.portUtilWarn, DEFAULT_SWITCH_THRESHOLDS.portUtilWarn),
    portUtilCrit: n(raw?.portUtilCrit, DEFAULT_SWITCH_THRESHOLDS.portUtilCrit),
  };
}

function readSwitchesRaw() {
  try {
    if (!fs.existsSync(SWITCHES_JSON_PATH)) return [];
    const raw = fs.readFileSync(SWITCHES_JSON_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.switches) ? parsed.switches : [];
  } catch {
    return [];
  }
}

function getSwitchesConfig() {
  // Response exposes the encrypted community token so the UI can preserve it
  // on edit without re-entering; it is never returned as plaintext here.
  return {
    switches: readSwitchesRaw().map((s) => ({
      id: s.id,
      name: s.name || "",
      system: s.system || "default",
      host: s.host || "",
      vendor: s.vendor || "generic",
      snmp: {
        version: s.snmp?.version || "v2c",
        communityEnc: s.snmp?.communityEnc || "",
        port: Number.isFinite(Number(s.snmp?.port)) ? Number(s.snmp.port) : 161,
        timeoutMs: Number.isFinite(Number(s.snmp?.timeoutMs)) ? Number(s.snmp.timeoutMs) : 3000,
        retries: Number.isFinite(Number(s.snmp?.retries)) ? Number(s.snmp.retries) : 1,
      },
      portFilter: normalizePortFilter(s.portFilter),
      thresholds: normalizeThresholds(s.thresholds),
      sensors: normalizeSwitchSensors(s.sensors),
    })),
  };
}

router.get("/switches", (req, res) => {
  try {
    res.json(getSwitchesConfig());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/switches", (req, res) => {
  try {
    const { switches: incoming } = req.body || {};
    if (!Array.isArray(incoming)) {
      return res.status(400).json({ error: "switches must be an array" });
    }

    const existingList = readSwitchesRaw();
    const existingById = new Map(existingList.map((s) => [s.id, s]));

    const list = incoming.map((s) => {
      const existing = existingById.get(s.id);
      // Accept either plaintext community (from form input) or an already-encrypted
      // token (when the UI sends it back unchanged for an edit).
      const incomingCommunity = s.snmp?.community;
      const incomingEnc = s.snmp?.communityEnc;
      let communityEnc = "";
      if (incomingCommunity) {
        communityEnc = encryptIfNeeded(incomingCommunity);
      } else if (incomingEnc && isEncryptedToken(String(incomingEnc))) {
        communityEnc = String(incomingEnc);
      } else if (existing?.snmp?.communityEnc) {
        communityEnc = String(existing.snmp.communityEnc);
      }

      return {
        id: s.id || randomUUID(),
        name: String(s.name || "").trim(),
        system: s.system || "default",
        host: String(s.host || "").trim(),
        vendor: String(s.vendor || "generic").trim() || "generic",
        snmp: {
          version: ["v1", "v2c"].includes(s.snmp?.version) ? s.snmp.version : "v2c",
          communityEnc,
          port: Number.isFinite(Number(s.snmp?.port)) ? Number(s.snmp.port) : 161,
          timeoutMs: Number.isFinite(Number(s.snmp?.timeoutMs)) ? Number(s.snmp.timeoutMs) : 3000,
          retries: Number.isFinite(Number(s.snmp?.retries)) ? Number(s.snmp.retries) : 1,
        },
        portFilter: normalizePortFilter(s.portFilter),
        thresholds: normalizeThresholds(s.thresholds),
        sensors: normalizeSwitchSensors(s.sensors),
      };
    });

    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(SWITCHES_JSON_PATH, JSON.stringify({ switches: list }, null, 2), "utf-8");

    const reload = req.app.get("reloadSwitches");
    if (typeof reload === "function") reload();

    logAudit(
      actor(req),
      "CONFIG_SWITCHES_UPDATE",
      `switches=${list.length} names=[${list.map((s) => s.name || s.id).join(",")}]`,
      req
    );
    res.json(getSwitchesConfig());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Physical-port discovery for the "Network Ports" target picker in the
 * switch configuration screen. Performs a short-lived SNMP walk against
 * the switch identified by `:id` (credentials resolved from the stored
 * record) and returns the list of physical ports — logical / virtual
 * interfaces are filtered out upstream in `probeSwitchPorts`.
 */
router.get("/switches/:id/ports", async (req, res) => {
  try {
    const existing = readSwitchesRaw().find((s) => s.id === req.params.id);
    if (!existing) {
      return res.status(404).json({ error: "switch not found" });
    }
    const community = decryptPassword(existing.snmp?.communityEnc || "") || "public";
    const sw = {
      id: existing.id,
      host: existing.host,
      snmp: {
        version: existing.snmp?.version || "v2c",
        community,
        port: Number(existing.snmp?.port) || 161,
        timeoutMs: Number(existing.snmp?.timeoutMs) || 3000,
        retries: Number(existing.snmp?.retries) || 1,
      },
    };
    const result = await probeSwitchPorts(sw);
    if (!result.reachable) {
      return res.status(200).json({
        reachable: false,
        ports: [],
        error: result.error || "Switch unreachable",
      });
    }
    res.json({ reachable: true, ports: result.ports });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function readVendorProfiles() {
  try {
    if (!fs.existsSync(SWITCH_VENDOR_PROFILES_JSON_PATH)) return { profiles: {} };
    const raw = fs.readFileSync(SWITCH_VENDOR_PROFILES_JSON_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : { profiles: {} };
  } catch {
    return { profiles: {} };
  }
}

router.get("/switch-vendors", (req, res) => {
  try {
    const data = readVendorProfiles();
    const list = Object.entries(data.profiles || {}).map(([id, v]) => ({
      id,
      label: v?.label || id,
    }));
    res.json({ vendors: list });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -----------------------------------------------------------------------------
// Generic SNMP-based device types (Storage / UPS / Packet Broker / SAN Switch)
// -----------------------------------------------------------------------------
//
// The four auxiliary device categories share an identical CRUD shape so a
// single set of generic `:type` routes handles them all. Supported types
// are defined in `genericDevices.js` (`DEVICE_TYPES`) and the route layer
// only validates membership before delegating.

function assertGenericType(type) {
  if (!Object.prototype.hasOwnProperty.call(GENERIC_DEVICE_TYPES, type)) {
    const err = new Error(`Unknown device type: ${type}`);
    err.status = 404;
    throw err;
  }
}

/** Lookup/metadata for the GUI (labels, vendors, modes) per type. */
router.get("/device-types", (req, res) => {
  try {
    const types = Object.entries(GENERIC_DEVICE_TYPES).map(([id, meta]) => ({
      id,
      label: meta.label,
      vendors: meta.vendors,
      modes: meta.modes,
      defaultMode: meta.defaultMode,
    }));
    res.json({ types });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/device-types/:type", (req, res) => {
  try {
    assertGenericType(req.params.type);
    const items = readGenericItems(req.params.type);
    // Response masks the encrypted token but exposes decrypted community
    // for editing — mirrors the pattern used by /config/switches.
    res.json({ items });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

router.put("/device-types/:type", (req, res) => {
  try {
    assertGenericType(req.params.type);
    const { items } = req.body || {};
    if (!Array.isArray(items)) {
      return res.status(400).json({ error: "items must be an array" });
    }
    const saved = writeGenericItems(req.params.type, items);
    // Kick an immediate reachability refresh so the unified Devices view
    // reflects new/edited hosts without waiting for the next poll tick.
    triggerGenericDevicesPoll();
    logAudit(
      actor(req),
      "CONFIG_DEVICE_TYPE_UPDATE",
      `type=${req.params.type} count=${saved.length} names=[${saved.map((s) => s.name || s.id).join(",")}]`,
      req
    );
    res.json({ items: readGenericItems(req.params.type) });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

/**
 * Unified snapshot — returns the live ping-derived status for every
 * configured generic device across all types. The DevicesPage polls this
 * (in addition to the socket.io stream) to render the consolidated grid
 * on first load, before the first websocket payload arrives.
 */
router.get("/devices-all", (req, res) => {
  try {
    res.json({ items: getGenericDevicesSnapshot() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
