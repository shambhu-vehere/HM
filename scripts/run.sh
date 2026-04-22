#!/usr/bin/env bash
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "Launching backend and frontend..."

# Run backend in background
(cd "$ROOT/backend" && npm run dev --host) &
BACKEND_PID=$!

# Run frontend in background
(cd "$ROOT/frontend" && npm run dev --host) &
FRONTEND_PID=$!

echo "Backend PID: $BACKEND_PID"
echo "Frontend PID: $FRONTEND_PID"
echo "Done. Press Ctrl+C to stop both."

# Wait for both; trap Ctrl+C to kill children
trap "kill $BACKEND_PID $FRONTEND_PID 2>/dev/null; exit 0" INT TERM
wait
