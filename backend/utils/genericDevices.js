/**
 * Generic "infrastructure device" config + reachability poller.
 *
 * Covers four auxiliary device types that share a common SNMP-centric data
 * model but don't warrant their own bespoke polling implementations (yet):
 *
 *   - storage       (NetApp, Dell Storage)           — SNMP trap/poll
 *   - ups           (Vertiv, APC)                    — SNMP trap
 *   - packet-broker (Keysight, Garland, Cubro, Cisco)— SNMP poll
 *   - san-switch    (Dell)                           — SNMP poll
 *
 * Each type persists in its own JSON file under `data/` with the same
 * record shape. Status is computed by a lightweight ICMP ping loop that
 * reuses the configurable "devices" polling cadence (Core Pooling) so
 * operators have a single knob to tune.
 *
 * The poller emits a single `generic-devices-data` socket.io event with all
 * types merged into one array so the unified Devices view can render from
 * a single payload.
 */

import fs from "fs";
import path from "path";
import { exec as _exec } from "child_process";
import { promisify } from "util";
import { randomUUID } from "crypto";
import {
  encryptIfNeeded,
  decryptPassword,
  isEncryptedToken,
} from "./passwordEncryption.js";
import {
  getPollingConfig,
  setOnDevicesIntervalChange,
} from "./pollingConfig.js";

const execAsync = promisify(_exec);

const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR
  ? path.resolve(process.env.VEHERE_BACKEND_DIR)
  : process.cwd();
const DATA_DIR = path.join(runtimeBackendDir, "data");

// Supported device types and their configuration metadata.
// `mode` enumerates the data-collection style the GUI exposes; the poller
// currently only pings for reachability, but the UI still captures the
// operator's choice so it can drive future per-type pollers.
export const DEVICE_TYPES = {
  storage: {
    label: "Storage",
    filename: "storage-devices.json",
    vendors: [
      { id: "netapp", label: "NetApp" },
      { id: "dell-storage", label: "Dell Storage" },
    ],
    modes: [
      { id: "poll", label: "SNMP Polling" },
      { id: "trap", label: "SNMP Trap" },
    ],
    defaultMode: "poll",
  },
  ups: {
    label: "UPS",
    filename: "ups-devices.json",
    vendors: [
      { id: "vertiv", label: "Vertiv" },
      { id: "apc", label: "APC" },
    ],
    modes: [
      { id: "trap", label: "SNMP Trap" },
    ],
    defaultMode: "trap",
  },
  "packet-broker": {
    label: "Packet Broker",
    filename: "packet-brokers.json",
    vendors: [
      { id: "keysight", label: "Keysight" },
      { id: "garland", label: "Garland" },
      { id: "cubro", label: "Cubro" },
      { id: "cisco", label: "Cisco" },
    ],
    modes: [
      { id: "poll", label: "SNMP Polling" },
    ],
    defaultMode: "poll",
  },
  "san-switch": {
    label: "SAN Switch",
    filename: "san-switches.json",
    vendors: [
      { id: "dell", label: "Dell" },
    ],
    modes: [
      { id: "poll", label: "SNMP Polling" },
    ],
    defaultMode: "poll",
  },
};

export function getTypeMeta(type) {
  return DEVICE_TYPES[type] || null;
}

function filePathForType(type) {
  const meta = getTypeMeta(type);
  if (!meta) throw new Error(`Unknown device type: ${type}`);
  return path.join(DATA_DIR, meta.filename);
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function normalizeEntry(raw, meta) {
  const allowedVendors = new Set(meta.vendors.map((v) => v.id));
  const allowedModes = new Set(meta.modes.map((m) => m.id));

  const vendor = typeof raw?.vendor === "string" ? raw.vendor.trim() : "";
  const mode = typeof raw?.mode === "string" ? raw.mode.trim() : meta.defaultMode;

  return {
    id: raw?.id || randomUUID(),
    name: String(raw?.name || "").trim(),
    host: String(raw?.host || "").trim(),
    vendor: allowedVendors.has(vendor) ? vendor : meta.vendors[0]?.id || "",
    mode: allowedModes.has(mode) ? mode : meta.defaultMode,
    system: raw?.system || "default",
    snmp: {
      version: ["v1", "v2c"].includes(raw?.snmp?.version) ? raw.snmp.version : "v2c",
      communityEnc: typeof raw?.snmp?.communityEnc === "string" ? raw.snmp.communityEnc : "",
      port: Number.isFinite(Number(raw?.snmp?.port)) ? Number(raw.snmp.port) : 161,
      trapPort: Number.isFinite(Number(raw?.snmp?.trapPort)) ? Number(raw.snmp.trapPort) : 162,
    },
    notes: raw?.notes != null ? String(raw.notes) : "",
  };
}

/** Read persisted entries (encrypted fields at rest). Missing file → []. */
export function readItemsRaw(type) {
  try {
    const p = filePathForType(type);
    if (!fs.existsSync(p)) return [];
    const raw = fs.readFileSync(p, "utf-8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.items)) return parsed.items;
    return [];
  } catch {
    return [];
  }
}

/** Public read: returns list with decrypted community for edit forms. */
export function readItems(type) {
  const meta = getTypeMeta(type);
  if (!meta) return [];
  const raw = readItemsRaw(type);
  return raw.map((r) => {
    const normalized = normalizeEntry(r, meta);
    return {
      ...normalized,
      snmp: {
        ...normalized.snmp,
        community: decryptPassword(normalized.snmp.communityEnc || ""),
      },
    };
  });
}

/**
 * Replace-all writer. Accepts incoming items with either plaintext
 * `community` (new/edited rows) or an existing `communityEnc` token
 * (preserved on edit when operator leaves the field blank).
 */
export function writeItems(type, incoming) {
  const meta = getTypeMeta(type);
  if (!meta) throw new Error(`Unknown device type: ${type}`);
  const existing = readItemsRaw(type);
  const existingById = new Map(existing.map((e) => [e.id, e]));

  const list = (Array.isArray(incoming) ? incoming : []).map((raw) => {
    const prev = raw?.id ? existingById.get(raw.id) : null;
    const community = raw?.snmp?.community;
    const incomingEnc = raw?.snmp?.communityEnc;

    let communityEnc = "";
    if (community) {
      communityEnc = encryptIfNeeded(community);
    } else if (incomingEnc && isEncryptedToken(String(incomingEnc))) {
      communityEnc = String(incomingEnc);
    } else if (prev?.snmp?.communityEnc) {
      communityEnc = String(prev.snmp.communityEnc);
    }

    const normalized = normalizeEntry(raw, meta);
    normalized.snmp.communityEnc = communityEnc;
    return normalized;
  });

  ensureDataDir();
  fs.writeFileSync(
    filePathForType(type),
    JSON.stringify({ items: list }, null, 2),
    "utf-8"
  );
  return list;
}

// ---------------------------------------------------------------------------
// Reachability poller
// ---------------------------------------------------------------------------

async function isHostReachable(host, timeoutMs = 2000) {
  if (!host) return false;
  const isWindows = process.platform === "win32";
  const cmd = isWindows
    ? `ping -n 1 -w ${timeoutMs} ${host}`
    : `ping -c 1 -W ${Math.max(1, Math.ceil(timeoutMs / 1000))} ${host}`;
  try {
    await execAsync(cmd, { timeout: timeoutMs + 1000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

// In-memory snapshot emitted over socket.io on each poll.
let lastSnapshot = [];
let globalIo = null;
let pollTimer = null;
let polling = false;

export function getGenericDevicesSnapshot() {
  return lastSnapshot;
}

async function pollOnce() {
  if (polling) return;
  polling = true;
  try {
    const all = [];
    for (const type of Object.keys(DEVICE_TYPES)) {
      const meta = DEVICE_TYPES[type];
      const items = readItems(type);
      for (const it of items) {
        all.push({ ...it, type, typeLabel: meta.label });
      }
    }

    const next = await Promise.all(
      all.map(async (entry) => {
        const reachable = entry.host ? await isHostReachable(entry.host) : false;
        return {
          id: entry.id,
          name: entry.name,
          host: entry.host,
          vendor: entry.vendor,
          system: entry.system,
          mode: entry.mode,
          type: entry.type,
          typeLabel: entry.typeLabel,
          status: reachable ? "Active" : "Inactive",
          reachable,
          timestamp: Date.now(),
        };
      })
    );

    lastSnapshot = next;
    if (globalIo) {
      try {
        globalIo.emit("generic-devices-data", next);
      } catch {
        // socket emission errors are non-fatal
      }
    }
  } catch (err) {
    console.warn("genericDevices pollOnce error:", err.message);
  } finally {
    polling = false;
  }
}

export function triggerGenericDevicesPoll() {
  pollOnce();
}

export function restartGenericDevicesPolling() {
  if (!globalIo) return;
  if (pollTimer) clearInterval(pollTimer);
  const { devicesRefreshIntervalMs } = getPollingConfig();
  const interval = Math.max(5000, devicesRefreshIntervalMs || 10000);
  pollTimer = setInterval(() => pollOnce(), interval);
}

export function startGenericDevicesPolling(io) {
  globalIo = io;
  pollOnce();
  restartGenericDevicesPolling();
  // Piggy-back on the same "Core Pooling → Devices" cadence so these
  // auxiliary types share one knob with the main devices poller.
  setOnDevicesIntervalChange(() => restartGenericDevicesPolling());
}
