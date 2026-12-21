const $ = (id) => document.getElementById(id);

const state = {
  installed: false,
  running: false,
  connected: false,
  platform: '',
  savedRooms: [],
  logsOpen: false,
  updateState: 'idle',
  setupMode: 'none',
  lastIsHost: false
};

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 2200);
}

function showError(msg) {
  const box = $('errorBox');
  if (!msg) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  box.textContent = msg;
  box.classList.remove('hidden');
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 10 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

const GACHI_QUOTES = [
  '«♂ Welcome to the Winter Gym, buddy! ♂»',
  '«❄ Boss of this Gym желает тебе Нового года! ❄»',
  '«♂ Oh shit, I’m sorry — за то, что занёс тебе подарков! ♂»',
  '«🏋 Два этажа ниже — там и новогодний турнир! 🏋»',
  '«♂ Fuck you, leather snow-man! ♂»'
];

const EMPTY_GYM_ART = `         <span class="santa-hat">▲</span>
        <span class="santa-hat">▲▲▲</span>
       <span class="santa-hat">▓▓▓▓▓</span>
       ( •̀ᴗ•́ )        <span class="bow">(◡‿◡)</span>
    ╭──╯  █  ╰──╮      <span class="bow">/██\\</span>
   (💪)  ███  (💪)  <span class="iron">██══════██</span>
    ╰───╮███╭───╯  <span class="iron">██      ██</span>
        │ │ │`;

function initSnow() {
  const canvas = $('snowCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const glyphs = ['*', '❄', '·', '✦', '+'];
  const flakes = [];
  const count = 42;

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  resize();
  window.addEventListener('resize', resize);

  for (let i = 0; i < count; i++) {
    flakes.push({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      speed: 0.35 + Math.random() * 0.9,
      drift: Math.random() * Math.PI * 2,
      size: 9 + Math.random() * 7,
      glyph: glyphs[Math.floor(Math.random() * glyphs.length)],
      color: Math.random() > 0.35 ? 'rgba(226, 241, 255, 0.55)' : 'rgba(56, 242, 255, 0.5)'
    });
  }

  function frame() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const f of flakes) {
      f.y += f.speed;
      f.drift += 0.012;
      f.x += Math.sin(f.drift) * 0.35;
      if (f.y > canvas.height + 16) {
        f.y = -16;
        f.x = Math.random() * canvas.width;
      }
      if (f.x > canvas.width + 16) f.x = -16;
      if (f.x < -16) f.x = canvas.width + 16;
      ctx.font = `${Math.round(f.size)}px monospace`;
      ctx.fillStyle = f.color;
      ctx.fillText(f.glyph, f.x, f.y);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function renderSavedRooms() {
  const list = $('savedRoomsList');
  if (!state.savedRooms.length) {
    list.innerHTML = '<div style="font-size:11px;color:#64748b;">Нет любимых качалок</div>';
    return;
  }
  list.innerHTML = state.savedRooms.map((r, i) => `
    <div class="saved-item">
      <span class="saved-item-name" data-idx="${i}">${escapeHtml(r.name)}</span>
      <button class="btn btn-link" data-del="${i}" style="color:#fca5a5;">Удалить</button>
    </div>
  `).join('');

  list.querySelectorAll('.saved-item-name').forEach((el) => {
    el.addEventListener('click', async () => {
      const room = state.savedRooms[Number(el.dataset.idx)];
      if (!room) return;
      $('roomInput').value = room.name;
      $('secretInput').value = room.secret || '';
      if (Array.isArray(room.relays) && room.relays.length > 0) {
        $('relaysInput').value = room.relays.join('\n');
      }
      showToast(`Подключение к комнате «${room.name}»...`);
      if (state.running) {
        await window.ggh.disconnect();
      }
      await startConnection(Boolean(room.isHost));
    });
  });

  list.querySelectorAll('[data-del]').forEach((el) => {
    el.addEventListener('click', async () => {
      const idx = Number(el.dataset.del);
      state.savedRooms.splice(idx, 1);
      await window.ggh.saveConfig({ savedRooms: state.savedRooms });
      renderSavedRooms();
    });
  });
}

function updateStatusUI(status) {
  state.running = Boolean(status.running);
  state.connected = Boolean(status.connected);

  const pill = $('statusPill');
  const statusText = $('statusText');
  const btn = $('connectBtn');

  pill.classList.remove('status-offline', 'status-connecting', 'status-online');
  if (state.connected) {
    pill.classList.add('status-online');
    statusText.textContent = '♂ В качалке';
  } else if (state.running) {
    pill.classList.add('status-connecting');
    statusText.textContent = 'Разогрев...';
  } else {
    pill.classList.add('status-offline');
    statusText.textContent = 'В раздевалке';
  }

  if (status.lastError) {
    showError(status.lastError);
  }

  if (state.running) {
    btn.textContent = '🚪 Выйти из качалки';
    btn.classList.add('is-connected');
  } else {
    btn.textContent = '♂ Войти в качалку';
    btn.classList.remove('is-connected');
  }

  const localIp = status.localIp || '';
  $('localIpValue').textContent = localIp || (state.connected ? 'Ожидание IP...' : '—');
  $('copyIpBtn').disabled = !localIp;

  const roomLabel = $('activeRoomLabel');
  if (state.running && status.roomName) {
    roomLabel.textContent = `♂ Качалка: ${status.roomName}`;
    roomLabel.classList.remove('hidden');
  } else {
    roomLabel.classList.add('hidden');
  }

  const peers = Array.isArray(status.peers) ? status.peers : [];
  $('peersCount').textContent = String(peers.length);

  const container = $('peersContainer');
  if (!state.running) {
    const quote = GACHI_QUOTES[Math.floor(Math.random() * GACHI_QUOTES.length)];
    container.innerHTML = `<div class="empty-state">
      <pre class="ascii-art-box">${EMPTY_GYM_ART}</pre>
      <div class="ascii-quote">${quote}</div>
      <div class="ascii-hint">Создай качалку или ворвись по инвайту, чтобы увидеть братьев и их LAN IP.</div>
    </div>`;
    return;
  }
  if (!peers.length) {
    container.innerHTML = '<div class="empty-state">🏋 Разогреваем ядро EasyTier...</div>';
    return;
  }

  container.innerHTML = peers.map((p) => {
    const ms = Math.round(p.latencyMs || 0);
    const isLocal = Boolean(p.isLocal);
    const pingClass = isLocal ? 'ping-good' : (ms > 0 && ms < 60 ? 'ping-good' : (ms < 140 ? 'ping-mid' : 'ping-bad'));
    const pingText = isLocal ? '0 мс' : (ms > 0 ? `${ms} мс` : '—');
    const proto = isLocal ? '♂ BOSS' : (p.cost && p.cost.toLowerCase().includes('relay') ? 'Relay' : (p.tunnelProto || 'P2P'));
    const ipText = p.ipv4 || (isLocal ? localIp : '') || '—';
    return `
      <div class="peer-row">
        <div class="peer-name">${escapeHtml(p.hostname)}${isLocal ? ' <span class="count-pill" style="margin-left:6px;color:#38f2ff;border-color:#0ea5e9;">♂ BOSS</span>' : ''}</div>
        <div class="peer-ip" data-ip="${escapeHtml(ipText === '—' ? '' : ipText)}" title="Нажмите, чтобы скопировать IP">${escapeHtml(ipText)}</div>
        <div class="${pingClass}">${pingText}</div>
        <div style="font-size:12px;color:#94a3b8;">${escapeHtml(proto)}</div>
        <div class="peer-meta">↓ ${formatBytes(p.rxBytes)} / ↑ ${formatBytes(p.txBytes)}</div>
      </div>
    `;
  }).join('');

  container.querySelectorAll('.peer-ip').forEach((el) => {
    el.addEventListener('click', async () => {
      const ip = el.dataset.ip;
      if (!ip) return;
      await window.ggh.copyText(ip);
      showToast(`IP ${ip} скопирован`);
    });
  });
}

function appendLog(entry) {
  const body = $('logsBody');
  const line = document.createElement('div');
  line.className = `log-line log-${entry.level || 'info'}`;
  line.innerHTML = `<span class="log-ts">${escapeHtml(entry.ts)}</span>${escapeHtml(entry.message)}`;
  body.appendChild(line);
  if (body.children.length > 250) {
    body.removeChild(body.firstChild);
  }
  body.scrollTop = body.scrollHeight;
}

function getRelays() {
  return $('relaysInput').value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function refreshSetupBanner() {
  const sys = await window.ggh.getSystemStatus();
  const banner = $('setupBanner');
  const title = $('setupTitle');
  const msg = $('setupMsg');
  const btn = $('setupActionBtn');

  if (sys.platform === 'win32' && !sys.isAdmin && !sys.setupDone) {
    state.setupMode = 'admin';
    title.textContent = 'Первоначальная настройка (1 раз)';
    msg.textContent = 'Один раз нужны права администратора для настройки Брандмауэра Windows. Дальше приложение будет запускаться обычно в трее.';
    btn.textContent = 'Настроить от имени админа';
    btn.disabled = false;
    banner.classList.remove('hidden');
  } else if (sys.platform === 'win32' && sys.isAdmin && !sys.setupDone && state.installed) {
    state.setupMode = 'permissions';
    title.textContent = 'Первоначальная настройка';
    msg.textContent = 'Разрешите EasyTier в Брандмауэре Windows, чтобы друзья видели ваши LAN-серверы.';
    btn.textContent = 'Разрешить в Брандмауэре';
    btn.disabled = false;
    banner.classList.remove('hidden');
  } else if (sys.platform !== 'win32' && !sys.isAdmin && !sys.setupDone && state.installed) {
    state.setupMode = 'permissions';
    title.textContent = 'Права для виртуальной сети';
    msg.textContent = 'Выдайте cap_net_admin для easytier-core, чтобы запускать приложение без sudo.';
    btn.textContent = 'Выдать права';
    btn.disabled = false;
    banner.classList.remove('hidden');
  } else {
    state.setupMode = 'none';
    banner.classList.add('hidden');
  }
}

$('setupActionBtn').addEventListener('click', async () => {
  const btn = $('setupActionBtn');
  btn.disabled = true;
  if (state.setupMode === 'admin') {
    const res = await window.ggh.relaunchAsAdmin();
    if (!res || !res.ok) {
      showError(res && res.error ? res.error : 'Не удалось перезапустить от имени администратора');
      btn.disabled = false;
    }
  } else if (state.setupMode === 'permissions') {
    const res = await window.ggh.setupPermissions();
    if (res && res.ok) {
      showToast(res.message || 'Настройка завершена!');
      await refreshSetupBanner();
    } else {
      showError(res && res.error ? res.error : 'Не удалось применить разрешения');
      btn.disabled = false;
    }
  }
});

async function init() {
  initSnow();
  const [cfg, engine, version] = await Promise.all([
    window.ggh.loadConfig(),
    window.ggh.checkEngine(),
    window.ggh.getVersion()
  ]);

  if (version) {
    $('appSubtitle').textContent = `❄ WINTER GYM EDITION • EasyTier LAN • v${version} ❄`;
  }

  state.installed = engine.installed;
  state.platform = engine.platform;
  state.savedRooms = Array.isArray(cfg.savedRooms) ? cfg.savedRooms : [];

  $('nicknameInput').value = cfg.nickname || '';
  $('roomInput').value = cfg.lastRoom || '';
  $('secretInput').value = cfg.lastSecret || '';
  $('relaysInput').value = (cfg.relayPeers || ['tcp://225284.xyz:11010', 'tcp://easytier.weiai.org.cn:11010', 'tcp://et1.fuis.top:11010']).join('\n');
  $('latencyFirstInput').checked = cfg.latencyFirst !== false;

  renderSavedRooms();
  updateStatusUI(engine.status || {});

  const badge = $('engineBadge');
  if (engine.installed) {
    badge.textContent = '♂ Ядро в тонусе';
    badge.className = 'badge badge-ok';
    $('downloadBanner').classList.add('hidden');
  } else {
    badge.textContent = 'Нет ядра';
    badge.className = 'badge badge-warn';
    $('downloadBanner').classList.remove('hidden');
  }

  $('osTip').textContent = engine.platform === 'win32'
    ? 'Совет (Windows): запускайте GachiGloryHole от имени администратора — это нужно для создания виртуального сетевого адаптера WinTun.'
    : 'Совет (Linux): для работы без sudo выполните один раз: sudo setcap cap_net_admin+ep ./easytier-core';

  await refreshSetupBanner();

  if (cfg.wasConnected && cfg.lastRoom && state.installed) {
    showToast(`Автопереподключение к «${cfg.lastRoom}»...`);
    setTimeout(() => {
      if (!state.running) startConnection(Boolean(cfg.lastIsHost));
    }, 800);
  }

  window.ggh.onStatus(updateStatusUI);
  window.ggh.onLog(appendLog);
  window.ggh.onDownloadProgress((p) => {
    $('progressWrap').classList.remove('hidden');
    $('downloadMsg').textContent = p.message || 'Загрузка...';
    $('progressBar').style.width = `${p.percent || 0}%`;
  });

  window.ggh.onUpdaterStatus((u) => {
    state.updateState = u.state;
    const banner = $('updateBanner');
    const title = $('updateTitle');
    const msg = $('updateMsg');
    const wrap = $('updateProgressWrap');
    const bar = $('updateProgressBar');
    const actionBtn = $('updateActionBtn');

    if (u.state === 'checking') {
      banner.classList.remove('hidden');
      title.textContent = 'Проверка обновлений';
      msg.textContent = u.message || 'Проверка...';
      wrap.classList.add('hidden');
      actionBtn.classList.add('hidden');
    } else if (u.state === 'available') {
      banner.classList.remove('hidden');
      title.textContent = `Доступно обновление v${u.version}`;
      msg.textContent = u.message;
      wrap.classList.add('hidden');
      actionBtn.textContent = 'Скачать обновление';
      actionBtn.disabled = false;
      actionBtn.classList.remove('hidden');
    } else if (u.state === 'downloading') {
      banner.classList.remove('hidden');
      title.textContent = 'Загрузка обновления';
      msg.textContent = u.message;
      wrap.classList.remove('hidden');
      bar.style.width = `${u.percent || 0}%`;
      actionBtn.classList.add('hidden');
    } else if (u.state === 'downloaded') {
      banner.classList.remove('hidden');
      title.textContent = `Обновление v${u.version} готово`;
      msg.textContent = u.message;
      wrap.classList.add('hidden');
      actionBtn.textContent = 'Установить и перезапустить';
      actionBtn.disabled = false;
      actionBtn.classList.remove('hidden');
    } else if (u.state === 'not-available') {
      banner.classList.add('hidden');
      showToast(u.message || 'Установлена последняя версия');
    } else if (u.state === 'error') {
      banner.classList.add('hidden');
      showToast(u.message || 'Ошибка проверки обновлений');
    }
  });
}

$('checkUpdateBtn').addEventListener('click', async () => {
  const res = await window.ggh.checkForUpdates();
  if (res && res.dev) {
    showToast(res.message);
  } else if (res && !res.ok) {
    showToast(`Ошибка: ${res.error}`);
  }
});

$('updateGithubBtn').addEventListener('click', () => {
  window.ggh.openExternal('https://github.com/Aledroc/GachiGloryHole/releases');
});

$('updateActionBtn').addEventListener('click', async () => {
  const btn = $('updateActionBtn');
  if (state.updateState === 'available') {
    btn.disabled = true;
    await window.ggh.downloadUpdate();
  } else if (state.updateState === 'downloaded') {
    await window.ggh.installUpdate();
  }
});

$('downloadBtn').addEventListener('click', async () => {
  const btn = $('downloadBtn');
  btn.disabled = true;
  showError('');
  try {
    await window.ggh.downloadEngine();
    state.installed = true;
    $('engineBadge').textContent = 'EasyTier готов';
    $('engineBadge').className = 'badge badge-ok';
    $('downloadBanner').classList.add('hidden');
    showToast('EasyTier успешно установлен!');
  } catch (err) {
    showError(`Не удалось скачать EasyTier: ${err.message}`);
    btn.disabled = false;
  }
});

$('toggleSecretBtn').addEventListener('click', () => {
  const input = $('secretInput');
  input.type = input.type === 'password' ? 'text' : 'password';
});

function encodeInvite(room, secret, relays) {
  const payload = { r: room, s: secret, p: Array.isArray(relays) ? relays : [] };
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
  return `GGH2:${b64}`;
}

function decodeInvite(raw) {
  const text = String(raw || '').trim();
  if (text.startsWith('GGH2:')) {
    try {
      const json = decodeURIComponent(escape(atob(text.slice(5))));
      const data = JSON.parse(json);
      return {
        room: String(data.r || ''),
        secret: String(data.s || ''),
        relays: Array.isArray(data.p) ? data.p.map((x) => String(x).trim()).filter(Boolean) : null
      };
    } catch (_) {
      return null;
    }
  }
  if (text.startsWith('GGH:')) {
    const [, room, ...rest] = text.split(':');
    return { room: room || '', secret: rest.join(':') || '', relays: null };
  }
  return null;
}

async function applyInviteAndJoin(raw) {
  const parsed = decodeInvite(raw);
  if (!parsed || !parsed.room) {
    showError('Неверный код приглашения. Нужен формат GGH2:... или GGH:комната:пароль');
    return;
  }
  $('roomInput').value = parsed.room;
  $('secretInput').value = parsed.secret;
  if (parsed.relays && parsed.relays.length > 0) {
    $('relaysInput').value = parsed.relays.join('\n');
  }
  $('inviteInput').value = '';
  showError('');
  showToast(`Вход в комнату «${parsed.room}»...`);
  if (state.running) {
    await window.ggh.disconnect();
  }
  await startConnection(false);
}

$('copyInviteBtn').addEventListener('click', async () => {
  const room = $('roomInput').value.trim();
  const secret = $('secretInput').value.trim();
  if (!room) return showError('Сначала введите название комнаты');
  await window.ggh.copyText(encodeInvite(room, secret, getRelays()));
  showToast('Приглашение скопировано!');
});

$('joinByInviteBtn').addEventListener('click', async () => {
  let code = $('inviteInput').value.trim();
  if (!code) {
    code = (await window.ggh.pasteText()).trim();
    $('inviteInput').value = code;
  }
  await applyInviteAndJoin(code);
});

$('inviteInput').addEventListener('keydown', async (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    await applyInviteAndJoin($('inviteInput').value);
  }
});

$('copyIpBtn').addEventListener('click', async () => {
  const ip = $('localIpValue').textContent.trim();
  if (!ip || ip === '—') return;
  await window.ggh.copyText(ip);
  showToast(`IP ${ip} скопирован`);
});

$('saveRoomBtn').addEventListener('click', async () => {
  const name = $('roomInput').value.trim();
  const secret = $('secretInput').value.trim();
  if (!name) return showError('Введите название комнаты для сохранения');
  const roomData = { name, secret, relays: getRelays(), isHost: state.lastIsHost };
  const existing = state.savedRooms.find((r) => r.name === name);
  if (existing) {
    Object.assign(existing, roomData);
  } else {
    state.savedRooms.unshift(roomData);
  }
  await window.ggh.saveConfig({ savedRooms: state.savedRooms });
  renderSavedRooms();
  showToast(`Комната «${name}» сохранена`);
});

async function startConnection(isHost) {
  showError('');
  if (state.running) {
    await window.ggh.saveConfig({ wasConnected: false });
    await window.ggh.disconnect();
    return;
  }

  const nickname = $('nicknameInput').value.trim() || 'Player';
  const networkName = $('roomInput').value.trim();
  const networkSecret = $('secretInput').value.trim();
  const peers = getRelays();
  const latencyFirst = $('latencyFirstInput').checked;

  if (!networkName) {
    return showError('Введите название комнаты');
  }

  state.lastIsHost = Boolean(isHost);

  await window.ggh.saveConfig({
    nickname,
    lastRoom: networkName,
    lastSecret: networkSecret,
    relayPeers: peers.length ? peers : ['tcp://225284.xyz:11010', 'tcp://easytier.weiai.org.cn:11010', 'tcp://et1.fuis.top:11010'],
    latencyFirst,
    wasConnected: true,
    lastIsHost: Boolean(isHost)
  });

  const res = await window.ggh.connect({
    hostname: nickname,
    networkName,
    networkSecret,
    peers,
    latencyFirst,
    isHost
  });

  if (!res.ok) {
    showError(res.error || 'Не удалось подключиться');
  }
}

$('createRoomBtn').addEventListener('click', async () => {
  showError('');
  if (state.running) {
    await window.ggh.disconnect();
  }
  const rand = (len) => Math.random().toString(36).slice(2, 2 + len);
  const name = $('roomInput').value.trim() || `ggh-${rand(5)}`;
  const secret = $('secretInput').value.trim() || rand(8);
  $('roomInput').value = name;
  $('secretInput').value = secret;
  await window.ggh.copyText(encodeInvite(name, secret, getRelays()));
  showToast(`Комната «${name}» создана! Приглашение скопировано.`);
  await startConnection(true);
});

$('connectBtn').addEventListener('click', async () => {
  await startConnection(false);
});

$('logsToggle').addEventListener('click', (e) => {
  if (e.target.id === 'clearLogsBtn' || e.target.id === 'copyLogsBtn') return;
  state.logsOpen = !state.logsOpen;
  $('logsBody').classList.toggle('hidden', !state.logsOpen);
  $('logsArrow').textContent = state.logsOpen ? '▼' : '▲';
});

$('copyLogsBtn').addEventListener('click', async () => {
  const lines = Array.from($('logsBody').children).map((el) => el.textContent).join('\n');
  if (!lines) return showToast('Логи пусты');
  await window.ggh.copyText(lines);
  showToast('Логи скопированы');
});

$('clearLogsBtn').addEventListener('click', () => {
  $('logsBody').innerHTML = '';
});

init();
