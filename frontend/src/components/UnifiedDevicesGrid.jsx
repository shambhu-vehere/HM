import { useEffect, useMemo, useState } from "react";
import io from "socket.io-client";
import {
  HiMagnifyingGlass,
  HiChevronUp,
  HiChevronDown,
  HiComputerDesktop,
  HiSignal,
  HiCircleStack,
  HiBolt,
  HiArrowsRightLeft,
  HiCube,
} from "react-icons/hi2";
import { useApiConfig, useApiBaseUrl } from "../contexts/ApiConfigContext";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";

/**
 * Centralised "single pane" device view. Merges:
 *   - Servers  (from `/config/devices` + `devices-data` socket)
 *   - Switches (from `/config/switches` + `switches-data` socket)
 *   - Storage / UPS / Packet Broker / SAN Switch (from
 *     `/config/devices-all` + `generic-devices-data` socket)
 * into a single searchable, filterable, sortable grid so operators no
 * longer need to hop between tabs to see every monitored device.
 */

const TYPE_META = {
  server: { label: "Server", icon: HiComputerDesktop, color: "text-blue-600" },
  switch: { label: "Network Switch", icon: HiSignal, color: "text-indigo-600" },
  storage: { label: "Storage", icon: HiCircleStack, color: "text-emerald-600" },
  ups: { label: "UPS", icon: HiBolt, color: "text-amber-600" },
  "packet-broker": { label: "Packet Broker", icon: HiArrowsRightLeft, color: "text-violet-600" },
  "san-switch": { label: "SAN Switch", icon: HiCube, color: "text-pink-600" },
};

function StatusPill({ status }) {
  const s = String(status || "").toLowerCase();
  let bg = "bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200";
  let dot = "bg-gray-400";
  if (s === "active" || s === "ok") {
    bg = "bg-[#B5D510]/20 text-[#6f8100]";
    dot = "bg-[#B5D510]";
  } else if (s === "warning") {
    bg = "bg-[#FFCC00]/20 text-[#8a6d00]";
    dot = "bg-[#FFCC00]";
  } else if (s === "inactive" || s === "critical" || s === "down") {
    bg = "bg-[#D8251B]/20 text-[#8a1510]";
    dot = "bg-[#D8251B]";
  }
  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold ${bg}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${dot}`} />
      {status || "Unknown"}
    </span>
  );
}

function TypeBadge({ type }) {
  const meta = TYPE_META[type] || { label: type, icon: HiComputerDesktop, color: "text-gray-500" };
  const Icon = meta.icon;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-700 dark:text-gray-200">
      <Icon className={`w-4 h-4 ${meta.color}`} />
      {meta.label}
    </span>
  );
}

let unifiedSocket = null;
function getSocket(apiUrl) {
  if (!unifiedSocket) unifiedSocket = io(apiUrl || runtimeApiUrl());
  return unifiedSocket;
}

function deriveServerStatus(liveDevice) {
  // A server is "Active" if any sensor is reporting ok, otherwise use the
  // worst status seen across all sensors. Absent live data → Unknown.
  const sensors = [
    ...(liveDevice?.osSensors || []),
    ...(liveDevice?.iloSensors || []),
  ];
  if (!sensors.length) return "Unknown";
  const anyDown = sensors.some((s) => s.status === "down");
  if (anyDown) return "Inactive";
  const anyWarn = sensors.some((s) => s.status === "warning");
  if (anyWarn) return "Warning";
  return "Active";
}

export default function UnifiedDevicesGrid({ onDeviceClick }) {
  const { apiUrl, ready } = useApiConfig();
  const apiBaseUrl = useApiBaseUrl();

  const [configuredDevices, setConfiguredDevices] = useState([]);
  const [configuredSwitches, setConfiguredSwitches] = useState([]);
  const [liveDevices, setLiveDevices] = useState([]);
  const [liveSwitches, setLiveSwitches] = useState([]);
  const [genericItems, setGenericItems] = useState([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sortBy, setSortBy] = useState("name");
  const [sortDir, setSortDir] = useState("asc");

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    (async () => {
      try {
        const [dRes, sRes, gRes] = await Promise.all([
          fetch(`${apiBaseUrl}/config/devices`),
          fetch(`${apiBaseUrl}/config/switches`),
          fetch(`${apiBaseUrl}/config/devices-all`),
        ]);
        const dData = await dRes.json().catch(() => ({}));
        const sData = await sRes.json().catch(() => ({}));
        const gData = await gRes.json().catch(() => ({}));
        if (cancelled) return;
        setConfiguredDevices(Array.isArray(dData.devices) ? dData.devices : []);
        setConfiguredSwitches(Array.isArray(sData.switches) ? sData.switches : []);
        setGenericItems(Array.isArray(gData.items) ? gData.items : []);
      } catch {
        // non-fatal: grid renders whatever came back
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [apiBaseUrl, ready]);

  useEffect(() => {
    if (!ready) return;
    const socket = getSocket(apiUrl);
    const onDevices = (payload) => setLiveDevices(Array.isArray(payload) ? payload : []);
    const onSwitches = (payload) => setLiveSwitches(Array.isArray(payload) ? payload : []);
    const onGeneric = (payload) => setGenericItems(Array.isArray(payload) ? payload : []);
    socket.on("devices-data", onDevices);
    socket.on("switches-data", onSwitches);
    socket.on("generic-devices-data", onGeneric);
    return () => {
      socket.off("devices-data", onDevices);
      socket.off("switches-data", onSwitches);
      socket.off("generic-devices-data", onGeneric);
    };
  }, [apiUrl, ready]);

  // Merge configured + live state into one flat list per device type.
  const rows = useMemo(() => {
    const devicesLiveById = new Map(liveDevices.map((d) => [d.id, d]));
    const switchesLiveById = new Map(liveSwitches.map((s) => [s.id, s]));

    const out = [];

    for (const d of configuredDevices) {
      const live = devicesLiveById.get(d.id);
      const status = deriveServerStatus(live);
      const metrics = [];
      const osCount = Array.isArray(d.osSensors) ? d.osSensors.length : 0;
      const iloCount = Array.isArray(d.iloSensors) ? d.iloSensors.length : 0;
      if (osCount || iloCount) metrics.push(`${osCount} OS · ${iloCount} iLO sensors`);
      out.push({
        id: `server:${d.id}`,
        rawId: d.id,
        name: d.name || d.os?.host || d.ilo?.host || "",
        host: d.os?.host || d.ilo?.host || "",
        type: "server",
        status,
        metrics: metrics.join(" · "),
        raw: d,
      });
    }

    for (const s of configuredSwitches) {
      const live = switchesLiveById.get(s.id);
      const status = live?.status
        ? live.status.charAt(0).toUpperCase() + live.status.slice(1)
        : "Unknown";
      const upPorts = (live?.ports || []).filter((p) => p.operStatus === "up").length;
      const totalPorts = (live?.ports || []).length;
      const metrics = totalPorts
        ? `${upPorts}/${totalPorts} ports up`
        : s.vendor
          ? `Vendor: ${s.vendor}`
          : "";
      out.push({
        id: `switch:${s.id}`,
        rawId: s.id,
        name: s.name || s.host || "",
        host: s.host || "",
        type: "switch",
        status,
        metrics,
        raw: s,
      });
    }

    for (const g of genericItems) {
      out.push({
        id: `${g.type}:${g.id}`,
        rawId: g.id,
        name: g.name || g.host || "",
        host: g.host || "",
        type: g.type,
        status: g.status || "Unknown",
        metrics: [g.vendor, g.mode === "trap" ? "SNMP Trap" : g.mode === "poll" ? "SNMP Poll" : ""]
          .filter(Boolean)
          .join(" · "),
        raw: g,
      });
    }

    return out;
  }, [configuredDevices, configuredSwitches, liveDevices, liveSwitches, genericItems]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (typeFilter !== "all" && r.type !== typeFilter) return false;
      if (statusFilter !== "all" && r.status.toLowerCase() !== statusFilter) return false;
      if (q) {
        const hay = `${r.name} ${r.host} ${r.type} ${r.status} ${r.metrics}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, typeFilter, statusFilter, search]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    const dir = sortDir === "desc" ? -1 : 1;
    list.sort((a, b) => {
      const av = String(a[sortBy] ?? "").toLowerCase();
      const bv = String(b[sortBy] ?? "").toLowerCase();
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return 0;
    });
    return list;
  }, [filtered, sortBy, sortDir]);

  // Summary counts (always reflect the full inventory, independent of
  // search/filter so operators can see the global picture at a glance).
  const summary = useMemo(() => {
    const s = { total: rows.length, active: 0, warning: 0, inactive: 0, unknown: 0 };
    for (const r of rows) {
      const st = r.status.toLowerCase();
      if (st === "active" || st === "ok") s.active++;
      else if (st === "warning") s.warning++;
      else if (st === "inactive" || st === "critical" || st === "down") s.inactive++;
      else s.unknown++;
    }
    return s;
  }, [rows]);

  const typeOptions = useMemo(() => {
    const set = new Set(rows.map((r) => r.type));
    return [{ id: "all", label: "All Types" }, ...Array.from(set).map((id) => ({ id, label: TYPE_META[id]?.label || id }))];
  }, [rows]);

  const toggleSort = (col) => {
    if (sortBy === col) setSortDir(sortDir === "asc" ? "desc" : "asc");
    else { setSortBy(col); setSortDir("asc"); }
  };

  const SortIcon = ({ col }) => {
    if (sortBy !== col) return <span className="inline-block w-3 h-3 opacity-30" />;
    return sortDir === "asc" ? (
      <HiChevronUp className="inline w-3 h-3" />
    ) : (
      <HiChevronDown className="inline w-3 h-3" />
    );
  };

  return (
    <div className="mb-8 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 shadow-sm">
      <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700 flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[200px]">
          <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">All Devices</h2>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Unified view across Servers, Switches, Storage, UPS, Packet Brokers and SAN Switches.
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="px-2 py-1 rounded bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200">Total: <b>{summary.total}</b></span>
          <span className="px-2 py-1 rounded bg-[#B5D510]/15 text-[#6f8100]">Active: <b>{summary.active}</b></span>
          <span className="px-2 py-1 rounded bg-[#FFCC00]/15 text-[#8a6d00]">Warning: <b>{summary.warning}</b></span>
          <span className="px-2 py-1 rounded bg-[#D8251B]/15 text-[#8a1510]">Inactive: <b>{summary.inactive}</b></span>
          {summary.unknown > 0 && (
            <span className="px-2 py-1 rounded bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-200">Unknown: <b>{summary.unknown}</b></span>
          )}
        </div>
      </div>

      <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700 flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <HiMagnifyingGlass className="absolute left-2 top-2.5 w-4 h-4 text-gray-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, IP, type, status..."
            className="w-full pl-8 pr-3 py-2 text-sm rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
          />
        </div>

        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="px-3 py-2 text-sm rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
        >
          {typeOptions.map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 text-sm rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
        >
          <option value="all">All Status</option>
          <option value="active">Active</option>
          <option value="warning">Warning</option>
          <option value="inactive">Inactive</option>
          <option value="unknown">Unknown</option>
        </select>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left text-gray-900 dark:text-gray-100">
          <thead className="bg-gray-50 dark:bg-gray-700/50 text-xs uppercase tracking-wider text-gray-600 dark:text-gray-300">
            <tr>
              <th className="py-2.5 px-4 cursor-pointer select-none" onClick={() => toggleSort("name")}>
                Name <SortIcon col="name" />
              </th>
              <th className="py-2.5 px-4 cursor-pointer select-none" onClick={() => toggleSort("host")}>
                IP Address <SortIcon col="host" />
              </th>
              <th className="py-2.5 px-4 cursor-pointer select-none" onClick={() => toggleSort("type")}>
                Type <SortIcon col="type" />
              </th>
              <th className="py-2.5 px-4 cursor-pointer select-none" onClick={() => toggleSort("status")}>
                Status <SortIcon col="status" />
              </th>
              <th className="py-2.5 px-4">Details</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={5} className="py-6 text-center text-gray-500">Loading devices...</td></tr>
            ) : sorted.length === 0 ? (
              <tr><td colSpan={5} className="py-6 text-center text-gray-500">
                {rows.length === 0 ? "No devices configured yet." : "No devices match the current filters."}
              </td></tr>
            ) : (
              sorted.map((r) => (
                <tr
                  key={r.id}
                  onClick={() => onDeviceClick?.(r)}
                  className="border-t border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/40 cursor-pointer"
                >
                  <td className="py-2.5 px-4 font-medium">{r.name || "—"}</td>
                  <td className="py-2.5 px-4 font-mono text-xs text-gray-700 dark:text-gray-300">{r.host || "—"}</td>
                  <td className="py-2.5 px-4"><TypeBadge type={r.type} /></td>
                  <td className="py-2.5 px-4"><StatusPill status={r.status} /></td>
                  <td className="py-2.5 px-4 text-xs text-gray-500 dark:text-gray-400">{r.metrics || "—"}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
