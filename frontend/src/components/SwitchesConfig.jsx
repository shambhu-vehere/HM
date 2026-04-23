import { useState, useEffect } from "react";
import { HiPlus, HiTrash, HiPencilSquare, HiEye, HiEyeSlash, HiArrowPath } from "react-icons/hi2";
import { useApiBaseUrl } from "../contexts/ApiConfigContext";
import SensorPicker from "./SensorPicker";
import TargetChecklist from "./TargetChecklist";
import { SWITCH_SENSOR_OPTIONS } from "../constants/sensorOptions";

// Catalogue entries flagged `virtual: true` expand into per-target tiles in
// the device view. For switches, only "Network Ports" is virtual — the
// operator picks which physical ports to monitor.
const VIRTUAL_SWITCH_SENSORS = SWITCH_SENSOR_OPTIONS.filter((o) => o.virtual).map((o) => o.value);
const isVirtualSwitchSensor = (name) => VIRTUAL_SWITCH_SENSORS.includes(String(name));

const DEFAULT_THRESHOLDS = {
  cpuWarn: 75,
  cpuCrit: 90,
  memWarn: 80,
  memCrit: 90,
  portUtilWarn: 70,
  portUtilCrit: 90,
};

const DEFAULT_SNMP = {
  version: "v2c",
  port: 161,
  timeoutMs: 3000,
  retries: 1,
};

export default function SwitchesConfig() {
  const apiBaseUrl = useApiBaseUrl();
  const [items, setItems] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [systems, setSystems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  const [editingId, setEditingId] = useState(null);
  const [name, setName] = useState("");
  const [system, setSystem] = useState("default");
  const [host, setHost] = useState("");
  const [vendor, setVendor] = useState("generic");
  const [snmpVersion, setSnmpVersion] = useState(DEFAULT_SNMP.version);
  const [snmpPort, setSnmpPort] = useState(DEFAULT_SNMP.port);
  const [community, setCommunity] = useState("");
  const [communityEnc, setCommunityEnc] = useState("");
  const [showCommunity, setShowCommunity] = useState(false);
  const [timeoutMs, setTimeoutMs] = useState(DEFAULT_SNMP.timeoutMs);
  const [retries, setRetries] = useState(DEFAULT_SNMP.retries);

  const [portFilterMode, setPortFilterMode] = useState("all");
  const [portInclude, setPortInclude] = useState("");
  const [portExclude, setPortExclude] = useState("");

  const [thresholds, setThresholds] = useState({ ...DEFAULT_THRESHOLDS });

  // Sensor selection. Defaults to all three enabled for new switches so the
  // form is usable immediately; editing a legacy record with no sensors[]
  // also seeds the defaults (which, thanks to backend legacy fallback,
  // preserves existing behaviour until the operator saves).
  const DEFAULT_SWITCH_SENSORS = SWITCH_SENSOR_OPTIONS.map((o) => o.value);
  const [switchSensors, setSwitchSensors] = useState(DEFAULT_SWITCH_SENSORS);

  // Map of virtualSensorName -> array of selected target ids (ifIndex as
  // string for "Network Ports"). Only read when the corresponding virtual
  // sensor is ticked.
  const [virtualTargets, setVirtualTargets] = useState({});

  // Probe (port discovery) state, mirrors the OS device flow.
  const [probeData, setProbeData] = useState(null);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      const [swRes, vendorRes, sysRes] = await Promise.all([
        fetch(`${apiBaseUrl}/config/switches`),
        fetch(`${apiBaseUrl}/config/switch-vendors`),
        fetch(`${apiBaseUrl}/config/systems`),
      ]);
      const swData = await swRes.json();
      const vendorData = await vendorRes.json();
      const sysData = await sysRes.json().catch(() => ({ systems: [] }));
      setItems(Array.isArray(swData.switches) ? swData.switches : []);
      setVendors(Array.isArray(vendorData.vendors) ? vendorData.vendors : []);
      setSystems(Array.isArray(sysData.systems) ? sysData.systems : []);
    } catch {
      setMessage("Failed to load switches config.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBaseUrl]);

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setSystem("default");
    setHost("");
    setVendor(vendors[0]?.id || "generic");
    setSnmpVersion(DEFAULT_SNMP.version);
    setSnmpPort(DEFAULT_SNMP.port);
    setCommunity("");
    setCommunityEnc("");
    setShowCommunity(false);
    setTimeoutMs(DEFAULT_SNMP.timeoutMs);
    setRetries(DEFAULT_SNMP.retries);
    setPortFilterMode("all");
    setPortInclude("");
    setPortExclude("");
    setThresholds({ ...DEFAULT_THRESHOLDS });
    setSwitchSensors(DEFAULT_SWITCH_SENSORS);
    setVirtualTargets({});
    setProbeData(null);
    setProbeError("");
    setProbing(false);
  };

  const startEdit = (sw) => {
    setEditingId(sw.id);
    setName(sw.name || "");
    setSystem(sw.system || "default");
    setHost(sw.host || "");
    setVendor(sw.vendor || "generic");
    setSnmpVersion(sw.snmp?.version || "v2c");
    setSnmpPort(Number(sw.snmp?.port) || 161);
    setCommunity("");
    setCommunityEnc(sw.snmp?.communityEnc || "");
    setShowCommunity(false);
    setTimeoutMs(Number(sw.snmp?.timeoutMs) || 3000);
    setRetries(Number(sw.snmp?.retries) || 1);
    setPortFilterMode(sw.portFilter?.mode || "all");
    setPortInclude(Array.isArray(sw.portFilter?.include) ? sw.portFilter.include.join(", ") : "");
    setPortExclude(Array.isArray(sw.portFilter?.exclude) ? sw.portFilter.exclude.join(", ") : "");
    setThresholds({ ...DEFAULT_THRESHOLDS, ...(sw.thresholds || {}) });

    // Re-hydrate sensors[] (normalised server-side to [{name, targets?}]).
    // Legacy records without a sensors array fall back to "all three on" so
    // the UI matches backend behaviour.
    const rawSensors = Array.isArray(sw.sensors) && sw.sensors.length > 0
      ? sw.sensors
      : DEFAULT_SWITCH_SENSORS.map((name) => ({ name }));
    setSwitchSensors(rawSensors.map((s) => (typeof s === "string" ? s : s.name)));
    const targets = {};
    for (const s of rawSensors) {
      if (typeof s === "object" && s && isVirtualSwitchSensor(s.name) && Array.isArray(s.targets)) {
        targets[s.name] = s.targets.map(String);
      }
    }
    setVirtualTargets(targets);
    setProbeData(null);
    setProbeError("");
  };

  const saveToBackend = async (payload) => {
    setSaving(true);
    setMessage("");
    try {
      const res = await fetch(`${apiBaseUrl}/config/switches`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ switches: payload }),
      });
      if (!res.ok) throw new Error("Save failed");
      const data = await res.json();
      setItems(Array.isArray(data.switches) ? data.switches : []);
      setMessage("Saved successfully.");
      resetForm();
    } catch (err) {
      setMessage(err.message || "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const addOrUpdate = async () => {
    if (!name.trim()) {
      setMessage("Name is required.");
      return;
    }
    if (!host.trim()) {
      setMessage("Host / IP is required.");
      return;
    }

    const parseList = (s) =>
      s.split(",").map((v) => v.trim()).filter(Boolean);

    // Serialise sensors: virtual ones carry their target list, flat ones are
    // persisted as plain strings. Matches the OS-device pattern exactly.
    const serialisedSensors = switchSensors.map((name) => {
      if (isVirtualSwitchSensor(name)) {
        return { name, targets: virtualTargets[name] || [] };
      }
      return { name };
    });

    const record = {
      id: editingId || crypto.randomUUID(),
      name: name.trim(),
      system,
      host: host.trim(),
      vendor,
      snmp: {
        version: snmpVersion,
        port: Number(snmpPort) || 161,
        timeoutMs: Number(timeoutMs) || 3000,
        retries: Number(retries) || 1,
        // Send plaintext only if user typed a new value; otherwise send the
        // existing encrypted token so the backend keeps it as-is.
        ...(community ? { community } : { communityEnc }),
      },
      portFilter: {
        mode: portFilterMode,
        include: parseList(portInclude),
        exclude: parseList(portExclude),
      },
      thresholds,
      sensors: serialisedSensors,
    };

    const updated = editingId
      ? items.map((x) => (x.id === editingId ? record : x))
      : [...items, record];
    await saveToBackend(updated);
  };

  const remove = async (id) => {
    const updated = items.filter((x) => x.id !== id);
    await saveToBackend(updated);
  };

  /**
   * Discover physical ports on the switch being edited. The backend endpoint
   * uses the *stored* credentials, so discovery is only meaningful when
   * editing an existing (and saved) switch — for brand-new entries the
   * operator must save once first, which we guide via the message.
   */
  const runProbe = async () => {
    setProbeError("");
    setProbeData(null);
    if (!editingId) {
      setProbeError("Save the switch first, then click Discover to list physical ports.");
      return;
    }
    setProbing(true);
    try {
      const res = await fetch(`${apiBaseUrl}/config/switches/${editingId}/ports`);
      const json = await res.json();
      if (!res.ok) {
        setProbeError(json?.error || `Probe failed (HTTP ${res.status})`);
        return;
      }
      if (json.reachable === false) {
        setProbeError(json.error || "Switch unreachable");
        return;
      }
      setProbeData(json);
    } catch (err) {
      setProbeError(err?.message || "Probe failed");
    } finally {
      setProbing(false);
    }
  };

  const toggleTarget = (sensorName, value) => {
    setVirtualTargets((prev) => {
      const current = prev[sensorName] || [];
      const next = current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value];
      return { ...prev, [sensorName]: next };
    });
  };

  const setTargetsFor = (sensorName, values) => {
    setVirtualTargets((prev) => ({ ...prev, [sensorName]: values }));
  };

  const getSystemName = (id) => {
    const s = systems.find((x) => x.id === id);
    return s ? s.name : id || "Default System";
  };

  const ThrInput = ({ label, k }) => (
    <div>
      <label className="block text-xs text-gray-500 mb-1">{label}</label>
      <input
        type="number"
        min="0"
        max="100"
        value={thresholds[k]}
        onChange={(e) => setThresholds({ ...thresholds, [k]: Number(e.target.value) })}
        className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
      />
    </div>
  );

  if (loading) return <p className="text-gray-500 dark:text-gray-400">Loading...</p>;

  return (
    <div className="space-y-4">
      <div className="p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 space-y-4">
        <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
          {editingId ? "Edit Network Switch" : "Add Network Switch"}
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Core-SW-01"
              className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Host / IP</label>
            <input
              type="text"
              value={host}
              onChange={(e) => setHost(e.target.value)}
              placeholder="10.1.3.82"
              className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">System</label>
            <select
              value={system}
              onChange={(e) => setSystem(e.target.value)}
              className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
            >
              <option value="default">Default System</option>
              {systems.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-gray-200 dark:border-gray-700">
          <div className="space-y-3">
            <h4 className="font-medium text-gray-900 dark:text-gray-100">SNMP Configuration</h4>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-gray-500 mb-1">Vendor</label>
                <select
                  value={vendor}
                  onChange={(e) => setVendor(e.target.value)}
                  className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                >
                  {vendors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">SNMP Version</label>
                <select
                  value={snmpVersion}
                  onChange={(e) => setSnmpVersion(e.target.value)}
                  className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                >
                  <option value="v2c">v2c</option>
                  <option value="v1">v1</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs text-gray-500 mb-1">SNMP Community</label>
              <div className="relative">
                <input
                  type={showCommunity ? "text" : "password"}
                  value={community}
                  onChange={(e) => setCommunity(e.target.value)}
                  placeholder={communityEnc ? "(unchanged)" : "public"}
                  className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 pr-9 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                />
                <button
                  type="button"
                  onClick={() => setShowCommunity(!showCommunity)}
                  className="absolute right-2 top-2 text-gray-500"
                >
                  {showCommunity ? <HiEyeSlash className="w-4 h-4" /> : <HiEye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs text-gray-500 mb-1">Port</label>
                <input
                  type="number"
                  value={snmpPort}
                  onChange={(e) => setSnmpPort(e.target.value)}
                  className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Timeout (ms)</label>
                <input
                  type="number"
                  value={timeoutMs}
                  onChange={(e) => setTimeoutMs(e.target.value)}
                  className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-500 mb-1">Retries</label>
                <input
                  type="number"
                  value={retries}
                  onChange={(e) => setRetries(e.target.value)}
                  className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                />
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <h4 className="font-medium text-gray-900 dark:text-gray-100">Port Filter & Thresholds</h4>
            <div>
              <label className="block text-xs text-gray-500 mb-1">Port Filter</label>
              <select
                value={portFilterMode}
                onChange={(e) => setPortFilterMode(e.target.value)}
                className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
              >
                <option value="all">Show all ports</option>
                <option value="include">Include only (matching name/alias)</option>
                <option value="exclude">Exclude matching ports</option>
              </select>
            </div>
            {portFilterMode === "include" && (
              <div>
                <label className="block text-xs text-gray-500 mb-1">Include patterns (comma separated)</label>
                <input
                  type="text"
                  value={portInclude}
                  onChange={(e) => setPortInclude(e.target.value)}
                  placeholder="Gi1/0, Te1/1, Uplink"
                  className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                />
              </div>
            )}
            {portFilterMode === "exclude" && (
              <div>
                <label className="block text-xs text-gray-500 mb-1">Exclude patterns (comma separated)</label>
                <input
                  type="text"
                  value={portExclude}
                  onChange={(e) => setPortExclude(e.target.value)}
                  placeholder="Vlan, Null, Loopback"
                  className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                />
              </div>
            )}
            <div className="grid grid-cols-3 gap-3">
              <ThrInput label="CPU Warn %" k="cpuWarn" />
              <ThrInput label="CPU Crit %" k="cpuCrit" />
              <ThrInput label="Mem Warn %" k="memWarn" />
              <ThrInput label="Mem Crit %" k="memCrit" />
              <ThrInput label="Port Warn %" k="portUtilWarn" />
              <ThrInput label="Port Crit %" k="portUtilCrit" />
            </div>
          </div>
        </div>

        {/* Sensor Configuration — controls what the poller actually collects
            and broadcasts for this switch. Matches the OS-device UX. */}
        <div className="pt-4 border-t border-gray-200 dark:border-gray-700 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="font-medium text-gray-900 dark:text-gray-100">
                Sensor Configuration
              </h4>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                Only the selected sensors are collected and displayed in the Device module.
              </p>
            </div>
          </div>

          <SensorPicker
            label="Sensors"
            value={switchSensors}
            onChange={setSwitchSensors}
            options={SWITCH_SENSOR_OPTIONS}
            allowCustom={false}
            placeholder="Add a sensor…"
          />

          {/* Physical-port target picker. Renders only when Network Ports is
              ticked in the sensor list. */}
          {switchSensors.includes("Network Ports") && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold uppercase tracking-wider text-gray-600 dark:text-gray-300">
                  Physical Ports
                  <span className="ml-1.5 normal-case tracking-normal text-gray-400 font-medium">
                    · select which physical ports to monitor
                  </span>
                </div>
                <button
                  type="button"
                  onClick={runProbe}
                  disabled={probing}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium disabled:opacity-50"
                  title={
                    editingId
                      ? "Walk the switch via SNMP and list physical ports"
                      : "Save the switch first, then discover ports"
                  }
                >
                  <HiArrowPath className={`w-3.5 h-3.5 ${probing ? "animate-spin" : ""}`} />
                  {probing ? "Discovering…" : "Discover ports"}
                </button>
              </div>

              {probeError && (
                <div className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded px-3 py-2">
                  {probeError}
                </div>
              )}

              <TargetChecklist
                label="Switch ports"
                empty={
                  editingId
                    ? "Click “Discover ports” to list the physical ports on this switch."
                    : "Save the switch first, then discover ports."
                }
                selected={virtualTargets["Network Ports"] || []}
                items={(probeData?.ports || []).map((p) => ({
                  value: String(p.ifIndex),
                  label: `#${p.ifIndex}  ${p.name}`,
                  extra: [
                    p.alias ? `"${p.alias}"` : null,
                    p.operStatus,
                  ].filter(Boolean).join(" · "),
                }))}
                onToggle={(v) => toggleTarget("Network Ports", v)}
                onSelectAll={(values) => setTargetsFor("Network Ports", values)}
              />

              <p className="text-[11px] text-gray-500 dark:text-gray-400">
                Logical / virtual interfaces (VLANs, loopbacks, tunnels, port-channels) are
                hidden automatically — only physical ports are listed here.
              </p>
            </div>
          )}
        </div>

        <div className="flex items-center gap-3 pt-2">
          <button
            type="button"
            onClick={addOrUpdate}
            disabled={saving}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-theme text-white text-sm font-medium hover:bg-theme-dark disabled:opacity-50"
          >
            <HiPlus className="w-4 h-4" />
            {editingId ? "Update Switch" : "Add Switch"}
          </button>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="px-4 py-2 rounded-lg bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-sm font-medium text-gray-700 dark:text-gray-200"
            >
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
              <th className="py-3 px-4">Host</th>
              <th className="py-3 px-4">Vendor</th>
              <th className="py-3 px-4">SNMP</th>
              <th className="py-3 px-4">Sensors</th>
              <th className="py-3 px-4">System</th>
              <th className="py-3 px-4 w-24">Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <tr className="border-t border-gray-200 dark:border-gray-600">
                <td colSpan={8} className="py-4 px-4 text-center text-gray-500 dark:text-gray-400">
                  No switches configured.
                </td>
              </tr>
            ) : (
              items.map((sw, i) => (
                <tr key={sw.id} className="border-t border-gray-200 dark:border-gray-600">
                  <td className="py-3 px-4 text-gray-600 dark:text-gray-400">{i + 1}</td>
                  <td className="py-3 px-4 font-medium">{sw.name}</td>
                  <td className="py-3 px-4 font-mono">{sw.host}</td>
                  <td className="py-3 px-4">
                    {vendors.find((v) => v.id === sw.vendor)?.label || sw.vendor}
                  </td>
                  <td className="py-3 px-4 text-xs text-gray-500">
                    {sw.snmp?.version} / udp {sw.snmp?.port}
                  </td>
                  <td className="py-3 px-4 text-xs">
                    {(() => {
                      const s = Array.isArray(sw.sensors) && sw.sensors.length > 0
                        ? sw.sensors
                        : DEFAULT_SWITCH_SENSORS.map((n) => ({ name: n }));
                      const names = s.map((x) => (typeof x === "string" ? x : x.name));
                      const portsEntry = s.find((x) => (typeof x === "object") && x.name === "Network Ports");
                      const portsTargets = Array.isArray(portsEntry?.targets) ? portsEntry.targets.length : 0;
                      return (
                        <div className="flex flex-wrap gap-1">
                          {names.map((n) => (
                            <span
                              key={n}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-900/30 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800"
                              title={
                                n === "Network Ports"
                                  ? portsTargets > 0
                                    ? `${portsTargets} port(s) selected`
                                    : "No specific ports selected (all physical)"
                                  : n
                              }
                            >
                              {n}
                              {n === "Network Ports" && portsTargets > 0 && (
                                <span className="text-[10px] opacity-75">({portsTargets})</span>
                              )}
                            </span>
                          ))}
                        </div>
                      );
                    })()}
                  </td>
                  <td className="py-3 px-4">{getSystemName(sw.system)}</td>
                  <td className="py-3 px-4 flex gap-1">
                    <button
                      type="button"
                      onClick={() => startEdit(sw)}
                      className="p-1.5 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-600"
                      title="Edit"
                    >
                      <HiPencilSquare className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => remove(sw.id)}
                      className="p-1.5 rounded text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20"
                      title="Remove"
                    >
                      <HiTrash className="w-4 h-4" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {message && (
        <p
          className={`text-sm ${
            message.toLowerCase().includes("fail") || message.toLowerCase().includes("required")
              ? "text-red-600 dark:text-red-400"
              : "text-green-600 dark:text-green-400"
          }`}
        >
          {message}
        </p>
      )}
    </div>
  );
}
