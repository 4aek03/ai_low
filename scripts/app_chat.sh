#!/usr/bin/env bash
# Иконка «AI Чат»: поднимает Ollama + ComfyUI + интерфейс и открывает чат
# в отдельном окне. Ничего не требует от пользователя: ни терминала, ни браузера.
set -uo pipefail
. "$(dirname "$0")/env.sh"

"$SCRIPTS_DIR/start_all.sh"

exec "$SCRIPTS_DIR/open_window.sh" \
  --url "$WEBUI_URL" \
  --class ai-chat \
  --profile "${XDG_DATA_HOME:-$HOME/.local/share}/ai/chat-profile" \
  --size "${AI_CHAT_WINDOW_SIZE:-1320,900}"
