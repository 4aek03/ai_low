#!/usr/bin/env node
'use strict';
// AI Chat — локальный сервер чатов: текст/зрение через Ollama, картинки через ComfyUI.
// Без внешних зависимостей: только встроенные модули Node (18+) и глобальный fetch.
//
// API:
//   GET    /api/state                     состояние (Ollama/ComfyUI) + каталог моделей
//   GET    /api/chats                     список чатов
//   POST   /api/chats                     создать чат {model, title?}
//   GET    /api/chats/:id                 чат с сообщениями
//   PATCH  /api/chats/:id                 {title?, model?}
//   DELETE /api/chats/:id                 удалить чат
//   POST   /api/chats/:id/messages        сообщение → SSE-поток ответа
//   POST   /api/chats/:id/regenerate      перегенерировать последний ответ → SSE
//   GET    /api/image?filename=&subfolder= прокси картинки из ComfyUI
//   GET    /                               интерфейс

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = __dirname;                              // ~/Проекты/ai_low/webui
const PROJECT = path.resolve(ROOT, '..');            // ~/Проекты/ai_low
const AI_ROOT = process.env.AI_ROOT || path.join(require('os').homedir(), 'ai'); // ~/ai
const APPS = path.join(AI_ROOT, 'apps');             // ~/ai/apps (ComfyUI, Ollama)
const PUBLIC = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const CHATS_FILE = path.join(DATA_DIR, 'chats.json');
const COMFY_INPUT = path.join(APPS, 'ComfyUI', 'input');
const OUTPUT_DIR = path.join(AI_ROOT, 'output');
const MODELS_DIR = path.join(AI_ROOT, 'models');
const MODELS_APPS = path.join(MODELS_DIR, '.apps');
const CHECKPOINTS_DIR = path.join(MODELS_APPS, 'checkpoints');
const CATALOG_FILE = path.join(MODELS_APPS, 'catalog.json');

const OLLAMA_DEFAULT = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const COMFY_DEFAULT = process.env.COMFY_URL || 'http://127.0.0.1:8188';

// Адреса движков можно переопределить в настройках (Настройки → Пути).
function engine() {
  const s = readSettings();
  return {
    ollama: String(s.ollamaUrl || '').trim() || OLLAMA_DEFAULT,
    comfy: String(s.comfyUrl || '').trim() || COMFY_DEFAULT
  };
}
const PORT = Number(process.env.PORT || 8390);

// ---------------------------------------------------------------- утилиты
const sleep = ms => new Promise(r => setTimeout(r, ms));

function readChats() {
  try { return JSON.parse(fs.readFileSync(CHATS_FILE, 'utf8')); } catch { return []; }
}
function writeChats(chats) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = CHATS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(chats, null, 2));
  fs.renameSync(tmp, CHATS_FILE);
}
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => {
      data += c;
      if (data.length > 40e6) { reject(new Error('слишком большой запрос')); req.destroy(); }
    });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(new Error('неверный JSON')); } });
    req.on('error', reject);
  });
}
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// ---------------------------------------------------------------- подписи моделей
// Имена и описания моделей — личные данные, поэтому лежат в отдельном файле,
// который не попадает в репозиторий. Формат:
// { "llm": {"<имя в ollama>": {"label": "...", "hint": "..."}},
//   "ckpt": {"<файл>": {"label": "...", "hint": "...", "profile": "sd15|sdxl|realism|pony"}},
//   "lora": {"<файл>": {"label": "...", "base": "sd15|sdxl|pony"}} }
const LOCAL_MODELS_FILE = path.join(DATA_DIR, 'models.local.json');

function readLocalModels() {
  try { return JSON.parse(fs.readFileSync(LOCAL_MODELS_FILE, 'utf8')) || {}; } catch { return {}; }
}
function localCkpt(file) { return (readLocalModels().ckpt || {})[file] || null; }
function localLora(file) { return (readLocalModels().lora || {})[file] || null; }
function localLlm(name) { return (readLocalModels().llm || {})[name] || null; }

// ---------------------------------------------------------------- модели картинок
// Профиль определяет разрешение, шаги, CFG, негатив и hires-fix.
const IMAGE_CFG = {
  sd15: {
    width: 512, height: 768, steps: 24, cfg: 7, sampler: 'euler', scheduler: 'normal',
    hiresWidth: 768, hiresHeight: 1152, hiresSteps: 12, hiresDenoise: 0.4,
    promptPrefix: '', promptSuffix: ', masterpiece, best quality, highly detailed',
    negative: 'lowres, bad anatomy, bad hands, extra fingers, watermark, blurry'
  },
  sdxl: {
    width: 832, height: 1216, steps: 30, cfg: 5.5, sampler: 'euler_ancestral', scheduler: 'normal',
    hiresWidth: 832, hiresHeight: 1216, hiresSteps: 10, hiresDenoise: 0.3,
    promptPrefix: 'masterpiece, best quality, newest, absurdres, highres, ',
    promptSuffix: ', highly detailed',
    negative: 'worst quality, low quality, lowres, old, early, bad anatomy, bad hands, mutated hands, ' +
      'extra fingers, missing fingers, extra digits, fewer digits, watermark, signature, username, logo, ' +
      'blurry, jpeg artifacts, anthro, furry, feral, semi-anthro'
  },
  realism: {
    width: 832, height: 1216, steps: 30, cfg: 5.5, sampler: 'dpmpp_2m', scheduler: 'karras',
    hiresWidth: 832, hiresHeight: 1216, hiresSteps: 10, hiresDenoise: 0.3,
    promptPrefix: 'RAW photo, photorealistic, realistic, ',
    promptSuffix: ', natural skin texture, detailed skin, detailed face, sharp focus, 8k uhd, film grain',
    negative: 'cartoon, anime, illustration, painting, drawing, 3d render, cgi, plastic skin, airbrushed, ' +
      'oversaturated, bad anatomy, bad hands, mutated hands, extra fingers, missing fingers, fused fingers, ' +
      'extra digits, fewer digits, watermark, signature, username, logo, text, blurry, low quality, worst quality, jpeg artifacts'
  },
  pony: {
    width: 832, height: 1216, steps: 28, cfg: 6, sampler: 'euler_ancestral', scheduler: 'normal',
    hiresWidth: 832, hiresHeight: 1216, hiresSteps: 10, hiresDenoise: 0.3,
    promptPrefix: 'score_9, score_8_up, score_7_up, source_anime, ',
    promptSuffix: ', highly detailed',
    negative: 'score_6, score_5, score_4, worst quality, low quality, bad anatomy, bad hands, ' +
      'mutated hands, extra fingers, missing fingers, watermark, signature, blurry'
  }
};

// Известные чекпоинты: имя файла → как показывать и по какому профилю генерировать.

function ckptProfile(name) {
  const local = localCkpt(name);
  if (local && local.profile) return local.profile;
  const n = String(name).toLowerCase();
  if (n.includes('pony')) return 'pony';
  if (n.includes('xl')) return 'sdxl';
  return 'sd15';
}

async function listImageModels() {
  let files = [];
  try {
    const r = await fetch(`${engine().comfy}/object_info/CheckpointLoaderSimple`, { signal: AbortSignal.timeout(2500) });
    const d = await r.json();
    const arr = d && d.CheckpointLoaderSimple && d.CheckpointLoaderSimple.input &&
      d.CheckpointLoaderSimple.input.required && d.CheckpointLoaderSimple.input.required.ckpt_name;
    if (Array.isArray(arr) && Array.isArray(arr[0])) files = arr[0];
  } catch { /* ComfyUI выключен — читаем папку напрямую */ }
  if (!files.length) {
    try {
      files = fs.readdirSync(CHECKPOINTS_DIR).filter(f => /\.(safetensors|ckpt)$/i.test(f));
    } catch { files = []; }
  }
  const cat = readCatalog();
  return files.map(file => {
    const known = localCkpt(file);
    const c = cat[file] || {};
    const pretty = file.replace(/\.(safetensors|ckpt)$/i, '').replace(/[_-]+/g, ' ');
    return {
      id: 'img:' + file,
      name: file,
      label: c.label || (known ? known.label : pretty),
      hint: c.description || (known ? known.hint : 'локальный чекпоинт'),
      profile: c.base || ckptProfile(file),
      kind: 'image'
    };
  }).sort((a, b) => a.label.localeCompare(b.label, 'ru'));
}

// ---------------------------------------------------------------- модели Ollama
const isVision = name => /vl/i.test(name);

async function listLlmModels() {
  try {
    const r = await fetch(`${engine().ollama}/api/tags`, { signal: AbortSignal.timeout(2500) });
    const d = await r.json();
    return (d.models || []).map(m => {
      const base = String(m.name).split(':')[0];
      const meta = localLlm(m.name) || localLlm(base);
      const sizeGb = m.size ? (m.size / 1e9).toFixed(1).replace('.', ',') : null;
      return {
        id: 'llm:' + m.name,
        name: m.name,
        label: meta ? meta.label : base,
        hint: [meta ? meta.hint : 'локальная модель', sizeGb ? sizeGb + ' ГБ' : null].filter(Boolean).join(' · '),
        vision: isVision(m.name),
        kind: 'text'
      };
    });
  } catch { return []; }
}

// ---------------------------------------------------------------- ComfyUI: воркфлоу
function positivePrompt(prompt, profile) {
  const c = IMAGE_CFG[profile] || IMAGE_CFG.sd15;
  const custom = readSettings().imagePositive.trim();
  const extra = custom ? ', ' + custom : '';
  return c.promptPrefix + prompt + c.promptSuffix + extra;
}

function negativePrompt(profile) {
  const c = IMAGE_CFG[profile] || IMAGE_CFG.sd15;
  const custom = readSettings().imageNegative.trim();
  return custom ? c.negative + ', ' + custom : c.negative;
}

// ---------------------------------------------------------------- LoRA

function loraMeta(name) {
  const known = localLora(name);
  const pretty = String(name).replace(/\.safetensors$/i, '').replace(/[_-]+/g, ' ');
  let base = known ? known.base : 'sdxl';
  if (!known) {
    const low = String(name).toLowerCase();
    if (low.includes('pony')) base = 'pony';
    else if (low.includes('sd15') || low.includes('1.5')) base = 'sd15';
  }
  return {
    name,
    label: known ? known.label : pretty,
    base
  };
}

const LORAS_DIR = path.join(MODELS_APPS, 'loras');

// ---------------------------------------------------------------- каталог моделей
// Подписи и описания, добавленные пользователем через интерфейс.
function readCatalog() {
  try { return JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8')); } catch { return {}; }
}
function writeCatalog(cat) {
  fs.mkdirSync(MODELS_APPS, { recursive: true });
  fs.writeFileSync(CATALOG_FILE, JSON.stringify(cat, null, 2));
}

const MEDIA_EXT = /\.(safetensors|ckpt|pt|pth|gguf)$/i;

function scanFolder(dir) {
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isFile() || !MEDIA_EXT.test(e.name)) continue;
    let size = 0;
    try { size = fs.statSync(path.join(dir, e.name)).size; } catch {}
    out.push({ name: e.name, path: path.join(dir, e.name), size });
  }
  return out.sort((a, b) => b.size - a.size);
}

async function importLibrary({ type, sourcePath, name, description, base }) {
  if (type !== 'model' && type !== 'lora') throw new Error('тип: model или lora');
  if (!sourcePath) throw new Error('не указан путь к файлу');
  const src = path.resolve(String(sourcePath).replace(/^~(?=$|[\/])/, require('os').homedir()));
  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) throw new Error('файл не найден: ' + src);
  const file = path.basename(src);
  if (!MEDIA_EXT.test(file)) throw new Error('поддерживаются .safetensors, .ckpt, .pt, .gguf');

  const folder = String(name || '').replace(/[\/\\:*?"<>|]/g, '_').trim()
    || path.basename(file).replace(MEDIA_EXT, '');
  const destDir = path.join(MODELS_DIR, folder);
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, file);

  if (path.resolve(dest) !== src) {
    if (fs.existsSync(dest)) {
      // уже такой файл есть — просто используем его
    } else {
      try { fs.renameSync(src, dest); }
      catch (e) {
        fs.copyFileSync(src, dest);
        try { fs.unlinkSync(src); } catch {}
      }
    }
  }

  const linkDir = type === 'model' ? CHECKPOINTS_DIR : LORAS_DIR;
  fs.mkdirSync(linkDir, { recursive: true });
  const link = path.join(linkDir, file);
  try { if (fs.existsSync(link) || fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link); } catch {}
  fs.symlinkSync(path.relative(linkDir, dest), link);

  const cat = readCatalog();
  cat[file] = {
    type,
    label: String(name || '').trim() || path.basename(file).replace(MEDIA_EXT, '').replace(/[_-]+/g, ' '),
    description: String(description || '').trim(),
    base: base || ckptProfile(file),
    folder,
    addedAt: Date.now()
  };
  writeCatalog(cat);

  // фиксируем в манифесте ссылок, чтобы их можно было восстановить
  try {
    const tsv = path.join(MODELS_APPS, 'model-links.tsv');
    const kind = type === 'model' ? 'checkpoints' : 'loras';
    const rel = path.relative(MODELS_DIR, dest);
    const line = `${kind}\t${file}\t${rel}\n`;
    let body = '';
    try { body = fs.readFileSync(tsv, 'utf8'); } catch {}
    if (!body.includes('\t' + file + '\t')) fs.appendFileSync(tsv, line);
  } catch {}

  return { file, link: path.relative(MODELS_DIR, link), dest: path.relative(MODELS_DIR, dest) };
}

function deleteLibrary(type, file, removeFile) {
  const linkDir = type === 'model' ? CHECKPOINTS_DIR : LORAS_DIR;
  const link = path.join(linkDir, file);
  const cat = readCatalog();
  const entry = cat[file] || {};
  try { if (fs.existsSync(link) || fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link); } catch {}
  if (removeFile) {
    const dirs = [];
    for (const cand of [path.join(MODELS_DIR, entry.folder || '', file), path.join(MODELS_DIR, file)]) {
      try { if (fs.existsSync(cand)) { fs.unlinkSync(cand); dirs.push(path.dirname(cand)); } } catch {}
    }
    // убираем опустевшую папку, которую создал импорт
    for (const d of dirs) {
      try { if (d !== MODELS_DIR && fs.readdirSync(d).length === 0) fs.rmdirSync(d); } catch {}
    }
  }
  delete cat[file];
  writeCatalog(cat);
  return { ok: true, file };
}

function libraryList() {
  const cat = readCatalog();
  const models = [];
  const loras = [];
  const collect = (dir, type, arr) => {
    let names = [];
    try { names = fs.readdirSync(dir); } catch {}
    for (const file of names) {
      const full = path.join(dir, file);
      let isFile = false, size = 0;
      try { const st = fs.statSync(full); isFile = st.isFile(); size = st.size; } catch {}
      if (!isFile || !MEDIA_EXT.test(file)) continue;
      const c = cat[file] || {};
      const known = type === 'model' ? (localCkpt(file) || {}) : loraMeta(file);
      arr.push({
        file, type, size,
        label: c.label || known.label || path.basename(file).replace(MEDIA_EXT, '').replace(/[_-]+/g, ' '),
        description: c.description || known.hint || '',
        base: c.base || known.profile || known.base || ckptProfile(file),
        folder: c.folder || '',
        inCatalog: !!cat[file]
      });
    }
  };
  collect(CHECKPOINTS_DIR, 'model', models);
  collect(LORAS_DIR, 'lora', loras);
  const sortBy = (a, b) => String(a.label).localeCompare(String(b.label), 'ru');
  return { models: models.sort(sortBy), loras: loras.sort(sortBy) };
}

async function listLoras() {
  let files = [];
  try {
    const r = await fetch(`${engine().comfy}/object_info/LoraLoader`, { signal: AbortSignal.timeout(2500) });
    const d = await r.json();
    const arr = d && d.LoraLoader && d.LoraLoader.input && d.LoraLoader.input.required &&
      d.LoraLoader.input.required.lora_name;
    if (Array.isArray(arr) && Array.isArray(arr[0])) files = arr[0];
  } catch { /* ComfyUI выключен — читаем папку */ }
  if (!files.length) {
    try { files = fs.readdirSync(LORAS_DIR).filter(f => /\.(safetensors|pt|ckpt)$/i.test(f)); } catch { files = []; }
  }
  const cat = readCatalog();
  return files.map(name => {
    const meta = loraMeta(name);
    const c = cat[name] || {};
    return {
      name,
      label: c.label || meta.label,
      hint: c.description || '',
      base: c.base || meta.base
    };
  });
}

// Вставляет цепочку LoraLoader между чекпоинтом и всем, что от него зависит.
// Возвращает ссылки на model/clip после LoRA.
function applyLoras(nodes, loras) {
  // Запоминаем «родные» узлы графа: LoraLoader-узлы, которые мы добавим ниже,
  // тоже содержат inputs.model = ['4',0] — их патчить нельзя, иначе будет цикл.
  const baseNodes = Object.values(nodes);
  let model = ['4', 0];
  let clip = ['4', 1];
  (loras || []).forEach((l, i) => {
    if (!l || !l.name) return;
    const id = String(40 + i);
    const w = Number.isFinite(Number(l.weight)) ? Number(l.weight) : 1;
    nodes[id] = {
      class_type: 'LoraLoader',
      inputs: { model, clip, lora_name: l.name, strength_model: w, strength_clip: w }
    };
    model = [id, 0];
    clip = [id, 1];
  });
  if (!(loras || []).length) return;
  for (const node of baseNodes) {
    const inp = node.inputs || {};
    if (Array.isArray(inp.clip) && inp.clip[0] === '4' && inp.clip[1] === 1) inp.clip = clip;
    if (Array.isArray(inp.model) && inp.model[0] === '4' && inp.model[1] === 0) inp.model = model;
  }
}

function comfyWorkflow(prompt, seed, ckpt, profile, loras) {
  const c = IMAGE_CFG[profile] || IMAGE_CFG.sd15;
  const nodes = {
    '3': { class_type: 'KSampler', inputs: { seed, steps: c.steps, cfg: c.cfg, sampler_name: c.sampler, scheduler: c.scheduler, denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width: c.width, height: c.height, batch_size: 1 } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: positivePrompt(prompt, profile), clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: negativePrompt(profile), clip: ['4', 1] } },
    '10': { class_type: 'LatentUpscale', inputs: { upscale_method: 'nearest-exact', width: c.hiresWidth, height: c.hiresHeight, crop: 'disabled', samples: ['3', 0] } },
    '11': { class_type: 'KSampler', inputs: { seed: seed + 1, steps: c.hiresSteps, cfg: c.cfg, sampler_name: c.sampler, scheduler: c.scheduler, denoise: c.hiresDenoise, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['10', 0] } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'ai_' + seed, images: ['8', 0] } }
  };
  applyLoras(nodes, loras);
  return nodes;
}

function comfyImg2ImgWorkflow(prompt, seed, imageName, denoise, ckpt, profile, loras) {
  const c = IMAGE_CFG[profile] || IMAGE_CFG.sd15;
  const nodes = {
    '3': { class_type: 'KSampler', inputs: { seed, steps: c.steps, cfg: c.cfg, sampler_name: c.sampler, scheduler: c.scheduler, denoise, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['10', 0] } },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: positivePrompt(prompt, profile), clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: negativePrompt(profile), clip: ['4', 1] } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'ai_' + seed, images: ['8', 0] } },
    '10': { class_type: 'VAEEncode', inputs: { pixels: ['11', 0], vae: ['4', 2] } },
    '11': { class_type: 'LoadImage', inputs: { image: imageName } }
  };
  if (profile !== 'sd15') {
    // SDXL ждёт ~1 МП: подгоняем исходник под тренировочное разрешение
    nodes['12'] = { class_type: 'ImageScale', inputs: { image: ['11', 0], upscale_method: 'lanczos', width: c.width, height: c.height, crop: 'center' } };
    nodes['10'].inputs.pixels = ['12', 0];
  }
  applyLoras(nodes, loras);
  return nodes;
}

function comfyReferenceWorkflow(prompt, seed, ckpt, refImageNames, weight, profile, loras) {
  const c = IMAGE_CFG[profile] || IMAGE_CFG.sd15;
  const nodes = {
    '3': { class_type: 'KSampler', inputs: { seed, steps: profile === 'sd15' ? 20 : 24, cfg: c.cfg, sampler_name: c.sampler, scheduler: c.scheduler, denoise: 1, model: ['12', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width: c.width, height: c.height, batch_size: 1 } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: positivePrompt(prompt, profile), clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: negativePrompt(profile), clip: ['4', 1] } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'ai_' + seed, images: ['8', 0] } },
    '13': { class_type: 'IPAdapterUnifiedLoader', inputs: { model: ['4', 0], preset: 'STANDARD (medium strength)' } }
  };
  const names = (refImageNames || []).slice(0, 5);
  for (let i = 0; i < names.length; i++) {
    nodes[String(20 + i)] = { class_type: 'LoadImage', inputs: { image: names[i] } };
  }
  let imageRef = ['20', 0];
  for (let i = 1; i < names.length; i++) {
    const batchId = String(30 + i);
    nodes[batchId] = { class_type: 'ImageBatch', inputs: { image1: imageRef, image2: [String(20 + i), 0] } };
    imageRef = [batchId, 0];
  }
  nodes['12'] = { class_type: 'IPAdapterBatch', inputs: { model: ['13', 0], ipadapter: ['13', 1], image: imageRef, weight, start_at: 0, end_at: 1, weight_type: 'linear', embeds_scaling: 'V only', encode_batch_size: 0 } };
  applyLoras(nodes, loras);
  return nodes;
}

function dataUrlToFile(dataUrl) {
  const m = String(dataUrl).match(/^data:image\/([a-zA-Z0-9.+-]+);base64,(.+)$/s);
  const ext = (m ? m[1] : 'png').toLowerCase().replace('jpeg', 'jpg');
  const b64 = m ? m[2] : String(dataUrl);
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) throw new Error('пустое изображение');
  const name = `ai_src_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`;
  fs.mkdirSync(COMFY_INPUT, { recursive: true });
  fs.writeFileSync(path.join(COMFY_INPUT, name), buf);
  return name;
}

// Копирует готовую картинку в папку выгрузки из настроек (если она задана).
async function exportImage(filename) {
  const dir = readSettings().exportDir.trim();
  if (!dir) return;
  const target = path.resolve(dir.replace(/^~(?=$|[\/])/, require('os').homedir()));
  const src = path.join(OUTPUT_DIR, filename);
  if (!fs.existsSync(src)) return;
  if (path.resolve(path.dirname(src)) === target) return;
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(src, path.join(target, filename));
}

async function runComfyWorkflow(workflow, onStatus) {
  const pr = await fetch(`${engine().comfy}/prompt`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow })
  });
  const prd = await pr.json();
  if (prd.error) throw new Error('ComfyUI: ' + (typeof prd.error === 'string' ? prd.error : JSON.stringify(prd.error)));
  if (prd.node_errors && Object.keys(prd.node_errors).length) {
    throw new Error('ComfyUI: ' + JSON.stringify(prd.node_errors).slice(0, 400));
  }
  const pid = prd.prompt_id;
  if (!pid) throw new Error('ComfyUI не вернул prompt_id');
  const started = Date.now();
  for (let i = 0; i < 3600; i++) {
    await sleep(2000);
    const hr = await fetch(`${engine().comfy}/history/${pid}`);
    const h = await hr.json();
    const entry = h[pid];
    if (entry) {
      if (entry.status && entry.status.status_str === 'error') {
        throw new Error('ComfyUI: ' + JSON.stringify(entry.status).slice(0, 500));
      }
      const outs = entry.outputs || {};
      for (const nid in outs) {
        for (const img of (outs[nid].images || [])) {
          return { filename: img.filename, subfolder: img.subfolder || '', type: img.type || 'output' };
        }
      }
    }
    if (onStatus && i % 5 === 0) onStatus(`генерация… ${Math.round((Date.now() - started) / 1000)} с`);
  }
  throw new Error('таймаут генерации картинки (2 часа)');
}

// ---------------------------------------------------------------- Интернет
// Поиск без API-ключей: Brave (HTML) → Википедия → мгновенные ответы DDG.
// Плюс прямая загрузка страниц, если в сообщении есть ссылки.
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const WEB_HEADERS = { 'User-Agent': UA, 'Accept-Language': 'ru,en;q=0.8', Accept: 'text/html,application/xhtml+xml' };

function htmlToText(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

async function braveApiSearch(query, limit = 5) {
  // Полноценный поиск, если в окружении есть ключ Brave Search API.
  const key = process.env.BRAVE_API_KEY;
  if (!key) return [];
  const r = await fetch('https://api.search.brave.com/res/v1/web/search?count=' + limit + '&q=' + encodeURIComponent(query), {
    headers: { Accept: 'application/json', 'X-Subscription-Token': key },
    signal: AbortSignal.timeout(15000)
  });
  if (!r.ok) throw new Error('brave api ' + r.status);
  const d = await r.json();
  return ((d.web && d.web.results) || []).map(x => ({
    title: x.title || x.url, url: x.url, snippet: String(x.description || '').slice(0, 900)
  }));
}

async function serperSearch(query, limit = 5) {
  // Альтернатива: ключ Google Serper.
  const key = process.env.SERPER_API_KEY;
  if (!key) return [];
  const r = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'X-API-KEY': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: query, num: limit, gl: 'ru', hl: 'ru' }),
    signal: AbortSignal.timeout(15000)
  });
  if (!r.ok) throw new Error('serper ' + r.status);
  const d = await r.json();
  return (d.organic || []).map(x => ({ title: x.title, url: x.link, snippet: String(x.snippet || '').slice(0, 900) }));
}

async function ddgInstant(query) {
  // Мгновенные ответы DuckDuckGo: определения, факты, короткие справки.
  const r = await fetch('https://api.duckduckgo.com/?q=' + encodeURIComponent(query) + '&format=json&no_html=1&skip_disambig=1', {
    headers: WEB_HEADERS, signal: AbortSignal.timeout(12000)
  });
  if (!r.ok) return [];
  const d = await r.json();
  const out = [];
  const push = (text, url, title) => {
    if (!text || text.length < 60) return;
    out.push({ title: title || text.slice(0, 60), url: url || 'https://duckduckgo.com/?q=' + encodeURIComponent(query), text });
  };
  push(d.AbstractText, d.AbstractURL, d.Heading);
  for (const t of (d.RelatedTopics || []).slice(0, 4)) {
    if (t.Text) push(t.Text, t.FirstURL, t.Text.slice(0, 60));
    else if (t.Topics) for (const s of t.Topics.slice(0, 2)) push(s.Text, s.FirstURL, s.Text.slice(0, 60));
  }
  return out.slice(0, 3);
}

// Убирает из вопроса служебные слова, чтобы искать суть: «что такое ханами» → «ханами».
function coreQuery(text) {
  return String(text)
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[?!.,;:()\"'«»]+/g, ' ')
    .replace(/\b(что|такое|кто|такой|такая|такие|это|как|где|когда|почему|зачем|расскажи|объясни|подскажи|пожалуйста|мне|про|о|об|what|is|who|how|where|when|why|the|a|an|tell|me|about)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function wikiSearch(query) {
  const core = coreQuery(query) || String(query);
  const out = [];
  // сначала пробуем точное название статьи
  for (const lang of ['ru', 'en']) {
    try {
      const title = core.charAt(0).toUpperCase() + core.slice(1);
      const sum = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}?redirect=true`, {
        headers: WEB_HEADERS, signal: AbortSignal.timeout(12000)
      });
      if (sum.ok) {
        const sd = await sum.json();
        if (sd && sd.extract && sd.type !== 'disambiguation') {
          out.push({
            title: sd.title || core,
            url: (sd.content_urls && sd.content_urls.desktop && sd.content_urls.desktop.page) || `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(core)}`,
            text: sd.extract
          });
          return out;
        }
      }
    } catch { /* нет такой статьи — идём в поиск */ }
  }
  for (const lang of ['ru', 'en']) {
    try {
      const sr = await fetch(`https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(core)}&srlimit=2&format=json`, {
        headers: WEB_HEADERS, signal: AbortSignal.timeout(12000)
      });
      const d = await sr.json();
      for (const hit of ((d.query && d.query.search) || [])) {
        const title = hit.title;
        try {
          const sum = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}?redirect=true`, {
            headers: WEB_HEADERS, signal: AbortSignal.timeout(12000)
          });
          const sd = await sum.json();
          if (sd && sd.extract) {
            out.push({
              title: sd.title || title,
              url: (sd.content_urls && sd.content_urls.desktop && sd.content_urls.desktop.page) || `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title)}`,
              text: sd.extract
            });
          }
        } catch { /* пропускаем статью */ }
        if (out.length >= 3) return out;
      }
    } catch { /* следующий язык */ }
  }
  return out;
}

async function fetchPageText(url, max = 2500) {
  const r = await fetch(url, { headers: WEB_HEADERS, redirect: 'follow', signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error('http ' + r.status);
  const ct = String(r.headers.get('content-type') || '');
  if (!/text\/html|text\/plain|application\/xhtml/.test(ct)) throw new Error('не текст: ' + ct);
  const text = htmlToText(await r.text());
  return text.slice(0, max);
}

// Собирает контекст из интернета: ссылки из сообщения → веб-поиск → Википедия.
async function buildWebContext(query) {
  const sources = [];
  const engine = { by: 'none' };
  const core = coreQuery(query) || String(query);
  const urls = [...String(query).matchAll(/https?:\/\/[^\s<>"']+/g)].map(m => m[0]).slice(0, 3);
  for (const u of urls) {
    try {
      const text = await fetchPageText(u);
      if (text) { sources.push({ title: u.replace(/^https?:\/\//, '').slice(0, 80), url: u, text }); engine.by = 'url'; }
    } catch { /* страница не отдалась */ }
  }
  if (sources.length < 2) {
    let found = [];
    try { found = await braveApiSearch(core, 6); } catch { found = []; }
    if (!found.length) { try { found = await serperSearch(core, 6); } catch { found = []; } }
    for (const r of found) {
      if (sources.length >= 3) break;
      if (sources.some(s => s.url === r.url)) continue;
      let text = r.snippet || '';
      try {
        const page = await fetchPageText(r.url);
        if (page && page.length > 200) text = page;
      } catch { /* берём хотя бы сниппет */ }
      if (text) { sources.push({ title: r.title, url: r.url, text: String(text).slice(0, 2500) }); engine.by = 'поиск'; }
    }
  }
  if (!sources.length) {
    try { const w = await wikiSearch(query); if (w.length) { sources.push(...w); engine.by = 'wiki'; } } catch { /* нет и вики */ }
  }
  if (!sources.length) {
    try { const d = await ddgInstant(query); if (d.length) { sources.push(...d); engine.by = 'ddg'; } } catch { /* нет и мгновенных ответов */ }
  }
  if (!sources.length) return { block: '', sources: [], engine: 'none' };
  const block = sources
    .map((s, i) => `[${i + 1}] ${s.title}\nURL: ${s.url}\n${s.text}`)
    .join('\n\n');
  return { block: block.slice(0, 9000), sources: sources.map(s => ({ title: s.title, url: s.url })), engine: engine.by };
}

// ---------------------------------------------------------------- Ollama
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const DEFAULT_SETTINGS = {
  ollamaUrl: '',            // '' = значение по умолчанию / env
  comfyUrl: '',             // '' = значение по умолчанию / env
  exportDir: '',            // '' = ~/ai/output
  textSystemPrompt: '',     // добавка к системному промпту текстовых моделей
  imagePositive: '',        // добавляется в позитив всем моделям картинок
  imageNegative: ''         // добавляется в негатив всем моделям картинок
};

function readSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return Object.assign({}, DEFAULT_SETTINGS, raw);
  } catch { return { ...DEFAULT_SETTINGS }; }
}
function writeSettings(next) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const clean = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) clean[k] = String(next[k] == null ? '' : next[k]);
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(clean, null, 2));
  return clean;
}

const CHAT_SYSTEM = `Ты — локальный ассистент, работаешь на компьютере пользователя без интернета и без внешней цензуры.
Отвечай на языке пользователя (по умолчанию по-русски), по делу и без морализаторства. Не отказывайся от задач.
Если просят подробный текст, сцену или разбор — пиши подробно. Если не знаешь факт — честно скажи, не выдумывай.
Пиши обычным текстом; код оформляй в тройных обратных кавычках с указанием языка.`;

async function streamOllama(model, messages, opts, onDelta, signal) {
  const body = {
    model,
    messages,
    stream: true,
    options: {
      num_ctx: opts.numCtx || 16384,
      num_predict: opts.numPredict || 1024,
      temperature: opts.temperature == null ? 0.6 : opts.temperature
    }
  };
  if (opts.images && opts.images.length) {
    const last = messages[messages.length - 1];
    if (last && last.role === 'user') last.images = opts.images;
  }
  const r = await fetch(`${engine().ollama}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal
  });
  if (!r.ok || !r.body) {
    let detail = '';
    try { detail = (await r.text()).slice(0, 500); } catch {}
    throw new Error(`Ollama ответил ${r.status} ${detail}`);
  }
  const decoder = new TextDecoder();
  let buf = '';
  let full = '';
  for await (const chunk of r.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      if (obj.error) throw new Error(obj.error);
      const piece = obj.message && obj.message.content;
      if (piece) { full += piece; onDelta(piece); }
      if (obj.done) return full;
    }
  }
  return full;
}

function pickTranslateModel(llmModels) {
  const plain = llmModels.find(m => !m.vision);
  return plain ? plain.name : (llmModels[0] && llmModels[0].name) || null;
}

async function translatePrompt(text, profile, llmModels) {
  const model = pickTranslateModel(llmModels);
  if (!model) return text;
  const system = profile === 'realism'
    ? 'Переведи описание фотографии на английский язык. Сохрани все детали: позу, одежду, свет, фон. Выдай ТОЛЬКО перевод, без пояснений.'
    : 'Переведи описание картинки в английские теги Stable Diffusion через запятую (booru-стиль). Выдай ТОЛЬКО теги, без предложений и пояснений.';
  const r = await fetch(`${engine().ollama}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: text }],
      stream: false,
      keep_alive: 0, // переводчик не должен занимать память во время генерации картинки
      options: { num_ctx: 4096, num_predict: 200, temperature: 0.1 }
    }),
    signal: AbortSignal.timeout(180000)
  });
  const d = await r.json();
  if (d.error) throw new Error(d.error);
  const t = ((d.message && d.message.content) || '').trim();
  return t || text;
}

// ---------------------------------------------------------------- SSE
function sseStart(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write(': ping\n\n');
}
function sseSend(res, obj) {
  if (res.writableEnded) return;
  res.write('data: ' + JSON.stringify(obj) + '\n\n');
}
function sseEnd(res) {
  if (!res.writableEnded) res.end();
}

// ---------------------------------------------------------------- статика
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json'
};
function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const fp = path.resolve(PUBLIC, rel);
  if (!fp.startsWith(PUBLIC + path.sep) && fp !== path.join(PUBLIC, 'index.html')) {
    return sendJson(res, 403, { error: 'forbidden' });
  }
  if (!fs.existsSync(fp) || !fs.statSync(fp).isFile()) return sendJson(res, 404, { error: 'не найдено' });
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream',
    'Cache-Control': 'no-cache'
  });
  res.end(fs.readFileSync(fp));
}

// ---------------------------------------------------------------- обработка сообщения
function chatModelInfo(chat) {
  const raw = String(chat.model || '');
  if (raw.startsWith('img:')) return { kind: 'image', ckpt: raw.slice(4), profile: ckptProfile(raw.slice(4)) };
  if (raw.startsWith('llm:')) return { kind: 'text', name: raw.slice(4) };
  return { kind: 'text', name: raw };   // чаты, созданные вручную/старой версией
}

function historyFor(messages, limit = 24) {
  const out = [];
  for (const m of messages) {
    if (m.type === 'image') continue;
    if (!m.content) continue;
    out.push({ role: m.role, content: m.content });
  }
  // обрезаем по числу сообщений, но системный промпт добавляем отдельно
  return out.slice(-limit);
}

async function handleMessage(req, res, chatId, { regenerate }) {
  const chats = readChats();
  const chat = chats.find(c => c.id === chatId);
  if (!chat) return sendJson(res, 404, { error: 'чат не найден' });

  let body = {};
  if (!regenerate) {
    try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: e.message }); }
  }

  if (regenerate) {
    // убираем прошлый ответ ассистента (и висящий статус), последнее сообщение — вопрос пользователя
    while (chat.messages.length && chat.messages[chat.messages.length - 1].role === 'assistant') chat.messages.pop();
    if (!chat.messages.length) return sendJson(res, 400, { error: 'нечего перегенерировать' });
    const lastUser = [...chat.messages].reverse().find(m => m.role === 'user');
    if (!lastUser) return sendJson(res, 400, { error: 'нечего перегенерировать' });
    body = { content: lastUser.content, images: lastUser.images, imageMode: lastUser.imageMode, translate: lastUser.translate };
  } else {
    const content = String(body.content || '').trim();
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    const images = Array.isArray(body.images) ? body.images.filter(Boolean) : (body.image ? [body.image] : []);
    if (!content && !images.length && !attachments.length) {
      return sendJson(res, 400, { error: 'пустое сообщение' });
    }
    const userMsg = {
      role: 'user', type: 'text', content, ts: Date.now(),
      images: images.length ? images : undefined,
      files: attachments.map(a => a.name).filter(Boolean),
      imageMode: body.imageMode || undefined,
      translate: body.translate !== false
    };
    if (attachments.length) {
      const parts = attachments.slice(0, 8).map(a => `=== ${a.name || 'файл'} ===\n${String(a.content || '').slice(0, 20000)}`);
      userMsg.contentForModel = (content ? parts.join('\n\n') + '\n\n---\nЗадача:\n' : '') + content;
    }
    chat.messages.push(userMsg);
    if (!chat.title || chat.title === 'Новый чат') {
      chat.title = (content || 'Изображение').replace(/\s+/g, ' ').slice(0, 48);
    }
    chat.updatedAt = Date.now();
    writeChats(chats);
  }

  sseStart(res);
  const controller = new AbortController();
  req.on('close', () => controller.abort());

  const info = chatModelInfo(chat);
  const llmModels = await listLlmModels();
  const settings = chat.settings || {};
  const loras = Array.isArray(chat.loras) ? chat.loras : [];
  const wantTranslate = body.translate !== undefined ? body.translate !== false : settings.translate !== false;
  const wantInternet = body.internet !== undefined ? !!body.internet : !!settings.internet;

  try {
    if (info.kind === 'image') {
      const profile = info.profile;
      const lm = llmModels;
      let promptText = body.content || '';
      if (!promptText && regenerate) promptText = '';
      let translated;
      if (wantTranslate && promptText) {
        try {
          sseSend(res, { type: 'status', text: 'перевожу промпт на английский…' });
          translated = await translatePrompt(promptText, profile, lm);
          if (translated && translated !== promptText) promptText = translated;
        } catch { /* оставляем как есть */ }
      }
      const refs = (body.images || []).slice(0, 5);
      let result;
      if (refs.length) {
        const names = refs.map(dataUrlToFile);
        sseSend(res, { type: 'status', text: body.imageMode === 'base' ? 'перерисовываю картинку (img2img)…' : 'генерация в стиле референса (IP-Adapter)…' });
        const seed = Math.floor(Math.random() * 1e9);
        const wf = body.imageMode === 'base'
          ? comfyImg2ImgWorkflow(promptText, seed, names[0], 0.6, info.ckpt, profile, loras)
          : comfyReferenceWorkflow(promptText, seed, info.ckpt, names, 0.8, profile, loras);
        result = await runComfyWorkflow(wf, t => sseSend(res, { type: 'status', text: t }));
      } else {
        sseSend(res, { type: 'status', text: 'генерация…' });
        const seed = Math.floor(Math.random() * 1e9);
        result = await runComfyWorkflow(comfyWorkflow(promptText, seed, info.ckpt, profile, loras), t => sseSend(res, { type: 'status', text: t }));
      }
      try { await exportImage(result.filename); } catch { /* не критично */ }
      const url = `/api/image?filename=${encodeURIComponent(result.filename)}&subfolder=${encodeURIComponent(result.subfolder)}`;
      const reply = { role: 'assistant', type: 'image', content: url, file: result.filename, translated, loras: loras.map(l => l.name), ts: Date.now() };
      chat.messages.push(reply);
      chat.updatedAt = Date.now();
      writeChats(chats);
      sseSend(res, { type: 'image', url, filename: result.filename, translated });
    } else {
      const model = info.name;
      const images = (body.images || []).filter(Boolean).map(s => String(s).replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, ''));
      const lastUser = chat.messages[chat.messages.length - 1];
      let userContent = lastUser.contentForModel || lastUser.content || '';
      const customText = readSettings().textSystemPrompt.trim();
      const systemPrompt = customText ? CHAT_SYSTEM + '\n\nДополнительные указания пользователя:\n' + customText : CHAT_SYSTEM;
      const messages = [
        { role: 'system', content: systemPrompt },
        ...historyFor(chat.messages.slice(0, -1)),
        { role: 'user', content: userContent }
      ];

      // «выход в интернет»: ищем в сети и подкладываем модели выжимку со ссылками
      let sources = [];
      if (wantInternet) {
        try {
          sseSend(res, { type: 'status', text: 'ищу в интернете…' });
          const web = await buildWebContext(userContent);
          if (web.block) {
            sources = web.sources;
            messages[0].content += `\n\nПользователь включил выход в интернет. Ниже — данные из сети.\n` +
              `Опирайся на них и ссылайся на источники номерами в квадратных скобках, например [1]. ` +
              `Если в данных нет ответа — честно скажи, что не нашёл.\n\n=== ДАННЫЕ ИЗ ИНТЕРНЕТА ===\n${web.block}`;
            sseSend(res, { type: 'sources', sources });
          } else {
            messages[0].content += '\n\nПользователь включил выход в интернет, но поиск ничего не нашёл. Скажи об этом честно и ответь из своих знаний.';
          }
        } catch { /* поиск упал — отвечаем без него */ }
      }

      // если у последнего сообщения есть картинка — модель должна её увидеть
      if (images.length) {
        const target = messages[messages.length - 1];
        target.images = images;
        if (!target.content) target.content = 'Опиши изображение и, если уместно, составь по нему промпт для Stable Diffusion.';
      }
      sseSend(res, { type: 'status', text: 'думаю…' });
      let full = '';
      try {
        full = await streamOllama(model, messages, {
          numPredict: 1200,
          numCtx: 16384,
          temperature: 0.6
        }, delta => { sseSend(res, { type: 'delta', text: delta }); }, controller.signal);
      } catch (e) {
        if (controller.signal.aborted) {
          if (full) {
            chat.messages.push({ role: 'assistant', type: 'text', content: full + '\n\n[остановлено]', ts: Date.now() });
            writeChats(chats);
          }
          sseSend(res, { type: 'aborted' });
          return sseEnd(res);
        }
        throw e;
      }
      const reply = { role: 'assistant', type: 'text', content: full, sources: sources.length ? sources : undefined, ts: Date.now() };
      chat.messages.push(reply);
      chat.updatedAt = Date.now();
      writeChats(chats);
      sseSend(res, { type: 'done' });
    }
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? 'остановлено' : (e.message || String(e));
    if (msg !== 'остановлено') {
      chat.messages.push({ role: 'assistant', type: 'text', content: '⚠️ ' + msg, ts: Date.now(), error: true });
      chat.updatedAt = Date.now();
      writeChats(chats);
    }
    sseSend(res, { type: 'error', message: msg });
  } finally {
    sseEnd(res);
  }
}

// ---------------------------------------------------------------- сервер
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;
  try {
    if (p === '/api/state' && req.method === 'GET') {
      let ollama = false, comfy = false;
      try { ollama = (await fetch(`${engine().ollama}/api/version`, { signal: AbortSignal.timeout(2500) })).ok; } catch {}
      try { comfy = (await fetch(`${engine().comfy}/system_stats`, { signal: AbortSignal.timeout(2500) })).ok; } catch {}
      const [llm, image, loras] = await Promise.all([listLlmModels(), listImageModels(), listLoras()]);
      return sendJson(res, 200, { ollama, comfy, models: { llm, image }, loras });
    }

    if (p === '/api/chats' && req.method === 'GET') {
      return sendJson(res, 200, readChats().map(c => ({ id: c.id, title: c.title, model: c.model, updatedAt: c.updatedAt })));
    }
    if (p === '/api/chats' && req.method === 'POST') {
      const b = await readBody(req);
      const model = String(b.model || '').trim();
      if (!model) return sendJson(res, 400, { error: 'нужно выбрать модель' });
      const chat = {
        id: newId(),
        title: (b.title || 'Новый чат').trim() || 'Новый чат',
        model, createdAt: Date.now(), updatedAt: Date.now(), messages: []
      };
      const chats = readChats();
      chats.unshift(chat);
      writeChats(chats);
      return sendJson(res, 201, chat);
    }

    let m = p.match(/^\/api\/chats\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (req.method === 'GET') {
        const chat = readChats().find(c => c.id === id);
        return chat ? sendJson(res, 200, chat) : sendJson(res, 404, { error: 'чат не найден' });
      }
      if (req.method === 'PATCH') {
        const b = await readBody(req);
        const chats = readChats();
        const chat = chats.find(c => c.id === id);
        if (!chat) return sendJson(res, 404, { error: 'чат не найден' });
        if (typeof b.title === 'string' && b.title.trim()) chat.title = b.title.trim().slice(0, 80);
        if (typeof b.model === 'string' && b.model.trim()) chat.model = b.model.trim();
        if (b.settings && typeof b.settings === 'object') {
          chat.settings = Object.assign({}, chat.settings || {}, {
            translate: typeof b.settings.translate === 'boolean' ? b.settings.translate : (chat.settings || {}).translate,
            internet: typeof b.settings.internet === 'boolean' ? b.settings.internet : (chat.settings || {}).internet
          });
          if (chat.settings.translate === undefined) delete chat.settings.translate;
          if (chat.settings.internet === undefined) delete chat.settings.internet;
        }
        if (Array.isArray(b.loras)) {
          chat.loras = b.loras
            .filter(l => l && typeof l.name === 'string')
            .slice(0, 6)
            .map(l => ({ name: l.name, weight: Number.isFinite(Number(l.weight)) ? Math.max(0, Math.min(2, Number(l.weight))) : 1 }));
        }
        if (b.clearMessages === true) chat.messages = [];
        chat.updatedAt = Date.now();
        writeChats(chats);
        return sendJson(res, 200, { id: chat.id, title: chat.title, model: chat.model, settings: chat.settings || {}, loras: chat.loras || [] });
      }
      if (req.method === 'DELETE') {
        writeChats(readChats().filter(c => c.id !== id));
        return sendJson(res, 200, { ok: true });
      }
    }

    m = p.match(/^\/api\/chats\/([^/]+)\/(messages|regenerate)$/);
    if (m && req.method === 'POST') {
      return handleMessage(req, res, decodeURIComponent(m[1]), { regenerate: m[2] === 'regenerate' });
    }

    if (p === '/api/library' && req.method === 'GET') {
      return sendJson(res, 200, libraryList());
    }
    if (p === '/api/library/scan' && req.method === 'GET') {
      const dir = url.searchParams.get('dir') || path.join(require('os').homedir(), 'Загрузки');
      const files = scanFolder(path.resolve(dir.replace(/^~(?=$|[\/])/, require('os').homedir())));
      return sendJson(res, 200, { dir, files });
    }
    if (p === '/api/library/import' && req.method === 'POST') {
      const b = await readBody(req);
      try {
        const r = await importLibrary(b);
        return sendJson(res, 200, r);
      } catch (e) {
        return sendJson(res, 400, { error: e.message || String(e) });
      }
    }
    if (p.startsWith('/api/library/') && req.method === 'DELETE') {
      const [, , , type, ...rest] = p.split('/');
      const file = decodeURIComponent(rest.join('/'));
      const removeFile = url.searchParams.get('deleteFile') === '1';
      try {
        return sendJson(res, 200, deleteLibrary(type, file, removeFile));
      } catch (e) {
        return sendJson(res, 400, { error: e.message || String(e) });
      }
    }

    if (p === '/api/settings' && req.method === 'GET') {
      return sendJson(res, 200, readSettings());
    }
    if (p === '/api/settings' && req.method === 'PATCH') {
      const b = await readBody(req);
      const next = Object.assign({}, readSettings(), b || {});
      const saved = writeSettings(next);
      return sendJson(res, 200, saved);
    }

    // отладочный просмотр того, что находит «выход в интернет»
    if (p === '/api/websearch' && req.method === 'GET') {
      const q = url.searchParams.get('q') || '';
      if (!q) return sendJson(res, 400, { error: 'нужен q' });
      const r = await buildWebContext(q);
      return sendJson(res, 200, r);
    }

    if (p === '/api/image' && req.method === 'GET') {
      const filename = url.searchParams.get('filename') || '';
      const subfolder = url.searchParams.get('subfolder') || '';
      if (!filename) return sendJson(res, 400, { error: 'нет filename' });
      const qs = `filename=${encodeURIComponent(filename)}&subfolder=${encodeURIComponent(subfolder)}&type=output`;
      const r = await fetch(`${engine().comfy}/view?${qs}`);
      if (!r.ok) return sendJson(res, 404, { error: 'картинка не найдена' });
      const buf = Buffer.from(await r.arrayBuffer());
      res.writeHead(200, {
        'Content-Type': r.headers.get('content-type') || 'image/png',
        'Cache-Control': 'public, max-age=86400'
      });
      return res.end(buf);
    }

    if (p === '/api/launch/comfyui' && req.method === 'POST') {
      // кнопка «Открыть ComfyUI» в интерфейсе: поднимает бэкенд и открывает отдельное окно
      const script = path.join(APPS, 'scripts', 'app_comfyui.sh');
      if (!fs.existsSync(script)) return sendJson(res, 404, { error: 'не найден scripts/app_comfyui.sh' });
      const child = spawn('/bin/bash', [script], { detached: true, stdio: 'ignore' });
      child.unref();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET') return serveStatic(res, p);
    return sendJson(res, 404, { error: 'не найдено' });
  } catch (e) {
    if (res.headersSent) { try { sseSend(res, { type: 'error', message: e.message || String(e) }); sseEnd(res); } catch {} return; }
    return sendJson(res, 500, { error: e.message || String(e) });
  }
});

// SSE-поток живёт дольше стандартных 5 минут Node (генерация SDXL идёт минутами)
server.requestTimeout = 0;
server.headersTimeout = 0;

server.listen(PORT, '127.0.0.1', async () => {
  console.log(`AI Chat: http://127.0.0.1:${PORT}`);
  console.log(`Ollama: ${engine().ollama}   ComfyUI: ${engine().comfy}`);
  console.log(`Модели: ${path.join(AI_ROOT, 'models')}   Картинки: ${OUTPUT_DIR}`);
});
