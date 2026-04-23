/**
 * Metrics persistence in Elasticsearch (index: `<prefix>-metrics`).
 *
 * Every poll sample from probes / Message Transport / devices / switches /
 * switch ports is recorded as a single document with a `@timestamp`. Writes
 * are buffered in memory and flushed periodically with a bulk request, to
 * keep the hot path in pollers fast.
 */
import { getClient, getIndices, getEsConfig } from "./esClient.js";
import { insertMetrics as sqliteInsertMetrics } from "../database/db.js";

let buffer = [];
let flushTimer = null;
const MAX_BUFFER = 5000;

/**
 * Queue a metric sample. `doc` fields:
 *  - type: "probe" | "mt" | "device" | "switch" | "switch_port" | "service"
 *  - source: host/id that produced it
 *  - target: sub-target (sensor name, port name, service name)
 *  - status: string status (ok/warning/critical/active/...)
 *  - numeric: optional numeric value
 *  - unit: optional string unit (Mbps, %, etc.)
 *  - extra: optional dictionary of extra structured fields
 */
export function writeMetric(doc) {
  if (!doc || !doc.type) return;
  buffer.push({
    "@timestamp": new Date().toISOString(),
    type: String(doc.type),
    source: doc.source == null ? "" : String(doc.source),
    target: doc.target == null ? "" : String(doc.target),
    status: doc.status == null ? null : String(doc.status),
    numeric: typeof doc.numeric === "number" && Number.isFinite(doc.numeric) ? doc.numeric : null,
    unit: doc.unit == null ? null : String(doc.unit),
    extra: doc.extra && typeof doc.extra === "object" ? doc.extra : null,
  });
  if (buffer.length >= MAX_BUFFER) {
    flushNow().catch(() => {});
  }

  // Additive: mirror host-level CPU / memory / disk samples into the SQLite
  // sidecar so there is a durable rolling history even after a restart. We
  // only emit sparse rows here (one of cpu/memory/disk populated per call) —
  // that's an intentional trade-off for keeping this hook non-intrusive; a
  // small roll-up can be done at read time. Any failure is swallowed.
  try {
    const target = doc.target == null ? "" : String(doc.target).toLowerCase();
    const numeric =
      typeof doc.numeric === "number" && Number.isFinite(doc.numeric) ? doc.numeric : null;
    if (numeric != null) {
      if (target === "cpu") sqliteInsertMetrics(numeric, null, null);
      else if (target === "memory" || target === "mem") sqliteInsertMetrics(null, numeric, null);
      else if (target === "disk" || target === "storage") sqliteInsertMetrics(null, null, numeric);
    }
  } catch (_) {
    // never fail the hot path on SQLite issues.
  }
}

async function flushNow() {
  if (buffer.length === 0) return;
  let client, index;
  try {
    client = getClient();
    index = getIndices().metrics;
  } catch (_) {
    return; // ES not ready yet; keep buffer for later
  }
  const batch = buffer;
  buffer = [];
  const body = [];
  for (const doc of batch) {
    body.push({ index: { _index: index } });
    body.push(doc);
  }
  try {
    const res = await client.bulk({ body, refresh: false });
    if (res?.errors) {
      const failures = (res.items || []).filter((x) => x?.index?.error).length;
      if (failures > 0) {
        console.warn(` Metric bulk write had ${failures} failures`);
      }
    }
  } catch (err) {
    console.warn(" Metric bulk write failed:", err.message);
    // Put back up to 1000 items so we don't grow unboundedly on a long outage.
    if (buffer.length < 1000) {
      buffer = batch.slice(-1000).concat(buffer);
    }
  }
}

export function startMetricsFlushLoop() {
  if (flushTimer) return;
  const ms = getEsConfig()?.metricsFlushMs || 5000;
  flushTimer = setInterval(() => {
    flushNow().catch(() => {});
  }, ms);
}

export function stopMetricsFlushLoop() {
  if (flushTimer) clearInterval(flushTimer);
  flushTimer = null;
}

export async function forceFlushForShutdown() {
  await flushNow();
}
