#!/usr/bin/env bash
# Открывает веб-приложение как ОТДЕЛЬНОЕ ОКНО Chrome (режим --app): без адресной
# строки и вкладок, со своим профилем — поэтому в доке своя иконка и отдельная сессия.
#
# Использование:
#   open_window.sh --url URL --class CLASS --profile DIR [--size 1320,900]
set -uo pipefail
. "$(dirname "$0")/env.sh"

URL=""; CLASS="ai-app"; PROFILE=""; SIZE="${AI_WINDOW_SIZE:-1320,900}"

while [ $# -gt 0 ]; do
  case "$1" in
    --url) URL="${2:-}"; shift 2 ;;
    --class) CLASS="${2:-}"; shift 2 ;;
    --profile) PROFILE="${2:-}"; shift 2 ;;
    --size) SIZE="${2:-}"; shift 2 ;;
    *) echo "неизвестный аргумент: $1" >&2; exit 2 ;;
  esac
done

[ -n "$URL" ] || { echo "нужно --url" >&2; exit 2; }
[ -n "$PROFILE" ] || PROFILE="${XDG_DATA_HOME:-$HOME/.local/share}/ai/${CLASS}-profile"
mkdir -p "$PROFILE"

# ждём готовности адреса (до 60 с)
for _ in $(seq 1 60); do
  curl -fsS -m 2 "$URL" >/dev/null 2>&1 && break
  sleep 1
done

CHROME="${AI_CHROME:-}"
if [ -z "$CHROME" ]; then
  for c in google-chrome-stable google-chrome chromium chromium-browser brave-browser; do
    command -v "$c" >/dev/null 2>&1 && { CHROME="$c"; break; }
  done
fi
if [ -z "$CHROME" ]; then
  command -v notify-send >/dev/null 2>&1 && notify-send "AI" "Chrome не найден — открываю в браузере по умолчанию"
  exec xdg-open "$URL"
fi

# второе окно не нужно: приложение уже открыто в этом профиле
if pgrep -f -- "--user-data-dir=$PROFILE" >/dev/null 2>&1; then
  exit 0
fi

exec "$CHROME" \
  --app="$URL" \
  --class="$CLASS" \
  --user-data-dir="$PROFILE" \
  --no-first-run \
  --no-default-browser-check \
  --password-store=basic \
  --window-size="$SIZE" \
  --ozone-platform-hint=auto
