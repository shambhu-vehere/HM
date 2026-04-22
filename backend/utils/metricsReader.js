/**
 * Read-side helper for the `vehere-metrics` index.
 *
 * `metricsLogger.writeMetric` produces one document per sensor poll. The
 * Device Details modal needs to plot those as a time series; this module
 * does a plain ES search with filters and returns `[{ts, value, status}]`
 * sorted ascending. The stub ES client implements the same `search` surface
 * so nothing here is aware of which backend is in use.
 */
import { getClient, getIndices } from "./esClient.js";

/**
 * @param {object} args
 * @param {string} args.type     metric type ("device", "switch", ...)
 * @param {string} args.source   device name / host
 * @param {string} [args.target] specific sensor (optional)
 * @param {string|Date} [args.from]
 * @param {string|Date} [args.to]
 * @param {number} [args.size]   max points (default 5000, hard-capped at 10000)
 */
export async function readMetricSeries({ type, source, target, from, to, size = 5000 } = {}) {
  if (!type || !source) return [];
  const client = getClient();
  const indices = getIndices();
  if (!client || !indices?.metrics) return [];

  const must = [
    { term: { type: String(type) } },
    { term: { source: String(source) } },
  ];
  if (target) must.push({ term: { target: String(target) } });

  const range = {};
  if (from) range.gte = new Date(from).toISOString();
  if (to) range.lte = new Date(to).toISOString();
  if (Object.keys(range).length) {
    must.push({ range: { "@timestamp": range } });
  }

  const capped = Math.max(1, Math.min(10_000, Number(size) || 5000));

  try {
    const resp = await client.search({
      index: indices.metrics,
      size: capped,
      sort: [{ "@timestamp": { order: "asc" } }],
      query: { bool: { must } },
    });
    const hits = resp?.hits?.hits || resp?.body?.hits?.hits || [];
    return hits.map((hit) => {
      const src = hit._source || {};
      return {
        ts: src["@timestamp"],
        target: src.target || null,
        status: src.status || null,
        value: Number.isFinite(Number(src.numeric)) ? Number(src.numeric) : null,
        unit: src.unit || null,
        extra: src.extra || null,
      };
    });
  } catch (err) {
    return [];
  }
}
