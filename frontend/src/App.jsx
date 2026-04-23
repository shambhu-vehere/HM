import { useEffect } from "react";
import {
  BrowserRouter as Router,
  Route,
  Routes,
  useLocation,
  Navigate,
} from "react-router-dom";
import faviconLogo from "./assets/hm_logo.png";
import { DataGridHeaderProvider } from "./contexts/DataGridHeaderContext";
import TablesPage from "./pages/TablesPage";
import ProbeStats from "./components/Profile";
import Navbar from "./components/Navbar";
import PageHeader from "./components/PageHeader";
import FileCount from "./pages/FileCount";
import LogstashFileCountPage from "./pages/LogstashFileCountPage";
import Dashboard from "./pages/Dashboard";
import LoginPage from "./pages/LoginPage";
import ConfigurationPage from "./pages/ConfigurationPage";
import UserManagementPage from "./pages/UserManagementPage";
import AuditTrailPage from "./pages/AuditTrailPage";
import DevicesPage from "./pages/DevicesPage";
import AlarmsPage from "./pages/AlarmsPage";
import ReportsPage from "./pages/ReportsPage";
import MapsPage from "./pages/MapsPage";

const ROUTE_TITLES = {
  "/dashboard": "Dashboard",
  "/table": "Probe Statistics",
  "/file-count": "Probe File Count",
  "/logstash-file-count": "Message Transport",
  "/devices": "Devices",
  "/profile": "Probe Statistics",
  "/alarms": "Alarms",
  "/reports": "Reports",
  "/maps": "Network Topology",
  "/user-management": "User Management",
  "/audit-trail": "Audit Trail",
  "/configuration": "Configuration",
};

function getPageTitle(pathname) {
  return ROUTE_TITLES[pathname] ?? "Link Status";
}

function App() {
  const location = useLocation();
  const hideNavbarRoutes = ["/login"];
  const showLayout = !hideNavbarRoutes.includes(location.pathname);
  const pageTitle = getPageTitle(location.pathname);

  useEffect(() => {
    const link = document.querySelector('link[rel="icon"]');
    if (link && faviconLogo) link.href = faviconLogo;
  }, []);

  return (
    // `h-screen + overflow-hidden` pins the shell to the viewport so the
    // PageHeader stays visible while only `#main-content` scrolls. Using
    // `min-h-screen` here (the old behaviour) let tall pages push the
    // shell past the viewport, which caused the whole document — including
    // the header — to scroll away.
    <div className="h-screen flex flex-col bg-gray-900 overflow-hidden">
      {showLayout && <Navbar />}
      <DataGridHeaderProvider>
        <div
          className={`flex-1 min-h-0 flex flex-col overflow-hidden bg-gray-900 ${
            showLayout ? "ml-16" : "ml-0"
          }`}
        >
          {showLayout && (
            <PageHeader title={pageTitle} onLogout={() => {}} />
          )}
          <div
            id="main-content"
            className="flex-1 min-h-0 flex flex-col overflow-auto bg-gray-900"
          >
            <Routes>
              <Route path="/" element={<Navigate to="/login" replace />} />

              <Route path="/login" element={<LoginPage />} />
              <Route path="/profile" element={<ProbeStats />} />
              <Route path="/table" element={<TablesPage />} />
              <Route path="/file-count" element={<FileCount />} />
              <Route
                path="/logstash-file-count"
                element={<LogstashFileCountPage />}
              />
              <Route path="/devices" element={<DevicesPage />} />
              <Route path="/alarms" element={<AlarmsPage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/maps" element={<MapsPage />} />
              <Route path="/user-management" element={<UserManagementPage />} />
              <Route path="/audit-trail" element={<AuditTrailPage />} />
              <Route path="/configuration" element={<ConfigurationPage />} />
              <Route path="/dashboard" element={<Dashboard />} />

              <Route path="*" element={<Navigate to="/login" replace />} />
            </Routes>
          </div>
        </div>
      </DataGridHeaderProvider>
    </div>
  );
}

function AppWrapper() {
  return (
    <Router>
      <App />
    </Router>
  );
}

export default AppWrapper;
