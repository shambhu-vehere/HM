import { useState, useEffect, useMemo } from "react";
import {
  HiServer,
  HiCircleStack,
  HiCog,
  HiDocumentText,
  HiPlus,
  HiTrash,
  HiPencilSquare,
  HiOutlineDocumentDuplicate,
  HiEye,
  HiEyeSlash,
  HiClock,
  HiShieldCheck,
  HiArrowDownTray,
  HiSquare3Stack3D,
  HiComputerDesktop,
  HiSignal,
  HiArchiveBoxArrowDown,
  HiBellAlert,
} from "react-icons/hi2";

import DevicesConfig from "../components/DevicesConfig";
import SwitchesConfig from "../components/SwitchesConfig";

import { useApiBaseUrl } from "../contexts/ApiConfigContext";
import { sortRows, groupRows } from "../utils/dataGridSortGroup";
import { ChevronUpIcon, ChevronDownIcon } from "@heroicons/react/24/solid";

/** Wildcard/substring search: highlight matching text in cell. Returns string or array of text + <mark> elements. */
function highlightMatch(text, query) {
  const str = String(text ?? "");
  const q = (query || "").trim();
  if (!q) return str;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(escaped, "gi");
  const parts = [];
  let last = 0;
  let match;
  re.lastIndex = 0;
  while ((match = re.exec(str)) !== null) {
    parts.push(str.slice(last, match.index));
    parts.push(
      <mark key={`m-${match.index}`} className="bg-yellow-300 dark:bg-yellow-600 rounded px-0.5">
        {match[0]}
      </mark>
    );
    last = re.lastIndex;
  }
  parts.push(str.slice(last));
  return parts.length === 1 && typeof parts[0] === "string" ? parts[0] : parts;
}

const TABS = [
  { id: "system", label: "System", icon: HiSquare3Stack3D },
  { id: "devices", label: "Devices", icon: HiComputerDesktop },
  { id: "switches", label: "Network Switches", icon: HiSignal },
  { id: "probe", label: "PROBE", icon: HiServer },
  { id: "logstash", label: "Message Transport", icon: HiCircleStack },
  { id: "important-services", label: "Important Services", icon: HiCog },
  { id: "polling", label: "Server Polling", icon: HiClock },
  { id: "retention", label: "Retention", icon: HiArchiveBoxArrowDown },
  { id: "certificate", label: "Certificate", icon: HiShieldCheck },
];

// Sub-tabs inside the "Retention" top-level tab. Keeping this alongside
// TABS so new retention policies (e.g. Events / Metrics) can be added in
// one place without touching the tab dispatcher below.
const RETENTION_SUBTABS = [
  { id: "audit", label: "Audit Trail", icon: HiDocumentText },
  { id: "alarms", label: "Alarms", icon: HiBellAlert },
];

function ConfigTab({ activeTab, onTabChange }) {
  return (
    <div className="flex gap-1 p-1 bg-gray-200 dark:bg-gray-700 rounded-lg w-fit mb-6">
      {TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onTabChange(tab.id)}
          className={`flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
            activeTab === tab.id
              ? "bg-white dark:bg-gray-600 text-theme dark:text-theme shadow-sm"
              : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600"
          }`}
        >
          <tab.icon className="w-4 h-4" />
          {tab.label}
        </button>
      ))}
    </div>
  );
}

function MetricsScriptsSlidePanel({
  open,
  onClose,
  apiBaseUrl,
  title,
  getUrl,
  putUrl,
}) {
  const [scripts, setScripts] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  const [editorId, setEditorId] = useState(null);
  const [editorName, setEditorName] = useState("");
  const [editorScriptText, setEditorScriptText] = useState("");

  const genId = () => {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  };

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setMessage("");
    fetch(getUrl)
      .then(async (res) => {
        if (!res.ok) throw new Error("Failed to load scripts");
        const data = await res.json();
        setScripts(Array.isArray(data?.scripts) ? data.scripts : []);
      })
      .catch((err) => setMessage(err.message || "Failed to load scripts"))
      .finally(() => setLoading(false));
  }, [open, getUrl]);

  useEffect(() => {
    if (!open) return;
    // Clear editor when panel is opened fresh without an existing selection.
    if (editorId == null) {
      setEditorName("");
      setEditorScriptText("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const persistScripts = async (nextScripts) => {
    setSaving(true);
    setMessage("");
    try {
      const res = await fetch(putUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scripts: nextScripts }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Save failed");
      setScripts(Array.isArray(data?.scripts) ? data.scripts : nextScripts);
      setMessage("Saved. Changes apply immediately.");
    } catch (err) {
      setMessage(err.message || "Save failed");
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const startNew = () => {
    setEditorId(null);
    setEditorName("");
    setEditorScriptText("");
  };

  const startEdit = (s) => {
    setEditorId(s.id);
    setEditorName(s.name || "");
    setEditorScriptText(s.scriptText || "");
  };

  const handleSaveEditor = async () => {
    const trimmedText = String(editorScriptText ?? "");
    if (!trimmedText.trim()) {
      setMessage("Script text is required.");
      return;
    }

    if (editorId == null) {
      const newScript = {
        id: genId(),
        name: String(editorName ?? "").trim(),
        enabled: false,
        scriptText: trimmedText,
      };
      await persistScripts([...scripts, newScript]);
      setEditorId(newScript.id);
      return;
    }

    const nextScripts = scripts.map((s) => {
      if (s.id !== editorId) return s;
      return {
        ...s,
        name: String(editorName ?? "").trim(),
        scriptText: trimmedText,
      };
    });
    await persistScripts(nextScripts);
  };

  const handleEnable = async (id) => {
    const nextScripts = scripts.map((s) => ({ ...s, enabled: s.id === id }));
    await persistScripts(nextScripts);
  };

  const handleDelete = async (id) => {
    const nextScripts = scripts.filter((s) => s.id !== id);
    await persistScripts(nextScripts);
    if (editorId === id) startNew();
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div className="absolute right-0 top-0 h-full w-[520px] bg-white dark:bg-gray-800 shadow-2xl border-l border-gray-200 dark:border-gray-700 overflow-y-auto">
        <div className="p-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-sm"
          >
            Close
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={startNew}
              disabled={saving}
              className="flex items-center gap-2 px-3 py-2 rounded-lg bg-theme text-white text-sm font-medium hover:bg-theme-dark disabled:opacity-50"
            >
              <HiPlus className="w-4 h-4" />
              Add Script
            </button>
            {loading && <span className="text-sm text-gray-500 dark:text-gray-400">Loading...</span>}
          </div>

          {scripts.length === 0 ? (
            <p className="text-sm text-gray-600 dark:text-gray-300">No scripts configured.</p>
          ) : (
            <div className="space-y-2">
              {scripts.map((s) => (
                <div key={s.id} className="border border-gray-200 dark:border-gray-700 rounded p-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleEnable(s.id)}
                    disabled={saving}
                    className={`px-2 py-1 rounded text-sm font-medium ${
                      s.enabled
                        ? "bg-green-600 text-white"
                        : "bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600"
                    }`}
                    title={s.enabled ? "Enabled" : "Enable this script"}
                  >
                    {s.enabled ? "Enabled" : "Enable"}
                  </button>

                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-gray-900 dark:text-gray-100 truncate">{s.name || "Script"}</div>
                    <div className="text-xs text-gray-500 dark:text-gray-400 truncate">
                      {s.id}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => startEdit(s)}
                    disabled={saving}
                    className="p-1.5 rounded text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600"
                    title="Edit"
                  >
                    <HiPencilSquare className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(s.id)}
                    disabled={saving}
                    className="p-1.5 rounded text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
                    title="Delete"
                  >
                    <HiTrash className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="border border-gray-200 dark:border-gray-700 rounded p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold text-gray-900 dark:text-gray-100">
                {editorId == null ? "Add / Edit Script" : "Edit Script"}
              </h3>
            </div>

            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Script Name</label>
            <input
              type="text"
              value={editorName}
              onChange={(e) => setEditorName(e.target.value)}
              placeholder="Optional name"
              className="border border-gray-300 dark:border-gray-600 rounded w-full px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
              disabled={saving}
            />

            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">Bash Script (prints `Column-name,Value`)</label>
            <textarea
              value={editorScriptText}
              onChange={(e) => setEditorScriptText(e.target.value)}
              rows={10}
              className="border border-gray-300 dark:border-gray-600 rounded w-full px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 font-mono"
              disabled={saving}
              placeholder="Example: echo &quot;foo,bar&quot;"
            />

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleSaveEditor}
                disabled={saving}
                className="flex items-center gap-2 px-3 py-2 rounded-lg bg-theme text-white text-sm font-medium hover:bg-theme-dark disabled:opacity-50"
              >
                {editorId == null ? "Save Script" : "Update Script"}
              </button>
              {editorId != null && scripts.some((s) => s.id === editorId && s.enabled) === false ? (
                <button
                  type="button"
                  onClick={() => handleEnable(editorId)}
                  disabled={saving}
                  className="px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50 text-gray-700 dark:text-gray-200"
                >
                  Enable
                </button>
              ) : null}
            </div>
          </div>

          {message ? (
            <p className={`text-sm ${message.startsWith("Saved") ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
              {message}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

const PROBE_COLS = [{ id: "system", label: "System" }, { id: "host", label: "Host / IP" }, { id: "username", label: "Username" }, { id: "lb", label: "LB" }];
function getProbeConfigValue(row, colId) {
  if (colId === "lb") return row.isLb ? "Yes" : "—";
  if (colId === "system") return row.system || "default";
  return row[colId] ?? "";
}

function ProbeConfig() {
  const apiBaseUrl = useApiBaseUrl();
  const [probes, setProbes] = useState([]);
  const [systems, setSystems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [newHost, setNewHost] = useState("");
  const [newUsername, setNewUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newIsLb, setNewIsLb] = useState(false);
  const [newSystem, setNewSystem] = useState("default");
  const [showPassword, setShowPassword] = useState(false);
  const [editingIndex, setEditingIndex] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [search, setSearch] = useState("");
  const [scriptsPanelOpen, setScriptsPanelOpen] = useState(false);
  const [sortBy, setSortBy] = useState(null);
  const [sortDir, setSortDir] = useState("asc");
  const [groupBy, setGroupBy] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState(new Set());

  const handleSort = (colId) => {
    setSortBy((prev) => {
      if (prev === colId) {
        setSortDir((d) => (d === "asc" ? "desc" : "asc"));
        return colId;
      }
      setSortDir("asc");
      return colId;
    });
  };
  const toggleGroup = (gv) => {
    setCollapsedGroups((s) => {
      const n = new Set(s);
      if (n.has(gv)) n.delete(gv);
      else n.add(gv);
      return n;
    });
  };
  const listWithIndex = useMemo(() => probes.map((p, i) => ({ ...p, _originalIndex: i })), [probes]);
  const sortedList = useMemo(() => sortRows(listWithIndex, sortBy, sortDir, getProbeConfigValue), [listWithIndex, sortBy, sortDir]);
  const groupedList = useMemo(() => groupRows(sortedList, groupBy || null, getProbeConfigValue), [sortedList, groupBy]);

  const load = async () => {
    setLoading(true);
    try {
      const [probesRes, systemsRes] = await Promise.all([
        fetch(`${apiBaseUrl}/config/probes`),
        fetch(`${apiBaseUrl}/config/systems`),
      ]);
      const probesData = await probesRes.json();
      const systemsData = await systemsRes.json();
      setProbes(Array.isArray(probesData.probes) ? probesData.probes : []);
      setSystems(Array.isArray(systemsData.systems) ? systemsData.systems : []);
    } catch {
      setMessage("Failed to load probes");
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
      const res = await fetch(`${apiBaseUrl}/config/probes`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ probes: payload }),
      });
      if (!res.ok) throw new Error("Save failed");
      setProbes(payload);
      setMessage("Saved. Changes apply immediately.");
    } catch (err) {
      setMessage(err.message || "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const addOrUpdateProbe = async () => {
    const host = newHost.trim();
    if (!host) return;
    const norm = (v) => String(v || "").trim().toLowerCase();
    const rowKey = (p) => `${norm(p.host)}|${norm(p.username)}|${Boolean(p.isLb)}`;
    const newRow = { host, username: newUsername.trim(), password: newPassword, isLb: newIsLb, system: newSystem };
    const newKey = rowKey(newRow);
    if (editingIndex !== null) {
      const otherHasSame = probes.some((p, i) => i !== editingIndex && rowKey(p) === newKey);
      if (otherHasSame) {
        setMessage("Another entry already has this same row (host, username, isLb). Duplicates are not allowed.");
        return;
      }
      const updated = probes.map((p, i) => (i === editingIndex ? newRow : p));
      await saveToBackend(updated.map((p) => ({ host: p.host, username: p.username, password: p.password || "", isLb: Boolean(p.isLb), system: p.system || "default" })));
      setEditingIndex(null);
      setNewSystem("default");
    } else {
      if (probes.some((p) => rowKey(p) === newKey)) {
        setMessage("An entry with this same row (host, username, isLb) already exists. Duplicates are not allowed.");
        return;
      }
      const updated = [...probes, newRow];
      await saveToBackend(updated.map((p) => ({ host: p.host, username: p.username, password: p.password || "", isLb: Boolean(p.isLb), system: p.system || "default" })));
    }
  };

  const removeProbe = async (index) => {
    const updated = probes.filter((_, i) => i !== index);
    await saveToBackend(updated.map((p) => ({ host: p.host, username: p.username, password: p.password || "", isLb: Boolean(p.isLb), system: p.system || "default" })));
    setSelected((s) => { const n = new Set(s); n.delete(index); return n; });
  };

  const duplicateProbe = async (index) => {
    const p = probes[index];
    if (!p) return;
    const updated = [
      { host: p.host, username: p.username, password: p.password || "", isLb: Boolean(p.isLb), system: p.system || "default" },
      ...probes,
    ];
    await saveToBackend(updated.map((x) => ({ host: x.host, username: x.username, password: x.password || "", isLb: Boolean(x.isLb), system: x.system || "default" })));
    setSelected(new Set());
    setEditingIndex(null);
  };

  const startEdit = (index) => {
    const p = probes[index];
    setNewHost(p.host);
    setNewUsername(p.username || "");
    setNewPassword(p.password || "");
    setNewIsLb(Boolean(p.isLb));
    setNewSystem(p.system || "default");
    setEditingIndex(index);
  };

  const toggleSelect = (index) => {
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(index)) n.delete(index);
      else n.add(index);
      return n;
    });
  };

  const deleteSelected = async () => {
    if (selected.size === 0) return;
    const updated = probes.filter((_, i) => !selected.has(i));
    await saveToBackend(updated.map((p) => ({ host: p.host, username: p.username, password: p.password || "", isLb: Boolean(p.isLb), system: p.system || "default" })));
    setSelected(new Set());
  };

  const getSystemName = (systemId) => {
    const sys = systems.find((s) => s.id === systemId);
    return sys ? sys.name : systemId || "Default System";
  };

  if (loading) {
    return <p className="text-gray-500 dark:text-gray-400">Loading...</p>;
  }

  return (
    <div className="space-y-4">
      <div className="p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 flex flex-wrap gap-4 items-end">
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Username</label>
          <input
            type="text"
            value={newUsername}
            onChange={(e) => setNewUsername(e.target.value)}
            placeholder="SSH user"
            className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-40"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Password</label>
          <div className="relative w-48">
            <input
              type={showPassword ? "text" : "password"}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="SSH password"
              className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 pr-9 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-48"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute inset-y-0 right-0 px-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
              title={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? <HiEyeSlash className="w-4 h-4" /> : <HiEye className="w-4 h-4" />}
            </button>
          </div>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Host / IP</label>
          <input
            type="text"
            value={newHost}
            onChange={(e) => setNewHost(e.target.value)}
            placeholder="Host / IP"
            className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-36"
          />
        </div>
        <label className="flex items-center gap-1.5 text-sm text-gray-700 dark:text-gray-300 whitespace-nowrap">
          <input
            type="checkbox"
            checked={newIsLb}
            onChange={(e) => setNewIsLb(e.target.checked)}
            className="rounded border-gray-300 dark:border-gray-600"
          />
          LB
        </label>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">System</label>
          <select
            value={newSystem}
            onChange={(e) => setNewSystem(e.target.value)}
            className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-40"
          >
            {systems.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>
        <button
          type="button"
          onClick={addOrUpdateProbe}
          disabled={saving}
          className="flex items-center gap-2 px-3 py-2 rounded-lg bg-theme text-white text-sm font-medium hover:bg-theme-dark disabled:opacity-50"
        >
          <HiPlus className="w-4 h-4" />
          {editingIndex !== null ? "Update" : "Add"}
        </button>
        <button
          type="button"
          onClick={() => setScriptsPanelOpen(true)}
          disabled={saving}
          className="flex items-center gap-2 px-3 py-2 rounded-lg bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-sm font-medium disabled:opacity-50"
          title="Manage dynamic metrics scripts for Probe File Count"
        >
          <HiPencilSquare className="w-4 h-4" />
          Metrics Scripts
        </button>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search grid..."
          className="ml-auto w-44 border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
        />
        <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
          Group by:
          <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)} className="border border-gray-300 dark:border-gray-600 rounded px-2 py-1 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100">
            <option value="">None</option>
            {PROBE_COLS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
      </div>
      {selected.size > 0 && (
        <button
          type="button"
          onClick={deleteSelected}
          disabled={saving}
          className="text-sm px-3 py-1.5 rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-50"
        >
          Delete selected ({selected.size})
        </button>
      )}
      <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
        <table className="w-full text-sm text-left text-gray-900 dark:text-gray-100">
          <thead className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200">
            <tr>
              <th className="py-3 px-4 w-10">
                <input
                  type="checkbox"
                  checked={probes.length > 0 && selected.size === probes.length}
                  onChange={(e) => setSelected(e.target.checked ? new Set(probes.map((_, i) => i)) : new Set())}
                  className="rounded border-gray-300 dark:border-gray-600"
                />
              </th>
              <th className="py-3 px-4">#</th>
              {PROBE_COLS.map((col) => (
                <th key={col.id} className="py-3 px-4 cursor-pointer select-none hover:bg-gray-200 dark:hover:bg-gray-600" onClick={() => handleSort(col.id)}>
                  {col.label}
                  {sortBy === col.id && (sortDir === "asc" ? <ChevronUpIcon className="w-4 h-4 inline" /> : <ChevronDownIcon className="w-4 h-4 inline" />)}
                </th>
              ))}
              <th className="py-3 px-4 w-28">Actions</th>
            </tr>
          </thead>
          <tbody>
            {probes.length === 0 ? (
              <tr className="border-t border-gray-200 dark:border-gray-600">
                <td colSpan={7} className="py-4 px-4 text-center text-gray-500 dark:text-gray-400">
                  No probes.
                </td>
              </tr>
            ) : (
              groupedList.flatMap(({ groupValue, rows }, gi) => [
                groupBy ? (
                  <tr key={`g-${gi}-${groupValue}`} className="border-t border-gray-200 dark:border-gray-600 bg-gray-200 dark:bg-gray-600 font-medium cursor-pointer" onClick={() => toggleGroup(groupValue)}>
                    <td colSpan={7} className="py-2 px-4">{collapsedGroups.has(groupValue) ? "▶ " : "▼ "}{groupValue} ({rows.length})</td>
                  </tr>
                ) : null,
                ...(groupBy && collapsedGroups.has(groupValue) ? [] : rows.map((p, ri) => {
                  const origIdx = p._originalIndex;
                  return (
                    <tr key={`${p.host}-${origIdx}`} className="border-t border-gray-200 dark:border-gray-600">
                      <td className="py-3 px-4">
                        <input type="checkbox" checked={selected.has(origIdx)} onChange={() => toggleSelect(origIdx)} className="rounded border-gray-300 dark:border-gray-600" />
                      </td>
                      <td className="py-3 px-4 text-gray-600 dark:text-gray-400">{gi * 1000 + ri + 1}</td>
                      <td className="py-3 px-4">{highlightMatch(getSystemName(p.system), search)}</td>
                      <td className="py-3 px-4 font-mono">{highlightMatch(p.host, search)}</td>
                      <td className="py-3 px-4">{highlightMatch(p.username || "—", search)}</td>
                      <td className="py-3 px-4">{highlightMatch(p.isLb ? "Yes" : "—", search)}</td>
                      <td className="py-3 px-4 flex gap-1">
                        <button
                          type="button"
                          onClick={() => duplicateProbe(origIdx)}
                          className="p-1.5 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-600"
                          title="Duplicate"
                        >
                          <HiOutlineDocumentDuplicate className="w-4 h-4" />
                        </button>
                        <button type="button" onClick={() => startEdit(origIdx)} className="p-1.5 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-600" title="Edit"><HiPencilSquare className="w-4 h-4" /></button>
                        <button type="button" onClick={() => removeProbe(origIdx)} className="p-1.5 rounded text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20" title="Remove"><HiTrash className="w-4 h-4" /></button>
                      </td>
                    </tr>
                  );
                })),
              ].filter(Boolean))
            )}
          </tbody>
        </table>
      </div>
      {message && (
        <p className={`text-sm ${message.startsWith("Saved") ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
          {message}
        </p>
      )}
      <MetricsScriptsSlidePanel
        open={scriptsPanelOpen}
        onClose={() => setScriptsPanelOpen(false)}
        apiBaseUrl={apiBaseUrl}
        title="Probe Metrics Script (Dynamic Columns)"
        getUrl={`${apiBaseUrl}/config/probe-metrics-scripts`}
        putUrl={`${apiBaseUrl}/config/probe-metrics-scripts`}
      />
    </div>
  );
}

const LOGSTASH_COLS = [{ id: "system", label: "System" }, { id: "host", label: "Host / IP" }];
function getLogstashConfigValue(row, colId) {
  if (colId === "system") return (typeof row === "object" ? row?.system : null) || "default";
  return typeof row === "string" ? row : (row?.host ?? "");
}

function LogstashConfig() {
  const apiBaseUrl = useApiBaseUrl();
  const [hosts, setHosts] = useState([]);
  const [systems, setSystems] = useState([]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [newHost, setNewHost] = useState("");
  const [newSystem, setNewSystem] = useState("default");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [editingIndex, setEditingIndex] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [search, setSearch] = useState("");
  const [scriptsPanelOpen, setScriptsPanelOpen] = useState(false);
  const [sortBy, setSortBy] = useState(null);
  const [sortDir, setSortDir] = useState("asc");
  const [groupBy, setGroupBy] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState(new Set());

  const handleSort = (colId) => {
    setSortBy((prev) => { if (prev === colId) { setSortDir((d) => (d === "asc" ? "desc" : "asc")); return colId; } setSortDir("asc"); return colId; });
  };
  const toggleGroup = (gv) => {
    setCollapsedGroups((s) => { const n = new Set(s); if (n.has(gv)) n.delete(gv); else n.add(gv); return n; });
  };

  const normalizeHostEntry = (h) => {
    if (typeof h === "string") {
      return { host: h.trim(), username: "", password: "", system: "default" };
    }
    if (h && typeof h === "object") {
      const hostStr = String(h.host ?? h.ip ?? h.address ?? "").trim();
      if (!hostStr) return null;
      return {
        host: hostStr,
        username: h.username != null ? String(h.username) : "",
        password: h.password != null ? String(h.password) : "",
        system: h.system || "default",
      };
    }
    return null;
  };

  const getSystemName = (systemId) => {
    const sys = systems.find((s) => s.id === systemId);
    return sys ? sys.name : systemId || "Default System";
  };

  const listWithIndex = useMemo(() => hosts.map((h, i) => ({ ...h, _originalIndex: i })), [hosts]);
  const sortedList = useMemo(() => sortRows(listWithIndex, sortBy, sortDir, getLogstashConfigValue), [listWithIndex, sortBy, sortDir]);
  const groupedList = useMemo(() => groupRows(sortedList, groupBy || null, getLogstashConfigValue), [sortedList, groupBy]);

  const load = async () => {
    setLoading(true);
    try {
      const [logstashRes, systemsRes] = await Promise.all([
        fetch(`${apiBaseUrl}/config/logstash`),
        fetch(`${apiBaseUrl}/config/systems`),
      ]);
      const logstashData = await logstashRes.json();
      const systemsData = await systemsRes.json();
      const loaded = Array.isArray(logstashData.hosts) ? logstashData.hosts.map(normalizeHostEntry).filter(Boolean) : [];
      setHosts(loaded);
      setSystems(Array.isArray(systemsData.systems) ? systemsData.systems : []);
      setUsername(loaded[0]?.username || "");
      setPassword(loaded[0]?.password || "");
    } catch {
      setMessage("Failed to load Message Transport config");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [apiBaseUrl]);

  const saveToBackend = async (hostList) => {
    setSaving(true);
    setMessage("");
    try {
      const payloadHosts = hostList
        .map((h) => ({
          host: h.host,
          username: h.username ?? "",
          password: h.password ?? "",
          system: h.system || "default",
        }))
        .filter((h) => h.host);
      const body = { hosts: payloadHosts };
      const res = await fetch(`${apiBaseUrl}/config/logstash`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error("Save failed");
      setHosts(hostList);
      setMessage("Saved. Changes apply immediately.");
    } catch (err) {
      setMessage(err.message || "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const addOrUpdateHost = async () => {
    const h = newHost.trim();
    if (!h) return;
    const norm = (v) => String(v || "").trim().toLowerCase();
    if (editingIndex !== null) {
      const otherHasSame = hosts.some((x, i) => i !== editingIndex && norm(x.host) === norm(h));
      if (otherHasSame) {
        setMessage("Another entry already has this host. Duplicates are not allowed.");
        return;
      }
      const nextUsername = username.trim() ? username.trim() : hosts[editingIndex]?.username || "";
      const nextPassword = password.trim() ? password.trim() : "";
      if (!nextPassword) {
        setMessage("Password cannot be blank.");
        return;
      }
      const updated = hosts.map((host, i) =>
        i === editingIndex
          ? { ...host, host: h, username: nextUsername, password: nextPassword, system: newSystem }
          : host
      );
      await saveToBackend(updated);
      setEditingIndex(null);
      setNewSystem("default");
    } else {
      if (hosts.some((x) => norm(x.host) === norm(h))) {
        setMessage("Host already in list. Duplicates are not allowed.");
        return;
      }
      if (!password.trim()) {
        setMessage("Password is required for new Message Transport host.");
        return;
      }
      if (!username.trim()) {
        setMessage("Username is required for new Message Transport host.");
        return;
      }
      await saveToBackend([...hosts, { host: h, username: username.trim(), password: password.trim(), system: newSystem }]);
    }
  };

  const removeHost = async (index) => {
    await saveToBackend(hosts.filter((_, i) => i !== index));
    setSelected((s) => { const n = new Set(s); n.delete(index); return n; });
  };

  const duplicateHost = async (index) => {
    const entry = hosts[index];
    if (!entry) return;
    const updated = [{ ...entry }, ...hosts];
    await saveToBackend(updated);
    setSelected(new Set());
    setEditingIndex(null);
  };

  const startEdit = (index) => {
    const entry = hosts[index];
    if (!entry) return;
    setNewHost(entry.host);
    setUsername(entry.username || "");
    setPassword(entry.password || "");
    setNewSystem(entry.system || "default");
    setEditingIndex(index);
  };

  const toggleSelect = (index) => {
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(index)) n.delete(index);
      else n.add(index);
      return n;
    });
  };

  const deleteSelected = async () => {
    if (selected.size === 0) return;
    const updated = hosts.filter((_, i) => !selected.has(i));
    await saveToBackend(updated);
    setSelected(new Set());
  };

  if (loading) {
    return <p className="text-gray-500 dark:text-gray-400">Loading...</p>;
  }

  return (
    <div className="space-y-4">
      <div className="p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 flex flex-wrap gap-4 items-end">
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Username</label>
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="SSH user"
            className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-40"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Password</label>
          <div className="relative w-48">
            <input
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
              placeholder="SSH password"
              className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 pr-9 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-48"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute inset-y-0 right-0 px-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
              title={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? <HiEyeSlash className="w-4 h-4" /> : <HiEye className="w-4 h-4" />}
            </button>
          </div>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Host / IP</label>
          <input
            type="text"
            value={newHost}
            onChange={(e) => setNewHost(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addOrUpdateHost())}
            placeholder="Host or IP"
            className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-48"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">System</label>
          <select
            value={newSystem}
            onChange={(e) => setNewSystem(e.target.value)}
            className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-40"
          >
            {systems.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>
        <button
          type="button"
          onClick={addOrUpdateHost}
          disabled={saving}
          className="flex items-center gap-2 px-3 py-2 rounded-lg bg-theme text-white text-sm font-medium hover:bg-theme-dark disabled:opacity-50"
        >
          <HiPlus className="w-4 h-4" />
          {editingIndex !== null ? "Update" : "Add host"}
        </button>
        <button
          type="button"
          onClick={() => setScriptsPanelOpen(true)}
          disabled={saving}
          className="flex items-center gap-2 px-3 py-2 rounded-lg bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-sm font-medium disabled:opacity-50"
          title="Manage dynamic metrics scripts for Message Transport"
        >
          <HiPencilSquare className="w-4 h-4" />
          Metrics Scripts
        </button>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search grid..."
          className="ml-auto w-44 border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
        />
        <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
          Group by:
          <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)} className="border border-gray-300 dark:border-gray-600 rounded px-2 py-1 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100">
            <option value="">None</option>
            {LOGSTASH_COLS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
      </div>
      {selected.size > 0 && (
        <button
          type="button"
          onClick={deleteSelected}
          disabled={saving}
          className="text-sm px-3 py-1.5 rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-50"
        >
          Delete selected ({selected.size})
        </button>
      )}
      <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
        <table className="w-full text-sm text-left text-gray-900 dark:text-gray-100">
          <thead className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200">
            <tr>
              <th className="py-3 px-4 w-10">
                <input
                  type="checkbox"
                  checked={hosts.length > 0 && selected.size === hosts.length}
                  onChange={(e) => setSelected(e.target.checked ? new Set(hosts.map((_, i) => i)) : new Set())}
                  className="rounded border-gray-300 dark:border-gray-600"
                />
              </th>
              <th className="py-3 px-4">#</th>
              {LOGSTASH_COLS.map((col) => (
                <th key={col.id} className="py-3 px-4 cursor-pointer select-none hover:bg-gray-200 dark:hover:bg-gray-600" onClick={() => handleSort(col.id)}>
                  {col.label}
                  {sortBy === col.id && (sortDir === "asc" ? <ChevronUpIcon className="w-4 h-4 inline" /> : <ChevronDownIcon className="w-4 h-4 inline" />)}
                </th>
              ))}
              <th className="py-3 px-4 w-28">Actions</th>
            </tr>
          </thead>
          <tbody>
            {hosts.length === 0 ? (
              <tr className="border-t border-gray-200 dark:border-gray-600">
                <td colSpan={5} className="py-4 px-4 text-center text-gray-500 dark:text-gray-400">
                  No Message Transport hosts.
                </td>
              </tr>
            ) : (
              groupedList.flatMap(({ groupValue, rows }, gi) => [
                groupBy ? (
                  <tr key={`g-${gi}-${groupValue}`} className="border-t border-gray-200 dark:border-gray-600 bg-gray-200 dark:bg-gray-600 font-medium cursor-pointer" onClick={() => toggleGroup(groupValue)}>
                    <td colSpan={5} className="py-2 px-4">{collapsedGroups.has(groupValue) ? "▶ " : "▼ "}{groupValue} ({rows.length})</td>
                  </tr>
                ) : null,
                ...(groupBy && collapsedGroups.has(groupValue) ? [] : rows.map((row, ri) => {
                  const origIdx = row._originalIndex;
                  const host = row.host;
                  return (
                    <tr key={`${host}-${origIdx}`} className="border-t border-gray-200 dark:border-gray-600">
                      <td className="py-3 px-4">
                        <input type="checkbox" checked={selected.has(origIdx)} onChange={() => toggleSelect(origIdx)} className="rounded border-gray-300 dark:border-gray-600" />
                      </td>
                      <td className="py-3 px-4 text-gray-600 dark:text-gray-400">{ri + 1}</td>
                      <td className="py-3 px-4">{highlightMatch(getSystemName(row.system), search)}</td>
                      <td className="py-3 px-4 font-mono">{highlightMatch(host, search)}</td>
                      <td className="py-3 px-4 flex gap-1">
                        <button
                          type="button"
                          onClick={() => duplicateHost(origIdx)}
                          className="p-1.5 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-600"
                          title="Duplicate"
                        >
                          <HiOutlineDocumentDuplicate className="w-4 h-4" />
                        </button>
                        <button type="button" onClick={() => startEdit(origIdx)} className="p-1.5 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-600" title="Edit"><HiPencilSquare className="w-4 h-4" /></button>
                        <button type="button" onClick={() => removeHost(origIdx)} className="p-1.5 rounded text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20" title="Remove"><HiTrash className="w-4 h-4" /></button>
                      </td>
                    </tr>
                  );
                })),
              ].filter(Boolean))
            )}
          </tbody>
        </table>
      </div>
      {message && (
        <p className={`text-sm ${message.startsWith("Saved") ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
          {message}
        </p>
      )}
      <MetricsScriptsSlidePanel
        open={scriptsPanelOpen}
        onClose={() => setScriptsPanelOpen(false)}
        apiBaseUrl={apiBaseUrl}
        title="Message Transport Metrics Script (Dynamic Columns)"
        getUrl={`${apiBaseUrl}/config/mt-metrics-scripts`}
        putUrl={`${apiBaseUrl}/config/mt-metrics-scripts`}
      />
    </div>
  );
}

const SERVICES_COLS = [
  { id: "system", label: "System" },
  { id: "ip", label: "Host / IP" },
  { id: "username", label: "Username" },
  { id: "label", label: "Label" },
  { id: "role", label: "Role" },
  { id: "services", label: "Services" },
];
function getServicesConfigValue(row, colId) {
  if (colId === "services") return Array.isArray(row.services) ? row.services.join(", ") : "";
  if (colId === "system") return row.system || "default";
  return row[colId] ?? "";
}

function ImportantServicesConfig() {
  const apiBaseUrl = useApiBaseUrl();
  const [entries, setEntries] = useState([]);
  const [systems, setSystems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [newIp, setNewIp] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newRole, setNewRole] = useState("");
  const [newServices, setNewServices] = useState("");
  const [newUsername, setNewUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newSystem, setNewSystem] = useState("default");
  const [showPassword, setShowPassword] = useState(false);
  const [editingIndex, setEditingIndex] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState(null);
  const [sortDir, setSortDir] = useState("asc");
  const [groupBy, setGroupBy] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState(new Set());

  const getSystemName = (systemId) => {
    const sys = systems.find((s) => s.id === systemId);
    return sys ? sys.name : systemId || "Default System";
  };

  const handleSort = (colId) => {
    setSortBy((prev) => { if (prev === colId) { setSortDir((d) => (d === "asc" ? "desc" : "asc")); return colId; } setSortDir("asc"); return colId; });
  };
  const toggleGroup = (gv) => {
    setCollapsedGroups((s) => { const n = new Set(s); if (n.has(gv)) n.delete(gv); else n.add(gv); return n; });
  };
  const listWithIndex = useMemo(() => entries.map((e, i) => ({ ...e, _originalIndex: i })), [entries]);
  const sortedList = useMemo(() => sortRows(listWithIndex, sortBy, sortDir, getServicesConfigValue), [listWithIndex, sortBy, sortDir]);
  const groupedList = useMemo(() => groupRows(sortedList, groupBy || null, getServicesConfigValue), [sortedList, groupBy]);

  const load = async () => {
    setLoading(true);
    try {
      const [servicesRes, systemsRes] = await Promise.all([
        fetch(`${apiBaseUrl}/important-services`),
        fetch(`${apiBaseUrl}/config/systems`),
      ]);
      const servicesData = await servicesRes.json();
      const systemsData = await systemsRes.json();
      setEntries(Array.isArray(servicesData) ? servicesData : []);
      setSystems(Array.isArray(systemsData.systems) ? systemsData.systems : []);
    } catch {
      setMessage("Failed to load");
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
      const res = await fetch(`${apiBaseUrl}/important-services`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error("Save failed");
      setEntries(payload);
      setMessage("Saved. Changes apply immediately.");
    } catch (err) {
      setMessage(err.message || "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const servicesToArray = (s) =>
    (typeof s === "string" ? s.split(",") : [])
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);

  const addOrUpdate = async () => {
    const ip = newIp.trim();
    if (!ip) return;
    const username = newUsername.trim();
    if (!username) {
      setMessage("Username is required for SSH.");
      return;
    }
    const existing = editingIndex !== null ? entries[editingIndex] : null;
    const password = newPassword || (existing && existing.password) || "";
    if (!password) {
      setMessage("Password is required for SSH.");
      return;
    }
    const services = servicesToArray(newServices);
    if (services.length === 0) {
      setMessage("Enter at least one service (e.g. elasticsearch, kibana)");
      return;
    }
    const entry = {
      ip,
      label: newLabel.trim() || ip,
      role: newRole.trim() || "",
      services,
      username,
      password,
      system: newSystem,
    };
    const norm = (v) => String(v || "").trim().toLowerCase();
    const rowKey = (e) =>
      `${norm(e.ip)}|${norm(e.label)}|${norm(e.role)}|${(Array.isArray(e.services) ? e.services.slice().sort() : []).join(",")}`;
    const newKey = rowKey(entry);
    if (editingIndex !== null) {
      const otherHasSame = entries.some((e, i) => i !== editingIndex && rowKey(e) === newKey);
      if (otherHasSame) {
        setMessage("Another entry already has this same row (IP, label, role, services). Duplicates are not allowed.");
        return;
      }
      const updated = entries.map((e, i) => (i === editingIndex ? entry : e));
      await saveToBackend(updated);
      setEditingIndex(null);
      setNewSystem("default");
    } else {
      if (entries.some((e) => rowKey(e) === newKey)) {
        setMessage("An entry with this same row (IP, label, role, services) already exists. Duplicates are not allowed.");
        return;
      }
      await saveToBackend([...entries, entry]);
    }
  };

  const remove = async (index) => {
    await saveToBackend(entries.filter((_, i) => i !== index));
    setSelected((s) => {
      const n = new Set(s);
      n.delete(index);
      return n;
    });
  };

  const duplicate = async (index) => {
    const e = entries[index];
    if (!e) return;
    const updated = [
      { ...e },
      ...entries,
    ];
    await saveToBackend(updated);
    setSelected(new Set());
    setEditingIndex(null);
  };

  const startEdit = (index) => {
    const e = entries[index];
    setNewIp(e.ip);
    setNewLabel(e.label || "");
    setNewRole(e.role || "");
    setNewServices(Array.isArray(e.services) ? e.services.join(", ") : "");
    setNewUsername(e.username || "");
    setNewPassword(e.password || "");
    setNewSystem(e.system || "default");
    setEditingIndex(index);
  };

  const toggleSelect = (index) => {
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(index)) n.delete(index);
      else n.add(index);
      return n;
    });
  };

  const deleteSelected = async () => {
    if (selected.size === 0) return;
    await saveToBackend(entries.filter((_, i) => !selected.has(i)));
    setSelected(new Set());
  };

  if (loading) {
    return <p className="text-gray-500 dark:text-gray-400">Loading...</p>;
  }

  return (
    <div className="space-y-4">
      <div className="p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 flex flex-wrap gap-4 items-end">
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Username</label>
          <input
            type="text"
            value={newUsername}
            onChange={(e) => setNewUsername(e.target.value)}
            placeholder="SSH user"
            className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-32"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Password</label>
          <div className="relative w-40">
            <input
              type={showPassword ? "text" : "password"}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="SSH password"
              className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 pr-9 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-40"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute inset-y-0 right-0 px-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
              title={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? <HiEyeSlash className="w-4 h-4" /> : <HiEye className="w-4 h-4" />}
            </button>
          </div>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Host / IP</label>
          <input
            type="text"
            value={newIp}
            onChange={(e) => setNewIp(e.target.value)}
            placeholder="192.168.1.1"
            className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-36"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Label</label>
          <input
            type="text"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder="DN #1"
            className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-28"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Role</label>
          <input
            type="text"
            value={newRole}
            onChange={(e) => setNewRole(e.target.value)}
            placeholder="Elasticsearch"
            className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-36"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Services</label>
          <input
            type="text"
            value={newServices}
            onChange={(e) => setNewServices(e.target.value)}
            placeholder="elasticsearch, kibana"
            className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-48"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">System</label>
          <select
            value={newSystem}
            onChange={(e) => setNewSystem(e.target.value)}
            className="border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 w-40"
          >
            {systems.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>
        <button
          type="button"
          onClick={addOrUpdate}
          disabled={saving}
          className="flex items-center gap-2 px-3 py-2 rounded-lg bg-theme text-white text-sm font-medium hover:bg-theme-dark disabled:opacity-50"
        >
          <HiPlus className="w-4 h-4" />
          {editingIndex !== null ? "Update" : "Add"}
        </button>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search grid..."
          className="ml-auto w-44 border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
        />
        <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
          Group by:
          <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)} className="border border-gray-300 dark:border-gray-600 rounded px-2 py-1 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100">
            <option value="">None</option>
            {SERVICES_COLS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
      </div>
      {selected.size > 0 && (
        <button
          type="button"
          onClick={deleteSelected}
          disabled={saving}
          className="text-sm px-3 py-1.5 rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-50"
        >
          Delete selected ({selected.size})
        </button>
      )}
      <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-auto max-h-[70vh]">
        <table className="w-full text-sm text-left text-gray-900 dark:text-gray-100">
          <thead className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 sticky top-0 z-10">
            <tr>
              <th className="py-3 px-4 w-10">
                <input
                  type="checkbox"
                  checked={entries.length > 0 && selected.size === entries.length}
                  onChange={(e) => setSelected(e.target.checked ? new Set(entries.map((_, i) => i)) : new Set())}
                  className="rounded border-gray-300 dark:border-gray-600"
                />
              </th>
              <th className="py-3 px-4">#</th>
              {SERVICES_COLS.map((col) => (
                <th key={col.id} className="py-3 px-4 cursor-pointer select-none hover:bg-gray-200 dark:hover:bg-gray-600" onClick={() => handleSort(col.id)}>
                  {col.label}
                  {sortBy === col.id && (sortDir === "asc" ? <ChevronUpIcon className="w-4 h-4 inline" /> : <ChevronDownIcon className="w-4 h-4 inline" />)}
                </th>
              ))}
              <th className="py-3 px-4 w-28">Actions</th>
            </tr>
          </thead>
          <tbody>
            {entries.length === 0 ? (
              <tr className="border-t border-gray-200 dark:border-gray-600">
                <td colSpan={9} className="py-4 px-4 text-center text-gray-500 dark:text-gray-400">
                  No entries. Add servers to show them on the Important Services page.
                </td>
              </tr>
            ) : (
              groupedList.flatMap(({ groupValue, rows }, gi) => [
                groupBy ? (
                  <tr key={`g-${gi}-${groupValue}`} className="border-t border-gray-200 dark:border-gray-600 bg-gray-200 dark:bg-gray-600 font-medium cursor-pointer" onClick={() => toggleGroup(groupValue)}>
                    <td colSpan={9} className="py-2 px-4">{collapsedGroups.has(groupValue) ? "▶ " : "▼ "}{groupValue} ({rows.length})</td>
                  </tr>
                ) : null,
                ...(groupBy && collapsedGroups.has(groupValue) ? [] : rows.map((e, ri) => {
                  const origIdx = e._originalIndex;
                  const rowNum = ri + 1;
                  const displayLabel = (e.label && String(e.label).trim()) ? e.label : `${e.role || "Item"} #${rowNum}`;
                  return (
                    <tr key={`${e.ip}-${origIdx}`} className="border-t border-gray-200 dark:border-gray-600">
                      <td className="py-3 px-4">
                        <input type="checkbox" checked={selected.has(origIdx)} onChange={() => toggleSelect(origIdx)} className="rounded border-gray-300 dark:border-gray-600" />
                      </td>
                      <td className="py-3 px-4 text-gray-600 dark:text-gray-400">{rowNum}</td>
                      <td className="py-3 px-4">{highlightMatch(getSystemName(e.system), search)}</td>
                      <td className="py-3 px-4 font-mono">{highlightMatch(e.ip, search)}</td>
                      <td className="py-3 px-4">{highlightMatch(e.username || "—", search)}</td>
                      <td className="py-3 px-4">{highlightMatch(displayLabel, search)}</td>
                      <td className="py-3 px-4">{highlightMatch(e.role || "—", search)}</td>
                      <td className="py-3 px-4">{highlightMatch(Array.isArray(e.services) ? e.services.join(", ") : "—", search)}</td>
                      <td className="py-3 px-4 flex gap-1">
                        <button
                          type="button"
                          onClick={() => duplicate(origIdx)}
                          className="p-1.5 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-600"
                          title="Duplicate"
                        >
                          <HiOutlineDocumentDuplicate className="w-4 h-4" />
                        </button>
                        <button type="button" onClick={() => startEdit(origIdx)} className="p-1.5 rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-600" title="Edit"><HiPencilSquare className="w-4 h-4" /></button>
                        <button type="button" onClick={() => remove(origIdx)} className="p-1.5 rounded text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20" title="Remove"><HiTrash className="w-4 h-4" /></button>
                      </td>
                    </tr>
                  );
                })),
              ].filter(Boolean))
            )}
          </tbody>
        </table>
      </div>
      {message && (
        <p className={`text-sm ${message.startsWith("Saved") ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
          {message}
        </p>
      )}
    </div>
  );
}

function ServerPollingConfig() {
  const apiBaseUrl = useApiBaseUrl();
  const [refreshIntervalSeconds, setRefreshIntervalSeconds] = useState(60);
  const [concurrency, setConcurrency] = useState(80);
  const [initialConnectDelayMs, setInitialConnectDelayMs] = useState(50);
  const [gridCompact, setGridCompact] = useState(false);
  const [gridRowPaddingYPx, setGridRowPaddingYPx] = useState(6);
  const [gridCellFontSizePx, setGridCellFontSizePx] = useState(12);
  const [probeLogPath, setProbeLogPath] = useState('/var/log/probe/"date +%a"_*.log');
  const [probeLbLogPath, setProbeLbLogPath] = useState("/var/log/lb/stats_*.log");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    setLoading(true);
    Promise.all([
      fetch(`${apiBaseUrl}/config/polling`).then((res) => res.json()),
      fetch(`${apiBaseUrl}/config/grid-style`).then((res) => res.json()),
    ])
      .then(([pollingData, gridData]) => {
        if (pollingData?.refresh_interval_seconds != null) setRefreshIntervalSeconds(Number(pollingData.refresh_interval_seconds));
        if (pollingData?.concurrency != null) setConcurrency(Number(pollingData.concurrency));
        if (pollingData?.initial_connect_delay_ms != null) setInitialConnectDelayMs(Number(pollingData.initial_connect_delay_ms));

        if (gridData?.compact != null) setGridCompact(Boolean(gridData.compact));
        if (gridData?.rowPaddingYPx != null) setGridRowPaddingYPx(Number(gridData.rowPaddingYPx));
        if (gridData?.cellFontSizePx != null) setGridCellFontSizePx(Number(gridData.cellFontSizePx));
        if (gridData?.probeLogPath != null) setProbeLogPath(String(gridData.probeLogPath));
        if (gridData?.probeLbLogPath != null) setProbeLbLogPath(String(gridData.probeLbLogPath));
      })
      .catch(() => setMessage("Failed to load server polling or grid style config"))
      .finally(() => setLoading(false));
  }, []);

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setMessage("");
    try {
      const res = await fetch(`${apiBaseUrl}/config/polling`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          refresh_interval_seconds: Math.max(10, Math.min(3600, Number(refreshIntervalSeconds) || 60)),
          concurrency: Math.max(5, Math.min(500, Number(concurrency) || 80)),
          initial_connect_delay_ms: Math.max(0, Math.min(5000, Number(initialConnectDelayMs) ?? 50)),
        }),
      });
      if (!res.ok) throw new Error("Save failed");
      const data = await res.json();
      if (data.refresh_interval_seconds != null) setRefreshIntervalSeconds(Number(data.refresh_interval_seconds));
      if (data.concurrency != null) setConcurrency(Number(data.concurrency));
      if (data.initial_connect_delay_ms != null) setInitialConnectDelayMs(Number(data.initial_connect_delay_ms));

      const gridRes = await fetch(`${apiBaseUrl}/config/grid-style`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          compact: gridCompact,
          rowPaddingYPx: Math.max(1, Math.min(20, Number(gridRowPaddingYPx) || 6)),
          cellFontSizePx: Math.max(8, Math.min(20, Number(gridCellFontSizePx) || 12)),
          probeLogPath: String(probeLogPath || '/var/log/probe/"date +%a"_*.log'),
          probeLbLogPath: String(probeLbLogPath || "/var/log/lb/stats_*.log"),
        }),
      });
      if (!gridRes.ok) throw new Error("Failed to save grid style");
      const gridData = await gridRes.json();
      if (gridData?.compact != null) setGridCompact(Boolean(gridData.compact));
      if (gridData?.rowPaddingYPx != null) setGridRowPaddingYPx(Number(gridData.rowPaddingYPx));
      if (gridData?.cellFontSizePx != null) setGridCellFontSizePx(Number(gridData.cellFontSizePx));
      if (gridData?.probeLogPath != null) setProbeLogPath(String(gridData.probeLogPath));
      if (gridData?.probeLbLogPath != null) setProbeLbLogPath(String(gridData.probeLbLogPath));

      setMessage("Saved. Refresh interval applies immediately; concurrency and stagger apply after backend restart.");
    } catch (err) {
      setMessage(err.message || "Save failed");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <p className="text-gray-500 dark:text-gray-400">Loading...</p>;
  }

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
        Server polling (Probe / Message Transport / LB)
      </h3>
      <p className="text-sm text-gray-500 dark:text-gray-400">
        SSH connections to Probe, Message Transport, and LB servers run in parallel. Configure how often to re-check all servers and how many connections to run at once. Stored in config.yml.
      </p>
      <form onSubmit={handleSave} className="max-w-md space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Refresh interval (seconds)
          </label>
          <input
            type="number"
            min={10}
            max={3600}
            value={refreshIntervalSeconds}
            onChange={(e) => setRefreshIntervalSeconds(e.target.value)}
            className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
          />
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">How often to hit all servers (10–3600). Applied immediately.</p>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Concurrency
          </label>
          <input
            type="number"
            min={5}
            max={500}
            value={concurrency}
            onChange={(e) => setConcurrency(e.target.value)}
            className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
          />
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Max parallel SSH connections (5–500). Requires backend restart.</p>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Initial connect delay (ms)
          </label>
          <input
            type="number"
            min={0}
            max={5000}
            value={initialConnectDelayMs}
            onChange={(e) => setInitialConnectDelayMs(e.target.value)}
            className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
          />
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Stagger when starting (0–5000 ms between each queued connect). Requires backend restart.</p>
        </div>

        <div className="space-y-3 pt-1">
          <div>
            <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">PROBE_LOG_PATH</label>
            <input
              type="text"
              value={probeLogPath}
              onChange={(e) => setProbeLogPath(e.target.value)}
              className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
            />
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
              You can use <code>date +%a</code> token in this path pattern.
            </p>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">PROBE_LB_LOG_PATH</label>
            <input
              type="text"
              value={probeLbLogPath}
              onChange={(e) => setProbeLbLogPath(e.target.value)}
              className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
            />
          </div>
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 whitespace-nowrap">
            <input
              type="checkbox"
              checked={gridCompact}
              onChange={(e) => setGridCompact(e.target.checked)}
              className="rounded border-gray-300 dark:border-gray-600"
            />
            Compact grids (smaller row height + font size)
          </label>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Row padding Y (px)</label>
              <input
                type="number"
                min={1}
                max={20}
                value={gridRowPaddingYPx}
                onChange={(e) => setGridRowPaddingYPx(e.target.value)}
                disabled={!gridCompact}
                className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Cell font size (px)</label>
              <input
                type="number"
                min={8}
                max={20}
                value={gridCellFontSizePx}
                onChange={(e) => setGridCellFontSizePx(e.target.value)}
                disabled={!gridCompact}
                className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 disabled:opacity-50"
              />
            </div>
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Saved to backend JSON for persistence across restarts.
          </p>
        </div>
        {message && (
          <p className={`text-sm ${message.startsWith("Saved") ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
            {message}
          </p>
        )}
        <button
          type="submit"
          disabled={saving}
          className="px-4 py-2 rounded-lg bg-theme text-white font-medium hover:bg-theme-dark disabled:opacity-50"
        >
          {saving ? "Saving..." : "Save"}
        </button>
      </form>
    </div>
  );
}

function AuditTrailConfig() {
  const apiBaseUrl = useApiBaseUrl();
  const [retentionDays, setRetentionDays] = useState(30);
  const [logDir, setLogDir] = useState("./audit-logs");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    fetch(`${apiBaseUrl}/config/audit`)
      .then((res) => res.json())
      .then((data) => {
        if (data.retention_days != null) setRetentionDays(Number(data.retention_days));
        if (data.log_dir) setLogDir(data.log_dir);
      })
      .catch(() => setMessage("Failed to load audit config"))
      .finally(() => setLoading(false));
  }, []);

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setMessage("");
    try {
      const res = await fetch(`${apiBaseUrl}/config/audit`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          retention_days: Math.max(1, Math.min(365, Number(retentionDays) || 30)),
          log_dir: logDir || "./audit-logs",
        }),
      });
      if (!res.ok) throw new Error("Save failed");
      setMessage("Saved. Restart the backend for retention changes to take full effect.");
    } catch (err) {
      setMessage(err.message || "Save failed");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <p className="text-gray-500 dark:text-gray-400">Loading...</p>;
  }

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
        Audit Trail retention
      </h3>
      <p className="text-sm text-gray-500 dark:text-gray-400">
        Logs are stored as day-wise CSV files in a local folder. Configure retention (days) and log directory. Retention is read from config.yml and applied on backend startup and periodically.
      </p>
      <form onSubmit={handleSave} className="max-w-md space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Retention (days)
          </label>
          <input
            type="number"
            min={1}
            max={365}
            value={retentionDays}
            onChange={(e) => setRetentionDays(e.target.value)}
            className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Log directory
          </label>
          <input
            type="text"
            value={logDir}
            onChange={(e) => setLogDir(e.target.value)}
            placeholder="./audit-logs"
            className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
          />
        </div>
        {message && (
          <p className={`text-sm ${message.startsWith("Saved") ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
            {message}
          </p>
        )}
        <button
          type="submit"
          disabled={saving}
          className="px-4 py-2 rounded-lg bg-theme text-white font-medium hover:bg-theme-dark disabled:opacity-50"
        >
          {saving ? "Saving..." : "Save"}
        </button>
      </form>
    </div>
  );
}

/**
 * Top-level "Retention" tab. Hosts a sub-tab strip that dispatches to
 * the individual retention-policy editors. Designed so additional
 * retention domains (events, metrics, ...) can slot in by adding to
 * RETENTION_SUBTABS and extending the dispatcher below.
 */
function RetentionConfig() {
  const [activeSub, setActiveSub] = useState("audit");
  return (
    <div>
      <div className="flex gap-1 p-1 bg-gray-200 dark:bg-gray-700 rounded-lg w-fit mb-6">
        {RETENTION_SUBTABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveSub(t.id)}
            className={`flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
              activeSub === t.id
                ? "bg-white dark:bg-gray-600 text-theme dark:text-theme shadow-sm"
                : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600"
            }`}
          >
            <t.icon className="w-4 h-4" />
            {t.label}
          </button>
        ))}
      </div>
      {activeSub === "audit" && <AuditTrailConfig />}
      {activeSub === "alarms" && <AlarmsRetentionConfig />}
    </div>
  );
}

/**
 * Alarms retention editor – per-user preferences surfaced under the
 * Retention tab so all retention policies live in one place. Uses the
 * same `/alarms/preferences` endpoints the old Alarms-page modal did,
 * which in turn feed the deployment-wide effective retention window
 * (max across all users) used by the hourly cleanup sweep.
 */
function AlarmsRetentionConfig() {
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

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [draft, setDraft] = useState({
    retentionDays: 30,
    defaultViewDays: 7,
    minSeverity: "warning",
  });
  const [effectiveInfo, setEffectiveInfo] = useState(null);

  useEffect(() => {
    if (!currentUser) {
      setLoading(false);
      setMessage("Sign in to manage alarm retention.");
      return;
    }
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await fetch(
          `${apiBaseUrl}/alarms/preferences?user=${encodeURIComponent(currentUser)}`,
          { headers: authHeaders }
        );
        if (!res.ok) throw new Error("Failed to load alarm preferences");
        const prefs = await res.json();
        if (cancelled) return;
        setDraft({
          retentionDays: prefs.retentionDays,
          defaultViewDays: prefs.defaultViewDays,
          minSeverity: prefs.minSeverity,
        });
        // Best-effort fetch of deployment-wide effective retention so
        // admins can see what's actually applied; failure is silent.
        try {
          const cfgRes = await fetch(`${apiBaseUrl}/alarms/config`, {
            headers: authHeaders,
          });
          if (cfgRes.ok) {
            const cfg = await cfgRes.json();
            if (!cancelled) setEffectiveInfo(cfg);
          }
        } catch {
          /* ignore */
        }
      } catch (err) {
        if (!cancelled) setMessage(err.message || "Load failed");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl, currentUser, authHeaders]);

  const handleSave = async (e) => {
    e.preventDefault();
    if (!currentUser) return;
    setSaving(true);
    setMessage("");
    try {
      const body = {
        username: currentUser,
        retentionDays: Number(draft.retentionDays),
        defaultViewDays: Number(draft.defaultViewDays),
        minSeverity: draft.minSeverity,
      };
      const res = await fetch(`${apiBaseUrl}/alarms/preferences`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Save failed");
      }
      const saved = await res.json();
      setDraft({
        retentionDays: saved.retentionDays,
        defaultViewDays: saved.defaultViewDays,
        minSeverity: saved.minSeverity,
      });
      setMessage("Saved.");
      // Refresh effective retention readout silently.
      try {
        const cfgRes = await fetch(`${apiBaseUrl}/alarms/config`, {
          headers: authHeaders,
        });
        if (cfgRes.ok) setEffectiveInfo(await cfgRes.json());
      } catch {
        /* ignore */
      }
    } catch (err) {
      setMessage(`Error: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <p className="text-gray-500 dark:text-gray-400">Loading...</p>;
  }

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
        Alarm retention
      </h3>
      <p className="text-sm text-gray-500 dark:text-gray-400">
        Configured per user. The deployment-wide retention applied to the
        alarm store is the maximum of every user's setting, so your window
        is always honored.
      </p>
      {effectiveInfo && (
        <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/60 p-3 text-xs text-gray-600 dark:text-gray-300 max-w-md">
          <div>
            Deployment defaults: retention{" "}
            <span className="font-semibold">
              {effectiveInfo.defaults?.retentionDays}d
            </span>
            , view window{" "}
            <span className="font-semibold">
              {effectiveInfo.defaults?.defaultViewDays}d
            </span>
            , severity{" "}
            <span className="font-semibold">
              ≥ {effectiveInfo.defaults?.minSeverity}
            </span>
            .
          </div>
          <div>
            Effective store retention:{" "}
            <span className="font-semibold">
              {effectiveInfo.effectiveRetentionDays}d
            </span>{" "}
            (max across {effectiveInfo.preferences?.length || 0} user
            {effectiveInfo.preferences?.length === 1 ? "" : "s"}).
          </div>
        </div>
      )}
      <form onSubmit={handleSave} className="max-w-md space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Retention (days)
          </label>
          <input
            type="number"
            min={1}
            max={1825}
            value={draft.retentionDays}
            onChange={(e) =>
              setDraft((p) => ({ ...p, retentionDays: e.target.value }))
            }
            required
            className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
          />
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            Alarms older than this many days are purged during the hourly
            cleanup sweep.
          </p>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Default view window (days)
          </label>
          <input
            type="number"
            min={1}
            max={1825}
            value={draft.defaultViewDays}
            onChange={(e) =>
              setDraft((p) => ({ ...p, defaultViewDays: e.target.value }))
            }
            required
            className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
          />
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            Time range auto-loaded when you open the Alarms tab.
          </p>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Minimum severity
          </label>
          <select
            value={draft.minSeverity}
            onChange={(e) =>
              setDraft((p) => ({ ...p, minSeverity: e.target.value }))
            }
            className="w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
          >
            <option value="warning">Warning (includes Critical)</option>
            <option value="critical">Critical only</option>
          </select>
        </div>
        {message && (
          <p
            className={`text-sm ${
              message.startsWith("Error")
                ? "text-red-600 dark:text-red-400"
                : "text-green-600 dark:text-green-400"
            }`}
          >
            {message}
          </p>
        )}
        <button
          type="submit"
          disabled={saving || !currentUser}
          className="px-4 py-2 rounded-lg bg-theme text-white font-medium hover:bg-theme-dark disabled:opacity-50"
        >
          {saving ? "Saving..." : "Save"}
        </button>
      </form>
    </div>
  );
}

function SystemConfig() {
  const apiBaseUrl = useApiBaseUrl();
  const [systems, setSystems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState(null);
  const [editName, setEditName] = useState("");
  const [newName, setNewName] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    fetchSystems();
  }, [apiBaseUrl]);

  const fetchSystems = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${apiBaseUrl}/config/systems`);
      if (!res.ok) throw new Error("Failed to fetch systems");
      const data = await res.json();
      setSystems(data.systems || []);
    } catch (err) {
      setMessage(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleCreate = async () => {
    if (!newName.trim()) return;
    try {
      const res = await fetch(`${apiBaseUrl}/config/systems`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName.trim() }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Failed to create system");
      }
      const data = await res.json();
      setSystems(data.systems || []);
      setNewName("");
      setMessage("System created successfully");
    } catch (err) {
      setMessage(err.message);
    }
  };

  const startEdit = (sys) => {
    setEditingId(sys.id);
    setEditName(sys.name);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditName("");
  };

  const handleUpdate = async (id) => {
    if (!editName.trim()) return;
    try {
      const res = await fetch(`${apiBaseUrl}/config/systems/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: editName.trim() }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Failed to update system");
      }
      const data = await res.json();
      setSystems(data.systems || []);
      setEditingId(null);
      setEditName("");
      setMessage("System updated successfully");
    } catch (err) {
      setMessage(err.message);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm("Are you sure you want to delete this system?")) return;
    try {
      const res = await fetch(`${apiBaseUrl}/config/systems/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Failed to delete system");
      }
      const data = await res.json();
      setSystems(data.systems || []);
      setMessage("System deleted successfully");
    } catch (err) {
      setMessage(err.message);
    }
  };

  if (loading) {
    return <div className="text-center py-8 text-gray-500 dark:text-gray-400">Loading...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm p-6">
        <h2 className="text-lg font-semibold text-gray-800 dark:text-gray-100 mb-4">System Management</h2>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
          Manage systems to group Probes, Message Transport, and Important Services entries.
        </p>

        {message && (
          <div className={`mb-4 p-3 rounded-lg text-sm ${message.includes("success") ? "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300" : "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300"}`}>
            {message}
          </div>
        )}

        <div className="flex gap-2 mb-6">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New system name"
            className="flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-sm focus:ring-2 focus:ring-theme focus:border-transparent"
            onKeyDown={(e) => e.key === "Enter" && handleCreate()}
          />
          <button
            type="button"
            onClick={handleCreate}
            disabled={!newName.trim()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-theme text-white text-sm font-medium hover:bg-theme-dark disabled:opacity-50"
          >
            <HiPlus className="w-4 h-4" />
            Add System
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 dark:border-gray-700">
                <th className="text-left py-3 px-4 font-medium text-gray-600 dark:text-gray-300">System Name</th>
                <th className="text-left py-3 px-4 font-medium text-gray-600 dark:text-gray-300 w-32">Actions</th>
              </tr>
            </thead>
            <tbody>
              {systems.map((sys) => (
                <tr key={sys.id} className="border-b border-gray-100 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/50">
                  <td className="py-3 px-4">
                    {editingId === sys.id ? (
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="w-full px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-sm focus:ring-2 focus:ring-theme focus:border-transparent"
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleUpdate(sys.id);
                          if (e.key === "Escape") cancelEdit();
                        }}
                      />
                    ) : (
                      <span className="text-gray-800 dark:text-gray-200">{sys.name}</span>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex gap-2">
                      {editingId === sys.id ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleUpdate(sys.id)}
                            className="text-green-600 hover:text-green-700 dark:text-green-400 dark:hover:text-green-300 text-sm font-medium"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={cancelEdit}
                            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 text-sm"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => startEdit(sys)}
                            className="p-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-600 text-gray-500 dark:text-gray-400"
                            title="Edit"
                          >
                            <HiPencilSquare className="w-4 h-4" />
                          </button>
                          {sys.id !== "default" && (
                            <button
                              type="button"
                              onClick={() => handleDelete(sys.id)}
                              className="p-1.5 rounded hover:bg-red-100 dark:hover:bg-red-900/50 text-red-500 dark:text-red-400"
                              title="Delete"
                            >
                              <HiTrash className="w-4 h-4" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {systems.length === 0 && (
                <tr>
                  <td colSpan="2" className="py-8 text-center text-gray-500 dark:text-gray-400">
                    No systems defined. Add a system to get started.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function CertificateConfig() {
  const apiBaseUrl = useApiBaseUrl();
  const [downloading, setDownloading] = useState(false);
  const [message, setMessage] = useState("");

  const handleDownloadCertificate = async () => {
    setDownloading(true);
    setMessage("");
    try {
      const res = await fetch(`${apiBaseUrl}/config/certificate`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Download failed");
      }
      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition");
      const match = disposition && disposition.match(/filename="?([^"]+)"?/);
      const filename = match ? match[1] : "VEHERE.crt";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setMessage("Certificate downloaded.");
    } catch (err) {
      setMessage(err.message || "Download failed");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={handleDownloadCertificate}
        disabled={downloading}
        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-theme text-white text-sm font-medium hover:bg-theme-dark disabled:opacity-50"
      >
        <HiArrowDownTray className="w-5 h-5" />
        {downloading ? "Downloading..." : "Download certificate"}
      </button>
      {message && (
        <p className={`text-sm ${message.startsWith("Certificate") ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
          {message}
        </p>
      )}
    </div>
  );
}

export default function ConfigurationPage() {
  const [activeTab, setActiveTab] = useState("system");

  return (
    <div className="p-6 bg-gray-100 dark:bg-gray-900 min-h-full">
      <ConfigTab activeTab={activeTab} onTabChange={setActiveTab} />
      {activeTab === "system" && <SystemConfig />}
      {activeTab === "devices" && <DevicesConfig />}
      {activeTab === "switches" && <SwitchesConfig />}
      {activeTab === "probe" && <ProbeConfig />}
      {activeTab === "logstash" && <LogstashConfig />}
      {activeTab === "important-services" && <ImportantServicesConfig />}
      {activeTab === "polling" && <ServerPollingConfig />}
      {activeTab === "retention" && <RetentionConfig />}
      {activeTab === "certificate" && <CertificateConfig />}
    </div>
  );
}
