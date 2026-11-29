#!/usr/bin/env bash
# Импортирует GGUF-модели из ~/ai/models в хранилище Ollama (ollama create).
# Идемпотентно: уже собранные модели пропускает. Флаг --force пересобрать.
#   ./setup_ollama_models.sh [--force]
set -uo pipefail
. "$(dirname "$0")/env.sh"

FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

export OLLAMA_HOST="127.0.0.1:${OLLAMA_PORT}"
export OLLAMA_MODELS="$OLLAMA_MODELS_DIR"
mkdir -p "$OLLAMA_MODELS_DIR"

# ждём сервер Ollama (его поднимает start_all.sh)
for _ in $(seq 1 60); do
  curl -fsS -m 2 "$OLLAMA_URL/api/version" >/dev/null 2>&1 && break
  sleep 1
done
if ! curl -fsS -m 2 "$OLLAMA_URL/api/version" >/dev/null 2>&1; then
  echo "Ollama не отвечает на $OLLAMA_URL — сначала запусти scripts/start_all.sh" >&2
  exit 1
fi

# Собираем все папки моделей, где есть Modelfile. Имя модели = имя папки,
# приведённое к нижнему регистру (латиница, цифры, точка, дефис, подчёркивание).
have() { "$OLLAMA_BIN" list 2>/dev/null | awk 'NR>1 {print $1}' | grep -qx "$1"; }

shopt -s nullglob
found=0
for dir in "$MODELS_DIR"/*/; do
  [ -f "$dir/Modelfile" ] || continue
  found=1
  base="$(basename "$dir")"
  name="$(printf '%s' "$base" | tr '[:upper:]' '[:lower:]' | tr ' ' '-' | tr -cd 'a-z0-9._-')"
  if have "$name" && [ "$FORCE" -eq 0 ]; then
    echo "  = $name уже в Ollama"
    continue
  fi
  if [ "$FORCE" -eq 1 ] && have "$name"; then
    "$OLLAMA_BIN" rm "$name" >/dev/null 2>&1 || true
  fi
  echo "  + собираю $name из $base… (копия GGUF в хранилище, это несколько минут)"
  if "$OLLAMA_BIN" create "$name" -f "$dir/Modelfile"; then
    echo "  ✓ $name"
  else
    echo "  ✗ не удалось собрать $name" >&2
  fi
done
[ "$found" -eq 0 ] && echo "  ! не найдено ни одной папки с Modelfile в $MODELS_DIR"

echo
echo "Модели в Ollama:"
"$OLLAMA_BIN" list
