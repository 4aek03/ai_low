# 01. Архитектура

## Компоненты

```
                    ┌──────────────────────────────┐
   иконка ai_low →  │ apps/scripts/app_chat.sh     │
                    └──────────────┬───────────────┘
                                   │ start_all.sh
             ┌─────────────────────┼─────────────────────┐
             ▼                     ▼                     ▼
   ┌──────────────────┐  ┌──────────────────┐  ┌──────────────────┐
   │ Ollama           │  │ ComfyUI          │  │ webui (Node)     │
   │ 127.0.0.1:11434  │  │ 127.0.0.1:8188   │  │ 127.0.0.1:8390   │
   │ текст, зрение    │  │ картинки (SD)    │  │ чат + прокси     │
   └────────┬─────────┘  └────────┬─────────┘  └────────┬─────────┘
            │                     │                     │
            ▼                     ▼                     ▼
   models/.apps/ollama   models/.apps/*        data/chats.json
   (blobs LLM)         (через yaml)          data/settings.json
```

Чат-сервер — единственное, что видит браузер. Он проксирует запросы в Ollama и ComfyUI,
поэтому браузеру не нужны CORS-разрешения, а наружу открыт только один порт.

## Пути

| Что | Где |
|---|---|
| корень данных | `~/ai` |
| проект (код и интерфейс) | `~/Проекты/ai_low` |
| программы | `~/ai/apps` |
| ComfyUI | `~/ai/apps/ComfyUI` (git-репозиторий, версия в `comfyui_version.py`) |
| Python-окружение ComfyUI | `~/ai/apps/ComfyUI/.venv` (Python 3.12 + torch 2.7.1+cu126) |
| Ollama | `~/ai/apps/ollama/bin/ollama` + `lib/ollama` |
| чат-сервер | `~/Проекты/ai_low/webui/server.js` |
| фронтенд | `~/Проекты/ai_low/webui/public/{index.html,app.js,style.css}` |
| модели | `~/ai/models/<Модель>/файл` |
| ссылки для приложений | `~/ai/models/.apps/{checkpoints,loras,vae,clip_vision,ipadapter,diffusion_models,text_encoders}` |
| готовые картинки | `~/ai/output` |
| логи | `~/Проекты/ai_low/logs` |

## Запуск

`scripts/start_all.sh`:
1. проверяет по HTTP, отвечает ли каждый сервис (`curl -fsS`);
2. поднимает недостающие через `setsid nohup … &` (не умирают с терминалом);
3. ждёт готовности: Ollama ≤ 90 с, ComfyUI ≤ 300 с, чат ≤ 40 с;
4. запускает watchdog памяти ComfyUI.

`scripts/app_chat.sh` = `start_all.sh` + окно Chrome в режиме `--app` со своим профилем
(`~/.local/share/ai/chat-profile`), поэтому у окна своя иконка и своя сессия.

## Поток «текстовый чат»

```
браузер → POST /api/chats/:id/messages (SSE)
        → webui: собирает историю (последние 24 сообщения)
        → [если включён интернет] buildWebContext(): ссылки → поиск → Википедия → DDG
        → Ollama /api/chat (stream: true)
        → обратно SSE-событиями: status / sources / delta / done
        → ответ сохраняется в chats.json
```

## Поток «картинка»

```
браузер → POST /api/chats/:id/messages (SSE)
        → [если RU→EN] translatePrompt(): текстовая LLM → английские теги
        → положительный промпт = профиль(prefix) + теги + профиль(suffix) + настройки.imagePositive
          отрицательный         = профиль.negative + настройки.imageNegative
        → [если LoRA] LoraLoader-цепочка между чекпоинтом и сэмплером
        → ComfyUI POST /prompt → опрос /history → filename
        → копия в настройки.exportDir (если задана)
        → SSE image {url: /api/image?...}
```

## Профили генерации

Профиль выбирается по имени чекпоинта (`KNOWN_CKPTS` в `server.js`): `sd15`, `sdxl`,
`realism`, `pony`. В профиле — разрешение, шаги, CFG, сэмплер, hires-проход, префикс/суффикс
и негатив. Подробно — в [04-MODELS.md](04-MODELS.md).

## Почему именно так (железо)

Машина: GTX 1050, 4 ГБ VRAM, 23 ГБ RAM, Pascal (sm_61).

- `torch 2.7.1+cu126` — последняя ветка, где Pascal ещё работает.
- `--lowvram --use-split-cross-attention` — SDXL не влезает в 4 ГБ.
- `--output-directory ~/ai/output` — все картинки в одном месте.
- watchdog (`scripts/watch_comfyui.sh`) перезапускает ComfyUI, если тот занял > 12 ГБ RAM
  и простаивает.
- Ollama работает на CPU: VRAM нужна картинкам.

## Хранилище

- `webui/data/chats.json` — массив чатов: `{id, title, model, settings, loras, messages[]}`.
  Сообщение: `{role, type: 'text'|'image', content, images?, files?, sources?, translated?, ts}`.
- `webui/data/settings.json` — глобальные настройки: `exportDir`, `textSystemPrompt`,
  `imagePositive`, `imageNegative`. Файл может отсутствовать — тогда действуют значения
  по умолчанию (пустые строки).
- Запись атомарная: временный файл + `rename`, поэтому обрыв не портит историю.
