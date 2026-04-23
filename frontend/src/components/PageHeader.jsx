/**
 * PageHeader — top bar rendered across every authenticated route.
 *
 * Layout (left → right):
 *   [ title ] [ grouping selector ]  ……  [ alarm status bar ] [ user menu ]
 *
 * Previously carried an "Auto-Refresh" checkbox and an "Export PDF" button;
 * both were removed in favour of:
 *   - a real-time PRTG-style alarm status bar (replaces auto-refresh — the
 *     counts update directly off the live socket streams, so there is no
 *     need for a page reload), and
 *   - per-page export buttons in the pages that actually produce reports
 *     (e.g. Alarms already has its own PDF/CSV buttons inside the body).
 */
import { useState, useRef, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import {
  HiArrowRightOnRectangle,
  HiChevronDown,
  HiUserCircle,
} from "react-icons/hi2";
import { useApiBaseUrl } from "../contexts/ApiConfigContext";
import { useDataGridHeader } from "../contexts/DataGridHeaderContext";
import ProfileSettingsModal from "./ProfileSettingsModal";
import AlarmStatusBar from "./AlarmStatusBar";

export default function PageHeader({ title, onLogout }) {
  const navigate = useNavigate();
  const apiBaseUrl = useApiBaseUrl();
  const { groupBy, setGroupBy, options } = useDataGridHeader();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef(null);
  const [currentUsername, setCurrentUsername] = useState(() => {
    try {
      const raw = localStorage.getItem("currentUser");
      if (!raw) return "";
      const parsed = JSON.parse(raw);
      return parsed?.username ? String(parsed.username) : "";
    } catch {
      return "";
    }
  });
  const [profileOpen, setProfileOpen] = useState(false);

  useEffect(() => {
    function handleClickOutside(event) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setDropdownOpen(false);
      }
    }
    if (dropdownOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [dropdownOpen]);

  const handleLogout = () => {
    setDropdownOpen(false);
    onLogout?.();
    // Fire-and-forget audit entry before we drop the local session. Using
    // keepalive so the request still goes out even as React unmounts and we
    // navigate away. The server-side handler filters empty usernames.
    try {
      if (currentUsername) {
        fetch(`${apiBaseUrl}/logout`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: currentUsername }),
          keepalive: true,
        }).catch(() => {});
      }
    } catch (_) {
      /* ignore */
    }
    try {
      localStorage.removeItem("currentUser");
    } catch (_) {
      /* ignore */
    }
    setCurrentUsername("");
    navigate("/login");
  };

  return (
    <header className="flex items-center justify-between gap-4 h-14 px-4 bg-gray-950 border-b border-gray-800/80 shrink-0">
      <div className="flex items-center gap-3 min-w-0">
        <h1 className="text-xl font-semibold text-gray-100 truncate">
          {title}
        </h1>
        {options.length > 0 && (
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200 shrink-0">
            <span className="font-medium">Group by:</span>
            <select
              value={groupBy}
              onChange={(e) => setGroupBy(e.target.value)}
              className="border border-gray-300 dark:border-gray-600 rounded px-2 py-1.5 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
            >
              <option value="">None</option>
              {options.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="flex items-center gap-4 shrink-0">
        <AlarmStatusBar />
        <div className="relative" ref={dropdownRef}>
          <button
            type="button"
            onClick={() => setDropdownOpen((open) => !open)}
            className="flex items-center gap-2 px-4 py-2 rounded-lg text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 font-medium transition-colors"
            aria-expanded={dropdownOpen}
            aria-haspopup="true"
          >
            <HiArrowRightOnRectangle className="w-5 h-5" />
            <span>{currentUsername || "Logout"}</span>
            <HiChevronDown className={`w-4 h-4 transition-transform ${dropdownOpen ? "rotate-180" : ""}`} />
          </button>
          {dropdownOpen && (
            <div className="absolute right-0 top-full mt-1 py-1 w-48 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg shadow-lg z-50">
              {currentUsername && (
                <button
                  type="button"
                  onClick={() => {
                    setDropdownOpen(false);
                    setProfileOpen(true);
                  }}
                  className="flex items-center gap-2 w-full px-4 py-2 text-left text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-600 rounded-md text-sm font-medium"
                >
                  <HiUserCircle className="w-4 h-4 shrink-0" />
                  Profile Settings
                </button>
              )}
              <button
                type="button"
                onClick={handleLogout}
                className="flex items-center gap-2 w-full px-4 py-2 text-left text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-600 rounded-md text-sm font-medium"
              >
                <HiArrowRightOnRectangle className="w-4 h-4 shrink-0" />
                Logout
              </button>
            </div>
          )}
        </div>
      </div>
      {profileOpen && currentUsername && (
        <ProfileSettingsModal
          username={currentUsername}
          apiBaseUrl={apiBaseUrl}
          onClose={() => setProfileOpen(false)}
        />
      )}
    </header>
  );
}
