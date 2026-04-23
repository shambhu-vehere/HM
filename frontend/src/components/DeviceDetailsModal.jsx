/**
 * Device Details modal — a single-page, glass-dark, tabbed view of a device
 * that covers Overview (hostname/CPU/memory/storage/partitions), Network
 * (interface list with rx/tx rates and IPs) and Alarms (severity-filtered
 * events with a custom time window).
 *
 * Data sources:
 *   GET /devices/:id/inventory      — CPU/mem/disk/interfaces snapshot
 *   GET /devices/:id/alarms         — device-scoped warning+critical events
 *   GET /devices/:id/metrics        — per-sensor time series (memory, etc.)
 *
 * Refresh strategy:
 *   Overview+Network auto-refresh every 10s (matching the pollers' cadence).
 *   The Refresh button forces a fresh SSH collect on the server.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  HiXMark,
  HiCpuChip,
  HiComputerDesktop,
  HiCircleStack,
  HiServer,
  HiArrowPath,
  HiSignal,
  HiBolt,
  HiExclamationTriangle,
  HiCheckCircle,
  HiFolderOpen,
  HiGlobeAlt,
  HiWifi,
  HiClock,
  HiHashtag,
  HiShieldCheck,
  HiChartBar,
} from "react-icons/hi2";
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import { useApiBaseUrl } from "../contexts/ApiConfigContext";

/* ---------------------------------- utils --------------------------------- */

function bytesHuman(bytes, { binary = true } = {}) {
  if (!Number.isFinite(bytes)) return "—";
  const unit = binary ? 1024 : 1000;
  const suffixes = binary ? ["B", "KiB", "MiB", "GiB", "TiB", "PiB"] : ["B", "KB", "MB", "GB", "TB", "PB"];
  let value = Math.abs(bytes);
  let i = 0;
  while (value >= unit && i < suffixes.length - 1) {
    value /= unit;
    i++;
  }
  const sign = bytes < 0 ? "-" : "";
  const fixed = value >= 100 || i === 0 ? 0 : value >= 10 ? 1 : 2;
  return `${sign}${value.toFixed(fixed)} ${suffixes[i]}`;
}

function bytesShort(bytes) {
  if (!Number.isFinite(bytes)) return "—";
  const units = ["B", "K", "M", "G", "T", "P"];
  let v = Math.abs(bytes);
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const sign = bytes < 0 ? "-" : "";
  const fixed = v >= 100 || i === 0 ? 0 : v >= 10 ? 1 : 1;
  return `${sign}${v.toFixed(fixed)}${units[i]}`;
}

function percentColor(p) {
  if (p == null) return "text-emerald-400";
  if (p >= 90) return "text-rose-400";
  if (p >= 75) return "text-amber-400";
  return "text-emerald-400";
}

function barGradient(p) {
  if (p == null) return "from-emerald-500 to-teal-400";
  if (p >= 90) return "from-rose-500 to-red-400";
  if (p >= 75) return "from-amber-500 to-orange-400";
  return "from-emerald-500 to-teal-400";
}

function timeAgo(iso) {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "—";
  const diff = Math.max(0, Date.now() - t);
  if (diff < 5_000) return "just now";
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}

/* -------------------------------- primitives ------------------------------ */

const GlassPanel = ({ children, className = "", padded = true }) => (
  <div
    className={`rounded-xl border border-white/5 bg-slate-900/60 backdrop-blur-sm shadow-lg ${
      padded ? "p-5" : ""
    } ${className}`}
  >
    {children}
  </div>
);

const StatCard = ({ label, icon: Icon, tone, value, sub }) => {
  const toneClasses = {
    violet: "text-violet-300 bg-violet-500/15 border-violet-400/30",
    blue: "text-sky-300 bg-sky-500/15 border-sky-400/30",
    teal: "text-cyan-300 bg-cyan-500/15 border-cyan-400/30",
    emerald: "text-emerald-300 bg-emerald-500/15 border-emerald-400/30",
  };
  return (
    <GlassPanel padded={false} className="p-4 flex-1 min-w-[180px]">
      <div className="flex items-center gap-2 mb-3">
        <div
          className={`w-8 h-8 rounded-lg border flex items-center justify-center ${
            toneClasses[tone] || toneClasses.teal
          }`}
        >
          <Icon className="w-4 h-4" />
        </div>
        <span className="text-[10px] tracking-widest font-bold text-slate-400 uppercase">
          {label}
        </span>
      </div>
      <div className="text-2xl font-bold text-slate-50 leading-tight">{value}</div>
      {sub ? <div className="text-xs text-slate-400 mt-1">{sub}</div> : null}
    </GlassPanel>
  );
};

const Pill = ({ children, tone = "slate", icon: Icon }) => {
  const toneMap = {
    slate: "bg-slate-700/40 text-slate-200 border-slate-500/30",
    blue: "bg-sky-500/15 text-sky-200 border-sky-400/30",
    emerald: "bg-emerald-500/15 text-emerald-200 border-emerald-400/30",
    amber: "bg-amber-500/15 text-amber-200 border-amber-400/30",
    rose: "bg-rose-500/15 text-rose-200 border-rose-400/30",
    violet: "bg-violet-500/15 text-violet-200 border-violet-400/30",
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border ${
        toneMap[tone] || toneMap.slate
      }`}
    >
      {Icon ? <Icon className="w-3.5 h-3.5" /> : null}
      {children}
    </span>
  );
};

/* ------------------------------- RAM gauge -------------------------------- */

const RamRing = ({ percent, usedBytes, totalBytes }) => {
  const size = 170;
  const stroke = 12;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const safe = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  const dash = (safe / 100) * circumference;

  return (
    <GlassPanel className="flex flex-col items-center justify-center" padded={false}>
      <div className="relative p-6">
        <svg width={size} height={size} className="-rotate-90">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="rgba(148, 163, 184, 0.15)"
            strokeWidth={stroke}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="url(#ramGradient)"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${dash} ${circumference}`}
          />
          <defs>
            <linearGradient id="ramGradient" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#34d399" />
              <stop offset="100%" stopColor="#14b8a6" />
            </linearGradient>
          </defs>
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <div className="text-3xl font-bold text-emerald-300">
            {Number.isFinite(percent) ? `${Math.round(percent)}%` : "—"}
          </div>
          <div className="text-[10px] uppercase tracking-widest text-slate-400 mt-1">
            RAM used
          </div>
        </div>
      </div>
      <div className="text-xs text-slate-400 pb-4">
        {bytesHuman(usedBytes)} <span className="text-slate-500">/</span>{" "}
        {bytesHuman(totalBytes)}
      </div>
    </GlassPanel>
  );
};

/* ------------------------------- Partitions ------------------------------- */

const PartitionRow = ({ partition }) => {
  const { source, mount, usedBytes, totalBytes, percent } = partition;
  const pct = Number.isFinite(percent) ? percent : 0;
  return (
    <div className="py-3">
      <div className="flex items-center justify-between gap-3 mb-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-mono bg-emerald-500/10 text-emerald-300 border border-emerald-500/30 flex-shrink-0">
            {mount}
          </span>
          <span className="text-xs text-slate-400 font-mono truncate" title={source}>
            {source}
          </span>
        </div>
        <div className="flex items-center gap-3 flex-shrink-0 text-xs">
          <span className="text-slate-300 tabular-nums">
            {bytesShort(usedBytes)} / {bytesShort(totalBytes)}
          </span>
          <span className={`font-bold tabular-nums w-10 text-right ${percentColor(pct)}`}>
            {pct}%
          </span>
        </div>
      </div>
      <div className="h-2 rounded-full bg-slate-700/50 overflow-hidden">
        <div
          className={`h-full rounded-full bg-gradient-to-r ${barGradient(pct)}`}
          style={{ width: `${Math.max(2, Math.min(100, pct))}%` }}
        />
      </div>
    </div>
  );
};

/* ------------------------------ Interfaces -------------------------------- */

function ratesBetween(prev, curr) {
  if (!prev || !curr || !prev.ts || !curr.ts) return null;
  const dt = (curr.ts - prev.ts) / 1000;
  if (dt <= 0) return null;
  const rx = (curr.rxBytes - prev.rxBytes) / dt;
  const tx = (curr.txBytes - prev.txBytes) / dt;
  return { rxBps: Math.max(0, rx), txBps: Math.max(0, tx) };
}

const InterfaceCard = ({ iface, rates }) => {
  const up = iface.operState === "up";
  return (
    <GlassPanel padded={false} className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <HiWifi className={`w-4 h-4 ${up ? "text-emerald-400" : "text-slate-500"}`} />
            <span className="font-semibold text-slate-100 font-mono truncate">
              {iface.name}
            </span>
            <Pill tone={up ? "emerald" : "slate"}>
              {up ? "UP" : iface.operState?.toUpperCase() || "DOWN"}
            </Pill>
          </div>
          {iface.mac ? (
            <div className="text-[11px] text-slate-500 font-mono">{iface.mac}</div>
          ) : null}
          {iface.ipv4?.length ? (
            <div className="text-xs text-sky-300 font-mono mt-1 break-all">
              {iface.ipv4.join(", ")}
            </div>
          ) : null}
        </div>
        {iface.mtu ? (
          <Pill tone="slate" icon={HiHashtag}>
            MTU {iface.mtu}
          </Pill>
        ) : null}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <div className="rounded-lg bg-slate-800/70 border border-slate-700/50 p-2">
          <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">
            RX
          </div>
          <div className="text-sm font-semibold text-sky-300 tabular-nums">
            {rates ? `${bytesShort(rates.rxBps)}/s` : bytesHuman(iface.rxBytes)}
          </div>
          {rates ? (
            <div className="text-[10px] text-slate-500 tabular-nums">
              total {bytesHuman(iface.rxBytes)}
            </div>
          ) : null}
        </div>
        <div className="rounded-lg bg-slate-800/70 border border-slate-700/50 p-2">
          <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">
            TX
          </div>
          <div className="text-sm font-semibold text-emerald-300 tabular-nums">
            {rates ? `${bytesShort(rates.txBps)}/s` : bytesHuman(iface.txBytes)}
          </div>
          {rates ? (
            <div className="text-[10px] text-slate-500 tabular-nums">
              total {bytesHuman(iface.txBytes)}
            </div>
          ) : null}
        </div>
      </div>
      {(iface.rxErrors || iface.txErrors) ? (
        <div className="mt-2 text-[11px] text-amber-300 flex items-center gap-1">
          <HiExclamationTriangle className="w-3.5 h-3.5" /> errors: rx{" "}
          {iface.rxErrors} · tx {iface.txErrors}
        </div>
      ) : null}
    </GlassPanel>
  );
};

/* ---------------------- Interface traffic chart -------------------------- */

const BPS_PER_MBPS = 125_000; // 1 Mbit/s = 125,000 Bytes/s

function bpsToMbps(bps) {
  if (!Number.isFinite(bps)) return null;
  return bps / BPS_PER_MBPS;
}

/** Format an ISO/Date stamp for the X axis given the visible window. */
function formatChartTick(iso, windowMs) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (windowMs <= 6 * 3_600e3) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  if (windowMs <= 3 * 86_400e3) {
    return `${d.toLocaleDateString([], { month: "numeric", day: "numeric" })} ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

const ChartTooltip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null;
  const ts = new Date(label);
  return (
    <div className="rounded-lg border border-slate-700/70 bg-slate-900/95 backdrop-blur px-3 py-2 shadow-xl text-xs">
      <div className="text-slate-400 font-mono mb-1">
        {Number.isNaN(ts.getTime()) ? label : ts.toLocaleString()}
      </div>
      {payload.map((p) => (
        <div key={p.dataKey} className="flex items-center gap-2 py-0.5">
          <span
            className="inline-block w-2.5 h-2.5 rounded-sm"
            style={{ background: p.color }}
          />
          <span className="text-slate-300">{p.name}</span>
          <span className="ml-auto text-slate-100 font-mono tabular-nums">
            {Number.isFinite(p.value)
              ? `${p.value.toFixed(p.dataKey === "downPct" ? 0 : 2)}${
                  p.dataKey === "downPct" ? " %" : " Mbit/s"
                }`
              : "—"}
          </span>
        </div>
      ))}
    </div>
  );
};

const IfaceTrafficChart = ({ deviceId, interfaces, apiBaseUrl }) => {
  const [selectedIface, setSelectedIface] = useState("");
  const [window, setWindow] = useState("24h"); // 1h | 6h | 24h | 7d | custom
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [points, setPoints] = useState([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState(null);
  const [pickedAuto, setPickedAuto] = useState("");

  const range = useMemo(() => {
    const now = new Date();
    const presets = {
      "1h": 3_600e3,
      "6h": 6 * 3_600e3,
      "24h": 86_400e3,
      "7d": 7 * 86_400e3,
    };
    if (window !== "custom") {
      const offset = presets[window] ?? 86_400e3;
      return {
        from: new Date(now.getTime() - offset).toISOString(),
        to: now.toISOString(),
        spanMs: offset,
      };
    }
    if (!customFrom || !customTo) return null;
    const f = new Date(customFrom);
    const t = new Date(customTo);
    if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime()) || f >= t) return null;
    return { from: f.toISOString(), to: t.toISOString(), spanMs: t.getTime() - f.getTime() };
  }, [window, customFrom, customTo]);

  const load = useCallback(async () => {
    if (!deviceId || !range) return;
    try {
      setLoading(true);
      setErr(null);
      const u = new URL(`${apiBaseUrl}/devices/${deviceId}/iface-history`);
      u.searchParams.set("from", range.from);
      u.searchParams.set("to", range.to);
      if (selectedIface) u.searchParams.set("iface", selectedIface);
      u.searchParams.set("size", "4000");
      const res = await fetch(u.toString());
      if (!res.ok) throw new Error(`History request failed (${res.status})`);
      const json = await res.json();
      if (!selectedIface && json.target) setPickedAuto(json.target);
      const rows = (json.points || []).map((p) => ({
        ts: p.ts,
        rxMbps: bpsToMbps(p.rxBps),
        txMbps: bpsToMbps(p.txBps),
        totalMbps: bpsToMbps(p.totalBps),
        downPct: p.downPct || 0,
      }));
      setPoints(rows);
    } catch (e) {
      setErr(e.message || String(e));
      setPoints([]);
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, deviceId, range, selectedIface]);

  useEffect(() => {
    load();
    if (!range) return;
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [load, range]);

  const activeIface = selectedIface || pickedAuto;
  const maxMbps = points.reduce(
    (m, p) => Math.max(m, p.rxMbps || 0, p.txMbps || 0, p.totalMbps || 0),
    0
  );
  const yDomainMax = Math.max(1, Math.ceil(maxMbps * 1.15));
  const stats = points.reduce(
    (acc, p) => {
      if (Number.isFinite(p.totalMbps)) {
        acc.total = Math.max(acc.total, p.totalMbps);
        acc.sum += p.totalMbps;
        acc.n += 1;
      }
      return acc;
    },
    { total: 0, sum: 0, n: 0 }
  );
  const avgMbps = stats.n ? stats.sum / stats.n : 0;

  return (
    <GlassPanel>
      <div className="flex items-center gap-2 mb-3">
        <HiChartBar className="w-4 h-4 text-sky-300" />
        <span className="text-[10px] uppercase tracking-widest text-slate-400 font-bold">
          {activeIface ? `${activeIface} Traffic` : "Interface Traffic"}
        </span>
        {activeIface ? (
          <Pill tone="blue">
            {Number.isFinite(maxMbps) ? `peak ${maxMbps.toFixed(2)} Mbit/s` : "no data"}
          </Pill>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          <select
            value={selectedIface}
            onChange={(e) => setSelectedIface(e.target.value)}
            className="bg-slate-800/70 border border-slate-700/50 text-slate-100 text-xs rounded-lg px-2 py-1.5 focus:outline-none focus:border-sky-400"
          >
            <option value="">Auto ({pickedAuto || "busiest"})</option>
            {interfaces.map((i) => (
              <option key={i.name} value={i.name}>
                {i.name}
                {i.operState ? ` · ${i.operState}` : ""}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-3">
        {[
          { k: "1h", label: "1h" },
          { k: "6h", label: "6h" },
          { k: "24h", label: "24h" },
          { k: "7d", label: "7d" },
          { k: "custom", label: "Custom" },
        ].map((p) => {
          const active = window === p.k;
          return (
            <button
              key={p.k}
              onClick={() => setWindow(p.k)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                active
                  ? "bg-sky-500/20 text-sky-200 border-sky-400/50"
                  : "bg-slate-800/40 text-slate-300 border-slate-700/50 hover:bg-slate-700/50"
              }`}
            >
              {p.label}
            </button>
          );
        })}
        <div className="ml-auto flex items-center gap-4 text-xs text-slate-400">
          <span>
            avg <span className="text-slate-100 font-mono">{avgMbps.toFixed(2)}</span> Mbit/s
          </span>
          <span>
            max <span className="text-slate-100 font-mono">{maxMbps.toFixed(2)}</span> Mbit/s
          </span>
        </div>
      </div>

      {window === "custom" ? (
        <div className="flex flex-wrap gap-3 items-end mb-3">
          <label className="text-xs text-slate-400">
            From
            <input
              type="datetime-local"
              value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
              className="block mt-1 bg-slate-800/70 border border-slate-700/50 text-slate-100 text-sm rounded-lg px-3 py-1.5 focus:outline-none focus:border-sky-400"
            />
          </label>
          <label className="text-xs text-slate-400">
            To
            <input
              type="datetime-local"
              value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
              className="block mt-1 bg-slate-800/70 border border-slate-700/50 text-slate-100 text-sm rounded-lg px-3 py-1.5 focus:outline-none focus:border-sky-400"
            />
          </label>
        </div>
      ) : null}

      {err ? (
        <div className="rounded-lg border border-rose-400/30 bg-rose-500/10 p-2 text-xs text-rose-200 mb-2">
          {err}
        </div>
      ) : null}

      <div className="h-[260px] rounded-xl bg-slate-950/60 border border-slate-800/60 p-2">
        {points.length < 2 ? (
          <div className="h-full flex items-center justify-center text-sm text-slate-500">
            {loading ? "Loading traffic history…" : "No traffic samples yet — data will populate as polling runs."}
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={points} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="rxFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#14b8a6" stopOpacity={0.45} />
                  <stop offset="100%" stopColor="#14b8a6" stopOpacity={0.02} />
                </linearGradient>
                <linearGradient id="txFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#ec4899" stopOpacity={0.45} />
                  <stop offset="100%" stopColor="#ec4899" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
              <XAxis
                dataKey="ts"
                tickFormatter={(v) => formatChartTick(v, range?.spanMs || 0)}
                tick={{ fill: "#94a3b8", fontSize: 11 }}
                stroke="#334155"
                minTickGap={40}
              />
              <YAxis
                yAxisId="mbps"
                orientation="left"
                tick={{ fill: "#94a3b8", fontSize: 11 }}
                stroke="#334155"
                domain={[0, yDomainMax]}
                label={{
                  value: "Mbit/s",
                  angle: -90,
                  position: "insideLeft",
                  style: { fill: "#64748b", fontSize: 11 },
                }}
              />
              <YAxis
                yAxisId="pct"
                orientation="right"
                tick={{ fill: "#94a3b8", fontSize: 11 }}
                stroke="#334155"
                domain={[0, 100]}
                label={{
                  value: "%",
                  angle: 90,
                  position: "insideRight",
                  style: { fill: "#64748b", fontSize: 11 },
                }}
              />
              <Tooltip content={<ChartTooltip />} />
              <Legend
                wrapperStyle={{ fontSize: 11, color: "#94a3b8" }}
                iconType="square"
              />
              <Area
                yAxisId="mbps"
                type="monotone"
                dataKey="rxMbps"
                name="Traffic In"
                stroke="#14b8a6"
                strokeWidth={1.5}
                fill="url(#rxFill)"
                isAnimationActive={false}
              />
              <Area
                yAxisId="mbps"
                type="monotone"
                dataKey="txMbps"
                name="Traffic Out"
                stroke="#ec4899"
                strokeWidth={1.5}
                fill="url(#txFill)"
                isAnimationActive={false}
              />
              <Line
                yAxisId="mbps"
                type="monotone"
                dataKey="totalMbps"
                name="Traffic Total"
                stroke="#1e3a8a"
                strokeWidth={1.8}
                dot={false}
                isAnimationActive={false}
              />
              <Line
                yAxisId="pct"
                type="stepAfter"
                dataKey="downPct"
                name="Downtime"
                stroke="#ef4444"
                strokeWidth={1.5}
                dot={false}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>
    </GlassPanel>
  );
};

/* --------------------------------- tabs ----------------------------------- */

const tabs = [
  { id: "overview", label: "Overview", icon: HiServer },
  { id: "network", label: "Network", icon: HiSignal },
  { id: "alarms", label: "Alarms", icon: HiBolt },
];

/* ================================ MODAL =================================== */

export default function DeviceDetailsModal({ device, onClose }) {
  const apiBaseUrl = useApiBaseUrl();
  const [activeTab, setActiveTab] = useState("overview");
  const [inventory, setInventory] = useState(null);
  const [loadingInventory, setLoadingInventory] = useState(false);
  const [inventoryErr, setInventoryErr] = useState(null);
  const [refreshing, setRefreshing] = useState(false);

  // Alarms tab state with user-configurable time window
  const [alarmWindow, setAlarmWindow] = useState("24h"); // 1h | 24h | 7d | 30d | custom
  const [alarmFrom, setAlarmFrom] = useState(""); // datetime-local
  const [alarmTo, setAlarmTo] = useState("");
  const [alarms, setAlarms] = useState([]);
  const [alarmsLoading, setAlarmsLoading] = useState(false);
  const [alarmsErr, setAlarmsErr] = useState(null);

  // Previous interface counters for rx/tx-per-second computation
  const prevIfaceRef = useRef(null);
  const [ifaceRates, setIfaceRates] = useState({});

  const loadInventory = useCallback(
    async ({ force = false } = {}) => {
      if (!device?.id) return;
      try {
        if (force) setRefreshing(true);
        else if (!inventory) setLoadingInventory(true);
        const url = `${apiBaseUrl}/devices/${device.id}/inventory${force ? "?refresh=1" : ""}`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Inventory request failed (${res.status})`);
        const json = await res.json();
        setInventory(json.inventory || null);
        setInventoryErr(null);

        const fresh = json.inventory?.interfaces || [];
        if (fresh.length) {
          const now = Date.now();
          const byName = {};
          fresh.forEach((i) => {
            byName[i.name] = { ts: now, rxBytes: i.rxBytes, txBytes: i.txBytes };
          });
          const prev = prevIfaceRef.current || {};
          const rates = {};
          fresh.forEach((i) => {
            const prior = prev[i.name];
            const r = ratesBetween(prior, byName[i.name]);
            if (r) rates[i.name] = r;
          });
          setIfaceRates(rates);
          prevIfaceRef.current = byName;
        }
      } catch (err) {
        setInventoryErr(err.message || String(err));
      } finally {
        setLoadingInventory(false);
        setRefreshing(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [apiBaseUrl, device?.id]
  );

  useEffect(() => {
    loadInventory();
    const t = setInterval(() => loadInventory(), 10_000);
    return () => clearInterval(t);
  }, [loadInventory]);

  // Alarm window → ISO
  const alarmRange = useMemo(() => {
    const now = new Date();
    const presets = { "1h": 3_600e3, "24h": 86_400e3, "7d": 7 * 86_400e3, "30d": 30 * 86_400e3 };
    if (alarmWindow !== "custom") {
      const offset = presets[alarmWindow] ?? 86_400e3;
      return { from: new Date(now.getTime() - offset).toISOString(), to: now.toISOString() };
    }
    if (!alarmFrom || !alarmTo) return null;
    const f = new Date(alarmFrom);
    const t = new Date(alarmTo);
    if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime()) || f >= t) return null;
    return { from: f.toISOString(), to: t.toISOString() };
  }, [alarmWindow, alarmFrom, alarmTo]);

  const loadAlarms = useCallback(async () => {
    if (!device?.id || activeTab !== "alarms") return;
    if (!alarmRange) {
      setAlarms([]);
      setAlarmsErr("Provide a valid custom date range (from < to)");
      return;
    }
    try {
      setAlarmsLoading(true);
      setAlarmsErr(null);
      const u = new URL(`${apiBaseUrl}/devices/${device.id}/alarms`);
      u.searchParams.set("from", alarmRange.from);
      u.searchParams.set("to", alarmRange.to);
      u.searchParams.set("size", "500");
      const res = await fetch(u.toString());
      if (!res.ok) throw new Error(`Alarms request failed (${res.status})`);
      const json = await res.json();
      setAlarms(json.alarms || []);
    } catch (err) {
      setAlarmsErr(err.message || String(err));
      setAlarms([]);
    } finally {
      setAlarmsLoading(false);
    }
  }, [apiBaseUrl, device?.id, activeTab, alarmRange]);

  useEffect(() => {
    loadAlarms();
    if (activeTab !== "alarms") return;
    const t = setInterval(loadAlarms, 15_000);
    return () => clearInterval(t);
  }, [loadAlarms, activeTab]);

  // Close on ESC for keyboard users
  useEffect(() => {
    const handler = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  const reachable = inventory?.reachable !== false;
  const cpu = inventory?.cpu || {};
  const mem = inventory?.memory || {};
  const storage = inventory?.storage || {};
  const partitions = storage?.partitions || [];
  const interfaces = inventory?.interfaces || [];

  const cpuSummary =
    cpu.logicalCpus != null
      ? `${cpu.logicalCpus} vCPU${cpu.logicalCpus === 1 ? "" : "s"}`
      : "—";
  const cpuSub =
    cpu.physicalCpus && cpu.vendor
      ? `${cpu.physicalCpus} physical · ${cpu.vendor}`
      : cpu.vendor || cpu.model || "";

  return (
    <div
      className="fixed inset-0 z-[1000] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="relative w-full max-w-5xl h-[92vh] flex flex-col rounded-2xl border border-white/10 bg-gradient-to-br from-slate-900 via-slate-900 to-slate-950 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-white/5">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-xl bg-sky-500/20 border border-sky-400/30 flex items-center justify-center flex-shrink-0">
              <HiCpuChip className="w-6 h-6 text-sky-300" />
            </div>
            <div className="min-w-0">
              <h2 className="text-xl font-semibold text-slate-50 truncate">
                {device?.name || "Device"}{" "}
                <span className="text-slate-400 text-base font-normal">Details</span>
              </h2>
              <div className="flex items-center gap-2 text-xs text-slate-400 mt-0.5">
                <span
                  className={`inline-block w-2 h-2 rounded-full ${
                    reachable ? "bg-emerald-400 animate-pulse" : "bg-rose-500"
                  }`}
                />
                <span className="font-mono">{device?.os?.host || inventory?.host || "—"}</span>
                {inventory?.collectedAt ? (
                  <span className="text-slate-500">· updated {timeAgo(inventory.collectedAt)}</span>
                ) : null}
              </div>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-white/5 transition-colors"
            aria-label="Close"
          >
            <HiXMark className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-5 pt-3 border-b border-white/5 flex items-center gap-1">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id)}
                className={`flex items-center gap-2 px-4 py-2.5 text-sm rounded-t-lg border-b-2 transition-all ${
                  active
                    ? "text-sky-300 border-sky-400 bg-white/5 font-semibold"
                    : "text-slate-400 border-transparent hover:text-slate-200 hover:bg-white/5"
                }`}
              >
                <Icon className="w-4 h-4" />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div
          className="flex-1 overflow-y-auto p-5 space-y-5 scrollbar-thin"
          style={{ scrollbarColor: "#334155 transparent" }}
        >
          {!reachable && inventory ? (
            <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 p-4 text-sm text-rose-200 flex items-center gap-2">
              <HiExclamationTriangle className="w-5 h-5" /> Unable to reach device:{" "}
              {inventory.error || "unknown error"}
            </div>
          ) : null}
          {inventoryErr ? (
            <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-xs text-amber-200">
              {inventoryErr}
            </div>
          ) : null}
          {loadingInventory && !inventory ? (
            <div className="text-center text-sm text-slate-400 py-10">
              Collecting device inventory…
            </div>
          ) : null}

          {activeTab === "overview" && inventory && reachable ? (
            <>
              {/* Top row: hostname / CPU / memory / storage */}
              <div className="flex flex-wrap gap-3">
                <StatCard
                  label="Hostname"
                  icon={HiComputerDesktop}
                  tone="violet"
                  value={(inventory.hostname || device?.name || "—").toUpperCase()}
                  sub={inventory.os?.name || ""}
                />
                <StatCard
                  label="CPU"
                  icon={HiCpuChip}
                  tone="violet"
                  value={cpuSummary}
                  sub={cpuSub}
                />
                <StatCard
                  label="Memory"
                  icon={HiServer}
                  tone="teal"
                  value={bytesHuman(mem.totalBytes)}
                  sub={
                    mem.availBytes
                      ? `${bytesHuman(mem.availBytes)} available`
                      : ""
                  }
                />
                <StatCard
                  label="Storage"
                  icon={HiCircleStack}
                  tone="emerald"
                  value={bytesHuman(storage.totalBytes, { binary: false })}
                  sub={
                    storage.usedBytes != null && storage.percent != null
                      ? `${bytesHuman(storage.usedBytes, { binary: false })} used (${storage.percent}%)`
                      : ""
                  }
                />
              </div>

              {/* System + RAM gauge */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <GlassPanel className="lg:col-span-2">
                  <div className="flex items-center gap-2 mb-3">
                    <HiComputerDesktop className="w-4 h-4 text-slate-400" />
                    <span className="text-[10px] uppercase tracking-widest text-slate-400 font-bold">
                      System
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2 mb-4">
                    {inventory.os?.name ? <Pill tone="blue">{inventory.os.name}</Pill> : null}
                    {inventory.os?.arch ? <Pill tone="slate">{inventory.os.arch}</Pill> : null}
                    {inventory.uptime?.human ? (
                      <Pill tone="emerald" icon={HiClock}>
                        up {inventory.uptime.human}
                      </Pill>
                    ) : null}
                    {inventory.os?.virt ? <Pill tone="violet">{inventory.os.virt}</Pill> : null}
                  </div>
                  <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                    <div className="flex justify-between border-b border-white/5 pb-2">
                      <span className="text-slate-400">Hostname</span>
                      <span className="text-slate-100 font-mono">
                        {(inventory.hostname || "—").toUpperCase()}
                      </span>
                    </div>
                    <div className="flex justify-between border-b border-white/5 pb-2">
                      <span className="text-slate-400">Kernel</span>
                      <span className="text-slate-100 font-mono">{inventory.os?.kernel || "—"}</span>
                    </div>
                    <div className="flex justify-between border-b border-white/5 pb-2">
                      <span className="text-slate-400">IP Address</span>
                      <span className="text-sky-300 font-mono">
                        {device?.os?.host || inventory.host || "—"}
                      </span>
                    </div>
                    <div className="flex justify-between border-b border-white/5 pb-2 text-right">
                      <span className="text-slate-400">Uptime</span>
                      <span className="text-slate-100">{inventory.uptime?.human || "—"}</span>
                    </div>
                  </div>
                </GlassPanel>

                <RamRing
                  percent={mem.percent}
                  usedBytes={mem.usedBytes}
                  totalBytes={mem.totalBytes}
                />
              </div>

              {/* CPU */}
              <GlassPanel>
                <div className="flex items-center gap-2 mb-3">
                  <HiCpuChip className="w-4 h-4 text-violet-300" />
                  <span className="text-[10px] uppercase tracking-widest text-slate-400 font-bold">
                    CPU
                  </span>
                </div>
                <div className="text-slate-100 font-semibold mb-2">
                  {cpu.model || "Unknown CPU"}
                </div>
                <div className="flex flex-wrap gap-2 mb-4">
                  {cpu.vendor ? <Pill tone="violet">{cpu.vendor}</Pill> : null}
                  {cpu.cpuMhz ? (
                    <Pill tone="emerald">
                      {Number.isFinite(Number(cpu.cpuMhz))
                        ? `${(Number(cpu.cpuMhz) / 1000).toFixed(2)} GHz`
                        : cpu.cpuMhz}
                    </Pill>
                  ) : null}
                  {cpu.virtualization ? (
                    <Pill tone="amber">{cpu.virtualization}</Pill>
                  ) : null}
                </div>
                <div className="rounded-xl bg-slate-800/60 border border-slate-700/40 p-4 mb-4">
                  <div className="flex items-center justify-around gap-2 text-center">
                    {[
                      { label: "Sockets", value: cpu.sockets, sep: "×" },
                      { label: "Cores / Socket", value: cpu.coresPerSocket, sep: "×" },
                      { label: "Threads / Core", value: cpu.threadsPerCore, sep: "=" },
                      { label: "Logical CPUs", value: cpu.logicalCpus, strong: true },
                    ].map((col, i, arr) => (
                      <React.Fragment key={col.label}>
                        <div className="flex-1">
                          <div
                            className={`text-2xl font-bold ${
                              col.strong ? "text-sky-300" : "text-slate-100"
                            }`}
                          >
                            {col.value ?? "—"}
                          </div>
                          <div className="text-[10px] uppercase tracking-wider text-slate-500 font-bold mt-1">
                            {col.label}
                          </div>
                        </div>
                        {i < arr.length - 1 ? (
                          <div className="text-slate-500 font-bold text-lg select-none">
                            {col.sep}
                          </div>
                        ) : null}
                      </React.Fragment>
                    ))}
                  </div>
                </div>
                <div className="text-[10px] uppercase tracking-widest text-slate-400 font-bold mb-2">
                  Cache
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  {[
                    { k: "L1D", v: cpu.caches?.l1d },
                    { k: "L1I", v: cpu.caches?.l1i },
                    { k: "L2", v: cpu.caches?.l2 },
                    { k: "L3", v: cpu.caches?.l3 },
                  ].map((c) => (
                    <div
                      key={c.k}
                      className="rounded-lg bg-slate-800/60 border border-slate-700/40 p-3"
                    >
                      <div className="text-[10px] uppercase tracking-wider text-slate-500 font-bold">
                        {c.k}
                      </div>
                      <div className="text-sm text-slate-100 font-mono mt-1 truncate" title={c.v || ""}>
                        {c.v || "—"}
                      </div>
                    </div>
                  ))}
                </div>
              </GlassPanel>

              {/* Partitions */}
              <GlassPanel>
                <div className="flex items-center gap-2 mb-2">
                  <HiFolderOpen className="w-4 h-4 text-emerald-300" />
                  <span className="text-[10px] uppercase tracking-widest text-slate-400 font-bold">
                    Partitions
                  </span>
                </div>
                {partitions.length === 0 ? (
                  <div className="text-sm text-slate-500 py-3">
                    No partition data available.
                  </div>
                ) : (
                  <div className="divide-y divide-white/5">
                    {partitions.map((p) => (
                      <PartitionRow key={`${p.source}-${p.mount}`} partition={p} />
                    ))}
                  </div>
                )}
              </GlassPanel>
            </>
          ) : null}

          {activeTab === "network" && inventory && reachable ? (
            <>
              <IfaceTrafficChart
                deviceId={device?.id}
                interfaces={interfaces}
                apiBaseUrl={apiBaseUrl}
              />
              <GlassPanel padded={false} className="p-4">
                <div className="flex items-center gap-2 mb-1">
                  <HiGlobeAlt className="w-4 h-4 text-sky-300" />
                  <span className="text-[10px] uppercase tracking-widest text-slate-400 font-bold">
                    Network Interfaces
                  </span>
                  <span className="ml-auto text-xs text-slate-500">
                    {interfaces.length} interface{interfaces.length === 1 ? "" : "s"}
                  </span>
                </div>
                <div className="text-xs text-slate-500">
                  Throughput rates are computed between polling snapshots (~10s
                  window). Totals are since last reboot.
                </div>
              </GlassPanel>
              {interfaces.length === 0 ? (
                <div className="text-sm text-slate-500 py-10 text-center">
                  No interface data available.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {interfaces.map((iface) => (
                    <InterfaceCard
                      key={iface.name}
                      iface={iface}
                      rates={ifaceRates[iface.name]}
                    />
                  ))}
                </div>
              )}
            </>
          ) : null}

          {activeTab === "alarms" ? (
            <>
              <GlassPanel padded={false} className="p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] uppercase tracking-widest text-slate-400 font-bold mr-2">
                    Window
                  </span>
                  {[
                    { k: "1h", label: "Last hour" },
                    { k: "24h", label: "Last 24h" },
                    { k: "7d", label: "Last 7 days" },
                    { k: "30d", label: "Last 30 days" },
                    { k: "custom", label: "Custom" },
                  ].map((p) => {
                    const active = alarmWindow === p.k;
                    return (
                      <button
                        key={p.k}
                        onClick={() => setAlarmWindow(p.k)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                          active
                            ? "bg-sky-500/20 text-sky-200 border-sky-400/50"
                            : "bg-slate-800/40 text-slate-300 border-slate-700/50 hover:bg-slate-700/50"
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                  <button
                    onClick={loadAlarms}
                    className="ml-auto px-3 py-1.5 rounded-lg text-xs font-medium border border-emerald-400/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25 flex items-center gap-1.5"
                  >
                    <HiArrowPath className="w-3.5 h-3.5" /> Refresh
                  </button>
                </div>
                {alarmWindow === "custom" ? (
                  <div className="mt-3 flex flex-wrap gap-3 items-end">
                    <label className="text-xs text-slate-400">
                      From
                      <input
                        type="datetime-local"
                        value={alarmFrom}
                        onChange={(e) => setAlarmFrom(e.target.value)}
                        className="block mt-1 bg-slate-800/70 border border-slate-700/50 text-slate-100 text-sm rounded-lg px-3 py-1.5 focus:outline-none focus:border-sky-400"
                      />
                    </label>
                    <label className="text-xs text-slate-400">
                      To
                      <input
                        type="datetime-local"
                        value={alarmTo}
                        onChange={(e) => setAlarmTo(e.target.value)}
                        className="block mt-1 bg-slate-800/70 border border-slate-700/50 text-slate-100 text-sm rounded-lg px-3 py-1.5 focus:outline-none focus:border-sky-400"
                      />
                    </label>
                  </div>
                ) : null}
                {alarmRange ? (
                  <div className="mt-2 text-[11px] text-slate-500">
                    Showing alarms from {new Date(alarmRange.from).toLocaleString()} to{" "}
                    {new Date(alarmRange.to).toLocaleString()}
                  </div>
                ) : null}
              </GlassPanel>

              {alarmsErr ? (
                <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                  {alarmsErr}
                </div>
              ) : null}

              <GlassPanel padded={false} className="overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-slate-800/70 text-[10px] uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="text-left px-4 py-2.5 font-bold">Time</th>
                      <th className="text-left px-4 py-2.5 font-bold">Severity</th>
                      <th className="text-left px-4 py-2.5 font-bold">Sensor</th>
                      <th className="text-left px-4 py-2.5 font-bold">Transition</th>
                      <th className="text-left px-4 py-2.5 font-bold">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {alarmsLoading && alarms.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="text-center text-slate-500 py-10">
                          Loading alarms…
                        </td>
                      </tr>
                    ) : null}
                    {!alarmsLoading && alarms.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="text-center text-slate-500 py-10">
                          <HiCheckCircle className="w-6 h-6 mx-auto mb-1 text-emerald-400/60" />
                          No alarms for this device in the selected window.
                        </td>
                      </tr>
                    ) : null}
                    {alarms.map((a, idx) => {
                      const sev = String(a.severity || "").toLowerCase();
                      const tone = sev === "critical" ? "rose" : sev === "warning" ? "amber" : "slate";
                      return (
                        <tr
                          key={`${a.timestamp}-${idx}`}
                          className="hover:bg-white/5 transition-colors"
                        >
                          <td className="px-4 py-2.5 text-xs text-slate-300 font-mono whitespace-nowrap">
                            {new Date(a.timestamp).toLocaleString()}
                          </td>
                          <td className="px-4 py-2.5">
                            <Pill tone={tone}>{sev || "info"}</Pill>
                          </td>
                          <td className="px-4 py-2.5 text-slate-100 font-medium">
                            {a.target || "—"}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-400">
                            {a.fromStatus || "—"} <span className="text-slate-600">→</span>{" "}
                            {a.toStatus || "—"}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-300">
                            {a.details || a.title || "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </GlassPanel>
            </>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between p-4 border-t border-white/5 bg-slate-950/50">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <HiShieldCheck className="w-4 h-4 text-emerald-400/60" />
            Live snapshot
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => loadInventory({ force: true })}
              disabled={refreshing}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-white text-sm font-semibold shadow disabled:opacity-60"
            >
              <HiArrowPath className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-semibold border border-white/5"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
