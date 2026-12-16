#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${AGENTMESH_REPO_URL:-https://github.com/PAGE12138/agent-mesh-hub.git}"
INSTALL_DIR="${AGENTMESH_DIR:-$HOME/agent-mesh-hub}"
HUB_PORT="${HUB_PORT:-8787}"

echo "==> Installing AgentMesh Hub into: $INSTALL_DIR"

# 1. Verify git
if ! command -v git >/dev/null 2>&1; then
  echo "[ERROR] git is required. Please install git first."
  exit 1
fi

# 2. Verify Node.js >= 22 (required for built-in node:sqlite)
NODE_MAJOR=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR=$(node -p "parseInt(process.versions.node.split('.')[0], 10)" 2>/dev/null || echo 0)
fi

if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "[ERROR] Node.js >= 22 is required (found: $(node -v 2>/dev/null || echo 'not installed'))."
  echo "  - macOS:  brew install node@22"
  echo "  - Linux:  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs"
  echo "  - or nvm: nvm install 22 && nvm use 22"
  exit 1
fi

# 3. Clone or update repository
if [ -d "$INSTALL_DIR/.git" ]; then
  echo "==> Existing installation found, pulling latest updates..."
  git -C "$INSTALL_DIR" pull --ff-only
else
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
fi

cd "$INSTALL_DIR"

# 4. Install dependencies & build monorepo
echo "==> Installing dependencies..."
npm install

echo "==> Building shared, server, and web packages..."
npm run build

# 5. Generate portable start.sh / stop.sh
cat > "$INSTALL_DIR/stop.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
PID_FILE="$ROOT/data/hub.pid"
if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill "$PID" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      kill -0 "$PID" 2>/dev/null || break
      sleep 0.3
    done
    kill -9 "$PID" 2>/dev/null || true
  fi
  rm -f "$PID_FILE"
fi
EOF

cat > "$INSTALL_DIR/start.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$ROOT/data/logs"
"$ROOT/stop.sh" || true

export HUB_HOST="${HUB_HOST:-0.0.0.0}"
export HUB_PORT="${HUB_PORT:-8787}"
export HUB_DATA_DIR="${HUB_DATA_DIR:-$ROOT/data}"

cd "$ROOT"
if command -v setsid >/dev/null 2>&1; then
  setsid node "$ROOT/packages/server/dist/index.js" >> "$ROOT/data/logs/hub.log" 2>&1 < /dev/null &
else
  nohup node "$ROOT/packages/server/dist/index.js" >> "$ROOT/data/logs/hub.log" 2>&1 < /dev/null &
fi
PID=$!
echo "$PID" > "$ROOT/data/hub.pid"

for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS "http://127.0.0.1:${HUB_PORT}/api/health" >/dev/null 2>&1; then
    curl -fsS "http://127.0.0.1:${HUB_PORT}/api/health"
    echo ""
    exit 0
  fi
  sleep 0.5
done

echo "[ERROR] AgentMesh Hub failed to start. Check $ROOT/data/logs/hub.log"
tail -n 40 "$ROOT/data/logs/hub.log" || true
exit 1
EOF

chmod +x "$INSTALL_DIR/start.sh" "$INSTALL_DIR/stop.sh"

# 6. Start Hub
echo "==> Starting AgentMesh Hub on port $HUB_PORT..."
HUB_PORT="$HUB_PORT" "$INSTALL_DIR/start.sh"

echo ""
echo "=========================================================="
echo " AgentMesh Hub is running!"
echo " Local URL:  http://127.0.0.1:${HUB_PORT}"
echo " Stop:       $INSTALL_DIR/stop.sh"
echo " Restart:    $INSTALL_DIR/start.sh"
echo " Logs:       $INSTALL_DIR/data/logs/hub.log"
echo "=========================================================="
