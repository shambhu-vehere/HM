import { useEffect, useState } from "react";
import io from "socket.io-client";
import { useApiBaseUrl, useApiUrl } from "../contexts/ApiConfigContext";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";

let socket = null;
function getSocket(apiUrl) {
  if (!socket) socket = io(apiUrl || runtimeApiUrl());
  return socket;
}

let latestServicesData = [];

/** Min width per cell so column count adjusts to page; more columns when wide, fewer when narrow. */
const CELL_MIN_WIDTH_PX = 90;

/** Display label: if empty, use "Role #rowNum" (row number in grid). */
function entryDisplayLabel(e, rowNum) {
  return (e.label && String(e.label).trim()) ? e.label : `${e.role || "Item"} #${rowNum}`;
}

/** Build a default grid from entries when no saved layout exists (single row for auto-fill). */
function defaultLayoutFromEntries(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const cells = entries.map((e, i) => ({
    ip: e.ip,
    label: entryDisplayLabel(e, i + 1),
    role: Array.isArray(e.services) ? e.services.join(" | ") : (e.role || ""),
    system: e.system || "default",
  }));
  return [cells];
}

const Services = () => {
  const apiBaseUrl = useApiBaseUrl();
  const apiUrl = useApiUrl();
  const [entries, setEntries] = useState([]);
  const [systems, setSystems] = useState([]);
  const [layout, setLayout] = useState([]);
  const [data, setData] = useState(latestServicesData);
  const [dragSource, setDragSource] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const s = getSocket(apiUrl);

  const getSystemName = (systemId) => {
    const sys = systems.find((s) => s.id === systemId);
    return sys ? sys.name : "";
  };

  useEffect(() => {
    const handleStatus = (incoming) => {
      if (Array.isArray(incoming)) {
        latestServicesData = incoming;
        setData(incoming);
      }
    };
    s.on("servicesStatus", handleStatus);
    return () => s.off("servicesStatus", handleStatus);
  }, [s]);

  useEffect(() => {
    Promise.all([
      fetch(`${apiBaseUrl}/important-services`).then((r) => (r.ok ? r.json() : [])),
      fetch(`${apiBaseUrl}/config/systems`).then((r) => (r.ok ? r.json() : { systems: [] })),
    ])
      .then(([entriesList, systemsData]) => {
        const list = Array.isArray(entriesList) ? entriesList : [];
        setEntries(list);
        setSystems(Array.isArray(systemsData.systems) ? systemsData.systems : []);
        setLayout(defaultLayoutFromEntries(list));
      })
      .catch(() => setEntries([]))
      .finally(() => setLoaded(true));
  }, [apiBaseUrl]);

  const getServiceStatusClass = (ip, role) => {
    const found = data.find((entry) => entry.ip === ip);
    if (!found) return "bg-theme-darker text-white";
    const serviceNames = role.split("|").map((r) => r.trim().toLowerCase());
    const statuses = serviceNames.map((name) => found.services?.[name]);
    const activeCount = statuses.filter((s) => s === "active").length;
    if (activeCount === serviceNames.length) return "bg-green-500 text-white";
    if (activeCount > 0) return "bg-yellow-300 text-black";
    return "bg-theme-darker text-white";
  };

  const maxCols = layout.length > 0 ? Math.max(...layout.map((r) => r.length)) : 0;

  const handleDragStart = (flatIndex) => {
    setDragSource(flatIndex);
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  };

  const handleDrop = (targetFlatIndex) => {
    if (dragSource == null || maxCols === 0) return;
    const srcRow = Math.floor(dragSource / maxCols);
    const srcCol = dragSource % maxCols;
    const tgtRow = Math.floor(targetFlatIndex / maxCols);
    const tgtCol = targetFlatIndex % maxCols;
    setDragSource(null);
    if (srcRow === tgtRow && srcCol === tgtCol) return;
    setLayout((prev) => {
      const next = prev.map((row) => row.map((cell) => cell));
      const tmp = next[srcRow][srcCol];
      next[srcRow][srcCol] = next[tgtRow][tgtCol];
      next[tgtRow][tgtCol] = tmp;
      return next;
    });
  };

  if (!loaded) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center bg-gray-100 dark:bg-gray-900">
        <p className="text-gray-500 dark:text-gray-400">Loading...</p>
      </div>
    );
  }

  if (entries.length === 0) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center bg-gray-100 dark:bg-gray-900">
        <p className="text-gray-500 dark:text-gray-400 text-center max-w-md">
          No Important Services configured. Add servers in <strong>Configuration → Important Services</strong> to see status here.
        </p>
      </div>
    );
  }

  if (layout.length === 0) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center bg-gray-100 dark:bg-gray-900">
        <p className="text-gray-500 dark:text-gray-400">No layout. Add entries in Configuration → Important Services.</p>
      </div>
    );
  }

  const flatLayout = layout.flat();

  return (
    <div className="flex-1 min-h-0 flex flex-col w-full bg-gray-100 dark:bg-gray-900 overflow-hidden">
      <div
        className="flex-1 min-h-0 p-2 overflow-auto"
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(auto-fill, minmax(${CELL_MIN_WIDTH_PX}px, 1fr))`,
          gridAutoRows: "minmax(72px, 1fr)",
          gap: "6px",
        }}
      >
        {flatLayout.map((cell, flatIndex) => {
          const isEmpty = !cell || cell.empty;
          return (
            <div
              key={flatIndex}
              draggable={!isEmpty}
              onDragStart={() => !isEmpty && handleDragStart(flatIndex)}
              onDragOver={handleDragOver}
              onDrop={() => handleDrop(flatIndex)}
              onDragEnd={() => setDragSource(null)}
              className={`rounded-lg shadow flex flex-col justify-center items-center text-center min-h-0 overflow-hidden py-1.5 px-2 ${isEmpty ? "cursor-default bg-gray-300 dark:bg-gray-700" : `cursor-grab active:cursor-grabbing ${getServiceStatusClass(cell.ip, cell.role || "")}`}`}
            >
              {isEmpty ? (
                <span className="text-xs text-gray-400">Drop here</span>
              ) : (
                <>
                  {getSystemName(cell.system) && (
                    <div className="text-[9px] truncate w-full opacity-70">{getSystemName(cell.system)}</div>
                  )}
                  <div className="font-semibold text-xs truncate w-full">{cell.label}</div>
                  <div className="text-[11px] truncate w-full opacity-90">{cell.ip}</div>
                  <div className="flex flex-wrap justify-center gap-0.5 mt-0.5 text-[10px] w-full min-w-0">
                    {(cell.role || "").split("|").map((service) => {
                      const name = service.trim().toLowerCase();
                      if (!name) return null;
                      const found = data.find((d) => d.ip === cell.ip);
                      const status = found?.services?.[name];
                      const badgeColor =
                        status === "active" ? "bg-green-600 text-white" : "bg-theme-dark text-white";
                      return (
                        <span key={name} className={`px-1 rounded ${badgeColor}`}>
                          {service.trim()}
                        </span>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default Services;
