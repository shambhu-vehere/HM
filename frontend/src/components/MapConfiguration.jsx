/**
 * Map Configuration — administrative editor for the read-only Maps page.
 *
 * A topology link maps ONE device (from devices.json) to ONE physical port on
 * ONE switch (from switches.json). Servers and switches themselves live in
 * their own Configuration tabs (Devices and Network Switches); this tab is
 * strictly for **wiring** the two together:
 *
 *   1. Pick a device from the left panel
 *   2. Drag it onto a specific port of a switch on the right (or use the
 *      "Quick link" form at the top)
 *   3. The link saves, fans out via socket.io, and the Maps page re-renders
 *
 * Drag-and-drop uses the native HTML5 API (no extra libs). A fallback select-
 * based form is always visible so keyboard-only operators never get stuck.
 *
 * All mutations hit the backend `/topology/links` endpoints; audit logging +
 * broadcast live server-side.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  HiPlus,
  HiTrash,
  HiArrowsRightLeft,
  HiSignal,
  HiServer,
  HiArrowPath,
  HiInformationCircle,
  HiLink,
  HiMagnifyingGlass,
  HiArrowTopRightOnSquare,
} from "react-icons/hi2";
import { useApiBaseUrl } from "../contexts/ApiConfigContext";

/* ─── constants ────────────────────────────────────────────────────────── */
const DRAG_MIME = "application/x-vehere-topology-device";

export default function MapConfiguration() {
  const apiBaseUrl = useApiBaseUrl();
  const currentUser = useMemo(() => {
    try {
      const u = JSON.parse(localStorage.getItem("currentUser") || "{}");
      return u.username ? String(u.username) : "";
    } catch {
      return "";
    }
  }, []);
  const authHeaders = useMemo(
    () => (currentUser ? { "X-Audit-User": currentUser } : {}),
    [currentUser]
  );

  const [devices, setDevices] = useState([]);
  const [switches, setSwitches] = useState([]);
  const [links, setLinks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [messageKind, setMessageKind] = useState("info"); // info | error

  // Quick-link form state (the keyboard-accessible fallback)
  const [formDeviceId, setFormDeviceId] = useState("");
  const [formSwitchId, setFormSwitchId] = useState("");
  const [formPort, setFormPort] = useState("");
  const [formPortName, setFormPortName] = useState("");

  // Left-panel + right-panel search
  const [deviceSearch, setDeviceSearch] = useState("");
  const [switchSearch, setSwitchSearch] = useState("");

  // For drop-zone highlight
  const [dropTarget, setDropTarget] = useState(null); // { switchId, ifIndex }

  /* ─── initial load ─────────────────────────────────────────────────── */
  const load = useCallback(async () => {
    setLoading(true);
    setMessage("");
    try {
      const res = await fetch(`${apiBaseUrl}/topology`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setDevices(Array.isArray(data?.devices) ? data.devices : []);
      setSwitches(Array.isArray(data?.switches) ? data.switches : []);
      setLinks(Array.isArray(data?.links) ? data.links : []);
    } catch (err) {
      setMessageKind("error");
      setMessage(err.message || "Failed to load topology config");
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl]);

  useEffect(() => {
    load();
  }, [load]);

  /* ─── derived lookups ──────────────────────────────────────────────── */
  const deviceById = useMemo(
    () => new Map(devices.map((d) => [d.id, d])),
    [devices]
  );
  const switchById = useMemo(
    () => new Map(switches.map((s) => [s.id, s])),
    [switches]
  );
  const linksByDevice = useMemo(() => {
    const m = new Map();
    for (const l of links) {
      if (!m.has(l.deviceId)) m.set(l.deviceId, []);
      m.get(l.deviceId).push(l);
    }
    return m;
  }, [links]);
  const linksBySwitchPort = useMemo(() => {
    const m = new Map();
    for (const l of links) {
      const key = `${l.switchId}|${l.switchIfIndex ?? ""}`;
      m.set(key, l);
    }
    return m;
  }, [links]);

  /* ─── CRUD helpers ─────────────────────────────────────────────────── */
  const addLink = useCallback(
    async ({ deviceId, switchId, switchIfIndex, portName }) => {
      if (!deviceId || !switchId) {
        setMessageKind("error");
        setMessage("Device and switch are both required.");
        return;
      }
      setSaving(true);
      setMessage("");
      try {
        const res = await fetch(`${apiBaseUrl}/topology/links`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeaders },
          body: JSON.stringify({
            deviceId,
            switchId,
            switchIfIndex:
              switchIfIndex === "" || switchIfIndex == null
                ? null
                : Number(switchIfIndex),
            portName: portName || "",
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        if (data?.snapshot) {
          setDevices(data.snapshot.devices || devices);
          setSwitches(data.snapshot.switches || switches);
          setLinks(data.snapshot.links || []);
        } else {
          await load();
        }
        setMessageKind("info");
        setMessage("Link created.");
        setFormDeviceId("");
        setFormSwitchId("");
        setFormPort("");
        setFormPortName("");
      } catch (err) {
        setMessageKind("error");
        setMessage(err.message || "Failed to create link");
      } finally {
        setSaving(false);
      }
    },
    [apiBaseUrl, authHeaders, devices, switches, load]
  );

  const deleteLink = useCallback(
    async (id) => {
      if (!id) return;
      setSaving(true);
      setMessage("");
      try {
        const res = await fetch(`${apiBaseUrl}/topology/links/${id}`, {
          method: "DELETE",
          headers: { ...authHeaders },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        if (data?.snapshot) {
          setLinks(data.snapshot.links || []);
        } else {
          await load();
        }
        setMessageKind("info");
        setMessage("Link removed.");
      } catch (err) {
        setMessageKind("error");
        setMessage(err.message || "Failed to delete link");
      } finally {
        setSaving(false);
      }
    },
    [apiBaseUrl, authHeaders, load]
  );

  /* ─── drag & drop handlers ─────────────────────────────────────────── */
  const onDeviceDragStart = useCallback((e, deviceId) => {
    e.dataTransfer.setData(DRAG_MIME, deviceId);
    e.dataTransfer.setData("text/plain", deviceId);
    e.dataTransfer.effectAllowed = "link";
  }, []);

  const onPortDragOver = useCallback((e, switchId, ifIndex) => {
    if (
      e.dataTransfer.types.includes(DRAG_MIME) ||
      e.dataTransfer.types.includes("text/plain")
    ) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "link";
      setDropTarget({ switchId, ifIndex });
    }
  }, []);

  const onPortDragLeave = useCallback(() => {
    setDropTarget(null);
  }, []);

  const onPortDrop = useCallback(
    async (e, switchId, ifIndex, portName) => {
      e.preventDefault();
      setDropTarget(null);
      const deviceId =
        e.dataTransfer.getData(DRAG_MIME) || e.dataTransfer.getData("text/plain");
      if (!deviceId) return;
      // Reject if the port is already taken
      if (linksBySwitchPort.has(`${switchId}|${ifIndex ?? ""}`)) {
        setMessageKind("error");
        setMessage("That port already has a device linked. Remove it first.");
        return;
      }
      await addLink({
        deviceId,
        switchId,
        switchIfIndex: ifIndex,
        portName,
      });
    },
    [addLink, linksBySwitchPort]
  );

  /* ─── filtered lists ───────────────────────────────────────────────── */
  const filteredDevices = useMemo(() => {
    const q = deviceSearch.trim().toLowerCase();
    if (!q) return devices;
    return devices.filter((d) =>
      [d.name, d.os?.host, d.ilo?.host, d.system]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [devices, deviceSearch]);

  const filteredSwitches = useMemo(() => {
    const q = switchSearch.trim().toLowerCase();
    if (!q) return switches;
    return switches.filter((s) =>
      [s.name, s.host, s.vendor, s.system]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [switches, switchSearch]);

  /* ─── render ───────────────────────────────────────────────────────── */
  if (loading) {
    return <p className="text-gray-500 dark:text-gray-400">Loading…</p>;
  }

  const noDevices = devices.length === 0;
  const noSwitches = switches.length === 0;

  return (
    <div className="space-y-4">
      {/* ── informational header ────────────────────────────────────── */}
      <div className="p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
        <div className="flex items-start gap-3">
          <HiInformationCircle className="w-5 h-5 text-theme flex-shrink-0 mt-0.5" />
          <div className="text-sm text-gray-700 dark:text-gray-200 space-y-1">
            <div className="font-semibold">
              Map devices to switch ports
            </div>
            <div className="text-gray-600 dark:text-gray-400">
              Servers and network switches themselves are managed in the
              <span className="mx-1 font-medium text-theme">Devices</span> and
              <span className="mx-1 font-medium text-theme">Network Switches</span>
              tabs. This tab is for wiring an existing device to a specific
              port of an existing switch.
              {" "}
              <span className="italic">
                Tip — drag a device from the left onto a switch port on the right, or use the form below.
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ── quick-link form (keyboard / fallback path) ─────────────── */}
      <div className="p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[180px]">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Device
            </label>
            <select
              value={formDeviceId}
              onChange={(e) => setFormDeviceId(e.target.value)}
              className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
              disabled={noDevices}
            >
              <option value="">— select device —</option>
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} {d.os?.host ? `· ${d.os.host}` : ""}
                </option>
              ))}
            </select>
          </div>
          <div className="flex-1 min-w-[180px]">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Network switch
            </label>
            <select
              value={formSwitchId}
              onChange={(e) => {
                setFormSwitchId(e.target.value);
                setFormPort("");
              }}
              className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
              disabled={noSwitches}
            >
              <option value="">— select switch —</option>
              {switches.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.host ? `· ${s.host}` : ""}
                </option>
              ))}
            </select>
          </div>
          <div className="w-32">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Port (ifIndex)
            </label>
            {(() => {
              const sw = switchById.get(formSwitchId);
              const available = Array.isArray(sw?.configuredPorts)
                ? sw.configuredPorts
                : [];
              if (available.length > 0) {
                return (
                  <select
                    value={formPort}
                    onChange={(e) => setFormPort(e.target.value)}
                    className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                  >
                    <option value="">—</option>
                    {available.map((p) => {
                      const taken = linksBySwitchPort.has(`${formSwitchId}|${p}`);
                      return (
                        <option key={p} value={p} disabled={taken}>
                          {p}
                          {taken ? " (taken)" : ""}
                        </option>
                      );
                    })}
                  </select>
                );
              }
              return (
                <input
                  type="number"
                  value={formPort}
                  onChange={(e) => setFormPort(e.target.value)}
                  placeholder="1"
                  min={1}
                  className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                />
              );
            })()}
          </div>
          <div className="w-40">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Port label (optional)
            </label>
            <input
              type="text"
              value={formPortName}
              onChange={(e) => setFormPortName(e.target.value)}
              placeholder="Gi1/0/12"
              className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
            />
          </div>
          <button
            type="button"
            onClick={() =>
              addLink({
                deviceId: formDeviceId,
                switchId: formSwitchId,
                switchIfIndex: formPort,
                portName: formPortName,
              })
            }
            disabled={saving || !formDeviceId || !formSwitchId}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-theme text-white text-sm font-medium hover:bg-theme-dark disabled:opacity-50"
          >
            <HiPlus className="w-4 h-4" />
            Add link
          </button>
          <button
            type="button"
            onClick={load}
            disabled={saving}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-sm font-medium text-gray-700 dark:text-gray-200"
            title="Reload from server"
          >
            <HiArrowPath className="w-4 h-4" />
            Refresh
          </button>
        </div>
      </div>

      {(noDevices || noSwitches) && (
        <div className="p-4 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-lg text-sm text-amber-800 dark:text-amber-200">
          {noDevices && (
            <div>
              No devices configured yet. Add servers under the
              <span className="mx-1 font-semibold">Devices</span> tab.
            </div>
          )}
          {noSwitches && (
            <div>
              No network switches configured yet. Add switches under the
              <span className="mx-1 font-semibold">Network Switches</span> tab.
            </div>
          )}
        </div>
      )}

      {/* ── two-column drag & drop workspace ─────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* ── left: devices panel ─────────────────────────────────── */}
        <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <HiServer className="w-4 h-4 text-theme" />
              <span className="font-semibold text-gray-900 dark:text-gray-100">
                Devices
              </span>
              <span className="text-xs text-gray-500">
                {filteredDevices.length} / {devices.length}
              </span>
            </div>
            <div className="relative">
              <HiMagnifyingGlass className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                value={deviceSearch}
                onChange={(e) => setDeviceSearch(e.target.value)}
                placeholder="Search"
                className="w-44 pl-7 pr-2 py-1.5 text-xs border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100"
              />
            </div>
          </div>
          <div className="max-h-[600px] overflow-y-auto">
            {filteredDevices.length === 0 ? (
              <div className="p-6 text-center text-sm text-gray-500 dark:text-gray-400">
                No devices match the search.
              </div>
            ) : (
              <ul>
                {filteredDevices.map((d) => {
                  const linked = linksByDevice.get(d.id) || [];
                  return (
                    <li
                      key={d.id}
                      draggable
                      onDragStart={(e) => onDeviceDragStart(e, d.id)}
                      className="px-4 py-2.5 border-b border-gray-100 dark:border-gray-700/70 flex items-start justify-between gap-3 cursor-grab active:cursor-grabbing hover:bg-gray-50 dark:hover:bg-gray-700/40 transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <HiArrowsRightLeft className="w-3.5 h-3.5 text-gray-400" />
                          <span className="font-medium text-gray-900 dark:text-gray-100 truncate">
                            {d.name}
                          </span>
                          <span className="text-[11px] text-gray-400">
                            {d.system}
                          </span>
                        </div>
                        <div className="text-xs text-gray-500 font-mono mt-0.5">
                          {d.os?.host || "—"}
                        </div>
                        {linked.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {linked.map((l) => {
                              const sw = switchById.get(l.switchId);
                              return (
                                <span
                                  key={l.id}
                                  className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-theme/10 text-theme border border-theme/30"
                                  title={`Linked to ${sw?.name} port ${l.switchIfIndex ?? "?"}`}
                                >
                                  <HiLink className="w-3 h-3" />
                                  {sw?.name || "switch"}:{l.switchIfIndex ?? "—"}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        {/* ── right: switches & ports panel ───────────────────────── */}
        <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <HiSignal className="w-4 h-4 text-theme" />
              <span className="font-semibold text-gray-900 dark:text-gray-100">
                Switches & Ports
              </span>
              <span className="text-xs text-gray-500">
                {filteredSwitches.length} / {switches.length}
              </span>
            </div>
            <div className="relative">
              <HiMagnifyingGlass className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                value={switchSearch}
                onChange={(e) => setSwitchSearch(e.target.value)}
                placeholder="Search"
                className="w-44 pl-7 pr-2 py-1.5 text-xs border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100"
              />
            </div>
          </div>
          <div className="max-h-[600px] overflow-y-auto">
            {filteredSwitches.length === 0 ? (
              <div className="p-6 text-center text-sm text-gray-500 dark:text-gray-400">
                No switches match the search.
              </div>
            ) : (
              filteredSwitches.map((sw) => (
                <SwitchCard
                  key={sw.id}
                  sw={sw}
                  links={links.filter((l) => l.switchId === sw.id)}
                  deviceById={deviceById}
                  dropTarget={dropTarget}
                  onDragOver={onPortDragOver}
                  onDragLeave={onPortDragLeave}
                  onDrop={onPortDrop}
                  onDeleteLink={deleteLink}
                  saving={saving}
                />
              ))
            )}
          </div>
        </div>
      </div>

      {/* ── existing links table ───────────────────────────────────── */}
      <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700 flex items-center gap-2">
          <HiLink className="w-4 h-4 text-theme" />
          <span className="font-semibold text-gray-900 dark:text-gray-100">
            Configured links
          </span>
          <span className="text-xs text-gray-500">({links.length})</span>
        </div>
        {links.length === 0 ? (
          <div className="p-6 text-center text-sm text-gray-500 dark:text-gray-400">
            No topology links yet. Drag a device onto a switch port above, or use the
            quick-link form.
          </div>
        ) : (
          <table className="w-full text-sm text-left text-gray-900 dark:text-gray-100">
            <thead className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200">
              <tr>
                <th className="py-2.5 px-4">#</th>
                <th className="py-2.5 px-4">Device</th>
                <th className="py-2.5 px-4">Switch</th>
                <th className="py-2.5 px-4">Port</th>
                <th className="py-2.5 px-4">Created</th>
                <th className="py-2.5 px-4 w-20 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {links.map((l, i) => {
                const dev = deviceById.get(l.deviceId);
                const sw = switchById.get(l.switchId);
                return (
                  <tr
                    key={l.id}
                    className="border-t border-gray-200 dark:border-gray-700"
                  >
                    <td className="py-2.5 px-4 text-gray-500">{i + 1}</td>
                    <td className="py-2.5 px-4">
                      <div className="font-medium">
                        {dev?.name || <span className="text-red-500 italic">missing</span>}
                      </div>
                      <div className="text-xs text-gray-500 font-mono">
                        {dev?.os?.host || ""}
                      </div>
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="font-medium">
                        {sw?.name || <span className="text-red-500 italic">missing</span>}
                      </div>
                      <div className="text-xs text-gray-500 font-mono">
                        {sw?.host || ""}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 font-mono">
                      {l.switchIfIndex ?? "—"}
                      {l.portName ? (
                        <span className="ml-1 text-xs text-gray-500">
                          ({l.portName})
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-gray-500">
                      {l.createdAt ? new Date(l.createdAt).toLocaleString() : "—"}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => deleteLink(l.id)}
                        disabled={saving}
                        className="p-1.5 rounded text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50"
                        title="Delete link"
                      >
                        <HiTrash className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* ── footer message ─────────────────────────────────────────── */}
      {message && (
        <p
          className={`text-sm ${
            messageKind === "error"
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

/* ─── sub-components ───────────────────────────────────────────────────── */

function SwitchCard({
  sw,
  links,
  deviceById,
  dropTarget,
  onDragOver,
  onDragLeave,
  onDrop,
  onDeleteLink,
  saving,
}) {
  // Union of configured monitoring ports and any port that already has a link
  // (covers edge cases where the operator added a link before picking the
  // port via Discover ports in the switch config).
  const portList = useMemo(() => {
    const fromConfig = Array.isArray(sw.configuredPorts) ? sw.configuredPorts : [];
    const fromLinks = links
      .map((l) => (l.switchIfIndex != null ? String(l.switchIfIndex) : null))
      .filter(Boolean);
    const merged = Array.from(new Set([...fromConfig, ...fromLinks]));
    merged.sort((a, b) => Number(a) - Number(b));
    return merged;
  }, [sw.configuredPorts, links]);

  return (
    <div className="border-b border-gray-200 dark:border-gray-700/70">
      <div className="px-4 py-2.5 bg-gray-50 dark:bg-gray-900/40 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="font-semibold text-gray-900 dark:text-gray-100 truncate">
            {sw.name}
          </div>
          <div className="text-xs text-gray-500">
            <span className="font-mono">{sw.host}</span>
            <span className="mx-1.5">·</span>
            <span>{(sw.vendor || "generic").toUpperCase()}</span>
            <span className="mx-1.5">·</span>
            <span>{sw.system}</span>
          </div>
        </div>
        <div className="text-[11px] text-gray-500">
          {links.length}/{portList.length || "?"} linked
        </div>
      </div>

      {portList.length === 0 ? (
        <div className="px-4 py-3 text-xs text-gray-500 italic">
          No monitored ports defined. Discover ports in the
          <span className="mx-1 font-medium">Network Switches</span>
          tab first, or drop a device here and enter an ifIndex manually.
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              const manual = window.prompt(
                "Enter a port ifIndex (number) to link the dragged device to this switch.",
                ""
              );
              if (manual) {
                // fake a DragEvent-like invocation using the native prompt.
                // The quick-link form handles the real path; this prompt is
                // only a fallback surface for the drop-zone hint.
                void manual;
              }
            }}
            className="hidden"
            aria-hidden
          />
        </div>
      ) : (
        <ul className="divide-y divide-gray-100 dark:divide-gray-700/70">
          {portList.map((port) => {
            const link = links.find(
              (l) => String(l.switchIfIndex) === String(port)
            );
            const dev = link ? deviceById.get(link.deviceId) : null;
            const isDropTarget =
              dropTarget?.switchId === sw.id &&
              String(dropTarget?.ifIndex) === String(port);
            return (
              <li
                key={port}
                onDragOver={(e) => onDragOver(e, sw.id, port)}
                onDragLeave={onDragLeave}
                onDrop={(e) => onDrop(e, sw.id, port, "")}
                className={`px-4 py-2 flex items-center justify-between gap-3 transition-colors ${
                  isDropTarget
                    ? "bg-theme/10 border-l-2 border-theme"
                    : link
                      ? "bg-green-50/40 dark:bg-green-900/10"
                      : "hover:bg-gray-50 dark:hover:bg-gray-700/30"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="inline-flex items-center justify-center w-9 h-7 rounded-md bg-gray-100 dark:bg-gray-700 text-xs font-mono text-gray-700 dark:text-gray-200">
                    {port}
                  </span>
                  {link ? (
                    <div className="min-w-0">
                      <div className="text-sm font-medium truncate">
                        {dev?.name || (
                          <span className="italic text-red-500">
                            {link.deviceId} (missing)
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-gray-500 font-mono">
                        {dev?.os?.host || ""}
                        {link.portName ? ` · ${link.portName}` : ""}
                      </div>
                    </div>
                  ) : (
                    <span className="text-xs text-gray-500 italic">
                      {isDropTarget ? "Drop to link device" : "Empty — drag a device here"}
                    </span>
                  )}
                </div>
                {link ? (
                  <button
                    type="button"
                    onClick={() => onDeleteLink(link.id)}
                    disabled={saving}
                    className="p-1.5 rounded text-red-500 hover:bg-red-100 dark:hover:bg-red-900/20 disabled:opacity-50"
                    title="Remove link"
                  >
                    <HiTrash className="w-4 h-4" />
                  </button>
                ) : (
                  <HiArrowTopRightOnSquare className="w-3.5 h-3.5 text-gray-300" aria-hidden />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
