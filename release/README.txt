Single-file Windows executable built on 2026-04-23T03:57:34.353Z

Usage:
  Double-click app.exe, or run from command line.

On first launch the app extracts embedded resources
(frontend, sqlite3 native binding, config, JSON data)
to: %LOCALAPPDATA%\hm-app

Then open http://localhost:8888 in a browser and log in with admin / 123.

Environment overrides (optional):
  RESET_DB_ON_START=1     wipe monitor.db on launch
  VEHERE_BACKEND_DIR=...  override extraction/data directory
  GUI_DIST_DIR=...        serve a different GUI build
