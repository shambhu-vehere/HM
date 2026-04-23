/**
 * Per-user alarm preferences in Elasticsearch (index: `<prefix>-alarm-prefs`).
 *
 * Alarms in this application are events whose severity is `warning` or
 * `critical` (emitted via `eventLogger.js`). The underlying data lives in the
 * `<prefix>-events` index; alarm preferences are an auxiliary per-user config
 * layer on top.
 *
 * Each user may define:
 *   - retentionDays: how many days to keep alarms for that user's tenancy.
 *     Because alarms are stored in a single shared index, the effective
 *     retention applied during cleanup is the MAX of every user's
 *     `retentionDays` plus the deployment default (from config.yml). This
 *     ensures no user's required window is silently truncated.
 *   - defaultViewDays: UI default time window when opening the Alarms tab.
 *   - minSeverity: "warning" | "critical" — filters what the user sees.
 *
 * The file is intentionally small and mirrors the `auditLogger` style: a
 * configureX() at boot reads global defaults from `config.yml`; everything
 * else reads/writes against ES.
 */
import { getClient, getIndices, getEsConfig } from "./esClient.js";

const DEFAULT_PREFS = {
  retentionDays: 30,
  defaultViewDays: 7,
  minSeverity: "warning",
};

let DEFAULT_RETENTION_DAYS = 30;
let DEFAULT_VIEW_DAYS = 7;
let DEFAULT_MIN_SEVERITY = "warning";

/**
 * Read `alarms:` section of config.yml (loaded by index.js) and apply
 * deployment-wide defaults. Called once at startup.
 */
export function configureAlarms(appConfig) {
  const a = appConfig?.alarms || {};
  if (a.default_retention_days != null) {
    DEFAULT_RETENTION_DAYS = Math.max(1, Number(a.default_retention_days) || 30);
  }
  if (a.default_view_days != null) {
    DEFAULT_VIEW_DAYS = Math.max(1, Number(a.default_view_days) || 7);
  }
  if (a.default_min_severity) {
    const s = String(a.default_min_severity).toLowerCase();
    if (s === "warning" || s === "critical") DEFAULT_MIN_SEVERITY = s;
  }
  DEFAULT_PREFS.retentionDays = DEFAULT_RETENTION_DAYS;
  DEFAULT_PREFS.defaultViewDays = DEFAULT_VIEW_DAYS;
  DEFAULT_PREFS.minSeverity = DEFAULT_MIN_SEVERITY;
  return { ...DEFAULT_PREFS };
}

/** Preferences index name (derived from the configured ES prefix). */
function getPrefsIndex() {
  const { prefix } = getEsConfig() || { prefix: "vehere" };
  return `${prefix}-alarm-prefs`;
}

/** Create the preferences index (idempotent). Called from esClient bootstrap. */
export async function ensureAlarmPrefsIndex() {
  try {
    const client = getClient();
    const index = getPrefsIndex();
    const exists = await client.indices.exists({ index });
    if (!exists) {
      await client.indices.create({
        index,
        settings: { number_of_shards: 1, number_of_replicas: 0 },
        mappings: {
          properties: {
            username: { type: "keyword" },
            retentionDays: { type: "integer" },
            defaultViewDays: { type: "integer" },
            minSeverity: { type: "keyword" },
            updatedAt: { type: "date" },
          },
        },
      });
      console.log(` Created Elasticsearch index: ${index}`);
    }
  } catch (err) {
    console.warn(" ensureAlarmPrefsIndex failed:", err?.message || err);
  }
}

function normalizePrefs(doc) {
  return {
    retentionDays: clampDays(doc?.retentionDays, DEFAULT_RETENTION_DAYS),
    defaultViewDays: clampDays(doc?.defaultViewDays, DEFAULT_VIEW_DAYS),
    minSeverity:
      doc?.minSeverity && ["warning", "critical"].includes(String(doc.minSeverity).toLowerCase())
        ? String(doc.minSeverity).toLowerCase()
        : DEFAULT_MIN_SEVERITY,
  };
}

function clampDays(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  // Clamp to a sane range: 1 day .. ~5 years.
  return Math.max(1, Math.min(1825, Math.floor(n)));
}

/**
 * Load preferences for a specific user. Missing docs resolve to deployment
 * defaults so the UI always has a usable value.
 */
export async function getUserPreferences(username) {
  const u = String(username || "").trim();
  if (!u) return { username: "", ...DEFAULT_PREFS };
  try {
    const client = getClient();
    const index = getPrefsIndex();
    const res = await client.get({ index, id: u }).catch((err) => {
      if (err?.meta?.statusCode === 404) return null;
      throw err;
    });
    if (!res?._source) return { username: u, ...DEFAULT_PREFS };
    return { username: u, ...normalizePrefs(res._source) };
  } catch (err) {
    console.warn(" getUserPreferences failed:", err?.message || err);
    return { username: u, ...DEFAULT_PREFS };
  }
}

/**
 * Upsert preferences for a user. Any missing field is filled with defaults.
 */
export async function setUserPreferences(username, incoming) {
  const u = String(username || "").trim();
  if (!u) throw new Error("username required");
  const merged = normalizePrefs({ ...DEFAULT_PREFS, ...(incoming || {}) });
  const doc = {
    username: u,
    ...merged,
    updatedAt: new Date().toISOString(),
  };
  const client = getClient();
  const index = getPrefsIndex();
  await client.index({ index, id: u, document: doc, refresh: "wait_for" });
  return { username: u, ...merged };
}

/**
 * List every user's preferences; used both by the Alarms config endpoint and
 * by the retention cleanup sweep to compute effective max retention.
 */
export async function listAllPreferences() {
  try {
    const client = getClient();
    const index = getPrefsIndex();
    const res = await client.search({
      index,
      size: 10000,
      sort: [{ username: "asc" }],
    });
    return (res?.hits?.hits || []).map((h) => ({
      username: h._source.username,
      ...normalizePrefs(h._source),
      updatedAt: h._source.updatedAt,
    }));
  } catch (err) {
    if (err?.meta?.statusCode !== 404) {
      console.warn(" listAllPreferences failed:", err?.message || err);
    }
    return [];
  }
}

/**
 * Effective retention is the largest window any user has requested, never
 * below the deployment default. The cleanup sweep uses this value so that
 * no user's required window is silently truncated.
 */
export async function getEffectiveRetentionDays() {
  const all = await listAllPreferences();
  let max = DEFAULT_RETENTION_DAYS;
  for (const p of all) {
    if (p.retentionDays > max) max = p.retentionDays;
  }
  return max;
}

export function getDefaults() {
  return { ...DEFAULT_PREFS };
}

/**
 * Delete alarm events (severity in warning|critical) older than the effective
 * retention window. Metric/info events are left to the events retention sweep
 * in `esClient.js`. Safe to call hourly.
 */
export async function cleanupOldAlarms() {
  try {
    const days = await getEffectiveRetentionDays();
    if (!days || days <= 0) return { deleted: 0, days };
    const client = getClient();
    const { events: index } = getIndices();
    const res = await client.deleteByQuery({
      index,
      conflicts: "proceed",
      query: {
        bool: {
          must: [
            { range: { "@timestamp": { lt: `now-${days}d/d` } } },
            { terms: { severity: ["warning", "critical"] } },
          ],
        },
      },
    });
    return { deleted: res?.deleted || 0, days };
  } catch (err) {
    if (err?.message) console.warn(" cleanupOldAlarms failed:", err.message);
    return { deleted: 0, error: err?.message };
  }
}
