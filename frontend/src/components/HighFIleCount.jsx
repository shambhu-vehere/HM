import { useEffect, useState, useRef } from "react";
import io from "socket.io-client";
import { useApiBaseUrl, useApiUrl } from "../contexts/ApiConfigContext";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";

let hfcSocket = null;
function getSocket(apiUrl) {
  if (!hfcSocket) hfcSocket = io(apiUrl || runtimeApiUrl());
  return hfcSocket;
}

const STORAGE_KEY = "fileCountData";
const THRESHOLD = import.meta.env.VITE_PROBE_THRESHOLD || 0;

const HighFileCountBox = () => {
  const apiBaseUrl = useApiBaseUrl();
  const apiUrl = useApiUrl();
  const [fileCountServers, setFileCountServers] = useState(() => {
    try {
      const storedData = sessionStorage.getItem(STORAGE_KEY);
      return storedData ? JSON.parse(storedData) : [];
    } catch (error) {
      console.warn("Error parsing persisted data:", error);
      return [];
    }
  });

  const latestRef = useRef({});

  const updateData = (data) => {
    if (!Array.isArray(data)) return;

    data
      .filter((server) => !server.isLogstash)
      .forEach((server) => {
        const { hostname = "-", fileCounts = {} } = server;

        const entries = Object.entries(fileCounts).filter(
          ([key, value]) =>
            (key.startsWith("ipdr") || key === "recon") && value > THRESHOLD
        );

        if (entries.length > 0) {
          const existing = latestRef.current[hostname];

          const formattedTimestamp =
            existing?.timestamp ||
            new Date().toLocaleString("en-IN", {
              day: "numeric",
              month: "numeric",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
              hour12: true,
            });

          let services = new Set();
          entries.forEach(([key]) => {
            if (key.startsWith("ipdr")) {
              services.add("ipdr");
            } else {
              services.add(key);
            }
          });

          latestRef.current[hostname] = {
            hostname,
            services: Array.from(services),
            timestamp: formattedTimestamp,
          };
        } else {
          delete latestRef.current[hostname];
        }
      });

    const updatedData = Object.values(latestRef.current);
    setFileCountServers(updatedData);
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(updatedData));
  };

  const fetchInitialData = async () => {
    try {
      const response = await fetch(`${apiBaseUrl}/log-data`);
      const data = await response.json();
      updateData(data);
    } catch (error) {
      console.error("Error fetching initial data:", error);
    }
  };

  const socket = getSocket(apiUrl);
  useEffect(() => {
    fetchInitialData();
    socket.on("probeData", updateData);

    return () => {
      socket.off("probeData", updateData);
    };
  }, []);

  return (
    <div className="bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 shadow-md rounded-lg p-4 w-full h-full min-h-0 flex flex-col overflow-hidden">
      <h3 className="text-xl font-bold text-theme dark:text-theme mb-3 shrink-0">
        Probe High File Count
      </h3>
      <div className="flex-1 min-h-0 overflow-auto">
      {fileCountServers.length === 0 ? (
        <div className="text-left py-4 text-gray-500 dark:text-gray-400">
          No high file counts detected.
        </div>
      ) : (
        <table className="table-auto w-full text-sm">
          <thead>
            <tr className="text-left border-b border-gray-200 dark:border-gray-600">
              <th className="py-1 w-1/3">Device Name</th>
              <th className="py-1 w-1/3">Files Exceeding</th>
              <th className="py-1 w-1/3">Down Since</th>
            </tr>
          </thead>
          <tbody>
            {fileCountServers.map((item, index) => (
              <tr key={index} className="border-b border-gray-200 dark:border-gray-600">
                <td className="py-1 font-semibold">{item.hostname}</td>
                <td className="py-1 text-theme-dark dark:text-theme">
                  {item.services.length > 0
                    ? item.services.join(", ")
                    : "No Files Exceeding"}
                </td>
                <td className="py-1 text-gray-600 dark:text-gray-400">
                  {item.timestamp || "N/A"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      </div>
    </div>
  );
};

export default HighFileCountBox;
