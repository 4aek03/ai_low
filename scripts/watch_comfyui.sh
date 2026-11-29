#!/usr/bin/env bash
# Следит за RAM ComfyUI: с --lowvram веса чекпоинтов кэшируются в оперативке и
# после нескольких моделей RSS доходит до 15–20 ГБ. Если ComfyUI простаивает
# (очередь пуста) и RSS выше лимита — перезапускает его, возвращая память.
# Настройки: COMFY_RAM_LIMIT_MB (по умолчанию 12000), COMFY_RAM_CHECK_SEC (30).
set -u
. "$(dirname "$0")/env.sh"

LOG="$LOGS_DIR/watchdog.log"
PIDFILE="$LOGS_DIR/watchdog.pid"
LIMIT_MB="${COMFY_RAM_LIMIT_MB:-12000}"
INTERVAL="${COMFY_RAM_CHECK_SEC:-30}"

mkdir -p "$LOGS_DIR"

# один экземпляр (pidfile, а не flock: дочерний ComfyUI наследует fd и держит lock)
if [ -f "$PIDFILE" ]; then
  old="$(cat "$PIDFILE" 2>/dev/null || true)"
  if [ -n "$old" ] && kill -0 "$old" 2>/dev/null; then exit 0; fi
fi
echo $$ > "$PIDFILE"
trap 'rm -f "$PIDFILE"' EXIT INT TERM

log() { echo "[$(date '+%F %T')] $*" >> "$LOG"; }
log "watchdog запущен (лимит ${LIMIT_MB} МБ, проверка каждые ${INTERVAL} с)"

while true; do
  sleep "$INTERVAL"

  pid="$(ss -ltnp 2>/dev/null | sed -n "s/.*127\\.0\\.0\\.1:${COMFY_PORT} .*pid=\\([0-9]\\+\\).*/\\1/p" | head -1)"
  [ -z "$pid" ] && continue

  rss="$(ps -o rss= -p "$pid" 2>/dev/null | tr -d ' ')"
  [ -z "$rss" ] && continue
  [ "$rss" -le $((LIMIT_MB * 1024)) ] && continue

  # свежезапущенный процесс не трогаем: модель ещё грузится
  et="$(ps -o etimes= -p "$pid" 2>/dev/null | tr -d ' ')"
  [ -z "$et" ] && continue
  [ "$et" -lt 300 ] && continue

  # и не режем активную генерацию
  busy="$(curl -s --max-time 3 "$COMFY_URL/queue" 2>/dev/null \
    | python3 -c 'import json,sys; d=json.load(sys.stdin); print(1 if d.get("queue_running") or d.get("queue_pending") else 0)' 2>/dev/null \
    || echo 1)"
  [ "$busy" = "1" ] && continue

  log "RSS $((rss / 1024)) МБ > ${LIMIT_MB} МБ, очередь пуста — перезапускаю ComfyUI"
  kill "$pid" 2>/dev/null
  sleep 2
  setsid nohup "$SCRIPTS_DIR/start_comfyui.sh" >> "$LOGS_DIR/comfyui.log" 2>&1 < /dev/null &
  sleep 5
done
