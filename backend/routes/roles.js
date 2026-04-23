/**
 * Roles API — feature catalog discovery + CRUD over RBAC roles.
 *
 * GET  /roles                 → list every role with its permission matrix
 * GET  /roles/features        → static feature catalog + default permission shape
 * GET  /roles/:name           → single role
 * POST /roles                 → create a custom role
 * PUT  /roles/:name           → update description / permissions
 * DELETE /roles/:name         → delete custom role (system roles refuse)
 *
 * Every mutation is audit-logged with the caller identity (X-Audit-User).
 */
import { Router } from "express";
import {
  listRoles,
  getRole,
  createRole,
  updateRole,
  deleteRole,
} from "../utils/roleStore.js";
import { FEATURES } from "../utils/rbacFeatures.js";
import { logAudit } from "../utils/auditLogger.js";

const router = Router();

router.get("/features", (_req, res) => {
  res.json({ features: FEATURES });
});

router.get("/", async (_req, res) => {
  try {
    const roles = await listRoles();
    res.json({ roles, features: FEATURES });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:name", async (req, res) => {
  try {
    const role = await getRole(req.params.name);
    if (!role) return res.status(404).json({ error: "Role not found" });
    res.json(role);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", async (req, res) => {
  try {
    const actor = req.headers["x-audit-user"] || "system";
    const result = await createRole(req.body || {}, actor);
    if (!result.ok) return res.status(400).json({ error: result.error });
    logAudit(actor, "ROLE_CREATE", `name=${result.role.name}`, req);
    res.status(201).json(result.role);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/:name", async (req, res) => {
  try {
    const actor = req.headers["x-audit-user"] || "system";
    const result = await updateRole(req.params.name, req.body || {}, actor);
    if (!result.ok) return res.status(404).json({ error: result.error });
    logAudit(actor, "ROLE_UPDATE", `name=${req.params.name}`, req);
    res.json(result.role);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:name", async (req, res) => {
  try {
    const actor = req.headers["x-audit-user"] || "system";
    const result = await deleteRole(req.params.name, actor);
    if (!result.ok) {
      const status = result.error === "Role not found" ? 404 : 400;
      return res.status(status).json({ error: result.error });
    }
    logAudit(actor, "ROLE_DELETE", `name=${req.params.name}`, req);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
