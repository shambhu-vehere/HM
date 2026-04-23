import { useEffect, useMemo, useState } from "react";
import io from "socket.io-client";
import {
  HiSignal,
  HiCpuChip,
  HiClock,
  HiCircleStack,
  HiExclamationTriangle,
  HiCheckCircle,
  HiNoSymbol,
  HiArrowPath,
} from "react-icons/hi2";
import { useApiConfig, useApiBaseUrl } from "../contexts/ApiConfigContext";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";

let switchesSocket = null;
function getSocket(apiUrl) {
  if (!switchesSocket) {
    switchesSocket = io(apiUrl || runtimeApiUrl());
  }
  return switchesSocket;
}

function formatUptime(sec) {
  if (sec == null || !Number.isFinite(sec)) return "—";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}

function formatRate(mbps) {
  if (mbps == null || !Number.isFinite(mbps)) return "0 Mbit/s";
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(2)} Gbit/s`;
  if (mbps >= 1) return `${mbps.toFixed(2)} Mbit/s`;
  if (mbps >= 0.001) return `${(mbps * 1000).toFixed(0)} kbit/s`;
  return `${(mbps * 1_000_000).toFixed(0)} bit/s`;
}

function statusColor(status) {
  if (status === "critical") return "bg-[#D8251B] text-white";
  if (status === "warning") return "bg-[#FFCC00] text-gray-900";
  if (status === "ok") return "bg-[#B5D510] text-gray-900";
  return "bg-gray-300 text-gray-900 dark:bg-gray-600 dark:text-gray-100";
}

function statusStripe(status) {
  if (status === "critical") return "bg-[#D8251B]";
  if (status === "warning") return "bg-[#FFCC00]";
  if (status === "ok") return "bg-[#B5D510]";
  return "bg-gray-400";
}

function MetricPill({ icon: Icon, label, value, status }) {
  return (
    <div className="flex items-center gap-2 px-3 py-2 rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
      <div className={`w-2 h-8 rounded-sm ${statusStripe(status)}`} />
      <Icon className="w-4 h-4 text-gray-500 dark:text-gray-400" />
      <div className="flex flex-col leading-tight">
        <span className="text-[10px] uppercase tracking-wider text-gray-500 dark:text-gray-400">{label}</span>
        <span className="text-sm font-semibold text-gray-900 dark:text-gray-100">{value}</span>
      </div>
    </div>
  );
}

function PortTile({ port }) {
  const down = port.operStatus !== "up";
  const stripe = down ? "bg-[#D8251B]" : statusStripe(port.status);
  const bg = down ? "bg-[#D8251B]" : "bg-white dark:bg-gray-800";
  const textColor = down ? "text-white" : "text-gray-900 dark:text-gray-100";
  const subTextColor = down ? "text-white/90" : "text-gray-600 dark:text-gray-300";
  const totalMbps = (port.inMbps || 0) + (port.outMbps || 0);

  return (
    <div
      className={`flex border border-gray-300 dark:border-gray-600 rounded-sm shadow-sm w-40 h-14 overflow-hidden text-xs ${bg}`}
      title={`${port.name}${port.alias ? ` (${port.alias})` : ""}\nAdmin: ${port.adminStatus} / Oper: ${port.operStatus}\nSpeed: ${port.speedMbps || 0} Mbps\nIn: ${formatRate(port.inMbps)} Out: ${formatRate(port.outMbps)}`}
    >
      <div className={`w-2 h-full flex-shrink-0 ${stripe}`} />
      <div className="flex flex-col justify-center px-2 flex-1 min-w-0">
        <div className={`truncate font-medium ${textColor}`}>{port.name}</div>
        <div className={`truncate mt-0.5 ${subTextColor}`}>{formatRate(totalMbps)}</div>
        {!down && port.speedMbps > 0 && (
          <div className="mt-1 h-1 w-full rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden">
            <div
              className={statusStripe(port.status)}
              style={{ width: `${Math.max(1, Math.min(100, port.utilPct || 0))}%`, height: "100%" }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function SwitchCard({ snap }) {
  const sys = snap.sys || {};
  const cpuStr = sys.cpuPct != null ? `${sys.cpuPct.toFixed(1)}%` : "N/A";
  const memStr = sys.memPct != null ? `${sys.memPct.toFixed(1)}%` : "N/A";

  // Sensor gating flags. The poller surfaces `sensors: {uptime, systemHealth,
  // networkPorts, configured}` so the UI can hide disabled pills entirely
  // instead of rendering a row of N/A placeholders for opted-out sensors.
  // Legacy payloads (`sensors` undefined) fall back to "everything on".
  const sensors = snap.sensors || {};
  const configured = sensors.configured === true;
  const showHealth = !configured || sensors.systemHealth !== false;
  const showUptime = !configured || sensors.uptime !== false;
  const showPorts = !configured || sensors.networkPorts !== false;

  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm">
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
        <div className="flex items-center gap-3">
          <div className={`w-2.5 h-2.5 rounded-full ${statusStripe(snap.status)}`} />
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">{snap.name || sys.sysName || snap.host}</h3>
              <span className="text-xs text-gray-500 dark:text-gray-400">{snap.host}</span>
            </div>
            {sys.sysDescr ? (
              <p className="text-xs text-gray-500 dark:text-gray-400 truncate max-w-3xl">{sys.sysDescr}</p>
            ) : null}
          </div>
        </div>
        <span className={`text-xs px-2 py-1 rounded ${statusColor(snap.status)}`}>
          {snap.status?.toUpperCase() || "UNKNOWN"}
        </span>
      </div>

      <div className="px-4 py-3 flex flex-wrap gap-2">
        {showHealth && (
          <>
            <MetricPill icon={HiCpuChip} label="CPU" value={cpuStr} status={snap.cpuStatus} />
            <MetricPill icon={HiCircleStack} label="Memory" value={memStr} status={snap.memStatus} />
          </>
        )}
        {showUptime && (
          <MetricPill icon={HiClock} label="Uptime" value={formatUptime(sys.uptimeSec)} status="ok" />
        )}
        {showPorts && (
          <MetricPill
            icon={HiSignal}
            label="Ports Up / Total"
            value={`${snap.ports.filter((p) => p.operStatus === "up").length} / ${snap.ports.length}`}
            status="ok"
          />
        )}
      </div>

      {snap.error && (
        <div className="mx-4 mb-3 px-3 py-2 rounded bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 text-xs flex items-center gap-2">
          <HiExclamationTriangle className="w-4 h-4" />
          {snap.error}
        </div>
      )}

      {showPorts && (
        <div className="px-4 pb-4">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-2">
            Physical Ports
          </h4>
          {snap.ports.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {configured
                ? "No ports selected in Sensor Configuration."
                : "No ports reported."}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {snap.ports.map((p) => (
                <PortTile key={p.ifIndex} port={p} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SummaryCard({ title, count, Icon, color, active, onClick }) {
  return (
    <div
      onClick={onClick}
      className={`flex-1 min-w-[150px] bg-white dark:bg-gray-800 p-4 rounded-lg shadow-sm border-l-4 ${color.border} border border-gray-200 dark:border-gray-700 cursor-pointer transition-all hover:scale-[1.02] active:scale-95 ${
        active ? "ring-2 ring-blue-400" : "opacity-80 hover:opacity-100"
      }`}
    >
      <div className="flex items-center justify-between">
        <div>
          <p className="text-[10px] uppercase tracking-wider font-bold text-gray-500 dark:text-gray-400">{title}</p>
          <p className={`text-2xl font-bold mt-1 ${color.text}`}>{count}</p>
        </div>
        <div className={`p-2 rounded-full bg-gray-50 dark:bg-gray-700 ${color.text}`}>
          <Icon className="w-6 h-6" />
        </div>
      </div>
    </div>
  );
}

export default function SwitchesSection() {
  const { apiUrl, ready } = useApiConfig();
  const apiBaseUrl = useApiBaseUrl();
  const [configured, setConfigured] = useState([]);
  const [live, setLive] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [filterStatus, setFilterStatus] = useState(null);

  useEffect(() => {
    if (!ready) return;
    (async () => {
      try {
        const res = await fetch(`${apiBaseUrl}/config/switches`);
        if (!res.ok) throw new Error(`Failed to load switches (Status: ${res.status})`);
        const data = await res.json();
        setConfigured(Array.isArray(data.switches) ? data.switches : []);
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    })();
  }, [apiBaseUrl, ready]);

  useEffect(() => {
    if (!ready) return;
    const socket = getSocket(apiUrl);
    const handler = (payload) => setLive(Array.isArray(payload) ? payload : []);
    socket.on("switches-data", handler);
    return () => socket.off("switches-data", handler);
  }, [apiUrl, ready]);

  const snapshots = useMemo(() => {
    const liveById = new Map(live.map((s) => [s.id, s]));
    return configured.map((c) => {
      const l = liveById.get(c.id);
      if (l) return l;
      return {
        id: c.id,
        name: c.name,
        host: c.host,
        vendor: c.vendor,
        system: c.system || "default",
        reachable: false,
        status: "unknown",
        sys: {},
        cpuStatus: "unknown",
        memStatus: "unknown",
        ports: [],
        error: "Waiting for first poll...",
        timestamp: 0,
      };
    });
  }, [configured, live]);

  const stats = useMemo(() => {
    const s = { total: snapshots.length, ok: 0, warning: 0, critical: 0, unknown: 0 };
    for (const x of snapshots) {
      if (x.status === "ok") s.ok++;
      else if (x.status === "warning") s.warning++;
      else if (x.status === "critical") s.critical++;
      else s.unknown++;
    }
    return s;
  }, [snapshots]);

  const filtered = useMemo(() => {
    if (!filterStatus) return snapshots;
    return snapshots.filter((s) => s.status === filterStatus);
  }, [snapshots, filterStatus]);

  if (loading) {
    return (
      <div className="mt-8">
        <h2 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2 mb-4">
          <HiSignal className="w-5 h-5" /> Network Switch Monitoring
        </h2>
        <p className="text-gray-500 dark:text-gray-400">Loading switches...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mt-8">
        <h2 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2 mb-4">
          <HiSignal className="w-5 h-5" /> Network Switch Monitoring
        </h2>
        <p className="text-red-600 dark:text-red-400">Error: {error}</p>
      </div>
    );
  }

  if (snapshots.length === 0) {
    // Nothing configured -> render nothing (don't clutter the Devices page).
    return null;
  }

  return (
    <div className="mt-8">
      <div className="mb-4 flex justify-between items-end">
        <div>
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            <HiSignal className="w-5 h-5" /> Network Switch Monitoring
          </h2>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            SNMP-polled status and per-port bandwidth for configured switches.
          </p>
        </div>
        {filterStatus && (
          <button
            onClick={() => setFilterStatus(null)}
            className="flex items-center gap-2 px-3 py-1.5 text-xs font-semibold text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-md transition-colors border border-gray-300"
          >
            <HiArrowPath className="w-3.5 h-3.5" /> Clear Filter
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-3 mb-6">
        <SummaryCard
          title="Total Switches"
          count={stats.total}
          Icon={HiSignal}
          color={{ border: "border-blue-500", text: "text-blue-600" }}
          active={filterStatus === null}
          onClick={() => setFilterStatus(null)}
        />
        <SummaryCard
          title="OK"
          count={stats.ok}
          Icon={HiCheckCircle}
          color={{ border: "border-[#B5D510]", text: "text-green-600" }}
          active={filterStatus === "ok"}
          onClick={() => setFilterStatus(filterStatus === "ok" ? null : "ok")}
        />
        <SummaryCard
          title="Warning"
          count={stats.warning}
          Icon={HiExclamationTriangle}
          color={{ border: "border-[#FFCC00]", text: "text-yellow-600" }}
          active={filterStatus === "warning"}
          onClick={() => setFilterStatus(filterStatus === "warning" ? null : "warning")}
        />
        <SummaryCard
          title="Critical"
          count={stats.critical}
          Icon={HiNoSymbol}
          color={{ border: "border-[#D8251B]", text: "text-red-600" }}
          active={filterStatus === "critical"}
          onClick={() => setFilterStatus(filterStatus === "critical" ? null : "critical")}
        />
        <SummaryCard
          title="Unknown"
          count={stats.unknown}
          Icon={HiArrowPath}
          color={{ border: "border-gray-400", text: "text-gray-500" }}
          active={filterStatus === "unknown"}
          onClick={() => setFilterStatus(filterStatus === "unknown" ? null : "unknown")}
        />
      </div>

      <div className="space-y-4">
        {filtered.map((snap) => (
          <SwitchCard key={snap.id} snap={snap} />
        ))}
      </div>
    </div>
  );
}
