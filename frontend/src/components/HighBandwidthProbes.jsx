import { useEffect, useState, useRef } from "react";
import io from "socket.io-client";
import { useApiBaseUrl, useApiUrl } from "../contexts/ApiConfigContext";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";

let bwSocket = null;
function getSocket(apiUrl) {
  if (!bwSocket) bwSocket = io(apiUrl || runtimeApiUrl());
  return bwSocket;
}

const BANDWIDTH_THRESHOLD_KBPS =
  import.meta.env.VITE_BANDWIDTH_THRESHOLD_KBPS || 0;
const STORAGE_KEY = "bandwidthData";

const HighBandwidthProbes = () => {
  const apiBaseUrl = useApiBaseUrl();
  const apiUrl = useApiUrl();
  const [bandwidthData, setBandwidthData] = useState(() => {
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

    data.forEach((probe) => {
      if (probe.isLogstash) return;

      const hostname = probe.hostname;
      const totalStr = probe.ports ? probe.ports[0] : "0";
      const total = totalStr.split(" ")[0];
      const timestamp =
        probe.bandwidthTimestamp || new Date().toLocaleString("en-IN");

      if (parseFloat(total) < BANDWIDTH_THRESHOLD_KBPS) {
        if (!latestRef.current[hostname]) {
          latestRef.current[hostname] = {
            hostname,
            total: totalStr,
            timestamp,
          };
        }
      } else {
        delete latestRef.current[hostname];
      }
    });

    const updatedData = Object.values(latestRef.current);
    setBandwidthData(updatedData);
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
        High Bandwidth Probes
      </h3>
      <div className="flex-1 min-h-0 overflow-auto">
      {bandwidthData.length === 0 ? (
        <p className="text-gray-500 dark:text-gray-400">No high bandwidth probes.</p>
      ) : (
        <table className="w-full text-sm table-fixed">
          <thead>
            <tr className="border-b border-gray-200 dark:border-gray-600">
              <th className="py-1 px-2 text-left w-1/3">Device Name</th>
              <th className="py-1 px-2 text-right w-1/3">Total Bandwidth</th>
              <th className="py-1 px-2 text-left w-1/3">Down Since</th>
            </tr>
          </thead>
          <tbody>
            {bandwidthData.map((item, index) => {
              const totalParts = item.total.split(" ");
              const totalValue = totalParts[0];
              const totalUnit = totalParts[1];

              return (
                <tr key={index} className="border-b border-gray-200 dark:border-gray-600">
                  <td className="py-1 px-2">{item.hostname}</td>
                  <td className="py-1 px-2 text-right text-theme-dark dark:text-theme">
                    {totalValue} <span className="text-left">{totalUnit}</span>
                  </td>
                  <td className="py-1 px-2 text-left text-gray-600 dark:text-gray-400">
                    {item.timestamp}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      </div>
    </div>
  );
};

export default HighBandwidthProbes;
