#!/usr/bin/env bash
# Запуск ComfyUI (картинки). Порт 8188. Остановить: pkill -f 'ComfyUI/main.py'
#
# --lowvram и --use-split-cross-attention обязательны: на GTX 1050 4 ГБ чекпоинт
# SDXL (7 ГБ) не влезает в VRAM целиком, ComfyUI держит часть весов в RAM и режет
# внимание на куски. Без этих флагов SDXL падает по памяти.
set -euo pipefail
. "$(dirname "$0")/env.sh"

cd "$COMFYUI_DIR"
export HF_HOME="$AI_ROOT/models/.cache/huggingface"
export PYTORCH_CUDA_ALLOC_CONF="${PYTORCH_CUDA_ALLOC_CONF:-expandable_segments:True}"
export COMFY_OUTPUT_DIR

echo "[comfyui] запускаю на порту $COMFY_PORT (--lowvram, split-attention)"
exec "$COMFYUI_DIR/.venv/bin/python" main.py \
  --lowvram \
  --use-split-cross-attention \
  --listen 127.0.0.1 \
  --port "$COMFY_PORT" \
  --output-directory "$COMFY_OUTPUT_DIR" \
  --disable-auto-launch
