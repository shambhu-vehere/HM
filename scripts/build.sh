#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "Building offline release (frontend + backend)..."
node "$SCRIPT_DIR/build-release-exe.mjs"

echo "Done. Output: $ROOT_DIR/release"

