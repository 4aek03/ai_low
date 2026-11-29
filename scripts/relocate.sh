#!/usr/bin/env bash
# После переноса папки ~/ai на другой диск/компьютер: чинит симлинки моделей
# и переустанавливает иконки (они содержат абсолютный путь к скриптам).
set -uo pipefail
. "$(dirname "$0")/env.sh"

echo "[ai] корень: $AI_ROOT"

echo "[ai] проверяю симлинки моделей…"
python3 "$SCRIPTS_DIR/ensure_model_links.py" || true

echo "[ai] переустанавливаю иконки и ярлыки…"
bash "$SCRIPTS_DIR/install_desktop.sh"

echo "[ai] готово. Запуск: $SCRIPTS_DIR/app_chat.sh (или иконка AI Чат)"
