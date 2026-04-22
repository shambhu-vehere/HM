/**
 * Wraps the global `fetch` once at app start so every mutating API call made
 * anywhere in the codebase automatically carries the `X-Audit-User` header.
 *
 * Rationale: the backend uses that header to attribute audit-trail entries.
 * Previously only a handful of pages (User Management, Alarms, Roles) set it
 * explicitly, so actions performed via the Configuration page, Devices page
 * etc. were recorded as "system" and then filtered out of the Audit Trail.
 * Patching fetch centrally gives us complete user-activity coverage without
 * touching dozens of call sites, and is safe because we only ever *add* a
 * header when none was set.
 *
 * The patch is installed exactly once (guarded via a window-level flag) and
 * preserves the caller's original Headers/object/array input shape.
 */
const INSTALLED_FLAG = "__veherAuditFetchInstalled";

function getCurrentUsername() {
  try {
    const raw = localStorage.getItem("currentUser");
    if (!raw) return "";
    const parsed = JSON.parse(raw);
    return String(parsed?.username || "").trim();
  } catch {
    return "";
  }
}

function ensureAuditHeader(init) {
  const username = getCurrentUsername();
  if (!username) return init;

  const HEADER = "X-Audit-User";
  const next = { ...(init || {}) };

  if (next.headers instanceof Headers) {
    if (!next.headers.has(HEADER)) {
      const cloned = new Headers(next.headers);
      cloned.set(HEADER, username);
      next.headers = cloned;
    }
    return next;
  }

  if (Array.isArray(next.headers)) {
    const hasHeader = next.headers.some(
      ([k]) => String(k).toLowerCase() === HEADER.toLowerCase()
    );
    if (!hasHeader) {
      next.headers = [...next.headers, [HEADER, username]];
    }
    return next;
  }

  const headerObj = { ...(next.headers || {}) };
  const hasHeader = Object.keys(headerObj).some(
    (k) => k.toLowerCase() === HEADER.toLowerCase()
  );
  if (!hasHeader) headerObj[HEADER] = username;
  next.headers = headerObj;
  return next;
}

export function installAuditFetch() {
  if (typeof window === "undefined") return;
  if (window[INSTALLED_FLAG]) return;
  const original = window.fetch.bind(window);
  window.fetch = (input, init) => original(input, ensureAuditHeader(init));
  window[INSTALLED_FLAG] = true;
}
