import { createContext, useContext, useState, useEffect } from "react";

/**
 * The API base URL is composed at runtime from three pieces:
 *   - protocol  -> VITE_API_PROTOCOL (default "http"), or window.location.protocol if absent
 *   - hostname  -> ALWAYS window.location.hostname, so remote PCs that open the UI
 *                  over the LAN automatically talk to the same server that served
 *                  the page, not their own localhost.
 *   - port      -> VITE_API_PORT (default "7777")
 *   - prefix    -> VITE_API_PREFIX (default "/health_monitoring")
 *
 * `VITE_API_URL` is still honored as an explicit override for advanced setups
 * (e.g. backend behind a different hostname), BUT if it points at
 * localhost/127.0.0.1 and the browser is not on localhost, the host portion is
 * rewritten to the browser's hostname. That single rule fixes the very common
 * "works on the server PC, fails from every other PC" deployment bug.
 */

const DEFAULT_PORT = "7777";
const DEFAULT_PREFIX = "/health_monitoring";

const isLoopbackHost = (host) => {
  if (!host) return true;
  const h = host.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
};

const browserHostname = () =>
  typeof window !== "undefined" && window.location?.hostname
    ? window.location.hostname
    : "localhost";

const browserProtocol = () =>
  typeof window !== "undefined" && window.location?.protocol
    ? window.location.protocol.replace(":", "")
    : "http";

const resolveApiUrl = () => {
  const envUrl = import.meta.env.VITE_API_URL;
  const envPort = import.meta.env.VITE_API_PORT || DEFAULT_PORT;
  const envProto = import.meta.env.VITE_API_PROTOCOL || browserProtocol() || "http";

  if (envUrl) {
    try {
      const parsed = new URL(envUrl);
      if (isLoopbackHost(parsed.hostname) && !isLoopbackHost(browserHostname())) {
        parsed.hostname = browserHostname();
      }
      return parsed.toString().replace(/\/$/, "");
    } catch {
      // fall through to composed URL
    }
  }

  return `${envProto}://${browserHostname()}:${envPort}`;
};

const resolvePrefix = () => {
  const raw = import.meta.env.VITE_API_PREFIX || DEFAULT_PREFIX;
  const withSlash = raw.startsWith("/") ? raw : `/${raw}`;
  return withSlash.replace(/\/$/, "") || "/";
};

const FALLBACK_URL = resolveApiUrl();
const FALLBACK_PREFIX = resolvePrefix();
const FALLBACK_BASE = `${FALLBACK_URL.replace(/\/$/, "")}${FALLBACK_PREFIX}`;

const ApiConfigContext = createContext({
  apiBaseUrl: FALLBACK_BASE,
  apiUrl: FALLBACK_URL,
  ready: false,
});

export function ApiConfigProvider({ children }) {
  const [state, setState] = useState({
    apiBaseUrl: FALLBACK_BASE,
    apiUrl: FALLBACK_URL,
    ready: false,
  });

  useEffect(() => {
    // Backend exposes /config at the server root (no API prefix). Hit that so
    // the frontend learns the canonical apiUrl the server considers itself
    // reachable at.
    const configUrl = `${FALLBACK_URL}/config`;
    fetch(configUrl)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.apiUrl) {
          let resolved = data.apiUrl;
          try {
            const parsed = new URL(resolved);
            if (isLoopbackHost(parsed.hostname) && !isLoopbackHost(browserHostname())) {
              parsed.hostname = browserHostname();
            }
            resolved = parsed.toString().replace(/\/$/, "");
          } catch {
            // keep server-provided value as-is
          }
          setState({
            apiBaseUrl: resolved,
            apiUrl: FALLBACK_URL,
            ready: true,
          });
        } else {
          setState((s) => ({ ...s, ready: true }));
        }
      })
      .catch(() => setState((s) => ({ ...s, ready: true })));
  }, []);

  return (
    <ApiConfigContext.Provider value={state}>
      {children}
    </ApiConfigContext.Provider>
  );
}

export function useApiConfig() {
  const ctx = useContext(ApiConfigContext);
  return ctx || { apiBaseUrl: FALLBACK_BASE, apiUrl: FALLBACK_URL, ready: false };
}

export function useApiBaseUrl() {
  return useApiConfig().apiBaseUrl;
}

export function useApiUrl() {
  return useApiConfig().apiUrl;
}
