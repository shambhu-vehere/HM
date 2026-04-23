/**
 * Rich per-device inventory collector.
 *
 * The legacy `pollOsSensors` in `devicesPolling.js` only polls the handful of
 * single-value sensors the user has configured (CPU %, memory %, specific
 * service, single df path). The Device Details modal needs a full system
 * snapshot: CPU model, all partitions, total/used memory in bytes, every
 * network interface with speed and rx/tx counters, uptime, kernel, OS
 * release. This module runs a bundle of read-only shell commands over the
 * existing SSH pool once every `DEVICE_INVENTORY_REFRESH_MS` ticks and
 * caches the parsed result keyed by device id.
 *
 * Nothing here mutates state on the remote host — every command is strictly
 * read-only (`cat`, `df`, `ip`, `hostnamectl`, `uname`, etc.). If a command
 * isn't available on the target distribution we silently skip that field.
 */

import { NodeSSH } from "node-ssh";
import { decryptPassword } from "./passwordEncryption.js";
import { writeMetric } from "./metricsLogger.js";

const CACHE_TTL_MS = 8_000;
const CONNECT_TIMEOUT_MS = 8_000;
const COMMAND_TIMEOUT_MS = 6_000;

const inventoryCache = new Map();
const sshPool = new Map();
const inflight = new Map();

function resolveCreds(device) {
  if (!device?.os?.host || !device.os.username) return null;
  const password = device.os.password || decryptPassword(device.os.passwordEnc || "");
  if (!password) return null;
  return { host: device.os.host, username: device.os.username, password };
}

async function getConnection(creds) {
  const existing = sshPool.get(creds.host);
  if (existing?.isConnected()) return existing;
  const ssh = new NodeSSH();
  await ssh.connect({
    host: creds.host,
    username: creds.username,
    password: creds.password,
    tryKeyboard: true,
    readyTimeout: CONNECT_TIMEOUT_MS,
  });
  sshPool.set(creds.host, ssh);
  return ssh;
}

async function safeExec(ssh, cmd) {
  try {
    const res = await ssh.execCommand(cmd, { execOptions: { pty: false }, timeout: COMMAND_TIMEOUT_MS });
    return String(res?.stdout || "");
  } catch {
    return "";
  }
}

function firstLineAfter(text, prefix) {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (lower.startsWith(prefix.toLowerCase())) {
      const idx = trimmed.indexOf(":");
      return idx >= 0 ? trimmed.slice(idx + 1).trim() : "";
    }
  }
  return "";
}

function parseMeminfo(text) {
  const out = {};
  for (const line of text.split("\n")) {
    const m = line.match(/^(\w+):\s+(\d+)\s*kB/);
    if (m) out[m[1]] = Number(m[2]) * 1024;
  }
  return out;
}

function parseLscpuJson(text) {
  try {
    const parsed = JSON.parse(text);
    const rows = Array.isArray(parsed?.lscpu) ? parsed.lscpu : [];
    const flat = {};
    const walk = (node) => {
      if (!node) return;
      if (Array.isArray(node)) return node.forEach(walk);
      const key = String(node.field || "").replace(/:$/, "").trim();
      const value = String(node.data || "").trim();
      if (key && value && !(key in flat)) flat[key] = value;
      if (Array.isArray(node.children)) walk(node.children);
    };
    walk(rows);
    return flat;
  } catch {
    return {};
  }
}

function parseLscpuPlain(text) {
  const flat = {};
  for (const line of text.split("\n")) {
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (key && !(key in flat)) flat[key] = value;
  }
  return flat;
}

function parseDfOutput(text) {
  // Accepts either column order:
  //   a) `df -PB1 --output=source,target,size,used,avail,pcent` (GNU coreutils)
  //        → source mount  size  used  avail  percent
  //   b) `df -PB1` / POSIX (BusyBox, older coreutils)
  //        → Filesystem  1-blocks  Used  Available  Use%  Mounted on
  // Detect by looking at the second column: if it's all digits we have the
  // POSIX layout, otherwise the --output layout.
  const out = [];
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const skip = new Set([
    "tmpfs", "devtmpfs", "overlay", "squashfs", "cgroup", "cgroup2", "nsfs",
    "autofs", "proc", "sysfs", "debugfs", "tracefs", "configfs", "mqueue",
    "hugetlbfs", "fuse.portal", "fuse.gvfsd-fuse", "fusectl", "pstore",
    "binfmt_misc", "securityfs", "bpf", "ramfs", "none",
  ]);
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(/\s+/);
    if (cols.length < 6) continue;
    let source, mount, size, used, avail, percent;
    if (/^\d+$/.test(cols[1])) {
      // POSIX: source size used avail percent mount(…rest for mounts with spaces)
      source = cols[0];
      size = cols[1];
      used = cols[2];
      avail = cols[3];
      percent = cols[4];
      mount = cols.slice(5).join(" ");
    } else {
      [source, mount, size, used, avail, percent] = cols;
    }
    if (!source || !mount) continue;
    if (skip.has(source) || source.startsWith("/dev/loop")) continue;
    const totalBytes = Number(size);
    const usedBytes = Number(used);
    const availBytes = Number(avail);
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) continue;
    const percentNum = Number(String(percent).replace("%", ""));
    out.push({
      source,
      mount,
      totalBytes,
      usedBytes: Number.isFinite(usedBytes) ? usedBytes : null,
      availBytes: Number.isFinite(availBytes) ? availBytes : null,
      percent: Number.isFinite(percentNum)
        ? percentNum
        : Math.round((usedBytes / totalBytes) * 100),
    });
  }
  return out;
}

function parseIpLinkJson(text) {
  try {
    const arr = JSON.parse(text);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((link) => link.ifname && link.ifname !== "lo" && link.link_type !== "loopback")
      .map((link) => {
        const stats = link.stats64 || link.stats || {};
        return {
          name: String(link.ifname || ""),
          operState: String(link.operstate || "unknown").toLowerCase(),
          adminState: Array.isArray(link.flags) && link.flags.includes("UP") ? "up" : "down",
          mac: link.address || "",
          mtu: Number.isFinite(link.mtu) ? link.mtu : null,
          rxBytes: Number(stats.rx?.bytes ?? stats.rx_bytes ?? 0),
          txBytes: Number(stats.tx?.bytes ?? stats.tx_bytes ?? 0),
          rxErrors: Number(stats.rx?.errors ?? stats.rx_errors ?? 0),
          txErrors: Number(stats.tx?.errors ?? stats.tx_errors ?? 0),
        };
      });
  } catch {
    return [];
  }
}

function parseIpAddrJson(text) {
  try {
    const arr = JSON.parse(text);
    if (!Array.isArray(arr)) return {};
    const map = {};
    for (const link of arr) {
      const name = String(link.ifname || "");
      if (!name) continue;
      const v4 = (link.addr_info || [])
        .filter((a) => a.family === "inet")
        .map((a) => `${a.local}/${a.prefixlen}`);
      map[name] = v4;
    }
    return map;
  } catch {
    return {};
  }
}

/** Seconds of uptime → "N days, HH hours, MM minutes". */
function formatUptime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3_600);
  const m = Math.floor((seconds % 3_600) / 60);
  const parts = [];
  if (d) parts.push(`${d} day${d === 1 ? "" : "s"}`);
  parts.push(`${h} hour${h === 1 ? "" : "s"}`);
  parts.push(`${m} minute${m === 1 ? "" : "s"}`);
  return parts.join(", ");
}

async function collectInventory(device) {
  const creds = resolveCreds(device);
  if (!creds) {
    return { reachable: false, error: "SSH credentials unavailable", collectedAt: new Date().toISOString() };
  }

  let ssh;
  try {
    ssh = await getConnection(creds);
  } catch (err) {
    return {
      reachable: false,
      error: `SSH connect failed: ${err?.message || err}`,
      collectedAt: new Date().toISOString(),
    };
  }

  const [
    unameA,
    unameR,
    hostctl,
    osRelease,
    uptimeSec,
    meminfoRaw,
    lscpuJsonRaw,
    lscpuPlainRaw,
    dfRaw,
    ipLinkRaw,
    ipAddrRaw,
    topRaw,
  ] = await Promise.all([
    safeExec(ssh, "uname -a"),
    safeExec(ssh, "uname -r"),
    safeExec(ssh, "hostnamectl"),
    safeExec(ssh, "cat /etc/os-release 2>/dev/null"),
    safeExec(ssh, "cat /proc/uptime 2>/dev/null | awk '{print $1}'"),
    safeExec(ssh, "cat /proc/meminfo"),
    safeExec(ssh, "lscpu -J 2>/dev/null || true"),
    safeExec(ssh, "lscpu 2>/dev/null || true"),
    // Prefer GNU `--output` (stable column order), fall back to POSIX df when
    // the target runs BusyBox or pre-coreutils-8.21. `parseDfOutput` handles
    // both layouts.
    safeExec(ssh, "df -PB1 --output=source,target,size,used,avail,pcent 2>/dev/null || df -PB1 2>/dev/null"),
    safeExec(ssh, "ip -j -s link 2>/dev/null"),
    safeExec(ssh, "ip -j addr 2>/dev/null"),
    safeExec(ssh, "top -bn1 | grep 'Cpu(s)' | sed 's/.*, *\\([0-9.]*\\)%* id.*/\\1/' | awk '{print 100 - $1}'"),
  ]);

  const memInfo = parseMeminfo(meminfoRaw);
  const cpuJson = parseLscpuJson(lscpuJsonRaw);
  const cpuPlain = parseLscpuPlain(lscpuPlainRaw);
  const cpu = { ...cpuPlain, ...cpuJson };

  const osName =
    firstLineAfter(osRelease, "PRETTY_NAME")?.replace(/^"|"$/g, "") ||
    firstLineAfter(hostctl, "Operating System") ||
    "";

  const kernel = unameR.trim() || firstLineAfter(hostctl, "Kernel") || "";
  const arch =
    cpu["Architecture"] ||
    (unameA.split(/\s+/)[11] || "").trim() ||
    "";

  const hostname = firstLineAfter(hostctl, "Static hostname") || "";
  const uptimeNum = Number(String(uptimeSec).trim());
  const uptimeHuman = formatUptime(uptimeNum);

  const memTotal = Number(memInfo.MemTotal || 0);
  const memAvail = Number(memInfo.MemAvailable || 0);
  const memUsed = memTotal && memAvail ? memTotal - memAvail : null;
  const memPercent =
    memTotal && memUsed != null ? Math.max(0, Math.min(100, Math.round((memUsed / memTotal) * 100))) : null;

  const partitions = parseDfOutput(dfRaw);
  const totalDisk = partitions.reduce((acc, p) => acc + (p.totalBytes || 0), 0);
  const usedDisk = partitions.reduce((acc, p) => acc + (p.usedBytes || 0), 0);
  const storagePercent =
    totalDisk > 0 ? Math.max(0, Math.min(100, Math.round((usedDisk / totalDisk) * 100))) : null;

  const interfaces = parseIpLinkJson(ipLinkRaw);
  const ipv4ByIface = parseIpAddrJson(ipAddrRaw);
  interfaces.forEach((iface) => {
    iface.ipv4 = ipv4ByIface[iface.name] || [];
  });

  const cpuUsageRaw = parseFloat(topRaw);
  const cpuUsage = Number.isFinite(cpuUsageRaw) ? Math.max(0, Math.min(100, cpuUsageRaw)) : null;

  // Persist per-interface counter snapshots so the Network tab can render
  // traffic history. We store one doc per interface per poll; rates are
  // computed by successive-delta at read time (see `/iface-history`). This
  // is cheap even for 30-second polls (a handful of docs per device per
  // minute), and mirrors how the switch pollers already persist rates.
  const deviceName = device?.name || device?.id || creds.host;
  interfaces.forEach((iface) => {
    writeMetric({
      type: "device_iface",
      source: deviceName,
      target: iface.name,
      status: iface.operState === "up" ? "ok" : "down",
      numeric: Number.isFinite(iface.rxBytes) ? iface.rxBytes : null,
      unit: "bytes",
      extra: {
        rxBytes: iface.rxBytes,
        txBytes: iface.txBytes,
        rxErrors: iface.rxErrors,
        txErrors: iface.txErrors,
        operState: iface.operState,
        mac: iface.mac,
      },
    });
  });

  // "3 vCPUs", "32 physical - AuthenticAMD" (matches the reference screenshot)
  const sockets = Number(cpu["Socket(s)"] || 0) || null;
  const coresPerSocket = Number(cpu["Core(s) per socket"] || 0) || null;
  const threadsPerCore = Number(cpu["Thread(s) per core"] || 0) || null;
  const logicalCpus = Number(cpu["CPU(s)"] || 0) || null;
  const physicalCpus =
    sockets && coresPerSocket ? sockets * coresPerSocket : null;

  return {
    reachable: true,
    collectedAt: new Date().toISOString(),
    host: creds.host,
    hostname,
    uptime: { seconds: Number.isFinite(uptimeNum) ? uptimeNum : null, human: uptimeHuman },
    os: { name: osName, arch, kernel, virt: firstLineAfter(hostctl, "Virtualization") || cpu["Hypervisor vendor"] || "" },
    cpu: {
      model: cpu["Model name"] || "",
      vendor: cpu["Vendor ID"] || "",
      architecture: arch,
      cpuMhz: cpu["CPU max MHz"] || cpu["CPU MHz"] || "",
      sockets,
      coresPerSocket,
      threadsPerCore,
      logicalCpus,
      physicalCpus,
      virtualization: cpu["Virtualization"] || cpu["Hypervisor vendor"] || "",
      caches: {
        l1d: cpu["L1d cache"] || "",
        l1i: cpu["L1i cache"] || "",
        l2: cpu["L2 cache"] || "",
        l3: cpu["L3 cache"] || "",
      },
      usagePercent: cpuUsage,
    },
    memory: {
      totalBytes: memTotal || null,
      availBytes: memAvail || null,
      usedBytes: memUsed,
      percent: memPercent,
    },
    storage: {
      totalBytes: totalDisk || null,
      usedBytes: usedDisk || null,
      percent: storagePercent,
      partitions,
    },
    interfaces,
  };
}

/** Public API — returns a cached snapshot, refreshing in the background as
 *  needed. `force=true` skips the cache and awaits a fresh collect. */
export async function getDeviceInventory(device, { force = false } = {}) {
  const key = device?.id || device?.os?.host || device?.name;
  if (!key) return null;
  const now = Date.now();
  const cached = inventoryCache.get(key);
  if (!force && cached && now - cached.ts < CACHE_TTL_MS) {
    return cached.snapshot;
  }

  if (inflight.has(key) && !force) {
    return inflight.get(key);
  }

  const promise = collectInventory(device)
    .then((snapshot) => {
      inventoryCache.set(key, { ts: Date.now(), snapshot });
      inflight.delete(key);
      return snapshot;
    })
    .catch((err) => {
      inflight.delete(key);
      throw err;
    });

  inflight.set(key, promise);
  return promise;
}

/** Evict an entry so the next request does a fresh collect. */
export function invalidateDeviceInventory(deviceId) {
  inventoryCache.delete(deviceId);
}

/**
 * Lightweight discovery probe — used by Configuration → Devices when the
 * operator picks the "Partitions" or "Network Ports" virtual sensors and needs
 * to pick *which* targets to monitor on this specific box. Returns just the
 * mountpoint list and the interface list, no counters, no metrics writes.
 * Accepts raw SSH credentials so unsaved/new devices can also be probed.
 */
export async function probeOsTargets({ host, username, password, port = 22 }) {
  if (!host || !username || !password) {
    throw new Error("host, username and password are required to probe targets");
  }
  const ssh = new NodeSSH();
  try {
    await ssh.connect({
      host,
      username,
      password,
      port: Number(port) || 22,
      tryKeyboard: true,
      readyTimeout: CONNECT_TIMEOUT_MS,
    });
    const [dfRaw, ipLinkRaw] = await Promise.all([
      safeExec(ssh, "df -PB1 --output=source,target,size,used,avail,pcent 2>/dev/null || df -PB1 2>/dev/null"),
      safeExec(ssh, "ip -j -s link 2>/dev/null"),
    ]);
    const partitions = parseDfOutput(dfRaw).map((p) => ({
      source: p.source,
      mount: p.mount,
      totalBytes: p.totalBytes,
      usedBytes: p.usedBytes,
      percent: p.percent,
    }));
    const interfaces = parseIpLinkJson(ipLinkRaw).map((i) => ({
      name: i.name,
      operState: i.operState,
      mac: i.mac,
      mtu: i.mtu,
    }));
    return { reachable: true, partitions, interfaces };
  } finally {
    try { ssh.dispose(); } catch { /* noop */ }
  }
}
