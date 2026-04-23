/**
 * Feature catalog mirror of `backend/utils/rbacFeatures.js`.
 *
 * This file MUST stay in sync with the backend copy — Roles stored in ES
 * reference these ids directly. Keeping a frontend duplicate (rather than
 * fetching it once from the API) lets route guards and the Navbar evaluate
 * permissions synchronously during the first render.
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

export const FEATURES_BY_CATEGORY = FEATURES.reduce((acc, f) => {
  (acc[f.category] = acc[f.category] || []).push(f);
  return acc;
}, {});

export const FEATURE_IDS = FEATURES.map((f) => f.id);

/**
 * Blank permissions object with every feature set to {view:false, manage:false}.
 * Used as a starting point for the role create form.
 */
export function emptyPermissions() {
  const out = {};
  for (const f of FEATURES) out[f.id] = { view: false, manage: false };
  return out;
}

/** Apply `manage implies view` so the UI can't produce a weird combination. */
export function normalizePermissions(p) {
  const out = {};
  for (const f of FEATURES) {
    const v = (p && p[f.id]) || {};
    const manage = Boolean(v.manage);
    out[f.id] = { view: Boolean(v.view) || manage, manage };
  }
  return out;
}
