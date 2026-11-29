# 08. Бриф для ИИ-агента (handoff)

Этот файл нужен, если проект «слетел» или его продолжает другой ИИ. Прочитай его целиком,
прежде чем что-то менять.

## Что это

**ai_low** — локальный офлайн-стек: ComfyUI (картинки) + Ollama (текст/зрение) + свой
чат-сервер и фронтенд. Один пользователь, один компьютер, интернет не нужен.
Железо: GTX 1050 4 ГБ (Pascal), 23 ГБ RAM, CachyOS/Arch, Wayland.

## Сначала посмотри

1. `docs/01-ARCHITECTURE.md` — из чего состоит и как связано.
2. `docs/06-TROUBLESHOOTING.md` — что уже ломалось и как чинилось.
3. `docs/07-CHANGELOG.md` — что сделано и что осталось.
4. `~/ai/models/README.md` — какие модели есть и как они разложены.

## Правила, которые нельзя нарушать

1. **Не обновляй torch обычным `pip install torch`.** Нужен ровно `2.7.1+cu126` —
   иначе Pascal теряет CUDA.
2. **Не убирай `--lowvram --use-split-cross-attention`** из `scripts/start_comfyui.sh`:
   SDXL не влезет в 4 ГБ.
3. **Не копируй модели в `ComfyUI/models`.** Они подключаются через
   `ComfyUI/extra_model_paths.yaml` из `~/ai/models/.apps`.
4. **Не ломай `~/.local/share/ai/*-profile`** — это профили окон, там сессии.
5. **Не меняй порты** (8390/8188/11434) без правки `scripts/env.sh`, ярлыков и документации.
6. **Патч IP-Adapter** (`ip_k/ip_v.to(dtype)`) должен остаться — проверь после обновлений.
7. **Пиши изменения в `docs/07-CHANGELOG.md`.** Это часть задачи, а не вежливость.

## Как проверить, что всё живо

```bash
~/Проекты/ai_low/scripts/selftest.sh          # должен закончиться «всё на месте»
curl -s localhost:8390/api/state | head -c 200
```

Ручные проверки (по одной, каждая может занять минуты):

```bash
# текст
curl -N -X POST localhost:8390/api/chats/<id>/messages -H 'Content-Type: application/json' -d '{"content":"привет"}'
# картинка (SD 1.5, ~1–4 мин)
curl -N -X POST localhost:8390/api/chats/<id>/messages -H 'Content-Type: application/json' -d '{"content":"кот в шляпе"}'
```

## Где что править

| Проект | `~/Проекты/ai_low` |
|---|---|

| Задача | Файл |
|---|---|
| тексты ответов, роутинг сообщений | `webui/server.js` (`handleMessage`) |
| промпты профилей, разрешение, шаги | `webui/server.js` (`IMAGE_CFG`) |
| подписи моделей и LoRA | `webui/server.js` (`models.local.json`, `LORA_INFO`, `LLM_LABELS`) |
| интернет (поиск) | `webui/server.js` (`buildWebContext`, `wikiSearch`, `ddgInstant`) |
| интерфейс | `webui/public/{index.html,app.js,style.css}` |
| запуск, пути, порты | `scripts/env.sh` + `scripts/start_*.sh` |
| ярлыки и иконки | `scripts/install_desktop.sh`, `assets/*.svg` |
| настройки приложения | `webui/data/settings.json` |

## Состояние на момент передачи

- Работает: текст (стрим), зрение, SD 1.5/SDXL, img2img, IP-Adapter, LoRA, интернет
  (Википедия/DDG/ссылки), темы (матовое стекло и тёмная), настройки, экспорт картинок.
- Документация: `docs/` (этот каталог).
- Не сделано: галерея, настройки генерации в UI, прогресс/отмена картинки,
  «уточнить промпт», Electron-обёртка, кроссплатформенный лаунчер.
- Тестовые картинки от проверок лежат в `~/ai/output` — их можно удалить.

## Как отдавать задачу другому агенту

Приложи:
1. этот файл и `docs/01-ARCHITECTURE.md`;
2. `selftest.sh` (вывод);
3. хвост нужного лога из `logs/`;
4. что именно не работает и в каком окне.

Формулировка, которая работает лучше всего:

> Проект ai_low в `~/Проекты/ai_low` (данные в `~/ai`: модели, ComfyUI, Ollama). Прочитай `docs/08-AI-HANDOFF.md` и
> `docs/01-ARCHITECTURE.md`. Проблема: <что не так>. Не ломай: torch 2.7.1+cu126,
> запуск ComfyUI с `--lowvram`, модели в `~/ai/models/.apps`. После правок — selftest
> и запись в `docs/07-CHANGELOG.md`.

## Чего агент НЕ должен делать без спроса

- удалять `~/ai/models` (146 ГБ, долго качается);
- переустанавливать систему/драйверы;
- менять `~/.local/share/ai/*` (профили окон);
- включать автозапуск сервисов;
- «оптимизировать» чужие скрипты ComfyUI без необходимости.
