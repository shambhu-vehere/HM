import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import io from "socket.io-client";
import {
  CheckCircleIcon,
  XCircleIcon,
  ChevronUpIcon,
  ChevronDownIcon,
} from "@heroicons/react/24/solid";
import {
  HiArrowPath,
  HiArrowDownTray,
  HiChevronDown,
  HiMagnifyingGlass,
} from "react-icons/hi2";
import { useApiBaseUrl, useApiUrl } from "../contexts/ApiConfigContext";
import { useDataGridHeader } from "../contexts/DataGridHeaderContext";
import { sortRows, groupRows } from "../utils/dataGridSortGroup";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";
import {
  Highlight,
  timeAgo,
  getCurrentUser,
} from "../utils/gridHelpers";
import { exportGridToPdf, exportGridToCsv } from "../utils/gridExport";

let tableSocket = null;
function getSocket(apiUrl) {
  if (!tableSocket) tableSocket = io(apiUrl || runtimeApiUrl());
  return tableSocket;
}

const COLUMNS = [
  { id: "system", label: "System" },
  { id: "ip", label: "IP Address" },
  { id: "hostname", label: "Hostname" },
  { id: "status", label: "Status" },
  { id: "total", label: "Total Bandwidth" },
  ...Array.from({ length: 4 }, (_, i) => ({
    id: `port${i}`,
    label: `Port ${i + 1}`,
  })),
  { id: "gbps_recv", label: "Received" },
  { id: "recv_drop", label: "Dropped" },
  { id: "sent", label: "Sent" },
  { id: "probeService", label: "Probe" },
  { id: "reconService", label: "Recon" },
];

function getProbeValue(row, colId) {
  if (colId.startsWith("port")) {
    const i = parseInt(colId.replace("port", ""), 10);
    return row.ports?.[i] ?? "-";
  }
  switch (colId) {
    case "ip":
      return row.ip ?? "";
    case "hostname":
      return row.hostname ?? "Unknown";
    case "status":
      return row.status === "Active" ? "Active" : "Inactive";
    case "total":
      return row.total ?? "-";
    case "gbps_recv":
      return row.gbps_recv ?? "-";
    case "recv_drop":
      return row.recv_drop ?? "-";
    case "sent":
      return row.sent ?? "-";
    case "probeService":
      return row.services?.probe ?? "Inactive";
    case "reconService":
      return row.services?.recon ?? "Inactive";
    case "system":
      return row.system || "default";
    default:
      return "";
  }
}

const Table = () => {
  const apiBaseUrl = useApiBaseUrl();
  const apiUrl = useApiUrl();
  const { groupBy, setGroupBy, setOptions } = useDataGridHeader();
  const [probeData, setProbeData] = useState([]);
  const [systems, setSystems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sortBy, setSortBy] = useState("ip");
  const [sortDir, setSortDir] = useState("asc");
  const [collapsedGroups, setCollapsedGroups] = useState(new Set());
  const [gridStyle, setGridStyle] = useState({
    compact: false,
    rowPaddingYPx: 6,
    cellFontSizePx: 12,
  });
  const [search, setSearch] = useState("");
  const [lastRefreshed, setLastRefreshed] = useState(null);
  const [nowTick, setNowTick] = useState(Date.now());
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportBtnRef = useRef(null);
  const maxPorts = 4;

  const getSystemName = useCallback(
    (systemId) => {
      const sys = systems.find((s) => s.id === systemId);
      return sys ? sys.name : systemId || "Default System";
    },
    [systems]
  );

  useEffect(() => {
    fetch(`${apiBaseUrl}/config/grid-style`)
      .then((res) => res.json())
      .then((data) =>
        setGridStyle(
          data || { compact: false, rowPaddingYPx: 6, cellFontSizePx: 12 }
        )
      )
      .catch(() => {});
  }, [apiBaseUrl]);

  useEffect(() => {
    fetch(`${apiBaseUrl}/config/systems`)
      .then((res) => res.json())
      .then((data) =>
        setSystems(Array.isArray(data.systems) ? data.systems : [])
      )
      .catch(() => {});
  }, [apiBaseUrl]);

  const compactCellStyle = useMemo(() => {
    if (!gridStyle?.compact) return undefined;
    return {
      paddingTop: `${gridStyle.rowPaddingYPx}px`,
      paddingBottom: `${gridStyle.rowPaddingYPx}px`,
      fontSize: `${gridStyle.cellFontSizePx}px`,
      lineHeight: 1.1,
    };
  }, [gridStyle]);

  useEffect(() => {
    setOptions(COLUMNS);
    return () => setOptions([]);
  }, [setOptions]);

  const handleSort = (colId) => {
    setSortBy((prev) => {
      if (prev === colId) {
        setSortDir((d) => (d === "asc" ? "desc" : "asc"));
        return colId;
      }
      setSortDir("asc");
      return colId;
    });
  };

  const toggleGroup = (gv) => {
    setCollapsedGroups((s) => {
      const n = new Set(s);
      if (n.has(gv)) n.delete(gv);
      else n.add(gv);
      return n;
    });
  };

  const fetchInitialData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${apiBaseUrl}/log-data`);
      if (!res.ok) return;
      const data = await res.json();
      const normalProbes = Array.isArray(data)
        ? data.filter((p) => !p.isLogstash)
        : [];
      setProbeData(normalProbes);
      setLastRefreshed(new Date());
    } catch (_) {
      /* socket will deliver when ready */
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl]);

  useEffect(() => {
    fetchInitialData();
  }, [fetchInitialData]);

  const socket = getSocket(apiUrl);
  useEffect(() => {
    socket.on("probeData", (data) => {
      if (Array.isArray(data)) {
        const normalProbes = data.filter((p) => !p.isLogstash);
        setProbeData(normalProbes);
        setLastRefreshed(new Date());
      }
    });
    return () => socket.off("probeData");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Refresh the "N seconds ago" hint without refetching.
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);
  void nowTick;

  // Close export dropdown on outside click.
  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDocClick = (e) => {
      if (exportBtnRef.current && !exportBtnRef.current.contains(e.target)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [exportMenuOpen]);

  // Decorate with resolved system name so the search box can match on it.
  const decorated = useMemo(
    () =>
      probeData.map((p) => ({
        ...p,
        _system: getSystemName(p.system),
        _port0: p.ports?.[0] || "-",
        _port1: p.ports?.[1] || "-",
        _port2: p.ports?.[2] || "-",
        _port3: p.ports?.[3] || "-",
      })),
    [probeData, getSystemName]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return decorated;
    return decorated.filter((r) =>
      [
        r._system,
        r.ip,
        r.hostname,
        r.status === "Active" ? "Active" : "Inactive",
        r.total,
        r._port0,
        r._port1,
        r._port2,
        r._port3,
        r.gbps_recv,
        r.recv_drop,
        r.sent,
        r.services?.probe,
        r.services?.recon,
      ].some((v) => String(v || "").toLowerCase().includes(q))
    );
  }, [decorated, search]);

  const sortedData = useMemo(
    () => sortRows(filtered, sortBy, sortDir, getProbeValue),
    [filtered, sortBy, sortDir]
  );
  const groupedData = useMemo(
    () => groupRows(sortedData, groupBy || null, getProbeValue),
    [sortedData, groupBy]
  );

  const handleReset = () => {
    setSearch("");
    fetchInitialData();
  };

  const doExport = (kind) => {
    setExportMenuOpen(false);
    const payload = {
      rows: sortedData,
      columns: COLUMNS,
      getCellText: (row, colId) => {
        if (colId === "system") return getSystemName(row.system);
        return getProbeValue(row, colId);
      },
      reportTitle: "Probe Statistics Report",
      fileStem: "probe-statistics",
      generatedBy: getCurrentUser(),
    };
    if (kind === "pdf") exportGridToPdf(payload);
    else exportGridToCsv(payload);
  };

  return (
    <div className="p-6 bg-gray-100 dark:bg-gray-900 min-h-full">
      {/* Title card */}
      <div className="rounded-t-lg border border-gray-200 dark:border-gray-700 bg-gray-200 dark:bg-gray-800 px-4 py-3">
        <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
          Probe Statistics
        </h2>
      </div>
      <p className="border-x border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800/60 px-4 py-2 text-sm text-gray-500 dark:text-gray-400">
        Live probe throughput, port activity and service status, streamed in
        real time from every reachable probe.
      </p>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-3 border-x border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 py-3">
        {/* Live indicator (takes the quick-range slot on historical pages) */}
        <div className="flex items-start gap-2 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-1.5 text-sm text-gray-800 dark:text-gray-100">
          <span className="mt-1.5 h-2 w-2 rounded-full bg-green-500 animate-pulse" />
          <div className="text-left leading-tight">
            <div>Live</div>
            <div className="text-[10px] text-gray-500 dark:text-gray-400">
              {lastRefreshed ? `updated ${timeAgo(lastRefreshed)}` : "waiting for data…"}
            </div>
          </div>
        </div>

        {/* Reset / refresh */}
        <button
          type="button"
          onClick={handleReset}
          title="Reset filters and refresh"
          className="p-2 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-600"
        >
          <HiArrowPath
            className={"w-4 h-4 " + (loading ? "animate-spin" : "")}
          />
        </button>

        {/* Global search */}
        <div className="flex items-stretch flex-1 max-w-md">
          <input
            type="text"
            placeholder="Global Search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="flex-1 border border-gray-300 dark:border-gray-600 rounded-l-md px-3 py-1.5 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-1 focus:ring-theme"
          />
          <button
            type="button"
            className="px-3 rounded-r-md border border-l-0 border-gray-300 dark:border-gray-600 bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-100 hover:bg-gray-300 dark:hover:bg-gray-500"
            tabIndex={-1}
            aria-label="Search"
          >
            <HiMagnifyingGlass className="w-4 h-4" />
          </button>
        </div>

        {/* Export dropdown */}
        <div className="ml-auto relative" ref={exportBtnRef}>
          <button
            type="button"
            onClick={() => setExportMenuOpen((o) => !o)}
            className="inline-flex items-center gap-2 rounded-md bg-theme px-3 py-1.5 text-sm font-medium text-white hover:bg-theme-dark"
          >
            <HiArrowDownTray className="w-4 h-4" />
            Export
            <HiChevronDown className="w-4 h-4" />
          </button>
          {exportMenuOpen && (
            <div className="absolute right-0 mt-1 z-20 w-40 rounded-md border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 shadow-lg py-1">
              <button
                type="button"
                onClick={() => doExport("pdf")}
                className="w-full text-left px-3 py-1.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                Export PDF
              </button>
              <button
                type="button"
                onClick={() => doExport("csv")}
                className="w-full text-left px-3 py-1.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                Export CSV
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-b-lg border border-gray-200 dark:border-gray-700">
        <table className="w-full text-sm text-left text-gray-900 dark:text-gray-100 bg-white dark:bg-gray-800">
          <thead className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200">
            <tr>
              {COLUMNS.map((col) => (
                <th
                  key={col.id}
                  className="py-2.5 px-3 cursor-pointer select-none whitespace-nowrap"
                  onClick={() => handleSort(col.id)}
                  style={compactCellStyle}
                >
                  {col.label}
                  {sortBy === col.id &&
                    (sortDir === "asc" ? (
                      <ChevronUpIcon className="w-4 h-4 inline ml-1" />
                    ) : (
                      <ChevronDownIcon className="w-4 h-4 inline ml-1" />
                    ))}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td
                  colSpan={COLUMNS.length}
                  className="py-6 text-center text-gray-500 dark:text-gray-400"
                >
                  Loading...
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td
                  colSpan={COLUMNS.length}
                  className="py-6 text-center text-gray-500 dark:text-gray-400"
                  style={compactCellStyle}
                >
                  {probeData.length === 0
                    ? "No probe data yet. Data is loaded on connect and updated in real time."
                    : "No rows match the current search."}
                </td>
              </tr>
            ) : (
              groupedData
                .flatMap(({ groupValue, rows }) => [
                  groupBy ? (
                    <tr
                      key={`g-${groupValue}`}
                      className="bg-gray-200 dark:bg-gray-700/80 font-medium cursor-pointer"
                      onClick={() => toggleGroup(groupValue)}
                    >
                      <td
                        colSpan={COLUMNS.length}
                        className="py-2 px-3"
                        style={compactCellStyle}
                      >
                        {collapsedGroups.has(groupValue) ? "▶ " : "▼ "}
                        {groupValue} ({rows.length})
                      </td>
                    </tr>
                  ) : null,
                  ...(groupBy && collapsedGroups.has(groupValue)
                    ? []
                    : rows.map((probe, index) => (
                        <tr
                          key={groupBy ? `${groupValue}-${index}` : index}
                          className="border-t border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/50"
                        >
                          <td
                            className="py-2 px-3 text-gray-900 dark:text-gray-100"
                            style={compactCellStyle}
                          >
                            <Highlight
                              text={getSystemName(probe.system)}
                              query={search}
                            />
                          </td>
                          <td
                            className="py-2 px-3 text-gray-900 dark:text-gray-100 font-medium"
                            style={compactCellStyle}
                          >
                            <Highlight text={probe.ip} query={search} />
                          </td>
                          <td
                            className={`py-2 px-3 ${
                              !probe.hostname || probe.hostname === "Unknown"
                                ? "text-status-inactive font-medium"
                                : "text-gray-900 dark:text-gray-100"
                            }`}
                            style={compactCellStyle}
                          >
                            <Highlight
                              text={probe.hostname || "Unknown"}
                              query={search}
                            />
                          </td>
                          <td
                            className="py-2 px-3"
                            style={compactCellStyle}
                          >
                            {probe.status === "Active" ? (
                              <CheckCircleIcon
                                className="w-5 h-5 text-green-500"
                                aria-label="Active"
                              />
                            ) : (
                              <XCircleIcon
                                className="w-5 h-5 text-status-inactive"
                                aria-label="Inactive"
                              />
                            )}
                          </td>
                          <td
                            className={`py-2 px-3 ${
                              !probe.total || probe.total === "-"
                                ? "text-status-inactive"
                                : "text-gray-900 dark:text-gray-100"
                            }`}
                            style={compactCellStyle}
                          >
                            <Highlight
                              text={probe.total || "-"}
                              query={search}
                            />
                          </td>

                          {Array.from({ length: maxPorts }).map((_, idx) => {
                            const portVal = probe.ports?.[idx] || "-";
                            return (
                              <td
                                key={idx}
                                className={`py-2 px-3 ${
                                  portVal === "-"
                                    ? "text-status-inactive"
                                    : "text-gray-900 dark:text-gray-100"
                                }`}
                                style={compactCellStyle}
                              >
                                <Highlight text={portVal} query={search} />
                              </td>
                            );
                          })}

                          <td
                            className={`py-2 px-3 ${
                              !probe.gbps_recv || probe.gbps_recv === "-"
                                ? "text-status-inactive"
                                : "text-gray-900 dark:text-gray-100"
                            }`}
                            style={compactCellStyle}
                          >
                            <Highlight
                              text={probe.gbps_recv || "-"}
                              query={search}
                            />
                          </td>
                          <td
                            className={`py-2 px-3 ${
                              !probe.recv_drop || probe.recv_drop === "-"
                                ? "text-status-inactive"
                                : "text-gray-900 dark:text-gray-100"
                            }`}
                            style={compactCellStyle}
                          >
                            <Highlight
                              text={probe.recv_drop || "-"}
                              query={search}
                            />
                          </td>
                          <td
                            className={`py-2 px-3 ${
                              !probe.sent || probe.sent === "-"
                                ? "text-status-inactive"
                                : "text-gray-900 dark:text-gray-100"
                            }`}
                            style={compactCellStyle}
                          >
                            <Highlight
                              text={probe.sent || "-"}
                              query={search}
                            />
                          </td>

                          <td
                            className="py-2 px-3"
                            style={compactCellStyle}
                          >
                            <span
                              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium leading-none ${
                                probe.services?.probe === "Active"
                                  ? "bg-green-500 text-white"
                                  : "bg-status-inactive text-white"
                              }`}
                            >
                              {probe.services?.probe || "Inactive"}
                            </span>
                          </td>

                          <td
                            className="py-2 px-3"
                            style={compactCellStyle}
                          >
                            <span
                              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium leading-none ${
                                probe.services?.recon === "Active"
                                  ? "bg-green-500 text-white"
                                  : "bg-status-inactive text-white"
                              }`}
                            >
                              {probe.services?.recon || "Inactive"}
                            </span>
                          </td>
                        </tr>
                      ))),
                ])
                .filter(Boolean)
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default Table;
