/**
 * AlarmsContext — real-time, PRTG-style alarm counters for the top bar.
 *
 * Subscribes to the three live socket.io streams that describe "what is
 * currently up / warning / down across the whole deployment":
 *   - `devices-data`   → per-sensor status (ok | warning | down) on every
 *                         OS and iLO sensor of every registered device.
 *   - `switches-data`  → per-switch aggregate status + per-port operStatus.
 *   - `servicesStatus` → per-server map of important-service states
 *                         ("active" / "inactive").
 *
 * The context exposes rolled-up counts (`up`, `warning`, `down`, `total`)
 * plus a tiny bit of UI state (`activeCategory`) so the status bar can
 * highlight the currently-selected filter category.
 *
 * Rationale for doing this client-side: every page already renders live
 * data from these sockets, so aggregating them once at a high level
 * avoids any extra backend load and gives sub-second updates (no polling).
 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import io from "socket.io-client";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";
import { useApiConfig } from "./ApiConfigContext";

const AlarmsContext = createContext({
  counts: { up: 0, warning: 0, down: 0, total: 0 },
  activeCategory: "all",
  setActiveCategory: () => {},
});

// Singleton socket so the context doesn't spawn an extra connection when
// other pages (DevicesPage, SwitchesSection, …) also use sockets.
let alarmsSocket = null;
function getSocket(apiUrl) {
  if (!alarmsSocket) alarmsSocket = io(apiUrl || runtimeApiUrl());
  return alarmsSocket;
}

function countDevices(devices) {
  let up = 0;
  let warning = 0;
  let down = 0;
  for (const d of devices || []) {
    for (const s of d.osSensors || []) {
      if (s.status === "ok") up += 1;
      else if (s.status === "warning") warning += 1;
      else if (s.status === "down" || s.status === "critical") down += 1;
    }
    for (const s of d.iloSensors || []) {
      if (s.status === "ok") up += 1;
      else if (s.status === "warning") warning += 1;
      else if (s.status === "down" || s.status === "critical") down += 1;
    }
  }
  return { up, warning, down };
}

function countSwitches(switches) {
  let up = 0;
  let warning = 0;
  let down = 0;
  for (const sw of switches || []) {
    const s = sw.status;
    if (s === "ok") up += 1;
    else if (s === "warning") warning += 1;
    else if (s === "critical") down += 1;

    // Per-port contribution — only emit non-zero when the port sensor is
    // actually collected (ports[] is empty when the sensor is disabled).
    for (const p of sw.ports || []) {
      if (p.operStatus === "up" && p.status === "ok") up += 1;
      else if (p.status === "warning" || p.operStatus === "dormant") warning += 1;
      else if (p.operStatus === "down" || p.status === "critical") down += 1;
    }
  }
  return { up, warning, down };
}

function countServices(entries) {
  let up = 0;
  let down = 0;
  for (const entry of entries || []) {
    const svcMap = entry?.services || {};
    for (const value of Object.values(svcMap)) {
      const v = String(value).toLowerCase();
      if (v === "active" || v === "up" || v === "running") up += 1;
      else down += 1;
    }
  }
  return { up, warning: 0, down };
}

export function AlarmsProvider({ children }) {
  const { apiUrl, ready } = useApiConfig();
  const [devices, setDevices] = useState([]);
  const [switches, setSwitches] = useState([]);
  const [services, setServices] = useState([]);
  const [activeCategory, setActiveCategory] = useState("all");

  useEffect(() => {
    if (!ready) return undefined;
    const socket = getSocket(apiUrl);
    const onDevices = (p) => setDevices(Array.isArray(p) ? p : []);
    const onSwitches = (p) => setSwitches(Array.isArray(p) ? p : []);
    const onServices = (p) => setServices(Array.isArray(p) ? p : []);
    socket.on("devices-data", onDevices);
    socket.on("switches-data", onSwitches);
    socket.on("servicesStatus", onServices);
    return () => {
      socket.off("devices-data", onDevices);
      socket.off("switches-data", onSwitches);
      socket.off("servicesStatus", onServices);
    };
  }, [apiUrl, ready]);

  const counts = useMemo(() => {
    const d = countDevices(devices);
    const sw = countSwitches(switches);
    const svc = countServices(services);
    const up = d.up + sw.up + svc.up;
    const warning = d.warning + sw.warning + svc.warning;
    const down = d.down + sw.down + svc.down;
    return { up, warning, down, total: up + warning + down };
  }, [devices, switches, services]);

  const value = useMemo(
    () => ({ counts, activeCategory, setActiveCategory }),
    [counts, activeCategory]
  );

  return <AlarmsContext.Provider value={value}>{children}</AlarmsContext.Provider>;
}

export function useAlarms() {
  return useContext(AlarmsContext);
}
