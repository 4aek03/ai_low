# 02. API чат-сервера

База: `http://127.0.0.1:8390`. Все ответы — JSON, кроме SSE-потоков и прокси картинок.

## Состояние и модели

### `GET /api/state`

```json
{
  "ollama": true,
  "comfy": true,
  "models": {
    "llm":   [{ "id": "llm:<имя в ollama>", "name": "<имя в ollama>", "label": "Текстовая LLM", "hint": "быстрая, текст и код · 2,5 ГБ", "vision": false, "kind": "text" }],
    "image": [{ "id": "img:<файл чекпоинта>", "name": "<файл>.safetensors", "label": "SD 1.5 (аниме)", "hint": "быстро на 4 ГБ", "profile": "sd15", "kind": "image" }]
  },
  "loras": [{ "name": "TP3.7.safetensors", "label": "TP3.7 (SD 1.5)", "base": "sd15" }]
}
```

`id` модели — это `llm:<имя в Ollama>` или `img:<файл чекпоинта>`; именно он хранится в чате.

## Чаты

| Метод | Путь | Тело / параметры | Что делает |
|---|---|---|---|
| GET | `/api/chats` | — | список без сообщений |
| POST | `/api/chats` | `{model}` | создать чат (201, объект чата) |
| GET | `/api/chats/:id` | — | чат с сообщениями |
| PATCH | `/api/chats/:id` | `{title?, model?, settings?, loras?, clearMessages?}` | изменить |
| DELETE | `/api/chats/:id` | — | удалить |

`settings` у чата: `{translate: bool, internet: bool}`. `translate` по умолчанию `true`
для картинок, `internet` по умолчанию `false`.

`loras`: `[{name, weight}]`, максимум 6, вес ограничивается 0…2.

## Сообщения (SSE)

### `POST /api/chats/:id/messages`

Тело:

```json
{
  "content": "девушка в саду сакуры",
  "images": ["data:image/png;base64,..."],
  "imageMode": "reference",          // "base" (img2img) | "reference" (IP-Adapter)
  "attachments": [{ "name": "notes.md", "content": "текст файла" }]
}
```

Ответ — `text/event-stream`, события:

| Событие | Когда | Поля |
|---|---|---|
| `status` | этапы работы | `text` |
| `sources` | включён интернет и что-то нашлось | `sources: [{title,url}]` |
| `delta` | кусочек текста | `text` |
| `image` | картинка готова | `url`, `filename`, `translated` |
| `done` | текст завершён | — |
| `aborted` | пользователь нажал стоп | — |
| `error` | ошибка | `message` |

Пример:

```bash
curl -N -X POST http://127.0.0.1:8390/api/chats/<id>/messages \
  -H 'Content-Type: application/json' \
  -d '{"content":"кот в шляпе"}'
```

### `POST /api/chats/:id/regenerate`

То же, что `/messages`, но без тела: удаляет последний ответ ассистента и повторяет
последний вопрос пользователя.

## Картинки

### `GET /api/image?filename=...&subfolder=...`

Проксирует файл из ComfyUI (`/view`). Нужен, чтобы фронтенд не ходил на порт 8188
и чтобы картинки грузились с того же origin.

### `GET /api/websearch?q=...`

Диагностика интернета: что именно находит поиск.

```json
{ "block": "[1] Ханами\nURL: ...\nтекст...", "sources": [{ "title": "Ханами", "url": "..." }], "engine": "wiki" }
```

`engine`: `url` (ссылка из запроса), `поиск` (Brave/Serper API по ключу), `wiki`, `ddg`, `none`.

## Библиотека моделей и LoRA

| Метод | Путь | Тело | Что делает |
|---|---|---|---|
| GET | `/api/library` | — | списки моделей и LoRA с подписями и описаниями |
| GET | `/api/library/scan?dir=...` | — | медиа-файлы в папке (по умолчанию `~/Загрузки`) |
| POST | `/api/library/import` | `{type: 'model'|'lora', sourcePath, name?, description?, base?}` | переносит файл в `~/ai/models/<Имя>/`, создаёт ссылку, сохраняет подпись |
| DELETE | `/api/library/:type/:file?deleteFile=1` | — | убирает ссылку; с `deleteFile=1` удаляет и файл |

Описания хранятся в `~/ai/models/.apps/catalog.json` и подставляются в меню моделей
и в список LoRA.

## Настройки приложения

### `GET /api/settings`

```json
{
  "ollamaUrl": "",          // пусто = http://127.0.0.1:11434 (или env OLLAMA_URL)
  "comfyUrl": "",           // пусто = http://127.0.0.1:8188 (или env COMFY_URL)
  "exportDir": "",
  "textSystemPrompt": "",
  "imagePositive": "",
  "imageNegative": ""
}
```

### `PATCH /api/settings`

Любое подмножество полей, ответ — сохранённый объект.

```bash
curl -X PATCH http://127.0.0.1:8390/api/settings -H 'Content-Type: application/json' \
  -d '{"imageNegative":"bad anatomy, bad hands","exportDir":"~/Изображения/ai_low"}'
```

## Прочее

| Метод | Путь | Что делает |
|---|---|---|
| POST | `/api/launch/comfyui` | поднимает сервисы и открывает окно ComfyUI (кнопка в сайдбаре) |
| GET | `/` | интерфейс (статика из `public/`) |

## Коды ошибок

`400` — пустое сообщение / нет модели, `404` — нет чата/картинки, `500` — внутренняя
ошибка (текст в `error`). Ошибки посреди SSE приходят событием `error`, а не кодом.
