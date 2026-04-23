/**
 * Index bootstrapper + client accessor — STUB-ONLY.
 *
 * Historically this module spoke to a real Elasticsearch cluster. The real
 * client has been removed; the backend now always uses the in-memory stub in
 * `esStubClient.js`. The public surface (`initElasticsearch`, `getClient`,
 * `getIndices`, `getEsConfig`, `getIndexNames`, `runRetentionCleanup`) is
 * preserved so every caller keeps working unchanged.
 *
 * Data stored through this stub is ephemeral — it resets on every restart.
 * Durable storage for metrics and alerts is handled by the SQLite sidecar in
 * `backend/database/db.js`.
 *
 * Only a handful of knobs from config.yml -> elasticsearch are still read:
 *   - index_prefix             (namespacing for in-memory indices)
 *   - metrics_flush_interval_ms (used by metricsLogger flush cadence)
 *   - metrics_retention_days   (used by runRetentionCleanup against the stub)
 *   - events_retention_days    (used by runRetentionCleanup against the stub)
 */
import { ensureAlarmPrefsIndex } from "./alarmPreferences.js";
import { ensureRolesIndex, seedSystemRoles } from "./roleStore.js";
import { createStubClient } from "./esStubClient.js";

const DEFAULT_PREFIX = "vehere";

let client = null;
let indices = null;
let esConfig = null;

/**
 * Returns the index names we manage. All are prefixed so multiple instances
 * can share one logical namespace.
 */
export function getIndexNames(prefix = DEFAULT_PREFIX) {
  return {
    users: `${prefix}-users`,
    audit: `${prefix}-audit`,
    events: `${prefix}-events`,
    metrics: `${prefix}-metrics`,
  };
}

function buildEsConfig(appConfig) {
  const es = appConfig?.elasticsearch || {};
  const prefix = es.index_prefix || DEFAULT_PREFIX;
  const metricsFlushMs =
    Number(es.metrics_flush_interval_ms) > 0 ? Number(es.metrics_flush_interval_ms) : 5000;
  const metricsRetentionDays =
    Number(es.metrics_retention_days) >= 0 ? Number(es.metrics_retention_days) : 14;
  const eventsRetentionDays =
    Number(es.events_retention_days) >= 0 ? Number(es.events_retention_days) : 90;

  return {
    prefix,
    metricsFlushMs,
    metricsRetentionDays,
    eventsRetentionDays,
  };
}

/**
 * Boot the in-memory stub, create the logical indices and seed system roles.
 * Returns the same shape the old real-ES path returned so callers don't care.
 */
export async function initElasticsearch(appConfig) {
  esConfig = buildEsConfig(appConfig);
  indices = getIndexNames(esConfig.prefix);

  console.log(
    " Starting backend against in-memory data store (no Elasticsearch).\n" +
      "   Admin login: admin / 123. Non-durable data resets on restart;\n" +
      "   durable metrics/alerts are persisted to backend/data/monitor.db."
  );
  client = createStubClient(indices);
  await bootstrapIndices();
  return { client, indices, config: esConfig };
}

export function getClient() {
  if (!client) throw new Error("Data client not initialized. Call initElasticsearch() at startup.");
  return client;
}
export function getIndices() {
  if (!indices) throw new Error("Indices not initialized. Call initElasticsearch() at startup.");
  return indices;
}
export function getEsConfig() {
  return esConfig;
}

/**
 * Create the four logical indices the first time, seed roles + alarm prefs.
 * Subsequent boots are no-ops because the stub's `indices.exists` reports
 * an already-created index on re-entry inside the same process.
 */
async function bootstrapIndices() {
  for (const name of Object.values(indices)) {
    const exists = await client.indices.exists({ index: name });
    if (!exists) {
      await client.indices.create({ index: name });
    }
  }
  await ensureAlarmPrefsIndex();
  await ensureRolesIndex();
  // System roles are seeded every boot so a fresh install always has sane
  // defaults regardless of whether the stub was wiped on restart.
  await seedSystemRoles();
}

/**
 * Housekeeping: delete-by-query old docs for events/metrics based on configured
 * retention. Runs against the in-memory stub; cheap to call hourly.
 */
export async function runRetentionCleanup() {
  if (!client || !indices || !esConfig) return;
  try {
    if (esConfig.metricsRetentionDays > 0) {
      const cutoff = `now-${esConfig.metricsRetentionDays}d/d`;
      await client.deleteByQuery({
        index: indices.metrics,
        conflicts: "proceed",
        query: { range: { "@timestamp": { lt: cutoff } } },
      });
    }
    if (esConfig.eventsRetentionDays > 0) {
      const cutoff = `now-${esConfig.eventsRetentionDays}d/d`;
      // Only prune info-level events here. Alarm-class events (severity
      // warning|critical) are managed by `cleanupOldAlarms()` in
      // `alarmPreferences.js`, which honors the effective per-user retention.
      await client.deleteByQuery({
        index: indices.events,
        conflicts: "proceed",
        query: {
          bool: {
            must: [{ range: { "@timestamp": { lt: cutoff } } }],
            must_not: [{ terms: { severity: ["warning", "critical"] } }],
          },
        },
      });
    }
  } catch (err) {
    console.warn(" Retention cleanup error:", err?.message || err);
  }
}
