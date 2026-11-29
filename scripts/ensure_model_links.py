#!/usr/bin/env python3
"""Восстанавливает симлинки моделей для приложений (ComfyUI) из manifest-файла.

Модели лежат в ~/ai/models/<Модель>/<файл>. Приложениям (ComfyUI) удобно видеть
их в ~/ai/models/.apps/<тип>/<имя>. Здесь поддерживаются ОТНОСИТЕЛЬНЫЕ симлинки:
они не ломаются при переносе папки ai на другой диск.

  ./ensure_model_links.py                       # восстановить по model-links.tsv
  ./ensure_model_links.py --write-manifest      # пересобрать tsv из текущих ссылок

Формат tsv: <тип> <имя-ссылки> <относительный путь цели от models/>.
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent          # ~/Проекты/ai_low/scripts
AI_ROOT = Path(os.environ.get("AI_ROOT") or (Path.home() / "ai")).expanduser()
MODELS = (AI_ROOT / "models").resolve()         # ~/ai/models
APPS = MODELS / ".apps"
MANIFEST = APPS / "model-links.tsv"

KINDS = ("checkpoints", "loras", "vae", "clip_vision", "ipadapter", "diffusion_models", "text_encoders")


def read_manifest() -> list[tuple[str, str, str]]:
    rows: list[tuple[str, str, str]] = []
    if not MANIFEST.exists():
        return rows
    for line in MANIFEST.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split("\t")
        if len(parts) != 3:
            parts = line.split()
            if len(parts) != 3:
                print(f"  ? строка непонятного формата: {line}", file=sys.stderr)
                continue
        rows.append((parts[0], parts[1], parts[2]))
    return rows


def ensure(rows: list[tuple[str, str, str]]) -> int:
    fixed = missing = 0
    for kind, link_name, target in rows:
        link_dir = APPS / kind
        link_dir.mkdir(parents=True, exist_ok=True)
        link = link_dir / link_name
        src = MODELS / target
        if not src.exists():
            print(f"  ! нет файла модели: {src}")
            missing += 1
            continue
        if link.is_symlink() or link.exists():
            try:
                if link.resolve() == src.resolve():
                    continue           # уже настроено
            except OSError:
                pass
            if link.is_dir() and not link.is_symlink():
                print(f"  ! {link} — папка, пропускаю")
                missing += 1
                continue
            link.unlink()
        rel = os.path.relpath(src, link_dir)
        link.symlink_to(rel)
        print(f"  + {kind}/{link_name} → {rel}")
        fixed += 1
    print(f"\nГотово: создано {fixed}, не найдено {missing}, всего в списке {len(rows)}.")
    return 0 if missing == 0 else 1


def write_manifest() -> int:
    rows: list[tuple[str, str, str]] = []
    for kind in KINDS:
        d = APPS / kind
        if not d.is_dir():
            continue
        for entry in sorted(d.iterdir()):
            if entry.name.startswith("."):
                continue
            try:
                target = os.path.relpath(entry.resolve(), MODELS)
            except OSError:
                continue
            if target.startswith(".."):
                continue                # цель вне models/ — не описываем
            rows.append((kind, entry.name, target))
    MANIFEST.write_text(
        "# Служебные симлинки моделей. Относительные пути от models/.\n"
        "# Пересоздать: apps/scripts/ensure_model_links.py --write-manifest\n"
        "# Восстановить после копирования без симлинков: apps/scripts/ensure_model_links.py\n"
        + "".join(f"{k}\t{n}\t{t}\n" for k, n, t in rows),
        encoding="utf-8",
    )
    print(f"Записано {len(rows)} строк в {MANIFEST}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--write-manifest", action="store_true", help="пересобрать model-links.tsv")
    args = ap.parse_args()
    if args.write_manifest:
        return write_manifest()
    rows = read_manifest()
    if not rows:
        print(f"Нет {MANIFEST} — создаю по текущим папкам .apps/")
        return write_manifest()
    return ensure(rows)


if __name__ == "__main__":
    sys.exit(main())
