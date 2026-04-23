import { useState, useEffect, useMemo } from "react";
import { HiPlus, HiTrash, HiPencilSquare, HiEye, HiEyeSlash, HiMagnifyingGlass, HiArrowPath } from "react-icons/hi2";
import { useApiBaseUrl } from "../contexts/ApiConfigContext";
import SensorPicker from "./SensorPicker";
import TargetChecklist from "./TargetChecklist";
import { OS_SENSOR_OPTIONS, ILO_SENSOR_OPTIONS } from "../constants/sensorOptions";

function formatBytesShort(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const units = ["B", "K", "M", "G", "T", "P"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)}${units[i]}`;
}


export default function DevicesConfig() {
  const apiBaseUrl = useApiBaseUrl();
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [systems, setSystems] = useState([]);

  // Form state
  const [editingId, setEditingId] = useState(null);
  const [newName, setNewName] = useState("");
  const [newSystem, setNewSystem] = useState("default");
  
  const [osHost, setOsHost] = useState("");
  const [osUser, setOsUser] = useState("");
  const [osPass, setOsPass] = useState("");
  const [osSensors, setOsSensors] = useState([]);

  const [iloHost, setIloHost] = useState("");
  const [iloUser, setIloUser] = useState("");
  const [iloPass, setIloPass] = useState("");
  const [iloSensors, setIloSensors] = useState([]);
  const [showOsPass, setShowOsPass] = useState(false);
  const [showIloPass, setShowIloPass] = useState(false);

  // Target selection for virtual sensors (Partitions / Network Ports). Kept
  // in its own map so editing osSensors through SensorPicker (which speaks
  // in plain strings) doesn't destroy the user's picks. The map is merged
  // back into osSensors as {name, targets} entries at save time.
  const [virtualTargets, setVirtualTargets] = useState({});
  const [probeData, setProbeData] = useState(null);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState("");

  const osSensorNames = useMemo(
    () =>
      (osSensors || [])
        .map((s) => (typeof s === "string" ? s : s?.name || ""))
        .filter(Boolean)
        .map((v) => v.toLowerCase()),
    [osSensors]
  );
  const wantsPartitions = osSensorNames.includes("partitions");
  const wantsPorts = osSensorNames.includes("network ports");
  const showTargetPanel = wantsPartitions || wantsPorts;

  // Add/drop the matching entry in virtualTargets whenever the operator
  // toggles the virtual sensor in the picker. Fresh adds default to an
  // empty array — the user must explicitly pick which targets to monitor
  // (matches "do not display all ports/partitions by default").
  useEffect(() => {
    setVirtualTargets((prev) => {
      const next = { ...prev };
      if (wantsPartitions && next.Partitions === undefined) next.Partitions = [];
      if (!wantsPartitions && "Partitions" in next) delete next.Partitions;
      if (wantsPorts && next["Network Ports"] === undefined) next["Network Ports"] = [];
      if (!wantsPorts && "Network Ports" in next) delete next["Network Ports"];
      return next;
    });
  }, [wantsPartitions, wantsPorts]);

  const load = async () => {
    setLoading(true);
    try {
      const [devRes, sysRes] = await Promise.all([
        fetch(`${apiBaseUrl}/config/devices`),
        fetch(`${apiBaseUrl}/config/systems`),
      ]);
      const devData = await devRes.json();
      const sysData = await sysRes.json();
      setDevices(Array.isArray(devData.devices) ? devData.devices : []);
      setSystems(Array.isArray(sysData.systems) ? sysData.systems : []);
    } catch {
      setMessage("Failed to load devices config.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [apiBaseUrl]);

  const saveToBackend = async (payload) => {
    setSaving(true);
    setMessage("");
    try {
      const res = await fetch(`${apiBaseUrl}/config/devices`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ devices: payload }),
      });
      if (!res.ok) throw new Error("Save failed");
      const data = await res.json();
      setDevices(data.devices || []);
      setMessage("Saved successfully.");
      resetForm();
    } catch (err) {
      setMessage(err.message || "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const resetForm = () => {
    setEditingId(null);
    setNewName("");
    setNewSystem("default");
    setOsHost("");
    setOsUser("");
    setOsPass("");
    setOsSensors([]);
    setIloHost("");
    setIloUser("");
    setIloPass("");
    setIloSensors([]);
    setVirtualTargets({});
    setProbeData(null);
    setProbeError("");
  };

  const startEdit = (dev) => {
    setEditingId(dev.id);
    setNewName(dev.name || "");
    setNewSystem(dev.system || "default");
    setOsHost(dev.os?.host || "");
    setOsUser(dev.os?.username || "");
    setOsPass(dev.os?.password || "");
    setOsSensors(
      Array.isArray(dev.osSensors)
        ? dev.osSensors.map((s) => (typeof s === "string" ? s : s?.name || "")).filter(Boolean)
        : []
    );
    // Re-hydrate saved target selections so the checklist below the picker
    // shows the previously chosen partitions / ports as already ticked.
    const nextTargets = {};
    if (Array.isArray(dev.osSensors)) {
      for (const entry of dev.osSensors) {
        if (!entry || typeof entry === "string") continue;
        const name = (entry.name || "").toLowerCase();
        if (!Array.isArray(entry.targets)) continue;
        if (name === "partitions") nextTargets.Partitions = [...entry.targets];
        else if (name === "network ports") nextTargets["Network Ports"] = [...entry.targets];
      }
    }
    setVirtualTargets(nextTargets);
    setProbeData(null);
    setProbeError("");
    setIloHost(dev.ilo?.host || "");
    setIloUser(dev.ilo?.username || "");
    setIloPass(dev.ilo?.password || "");
    setIloSensors(
      Array.isArray(dev.iloSensors)
        ? dev.iloSensors.map((s) => (typeof s === "string" ? s : s?.name || "")).filter(Boolean)
        : []
    );
  };

  /** Call POST /api/devices/probe to discover partitions & interfaces on
   *  the target server. Uses the currently-edited device id when available
   *  (server-side decrypts the stored password) or falls back to raw creds
   *  from the form for a brand new device. */
  const runProbe = async () => {
    setProbing(true);
    setProbeError("");
    try {
      const useSaved = Boolean(editingId);
      const body = useSaved
        ? { deviceId: editingId }
        : { host: osHost.trim(), username: osUser.trim(), password: osPass };
      if (!useSaved && (!body.host || !body.username || !body.password)) {
        throw new Error("Fill in OS host, username and password first.");
      }
      const res = await fetch(`${apiBaseUrl}/devices/probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Probe failed (HTTP ${res.status})`);
      }
      const data = await res.json();
      setProbeData({
        partitions: Array.isArray(data.partitions) ? data.partitions : [],
        interfaces: Array.isArray(data.interfaces) ? data.interfaces : [],
      });
    } catch (err) {
      setProbeError(err.message || "Probe failed");
    } finally {
      setProbing(false);
    }
  };

  const toggleTarget = (group, value) => {
    setVirtualTargets((prev) => {
      const current = prev[group] || [];
      const next = current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value];
      return { ...prev, [group]: next };
    });
  };

  const setAllTargets = (group, values) => {
    setVirtualTargets((prev) => ({
      ...prev,
      [group]: Array.from(new Set(values)),
    }));
  };

  const removeDevice = async (id) => {
    const updated = devices.filter((d) => d.id !== id);
    await saveToBackend(updated);
  };

  const addOrUpdateDevice = async () => {
    const name = newName.trim();
    if (!name) {
      setMessage("Device Name is required.");
      return;
    }

    // Merge target selections back into osSensors: virtual sensors with a
    // targets[] stay as objects, everything else remains a plain string so
    // config files diff cleanly.
    const serialisedOsSensors = (osSensors || [])
      .map((s) => {
        const rawName = typeof s === "string" ? s.trim() : (s?.name || "").trim();
        if (!rawName) return null;
        const key = rawName.toLowerCase();
        if (key === "partitions" && virtualTargets.Partitions !== undefined) {
          return { name: rawName, targets: virtualTargets.Partitions };
        }
        if (key === "network ports" && virtualTargets["Network Ports"] !== undefined) {
          return { name: rawName, targets: virtualTargets["Network Ports"] };
        }
        return rawName;
      })
      .filter(Boolean);

    const newDevice = {
      id: editingId || crypto.randomUUID(),
      name,
      system: newSystem,
      os: { host: osHost.trim(), username: osUser.trim(), password: osPass },
      ilo: { host: iloHost.trim(), username: iloUser.trim(), password: iloPass },
      osSensors: serialisedOsSensors,
      iloSensors: (iloSensors || []).map((s) => (typeof s === "string" ? s.trim() : s?.name || "")).filter(Boolean),
    };

    let updated;
    if (editingId) {
      updated = devices.map(d => d.id === editingId ? newDevice : d);
    } else {
      updated = [...devices, newDevice];
    }
    await saveToBackend(updated);
  };

  const getSystemName = (systemId) => {
    const sys = systems.find((s) => s.id === systemId);
    return sys ? sys.name : systemId || "Default System";
  };

  if (loading) return <p className="text-gray-500 dark:text-gray-400">Loading...</p>;

  return (
    <div className="space-y-4">
      <div className="p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 space-y-4">
        <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
          {editingId ? "Edit Device" : "Add New Device"}
        </h3>
        
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Device Name</label>
            <input type="text" value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g. MAIL Server" className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">System</label>
            <select value={newSystem} onChange={e => setNewSystem(e.target.value)} className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100">
              {systems.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-gray-200 dark:border-gray-700">
          {/* OS Services */}
          <div className="space-y-3">
            <h4 className="font-medium text-gray-900 dark:text-gray-100">OS Configuration & Sensors</h4>
            <div>
              <label className="block text-xs text-gray-500 mb-1">OS Host / IP</label>
              <input type="text" value={osHost} onChange={e => setOsHost(e.target.value)} placeholder="192.168.1.10" className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">OS Username</label>
              <input type="text" value={osUser} onChange={e => setOsUser(e.target.value)} className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">OS Password</label>
              <div className="relative">
                <input type={showOsPass ? "text" : "password"} value={osPass} onChange={e => setOsPass(e.target.value)} className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 pr-9 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100" />
                <button type="button" onClick={() => setShowOsPass(!showOsPass)} className="absolute right-2 top-2 text-gray-500"><HiEye className="w-4 h-4" /></button>
              </div>
            </div>
            <SensorPicker
              label="Hardware / OS Sensors"
              value={osSensors}
              onChange={setOsSensors}
              options={OS_SENSOR_OPTIONS}
              hint="Pick the sensors to monitor on this device. Unused sensors can simply be left out."
              placeholder="Add a sensor…"
            />

            {showTargetPanel && (
              <div className="mt-3 rounded-lg border border-dashed border-amber-300 dark:border-amber-500/40 bg-amber-50/40 dark:bg-amber-500/5 p-3">
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div>
                    <div className="font-medium text-sm text-gray-900 dark:text-gray-100">
                      Choose targets to monitor
                    </div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                      Only ticked partitions and ports are displayed in the Device view and get
                      monitored. Click <b>Discover</b> to fetch the current list from the server.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={runProbe}
                    disabled={probing}
                    className="flex-shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md bg-sky-600 text-white font-medium hover:bg-sky-700 disabled:opacity-50"
                  >
                    {probing ? (
                      <>
                        <HiArrowPath className="w-3.5 h-3.5 animate-spin" /> Probing…
                      </>
                    ) : (
                      <>
                        <HiMagnifyingGlass className="w-3.5 h-3.5" /> Discover
                      </>
                    )}
                  </button>
                </div>

                {probeError && (
                  <div className="text-xs text-rose-600 dark:text-rose-400 mb-2">{probeError}</div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {wantsPartitions && (
                    <TargetChecklist
                      label="Partitions"
                      empty="Click Discover to list mountpoints."
                      selected={virtualTargets.Partitions || []}
                      items={(probeData?.partitions || []).map((p) => ({
                        value: p.mount,
                        extra: `${p.percent}% · ${formatBytesShort(p.totalBytes)} · ${p.source}`,
                      }))}
                      onToggle={(v) => toggleTarget("Partitions", v)}
                      onSelectAll={(vals) => setAllTargets("Partitions", vals)}
                    />
                  )}
                  {wantsPorts && (
                    <TargetChecklist
                      label="Network Ports"
                      empty="Click Discover to list interfaces."
                      selected={virtualTargets["Network Ports"] || []}
                      items={(probeData?.interfaces || []).map((i) => ({
                        value: i.name,
                        extra: `${(i.operState || "").toUpperCase() || "—"}${i.mac ? " · " + i.mac : ""}`,
                      }))}
                      onToggle={(v) => toggleTarget("Network Ports", v)}
                      onSelectAll={(vals) => setAllTargets("Network Ports", vals)}
                    />
                  )}
                </div>
              </div>
            )}
          </div>

          {/* iLO Health */}
          <div className="space-y-3">
            <h4 className="font-medium text-gray-900 dark:text-gray-100">iLO Configuration (SNMP Traps)</h4>
            <div>
              <label className="block text-xs text-gray-500 mb-1">iLO Host / IP</label>
              <input type="text" value={iloHost} onChange={e => setIloHost(e.target.value)} placeholder="192.168.1.11" className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">iLO Username / SNMP Community</label>
              <input type="text" value={iloUser} onChange={e => setIloUser(e.target.value)} className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100" />
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">iLO Password (if applicable)</label>
              <div className="relative">
                <input type={showIloPass ? "text" : "password"} value={iloPass} onChange={e => setIloPass(e.target.value)} className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 pr-9 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100" />
                <button type="button" onClick={() => setShowIloPass(!showIloPass)} className="absolute right-2 top-2 text-gray-500"><HiEye className="w-4 h-4" /></button>
              </div>
            </div>
            <SensorPicker
              label="iLO Hardware Sensors (SNMP)"
              value={iloSensors}
              onChange={setIloSensors}
              options={ILO_SENSOR_OPTIONS}
              hint="Pick the hardware sensors to poll over SNMP. Skip the ones that do not apply to this server."
              placeholder="Add a hardware sensor…"
              allowCustom={false}
            />
          </div>
        </div>

        <div className="flex items-center gap-3 pt-2">
          <button type="button" onClick={addOrUpdateDevice} disabled={saving} className="flex items-center gap-2 px-4 py-2 rounded-lg bg-theme text-white text-sm font-medium hover:bg-theme-dark disabled:opacity-50">
            <HiPlus className="w-4 h-4" />
            {editingId ? "Update Device" : "Add Device"}
          </button>
          {editingId && (
            <button type="button" onClick={resetForm} className="px-4 py-2 rounded-lg bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-sm font-medium text-gray-700 dark:text-gray-200">
              Cancel Edit
            </button>
          )}
        </div>
      </div>

      <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
        <table className="w-full text-sm text-left text-gray-900 dark:text-gray-100">
          <thead className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200">
            <tr>
              <th className="py-3 px-4 w-12">#</th>
              <th className="py-3 px-4">Name</th>
              <th className="py-3 px-4">OS IP</th>
              <th className="py-3 px-4">iLO IP</th>
              <th className="py-3 px-4">System</th>
              <th className="py-3 px-4">Sensors Count</th>
              <th className="py-3 px-4 w-24">Actions</th>
            </tr>
          </thead>
          <tbody>
            {devices.length === 0 ? (
              <tr className="border-t border-gray-200 dark:border-gray-600">
                <td colSpan={6} className="py-4 px-4 text-center text-gray-500 dark:text-gray-400">
                  No devices configured.
                </td>
              </tr>
            ) : (
              devices.map((d, i) => (
                <tr key={d.id} className="border-t border-gray-200 dark:border-gray-600">
                  <td className="py-3 px-4 text-gray-600 dark:text-gray-400">{i + 1}</td>
                  <td className="py-3 px-4 font-medium">{d.name}</td>
                  <td className="py-3 px-4 font-mono">{d.os?.host}</td>
                  <td className="py-3 px-4 font-mono">{d.ilo?.host}</td>
                  <td className="py-3 px-4">{getSystemName(d.system)}</td>
                  <td className="py-3 px-4 text-xs text-gray-500">
                    {Array.isArray(d.osSensors) ? d.osSensors.length : 0} OS ·{" "}
                    {Array.isArray(d.iloSensors) ? d.iloSensors.length : 0} iLO
                  </td>
                  <td className="py-3 px-4 flex gap-1">
                    <button type="button" onClick={() => startEdit(d)} className="p-1.5 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-600" title="Edit"><HiPencilSquare className="w-4 h-4" /></button>
                    <button type="button" onClick={() => removeDevice(d.id)} className="p-1.5 rounded text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20" title="Remove"><HiTrash className="w-4 h-4" /></button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      
      {message && (
        <p className={`text-sm ${message.includes("failed") ? "text-red-600 dark:text-red-400" : "text-green-600 dark:text-green-400"}`}>
          {message}
        </p>
      )}
    </div>
  );
}
