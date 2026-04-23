/**
 * Last-resort API URL used by socket helpers when no apiUrl prop is passed.
 * Mirrors the logic in ApiConfigContext: prefer window.location.hostname so
 * remote PCs always reach the server that served them the page.
 */
const DEFAULT_PORT = "7777";

const isLoopback = (host) => {
  if (!host) return true;
  const h = host.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
};

export function runtimeApiUrl() {
  const hostname =
    typeof window !== "undefined" && window.location?.hostname
      ? window.location.hostname
      : "localhost";
  const protocol =
    import.meta.env.VITE_API_PROTOCOL ||
    (typeof window !== "undefined" && window.location?.protocol
      ? window.location.protocol.replace(":", "")
      : "http");
  const port = import.meta.env.VITE_API_PORT || DEFAULT_PORT;

  const envUrl = import.meta.env.VITE_API_URL;
  if (envUrl) {
    try {
      const parsed = new URL(envUrl);
      if (isLoopback(parsed.hostname) && !isLoopback(hostname)) {
        parsed.hostname = hostname;
      }
      return parsed.toString().replace(/\/$/, "");
    } catch {
      // fall through
    }
  }

  return `${protocol}://${hostname}:${port}`;
}
