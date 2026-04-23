import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import io from "socket.io-client";
import {
  HiComputerDesktop,
  HiShieldCheck,
  HiNoSymbol,
  HiBellAlert,
  HiExclamationTriangle,
  HiCpuChip,
  HiServerStack,
  HiCircleStack,
  HiGlobeAlt,
  HiSignal,
  HiChevronDown,
  HiArrowPath,
  HiArrowTopRightOnSquare,
  HiBolt,
  HiCloud,
} from "react-icons/hi2";
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  BarChart,
  Bar,
  LineChart,
  Line,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RTooltip,
  Legend,
} from "recharts";
import { useApiBaseUrl, useApiConfig } from "../contexts/ApiConfigContext";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";

/* ─── singleton socket ─────────────────────────────────────────────────── */
let dashboardSocket = null;
function getSocket(apiUrl) {
  if (!dashboardSocket) dashboardSocket = io(apiUrl || runtimeApiUrl());
  return dashboardSocket;
}

/* ─── time windows ─────────────────────────────────────────────────────── */
const TIME_WINDOWS = [
  { id: "30m", label: "Last 30 minutes", ms: 30 * 60 * 1000 },
  { id: "1h", label: "Last 1 hour", ms: 60 * 60 * 1000 },
  { id: "24h", label: "Last 24 hours", ms: 24 * 60 * 60 * 1000 },
  { id: "7d", label: "Last 7 days", ms: 7 * 24 * 60 * 60 * 1000 },
  { id: "30d", label: "Last 30 days", ms: 30 * 24 * 60 * 60 * 1000 },
];

/* ─── visual palette — matched to DevicesPage ──────────────────────────── */
const COLORS = {
  ok: "#B5D510",        // device-module green
  warning: "#FFCC00",   // device-module yellow
  down: "#D8251B",      // device-module red
  info: "#3b82f6",
  accent: "#14b8a6",
  accent2: "#ec4899",
  accent3: "#a855f7",
  accent4: "#f59e0b",
};

/* ─── helpers ──────────────────────────────────────────────────────────── */
function parseNumeric(v) {
  if (v == null) return null;
  const m = String(v).match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function timeAgo(date) {
  if (!date) return "—";
  const diff = Math.max(0, Date.now() - date.getTime());
  const s = Math.floor(diff / 1000);
  if (s < 30) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

/* ─── component ────────────────────────────────────────────────────────── */
export default function Dashboard() {
  const apiBaseUrl = useApiBaseUrl();
  const { apiUrl, ready } = useApiConfig();

  // ── live data state (socket-driven) ───────────────────────────────────
  const [probeData, setProbeData] = useState([]); // probes + logstash rows
  const [sensorDevices, setSensorDevices] = useState([]); // devices-data payloads
  const [switches, setSwitches] = useState([]);
  const [services, setServices] = useState([]);

  // ── REST-driven state ─────────────────────────────────────────────────
  const [alarms, setAlarms] = useState([]);
  const [configuredDevices, setConfiguredDevices] = useState([]); // /devices list
  const [metricsByDevice, setMetricsByDevice] = useState({ cpu: {}, memory: {}, disk: {} });
  const [windowId, setWindowId] = useState("30m");
  const [windowMenuOpen, setWindowMenuOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [lastRefreshed, setLastRefreshed] = useState(null);
  const [, setNowTick] = useState(Date.now());
  const windowBtnRef = useRef(null);

  const currentWindow = TIME_WINDOWS.find((w) => w.id === windowId) || TIME_WINDOWS[0];

  /* ── socket subscriptions ─────────────────────────────────────────────── */
  useEffect(() => {
    if (!ready) return undefined;
    const socket = getSocket(apiUrl);
    const onProbe = (p) => setProbeData(Array.isArray(p) ? p : []);
    const onDevices = (p) => setSensorDevices(Array.isArray(p) ? p : []);
    const onSwitches = (p) => setSwitches(Array.isArray(p) ? p : []);
    const onServices = (p) => setServices(Array.isArray(p) ? p : []);
    socket.on("probeData", onProbe);
    socket.on("devices-data", onDevices);
    socket.on("switches-data", onSwitches);
    socket.on("servicesStatus", onServices);
    return () => {
      socket.off("probeData", onProbe);
      socket.off("devices-data", onDevices);
      socket.off("switches-data", onSwitches);
      socket.off("servicesStatus", onServices);
    };
  }, [apiUrl, ready]);

  /* ── REST fetches: one-shot snapshot + alarms + CPU/RAM/Disk trend ──── */
  const fetchSnapshot = useCallback(async () => {
    try {
      const [logRes, devRes] = await Promise.all([
        fetch(`${apiBaseUrl}/log-data`),
        fetch(`${apiBaseUrl}/devices`),
      ]);
      if (logRes.ok) {
        const data = await logRes.json();
        setProbeData((prev) => (prev.length ? prev : Array.isArray(data) ? data : []));
      }
      if (devRes.ok) {
        const data = await devRes.json();
        setConfiguredDevices(Array.isArray(data?.devices) ? data.devices : []);
      }
    } catch {
      /* non-fatal — sockets still fill in data */
    }
  }, [apiBaseUrl]);

  const fetchAlarms = useCallback(
    async (windowMs) => {
      try {
        const fromIso = new Date(Date.now() - windowMs).toISOString();
        const toIso = new Date().toISOString();
        const params = new URLSearchParams({ from: fromIso, to: toIso, size: "2000" });
        const res = await fetch(`${apiBaseUrl}/alarms?${params}`);
        if (!res.ok) return;
        const data = await res.json();
        setAlarms(Array.isArray(data?.alarms) ? data.alarms : []);
      } catch {
        setAlarms([]);
      }
    },
    [apiBaseUrl]
  );

  const fetchMetrics = useCallback(
    async (devList, windowMs) => {
      const fromIso = new Date(Date.now() - windowMs).toISOString();
      const toIso = new Date().toISOString();
      const targets = ["cpu", "memory", "disk"];
      const out = { cpu: {}, memory: {}, disk: {} };
      await Promise.all(
        targets.flatMap((target) =>
          devList.map(async (d) => {
            try {
              const params = new URLSearchParams({
                target,
                from: fromIso,
                to: toIso,
                size: "1000",
              });
              const res = await fetch(
                `${apiBaseUrl}/devices/${encodeURIComponent(d.id)}/metrics?${params}`
              );
              if (!res.ok) return;
              const data = await res.json();
              out[target][d.id] = Array.isArray(data?.points) ? data.points : [];
            } catch {
              out[target][d.id] = [];
            }
          })
        )
      );
      setMetricsByDevice(out);
    },
    [apiBaseUrl]
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    await fetchSnapshot();
    // fetchMetrics needs a device list; fetch a fresh one here so the trend
    // chart never renders against a stale set.
    try {
      const res = await fetch(`${apiBaseUrl}/devices`);
      const data = res.ok ? await res.json() : { devices: [] };
      const devList = Array.isArray(data?.devices) ? data.devices : [];
      setConfiguredDevices(devList);
      await Promise.all([
        fetchAlarms(currentWindow.ms),
        fetchMetrics(devList, currentWindow.ms),
      ]);
    } catch {
      /* ignore */
    }
    setLastRefreshed(new Date());
    setLoading(false);
  }, [apiBaseUrl, currentWindow.ms, fetchAlarms, fetchMetrics, fetchSnapshot]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Auto-refresh the alarms + metric trends every 60 s without flicker.
  useEffect(() => {
    const id = setInterval(() => {
      fetchAlarms(currentWindow.ms);
      if (configuredDevices.length) fetchMetrics(configuredDevices, currentWindow.ms);
      setLastRefreshed(new Date());
    }, 60_000);
    return () => clearInterval(id);
  }, [fetchAlarms, fetchMetrics, currentWindow.ms, configuredDevices]);

  // Tick for the "last refreshed" label.
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  // Close window dropdown on outside click.
  useEffect(() => {
    if (!windowMenuOpen) return;
    const onDocClick = (e) => {
      if (windowBtnRef.current && !windowBtnRef.current.contains(e.target)) {
        setWindowMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [windowMenuOpen]);

  /* ── derived: device summary ──────────────────────────────────────────── */
  const deviceSummary = useMemo(() => {
    const total = probeData.length;
    const active = probeData.filter((d) => d.status === "Active").length;
    const inactive = total - active;
    return { total, active, inactive };
  }, [probeData]);

  /* ── derived: alarm summary ───────────────────────────────────────────── */
  const alarmSummary = useMemo(() => {
    let critical = 0;
    let warning = 0;
    for (const a of alarms) {
      const sev = String(a.severity || "").toLowerCase();
      if (sev === "critical") critical += 1;
      else if (sev === "warning") warning += 1;
    }
    return { total: alarms.length, critical, warning };
  }, [alarms]);

  /* ── derived: service-status rollup (Probe / Recon / MT) ──────────────── */
  const serviceRollup = useMemo(() => {
    const probes = probeData.filter((d) => !d.isLogstash);
    const mts = probeData.filter((d) => d.isLogstash);
    const probeActive = probes.filter((d) => d.services?.probe === "Active").length;
    const reconActive = probes.filter((d) => d.services?.recon === "Active").length;
    const mtActive = mts.filter((d) => d.status === "Active").length;
    return {
      probe: { total: probes.length, active: probeActive },
      recon: { total: probes.length, active: reconActive },
      mt: { total: mts.length, active: mtActive },
    };
  }, [probeData]);

  /* ── derived: sensor rollup (device sensors + switches + services) ──── */
  const sensorRollup = useMemo(() => {
    let ok = 0;
    let warning = 0;
    let down = 0;
    for (const d of sensorDevices) {
      for (const s of d.osSensors || []) {
        if (s.status === "ok") ok += 1;
        else if (s.status === "warning") warning += 1;
        else if (s.status === "down" || s.status === "critical") down += 1;
      }
      for (const s of d.iloSensors || []) {
        if (s.status === "ok") ok += 1;
        else if (s.status === "warning") warning += 1;
        else if (s.status === "down" || s.status === "critical") down += 1;
      }
    }
    for (const sw of switches) {
      if (sw.status === "ok") ok += 1;
      else if (sw.status === "warning") warning += 1;
      else if (sw.status === "critical") down += 1;
    }
    for (const entry of services) {
      for (const v of Object.values(entry.services || {})) {
        const lower = String(v).toLowerCase();
        if (lower === "active" || lower === "up" || lower === "running") ok += 1;
        else down += 1;
      }
    }
    return { ok, warning, down, total: ok + warning + down };
  }, [sensorDevices, switches, services]);

  /* ── derived: chart data ──────────────────────────────────────────────── */
  const devicePieData = useMemo(
    () => [
      { name: "Active", value: deviceSummary.active, color: COLORS.ok },
      { name: "Inactive", value: deviceSummary.inactive, color: COLORS.down },
    ],
    [deviceSummary]
  );

  const alarmSeverityBar = useMemo(
    () => [
      { severity: "Critical", value: alarmSummary.critical, color: COLORS.down },
      { severity: "Warning", value: alarmSummary.warning, color: COLORS.warning },
    ],
    [alarmSummary]
  );

  // Latest CPU / RAM / Disk reading per configured device — used for the
  // bottom bar chart + "Top N" insight tables.
  const latestResource = useMemo(() => {
    const rows = configuredDevices.map((d) => {
      const latest = (arr) => {
        if (!arr?.length) return null;
        const v = arr[arr.length - 1];
        return v?.value ?? null;
      };
      return {
        id: d.id,
        device: d.name || d.id,
        host: d.os?.host || "",
        cpu: latest(metricsByDevice.cpu?.[d.id]),
        memory: latest(metricsByDevice.memory?.[d.id]),
        disk: latest(metricsByDevice.disk?.[d.id]),
      };
    });
    return rows;
  }, [configuredDevices, metricsByDevice]);

  const resourceAverages = useMemo(() => {
    const avg = (key) => {
      const nums = latestResource.map((r) => r[key]).filter((v) => Number.isFinite(v));
      if (!nums.length) return null;
      return nums.reduce((a, b) => a + b, 0) / nums.length;
    };
    return { cpu: avg("cpu"), memory: avg("memory"), disk: avg("disk") };
  }, [latestResource]);

  const resourceBar = useMemo(() => {
    // Top 8 devices by combined load (for a readable bar chart).
    return [...latestResource]
      .map((r) => ({
        ...r,
        combined:
          (Number.isFinite(r.cpu) ? r.cpu : 0) +
          (Number.isFinite(r.memory) ? r.memory : 0) +
          (Number.isFinite(r.disk) ? r.disk : 0),
      }))
      .sort((a, b) => b.combined - a.combined)
      .slice(0, 8)
      .map((r) => ({
        name: r.device,
        CPU: Number.isFinite(r.cpu) ? Number(r.cpu.toFixed(1)) : 0,
        RAM: Number.isFinite(r.memory) ? Number(r.memory.toFixed(1)) : 0,
        Disk: Number.isFinite(r.disk) ? Number(r.disk.toFixed(1)) : 0,
      }));
  }, [latestResource]);

  // Aggregate CPU trend over the window — mean across devices per bucket.
  const cpuTrend = useMemo(() => {
    const series = metricsByDevice.cpu || {};
    const merged = new Map();
    for (const [, pts] of Object.entries(series)) {
      for (const p of pts) {
        const ts = new Date(p.ts).getTime();
        if (!Number.isFinite(ts)) continue;
        const key = Math.floor(ts / 60_000) * 60_000; // 1-min bucket
        if (!merged.has(key)) merged.set(key, { ts: key, sum: 0, count: 0 });
        if (Number.isFinite(p.value)) {
          const b = merged.get(key);
          b.sum += p.value;
          b.count += 1;
        }
      }
    }
    return [...merged.values()]
      .sort((a, b) => a.ts - b.ts)
      .map((b) => ({ ts: b.ts, avg: b.count ? b.sum / b.count : 0 }));
  }, [metricsByDevice.cpu]);

  // Network: per-probe bandwidth (current snapshot) for the area chart.
  const networkSnapshot = useMemo(() => {
    return probeData
      .filter((d) => !d.isLogstash)
      .map((d) => ({
        name: d.hostname && d.hostname !== "Unknown" ? d.hostname : d.ip,
        bandwidth: parseNumeric(d.total) || 0,
      }))
      .sort((a, b) => b.bandwidth - a.bandwidth)
      .slice(0, 10);
  }, [probeData]);

  /* ── derived: detail tables ───────────────────────────────────────────── */
  const topLoad = useMemo(
    () =>
      [...latestResource]
        .filter((r) => Number.isFinite(r.cpu) || Number.isFinite(r.memory) || Number.isFinite(r.disk))
        .sort((a, b) => {
          const ax = Math.max(a.cpu ?? 0, a.memory ?? 0, a.disk ?? 0);
          const bx = Math.max(b.cpu ?? 0, b.memory ?? 0, b.disk ?? 0);
          return bx - ax;
        })
        .slice(0, 5),
    [latestResource]
  );

  const recentAlarms = useMemo(() => {
    return [...alarms]
      .sort((a, b) => (b.timestamp || "").localeCompare(a.timestamp || ""))
      .slice(0, 6);
  }, [alarms]);

  const inactiveDevices = useMemo(
    () => probeData.filter((d) => d.status !== "Active").slice(0, 6),
    [probeData]
  );

  /* ── render ──────────────────────────────────────────────────────────── */
  return (
    <div className="p-4 sm:p-6 w-full max-w-full bg-gray-100 dark:bg-gray-900 min-h-full">
      {/* ── Title row (DevicesPage pattern) ───────────────────────────── */}
      <div className="mb-6 flex justify-between items-end flex-wrap gap-3">
        <div>
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            <HiBolt className="w-5 h-5 text-theme" />
            System Overview
          </h2>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Real-time status across devices, probes, services, and alarms.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {/* Time window dropdown */}
          <div className="relative" ref={windowBtnRef}>
            <button
              type="button"
              onClick={() => setWindowMenuOpen((o) => !o)}
              className="flex items-start gap-2 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-1.5 text-sm text-gray-800 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-700"
            >
              <div className="text-left leading-tight">
                <div className="font-medium">{currentWindow.label}</div>
                <div className="text-[10px] text-gray-500 dark:text-gray-400">
                  refreshed {timeAgo(lastRefreshed)}
                </div>
              </div>
              <HiChevronDown className="mt-1 w-4 h-4 text-gray-500 dark:text-gray-400" />
            </button>
            {windowMenuOpen && (
              <div className="absolute right-0 mt-1 z-20 w-48 rounded-md border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 shadow-lg py-1">
                {TIME_WINDOWS.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    onClick={() => {
                      setWindowId(w.id);
                      setWindowMenuOpen(false);
                    }}
                    className={
                      "w-full text-left px-3 py-1.5 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 " +
                      (w.id === windowId
                        ? "text-theme font-medium"
                        : "text-gray-700 dark:text-gray-200")
                    }
                  >
                    {w.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={refresh}
            title="Refresh now"
            className="p-2 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700"
          >
            <HiArrowPath className={"w-4 h-4 " + (loading ? "animate-spin" : "")} />
          </button>
          <div className="text-[10px] uppercase tracking-widest text-blue-500 font-bold flex items-center gap-2 bg-blue-50 dark:bg-blue-900/10 px-3 py-1 rounded-full border border-blue-100 dark:border-blue-900/20">
            {probeData.length + sensorDevices.length > 0 ? (
              <>
                <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse"></span>
                Live
              </>
            ) : (
              <span className="text-gray-400">Waiting for data…</span>
            )}
          </div>
        </div>
      </div>

      {/* ── Top section: Summary cards ────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
        <SummaryCard
          title="Total Devices"
          count={deviceSummary.total}
          icon={HiComputerDesktop}
          colorClass="text-blue-600 dark:text-blue-400"
          borderClass="border-blue-500"
          href="/table"
        />
        <SummaryCard
          title="Active Devices"
          count={deviceSummary.active}
          icon={HiShieldCheck}
          colorClass="text-green-600 dark:text-green-400"
          borderClass="border-green-500"
          href="/table"
        />
        <SummaryCard
          title="Inactive Devices"
          count={deviceSummary.inactive}
          icon={HiNoSymbol}
          colorClass="text-red-600 dark:text-red-400"
          borderClass="border-red-500"
          href="/table"
        />
        <SummaryCard
          title="Active Alarms"
          count={alarmSummary.total}
          subtitle={`${alarmSummary.critical} critical · ${alarmSummary.warning} warning`}
          icon={HiBellAlert}
          colorClass="text-yellow-600 dark:text-yellow-400"
          borderClass="border-yellow-500"
          href="/alarms"
        />
      </div>

      {/* Secondary row: service rollups */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
        <ServiceRollupCard
          title="Probe"
          icon={HiSignal}
          active={serviceRollup.probe.active}
          total={serviceRollup.probe.total}
          href="/table"
        />
        <ServiceRollupCard
          title="Recon"
          icon={HiCloud}
          active={serviceRollup.recon.active}
          total={serviceRollup.recon.total}
          href="/table"
        />
        <ServiceRollupCard
          title="Message Transport"
          icon={HiServerStack}
          active={serviceRollup.mt.active}
          total={serviceRollup.mt.total}
          href="/logstash-file-count"
        />
      </div>

      {/* ── Middle section: charts ────────────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-6">
        <ChartCard
          title="Device Status"
          subtitle="Active vs Inactive (live)"
          href="/table"
        >
          {deviceSummary.total === 0 ? (
            <EmptyChart />
          ) : (
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie
                  data={devicePieData}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={55}
                  outerRadius={85}
                  paddingAngle={2}
                  label={({ name, value }) => `${name}: ${value}`}
                  labelLine={false}
                >
                  {devicePieData.map((e) => (
                    <Cell key={e.name} fill={e.color} />
                  ))}
                </Pie>
                <RTooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ color: "#94a3b8", fontSize: 12 }} />
              </PieChart>
            </ResponsiveContainer>
          )}
        </ChartCard>

        <ChartCard
          title="Alarms by Severity"
          subtitle={currentWindow.label}
          href="/alarms"
        >
          {alarmSummary.total === 0 ? (
            <EmptyChart label="No alarms in window." />
          ) : (
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={alarmSeverityBar}>
                <CartesianGrid stroke="#1e293b" />
                <XAxis dataKey="severity" tick={{ fill: "#94a3b8", fontSize: 11 }} />
                <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} allowDecimals={false} />
                <RTooltip contentStyle={tooltipStyle} />
                <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                  {alarmSeverityBar.map((e) => (
                    <Cell key={e.severity} fill={e.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
        </ChartCard>

        <ChartCard
          title="Sensor Health"
          subtitle="OS + iLO + switch ports + services"
          href="/devices"
        >
          {sensorRollup.total === 0 ? (
            <EmptyChart label="Waiting for sensor data…" />
          ) : (
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie
                  data={[
                    { name: "OK", value: sensorRollup.ok, color: COLORS.ok },
                    { name: "Warning", value: sensorRollup.warning, color: COLORS.warning },
                    { name: "Down", value: sensorRollup.down, color: COLORS.down },
                  ].filter((e) => e.value > 0)}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={55}
                  outerRadius={85}
                  paddingAngle={2}
                  labelLine={false}
                  label={({ name, value }) => `${name}: ${value}`}
                >
                  {[COLORS.ok, COLORS.warning, COLORS.down].map((c, i) => (
                    <Cell key={i} fill={c} />
                  ))}
                </Pie>
                <RTooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ color: "#94a3b8", fontSize: 12 }} />
              </PieChart>
            </ResponsiveContainer>
          )}
        </ChartCard>
      </div>

      {/* Resource utilization bar + CPU trend */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-6">
        <ChartCard
          title="Resource Utilization"
          subtitle="Latest CPU / RAM / Disk per device (top 8)"
          href="/devices"
          extraHeader={
            <div className="flex items-center gap-3 text-[11px] text-gray-500 dark:text-gray-400">
              <span className="inline-flex items-center gap-1">
                <HiCpuChip className="w-3.5 h-3.5 text-teal-400" />
                avg {fmtPct(resourceAverages.cpu)}
              </span>
              <span className="inline-flex items-center gap-1">
                <HiServerStack className="w-3.5 h-3.5 text-pink-400" />
                avg {fmtPct(resourceAverages.memory)}
              </span>
              <span className="inline-flex items-center gap-1">
                <HiCircleStack className="w-3.5 h-3.5 text-amber-400" />
                avg {fmtPct(resourceAverages.disk)}
              </span>
            </div>
          }
        >
          {resourceBar.length === 0 ? (
            <EmptyChart label="No metrics available yet." />
          ) : (
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={resourceBar}>
                <CartesianGrid stroke="#1e293b" />
                <XAxis
                  dataKey="name"
                  tick={{ fill: "#94a3b8", fontSize: 10 }}
                  interval={0}
                  angle={-18}
                  height={50}
                />
                <YAxis
                  tick={{ fill: "#94a3b8", fontSize: 11 }}
                  unit="%"
                  domain={[0, 100]}
                />
                <RTooltip
                  contentStyle={tooltipStyle}
                  formatter={(v) => `${Number(v).toFixed(1)}%`}
                />
                <Legend wrapperStyle={{ color: "#94a3b8", fontSize: 12 }} />
                <Bar dataKey="CPU" fill={COLORS.accent} radius={[3, 3, 0, 0]} />
                <Bar dataKey="RAM" fill={COLORS.accent2} radius={[3, 3, 0, 0]} />
                <Bar dataKey="Disk" fill={COLORS.accent4} radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </ChartCard>

        <ChartCard
          title="CPU Utilization Trend"
          subtitle={`Mean across all devices · ${currentWindow.label}`}
          href="/reports"
        >
          {cpuTrend.length === 0 ? (
            <EmptyChart label="No historical CPU samples yet." />
          ) : (
            <ResponsiveContainer width="100%" height={260}>
              <LineChart data={cpuTrend}>
                <CartesianGrid stroke="#1e293b" />
                <XAxis
                  dataKey="ts"
                  type="number"
                  domain={["dataMin", "dataMax"]}
                  tickFormatter={(v) => new Date(v).toLocaleTimeString()}
                  tick={{ fill: "#94a3b8", fontSize: 10 }}
                />
                <YAxis
                  tick={{ fill: "#94a3b8", fontSize: 11 }}
                  unit="%"
                  domain={[0, 100]}
                />
                <RTooltip
                  contentStyle={tooltipStyle}
                  labelFormatter={(v) => new Date(v).toLocaleString()}
                  formatter={(v) => `${Number(v).toFixed(1)}%`}
                />
                <Line
                  type="monotone"
                  dataKey="avg"
                  stroke={COLORS.accent}
                  strokeWidth={2}
                  dot={false}
                  name="Avg CPU"
                />
              </LineChart>
            </ResponsiveContainer>
          )}
        </ChartCard>
      </div>

      {/* Network traffic area */}
      <div className="grid grid-cols-1 gap-4 mb-6">
        <ChartCard
          title="Network Traffic"
          subtitle="Per-probe bandwidth at last snapshot (top 10 Kbps)"
          href="/table"
        >
          {networkSnapshot.length === 0 ? (
            <EmptyChart label="No probes reporting bandwidth." />
          ) : (
            <ResponsiveContainer width="100%" height={240}>
              <AreaChart data={networkSnapshot}>
                <defs>
                  <linearGradient id="bwFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={COLORS.accent} stopOpacity={0.7} />
                    <stop offset="100%" stopColor={COLORS.accent} stopOpacity={0.05} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#1e293b" />
                <XAxis
                  dataKey="name"
                  tick={{ fill: "#94a3b8", fontSize: 10 }}
                  interval={0}
                  angle={-15}
                  height={50}
                />
                <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} unit=" Kbps" />
                <RTooltip
                  contentStyle={tooltipStyle}
                  formatter={(v) => `${Number(v).toFixed(2)} Kbps`}
                />
                <Area
                  type="monotone"
                  dataKey="bandwidth"
                  stroke={COLORS.accent}
                  fill="url(#bwFill)"
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </ChartCard>
      </div>

      {/* ── Bottom section: detailed insights ─────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <InsightCard
          title="Top Resource Consumers"
          subtitle="Max of CPU / RAM / Disk"
          icon={HiBolt}
          href="/devices"
        >
          {topLoad.length === 0 ? (
            <EmptyList label="No metrics yet." />
          ) : (
            <ul className="divide-y divide-gray-200 dark:divide-gray-700">
              {topLoad.map((r) => (
                <li key={r.id} className="py-2 flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                      {r.device}
                    </div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate font-mono">
                      {r.host}
                    </div>
                  </div>
                  <MiniGauge label="CPU" value={r.cpu} />
                  <MiniGauge label="RAM" value={r.memory} />
                  <MiniGauge label="Disk" value={r.disk} />
                </li>
              ))}
            </ul>
          )}
        </InsightCard>

        <InsightCard
          title="Recent Alarms"
          subtitle={`${alarmSummary.total} in ${currentWindow.label.toLowerCase()}`}
          icon={HiExclamationTriangle}
          href="/alarms"
        >
          {recentAlarms.length === 0 ? (
            <EmptyList label="No alarms in the selected window." />
          ) : (
            <ul className="divide-y divide-gray-200 dark:divide-gray-700">
              {recentAlarms.map((a, i) => (
                <li key={a.timestamp + "-" + i} className="py-2 flex items-start gap-3">
                  <SeverityDot severity={a.severity} />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm text-gray-900 dark:text-gray-100 truncate">
                      {a.title || a.target || a.category}
                    </div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate">
                      {a.source} · {new Date(a.timestamp).toLocaleString()}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </InsightCard>

        <InsightCard
          title="Inactive Devices"
          subtitle="Unreachable via ICMP ping"
          icon={HiNoSymbol}
          href="/table"
        >
          {inactiveDevices.length === 0 ? (
            <EmptyList label="All monitored devices are active." />
          ) : (
            <ul className="divide-y divide-gray-200 dark:divide-gray-700">
              {inactiveDevices.map((d) => (
                <li key={d.ip} className="py-2 flex items-center gap-3">
                  <HiGlobeAlt className="w-4 h-4 text-rose-500 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                      {d.hostname && d.hostname !== "Unknown" ? d.hostname : d.ip}
                    </div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate font-mono">
                      {d.ip} · {d.isLogstash ? "Message Transport" : "Probe"}
                    </div>
                  </div>
                  <StatusPill status="Inactive" />
                </li>
              ))}
            </ul>
          )}
        </InsightCard>
      </div>
    </div>
  );
}

/* ─── presentational subcomponents ─────────────────────────────────────── */

const tooltipStyle = {
  backgroundColor: "#1e293b",
  border: "1px solid #334155",
  borderRadius: "6px",
  color: "#f1f5f9",
  fontSize: "12px",
};

function fmtPct(v) {
  return Number.isFinite(v) ? `${v.toFixed(1)}%` : "—";
}

/**
 * The DevicesPage SummaryCard visual pattern — border-l-4 accent, icon in a
 * rounded-full tile. Wraps the whole thing in a <Link> so the user can
 * drill down; if no href is provided it's a plain div.
 */
function SummaryCard({ title, count, subtitle, icon: Icon, colorClass, borderClass, href }) {
  const body = (
    <div
      className={`bg-white dark:bg-gray-800 p-4 rounded-lg shadow-sm border-l-4 ${borderClass} border border-gray-200 dark:border-gray-700 ${
        href ? "cursor-pointer transition-all hover:scale-[1.02] active:scale-95" : ""
      }`}
    >
      <div className="flex items-center justify-between">
        <div>
          <p className="text-[10px] uppercase tracking-wider font-bold text-gray-500 dark:text-gray-400">
            {title}
          </p>
          <p className={`text-2xl font-bold mt-1 ${colorClass}`}>{count}</p>
          {subtitle && (
            <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">{subtitle}</p>
          )}
        </div>
        <div className={`p-2 rounded-full bg-gray-50 dark:bg-gray-700 ${colorClass}`}>
          <Icon className="w-6 h-6" />
        </div>
      </div>
    </div>
  );
  return href ? (
    <Link to={href} aria-label={`${title} — drill down`}>
      {body}
    </Link>
  ) : (
    body
  );
}

/**
 * Compact per-service rollup card. Rendered below the main summary cards so
 * operators can see Probe/Recon/MT availability at a glance without opening
 * the monitoring pages.
 */
function ServiceRollupCard({ title, icon: Icon, active, total, href }) {
  const allUp = total > 0 && active === total;
  const allDown = total > 0 && active === 0;
  const partial = total > 0 && !allUp && !allDown;
  const accent = total === 0
    ? "text-gray-400"
    : allUp
      ? "text-green-600 dark:text-green-400"
      : allDown
        ? "text-red-600 dark:text-red-400"
        : "text-yellow-600 dark:text-yellow-400";
  const border = total === 0
    ? "border-gray-400"
    : allUp
      ? "border-green-500"
      : allDown
        ? "border-red-500"
        : "border-yellow-500";
  const body = (
    <div
      className={`bg-white dark:bg-gray-800 p-3 rounded-lg shadow-sm border-l-4 ${border} border border-gray-200 dark:border-gray-700 flex items-center gap-3 ${
        href ? "cursor-pointer transition-all hover:scale-[1.01]" : ""
      }`}
    >
      <div className={`p-2 rounded-full bg-gray-50 dark:bg-gray-700 ${accent}`}>
        <Icon className="w-5 h-5" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-xs uppercase tracking-wider font-semibold text-gray-500 dark:text-gray-400">
          {title}
        </div>
        <div className="text-lg font-semibold text-gray-900 dark:text-gray-100">
          {active}
          <span className="text-sm text-gray-400 font-normal"> / {total}</span>
        </div>
        <div className="text-[11px] text-gray-500 dark:text-gray-400">
          {total === 0 ? "not configured" : allUp ? "all active" : allDown ? "all inactive" : `${total - active} inactive`}
        </div>
      </div>
      {partial && <HiExclamationTriangle className="w-4 h-4 text-yellow-500" />}
    </div>
  );
  return href ? <Link to={href}>{body}</Link> : body;
}

function ChartCard({ title, subtitle, href, extraHeader, children }) {
  return (
    <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-sm">
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/40 rounded-t-lg">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100 truncate">
            {title}
          </h3>
          {subtitle && (
            <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate">{subtitle}</p>
          )}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {extraHeader}
          {href && (
            <Link
              to={href}
              className="text-[11px] text-theme hover:underline inline-flex items-center gap-1"
              title="Open detailed view"
            >
              View
              <HiArrowTopRightOnSquare className="w-3 h-3" />
            </Link>
          )}
        </div>
      </div>
      <div className="p-4">{children}</div>
    </div>
  );
}

function InsightCard({ title, subtitle, icon: Icon, href, children }) {
  return (
    <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-sm">
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/40 rounded-t-lg">
        <div className="flex items-center gap-2 min-w-0">
          <Icon className="w-4 h-4 text-theme shrink-0" />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100 truncate">
              {title}
            </h3>
            {subtitle && (
              <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate">{subtitle}</p>
            )}
          </div>
        </div>
        {href && (
          <Link
            to={href}
            className="text-[11px] text-theme hover:underline inline-flex items-center gap-1 shrink-0"
          >
            View all
            <HiArrowTopRightOnSquare className="w-3 h-3" />
          </Link>
        )}
      </div>
      <div className="p-4">{children}</div>
    </div>
  );
}

function EmptyChart({ label = "No data available." }) {
  return (
    <div className="flex items-center justify-center h-48 text-sm text-gray-500 dark:text-gray-400 border border-dashed border-gray-300 dark:border-gray-600 rounded-md">
      {label}
    </div>
  );
}

function EmptyList({ label }) {
  return (
    <div className="py-6 text-center text-sm text-gray-500 dark:text-gray-400">{label}</div>
  );
}

/**
 * Small inline gauge used in the "Top Resource Consumers" list. Color tracks
 * the DevicesPage thresholds so the dashboard stays visually consistent with
 * the hardware sensor tiles.
 */
function MiniGauge({ label, value }) {
  if (!Number.isFinite(value)) {
    return (
      <div className="text-[10px] uppercase text-gray-400 w-10 text-center">—</div>
    );
  }
  const v = Number(value);
  const color = v > 90 ? COLORS.down : v > 75 ? COLORS.warning : COLORS.ok;
  return (
    <div className="w-12 shrink-0">
      <div className="text-[9px] uppercase font-semibold text-gray-500 dark:text-gray-400 text-center tracking-wide">
        {label}
      </div>
      <div className="h-1.5 w-full bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
        <div
          className="h-full rounded-full"
          style={{ width: `${Math.min(100, Math.max(0, v))}%`, backgroundColor: color }}
        />
      </div>
      <div className="text-[10px] text-gray-700 dark:text-gray-200 text-center mt-0.5 tabular-nums">
        {v.toFixed(0)}%
      </div>
    </div>
  );
}

function SeverityDot({ severity }) {
  const sev = String(severity || "").toLowerCase();
  const color =
    sev === "critical" ? COLORS.down : sev === "warning" ? COLORS.warning : COLORS.info;
  return (
    <span
      className="mt-1 w-2.5 h-2.5 rounded-full shrink-0"
      style={{ backgroundColor: color }}
      aria-label={sev || "info"}
    />
  );
}

function StatusPill({ status }) {
  const active = status === "Active";
  return (
    <span
      className={
        "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium leading-none shrink-0 " +
        (active ? "bg-green-500 text-white" : "bg-rose-500 text-white")
      }
    >
      {active ? "Active" : "Inactive"}
    </span>
  );
}
