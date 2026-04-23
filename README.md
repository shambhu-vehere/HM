# Health Monitoring (Probe / Message Transport / Important Services)

A monitoring dashboard for Probe, Message Transport, and Important Services. The backend connects to hosts via SSH, collects status and file counts, and streams updates to the frontend over Socket.IO. The UI supports login, dark/light theme, audit trail, user management, and configuration.

**Vehere Technologies Pvt Ltd**

---

## Features

- **Dashboard** – Overview of Probe, Message Transport, and Important Services status
- **Probe Statistics** – Bandwidth, ports, services (probe/recon), file counts
- **Probe File Count** & **Message Transport** – Per-host file count tables
- **Important Services** – Configurable service checks (e.g. elasticsearch, kibana); draggable grid; status via SSH
- **User Management** – Admin can create/delete users and reset passwords (credentials in `backend/data/users.json`)
- **Audit Trail** – Day-wise CSV logs with filters; configurable retention; export via header PDF
- **Configuration** – Tabs for Probe, Message Transport, Important Services (stored in `backend/data/*.json`), Server Polling, Audit Trail, Certificate
- **Theme** – Dark/light mode; collapsible sidebar
- **Export PDF** – Header button exports current page
- **Auto-refresh** – Optional page refresh at configurable interval

---

## Prerequisites

- **Node.js** 18+ (LTS recommended)
- **npm** (or yarn/pnpm)
- **Elasticsearch 8** reachable at `http://127.0.0.1:9200` (the installer handles this for packaged installs; see [Storage](#storage) and [Running in Development](#running-in-development))
- SSH access to Probe, Message Transport, and Important Services hosts (username/password)

---

## Storage

Audit logs, event logs, users, and probe/MT/device/switch metrics are stored in a local Elasticsearch index. Device and switch *configurations* remain on disk (`backend/data/*.json`) so they are easy to back up and edit.

| Data                                          | Location                                    |
|-----------------------------------------------|---------------------------------------------|
| Audit logs                                    | ES index `vehere-audit`                     |
| Event logs (state transitions)                | ES index `vehere-events`                    |
| Users (credentials)                           | ES index `vehere-users`                     |
| Probe / MT / Device / Switch metrics samples  | ES index `vehere-metrics`                   |
| Device configuration                          | `backend/data/devices.json`                 |
| Switch configuration                          | `backend/data/switches.json`                |
| App configuration                             | `config.yml`                                |

ES connection is configured in `config.yml` under the `elasticsearch:` section, with environment variable overrides (`ES_URL`, `ES_USERNAME`, `ES_PASSWORD`, `ES_CA_FINGERPRINT`). The backend exits at startup if Elasticsearch is not reachable within `startup_timeout_seconds`.

On first boot, the backend transparently migrates any existing `users.json` and `audit-logs/audit-*.csv` files into Elasticsearch and renames them to `*.migrated`.

---

## Packaged Windows install (single-file .exe)

The application ships as a single Inno Setup installer that bundles Elasticsearch 8 (with its bundled JDK), a portable Node.js runtime, the backend, the compiled frontend, and [NSSM](https://nssm.cc/). The installer registers two Windows Services (`Vehere-HM-ES` and `Vehere-HM-API`), starts them, and opens the app in the default browser.

### Build the installer

```powershell
# Prerequisites on the build machine:
#   - Node.js + npm on PATH
#   - Inno Setup 6 installed (ISCC.exe)
# Downloads ES + Node + NSSM on first run and caches them in .installer-cache/.

powershell -ExecutionPolicy Bypass -File scripts/build-installer.ps1
# -> dist/Vehere-HM-Setup-<version>.exe
```

Useful flags: `-SkipFrontend`, `-SkipBackend`, `-SkipDownloads`, `-EsVersion`, `-NodeVersion`.

### Install on a target Windows PC

Double-click `Vehere-HM-Setup-<version>.exe`. The installer:

1. Copies everything to `C:\Program Files\Vehere-HM\`.
2. Writes `elasticsearch/config/elasticsearch.yml` bound to `127.0.0.1:9200` with security disabled (localhost-only deployment).
3. Installs Windows Services `Vehere-HM-ES` and `Vehere-HM-API` (auto-start at boot; API depends on ES).
4. Starts ES, waits until healthy, then starts the backend — which seeds the default admin user.
5. Creates Start Menu and optional Desktop shortcuts that open `http://localhost:7777`.

Uninstall via `Apps & features`; the uninstaller stops and removes both services and deletes ES data + audit logs + backend data directories.

### Default credentials (packaged install)

- **User:** `admin`
- **Password:** `123`

Change the password immediately from **Configuration → Users** after first login.

---

## Project Structure

```
health-monitoring/
├── config.yml              # App config: API/GUI ports, audit, server polling, certificate paths
├── package.json            # Root scripts: install:all, sync-config, api, gui, dev
├── scripts/
│   ├── run.bat             # Windows: launch backend + frontend in two terminals (relative paths)
│   ├── run.sh              # Linux/macOS: launch backend + frontend
│   └── sync-config.js      # Writes frontend .env from config.yml
├── backend/
│   ├── index.js            # Express API, Socket.IO, SSH connections
│   ├── data/
│   │   ├── users.json      # Users and password hashes
│   │   ├── probes.json     # Probe hosts (from Configuration → Probe)
│   │   ├── message-transport.json
│   │   ├── important-services.json
│   │   └── services-layout.json
│   ├── audit-logs/         # Day-wise audit CSV
│   ├── routes/             # audit, users, config
│   └── utils/
└── frontend/
    ├── .env                # VITE_API_URL, VITE_API_PREFIX (optional; API URL can be discovered at runtime)
    └── src/                # Vite + React app
```

---

## Configuration

### 1. Central config: `config.yml` (project root)

| Section          | Key                       | Description |
|------------------|---------------------------|-------------|
| `api`            | `host`, `port`, `prefix`, `protocol` | API bind (default 7777), path prefix (e.g. `/health_monitoring`) |
| `gui`            | `host`, `port`, `https`, `certificate_path`, `certificate_key_path` | Frontend bind (default 8888), HTTPS, cert paths |
| `audit_trail`    | `retention_days`, `log_dir` | Retention window (applied inside ES) + legacy CSV dir used only for first-boot migration |
| `elasticsearch`  | `node`, `username`, `password`, `ca_fingerprint`, `index_prefix`, `startup_timeout_seconds`, `metrics_flush_interval_ms`, `metrics_retention_days`, `events_retention_days` | Elasticsearch connection + retention for metrics/events indices |
| `server_polling` | `refresh_interval_seconds`, `concurrency` | Refresh interval and max parallel SSH connections |

Probe, Message Transport, and Important Services are configured in the UI (**Configuration** tab) and stored in `backend/data/probes.json`, `backend/data/message-transport.json`, and `backend/data/important-services.json`. No restart needed after adding/editing; the API reloads from these files.

### 2. Backend environment (optional)

Create `backend/.env` only if you need fallbacks (e.g. default SSH credentials). Host lists are managed via the Configuration UI and JSON files above.

---

## Installation

From the project root:

```bash
npm run install:all
```

Or:

```bash
npm install --prefix backend
npm install --prefix frontend
```

Optionally sync frontend env from `config.yml`:

```bash
npm run sync-config
```

(The frontend can also discover the API URL at runtime from the backend `/config` endpoint.)

---

## Running in Development

Elasticsearch must be running **before** `npm run dev` (the backend exits if it can't reach ES).

**Easiest** — use the Windows installer once to get ES as a Windows Service, then run the backend in dev mode against it:

```powershell
# After the installer has run, the Windows service `Vehere-HM-ES` is already listening on 127.0.0.1:9200.
# Stop the installer's `Vehere-HM-API` service if you want to run the backend in hot-reload mode yourself:
Stop-Service Vehere-HM-API
npm run dev
```

**Alternative** — run ES manually (e.g. from a downloaded ZIP, or via Docker if Docker Desktop is available). With defaults the backend connects to `http://127.0.0.1:9200` with no credentials.

---

## Running the Application

### Option 1: Run both (recommended)

```bash
npm run dev
```

- **API:** http://localhost:7777 (or port in `config.yml`)
- **GUI:** http://localhost:8888 (or GUI port in `config.yml`)

### Option 2: Scripts (relative paths)

- **Windows:** `scripts\run.bat` – opens two terminals (backend + frontend).
- **Linux/macOS:** `chmod +x scripts/run.sh` then `./scripts/run.sh` – runs both in one terminal (Ctrl+C stops both).

### Option 3: Separate processes

```bash
npm run api    # Backend only
npm run gui    # Frontend only
```

Default login (after first run): **admin** / **1234**. Change via User Management or `backend/data/users.json`.

---

## Ports and URLs

| Purpose | Default | Config |
|--------|---------|--------|
| API    | 7777    | `config.yml` → `api.port` |
| GUI    | 8888    | `config.yml` → `gui.port` |

Use `api.prefix` (e.g. `/health_monitoring`) in `config.yml`; the frontend discovers the full API base URL at runtime.

---

## License

Proprietary – Vehere Technologies Pvt Ltd.
# HM-Final
