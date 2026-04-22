# Health Monitoring User Manual

This manual explains the current UI, configuration flow, and operational behavior.

## 1) Application Overview

The system monitors:
- Probe hosts
- Message Transport hosts
- Important Services hosts

Data is collected over SSH and pushed to UI grids in real time.

## 2) Start the Application

### Development mode
1. Install dependencies once:
   - `npm run install:all`
2. Start:
   - Windows: `scripts\run.bat`
   - Linux/macOS: `./scripts/run.sh`

### Release mode
- Windows: `release\run.bat`
- Linux: `release/run.sh`

## 3) Login

Enter valid username/password on the login screen.

![Login](./screenshots/login_01.png)

If credentials are wrong:

![Login failed](./screenshots/login_failed_01.png)

## 4) Dashboard

Dashboard provides an overview of monitored components and status.

![Dashboard](./screenshots/dashboard_01.png)

## 5) Probe Statistics

Use this page to view probe host/service status and metrics.

Features:
- Sort by clicking column headers
- Group rows from header controls
- Status indications with error details

![Probe Statistics](./screenshots/probe_stats_01.png)

## 6) Probe File Count

Displays probe file counts and dynamic script-based columns.

Features:
- Sort/group/search
- Colorized status/value cells
- Live script output panel per IP (where enabled)

![Probe File Count](./screenshots/probe_file_count_01.png)

## 7) Message Transport

Displays Message Transport host counts and status.

Features:
- Sort/group/search
- Script-driven dynamic metric columns
- Per-host credentials configuration

![Message Transport](./screenshots/message_transport_01.png)

## 8) Important Services

Shows service state tiles for entries configured in Important Services configuration.

Source of data:
- `backend/data/important-services.json` (or `release/backend/data/important-services.json` in release mode)

![Important Services](./screenshots/services_01.png)

## 9) Configuration

Configuration has multiple tabs.

### 9.1 Probe
- Add/Edit/Delete probe rows
- Copy action in row Action column
- Password field supports show/hide eye icon during edit

![Configuration - Probe](./screenshots/config_probe_01.png)

### 9.2 Message Transport
- Add/Edit/Delete per-host Message Transport rows
- Copy action in row Action column
- Password field supports show/hide eye icon during edit

![Configuration - Message Transport](./screenshots/config_message_transport_01.png)

### 9.3 Important Services
- Add/Edit/Delete rows
- Copy action in row Action column (new row created at top)
- Password loaded in edit and show/hide eye icon available

![Configuration - Important Services](./screenshots/config_important_services_01.png)

### 9.4 Server Polling
- Configure refresh interval and concurrency
- Configure compact grid style options

![Configuration - Polling](./screenshots/config_polling_01.png)

### 9.5 Audit
- Configure audit retention/log behavior

![Configuration - Audit](./screenshots/config_audit_01.png)

### 9.6 Certificate
- Download configured certificate from UI

![Configuration - Certificate](./screenshots/config_certificate_01.png)

## 10) User Management

Manage users, roles, and password resets.

![User Management](./screenshots/user_mgmt_01.png)

## 11) Audit Trail

View operational/audit events and exported logs.

![Audit Trail](./screenshots/audit_trail_01.png)

## 12) Data Files and Runtime Notes

- Passwords are stored encrypted at rest in config JSON files.
- `important-services.json` is the authoritative source for Important Services hosts.
- `services-layout.json` is no longer required in current flow.
- Release mode reads/writes files under `release/backend/data`.
- Dev mode reads/writes files under `backend/data`.

## 13) Troubleshooting

### Port already in use
Symptom: `EADDRINUSE`  
Fix: stop older backend instance, then restart.

### Data file not updating
Verify you are checking the correct data folder:
- Dev run -> `backend/data`
- Release run -> `release/backend/data`

### SSH/authentication errors
- Ensure host, username, and password are valid.
- Ensure required scripts/files exist on target hosts.

