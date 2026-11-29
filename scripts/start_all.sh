#!/usr/bin/env bash
# Поднимает весь стек в фоне, если он ещё не поднят, и ждёт готовности.
# Идемпотентно: можно звать сколько угодно раз — уже запущенное не трогает.
set -uo pipefail
. "$(dirname "$0")/env.sh"

mkdir -p "$LOGS_DIR" "$COMFY_OUTPUT_DIR"

is_up() { curl -fsS -m 2 "$1" >/dev/null 2>&1; }
spawn() { # spawn <имя-лога> <команда...>
  local name="$1"; shift
  setsid nohup "$@" >> "$LOGS_DIR/$name.log" 2>&1 < /dev/null &
}

if ! is_up "$OLLAMA_URL/api/version"; then
  echo "[ai] запускаю Ollama (текст и зрение)…"
  spawn ollama "$SCRIPTS_DIR/start_ollama.sh"
fi

if ! is_up "$COMFY_URL/system_stats"; then
  echo "[ai] запускаю ComfyUI (картинки)…"
  spawn comfyui "$SCRIPTS_DIR/start_comfyui.sh"
fi

if ! is_up "$WEBUI_URL/api/state"; then
  echo "[ai] запускаю интерфейс чатов…"
  spawn webui "$SCRIPTS_DIR/start_webui.sh"
fi

wait_url() { # wait_url <url> <имя> <секунд>
  local url="$1" name="$2" secs="$3" i
  for ((i = 0; i < secs; i++)); do
    is_up "$url" && return 0
    sleep 1
  done
  echo "[ai] ⚠️  $name не ответил за ${secs} с — смотри $LOGS_DIR/" >&2
  return 1
}

wait_url "$OLLAMA_URL/api/version" Ollama 90
wait_url "$COMFY_URL/system_stats" ComfyUI 300
wait_url "$WEBUI_URL/api/state" "чат-интерфейс" 40

# watchdog RAM: ComfyUI с --lowvram кэширует SDXL в оперативке
if ! pgrep -f 'watch_comfyui.sh' >/dev/null 2>&1; then
  spawn watchdog "$SCRIPTS_DIR/watch_comfyui.sh"
fi

echo "[ai] готово: $WEBUI_URL"
