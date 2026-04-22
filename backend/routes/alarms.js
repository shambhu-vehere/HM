/**
 * Alarms API — surface events whose severity is `warning` or `critical`
 * as a dedicated, audit-ready feed. Alarms share storage with events
 * (ES index `<prefix>-events`), but the routes here enforce the alarm
 * severity filter, expose per-user retention preferences, and stream a
 * well-formatted CSV for compliance exports. The PDF export is produced
 * on the frontend (see `frontend/src/utils/alarmsExport.js`) so that
 * display formatting (company header, pagination) stays alongside the
 * UI that drives it.
 */
import { Router } from "express";
import { readEvents } from "../utils/eventLogger.js";
import { logAudit } from "../utils/auditLogger.js";
import {
  getUserPreferences,
  setUserPreferences,
  listAllPreferences,
  getEffectiveRetentionDays,
  getDefaults,
} from "../utils/alarmPreferences.js";

const router = Router();

/** Severities the system considers "alarms". Info events are excluded. */
const ALARM_SEVERITIES = ["warning", "critical"];

/** Accept either ISO timestamps or datetime-local strings from the UI. */
function parseBoundary(value) {
  if (!value) return null;
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) {
    // datetime-local (no timezone) — treat as local time.
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Fetch alarms for the requested window and user. Falls back to the caller's
 * preference-driven defaults when the UI hasn't supplied a window yet.
 */
async function fetchAlarms({ from, to, severity, category, source, target, size, username }) {
  const prefs = username
    ? await getUserPreferences(username)
    : { ...getDefaults(), username: "" };

  const fromIso = parseBoundary(from) ||
    new Date(Date.now() - prefs.defaultViewDays * 24 * 60 * 60 * 1000).toISOString();
  const toIso = parseBoundary(to) || new Date().toISOString();

  // Decide which severities we want:
  // - explicit severity filter wins
  // - otherwise honor the user's minSeverity (warning -> both, critical -> only critical)
  let severities;
  if (severity) {
    const s = String(severity).toLowerCase();
    severities = ALARM_SEVERITIES.includes(s) ? [s] : ALARM_SEVERITIES;
  } else if (String(prefs.minSeverity).toLowerCase() === "critical") {
    severities = ["critical"];
  } else {
    severities = ALARM_SEVERITIES;
  }

  const cap = Math.min(Math.max(1, Number(size) || 1000), 10000);

  // `readEvents` only filters a single severity; do two queries and merge
  // when the caller wants both.
  const results = [];
  for (const sev of severities) {
    const rows = await readEvents({
      from: fromIso,
      to: toIso,
      category: category || undefined,
      severity: sev,
      source: source || undefined,
      target: target || undefined,
      size: cap,
    });
    results.push(...rows);
  }

  results.sort((a, b) => {
    const ta = new Date(a.timestamp).getTime() || 0;
    const tb = new Date(b.timestamp).getTime() || 0;
    return tb - ta;
  });

  return { alarms: results.slice(0, cap), windowFrom: fromIso, windowTo: toIso, prefs };
}

router.get("/", async (req, res) => {
  try {
    const { from, to, severity, category, source, target, size } = req.query;
    const username = req.headers["x-audit-user"] || req.query.user || "";
    const { alarms, windowFrom, windowTo } = await fetchAlarms({
      from, to, severity, category, source, target, size, username,
    });
    res.json({ from: windowFrom, to: windowTo, count: alarms.length, alarms });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/config", async (req, res) => {
  try {
    const defaults = getDefaults();
    const effectiveRetentionDays = await getEffectiveRetentionDays();
    const allPrefs = await listAllPreferences();
    res.json({
      defaults,
      effectiveRetentionDays,
      preferences: allPrefs,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/preferences", async (req, res) => {
  try {
    const user = String(req.query.user || req.headers["x-audit-user"] || "").trim();
    if (!user) return res.status(400).json({ error: "user query parameter or X-Audit-User header required" });
    const prefs = await getUserPreferences(user);
    res.json(prefs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/preferences", async (req, res) => {
  try {
    const user = String(
      (req.body && req.body.username) ||
        req.headers["x-audit-user"] ||
        req.query.user ||
        ""
    ).trim();
    if (!user) return res.status(400).json({ error: "username required" });
    const saved = await setUserPreferences(user, req.body || {});
    const by = req.headers["x-audit-user"] || user;
    logAudit(
      by,
      "ALARM_PREFS_UPDATE",
      `retention=${saved.retentionDays}d view=${saved.defaultViewDays}d severity>=${saved.minSeverity} target=${user}`
    );
    res.json(saved);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** Escape a value for RFC-4180 CSV: wrap in quotes if it contains ", \n, or ,. */
function csvField(value) {
  if (value == null) return "";
  const s = String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

router.get("/export.csv", async (req, res) => {
  try {
    const { from, to, severity, category, source } = req.query;
    const username = req.headers["x-audit-user"] || req.query.user || "";
    const { alarms, windowFrom, windowTo } = await fetchAlarms({
      from, to, severity, category, source, size: 10000, username,
    });

    const generatedAt = new Date().toISOString();
    const filenameSafeDate = generatedAt.slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="alarms-${filenameSafeDate}.csv"`
    );
    // Preamble (lines prefixed with # are read by humans; most tools also
    // accept them as the first header-less row and will drop them on import).
    res.write(`# Alarm Report\r\n`);
    res.write(`# Generated At: ${generatedAt}\r\n`);
    res.write(`# Generated By: ${csvField(username || "system")}\r\n`);
    res.write(`# Period From: ${windowFrom}\r\n`);
    res.write(`# Period To: ${windowTo}\r\n`);
    res.write(`# Total Alarms: ${alarms.length}\r\n`);
    res.write(`Timestamp,Severity,Category,Source,Target,Title,From Status,To Status,Details\r\n`);
    for (const a of alarms) {
      res.write([
        a.timestamp,
        a.severity,
        a.category,
        a.source,
        a.target,
        a.title,
        a.fromStatus,
        a.toStatus,
        a.details,
      ].map(csvField).join(",") + "\r\n");
    }
    res.end();

    logAudit(
      username || "system",
      "ALARM_EXPORT",
      `format=csv from=${windowFrom} to=${windowTo} count=${alarms.length}`
    );
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ error: err.message });
    else res.end();
  }
});

export default router;
