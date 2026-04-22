/**
 * In-memory Elasticsearch stub — used ONLY when the environment variable
 * `VEHERE_SKIP_ES=1` is set. It lets the backend boot and the UI work end
 * to end without a running Elasticsearch cluster, for design review and
 * local demos. It is intentionally minimal:
 *
 *   - Data is held per index as a Map<id, _source>. Docs without an id
 *     get a random one. There is NO persistence; everything resets on
 *     restart.
 *   - The query language is a tiny subset of Elasticsearch's DSL that
 *     covers every shape the rest of this codebase actually sends:
 *       { range: { field: { gte, lte, lt, gt } } }
 *       { term:  { field: value } }
 *       { terms: { field: [values] } }
 *       { match_all: {} }
 *       { bool: { must: [...], must_not: [...] } }
 *   - `search` supports `size`, `sort` (single field asc/desc) and
 *     returns the same `{ hits: { hits: [{ _source, _id }] } }` shape.
 *   - `bulk` accepts index actions (`{ index: { _index, _id? } }` pairs).
 *   - `deleteByQuery` deletes matching docs and returns `{ deleted }`.
 *
 * Production code must NEVER see this stub — `getClient()` returns it only
 * when skip mode was requested at startup.
 */
import crypto from "crypto";
import { encryptPassword } from "./passwordEncryption.js";

const store = new Map(); // index -> Map<id, source>

function getIndexStore(index) {
  if (!store.has(index)) store.set(index, new Map());
  return store.get(index);
}

function newId() {
  return crypto.randomBytes(10).toString("hex");
}

/** Coerce lhs/rhs to comparable values. Dates > numbers > strings. */
function cmp(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  const da = Date.parse(a);
  const db = Date.parse(b);
  if (!Number.isNaN(da) && !Number.isNaN(db)) return da - db;
  const na = Number(a);
  const nb = Number(b);
  if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
  return String(a).localeCompare(String(b));
}

/**
 * Elasticsearch treats `now-Nd/d` as a relative date expression. The only
 * form the codebase sends is `now-<days>d/d`; we resolve it to an ISO
 * timestamp `days` ago so range comparisons work against document dates.
 */
function resolveEsDate(value) {
  if (typeof value !== "string") return value;
  const m = value.match(/^now(?:-(\d+)d)?(?:\/d)?$/);
  if (!m) return value;
  const days = m[1] ? Number(m[1]) : 0;
  const d = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

function matchRange(doc, clause) {
  const field = Object.keys(clause)[0];
  const cfg = clause[field] || {};
  const v = doc[field];
  if (v == null) return false;
  if (cfg.gte != null && cmp(v, resolveEsDate(cfg.gte)) < 0) return false;
  if (cfg.gt != null && cmp(v, resolveEsDate(cfg.gt)) <= 0) return false;
  if (cfg.lte != null && cmp(v, resolveEsDate(cfg.lte)) > 0) return false;
  if (cfg.lt != null && cmp(v, resolveEsDate(cfg.lt)) >= 0) return false;
  return true;
}

function matchTerm(doc, clause) {
  const field = Object.keys(clause)[0];
  return String(doc[field] ?? "") === String(clause[field] ?? "");
}

function matchTerms(doc, clause) {
  const field = Object.keys(clause)[0];
  const values = (clause[field] || []).map((v) => String(v));
  return values.includes(String(doc[field] ?? ""));
}

function matchClause(doc, clause) {
  if (!clause || typeof clause !== "object") return true;
  if (clause.match_all) return true;
  if (clause.range) return matchRange(doc, clause.range);
  if (clause.term) return matchTerm(doc, clause.term);
  if (clause.terms) return matchTerms(doc, clause.terms);
  if (clause.bool) {
    const { must = [], must_not = [], should = [], filter = [] } = clause.bool;
    for (const c of must) if (!matchClause(doc, c)) return false;
    for (const c of filter) if (!matchClause(doc, c)) return false;
    for (const c of must_not) if (matchClause(doc, c)) return false;
    if (should.length) {
      let any = false;
      for (const c of should) if (matchClause(doc, c)) { any = true; break; }
      if (!any) return false;
    }
    return true;
  }
  return true;
}

function runSearch(index, { query, size = 10, sort }) {
  const m = getIndexStore(index);
  let rows = [...m.entries()].map(([id, source]) => ({ _id: id, _source: source }));
  if (query) rows = rows.filter((r) => matchClause(r._source, query));
  if (Array.isArray(sort) && sort[0]) {
    const firstSort = sort[0];
    const field = typeof firstSort === "string" ? firstSort : Object.keys(firstSort)[0];
    const dir = typeof firstSort === "string"
      ? "asc"
      : (firstSort[field]?.order || firstSort[field] || "asc");
    rows.sort((a, b) => {
      const r = cmp(a._source[field], b._source[field]);
      return dir === "desc" ? -r : r;
    });
  }
  const capped = rows.slice(0, Math.max(0, Number(size) || 0));
  return { hits: { total: { value: rows.length }, hits: capped } };
}

function seedFakeAlarms(eventsIndex) {
  const store = getIndexStore(eventsIndex);
  const now = Date.now();
  const sources = ["10.0.0.12", "10.0.0.14", "10.0.0.21", "10.0.0.25", "10.0.1.8"];
  const seeds = [
    { offset: 0.02, category: "probe", severity: "critical", target: "reachability", title: "Probe 10.0.0.12 -> Inactive", from: "Active", to: "Inactive" },
    { offset: 0.12, category: "service", severity: "critical", target: "logstash", title: "10.0.0.14 / logstash -> Inactive", from: "Active", to: "Inactive" },
    { offset: 0.33, category: "mt", severity: "warning", target: "reachability", title: "MT 10.0.1.8 -> Degraded", from: "Active", to: "Degraded" },
    { offset: 0.5, category: "switch_port", severity: "warning", target: "Gi0/1", title: "Switch 10.0.0.21 port Gi0/1 -> Down", from: "Up", to: "Down" },
    { offset: 0.75, category: "probe", severity: "warning", target: "bandwidth", title: "Probe 10.0.0.25 bandwidth below threshold", from: "Active", to: "Active" },
    { offset: 1.1, category: "device", severity: "critical", target: "temperature", title: "Device 10.0.0.21 temperature alarm", from: "OK", to: "Critical" },
    { offset: 1.8, category: "service", severity: "warning", target: "behaviourprofiling", title: "10.0.0.14 / behaviourprofiling -> Inactive", from: "Active", to: "Inactive" },
    { offset: 2.6, category: "probe", severity: "critical", target: "reachability", title: "Probe 10.0.0.14 -> Inactive", from: "Active", to: "Inactive" },
    { offset: 3.4, category: "mt", severity: "warning", target: "logstash", title: "MT 10.0.0.25 / logstash -> Degraded", from: "Active", to: "Degraded" },
    { offset: 4.2, category: "switch_port", severity: "critical", target: "Gi0/5", title: "Switch 10.0.1.8 port Gi0/5 -> Down", from: "Up", to: "Down" },
    { offset: 5.6, category: "service", severity: "warning", target: "speechtotext.service", title: "10.0.0.21 / speechtotext -> Inactive", from: "Active", to: "Inactive" },
    { offset: 7.1, category: "probe", severity: "critical", target: "reachability", title: "Probe 10.0.0.25 -> Inactive", from: "Active", to: "Inactive" },
  ];
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i];
    const ts = new Date(now - s.offset * 60 * 60 * 1000).toISOString();
    const source = sources[i % sources.length];
    store.set(newId(), {
      "@timestamp": ts,
      category: s.category,
      severity: s.severity,
      source,
      target: s.target,
      title: s.title,
      details: `Demo alarm (no Elasticsearch) · seeded at boot · ${s.title}`,
      fromStatus: s.from,
      toStatus: s.to,
    });
  }
}

/**
 * Seed the audit index with a realistic mix of entries (login flow, user
 * CRUD, role edits) so the Audit Trail page has something to render on a
 * fresh boot in demo mode.
 */
function seedFakeAuditLogs(auditIndex) {
  const store = getIndexStore(auditIndex);
  const now = Date.now();
  const seeds = [
    { ago: 0.01, userId: "shambhu", action: "LOGIN", details: "success", ip: "10.1.3.1" },
    { ago: 0.02, userId: "shambhu", action: "LOGIN_FAIL", details: "invalid credentials", ip: "10.1.3.1" },
    { ago: 0.08, userId: "shambhu", action: "USER_UPDATE", details: "username=testuser role=Analyst", ip: "10.1.3.1" },
    { ago: 0.2, userId: "zuber", action: "USER_CREATE", details: "username=testuser role=Analyst", ip: "10.1.3.4" },
    { ago: 0.4, userId: "zuber", action: "ROLE_CREATE", details: "name=Alarm Reviewer", ip: "10.1.3.4" },
    { ago: 0.9, userId: "admin", action: "USER_RESET_PASSWORD", details: "prit", ip: "10.1.3.1" },
    { ago: 1.4, userId: "admin", action: "ROLE_UPDATE", details: "name=Analyst", ip: "10.1.3.1" },
    { ago: 2.1, userId: "saugata", action: "LOGIN", details: "success", ip: "10.1.3.7" },
    { ago: 3.6, userId: "nigam", action: "USER_DELETE", details: "olduser", ip: "10.1.3.9" },
    { ago: 8.0, userId: "jhilam", action: "LOGIN", details: "success", ip: "10.1.3.2" },
    { ago: 12.0, userId: "jhilam", action: "LOGIN_FAIL", details: "invalid credentials", ip: "10.1.3.2" },
  ];
  for (const s of seeds) {
    const ts = new Date(now - s.ago * 60 * 60 * 1000).toISOString();
    store.set(newId(), {
      "@timestamp": ts,
      userId: s.userId,
      action: s.action,
      details: s.details,
      clientIp: s.ip,
    });
  }
}

/**
 * Build the stub client. Indices argument is required so we can pre-seed
 * an admin user under the correct `<prefix>-users` index name.
 */
export function createStubClient(indices) {
  // Seed admin plus a handful of sample users that match the screenshot
  // in the RBAC spec (zuber, saugata, nigam, jhilam, prit, etc.). Every
  // account shares the password "123" in demo mode — a login banner in
  // the UI reminds reviewers of this.
  const users = getIndexStore(indices.users);
  const now = new Date().toISOString();
  const pwd = encryptPassword("123");
  const demoUsers = [
    { username: "admin", profileName: "System Administrator", role: "Admin", createdAt: "2026-01-10T09:00:00Z", createdBy: "system", updatedAt: now, updatedBy: "system" },
    { username: "testuser", profileName: "Test User", role: "Analyst", createdAt: "2026-04-21T07:02:36Z", createdBy: "zuber", updatedAt: "2026-04-21T08:30:00Z", updatedBy: "zuber" },
    { username: "zuber", profileName: "Zuber Khan", role: "Admin", createdAt: "2026-04-21T05:45:09Z", createdBy: "shambhu", updatedAt: "2026-04-21T06:12:43Z", updatedBy: "zuber" },
    { username: "saugata", profileName: "Saugata Das", role: "Admin", createdAt: "2026-04-21T05:28:04Z", createdBy: "admin", updatedAt: "2026-04-21T05:30:28Z", updatedBy: "saugata" },
    { username: "nigam", profileName: "Nigam Kumar", role: "Admin", createdAt: "2026-04-09T05:27:56Z", createdBy: "admin", updatedAt: "2026-04-12T04:19:41Z", updatedBy: "nigam" },
    { username: "jhilam", profileName: "Jhilam Roy", role: "Admin", createdAt: "2026-04-10T09:55:58Z", createdBy: "shambhu", updatedAt: "2026-04-10T09:49:37Z", updatedBy: "jhilam" },
    { username: "prit", profileName: "Prit Patel", role: "Admin", createdAt: "2026-04-09T05:25:34Z", createdBy: "admin", updatedAt: "2026-04-09T07:27:51Z", updatedBy: "prit" },
    { username: "shambhu", profileName: "Shambhu Mandal", role: "Admin", createdAt: "2026-04-08T10:02:11Z", createdBy: "admin", updatedAt: now, updatedBy: "shambhu" },
  ];
  for (const u of demoUsers) {
    users.set(u.username, { ...u, passwordEnc: pwd });
  }

  seedFakeAlarms(indices.events);
  seedFakeAuditLogs(indices.audit);

  const client = {
    async info() {
      return { name: "stub", version: { number: "demo-0.0.0" } };
    },
    async ping() {
      return true;
    },
    indices: {
      async exists({ index }) {
        return store.has(index);
      },
      async create({ index }) {
        getIndexStore(index);
        return { acknowledged: true };
      },
    },
    async count({ index }) {
      return { count: getIndexStore(index).size };
    },
    async get({ index, id }) {
      const m = getIndexStore(index);
      if (!m.has(id)) {
        const err = new Error("not_found");
        err.meta = { statusCode: 404 };
        throw err;
      }
      return { _id: id, _source: m.get(id), found: true };
    },
    async index({ index, id, document }) {
      const m = getIndexStore(index);
      const docId = id != null ? String(id) : newId();
      m.set(docId, document);
      return { _id: docId, result: "created" };
    },
    async update({ index, id, doc }) {
      const m = getIndexStore(index);
      const prev = m.get(id) || {};
      m.set(id, { ...prev, ...(doc || {}) });
      return { _id: id, result: "updated" };
    },
    async delete({ index, id }) {
      const m = getIndexStore(index);
      if (!m.has(id)) {
        const err = new Error("not_found");
        err.meta = { statusCode: 404 };
        throw err;
      }
      m.delete(id);
      return { _id: id, result: "deleted" };
    },
    async deleteByQuery({ index, query }) {
      const m = getIndexStore(index);
      let deleted = 0;
      for (const [id, source] of [...m.entries()]) {
        if (matchClause(source, query)) {
          m.delete(id);
          deleted++;
        }
      }
      return { deleted };
    },
    async search(params) {
      return runSearch(params.index, params);
    },
    async bulk({ body }) {
      const items = [];
      for (let i = 0; i < body.length; i += 2) {
        const action = body[i];
        const doc = body[i + 1];
        if (!action) continue;
        const op = Object.keys(action)[0]; // "index" / "create" / ...
        const target = action[op];
        const m = getIndexStore(target._index);
        const id = target._id != null ? String(target._id) : newId();
        m.set(id, doc);
        items.push({ [op]: { _id: id, status: 201 } });
      }
      return { errors: false, items };
    },
  };

  return client;
}
