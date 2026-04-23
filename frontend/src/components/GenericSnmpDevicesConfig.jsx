import { useEffect, useState } from "react";
import {
  HiPlus,
  HiTrash,
  HiPencilSquare,
  HiEye,
  HiEyeSlash,
} from "react-icons/hi2";
import { useApiBaseUrl } from "../contexts/ApiConfigContext";

/**
 * Generic configuration screen for auxiliary infrastructure devices —
 * Storage, UPS, Packet Broker, SAN Switch. Each sub-tab renders an
 * instance of this component with a different `type`; the backend stores
 * per-type JSON files but exposes an identical CRUD shape on
 * `/config/device-types/:type`.
 */
export default function GenericSnmpDevicesConfig({ type, title, description }) {
  const apiBaseUrl = useApiBaseUrl();
  const [typeMeta, setTypeMeta] = useState(null);
  const [items, setItems] = useState([]);
  const [systems, setSystems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  const [editingId, setEditingId] = useState(null);
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [vendor, setVendor] = useState("");
  const [mode, setMode] = useState("poll");
  const [system, setSystem] = useState("default");
  const [snmpVersion, setSnmpVersion] = useState("v2c");
  const [snmpPort, setSnmpPort] = useState(161);
  const [trapPort, setTrapPort] = useState(162);
  const [community, setCommunity] = useState("");
  const [communityEnc, setCommunityEnc] = useState("");
  const [showCommunity, setShowCommunity] = useState(false);
  const [notes, setNotes] = useState("");

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setHost("");
    setVendor(typeMeta?.vendors?.[0]?.id || "");
    setMode(typeMeta?.defaultMode || "poll");
    setSystem("default");
    setSnmpVersion("v2c");
    setSnmpPort(161);
    setTrapPort(162);
    setCommunity("");
    setCommunityEnc("");
    setNotes("");
  };

  const load = async () => {
    setLoading(true);
    try {
      const [tRes, iRes, sRes] = await Promise.all([
        fetch(`${apiBaseUrl}/config/device-types`),
        fetch(`${apiBaseUrl}/config/device-types/${type}`),
        fetch(`${apiBaseUrl}/config/systems`),
      ]);
      const tData = await tRes.json();
      const iData = await iRes.json();
      const sData = await sRes.json().catch(() => ({ systems: [] }));
      const meta = (tData.types || []).find((t) => t.id === type) || null;
      setTypeMeta(meta);
      if (meta) {
        setVendor((prev) => prev || meta.vendors?.[0]?.id || "");
        setMode((prev) => prev || meta.defaultMode || "poll");
      }
      setItems(Array.isArray(iData.items) ? iData.items : []);
      setSystems(Array.isArray(sData.systems) ? sData.systems : []);
    } catch {
      setMessage("Failed to load configuration.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBaseUrl, type]);

  const startEdit = (item) => {
    setEditingId(item.id);
    setName(item.name || "");
    setHost(item.host || "");
    setVendor(item.vendor || typeMeta?.vendors?.[0]?.id || "");
    setMode(item.mode || typeMeta?.defaultMode || "poll");
    setSystem(item.system || "default");
    setSnmpVersion(item.snmp?.version || "v2c");
    setSnmpPort(Number(item.snmp?.port) || 161);
    setTrapPort(Number(item.snmp?.trapPort) || 162);
    // Leave the community field empty on edit; backend preserves the
    // existing encrypted token unless the operator types a new value.
    setCommunity("");
    setCommunityEnc(item.snmp?.communityEnc || "");
    setNotes(item.notes || "");
  };

  const saveList = async (nextList) => {
    setSaving(true);
    setMessage("");
    try {
      const res = await fetch(`${apiBaseUrl}/config/device-types/${type}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: nextList }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Save failed");
      }
      const data = await res.json();
      setItems(Array.isArray(data.items) ? data.items : []);
      setMessage("Saved successfully.");
      resetForm();
    } catch (err) {
      setMessage(err.message || "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const addOrUpdate = async () => {
    const n = name.trim();
    const h = host.trim();
    if (!n) return setMessage("Name is required.");
    if (!h) return setMessage("IP / Hostname is required.");
    if (!vendor) return setMessage("Vendor is required.");

    const entry = {
      id: editingId || (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`),
      name: n,
      host: h,
      vendor,
      mode,
      system,
      snmp: {
        version: snmpVersion,
        port: Number(snmpPort) || 161,
        trapPort: Number(trapPort) || 162,
        ...(community ? { community } : { communityEnc }),
      },
      notes,
    };

    const next = editingId
      ? items.map((x) => (x.id === editingId ? entry : x))
      : [...items, entry];
    await saveList(next);
  };

  const remove = async (id) => {
    await saveList(items.filter((x) => x.id !== id));
  };

  const vendorLabel = (id) =>
    typeMeta?.vendors?.find((v) => v.id === id)?.label || id;
  const modeLabel = (id) =>
    typeMeta?.modes?.find((m) => m.id === id)?.label || id;
  const systemLabel = (id) =>
    systems.find((s) => s.id === id)?.name || id || "Default System";

  if (loading) {
    return <p className="text-gray-500 dark:text-gray-400">Loading...</p>;
  }

  if (!typeMeta) {
    return (
      <p className="text-red-600 dark:text-red-400 text-sm">
        Unknown device type: {type}
      </p>
    );
  }

  const showPollPort = mode === "poll";
  const showTrapPort = mode === "trap";

  return (
    <div className="space-y-4">
      <div className="p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
        <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
          {title || `${typeMeta.label} Devices`}
        </h3>
        {description && (
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{description}</p>
        )}
      </div>

      <div className="p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 space-y-4">
        <h4 className="font-medium text-gray-900 dark:text-gray-100">
          {editingId ? `Edit ${typeMeta.label}` : `Add New ${typeMeta.label}`}
        </h4>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Device Name</label>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder={`e.g. Primary ${typeMeta.label}`} className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">IP / Hostname</label>
            <input type="text" value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.20" className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Vendor</label>
            <select value={vendor} onChange={(e) => setVendor(e.target.value)} className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100">
              {typeMeta.vendors.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Data Collection</label>
            <select value={mode} onChange={(e) => setMode(e.target.value)} className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100">
              {typeMeta.modes.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">System</label>
            <select value={system} onChange={(e) => setSystem(e.target.value)} className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100">
              {systems.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">SNMP Version</label>
            <select value={snmpVersion} onChange={(e) => setSnmpVersion(e.target.value)} className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100">
              <option value="v2c">v2c</option>
              <option value="v1">v1</option>
            </select>
          </div>
          {showPollPort && (
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">SNMP Port</label>
              <input type="number" value={snmpPort} onChange={(e) => setSnmpPort(e.target.value)} className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100" />
            </div>
          )}
          {showTrapPort && (
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Trap Listen Port</label>
              <input type="number" value={trapPort} onChange={(e) => setTrapPort(e.target.value)} className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100" />
            </div>
          )}
          <div className="md:col-span-2">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              SNMP Community {editingId && <span className="text-xs font-normal text-gray-500">(leave blank to keep existing)</span>}
            </label>
            <div className="relative">
              <input type={showCommunity ? "text" : "password"} value={community} onChange={(e) => setCommunity(e.target.value)} placeholder="public" className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 pr-9 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100" />
              <button type="button" onClick={() => setShowCommunity(!showCommunity)} className="absolute right-2 top-2 text-gray-500">
                {showCommunity ? <HiEyeSlash className="w-4 h-4" /> : <HiEye className="w-4 h-4" />}
              </button>
            </div>
          </div>
          <div className="md:col-span-3">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Notes</label>
            <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional — deployment context, rack location, etc." className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100" />
          </div>
        </div>

        <div className="flex items-center gap-3 pt-2">
          <button type="button" onClick={addOrUpdate} disabled={saving} className="flex items-center gap-2 px-4 py-2 rounded-lg bg-theme text-white text-sm font-medium hover:bg-theme-dark disabled:opacity-50">
            <HiPlus className="w-4 h-4" />
            {editingId ? `Update ${typeMeta.label}` : `Add ${typeMeta.label}`}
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
              <th className="py-3 px-4">IP / Hostname</th>
              <th className="py-3 px-4">Vendor</th>
              <th className="py-3 px-4">Mode</th>
              <th className="py-3 px-4">System</th>
              <th className="py-3 px-4 w-24">Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <tr className="border-t border-gray-200 dark:border-gray-600">
                <td colSpan={7} className="py-4 px-4 text-center text-gray-500 dark:text-gray-400">
                  No {typeMeta.label.toLowerCase()} devices configured.
                </td>
              </tr>
            ) : (
              items.map((it, idx) => (
                <tr key={it.id} className="border-t border-gray-200 dark:border-gray-600">
                  <td className="py-3 px-4 text-gray-600 dark:text-gray-400">{idx + 1}</td>
                  <td className="py-3 px-4 font-medium">{it.name}</td>
                  <td className="py-3 px-4 font-mono">{it.host}</td>
                  <td className="py-3 px-4">{vendorLabel(it.vendor)}</td>
                  <td className="py-3 px-4">{modeLabel(it.mode)}</td>
                  <td className="py-3 px-4">{systemLabel(it.system)}</td>
                  <td className="py-3 px-4 flex gap-1">
                    <button type="button" onClick={() => startEdit(it)} className="p-1.5 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-600" title="Edit"><HiPencilSquare className="w-4 h-4" /></button>
                    <button type="button" onClick={() => remove(it.id)} className="p-1.5 rounded text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20" title="Remove"><HiTrash className="w-4 h-4" /></button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {message && (
        <p className={`text-sm ${message.toLowerCase().includes("failed") || message.toLowerCase().includes("required") ? "text-red-600 dark:text-red-400" : "text-green-600 dark:text-green-400"}`}>
          {message}
        </p>
      )}
    </div>
  );
}
