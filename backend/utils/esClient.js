/**
 * Elasticsearch client + index bootstrapper.
 *
 * All audit, event, user and metric data is stored in a local Elasticsearch
 * cluster. The `config.yml` -> `elasticsearch:` section provides connection
 * info; alternatively ES_URL / ES_USERNAME / ES_PASSWORD env vars override.
 *
 * The installer installs ES as a Windows Service. For development, run ES
 * locally and point `elasticsearch.node` at it.
 *
 * Required: backend fails fast on boot if ES cannot be reached.
 */
import fs from "fs";
import path from "path";
import { Client } from "@elastic/elasticsearch";
import { ensureAlarmPrefsIndex } from "./alarmPreferences.js";
import { ensureRolesIndex, seedSystemRoles } from "./roleStore.js";
import { createStubClient } from "./esStubClient.js";

/**
 * When `VEHERE_SKIP_ES=1` (or `true`) is set, the backend boots against an
 * in-memory stub client instead of a real ES cluster. This exists only for
 * local demos / design review — the stub holds all data in process memory
 * and resets on restart.
 */
const SKIP_ES =
  String(process.env.VEHERE_SKIP_ES ?? "").toLowerCase() === "1" ||
  String(process.env.VEHERE_SKIP_ES ?? "").toLowerCase() === "true";

const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR
  ? path.resolve(process.env.VEHERE_BACKEND_DIR)
  : process.cwd();

const DEFAULT_PREFIX = "vehere";

let client = null;
let indices = null;
let esConfig = null;

/**
 * Returns the index names we manage. All are prefixed so multiple instances
 * can share a cluster.
 */
export function getIndexNames(prefix = DEFAULT_PREFIX) {
  return {
    users: `${prefix}-users`,
    audit: `${prefix}-audit`,
    events: `${prefix}-events`,
    metrics: `${prefix}-metrics`,
  };
}

function readEsPasswordFile() {
  try {
    const p = path.join(runtimeBackendDir, "data", ".es-password");
    if (fs.existsSync(p)) {
      const v = fs.readFileSync(p, "utf-8").trim();
      return v || null;
    }
  } catch (_) {}
  return null;
}

/**
 * Build connection config from config.yml -> elasticsearch + env vars.
 * Env vars win so the installer can override without editing config.yml.
 */
function buildEsConfig(appConfig) {
  const es = appConfig?.elasticsearch || {};
  const node = process.env.ES_URL || es.node || "http://127.0.0.1:9200";
  const username = process.env.ES_USERNAME || es.username || "elastic";
  const password =
    process.env.ES_PASSWORD ||
    es.password ||
    readEsPasswordFile() ||
    "";
  const caFingerprint = process.env.ES_CA_FINGERPRINT || es.ca_fingerprint || "";
  const prefix = es.index_prefix || DEFAULT_PREFIX;
  const startupTimeoutSec = Number(es.startup_timeout_seconds) > 0 ? Number(es.startup_timeout_seconds) : 120;
  const metricsFlushMs = Number(es.metrics_flush_interval_ms) > 0 ? Number(es.metrics_flush_interval_ms) : 5000;
  const metricsRetentionDays = Number(es.metrics_retention_days) >= 0 ? Number(es.metrics_retention_days) : 14;
  const eventsRetentionDays = Number(es.events_retention_days) >= 0 ? Number(es.events_retention_days) : 90;

  return {
    node,
    username,
    password,
    caFingerprint,
    prefix,
    startupTimeoutSec,
    metricsFlushMs,
    metricsRetentionDays,
    eventsRetentionDays,
  };
}

/**
 * Connect to ES with startup retries. Resolves when ES responds to ping or
 * rejects if the startup window expires. This is intentionally fail-fast:
 * the user chose "ES required" for the deployment model.
 */
export async function initElasticsearch(appConfig) {
  esConfig = buildEsConfig(appConfig);
  indices = getIndexNames(esConfig.prefix);

  if (SKIP_ES) {
    console.log(
      ` VEHERE_SKIP_ES is set — starting backend against an in-memory stub client (no Elasticsearch).\n` +
      `   Admin login: admin / 123. All data is held in memory and resets on restart.`
    );
    client = createStubClient(indices);
    await bootstrapIndices();
    return { client, indices, config: esConfig };
  }

  const clientOpts = {
    node: esConfig.node,
  };
  if (esConfig.username && esConfig.password) {
    clientOpts.auth = { username: esConfig.username, password: esConfig.password };
  }
  if (esConfig.caFingerprint) {
    clientOpts.caFingerprint = esConfig.caFingerprint;
    clientOpts.tls = { rejectUnauthorized: false };
  }
  client = new Client(clientOpts);

  const deadline = Date.now() + esConfig.startupTimeoutSec * 1000;
  let lastErr = null;
  let attempt = 0;
  while (Date.now() < deadline) {
    attempt++;
    try {
      const info = await client.info();
      const version = info?.version?.number || "unknown";
      console.log(` Elasticsearch connected at ${esConfig.node} (v${version}) after ${attempt} attempt(s)`);
      await bootstrapIndices();
      return { client, indices, config: esConfig };
    } catch (err) {
      lastErr = err;
      const msg = err?.message || String(err);
      // 401 = wrong creds; don't spam retries, fail immediately
      if (err?.meta?.statusCode === 401) {
        throw new Error(
          `Elasticsearch rejected credentials for user "${esConfig.username}". ` +
          `Set the correct password in config.yml (elasticsearch.password), in ${path.join(runtimeBackendDir, "data", ".es-password")}, or ES_PASSWORD env. Underlying error: ${msg}`
        );
      }
      if (attempt === 1 || attempt % 5 === 0) {
        console.log(` Waiting for Elasticsearch at ${esConfig.node}... (${msg})`);
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error(
    `Elasticsearch at ${esConfig.node} did not become reachable within ${esConfig.startupTimeoutSec}s. ` +
    `Start the Elasticsearch service (installer) or run it locally for development. Last error: ${lastErr?.message || "unknown"}`
  );
}

export function getClient() {
  if (!client) throw new Error("Elasticsearch client not initialized. Call initElasticsearch() at startup.");
  return client;
}
export function getIndices() {
  if (!indices) throw new Error("Elasticsearch indices not initialized. Call initElasticsearch() at startup.");
  return indices;
}
export function getEsConfig() {
  return esConfig;
}

/**
 * Create the four indices with a minimal, explicit mapping the first time.
 * Subsequent boots are no-ops.
 */
async function bootstrapIndices() {
  const mappings = {
    [indices.users]: {
      properties: {
        username: { type: "keyword" },
        passwordEnc: { type: "keyword", index: false },
        role: { type: "keyword" },
        createdAt: { type: "date" },
        updatedAt: { type: "date" },
      },
    },
    [indices.audit]: {
      properties: {
        "@timestamp": { type: "date" },
        userId: { type: "keyword" },
        action: { type: "keyword" },
        details: { type: "text" },
      },
    },
    [indices.events]: {
      properties: {
        "@timestamp": { type: "date" },
        category: { type: "keyword" }, // service | device | switch | switch_port | probe | mt
        severity: { type: "keyword" }, // info | warning | critical
        source: { type: "keyword" }, // host/ip/id
        target: { type: "keyword" }, // sub-target e.g. service name or port
        title: { type: "text" },
        details: { type: "text" },
        fromStatus: { type: "keyword" },
        toStatus: { type: "keyword" },
      },
    },
    [indices.metrics]: {
      properties: {
        "@timestamp": { type: "date" },
        type: { type: "keyword" }, // probe | mt | device | switch | switch_port
        source: { type: "keyword" }, // host/id
        target: { type: "keyword" }, // sensor name or port name
        status: { type: "keyword" },
        numeric: { type: "double" },
        unit: { type: "keyword" },
        extra: { type: "object", enabled: true, dynamic: true },
      },
    },
  };

  for (const [name, mapping] of Object.entries(mappings)) {
    const exists = await client.indices.exists({ index: name });
    if (!exists) {
      await client.indices.create({
        index: name,
        settings: { number_of_shards: 1, number_of_replicas: 0 },
        mappings: mapping,
      });
      console.log(` Created Elasticsearch index: ${name}`);
    }
  }
  // Auxiliary indices managed by feature modules.
  await ensureAlarmPrefsIndex();
  await ensureRolesIndex();
  // System roles are seeded every boot so a fresh install (or SKIP_ES
  // in-memory store) always has sane defaults.
  await seedSystemRoles();
}

/**
 * Housekeeping: delete-by-query old docs for events/metrics based on configured
 * retention. Cheap to run hourly.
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
      // `alarmPreferences.js`, which honors the effective per-user
      // retention window.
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
    console.warn(" ES retention cleanup error:", err?.message || err);
  }
}
