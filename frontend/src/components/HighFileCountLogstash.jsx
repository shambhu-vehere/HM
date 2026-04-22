import { useEffect, useState, useRef } from "react";
import io from "socket.io-client";
import { useApiBaseUrl, useApiUrl } from "../contexts/ApiConfigContext";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";

let hfclSocket = null;
function getSocket(apiUrl) {
  if (!hfclSocket) hfclSocket = io(apiUrl || runtimeApiUrl());
  return hfclSocket;
}

const STORAGE_KEY = "logstashFileCountData";
const THRESHOLD = import.meta.env.VITE_LOGSTASH_THRESHOLD || 0;

const HighFileCountLogstash = () => {
  const apiBaseUrl = useApiBaseUrl();
  const apiUrl = useApiUrl();
  const [logstashCounts, setFileCounts] = useState(() => {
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
    if (!Array.isArray(data)) {
      console.warn("Data received is not an array:", data);
      return;
    }

    data
      .filter((server) => server.isLogstash)
      .forEach((server) => {
        const { hostname = "-", fileCounts = {}, timestamp = null } = server;

        const entries = Object.entries(fileCounts).filter(([key, value]) => {
          const numericValue = parseFloat(value);
          return (
            (key.startsWith("ipdr") || key === "recon") &&
            numericValue > THRESHOLD
          );
        });

        if (entries.length > 0) {
          const formattedTimestamp =
            timestamp || new Date().toLocaleString("en-IN");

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
    setFileCounts(updatedData);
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
  }, [apiBaseUrl, apiUrl]);

  return (
    <div className="bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 shadow-md rounded-lg p-4 w-full h-full min-h-0 flex flex-col overflow-hidden">
      <h3 className="text-xl font-bold text-theme dark:text-theme mb-3 shrink-0">
        Message Transport
      </h3>
      <div className="flex-1 min-h-0 overflow-auto">
      {logstashCounts.length === 0 ? (
        <p className="text-gray-500 dark:text-gray-400">No threshold breaches detected.</p>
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
            {logstashCounts.map((item, index) => (
              <tr key={index} className="border-b border-gray-200 dark:border-gray-600">
                <td className="py-1 font-semibold">{item.hostname}</td>
                <td className="py-1 text-theme-dark dark:text-theme">
                  {item.services.join(", ")}
                </td>
                <td className="py-1 text-gray-600 dark:text-gray-400">{item.timestamp}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      </div>
    </div>
  );
};

export default HighFileCountLogstash;
