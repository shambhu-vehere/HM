import { useEffect, useMemo, useState } from "react";
import { HiPlus, HiPencilSquare, HiTrash, HiMagnifyingGlass } from "react-icons/hi2";
import { useApiBaseUrl } from "../../contexts/ApiConfigContext";
import { usePermissions } from "../../contexts/PermissionsContext";
import UserFormModal from "./UserFormModal";

const ADMIN_USERNAMES = new Set(["admin"]);

function authHeaders() {
  try {
    const u = JSON.parse(localStorage.getItem("currentUser") || "{}");
    return u.username ? { "X-Audit-User": u.username } : {};
  } catch {
    return {};
  }
}

/** Format an ISO timestamp as "dd-mm-yyyy, HH:MM:SS" to match the screenshot. */
function formatTs(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}, ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export default function UsersTab() {
  const apiBaseUrl = useApiBaseUrl();
  const { can } = usePermissions();
  const canManage = can("user_management", "manage");

  const [users, setUsers] = useState([]);
  const [roles, setRoles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(new Set());
  const [modal, setModal] = useState(null); // "create" | { type: "edit", user }

  const fetchAll = async () => {
    setLoading(true);
    try {
      const [uRes, rRes] = await Promise.all([
        fetch(`${apiBaseUrl}/users`, { headers: authHeaders() }),
        fetch(`${apiBaseUrl}/roles`, { headers: authHeaders() }),
      ]);
      if (!uRes.ok) throw new Error("Failed to load users");
      const uData = await uRes.json();
      const rData = rRes.ok ? await rRes.json() : { roles: [] };
      setUsers(Array.isArray(uData) ? uData : uData.users || []);
      setRoles(Array.isArray(rData?.roles) ? rData.roles : []);
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.username?.toLowerCase().includes(q) ||
        u.profileName?.toLowerCase().includes(q) ||
        u.role?.toLowerCase().includes(q) ||
        u.createdBy?.toLowerCase().includes(q) ||
        u.updatedBy?.toLowerCase().includes(q)
    );
  }, [users, search]);

  const allSelected = filtered.length > 0 && filtered.every((u) => selected.has(u.username));
  const toggleAll = () => {
    setSelected((s) => {
      if (allSelected) return new Set();
      const n = new Set(s);
      for (const u of filtered) n.add(u.username);
      return n;
    });
  };
  const toggleOne = (name) => {
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(name)) n.delete(name);
      else n.add(name);
      return n;
    });
  };

  const handleCreate = async ({ username, profileName, password, role }) => {
    const res = await fetch(`${apiBaseUrl}/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ username, profileName, password, role }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Create failed");
    }
    setModal(null);
    fetchAll();
  };

  const handleEdit = async ({ profileName, password, role }) => {
    if (modal?.type !== "edit") return;
    const target = modal.user.username;
    // Patch mutable profile fields first; if a non-empty password was typed
    // we issue a separate reset so the audit log captures each change type.
    const patchBody = {};
    if (role !== modal.user.role) patchBody.role = role;
    if (profileName !== (modal.user.profileName || "")) patchBody.profileName = profileName;

    if (Object.keys(patchBody).length > 0) {
      const res = await fetch(
        `${apiBaseUrl}/users/${encodeURIComponent(target)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...authHeaders() },
          body: JSON.stringify(patchBody),
        }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Update failed");
      }
    }
    if (password && password.trim()) {
      const res = await fetch(
        `${apiBaseUrl}/users/${encodeURIComponent(target)}/reset-password`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...authHeaders() },
          body: JSON.stringify({ newPassword: password.trim() }),
        }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Password reset failed");
      }
    }
    setModal(null);
    fetchAll();
  };

  const handleDelete = async (username) => {
    if (ADMIN_USERNAMES.has(username)) return;
    if (!window.confirm(`Delete user "${username}"?`)) return;
    try {
      const res = await fetch(`${apiBaseUrl}/users/${encodeURIComponent(username)}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Delete failed");
      }
      fetchAll();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div>
      {/* Section description */}
      <p className="px-4 py-3 text-sm text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-t">
        Use this tab to manage user access by creating, editing, searching, or deleting users as needed.
      </p>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 bg-white dark:bg-gray-800 border-x border-gray-200 dark:border-gray-700">
        <div className="relative flex-1 max-w-xs">
          <input
            type="text"
            placeholder="Search..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full border border-gray-300 dark:border-gray-600 rounded pl-3 pr-9 py-1.5 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
          />
          <button
            type="button"
            className="absolute inset-y-0 right-0 px-2 bg-gray-200 dark:bg-gray-600 rounded-r text-gray-700 dark:text-gray-200"
            tabIndex={-1}
          >
            <HiMagnifyingGlass className="w-4 h-4" />
          </button>
        </div>

        <div className="ml-auto">
          <button
            type="button"
            disabled={!canManage}
            onClick={() => setModal("create")}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded bg-theme text-white text-sm font-medium hover:bg-theme-dark disabled:opacity-50 disabled:cursor-not-allowed"
            title={canManage ? "Create user" : "Requires manage permission"}
          >
            <HiPlus className="w-4 h-4" /> Create
          </button>
        </div>
      </div>

      {error && (
        <p className="px-4 py-2 text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 border-x border-gray-200 dark:border-gray-700">
          {error}
        </p>
      )}

      {/* Totals */}
      <div className="px-4 py-2 text-xs text-gray-500 dark:text-gray-400 bg-white dark:bg-gray-800 border-x border-gray-200 dark:border-gray-700">
        Total records: <span className="font-semibold text-gray-700 dark:text-gray-200">{filtered.length}</span>
      </div>

      {/* Table */}
      <div className="overflow-x-auto border border-gray-200 dark:border-gray-700 rounded-b">
        <table className="w-full text-sm text-left text-gray-900 dark:text-gray-100 bg-white dark:bg-gray-800">
          <thead className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200">
            <tr>
              <th className="py-2.5 px-3 w-10">
                <input type="checkbox" checked={allSelected} onChange={toggleAll} />
              </th>
              <th className="py-2.5 px-3 w-10">#</th>
              <th className="py-2.5 px-3">Username</th>
              <th className="py-2.5 px-3">Profile Name</th>
              <th className="py-2.5 px-3">Role</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Created On</th>
              <th className="py-2.5 px-3">Created By</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Last Modified On</th>
              <th className="py-2.5 px-3">Last Modified By</th>
              <th className="py-2.5 px-3 w-16 text-center">Edit</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={10} className="py-6 px-3 text-center text-gray-500 dark:text-gray-400">
                  Loading...
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={10} className="py-6 px-3 text-center text-gray-500 dark:text-gray-400">
                  No users found.
                </td>
              </tr>
            ) : (
              filtered.map((u, i) => (
                <tr
                  key={u.username}
                  className="border-t border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/50"
                >
                  <td className="py-2 px-3">
                    <input
                      type="checkbox"
                      checked={selected.has(u.username)}
                      onChange={() => toggleOne(u.username)}
                    />
                  </td>
                  <td className="py-2 px-3 text-gray-500 dark:text-gray-400">{i + 1}</td>
                  <td className="py-2 px-3 font-medium">{u.username}</td>
                  <td className="py-2 px-3 text-gray-600 dark:text-gray-300">
                    {u.profileName || <span className="text-gray-400 dark:text-gray-500">—</span>}
                  </td>
                  <td className="py-2 px-3">
                    <span className="px-2 py-0.5 rounded bg-gray-100 dark:bg-gray-700 text-xs">
                      {u.role || "user"}
                    </span>
                  </td>
                  <td className="py-2 px-3 whitespace-nowrap font-mono text-xs text-gray-600 dark:text-gray-300">
                    {formatTs(u.createdAt)}
                  </td>
                  <td className="py-2 px-3">{u.createdBy || "-"}</td>
                  <td className="py-2 px-3 whitespace-nowrap font-mono text-xs text-gray-600 dark:text-gray-300">
                    {formatTs(u.updatedAt)}
                  </td>
                  <td className="py-2 px-3">{u.updatedBy || "-"}</td>
                  <td className="py-2 px-3 text-center">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setModal({ type: "edit", user: u })}
                        disabled={!canManage}
                        className="p-1.5 rounded text-gray-500 hover:text-theme hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed"
                        title={canManage ? "Edit user (role / password)" : "Requires manage permission"}
                      >
                        <HiPencilSquare className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(u.username)}
                        disabled={!canManage || ADMIN_USERNAMES.has(u.username)}
                        className="p-1.5 rounded text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-40 disabled:cursor-not-allowed"
                        title={ADMIN_USERNAMES.has(u.username) ? "Cannot delete admin" : "Delete user"}
                      >
                        <HiTrash className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {modal === "create" && (
        <UserFormModal
          title="Create User"
          roles={roles}
          onSubmit={handleCreate}
          onCancel={() => setModal(null)}
        />
      )}

      {modal?.type === "edit" && (
        <UserFormModal
          title={`Edit User: ${modal.user.username}`}
          roles={roles}
          editing
          defaultRole={modal.user.role}
          defaultUsername={modal.user.username}
          defaultProfileName={modal.user.profileName || ""}
          onSubmit={handleEdit}
          onCancel={() => setModal(null)}
        />
      )}
    </div>
  );
}
