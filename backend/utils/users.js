/**
 * User store backed by the in-memory data store.
 *
 * Previously a `backend/data/users.json` file. On first boot, if that file
 * exists and the ES index is empty, its contents are imported and the file
 * is renamed to `users.json.migrated` so it is not re-imported.
 *
 * The public API surface is preserved, but every function is now async.
 */
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { encryptPassword, decryptPassword } from "./passwordEncryption.js";
import { getClient, getIndices } from "./esClient.js";

const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR
  ? path.resolve(process.env.VEHERE_BACKEND_DIR)
  : process.cwd();
const USERS_FILE = path.resolve(runtimeBackendDir, "data", "users.json");
const ADMIN_USER = "admin";

export function hashPassword(password) {
  return crypto.createHash("sha256").update(password).digest("hex");
}

/**
 * One-time: import users.json into ES, then move the file aside.
 */
export async function migrateUsersFromJsonIfNeeded() {
  const client = getClient();
  const { users: usersIndex } = getIndices();

  // Are there already users? If yes, skip.
  const count = await client.count({ index: usersIndex });
  if ((count?.count || 0) > 0) return { migrated: 0, skipped: "already-populated" };

  if (!fs.existsSync(USERS_FILE)) {
    // Seed default admin/123 if the ES index is empty and no legacy file exists.
    await ensureDefaultAdmin();
    return { migrated: 0, seeded: true };
  }

  let docs = [];
  try {
    const raw = fs.readFileSync(USERS_FILE, "utf-8");
    const data = JSON.parse(raw);
    docs = Array.isArray(data.users) ? data.users : [];
  } catch (err) {
    console.warn(" Could not parse users.json for migration:", err.message);
  }

  let migrated = 0;
  for (const u of docs) {
    if (!u || !u.username) continue;
    let passwordEnc = u.passwordEnc;
    // If the legacy file only has a sha256 hash (no plaintext recoverable), we can't reconstruct
    // the password; keep the passwordHash so verifyUser still works (see verifyUser below).
    const doc = {
      username: u.username,
      passwordEnc: passwordEnc || null,
      passwordHash: u.passwordHash || null,
      role: u.role || "user",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await client.index({
      index: usersIndex,
      id: u.username,
      document: doc,
      refresh: "wait_for",
    });
    migrated++;
  }

  try {
    fs.renameSync(USERS_FILE, `${USERS_FILE}.migrated`);
  } catch (err) {
    console.warn(" Could not rename migrated users.json:", err.message);
  }

  // Safety net: ensure default admin exists even if the file had a different set.
  await ensureDefaultAdmin();
  return { migrated };
}

async function ensureDefaultAdmin() {
  const client = getClient();
  const { users: usersIndex } = getIndices();
  try {
    const existing = await client.get({ index: usersIndex, id: ADMIN_USER }).catch(() => null);
    if (existing?.found) return;
  } catch (_) {}
  const passwordEnc = encryptPassword("123");
  const now = new Date().toISOString();
  await client.index({
    index: usersIndex,
    id: ADMIN_USER,
    document: {
      username: ADMIN_USER,
      profileName: "System Administrator",
      passwordEnc,
      role: "Admin",
      createdAt: now,
      createdBy: "system",
      updatedAt: now,
      updatedBy: "system",
    },
    refresh: "wait_for",
  });
  console.log(` Seeded default admin user (username=${ADMIN_USER})`);
}

async function getUserDoc(username) {
  const client = getClient();
  const { users: usersIndex } = getIndices();
  try {
    const res = await client.get({ index: usersIndex, id: username });
    return res?._source || null;
  } catch (err) {
    if (err?.meta?.statusCode === 404) return null;
    throw err;
  }
}

export async function verifyUser(username, password) {
  const user = await getUserDoc(username);
  if (!user) return false;

  if (user.passwordEnc != null) {
    try {
      const plain = decryptPassword(String(user.passwordEnc));
      return plain === String(password);
    } catch {
      return false;
    }
  }
  if (user.passwordHash != null) {
    const hash = hashPassword(password);
    if (user.passwordHash === hash) {
      try {
        const client = getClient();
        const { users: usersIndex } = getIndices();
        await client.update({
          index: usersIndex,
          id: username,
          doc: { passwordEnc: encryptPassword(String(password)), passwordHash: null, updatedAt: new Date().toISOString() },
          refresh: "wait_for",
        });
      } catch (_) {}
      return true;
    }
    return false;
  }
  return false;
}

export async function listUsers() {
  const client = getClient();
  const { users: usersIndex } = getIndices();
  const res = await client.search({
    index: usersIndex,
    size: 1000,
    sort: [{ username: "asc" }],
  });
  return (res?.hits?.hits || []).map((h) => ({
    username: h._source.username,
    profileName: h._source.profileName || "",
    profilePicture: h._source.profilePicture || "",
    role: h._source.role || "user",
    createdAt: h._source.createdAt || null,
    createdBy: h._source.createdBy || null,
    updatedAt: h._source.updatedAt || null,
    updatedBy: h._source.updatedBy || null,
  }));
}

/**
 * Return the caller's own profile document. Thin wrapper around
 * `getUserDoc` that strips secret fields (passwordEnc/passwordHash) so the
 * response is safe to send to the browser.
 */
export async function getOwnProfile(username) {
  const doc = await getUserDoc(username);
  if (!doc) return null;
  return {
    username: doc.username,
    profileName: doc.profileName || "",
    profilePicture: doc.profilePicture || "",
    role: doc.role || "user",
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

export async function createUser(
  username,
  password,
  role = "user",
  actor = "system",
  { profileName = "" } = {}
) {
  const existing = await getUserDoc(username);
  if (existing) return { ok: false, error: "User already exists" };
  const passwordEnc = encryptPassword(password);
  const client = getClient();
  const { users: usersIndex } = getIndices();
  const now = new Date().toISOString();
  await client.index({
    index: usersIndex,
    id: username,
    document: {
      username,
      profileName: String(profileName || "").trim(),
      passwordEnc,
      role,
      createdAt: now,
      createdBy: actor || "system",
      updatedAt: now,
      updatedBy: actor || "system",
    },
    refresh: "wait_for",
  });
  return { ok: true };
}

/**
 * Update mutable fields on a user (currently just the role). Password resets
 * use `resetPassword` which records its own audit trail.
 */
export async function updateUser(username, { role, profileName } = {}, actor = "system") {
  const existing = await getUserDoc(username);
  if (!existing) return { ok: false, error: "User not found" };
  const doc = { updatedAt: new Date().toISOString(), updatedBy: actor || "system" };
  if (role != null) doc.role = String(role);
  if (profileName != null) doc.profileName = String(profileName);
  const client = getClient();
  const { users: usersIndex } = getIndices();
  await client.update({ index: usersIndex, id: username, doc, refresh: "wait_for" });
  return { ok: true };
}

export async function deleteUser(username) {
  if (username === ADMIN_USER) return { ok: false, error: "Cannot delete admin user" };
  const client = getClient();
  const { users: usersIndex } = getIndices();
  try {
    await client.delete({ index: usersIndex, id: username, refresh: "wait_for" });
    return { ok: true };
  } catch (err) {
    if (err?.meta?.statusCode === 404) return { ok: false, error: "User not found" };
    throw err;
  }
}

/**
 * Self-service profile update: lets the signed-in user change their own
 * profile name / profile picture without needing admin privileges. Role,
 * username and audit fields (createdAt/createdBy) are intentionally NOT
 * writable here — those are administrative concerns.
 *
 * `profilePicture` is expected to be a small `data:image/...` URL
 * (the frontend downscales before uploading). An upper bound of ~1.5MB
 * on the stored string keeps the ES document size reasonable.
 */
const MAX_PROFILE_PICTURE_BYTES = 1_500_000;

export async function updateOwnProfile(
  username,
  { profileName, profilePicture } = {}
) {
  const existing = await getUserDoc(username);
  if (!existing) return { ok: false, error: "User not found" };

  const doc = { updatedAt: new Date().toISOString(), updatedBy: username };
  if (profileName != null) {
    doc.profileName = String(profileName).trim();
  }
  if (profilePicture != null) {
    const pic = String(profilePicture);
    if (pic.length > MAX_PROFILE_PICTURE_BYTES) {
      return { ok: false, error: "Profile picture is too large" };
    }
    if (pic && !pic.startsWith("data:image/")) {
      return { ok: false, error: "Profile picture must be an image" };
    }
    doc.profilePicture = pic;
  }

  const client = getClient();
  const { users: usersIndex } = getIndices();
  await client.update({
    index: usersIndex,
    id: username,
    doc,
    refresh: "wait_for",
  });
  return { ok: true };
}

/**
 * Self-service password change: verifies the caller's current password
 * before applying the new one. Kept separate from `resetPassword` so admins
 * can still force-reset without knowing the old password.
 *
 * Returns a structured result so the route handler can translate an
 * incorrect current-password into a 400 (vs a 500 for unexpected errors).
 */
export async function changeOwnPassword(username, currentPassword, newPassword) {
  if (!currentPassword) return { ok: false, error: "currentPassword required" };
  if (!newPassword) return { ok: false, error: "newPassword required" };
  if (String(newPassword).length < 1) {
    return { ok: false, error: "New password cannot be empty" };
  }
  if (String(newPassword) === String(currentPassword)) {
    return { ok: false, error: "New password must be different from current password" };
  }
  const ok = await verifyUser(username, currentPassword);
  if (!ok) return { ok: false, error: "Current password is incorrect" };
  const client = getClient();
  const { users: usersIndex } = getIndices();
  await client.update({
    index: usersIndex,
    id: username,
    doc: {
      passwordEnc: encryptPassword(newPassword),
      passwordHash: null,
      updatedAt: new Date().toISOString(),
      updatedBy: username,
    },
    refresh: "wait_for",
  });
  return { ok: true };
}

export async function resetPassword(username, newPassword, actor = "system") {
  const existing = await getUserDoc(username);
  if (!existing) return { ok: false, error: "User not found" };
  const client = getClient();
  const { users: usersIndex } = getIndices();
  await client.update({
    index: usersIndex,
    id: username,
    doc: {
      passwordEnc: encryptPassword(newPassword),
      passwordHash: null,
      updatedAt: new Date().toISOString(),
      updatedBy: actor || "system",
    },
    refresh: "wait_for",
  });
  return { ok: true };
}
