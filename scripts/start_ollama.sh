#!/usr/bin/env bash
# Запуск Ollama (текст, зрение). Модели — внутри ~/ai/models/.apps/ollama.
# Порт 11434. Остановить: pkill -f 'ollama serve'
set -euo pipefail
. "$(dirname "$0")/env.sh"

export OLLAMA_MODELS="$OLLAMA_MODELS_DIR"
export OLLAMA_HOST="127.0.0.1:${OLLAMA_PORT}"
export OLLAMA_KEEP_ALIVE="${OLLAMA_KEEP_ALIVE:-10m}"   # модель держится в RAM, чтобы не грузить заново каждым сообщением
export OLLAMA_LOAD_TIMEOUT=20m                          # медленная первая загрузка не должна падать
export OLLAMA_CONTEXT_LENGTH="${OLLAMA_CONTEXT_LENGTH:-16384}"
export OLLAMA_NO_CLOUD=1                                # полностью офлайн
export OLLAMA_FLASH_ATTENTION=1

mkdir -p "$OLLAMA_MODELS"
echo "[ollama] модели: $OLLAMA_MODELS"
exec "$OLLAMA_BIN" serve
