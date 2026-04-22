/**
 * In-memory server polling config (refresh interval, concurrency, stagger).
 * Initialized from config.yml at startup; refresh_interval can be updated at runtime via config API.
 */

const DEFAULTS = {
  refresh_interval_seconds: 60,
  concurrency: 80,
  initial_connect_delay_ms: 50,
};

let state = {
  refreshIntervalMs: DEFAULTS.refresh_interval_seconds * 1000,
  concurrency: DEFAULTS.concurrency,
  initialConnectDelayMs: DEFAULTS.initial_connect_delay_ms,
};

export function getPollingConfig() {
  return { ...state };
}

export function setPollingConfig(updates) {
  if (updates.refresh_interval_seconds != null) {
    const sec = Math.max(10, Math.min(3600, Number(updates.refresh_interval_seconds) || 60));
    state.refreshIntervalMs = sec * 1000;
  }
  if (updates.concurrency != null) {
    state.concurrency = Math.max(5, Math.min(500, Number(updates.concurrency) || 80));
  }
  if (updates.initial_connect_delay_ms != null) {
    state.initialConnectDelayMs = Math.max(0, Math.min(5000, Number(updates.initial_connect_delay_ms) ?? 50));
  }
  return getPollingConfig();
}

export function initFromConfig(appConfig) {
  const sp = appConfig?.server_polling || {};
  const refreshSec = Math.max(10, Math.min(3600, Number(sp.refresh_interval_seconds) || DEFAULTS.refresh_interval_seconds));
  const concurrency = Math.max(5, Math.min(500, Number(sp.concurrency) || DEFAULTS.concurrency));
  const delayMs = Math.max(0, Math.min(5000, Number(sp.initial_connect_delay_ms) ?? DEFAULTS.initial_connect_delay_ms));
  state = {
    refreshIntervalMs: refreshSec * 1000,
    concurrency,
    initialConnectDelayMs: delayMs,
  };
  return getPollingConfig();
}

export function toYamlShape() {
  return {
    refresh_interval_seconds: Math.round(state.refreshIntervalMs / 1000),
    concurrency: state.concurrency,
    initial_connect_delay_ms: state.initialConnectDelayMs,
  };
}
