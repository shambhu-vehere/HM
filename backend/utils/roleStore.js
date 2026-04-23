/**
 * Role store — per-deployment RBAC roles persisted in Elasticsearch
 * (index `<prefix>-roles`).
 *
 * A role is:
 *   { name, description, permissions, isSystem, createdAt, createdBy, updatedAt, updatedBy }
 *
 * System roles (`isSystem: true`) are seeded from `SYSTEM_ROLES` on first
 * boot and protected from deletion. Their permissions remain editable so
 * a tender-specific deployment can tighten or relax the defaults.
 */
import { getClient, getEsConfig, getIndices } from "./esClient.js";
import {
  FEATURES,
  SYSTEM_ROLES,
  ADMIN_ROLE,
  normalizePermissions,
} from "./rbacFeatures.js";

function getRolesIndex() {
  const { prefix } = getEsConfig() || { prefix: "vehere" };
  return `${prefix}-roles`;
}

export async function ensureRolesIndex() {
  try {
    const client = getClient();
    const index = getRolesIndex();
    const exists = await client.indices.exists({ index });
    if (!exists) {
      await client.indices.create({
        index,
        settings: { number_of_shards: 1, number_of_replicas: 0 },
        mappings: {
          properties: {
            name: { type: "keyword" },
            description: { type: "text" },
            permissions: { type: "object", enabled: true, dynamic: true },
            isSystem: { type: "boolean" },
            isLocked: { type: "boolean" },
            createdAt: { type: "date" },
            createdBy: { type: "keyword" },
            updatedAt: { type: "date" },
            updatedBy: { type: "keyword" },
          },
        },
      });
      console.log(` Created Elasticsearch index: ${index}`);
    }
  } catch (err) {
    console.warn(" ensureRolesIndex failed:", err?.message || err);
  }
}

/** Retarget every user whose role matches `oldName` to `newName`. */
async function reassignUsersWithRole(client, oldName, newName) {
  try {
    const { users: usersIndex } = getIndices();
    const hits = await client.search({
      index: usersIndex,
      size: 1000,
      query: { term: { role: oldName } },
    });
    for (const h of hits?.hits?.hits || []) {
      await client.update({
        index: usersIndex,
        id: h._id,
        doc: { role: newName, updatedAt: new Date().toISOString(), updatedBy: "system" },
        refresh: "wait_for",
      });
    }
  } catch {
    // Users index may not exist on a fresh install — safe to ignore.
  }
}

/**
 * One-shot migrations that run before `seedSystemRoles`:
 *
 *   1. `vnfsadmin` role (legacy) → `Admin`
 *   2. lowercase `admin` role → `Admin`
 *   3. Remove the long-retired `Viewer` system role and downgrade any users
 *      still carrying it to `Analyst` so they don't lose all access.
 *
 * Each migration is idempotent: if a step has already run the function is
 * a no-op on the next boot.
 */
async function migrateLegacyRoles() {
  try {
    const client = getClient();
    const index = getRolesIndex();

    // vnfsadmin -> Admin
    const vnfs = await client.get({ index, id: "vnfsadmin" }).catch((err) => {
      if (err?.meta?.statusCode === 404) return null;
      throw err;
    });
    if (vnfs?._source) {
      await reassignUsersWithRole(client, "vnfsadmin", ADMIN_ROLE);
      await client.delete({ index, id: "vnfsadmin", refresh: "wait_for" }).catch(() => {});
      console.log(" Migrated legacy role vnfsadmin -> Admin");
    }

    // lowercase admin -> Admin
    const lower = await client.get({ index, id: "admin" }).catch((err) => {
      if (err?.meta?.statusCode === 404) return null;
      throw err;
    });
    if (lower?._source) {
      await reassignUsersWithRole(client, "admin", ADMIN_ROLE);
      await client.delete({ index, id: "admin", refresh: "wait_for" }).catch(() => {});
      console.log(" Migrated legacy role admin -> Admin");
    }

    // Viewer -> Analyst (drop the role, keep affected users functional)
    const viewer = await client.get({ index, id: "Viewer" }).catch((err) => {
      if (err?.meta?.statusCode === 404) return null;
      throw err;
    });
    if (viewer?._source) {
      await reassignUsersWithRole(client, "Viewer", "Analyst");
      await client.delete({ index, id: "Viewer", refresh: "wait_for" }).catch(() => {});
      console.log(" Removed legacy role Viewer (users reassigned to Analyst)");
    }
  } catch (err) {
    console.warn(" migrateLegacyRoles failed:", err?.message || err);
  }
}

/**
 * Seed the system roles if they're missing, and always re-assert the
 * permission matrix for the locked `Admin` role so operators cannot
 * accidentally downgrade it via a direct ES write.
 */
export async function seedSystemRoles() {
  try {
    await migrateLegacyRoles();
    const client = getClient();
    const index = getRolesIndex();
    const now = new Date().toISOString();
    for (const r of SYSTEM_ROLES) {
      const existing = await client.get({ index, id: r.name }).catch((err) => {
        if (err?.meta?.statusCode === 404) return null;
        throw err;
      });
      const doc = {
        name: r.name,
        description: r.description,
        permissions: normalizePermissions(r.permissions),
        isSystem: true,
        isLocked: Boolean(r.isLocked),
        createdAt: existing?._source?.createdAt || now,
        createdBy: existing?._source?.createdBy || "system",
        updatedAt: now,
        updatedBy: "system",
      };

      if (!existing?._source) {
        await client.index({ index, id: r.name, document: doc, refresh: "wait_for" });
        console.log(` Seeded system role: ${r.name}`);
        continue;
      }

      // Re-assert locked roles on every boot. For non-locked system roles
      // (e.g. Analyst), keep whatever an operator has customised — we just
      // make sure the isSystem flag is still set.
      if (r.isLocked) {
        await client.index({ index, id: r.name, document: doc, refresh: "wait_for" });
      } else if (!existing._source.isSystem) {
        await client.update({
          index,
          id: r.name,
          doc: { isSystem: true },
          refresh: "wait_for",
        });
      }
    }
  } catch (err) {
    console.warn(" seedSystemRoles failed:", err?.message || err);
  }
}

export async function listRoles() {
  try {
    const client = getClient();
    const index = getRolesIndex();
    const res = await client.search({
      index,
      size: 1000,
      sort: [{ name: "asc" }],
    });
    return (res?.hits?.hits || []).map((h) => ({
      ...h._source,
      isSystem: Boolean(h._source.isSystem),
      isLocked: Boolean(h._source.isLocked),
      permissions: normalizePermissions(h._source.permissions),
    }));
  } catch (err) {
    if (err?.meta?.statusCode !== 404) {
      console.warn(" listRoles failed:", err?.message || err);
    }
    return [];
  }
}

export async function getRole(name) {
  const n = String(name || "").trim();
  if (!n) return null;
  try {
    const client = getClient();
    const index = getRolesIndex();
    const res = await client.get({ index, id: n }).catch((err) => {
      if (err?.meta?.statusCode === 404) return null;
      throw err;
    });
    if (!res?._source) return null;
    return {
      ...res._source,
      isSystem: Boolean(res._source.isSystem),
      isLocked: Boolean(res._source.isLocked),
      permissions: normalizePermissions(res._source.permissions),
    };
  } catch (err) {
    console.warn(" getRole failed:", err?.message || err);
    return null;
  }
}

function validateName(name) {
  const n = String(name || "").trim();
  if (!n) return "Role name is required";
  if (!/^[A-Za-z0-9_.\- ]{1,64}$/.test(n)) {
    return "Role name must be 1-64 chars, letters/digits/space/_/-/. only";
  }
  return null;
}

export async function createRole({ name, description, permissions }, actor) {
  const err = validateName(name);
  if (err) return { ok: false, error: err };
  const existing = await getRole(name);
  if (existing) return { ok: false, error: "Role already exists" };

  const now = new Date().toISOString();
  const doc = {
    name: String(name).trim(),
    description: description ? String(description) : "",
    permissions: normalizePermissions(permissions),
    isSystem: false,
    createdAt: now,
    createdBy: actor || "system",
    updatedAt: now,
    updatedBy: actor || "system",
  };
  const client = getClient();
  await client.index({
    index: getRolesIndex(),
    id: doc.name,
    document: doc,
    refresh: "wait_for",
  });
  return { ok: true, role: doc };
}

export async function updateRole(name, { description, permissions }, actor) {
  const existing = await getRole(name);
  if (!existing) return { ok: false, error: "Role not found" };
  if (existing.isLocked) {
    return { ok: false, error: `The "${existing.name}" role is locked and cannot be modified` };
  }

  const doc = {
    ...existing,
    description: description != null ? String(description) : existing.description,
    permissions:
      permissions != null
        ? normalizePermissions(permissions)
        : existing.permissions,
    updatedAt: new Date().toISOString(),
    updatedBy: actor || "system",
  };
  const client = getClient();
  await client.index({
    index: getRolesIndex(),
    id: existing.name,
    document: doc,
    refresh: "wait_for",
  });
  return { ok: true, role: doc };
}

export async function deleteRole(name, actor) {
  const existing = await getRole(name);
  if (!existing) return { ok: false, error: "Role not found" };
  if (existing.isLocked) return { ok: false, error: `The "${existing.name}" role is locked` };
  if (existing.isSystem) return { ok: false, error: "System roles cannot be deleted" };

  const client = getClient();
  try {
    await client.delete({ index: getRolesIndex(), id: existing.name, refresh: "wait_for" });
  } catch (err) {
    return { ok: false, error: err?.message || "Delete failed" };
  }
  // Audit caller is logged by the route, not here, so actor is advisory.
  void actor;
  return { ok: true };
}

/** Convenience helper for server-side permission checks. */
export async function userCan(role, featureId, action = "view") {
  if (!role || !featureId) return false;
  const r = await getRole(role);
  if (!r) return false;
  const p = r.permissions?.[featureId];
  if (!p) return false;
  if (action === "manage") return Boolean(p.manage);
  return Boolean(p.view) || Boolean(p.manage);
}

export { FEATURES };
