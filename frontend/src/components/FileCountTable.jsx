import { useEffect, useState, useRef, useCallback, useMemo } from "react";
import io from "socket.io-client";
import { ChevronUpIcon, ChevronDownIcon } from "@heroicons/react/24/solid";
import { useApiBaseUrl, useApiUrl } from "../contexts/ApiConfigContext";
import { useDataGridHeader } from "../contexts/DataGridHeaderContext";
import { sortRows, groupRows } from "../utils/dataGridSortGroup";
import { getMetricCellStyle, ipAddressCellClassName, metricsOutputIndicatesReachable } from "../utils/metricValueStyle";
import { mergeMetricKeysFromRows } from "../utils/mergeMetricKeys";
import MetricsScriptOutputSlidePanel from "./MetricsScriptOutputSlidePanel";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";

let fileCountSocket = null;
function getSocket(apiUrl) {
  if (!fileCountSocket) fileCountSocket = io(apiUrl || runtimeApiUrl());
  return fileCountSocket;
}

function mergeProbeIntoState(prevData, incomingList) {
  if (!Array.isArray(incomingList)) return prevData;
  const updated = [...prevData];
  incomingList.forEach((incoming) => {
    if (incoming.isLogstash) return;
    const index = updated.findIndex((p) => p.ip === incoming.ip);
    if (index !== -1) {
      updated[index] = {
        ...updated[index],
        ...incoming,
        fileCounts: { ...updated[index].fileCounts, ...incoming.fileCounts },
      };
    } else {
      updated.push(incoming);
    }
  });
  return updated;
}

const IP_COLUMN = { id: "ip", label: "IP Address" };

function getProbeValue(row, colId) {
  if (colId.startsWith("metric:")) {
    const key = colId.slice("metric:".length);
    return row.scriptMetrics?.[key] ?? "-";
  }
  if (colId === "ip") return row.ip ?? "";
  return "";
}

const FileCountTable = () => {
  const apiBaseUrl = useApiBaseUrl();
  const apiUrl = useApiUrl();
  const { groupBy, setGroupBy, setOptions } = useDataGridHeader();
  const [probeData, setProbeData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sortBy, setSortBy] = useState(null);
  const [sortDir, setSortDir] = useState("asc");
  const [dynamicMetricKeys, setDynamicMetricKeys] = useState([]);
  const [collapsedGroups, setCollapsedGroups] = useState(new Set());
  const [outputPanelIp, setOutputPanelIp] = useState(null);
  const latestDataRef = useRef([]);

  const OUTPUT_PANEL_IP_STORAGE_KEY = "probeMetricsOutputPanelIp";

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

  // Keep slide panel open across window reload (used by "Auto-refresh" in PageHeader).
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(OUTPUT_PANEL_IP_STORAGE_KEY);
      if (saved) setOutputPanelIp(saved);
    } catch (_) {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const effectiveMetricKeys = useMemo(
    () => mergeMetricKeysFromRows(dynamicMetricKeys, probeData),
    [dynamicMetricKeys, probeData]
  );

  const dynamicColumns = useMemo(
    () => effectiveMetricKeys.map((k) => ({ id: `metric:${k}`, label: k })),
    [effectiveMetricKeys]
  );

  const computedColumns = useMemo(() => [IP_COLUMN, ...dynamicColumns], [dynamicColumns]);

  useEffect(() => {
    setOptions(computedColumns);
    return () => setOptions([]);
  }, [setOptions, computedColumns]);

  useEffect(() => {
    if (groupBy && !computedColumns.some((c) => c.id === groupBy)) {
      setGroupBy("");
    }
  }, [groupBy, computedColumns, setGroupBy]);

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
    try {
      const res = await fetch(`${apiBaseUrl}/log-data`);
      if (!res.ok) return;
      const data = await res.json();
      const probesOnly = Array.isArray(data) ? data.filter((p) => !p.isLogstash) : [];
      setProbeData((prev) => mergeProbeIntoState(prev, probesOnly));
      latestDataRef.current = data;
    } catch (_) {
      // ignore; socket will deliver when ready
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
        setProbeData((prev) => mergeProbeIntoState(prev, newData));
        latestDataRef.current = newData;
      }
    });
    return () => socket.off("probeData");
  }, []);

  useEffect(() => {
    socket.on("probeMetricsColumns", (keys) => {
      if (Array.isArray(keys)) setDynamicMetricKeys(keys);
      else setDynamicMetricKeys([]);
    });
    return () => socket.off("probeMetricsColumns");
  }, []);

  const sortedData = useMemo(() => sortRows(probeData, sortBy, sortDir, getProbeValue), [probeData, sortBy, sortDir]);
  const groupedData = useMemo(() => groupRows(sortedData, groupBy || null, getProbeValue), [sortedData, groupBy]);
  const colCount = computedColumns.length;

  return (
    <div className="p-6 bg-gray-100 dark:bg-gray-900 min-h-full">
      <MetricsScriptOutputSlidePanel
        open={outputPanelIp != null}
        onClose={closeOutputPanel}
        title="Probe metrics script output"
        selectedIp={outputPanelIp}
        sourceRows={probeData}
      />
      <div className="overflow-x-auto">
        <table className="w-full bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 shadow-md rounded-lg">
          <thead className="bg-theme text-white">
            <tr>
              {computedColumns.map((col) => (
                <th
                  key={col.id}
                  className="py-3 px-6 cursor-pointer select-none hover:bg-theme-dark"
                  onClick={() => handleSort(col.id)}
                >
                  {col.label}
                  {sortBy === col.id && (sortDir === "asc" ? <ChevronUpIcon className="w-4 h-4 inline" /> : <ChevronDownIcon className="w-4 h-4 inline" />)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={colCount} className="py-4 text-center text-gray-500 dark:text-gray-400">
                  Loading...
                </td>
              </tr>
            ) : probeData.length > 0 ? (
              groupedData.flatMap(({ groupValue, rows }) => [
                groupBy ? (
                  <tr key={`g-${groupValue}`} className="bg-gray-200 dark:bg-gray-700 font-medium cursor-pointer" onClick={() => toggleGroup(groupValue)}>
                    <td colSpan={colCount} className="py-2 px-6">{collapsedGroups.has(groupValue) ? "▶ " : "▼ "}{groupValue} ({rows.length})</td>
                  </tr>
                ) : null,
                ...(groupBy && collapsedGroups.has(groupValue) ? [] : rows.map((probe, index) => (
                <tr key={groupBy ? `${groupValue}-${index}` : index} className="border-b border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
                  <td
                    className={`py-3 px-6 text-center ${
                      probe.ip && probe.ip !== "-"
                        ? "cursor-pointer underline decoration-dotted underline-offset-2 hover:opacity-90"
                        : ""
                    } ${ipAddressCellClassName(
                      probe.status === "Active" || metricsOutputIndicatesReachable(probe.metricsScriptLiveOutput),
                      Boolean(probe.ip && probe.ip !== "-"),
                      typeof probe.metricsScriptLiveOutput === "string" &&
                        probe.metricsScriptLiveOutput.trim().startsWith("--- exception ---")
                    )}`}
                    role={probe.ip && probe.ip !== "-" ? "button" : undefined}
                    tabIndex={probe.ip && probe.ip !== "-" ? 0 : undefined}
                    onClick={() => {
                      if (probe.ip && probe.ip !== "-") openOutputPanel(probe.ip);
                    }}
                    onKeyDown={(e) => {
                      if (!probe.ip || probe.ip === "-") return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openOutputPanel(probe.ip);
                      }
                    }}
                  >
                    {probe.ip || "-"}
                  </td>
                  {effectiveMetricKeys.map((key) => {
                    const val = probe.scriptMetrics?.[key];
                    const { text, colorClass } = getMetricCellStyle(val);
                    return (
                      <td key={key} className={`py-3 px-6 text-center ${colorClass}`}>
                        {text}
                      </td>
                    );
                  })}
                </tr>
              ))),
              ]).filter(Boolean)
            ) : (
              <tr>
                <td colSpan={colCount} className="py-4 text-center text-gray-500 dark:text-gray-400">
                  No probe data yet. Data is loaded on connect and updated in real time.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default FileCountTable;
