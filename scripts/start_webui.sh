#!/usr/bin/env bash
# Запуск чат-интерфейса (Node, без внешних зависимостей). Порт 8390.
# Остановить: pkill -f 'webui/server.js'
set -euo pipefail
. "$(dirname "$0")/env.sh"

export OLLAMA_URL COMFY_URL PORT="$WEBUI_PORT"
exec node "$WEBUI_DIR/server.js"
