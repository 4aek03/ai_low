#!/usr/bin/env bash
# Пути и порты проекта ai_low.
# Подключается через `. "$(dirname "$0")/env.sh"` — ничего не запускает.
#
# Проект (код, интерфейс, документация) живёт в ~/Проекты/ai_low,
# а тяжёлые программы и модели — в ~/ai (модели ~/ai/models, ComfyUI/Ollama ~/ai/apps).
# Путь к ~/ai можно переопределить переменной AI_ROOT.

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AI_ROOT="${AI_ROOT:-$HOME/ai}"

APPS_DIR="$AI_ROOT/apps"          # ComfyUI и Ollama
COMFYUI_DIR="$APPS_DIR/ComfyUI"
OLLAMA_DIR="$APPS_DIR/ollama"
OLLAMA_BIN="$OLLAMA_DIR/bin/ollama"

WEBUI_DIR="$PROJECT_DIR/webui"    # наш чат-сервер и интерфейс
LOGS_DIR="$PROJECT_DIR/logs"
SCRIPTS_DIR="$PROJECT_DIR/scripts"

# Модели: файлы в ~/ai/models/<Модель>/, для приложений — ссылки в ~/ai/models/.apps/*
MODELS_DIR="$AI_ROOT/models"
MODELS_APPS="$MODELS_DIR/.apps"
OLLAMA_MODELS_DIR="$MODELS_APPS/ollama"
COMFY_OUTPUT_DIR="$AI_ROOT/output"

# Порты (можно переопределить переменными окружения)
COMFY_PORT="${COMFY_PORT:-8188}"
OLLAMA_PORT="${OLLAMA_PORT:-11434}"
WEBUI_PORT="${WEBUI_PORT:-8390}"

OLLAMA_URL="http://127.0.0.1:${OLLAMA_PORT}"
COMFY_URL="http://127.0.0.1:${COMFY_PORT}"
WEBUI_URL="http://127.0.0.1:${WEBUI_PORT}"

export PROJECT_DIR AI_ROOT APPS_DIR COMFYUI_DIR OLLAMA_DIR OLLAMA_BIN WEBUI_DIR LOGS_DIR SCRIPTS_DIR
export MODELS_DIR MODELS_APPS OLLAMA_MODELS_DIR COMFY_OUTPUT_DIR
export COMFY_PORT OLLAMA_PORT WEBUI_PORT
