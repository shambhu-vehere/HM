/**
 * In-memory polling config, sourced from config.yml and mutable at runtime
 * through the Configuration → Notifications screen.
 *
 * Two distinct polling domains are tracked here:
 *   1. Probe pooling  — Probe Statistics, Message Transport, LB (SSH fan-out).
 *      Keys: `refresh_interval_seconds`, `concurrency`, `initial_connect_delay_ms`.
 *   2. Core pooling   — Devices (iLO/OS) and Network (Switches / Ports).
 *      Keys: `devices_refresh_interval_seconds`, `switches_refresh_interval_seconds`.
 *
 * The split lets operators dial the expensive SSH probe fan-out independently
 * from the cheaper SNMP / device polls. Changes to interval values take
 * effect on the next scheduled tick via `setPollingConfig(...)`.
 */

const DEFAULTS = {
  refresh_interval_seconds: 60,
  concurrency: 80,
  initial_connect_delay_ms: 50,
  devices_refresh_interval_seconds: 10,
  switches_refresh_interval_seconds: 30,
};

// Hard min / max bounds — validated on both read (config.yml) and write
// (PUT /config/core-polling) so users can't lock the system up with a 0-second
// interval or starve the UI with, say, a full-day interval.
const BOUNDS = {
  refresh_interval_seconds: { min: 10, max: 3600 },
  concurrency: { min: 5, max: 500 },
  initial_connect_delay_ms: { min: 0, max: 5000 },
  devices_refresh_interval_seconds: { min: 5, max: 3600 },
  switches_refresh_interval_seconds: { min: 5, max: 3600 },
};

let state = {
  refreshIntervalMs: DEFAULTS.refresh_interval_seconds * 1000,
  concurrency: DEFAULTS.concurrency,
  initialConnectDelayMs: DEFAULTS.initial_connect_delay_ms,
  devicesRefreshIntervalMs: DEFAULTS.devices_refresh_interval_seconds * 1000,
  switchesRefreshIntervalMs: DEFAULTS.switches_refresh_interval_seconds * 1000,
};

// Hooks invoked after a successful `setPollingConfig` so long-running
// schedulers (devicesPolling, switchesPolling, genericDevices) can pick up
// a new interval without requiring a backend restart.
//
// Multiple listeners are supported per domain because the "devices" cadence
// drives both the primary device/iLO poller and the auxiliary generic
// device (Storage / UPS / Packet Broker / SAN Switch) reachability poller.
const onDevicesIntervalChange = [];
const onSwitchesIntervalChange = [];

function clamp(value, { min, max }, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function getPollingConfig() {
  return { ...state };
}

export function getPollingBounds() {
  return { ...BOUNDS };
}

export function setPollingConfig(updates) {
  let devicesChanged = false;
  let switchesChanged = false;

  if (updates.refresh_interval_seconds != null) {
    const sec = clamp(
      updates.refresh_interval_seconds,
      BOUNDS.refresh_interval_seconds,
      DEFAULTS.refresh_interval_seconds
    );
    state.refreshIntervalMs = sec * 1000;
  }
  if (updates.concurrency != null) {
    state.concurrency = clamp(
      updates.concurrency,
      BOUNDS.concurrency,
      DEFAULTS.concurrency
    );
  }
  if (updates.initial_connect_delay_ms != null) {
    state.initialConnectDelayMs = clamp(
      updates.initial_connect_delay_ms,
      BOUNDS.initial_connect_delay_ms,
      DEFAULTS.initial_connect_delay_ms
    );
  }
  if (updates.devices_refresh_interval_seconds != null) {
    const sec = clamp(
      updates.devices_refresh_interval_seconds,
      BOUNDS.devices_refresh_interval_seconds,
      DEFAULTS.devices_refresh_interval_seconds
    );
    const nextMs = sec * 1000;
    if (nextMs !== state.devicesRefreshIntervalMs) devicesChanged = true;
    state.devicesRefreshIntervalMs = nextMs;
  }
  if (updates.switches_refresh_interval_seconds != null) {
    const sec = clamp(
      updates.switches_refresh_interval_seconds,
      BOUNDS.switches_refresh_interval_seconds,
      DEFAULTS.switches_refresh_interval_seconds
    );
    const nextMs = sec * 1000;
    if (nextMs !== state.switchesRefreshIntervalMs) switchesChanged = true;
    state.switchesRefreshIntervalMs = nextMs;
  }

  // Fire the hot-reload hooks only after state is fully updated so listeners
  // reading `getPollingConfig()` see a consistent snapshot.
  if (devicesChanged) {
    for (const cb of onDevicesIntervalChange) {
      try { cb(state.devicesRefreshIntervalMs); } catch { /* ignore */ }
    }
  }
  if (switchesChanged) {
    for (const cb of onSwitchesIntervalChange) {
      try { cb(state.switchesRefreshIntervalMs); } catch { /* ignore */ }
    }
  }

  return getPollingConfig();
}

export function initFromConfig(appConfig) {
  const sp = appConfig?.server_polling || {};
  const cp = appConfig?.core_polling || {};
  state = {
    refreshIntervalMs:
      clamp(sp.refresh_interval_seconds, BOUNDS.refresh_interval_seconds, DEFAULTS.refresh_interval_seconds) * 1000,
    concurrency:
      clamp(sp.concurrency, BOUNDS.concurrency, DEFAULTS.concurrency),
    initialConnectDelayMs:
      clamp(sp.initial_connect_delay_ms, BOUNDS.initial_connect_delay_ms, DEFAULTS.initial_connect_delay_ms),
    devicesRefreshIntervalMs:
      clamp(cp.devices_refresh_interval_seconds, BOUNDS.devices_refresh_interval_seconds, DEFAULTS.devices_refresh_interval_seconds) * 1000,
    switchesRefreshIntervalMs:
      clamp(cp.switches_refresh_interval_seconds, BOUNDS.switches_refresh_interval_seconds, DEFAULTS.switches_refresh_interval_seconds) * 1000,
  };
  return getPollingConfig();
}

/**
 * YAML shapes for persistence. Two separate sections keep the file readable
 * and let future polling domains (e.g. probe metrics) grow without bloating
 * a single `server_polling` block.
 */
export function toServerPollingYamlShape() {
  return {
    refresh_interval_seconds: Math.round(state.refreshIntervalMs / 1000),
    concurrency: state.concurrency,
    initial_connect_delay_ms: state.initialConnectDelayMs,
  };
}

export function toCorePollingYamlShape() {
  return {
    devices_refresh_interval_seconds: Math.round(state.devicesRefreshIntervalMs / 1000),
    switches_refresh_interval_seconds: Math.round(state.switchesRefreshIntervalMs / 1000),
  };
}

// Kept for backwards compatibility with earlier callers.
export function toYamlShape() {
  return toServerPollingYamlShape();
}

export function setOnDevicesIntervalChange(cb) {
  if (typeof cb !== "function") return;
  if (!onDevicesIntervalChange.includes(cb)) onDevicesIntervalChange.push(cb);
}

export function setOnSwitchesIntervalChange(cb) {
  if (typeof cb !== "function") return;
  if (!onSwitchesIntervalChange.includes(cb)) onSwitchesIntervalChange.push(cb);
}
