#!/usr/bin/env bash
# Ставит иконки и ярлыки: меню приложений GNOME + рабочий стол.
# Идемпотентно — можно запускать повторно после переноса папки ai.
set -euo pipefail
. "$(dirname "$0")/env.sh"

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
ICON_THEME="$DATA_HOME/icons/hicolor"
APP_DIR="$DATA_HOME/applications"
DESKTOP_DIR="$HOME/Рабочий стол"

mkdir -p "$APP_DIR"

install_icon() { # install_icon <имя> <svg>
  local name="$1" src="$2"
  install -Dm644 "$src" "$ICON_THEME/scalable/apps/$name.svg"
  local s
  for s in 16 24 32 48 64 128 256; do
    mkdir -p "$ICON_THEME/${s}x${s}/apps"
    rsvg-convert -w "$s" -h "$s" -o "$ICON_THEME/${s}x${s}/apps/$name.png" "$src" 2>/dev/null \
      || cp "$ICON_THEME/scalable/apps/$name.svg" "$ICON_THEME/${s}x${s}/apps/$name.svg"
  done
}

# ---------------------------------------------------------------- иконки
install_icon ai-chat "$PROJECT_DIR/assets/ai-chat.svg"
install_icon ai-comfyui "$PROJECT_DIR/assets/ai-comfyui.svg"

# ---------------------------------------------------------------- ярлыки
write_desktop() { # write_desktop <файл> <содержимое>
  local file="$1"
  shift
  printf '%s\n' "$@" > "$APP_DIR/$file"
  chmod 644 "$APP_DIR/$file"
}

write_desktop ai-chat.desktop \
  '[Desktop Entry]' \
  'Type=Application' \
  'Version=1.0' \
  'Name=ai_low' \
  'GenericName=Локальный ИИ-ассистент' \
  'Comment=Чаты с локальными LLM и генерация картинок — всё офлайн (ai_low)' \
  'Comment[en]=Chats with local LLMs and image generation, all offline' \
  "Exec=\"$PROJECT_DIR/scripts/app_chat.sh\"" \
  'Icon=ai-chat' \
  'Terminal=false' \
  'Categories=Utility;' \
  'Keywords=ai;чат;chat;ollama;локальный;ассистент;' \
  'StartupWMClass=ai-chat' \
  'StartupNotify=true'

write_desktop ai-comfyui.desktop \
  '[Desktop Entry]' \
  'Type=Application' \
  'Version=1.0' \
  'Name=ComfyUI' \
  'GenericName=Генерация изображений' \
  'Comment=Локальная генерация картинок: Stable Diffusion 1.5 / SDXL, без цензуры' \
  'Comment[en]=Local image generation: Stable Diffusion 1.5 / SDXL' \
  "Exec=\"$PROJECT_DIR/scripts/app_comfyui.sh\"" \
  'Icon=ai-comfyui' \
  'Terminal=false' \
  'Categories=Graphics;2DGraphics;' \
  'Keywords=stable diffusion;sdxl;генерация;картинки;изображения;' \
  'StartupWMClass=ai-comfyui' \
  'StartupNotify=true'

# ---------------------------------------------------------------- рабочий стол
if [ -d "$DESKTOP_DIR" ]; then
  for f in ai-chat.desktop ai-comfyui.desktop; do
    cp -f "$APP_DIR/$f" "$DESKTOP_DIR/$f"
    chmod +x "$DESKTOP_DIR/$f"
    # GNOME: помечаем ярлык как «доверенный», иначе он показывает значок-заглушку
    gio set "$DESKTOP_DIR/$f" metadata::trusted true >/dev/null 2>&1 || true
  done
  echo "[ai] ярлыки на рабочем столе: $DESKTOP_DIR"
fi

# ---------------------------------------------------------------- переходники
# GNOME кэширует ярлыки: после переезда проекта старая иконка может запускать прежний
# путь. Кладём туда крошечные переходники, чтобы она продолжала работать.
COMPAT_DIR="$AI_ROOT/apps/scripts"
if [ -d "$AI_ROOT/apps" ]; then
  mkdir -p "$COMPAT_DIR"
  for pair in "app_chat.sh:app_chat.sh" "app_comfyui.sh:app_comfyui.sh"; do
    name="${pair%%:*}"
    cat > "$COMPAT_DIR/$name" <<SHIM
#!/usr/bin/env bash
# СОВМЕСТИМОСТЬ: старый путь ярлыка. Передаёт управление проекту в ~/Проекты/ai_low.
exec "$PROJECT_DIR/scripts/$name" "\$@"
SHIM
    chmod +x "$COMPAT_DIR/$name"
  done
  echo "[ai] переходники для старых ярлыков: $COMPAT_DIR"
fi

# ---------------------------------------------------------------- кэши
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -f -t "$ICON_THEME" >/dev/null 2>&1 || true

echo "[ai] иконки: $ICON_THEME/{scalable,16x16,…,256x256}/apps/ai-{chat,comfyui}"
echo "[ai] ярлыки: $APP_DIR/ai-{chat,comfyui}.desktop"
