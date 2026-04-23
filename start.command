#!/bin/bash
# AnyNode launcher for macOS / Linux
# Double-click on macOS to start both backend and frontend.

set -e
cd "$(dirname "$0")"

echo "Starting AnyNode..."

# --- Python backend ---
PYTHON_BIN=""
for cmd in python3 python; do
  if command -v "$cmd" >/dev/null 2>&1; then
    PYTHON_BIN="$cmd"
    break
  fi
done
if [ -z "$PYTHON_BIN" ]; then
  echo "ERROR: python3 not found. Install from https://www.python.org/downloads/ or 'brew install python'."
  read -p "Press Enter to exit..."
  exit 1
fi

echo "Installing Python dependencies (first run may take a minute)..."
"$PYTHON_BIN" -m pip install -r requirements.txt -q || {
  echo "pip install failed. Trying with --user..."
  "$PYTHON_BIN" -m pip install --user -r requirements.txt -q
}

# --- Node frontend ---
if ! command -v npm >/dev/null 2>&1; then
  echo "ERROR: npm not found. Install Node.js from https://nodejs.org/ or 'brew install node'."
  read -p "Press Enter to exit..."
  exit 1
fi

if [ ! -d "web/node_modules" ]; then
  echo "Installing frontend dependencies (first run only)..."
  (cd web && npm install)
fi

# --- Launch both services ---
open_terminal() {
  local title="$1"
  local cmd="$2"
  if [[ "$OSTYPE" == "darwin"* ]]; then
    # macOS: open a new Terminal window
    osascript <<EOF
tell application "Terminal"
    do script "cd \"$(pwd)\" && echo '=== $title ===' && $cmd"
    activate
end tell
EOF
  else
    # Linux fallback: run in background
    bash -c "$cmd" &
  fi
}

open_terminal "AnyNode API" "$PYTHON_BIN api/main.py"
sleep 2
open_terminal "AnyNode Web" "cd web && npm run dev"

echo ""
echo "Backend:  http://localhost:8500"
echo "Frontend: http://localhost:5173"
echo ""
echo "Two Terminal windows have been opened. Close them to stop the services."
read -p "Press Enter to close this launcher..."
