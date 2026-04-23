/**
 * Network Topology — persisted connections between configured devices and
 * switch ports.
 *
 * Storage model: `topology.json` holds a flat `{ links: [...] }` array. Each
 * link is a one-to-one mapping between a device (devices.json) and a specific
 * physical port on a switch (switches.json). Device/switch "nodes" themselves
 * are NOT duplicated here — we always join against the live config files so
 * the map reflects the authoritative inventory.
 *
 *   link = {
 *     id:            "<uuid>",
 *     deviceId:      "<id from devices.json>",
 *     switchId:      "<id from switches.json>",
 *     switchIfIndex: 12,              // ifIndex or numeric port slot
 *     portName:      "Gi1/0/12",      // optional human-friendly label
 *     note:          "",              // free-form
 *     createdAt:     "<iso>",
 *     updatedAt:     "<iso>"
 *   }
 *
 * Endpoints (all mounted under `<API_PREFIX>/topology`):
 *
 *   GET  /             → { links, devices, switches }  joined snapshot
 *   GET  /links        → { links: [...] }              raw links only
 *   PUT  /links        → replace the full list atomically
 *   POST /links        → append one link (generates id if missing)
 *   DELETE /links/:id  → delete by id
 *
 * Every mutation audit-logs as `CONFIG_TOPOLOGY_UPDATE`, hot-reloads via the
 * `reloadTopology` app hook, and broadcasts `topology-data` on the socket.io
 * singleton so every connected map re-renders instantly.
 */
import fs from "fs";
import path from "path";
import { Router } from "express";
import { randomUUID } from "crypto";
import { logAudit } from "../utils/auditLogger.js";

const router = Router();

/* ───────────────────── runtime paths ─────────────────────────────────── */

const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR
  ? path.resolve(process.env.VEHERE_BACKEND_DIR)
  : process.cwd();
const DATA_DIR = path.join(runtimeBackendDir, "data");
const TOPOLOGY_JSON_PATH = path.join(DATA_DIR, "topology.json");
const DEVICES_JSON_PATH = path.join(DATA_DIR, "devices.json");
const SWITCHES_JSON_PATH = path.join(DATA_DIR, "switches.json");

/* ───────────────────── request-context helpers ───────────────────────── */

function actor(req) {
  return String(req.headers["x-audit-user"] || "system").trim() || "system";
}

/* ───────────────────── persistence helpers ───────────────────────────── */

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readLinksRaw() {
  try {
    if (!fs.existsSync(TOPOLOGY_JSON_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(TOPOLOGY_JSON_PATH, "utf-8"));
    return Array.isArray(parsed?.links) ? parsed.links : [];
  } catch {
    return [];
  }
}

function writeLinksRaw(links) {
  ensureDataDir();
  fs.writeFileSync(
    TOPOLOGY_JSON_PATH,
    JSON.stringify({ links }, null, 2),
    "utf-8"
  );
}

function readDevicesRaw() {
  try {
    if (!fs.existsSync(DEVICES_JSON_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(DEVICES_JSON_PATH, "utf-8"));
    return Array.isArray(parsed?.devices) ? parsed.devices : [];
  } catch {
    return [];
  }
}

function readSwitchesRaw() {
  try {
    if (!fs.existsSync(SWITCHES_JSON_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(SWITCHES_JSON_PATH, "utf-8"));
    return Array.isArray(parsed?.switches) ? parsed.switches : [];
  } catch {
    return [];
  }
}

/** Credential-free device row safe to serve to the UI map. */
function publicDevice(raw) {
  return {
    id: raw.id,
    name: raw.name || raw.id,
    system: raw.system || "default",
    os: {
      host: raw.os?.host || "",
      username: raw.os?.username || "",
    },
    ilo: {
      host: raw.ilo?.host || "",
    },
    osSensors: Array.isArray(raw.osSensors) ? raw.osSensors : [],
    iloSensors: Array.isArray(raw.iloSensors) ? raw.iloSensors : [],
  };
}

/** Credential-free switch row. Physical port list (from virtual `Network Ports`
 *  sensor targets) is surfaced so the UI can enforce port selection at link
 *  creation time without making another SNMP walk.  */
function publicSwitch(raw) {
  const sensors = Array.isArray(raw.sensors) ? raw.sensors : [];
  const netPortsEntry = sensors.find(
    (s) => typeof s === "object" && s && s.name === "Network Ports"
  );
  const configuredPorts = Array.isArray(netPortsEntry?.targets)
    ? netPortsEntry.targets.map(String)
    : [];
  return {
    id: raw.id,
    name: raw.name || raw.id,
    host: raw.host || "",
    vendor: raw.vendor || "generic",
    system: raw.system || "default",
    configuredPorts, // ifIndex strings marked for monitoring
  };
}

/**
 * Build the joined snapshot returned by `GET /topology` and emitted on the
 * `topology-data` socket event. Keeping the join server-side lets the UI
 * render instantly without making three round-trips.
 */
export function getTopologySnapshot() {
  return {
    links: readLinksRaw(),
    devices: readDevicesRaw().map(publicDevice),
    switches: readSwitchesRaw().map(publicSwitch),
  };
}

/* ───────────────────── validation ────────────────────────────────────── */

function validateLink(link, knownDeviceIds, knownSwitchIds) {
  if (!link || typeof link !== "object") return "link must be an object";
  const deviceId = String(link.deviceId || "").trim();
  const switchId = String(link.switchId || "").trim();
  if (!deviceId) return "deviceId is required";
  if (!switchId) return "switchId is required";
  if (knownDeviceIds && !knownDeviceIds.has(deviceId)) {
    return `deviceId "${deviceId}" does not match any configured device`;
  }
  if (knownSwitchIds && !knownSwitchIds.has(switchId)) {
    return `switchId "${switchId}" does not match any configured switch`;
  }
  const port = link.switchIfIndex;
  if (port != null && port !== "" && Number.isNaN(Number(port))) {
    return "switchIfIndex must be numeric";
  }
  return null;
}

function normalizeLink(incoming, existing = null) {
  const now = new Date().toISOString();
  return {
    id: String(incoming.id || existing?.id || randomUUID()),
    deviceId: String(incoming.deviceId).trim(),
    switchId: String(incoming.switchId).trim(),
    switchIfIndex:
      incoming.switchIfIndex != null && incoming.switchIfIndex !== ""
        ? Number(incoming.switchIfIndex)
        : null,
    portName: incoming.portName != null ? String(incoming.portName) : "",
    note: incoming.note != null ? String(incoming.note) : "",
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

/* ───────────────────── broadcast helper ──────────────────────────────── */

/**
 * Broadcast the fresh snapshot to every connected client and invoke any
 * `reloadTopology` hook registered in index.js. Called after every mutation.
 */
function broadcastTopology(req) {
  try {
    const io = req.app.get("io");
    if (io && typeof io.emit === "function") {
      io.emit("topology-data", getTopologySnapshot());
    }
  } catch (err) {
    console.warn("topology broadcast failed:", err.message);
  }
  const reload = req.app.get("reloadTopology");
  if (typeof reload === "function") {
    try {
      reload();
    } catch {
      /* hot-reload hook is best-effort */
    }
  }
}

/* ───────────────────── routes ────────────────────────────────────────── */

router.get("/", (_req, res) => {
  try {
    res.json(getTopologySnapshot());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/links", (_req, res) => {
  try {
    res.json({ links: readLinksRaw() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Replace the full link list. Payload: `{ links: [...] }`.
 * Unknown deviceIds/switchIds are rejected so the map can rely on the join
 * always succeeding. Existing links with unchanged deviceId+switchId+ifIndex
 * preserve their `createdAt` timestamp.
 */
router.put("/links", (req, res) => {
  try {
    const incoming = req.body?.links;
    if (!Array.isArray(incoming)) {
      return res.status(400).json({ error: "links must be an array" });
    }
    const knownDeviceIds = new Set(readDevicesRaw().map((d) => d.id));
    const knownSwitchIds = new Set(readSwitchesRaw().map((s) => s.id));
    const existingById = new Map(readLinksRaw().map((l) => [l.id, l]));

    const out = [];
    const seenKey = new Set();
    for (const raw of incoming) {
      const err = validateLink(raw, knownDeviceIds, knownSwitchIds);
      if (err) return res.status(400).json({ error: err });
      const prev = raw.id ? existingById.get(String(raw.id)) : null;
      const normalized = normalizeLink(raw, prev);
      const dedupeKey = `${normalized.deviceId}|${normalized.switchId}|${normalized.switchIfIndex ?? ""}`;
      if (seenKey.has(dedupeKey)) {
        return res.status(400).json({
          error: `duplicate link for device+switch+port (${dedupeKey})`,
        });
      }
      seenKey.add(dedupeKey);
      out.push(normalized);
    }
    writeLinksRaw(out);
    logAudit(
      actor(req),
      "CONFIG_TOPOLOGY_UPDATE",
      `links=${out.length}`,
      req
    );
    broadcastTopology(req);
    res.json(getTopologySnapshot());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** Append a single link. Rejects if an identical device+switch+ifIndex triple
 *  already exists (prevents accidental double-wires). */
router.post("/links", (req, res) => {
  try {
    const payload = req.body || {};
    const knownDeviceIds = new Set(readDevicesRaw().map((d) => d.id));
    const knownSwitchIds = new Set(readSwitchesRaw().map((s) => s.id));
    const err = validateLink(payload, knownDeviceIds, knownSwitchIds);
    if (err) return res.status(400).json({ error: err });

    const existing = readLinksRaw();
    const normalized = normalizeLink(payload);
    const dedupeKey = `${normalized.deviceId}|${normalized.switchId}|${normalized.switchIfIndex ?? ""}`;
    if (
      existing.some(
        (l) =>
          `${l.deviceId}|${l.switchId}|${l.switchIfIndex ?? ""}` === dedupeKey
      )
    ) {
      return res
        .status(409)
        .json({ error: "a link for this device and port already exists" });
    }

    const next = [...existing, normalized];
    writeLinksRaw(next);
    logAudit(
      actor(req),
      "CONFIG_TOPOLOGY_UPDATE",
      `linkCreated device=${normalized.deviceId} switch=${normalized.switchId} ifIndex=${normalized.switchIfIndex ?? ""}`,
      req
    );
    broadcastTopology(req);
    res.status(201).json({ link: normalized, snapshot: getTopologySnapshot() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/links/:id", (req, res) => {
  try {
    const id = String(req.params.id);
    const existing = readLinksRaw();
    const next = existing.filter((l) => l.id !== id);
    if (next.length === existing.length) {
      return res.status(404).json({ error: "link not found" });
    }
    writeLinksRaw(next);
    logAudit(
      actor(req),
      "CONFIG_TOPOLOGY_UPDATE",
      `linkDeleted id=${id}`,
      req
    );
    broadcastTopology(req);
    res.json({ removed: id, snapshot: getTopologySnapshot() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
