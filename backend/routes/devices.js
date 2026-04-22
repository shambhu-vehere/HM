/**
 * Devices read API used by the Device Details modal.
 *
 * These routes are strictly read-only and return credential-free views. The
 * authoritative write path still lives in `config.js` (PUT /config/devices)
 * — we only expose queries here so the rich detail modal can pull inventory,
 * time-series metrics and device-scoped alarms without bloating the socket
 * broadcast.
 */
import fs from "fs";
import path from "path";
import { Router } from "express";
import { decryptPassword } from "../utils/passwordEncryption.js";
import { getDeviceInventory, probeOsTargets } from "../utils/deviceInventory.js";
import { readMetricSeries } from "../utils/metricsReader.js";
import { readEvents } from "../utils/eventLogger.js";

const router = Router();

const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR
  ? path.resolve(process.env.VEHERE_BACKEND_DIR)
  : process.cwd();
const DEVICES_JSON_PATH = path.join(runtimeBackendDir, "data", "devices.json");

function readDevicesRaw() {
  try {
    if (!fs.existsSync(DEVICES_JSON_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(DEVICES_JSON_PATH, "utf-8"));
    return Array.isArray(parsed?.devices) ? parsed.devices : [];
  } catch {
    return [];
  }
}

/** Decorate a stored device with decrypted passwords ready for SSH/SNMP. */
function hydrateDevice(raw) {
  if (!raw) return null;
  return {
    ...raw,
    os: {
      ...raw.os,
      password: decryptPassword(raw.os?.passwordEnc || ""),
    },
    ilo: {
      ...raw.ilo,
      password: decryptPassword(raw.ilo?.passwordEnc || ""),
    },
  };
}

/** Redacted view safe to serve to the UI. */
function publicDevice(raw) {
  return {
    id: raw.id,
    name: raw.name,
    system: raw.system || "default",
    os: { host: raw.os?.host || "", username: raw.os?.username || "" },
    ilo: { host: raw.ilo?.host || "", username: raw.ilo?.username || "" },
    osSensors: raw.osSensors || [],
    iloSensors: raw.iloSensors || [],
  };
}

function findDevice(idOrName) {
  const list = readDevicesRaw();
  return list.find((d) => d.id === idOrName || d.name === idOrName) || null;
}

router.get("/", (req, res) => {
  try {
    res.json({ devices: readDevicesRaw().map(publicDevice) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id", (req, res) => {
  const device = findDevice(req.params.id);
  if (!device) return res.status(404).json({ error: "Device not found" });
  res.json(publicDevice(device));
});

/**
 * Discover monitorable OS targets (partitions + network interfaces) via a
 * one-shot SSH probe. The body may provide either a `deviceId` (reuses the
 * stored encrypted password) or a full `{host, username, password}` triple
 * so the operator can probe an unsaved device straight from the "Add device"
 * form. Returns credential-free inventory fragments the UI can checkbox.
 */
router.post("/probe", async (req, res) => {
  try {
    const { deviceId, host, username, password, port } = req.body || {};
    let creds = null;
    if (deviceId) {
      const raw = findDevice(String(deviceId));
      if (!raw) return res.status(404).json({ error: "Device not found" });
      const pwd = raw.os?.password || decryptPassword(raw.os?.passwordEnc || "");
      if (!raw.os?.host || !raw.os?.username || !pwd) {
        return res.status(400).json({ error: "Saved device is missing OS credentials" });
      }
      creds = {
        host: raw.os.host,
        username: raw.os.username,
        password: pwd,
        port: raw.os.port || 22,
      };
    } else {
      if (!host || !username || !password) {
        return res.status(400).json({
          error: "Provide either deviceId or host+username+password",
        });
      }
      creds = { host, username, password, port: port || 22 };
    }
    const result = await probeOsTargets(creds);
    res.json({
      host: creds.host,
      partitions: result.partitions,
      interfaces: result.interfaces,
    });
  } catch (err) {
    res.status(502).json({
      error: `Probe failed: ${err?.message || err}`,
    });
  }
});

router.get("/:id/inventory", async (req, res) => {
  try {
    const raw = findDevice(req.params.id);
    if (!raw) return res.status(404).json({ error: "Device not found" });
    const force = String(req.query.refresh || "").toLowerCase() === "1" || req.query.refresh === "true";
    const inventory = await getDeviceInventory(hydrateDevice(raw), { force });
    res.json({ device: publicDevice(raw), inventory });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Per-interface traffic history. The metrics index stores cumulative rx/tx
 * counter snapshots (written by `deviceInventory.collectInventory`). At read
 * time we diff successive snapshots to produce instantaneous bps rates, skip
 * counter resets (negative deltas), and return `[{ts, rxBps, txBps,
 * totalBps}]` ready to be rendered as a traffic chart. The caller picks the
 * interface by name. When `iface` is omitted we pick the interface with the
 * most traffic in the window as the default.
 */
router.get("/:id/iface-history", async (req, res) => {
  try {
    const raw = findDevice(req.params.id);
    if (!raw) return res.status(404).json({ error: "Device not found" });
    const { from, to, iface, size } = req.query;
    const source = raw.name || raw.id;

    async function seriesFor(target) {
      const pts = await readMetricSeries({
        type: "device_iface",
        source,
        target,
        from,
        to,
        size: size ? Number(size) : 2000,
      });
      return pts;
    }

    // Inventory snapshot gives us the full interface list (populated
    // whether or not we've had a single sample for that iface yet).
    const inv = await getDeviceInventory(hydrateDevice(raw), { force: false });
    const interfaceList = (inv?.interfaces || []).map((i) => ({
      name: i.name,
      operState: i.operState,
      mac: i.mac,
      ipv4: i.ipv4 || [],
    }));

    let target = iface ? String(iface) : null;
    if (!target) {
      // No explicit interface — pick the one with the most recent rx traffic.
      let best = null;
      for (const i of interfaceList) {
        const pts = await seriesFor(i.name);
        if (pts.length >= 2) {
          const delta = (pts[pts.length - 1].value || 0) - (pts[0].value || 0);
          if (!best || delta > best.delta) {
            best = { name: i.name, delta, points: pts };
          }
        }
      }
      target = best?.name || interfaceList[0]?.name || null;
    }

    if (!target) {
      return res.json({
        source,
        target: null,
        interfaces: interfaceList,
        from: from || null,
        to: to || null,
        points: [],
      });
    }

    const rawPoints = await seriesFor(target);
    // Diff successive counters → bps. Skip non-positive intervals and
    // counter resets (common after reboot / iface flap). We return only
    // derived rates so the frontend can plot them directly.
    const points = [];
    for (let i = 1; i < rawPoints.length; i++) {
      const prev = rawPoints[i - 1];
      const curr = rawPoints[i];
      const prevTs = new Date(prev.ts).getTime();
      const currTs = new Date(curr.ts).getTime();
      const dt = (currTs - prevTs) / 1000;
      if (!Number.isFinite(dt) || dt <= 0) continue;
      const prevRx = Number(prev.value);
      const currRx = Number(curr.value);
      const prevTx = Number(prev?.extra?.txBytes ?? NaN);
      const currTx = Number(curr?.extra?.txBytes ?? NaN);
      const rxBps = Number.isFinite(currRx) && Number.isFinite(prevRx) && currRx >= prevRx
        ? (currRx - prevRx) / dt
        : null;
      const txBps = Number.isFinite(currTx) && Number.isFinite(prevTx) && currTx >= prevTx
        ? (currTx - prevTx) / dt
        : null;
      const totalBps = (rxBps || 0) + (txBps || 0);
      const operState = String(curr.status || "ok").toLowerCase();
      const downPct = operState === "down" ? 100 : 0;
      points.push({
        ts: curr.ts,
        rxBps: rxBps != null ? Math.max(0, rxBps) : null,
        txBps: txBps != null ? Math.max(0, txBps) : null,
        totalBps: Math.max(0, totalBps),
        downPct,
      });
    }

    res.json({
      source,
      target,
      interfaces: interfaceList,
      from: from || null,
      to: to || null,
      count: points.length,
      points,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id/metrics", async (req, res) => {
  try {
    const raw = findDevice(req.params.id);
    if (!raw) return res.status(404).json({ error: "Device not found" });
    const { from, to, target, size } = req.query;
    const series = await readMetricSeries({
      type: "device",
      source: raw.name || raw.id,
      target: target ? String(target) : undefined,
      from,
      to,
      size: size ? Number(size) : undefined,
    });
    res.json({
      source: raw.name || raw.id,
      target: target || null,
      from: from || null,
      to: to || null,
      count: series.length,
      points: series,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id/alarms", async (req, res) => {
  try {
    const raw = findDevice(req.params.id);
    if (!raw) return res.status(404).json({ error: "Device not found" });
    const { from, to, severity, target, size } = req.query;
    const alarms = await readEvents({
      from,
      to,
      category: "device",
      severity: severity ? String(severity).toLowerCase() : undefined,
      source: raw.name || raw.id,
      target: target ? String(target) : undefined,
      size: size ? Number(size) : 1000,
    });
    // Include warnings + criticals only — info-level transitions are noise
    // for an operator viewing device alarms.
    const filtered = alarms.filter((a) => {
      const sev = String(a.severity || "").toLowerCase();
      return sev === "warning" || sev === "critical";
    });
    res.json({
      source: raw.name || raw.id,
      count: filtered.length,
      alarms: filtered,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
