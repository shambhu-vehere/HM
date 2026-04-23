import { Router } from "express";
import { readAuditLogs, getAuditConfig } from "../utils/auditLogger.js";

const router = Router();

router.get("/", async (req, res) => {
  try {
    const { from, to, userId, action } = req.query;
    const logs = await readAuditLogs({ from, to, userId, action });
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/config", (req, res) => {
  try {
    const config = getAuditConfig();
    res.json(config);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
