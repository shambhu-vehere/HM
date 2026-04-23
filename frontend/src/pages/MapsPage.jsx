/**
 * Network Topology Map — a view-only, interactive visualization of every
 * configured server and its connection(s) to network switches.
 *
 * Source of truth:
 *   • Static config   : `/topology` joined payload (devices + switches + links)
 *   • Live status     : `devices-data` (per-device sensor snapshots) and
 *                       `switches-data` (per-switch reachability + per-port
 *                       operStatus) — same streams the Dashboard already uses.
 *
 * Visualisation is a zero-dependency SVG canvas with pan/zoom (no external
 * graph library). Switches occupy the top row; each linked device hangs
 * directly below its switch in a grid; orphan devices (no links) wrap to a
 * final "Unlinked" row. Edges are quadratic-bezier curves whose stroke follows
 * the device status (green=Active, amber=Unknown, red=Inactive) — the edge
 * pulses red when the device OR its switch port is down, giving operators an
 * immediate "faulty connection" cue.
 *
 * Features:
 *   ✓ Interactive pan / wheel-zoom / fit-to-screen
 *   ✓ Real-time status via socket.io
 *   ✓ Filters: status, switch, system, free-text search
 *   ✓ Drill-down: click a device to open the existing DeviceDetailsModal
 *   ✓ Auto layout (layered tree)
 *   ✓ Smart alerts: pulsing glow on down devices / faulty links
 *   ✓ Export to PNG + PDF
 *   ✓ Scales to 200+ nodes (SVG transforms are GPU-accelerated)
 *
 * The Map tab is explicitly read-only — all add/edit/delete flows live in
 * Configuration › Map Configuration so the monitoring surface never shows
 * destructive controls.
 */
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import io from "socket.io-client";
import html2canvas from "html2canvas";
import jsPDF from "jspdf";
import {
  HiArrowsPointingOut,
  HiMagnifyingGlassPlus,
  HiMagnifyingGlassMinus,
  HiArrowPath,
  HiArrowDownTray,
  HiFunnel,
  HiXMark,
  HiServer,
  HiSignal,
  HiQuestionMarkCircle,
  HiMapPin,
  HiEye,
} from "react-icons/hi2";
import { useApiBaseUrl, useApiConfig } from "../contexts/ApiConfigContext";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";
import DeviceDetailsModal from "../components/DeviceDetailsModal";

/* ─── colour palette (matches Devices/Dashboard) ───────────────────────── */
const COLORS = {
  bg: "#0b1220",
  panel: "#111827",
  panelBorder: "rgba(148,163,184,0.18)",
  ok: "#B5D510",
  okDark: "#7c9409",
  warning: "#FFCC00",
  down: "#D8251B",
  unknown: "#64748b",
  switchFill: "#1e293b",
  deviceFill: "#111827",
  edge: "#64748b",
  text: "#e5e7eb",
  textDim: "#94a3b8",
};

/* ─── canvas geometry ──────────────────────────────────────────────────── */
const SWITCH_W = 220;
const SWITCH_H = 96;
const DEVICE_W = 180;
const DEVICE_H = 82;
const H_GAP = 40; // horizontal gap between nodes in a row
const V_GAP = 70; // vertical gap between rows
const DEVICES_PER_ROW = 6;
const TOP_PADDING = 80;
const LEFT_PADDING = 60;

/* ─── singleton socket (shared across the app) ─────────────────────────── */
let mapsSocket = null;
function getSocket(apiUrl) {
  if (!mapsSocket) mapsSocket = io(apiUrl || runtimeApiUrl());
  return mapsSocket;
}

/* ─── helpers ──────────────────────────────────────────────────────────── */

/** Compute a device's aggregate live status from its `devices-data` entry.
 *  Returns "active" | "inactive" | "unknown".
 */
function deriveDeviceStatus(liveEntry) {
  if (!liveEntry) return "unknown";
  const sensors = [
    ...(Array.isArray(liveEntry.osSensors) ? liveEntry.osSensors : []),
    ...(Array.isArray(liveEntry.iloSensors) ? liveEntry.iloSensors : []),
  ];
  if (sensors.length === 0) return "unknown";
  const downCount = sensors.filter(
    (s) => s.status === "critical" || s.status === "down"
  ).length;
  const okCount = sensors.filter((s) => s.status === "ok").length;
  if (okCount > 0) return "active";
  if (downCount === sensors.length) return "inactive";
  if (downCount > 0 && okCount === 0) return "inactive";
  return "unknown";
}

/** Find the port descriptor emitted on `switches-data` for a given ifIndex. */
function findPort(switchLive, ifIndex) {
  if (!switchLive || !Array.isArray(switchLive.ports) || ifIndex == null) {
    return null;
  }
  return switchLive.ports.find((p) => Number(p.ifIndex) === Number(ifIndex));
}

/** Best-effort name for a port: live alias → configured portName → "Port N". */
function portLabel(link, switchLive) {
  const live = findPort(switchLive, link.switchIfIndex);
  if (live?.name) return live.name;
  if (link.portName) return link.portName;
  if (link.switchIfIndex != null) return `Port ${link.switchIfIndex}`;
  return "—";
}

/* ─── layered tree layout ─────────────────────────────────────────────── */

/**
 * Deterministic top-down layout. Switches are placed on a single row; each
 * device is anchored below its (first) linked switch. Devices with multiple
 * links still render once — they're placed under their first switch and the
 * remaining edges route back up to the other switches. Unlinked devices are
 * parked at the bottom in their own row so the operator immediately spots
 * "floating" inventory that still needs a connection.
 */
function layoutGraph(switches, devices, links) {
  // Index by id for O(1) lookups.
  const switchIndex = new Map(switches.map((s, i) => [s.id, i]));

  // For each device, collect all switches it's linked to (in link order).
  const devSwitchIds = new Map();
  for (const l of links) {
    if (!devSwitchIds.has(l.deviceId)) devSwitchIds.set(l.deviceId, []);
    devSwitchIds.get(l.deviceId).push(l.switchId);
  }

  // Group devices per anchor switch (first switch they connect to).
  const switchBuckets = new Map();
  for (const d of devices) switchBuckets.set(d.id, switchBuckets.get(d.id));
  const anchored = new Map();
  const orphans = [];
  for (const d of devices) {
    const sids = devSwitchIds.get(d.id);
    if (!sids || sids.length === 0) {
      orphans.push(d);
      continue;
    }
    const anchor = sids[0];
    if (!anchored.has(anchor)) anchored.set(anchor, []);
    anchored.get(anchor).push(d);
  }

  // Horizontal slotting — every switch reserves at least `DEVICES_PER_ROW`
  // worth of horizontal real-estate so its devices fit directly underneath
  // without colliding with the next switch's column.
  const switchCols = switches.map((sw) => {
    const bucket = anchored.get(sw.id) || [];
    const rowsNeeded = Math.max(1, Math.ceil(bucket.length / DEVICES_PER_ROW));
    const widthSlots = Math.min(bucket.length || 1, DEVICES_PER_ROW);
    return { sw, bucket, rowsNeeded, widthSlots };
  });

  // Assign x-coordinates for every switch column.
  let cursorX = LEFT_PADDING;
  const nodes = [];
  const switchCenter = new Map();
  for (const col of switchCols) {
    const colWidth = Math.max(SWITCH_W, col.widthSlots * DEVICE_W + (col.widthSlots - 1) * H_GAP);
    const switchX = cursorX + colWidth / 2 - SWITCH_W / 2;
    nodes.push({
      kind: "switch",
      id: col.sw.id,
      x: switchX,
      y: TOP_PADDING,
      w: SWITCH_W,
      h: SWITCH_H,
      data: col.sw,
    });
    switchCenter.set(col.sw.id, {
      cx: switchX + SWITCH_W / 2,
      cy: TOP_PADDING + SWITCH_H,
      topY: TOP_PADDING,
      leftX: switchX,
      rightX: switchX + SWITCH_W,
    });

    // Layout devices under this switch in rows.
    col.bucket.forEach((dev, idx) => {
      const row = Math.floor(idx / DEVICES_PER_ROW);
      const colInRow = idx % DEVICES_PER_ROW;
      const rowDeviceCount = Math.min(
        DEVICES_PER_ROW,
        col.bucket.length - row * DEVICES_PER_ROW
      );
      const rowWidth = rowDeviceCount * DEVICE_W + (rowDeviceCount - 1) * H_GAP;
      const rowStartX = cursorX + colWidth / 2 - rowWidth / 2;
      const dx = rowStartX + colInRow * (DEVICE_W + H_GAP);
      const dy = TOP_PADDING + SWITCH_H + V_GAP + row * (DEVICE_H + V_GAP);
      nodes.push({
        kind: "device",
        id: dev.id,
        x: dx,
        y: dy,
        w: DEVICE_W,
        h: DEVICE_H,
        data: dev,
      });
    });

    cursorX += colWidth + H_GAP * 2;
  }

  // Orphans — park below everything in their own "Unlinked" row(s).
  const orphanStartY =
    TOP_PADDING +
    SWITCH_H +
    V_GAP +
    Math.max(
      0,
      ...switchCols.map((c) => c.rowsNeeded * (DEVICE_H + V_GAP))
    ) +
    V_GAP;
  orphans.forEach((dev, idx) => {
    const row = Math.floor(idx / DEVICES_PER_ROW);
    const colInRow = idx % DEVICES_PER_ROW;
    const dx = LEFT_PADDING + colInRow * (DEVICE_W + H_GAP);
    const dy = orphanStartY + row * (DEVICE_H + V_GAP);
    nodes.push({
      kind: "device",
      id: dev.id,
      x: dx,
      y: dy,
      w: DEVICE_W,
      h: DEVICE_H,
      data: dev,
      orphan: true,
    });
  });

  // Canvas extents — pad right/bottom so the fit-to-screen math has slack.
  const maxX =
    Math.max(
      cursorX,
      LEFT_PADDING + Math.min(orphans.length, DEVICES_PER_ROW) * (DEVICE_W + H_GAP)
    ) + LEFT_PADDING;
  const maxY =
    Math.max(
      orphanStartY + Math.ceil(orphans.length / DEVICES_PER_ROW) * (DEVICE_H + V_GAP),
      TOP_PADDING +
        SWITCH_H +
        V_GAP +
        Math.max(
          1,
          ...switchCols.map((c) => c.rowsNeeded)
        ) *
          (DEVICE_H + V_GAP)
    ) + TOP_PADDING;

  return {
    nodes,
    switchIndex,
    switchCenter,
    width: maxX,
    height: maxY,
  };
}

/* ─── node components ──────────────────────────────────────────────────── */

/** Compact "rack" tile for a switch. */
function SwitchNode({ node, liveStatus, isFiltered, onClick }) {
  const { data, x, y, w, h } = node;
  const statusColor =
    liveStatus === "ok"
      ? COLORS.ok
      : liveStatus === "warning"
        ? COLORS.warning
        : liveStatus === "critical"
          ? COLORS.down
          : COLORS.unknown;

  return (
    <g
      transform={`translate(${x},${y})`}
      opacity={isFiltered ? 0.25 : 1}
      onClick={onClick}
      style={{ cursor: "pointer" }}
    >
      <rect
        width={w}
        height={h}
        rx={10}
        fill={COLORS.switchFill}
        stroke={statusColor}
        strokeWidth={2}
      />
      {/* chassis slots — decorative, hints "network switch" */}
      <g fill="#334155">
        {Array.from({ length: 12 }).map((_, i) => (
          <rect key={i} x={16 + i * 15} y={h - 16} width={10} height={6} rx={1.5} />
        ))}
      </g>
      <circle cx={14} cy={14} r={4} fill={statusColor} />
      <text x={26} y={18} fill={COLORS.text} fontSize={13} fontWeight={600}>
        {truncate(data.name, 20)}
      </text>
      <text x={14} y={40} fill={COLORS.textDim} fontSize={11} fontFamily="ui-monospace,Menlo,monospace">
        {truncate(data.host, 24)}
      </text>
      <text x={14} y={58} fill={COLORS.textDim} fontSize={10.5}>
        {(data.vendor || "generic").toUpperCase()} · {data.configuredPorts?.length || 0} port(s)
      </text>
    </g>
  );
}

/** Compact card for a device. */
function DeviceNode({ node, status, isFiltered, onClick }) {
  const { data, x, y, w, h, orphan } = node;
  const color =
    status === "active"
      ? COLORS.ok
      : status === "inactive"
        ? COLORS.down
        : COLORS.unknown;
  const pulse = status === "inactive";

  return (
    <g
      transform={`translate(${x},${y})`}
      opacity={isFiltered ? 0.22 : 1}
      onClick={onClick}
      style={{ cursor: "pointer" }}
      className={pulse ? "vx-pulse" : ""}
    >
      <rect
        width={w}
        height={h}
        rx={9}
        fill={COLORS.deviceFill}
        stroke={color}
        strokeWidth={pulse ? 2.4 : 1.6}
        strokeDasharray={orphan ? "4 3" : "0"}
      />
      <circle cx={12} cy={12} r={4} fill={color} />
      <text x={24} y={16} fill={COLORS.text} fontSize={12} fontWeight={600}>
        {truncate(data.name, 22)}
      </text>
      <text x={12} y={36} fill={COLORS.textDim} fontSize={11} fontFamily="ui-monospace,Menlo,monospace">
        {truncate(data.os?.host || "—", 24)}
      </text>
      <g transform={`translate(12,${h - 22})`}>
        <rect
          width={62}
          height={16}
          rx={8}
          fill={
            status === "active"
              ? "rgba(181,213,16,0.16)"
              : status === "inactive"
                ? "rgba(216,37,27,0.18)"
                : "rgba(148,163,184,0.18)"
          }
        />
        <text
          x={31}
          y={12}
          fill={color}
          fontSize={10.5}
          fontWeight={700}
          textAnchor="middle"
        >
          {status === "active" ? "ACTIVE" : status === "inactive" ? "INACTIVE" : "UNKNOWN"}
        </text>
      </g>
      {orphan && (
        <text
          x={w - 10}
          y={h - 10}
          fill={COLORS.textDim}
          fontSize={9.5}
          fontStyle="italic"
          textAnchor="end"
        >
          unlinked
        </text>
      )}
    </g>
  );
}

function truncate(s, n) {
  const str = String(s ?? "");
  return str.length > n ? str.slice(0, n - 1) + "…" : str;
}

/* ─── page ─────────────────────────────────────────────────────────────── */

export default function MapsPage() {
  const apiBaseUrl = useApiBaseUrl();
  const { apiUrl, ready } = useApiConfig();

  // ── server-side topology snapshot (joined) ─────────────────────────────
  const [snapshot, setSnapshot] = useState({
    devices: [],
    switches: [],
    links: [],
  });

  // ── live status streams ───────────────────────────────────────────────
  const [devicesLive, setDevicesLive] = useState([]); // devices-data
  const [switchesLive, setSwitchesLive] = useState([]); // switches-data
  const [lastUpdated, setLastUpdated] = useState(null);

  // ── UI state ──────────────────────────────────────────────────────────
  const [detailsDevice, setDetailsDevice] = useState(null);
  const [hoverEdge, setHoverEdge] = useState(null); // {deviceId, switchId, portLabel, status}
  const [filters, setFilters] = useState({
    status: "all", // all | active | inactive
    system: "all",
    switchId: "all",
    search: "",
  });
  const [showLegend, setShowLegend] = useState(true);
  const [exportOpen, setExportOpen] = useState(false);

  // ── pan / zoom state ──────────────────────────────────────────────────
  const [view, setView] = useState({ tx: 0, ty: 0, k: 1 });
  const [dragState, setDragState] = useState(null);
  const svgRef = useRef(null);
  const containerRef = useRef(null);
  const exportRef = useRef(null);

  /* ── REST snapshot fetch (initial + manual refresh) ───────────────── */
  const fetchSnapshot = useCallback(async () => {
    try {
      const res = await fetch(`${apiBaseUrl}/topology`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setSnapshot({
        devices: Array.isArray(data?.devices) ? data.devices : [],
        switches: Array.isArray(data?.switches) ? data.switches : [],
        links: Array.isArray(data?.links) ? data.links : [],
      });
      setLastUpdated(new Date());
    } catch (err) {
      console.warn("[MapsPage] snapshot fetch failed:", err.message);
    }
  }, [apiBaseUrl]);

  useEffect(() => {
    fetchSnapshot();
  }, [fetchSnapshot]);

  /* ── socket subscriptions ──────────────────────────────────────────── */
  useEffect(() => {
    if (!ready) return;
    const socket = getSocket(apiUrl);

    const onDevices = (rows) => {
      setDevicesLive(Array.isArray(rows) ? rows : []);
      setLastUpdated(new Date());
    };
    const onSwitches = (rows) => {
      setSwitchesLive(Array.isArray(rows) ? rows : []);
      setLastUpdated(new Date());
    };
    const onTopology = (payload) => {
      if (!payload) return;
      setSnapshot({
        devices: Array.isArray(payload.devices) ? payload.devices : [],
        switches: Array.isArray(payload.switches) ? payload.switches : [],
        links: Array.isArray(payload.links) ? payload.links : [],
      });
      setLastUpdated(new Date());
    };

    socket.on("devices-data", onDevices);
    socket.on("switches-data", onSwitches);
    socket.on("topology-data", onTopology);

    return () => {
      socket.off("devices-data", onDevices);
      socket.off("switches-data", onSwitches);
      socket.off("topology-data", onTopology);
    };
  }, [apiUrl, ready]);

  /* ── derived: per-id live lookup tables ──────────────────────────────── */
  const deviceLiveById = useMemo(() => {
    const m = new Map();
    for (const d of devicesLive) if (d?.id) m.set(d.id, d);
    return m;
  }, [devicesLive]);

  const switchLiveById = useMemo(() => {
    const m = new Map();
    for (const s of switchesLive) if (s?.id) m.set(s.id, s);
    return m;
  }, [switchesLive]);

  /* ── filter predicates ───────────────────────────────────────────────── */
  const matchesFilters = useCallback(
    (kind, data) => {
      if (filters.system !== "all" && (data.system || "default") !== filters.system) {
        return false;
      }
      if (filters.search) {
        const q = filters.search.toLowerCase();
        const hay = [
          data.name,
          data.host,
          data.os?.host,
          data.ilo?.host,
          data.vendor,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (kind === "device") {
        if (filters.status !== "all") {
          const s = deriveDeviceStatus(deviceLiveById.get(data.id));
          if (s !== filters.status) return false;
        }
        if (filters.switchId !== "all") {
          const linked = snapshot.links.some(
            (l) => l.deviceId === data.id && l.switchId === filters.switchId
          );
          if (!linked) return false;
        }
      }
      if (kind === "switch") {
        if (filters.switchId !== "all" && data.id !== filters.switchId) return false;
      }
      return true;
    },
    [filters, deviceLiveById, snapshot.links]
  );

  /* ── layout (memo'd on snapshot) ─────────────────────────────────────── */
  const graph = useMemo(
    () => layoutGraph(snapshot.switches, snapshot.devices, snapshot.links),
    [snapshot]
  );

  /* ── edge list (computed on top of layout + live state) ─────────────── */
  const edges = useMemo(() => {
    const nodeCenter = new Map();
    for (const n of graph.nodes) {
      nodeCenter.set(`${n.kind}:${n.id}`, {
        cx: n.x + n.w / 2,
        cy: n.y + n.h / 2,
        topY: n.y,
        bottomY: n.y + n.h,
      });
    }
    const out = [];
    for (const link of snapshot.links) {
      const src = nodeCenter.get(`switch:${link.switchId}`);
      const dst = nodeCenter.get(`device:${link.deviceId}`);
      if (!src || !dst) continue;

      const device = snapshot.devices.find((d) => d.id === link.deviceId);
      const switchLive = switchLiveById.get(link.switchId);
      const portLive = findPort(switchLive, link.switchIfIndex);
      const deviceStatus = deriveDeviceStatus(deviceLiveById.get(link.deviceId));
      const portDown =
        portLive &&
        (portLive.operStatus === "down" || portLive.operStatus === "lowerLayerDown");
      const status =
        deviceStatus === "inactive" || portDown
          ? "down"
          : deviceStatus === "unknown"
            ? "unknown"
            : "ok";

      out.push({
        id: link.id,
        link,
        device,
        portLive,
        status,
        x1: src.cx,
        y1: src.bottomY,
        x2: dst.cx,
        y2: dst.topY,
      });
    }
    return out;
  }, [graph.nodes, snapshot, switchLiveById, deviceLiveById]);

  /* ── pan / zoom handlers ─────────────────────────────────────────────── */
  const handleWheel = useCallback(
    (e) => {
      if (!svgRef.current) return;
      e.preventDefault();
      const rect = svgRef.current.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const delta = -e.deltaY;
      const factor = delta > 0 ? 1.1 : 1 / 1.1;
      setView((v) => {
        const nk = Math.max(0.2, Math.min(3, v.k * factor));
        const scaleDiff = nk / v.k;
        // zoom around cursor — keep (cx,cy) stationary in world coords
        const ntx = cx - (cx - v.tx) * scaleDiff;
        const nty = cy - (cy - v.ty) * scaleDiff;
        return { tx: ntx, ty: nty, k: nk };
      });
    },
    []
  );

  const handleMouseDown = useCallback((e) => {
    if (e.button !== 0) return;
    setDragState({
      startX: e.clientX,
      startY: e.clientY,
      origTx: view.tx,
      origTy: view.ty,
    });
  }, [view.tx, view.ty]);

  const handleMouseMove = useCallback(
    (e) => {
      if (!dragState) return;
      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      setView((v) => ({ ...v, tx: dragState.origTx + dx, ty: dragState.origTy + dy }));
    },
    [dragState]
  );

  const stopDrag = useCallback(() => setDragState(null), []);

  /** Fit the entire graph into the viewport with a small margin. */
  const fitToScreen = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const padding = 40;
    const sx = (rect.width - padding * 2) / Math.max(1, graph.width);
    const sy = (rect.height - padding * 2) / Math.max(1, graph.height);
    const k = Math.max(0.2, Math.min(1.2, Math.min(sx, sy)));
    const tx = (rect.width - graph.width * k) / 2;
    const ty = (rect.height - graph.height * k) / 2;
    setView({ tx, ty, k });
  }, [graph.width, graph.height]);

  // auto-fit once the graph has real dimensions
  const fitOnceRef = useRef(false);
  useEffect(() => {
    if (fitOnceRef.current) return;
    if (graph.width > 0 && graph.height > 0) {
      fitOnceRef.current = true;
      // next tick — so container has a real rect
      setTimeout(fitToScreen, 50);
    }
  }, [fitToScreen, graph.width, graph.height]);

  /* ── export ──────────────────────────────────────────────────────────── */
  const exportAs = useCallback(
    async (format) => {
      setExportOpen(false);
      const target = exportRef.current;
      if (!target) return;
      try {
        const canvas = await html2canvas(target, {
          backgroundColor: COLORS.bg,
          scale: 2,
          logging: false,
          useCORS: true,
        });
        const dataUrl = canvas.toDataURL("image/png");
        const filename = `topology-${new Date().toISOString().replace(/[:.]/g, "-")}`;
        if (format === "png") {
          const a = document.createElement("a");
          a.href = dataUrl;
          a.download = `${filename}.png`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          return;
        }
        if (format === "pdf") {
          const w = canvas.width;
          const h = canvas.height;
          const orientation = w > h ? "landscape" : "portrait";
          const pdf = new jsPDF({ orientation, unit: "px", format: [w, h] });
          pdf.addImage(dataUrl, "PNG", 0, 0, w, h);
          pdf.save(`${filename}.pdf`);
        }
      } catch (err) {
        console.warn("[MapsPage] export failed:", err.message);
      }
    },
    []
  );

  /* ── summary counters for header pill row ────────────────────────────── */
  const summary = useMemo(() => {
    let active = 0;
    let inactive = 0;
    let unknown = 0;
    for (const d of snapshot.devices) {
      const s = deriveDeviceStatus(deviceLiveById.get(d.id));
      if (s === "active") active++;
      else if (s === "inactive") inactive++;
      else unknown++;
    }
    const swOk = switchesLive.filter((s) => s.reachable).length;
    const swDown = switchesLive.filter((s) => s.reachable === false).length;
    return {
      devices: snapshot.devices.length,
      switches: snapshot.switches.length,
      links: snapshot.links.length,
      active,
      inactive,
      unknown,
      swOk,
      swDown,
    };
  }, [snapshot, deviceLiveById, switchesLive]);

  const systemOptions = useMemo(() => {
    const set = new Set();
    for (const d of snapshot.devices) set.add(d.system || "default");
    for (const s of snapshot.switches) set.add(s.system || "default");
    return Array.from(set).sort();
  }, [snapshot]);

  /* ── render ──────────────────────────────────────────────────────────── */
  return (
    <div className="h-full flex flex-col bg-gray-900 text-gray-100">
      {/* ─── toolbar ─────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-gray-800/80 bg-gray-950/60">
        <div className="flex items-center gap-2 mr-2">
          <HiMapPin className="w-5 h-5 text-theme" />
          <div>
            <div className="text-sm font-semibold">Network Topology</div>
            <div className="text-[11px] text-gray-400">
              {summary.devices} devices · {summary.switches} switches · {summary.links} links
              {lastUpdated ? ` · updated ${timeAgo(lastUpdated)}` : ""}
            </div>
          </div>
        </div>

        {/* status counter pills */}
        <div className="hidden md:flex items-center gap-1.5 px-2">
          <StatusCounter label="Active" count={summary.active} color={COLORS.ok} />
          <StatusCounter label="Inactive" count={summary.inactive} color={COLORS.down} />
          <StatusCounter label="Unknown" count={summary.unknown} color={COLORS.unknown} />
        </div>

        <div className="flex-1" />

        {/* search + filters */}
        <div className="flex items-center gap-2">
          <input
            type="text"
            placeholder="Search name, IP…"
            value={filters.search}
            onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
            className="w-48 bg-gray-900 border border-gray-700 rounded-md px-2.5 py-1.5 text-xs text-gray-100 placeholder:text-gray-500 focus:outline-none focus:border-theme"
          />
          <SelectFilter
            icon={<HiFunnel className="w-3.5 h-3.5" />}
            label="Status"
            value={filters.status}
            onChange={(v) => setFilters((f) => ({ ...f, status: v }))}
            options={[
              { value: "all", label: "All status" },
              { value: "active", label: "Active" },
              { value: "inactive", label: "Inactive" },
              { value: "unknown", label: "Unknown" },
            ]}
          />
          <SelectFilter
            icon={<HiSignal className="w-3.5 h-3.5" />}
            label="Switch"
            value={filters.switchId}
            onChange={(v) => setFilters((f) => ({ ...f, switchId: v }))}
            options={[
              { value: "all", label: "All switches" },
              ...snapshot.switches.map((s) => ({ value: s.id, label: s.name || s.id })),
            ]}
          />
          {systemOptions.length > 1 && (
            <SelectFilter
              icon={<HiServer className="w-3.5 h-3.5" />}
              label="System"
              value={filters.system}
              onChange={(v) => setFilters((f) => ({ ...f, system: v }))}
              options={[
                { value: "all", label: "All systems" },
                ...systemOptions.map((s) => ({ value: s, label: s })),
              ]}
            />
          )}
        </div>

        <div className="flex items-center gap-1">
          <ToolbarButton title="Zoom in" onClick={() => setView((v) => ({ ...v, k: Math.min(3, v.k * 1.2) }))}>
            <HiMagnifyingGlassPlus className="w-4 h-4" />
          </ToolbarButton>
          <ToolbarButton title="Zoom out" onClick={() => setView((v) => ({ ...v, k: Math.max(0.2, v.k / 1.2) }))}>
            <HiMagnifyingGlassMinus className="w-4 h-4" />
          </ToolbarButton>
          <ToolbarButton title="Fit to screen" onClick={fitToScreen}>
            <HiArrowsPointingOut className="w-4 h-4" />
          </ToolbarButton>
          <ToolbarButton title="Refresh" onClick={fetchSnapshot}>
            <HiArrowPath className="w-4 h-4" />
          </ToolbarButton>
          <div className="relative">
            <ToolbarButton title="Export" onClick={() => setExportOpen((o) => !o)}>
              <HiArrowDownTray className="w-4 h-4" />
            </ToolbarButton>
            {exportOpen && (
              <div className="absolute right-0 mt-1 z-20 w-36 bg-gray-800 border border-gray-700 rounded-md shadow-xl">
                <button
                  type="button"
                  onClick={() => exportAs("png")}
                  className="block w-full text-left px-3 py-1.5 text-xs text-gray-100 hover:bg-gray-700"
                >
                  Export as PNG
                </button>
                <button
                  type="button"
                  onClick={() => exportAs("pdf")}
                  className="block w-full text-left px-3 py-1.5 text-xs text-gray-100 hover:bg-gray-700"
                >
                  Export as PDF
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ─── canvas ─────────────────────────────────────────────────── */}
      <div
        ref={containerRef}
        className="relative flex-1 min-h-0 overflow-hidden select-none"
        style={{ background: COLORS.bg }}
      >
        <div ref={exportRef} className="absolute inset-0">
          <svg
            ref={svgRef}
            width="100%"
            height="100%"
            onWheel={handleWheel}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={stopDrag}
            onMouseLeave={stopDrag}
            style={{ cursor: dragState ? "grabbing" : "grab", display: "block" }}
          >
            <defs>
              <marker
                id="edge-end"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
              >
                <path d="M 0 0 L 10 5 L 0 10 Z" fill="currentColor" />
              </marker>
              <pattern
                id="bgDots"
                x="0"
                y="0"
                width="24"
                height="24"
                patternUnits="userSpaceOnUse"
              >
                <circle cx="1" cy="1" r="1" fill="#1e293b" />
              </pattern>
              <style>{`
                .vx-pulse rect { animation: vxPulse 1.4s ease-in-out infinite; }
                @keyframes vxPulse {
                  0%, 100% { filter: drop-shadow(0 0 0 rgba(216,37,27,0.0)); }
                  50%      { filter: drop-shadow(0 0 10px rgba(216,37,27,0.85)); }
                }
                .vx-edge-down { animation: vxEdgePulse 1.4s linear infinite; }
                @keyframes vxEdgePulse {
                  0%, 100% { stroke-opacity: 0.55; }
                  50%      { stroke-opacity: 1; }
                }
              `}</style>
            </defs>

            <rect x={0} y={0} width="100%" height="100%" fill="url(#bgDots)" />

            <g transform={`translate(${view.tx} ${view.ty}) scale(${view.k})`}>
              {/* Edges rendered first so nodes sit on top */}
              {edges.map((e) => {
                const devFiltered = !matchesFilters(
                  "device",
                  snapshot.devices.find((d) => d.id === e.link.deviceId) || {}
                );
                const swFiltered = !matchesFilters(
                  "switch",
                  snapshot.switches.find((s) => s.id === e.link.switchId) || {}
                );
                const dim = devFiltered || swFiltered;
                const stroke =
                  e.status === "down"
                    ? COLORS.down
                    : e.status === "unknown"
                      ? COLORS.unknown
                      : COLORS.ok;
                const sw =
                  snapshot.switches.find((s) => s.id === e.link.switchId) || null;
                return (
                  <g
                    key={e.id}
                    opacity={dim ? 0.15 : 1}
                    onMouseEnter={() =>
                      setHoverEdge({
                        deviceId: e.link.deviceId,
                        switchId: e.link.switchId,
                        port: portLabel(e.link, switchLiveById.get(e.link.switchId)),
                        status: e.status,
                        portLive: e.portLive,
                      })
                    }
                    onMouseLeave={() => setHoverEdge(null)}
                  >
                    <path
                      d={bezierPath(e.x1, e.y1, e.x2, e.y2)}
                      stroke={stroke}
                      strokeWidth={e.status === "down" ? 2.8 : 1.8}
                      fill="none"
                      strokeDasharray={e.status === "unknown" ? "5 4" : "0"}
                      className={e.status === "down" ? "vx-edge-down" : ""}
                    />
                    {/* Port marker (circle on the switch side) */}
                    <circle
                      cx={e.x1}
                      cy={e.y1}
                      r={4.5}
                      fill={
                        e.portLive?.operStatus === "down"
                          ? COLORS.down
                          : stroke
                      }
                      stroke={COLORS.bg}
                      strokeWidth={1.5}
                    />
                    {/* Tiny port label pinned above the switch end */}
                    {sw && (
                      <text
                        x={e.x1}
                        y={e.y1 + 14}
                        textAnchor="middle"
                        fill={COLORS.textDim}
                        fontSize={9}
                        fontFamily="ui-monospace,Menlo,monospace"
                        style={{ pointerEvents: "none" }}
                      >
                        {portLabel(e.link, switchLiveById.get(e.link.switchId))}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* Nodes */}
              {graph.nodes.map((n) => {
                if (n.kind === "switch") {
                  const live = switchLiveById.get(n.id);
                  const liveStatus = live?.reachable === false
                    ? "critical"
                    : live?.status || "unknown";
                  const isFiltered = !matchesFilters("switch", n.data);
                  return (
                    <SwitchNode
                      key={`sw-${n.id}`}
                      node={n}
                      liveStatus={liveStatus}
                      isFiltered={isFiltered}
                      onClick={() => {}}
                    />
                  );
                }
                const status = deriveDeviceStatus(deviceLiveById.get(n.id));
                const isFiltered = !matchesFilters("device", n.data);
                return (
                  <DeviceNode
                    key={`dev-${n.id}`}
                    node={n}
                    status={status}
                    isFiltered={isFiltered}
                    onClick={() => setDetailsDevice(n.data)}
                  />
                );
              })}
            </g>
          </svg>
        </div>

        {/* Empty state */}
        {snapshot.devices.length === 0 && snapshot.switches.length === 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
            <HiMapPin className="w-10 h-10 text-gray-600 mb-2" />
            <div className="text-gray-300 text-base font-medium">No topology yet</div>
            <div className="text-gray-500 text-sm mt-1 max-w-sm">
              Add servers and network switches in Configuration, then map devices
              to switch ports under <span className="font-semibold">Configuration › Map Configuration</span>.
            </div>
          </div>
        )}

        {/* Legend (dismissible) */}
        {showLegend && (
          <div className="absolute bottom-3 left-3 z-10 bg-gray-900/85 border border-gray-700 rounded-md px-3 py-2 text-[11px] text-gray-200 shadow-lg">
            <div className="flex items-center justify-between gap-3 mb-1.5">
              <div className="font-semibold">Legend</div>
              <button
                type="button"
                onClick={() => setShowLegend(false)}
                className="p-0.5 text-gray-400 hover:text-gray-100"
                aria-label="Hide legend"
              >
                <HiXMark className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1">
              <LegendItem color={COLORS.ok} label="Active / link OK" />
              <LegendItem color={COLORS.down} label="Inactive / port down" pulse />
              <LegendItem color={COLORS.unknown} label="Unknown" dashed />
              <LegendItem color="transparent" border={COLORS.warning} label="Switch alert" />
            </div>
          </div>
        )}
        {!showLegend && (
          <button
            type="button"
            onClick={() => setShowLegend(true)}
            className="absolute bottom-3 left-3 z-10 bg-gray-900/85 border border-gray-700 rounded-md px-2 py-1 text-[11px] text-gray-300 hover:text-white"
          >
            <HiQuestionMarkCircle className="w-4 h-4 inline mr-1" />
            Legend
          </button>
        )}

        {/* Edge hover tooltip */}
        {hoverEdge && (
          <div className="absolute top-3 right-3 z-10 bg-gray-900/95 border border-gray-700 rounded-md px-3 py-2 text-[11px] text-gray-200 shadow-xl max-w-xs">
            <div className="flex items-center gap-2">
              <div
                className="w-2.5 h-2.5 rounded-full"
                style={{
                  background:
                    hoverEdge.status === "down"
                      ? COLORS.down
                      : hoverEdge.status === "unknown"
                        ? COLORS.unknown
                        : COLORS.ok,
                }}
              />
              <span className="font-semibold">Link</span>
            </div>
            <div className="mt-1 text-gray-300">
              Port <span className="font-mono">{hoverEdge.port}</span>
              {hoverEdge.portLive ? (
                <>
                  {" "}· oper{" "}
                  <span
                    className={
                      hoverEdge.portLive.operStatus === "up"
                        ? "text-green-400"
                        : "text-red-400"
                    }
                  >
                    {hoverEdge.portLive.operStatus}
                  </span>
                </>
              ) : null}
            </div>
          </div>
        )}
      </div>

      {/* Drill-down modal (reuses the existing rich DeviceDetailsModal) */}
      {detailsDevice && (
        <DeviceDetailsModal
          device={detailsDevice}
          onClose={() => setDetailsDevice(null)}
        />
      )}
    </div>
  );
}

/* ─── small presentational helpers ─────────────────────────────────────── */

function ToolbarButton({ title, onClick, children, active }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className={`w-8 h-8 rounded-md flex items-center justify-center border transition-colors ${
        active
          ? "bg-theme text-white border-theme"
          : "bg-gray-900 border-gray-700 text-gray-300 hover:bg-gray-800 hover:text-white"
      }`}
    >
      {children}
    </button>
  );
}

function SelectFilter({ icon, label, value, onChange, options }) {
  return (
    <label className="inline-flex items-center gap-1 text-[11px] text-gray-400">
      <span className="inline-flex items-center gap-1">
        {icon}
        <span className="hidden lg:inline">{label}</span>
      </span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="bg-gray-900 border border-gray-700 rounded-md px-2 py-1.5 text-xs text-gray-100 focus:outline-none focus:border-theme"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function StatusCounter({ label, count, color }) {
  return (
    <div
      className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-gray-800 bg-gray-900/50 text-[11px] text-gray-200"
      title={`${count} ${label.toLowerCase()}`}
    >
      <span className="w-2 h-2 rounded-full" style={{ background: color }} />
      <span className="font-semibold">{count}</span>
      <span className="text-gray-400">{label}</span>
    </div>
  );
}

function LegendItem({ color, label, border, dashed, pulse }) {
  return (
    <div className="flex items-center gap-1.5">
      <span
        className={`inline-block w-3 h-0.5 ${pulse ? "animate-pulse" : ""}`}
        style={{
          background: color,
          border: border ? `1px solid ${border}` : "none",
          height: 2,
          width: 20,
          borderTop: dashed ? "2px dashed currentColor" : undefined,
          borderColor: color === "transparent" ? border : undefined,
          color,
        }}
      />
      <span className="text-gray-300">{label}</span>
    </div>
  );
}

/* ─── geometry helper ──────────────────────────────────────────────────── */

/** Smooth top-to-bottom bezier between two points. */
function bezierPath(x1, y1, x2, y2) {
  const mid = (y1 + y2) / 2;
  return `M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`;
}

function timeAgo(date) {
  const s = Math.floor((Date.now() - date.getTime()) / 1000);
  if (s < 2) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ago`;
}

/* ─── unused imports placeholder (kept for docs clarity) ──────────────── */
// HiEye was intended for a details-preview pill on hover. Left imported in
// case future iterations add inline previews; removing would force another
// diff for a tiny change.
void HiEye;
