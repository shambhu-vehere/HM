import { Link, useLocation } from "react-router-dom";
import logo from "./../assets/hm_logo.png";
import {
  HiChartPie,
  HiChartBar,
  HiFolder,
  HiServer,
  HiCog6Tooth,
  HiUserGroup,
  HiDocumentText,
  HiDocumentChartBar,
  HiComputerDesktop,
  HiBellAlert,
  HiMapPin,
} from "react-icons/hi2";
import { usePermissions } from "../contexts/PermissionsContext";

/**
 * Slim, always-collapsed navigation rail.
 *
 *  • Only icons render by default so the rail stays compact.
 *  • Hovering an icon reveals a floating tooltip with the module name
 *    (group-hover based so it's CSS-only, no JS needed).
 *  • Background matches the application's main dark surface (gray-900) so
 *    the rail blends seamlessly with the content area; a subtle right
 *    border separates the two.
 */

const navigation = [
  { name: "Dashboard", href: "/dashboard", icon: HiChartPie, feature: "dashboard" },
  { type: "separator" },
  { name: "Probe Statistics", href: "/table", icon: HiChartBar, feature: "probe_statistics" },
  { name: "Probe File Count", href: "/file-count", icon: HiFolder, feature: "probe_file_count" },
  { name: "Message Transport", href: "/logstash-file-count", icon: HiServer, feature: "message_transport" },
  { name: "Devices", href: "/devices", icon: HiComputerDesktop, feature: "devices" },
  { name: "Maps", href: "/maps", icon: HiMapPin, feature: "topology" },
  { type: "separator" },
  { name: "Alarms", href: "/alarms", icon: HiBellAlert, feature: "alarms" },
  { name: "Reports", href: "/reports", icon: HiDocumentChartBar, feature: "reports" },
  { type: "separator" },
  { name: "User Management", href: "/user-management", icon: HiUserGroup, feature: "user_management" },
  { name: "Audit Trail", href: "/audit-trail", icon: HiDocumentText, feature: "audit_trail" },
  { type: "separator" },
  { name: "Configuration", href: "/configuration", icon: HiCog6Tooth, feature: "configuration" },
];

function classNames(...classes) {
  return classes.filter(Boolean).join(" ");
}

export default function Sidebar() {
  const location = useLocation();
  const { can } = usePermissions();

  // Drop navigation entries the current role cannot view. Separators are
  // collapsed too so the menu doesn't end up with double dividers.
  const visibleNav = (() => {
    const out = [];
    for (const item of navigation) {
      if (item.type === "separator") {
        if (out.length > 0 && out[out.length - 1].type !== "separator") out.push(item);
        continue;
      }
      if (item.feature && !can(item.feature, "view")) continue;
      out.push(item);
    }
    while (out.length && out[out.length - 1].type === "separator") out.pop();
    return out;
  })();

  return (
    <nav
      className="fixed inset-y-0 left-0 z-40 flex w-16 flex-col
                 bg-gray-950 border-r border-gray-800/80
                 overflow-visible"
    >
      {/* Logo */}
      <div className="flex items-center justify-center p-2 shrink-0">
        <img
          alt="HM"
          src={logo}
          className="h-10 w-10 rounded-xl bg-white object-contain p-1 ring-1 ring-gray-800/60 shadow-sm"
        />
      </div>

      {/* Navigation icons — sized to fit the rail without scrolling. */}
      <div className="flex flex-1 flex-col items-stretch gap-1 px-2 pt-2 pb-4">
        {visibleNav.map((item, index) => {
          if (item.type === "separator") {
            return (
              <div
                key={`sep-${index}`}
                className="mx-1 my-2 border-t border-gray-700/60"
                aria-hidden
              />
            );
          }
          const isActive = location.pathname.startsWith(item.href);
          return (
            <Link
              key={item.name}
              to={item.href}
              aria-label={item.name}
              className={classNames(
                "group relative flex items-center justify-center rounded-md h-10 w-full",
                "transition-colors",
                isActive
                  ? "bg-theme text-white shadow-inner shadow-black/30"
                  : "text-gray-300 hover:bg-gray-800 hover:text-white"
              )}
            >
              <item.icon className="w-5 h-5" />

              {/* Hover tooltip — positioned to the right of the icon and
                  vertically centered. The outer wrapper handles placement
                  (so `translate-y` is not overwritten by the inner slide-in
                  animation), and the inner label handles fade + slide-in
                  on group-hover / group-focus. */}
              <span
                aria-hidden
                className="pointer-events-none absolute left-full top-1/2 z-50 ml-3 -translate-y-1/2"
              >
                <span
                  role="tooltip"
                  className="block whitespace-nowrap rounded-md border border-gray-700 bg-gray-800
                             px-2.5 py-1.5 text-xs font-medium text-gray-100 shadow-lg shadow-black/40
                             opacity-0 -translate-x-1 transition-[opacity,transform] duration-150 ease-out
                             group-hover:opacity-100 group-hover:translate-x-0
                             group-focus-visible:opacity-100 group-focus-visible:translate-x-0"
                >
                  {item.name}
                </span>
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
