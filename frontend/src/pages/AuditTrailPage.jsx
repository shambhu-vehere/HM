import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  HiArrowPath,
  HiMagnifyingGlass,
  HiArrowDownTray,
  HiChevronDown,
} from "react-icons/hi2";
import { useApiBaseUrl } from "../contexts/ApiConfigContext";
import { exportAuditToPdf, exportAuditToCsv } from "../utils/auditExport";

/* ─── helpers ──────────────────────────────────────────────────────────── */

const QUICK_RANGES = [
  { id: "1", label: "Last 1 day", days: 1 },
  { id: "7", label: "Last 7 days", days: 7 },
  { id: "30", label: "Last 30 days", days: 30 },
  { id: "90", label: "Last 90 days", days: 90 },
  { id: "custom", label: "Custom range" },
];

/** Format a Date as `YYYY-MM-DDTHH:mm` for <input type="datetime-local">. */
function toDatetimeLocal(d) {
  const t = new Date(d);
  const pad = (n) => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(
    t.getHours()
  )}:${pad(t.getMinutes())}`;
}

/**
 * Highlight every occurrence of `query` inside `text` by wrapping matches in
 * a styled <mark>. Case-insensitive, preserves the original text, and
 * escapes regex metacharacters in the query so the user can paste any
 * substring safely (including `.` and `?`).
 */
function Highlight({ text, query }) {
  const str = text == null ? "" : String(text);
  const q = query?.trim();
  if (!q) return <>{str}</>;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Splitting on a capturing group keeps the matched text interleaved with
  // the non-matching text, so we can walk the array and only wrap odd-index
  // parts (the captured matches).
  const parts = str.split(new RegExp(`(${escaped})`, "gi"));
  const lower = q.toLowerCase();
  return (
    <>
      {parts.map((part, i) =>
        part && part.toLowerCase() === lower ? (
          <mark
            key={i}
            className="rounded bg-amber-200/80 text-amber-950 px-0.5 dark:bg-amber-400/40 dark:text-amber-100"
          >
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  );
}

/**
 * Split an action constant like `CONFIG_DEVICES_UPDATE` into a
 * human-readable module bucket (`Configuration`). Ordered most-specific
 * first so longer prefixes (e.g. CONFIG_PROBE_METRICS_SCRIPTS) win over
 * their broader siblings.
 */
function deriveModule(action) {
  const a = String(action || "").toUpperCase();
  if (!a) return "System";
  if (a.startsWith("LOGIN") || a.startsWith("LOGOUT") || a.startsWith("AUTH"))
    return "User Authentication";
  if (a.startsWith("ROLE_")) return "Role Management";
  if (a.startsWith("USER_")) return "User Management";
  if (a.startsWith("ALARM")) return "Alarms";
  if (a.startsWith("CONFIG_DEVICES")) return "Devices";
  if (a.startsWith("CONFIG_SWITCHES")) return "Network Switches";
  if (a.startsWith("CONFIG_PROBES")) return "Probes";
  if (a.startsWith("CONFIG_PROBE_METRICS_SCRIPTS")) return "Probe Metrics Scripts";
  if (a.startsWith("CONFIG_MT_METRICS_SCRIPTS")) return "Message Transport Scripts";
  if (a.startsWith("CONFIG_MESSAGE_TRANSPORT") || a.startsWith("CONFIG_LOGSTASH"))
    return "Message Transport";
  if (a.startsWith("CONFIG_POLLING")) return "Polling Settings";
  if (a.startsWith("CONFIG_GRID_STYLE")) return "Grid Style";
  if (a.startsWith("CONFIG_AUDIT")) return "Audit Settings";
  if (a.startsWith("CONFIG")) return "Configuration";
  if (a.startsWith("SYSTEM_")) return "Systems";
  if (a.startsWith("DEVICE_")) return "Devices";
  if (a.startsWith("SWITCH_")) return "Network Switches";
  if (a.startsWith("PROBE_")) return "Probes";
  if (a.startsWith("REMOTE_FILE")) return "Remote File Editor";
  if (a.startsWith("IMPORTANT_SERVICES")) return "Important Services";
  if (a.startsWith("EVENT")) return "Events";
  if (a.startsWith("SERVER")) return "System";
  return "System";
}

/** Human-friendly event label for the action constant. */
function deriveEvent(action) {
  const a = String(action || "").toUpperCase();
  const map = {
    LOGIN: "User Authentication & Session Initiation.",
    LOGIN_FAIL: "User Authentication Failed.",
    LOGOUT: "User Logout.",
    USER_CREATE: "User Created.",
    USER_UPDATE: "User Updated.",
    USER_DELETE: "User Deleted.",
    USER_RESET_PASSWORD: "User Password Reset.",
    USER_CHANGE_PASSWORD: "Password Changed.",
    USER_UPDATE_PROFILE: "Profile Updated.",
    ROLE_CREATE: "Role Created.",
    ROLE_UPDATE: "Role Updated.",
    ROLE_DELETE: "Role Deleted.",
    ALARM_PREFS_UPDATE: "Alarm Preferences Updated.",
    ALARM_EXPORT: "Alarm Export Downloaded.",
    CONFIG_POLLING_UPDATE: "Polling Settings Updated.",
    CONFIG_GRID_STYLE_UPDATE: "Grid Style Updated.",
    CONFIG_AUDIT_UPDATE: "Audit Settings Updated.",
    CONFIG_MESSAGE_TRANSPORT_UPDATE: "Message Transport Hosts Updated.",
    CONFIG_PROBES_UPDATE: "Probes Updated.",
    CONFIG_PROBE_METRICS_SCRIPTS_UPDATE: "Probe Metrics Scripts Updated.",
    CONFIG_MT_METRICS_SCRIPTS_UPDATE: "Message Transport Scripts Updated.",
    CONFIG_DEVICES_UPDATE: "Devices Updated.",
    CONFIG_SWITCHES_UPDATE: "Network Switches Updated.",
    SYSTEM_CREATE: "System Created.",
    SYSTEM_UPDATE: "System Updated.",
    SYSTEM_DELETE: "System Deleted.",
    REMOTE_FILE_WRITE: "Remote File Saved.",
    IMPORTANT_SERVICES_UPDATE: "Important Services Updated.",
    SERVER_START: "System Boot.",
  };
  if (map[a]) return map[a];
  return a.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) + ".";
}

/** Human-friendly activity line. */
function deriveActivity(row) {
  const a = String(row.action || "").toUpperCase();
  const u = row.userId || "-";
  if (a === "LOGIN") return `User - ${u} - Login on Web UI.`;
  if (a === "LOGOUT") return `User - ${u} - Logout on Web UI.`;
  if (a === "LOGIN_FAIL") return row.details || "Invalid username or password";
  // Anything else: prefer the structured details the backend logged (they
  // contain the exact fields that changed); fall back to a generic label.
  return row.details || `Acted on ${a}`;
}

/** Format an ISO timestamp as "DD-MM-YYYY, HH:MM:SS". */
function formatTs(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}, ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** "just now", "2 minutes ago", "1 hour ago", etc. */
function timeAgo(date) {
  if (!date) return "-";
  const diff = Math.max(0, Date.now() - date.getTime());
  const s = Math.floor(diff / 1000);
  if (s < 30) return "just now";
  if (s < 60) return `${s} seconds ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/* ─── component ────────────────────────────────────────────────────────── */

export default function AuditTrailPage() {
  const apiBaseUrl = useApiBaseUrl();
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [rangeId, setRangeId] = useState("7");
  const [rangeMenuOpen, setRangeMenuOpen] = useState(false);
  const [customFrom, setCustomFrom] = useState(() =>
    toDatetimeLocal(Date.now() - 7 * 24 * 60 * 60 * 1000)
  );
  const [customTo, setCustomTo] = useState(() => toDatetimeLocal(Date.now()));
  const [search, setSearch] = useState("");
  const [lastRefreshed, setLastRefreshed] = useState(null);
  const [nowTick, setNowTick] = useState(Date.now());
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const rangeBtnRef = useRef(null);
  const exportBtnRef = useRef(null);

  const currentRange = QUICK_RANGES.find((r) => r.id === rangeId) || QUICK_RANGES[1];
  const isCustom = currentRange.id === "custom";

  /**
   * Fetch audit logs for a window. Custom range passes explicit ISO
   * boundaries; quick ranges pass `now - days` as the `from` and `now` as
   * the `to`. The server does the actual Elasticsearch range filter.
   */
  const fetchLogs = useCallback(
    async ({ fromIso, toIso }) => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ from: fromIso, to: toIso });
        const res = await fetch(`${apiBaseUrl}/audit-logs?${params}`);
        if (!res.ok) throw new Error("Failed to load audit logs");
        const data = await res.json();
        setLogs(Array.isArray(data) ? data : []);
        setError("");
        setLastRefreshed(new Date());
      } catch (err) {
        setError(err.message);
        setLogs([]);
      } finally {
        setLoading(false);
      }
    },
    [apiBaseUrl]
  );

  /** Quick ranges auto-fetch; custom requires an explicit Apply click. */
  useEffect(() => {
    if (isCustom) return;
    fetchLogs({
      fromIso: new Date(Date.now() - currentRange.days * 24 * 60 * 60 * 1000).toISOString(),
      toIso: new Date().toISOString(),
    });
  }, [fetchLogs, isCustom, currentRange.days]);

  const applyCustomRange = () => {
    if (!customFrom || !customTo) return;
    fetchLogs({
      fromIso: new Date(customFrom).toISOString(),
      toIso: new Date(customTo).toISOString(),
    });
  };

  // Keep the "just now / N minutes ago" hint fresh without refetching.
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);
  // `nowTick` is intentionally read only to force a re-render.
  void nowTick;

  // Close the range dropdown when the user clicks outside of it.
  useEffect(() => {
    if (!rangeMenuOpen) return;
    const onDocClick = (e) => {
      if (rangeBtnRef.current && !rangeBtnRef.current.contains(e.target)) {
        setRangeMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [rangeMenuOpen]);

  // Close the export dropdown on outside click.
  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDocClick = (e) => {
      if (exportBtnRef.current && !exportBtnRef.current.contains(e.target)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [exportMenuOpen]);

  /** Decorate raw audit rows with display-friendly fields. */
  const decorated = useMemo(
    () =>
      logs.map((r) => ({
        ...r,
        _time: formatTs(r.timestamp),
        _module: deriveModule(r.action),
        _event: deriveEvent(r.action),
        _activity: deriveActivity(r),
        _clientIp: r.clientIp || "-",
      })),
    [logs]
  );

  // Single global-search filter — matches any displayed field.
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return decorated;
    return decorated.filter((r) =>
      [r._time, r.userId, r._module, r._event, r._activity, r._clientIp]
        .some((v) => String(v || "").toLowerCase().includes(q))
    );
  }, [decorated, search]);

  // Most-recent first in the table.
  const sorted = useMemo(
    () => [...filtered].sort((a, b) => (b.timestamp || "").localeCompare(a.timestamp || "")),
    [filtered]
  );

  const handleReset = () => {
    setSearch("");
    setRangeId("7");
    setCustomFrom(toDatetimeLocal(Date.now() - 7 * 24 * 60 * 60 * 1000));
    setCustomTo(toDatetimeLocal(Date.now()));
    fetchLogs({
      fromIso: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString(),
      toIso: new Date().toISOString(),
    });
  };

  /**
   * Unified export handler — same shape as AlarmsPage so the two reports
   * feel like a matched pair. PDF uses the audit-grade report template in
   * `utils/auditExport.js`; CSV is a WYSIWYG dump of the currently
   * filtered / sorted rows.
   */
  const doExport = (kind) => {
    setExportMenuOpen(false);
    const periodFrom = isCustom
      ? new Date(customFrom).toISOString()
      : new Date(
          Date.now() - currentRange.days * 24 * 60 * 60 * 1000
        ).toISOString();
    const periodTo = isCustom
      ? new Date(customTo).toISOString()
      : new Date().toISOString();
    // Use the signed-in user as the attribution if we have one.
    let generatedBy = "";
    try {
      const u = JSON.parse(localStorage.getItem("currentUser") || "{}");
      generatedBy = u?.username || "";
    } catch {
      /* ignore */
    }
    const payload = {
      rows: sorted,
      periodFrom,
      periodTo,
      generatedBy,
    };
    if (kind === "pdf") exportAuditToPdf(payload);
    else exportAuditToCsv(payload);
  };

  return (
    <div className="p-6 bg-gray-100 dark:bg-gray-900 min-h-full">
      {/* Title card */}
      <div className="rounded-t-lg border border-gray-200 dark:border-gray-700 bg-gray-200 dark:bg-gray-800 px-4 py-3">
        <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">Audit Trail</h2>
      </div>
      <p className="border-x border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800/60 px-4 py-2 text-sm text-gray-500 dark:text-gray-400">
        Audit Trail records all user changes and activities.
      </p>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-3 border-x border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 py-3">
        {/* Quick range dropdown */}
        <div className="relative" ref={rangeBtnRef}>
          <button
            type="button"
            onClick={() => setRangeMenuOpen((o) => !o)}
            className="flex items-start gap-2 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-1.5 text-sm text-gray-800 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-600"
          >
            <div className="text-left leading-tight">
              <div>{currentRange.label}</div>
              <div className="text-[10px] text-gray-500 dark:text-gray-400">
                {isCustom ? "Pick a window" : timeAgo(lastRefreshed)}
              </div>
            </div>
            <HiChevronDown className="mt-1 w-4 h-4 text-gray-500 dark:text-gray-400" />
          </button>

          {rangeMenuOpen && (
            <div className="absolute left-0 mt-1 z-20 w-48 rounded-md border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 shadow-lg py-1">
              {QUICK_RANGES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setRangeId(r.id);
                    setRangeMenuOpen(false);
                  }}
                  className={
                    "w-full text-left px-3 py-1.5 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 " +
                    (r.id === rangeId
                      ? "text-theme font-medium"
                      : "text-gray-700 dark:text-gray-200")
                  }
                >
                  {r.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Custom range inputs — only visible when "Custom range" is selected */}
        {isCustom && (
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300">
              From
              <input
                type="datetime-local"
                value={customFrom}
                max={customTo || undefined}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-2 py-1 text-xs text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-theme"
              />
            </label>
            <label className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300">
              To
              <input
                type="datetime-local"
                value={customTo}
                min={customFrom || undefined}
                onChange={(e) => setCustomTo(e.target.value)}
                className="rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-2 py-1 text-xs text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-theme"
              />
            </label>
            <button
              type="button"
              onClick={applyCustomRange}
              disabled={!customFrom || !customTo || customFrom > customTo}
              className="rounded-md bg-theme px-3 py-1.5 text-xs font-medium text-white hover:bg-theme-dark disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Apply
            </button>
          </div>
        )}

        {/* Reset / refresh */}
        <button
          type="button"
          onClick={handleReset}
          title="Reset filters and refresh"
          className="p-2 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-600"
        >
          <HiArrowPath className={"w-4 h-4 " + (loading ? "animate-spin" : "")} />
        </button>

        {/* Global search */}
        <div className="flex items-stretch flex-1 max-w-md">
          <input
            type="text"
            placeholder="Global Search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="flex-1 border border-gray-300 dark:border-gray-600 rounded-l-md px-3 py-1.5 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-1 focus:ring-theme"
          />
          <button
            type="button"
            className="px-3 rounded-r-md border border-l-0 border-gray-300 dark:border-gray-600 bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-100 hover:bg-gray-300 dark:hover:bg-gray-500"
            tabIndex={-1}
            aria-label="Search"
          >
            <HiMagnifyingGlass className="w-4 h-4" />
          </button>
        </div>

        {/* Export dropdown (PDF / CSV) — mirrors the Alarms tab */}
        <div className="ml-auto relative" ref={exportBtnRef}>
          <button
            type="button"
            onClick={() => setExportMenuOpen((o) => !o)}
            className="inline-flex items-center gap-2 rounded-md bg-theme px-3 py-1.5 text-sm font-medium text-white hover:bg-theme-dark"
          >
            <HiArrowDownTray className="w-4 h-4" />
            Export
            <HiChevronDown className="w-4 h-4" />
          </button>
          {exportMenuOpen && (
            <div className="absolute right-0 mt-1 z-20 w-40 rounded-md border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 shadow-lg py-1">
              <button
                type="button"
                onClick={() => doExport("pdf")}
                className="w-full text-left px-3 py-1.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                Export PDF
              </button>
              <button
                type="button"
                onClick={() => doExport("csv")}
                className="w-full text-left px-3 py-1.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                Export CSV
              </button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <p className="border-x border-gray-200 dark:border-gray-700 bg-red-50 dark:bg-red-900/20 px-4 py-2 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      {/* Table */}
      <div className="overflow-x-auto rounded-b-lg border border-gray-200 dark:border-gray-700">
        <table className="w-full text-sm text-left text-gray-900 dark:text-gray-100 bg-white dark:bg-gray-800">
          <thead className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200">
            <tr>
              <th className="py-2.5 px-3 whitespace-nowrap">Time</th>
              <th className="py-2.5 px-3">Username</th>
              <th className="py-2.5 px-3">Module Name</th>
              <th className="py-2.5 px-3">Event</th>
              <th className="py-2.5 px-3">Activity</th>
              <th className="py-2.5 px-3">Client IP</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={6} className="py-6 px-3 text-center text-gray-500 dark:text-gray-400">
                  Loading...
                </td>
              </tr>
            ) : sorted.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-6 px-3 text-center text-gray-500 dark:text-gray-400">
                  No audit entries in the selected range.
                </td>
              </tr>
            ) : (
              sorted.map((r, i) => (
                <tr
                  key={i}
                  className="border-t border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/50"
                >
                  <td className="py-2 px-3 whitespace-nowrap font-mono text-xs text-gray-700 dark:text-gray-200">
                    <Highlight text={r._time} query={search} />
                  </td>
                  <td className="py-2 px-3 font-medium">
                    <Highlight text={r.userId || "-"} query={search} />
                  </td>
                  <td className="py-2 px-3">
                    <Highlight text={r._module} query={search} />
                  </td>
                  <td className="py-2 px-3">
                    <Highlight text={r._event} query={search} />
                  </td>
                  <td
                    className="py-2 px-3 max-w-[24rem] truncate"
                    title={r._activity}
                  >
                    <Highlight text={r._activity} query={search} />
                  </td>
                  <td className="py-2 px-3 font-mono text-xs text-gray-700 dark:text-gray-200">
                    <Highlight text={r._clientIp} query={search} />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

