import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import yaml from "js-yaml";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let guiHost = "0.0.0.0";
let guiPort = 8080;
let useHttps = true;
let certPath = "/usr/local/share/ca-certificates/VEHERE.crt";
let keyPath = "/usr/local/share/ca-certificates/VEHERE.key";

try {
  // config.yml lives at the repo root, one level above the frontend dir.
  const configPath = path.join(__dirname, "..", "config.yml");
  const config = yaml.load(fs.readFileSync(configPath, "utf-8"));
  if (config?.gui?.host != null) guiHost = config.gui.host;
  if (config?.gui?.port != null) guiPort = config.gui.port;
  if (config?.gui?.https === false) useHttps = false;
  if (config?.gui?.certificate_path) certPath = config.gui.certificate_path;
  if (config?.gui?.certificate_key_path) keyPath = config.gui.certificate_key_path;
} catch {
  // use defaults
}

const serverConfig = {
  host: guiHost === "0.0.0.0" ? true : guiHost,
  port: guiPort,
};

if (useHttps) {
  const certFull = path.isAbsolute(certPath) ? certPath : path.resolve(__dirname, "..", certPath);
  const keyFull = path.isAbsolute(keyPath) ? keyPath : path.resolve(__dirname, "..", keyPath);
  if (fs.existsSync(certFull) && fs.existsSync(keyFull)) {
    serverConfig.https = {
      cert: fs.readFileSync(certFull),
      key: fs.readFileSync(keyFull),
    };
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: serverConfig,
});
