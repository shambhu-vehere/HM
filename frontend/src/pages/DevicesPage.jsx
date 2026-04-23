import React, { useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApiBaseUrl, useApiUrl, useApiConfig } from '../contexts/ApiConfigContext';
import { HiPlus, HiChevronDown, HiChevronRight, HiFlag, HiXMark, HiCheck, HiTrash, HiCommandLine, HiCpuChip, HiSignal, HiExclamationTriangle, HiNoSymbol, HiArrowPath } from "react-icons/hi2";
import io from "socket.io-client";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";
import SwitchesSection from "../components/SwitchesSection";
import DeviceDetailsModal from "../components/DeviceDetailsModal";
import UnifiedDevicesGrid from "../components/UnifiedDevicesGrid";

// HP iLO specific sensors
const ILO_SENSORS = [
  "Fans", "Fan Redundancy", "Temperatures", "Power Supplies", 
  "Power", "Smart Storage Energy Pack", "Storage", 
  "Network", "Processors", "Memory", "BIOS/Hardware Health",
  "Physical Drive 1", "Physical Drive 2"
];

// Technical details lookup
const MONITORING_DETAILS = {
  os: {
    ping: "Command: ICMP Echo Request (Simulation)",
    cpu: "Command: top -bn1 | grep 'Cpu(s)' | awk '{print 100 - $8}'",
    memory: "Command: free -m | awk 'NR==2{printf \"%.2f\", $3*100/$2 }'",
    disk: "Command: df -h / | awk 'NR==2 {print $5}'",
    default: "Command: systemctl is-active [sensor]"
  },
  ilo: {
    "BIOS/Hardware Health": "SNMP OID: .1.3.6.1.4.1.232.6.1.3.0",
    "Fans": "SNMP OID: .1.3.6.1.4.1.232.6.2.6.4.0",
    "Temperatures": "SNMP OID: .1.3.6.1.4.1.232.6.2.6.8.0",
    "Power Supplies": "SNMP OID: .1.3.6.1.4.1.232.6.2.9.1.0",
    "Network": "SNMP OID: .1.3.6.1.4.1.232.11.2.14.1.1.4.0",
    default: "SNMP OID: HP-iLO-Standard-MIB"
  }
};

const SummaryCard = ({ title, count, icon: Icon, colorClass, borderClass, active, onClick }) => (
  <div 
    onClick={onClick}
    className={`flex-1 min-w-[150px] bg-white dark:bg-gray-800 p-4 rounded-lg shadow-sm border-l-4 ${borderClass} border border-gray-200 dark:border-gray-700 cursor-pointer transition-all hover:scale-[1.02] active:scale-95 ${active ? 'ring-2 ring-blue-400 ring-offset-2 dark:ring-offset-gray-900' : 'opacity-80 hover:opacity-100'}`}
  >
    <div className="flex items-center justify-between">
      <div>
        <p className="text-[10px] uppercase tracking-wider font-bold text-gray-500 dark:text-gray-400">{title}</p>
        <p className={`text-2xl font-bold mt-1 ${colorClass}`}>{count}</p>
      </div>
      <div className={`p-2 rounded-full bg-gray-50 dark:bg-gray-700 ${colorClass}`}>
        <Icon className="w-6 h-6" />
      </div>
    </div>
  </div>
);

const SensorTile = ({ name, value, status, onClick, title }) => {
  let colorClass = "bg-gray-400"; 
  let bgClass = "bg-white dark:bg-gray-800";
  let textClass = "text-gray-900 dark:text-white";

  if (status === "ok") colorClass = "bg-[#B5D510]";
  else if (status === "warning") colorClass = "bg-[#FFCC00]";
  else if (status === "down") {
    colorClass = "bg-[#D8251B]";
    bgClass = "bg-[#D8251B]";
    textClass = "text-white";
  }

  return (
    <div 
      onClick={onClick}
      title={title || `${name} — ${value}`}
      className={`flex border border-gray-300 dark:border-gray-600 shadow-sm w-36 h-12 overflow-hidden text-xs cursor-pointer hover:opacity-80 transition-opacity ${bgClass}`}
    >
      <div className={`w-2 h-full flex-shrink-0 ${colorClass}`}></div>
      <div className="flex flex-col justify-center px-2 flex-1 min-w-0">
        <div className={`truncate font-medium ${textClass}`}>{name}</div>
        <div className={`truncate mt-0.5 opacity-80 ${textClass}`}>{value}</div>
      </div>
    </div>
  );
};

const RemoteFileEditor = ({ ip, sensorName, type, initialPath, onClose, onSavePath, onDelete }) => {
  const apiBaseUrl = useApiBaseUrl();
  const [path, setPath] = useState(initialPath || "");
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [discovering, setDiscovering] = useState(false);

  const techInfo = MONITORING_DETAILS[type][sensorName] || MONITORING_DETAILS[type].default.replace("[sensor]", sensorName);

  useEffect(() => {
    if (!initialPath && type === 'os') {
      const discover = async () => {
        setDiscovering(true);
        try {
          const res = await fetch(`${apiBaseUrl}/discover-config?ip=${ip}&sensor=${sensorName}`);
          if (res.ok) {
            const data = await res.json();
            if (data.path) {
              setPath(data.path);
              setTimeout(() => { fetchFile(data.path); onSavePath(data.path); }, 100);
            }
          }
        } catch (err) {} finally { setDiscovering(false); }
      };
      discover();
    } else if (initialPath) { fetchFile(initialPath); }
  }, [initialPath]);

  const fetchFile = async (manualPath) => {
    const pathToUse = manualPath || path;
    if (!pathToUse) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${apiBaseUrl}/remote-file?ip=${ip}&path=${encodeURIComponent(pathToUse)}`);
      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.error || "Failed to read file");
      }
      const data = await res.json();
      setContent(data.content || "");
      setHasLoaded(true);
    } catch (err) { setError(err.message); } finally { setLoading(false); }
  };

  const saveFile = async () => {
    setSaving(true);
    try {
      const res = await fetch(`${apiBaseUrl}/remote-file`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ip, path, content }),
      });
      if (!res.ok) throw new Error("Failed to save file");
      alert("File saved successfully!");
      onClose();
    } catch (err) { alert(err.message); } finally { setSaving(false); }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-white dark:bg-gray-900 w-full max-w-4xl max-h-[90vh] rounded-lg shadow-2xl flex flex-col border border-gray-200 dark:border-gray-700">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/20">
          <div className="flex flex-col gap-1">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              {sensorName}
              <span className="text-xs font-normal text-gray-500 bg-gray-100 dark:bg-gray-800 px-2 py-0.5 rounded">@{ip}</span>
            </h3>
            <div className="flex items-center gap-2 text-[10px] text-blue-600 dark:text-blue-400 font-mono bg-blue-50 dark:bg-blue-900/20 px-2 py-1 rounded border border-blue-100 dark:border-blue-900/30">
              {type === 'os' ? <HiCommandLine className="w-3 h-3" /> : <HiCpuChip className="w-3 h-3" />}
              {techInfo}
            </div>
            {type === 'os' && (
              <div className="flex items-center gap-2 mt-2">
                <input type="text" value={path} onChange={(e) => setPath(e.target.value)} placeholder={discovering ? "Searching for config..." : "Config path (e.g. /etc/kibana/kibana.yml)"} className="text-xs bg-white dark:bg-black border border-gray-200 dark:border-gray-800 px-2 py-1 rounded w-96 focus:ring-1 focus:ring-blue-500" />
                {!hasLoaded && !discovering && <button onClick={() => { fetchFile(); onSavePath(path); }} className="text-xs bg-blue-600 text-white px-3 py-1 rounded">Load</button>}
                {discovering && <div className="text-[10px] text-blue-500 italic animate-pulse">Auto-discovering...</div>}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => { if(window.confirm(`Delete sensor "${sensorName}"?`)) onDelete(); }} className="p-2 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/10 rounded-full"><HiTrash className="w-5 h-5" /></button>
            <button onClick={onClose} className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full text-gray-500"><HiXMark className="w-6 h-6" /></button>
          </div>
        </div>
        <div className="flex-1 overflow-hidden p-4">
          {type === 'ilo' ? (
            <div className="h-full flex flex-col items-center justify-center text-gray-500 gap-4">
              <HiCpuChip className="w-16 h-16 text-gray-200 dark:text-gray-700" />
              <div className="text-center max-w-md">
                <p className="font-semibold text-gray-700 dark:text-gray-300">Hardware Sensor Monitoring</p>
                <p className="text-sm opacity-80 mt-1">This sensor is monitored directly via SNMP OID. Hardware configurations cannot be edited from this interface.</p>
              </div>
            </div>
          ) : loading ? ( <div className="h-full flex items-center justify-center text-gray-500">Loading {path}...</div>
          ) : error ? ( <div className="h-full flex items-center justify-center text-red-500 text-center">Error: {error}</div>
          ) : !hasLoaded ? ( <div className="h-full flex items-center justify-center text-gray-400 italic">Enter a config path to start editing.</div>
          ) : ( <textarea value={content} onChange={(e) => setContent(e.target.value)} className="w-full h-full bg-gray-50 dark:bg-black font-mono text-sm p-4 border border-gray-200 dark:border-gray-800 rounded focus:ring-1 focus:ring-blue-500 text-gray-900 dark:text-gray-300 resize-none shadow-inner" spellCheck="false" />
          )}
        </div>
        <div className="p-4 border-t border-gray-200 dark:border-gray-700 flex justify-end gap-3 bg-gray-50 dark:bg-gray-800/50">
          <button onClick={onClose} className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 rounded">Cancel</button>
          {type === 'os' && (
            <button disabled={!hasLoaded || saving} onClick={saveFile} className={`px-6 py-2 text-sm font-medium text-white rounded flex items-center gap-2 ${(!hasLoaded || saving) ? 'bg-gray-400' : 'bg-green-600 hover:bg-green-700'}`}>
              {saving ? 'Saving...' : <><HiCheck className="w-4 h-4" /> Save Changes</>}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

// ---- Virtual sensors (PRTG-style expansion) ---------------------------------
// Some OS "sensors" (Partitions, Network Ports) don't map 1:1 to a single
// tile — they expand into N tiles, one per filesystem / interface. The user
// adds/removes them from the device config just like any other sensor; if
// they remove "Partitions" the partition tiles disappear automatically.
const VIRTUAL_OS_SENSORS = new Set(["partitions", "network ports"]);

function isVirtualOsSensor(raw) {
  const name = (typeof raw === "string" ? raw : raw?.name || "").toLowerCase();
  return VIRTUAL_OS_SENSORS.has(name);
}

function formatBytesShort(bytes) {
  if (!Number.isFinite(bytes)) return "—";
  const units = ["B", "K", "M", "G", "T", "P"];
  let v = Math.abs(bytes);
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const fixed = v >= 100 || i === 0 ? 0 : 1;
  return `${v.toFixed(fixed)}${units[i]}`;
}

function partitionStatus(pct) {
  if (!Number.isFinite(pct)) return "unknown";
  if (pct >= 90) return "down";
  if (pct >= 75) return "warning";
  return "ok";
}

function formatRate(bps) {
  if (!Number.isFinite(bps) || bps < 0) return "0 Mbit/s";
  const bitsPerSec = bps * 8;
  const mbps = bitsPerSec / 1e6;
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(2)} Gbit/s`;
  if (mbps >= 1) return `${mbps.toFixed(2)} Mbit/s`;
  const kbps = bitsPerSec / 1000;
  if (kbps >= 1) return `${kbps.toFixed(1)} kbit/s`;
  return `${bitsPerSec.toFixed(0)} bit/s`;
}

const DeviceNode = ({ device, liveData, filterStatus, onUpdateDevice, onEditSensor, onOpenDetails }) => {
  const [expanded, setExpanded] = useState(true);
  const apiBaseUrl = useApiBaseUrl();

  // Inventory + per-interface rate calc (only fetched when expanded AND a
  // virtual sensor is configured — otherwise we don't hit SSH at all).
  const [inventory, setInventory] = useState(null);
  const [inventoryError, setInventoryError] = useState(null);
  const [inventoryLoading, setInventoryLoading] = useState(false);
  const prevIfacesRef = useRef(null);
  const [ifaceRates, setIfaceRates] = useState({});

  const needsInventory = (device.osSensors || []).some(isVirtualOsSensor);

  useEffect(() => {
    if (!expanded || !needsInventory || !device?.id) return undefined;
    let cancelled = false;

    const load = async () => {
      try {
        setInventoryLoading(true);
        const res = await fetch(`${apiBaseUrl}/devices/${device.id}/inventory`);
        if (!res.ok) {
          if (!cancelled) {
            setInventoryError(`inventory fetch failed (HTTP ${res.status})`);
            setInventoryLoading(false);
          }
          return;
        }
        const json = await res.json();
        if (cancelled) return;
        const inv = json.inventory || null;
        setInventory(inv);
        // Surface backend-side errors (SSH auth fail, unreachable host, …)
        // so the operator sees *why* there are no tiles instead of an
        // infinite "Loading…" label.
        setInventoryError(inv?.reachable === false ? (inv.error || "device unreachable") : null);
        setInventoryLoading(false);

        // Compute instantaneous bitrate from two successive counter snapshots.
        const ts = inv?.collectedAt ? Date.parse(inv.collectedAt) || Date.now() : Date.now();
        const prev = prevIfacesRef.current;
        const nextRates = {};
        if (inv?.interfaces && prev && prev.interfaces && prev.ts && ts > prev.ts) {
          const dt = (ts - prev.ts) / 1000;
          for (const iface of inv.interfaces) {
            const p = prev.interfaces.find((x) => x.name === iface.name);
            if (!p || dt <= 0) continue;
            const rxDelta = Math.max(0, (iface.rxBytes || 0) - (p.rxBytes || 0));
            const txDelta = Math.max(0, (iface.txBytes || 0) - (p.txBytes || 0));
            nextRates[iface.name] = {
              rxBps: rxDelta / dt,
              txBps: txDelta / dt,
              totalBps: (rxDelta + txDelta) / dt,
            };
          }
        }
        prevIfacesRef.current = { interfaces: inv?.interfaces || [], ts };
        if (Object.keys(nextRates).length) setIfaceRates(nextRates);
      } catch (err) {
        if (!cancelled) {
          setInventoryError(err?.message || "inventory fetch error");
          setInventoryLoading(false);
        }
      }
    };

    load();
    const t = setInterval(load, 10_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [expanded, needsInventory, apiBaseUrl, device?.id]);

  const getSensorDisplay = (s, liveList) => {
    const name = typeof s === 'string' ? s : s.name;
    const live = (liveList || []).find(l => l.name === name);
    return { name, value: live?.value || "Loading...", status: live?.status || "unknown" };
  };

  // Expand virtual sensors (Partitions / Network Ports) into one tile per
  // filesystem / interface, PRTG-style. Regular sensors pass through.
  //
  // When the sensor entry is stored as `{name, targets:[...]}` (via the new
  // Target Picker in Configuration) we filter the inventory to just those
  // mountpoints / interface names. When `targets` is undefined (legacy data)
  // every discovered item is rendered so existing devices keep working.
  const expandOsSensor = (raw) => {
    const name = (typeof raw === "string" ? raw : raw?.name || "").toLowerCase();
    const targets = Array.isArray(raw?.targets) ? raw.targets : null;
    const hasExplicitSelection = targets !== null;
    const matchTarget = (value) => !hasExplicitSelection || targets.includes(value);

    if (name === "partitions") {
      // Backend failed to reach the device → show a clear error tile
      // instead of an ambiguous "scanning…" spinner. Operator can now
      // tell the difference between "still loading" and "auth failed".
      if (inventoryError && !inventory?.storage?.partitions?.length) {
        return [{
          name: "Disk Free",
          value: "unreachable",
          status: "down",
          kind: "virtual",
          virtualType: "partition",
          sourceSensor: "Partitions",
          title: `Could not collect partition data: ${inventoryError}`,
        }];
      }

      const allParts = inventory?.storage?.partitions || [];
      const parts = hasExplicitSelection
        ? allParts.filter((p) => matchTarget(p.mount))
        : allParts;

      if (!parts.length) {
        if (hasExplicitSelection && targets.length === 0) {
          return [{
            name: "Disk Free",
            value: "no mounts selected",
            status: "unknown",
            kind: "virtual",
            virtualType: "partition",
            sourceSensor: "Partitions",
            title: "Pick partitions in Configuration → Devices → Hardware Sensors.",
          }];
        }
        if (hasExplicitSelection && allParts.length > 0) {
          // User picked mountpoints that don't exist on the server anymore
          return [{
            name: "Disk Free",
            value: "targets missing on server",
            status: "warning",
            kind: "virtual",
            virtualType: "partition",
            sourceSensor: "Partitions",
            title: `Configured mountpoints (${targets.join(", ")}) were not found on ${device.os?.host || "the server"}. Re-probe in Configuration.`,
          }];
        }
        return [{
          name: "Disk Free",
          value: inventoryLoading ? "Loading…" : "collecting…",
          status: "unknown",
          kind: "virtual",
          virtualType: "partition",
          sourceSensor: "Partitions",
          title: "Fetching partition data over SSH.",
        }];
      }
      return parts.map((p) => ({
        name: `Disk Free: ${p.mount}`,
        value: Number.isFinite(p.percent)
          ? `${p.percent}% · ${formatBytesShort(p.totalBytes - p.usedBytes)} free`
          : "—",
        status: partitionStatus(p.percent),
        kind: "virtual",
        virtualType: "partition",
        sourceSensor: "Partitions",
        title: `${p.source} → ${p.mount}  (${formatBytesShort(p.usedBytes)} / ${formatBytesShort(p.totalBytes)})`,
      }));
    }

    if (name === "network ports") {
      if (inventoryError && !inventory?.interfaces?.length) {
        return [{
          name: "Network Ports",
          value: "unreachable",
          status: "down",
          kind: "virtual",
          virtualType: "port",
          sourceSensor: "Network Ports",
          title: `Could not collect interface data: ${inventoryError}`,
        }];
      }

      const allIfaces = inventory?.interfaces || [];
      const ifaces = hasExplicitSelection
        ? allIfaces.filter((i) => matchTarget(i.name))
        : allIfaces;

      if (!ifaces.length) {
        if (hasExplicitSelection && targets.length === 0) {
          return [{
            name: "Network Ports",
            value: "no ports selected",
            status: "unknown",
            kind: "virtual",
            virtualType: "port",
            sourceSensor: "Network Ports",
            title: "Pick interfaces in Configuration → Devices → Hardware Sensors.",
          }];
        }
        if (hasExplicitSelection && allIfaces.length > 0) {
          return [{
            name: "Network Ports",
            value: "targets missing on server",
            status: "warning",
            kind: "virtual",
            virtualType: "port",
            sourceSensor: "Network Ports",
            title: `Configured interfaces (${targets.join(", ")}) were not found. Re-probe in Configuration.`,
          }];
        }
        return [{
          name: "Network Ports",
          value: inventoryLoading ? "Loading…" : "collecting…",
          status: "unknown",
          kind: "virtual",
          virtualType: "port",
          sourceSensor: "Network Ports",
          title: "Fetching interface data over SSH.",
        }];
      }
      return ifaces.map((iface, idx) => {
        const up = iface.operState === "up";
        const rate = ifaceRates[iface.name];
        const idxLabel = String(idx + 1).padStart(3, "0");
        return {
          name: `(${idxLabel}) ${iface.name} Traffic`,
          value: up
            ? (rate ? formatRate(rate.totalBps) : "0 Mbit/s")
            : (iface.operState || "Down").toString().toUpperCase(),
          status: up ? "ok" : "down",
          kind: "virtual",
          virtualType: "port",
          sourceSensor: "Network Ports",
          title: `${iface.name}  ·  ${iface.mac || ""}  ·  ${(iface.ipv4 || []).join(", ") || "no IPv4"}`,
        };
      });
    }

    const d = getSensorDisplay(raw, liveData?.osSensors);
    return [{ ...d, kind: "sensor" }];
  };

  // Full expanded OS tile list (sensors + virtual partition/port tiles).
  const osTiles = (device.osSensors || []).flatMap(expandOsSensor);

  const configuredIlo = Array.isArray(device.iloSensors) ? device.iloSensors : [];
  const iloNames = configuredIlo.length > 0 ? configuredIlo : ILO_SENSORS;
  const iloSensors = iloNames.map(s => getSensorDisplay(s, liveData?.iloSensors));

  const filteredOs = filterStatus ? osTiles.filter(s => s.status === filterStatus) : osTiles;
  const filteredIlo = filterStatus ? iloSensors.filter(s => s.status === filterStatus) : iloSensors;

  const handleAddSensor = async (type) => {
    const sensorName = window.prompt(`Enter name for new ${type === 'os' ? 'OS' : 'iLO'} sensor:`);
    if (!sensorName || !sensorName.trim()) return;
    const updatedDevice = { ...device };
    const newSensor = { name: sensorName.trim(), configPath: "" };
    if (type === 'os') updatedDevice.osSensors = [...(updatedDevice.osSensors || []), newSensor];
    else updatedDevice.iloSensors = [...(updatedDevice.iloSensors || []), newSensor];
    if (onUpdateDevice) await onUpdateDevice(updatedDevice);
  };

  const handleTileClick = (tile) => {
    if (tile.kind === "virtual") {
      onOpenDetails?.(device);
      return;
    }
    onEditSensor(device.id, tile.name, 'os');
  };

  if (filterStatus && filteredOs.length === 0 && filteredIlo.length === 0) return null;

  return (
    <div className="mb-4 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-sm overflow-hidden shadow-sm">
      <div className="flex items-center justify-between p-2.5 bg-gray-50 dark:bg-gray-700/50 cursor-pointer select-none border-b border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-700" onClick={() => setExpanded(!expanded)}>
        <div className="flex items-center gap-2">
          <div className="w-4 h-4 flex items-center justify-center text-gray-500">{expanded ? <HiChevronDown /> : <HiChevronRight />}</div>
          <HiFlag className="w-4 h-4 text-gray-400" />
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onOpenDetails?.(device); }}
            title="Open device details"
            className="font-semibold text-gray-800 dark:text-gray-100 cursor-pointer hover:text-sky-500 dark:hover:text-sky-300 hover:underline underline-offset-2 transition-colors bg-transparent border-0 p-0 m-0"
          >
            {device.name}
          </button>
          <div className="flex gap-4 text-[10px] uppercase tracking-wider font-bold text-gray-400 ml-4">
            <span>OS IP: <span className="text-blue-500 font-mono">{device.os?.host || "N/A"}</span></span>
            <span>iLO IP: <span className="text-purple-500 font-mono">{device.ilo?.host || "N/A"}</span></span>
          </div>
        </div>
      </div>
      {expanded && (
        <div className="p-3 pl-8 flex flex-col gap-5">
          {filteredOs.length > 0 && (
            <div className="flex flex-col gap-2 border-l-2 border-gray-200 dark:border-gray-600 pl-4">
              <div className="flex items-center gap-2 text-[11px] uppercase tracking-widest text-gray-500 dark:text-gray-400 font-bold mb-1">OS Services</div>
              <div className="flex flex-wrap gap-1.5">
                {filteredOs.map((s, idx) => (
                  <SensorTile
                    key={`${s.kind}-${s.name}-${idx}`}
                    name={s.name}
                    value={s.value}
                    status={s.status}
                    title={s.title}
                    onClick={() => handleTileClick(s)}
                  />
                ))}
                {!filterStatus && <div onClick={() => handleAddSensor('os')} className="flex items-center gap-1 border border-dashed border-gray-300 dark:border-gray-600 shadow-sm w-36 h-12 overflow-hidden text-xs cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700 justify-center text-blue-600 font-medium"><HiPlus className="w-3.5 h-3.5" /> Add Sensor</div>}
              </div>
            </div>
          )}
          {filteredIlo.length > 0 && (
            <div className="flex flex-col gap-2 border-l-2 border-gray-200 dark:border-gray-600 pl-4">
              <div className="flex items-center gap-2 text-[11px] uppercase tracking-widest text-gray-500 dark:text-gray-400 font-bold mb-1">iLO Health</div>
              <div className="flex flex-wrap gap-1.5">
                {filteredIlo.map((s, idx) => <SensorTile key={idx} name={s.name} value={s.value} status={s.status} onClick={() => onEditSensor(device.id, s.name, 'ilo')} />)}
                {!filterStatus && <div onClick={() => handleAddSensor('ilo')} className="flex items-center gap-1 border border-dashed border-gray-300 dark:border-gray-600 shadow-sm w-36 h-12 overflow-hidden text-xs cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700 justify-center text-blue-600 font-medium"><HiPlus className="w-3.5 h-3.5" /> Add Sensor</div>}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

let devicesSocket = null;
function getSocket(apiUrl) {
  if (!devicesSocket) devicesSocket = io(apiUrl || runtimeApiUrl());
  return devicesSocket;
}

export default function DevicesPage() {
  const { apiBaseUrl, apiUrl, ready } = useApiConfig();
  const [devices, setDevices] = useState([]);
  const [liveDeviceData, setLiveDeviceData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [editingSensor, setEditingSensor] = useState(null);
  const [filterStatus, setFilterStatus] = useState(null); // 'ok', 'warning', 'down'
  const [detailsDevice, setDetailsDevice] = useState(null);
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    if (!ready) return;
    const fetchDevices = async () => {
      try {
        const res = await fetch(`${apiBaseUrl}/config/devices`);
        if (!res.ok) throw new Error(`Failed to load devices (Status: ${res.status})`);
        const data = await res.json();
        setDevices(data.devices || []);
      } catch (err) { setError(err.message); } finally { setLoading(false); }
    };
    fetchDevices();
  }, [apiBaseUrl, ready]);

  // Deep-link support: when the alarm status bar (or the Alarms page) sends
  // the user here with `?device=<id|name|host>`, auto-open the details
  // modal for that device so they land directly on the context they need.
  useEffect(() => {
    const target = searchParams.get("device");
    if (!target || devices.length === 0) return;
    const needle = String(target).toLowerCase();
    const match = devices.find((d) => {
      const candidates = [d.id, d.name, d.os?.host, d.ilo?.host]
        .filter(Boolean)
        .map((v) => String(v).toLowerCase());
      return candidates.includes(needle);
    });
    if (match) {
      setDetailsDevice(match);
      // Strip the query param once consumed so refreshing doesn't keep
      // re-opening the modal after the operator closes it.
      const sp = new URLSearchParams(searchParams);
      sp.delete("device");
      setSearchParams(sp, { replace: true });
    }
  }, [searchParams, devices, setSearchParams]);

  const updateDevice = async (updatedDevice) => {
    try {
      const newList = devices.map(d => d.id === updatedDevice.id ? updatedDevice : d);
      const res = await fetch(`${apiBaseUrl}/config/devices`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ devices: newList }),
      });
      if (!res.ok) throw new Error("Failed to save device");
      const data = await res.json();
      setDevices(data.devices || []);
    } catch (err) { alert("Error: " + err.message); }
  };

  const handleEditSensor = (deviceId, sensorName, type) => {
    const device = devices.find(d => d.id === deviceId);
    if (!device) return;
    const sensorList = type === 'os' ? device.osSensors : device.iloSensors;
    const sensorConfig = (sensorList || []).find(s => (typeof s === 'string' ? s === sensorName : s.name === sensorName));
    const path = typeof sensorConfig === 'object' ? sensorConfig.configPath : "";
    const ip = type === 'os' ? device.os?.host : device.ilo?.host;
    setEditingSensor({ deviceId, sensorName, type, ip, path });
  };

  const handleDeleteSensor = () => {
    if (!editingSensor) return;
    const { deviceId, sensorName, type } = editingSensor;
    const device = devices.find(d => d.id === deviceId);
    if (!device) return;
    const updatedDevice = { ...device };
    const listKey = type === 'os' ? 'osSensors' : 'iloSensors';
    updatedDevice[listKey] = (updatedDevice[listKey] || []).filter(s => {
      const name = typeof s === 'string' ? s : s.name;
      return name !== sensorName;
    });
    updateDevice(updatedDevice);
    setEditingSensor(null);
  };

  const handleSavePath = (newPath) => {
    if (!editingSensor) return;
    const { deviceId, sensorName, type } = editingSensor;
    const device = devices.find(d => d.id === deviceId);
    if (!device) return;
    const updatedDevice = { ...device };
    const listKey = type === 'os' ? 'osSensors' : 'iloSensors';
    updatedDevice[listKey] = (updatedDevice[listKey] || []).map(s => {
      const name = typeof s === 'string' ? s : s.name;
      if (name === sensorName) return { name, configPath: newPath };
      return s;
    });
    updateDevice(updatedDevice);
    setEditingSensor(prev => ({ ...prev, path: newPath }));
  };

  useEffect(() => {
    if (!ready) return;
    const socket = getSocket(apiUrl);
    const handleDevicesData = (payload) => setLiveDeviceData(payload);
    socket.on("devices-data", handleDevicesData);
    return () => socket.off("devices-data", handleDevicesData);
  }, [apiUrl, ready]);

  const stats = { total: 0, ok: 0, warning: 0, down: 0 };
  liveDeviceData.forEach(deviceData => {
    [...(deviceData.osSensors || []), ...(deviceData.iloSensors || [])].forEach(s => {
      stats.total++;
      if (s.status === 'ok') stats.ok++;
      else if (s.status === 'warning') stats.warning++;
      else if (s.status === 'down') stats.down++;
    });
  });

  if (!ready || loading) return <div className="p-6 text-gray-500">Loading devices...</div>;
  if (error) return <div className="p-6 text-red-500">Error: {error}</div>;

  return (
    <div className="p-4 sm:p-6 w-full max-w-full">
      <div className="mb-6 flex justify-between items-end">
        <div>
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">Physical Server Monitoring</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">Real-time status and remote configuration for all physical devices.</p>
        </div>
        <div className="flex items-center gap-3">
          {filterStatus && (
            <button 
              onClick={() => setFilterStatus(null)}
              className="flex items-center gap-2 px-3 py-1.5 text-xs font-semibold text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-md transition-colors border border-gray-300"
            >
              <HiArrowPath className="w-3.5 h-3.5" /> Clear Filter
            </button>
          )}
          <div className="text-[10px] uppercase tracking-widest text-blue-500 font-bold flex items-center gap-2 bg-blue-50 dark:bg-blue-900/10 px-3 py-1 rounded-full border border-blue-100 dark:border-blue-900/20">
            {liveDeviceData.length > 0 ? <><span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse"></span> Live</> : <span className="text-gray-400">Waiting for data...</span>}
          </div>
        </div>
      </div>

      {/* Summary Section - Interactive Cards */}
      <div className="flex flex-wrap gap-4 mb-8">
        <SummaryCard title="Total Sensors" count={stats.total} icon={HiSignal} colorClass="text-blue-600" borderClass="border-blue-500" onClick={() => setFilterStatus(null)} active={!filterStatus} />
        <SummaryCard title="Active (OK)" count={stats.ok} icon={HiCheck} colorClass="text-green-600" borderClass="border-green-500" onClick={() => setFilterStatus('ok')} active={filterStatus === 'ok'} />
        <SummaryCard title="Warnings" count={stats.warning} icon={HiExclamationTriangle} colorClass="text-yellow-600" borderClass="border-yellow-500" onClick={() => setFilterStatus('warning')} active={filterStatus === 'warning'} />
        <SummaryCard title="Inactive / Down" count={stats.down} icon={HiNoSymbol} colorClass="text-red-600" borderClass="border-red-500" onClick={() => setFilterStatus('down')} active={filterStatus === 'down'} />
      </div>

      {/*
        Unified cross-type inventory grid — single-pane view of every device
        configured across Server / Network Switch / Storage / UPS / Packet
        Broker / SAN Switch sub-tabs. Clicking a row opens the details modal
        when we have rich data for it (servers today; other types surface in
        their respective sections below).
      */}
      <UnifiedDevicesGrid
        onDeviceClick={(row) => {
          if (row.type === "server") {
            const match = devices.find((d) => d.id === row.rawId);
            if (match) setDetailsDevice(match);
          }
        }}
      />

      <div className="flex flex-col gap-2">
        {devices.map(device => (
          <DeviceNode 
            key={device.id} 
            device={device} 
            liveData={liveDeviceData.find(d => d.id === device.id)} 
            filterStatus={filterStatus}
            onUpdateDevice={updateDevice} 
            onEditSensor={handleEditSensor} 
            onOpenDetails={setDetailsDevice}
          />
        ))}
      </div>

      <SwitchesSection />

      {editingSensor && <RemoteFileEditor {...editingSensor} onClose={() => setEditingSensor(null)} onSavePath={handleSavePath} onDelete={handleDeleteSensor} />}
      {detailsDevice && (
        <DeviceDetailsModal device={detailsDevice} onClose={() => setDetailsDevice(null)} />
      )}
    </div>
  );
}
