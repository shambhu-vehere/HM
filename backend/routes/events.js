import { Router } from "express";
import { readEvents } from "../utils/eventLogger.js";

const router = Router();

router.get("/", async (req, res) => {
  try {
    const { from, to, category, severity, source, size } = req.query;
    const events = await readEvents({ from, to, category, severity, source, size });
    res.json(events);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
