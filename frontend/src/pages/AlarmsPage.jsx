import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  HiArrowPath,
  HiArrowDownTray,
  HiChevronDown,
  HiMagnifyingGlass,
  HiExclamationTriangle,
  HiShieldExclamation,
} from "react-icons/hi2";
import { useApiBaseUrl } from "../contexts/ApiConfigContext";
import { exportAlarmsToPdf, exportAlarmsToCsv } from "../utils/alarmsExport";

/* ─── helpers ──────────────────────────────────────────────────────────── */

// Mirrors the Audit Trail quick-range pattern, plus a "Last 24 days" option
// that is the new default load window for the Alarms tab.
const QUICK_RANGES = [
  { id: "1", label: "Last 1 day", days: 1 },
  { id: "7", label: "Last 7 days", days: 7 },
  { id: "24", label: "Last 24 days", days: 24 },
  { id: "30", label: "Last 30 days", days: 30 },
  { id: "90", label: "Last 90 days", days: 90 },
  { id: "custom", label: "Custom range" },
];

const DEFAULT_RANGE_ID = "24";

// Soft render cap so very wide time windows do not freeze the browser
// while the user is still typing in the global search box.
const MAX_RENDERED_ROWS = 1000;

/** Format a Date as `YYYY-MM-DDTHH:mm` for <input type="datetime-local">. */
function toDatetimeLocal(d) {
  const t = new Date(d);
  const pad = (n) => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(
    t.getHours()
  )}:${pad(t.getMinutes())}`;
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

function getCurrentUser() {
  try {
    const u = JSON.parse(localStorage.getItem("currentUser") || "{}");
    return u.username ? String(u.username) : "";
  } catch {
    return "";
  }
}

function getAuthHeaders() {
  const u = getCurrentUser();
  return u ? { "X-Audit-User": u } : {};
}

/**
 * Highlight every occurrence of `query` inside `text` by wrapping matches in
 * a styled <mark>. Case-insensitive, preserves the original text, and
 * escapes regex metacharacters so the user can paste any substring.
 * Matches the Audit Trail highlight component so the two modules feel
 * identical.
 */
function Highlight({ text, query }) {
  const str = text == null ? "" : String(text);
  const q = query?.trim();
  if (!q) return <>{str}</>;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
 * Maps an alarm row to the page that owns the underlying entity so clicking
 * the row takes the operator straight to where they can investigate. Keep
 * this in sync with new alarm categories as modules are added.
 */
function buildAlarmTargetHref(alarm) {
  const cat = String(alarm?.category || "").toLowerCase();
  const source = alarm?.source ? String(alarm.source) : "";
  if (!source) return null;
  switch (cat) {
    case "device":
      return `/devices?device=${encodeURIComponent(source)}`;
    case "switch":
    case "switch_port":
      return `/devices?switch=${encodeURIComponent(source)}`;
    case "probe":
      return `/table?source=${encodeURIComponent(source)}`;
    case "mt":
      return `/logstash-file-count?source=${encodeURIComponent(source)}`;
    case "service":
      return `/table?source=${encodeURIComponent(source)}`;
    default:
      return null;
  }
}

const SEVERITY_STYLES = {
  critical:
    "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200 border-red-300 dark:border-red-700",
  warning:
    "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200 border-amber-300 dark:border-amber-700",
};

function SeverityBadge({ severity }) {
  const sev = String(severity || "").toLowerCase();
  const cls =
    SEVERITY_STYLES[sev] ||
    "bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200 border-gray-300 dark:border-gray-600";
  const Icon = sev === "critical" ? HiShieldExclamation : HiExclamationTriangle;
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-xs font-semibold uppercase tracking-wide ${cls}`}
    >
      <Icon className="w-3.5 h-3.5" />
      {sev || "—"}
    </span>
  );
}

/* ─── component ────────────────────────────────────────────────────────── */

export default function AlarmsPage() {
  const apiBaseUrl = useApiBaseUrl();
  const currentUser = useMemo(() => getCurrentUser(), []);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  // The `?severity=` URL param is populated by the top-bar alarm chips
  // (AlarmStatusBar). We keep honoring it as a server-side filter so those
  // deep-links continue to produce a pre-filtered view, even though the
  // dropdown UI control has been removed per the redesign.
  const severityFromUrl = (searchParams.get("severity") || "").toLowerCase();

  const [preferences, setPreferences] = useState(null);
  const [alarms, setAlarms] = useState([]);
  const [windowInfo, setWindowInfo] = useState({ from: "", to: "" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [rangeId, setRangeId] = useState(DEFAULT_RANGE_ID);
  const [rangeMenuOpen, setRangeMenuOpen] = useState(false);
  const [customFrom, setCustomFrom] = useState(() =>
    toDatetimeLocal(Date.now() - 24 * 24 * 60 * 60 * 1000)
  );
  const [customTo, setCustomTo] = useState(() => toDatetimeLocal(Date.now()));

  const [search, setSearch] = useState("");
  const [lastRefreshed, setLastRefreshed] = useState(null);
  const [nowTick, setNowTick] = useState(Date.now());

  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const rangeBtnRef = useRef(null);
  const exportBtnRef = useRef(null);

  const currentRange =
    QUICK_RANGES.find((r) => r.id === rangeId) || QUICK_RANGES[0];
  const isCustom = currentRange.id === "custom";

  // Background load of user preferences (defaultViewDays / retentionDays)
  // used only to decorate the exported report footer. Retention editing
  // lives in Configuration → Retention now.
  useEffect(() => {
    if (!currentUser) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `${apiBaseUrl}/alarms/preferences?user=${encodeURIComponent(currentUser)}`,
          { headers: getAuthHeaders() }
        );
        if (!res.ok) return;
        const prefs = await res.json();
        if (!cancelled) setPreferences(prefs);
      } catch {
        /* ignore — preferences are a nice-to-have */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl, currentUser]);

  const fetchAlarms = useCallback(
    async ({ fromIso, toIso }) => {
      setLoading(true);
      try {
        const params = new URLSearchParams();
        params.set("from", fromIso);
        params.set("to", toIso);
        if (severityFromUrl) params.set("severity", severityFromUrl);
        if (currentUser) params.set("user", currentUser);
        params.set("size", "10000");
        const res = await fetch(`${apiBaseUrl}/alarms?${params}`, {
          headers: getAuthHeaders(),
        });
        if (!res.ok) throw new Error("Failed to load alarms");
        const data = await res.json();
        setAlarms(Array.isArray(data?.alarms) ? data.alarms : []);
        setWindowInfo({ from: data?.from || fromIso, to: data?.to || toIso });
        setError("");
        setLastRefreshed(new Date());
      } catch (err) {
        setError(err.message);
        setAlarms([]);
      } finally {
        setLoading(false);
      }
    },
    [apiBaseUrl, currentUser, severityFromUrl]
  );

  // Quick ranges auto-fetch; custom requires an explicit Apply click.
  useEffect(() => {
    if (isCustom) return;
    fetchAlarms({
      fromIso: new Date(
        Date.now() - currentRange.days * 24 * 60 * 60 * 1000
      ).toISOString(),
      toIso: new Date().toISOString(),
    });
  }, [fetchAlarms, isCustom, currentRange.days]);

  const applyCustomRange = () => {
    if (!customFrom || !customTo) return;
    fetchAlarms({
      fromIso: new Date(customFrom).toISOString(),
      toIso: new Date(customTo).toISOString(),
    });
  };

  // Refresh "N minutes ago" without refetching.
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);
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

  // Decorate raw alarm rows with display-friendly fields (kept outside the
  // render loop so the global search only runs over pre-flattened strings).
  const decorated = useMemo(
    () =>
      alarms.map((r) => ({
        ...r,
        _time: formatTs(r.timestamp),
        _transition: `${r.fromStatus ?? "—"} → ${r.toStatus ?? "—"}`,
      })),
    [alarms]
  );

  // Single global-search filter — matches any displayed field. Because
  // this is pure client-side work the keyboard stays responsive even on
  // 10k-row windows.
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return decorated;
    return decorated.filter((r) =>
      [
        r._time,
        r.severity,
        r.category,
        r.source,
        r.target,
        r.title,
        r._transition,
        r.details,
      ].some((v) => String(v || "").toLowerCase().includes(q))
    );
  }, [decorated, search]);

  // Most-recent first.
  const sorted = useMemo(
    () =>
      [...filtered].sort((a, b) =>
        (b.timestamp || "").localeCompare(a.timestamp || "")
      ),
    [filtered]
  );

  const visible = useMemo(
    () => sorted.slice(0, MAX_RENDERED_ROWS),
    [sorted]
  );

  const counts = useMemo(() => {
    const out = { critical: 0, warning: 0 };
    for (const a of alarms) {
      const s = String(a.severity || "").toLowerCase();
      if (s === "critical") out.critical++;
      else if (s === "warning") out.warning++;
    }
    return out;
  }, [alarms]);

  const handleReset = () => {
    setSearch("");
    setRangeId(DEFAULT_RANGE_ID);
    setCustomFrom(
      toDatetimeLocal(Date.now() - 24 * 24 * 60 * 60 * 1000)
    );
    setCustomTo(toDatetimeLocal(Date.now()));
    fetchAlarms({
      fromIso: new Date(Date.now() - 24 * 24 * 60 * 60 * 1000).toISOString(),
      toIso: new Date().toISOString(),
    });
  };

  const doExport = (kind) => {
    setExportMenuOpen(false);
    const periodFrom =
      windowInfo.from ||
      (isCustom
        ? new Date(customFrom).toISOString()
        : new Date(
            Date.now() - currentRange.days * 24 * 60 * 60 * 1000
          ).toISOString());
    const periodTo =
      windowInfo.to ||
      (isCustom ? new Date(customTo).toISOString() : new Date().toISOString());
    const payload = {
      alarms: sorted,
      periodFrom,
      periodTo,
      generatedBy: currentUser,
      retentionDays: preferences?.retentionDays,
      minSeverity: preferences?.minSeverity,
    };
    if (kind === "pdf") exportAlarmsToPdf(payload);
    else exportAlarmsToCsv(payload);
  };

  return (
    <div className="p-6 bg-gray-100 dark:bg-gray-900 min-h-full">
      {/* Summary strip — unchanged by request */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
        <div className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
          <p className="text-xs text-gray-500 dark:text-gray-400 uppercase tracking-wide">
            Total Alarms
          </p>
          <p className="text-2xl font-semibold text-gray-900 dark:text-gray-100 mt-1">
            {alarms.length}
          </p>
        </div>
        <div className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 p-4">
          <p className="text-xs text-red-700 dark:text-red-300 uppercase tracking-wide">
            Critical
          </p>
          <p className="text-2xl font-semibold text-red-800 dark:text-red-200 mt-1">
            {counts.critical}
          </p>
        </div>
        <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-4">
          <p className="text-xs text-amber-700 dark:text-amber-300 uppercase tracking-wide">
            Warning
          </p>
          <p className="text-2xl font-semibold text-amber-800 dark:text-amber-200 mt-1">
            {counts.warning}
          </p>
        </div>
      </div>

      {/* Title card — visual parity with Audit Trail */}
      <div className="rounded-t-lg border border-gray-200 dark:border-gray-700 bg-gray-200 dark:bg-gray-800 px-4 py-3">
        <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
          Alarms
        </h2>
      </div>
      <p className="border-x border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800/60 px-4 py-2 text-sm text-gray-500 dark:text-gray-400">
        Alarms lists every warning and critical event raised across the
        deployment.
      </p>

      {/* Toolbar — mirrors Audit Trail */}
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

        {/* Custom range inputs */}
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

        {/* Export dropdown (CSV / PDF) */}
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
              <th className="py-2.5 px-3 whitespace-nowrap">Timestamp</th>
              <th className="py-2.5 px-3">Severity</th>
              <th className="py-2.5 px-3">Category</th>
              <th className="py-2.5 px-3">Source</th>
              <th className="py-2.5 px-3">Target</th>
              <th className="py-2.5 px-3">Title</th>
              <th className="py-2.5 px-3 whitespace-nowrap">From → To</th>
              <th className="py-2.5 px-3">Details</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td
                  colSpan={8}
                  className="py-6 px-3 text-center text-gray-500 dark:text-gray-400"
                >
                  Loading...
                </td>
              </tr>
            ) : sorted.length === 0 ? (
              <tr>
                <td
                  colSpan={8}
                  className="py-6 px-3 text-center text-gray-500 dark:text-gray-400"
                >
                  No alarms in the selected range.
                </td>
              </tr>
            ) : (
              visible.map((row, i) => {
                const href = buildAlarmTargetHref(row);
                return (
                  <tr
                    key={`${row.timestamp}-${row.source}-${row.target}-${i}`}
                    className={[
                      "border-t border-gray-200 dark:border-gray-700",
                      "hover:bg-gray-50 dark:hover:bg-gray-700/50",
                      href ? "cursor-pointer" : "",
                    ].join(" ")}
                    onClick={() => {
                      if (href) navigate(href);
                    }}
                    title={
                      href ? "Open the source page for this alarm" : undefined
                    }
                  >
                    <td className="py-2 px-3 whitespace-nowrap font-mono text-xs text-gray-700 dark:text-gray-200">
                      <Highlight text={row._time} query={search} />
                    </td>
                    <td className="py-2 px-3">
                      <SeverityBadge severity={row.severity} />
                    </td>
                    <td className="py-2 px-3">
                      <Highlight text={row.category} query={search} />
                    </td>
                    <td className="py-2 px-3 font-medium">
                      <Highlight text={row.source} query={search} />
                    </td>
                    <td className="py-2 px-3">
                      <Highlight text={row.target} query={search} />
                    </td>
                    <td className="py-2 px-3">
                      <Highlight text={row.title} query={search} />
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap text-xs text-gray-600 dark:text-gray-300">
                      <Highlight text={row._transition} query={search} />
                    </td>
                    <td
                      className="py-2 px-3 max-w-[24rem] truncate text-xs text-gray-600 dark:text-gray-300"
                      title={row.details}
                    >
                      <Highlight text={row.details} query={search} />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
        {sorted.length > MAX_RENDERED_ROWS && (
          <div className="px-4 py-2 text-xs text-gray-500 dark:text-gray-400 border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/60">
            Showing first {MAX_RENDERED_ROWS.toLocaleString()} of{" "}
            {sorted.length.toLocaleString()} rows. Narrow the time window or
            refine the global search to see more. Exports include every match.
          </div>
        )}
      </div>
    </div>
  );
}
