import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { ThemeProvider } from "./contexts/ThemeContext";
import { ApiConfigProvider } from "./contexts/ApiConfigContext";
import { PermissionsProvider } from "./contexts/PermissionsContext";
import { AlarmsProvider } from "./contexts/AlarmsContext";
import { installAuditFetch } from "./utils/installAuditFetch";
import App from "./App.jsx";

installAuditFetch();

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <ThemeProvider>
      <ApiConfigProvider>
        <PermissionsProvider>
          <AlarmsProvider>
            <App />
          </AlarmsProvider>
        </PermissionsProvider>
      </ApiConfigProvider>
    </ThemeProvider>
  </StrictMode>
);
