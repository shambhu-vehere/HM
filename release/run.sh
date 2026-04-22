#!/usr/bin/env bash
set -euo pipefail
export VEHERE_BACKEND_DIR="$(cd "$(dirname "$0")/backend" && pwd)"
export VEHERE_ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
export SERVE_GUI_DIST=true
export GUI_DIST_DIR="$VEHERE_ROOT_DIR/frontend/dist"
cd "$VEHERE_BACKEND_DIR"
"$VEHERE_BACKEND_DIR/vhmbe"
