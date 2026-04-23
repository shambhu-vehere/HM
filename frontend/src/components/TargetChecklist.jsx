/**
 * TargetChecklist — shared multi-select checklist for "virtual" sensors that
 * expand into N tiles (one per filesystem, interface, port, …).
 *
 * The component is deliberately agnostic about what it's listing:
 *   - `selected` is the array of currently-picked target ids (strings).
 *   - `items` is `[{value, extra?, label?}]` — typically the freshly-probed
 *     list of targets on the server.
 *   - The rendered list is the **union** of `selected` ∪ `items` so saved
 *     selections never disappear just because a probe hasn't run yet.
 *   - Items that are in `selected` but not in `items` are tagged "missing"
 *     (amber badge) so the operator notices orphaned targets after a probe.
 *
 * Previously inlined inside DevicesConfig.jsx; lifted out so SwitchesConfig
 * can reuse the same UX for its physical-port picker.
 */
import React from "react";

export default function TargetChecklist({
  label,
  empty,
  selected,
  items,
  onToggle,
  onSelectAll,
}) {
  const discovered = items || [];
  const discoveredValues = discovered.map((i) => i.value);
  const union = Array.from(
    new Set([...(selected || []), ...discoveredValues])
  ).sort();

  return (
    <div className="rounded-md bg-white dark:bg-gray-900/40 border border-gray-200 dark:border-gray-700 overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2 bg-gray-50 dark:bg-gray-800/60 border-b border-gray-200 dark:border-gray-700">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-600 dark:text-gray-300">
          {label}
          {union.length > 0 && (
            <span className="ml-1.5 text-[10px] normal-case tracking-normal text-gray-400 font-medium">
              · {(selected || []).length} of {union.length} selected
            </span>
          )}
        </div>
        <div className="flex gap-2 text-[11px]">
          <button
            type="button"
            onClick={() => onSelectAll(discoveredValues)}
            disabled={discoveredValues.length === 0}
            className="text-sky-600 dark:text-sky-400 hover:underline disabled:opacity-40 disabled:no-underline"
          >
            Select all
          </button>
          <button
            type="button"
            onClick={() => onSelectAll([])}
            disabled={(selected || []).length === 0}
            className="text-gray-500 dark:text-gray-400 hover:underline disabled:opacity-40 disabled:no-underline"
          >
            Clear
          </button>
        </div>
      </div>
      <div className="max-h-56 overflow-auto px-2 py-1">
        {union.length === 0 ? (
          <div className="text-xs text-gray-500 dark:text-gray-400 italic px-2 py-3">
            {empty}
          </div>
        ) : (
          union.map((v) => {
            const checked = (selected || []).includes(v);
            const meta = discovered.find((i) => i.value === v);
            const stale = !meta; // saved but not (yet) in the latest probe
            return (
              <label
                key={v}
                className="flex items-center gap-2 text-xs px-2 py-1 rounded cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/40"
                title={stale ? "Saved selection — not seen in the last probe" : ""}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggle(v)}
                  className="cursor-pointer accent-sky-600"
                />
                <span className="font-mono text-gray-800 dark:text-gray-200 truncate">
                  {meta?.label || v}
                </span>
                {stale && (
                  <span className="text-[10px] uppercase tracking-wider text-amber-600 dark:text-amber-400 flex-shrink-0">
                    missing
                  </span>
                )}
                {meta?.extra && (
                  <span className="ml-auto text-[10px] text-gray-500 dark:text-gray-400 truncate">
                    {meta.extra}
                  </span>
                )}
              </label>
            );
          })
        )}
      </div>
    </div>
  );
}
