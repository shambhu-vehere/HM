/**
 * Event log persistence in Elasticsearch (index: `<prefix>-events`).
 *
 * "Events" are state transitions worth notifying on: service went down, a
 * switch port flipped up, a device sensor breached a threshold, etc. They are
 * distinct from metrics (which are continuously sampled values) and audit
 * (which records user actions).
 *
 * Use `logEvent(...)` to emit. Transitions are handled by the `emitIfChanged`
 * helpers which track a per-key last status in memory and only write when it
 * changes, so pollers can safely call them every tick.
 */
import { getClient, getIndices } from "./esClient.js";
import { insertAlert as sqliteInsertAlert } from "../database/db.js";

const lastStatusByKey = new Map();

/** Fire-and-forget single event write. */
export function logEvent({
  category,
  severity = "info",
  source = "",
  target = "",
  title = "",
  details = "",
  fromStatus = null,
  toStatus = null,
}) {
  try {
    const client = getClient();
    const { events: index } = getIndices();
    const doc = {
      "@timestamp": new Date().toISOString(),
      category: String(category || "generic"),
      severity: String(severity || "info"),
      source: String(source || ""),
      target: String(target || ""),
      title: String(title || ""),
      details: String(details || ""),
      fromStatus: fromStatus == null ? null : String(fromStatus),
      toStatus: toStatus == null ? null : String(toStatus),
    };
    client
      .index({ index, document: doc })
      .catch((err) => console.warn(" Event write failed:", err.message));
  } catch (err) {
    // Backend not yet connected to data store, ignore.
  }

  // Additive: mirror warning / critical events into the SQLite sidecar so
  // alarm history survives a restart. Info-level events are skipped to keep
  // the alerts table focused on actionable items. Failures are swallowed.
  try {
    const sev = String(severity || "info").toLowerCase();
    if (sev === "warning" || sev === "critical") {
      const type = String(category || "generic");
      const message =
        String(title || "") ||
        `${type} ${String(target || source || "")} -> ${String(toStatus ?? "")}`.trim();
      sqliteInsertAlert(type, message, sev);
    }
  } catch (_) {
    // never fail the event hot path on SQLite issues.
  }
}

/**
 * Emit an event only when the status for (category, source, target) changes
 * from what we last saw. Prevents noisy logs from pollers that run every 10s.
 * Severity is picked from `severityMap` keyed by `toStatus` (falls back to "info").
 */
export function emitIfChanged({
  category,
  source,
  target = "",
  status,
  title = "",
  details = "",
  severityMap = {},
}) {
  if (!category || !source || status == null) return;
  const key = `${category}|${source}|${target}`;
  const prev = lastStatusByKey.get(key);
  if (prev === status) return;
  const severity = severityMap[status] || severityInferFromStatus(status);
  logEvent({
    category,
    severity,
    source,
    target,
    title: title || `${category} ${target || source} -> ${status}`,
    details,
    fromStatus: prev ?? null,
    toStatus: status,
  });
  lastStatusByKey.set(key, status);
}

function severityInferFromStatus(status) {
  const s = String(status).toLowerCase();
  if (["critical", "down", "failed", "inactive"].includes(s)) return "critical";
  if (["warning", "degraded"].includes(s)) return "warning";
  if (["ok", "up", "active", "healthy"].includes(s)) return "info";
  return "info";
}

export async function readEvents({ from, to, category, severity, source, target, size = 1000 } = {}) {
  try {
    const client = getClient();
    const { events: index } = getIndices();

    const fromIso = from ? new Date(from).toISOString() : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const toIso = to ? new Date(to).toISOString() : new Date().toISOString();

    const must = [{ range: { "@timestamp": { gte: fromIso, lte: toIso } } }];
    if (category) must.push({ term: { category: String(category) } });
    if (severity) must.push({ term: { severity: String(severity) } });
    if (source) must.push({ term: { source: String(source) } });
    if (target) must.push({ term: { target: String(target) } });

    const res = await client.search({
      index,
      size: Math.min(Math.max(1, Number(size) || 1000), 10000),
      sort: [{ "@timestamp": "desc" }],
      query: { bool: { must } },
    });
    return (res?.hits?.hits || []).map((h) => ({
      timestamp: h._source["@timestamp"],
      category: h._source.category,
      severity: h._source.severity,
      source: h._source.source,
      target: h._source.target,
      title: h._source.title,
      details: h._source.details,
      fromStatus: h._source.fromStatus,
      toStatus: h._source.toStatus,
    }));
  } catch (err) {
    console.warn(" readEvents failed:", err.message);
    return [];
  }
}
