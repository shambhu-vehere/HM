import { Router } from "express";
import * as users from "../utils/users.js";
import { logAudit } from "../utils/auditLogger.js";
import { getRole } from "../utils/roleStore.js";

const router = Router();

router.get("/", async (_req, res) => {
  try {
    const list = await users.listUsers();
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Return the effective permission matrix for a caller (by `user` query
 * param or `X-Audit-User` header). Used by the frontend to hide/show
 * navigation items and guard routes.
 */
router.get("/me", async (req, res) => {
  try {
    const username = String(req.query.user || req.headers["x-audit-user"] || "").trim();
    if (!username) return res.status(400).json({ error: "user required" });
    const profile = await users.getOwnProfile(username);
    const role = await getRole(profile?.role || "user");
    res.json({
      username: profile?.username || username,
      profileName: profile?.profileName || "",
      profilePicture: profile?.profilePicture || "",
      role: profile?.role || "user",
      permissions: role?.permissions || {},
      roleDescription: role?.description || "",
      isSystemRole: Boolean(role?.isSystem),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Self-service: update the signed-in user's own profile (profile name,
 * profile picture). Role / username are NOT editable here — those remain
 * admin-only via `PATCH /:username`.
 */
router.patch("/me/profile", async (req, res) => {
  try {
    const username = String(req.headers["x-audit-user"] || "").trim();
    if (!username) return res.status(401).json({ error: "Not signed in" });
    const { profileName, profilePicture } = req.body || {};
    const result = await users.updateOwnProfile(username, {
      profileName,
      profilePicture,
    });
    if (!result.ok) return res.status(400).json({ error: result.error });
    const parts = [];
    if (profileName != null) parts.push(`profileName=${profileName}`);
    if (profilePicture != null)
      parts.push(profilePicture ? "profilePicture=updated" : "profilePicture=cleared");
    logAudit(username, "USER_UPDATE_PROFILE", parts.join(" "), req);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", async (req, res) => {
  try {
    const { username, password, role, profileName } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ error: "username and password required" });
    }
    const by = req.headers["x-audit-user"] || "system";
    const result = await users.createUser(username, password, role || "user", by, {
      profileName: profileName || "",
    });
    if (!result.ok) return res.status(400).json({ error: result.error });
    logAudit(by, "USER_CREATE", `username=${username} role=${role || "user"}`, req);
    res.status(201).json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/:username", async (req, res) => {
  try {
    const { username } = req.params;
    const by = req.headers["x-audit-user"] || "system";
    const result = await users.updateUser(username, req.body || {}, by);
    if (!result.ok) return res.status(400).json({ error: result.error });
    const parts = [`username=${username}`];
    if (req.body?.role != null) parts.push(`role=${req.body.role}`);
    if (req.body?.profileName != null) parts.push(`profileName=${req.body.profileName}`);
    logAudit(by, "USER_UPDATE", parts.join(" "), req);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:username", async (req, res) => {
  try {
    const { username } = req.params;
    const result = await users.deleteUser(username);
    if (!result.ok) return res.status(400).json({ error: result.error });
    const by = req.headers["x-audit-user"] || "system";
    logAudit(by, "USER_DELETE", username, req);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Self-service: lets the currently signed-in user change their own password
 * after verifying their current one. The caller is identified by the
 * `X-Audit-User` header that the frontend attaches to every request.
 */
router.post("/me/change-password", async (req, res) => {
  try {
    const username = String(req.headers["x-audit-user"] || "").trim();
    if (!username) return res.status(401).json({ error: "Not signed in" });
    const { currentPassword, newPassword } = req.body || {};
    const result = await users.changeOwnPassword(
      username,
      currentPassword,
      newPassword
    );
    if (!result.ok) return res.status(400).json({ error: result.error });
    logAudit(username, "USER_CHANGE_PASSWORD", `username=${username}`, req);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/:username/reset-password", async (req, res) => {
  try {
    const { username } = req.params;
    const { newPassword } = req.body || {};
    if (!newPassword) return res.status(400).json({ error: "newPassword required" });
    const by = req.headers["x-audit-user"] || "system";
    const result = await users.resetPassword(username, newPassword, by);
    if (!result.ok) return res.status(400).json({ error: result.error });
    logAudit(by, "USER_RESET_PASSWORD", username, req);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
