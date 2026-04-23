import { useEffect, useMemo, useState } from "react";
import { HiPlus, HiPencilSquare, HiTrash, HiMagnifyingGlass, HiShieldCheck, HiLockClosed } from "react-icons/hi2";
import { useApiBaseUrl } from "../../contexts/ApiConfigContext";
import { usePermissions } from "../../contexts/PermissionsContext";
import {
  FEATURES,
  FEATURES_BY_CATEGORY,
  emptyPermissions,
  normalizePermissions,
} from "../../constants/rbacFeatures";

function authHeaders() {
  try {
    const u = JSON.parse(localStorage.getItem("currentUser") || "{}");
    return u.username ? { "X-Audit-User": u.username } : {};
  } catch {
    return {};
  }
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

function summarisePermissions(perms) {
  let view = 0;
  let manage = 0;
  for (const f of FEATURES) {
    const p = perms?.[f.id] || {};
    if (p.view || p.manage) view++;
    if (p.manage) manage++;
  }
  return { view, manage, total: FEATURES.length };
}

export default function RolesTab() {
  const apiBaseUrl = useApiBaseUrl();
  const { can } = usePermissions();
  const canManage = can("user_management", "manage");

  const [roles, setRoles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorRole, setEditorRole] = useState(null); // null = creating, else existing

  const fetchRoles = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${apiBaseUrl}/roles`, { headers: authHeaders() });
      if (!res.ok) throw new Error("Failed to load roles");
      const data = await res.json();
      setRoles(Array.isArray(data?.roles) ? data.roles : []);
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRoles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return roles;
    return roles.filter(
      (r) =>
        r.name?.toLowerCase().includes(q) ||
        r.description?.toLowerCase().includes(q) ||
        r.createdBy?.toLowerCase().includes(q)
    );
  }, [roles, search]);

  const handleDelete = async (name) => {
    if (!window.confirm(`Delete role "${name}"? Users assigned to it will keep the name as a string but lose effective permissions.`)) return;
    try {
      const res = await fetch(`${apiBaseUrl}/roles/${encodeURIComponent(name)}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Delete failed");
      }
      fetchRoles();
    } catch (err) {
      setError(err.message);
    }
  };

  const openCreate = () => {
    setEditorRole(null);
    setEditorOpen(true);
  };
  const openEdit = (role) => {
    setEditorRole(role);
    setEditorOpen(true);
  };

  return (
    <div>
      <p className="px-4 py-3 text-sm text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-t">
        Roles define the feature-wise access a user receives. Create tender-specific roles
        here, pick read / manage permissions for each feature, and then assign the role
        on the Users tab.
      </p>

      <div className="flex flex-wrap items-center gap-3 px-4 py-3 bg-white dark:bg-gray-800 border-x border-gray-200 dark:border-gray-700">
        <div className="relative flex-1 max-w-xs">
          <input
            type="text"
            placeholder="Search roles..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full border border-gray-300 dark:border-gray-600 rounded pl-3 pr-9 py-1.5 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
          />
          <span className="absolute inset-y-0 right-0 px-2 flex items-center text-gray-400">
            <HiMagnifyingGlass className="w-4 h-4" />
          </span>
        </div>
        <div className="ml-auto">
          <button
            type="button"
            disabled={!canManage}
            onClick={openCreate}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded bg-theme text-white text-sm font-medium hover:bg-theme-dark disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <HiPlus className="w-4 h-4" /> Create Role
          </button>
        </div>
      </div>

      {error && (
        <p className="px-4 py-2 text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 border-x border-gray-200 dark:border-gray-700">
          {error}
        </p>
      )}

      <div className="px-4 py-2 text-xs text-gray-500 dark:text-gray-400 bg-white dark:bg-gray-800 border-x border-gray-200 dark:border-gray-700">
        Total records: <span className="font-semibold text-gray-700 dark:text-gray-200">{filtered.length}</span>
      </div>

      <div className="overflow-x-auto border border-gray-200 dark:border-gray-700 rounded-b">
        <table className="w-full text-sm text-left text-gray-900 dark:text-gray-100 bg-white dark:bg-gray-800">
          <thead className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200">
            <tr>
              <th className="py-2.5 px-3 w-10">#</th>
              <th className="py-2.5 px-3">Role</th>
              <th className="py-2.5 px-3">Description</th>
              <th className="py-2.5 px-3">Permissions</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Created On</th>
              <th className="py-2.5 px-3">Created By</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Last Modified On</th>
              <th className="py-2.5 px-3">Last Modified By</th>
              <th className="py-2.5 px-3 w-20 text-center">Edit</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={9} className="py-6 px-3 text-center text-gray-500 dark:text-gray-400">Loading...</td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-6 px-3 text-center text-gray-500 dark:text-gray-400">
                  No roles found.
                </td>
              </tr>
            ) : (
              filtered.map((r, i) => {
                const { view, manage, total } = summarisePermissions(r.permissions);
                return (
                  <tr key={r.name} className="border-t border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/50">
                    <td className="py-2 px-3 text-gray-500 dark:text-gray-400">{i + 1}</td>
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{r.name}</span>
                        {r.isSystem && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300">
                            <HiShieldCheck className="w-3 h-3" /> system
                          </span>
                        )}
                        {r.isLocked && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                            <HiLockClosed className="w-3 h-3" /> locked
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-gray-600 dark:text-gray-300 max-w-md truncate" title={r.description}>
                      {r.description || "—"}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap text-xs text-gray-600 dark:text-gray-300">
                      <span className="font-mono">view {view}/{total}</span>
                      <span className="mx-2 text-gray-400">·</span>
                      <span className="font-mono">manage {manage}/{total}</span>
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap font-mono text-xs text-gray-600 dark:text-gray-300">
                      {formatTs(r.createdAt)}
                    </td>
                    <td className="py-2 px-3">{r.createdBy || "-"}</td>
                    <td className="py-2 px-3 whitespace-nowrap font-mono text-xs text-gray-600 dark:text-gray-300">
                      {formatTs(r.updatedAt)}
                    </td>
                    <td className="py-2 px-3">{r.updatedBy || "-"}</td>
                    <td className="py-2 px-3 text-center">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEdit(r)}
                          disabled={!canManage || r.isLocked}
                          className="p-1.5 rounded text-gray-500 hover:text-theme hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed"
                          title={
                            r.isLocked
                              ? "Locked role — permissions cannot be modified"
                              : canManage
                              ? "Edit role"
                              : "Requires manage permission"
                          }
                        >
                          <HiPencilSquare className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(r.name)}
                          disabled={!canManage || r.isSystem || r.isLocked}
                          className="p-1.5 rounded text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-40 disabled:cursor-not-allowed"
                          title={
                            r.isLocked
                              ? "Locked role — cannot be deleted"
                              : r.isSystem
                              ? "System roles cannot be deleted"
                              : "Delete role"
                          }
                        >
                          <HiTrash className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {editorOpen && (
        <RoleEditor
          existing={editorRole}
          apiBaseUrl={apiBaseUrl}
          onClose={() => setEditorOpen(false)}
          onSaved={() => {
            setEditorOpen(false);
            fetchRoles();
          }}
        />
      )}
    </div>
  );
}

function RoleEditor({ existing, apiBaseUrl, onClose, onSaved }) {
  const isEdit = Boolean(existing);
  const [name, setName] = useState(existing?.name || "");
  const [description, setDescription] = useState(existing?.description || "");
  const [permissions, setPermissions] = useState(() =>
    normalizePermissions(existing?.permissions || emptyPermissions())
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const toggle = (featureId, field) => {
    setPermissions((p) => {
      const next = { ...p, [featureId]: { ...p[featureId] } };
      next[featureId][field] = !next[featureId][field];
      if (field === "manage" && next[featureId].manage) next[featureId].view = true;
      if (field === "view" && !next[featureId].view) next[featureId].manage = false;
      return next;
    });
  };

  const setAllInCategory = (category, field, value) => {
    setPermissions((p) => {
      const next = { ...p };
      for (const f of FEATURES_BY_CATEGORY[category] || []) {
        next[f.id] = { ...next[f.id] };
        next[f.id][field] = value;
        if (field === "manage" && value) next[f.id].view = true;
        if (field === "view" && !value) next[f.id].manage = false;
      }
      return next;
    });
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      const body = { description, permissions };
      let res;
      if (isEdit) {
        res = await fetch(`${apiBaseUrl}/roles/${encodeURIComponent(existing.name)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...authHeaders() },
          body: JSON.stringify(body),
        });
      } else {
        res = await fetch(`${apiBaseUrl}/roles`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeaders() },
          body: JSON.stringify({ name, ...body }),
        });
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Save failed");
      }
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm" onClick={onClose} />
      <div
        className="relative w-full max-w-3xl h-[640px] max-h-[90vh] flex flex-col rounded-xl border border-white/10 shadow-2xl
                   bg-slate-900/70 backdrop-blur-xl text-slate-100
                   before:absolute before:inset-0 before:rounded-xl before:pointer-events-none
                   before:bg-gradient-to-b before:from-white/10 before:to-transparent"
      >
        <div className="relative px-6 py-4 border-b border-white/10 flex items-center justify-between shrink-0">
          <div>
            <h3 className="text-lg font-semibold text-white">
              {isEdit ? `Edit Role: ${existing.name}` : "Create Role"}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Manage permission implies View. Unchecking View clears Manage automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-slate-300 hover:text-white hover:bg-white/10"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSave} className="relative flex flex-col flex-1 min-h-0">
          <div className="flex-1 min-h-0 overflow-y-auto scrollbar-glass p-6 space-y-5">
            <div className="flex items-end justify-between border-b border-white/10 pb-2">
              <h4 className="text-base font-semibold text-white">Role Details</h4>
              <span className="text-xs text-rose-400">* Required Field</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <label className="block">
                <span className="text-sm font-medium text-slate-300">
                  Role name<span className="ml-0.5 text-rose-400">*</span>
                </span>
                <div className="mt-1.5 flex items-center rounded-lg border border-white/10 bg-white/5 backdrop-blur-sm focus-within:border-sky-400/60 focus-within:ring-1 focus-within:ring-sky-400/40">
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    disabled={isEdit}
                    required
                    placeholder="e.g. Alarm Reviewer"
                    className="w-full bg-transparent px-3 py-2.5 text-sm text-white placeholder-slate-500 outline-none disabled:opacity-60"
                  />
                </div>
              </label>
              <label className="block">
                <span className="text-sm font-medium text-slate-300">Description</span>
                <div className="mt-1.5 flex items-center rounded-lg border border-white/10 bg-white/5 backdrop-blur-sm focus-within:border-sky-400/60 focus-within:ring-1 focus-within:ring-sky-400/40">
                  <input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Short description"
                    className="w-full bg-transparent px-3 py-2.5 text-sm text-white placeholder-slate-500 outline-none"
                  />
                </div>
              </label>
            </div>

            <div className="rounded-lg border border-white/10 overflow-hidden">
              <div className="grid grid-cols-12 bg-white/5 text-slate-300 text-xs font-semibold uppercase tracking-wide">
                <div className="col-span-6 px-3 py-2">Feature</div>
                <div className="col-span-3 px-3 py-2 text-center">View</div>
                <div className="col-span-3 px-3 py-2 text-center">Manage</div>
              </div>

              {Object.entries(FEATURES_BY_CATEGORY).map(([category, featureList]) => {
                const allView = featureList.every((f) => permissions[f.id]?.view);
                const allManage = featureList.every((f) => permissions[f.id]?.manage);
                return (
                  <div key={category}>
                    <div className="grid grid-cols-12 bg-white/[0.03] border-t border-white/10 text-xs font-semibold text-slate-400 uppercase tracking-wide">
                      <div className="col-span-6 px-3 py-1.5">{category}</div>
                      <div className="col-span-3 px-3 py-1.5 text-center">
                        <label className="inline-flex items-center gap-1">
                          <input
                            type="checkbox"
                            checked={allView}
                            onChange={(e) => setAllInCategory(category, "view", e.target.checked)}
                            className="accent-sky-500"
                          />
                          <span className="normal-case font-normal">all</span>
                        </label>
                      </div>
                      <div className="col-span-3 px-3 py-1.5 text-center">
                        <label className="inline-flex items-center gap-1">
                          <input
                            type="checkbox"
                            checked={allManage}
                            onChange={(e) => setAllInCategory(category, "manage", e.target.checked)}
                            className="accent-sky-500"
                          />
                          <span className="normal-case font-normal">all</span>
                        </label>
                      </div>
                    </div>
                    {featureList.map((f) => {
                      const p = permissions[f.id] || { view: false, manage: false };
                      return (
                        <div
                          key={f.id}
                          className="grid grid-cols-12 border-t border-white/10 text-sm"
                        >
                          <div className="col-span-6 px-3 py-2 text-slate-100">
                            {f.label}
                            <span className="block text-[11px] text-slate-500 mt-0.5 font-mono">{f.id}</span>
                          </div>
                          <div className="col-span-3 px-3 py-2 text-center">
                            <input
                              type="checkbox"
                              checked={Boolean(p.view)}
                              onChange={() => toggle(f.id, "view")}
                              className="accent-sky-500"
                            />
                          </div>
                          <div className="col-span-3 px-3 py-2 text-center">
                            <input
                              type="checkbox"
                              checked={Boolean(p.manage)}
                              onChange={() => toggle(f.id, "manage")}
                              className="accent-sky-500"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>

            {error && <p className="text-sm text-rose-400">{error}</p>}
          </div>

          <div className="shrink-0 px-6 py-3 border-t border-white/10 flex justify-end gap-2 bg-slate-900/80 backdrop-blur">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 rounded-lg border border-white/20 bg-white/5 text-slate-100 text-sm font-medium hover:bg-white/10"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-lg bg-theme text-white text-sm font-semibold shadow-lg shadow-sky-900/40 hover:bg-theme-dark disabled:opacity-60"
            >
              {saving ? "Saving..." : isEdit ? "Save changes" : "Create role"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
