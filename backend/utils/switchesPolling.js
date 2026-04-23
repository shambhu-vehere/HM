/**
 * Network switch monitoring via SNMP.
 *
 * - Reads `data/switches.json` for user-configured switches.
 * - For each switch, fetches system metrics (CPU, memory, uptime) using the
 *   vendor-specific OIDs from `data/switch-vendor-profiles.json`.
 * - Walks the standard IF-MIB / IF-MIB-extensions to build the per-port table
 *   with 64-bit counters (falls back to 32-bit if the switch doesn't support
 *   HC counters).
 * - Computes live per-port bandwidth (Mbit/s) by holding the previous snapshot
 *   and dividing the octet delta by the elapsed time.
 * - Emits a `switches-data` event on socket.io with the full snapshot for all
 *   switches every poll cycle.
 */

import fs from "fs";
import path from "path";
import snmp from "net-snmp";
import { decryptPassword } from "./passwordEncryption.js";
import { getPollingConfig, setOnSwitchesIntervalChange } from "./pollingConfig.js";
import { writeMetric } from "./metricsLogger.js";
import { emitIfChanged } from "./eventLogger.js";

const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR
  ? path.resolve(process.env.VEHERE_BACKEND_DIR)
  : process.cwd();
const DATA_DIR = path.join(runtimeBackendDir, "data");
const SWITCHES_JSON_PATH = path.join(DATA_DIR, "switches.json");
const VENDOR_PROFILES_JSON_PATH = path.join(DATA_DIR, "switch-vendor-profiles.json");

// Standard IF-MIB columns.
const IFMIB = {
  ifDescr: "1.3.6.1.2.1.2.2.1.2",
  ifType: "1.3.6.1.2.1.2.2.1.3",
  ifAdminStatus: "1.3.6.1.2.1.2.2.1.7",
  ifOperStatus: "1.3.6.1.2.1.2.2.1.8",
  ifInOctets: "1.3.6.1.2.1.2.2.1.10",
  ifOutOctets: "1.3.6.1.2.1.2.2.1.16",
  // IF-MIB extensions (64-bit HC counters, speed in Mbps, alias).
  ifHCInOctets: "1.3.6.1.2.1.31.1.1.1.6",
  ifHCOutOctets: "1.3.6.1.2.1.31.1.1.1.10",
  ifHighSpeed: "1.3.6.1.2.1.31.1.1.1.15",
  ifAlias: "1.3.6.1.2.1.31.1.1.1.18",
};

const OPER_STATUS = { 1: "up", 2: "down", 3: "testing", 4: "unknown", 5: "dormant", 6: "notPresent", 7: "lowerLayerDown" };
const ADMIN_STATUS = { 1: "up", 2: "down", 3: "testing" };

// IANA ifType values that represent a real copper/fibre port. Anything not in
// this set is treated as logical/virtual (loopback, VLAN, tunnel, LAG bundle,
// propVirtual, …) and excluded from the switch view.
//   6   ethernetCsmacd        — modern Ethernet (1G/10G/25G/40G/100G)
//   7   iso88023Csmacd        — legacy Ethernet
//   62  fastEther             — 100M
//   117 gigabitEthernet       — rarely-used historical type
//   169 fiberChannel          — FC ports
const PHYSICAL_IFTYPES = new Set([6, 7, 62, 117, 169]);

function isPhysicalPort(port) {
  return PHYSICAL_IFTYPES.has(Number(port?.ifType));
}

// Sensor-gating helpers ---------------------------------------------------
// A switch record may carry `sensors: [{name, targets?}]` just like devices.
// When it's populated the poller uses it to decide what to emit. Absent or
// empty list ⇒ legacy behaviour (emit everything) so un-migrated configs
// keep working.

function normalizeSensorEntries(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((s) => {
      if (!s) return null;
      if (typeof s === "string") return { name: s };
      if (typeof s === "object" && s.name) {
        const out = { name: String(s.name) };
        if (Array.isArray(s.targets)) {
          out.targets = s.targets.map((t) => String(t)).filter(Boolean);
        }
        return out;
      }
      return null;
    })
    .filter(Boolean);
}

function sensorsIndex(entries) {
  const byName = new Map();
  for (const e of entries) byName.set(e.name.toLowerCase(), e);
  return byName;
}

const switchStatuses = new Map(); // id -> last snapshot
const prevPortSnapshots = new Map(); // id -> { t, ports: { ifIndex: { inOct, outOct } } }

let globalIo = null;
let pollTimer = null;
let pollInFlight = false;

function readSwitches() {
  try {
    if (!fs.existsSync(SWITCHES_JSON_PATH)) return [];
    const raw = fs.readFileSync(SWITCHES_JSON_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.switches)) return [];
    return parsed.switches.map((s) => ({
      ...s,
      snmp: {
        version: s.snmp?.version || "v2c",
        community: decryptPassword(s.snmp?.communityEnc || "") || "public",
        port: Number(s.snmp?.port) || 161,
        timeoutMs: Number(s.snmp?.timeoutMs) || 3000,
        retries: Number(s.snmp?.retries) || 1,
      },
    }));
  } catch {
    return [];
  }
}

function readVendorProfile(vendorId) {
  try {
    if (!fs.existsSync(VENDOR_PROFILES_JSON_PATH)) return null;
    const raw = fs.readFileSync(VENDOR_PROFILES_JSON_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    const profiles = parsed?.profiles || {};
    return profiles[vendorId] || profiles.generic || null;
  } catch {
    return null;
  }
}

function createSession(sw) {
  const version = sw.snmp.version === "v1" ? snmp.Version1 : snmp.Version2c;
  return snmp.createSession(sw.host, sw.snmp.community, {
    port: sw.snmp.port,
    timeout: sw.snmp.timeoutMs,
    retries: sw.snmp.retries,
    version,
  });
}

function snmpGet(session, oids) {
  return new Promise((resolve) => {
    session.get(oids, (error, varbinds) => {
      if (error) return resolve(null);
      resolve(varbinds);
    });
  });
}

function snmpSubtree(session, oid) {
  return new Promise((resolve) => {
    const results = [];
    session.subtree(
      oid,
      20,
      (vbs) => {
        for (const vb of vbs) {
          if (!snmp.isVarbindError(vb)) results.push(vb);
        }
      },
      (error) => {
        if (error) return resolve(null);
        resolve(results);
      }
    );
  });
}

function vbToString(vb) {
  const v = vb?.value;
  if (v == null) return "";
  if (Buffer.isBuffer(v)) return v.toString("utf8").replace(/\u0000+$/, "");
  return String(v);
}

function vbToNumber(vb) {
  const v = vb?.value;
  if (v == null) return null;
  if (typeof v === "bigint") return Number(v);
  if (Buffer.isBuffer(v)) {
    const s = v.toString();
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function ifIndexFromOid(oid, baseOid) {
  if (!oid) return null;
  const base = baseOid.endsWith(".") ? baseOid : baseOid + ".";
  if (!oid.startsWith(base)) return null;
  const rest = oid.slice(base.length);
  const first = rest.split(".")[0];
  const n = Number(first);
  return Number.isFinite(n) ? n : null;
}

function indexVarbindsByIfIndex(varbinds, baseOid) {
  const map = new Map();
  if (!varbinds) return map;
  for (const vb of varbinds) {
    const idx = ifIndexFromOid(vb.oid, baseOid);
    if (idx != null) map.set(idx, vb);
  }
  return map;
}

async function fetchSystemMetrics(session, vendorProfile) {
  const oidsObj = vendorProfile?.oids || {};
  const entries = Object.entries(oidsObj);
  if (entries.length === 0) return { values: {}, reachable: false };

  const oidList = entries.map(([, oid]) => oid);
  const vbs = await snmpGet(session, oidList);
  if (!vbs) return { values: {}, reachable: false };

  const values = {};
  entries.forEach(([key], i) => {
    const vb = vbs[i];
    if (!vb || snmp.isVarbindError(vb)) return;
    const asNum = vbToNumber(vb);
    values[key] = {
      str: vbToString(vb),
      num: asNum,
    };
  });
  return { values, reachable: true };
}

function computeSystemSummary(values) {
  const out = {
    sysName: values.sysName?.str || "",
    sysDescr: values.sysDescr?.str || "",
    sysLocation: values.sysLocation?.str || "",
    sysContact: values.sysContact?.str || "",
    // sysUpTime is in hundredths of seconds (TimeTicks).
    uptimeSec: values.sysUpTime?.num != null ? values.sysUpTime.num / 100 : null,
    cpuPct: null,
    memPct: null,
  };

  // CPU: prefer cpu1m over cpu5m over cpu5s over plain "cpu".
  const cpuNum =
    values.cpu1m?.num ??
    values.cpu5m?.num ??
    values.cpu5s?.num ??
    values.cpu?.num ??
    values.cpuUtil?.num ??
    null;
  if (cpuNum != null) out.cpuPct = Math.max(0, Math.min(100, cpuNum));

  // Memory: explicit percentage field wins, else compute from used/free/total.
  if (values.memUtil?.num != null) {
    out.memPct = Math.max(0, Math.min(100, values.memUtil.num));
  } else {
    const used = values.memUsed?.num;
    const free = values.memFree?.num;
    const total = values.memTotal?.num;
    if (used != null && total != null && total > 0) {
      out.memPct = Math.max(0, Math.min(100, (used / total) * 100));
    } else if (used != null && free != null && used + free > 0) {
      out.memPct = Math.max(0, Math.min(100, (used / (used + free)) * 100));
    } else if (total != null && free != null && total > 0) {
      out.memPct = Math.max(0, Math.min(100, ((total - free) / total) * 100));
    }
  }
  return out;
}

async function fetchPortTable(session) {
  const [descr, type, oper, admin, hcIn, hcOut, in32, out32, speed, alias] = await Promise.all([
    snmpSubtree(session, IFMIB.ifDescr),
    snmpSubtree(session, IFMIB.ifType),
    snmpSubtree(session, IFMIB.ifOperStatus),
    snmpSubtree(session, IFMIB.ifAdminStatus),
    snmpSubtree(session, IFMIB.ifHCInOctets),
    snmpSubtree(session, IFMIB.ifHCOutOctets),
    snmpSubtree(session, IFMIB.ifInOctets),
    snmpSubtree(session, IFMIB.ifOutOctets),
    snmpSubtree(session, IFMIB.ifHighSpeed),
    snmpSubtree(session, IFMIB.ifAlias),
  ]);

  if (!descr) return null; // Port table unreachable.

  const descrMap = indexVarbindsByIfIndex(descr, IFMIB.ifDescr);
  const typeMap = indexVarbindsByIfIndex(type, IFMIB.ifType);
  const operMap = indexVarbindsByIfIndex(oper, IFMIB.ifOperStatus);
  const adminMap = indexVarbindsByIfIndex(admin, IFMIB.ifAdminStatus);
  const hcInMap = indexVarbindsByIfIndex(hcIn, IFMIB.ifHCInOctets);
  const hcOutMap = indexVarbindsByIfIndex(hcOut, IFMIB.ifHCOutOctets);
  const in32Map = indexVarbindsByIfIndex(in32, IFMIB.ifInOctets);
  const out32Map = indexVarbindsByIfIndex(out32, IFMIB.ifOutOctets);
  const speedMap = indexVarbindsByIfIndex(speed, IFMIB.ifHighSpeed);
  const aliasMap = indexVarbindsByIfIndex(alias, IFMIB.ifAlias);

  const ports = [];
  for (const [ifIndex, descrVb] of descrMap.entries()) {
    const operCode = vbToNumber(operMap.get(ifIndex));
    const adminCode = vbToNumber(adminMap.get(ifIndex));
    const ifType = vbToNumber(typeMap.get(ifIndex));
    const inOct =
      vbToNumber(hcInMap.get(ifIndex)) ?? vbToNumber(in32Map.get(ifIndex)) ?? null;
    const outOct =
      vbToNumber(hcOutMap.get(ifIndex)) ?? vbToNumber(out32Map.get(ifIndex)) ?? null;

    ports.push({
      ifIndex,
      name: vbToString(descrVb),
      alias: vbToString(aliasMap.get(ifIndex)),
      ifType: ifType ?? null,
      operStatus: OPER_STATUS[operCode] || "unknown",
      operStatusCode: operCode ?? 0,
      adminStatus: ADMIN_STATUS[adminCode] || "unknown",
      speedMbps: vbToNumber(speedMap.get(ifIndex)) ?? 0,
      inOctets: inOct,
      outOctets: outOct,
    });
  }
  ports.sort((a, b) => a.ifIndex - b.ifIndex);
  return ports;
}

/**
 * Discovery helper used by `GET /config/switches/:id/ports`. Opens a short-
 * lived SNMP session, walks only the columns we need to render the Target
 * Picker, and returns a credential-free array of physical ports the operator
 * can tick in the Configuration screen. Logical / virtual interfaces are
 * dropped based on `ifType`.
 */
export async function probeSwitchPorts(sw) {
  const session = createSession(sw);
  try {
    const [descr, type, alias, oper] = await Promise.all([
      snmpSubtree(session, IFMIB.ifDescr),
      snmpSubtree(session, IFMIB.ifType),
      snmpSubtree(session, IFMIB.ifAlias),
      snmpSubtree(session, IFMIB.ifOperStatus),
    ]);
    if (!descr) return { reachable: false, ports: [], error: "Port table unreachable" };

    const descrMap = indexVarbindsByIfIndex(descr, IFMIB.ifDescr);
    const typeMap = indexVarbindsByIfIndex(type, IFMIB.ifType);
    const aliasMap = indexVarbindsByIfIndex(alias, IFMIB.ifAlias);
    const operMap = indexVarbindsByIfIndex(oper, IFMIB.ifOperStatus);

    const ports = [];
    for (const [ifIndex, descrVb] of descrMap.entries()) {
      const ifType = vbToNumber(typeMap.get(ifIndex));
      if (!PHYSICAL_IFTYPES.has(Number(ifType))) continue;
      const operCode = vbToNumber(operMap.get(ifIndex));
      ports.push({
        ifIndex,
        name: vbToString(descrVb),
        alias: vbToString(aliasMap.get(ifIndex)),
        ifType,
        operStatus: OPER_STATUS[operCode] || "unknown",
      });
    }
    ports.sort((a, b) => a.ifIndex - b.ifIndex);
    return { reachable: true, ports };
  } catch (err) {
    return { reachable: false, ports: [], error: err?.message || "probe failed" };
  } finally {
    try { session.close(); } catch { /* ignore */ }
  }
}

function applyPortFilter(ports, filter) {
  if (!filter || filter.mode === "all") return ports;
  const matches = (p, patterns) => {
    const name = (p.name || "").toLowerCase();
    const alias = (p.alias || "").toLowerCase();
    return patterns.some((raw) => {
      const pat = String(raw || "").trim().toLowerCase();
      if (!pat) return false;
      return name.includes(pat) || alias.includes(pat);
    });
  };
  if (filter.mode === "include") {
    if (!filter.include?.length) return ports;
    return ports.filter((p) => matches(p, filter.include));
  }
  if (filter.mode === "exclude") {
    if (!filter.exclude?.length) return ports;
    return ports.filter((p) => !matches(p, filter.exclude));
  }
  return ports;
}

function computeRates(switchId, currPorts) {
  const now = Date.now();
  const prev = prevPortSnapshots.get(switchId);
  const currMap = new Map();
  for (const p of currPorts) currMap.set(p.ifIndex, { inOct: p.inOctets, outOct: p.outOctets });
  prevPortSnapshots.set(switchId, { t: now, ports: currMap });

  if (!prev) {
    return currPorts.map((p) => ({ ...p, inMbps: 0, outMbps: 0, utilPct: 0 }));
  }
  const dtSec = Math.max(0.001, (now - prev.t) / 1000);

  return currPorts.map((p) => {
    const pp = prev.ports.get(p.ifIndex);
    let inMbps = 0;
    let outMbps = 0;
    if (pp && p.inOctets != null && pp.inOct != null) {
      const delta = p.inOctets - pp.inOct;
      // If counter went backwards (wrap / reset), skip this sample.
      if (delta >= 0) inMbps = (delta * 8) / dtSec / 1_000_000;
    }
    if (pp && p.outOctets != null && pp.outOct != null) {
      const delta = p.outOctets - pp.outOct;
      if (delta >= 0) outMbps = (delta * 8) / dtSec / 1_000_000;
    }
    const capacityMbps = p.speedMbps > 0 ? p.speedMbps : 0;
    const utilPct = capacityMbps > 0 ? Math.max(0, Math.min(100, ((inMbps + outMbps) / capacityMbps) * 100)) : 0;
    return { ...p, inMbps, outMbps, utilPct };
  });
}

function thresholdStatus(value, warn, crit) {
  if (value == null) return "unknown";
  if (value >= crit) return "critical";
  if (value >= warn) return "warning";
  return "ok";
}

function overallStatus(reachable, cpuStatus, memStatus, anyPortCrit) {
  if (!reachable) return "critical";
  if (cpuStatus === "critical" || memStatus === "critical" || anyPortCrit) return "critical";
  if (cpuStatus === "warning" || memStatus === "warning") return "warning";
  return "ok";
}

async function pollOne(sw) {
  const vendorProfile = readVendorProfile(sw.vendor);
  const session = createSession(sw);
  let reachable = false;
  let sys = null;
  let portsEnriched = [];
  let portsError = null;

  // Sensor gating. An empty / missing sensors[] means legacy behaviour
  // (everything on) so pre-existing configs don't suddenly go dark.
  const sensors = normalizeSensorEntries(sw.sensors);
  const hasSensorConfig = sensors.length > 0;
  const sensorMap = sensorsIndex(sensors);
  const sensorEnabled = (name) =>
    !hasSensorConfig || sensorMap.has(String(name).toLowerCase());

  const uptimeEnabled = sensorEnabled("Uptime");
  const healthEnabled = sensorEnabled("System Health");
  const portsEnabled = sensorEnabled("Network Ports");
  const portsSensor = sensorMap.get("network ports") || null;

  try {
    const sysResult = await fetchSystemMetrics(session, vendorProfile);
    reachable = sysResult.reachable;
    sys = computeSystemSummary(sysResult.values);

    if (portsEnabled) {
      const portsRaw = await fetchPortTable(session);
      if (portsRaw == null) {
        portsError = "Port table unreachable";
      } else {
        reachable = true; // If we got the port table, the switch is reachable.
        // 1. Keep only physical ports — logical / virtual interfaces are
        //    never shown per the product requirement.
        let filtered = portsRaw.filter(isPhysicalPort);
        // 2. Apply the legacy name/alias include/exclude filter.
        filtered = applyPortFilter(filtered, sw.portFilter);
        // 3. If the user picked specific ports in the Target Picker
        //    (portsSensor.targets is the ifIndex whitelist), keep only those.
        if (portsSensor && Array.isArray(portsSensor.targets) && portsSensor.targets.length > 0) {
          const whitelist = new Set(portsSensor.targets.map(String));
          filtered = filtered.filter((p) => whitelist.has(String(p.ifIndex)));
        }
        portsEnriched = computeRates(sw.id, filtered);
      }
    } else {
      // Ports sensor disabled: still check reachability cheaply.
      reachable = reachable || sysResult.reachable;
    }
  } catch (err) {
    portsError = err?.message || "poll error";
  } finally {
    try {
      session.close();
    } catch {
      /* ignore */
    }
  }

  const thr = sw.thresholds || {};
  // If a sensor is disabled we zero-out its contribution so the UI pills
  // render "N/A" instead of stale numbers and thresholds don't fire.
  const cpuStatus = healthEnabled
    ? thresholdStatus(sys?.cpuPct, thr.cpuWarn ?? 75, thr.cpuCrit ?? 90)
    : "unknown";
  const memStatus = healthEnabled
    ? thresholdStatus(sys?.memPct, thr.memWarn ?? 80, thr.memCrit ?? 90)
    : "unknown";
  const portsWithStatus = portsEnriched.map((p) => ({
    ...p,
    status: thresholdStatus(p.utilPct, thr.portUtilWarn ?? 70, thr.portUtilCrit ?? 90),
  }));
  const anyPortCrit = portsEnabled && portsWithStatus.some((p) => p.status === "critical");

  // Project sys based on which sensors are enabled so the frontend doesn't
  // accidentally render data the operator opted out of collecting.
  const sysOut = {
    sysName: sys?.sysName || "",
    sysDescr: sys?.sysDescr || "",
    sysLocation: sys?.sysLocation || "",
    sysContact: sys?.sysContact || "",
    uptimeSec: uptimeEnabled ? (sys?.uptimeSec ?? null) : null,
    cpuPct: healthEnabled ? (sys?.cpuPct ?? null) : null,
    memPct: healthEnabled ? (sys?.memPct ?? null) : null,
  };

  return {
    id: sw.id,
    name: sw.name,
    host: sw.host,
    vendor: sw.vendor,
    system: sw.system || "default",
    reachable,
    status: overallStatus(reachable, cpuStatus, memStatus, anyPortCrit),
    sys: sysOut,
    cpuStatus,
    memStatus,
    ports: portsEnabled ? portsWithStatus : [],
    sensors: {
      uptime: uptimeEnabled,
      systemHealth: healthEnabled,
      networkPorts: portsEnabled,
      configured: hasSensorConfig,
    },
    error: portsError,
    thresholds: {
      cpuWarn: thr.cpuWarn ?? 75,
      cpuCrit: thr.cpuCrit ?? 90,
      memWarn: thr.memWarn ?? 80,
      memCrit: thr.memCrit ?? 90,
      portUtilWarn: thr.portUtilWarn ?? 70,
      portUtilCrit: thr.portUtilCrit ?? 90,
    },
    timestamp: Date.now(),
  };
}

async function runWithConcurrency(items, worker, concurrency) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = new Array(Math.min(concurrency, items.length || 1))
    .fill(0)
    .map(async () => {
      while (true) {
        const i = cursor++;
        if (i >= items.length) return;
        try {
          results[i] = await worker(items[i]);
        } catch {
          results[i] = null;
        }
      }
    });
  await Promise.all(workers);
  return results;
}

export async function triggerSwitchesPoll() {
  if (!globalIo || pollInFlight) return;
  pollInFlight = true;
  try {
    const switches = readSwitches();
    if (switches.length === 0) {
      globalIo.emit("switches-data", []);
      switchStatuses.clear();
      return;
    }
    const { concurrency } = getPollingConfig();
    const snapshots = await runWithConcurrency(switches, pollOne, Math.max(1, Math.min(50, concurrency)));
    const clean = snapshots.filter(Boolean);
    switchStatuses.clear();
    for (const snap of clean) switchStatuses.set(snap.id, snap);

    for (const snap of clean) {
      const source = snap.name || snap.host || snap.id;
      emitIfChanged({
        category: "switch",
        source,
        target: "switch",
        status: snap.status,
        title: `Switch ${source} -> ${snap.status}`,
        details: snap.error || "",
        severityMap: { critical: "critical", warning: "warning", ok: "info", unknown: "warning" },
      });
      if (snap.sys?.cpuPct != null) {
        writeMetric({
          type: "switch",
          source,
          target: "cpu",
          status: snap.cpuStatus,
          numeric: snap.sys.cpuPct,
          unit: "%",
        });
      }
      if (snap.sys?.memPct != null) {
        writeMetric({
          type: "switch",
          source,
          target: "memory",
          status: snap.memStatus,
          numeric: snap.sys.memPct,
          unit: "%",
        });
      }
      for (const port of snap.ports || []) {
        writeMetric({
          type: "switch_port",
          source,
          target: port.name || `if${port.ifIndex}`,
          status: port.status,
          numeric: (port.inMbps || 0) + (port.outMbps || 0),
          unit: "Mbps",
          extra: {
            inMbps: port.inMbps || 0,
            outMbps: port.outMbps || 0,
            utilPct: port.utilPct || 0,
            operStatus: port.operStatus,
            adminStatus: port.adminStatus,
            speedMbps: port.speedMbps || 0,
          },
        });
        emitIfChanged({
          category: "switch_port",
          source,
          target: port.name || `if${port.ifIndex}`,
          status: port.operStatus,
          title: `${source} / ${port.name || `if${port.ifIndex}`} -> ${port.operStatus}`,
          severityMap: { up: "info", down: "critical", testing: "warning", dormant: "warning", notPresent: "warning" },
        });
      }
    }

    globalIo.emit("switches-data", clean);
  } finally {
    pollInFlight = false;
  }
}

export function getSwitchStatuses() {
  return Array.from(switchStatuses.values());
}

export function reloadSwitches() {
  // Drop cached prev snapshots so rate calc starts fresh for changed configs.
  prevPortSnapshots.clear();
  triggerSwitchesPoll();
}

/**
 * (Re)arm the switches polling timer using the current
 * `switchesRefreshIntervalMs` from the polling config. Used on startup and
 * when the operator changes the Core Pooling → Network interval via the
 * Notifications tab, so live monitoring reflects the new cadence without
 * needing a restart.
 */
export function restartSwitchesPolling() {
  if (!globalIo) return;
  if (pollTimer) clearInterval(pollTimer);
  const { switchesRefreshIntervalMs } = getPollingConfig();
  const interval = Math.max(5000, switchesRefreshIntervalMs || 30000);
  pollTimer = setInterval(() => {
    triggerSwitchesPoll();
  }, interval);
}

export function startSwitchesPolling(io) {
  globalIo = io;
  triggerSwitchesPoll();
  restartSwitchesPolling();
  setOnSwitchesIntervalChange(() => restartSwitchesPolling());
}
