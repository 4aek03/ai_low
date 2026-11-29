'use strict';
// AI Чат — фронтенд. Без фреймворков: один файл, fetch + SSE.

const $ = sel => document.querySelector(sel);
const el = (tag, cls) => { const n = document.createElement(tag); if (cls) n.className = cls; return n; };

const state = { ollama: false, comfy: false, models: { llm: [], image: [] }, loras: [] };
let chats = [];
let current = null;                 // полный объект текущего чата
let pendingImages = [];             // [{name, data}] — data URL (уменьшенные)
let pendingFiles = [];              // [{name, content}]
let imageMode = 'reference';
let streaming = false;
let abortCtrl = null;
let stateTimer = null;

const KIND_COLOR = { image: 'var(--purple)', text: 'var(--green)' };

// ---------------------------------------------------------------- API
async function api(path, opts) {
  const r = await fetch(path, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
  return data;
}

function modelInfo(id) {
  return state.models.llm.find(m => m.id === id) || state.models.image.find(m => m.id === id) || null;
}
function modelKind(id) {
  if (String(id).startsWith('img:')) return 'image';
  return 'text';
}

let toastTimer = null;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
}

// ---------------------------------------------------------------- состояние серверов
async function loadState() {
  try {
    const s = await api('/api/state');
    state.ollama = s.ollama;
    state.comfy = s.comfy;
    state.models = s.models || { llm: [], image: [] };
    state.loras = s.loras || [];
  } catch (e) { /* сервер ещё поднимается */ }
  $('#llmDot').className = 'dot ' + (state.ollama ? 'ok' : 'bad');
  $('#comfyDot').className = 'dot ' + (state.comfy ? 'ok' : 'bad');
  $('#llmDot').title = state.ollama ? 'Ollama работает' : 'Ollama не запущена';
  $('#comfyDot').title = state.comfy ? 'ComfyUI работает' : 'ComfyUI не запущен';
  renderModelSelect();
  renderWelcome();
  renderChips();
  if ($('#toolsMenu') && !$('#toolsMenu').classList.contains('hidden')) buildToolsMenu();
}

// ---------------------------------------------------------------- markdown
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function inlineMd(text) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s.,;:!?)]|$)/g, '$1<em>$2</em>');
  out = out.replace(/(^|[\s(])_([^_\n]+)_(?=[\s.,;:!?)]|$)/g, '$1<em>$2</em>');
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  out = out.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  return out;
}

function renderMarkdown(src) {
  const text = String(src || '');
  const parts = text.split(/```/);
  let html = '';
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      // блок кода
      let code = parts[i];
      const nl = code.indexOf('\n');
      if (nl !== -1) code = code.slice(nl + 1);
      html += '<pre><code>' + escapeHtml(code.replace(/\n$/, '')) + '</code></pre>';
    } else {
      const chunk = parts[i];
      if (!chunk.trim()) continue;
      const blocks = chunk.split(/\n{2,}/);
      for (const raw of blocks) {
        const block = raw.replace(/^\n+|\n+$/g, '');
        if (!block) continue;
        const h = block.match(/^(#{1,4})\s+(.*)$/);
        if (h) { const lvl = Math.min(h[1].length + 2, 5); html += `<h${lvl}>${inlineMd(h[2])}</h${lvl}>`; continue; }
        const lines = block.split('\n');
        if (lines.every(l => /^\s*[-*+]\s+/.test(l))) {
          html += '<ul>' + lines.map(l => '<li>' + inlineMd(l.replace(/^\s*[-*+]\s+/, '')) + '</li>').join('') + '</ul>';
          continue;
        }
        if (lines.every(l => /^\s*\d+[.)]\s+/.test(l))) {
          html += '<ol>' + lines.map(l => '<li>' + inlineMd(l.replace(/^\s*\d+[.)]\s+/, '')) + '</li>').join('') + '</ol>';
          continue;
        }
        html += '<p>' + lines.map(inlineMd).join('<br>') + '</p>';
      }
    }
  }
  return html || '<p></p>';
}

// ---------------------------------------------------------------- сайдбар
function renderChatList() {
  const list = $('#chatList');
  list.innerHTML = '';
  if (!chats.length) {
    const e = el('div', 'chat-empty');
    e.textContent = 'Пока пусто. Создай первый чат.';
    list.appendChild(e);
    return;
  }
  for (const c of chats) {
    const item = el('div', 'chat-item' + (current && c.id === current.id ? ' active' : ''));
    const dot = el('span', 'ci-dot');
    dot.style.background = KIND_COLOR[modelKind(c.model)] || 'var(--text-3)';
    const title = el('span', 'ci-title');
    title.textContent = c.title || 'Новый чат';
    title.title = c.title || '';
    const more = el('button', 'ci-more');
    more.textContent = '⋯';
    more.title = 'Действия с чатом';
    more.onclick = e => {
      e.stopPropagation();
      openContextMenu(e.clientX, e.clientY, [
        { icon: '✎', label: 'Переименовать', onClick: () => renameChat(c.id) },
        { icon: '⌫', label: 'Очистить сообщения', onClick: () => clearChat(c.id) },
        { icon: '🗑', label: 'Удалить', danger: true, onClick: () => deleteChat(c.id) }
      ]);
    };
    item.append(dot, title, more);
    item.onclick = () => openChat(c.id);
    list.appendChild(item);
  }
}

function renderModelSelect() {
  const btn = $('#modelBtnText');
  const info = current ? modelInfo(current.model) : null;
  btn.textContent = info ? info.label : (current ? String(current.model).replace(/^(llm|img):/, '') : 'Модель');
  const menu = $('#modelMenu');
  if (!menu.classList.contains('hidden')) renderModelMenu();
}

function renderModelMenu() {
  const menu = $('#modelMenu');
  menu.innerHTML = '';
  const groups = [
    ['Текст и зрение', state.models.llm, 'text'],
    ['Картинки через ComfyUI', state.models.image, 'image']
  ];
  for (const [title, models, kind] of groups) {
    if (!models.length) continue;
    const head = el('div', 'model-group');
    head.textContent = title;
    menu.appendChild(head);
    for (const m of models) {
      const opt = el('button', 'model-option' + (current && current.model === m.id ? ' active' : ''));
      const dot = el('span', 'mo-dot');
      dot.style.background = kind === 'image' ? 'var(--purple)' : (m.vision ? '#60a5fa' : 'var(--green)');
      const body = el('span', 'mo-body');
      const label = el('span', 'mo-label');
      label.textContent = m.label;
      const hint = el('span', 'mo-hint');
      hint.textContent = m.hint || '';
      body.append(label, hint);
      opt.append(dot, body);
      if (current && current.model === m.id) {
        const chk = el('span', 'mo-check');
        chk.textContent = '✓';
        opt.appendChild(chk);
      }
      opt.onclick = async e => {
        e.stopPropagation();
        if (!current || current.model === m.id) { menu.classList.add('hidden'); return; }
        menu.classList.add('hidden');
        await switchModel(m.id);
      };
      menu.appendChild(opt);
    }
  }
  if (!state.models.llm.length && !state.models.image.length) {
    const empty = el('div', 'model-group');
    empty.textContent = 'Модели ещё не загрузились';
    menu.appendChild(empty);
  }
}

async function switchModel(id) {
  const wasKind = modelKind(current.model);
  await api('/api/chats/' + current.id, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: id })
  });
  if (current.messages.length && modelKind(id) !== wasKind) {
    toast(modelKind(id) === 'image'
      ? 'Дальше этот чат рисует картинки. Прошлая переписка останется.'
      : 'Дальше этот чат отвечает текстом.');
  }
  current.model = id;
  if (modelKind(id) !== 'image') current.loras = [];
  pendingImages = [];
  pendingFiles = [];
  renderChatList();
  renderChat();
}

// ---------------------------------------------------------------- действия с чатом
async function renameChat(id) {
  const target = chats.find(c => c.id === id) || current;
  if (!target) return;
  const title = prompt('Название чата:', target.title || '');
  if (title == null) return;
  await api('/api/chats/' + id, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title })
  });
  await loadChats();
  if (current && current.id === id) {
    current.title = title.trim().slice(0, 80) || current.title;
    $('#chatTitle').textContent = current.title;
  }
  renderChatList();
}

async function clearChat(id) {
  if (!confirm('Очистить все сообщения в этом чате?')) return;
  await api('/api/chats/' + id, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clearMessages: true })
  });
  if (current && current.id === id) {
    current.messages = [];
    renderChat();
  }
  toast('История чата очищена');
}

async function deleteChat(id) {
  const target = chats.find(c => c.id === id) || current;
  if (!confirm('Удалить чат «' + ((target && target.title) || 'Новый чат') + '»?')) return;
  await api('/api/chats/' + id, { method: 'DELETE' });
  if (current && current.id === id) current = null;
  await loadChats();
  renderChat();
}

// ---------------------------------------------------------------- контекстное меню
function openContextMenu(x, y, items) {
  const menu = $('#contextMenu');
  menu.innerHTML = '';
  for (const it of items) {
    const btn = el('button', 'menu-item');
    if (it.danger) btn.style.color = 'var(--red)';
    const icon = el('span', 'mi-icon');
    icon.textContent = it.icon || '';
    const label = el('span');
    label.textContent = it.label;
    btn.append(icon, label);
    btn.onclick = async e => {
      e.stopPropagation();
      menu.classList.add('hidden');
      try { await it.onClick(); } catch (err) { toast(err.message || String(err)); }
    };
    menu.appendChild(btn);
  }
  menu.classList.remove('hidden');
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
}
function renderWelcome() {
  const grid = $('#pickGrid');
  grid.innerHTML = '';
  const models = [...state.models.llm, ...state.models.image].slice(0, 6);
  if (!models.length) {
    const m = el('div', 'pick-card');
    m.innerHTML = '<div class="pc-top"><span class="pc-name">Модели не найдены</span></div>' +
      '<div class="pc-hint">Проверь, что Ollama и ComfyUI запущены — статус слева внизу.</div>';
    grid.appendChild(m);
    return;
  }
  for (const m of models) {
    const kind = modelKind(m.id);
    const card = el('button', 'pick-card ' + kind);
    card.innerHTML =
      '<div class="pc-top"><span class="pc-name">' + escapeHtml(m.label) + '</span>' +
      '<span class="pick-tag">' + (kind === 'image' ? 'картинки' : (m.vision ? 'зрение' : 'текст')) + '</span></div>' +
      '<div class="pc-hint">' + escapeHtml(m.hint || '') + '</div>';
    card.onclick = () => createChat(m.id);
    grid.appendChild(card);
  }
}

// ---------------------------------------------------------------- работа с чатами
async function loadChats() {
  chats = await api('/api/chats');
  renderChatList();
}

async function openChat(id) {
  current = await api('/api/chats/' + id);
  pendingImages = [];
  pendingFiles = [];
  renderChat();
  renderChatList();
  $('#sidebar').classList.remove('open');
}

async function createChat(modelId) {
  const chat = await api('/api/chats', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: modelId })
  });
  await loadChats();
  await openChat(chat.id);
  $('#input').focus();
}

function renderChat() {
  const hasChat = !!current;
  $('#welcome').classList.toggle('hidden', hasChat);
  $('#chatView').classList.toggle('hidden', !hasChat);
  $('#composerWrap').classList.toggle('hidden', !hasChat);
  if (!hasChat) {
    $('#chatTitle').textContent = 'Новый чат';
    $('#modelPicker').classList.add('hidden');
    return;
  }
  $('#chatTitle').textContent = current.title || 'Новый чат';
  $('#modelPicker').classList.remove('hidden');
  renderModelSelect();

  const box = $('#messages');
  box.innerHTML = '';
  current.messages.forEach((m, i) => {
    box.appendChild(renderMessage(m, i === current.messages.length - 1));
  });
  updateComposer();
  scrollToBottom(true);
}

function chatSettings() { return (current && current.settings) || {}; }
function translateOn() { return chatSettings().translate !== false; }
function internetOn() { return !!chatSettings().internet; }

async function setSetting(key, value) {
  if (!current) return;
  const settings = Object.assign({}, chatSettings(), { [key]: value });
  await api('/api/chats/' + current.id, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings })
  });
  current.settings = settings;
  renderChips();
  updateComposer();
  if (!$('#toolsMenu').classList.contains('hidden')) buildToolsMenu();
}

function renderChips() {
  const bar = $('#chipsBar');
  bar.innerHTML = '';
  if (!current) return;
  const isImage = modelKind(current.model) === 'image';
  const addChip = (text, on, onClick, title) => {
    const chip = el('button', 'chip' + (on ? ' on' : ''));
    chip.textContent = text;
    chip.title = title || '';
    chip.onclick = onClick;
    bar.appendChild(chip);
    return chip;
  };
  if (isImage) {
    addChip('RU→EN перевод', translateOn(), () => setSetting('translate', !translateOn()), 'Переводить русский промпт в английские теги');
    const loras = current.loras || [];
    if (loras.length) {
      const chip = addChip('LoRA · ' + loras.length, true, () => openLoraModal(), loras.map(l => l.name.replace(/\.safetensors$/, '')).join(', '));
      const x = el('span', 'chip-x');
      x.textContent = '✕';
      x.title = 'Убрать LoRA';
      x.onclick = async e => {
        e.stopPropagation();
        await api('/api/chats/' + current.id, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ loras: [] })
        });
        current.loras = [];
        renderChips();
        toast('LoRA убраны');
      };
      chip.appendChild(x);
    }
  } else {
    addChip('🌐 Интернет', internetOn(), () => setSetting('internet', !internetOn()), 'Искать ответ в интернете и ссылаться на источники');
  }
}

function updateComposer() {
  const isImage = current && modelKind(current.model) === 'image';
  const info = current ? modelInfo(current.model) : null;
  const canVision = !!(info && info.vision);
  $('#input').placeholder = isImage
    ? 'Опиши картинку по-русски… (≡ — фото-основа, LoRA, перевод)'
    : (canVision ? 'Сообщение… (≡ — фото, файл, интернет)' : 'Сообщение… (≡ — файл, интернет)');
  renderChips();
  renderAttachBar();
  renderFilesBar();
}

function scrollToBottom(force) {
  const box = $('#messages');
  if (!box) return;
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  if (force || nearBottom) box.scrollTop = box.scrollHeight;
}

// ---------------------------------------------------------------- рендер сообщений
function renderMessage(m, isLast) {
  const wrap = el('div', 'msg ' + (m.role === 'user' ? 'user' : 'assistant'));

  if (m.type === 'image') {
    wrap.className = 'msg assistant msg-image';
    const box = el('div');
    const img = el('img');
    img.src = m.content;
    img.alt = 'сгенерированное изображение';
    img.title = 'Открыть в полном размере';
    img.onclick = () => window.open(m.content, '_blank');
    box.appendChild(img);
    const meta = el('div', 'img-meta');
    const dl = el('a');
    dl.href = m.content;
    dl.download = m.file || 'image.png';
    dl.textContent = 'Скачать';
    const open = el('a');
    open.href = m.content;
    open.target = '_blank';
    open.rel = 'noopener';
    open.textContent = 'Открыть';
    meta.append(dl, open);
    box.appendChild(meta);
    if (m.translated) {
      const cap = el('div', 'img-caption');
      cap.textContent = 'EN: ' + m.translated;
      box.appendChild(cap);
    }
    wrap.appendChild(box);
    return wrap;
  }

  const bubble = el('div', 'bubble');
  if (m.images && m.images.length) {
    const att = el('div', 'msg-attach');
    for (const src of m.images.slice(0, 4)) {
      const im = el('img');
      im.src = src;
      att.appendChild(im);
    }
    bubble.appendChild(att);
  }
  if (m.files && m.files.length) {
    const fl = el('div', 'msg-files');
    for (const f of m.files) { const c = el('span', 'file-chip'); c.textContent = f; fl.appendChild(c); }
    bubble.appendChild(fl);
  }
  const body = el('div');
  body.innerHTML = renderMarkdown(m.content || '');
  bubble.appendChild(body);
  if (m.sources && m.sources.length) bubble.appendChild(renderSources(m.sources));
  if (m.error) bubble.style.borderColor = '#6b2a33';
  wrap.appendChild(bubble);

  const meta = el('div', 'msg-meta');
  const copy = el('button', 'meta-btn');
  copy.textContent = 'Копировать';
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(m.content || ''); toast('Скопировано'); }
    catch { toast('Не удалось скопировать'); }
  };
  meta.appendChild(copy);
  if (isLast && m.role === 'assistant' && !m.error) {
    const regen = el('button', 'meta-btn');
    regen.textContent = 'Ещё вариант';
    regen.onclick = () => regenerate();
    meta.appendChild(regen);
  }
  wrap.appendChild(meta);
  return wrap;
}

// ---------------------------------------------------------------- поток ответа
function renderSources(sources) {
  const box = el('div', 'sources');
  sources.forEach((s, i) => {
    const a = el('a', 'source-link');
    a.href = s.url;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = '[' + (i + 1) + '] ' + (s.title || s.url);
    a.title = s.url;
    box.appendChild(a);
  });
  return box;
}

function parseSSEChunk(raw) {
  const line = raw.split('\n').find(l => l.startsWith('data: '));
  if (!line) return null;
  try { return JSON.parse(line.slice(6)); } catch { return null; }
}

async function streamRequest(url, payload, handlers) {
  abortCtrl = new AbortController();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
    signal: abortCtrl.signal
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.error || ('HTTP ' + res.status));
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const ev = parseSSEChunk(raw);
      if (ev && handlers[ev.type]) handlers[ev.type](ev);
    }
  }
}

function makeLiveBubble() {
  const box = $('#messages');
  const wrap = el('div', 'msg assistant');
  const bubble = el('div', 'bubble');
  const status = el('div', 'status-line');
  status.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
  const body = el('div');
  bubble.append(status, body);
  wrap.appendChild(bubble);
  box.appendChild(wrap);
  scrollToBottom(true);
  return { wrap, bubble, status, body };
}

async function sendMessage() {
  if (streaming || !current) return;
  const input = $('#input');
  const text = input.value.trim();
  if (!text && !pendingImages.length && !pendingFiles.length) return;

  const isImageChat = modelKind(current.model) === 'image';
  const info = modelInfo(current.model);
  if (!isImageChat && !info) { toast('Модель недоступна — выбери другую в шапке'); return; }
  if (!isImageChat && pendingImages.length && info && !info.vision) {
    toast('Эта модель не видит картинки. Выбери модель со зрением в шапке.');
    return;
  }
  if (!isImageChat && !state.ollama) { toast('Ollama не запущена — подожди или перезапусти приложение'); return; }
  if (isImageChat && !state.comfy) { toast('ComfyUI не запущен — подожди или открой его иконкой'); return; }

  const payload = {
    content: text,
    images: pendingImages.map(i => i.data),
    imageMode,
    attachments: pendingFiles.map(f => ({ name: f.name, content: f.content }))
  };

  // сообщение пользователя показываем сразу, не дожидаясь сервера
  const userMsg = {
    role: 'user', type: 'text', content: text, ts: Date.now(),
    images: pendingImages.length ? payload.images : undefined,
    files: pendingFiles.map(f => f.name)
  };
  $('#messages').appendChild(renderMessage(userMsg, false));
  scrollToBottom(true);

  input.value = '';
  autoGrowInput();
  pendingImages = [];
  pendingFiles = [];
  renderAttachBar();
  renderFilesBar();

  await runGeneration('/api/chats/' + current.id + '/messages', payload);
}

async function regenerate() {
  if (streaming || !current) return;
  await runGeneration('/api/chats/' + current.id + '/regenerate', {});
}

async function runGeneration(url, payload) {
  setStreaming(true);
  const live = makeLiveBubble();
  let acc = '';
  let lastPaint = 0;
  let finished = false;
  let sources = [];

  const paint = force => {
    const now = Date.now();
    if (!force && now - lastPaint < 120) return;
    lastPaint = now;
    live.body.innerHTML = renderMarkdown(acc);
    if (streaming) live.body.classList.add('cursor-blink');
    scrollToBottom();
  };

  try {
    await streamRequest(url, payload, {
      status(ev) {
        if (!acc) live.status.textContent = ev.text || '';
      },
      sources(ev) {
        sources = ev.sources || [];
      },
      delta(ev) {
        if (!acc) live.status.classList.add('hidden');
        acc += ev.text || '';
        paint();
      },
      image(ev) {
        finished = true;
        live.wrap.remove();
        const msg = { role: 'assistant', type: 'image', content: ev.url, file: ev.filename, translated: ev.translated, ts: Date.now() };
        $('#messages').appendChild(renderMessage(msg, true));
        scrollToBottom(true);
      },
      done() {
        finished = true;
        live.status.classList.add('hidden');
        live.body.innerHTML = renderMarkdown(acc);
        if (sources.length) live.body.appendChild(renderSources(sources));
        live.body.classList.remove('cursor-blink');
        addLiveMeta(live.wrap, acc);
        scrollToBottom();
      },
      aborted() {
        finished = true;
        live.status.classList.add('hidden');
        live.body.innerHTML = renderMarkdown(acc + (acc ? '\n\n_остановлено_' : ''));
        live.body.classList.remove('cursor-blink');
      },
      error(ev) {
        finished = true;
        live.status.classList.add('hidden');
        live.status.textContent = '';
        live.bubble.style.borderColor = '#6b2a33';
        live.body.innerHTML = renderMarkdown((acc ? acc + '\n\n' : '') + '⚠️ ' + (ev.message || 'ошибка'));
      }
    });
  } catch (e) {
    if (e.name === 'AbortError') {
      if (!acc) live.wrap.remove();
      else { live.body.innerHTML = renderMarkdown(acc + '\n\n_остановлено_'); live.body.classList.remove('cursor-blink'); }
    } else {
      live.status.classList.add('hidden');
      live.bubble.style.borderColor = '#6b2a33';
      live.body.innerHTML = renderMarkdown((acc ? acc + '\n\n' : '') + '⚠️ ' + (e.message || e));
    }
  } finally {
    if (!finished && !acc) live.status.classList.add('hidden');
    setStreaming(false);
    await loadChatsQuiet();
    if (current) {
      try {
        current = await api('/api/chats/' + current.id);
        renderChatList();
      } catch {}
    }
  }
}

function addLiveMeta(wrap, text) {
  const meta = el('div', 'msg-meta');
  const copy = el('button', 'meta-btn');
  copy.textContent = 'Копировать';
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(text); toast('Скопировано'); } catch { toast('Не удалось'); }
  };
  meta.appendChild(copy);
  const regen = el('button', 'meta-btn');
  regen.textContent = 'Ещё вариант';
  regen.onclick = () => regenerate();
  meta.appendChild(regen);
  wrap.appendChild(meta);
}

async function loadChatsQuiet() {
  try { chats = await api('/api/chats'); renderChatList(); } catch {}
}

function setStreaming(on) {
  streaming = on;
  $('#sendBtn').classList.toggle('hidden', on);
  $('#stopBtn').classList.toggle('hidden', !on);
  $('#input').disabled = false; // писать можно, отправка блокируется
}

// ---------------------------------------------------------------- вложения
function readImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const max = 768;
        let w = img.width, h = img.height;
        const scale = Math.min(1, max / Math.max(w, h));
        w = Math.max(1, Math.round(w * scale));
        h = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve({ name: file.name, data: canvas.toDataURL('image/jpeg', 0.92) });
      };
      img.onerror = () => reject(new Error('не изображение'));
      img.src = reader.result;
    };
    reader.onerror = () => reject(new Error('ошибка чтения'));
    reader.readAsDataURL(file);
  });
}

function readTextFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || '').slice(0, 20000));
    r.onerror = () => reject(new Error('ошибка чтения'));
    r.readAsText(file);
  });
}

function renderAttachBar() {
  const bar = $('#attachBar');
  bar.innerHTML = '';
  if (!pendingImages.length) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  const isImage = current && modelKind(current.model) === 'image';
  pendingImages.forEach((im, i) => {
    const wrap = el('div', 'attach-thumb-wrap');
    const img = el('img', 'attach-thumb');
    img.src = im.data;
    img.title = im.name;
    const x = el('button', 'att-x');
    x.textContent = '✕';
    x.onclick = () => { pendingImages.splice(i, 1); renderAttachBar(); };
    wrap.append(img, x);
    bar.appendChild(wrap);
  });
  if (isImage) {
    const seg = el('div', 'seg');
    const base = el('button', 'seg-btn' + (imageMode === 'base' ? ' active' : ''));
    base.textContent = 'Основа';
    base.title = 'Перерисовать это фото (img2img)';
    base.onclick = () => { imageMode = 'base'; renderAttachBar(); };
    const ref = el('button', 'seg-btn' + (imageMode === 'reference' ? ' active' : ''));
    ref.textContent = 'Референс';
    ref.title = 'Новая картинка в стиле/с лицом этих фото (IP-Adapter)';
    ref.onclick = () => { imageMode = 'reference'; renderAttachBar(); };
    seg.append(base, ref);
    bar.appendChild(seg);
  }
}

function renderFilesBar() {
  const bar = $('#filesBar');
  bar.innerHTML = '';
  if (!pendingFiles.length) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  pendingFiles.forEach((f, i) => {
    const chip = el('span', 'file-chip');
    chip.textContent = f.name;
    const x = el('button', 'file-chip-x');
    x.textContent = '✕';
    x.onclick = () => { pendingFiles.splice(i, 1); renderFilesBar(); };
    chip.appendChild(x);
    bar.appendChild(chip);
  });
}

async function addFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length || !current) return;
  const isImageChat = modelKind(current.model) === 'image';
  const info = modelInfo(current.model);
  const textFiles = [];
  for (const f of files) {
    if (f.type && f.type.startsWith('image/')) {
      if (!isImageChat && !(info && info.vision)) {
        toast('Эта модель не видит картинки — выбери модель со зрением');
        continue;
      }
      try {
        const im = await readImageFile(f);
        if (isImageChat) {
          if (pendingImages.length >= 5) { toast('Максимум 5 фото-референсов'); continue; }
          pendingImages.push(im);
        } else {
          pendingImages = [im]; // vision-модель принимает одно фото за сообщение
        }
      } catch { toast('Не удалось прочитать «' + f.name + '»'); }
    } else {
      textFiles.push(f);
    }
  }
  for (const f of textFiles) {
    try {
      if (pendingFiles.length >= 8) { toast('Максимум 8 файлов'); break; }
      pendingFiles.push({ name: f.name, content: await readTextFile(f) });
    } catch { toast('Не удалось прочитать «' + f.name + '»'); }
  }
  renderAttachBar();
  renderFilesBar();
}

// ---------------------------------------------------------------- оформление
const THEMES = ['dark', 'matte'];

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') || 'dark';
}

function applyTheme(name) {
  const theme = THEMES.includes(name) ? name : 'dark';
  if (theme === 'dark') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme);
  try { localStorage.setItem('ai-theme', theme); } catch {}
  document.querySelectorAll('.theme-card').forEach(c => {
    c.classList.toggle('active', c.dataset.themeValue === theme);
  });
}

function setSettingsSection(name) {
  document.querySelectorAll('.snav-btn').forEach(b => b.classList.toggle('active', b.dataset.section === name));
  document.querySelectorAll('.settings-pane').forEach(p => p.classList.toggle('active', p.dataset.pane === name));
}

async function openSettings(section) {
  $('#toolsMenu').classList.add('hidden');
  applyTheme(currentTheme());
  try {
    const st = await api('/api/settings');
    $('#setExportDir').value = st.exportDir || '';
    $('#setOllamaUrl').value = st.ollamaUrl || '';
    $('#setComfyUrl').value = st.comfyUrl || '';
    $('#setTextPrompt').value = st.textSystemPrompt || '';
    $('#setImagePositive').value = st.imagePositive || '';
    $('#setImageNegative').value = st.imageNegative || '';
  } catch {}
  setSettingsSection(section || 'add');
  $('#addForm').classList.add('hidden');
  await loadLibrary();
  $('#settingsModal').classList.remove('hidden');
}

// ---------------------------------------------------------------- библиотека моделей
let addType = 'model';

function humanSize(n) {
  if (!n) return '';
  return n > 1e9 ? (n / 1e9).toFixed(1).replace('.', ',') + ' ГБ' : Math.round(n / 1e6) + ' МБ';
}

async function loadLibrary() {
  try {
    const d = await api('/api/library');
    renderLibrary(d);
  } catch (e) { toast('Не удалось загрузить список: ' + e.message); }
}

function renderLibrary(d) {
  const models = $('#modelsList');
  const loras = $('#lorasList');
  models.innerHTML = '';
  loras.innerHTML = '';
  $('#modelsCount').textContent = '· ' + d.models.length;
  $('#lorasCount').textContent = '· ' + d.loras.length;

  const row = (item) => {
    const r = el('div', 'lib-row');
    const main = el('div', 'lib-main');
    const label = el('div', 'lib-label');
    label.textContent = item.label;
    const desc = el('div', 'lib-desc');
    desc.textContent = item.description || item.file;
    desc.title = item.file;
    main.append(label, desc);
    const base = el('span', 'lib-base');
    base.textContent = item.base;
    const del = el('button', 'lib-del');
    del.textContent = '✕';
    del.title = 'Удалить (файл тоже)';
    del.onclick = async () => {
      if (!confirm('Удалить «' + item.label + '» из приложения и файл с диска?')) return;
      try {
        await api('/api/library/' + item.type + '/' + encodeURIComponent(item.file) + '?deleteFile=1', { method: 'DELETE' });
        toast('Удалено: ' + item.label);
        await loadLibrary();
        await loadState();
        if (current) current = await api('/api/chats/' + current.id);
      } catch (e) { toast('Не удалось удалить: ' + e.message); }
    };
    r.append(main, base, del);
    return r;
  };

  d.models.forEach(m => models.appendChild(row(m)));
  d.loras.forEach(l => loras.appendChild(row(l)));
  if (!d.models.length) models.innerHTML = '<div class="field-hint">Пока пусто.</div>';
  if (!d.loras.length) loras.innerHTML = '<div class="field-hint">Пока пусто.</div>';
}

function openAddForm(type) {
  addType = type;
  $('#addFormTitle').textContent = type === 'model' ? 'Добавить модель' : 'Добавить LoRA';
  $('#addPath').value = '';
  $('#addName').value = '';
  $('#addDesc').value = '';
  $('#addScanList').classList.add('hidden');
  $('#addScanList').innerHTML = '';
  $('#addForm').classList.remove('hidden');
  $('#addPath').focus();
}

async function scanDownloads() {
  const dir = $('#addPath').value.trim();
  try {
    const d = await api('/api/library/scan' + (dir ? '?dir=' + encodeURIComponent(dir) : ''));
    const list = $('#addScanList');
    list.innerHTML = '';
    if (!d.files.length) {
      list.innerHTML = '<div class="field-hint" style="padding:8px 10px">В ' + d.dir + ' нет .safetensors/.ckpt/.gguf</div>';
    }
    for (const f of d.files) {
      const b = el('button', 'scan-item');
      b.textContent = f.name;
      const sz = el('span', 'scan-size');
      sz.textContent = humanSize(f.size);
      b.appendChild(sz);
      b.title = f.path;
      b.onclick = () => { $('#addPath').value = f.path; $('#addScanList').classList.add('hidden'); };
      list.appendChild(b);
    }
    list.classList.remove('hidden');
  } catch (e) { toast('Не удалось прочитать папку: ' + e.message); }
}

async function saveNewItem() {
  const payload = {
    type: addType,
    sourcePath: $('#addPath').value.trim(),
    name: $('#addName').value.trim(),
    description: $('#addDesc').value.trim()
  };
  if (!payload.sourcePath) { toast('Укажи путь к файлу'); return; }
  $('#addSave').disabled = true;
  $('#addSave').textContent = 'Добавляю…';
  try {
    await api('/api/library/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    toast('Добавлено: ' + (payload.name || 'без названия'));
    $('#addForm').classList.add('hidden');
    await loadLibrary();
    await loadState();
  } catch (e) {
    toast('Не получилось: ' + e.message);
  } finally {
    $('#addSave').disabled = false;
    $('#addSave').textContent = 'Сохранить';
  }
}

async function saveSettings() {
  const payload = {
    ollamaUrl: $('#setOllamaUrl').value.trim(),
    comfyUrl: $('#setComfyUrl').value.trim(),
    exportDir: $('#setExportDir').value.trim(),
    textSystemPrompt: $('#setTextPrompt').value.trim(),
    imagePositive: $('#setImagePositive').value.trim(),
    imageNegative: $('#setImageNegative').value.trim()
  };
  try {
    await api('/api/settings', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    toast('Настройки сохранены');
    $('#settingsModal').classList.add('hidden');
    await loadState();
  } catch (e) { toast('Не сохранилось: ' + e.message); }
}

// ---------------------------------------------------------------- меню инструментов (≡)
function buildToolsMenu() {
  const menu = $('#toolsMenu');
  menu.innerHTML = '';
  if (!current) return;
  const isImage = modelKind(current.model) === 'image';
  const info = modelInfo(current.model);

  const addItem = (icon, label, onClick, opts = {}) => {
    const btn = el('button', 'menu-item');
    const ic = el('span', 'mi-icon');
    ic.textContent = icon;
    const lb = el('span');
    lb.textContent = label;
    btn.append(ic, lb);
    if (opts.check) {
      const chk = el('span', 'mi-check');
      chk.textContent = '✓';
      btn.appendChild(chk);
    }
    if (opts.danger) btn.style.color = 'var(--red)';
    btn.onclick = async e => {
      e.stopPropagation();
      try { await onClick(); } catch (err) { toast(err.message || String(err)); }
    };
    menu.appendChild(btn);
  };
  const addSep = () => menu.appendChild(el('div', 'menu-sep'));

  addItem('🖼', isImage ? 'Фото: основа или референс' : 'Фото для зрения', () => {
    $('#toolsMenu').classList.add('hidden');
    $('#fileInput').click();
  });
  addItem('📄', 'Файл (текст)', () => {
    $('#toolsMenu').classList.add('hidden');
    $('#fileInputText').click();
  });
  addSep();

  if (isImage) {
    addItem('🔄', 'Перевод RU→EN', async () => {
      await setSetting('translate', !translateOn());
      buildToolsMenu();
    }, { check: translateOn() });
    const loras = current.loras || [];
    addItem('🎛', 'LoRA' + (loras.length ? ' · ' + loras.length : ''), () => {
      $('#toolsMenu').classList.add('hidden');
      openLoraModal();
    });
  } else {
    addItem('🌐', 'Выход в интернет', async () => {
      await setSetting('internet', !internetOn());
      buildToolsMenu();
    }, { check: internetOn() });
  }

  // оформление, переименование и очистка живут в «Настройках» и в «⋯» у чата
}

function toggleToolsMenu() {
  const menu = $('#toolsMenu');
  if (!menu.classList.contains('hidden')) { menu.classList.add('hidden'); return; }
  buildToolsMenu();
  menu.classList.remove('hidden');
}

// ---------------------------------------------------------------- LoRA
function chatBase() {
  if (!current || modelKind(current.model) !== 'image') return null;
  const m = state.models.image.find(x => x.id === current.model);
  if (!m) return null;
  if (m.profile === 'sd15') return 'sd15';
  if (m.profile === 'pony') return 'pony';
  return 'sdxl';
}

function openLoraModal() {
  if (!current) return;
  const list = $('#loraList');
  list.innerHTML = '';
  const base = chatBase();
  const chosen = new Map((current.loras || []).map(l => [l.name, l.weight]));
  if (!state.loras.length) {
    list.innerHTML = '<div class="group-title">LoRA не найдены</div><div class="mr-hint" style="padding:0 12px">Проверь, что ComfyUI запущен.</div>';
  }
  for (const l of state.loras) {
    const row = el('label', 'lora-row');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = chosen.has(l.name);
    if (chosen.has(l.name)) cb.dataset.weight = chosen.get(l.name);
    const name = el('span', 'lr-name');
    name.textContent = l.label;
    name.title = l.name;
    const badge = el('span', 'lr-base' + (base && l.base !== base ? ' warn' : ''));
    badge.textContent = l.base;
    if (base && l.base !== base) badge.title = 'LoRA обучена на другой базе — результат может быть непредсказуемым';
    const w = el('input');
    w.type = 'number';
    w.min = '0'; w.max = '2'; w.step = '0.05';
    w.value = chosen.has(l.name) ? chosen.get(l.name) : 1;
    w.disabled = !cb.checked;
    w.onchange = () => saveLorasFromModal();
    cb.onchange = () => { w.disabled = !cb.checked; saveLorasFromModal(); };
    row.append(cb, name, badge, w);
    row.dataset.lora = l.name;
    list.appendChild(row);
  }
  $('#loraApply').dataset.base = base || '';
  $('#loraModal').classList.remove('hidden');
}

async function saveLorasFromModal() {
  if (!current) return;
  const rows = [...$('#loraList').querySelectorAll('.lora-row')];
  const loras = [];
  for (const row of rows) {
    const cb = row.querySelector('input[type=checkbox]');
    const w = row.querySelector('input[type=number]');
    if (cb && cb.checked) {
      const weight = Math.max(0, Math.min(2, Number(w.value) || 1));
      loras.push({ name: row.dataset.lora, weight });
    }
  }
  try {
    await api('/api/chats/' + current.id, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loras })
    });
    current.loras = loras;
    renderChips();
    toast(loras.length ? 'LoRA сохранены: ' + loras.map(l => l.name.replace(/\.safetensors$/, '') + ' (' + l.weight + ')').join(', ') : 'LoRA убраны');
  } catch (e) { toast('Не сохранилось: ' + e.message); }
}

// ---------------------------------------------------------------- ввод
function autoGrowInput() {
  const ta = $('#input');
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, 220) + 'px';
}

function initComposer() {
  const ta = $('#input');
  ta.addEventListener('input', autoGrowInput);
  ta.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
  $('#sendBtn').onclick = sendMessage;
  $('#stopBtn').onclick = () => {
    if (abortCtrl) abortCtrl.abort();
  };
  $('#toolsBtn').onclick = e => {
    e.stopPropagation();
    toggleToolsMenu();
  };
  $('#toolsMenu').addEventListener('click', e => e.stopPropagation());
  $('#loraApply').onclick = () => $('#loraModal').classList.add('hidden');
  $('#loraReset').onclick = async () => {
    await api('/api/chats/' + current.id, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loras: [] })
    });
    current.loras = [];
    $('#loraModal').classList.add('hidden');
    renderChips();
    toast('LoRA убраны');
  };
  $('#loraModal').addEventListener('click', e => { if (e.target.id === 'loraModal') $('#loraModal').classList.add('hidden'); });
  $('#fileInput').addEventListener('change', async e => {
    await addFiles(e.target.files);
    e.target.value = '';
  });
  $('#fileInputText').addEventListener('change', async e => {
    await addFiles(e.target.files);
    e.target.value = '';
  });
  // закрываем меню и контекстное меню по клику вне
  document.addEventListener('click', () => {
    $('#toolsMenu').classList.add('hidden');
    $('#contextMenu').classList.add('hidden');
  });

  // оформление
  document.querySelectorAll('.theme-card').forEach(card => {
    card.onclick = () => applyTheme(card.dataset.themeValue);
  });
  $('#settingsClose').onclick = () => $('#settingsModal').classList.add('hidden');
  $('#settingsSave').onclick = () => saveSettings();
  document.querySelectorAll('.snav-btn').forEach(b => {
    b.onclick = () => setSettingsSection(b.dataset.section);
  });
  $('#addModelBtn').onclick = () => openAddForm('model');
  $('#addLoraBtn').onclick = () => openAddForm('lora');
  $('#addCancel').onclick = () => $('#addForm').classList.add('hidden');
  $('#addScan').onclick = () => scanDownloads();
  $('#addSave').onclick = () => saveNewItem();
  $('#settingsModal').addEventListener('click', e => {
    if (e.target.id === 'settingsModal') $('#settingsModal').classList.add('hidden');
  });
}

// drag & drop на всю основную область
function initDragDrop() {
  const main = $('#main');
  let depth = 0;
  main.addEventListener('dragenter', e => { e.preventDefault(); depth++; main.classList.add('drag-over'); });
  main.addEventListener('dragover', e => e.preventDefault());
  main.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; main.classList.remove('drag-over'); } });
  main.addEventListener('drop', async e => {
    e.preventDefault();
    depth = 0;
    main.classList.remove('drag-over');
    await addFiles(e.dataTransfer.files);
  });
}

// ---------------------------------------------------------------- действия в шапке
function initTopbar() {
  $('#newChatBtn').onclick = openNewChatModal;
  $('#modelBtn').onclick = e => {
    e.stopPropagation();
    const menu = $('#modelMenu');
    if (!menu.classList.contains('hidden')) { menu.classList.add('hidden'); return; }
    renderModelMenu();
    menu.classList.remove('hidden');
  };
  $('#modelMenu').addEventListener('click', e => e.stopPropagation());
  $('#settingsBtn').onclick = () => openSettings();
  $('#openComfyBtn').onclick = async () => {
    try { await api('/api/launch/comfyui', { method: 'POST' }); toast('Открываю ComfyUI…'); }
    catch (e) { toast(e.message); }
  };
  $('#menuBtn').onclick = () => $('#sidebar').classList.toggle('open');
}

function openNewChatModal() {
  const body = $('#modalList');
  body.innerHTML = '';
  const groups = [
    ['Текст и зрение', state.models.llm, 'text'],
    ['Картинки через ComfyUI', state.models.image, 'image']
  ];
  let any = false;
  for (const [title, models, kind] of groups) {
    if (!models.length) continue;
    any = true;
    const t = el('div', 'group-title');
    t.textContent = title;
    body.appendChild(t);
    for (const m of models) {
      const row = el('button', 'model-row');
      const dot = el('span', 'mr-dot');
      dot.style.background = kind === 'image' ? 'var(--purple)' : (m.vision ? '#60a5fa' : 'var(--green)');
      const b = el('div', 'mr-body');
      const l = el('div', 'mr-label');
      l.textContent = m.label;
      const h = el('div', 'mr-hint');
      h.textContent = m.hint || '';
      b.append(l, h);
      row.append(dot, b);
      row.onclick = async () => {
        $('#modal').classList.add('hidden');
        await createChat(m.id);
      };
      body.appendChild(row);
    }
  }
  if (!any) {
    body.innerHTML = '<div class="group-title">Нет доступных моделей</div>' +
      '<div class="mr-hint" style="padding:0 12px">Ollama и ComfyUI ещё запускаются. Подожди пару секунд и открой окно заново.</div>';
  }
  $('#modal').classList.remove('hidden');
}

// ---------------------------------------------------------------- старт
async function boot() {
  initComposer();
  initTopbar();
  initDragDrop();
  $('#modalCancel').onclick = () => $('#modal').classList.add('hidden');
  $('#modal').addEventListener('click', e => { if (e.target.id === 'modal') $('#modal').classList.add('hidden'); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    $('#modal').classList.add('hidden');
    $('#loraModal').classList.add('hidden');
    $('#settingsModal').classList.add('hidden');
    $('#toolsMenu').classList.add('hidden');
    $('#contextMenu').classList.add('hidden');
  });

  let saved = 'matte';
  try { saved = localStorage.getItem('ai-theme') || 'matte'; } catch {}
  applyTheme(saved);

  await loadState();
  await loadChats();
  renderChat();

  if (chats.length) {
    openChat(chats[0].id);
  } else {
    renderWelcome();
  }

  // состояние серверов и список моделей обновляем нечасто — они меняются редко
  stateTimer = setInterval(async () => {
    const was = state.ollama + '|' + state.comfy;
    await loadState();
    if (was !== state.ollama + '|' + state.comfy && current) updateComposer();
  }, 25000);
}

boot();
