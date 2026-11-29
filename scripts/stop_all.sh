#!/usr/bin/env bash
# Останавливает все сервисы стека (окна приложений тоже закрываются).
# Шаблоны поиска держим в этом файле: если передать их в pkill из командной строки,
# pkill -f убьёт и сам вызывающий shell.
set -u
. "$(dirname "$0")/env.sh"

stop() { # stop <шаблон> <человеческое имя>
  local pat="$1" name="$2" found=0 pid
  for pid in $(pgrep -f "$pat" 2>/dev/null); do
    kill "$pid" 2>/dev/null && found=1
  done
  [ "$found" -eq 1 ] && echo "  остановлено: $name" || echo "  не запущено: $name"
}

stop 'ComfyUI/main\.py|main\.py --lowvram' 'ComfyUI'
stop 'ollama/bin/ollama serve' 'Ollama'
stop 'webui/server\.js' 'чат-интерфейс'
stop 'watch_comfyui\.sh' 'watchdog'
stop 'class=ai-chat' 'окно «AI Чат»'
stop 'class=ai-comfyui' 'окно «ComfyUI»'

sleep 1
echo "Готово."
