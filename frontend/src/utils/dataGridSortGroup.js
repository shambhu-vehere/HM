/**
 * Sort and group helpers for data grids.
 * sortRows: (data, sortBy, sortDir, getValue) => sorted data
 * groupRows: (data, groupBy, getValue) => [{ groupValue, rows }]
 */

export function sortRows(data, sortBy, sortDir, getValue) {
  if (!sortBy || !Array.isArray(data)) return data;
  const dir = sortDir === "desc" ? -1 : 1;
  return [...data].sort((a, b) => {
    const va = getValue(a, sortBy);
    const vb = getValue(b, sortBy);
    const na = Number(va);
    const nb = Number(vb);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return dir * (na - nb);
    const sa = String(va ?? "").toLowerCase();
    const sb = String(vb ?? "").toLowerCase();
    return dir * sa.localeCompare(sb, undefined, { numeric: true });
  });
}

export function groupRows(data, groupBy, getValue) {
  if (!groupBy || !Array.isArray(data) || data.length === 0) return [{ groupValue: null, rows: data }];
  const map = new Map();
  for (const row of data) {
    const key = getValue(row, groupBy);
    const k = key == null ? "" : String(key);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(row);
  }
  const groups = [];
  for (const [groupValue, rows] of map.entries()) {
    groups.push({ groupValue: groupValue || "(blank)", rows });
  }
  groups.sort((a, b) => String(a.groupValue).localeCompare(String(b.groupValue), undefined, { numeric: true }));
  return groups;
}
