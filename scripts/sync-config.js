/**
 * Reads config.yml and updates frontend/.env with the API port, protocol, and
 * prefix. The frontend combines these at runtime with the browser's current
 * hostname so the UI works both locally and from any PC on the LAN without a
 * rebuild.
 *
 * Run from project root: node scripts/sync-config.js
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import yaml from "js-yaml";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, "..");
const configPath = path.join(rootDir, "config.yml");
const envPath = path.join(rootDir, "frontend", ".env");

const defaultConfig = {
  api: { port: 7777, prefix: "/health_monitoring", protocol: "http" },
  gui: { port: 8080 },
};

let config = defaultConfig;
try {
  const raw = fs.readFileSync(configPath, "utf-8");
  config = yaml.load(raw) || config;
} catch (err) {
  console.warn("Could not read config.yml, using defaults:", err.message);
}

const api = config.api || defaultConfig.api;
const port = String(api.port ?? 7777);
const prefix = (api.prefix || "/health_monitoring").replace(/\/$/, "") || "/health_monitoring";
const protocol = api.protocol || "http";

// Managed keys — any stale values we write are authoritative. Notably we no
// longer emit VITE_API_URL (it used to contain "http://localhost:7777", which
// broke remote browsers that would then try to hit their own loopback).
const MANAGED_KEYS = new Set([
  "VITE_API_URL",
  "VITE_API_PORT",
  "VITE_API_PROTOCOL",
  "VITE_API_PREFIX",
]);

let envContent = "";
try {
  envContent = fs.readFileSync(envPath, "utf-8");
} catch {
  // .env may not exist yet
}

const lines = envContent.split("\n").filter((line) => {
  const key = line.trim().split("=")[0]?.trim();
  return !MANAGED_KEYS.has(key);
});

if (lines.length && lines[lines.length - 1].trim() !== "") {
  lines.push("");
}
lines.push("# Synced from config.yml (run: node scripts/sync-config.js)");
lines.push("# NOTE: VITE_API_URL is intentionally NOT written here — the frontend");
lines.push("# derives the host from window.location.hostname so remote PCs reach");
lines.push("# the same backend that served them the page. Set VITE_API_URL");
lines.push("# manually only if you need to point at a different hostname.");
lines.push(`VITE_API_PORT=${port}`);
lines.push(`VITE_API_PROTOCOL=${protocol}`);
lines.push(`VITE_API_PREFIX=${prefix}`);

fs.writeFileSync(envPath, lines.join("\n").trimEnd() + "\n", "utf-8");
console.log("Synced config to frontend/.env:");
console.log("  VITE_API_PORT =", port);
console.log("  VITE_API_PROTOCOL =", protocol);
console.log("  VITE_API_PREFIX =", prefix);
