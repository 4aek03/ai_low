# 06. Если что-то не работает

Первым делом:

```bash
~/Проекты/ai_low/scripts/selftest.sh
tail -n 50 ~/Проекты/ai_low/logs/comfyui.log
tail -n 50 ~/Проекты/ai_low/logs/ollama.log
tail -n 50 ~/Проекты/ai_low/logs/webui.log
```

## Быстрая таблица

| Симптом | Причина | Что делать |
|---|---|---|
| «Программа … не найдена в $PATH» при клике на иконку | GNOME закэшировал старый ярлык (после переезда проекта) | уже лечат переходники `~/ai/apps/scripts/app_chat.sh`; если иконка всё ещё старая — перелогиниться. Пересоздать: `~/Проекты/ai_low/scripts/install_desktop.sh` |
| Окно открылось, но пусто | серверы ещё поднимаются | подождать 20–60 с, F5 |
| «серверы офлайн» / красные точки | сервис упал | `scripts/start_all.sh`, затем логи |
| ComfyUI не поднимается | упал по памяти / ошибка кода | `logs/comfyui.log`; закрыть лишнее; `scripts/stop_all.sh && scripts/start_all.sh` |
| Генерация падает по памяти | 4 ГБ VRAM | уменьшить разрешение в `IMAGE_CFG` (например, 768×1024) или убрать hires |
| Всё тормозит после генерации | ComfyUI держит SDXL в RAM | подождать watchdog (~30 с простоя) или перезапустить ComfyUI |
| Модель не видит фото | выбрана текстовая модель без зрения | в шапке выбрать модель со зрением |
| «Ошибка: Ollama ответил 404» | модели нет в Ollama | `scripts/setup_ollama_models.sh` |
| Ответы очень медленные | CPU | лёгкую LLM вместо крупной со зрением; не держать ComfyUI с SDXL в памяти |
| Пропала история чатов | удалён `chats.json` | файл пересоздастся; бэкап — копия файла |
| Картинки не появляются в папке выгрузки | папка недоступна/нет прав | проверить путь в Настройках, права `mkdir -p` |
| «Выход в интернет» ничего не находит | поисковики блокируют без ключа | дать прямую ссылку в сообщении или `BRAVE_API_KEY`/`SERPER_API_KEY` |
| `Expected query, key, and value to have the same dtype` | потерян патч IP-Adapter | повторить патч (ниже) |
| `ERROR comfyui-workflow-templates is not installed` | не установлены превью шаблонов | не влияет на генерацию; см. README «Окружение Python» |
| `CUDA недоступна` в selftest | torch переустановлен на cu128+ | поставить `torch==2.7.1+cu126` (ниже) |

## Патч IP-Adapter под Pascal

`ComfyUI/custom_nodes/ComfyUI_IPAdapter_plus/CrossAttentionPatch.py`, после блока с
`ip_k = torch.cat(...)` / `ip_v = torch.cat(...)`:

```python
ip_k = ip_k.to(dtype)
ip_v = ip_v.to(dtype)
```

Без него референс-режим падает с ошибкой dtype. После обновления плагина патч нужно
применить заново.

## Восстановление torch

```bash
cd ~/ai/apps/ComfyUI
~/.local/bin/uv pip install --python .venv/bin/python \
  --index-url https://download.pytorch.org/whl/cu126 \
  torch==2.7.1 torchvision==0.22.1 torchaudio==2.7.1
```

## Перезапуск сервисов

```bash
~/Проекты/ai_low/scripts/stop_all.sh
~/Проекты/ai_low/scripts/start_all.sh
```

По одному:

```bash
pkill -f 'main\.py --lowvram' && ~/Проекты/ai_low/scripts/start_comfyui.sh &
pkill -f 'ollama serve' && ~/Проекты/ai_low/scripts/start_ollama.sh &
pkill -f 'webui/server\.js' && ~/Проекты/ai_low/scripts/start_webui.sh &
```

## Починить ссылки на модели

```bash
~/Проекты/ai_low/scripts/ensure_model_links.py      # восстановить по model-links.tsv
~/Проекты/ai_low/scripts/ensure_model_links.py --write-manifest   # пересобрать список
```

## После переноса папки ai

```bash
~/Проекты/ai_low/scripts/relocate.sh
```

Пересоздаёт симлинки моделей и ярлыки (они содержат абсолютные пути).

## Полный сброс чатов/настроек

```bash
rm ~/Проекты/ai_low/webui/data/chats.json       # история
rm ~/Проекты/ai_low/webui/data/settings.json    # настройки
pkill -f 'webui/server\.js' && ~/Проекты/ai_low/scripts/start_webui.sh &
```

## Если совсем ничего не помогает

1. `scripts/stop_all.sh`
2. `scripts/selftest.sh` — посмотреть, что именно красное
3. Проверить, что не менялись `scripts/env.sh`, `ComfyUI/extra_model_paths.yaml`,
   `webui/server.js` (git-истории нет, но есть эта документация)
4. `docs/08-AI-HANDOFF.md` — отдать ИИ вместе с логами
