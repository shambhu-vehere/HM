/**
 * AlarmStatusBar — PRTG-style alarm status chips for the top navigation.
 *
 * Renders four clickable segments (All Alarms / Down / Warning / Up) with
 * an icon, a live count and PRTG colour-coding. Clicking a segment:
 *   - sets the active category on `AlarmsContext` so the highlight follows
 *     the user across navigations, and
 *   - navigates to the page that owns those states:
 *       All Alarms  → /alarms
 *       Down        → /alarms?severity=critical
 *       Warning     → /alarms?severity=warning
 *       Up          → /devices  (there is no "OK alarms" page; taking the
 *                                  operator to the live devices view is
 *                                  the most useful thing we can do here)
 *
 * Counts are derived client-side from the live socket streams in
 * `AlarmsContext`, so the bar updates in near real-time and does not need
 * an "Auto-Refresh" control.
 */
import { useLocation, useNavigate } from "react-router-dom";
import {
  HiBellAlert,
  HiExclamationCircle,
  HiExclamationTriangle,
  HiCheckCircle,
} from "react-icons/hi2";
import { useAlarms } from "../contexts/AlarmsContext";

// Category descriptors — order mirrors the PRTG status bar (left to right).
// Only the "All Alarms" chip shows a text label; the Down / Warning / Up
// chips are deliberately icon-only for a denser, more visual header.
const CATEGORIES = [
  {
    key: "all",
    label: "All Alarms",
    showLabel: true,
    Icon: HiBellAlert,
    base: "bg-gray-700 text-gray-100",
    active: "ring-2 ring-sky-400 bg-gray-600",
    href: "/alarms",
  },
  {
    key: "down",
    label: "Down",
    showLabel: false,
    Icon: HiExclamationCircle,
    base: "bg-[#D8251B] text-white",
    active: "ring-2 ring-white ring-offset-2 ring-offset-gray-950",
    href: "/alarms?severity=critical",
  },
  {
    key: "warning",
    label: "Warning",
    showLabel: false,
    Icon: HiExclamationTriangle,
    base: "bg-[#FFCC00] text-gray-900",
    active: "ring-2 ring-white ring-offset-2 ring-offset-gray-950",
    href: "/alarms?severity=warning",
  },
  {
    key: "up",
    label: "Up",
    showLabel: false,
    Icon: HiCheckCircle,
    base: "bg-[#3F8F3F] text-white",
    active: "ring-2 ring-white ring-offset-2 ring-offset-gray-950",
    href: "/devices",
  },
];

function formatCount(n) {
  if (!Number.isFinite(n)) return "0";
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export default function AlarmStatusBar() {
  const { counts, activeCategory, setActiveCategory } = useAlarms();
  const navigate = useNavigate();
  const location = useLocation();

  // Auto-sync highlight with the current route so refreshing /alarms with
  // ?severity=critical lands on the Down chip without any extra wiring.
  const derivedActive = (() => {
    if (location.pathname.startsWith("/alarms")) {
      const sp = new URLSearchParams(location.search);
      const sev = (sp.get("severity") || "").toLowerCase();
      if (sev === "critical") return "down";
      if (sev === "warning") return "warning";
      return "all";
    }
    return activeCategory;
  })();

  const valueFor = (key) => {
    if (key === "all") return counts.total || 0;
    return counts[key] || 0;
  };

  const handleClick = (cat) => {
    setActiveCategory(cat.key);
    navigate(cat.href);
  };

  return (
    <div
      className="flex items-center gap-1.5"
      role="navigation"
      aria-label="Alarm status"
    >
      {CATEGORIES.map((cat) => {
        const { Icon } = cat;
        const isActive = derivedActive === cat.key;
        const iconOnly = !cat.showLabel;
        return (
          <button
            key={cat.key}
            type="button"
            onClick={() => handleClick(cat)}
            aria-label={`${cat.label} (${valueFor(cat.key)})`}
            title={`${cat.label} — ${valueFor(cat.key)}`}
            className={[
              "group inline-flex items-center rounded-md font-semibold",
              "transition-all duration-150 cursor-pointer select-none",
              "hover:brightness-110 focus:outline-none focus:brightness-110",
              // Icon-only chips get a more compact footprint so the header
              // stays dense; the labelled "All Alarms" chip keeps its
              // original breathing room.
              iconOnly ? "h-7 gap-1 px-1.5 text-[11px]" : "h-9 gap-1.5 px-2.5 text-xs",
              cat.base,
              isActive ? cat.active : "opacity-90 hover:opacity-100",
            ].join(" ")}
          >
            <Icon
              className={iconOnly ? "w-3.5 h-3.5" : "w-4 h-4"}
              aria-hidden
            />
            {cat.showLabel && (
              <span className="hidden sm:inline">{cat.label}</span>
            )}
            <span
              className={[
                "inline-flex items-center justify-center font-bold bg-black/20 text-current rounded-full",
                iconOnly
                  ? "min-w-[18px] px-1 h-4 text-[10px]"
                  : "min-w-[22px] px-1.5 h-5 text-[11px]",
              ].join(" ")}
            >
              {formatCount(valueFor(cat.key))}
            </span>
          </button>
        );
      })}
    </div>
  );
}
