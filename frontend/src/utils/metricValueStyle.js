const GREEN_VALUES = new Set(["UP", "up", "Up", "true", "True", "TRUE"]);
const RED_VALUES = new Set(["DOWN", "down", "Down", "false", "False", "FALSE"]);

/** Text and tailwind color classes for metric script cells (excluding padding/layout). */
export function getMetricCellStyle(value) {
  const text = value == null || value === "" ? "-" : String(value);
  if (text === "-") {
    return { text, colorClass: "text-status-inactive" };
  }
  if (GREEN_VALUES.has(text)) {
    return { text, colorClass: "font-medium text-green-600 dark:text-green-400" };
  }
  if (RED_VALUES.has(text)) {
    return { text, colorClass: "font-medium text-red-600 dark:text-red-400" };
  }
  return { text, colorClass: "text-gray-900 dark:text-gray-100" };
}

/** Background for IP column:
 * - light green when reachable and no exceptions are present
 * - light red when unreachable or exceptions are present (includes missing IP)
 */
export function ipAddressCellClassName(isReachable, hasIp = true, hasException = false) {
  const ok = Boolean(hasIp && isReachable && !hasException);
  if (ok) {
    return "bg-green-100 dark:bg-green-950/50 text-gray-900 dark:text-gray-100";
  }
  if (!hasIp) return "bg-red-100 dark:bg-red-950/50 text-status-inactive";
  return "bg-red-100 dark:bg-red-950/50 text-gray-900 dark:text-gray-100";
}

/**
 * Treat a metrics script as reachable if it produced output that is not:
 * - an exception marker (handled separately)
 * - the generic "(SSH not connected)" message
 */
export function metricsOutputIndicatesReachable(metricsScriptLiveOutput) {
  if (typeof metricsScriptLiveOutput !== "string") return false;
  const t = metricsScriptLiveOutput.trim();
  if (!t) return false;
  if (t.startsWith("--- exception ---")) return false;
  if (t.startsWith("(SSH not connected)")) return false;
  return true;
}
