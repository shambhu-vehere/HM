/**
 * SQLite sidecar for metric + alert persistence.
 *
 * Non-intrusive: this module is additive. The rest of the backend keeps
 * reading/writing through the in-memory ES stub (see utils/esClient.js).
 * Every call here is wrapped in try/catch and guaranteed to never throw
 * into a hot path — failures degrade silently and log once.
 *
 * Environment:
 *   RESET_DB_ON_START=1 | true  -> delete the DB file on startup (fresh start)
 *   VEHERE_BACKEND_DIR          -> overrides the data directory
 *
 * Schema:
 *   metrics(id, ts, cpu, memory, disk)
 *   alerts (id, ts, type, message, severity)
 *   systems(id, name UNIQUE, label, created_at)
 */
// IMPORTANT: the preload side-effect module MUST be imported before "sqlite3"
// so the patched `bindings` cache entry is in place before sqlite3's internal
// `require('bindings')('node_sqlite3.node')` runs. See
// ./_preloadSqlite3Binding.js for the full explanation.
import "./_preloadSqlite3Binding.js";

import fs from "fs";
import os from "os";
import path from "path";
import sqlite3pkg from "sqlite3";

const sqlite3 = sqlite3pkg.verbose ? sqlite3pkg.verbose() : sqlite3pkg;

const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR
  ? path.resolve(process.env.VEHERE_BACKEND_DIR)
  : process.cwd();
const DATA_DIR = path.join(runtimeBackendDir, "data");
const DB_FILE = path.join(DATA_DIR, "monitor.db");

let db = null;
let initFailed = false;

function shouldReset() {
  const v = String(process.env.RESET_DB_ON_START ?? "").toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

function closeIfOpen() {
  return new Promise((resolve) => {
    if (!db) return resolve();
    try {
      db.close(() => resolve());
    } catch {
      resolve();
    }
    db = null;
  });
}

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    if (!db) return reject(new Error("monitor.db not initialized"));
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    if (!db) return reject(new Error("monitor.db not initialized"));
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
}

/**
 * Open (or recreate) backend/data/monitor.db and ensure the schema exists.
 * Safe to call multiple times; subsequent calls are no-ops.
 * Never throws — returns true on success, false on failure (caller continues).
 */
export async function initDB() {
  if (db) return true;
  if (initFailed) return false;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }

    if (shouldReset() && fs.existsSync(DB_FILE)) {
      await closeIfOpen();
      try {
        fs.unlinkSync(DB_FILE);
        console.log(" monitor.db: RESET_DB_ON_START was set, deleted existing file.");
      } catch (err) {
        console.warn(" monitor.db: could not delete existing file:", err.message);
      }
    }

    await new Promise((resolve, reject) => {
      db = new sqlite3.Database(DB_FILE, (err) => (err ? reject(err) : resolve()));
    });

    await run(
      `CREATE TABLE IF NOT EXISTS metrics (
         id     INTEGER PRIMARY KEY AUTOINCREMENT,
         ts     TEXT    NOT NULL,
         cpu    REAL,
         memory REAL,
         disk   REAL
       )`
    );
    await run(
      `CREATE TABLE IF NOT EXISTS alerts (
         id       INTEGER PRIMARY KEY AUTOINCREMENT,
         ts       TEXT    NOT NULL,
         type     TEXT,
         message  TEXT,
         severity TEXT
       )`
    );
    await run(
      `CREATE TABLE IF NOT EXISTS systems (
         id         INTEGER PRIMARY KEY AUTOINCREMENT,
         name       TEXT    NOT NULL UNIQUE,
         label      TEXT,
         created_at TEXT    NOT NULL
       )`
    );
    // Cheap filters for the two read patterns we care about.
    await run(`CREATE INDEX IF NOT EXISTS idx_metrics_ts ON metrics(ts)`);
    await run(`CREATE INDEX IF NOT EXISTS idx_alerts_ts  ON alerts(ts)`);

    console.log(` monitor.db ready at ${DB_FILE}`);
    return true;
  } catch (err) {
    initFailed = true;
    console.warn(` monitor.db init failed (${err.message}). SQLite sidecar disabled.`);
    db = null;
    return false;
  }
}

/**
 * Append one metric row. Silently no-ops if the DB failed to initialize.
 * Values may be null/undefined; only numeric values are stored.
 */
export function insertMetrics(cpu, memory, disk) {
  if (!db) return;
  try {
    const toNum = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    db.run(
      `INSERT INTO metrics (ts, cpu, memory, disk) VALUES (?, ?, ?, ?)`,
      [new Date().toISOString(), toNum(cpu), toNum(memory), toNum(disk)],
      (err) => {
        if (err) console.warn(" monitor.db insertMetrics failed:", err.message);
      }
    );
  } catch (err) {
    console.warn(" monitor.db insertMetrics threw:", err.message);
  }
}

/**
 * Append one alert row. Silently no-ops if the DB failed to initialize.
 */
export function insertAlert(type, message, severity) {
  if (!db) return;
  try {
    db.run(
      `INSERT INTO alerts (ts, type, message, severity) VALUES (?, ?, ?, ?)`,
      [
        new Date().toISOString(),
        type == null ? null : String(type),
        message == null ? null : String(message),
        severity == null ? null : String(severity),
      ],
      (err) => {
        if (err) console.warn(" monitor.db insertAlert failed:", err.message);
      }
    );
  } catch (err) {
    console.warn(" monitor.db insertAlert threw:", err.message);
  }
}

/**
 * Read the N most recent alerts (newest first). Returns [] on failure.
 */
export async function getRecentAlerts(limit = 50) {
  if (!db) return [];
  const n = Math.max(1, Math.min(10000, Number(limit) || 50));
  try {
    const rows = await all(
      `SELECT id, ts, type, message, severity
         FROM alerts
        ORDER BY id DESC
        LIMIT ?`,
      [n]
    );
    return rows;
  } catch (err) {
    console.warn(" monitor.db getRecentAlerts failed:", err.message);
    return [];
  }
}

/**
 * Graceful shutdown helper (optional). Closes the DB connection.
 */
export async function closeDB() {
  stopHostMetricsLoop();
  await closeIfOpen();
}

// --- Periodic local-host sampler -------------------------------------------
//
// Samples cpu (percent, from load average normalized by core count), memory
// (percent used) and disk (percent used of the drive the DB lives on) every
// `intervalMs` and inserts one row into `metrics` — so there is always a
// durable host-level time series even when no switches/devices are configured.
//
// Uses only Node built-ins (os, fs.statfs). `fs.statfs` is available on
// Node 18.15+ / 20+. If it throws, disk is recorded as null and the other
// two values still go in.

let hostLoopTimer = null;
let lastCpu = null; // { idle, total } from previous sample

function sampleCpuPercent() {
  const cpus = os.cpus() || [];
  if (cpus.length === 0) return null;
  let idle = 0;
  let total = 0;
  for (const c of cpus) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  const prev = lastCpu;
  lastCpu = { idle, total };
  if (!prev) return null; // need two samples to compute a delta
  const dIdle = idle - prev.idle;
  const dTotal = total - prev.total;
  if (dTotal <= 0) return null;
  const used = 1 - dIdle / dTotal;
  return Math.max(0, Math.min(100, used * 100));
}

function sampleMemoryPercent() {
  const total = os.totalmem();
  const free = os.freemem();
  if (!total || total <= 0) return null;
  return Math.max(0, Math.min(100, ((total - free) / total) * 100));
}

function sampleDiskPercent() {
  try {
    if (typeof fs.statfsSync !== "function") return null;
    const target = fs.existsSync(DATA_DIR) ? DATA_DIR : runtimeBackendDir;
    const s = fs.statfsSync(target);
    const total = Number(s.blocks) * Number(s.bsize);
    const free = Number(s.bavail) * Number(s.bsize);
    if (!total || total <= 0) return null;
    return Math.max(0, Math.min(100, ((total - free) / total) * 100));
  } catch {
    return null;
  }
}

/**
 * Start a periodic host sampler. Safe to call more than once — subsequent
 * calls are no-ops. Default interval: 15 seconds.
 */
export function startHostMetricsLoop(intervalMs = 15000) {
  if (hostLoopTimer) return;
  // Prime the CPU delta so the first real sample (after intervalMs) already
  // has two data points to diff against.
  sampleCpuPercent();
  hostLoopTimer = setInterval(() => {
    try {
      const cpu = sampleCpuPercent();
      const mem = sampleMemoryPercent();
      const disk = sampleDiskPercent();
      if (cpu == null && mem == null && disk == null) return;
      insertMetrics(
        cpu == null ? null : Math.round(cpu * 100) / 100,
        mem == null ? null : Math.round(mem * 100) / 100,
        disk == null ? null : Math.round(disk * 100) / 100
      );
    } catch (err) {
      // never escape the timer
      console.warn(" host metrics sampler skipped:", err.message);
    }
  }, Math.max(1000, Number(intervalMs) || 15000));
  if (hostLoopTimer.unref) hostLoopTimer.unref();
}

export function stopHostMetricsLoop() {
  if (hostLoopTimer) {
    clearInterval(hostLoopTimer);
    hostLoopTimer = null;
  }
}
