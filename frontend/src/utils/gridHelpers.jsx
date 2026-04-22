/**
 * Shared UI helpers for the "Audit Trail"-style data-grid pages
 * (Audit Trail, Alarms, Probe Statistics, Probe File Count, Message
 * Transport). Extracted from AuditTrailPage/AlarmsPage so the new live
 * pages can reuse the same visual vocabulary without byte-for-byte
 * duplication.
 *
 * Kept intentionally tiny and presentation-only — no data fetching,
 * no routing, no global state.
 */

/**
 * Highlight every occurrence of `query` inside `text` by wrapping matches
 * in a styled <mark>. Case-insensitive, preserves the original text, and
 * escapes regex metacharacters so the user can paste any substring safely.
 */
export function Highlight({ text, query }) {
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

/** Format an ISO timestamp as "DD-MM-YYYY, HH:MM:SS". */
export function formatTs(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}, ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** "just now", "2 minutes ago", "1 hour ago", etc. */
export function timeAgo(date) {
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

/** Signed-in username from localStorage, or "" if nobody is signed in. */
export function getCurrentUser() {
  try {
    const u = JSON.parse(localStorage.getItem("currentUser") || "{}");
    return u.username ? String(u.username) : "";
  } catch {
    return "";
  }
}
