/**
 * Audit log persistence in the in-memory store (logical index: `<prefix>-audit`).
 *
 * Public API mirrors the previous CSV-based logger so callers (routes, login
 * handler, etc.) don't change. `logAudit(...)` is fire-and-forget so requests
 * are not blocked on ES. `readAuditLogs(...)` is async and returns the same
 * shape the UI expects.
 */
import fs from "fs";
import path from "path";
import { getClient, getIndices, getEsConfig } from "./esClient.js";

const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR
  ? path.resolve(process.env.VEHERE_BACKEND_DIR)
  : process.cwd();

let LEGACY_LOG_DIR = path.resolve(runtimeBackendDir, "..", "audit-logs");
let RETENTION_DAYS = 30;

export function configureAudit(config) {
  if (config?.audit_trail?.log_dir) {
    LEGACY_LOG_DIR = path.isAbsolute(config.audit_trail.log_dir)
      ? config.audit_trail.log_dir
      : path.resolve(runtimeBackendDir, "..", config.audit_trail.log_dir);
  }
  if (config?.audit_trail?.retention_days != null) {
    RETENTION_DAYS = Math.max(1, Number(config.audit_trail.retention_days) || 30);
  }
  return { logDir: LEGACY_LOG_DIR, retentionDays: RETENTION_DAYS };
}

/**
 * One-time import of pre-existing audit-*.csv files into ES. Each imported
 * file is renamed to .migrated so it is not re-imported on subsequent boots.
 */
export async function migrateLegacyAuditCsvIfNeeded() {
  try {
    if (!fs.existsSync(LEGACY_LOG_DIR)) return { migrated: 0 };
    const client = getClient();
    const { audit: index } = getIndices();

    const files = fs
      .readdirSync(LEGACY_LOG_DIR)
      .filter((f) => f.startsWith("audit-") && f.endsWith(".csv"));
    if (files.length === 0) return { migrated: 0 };

    let total = 0;
    for (const f of files) {
      const filePath = path.join(LEGACY_LOG_DIR, f);
      const content = fs.readFileSync(filePath, "utf-8");
      const lines = content.split("\n").filter((l) => l.trim());
      if (lines.length <= 1) {
        fs.renameSync(filePath, `${filePath}.migrated`);
        continue;
      }
      const body = [];
      for (let i = 1; i < lines.length; i++) {
        const parts = parseCsvLine(lines[i]);
        if (parts.length < 4) continue;
        const [timestamp, userId, action, details] = parts;
        body.push({ index: { _index: index } });
        body.push({ "@timestamp": timestamp, userId, action, details: details || "" });
      }
      if (body.length) {
        await client.bulk({ body, refresh: false });
        total += body.length / 2;
      }
      fs.renameSync(filePath, `${filePath}.migrated`);
    }
    if (total > 0) console.log(` Migrated ${total} audit entries from CSV into the audit store`);
    return { migrated: total };
  } catch (err) {
    console.warn(" Audit CSV migration skipped:", err.message);
    return { migrated: 0, error: err.message };
  }
}

/**
 * Extract the calling client IP from an Express `req` object. Prefers the
 * first entry in `X-Forwarded-For` (so reverse-proxied deployments report
 * the real browser IP) and normalises the IPv6-mapped-IPv4 prefix.
 */
export function getClientIp(req) {
  if (!req) return "";
  const fwd = req.headers?.["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length > 0) {
    return fwd.split(",")[0].trim().replace(/^::ffff:/, "");
  }
  const raw = String(req.ip || req.connection?.remoteAddress || "");
  return raw.replace(/^::ffff:/, "");
}

/**
 * Audit entries the Audit Trail intentionally ignores. These are produced by
 * the server itself (not by a user) and are suppressed at both write and
 * read time so the UI only ever shows user-initiated activity.
 */
const SYSTEM_USER_IDS = new Set(["system"]);
const SYSTEM_ACTIONS = new Set([
  "SERVER_START",
  "SERVER_STOP",
  "RETENTION_CLEANUP",
  "ES_BOOTSTRAP",
]);

export function isUserAudit(userId, action) {
  const u = String(userId ?? "").trim().toLowerCase();
  const a = String(action ?? "").trim().toUpperCase();
  if (SYSTEM_USER_IDS.has(u)) return false;
  if (SYSTEM_ACTIONS.has(a)) return false;
  return true;
}

/**
 * Non-blocking write: returns a fire-and-forget promise. Errors are logged
 * but never thrown to callers.
 *
 * `clientIp` can be a string, an Express `req` (we'll extract it) or
 * omitted for legacy callers. System-initiated events (missing userId,
 * `system` userId, or actions in `SYSTEM_ACTIONS`) are dropped entirely —
 * the Audit Trail module only records user activity.
 */
export function logAudit(userId, action, details = "", clientIp = "") {
  if (!isUserAudit(userId, action)) return;
  try {
    // Allow callers to pass `req` directly as the 4th arg.
    const ip =
      clientIp && typeof clientIp === "object"
        ? getClientIp(clientIp)
        : String(clientIp || "");

    const client = getClient();
    const { audit: index } = getIndices();
    const doc = {
      "@timestamp": new Date().toISOString(),
      userId: String(userId ?? ""),
      action: String(action ?? ""),
      details: String(details ?? ""),
      clientIp: ip,
    };
    client
      .index({ index, document: doc })
      .catch((err) => console.warn(" Audit log write failed:", err.message));
  } catch (err) {
    console.warn(" Audit log write failed (client not ready):", err.message);
  }
}

export async function readAuditLogs(options = {}) {
  try {
    const { from, to, userId, action } = options;
    const fromIso = from ? new Date(from).toISOString() : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const toIso = to ? new Date(to).toISOString() : new Date().toISOString();

    const mustFilters = [
      { range: { "@timestamp": { gte: fromIso, lte: toIso } } },
    ];
    if (userId) mustFilters.push({ term: { userId: String(userId) } });
    if (action) mustFilters.push({ term: { action: String(action) } });

    const client = getClient();
    const { audit: index } = getIndices();
    const res = await client.search({
      index,
      size: 10000,
      sort: [{ "@timestamp": "asc" }],
      query: { bool: { must: mustFilters } },
    });
    return (res?.hits?.hits || [])
      .filter((h) => isUserAudit(h._source.userId, h._source.action))
      .map((h) => ({
        timestamp: h._source["@timestamp"],
        userId: h._source.userId || "",
        action: h._source.action || "",
        details: h._source.details || "",
        clientIp: h._source.clientIp || "",
      }));
  } catch (err) {
    console.warn(" readAuditLogs failed:", err.message);
    return [];
  }
}

/**
 * Delete audit docs older than retention. Runs alongside cleanup in esClient.
 */
export async function cleanupOldLogs() {
  try {
    const client = getClient();
    const { audit: index } = getIndices();
    await client.deleteByQuery({
      index,
      conflicts: "proceed",
      query: { range: { "@timestamp": { lt: `now-${RETENTION_DAYS}d/d` } } },
    });
  } catch (err) {
    if (err?.message) {
      console.warn(" Audit cleanup failed:", err.message);
    }
  }
}

export function getAuditConfig() {
  const es = getEsConfig();
  return {
    storage: "in-memory",
    indexName: es ? `${es.prefix}-audit` : null,
    retentionDays: RETENTION_DAYS,
    legacyLogDir: LEGACY_LOG_DIR,
  };
}

/** Parse a single CSV line with quoted fields ("" = escaped quote). */
function parseCsvLine(line) {
  const out = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === '"') {
      let field = "";
      i++;
      while (i < line.length) {
        if (line[i] === '"' && line[i + 1] === '"') {
          field += '"';
          i += 2;
        } else if (line[i] === '"') {
          i++;
          break;
        } else {
          field += line[i];
          i++;
        }
      }
      out.push(field);
      if (line[i] === ",") i++;
    } else {
      const comma = line.indexOf(",", i);
      const end = comma === -1 ? line.length : comma;
      out.push(line.slice(i, end).trim());
      i = comma === -1 ? line.length : comma + 1;
    }
  }
  return out;
}
