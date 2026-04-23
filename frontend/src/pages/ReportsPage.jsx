import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  HiArrowPath,
  HiMagnifyingGlass,
  HiArrowDownTray,
  HiChevronDown,
  HiChartBar,
  HiChartPie,
  HiCpuChip,
  HiServerStack,
  HiCircleStack,
  HiGlobeAlt,
  HiBellAlert,
  HiShieldCheck,
  HiComputerDesktop,
  HiDocumentChartBar,
} from "react-icons/hi2";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RTooltip,
  Legend,
} from "recharts";
import { useApiBaseUrl } from "../contexts/ApiConfigContext";
import { exportGridToPdf, exportGridToCsv } from "../utils/gridExport";

/* ─── shared helpers ──────────────────────────────────────────────────── */

const QUICK_RANGES = [
  { id: "1", label: "Last 1 day", days: 1 },
  { id: "7", label: "Last 7 days", days: 7 },
  { id: "30", label: "Last 30 days", days: 30 },
  { id: "90", label: "Last 90 days", days: 90 },
  { id: "custom", label: "Custom range" },
];

function toDatetimeLocal(d) {
  const t = new Date(d);
  const pad = (n) => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(
    t.getHours()
  )}:${pad(t.getMinutes())}`;
}

function formatTs(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}, ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function timeAgo(date) {
  if (!date) return "-";
  const diff = Math.max(0, Date.now() - date.getTime());
  const s = Math.floor(diff / 1000);
  if (s < 30) return "just now";
  if (s < 60) return `${s} seconds ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/** Highlight occurrences of a query string inside plain text. */
function Highlight({ text, query }) {
  const str = text == null ? "" : String(text);
  const q = query?.trim();
  if (!q) return <>{str}</>;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = str.split(new RegExp(`(${escaped})`, "gi"));
  const lower = q.toLowerCase();
  return (
    <>
      {parts.map((part, i) =>
        part && part.toLowerCase() === lower ? (
          <mark
            key={i}
            className="rounded bg-amber-200/80 text-amber-950 px-0.5 dark:bg-amber-400/40 dark:text-amber-100"
          >
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  );
}

/** Parse a numeric value from a string like "12.5%" or "120.00 Kbps". */
function parseNumeric(v) {
  if (v == null) return null;
  const m = String(v).match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

/** Bucket ISO timestamps into fixed-size windows for time-series charts. */
function bucketByTime(points, windowMs, getTs, getValue) {
  if (!points?.length) return [];
  const buckets = new Map();
  for (const p of points) {
    const ts = new Date(getTs(p)).getTime();
    if (!Number.isFinite(ts)) continue;
    const key = Math.floor(ts / windowMs) * windowMs;
    if (!buckets.has(key)) buckets.set(key, { ts: key, count: 0, sum: 0 });
    const b = buckets.get(key);
    const v = getValue(p);
    if (Number.isFinite(v)) {
      b.sum += v;
      b.count += 1;
    } else {
      b.count += 1;
    }
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, b]) => ({
      ts: b.ts,
      label: new Date(b.ts).toLocaleString(),
      avg: b.count > 0 && b.sum > 0 ? b.sum / b.count : 0,
      count: b.count,
    }));
}

/* ─── report catalog ──────────────────────────────────────────────────── */

const REPORT_TYPES = [
  { id: "device-status", label: "Device Status", icon: HiChartPie, desc: "Active vs Inactive device distribution." },
  { id: "active-devices", label: "Active Devices", icon: HiShieldCheck, desc: "Currently reachable devices, grouped by system." },
  { id: "alarms", label: "Alarm Report", icon: HiBellAlert, desc: "Alarm volume and severity breakdown for the selected window." },
  { id: "cpu", label: "CPU Utilization", icon: HiCpuChip, desc: "CPU usage trends per monitored device." },
  { id: "ram", label: "RAM Utilization", icon: HiServerStack, desc: "Memory usage trends per monitored device." },
  { id: "disk", label: "Disk Partition", icon: HiCircleStack, desc: "Latest disk utilization per partition across all devices." },
  { id: "network", label: "Network Utilization", icon: HiGlobeAlt, desc: "Per-probe bandwidth and per-port distribution." },
];

/** recharts palette — aligned with DeviceDetailsModal for visual consistency. */
const CHART_COLORS = [
  "#14b8a6",
  "#ec4899",
  "#f59e0b",
  "#3b82f6",
  "#a855f7",
  "#22c55e",
  "#ef4444",
  "#eab308",
  "#06b6d4",
  "#d946ef",
];
const STATUS_COLORS = { Active: "#22c55e", Inactive: "#ef4444" };
const SEVERITY_COLORS = { critical: "#ef4444", warning: "#f59e0b", info: "#3b82f6" };

/* ─── component ───────────────────────────────────────────────────────── */

export default function ReportsPage() {
  const apiBaseUrl = useApiBaseUrl();

  // ── toolbar state ─────────────────────────────────────────────────────
  const [reportId, setReportId] = useState("device-status");
  const [rangeId, setRangeId] = useState("7");
  const [rangeMenuOpen, setRangeMenuOpen] = useState(false);
  const [customFrom, setCustomFrom] = useState(() =>
    toDatetimeLocal(Date.now() - 7 * 24 * 60 * 60 * 1000)
  );
  const [customTo, setCustomTo] = useState(() => toDatetimeLocal(Date.now()));
  const [search, setSearch] = useState("");
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [lastRefreshed, setLastRefreshed] = useState(null);
  const [, setNowTick] = useState(Date.now());
  const rangeBtnRef = useRef(null);
  const exportBtnRef = useRef(null);

  const currentRange = QUICK_RANGES.find((r) => r.id === rangeId) || QUICK_RANGES[1];
  const isCustom = currentRange.id === "custom";
  const currentReport = REPORT_TYPES.find((r) => r.id === reportId) || REPORT_TYPES[0];

  // ── data state ────────────────────────────────────────────────────────
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [devicesSnapshot, setDevicesSnapshot] = useState([]); // probes + MT
  const [configuredDevices, setConfiguredDevices] = useState([]); // from /devices
  const [alarms, setAlarms] = useState([]);
  const [metricSeriesByDevice, setMetricSeriesByDevice] = useState({}); // { deviceId: {target: [{ts,value,...}]} }

  // Resolve the effective [fromIso, toIso] window currently in view.
  const rangeWindow = useMemo(() => {
    if (isCustom) {
      return {
        fromIso: customFrom ? new Date(customFrom).toISOString() : null,
        toIso: customTo ? new Date(customTo).toISOString() : null,
      };
    }
    return {
      fromIso: new Date(Date.now() - currentRange.days * 24 * 60 * 60 * 1000).toISOString(),
      toIso: new Date().toISOString(),
    };
  }, [isCustom, customFrom, customTo, currentRange.days]);

  // ── fetch: shared snapshot (always needed for summary cards) ─────────
  const fetchSnapshot = useCallback(async () => {
    try {
      const [logRes, devRes] = await Promise.all([
        fetch(`${apiBaseUrl}/log-data`),
        fetch(`${apiBaseUrl}/devices`),
      ]);
      const log = logRes.ok ? await logRes.json() : [];
      const dev = devRes.ok ? await devRes.json() : { devices: [] };
      setDevicesSnapshot(Array.isArray(log) ? log : []);
      setConfiguredDevices(Array.isArray(dev?.devices) ? dev.devices : []);
    } catch (err) {
      // Non-fatal: the report UI can still render with whatever loaded.
      console.warn("Reports: snapshot fetch failed", err);
    }
  }, [apiBaseUrl]);

  // ── fetch: alarms in window (for Alarm Report + summary "active alarms") ─
  const fetchAlarms = useCallback(
    async ({ fromIso, toIso }) => {
      try {
        const params = new URLSearchParams();
        if (fromIso) params.set("from", fromIso);
        if (toIso) params.set("to", toIso);
        params.set("size", "5000");
        const res = await fetch(`${apiBaseUrl}/alarms?${params}`);
        if (!res.ok) return [];
        const data = await res.json();
        return Array.isArray(data?.alarms) ? data.alarms : [];
      } catch {
        return [];
      }
    },
    [apiBaseUrl]
  );

  // ── fetch: per-device metric series (CPU/RAM/Disk) ───────────────────
  const fetchDeviceMetrics = useCallback(
    async (deviceList, target, { fromIso, toIso }) => {
      const out = {};
      const params = new URLSearchParams({ target });
      if (fromIso) params.set("from", fromIso);
      if (toIso) params.set("to", toIso);
      params.set("size", "2000");
      await Promise.all(
        deviceList.map(async (d) => {
          try {
            const res = await fetch(
              `${apiBaseUrl}/devices/${encodeURIComponent(d.id)}/metrics?${params}`
            );
            if (!res.ok) return;
            const data = await res.json();
            out[d.id] = Array.isArray(data?.points) ? data.points : [];
          } catch {
            out[d.id] = [];
          }
        })
      );
      return out;
    },
    [apiBaseUrl]
  );

  // ── main refresh orchestrator ─────────────────────────────────────────
  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      await fetchSnapshot();
      // Alarms are always fetched so the summary card stays accurate.
      const alarmRows = await fetchAlarms(rangeWindow);
      setAlarms(alarmRows);

      // Metric series only for the reports that actually need them.
      if (reportId === "cpu" || reportId === "ram" || reportId === "disk") {
        // Best-effort: use the list we just fetched. If a race leaves us
        // without it, skip — the table will show a helpful empty state.
        const devRes = await fetch(`${apiBaseUrl}/devices`).catch(() => null);
        const data = devRes?.ok ? await devRes.json() : { devices: [] };
        const devList = Array.isArray(data?.devices) ? data.devices : [];
        const target = reportId === "cpu" ? "cpu" : reportId === "ram" ? "memory" : "disk";
        const series = await fetchDeviceMetrics(devList, target, rangeWindow);
        setMetricSeriesByDevice((prev) => ({ ...prev, [target]: series }));
      }
      setLastRefreshed(new Date());
    } catch (err) {
      setError(err.message || "Failed to load report data");
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, fetchAlarms, fetchSnapshot, fetchDeviceMetrics, rangeWindow, reportId]);

  // Auto-refresh on report / range change (except custom until Apply clicked).
  useEffect(() => {
    if (isCustom) return;
    refresh();
  }, [refresh, isCustom]);

  const applyCustomRange = () => {
    if (!customFrom || !customTo) return;
    refresh();
  };

  // Keep timeAgo label fresh.
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  // Close the range/export dropdowns on outside click.
  useEffect(() => {
    if (!rangeMenuOpen) return;
    const onDocClick = (e) => {
      if (rangeBtnRef.current && !rangeBtnRef.current.contains(e.target)) {
        setRangeMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [rangeMenuOpen]);
  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDocClick = (e) => {
      if (exportBtnRef.current && !exportBtnRef.current.contains(e.target)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [exportMenuOpen]);

  const handleReset = () => {
    setSearch("");
    setRangeId("7");
    setCustomFrom(toDatetimeLocal(Date.now() - 7 * 24 * 60 * 60 * 1000));
    setCustomTo(toDatetimeLocal(Date.now()));
    // refresh() will fire via the range effect since rangeId changed to a quick range.
  };

  /* ── summary tiles (always visible) ─────────────────────────────────── */
  const summary = useMemo(() => {
    const total = devicesSnapshot.length;
    const active = devicesSnapshot.filter((d) => d.status === "Active").length;
    const inactive = total - active;
    const activeAlarms = alarms.filter((a) => {
      const sev = String(a.severity || "").toLowerCase();
      return sev === "warning" || sev === "critical";
    }).length;
    return { total, active, inactive, activeAlarms };
  }, [devicesSnapshot, alarms]);

  /* ── per-report derived data ────────────────────────────────────────── */

  // Device-status & active-devices reports share the snapshot rows.
  const deviceRows = useMemo(
    () =>
      devicesSnapshot.map((d) => ({
        id: d.ip,
        ip: d.ip,
        hostname: d.hostname || "-",
        type: d.isLogstash ? "Message Transport" : "Probe",
        system: d.system || "default",
        status: d.status === "Active" ? "Active" : "Inactive",
        probeService: d.services?.probe || "-",
        reconService: d.services?.recon || "-",
        bandwidth: d.total || "-",
      })),
    [devicesSnapshot]
  );

  // Disk: latest metric per device × partition.
  const diskRows = useMemo(() => {
    const series = metricSeriesByDevice.disk || {};
    const rows = [];
    for (const dev of configuredDevices) {
      const points = series[dev.id] || [];
      if (points.length === 0) {
        rows.push({
          deviceId: dev.id,
          device: dev.name || dev.id,
          host: dev.os?.host || "-",
          partition: "—",
          usage: null,
          usageLabel: "—",
          status: "—",
          lastSeen: null,
        });
        continue;
      }
      // Group by partition (target looks like "Disk: /" or similar).
      const byPartition = new Map();
      for (const p of points) {
        const part = p.target || "disk";
        const existing = byPartition.get(part);
        if (!existing || new Date(p.ts).getTime() > new Date(existing.ts).getTime()) {
          byPartition.set(part, p);
        }
      }
      for (const [partition, latest] of byPartition) {
        rows.push({
          deviceId: dev.id,
          device: dev.name || dev.id,
          host: dev.os?.host || "-",
          partition: partition.replace(/^Disk:?\s*/i, "") || "—",
          usage: Number.isFinite(latest.value) ? latest.value : null,
          usageLabel:
            latest.value != null ? `${Number(latest.value).toFixed(1)}%` : "—",
          status: latest.status || "—",
          lastSeen: latest.ts,
        });
      }
    }
    return rows;
  }, [configuredDevices, metricSeriesByDevice.disk]);

  // CPU / RAM: chart-friendly series + "latest" table row per device.
  const buildTrendRows = useCallback(
    (target) => {
      const series = metricSeriesByDevice[target] || {};
      return configuredDevices.map((dev) => {
        const pts = series[dev.id] || [];
        const latest = pts[pts.length - 1];
        return {
          deviceId: dev.id,
          device: dev.name || dev.id,
          host: dev.os?.host || "-",
          latest: latest?.value ?? null,
          latestLabel:
            latest?.value != null ? `${Number(latest.value).toFixed(1)}%` : "—",
          lastSeen: latest?.ts || null,
          pointsCount: pts.length,
          points: pts,
        };
      });
    },
    [configuredDevices, metricSeriesByDevice]
  );
  const cpuRows = useMemo(() => buildTrendRows("cpu"), [buildTrendRows]);
  const ramRows = useMemo(() => buildTrendRows("memory"), [buildTrendRows]);

  // Network: per-probe aggregate + per-port distribution (current snapshot).
  const networkRows = useMemo(() => {
    const probes = devicesSnapshot.filter((d) => !d.isLogstash);
    return probes.map((d) => {
      const totalKbps = parseNumeric(d.total) || 0;
      return {
        ip: d.ip,
        hostname: d.hostname || "-",
        system: d.system || "default",
        status: d.status === "Active" ? "Active" : "Inactive",
        totalKbps,
        totalLabel: d.total || "-",
        ports: Array.isArray(d.ports) ? d.ports : [],
        recv: d.gbps_recv || "-",
        drop: d.recv_drop || "-",
        sent: d.sent || "-",
      };
    });
  }, [devicesSnapshot]);

  /* ── global search: applies to the currently displayed table ────────── */
  const q = search.trim().toLowerCase();
  const matches = useCallback(
    (fields) =>
      !q ||
      fields.some((v) => String(v == null ? "" : v).toLowerCase().includes(q)),
    [q]
  );

  const filteredDeviceRows = useMemo(
    () =>
      deviceRows.filter((r) =>
        matches([r.ip, r.hostname, r.type, r.system, r.status, r.probeService, r.reconService])
      ),
    [deviceRows, matches]
  );
  const filteredActiveRows = useMemo(
    () => filteredDeviceRows.filter((r) => r.status === "Active"),
    [filteredDeviceRows]
  );
  const filteredAlarms = useMemo(
    () =>
      alarms.filter((a) =>
        matches([a.timestamp, a.severity, a.category, a.source, a.target, a.title, a.details])
      ),
    [alarms, matches]
  );
  const filteredCpuRows = useMemo(
    () => cpuRows.filter((r) => matches([r.device, r.host, r.latestLabel])),
    [cpuRows, matches]
  );
  const filteredRamRows = useMemo(
    () => ramRows.filter((r) => matches([r.device, r.host, r.latestLabel])),
    [ramRows, matches]
  );
  const filteredDiskRows = useMemo(
    () => diskRows.filter((r) => matches([r.device, r.host, r.partition, r.usageLabel, r.status])),
    [diskRows, matches]
  );
  const filteredNetworkRows = useMemo(
    () =>
      networkRows.filter((r) =>
        matches([r.ip, r.hostname, r.system, r.status, r.totalLabel, r.recv, r.drop, r.sent])
      ),
    [networkRows, matches]
  );

  /* ── chart datasets per report ──────────────────────────────────────── */

  // Device status pie.
  const pieStatusData = useMemo(
    () => [
      { name: "Active", value: summary.active },
      { name: "Inactive", value: summary.inactive },
    ],
    [summary]
  );

  // Active devices per system (bar).
  const devicesBySystem = useMemo(() => {
    const buckets = new Map();
    for (const r of deviceRows) {
      const key = r.system || "default";
      if (!buckets.has(key)) buckets.set(key, { system: key, Active: 0, Inactive: 0 });
      buckets.get(key)[r.status] += 1;
    }
    return [...buckets.values()];
  }, [deviceRows]);

  // Alarm severity distribution + time bucket trend.
  const alarmsBySeverity = useMemo(() => {
    const counts = { critical: 0, warning: 0, info: 0 };
    for (const a of alarms) {
      const sev = String(a.severity || "").toLowerCase();
      if (counts[sev] != null) counts[sev] += 1;
    }
    return [
      { severity: "Critical", value: counts.critical, key: "critical" },
      { severity: "Warning", value: counts.warning, key: "warning" },
      { severity: "Info", value: counts.info, key: "info" },
    ].filter((r) => r.value > 0);
  }, [alarms]);

  const alarmsOverTime = useMemo(() => {
    // Bucket size scales with window so we always get ~30-60 buckets.
    const spanMs =
      new Date(rangeWindow.toIso || Date.now()).getTime() -
      new Date(rangeWindow.fromIso || Date.now() - 24 * 3600 * 1000).getTime();
    const windowMs = Math.max(60_000, Math.floor(spanMs / 40));
    return bucketByTime(
      alarms,
      windowMs,
      (a) => a.timestamp,
      () => null
    );
  }, [alarms, rangeWindow]);

  // CPU/RAM merged multi-device series (one row per bucketed timestamp).
  const buildTrendSeries = useCallback(
    (target, rows) => {
      const merged = new Map();
      rows.forEach((r) => {
        for (const p of r.points || []) {
          const ts = new Date(p.ts).getTime();
          if (!Number.isFinite(ts)) continue;
          if (!merged.has(ts)) merged.set(ts, { ts, label: new Date(ts).toLocaleString() });
          if (p.value != null) merged.get(ts)[r.device] = p.value;
        }
      });
      return [...merged.values()].sort((a, b) => a.ts - b.ts);
    },
    []
  );
  const cpuSeries = useMemo(() => buildTrendSeries("cpu", filteredCpuRows), [buildTrendSeries, filteredCpuRows]);
  const ramSeries = useMemo(() => buildTrendSeries("memory", filteredRamRows), [buildTrendSeries, filteredRamRows]);

  // Network: bar chart per probe + stacked-ports per probe.
  const networkBar = useMemo(
    () =>
      filteredNetworkRows.map((r) => ({
        name: r.hostname !== "-" ? r.hostname : r.ip,
        bandwidth: r.totalKbps,
      })),
    [filteredNetworkRows]
  );
  // Derive per-port area chart: aggregate by port index across all probes.
  const networkPortArea = useMemo(() => {
    // Produce a synthetic timestamp axis: just the probes as steps so the
    // "area" chart reads as a per-probe distribution. When historical
    // per-port metrics become available this can be swapped in-place.
    return filteredNetworkRows.map((r) => {
      const row = {
        name: r.hostname !== "-" ? r.hostname : r.ip,
      };
      (r.ports || []).forEach((p, i) => {
        row[`Port ${i + 1}`] = parseNumeric(p) || 0;
      });
      return row;
    });
  }, [filteredNetworkRows]);

  /* ── export: column spec per report ─────────────────────────────────── */
  const exportConfig = useMemo(() => {
    const meta = [
      ["Report Type", currentReport.label],
      ["Period From", rangeWindow.fromIso || ""],
      ["Period To", rangeWindow.toIso || ""],
    ];
    switch (reportId) {
      case "device-status":
      case "active-devices": {
        const rows = reportId === "active-devices" ? filteredActiveRows : filteredDeviceRows;
        return {
          rows,
          columns: [
            { id: "ip", label: "IP Address" },
            { id: "hostname", label: "Hostname" },
            { id: "type", label: "Type" },
            { id: "system", label: "System" },
            { id: "status", label: "Status" },
            { id: "probeService", label: "Probe" },
            { id: "reconService", label: "Recon" },
            { id: "bandwidth", label: "Bandwidth" },
          ],
          getCellText: (r, c) => r[c] ?? "",
          reportTitle: currentReport.label,
          fileStem: reportId,
          meta,
        };
      }
      case "alarms": {
        return {
          rows: filteredAlarms,
          columns: [
            { id: "timestamp", label: "Timestamp" },
            { id: "severity", label: "Severity" },
            { id: "category", label: "Category" },
            { id: "source", label: "Source" },
            { id: "target", label: "Target" },
            { id: "title", label: "Title" },
            { id: "details", label: "Details" },
          ],
          getCellText: (r, c) => (c === "timestamp" ? formatTs(r.timestamp) : r[c] ?? ""),
          reportTitle: "Alarm Report",
          fileStem: "alarms",
          meta: [...meta, ["Total Alarms", String(filteredAlarms.length)]],
        };
      }
      case "cpu":
      case "ram": {
        const rows = reportId === "cpu" ? filteredCpuRows : filteredRamRows;
        return {
          rows,
          columns: [
            { id: "device", label: "Device" },
            { id: "host", label: "Host" },
            { id: "latestLabel", label: "Latest" },
            { id: "pointsCount", label: "Samples" },
            { id: "lastSeen", label: "Last Seen" },
          ],
          getCellText: (r, c) => {
            if (c === "lastSeen") return r.lastSeen ? formatTs(r.lastSeen) : "—";
            return r[c] ?? "";
          },
          reportTitle: `${reportId === "cpu" ? "CPU" : "RAM"} Utilization Report`,
          fileStem: reportId === "cpu" ? "cpu-utilization" : "ram-utilization",
          meta,
        };
      }
      case "disk": {
        return {
          rows: filteredDiskRows,
          columns: [
            { id: "device", label: "Device" },
            { id: "host", label: "Host" },
            { id: "partition", label: "Partition" },
            { id: "usageLabel", label: "Usage" },
            { id: "status", label: "Status" },
            { id: "lastSeen", label: "Last Seen" },
          ],
          getCellText: (r, c) => {
            if (c === "lastSeen") return r.lastSeen ? formatTs(r.lastSeen) : "—";
            return r[c] ?? "";
          },
          reportTitle: "Disk Partition Report",
          fileStem: "disk-partitions",
          meta,
        };
      }
      case "network": {
        return {
          rows: filteredNetworkRows,
          columns: [
            { id: "ip", label: "IP Address" },
            { id: "hostname", label: "Hostname" },
            { id: "system", label: "System" },
            { id: "status", label: "Status" },
            { id: "totalLabel", label: "Bandwidth" },
            { id: "recv", label: "Received" },
            { id: "drop", label: "Dropped" },
            { id: "sent", label: "Sent" },
          ],
          getCellText: (r, c) => r[c] ?? "",
          reportTitle: "Network Utilization Report",
          fileStem: "network-utilization",
          meta,
        };
      }
      default:
        return null;
    }
  }, [
    reportId,
    currentReport.label,
    rangeWindow.fromIso,
    rangeWindow.toIso,
    filteredActiveRows,
    filteredDeviceRows,
    filteredAlarms,
    filteredCpuRows,
    filteredRamRows,
    filteredDiskRows,
    filteredNetworkRows,
  ]);

  const doExport = (kind) => {
    setExportMenuOpen(false);
    if (!exportConfig) return;
    let generatedBy = "";
    try {
      const u = JSON.parse(localStorage.getItem("currentUser") || "{}");
      generatedBy = u?.username || "";
    } catch {
      /* ignore */
    }
    const payload = { ...exportConfig, generatedBy };
    if (kind === "pdf") exportGridToPdf(payload);
    else exportGridToCsv(payload);
  };

  /* ── render: chart panel for the active report ──────────────────────── */
  const renderChart = () => {
    switch (reportId) {
      case "device-status":
        return (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <ChartCard title="Active vs Inactive" subtitle="Live reachability snapshot">
              <ResponsiveContainer width="100%" height={260}>
                <PieChart>
                  <Pie
                    data={pieStatusData}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={60}
                    outerRadius={95}
                    paddingAngle={2}
                    label={({ name, value }) => `${name}: ${value}`}
                  >
                    {pieStatusData.map((entry) => (
                      <Cell key={entry.name} fill={STATUS_COLORS[entry.name]} />
                    ))}
                  </Pie>
                  <RTooltip contentStyle={chartTooltipStyle} />
                  <Legend wrapperStyle={{ color: "#cbd5e1" }} />
                </PieChart>
              </ResponsiveContainer>
            </ChartCard>
            <ChartCard title="Devices by System" subtitle="Active vs Inactive per system group">
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={devicesBySystem}>
                  <CartesianGrid stroke="#1e293b" />
                  <XAxis dataKey="system" tick={{ fill: "#94a3b8", fontSize: 11 }} />
                  <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} allowDecimals={false} />
                  <RTooltip contentStyle={chartTooltipStyle} />
                  <Legend wrapperStyle={{ color: "#cbd5e1" }} />
                  <Bar dataKey="Active" stackId="s" fill={STATUS_COLORS.Active} />
                  <Bar dataKey="Inactive" stackId="s" fill={STATUS_COLORS.Inactive} />
                </BarChart>
              </ResponsiveContainer>
            </ChartCard>
          </div>
        );
      case "active-devices":
        return (
          <ChartCard title="Active Devices by System" subtitle="Only devices reachable by ICMP ping">
            <ResponsiveContainer width="100%" height={300}>
              <BarChart data={devicesBySystem}>
                <CartesianGrid stroke="#1e293b" />
                <XAxis dataKey="system" tick={{ fill: "#94a3b8", fontSize: 11 }} />
                <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} allowDecimals={false} />
                <RTooltip contentStyle={chartTooltipStyle} />
                <Legend wrapperStyle={{ color: "#cbd5e1" }} />
                <Bar dataKey="Active" fill={STATUS_COLORS.Active} />
              </BarChart>
            </ResponsiveContainer>
          </ChartCard>
        );
      case "alarms":
        return (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <ChartCard title="Alarms by Severity" subtitle={`Total ${alarms.length} in window`}>
              <ResponsiveContainer width="100%" height={260}>
                <PieChart>
                  <Pie
                    data={alarmsBySeverity}
                    dataKey="value"
                    nameKey="severity"
                    outerRadius={95}
                    label={({ severity, value }) => `${severity}: ${value}`}
                  >
                    {alarmsBySeverity.map((entry) => (
                      <Cell key={entry.key} fill={SEVERITY_COLORS[entry.key]} />
                    ))}
                  </Pie>
                  <RTooltip contentStyle={chartTooltipStyle} />
                </PieChart>
              </ResponsiveContainer>
            </ChartCard>
            <ChartCard title="Alarm Volume" subtitle="Alarm count bucketed over the selected window">
              <ResponsiveContainer width="100%" height={260}>
                <AreaChart data={alarmsOverTime}>
                  <defs>
                    <linearGradient id="alarmFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#ef4444" stopOpacity={0.6} />
                      <stop offset="100%" stopColor="#ef4444" stopOpacity={0.05} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="#1e293b" />
                  <XAxis
                    dataKey="ts"
                    type="number"
                    domain={["dataMin", "dataMax"]}
                    tickFormatter={(v) => new Date(v).toLocaleTimeString()}
                    tick={{ fill: "#94a3b8", fontSize: 10 }}
                  />
                  <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} allowDecimals={false} />
                  <RTooltip
                    contentStyle={chartTooltipStyle}
                    labelFormatter={(v) => new Date(v).toLocaleString()}
                  />
                  <Area
                    type="monotone"
                    dataKey="count"
                    stroke="#ef4444"
                    fill="url(#alarmFill)"
                    name="Alarms"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </ChartCard>
          </div>
        );
      case "cpu":
      case "ram": {
        const series = reportId === "cpu" ? cpuSeries : ramSeries;
        const rows = reportId === "cpu" ? filteredCpuRows : filteredRamRows;
        // Plot at most the 8 devices with the most samples so the chart stays
        // legible; the table still shows everything.
        const topDevices = [...rows]
          .sort((a, b) => (b.pointsCount || 0) - (a.pointsCount || 0))
          .slice(0, 8)
          .map((r) => r.device);
        return (
          <ChartCard
            title={`${reportId === "cpu" ? "CPU" : "RAM"} Utilization Trend`}
            subtitle={
              series.length === 0
                ? "No historical samples found for the selected window."
                : `${topDevices.length} device${topDevices.length === 1 ? "" : "s"} plotted, top by sample count`
            }
          >
            {series.length === 0 ? (
              <EmptyChart />
            ) : (
              <ResponsiveContainer width="100%" height={320}>
                <LineChart data={series}>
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
                    contentStyle={chartTooltipStyle}
                    labelFormatter={(v) => new Date(v).toLocaleString()}
                    formatter={(v) => (Number.isFinite(v) ? `${Number(v).toFixed(1)}%` : v)}
                  />
                  <Legend wrapperStyle={{ color: "#cbd5e1" }} />
                  {topDevices.map((dev, i) => (
                    <Line
                      key={dev}
                      type="monotone"
                      dataKey={dev}
                      stroke={CHART_COLORS[i % CHART_COLORS.length]}
                      dot={false}
                      strokeWidth={2}
                      connectNulls
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            )}
          </ChartCard>
        );
      }
      case "disk":
        return (
          <ChartCard title="Disk Usage by Partition" subtitle="Latest reading per device × partition">
            {filteredDiskRows.length === 0 ? (
              <EmptyChart />
            ) : (
              <ResponsiveContainer width="100%" height={Math.max(280, filteredDiskRows.length * 26)}>
                <BarChart data={filteredDiskRows} layout="vertical" margin={{ left: 80 }}>
                  <CartesianGrid stroke="#1e293b" />
                  <XAxis
                    type="number"
                    tick={{ fill: "#94a3b8", fontSize: 11 }}
                    unit="%"
                    domain={[0, 100]}
                  />
                  <YAxis
                    type="category"
                    dataKey="device"
                    tick={{ fill: "#94a3b8", fontSize: 10 }}
                    width={140}
                  />
                  <RTooltip contentStyle={chartTooltipStyle} formatter={(v) => `${Number(v).toFixed(1)}%`} />
                  <Bar dataKey="usage">
                    {filteredDiskRows.map((r, i) => (
                      <Cell
                        key={i}
                        fill={
                          r.usage == null
                            ? "#475569"
                            : r.usage > 90
                              ? "#ef4444"
                              : r.usage > 75
                                ? "#f59e0b"
                                : "#22c55e"
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </ChartCard>
        );
      case "network":
        return (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <ChartCard title="Bandwidth per Probe" subtitle="Aggregate Kbps at last snapshot">
              {networkBar.length === 0 ? (
                <EmptyChart />
              ) : (
                <ResponsiveContainer width="100%" height={280}>
                  <BarChart data={networkBar}>
                    <CartesianGrid stroke="#1e293b" />
                    <XAxis dataKey="name" tick={{ fill: "#94a3b8", fontSize: 10 }} interval={0} angle={-20} height={50} />
                    <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} unit=" Kbps" />
                    <RTooltip contentStyle={chartTooltipStyle} formatter={(v) => `${Number(v).toFixed(2)} Kbps`} />
                    <Bar dataKey="bandwidth" fill="#14b8a6" />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </ChartCard>
            <ChartCard title="Per-Port Distribution" subtitle="Stacked per-port Kbps by probe">
              {networkPortArea.length === 0 ? (
                <EmptyChart />
              ) : (
                <ResponsiveContainer width="100%" height={280}>
                  <AreaChart data={networkPortArea}>
                    <CartesianGrid stroke="#1e293b" />
                    <XAxis dataKey="name" tick={{ fill: "#94a3b8", fontSize: 10 }} interval={0} angle={-20} height={50} />
                    <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} unit=" Kbps" />
                    <RTooltip contentStyle={chartTooltipStyle} />
                    <Legend wrapperStyle={{ color: "#cbd5e1" }} />
                    {[1, 2, 3, 4].map((i) => (
                      <Area
                        key={i}
                        type="monotone"
                        dataKey={`Port ${i}`}
                        stackId="1"
                        stroke={CHART_COLORS[i - 1]}
                        fill={CHART_COLORS[i - 1]}
                        fillOpacity={0.35}
                      />
                    ))}
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </ChartCard>
          </div>
        );
      default:
        return null;
    }
  };

  /* ── render: table panel for the active report ──────────────────────── */
  const renderTable = () => {
    switch (reportId) {
      case "device-status":
      case "active-devices": {
        const rows = reportId === "active-devices" ? filteredActiveRows : filteredDeviceRows;
        return (
          <ReportTable
            headers={["IP Address", "Hostname", "Type", "System", "Status", "Probe", "Recon", "Bandwidth"]}
            emptyMessage="No devices match the current filters."
            loading={loading}
            rows={rows}
            render={(r) => [
              <Highlight text={r.ip} query={search} />,
              <Highlight text={r.hostname} query={search} />,
              <Highlight text={r.type} query={search} />,
              <Highlight text={r.system} query={search} />,
              <StatusPill status={r.status} />,
              <ServicePill status={r.probeService} />,
              <ServicePill status={r.reconService} />,
              <Highlight text={r.bandwidth} query={search} />,
            ]}
          />
        );
      }
      case "alarms":
        return (
          <ReportTable
            headers={["Timestamp", "Severity", "Category", "Source", "Target", "Title", "Details"]}
            emptyMessage="No alarms in the selected window."
            loading={loading}
            rows={filteredAlarms}
            render={(r) => [
              <Highlight text={formatTs(r.timestamp)} query={search} />,
              <SeverityPill severity={r.severity} />,
              <Highlight text={r.category} query={search} />,
              <Highlight text={r.source} query={search} />,
              <Highlight text={r.target} query={search} />,
              <Highlight text={r.title} query={search} />,
              <Highlight text={r.details} query={search} />,
            ]}
          />
        );
      case "cpu":
      case "ram": {
        const rows = reportId === "cpu" ? filteredCpuRows : filteredRamRows;
        return (
          <ReportTable
            headers={["Device", "Host", "Latest", "Samples", "Last Seen"]}
            emptyMessage={`No ${reportId === "cpu" ? "CPU" : "RAM"} samples for the selected window.`}
            loading={loading}
            rows={rows}
            render={(r) => [
              <Highlight text={r.device} query={search} />,
              <Highlight text={r.host} query={search} />,
              <UsagePill value={r.latest} />,
              <span className="font-mono text-xs">{r.pointsCount}</span>,
              <Highlight text={r.lastSeen ? formatTs(r.lastSeen) : "—"} query={search} />,
            ]}
          />
        );
      }
      case "disk":
        return (
          <ReportTable
            headers={["Device", "Host", "Partition", "Usage", "Status", "Last Seen"]}
            emptyMessage="No disk samples for the selected window."
            loading={loading}
            rows={filteredDiskRows}
            render={(r) => [
              <Highlight text={r.device} query={search} />,
              <Highlight text={r.host} query={search} />,
              <Highlight text={r.partition} query={search} />,
              <UsagePill value={r.usage} />,
              <Highlight text={r.status} query={search} />,
              <Highlight text={r.lastSeen ? formatTs(r.lastSeen) : "—"} query={search} />,
            ]}
          />
        );
      case "network":
        return (
          <ReportTable
            headers={["IP Address", "Hostname", "System", "Status", "Bandwidth", "Received", "Dropped", "Sent"]}
            emptyMessage="No probes found."
            loading={loading}
            rows={filteredNetworkRows}
            render={(r) => [
              <Highlight text={r.ip} query={search} />,
              <Highlight text={r.hostname} query={search} />,
              <Highlight text={r.system} query={search} />,
              <StatusPill status={r.status} />,
              <Highlight text={r.totalLabel} query={search} />,
              <Highlight text={r.recv} query={search} />,
              <Highlight text={r.drop} query={search} />,
              <Highlight text={r.sent} query={search} />,
            ]}
          />
        );
      default:
        return null;
    }
  };

  /* ── render root ─────────────────────────────────────────────────────── */
  return (
    <div className="p-6 bg-gray-100 dark:bg-gray-900 min-h-full">
      {/* Title card */}
      <div className="rounded-t-lg border border-gray-200 dark:border-gray-700 bg-gray-200 dark:bg-gray-800 px-4 py-3">
        <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">Reports</h2>
      </div>
      <p className="border-x border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800/60 px-4 py-2 text-sm text-gray-500 dark:text-gray-400">
        Centralized reporting across devices, alarms, CPU, RAM, disk, and network utilization. Export to PDF / CSV for audit and compliance.
      </p>

      {/* Summary tiles */}
      <div className="border-x border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 pt-4 pb-2">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <SummaryTile
            icon={HiComputerDesktop}
            label="Total Devices"
            value={summary.total}
            tint="text-sky-400"
          />
          <SummaryTile
            icon={HiShieldCheck}
            label="Active Devices"
            value={summary.active}
            tint="text-emerald-400"
          />
          <SummaryTile
            icon={HiDocumentChartBar}
            label="Inactive Devices"
            value={summary.inactive}
            tint="text-rose-400"
          />
          <SummaryTile
            icon={HiBellAlert}
            label="Active Alarms"
            value={summary.activeAlarms}
            tint="text-amber-400"
          />
        </div>
      </div>

      {/* Report-type selector */}
      <div className="flex flex-wrap items-center gap-2 border-x border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 py-3">
        {REPORT_TYPES.map((r) => {
          const Icon = r.icon;
          const active = r.id === reportId;
          return (
            <button
              key={r.id}
              type="button"
              onClick={() => setReportId(r.id)}
              title={r.desc}
              className={
                "inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium transition-colors " +
                (active
                  ? "bg-theme text-white shadow-inner shadow-black/30"
                  : "bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600")
              }
            >
              <Icon className="w-4 h-4" />
              {r.label}
            </button>
          );
        })}
      </div>

      {/* Toolbar (range / search / export) */}
      <div className="flex flex-wrap items-center gap-3 border-x border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 py-3 border-t border-gray-200 dark:border-gray-700">
        {/* Quick range dropdown */}
        <div className="relative" ref={rangeBtnRef}>
          <button
            type="button"
            onClick={() => setRangeMenuOpen((o) => !o)}
            className="flex items-start gap-2 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-1.5 text-sm text-gray-800 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-600"
          >
            <div className="text-left leading-tight">
              <div>{currentRange.label}</div>
              <div className="text-[10px] text-gray-500 dark:text-gray-400">
                {isCustom ? "Pick a window" : timeAgo(lastRefreshed)}
              </div>
            </div>
            <HiChevronDown className="mt-1 w-4 h-4 text-gray-500 dark:text-gray-400" />
          </button>
          {rangeMenuOpen && (
            <div className="absolute left-0 mt-1 z-20 w-48 rounded-md border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 shadow-lg py-1">
              {QUICK_RANGES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setRangeId(r.id);
                    setRangeMenuOpen(false);
                  }}
                  className={
                    "w-full text-left px-3 py-1.5 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 " +
                    (r.id === rangeId
                      ? "text-theme font-medium"
                      : "text-gray-700 dark:text-gray-200")
                  }
                >
                  {r.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {isCustom && (
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300">
              From
              <input
                type="datetime-local"
                value={customFrom}
                max={customTo || undefined}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-2 py-1 text-xs text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-theme"
              />
            </label>
            <label className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300">
              To
              <input
                type="datetime-local"
                value={customTo}
                min={customFrom || undefined}
                onChange={(e) => setCustomTo(e.target.value)}
                className="rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-2 py-1 text-xs text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-theme"
              />
            </label>
            <button
              type="button"
              onClick={applyCustomRange}
              disabled={!customFrom || !customTo || customFrom > customTo}
              className="rounded-md bg-theme px-3 py-1.5 text-xs font-medium text-white hover:bg-theme-dark disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Apply
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={handleReset}
          title="Reset filters and refresh"
          className="p-2 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-600"
        >
          <HiArrowPath className={"w-4 h-4 " + (loading ? "animate-spin" : "")} />
        </button>

        <div className="flex items-stretch flex-1 max-w-md">
          <input
            type="text"
            placeholder="Global Search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="flex-1 border border-gray-300 dark:border-gray-600 rounded-l-md px-3 py-1.5 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-1 focus:ring-theme"
          />
          <button
            type="button"
            className="px-3 rounded-r-md border border-l-0 border-gray-300 dark:border-gray-600 bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-100 hover:bg-gray-300 dark:hover:bg-gray-500"
            tabIndex={-1}
            aria-label="Search"
          >
            <HiMagnifyingGlass className="w-4 h-4" />
          </button>
        </div>

        <div className="ml-auto relative" ref={exportBtnRef}>
          <button
            type="button"
            onClick={() => setExportMenuOpen((o) => !o)}
            className="inline-flex items-center gap-2 rounded-md bg-theme px-3 py-1.5 text-sm font-medium text-white hover:bg-theme-dark"
          >
            <HiArrowDownTray className="w-4 h-4" />
            Export
            <HiChevronDown className="w-4 h-4" />
          </button>
          {exportMenuOpen && (
            <div className="absolute right-0 mt-1 z-20 w-40 rounded-md border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 shadow-lg py-1">
              <button
                type="button"
                onClick={() => doExport("pdf")}
                className="w-full text-left px-3 py-1.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                Export PDF
              </button>
              <button
                type="button"
                onClick={() => doExport("csv")}
                className="w-full text-left px-3 py-1.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                Export CSV
              </button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <p className="border-x border-gray-200 dark:border-gray-700 bg-red-50 dark:bg-red-900/20 px-4 py-2 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      {/* Chart panel */}
      <div className="border-x border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 py-4">
        {renderChart()}
      </div>

      {/* Table */}
      <div className="rounded-b-lg border border-gray-200 dark:border-gray-700 overflow-x-auto">
        {renderTable()}
      </div>
    </div>
  );
}

/* ─── small presentational helpers ────────────────────────────────────── */

const chartTooltipStyle = {
  backgroundColor: "#1e293b",
  border: "1px solid #334155",
  borderRadius: "6px",
  color: "#f1f5f9",
  fontSize: "12px",
};

function SummaryTile({ icon: Icon, label, value, tint }) {
  return (
    <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40 px-4 py-3 flex items-center gap-3">
      <Icon className={`w-8 h-8 ${tint}`} />
      <div className="leading-tight">
        <div className="text-[11px] uppercase tracking-wide text-gray-500 dark:text-gray-400">
          {label}
        </div>
        <div className="text-2xl font-semibold text-gray-900 dark:text-gray-100 tabular-nums">
          {value}
        </div>
      </div>
    </div>
  );
}

function ChartCard({ title, subtitle, children }) {
  return (
    <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40 p-4">
      <div className="mb-2 flex items-baseline gap-2">
        <HiChartBar className="w-4 h-4 text-theme" />
        <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{title}</h3>
        {subtitle && (
          <span className="text-xs text-gray-500 dark:text-gray-400">{subtitle}</span>
        )}
      </div>
      {children}
    </div>
  );
}

function EmptyChart() {
  return (
    <div className="flex items-center justify-center h-48 text-sm text-gray-500 dark:text-gray-400 border border-dashed border-gray-300 dark:border-gray-600 rounded-md">
      No data available for the selected window.
    </div>
  );
}

function StatusPill({ status }) {
  const active = status === "Active";
  return (
    <span
      className={
        "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium leading-none " +
        (active ? "bg-green-500 text-white" : "bg-rose-500 text-white")
      }
    >
      {active ? "Active" : "Inactive"}
    </span>
  );
}

function ServicePill({ status }) {
  if (!status || status === "-") return <span className="text-gray-400">—</span>;
  const active = status === "Active";
  return (
    <span
      className={
        "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium leading-none " +
        (active ? "bg-green-500 text-white" : "bg-rose-500 text-white")
      }
    >
      {active ? "Active" : "Inactive"}
    </span>
  );
}

function SeverityPill({ severity }) {
  const sev = String(severity || "").toLowerCase();
  const cls =
    sev === "critical"
      ? "bg-rose-500 text-white"
      : sev === "warning"
        ? "bg-amber-500 text-white"
        : "bg-sky-500 text-white";
  return (
    <span
      className={
        "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium leading-none " + cls
      }
    >
      {sev.charAt(0).toUpperCase() + sev.slice(1)}
    </span>
  );
}

function UsagePill({ value }) {
  if (value == null || !Number.isFinite(value)) {
    return <span className="text-gray-400">—</span>;
  }
  const v = Number(value);
  const cls =
    v > 90
      ? "bg-rose-500 text-white"
      : v > 75
        ? "bg-amber-500 text-white"
        : "bg-emerald-500 text-white";
  return (
    <span
      className={
        "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium leading-none " + cls
      }
    >
      {v.toFixed(1)}%
    </span>
  );
}

function ReportTable({ headers, emptyMessage, loading, rows, render }) {
  return (
    <table className="w-full text-sm text-left text-gray-900 dark:text-gray-100 bg-white dark:bg-gray-800">
      <thead className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200">
        <tr>
          {headers.map((h) => (
            <th key={h} className="py-2.5 px-3 whitespace-nowrap">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {loading ? (
          <tr>
            <td colSpan={headers.length} className="py-6 px-3 text-center text-gray-500 dark:text-gray-400">
              Loading...
            </td>
          </tr>
        ) : rows.length === 0 ? (
          <tr>
            <td colSpan={headers.length} className="py-6 px-3 text-center text-gray-500 dark:text-gray-400">
              {emptyMessage}
            </td>
          </tr>
        ) : (
          rows.map((r, i) => {
            const cells = render(r);
            return (
              <tr
                key={r.id ?? r.timestamp ?? r.deviceId ?? i}
                className="border-t border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/50"
              >
                {cells.map((c, j) => (
                  <td key={j} className="py-2 px-3 align-middle">
                    {c}
                  </td>
                ))}
              </tr>
            );
          })
        )}
      </tbody>
    </table>
  );
}
