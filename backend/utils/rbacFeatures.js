/**
 * Feature catalog — the single source of truth for Role-Based Access Control.
 *
 * A role grants two permission bits per feature:
 *   - view   : user can navigate to the page / read the data
 *   - manage : user can perform write operations (create/edit/delete/export)
 *
 * Features whose data is inherently read-only (e.g. dashboards) still carry a
 * `manage` bit so RBAC stays uniform — a role simply leaves it false.
 *
 * Keep this list in sync with `frontend/src/constants/rbacFeatures.js`. The
 * frontend imports the same ids to gate Navbar entries and route guards.
 */
export const FEATURES = [
  { id: "dashboard", label: "Dashboard", category: "Monitoring" },
  { id: "probe_statistics", label: "Probe Statistics", category: "Monitoring" },
  { id: "probe_file_count", label: "Probe File Count", category: "Monitoring" },
  { id: "message_transport", label: "Message Transport", category: "Monitoring" },
  { id: "devices", label: "Devices", category: "Monitoring" },
  { id: "topology", label: "Network Topology Map", category: "Monitoring" },
  { id: "alarms", label: "Alarms", category: "Operations" },
  { id: "reports", label: "Reports", category: "Operations" },
  { id: "audit_trail", label: "Audit Trail", category: "Operations" },
  { id: "user_management", label: "User & Role Management", category: "Administration" },
  { id: "configuration", label: "Configuration", category: "Administration" },
];

export const FEATURE_IDS = FEATURES.map((f) => f.id);

/** Build a permission map where every feature has the same {view, manage}. */
export function buildUniformPermissions(view, manage) {
  const out = {};
  for (const f of FEATURES) out[f.id] = { view: Boolean(view), manage: Boolean(manage) };
  return out;
}

/** Normalize an incoming permissions object: unknown keys dropped, missing features get {false,false}. */
export function normalizePermissions(incoming) {
  const out = {};
  const src = incoming && typeof incoming === "object" ? incoming : {};
  for (const f of FEATURES) {
    const v = src[f.id] || {};
    out[f.id] = {
      view: Boolean(v.view) || Boolean(v.manage), // manage implies view
      manage: Boolean(v.manage),
    };
  }
  return out;
}

/**
 * Canonical name of the super-admin role. Stored as a constant so every
 * downstream check (route guards, UI gating, migrations) uses the same
 * string and stays case-safe.
 */
export const ADMIN_ROLE = "Admin";

/**
 * Built-in roles that ship with every deployment.
 *
 *   - `Admin`    : full access, locked (isLocked). Cannot be edited or deleted.
 *   - `Analyst`  : read-only across the platform. isSystem (undeletable) but
 *                  its permissions remain editable so tender-specific deployments
 *                  can tighten or expand them.
 *
 * Any other roles are user-defined and fully editable.
 */
export const SYSTEM_ROLES = [
  {
    name: ADMIN_ROLE,
    description: "Full system administrator — all features, all permissions (locked).",
    permissions: buildUniformPermissions(true, true),
    isSystem: true,
    isLocked: true,
  },
  {
    name: "Analyst",
    description: "Monitoring and alarm analyst — read-only across the platform.",
    permissions: buildUniformPermissions(true, false),
    isSystem: true,
    isLocked: false,
  },
];
