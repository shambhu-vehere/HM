import { createContext, useContext, useEffect, useMemo, useState, useCallback } from "react";
import { useApiBaseUrl } from "./ApiConfigContext";

/**
 * PermissionsContext — exposes the current user's effective permission matrix
 * plus a handful of helpers. Components gate UI as:
 *
 *   const { can } = usePermissions();
 *   if (!can("configuration", "manage")) return null;
 *
 * The value is fetched from `GET /users/me` which joins the user's role with
 * the role store. When no user is logged in we report everything as allowed
 * so the legacy behaviour (pre-RBAC) is preserved for anonymous browsing
 * during demo mode; the Navbar still hides admin-only items once the user
 * has logged in.
 */
const PermissionsContext = createContext(null);

function readCurrentUser() {
  try {
    return JSON.parse(localStorage.getItem("currentUser") || "{}");
  } catch {
    return {};
  }
}

function authHeaders(user) {
  return user?.username ? { "X-Audit-User": user.username } : {};
}

export function PermissionsProvider({ children }) {
  const apiBaseUrl = useApiBaseUrl();
  const [user, setUser] = useState(() => readCurrentUser());
  const [permissions, setPermissions] = useState({});
  const [role, setRole] = useState("");
  const [loading, setLoading] = useState(false);

  // Re-read the "currentUser" blob when other tabs update it.
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === "currentUser") setUser(readCurrentUser());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const refresh = useCallback(async () => {
    if (!user?.username) {
      setPermissions({});
      setRole("");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(
        `${apiBaseUrl}/users/me?user=${encodeURIComponent(user.username)}`,
        { headers: authHeaders(user) }
      );
      if (!res.ok) throw new Error("permission fetch failed");
      const data = await res.json();
      setPermissions(data?.permissions || {});
      setRole(data?.role || "");
    } catch {
      // Fail open — we don't want a transient backend error to lock an
      // operator out of their dashboard. Audit logs still capture intent.
      setPermissions({});
      setRole("");
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, user]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const value = useMemo(() => {
    const can = (featureId, action = "view") => {
      // Anonymous / unauthenticated: allow (the page still requires login).
      if (!user?.username) return true;
      // Administrative built-in role always wins.
      if (String(role).toLowerCase() === "admin") return true;
      const p = permissions?.[featureId];
      if (!p) return false;
      if (action === "manage") return Boolean(p.manage);
      return Boolean(p.view) || Boolean(p.manage);
    };
    return {
      username: user?.username || "",
      role,
      permissions,
      loading,
      refresh,
      can,
    };
  }, [user, role, permissions, loading, refresh]);

  return (
    <PermissionsContext.Provider value={value}>{children}</PermissionsContext.Provider>
  );
}

export function usePermissions() {
  const ctx = useContext(PermissionsContext);
  if (!ctx) {
    // Safe default for components rendered outside the provider (unlikely).
    return {
      username: "",
      role: "",
      permissions: {},
      loading: false,
      refresh: () => {},
      can: () => true,
    };
  }
  return ctx;
}
