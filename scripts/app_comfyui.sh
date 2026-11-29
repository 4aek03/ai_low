#!/usr/bin/env bash
# Иконка «ComfyUI»: поднимает бэкенд картинок и открывает родной интерфейс
# ComfyUI в отдельном окне (свой профиль → своя иконка, не мешает чату).
set -uo pipefail
. "$(dirname "$0")/env.sh"

# ComfyUI нужен только он, но заодно поднимаем Ollama и чат — так удобнее:
# из чата можно рисовать, а из ComfyUI ничего не мешает вернуться в чат.
"$SCRIPTS_DIR/start_all.sh"

exec "$SCRIPTS_DIR/open_window.sh" \
  --url "$COMFY_URL" \
  --class ai-comfyui \
  --profile "${XDG_DATA_HOME:-$HOME/.local/share}/ai/comfyui-profile" \
  --size "${AI_COMFY_WINDOW_SIZE:-1500,940}"
