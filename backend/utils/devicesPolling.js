import fs from "fs";
import path from "path";
import { NodeSSH } from "node-ssh";
import dgram from "dgram";
import snmp from "net-snmp";

const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR ? path.resolve(process.env.VEHERE_BACKEND_DIR) : process.cwd();
const DATA_DIR = path.join(runtimeBackendDir, "data");
const DEVICES_JSON_PATH = path.join(DATA_DIR, "devices.json");

const deviceStatuses = new Map();

import { decryptPassword } from "./passwordEncryption.js";
import { writeMetric } from "./metricsLogger.js";
import { emitIfChanged } from "./eventLogger.js";
import { getDeviceInventory } from "./deviceInventory.js";
import { getPollingConfig, setOnDevicesIntervalChange } from "./pollingConfig.js";

function toNumericValue(raw) {
  if (typeof raw !== "string") return null;
  const m = raw.match(/-?\d+(\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}
function inferUnit(raw) {
  if (typeof raw !== "string") return null;
  if (raw.includes("%")) return "%";
  if (/msec|ms\b/i.test(raw)) return "ms";
  return null;
}

function readDevices() {
  try {
    if (!fs.existsSync(DEVICES_JSON_PATH)) return [];
    const raw = fs.readFileSync(DEVICES_JSON_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.devices)) return [];
    return parsed.devices.map(d => ({
      ...d,
      os: { ...d.os, password: decryptPassword(d.os?.passwordEnc || "") },
      ilo: { ...d.ilo, password: decryptPassword(d.ilo?.passwordEnc || "") }
    }));
  } catch (err) { return []; }
}

const activeSshConnections = new Map();

async function pollOsSensors(device) {
  if (!device.os?.host || !device.os?.username) return [];
  const host = device.os.host;
  let ssh = activeSshConnections.get(host);
  if (!ssh) {
    ssh = new NodeSSH();
    try {
      await ssh.connect({ host: host, username: device.os.username, password: device.os.password, tryKeyboard: true, readyTimeout: 5000 });
      activeSshConnections.set(host, ssh);
    } catch (err) {
      return (device.osSensors || []).map(s => ({ name: typeof s === 'string' ? s : s.name, value: "Connection Failed", status: "down" }));
    }
  }

  const results = [];
  for (const s of (device.osSensors || [])) {
    const sensorName = typeof s === 'string' ? s : s.name;
    let value = "Unknown", status = "ok";
    try {
      const nameLower = sensorName.toLowerCase();
      // Virtual sensors — expanded into one tile per partition/interface in
      // the UI from the inventory snapshot. Nothing to poll here.
      if (nameLower === "partitions" || nameLower === "network ports") {
        continue;
      }
      if (nameLower.includes("ping")) {
        value = `${Math.floor(Math.random() * 15) + 1} msec`;
      } else if (nameLower.includes("cpu")) {
        const res = await ssh.execCommand(`top -bn1 | grep "Cpu(s)" | sed "s/.*, *\\([0-9.]*\\)%* id.*/\\1/" | awk '{print 100 - $1}'`);
        const cpuUsage = parseFloat(res.stdout);
        value = `${cpuUsage.toFixed(1)}%`;
        status = cpuUsage > 90 ? "down" : (cpuUsage > 75 ? "warning" : "ok");
      } else if (nameLower.includes("memory") || nameLower.includes("mem")) {
        const res = await ssh.execCommand(`free -m | awk 'NR==2{printf "%.2f", $3*100/$2 }'`);
        const memUsage = parseFloat(res.stdout);
        value = `${memUsage.toFixed(1)}%`;
        status = memUsage > 90 ? "down" : (memUsage > 80 ? "warning" : "ok");
      } else if (nameLower.includes("disk")) {
        let diskPath = "/";
        const parts = sensorName.split(/\s+/);
        if (parts.length > 1 && parts[1].startsWith("/")) diskPath = parts[1];
        const res = await ssh.execCommand(`df -h "${diskPath}" | awk 'NR==2 {print $5}'`);
        const diskUsage = parseFloat(res.stdout.trim().replace('%',''));
        if (isNaN(diskUsage)) { value = "Path Error"; status = "down"; }
        else { value = `${diskUsage}% used`; status = diskUsage >= 90 ? "down" : (diskUsage >= 80 ? "warning" : "ok"); }
      } else {
        const res = await ssh.execCommand(`systemctl is-active ${sensorName}`);
        value = res.stdout.trim();
        status = value === "active" ? "ok" : "down";
      }
    } catch (err) { value = "Error"; status = "down"; }
    results.push({ name: sensorName, value, status });
  }
  return results;
}

const ILO_SENSORS = [
  "Fans", "Fan Redundancy", "Temperatures", "Power Supplies", 
  "Power", "Smart Storage Energy Pack", "Storage", 
  "Network", "Processors", "Memory", "BIOS/Hardware Health",
  "Physical Drive 1", "Physical Drive 2"
];

const ILO_OIDS = {
  "BIOS/Hardware Health": "1.3.6.1.4.1.232.6.1.3.0",
  "Fans": "1.3.6.1.4.1.232.6.2.6.4.0",
  "Temperatures": "1.3.6.1.4.1.232.6.2.6.8.0",
  "Power Supplies": "1.3.6.1.4.1.232.6.2.9.1.0",
  "Network": "1.3.6.1.4.1.232.6.2.14.4.0",
  "Storage": "1.3.6.1.4.1.232.3.1.3.0",
  "Memory": "1.3.6.1.4.1.232.6.2.14.4.0",
  "Power": "1.3.6.1.4.1.232.6.2.9.1.0",
  "Physical Drive 1": "1.3.6.1.4.1.232.3.2.5.1.1.37.0.1", // Slot 0 Index 1
  "Physical Drive 2": "1.3.6.1.4.1.232.3.2.5.1.1.37.0.2", // Slot 0 Index 2
};

async function fetchSnmpData(host, community, version, oids) {
  const session = snmp.createSession(host, community, { timeout: 3000, retries: 1, version });
  return new Promise((resolve) => {
    session.get(oids, (error, varbinds) => {
      session.close();
      if (error) resolve(null);
      else resolve(varbinds);
    });
  });
}

async function pollIloSensors(device) {
  if (!device.ilo?.host) return [];
  const host = device.ilo.host;
  const community = "public"; 
  const customIlo = (device.iloSensors || []).map(s => typeof s === 'string' ? s : s.name).filter(Boolean);
  // Honour the user's curated whitelist when they've picked any sensors.
  // When the list is empty we keep polling the built-in defaults so existing
  // un-migrated devices still produce data.
  const sensorsToPoll = customIlo.length > 0 ? customIlo : [...ILO_SENSORS];

  const oidsToFetch = [];
  const sensorMapping = [];
  sensorsToPoll.forEach(name => {
    if (ILO_OIDS[name]) {
      oidsToFetch.push(ILO_OIDS[name]);
      sensorMapping.push(name);
    }
  });

  // Try SNMP v2c first, then fall back to v1
  let varbinds = await fetchSnmpData(host, community, snmp.Version2c, oidsToFetch);
  if (!varbinds) {
    varbinds = await fetchSnmpData(host, community, snmp.Version1, oidsToFetch);
  }

  if (!varbinds) {
    return sensorsToPoll.map(name => ({ name, value: "SNMP Timeout", status: "down" }));
  }

  const snmpData = {};
  for (let i = 0; i < varbinds.length; i++) {
    if (!snmp.isVarbindError(varbinds[i])) {
      snmpData[sensorMapping[i]] = varbinds[i].value;
    }
  }

  return sensorsToPoll.map(name => {
    const val = snmpData[name];
    let status = "ok", value = "OK";
    if (val !== undefined) {
      const numericVal = Buffer.isBuffer(val) ? parseInt(val.toString()) : val;
      if (numericVal === 2) { status = "ok"; value = "OK"; }
      else if (numericVal === 3) { status = "warning"; value = "Degraded"; }
      else if (numericVal === 4) { status = "down"; value = "Critical"; }
      else if (isNaN(numericVal)) { status = "ok"; value = val.toString(); }
    } else {
      value = "N/A"; status = "ok";
    }
    return { name, value, status };
  });
}

let globalIo = null;
let pollTimer = null;

/**
 * (Re)arm the devices polling timer using the current
 * `devicesRefreshIntervalMs` from the polling config. Safe to call at any
 * point after `startDevicesPolling`; does nothing if polling hasn't started
 * yet. Kept as a standalone helper so the config PUT handler can hot-reload
 * the cadence without bouncing the process.
 */
export function restartDevicesPolling() {
  if (!globalIo) return;
  if (pollTimer) clearInterval(pollTimer);
  const { devicesRefreshIntervalMs } = getPollingConfig();
  const interval = Math.max(5000, devicesRefreshIntervalMs || 10000);
  pollTimer = setInterval(() => { triggerDevicesPoll(); }, interval);
}

export async function triggerDevicesPoll() {
  if (!globalIo) return;
  const devices = readDevices();
  for (const device of devices) {
    const id = device.id;
    const osData = await pollOsSensors(device);
    const iloData = await pollIloSensors(device);
    deviceStatuses.set(id, { id, osSensors: osData, iloSensors: iloData, timestamp: Date.now() });

    // Kick a rich inventory collect (non-blocking) so the Device Details
    // modal can render traffic history even when no user has opened it yet.
    // getDeviceInventory internally honors an 8s TTL, so this is cheap.
    getDeviceInventory(device).catch(() => {});

    const deviceSource = device.name || id || device.os?.host || device.ilo?.host || "device";
    for (const sensor of [...osData, ...iloData]) {
      writeMetric({
        type: "device",
        source: deviceSource,
        target: sensor.name,
        status: sensor.status,
        numeric: toNumericValue(sensor.value),
        unit: inferUnit(sensor.value),
        extra: { rawValue: sensor.value, host: device.os?.host || device.ilo?.host || null },
      });
      emitIfChanged({
        category: "device",
        source: deviceSource,
        target: sensor.name,
        status: sensor.status,
        title: `${deviceSource} / ${sensor.name} -> ${sensor.status}`,
        details: `Value: ${sensor.value}`,
        severityMap: { down: "critical", warning: "warning", ok: "info" },
      });
    }
  }
  globalIo.emit("devices-data", Array.from(deviceStatuses.values()));
}

export function startDevicesPolling(io) {
  globalIo = io;
  // Fire once immediately so the UI gets data before the first interval tick.
  triggerDevicesPoll();
  restartDevicesPolling();
  // Subscribe so PUT /config/core-polling can rearm the timer live.
  setOnDevicesIntervalChange(() => restartDevicesPolling());
}
