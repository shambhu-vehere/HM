import { useEffect, useState } from "react";
import io from "socket.io-client";
import { useApiBaseUrl, useApiUrl } from "../contexts/ApiConfigContext";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";

let lbSocket = null;
function getSocket(apiUrl) {
  if (!lbSocket) lbSocket = io(apiUrl || runtimeApiUrl());
  return lbSocket;
}

const LoadBalancerStatus = () => {
  const apiBaseUrl = useApiBaseUrl();
  const apiUrl = useApiUrl();
  const [loadBalancers, setLoadBalancers] = useState([]);

  const updateData = (data) => {
    if (!Array.isArray(data)) return;

    console.log("🔄 Full probeData received:", data);

    const lbData = data.filter(
      (entry) =>
        entry.isLb === true ||
        entry.hostname?.toLowerCase().includes("lb") ||
        entry.hostname?.toLowerCase().includes("loadbalancer")
    );

    console.log(" Filtered LB entries:", lbData);

    const formatted = lbData.map((lb) => ({
      hostname: lb.hostname,
      bandwidth: lb.total || "0.00 Kbps",
    }));

    console.log("📦 Formatted LB display data:", formatted);

    setLoadBalancers(formatted);
  };

  const fetchInitialData = async () => {
    try {
      const response = await fetch(`${apiBaseUrl}/log-data`);
      const data = await response.json();
      updateData(data);
    } catch (error) {
      console.error(" Error fetching initial load balancer data:", error);
    }
  };

  const socket = getSocket(apiUrl);
  useEffect(() => {
    fetchInitialData();
    socket.on("probeData", updateData);
    return () => socket.off("probeData", updateData);
  }, [apiBaseUrl, apiUrl]);

  return (
    <div className="bg-white dark:bg-gray-800 shadow-md rounded-lg p-4 w-[32rem] h-[16rem] overflow-y-auto">
      <h3 className="text-xl font-bold text-theme mb-3">
        Load Balancer Status
      </h3>
      {loadBalancers.length === 0 ? (
        <p className="text-gray-500 text-left">No data available.</p>
      ) : (
        <table className="w-full text-sm table-fixed">
          <thead>
            <tr className="border-b">
              <th className="py-1 px-2 text-left w-1/2">Device Name</th>
              <th className="py-1 px-2 text-right w-1/2">Bandwidth</th>
            </tr>
          </thead>
          <tbody>
            {loadBalancers.map((item, index) => (
              <tr key={index} className="border-b">
                <td className="py-1 px-2">{item.hostname}</td>
                <td className="py-1 px-2 text-right text-blue-700 font-medium">
                  {item.bandwidth}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};

export default LoadBalancerStatus;
