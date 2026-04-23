import { useEffect, useRef, useState } from "react";

/**
 * Right slide panel: appends each new metrics-script poll for `selectedIp` at the top.
 * Clears when closed.
 */
export default function MetricsScriptOutputSlidePanel({ open, onClose, title, selectedIp, sourceRows }) {
  const [segments, setSegments] = useState([]);
  const lastHandledAtRef = useRef(null);
  const seqRef = useRef(0);

  useEffect(() => {
    if (!open) {
      setSegments([]);
      lastHandledAtRef.current = null;
      return;
    }
    if (!selectedIp) return;
    const row = sourceRows.find((r) => r.ip === selectedIp);
    const at = row?.metricsScriptLiveOutputAt;
    if (!at || at === lastHandledAtRef.current) return;
    lastHandledAtRef.current = at;
    const id = `${at}-${seqRef.current++}`;
    const text = row.metricsScriptLiveOutput ?? "";
    setSegments((s) => [{ id, at, text }, ...s]);
  }, [open, selectedIp, sourceRows]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} aria-hidden />
      <div className="absolute right-0 top-0 h-full w-full max-w-lg z-10 bg-white dark:bg-gray-800 shadow-2xl border-l border-gray-200 dark:border-gray-700 flex flex-col">
        <div className="p-4 border-b border-gray-200 dark:border-gray-700 flex items-start justify-between gap-3 shrink-0">
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">{title}</h2>
            <p className="text-sm text-gray-600 dark:text-gray-300 mt-1 font-mono">{selectedIp}</p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
              Newest run at the top. Updates when the metrics script runs on this host.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-sm text-gray-800 dark:text-gray-100 shrink-0"
          >
            Close
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {segments.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Waiting for the next metrics script run…
            </p>
          ) : (
            segments.map((seg) => (
              <div
                key={seg.id}
                className="border border-gray-200 dark:border-gray-700 rounded-lg p-3 bg-gray-50 dark:bg-gray-900/40"
              >
                <div className="text-xs text-gray-500 dark:text-gray-400 mb-2 font-mono">{seg.at}</div>
                <pre className="text-xs font-mono text-gray-900 dark:text-gray-100 whitespace-pre-wrap break-words max-h-80 overflow-y-auto">
                  {seg.text}
                </pre>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
