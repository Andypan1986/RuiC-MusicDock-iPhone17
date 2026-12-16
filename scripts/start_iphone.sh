#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PY="${MUSICDOCK_PYTHON:-}"
if [ -z "$PY" ]; then
  if [ -x "$ROOT/.venv/bin/python" ]; then
    PY="$ROOT/.venv/bin/python"
  else
    PY="python3"
  fi
fi

PORT="${MUSICDOCK_PORT:-8765}"

LAN_IP="$("$PY" -c '
import socket
try:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.connect(("8.8.8.8", 80))
    print(s.getsockname()[0])
    s.close()
except Exception:
    print("127.0.0.1")
')"

echo "============================================================"
echo "  MusicDock · Apple 风格 iPhone 17 局域网 Dashboard"
echo "============================================================"
echo "  本机地址:   http://127.0.0.1:${PORT}"
echo "  iPhone 地址: http://${LAN_IP}:${PORT}"
echo ""
echo "  在 iPhone 17 的 Safari 中打开上述 iPhone 地址，"
echo "  点击底部「分享」→「添加到主屏幕」即可像原生 App 一样使用。"
echo "============================================================"

cd "$ROOT"
exec "$PY" -m musicdock serve --host 0.0.0.0 --port "$PORT" "$@"
