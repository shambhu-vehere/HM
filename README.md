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
- SSH access to Probe, Message Transport, and Important Services hosts (username/password)

No external database is required. The backend keeps ephemeral state (users, audit, events, live metrics) in an in-memory store and durable metric/alert history in a local SQLite file at `backend/data/monitor.db`.

---

## Storage

The backend keeps live state (users, audit, events, latest metric samples) in an in-memory store and durable host metric + alert history in a local SQLite file. Device and switch *configurations* remain on disk as JSON so they are easy to back up and edit.

| Data                                          | Location                                                  |
|-----------------------------------------------|-----------------------------------------------------------|
| Audit logs / event logs / users / metrics     | in-memory (ephemeral, resets on restart)                  |
| Host CPU / memory / disk history              | SQLite table `metrics` in `backend/data/monitor.db`       |
| Warning / critical alerts history             | SQLite table `alerts`  in `backend/data/monitor.db`       |
| Device configuration                          | `backend/data/devices.json`                               |
| Switch configuration                          | `backend/data/switches.json`                              |
| App configuration                             | `config.yml`                                              |

Set `RESET_DB_ON_START=1` to delete `monitor.db` at startup and begin fresh; otherwise the file persists across restarts.

---

## Packaged Windows install (single-file .exe)

The application ships as a single Inno Setup installer that bundles a portable Node.js runtime, the backend, the compiled frontend, and [NSSM](https://nssm.cc/). The installer registers one Windows Service (`Vehere-HM-API`), starts it, and opens the app in the default browser.

### Build the installer

```powershell
# Prerequisites on the build machine:
#   - Node.js + npm on PATH
#   - Inno Setup 6 installed (ISCC.exe)
# Downloads portable Node + NSSM on first run and caches them in .installer-cache/.

powershell -ExecutionPolicy Bypass -File scripts/build-installer.ps1
# -> dist/Vehere-HM-Setup-<version>.exe
```

Useful flags: `-SkipFrontend`, `-SkipBackend`, `-SkipDownloads`, `-NodeVersion`.

### Install on a target Windows PC

Double-click `Vehere-HM-Setup-<version>.exe`. The installer:

1. Copies everything to `C:\Program Files\Vehere-HM\`.
2. Installs the Windows Service `Vehere-HM-API` (auto-start at boot).
3. Starts the backend — which seeds the default admin user and creates `backend/data/monitor.db`.
4. Creates Start Menu and optional Desktop shortcuts that open `http://localhost:7777`.

Uninstall via `Apps & features`; the uninstaller stops and removes the service and deletes the audit-logs and backend data directories.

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
| `audit_trail`    | `retention_days`, `log_dir` | Audit retention window + log directory on disk |
| `elasticsearch`  | `index_prefix`, `metrics_flush_interval_ms`, `metrics_retention_days`, `events_retention_days` | Legacy section retained for stub compatibility. In-memory index prefix and retention windows for the ephemeral metric/event stores. Durable storage lives in `backend/data/monitor.db`. |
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

No external database is needed. Simply:

```powershell
npm run dev
```

This launches the backend (API + Socket.IO on port 7777) and the Vite dev server (GUI on port 8888). On startup the backend opens `backend/data/monitor.db` (creating it on first run). Set `RESET_DB_ON_START=1` if you want a clean database each boot.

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
