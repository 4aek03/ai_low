#!/usr/bin/env bash
# Самодиагностика стека: что установлено, что запущено, какие модели видны.
# Запуск: ~/ai/apps/scripts/selftest.sh
set -uo pipefail
. "$(dirname "$0")/env.sh"

ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
bad() { printf '  \033[31m✗\033[0m %s\n' "$*"; FAILED=1; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
FAILED=0

echo "=== Файлы ==="
[ -x "$COMFYUI_DIR/.venv/bin/python" ] && ok "Python-окружение ComfyUI" || bad "нет $COMFYUI_DIR/.venv/bin/python"
[ -x "$OLLAMA_BIN" ] && ok "движок Ollama ($("$OLLAMA_BIN" --version 2>/dev/null | tail -1))" || bad "нет $OLLAMA_BIN"
[ -f "$COMFYUI_DIR/extra_model_paths.yaml" ] && ok "подключение моделей (extra_model_paths.yaml)" || bad "нет extra_model_paths.yaml"
[ -f "$WEBUI_DIR/server.js" ] && ok "чат-сервер" || bad "нет webui/server.js"

echo "=== GPU / PyTorch ==="
if [ -x "$COMFYUI_DIR/.venv/bin/python" ]; then
  "$COMFYUI_DIR/.venv/bin/python" - <<'PY'
import sys
try:
    import torch
except Exception as e:
    print("  \033[31m✗\033[0m torch не импортируется:", e); sys.exit(0)
v = torch.__version__
cuda = torch.cuda.is_available()
print(f"  \033[32m✓\033[0m torch {v}")
if cuda:
    name = torch.cuda.get_device_name(0)
    cap = torch.cuda.get_device_capability(0)
    print(f"  \033[32m✓\033[0m CUDA работает: {name} (sm_{cap[0]}{cap[1]})")
    if "+cu126" not in v:
        print("  \033[33m!\033[0m torch собран не под cu126 — на Pascal CUDA может не работать")
else:
    print("  \033[31m✗\033[0m CUDA недоступна: ComfyUI будет работать на CPU (очень медленно)")
PY
fi

echo "=== Сервисы ==="
if curl -fsS -m 3 "$OLLAMA_URL/api/version" >/dev/null 2>&1; then
  ok "Ollama отвечает ($OLLAMA_URL)"
  echo "    модели:"
  "$OLLAMA_BIN" list 2>/dev/null | awk 'NR>1 && $1!="" {printf "      · %s (%s)\n", $1, $3" "$4}'
else
  bad "Ollama не отвечает на $OLLAMA_URL — запусти scripts/start_all.sh"
fi

if curl -fsS -m 3 "$COMFY_URL/system_stats" >/dev/null 2>&1; then
  ok "ComfyUI отвечает ($COMFY_URL)"
  curl -fsS -m 5 "$COMFY_URL/object_info/CheckpointLoaderSimple" 2>/dev/null \
    | python3 -c 'import json,sys
d=json.load(sys.stdin)
arr=d["CheckpointLoaderSimple"]["input"]["required"]["ckpt_name"][0]
print(f"    чекпоинтов видно: {len(arr)}")' 2>/dev/null || warn "не удалось получить список чекпоинтов"
else
  bad "ComfyUI не отвечает на $COMFY_URL — смотри logs/comfyui.log"
fi

if curl -fsS -m 3 "$WEBUI_URL/api/state" >/dev/null 2>&1; then
  ok "чат-интерфейс отвечает ($WEBUI_URL)"
else
  bad "чат-интерфейс не отвечает на $WEBUI_URL"
fi

echo "=== Модели на диске ==="
if [ -d "$MODELS_APPS" ]; then
  for kind in checkpoints loras vae clip_vision ipadapter; do
    n=$(find "$MODELS_APPS/$kind" -maxdepth 1 -type f -o -maxdepth 1 -type l 2>/dev/null | wc -l)
    ok "$kind: $n файл(ов) видно приложениям"
  done
else
  bad "нет папки $MODELS_APPS — запусти scripts/ensure_model_links.py"
fi

echo "=== Иконки ==="
for f in ai-chat.desktop ai-comfyui.desktop; do
  [ -f "$HOME/.local/share/applications/$f" ] && ok "ярлык $f" || warn "нет ярлыка $f (scripts/install_desktop.sh)"
done

echo
if [ "$FAILED" -eq 0 ]; then
  echo "Итог: всё на месте."
else
  echo "Итог: есть проблемы (см. ✗ выше)."
fi
exit "$FAILED"
