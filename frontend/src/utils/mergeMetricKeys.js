/**
 * Preserve server column order (`socketKeys`), then append keys found on rows' scriptMetrics.
 * Fixes empty headers when the client missed the metrics-columns socket event but has row data.
 */
export function mergeMetricKeysFromRows(socketKeys, rows) {
  const order = Array.isArray(socketKeys) ? socketKeys.filter((k) => typeof k === "string" && k) : [];
  const seen = new Set(order);
  const extra = [];
  if (!Array.isArray(rows)) return order;
  for (const row of rows) {
    const sm = row?.scriptMetrics;
    if (!sm || typeof sm !== "object") continue;
    for (const k of Object.keys(sm)) {
      if (!k || seen.has(k)) continue;
      seen.add(k);
      extra.push(k);
    }
  }
  return [...order, ...extra];
}
