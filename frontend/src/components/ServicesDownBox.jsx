import { useEffect, useState, useRef } from "react";
import io from "socket.io-client";
import { useApiUrl } from "../contexts/ApiConfigContext";
import { runtimeApiUrl } from "../utils/runtimeApiUrl";

let servicesDownSocket = null;
function getSocket(apiUrl) {
  if (!servicesDownSocket) servicesDownSocket = io(apiUrl || runtimeApiUrl());
  return servicesDownSocket;
}

const STORAGE_KEY = "downServicesData";

const ServicesDownBox = () => {
  const apiUrl = useApiUrl();
  const [downServices, setDownServices] = useState(() => {
    try {
      const savedData = sessionStorage.getItem(STORAGE_KEY);
      const parsedData = JSON.parse(savedData);
      return Array.isArray(parsedData) ? parsedData : [];
    } catch (error) {
      console.warn("Failed to parse session storage data:", error);
      return [];
    }
  });

  const latestRef = useRef({});

  useEffect(() => {
    const handleUpdate = (data) => {
      if (!Array.isArray(data)) return;

      data.forEach((server) => {
        const { hostname = "-", services = {}, downSince = null } = server;
        const allServices = Object.keys(services);

        const down = allServices.filter(
          (name) => (services[name] || "").toLowerCase() !== "active"
        );

        const timestamp = downSince
          ? new Date(downSince).toLocaleString("en-IN", {
              day: "numeric",
              month: "numeric",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
              hour12: true,
            })
          : new Date().toLocaleString("en-IN", {
              day: "numeric",
              month: "numeric",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
              hour12: true,
            });

        if (down.length > 0) {
          latestRef.current[hostname] = {
            hostname,
            services: down,
            timestamp,
          };
        } else {
          delete latestRef.current[hostname];
        }
      });

      const updatedData = Object.values(latestRef.current);
      setDownServices(updatedData);
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(updatedData));
    };

    const socket = getSocket(apiUrl);
    socket.on("servicesStatus", handleUpdate);

    return () => {
      socket.off("servicesStatus", handleUpdate);
    };
  }, [apiUrl]);

  return (
    <div className="bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 shadow-md rounded-lg p-4 w-full h-full min-h-0 flex flex-col overflow-hidden">
      <h3 className="text-xl font-bold text-theme dark:text-theme mb-3 shrink-0">
        Top Alert Service Down
      </h3>

      <div className="flex-1 min-h-0 overflow-auto">
      {downServices.length === 0 ? (
        <div className="text-gray-500 dark:text-gray-400 text-left-4">No services down.</div>
      ) : (
        <table className="table-auto w-full text-sm">
          <thead>
            <tr className="text-left border-b border-gray-200 dark:border-gray-600">
              <th className="py-1 w-1/3">Device Name</th>
              <th className="py-1 w-1/3">Services Down</th>
              <th className="py-1 w-1/3">Down Since</th>
            </tr>
          </thead>
          <tbody>
            {downServices.map((item, index) => (
              <tr key={index} className="border-b border-gray-200 dark:border-gray-600">
                <td className="py-1 font-semibold">{item.hostname}</td>
                <td className="py-1 text-theme-dark dark:text-theme">
                  {item.services.length > 0
                    ? item.services.join(", ")
                    : "No Services Down"}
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

export default ServicesDownBox;
