import {
  useEffect,
  useState,
  useRef,
  useCallback,
  useMemo,
} from "react";
import { ChevronUpIcon, ChevronDownIcon } from "@heroicons/react/24/solid";
import {
  HiArrowPath,
  HiArrowDownTray,
  HiChevronDown,
  HiMagnifyingGlass,
} from "react-icons/hi2";
import io from "socket.io-client";
import { useApiBaseUrl, useApiUrl } from "../contexts/ApiConfigContext";
import { useDataGridHeader } from "../contexts/DataGridHeaderContext";
import { sortRows, groupRows } from "../utils/dataGridSortGroup";
import {
  getMetricCellStyle,
  ipAddressCellClassName,
  metricsOutputIndicatesReachable,
} from "../utils/metricValueStyle";
import { mergeMetricKeysFromRows } from "../utils/mergeMetricKeys";
import MetricsScriptOutputSlidePanel from "./MetricsScriptOutputSlidePanel";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";
import {
  Highlight,
  timeAgo,
  getCurrentUser,
} from "../utils/gridHelpers";
import { exportGridToPdf, exportGridToCsv } from "../utils/gridExport";

let logstashSocket = null;
function getSocket(apiUrl) {
  if (!logstashSocket) logstashSocket = io(apiUrl || runtimeApiUrl());
  return logstashSocket;
}

const SYSTEM_COLUMN = { id: "system", label: "System" };
const IP_COLUMN = { id: "ip", label: "IP Address" };

function getRowValue(row, colId) {
  if (colId.startsWith("metric:")) {
    const key = colId.slice("metric:".length);
    return row.scriptMetrics?.[key] ?? "-";
  }
  if (colId === "ip") return row.ip ?? "";
  if (colId === "system") return row.system || "default";
  return "";
}

const LogstashFileCountTable = () => {
  const apiBaseUrl = useApiBaseUrl();
  const apiUrl = useApiUrl();
  const { groupBy, setGroupBy, setOptions } = useDataGridHeader();
  const [logstashData, setLogstashData] = useState([]);
  const [systems, setSystems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sortBy, setSortBy] = useState("ip");
  const [sortDir, setSortDir] = useState("asc");
  const [dynamicMetricKeys, setDynamicMetricKeys] = useState([]);
  const [collapsedGroups, setCollapsedGroups] = useState(new Set());
  const [outputPanelIp, setOutputPanelIp] = useState(null);
  const latestDataRef = useRef([]);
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

  const getSystemName = useCallback(
    (systemId) => {
      const sys = systems.find((s) => s.id === systemId);
      return sys ? sys.name : systemId || "Default System";
    },
    [systems]
  );

  const OUTPUT_PANEL_IP_STORAGE_KEY = "mtMetricsOutputPanelIp";

  const closeOutputPanel = () => {
    setOutputPanelIp(null);
    try {
      sessionStorage.removeItem(OUTPUT_PANEL_IP_STORAGE_KEY);
    } catch (_) {}
  };

  const openOutputPanel = (ip) => {
    if (!ip) return;
    setOutputPanelIp(ip);
    try {
      sessionStorage.setItem(OUTPUT_PANEL_IP_STORAGE_KEY, String(ip));
    } catch (_) {}
  };

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(OUTPUT_PANEL_IP_STORAGE_KEY);
      if (saved) setOutputPanelIp(saved);
    } catch (_) {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const effectiveMetricKeys = useMemo(
    () => mergeMetricKeysFromRows(dynamicMetricKeys, logstashData),
    [dynamicMetricKeys, logstashData]
  );

  const dynamicColumns = useMemo(
    () => effectiveMetricKeys.map((k) => ({ id: `metric:${k}`, label: k })),
    [effectiveMetricKeys]
  );

  const computedColumns = useMemo(
    () => [SYSTEM_COLUMN, IP_COLUMN, ...dynamicColumns],
    [dynamicColumns]
  );

  useEffect(() => {
    setOptions(computedColumns);
    return () => setOptions([]);
  }, [setOptions, computedColumns]);

  useEffect(() => {
    if (groupBy && !computedColumns.some((c) => c.id === groupBy)) {
      setGroupBy("");
    }
  }, [groupBy, computedColumns, setGroupBy]);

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
      const filtered = Array.isArray(data)
        ? data.filter((p) => p.isLogstash === true)
        : [];
      setLogstashData(filtered);
      latestDataRef.current = filtered;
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
    socket.on("probeData", (newData) => {
      if (Array.isArray(newData)) {
        const filtered = newData.filter((p) => p.isLogstash === true);
        setLogstashData(filtered);
        latestDataRef.current = filtered;
        setLastRefreshed(new Date());
      }
    });
    return () => socket.off("probeData");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    socket.on("mtMetricsColumns", (keys) => {
      if (Array.isArray(keys)) setDynamicMetricKeys(keys);
      else setDynamicMetricKeys([]);
    });
    return () => socket.off("mtMetricsColumns");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);
  void nowTick;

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

  const decorated = useMemo(
    () =>
      logstashData.map((p) => ({
        ...p,
        _system: getSystemName(p.system),
      })),
    [logstashData, getSystemName]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return decorated;
    return decorated.filter((r) => {
      if (String(r._system || "").toLowerCase().includes(q)) return true;
      if (String(r.ip || "").toLowerCase().includes(q)) return true;
      for (const key of effectiveMetricKeys) {
        const v = r.scriptMetrics?.[key];
        if (v != null && String(v).toLowerCase().includes(q)) return true;
      }
      return false;
    });
  }, [decorated, search, effectiveMetricKeys]);

  const sortedData = useMemo(
    () => sortRows(filtered, sortBy, sortDir, getRowValue),
    [filtered, sortBy, sortDir]
  );
  const groupedData = useMemo(
    () => groupRows(sortedData, groupBy || null, getRowValue),
    [sortedData, groupBy]
  );
  const colCount = computedColumns.length;

  const handleReset = () => {
    setSearch("");
    fetchInitialData();
  };

  const doExport = (kind) => {
    setExportMenuOpen(false);
    const payload = {
      rows: sortedData,
      columns: computedColumns,
      getCellText: (row, colId) => {
        if (colId === "system") return getSystemName(row.system);
        return getRowValue(row, colId);
      },
      reportTitle: "Message Transport Report",
      fileStem: "message-transport",
      generatedBy: getCurrentUser(),
    };
    if (kind === "pdf") exportGridToPdf(payload);
    else exportGridToCsv(payload);
  };

  return (
    <div className="p-6 bg-gray-100 dark:bg-gray-900 min-h-full">
      <MetricsScriptOutputSlidePanel
        open={outputPanelIp != null}
        onClose={closeOutputPanel}
        title="Message Transport metrics script output"
        selectedIp={outputPanelIp}
        sourceRows={logstashData}
      />

      {/* Title card */}
      <div className="rounded-t-lg border border-gray-200 dark:border-gray-700 bg-gray-200 dark:bg-gray-800 px-4 py-3">
        <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
          Message Transport
        </h2>
      </div>
      <p className="border-x border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800/60 px-4 py-2 text-sm text-gray-500 dark:text-gray-400">
        Live script-metric counters from each Message Transport node. Click an
        IP address to view the raw metrics-script output.
      </p>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-3 border-x border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 py-3">
        <div className="flex items-start gap-2 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-1.5 text-sm text-gray-800 dark:text-gray-100">
          <span className="mt-1.5 h-2 w-2 rounded-full bg-green-500 animate-pulse" />
          <div className="text-left leading-tight">
            <div>Live</div>
            <div className="text-[10px] text-gray-500 dark:text-gray-400">
              {lastRefreshed
                ? `updated ${timeAgo(lastRefreshed)}`
                : "waiting for data…"}
            </div>
          </div>
        </div>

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
              {computedColumns.map((col) => (
                <th
                  key={col.id}
                  className="py-2.5 px-3 whitespace-nowrap cursor-pointer select-none"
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
                  colSpan={colCount}
                  className="py-6 text-center text-gray-500 dark:text-gray-400"
                >
                  Loading...
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td
                  colSpan={colCount}
                  className="py-6 text-center text-gray-500 dark:text-gray-400"
                  style={compactCellStyle}
                >
                  {logstashData.length === 0
                    ? "No Message Transport data yet. Data is loaded on connect and updated in real time."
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
                        colSpan={colCount}
                        className="py-2 px-3 whitespace-nowrap"
                        style={compactCellStyle}
                      >
                        {collapsedGroups.has(groupValue) ? "▶ " : "▼ "}
                        {groupValue} ({rows.length})
                      </td>
                    </tr>
                  ) : null,
                  ...(groupBy && collapsedGroups.has(groupValue)
                    ? []
                    : rows.map((log, index) => (
                        <tr
                          key={groupBy ? `${groupValue}-${index}` : index}
                          className="border-t border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/50"
                        >
                          <td
                            className="py-2 px-3 text-center"
                            style={compactCellStyle}
                          >
                            <Highlight
                              text={getSystemName(log.system)}
                              query={search}
                            />
                          </td>
                          <td
                            className={`py-2 px-3 text-center font-medium ${
                              log.ip && log.ip !== "-"
                                ? "cursor-pointer underline decoration-dotted underline-offset-2 hover:opacity-90"
                                : ""
                            } ${ipAddressCellClassName(
                              log.status === "Active" ||
                                metricsOutputIndicatesReachable(
                                  log.metricsScriptLiveOutput
                                ),
                              Boolean(log.ip && log.ip !== "-"),
                              typeof log.metricsScriptLiveOutput === "string" &&
                                log.metricsScriptLiveOutput
                                  .trim()
                                  .startsWith("--- exception ---")
                            )}`}
                            style={compactCellStyle}
                            role={
                              log.ip && log.ip !== "-" ? "button" : undefined
                            }
                            tabIndex={
                              log.ip && log.ip !== "-" ? 0 : undefined
                            }
                            onClick={() => {
                              if (log.ip && log.ip !== "-")
                                openOutputPanel(log.ip);
                            }}
                            onKeyDown={(e) => {
                              if (!log.ip || log.ip === "-") return;
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                openOutputPanel(log.ip);
                              }
                            }}
                          >
                            <Highlight text={log.ip || "-"} query={search} />
                          </td>
                          {effectiveMetricKeys.map((key) => {
                            const val = log.scriptMetrics?.[key];
                            const { text, colorClass } = getMetricCellStyle(
                              val
                            );
                            return (
                              <td
                                key={key}
                                className={`py-2 px-3 text-center ${colorClass}`}
                                style={compactCellStyle}
                              >
                                <Highlight text={text} query={search} />
                              </td>
                            );
                          })}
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

export default LogstashFileCountTable;
