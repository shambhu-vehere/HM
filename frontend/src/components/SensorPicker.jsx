/**
 * SensorPicker — dropdown-driven multi-select for device sensors.
 *
 * Replaces the free-text "comma separated sensors" field in the device form
 * so operators pick from a curated catalog instead of typing names that the
 * backend poller might not recognise. A "Custom…" option lets advanced users
 * still add arbitrary sensor names (e.g. a bespoke systemd unit) without
 * going back to plain text.
 *
 * Value is always a plain string array (what `devices.json` stores); the
 * component is agnostic about OS vs iLO and takes its catalog via props.
 */
import React, { useMemo, useState } from "react";
import { HiPlus, HiXMark } from "react-icons/hi2";

export default function SensorPicker({
  value = [],
  onChange,
  options = [],
  label = "Sensors",
  hint = "Pick the sensors you want to monitor. Unsupported ones can be skipped.",
  allowCustom = true,
  placeholder = "Select a sensor to add…",
}) {
  const [selection, setSelection] = useState("");
  const [customOpen, setCustomOpen] = useState(false);
  const [customName, setCustomName] = useState("");

  const selected = useMemo(
    () =>
      (value || [])
        .map((s) => (typeof s === "string" ? s : s?.name || ""))
        .filter(Boolean),
    [value]
  );

  const grouped = useMemo(() => {
    const map = new Map();
    for (const opt of options) {
      const g = opt.group || "Sensors";
      if (!map.has(g)) map.set(g, []);
      map.get(g).push(opt);
    }
    return Array.from(map.entries());
  }, [options]);

  const isSelected = (val) =>
    selected.some((s) => s.toLowerCase() === val.toLowerCase());

  const add = (val) => {
    const name = String(val || "").trim();
    if (!name) return;
    if (isSelected(name)) return;
    onChange?.([...selected, name]);
  };

  const remove = (val) => {
    onChange?.(selected.filter((s) => s !== val));
  };

  const handleSelect = (e) => {
    const v = e.target.value;
    setSelection("");
    if (!v) return;
    if (v === "__custom__") {
      setCustomOpen(true);
      return;
    }
    add(v);
  };

  const commitCustom = () => {
    const v = customName.trim();
    if (!v) {
      setCustomOpen(false);
      return;
    }
    add(v);
    setCustomName("");
    setCustomOpen(false);
  };

  const findOption = (name) =>
    options.find((o) => o.value.toLowerCase() === name.toLowerCase());

  return (
    <div>
      {label ? (
        <label className="block text-xs text-gray-500 mb-1">{label}</label>
      ) : null}

      <div className="flex flex-wrap gap-2 mb-2 min-h-[32px]">
        {selected.length === 0 ? (
          <span className="text-xs text-gray-400 dark:text-gray-500 italic px-1 py-1">
            No sensors selected yet.
          </span>
        ) : (
          selected.map((name) => {
            const opt = findOption(name);
            const custom = !opt;
            return (
              <span
                key={name}
                className={`inline-flex items-center gap-1.5 pl-2.5 pr-1 py-1 rounded-md text-xs font-medium border transition-colors ${
                  custom
                    ? "bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-500/30"
                    : "bg-sky-50 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-300 dark:border-sky-500/30"
                }`}
                title={opt?.description || (custom ? "Custom sensor" : "")}
              >
                {opt?.label || name}
                {custom ? (
                  <span className="text-[10px] uppercase text-amber-500/90 dark:text-amber-400/80">
                    custom
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={() => remove(name)}
                  className="ml-0.5 p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                  aria-label={`Remove ${name}`}
                >
                  <HiXMark className="w-3.5 h-3.5" />
                </button>
              </span>
            );
          })
        )}
      </div>

      <div className="flex items-center gap-2">
        <select
          value={selection}
          onChange={handleSelect}
          className="flex-1 border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
        >
          <option value="">{placeholder}</option>
          {grouped.map(([groupName, items]) => (
            <optgroup key={groupName} label={groupName}>
              {items.map((opt) => (
                <option
                  key={opt.value}
                  value={opt.value}
                  disabled={isSelected(opt.value)}
                >
                  {opt.label}
                  {opt.description ? ` — ${opt.description}` : ""}
                </option>
              ))}
            </optgroup>
          ))}
          {allowCustom ? (
            <optgroup label="Other">
              <option value="__custom__">Custom…</option>
            </optgroup>
          ) : null}
        </select>
      </div>

      {customOpen ? (
        <div className="mt-2 flex items-center gap-2">
          <input
            type="text"
            autoFocus
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitCustom();
              } else if (e.key === "Escape") {
                setCustomOpen(false);
                setCustomName("");
              }
            }}
            placeholder="Enter custom sensor / service name"
            className="flex-1 border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
          />
          <button
            type="button"
            onClick={commitCustom}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
          >
            <HiPlus className="w-3.5 h-3.5" /> Add
          </button>
          <button
            type="button"
            onClick={() => {
              setCustomOpen(false);
              setCustomName("");
            }}
            className="px-3 py-2 rounded bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-xs font-semibold text-gray-700 dark:text-gray-200"
          >
            Cancel
          </button>
        </div>
      ) : null}

      {hint ? (
        <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-2">{hint}</p>
      ) : null}
    </div>
  );
}
