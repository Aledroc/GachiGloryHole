const { app, BrowserWindow, ipcMain, clipboard, shell, dialog, Tray, Menu, nativeImage } = require('electron');
const { execFile, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const https = require('https');
const { EasyTierManager } = require('./easytier');
const { downloadEasyTier } = require('./downloader');

app.commandLine.appendSwitch('no-sandbox');
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('disable-dev-shm-usage');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
}

const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
const hasUpdateConfig = app.isPackaged
  && !isPortable
  && fs.existsSync(path.join(process.resourcesPath || '', 'app-update.yml'));
let autoUpdater = null;
if (hasUpdateConfig) {
  try {
    autoUpdater = require('electron-updater').autoUpdater;
  } catch (err) {
    console.warn('electron-updater unavailable:', err.message);
  }
}

function checkAdmin() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('net', ['session'], { windowsHide: true }, (err) => {
        resolve(!err);
      });
    } else {
      resolve(typeof process.getuid === 'function' && process.getuid() === 0);
    }
  });
}

function execFilePromise(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: stdout || '', stderr: stderr || '', error: err ? err.message : '' });
    });
  });
}

async function ensureWindowsLanFirewall() {
  if (process.platform !== 'win32') return;
  const isAdmin = await checkAdmin();
  if (!isAdmin) return;
  await execFilePromise('netsh', ['advfirewall', 'firewall', 'delete', 'rule', 'name=GachiGloryHole Virtual LAN']);
  await execFilePromise('netsh', [
    'advfirewall', 'firewall', 'add', 'rule',
    'name=GachiGloryHole Virtual LAN', 'dir=in', 'action=allow',
    'remoteip=10.126.126.0/24', 'profile=any', 'enable=yes'
  ]);
  await execFilePromise('netsh', [
    'advfirewall', 'firewall', 'add', 'rule',
    'name=GachiGloryHole Virtual LAN', 'dir=out', 'action=allow',
    'remoteip=10.126.126.0/24', 'profile=any', 'enable=yes'
  ]);
}

process.on('uncaughtException', (err) => {
  try {
    dialog.showErrorBox('GachiGloryHole — Ошибка запуска', err && err.stack ? err.stack : String(err));
  } catch (_) {}
});

let mainWindow = null;
let manager = null;
let tray = null;
let isQuitting = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

const TRAY_ICON_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWElEQVR42mNkoBAwUqifAW8+g4GB4f///wyMjIwM////ZyAGMDExMRAFGIGYkRFHAFVQwj0AZQ6GAQ8fPmRgYGBgYGRkZGBmZmagNWD4T8I+A958hkGMAgC+bB2h4s8L9gAAAABJRU5ErkJggg==';

function getAppIcon() {
  const iconPath = path.join(__dirname, 'assets', 'icon.png');
  if (fs.existsSync(iconPath)) {
    const img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) return img;
  }
  return nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
}

function createTray() {
  if (tray) return;
  const icon = getAppIcon().resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('GachiGloryHole');

  const updateMenu = () => {
    const login = app.getLoginItemSettings();
    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Открыть GachiGloryHole',
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        }
      },
      {
        label: 'Автозапуск с системой',
        type: 'checkbox',
        checked: Boolean(login.openAtLogin),
        click: (menuItem) => {
          app.setLoginItemSettings({
            openAtLogin: menuItem.checked,
            args: ['--hidden']
          });
          updateMenu();
        }
      },
      { type: 'separator' },
      {
        label: 'Выход',
        click: () => {
          isQuitting = true;
          if (manager) manager.stop();
          app.quit();
        }
      }
    ]);
    tray.setContextMenu(contextMenu);
  };

  tray.on('click', () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  updateMenu();
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function getBackupConfigPath() {
  return path.join(os.homedir(), '.gachigloryhole-config.json');
}

const DEFAULT_RELAYS = [
  'tcp://225284.xyz:11010',
  'tcp://easytier.weiai.org.cn:11010',
  'tcp://et1.fuis.top:11010',
  'tcp://183.230.36.171:11010'
];

const RELAY_POOL = [
  'tcp://225284.xyz:11010',
  'tcp://easytier.weiai.org.cn:11010',
  'tcp://et1.fuis.top:11010',
  'tcp://183.230.36.171:11010',
  'tcp://et-cn-02.kivotos.online:11010',
  'tcp://et.sumnight.top:11010',
  'tcp://net.vpspersonxu.xyz:11010'
];

function probeTcp(host, port, timeoutMs = 900) {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = new net.Socket();
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish({ uri: `tcp://${host}:${port}`, ms: Date.now() - start }));
    socket.once('timeout', () => finish(null));
    socket.once('error', () => finish(null));
    socket.connect(port, host);
  });
}

function fetchJson(url, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const req = https.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (_) { resolve(null); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

async function fetchLiveRelayPool() {
  const candidates = new Set(RELAY_POOL);
  const data = await fetchJson('https://info.qtet.cn/uptime/api/status-page/easytier', 3000);
  if (data && Array.isArray(data.publicGroupList)) {
    for (const group of data.publicGroupList) {
      if (!Array.isArray(group.monitorList)) continue;
      for (const m of group.monitorList) {
        const match = String(m.name || '').match(/tcp:\/\/([^:\s（(]+):(\d+)/i);
        if (match) candidates.add(`tcp://${match[1]}:${match[2]}`);
      }
    }
  }
  const list = Array.from(candidates).slice(0, 25);
  const probes = list.map((uri) => {
    const match = uri.match(/^tcp:\/\/([^:]+):(\d+)$/i);
    if (!match) return Promise.resolve(null);
    return probeTcp(match[1], Number(match[2]), 900);
  });
  const results = (await Promise.all(probes)).filter(Boolean);
  results.sort((a, b) => a.ms - b.ms);
  return results.slice(0, 3);
}

function getDefaultConfig() {
  return {
    nickname: os.userInfo().username || 'Player',
    lastRoom: '',
    lastSecret: '',
    relayPeers: [...DEFAULT_RELAYS],
    latencyFirst: true,
    setupDone: false,
    wasConnected: false,
    lastIsHost: false,
    ipOctet: 2 + Math.floor(Math.random() * 248),
    savedRooms: []
  };
}

function isDeadRelay(uri) {
  const s = String(uri || '').toLowerCase();
  return !s || s.includes('public.easytier.top') || s.includes('public.easytier.cn');
}

function loadConfig() {
  const candidates = [getConfigPath(), getBackupConfigPath()];
  for (const cfgPath of candidates) {
    try {
      if (fs.existsSync(cfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        const cfg = { ...getDefaultConfig(), ...parsed };
        const relays = Array.isArray(cfg.relayPeers)
          ? cfg.relayPeers.filter((r) => Boolean(r) && !String(r).includes('78.154.103.2:10178'))
          : [];
        if (relays.length === 0 || relays.every(isDeadRelay)) {
          cfg.relayPeers = [...DEFAULT_RELAYS];
        } else {
          cfg.relayPeers = relays;
        }
        if (!cfg.ipOctet || cfg.ipOctet < 2 || cfg.ipOctet > 250) {
          cfg.ipOctet = 2 + Math.floor(Math.random() * 248);
          try {
            const serialized = JSON.stringify(cfg, null, 2);
            fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
            fs.writeFileSync(getConfigPath(), serialized, 'utf8');
            fs.writeFileSync(getBackupConfigPath(), serialized, 'utf8');
          } catch (_) {}
        }
        return cfg;
      }
    } catch (_) {}
  }
  return getDefaultConfig();
}

function saveConfig(partial) {
  const current = loadConfig();
  const next = { ...current, ...partial };
  const serialized = JSON.stringify(next, null, 2);
  const cfgPath = getConfigPath();
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, serialized, 'utf8');
  try {
    fs.writeFileSync(getBackupConfigPath(), serialized, 'utf8');
  } catch (_) {}
  return next;
}

function createWindow() {
  const startHidden = process.argv.includes('--hidden');
  mainWindow = new BrowserWindow({
    width: 1020,
    height: 700,
    minWidth: 860,
    minHeight: 600,
    show: !startHidden,
    backgroundColor: '#05080f',
    title: 'GachiGloryHole',
    icon: getAppIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

app.whenReady().then(() => {
  manager = new EasyTierManager(app.getPath('userData'));
  manager.on('status-update', (status) => sendToRenderer('engine:status', status));
  manager.on('log', (entry) => sendToRenderer('engine:log', entry));

  ipcMain.handle('engine:check', () => {
    const bins = manager.resolveBinaries();
    return {
      installed: bins.installed,
      dir: bins.dir,
      platform: process.platform,
      arch: process.arch,
      status: manager.lastStatus
    };
  });

  ipcMain.handle('engine:download', async () => {
    const targetDir = path.join(app.getPath('userData'), 'bin');
    const result = await downloadEasyTier(targetDir, (progress) => {
      sendToRenderer('engine:download-progress', progress);
    });
    return result;
  });

  ipcMain.handle('engine:connect', async (_event, payload) => {
    try {
      const cfg = loadConfig();
      const ipv4 = `10.126.126.${cfg.ipOctet}`;
      manager.start({ ...payload, ipv4 });
      saveConfig({
        lastRoom: payload.networkName,
        lastSecret: payload.networkSecret || '',
        lastIsHost: Boolean(payload.isHost),
        wasConnected: true,
        nickname: payload.hostname || cfg.nickname
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('engine:disconnect', async () => {
    manager.stop();
    return { ok: true };
  });

  ipcMain.handle('engine:benchmark-relays', async () => {
    try {
      const relays = await fetchLiveRelayPool();
      if (relays.length > 0) {
        saveConfig({ relayPeers: relays.map((r) => r.uri) });
      }
      return { ok: true, relays };
    } catch (err) {
      return { ok: false, error: err.message, relays: [] };
    }
  });

  ipcMain.handle('config:load', () => loadConfig());
  ipcMain.handle('config:save', (_event, partial) => saveConfig(partial));

  ipcMain.handle('app:copy', (_event, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('app:paste', () => clipboard.readText() || '');

  ipcMain.handle('app:get-version', () => app.getVersion());

  ipcMain.handle('system:status', async () => {
    const isAdmin = await checkAdmin();
    const cfg = loadConfig();
    const bins = manager.resolveBinaries();
    return {
      platform: process.platform,
      isAdmin,
      setupDone: Boolean(cfg.setupDone),
      corePath: bins.corePath || ''
    };
  });

  ipcMain.handle('system:relaunch-admin', () => {
    if (process.platform !== 'win32') return { ok: false, error: 'Доступно только на Windows' };
    try {
      const exePath = process.env.PORTABLE_EXECUTABLE_FILE || app.getPath('exe');
      const escaped = exePath.replace(/'/g, "''");
      const psCmd = `Start-Process -FilePath '${escaped}' -Verb RunAs`;
      isQuitting = true;
      app.releaseSingleInstanceLock();
      if (manager) manager.stop();
      spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', psCmd], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      }).unref();
      setTimeout(() => app.exit(0), 250);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('system:setup-permissions', async () => {
    const bins = manager.resolveBinaries();
    if (!bins.corePath) {
      return { ok: false, error: 'Сначала скачайте движок EasyTier' };
    }
    if (process.platform === 'win32') {
      const isAdmin = await checkAdmin();
      if (!isAdmin) {
        return { ok: false, error: 'Нужны права администратора для настройки Брандмауэра' };
      }
      await execFilePromise('netsh', ['advfirewall', 'firewall', 'delete', 'rule', 'name=GachiGloryHole EasyTier']);
      const rIn = await execFilePromise('netsh', [
        'advfirewall', 'firewall', 'add', 'rule',
        'name=GachiGloryHole EasyTier', 'dir=in', 'action=allow',
        `program=${bins.corePath}`, 'enable=yes'
      ]);
      const rOut = await execFilePromise('netsh', [
        'advfirewall', 'firewall', 'add', 'rule',
        'name=GachiGloryHole EasyTier', 'dir=out', 'action=allow',
        `program=${bins.corePath}`, 'enable=yes'
      ]);
      if (!rIn.ok || !rOut.ok) {
        return { ok: false, error: rIn.error || rOut.error || 'Не удалось добавить правила Брандмауэра' };
      }
      await ensureWindowsLanFirewall();
      saveConfig({ setupDone: true });
      return { ok: true, message: 'Правила Брандмауэра Windows успешно добавлены!' };
    } else {
      const userBinDir = path.join(app.getPath('userData'), 'bin');
      let targetCore = bins.corePath;
      if (bins.dir !== userBinDir) {
        fs.mkdirSync(userBinDir, { recursive: true });
        targetCore = path.join(userBinDir, 'easytier-core');
        fs.copyFileSync(bins.corePath, targetCore);
        fs.chmodSync(targetCore, 0o755);
        if (bins.cliPath) {
          const targetCli = path.join(userBinDir, 'easytier-cli');
          fs.copyFileSync(bins.cliPath, targetCli);
          fs.chmodSync(targetCli, 0o755);
        }
      }
      const res = await execFilePromise('pkexec', ['setcap', 'cap_net_admin+ep', targetCore]);
      if (!res.ok) {
        return { ok: false, error: res.stderr || res.error || 'Не удалось выдать cap_net_admin' };
      }
      saveConfig({ setupDone: true });
      return { ok: true, message: 'Права cap_net_admin выданы!' };
    }
  });

  ipcMain.handle('app:open-external', (_event, url) => {
    const safeUrl = String(url || '');
    if (safeUrl.startsWith('https://github.com/Aledroc/GachiGloryHole')) {
      return shell.openExternal(safeUrl);
    }
    return false;
  });

  if (autoUpdater) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('checking-for-update', () => {
      sendToRenderer('updater:status', { state: 'checking', message: 'Проверка обновлений...' });
    });
    autoUpdater.on('update-available', (info) => {
      sendToRenderer('updater:status', {
        state: 'available',
        version: info.version,
        message: `Доступна новая версия v${info.version}`
      });
    });
    autoUpdater.on('update-not-available', () => {
      sendToRenderer('updater:status', {
        state: 'not-available',
        message: `У вас установлена последняя версия (v${app.getVersion()})`
      });
    });
    autoUpdater.on('download-progress', (p) => {
      sendToRenderer('updater:status', {
        state: 'downloading',
        percent: Math.round(p.percent || 0),
        message: `Загрузка обновления... ${Math.round(p.percent || 0)}%`
      });
    });
    autoUpdater.on('update-downloaded', (info) => {
      sendToRenderer('updater:status', {
        state: 'downloaded',
        version: info.version,
        percent: 100,
        message: `Обновление v${info.version} готово к установке`
      });
    });
    autoUpdater.on('error', (err) => {
      sendToRenderer('updater:status', {
        state: 'error',
        message: `Ошибка обновления: ${err ? err.message : 'неизвестная ошибка'}`
      });
    });
  }

  ipcMain.handle('updater:check', async () => {
    if (!app.isPackaged) {
      return { ok: true, dev: true, message: 'Автообновление работает в собранной версии' };
    }
    if (isPortable || !autoUpdater) {
      return { ok: true, dev: true, message: 'В portable-версии обновляйтесь через кнопку GitHub' };
    }
    try {
      await autoUpdater.checkForUpdates();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('updater:download', async () => {
    if (!autoUpdater) return { ok: false, error: 'Недоступно в portable-версии' };
    try {
      await autoUpdater.downloadUpdate();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('updater:install', () => {
    if (!autoUpdater) return { ok: false, error: 'Недоступно в portable-версии' };
    if (manager && manager.running && manager.currentConfig) {
      saveConfig({
        wasConnected: true,
        lastRoom: manager.currentConfig.networkName,
        lastSecret: manager.currentConfig.networkSecret || '',
        lastIsHost: Boolean(manager.currentConfig.isHost)
      });
    }
    isQuitting = true;
    if (manager) manager.stop();
    autoUpdater.quitAndInstall(false, true);
    return { ok: true };
  });

  createTray();
  createWindow();

  ensureWindowsLanFirewall().catch(() => {});

  const startupCfg = loadConfig();
  if (startupCfg.wasConnected && startupCfg.lastRoom && manager.resolveBinaries().installed) {
    try {
      manager.start({
        hostname: startupCfg.nickname,
        networkName: startupCfg.lastRoom,
        networkSecret: startupCfg.lastSecret,
        peers: startupCfg.relayPeers,
        latencyFirst: startupCfg.latencyFirst !== false,
        isHost: Boolean(startupCfg.lastIsHost),
        ipv4: `10.126.126.${startupCfg.ipOctet}`
      });
    } catch (_) {}
  }

  if (app.isPackaged && autoUpdater) {
    setTimeout(() => {
      autoUpdater.checkForUpdates().catch(() => {});
    }, 3000);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((err) => {
  dialog.showErrorBox('GachiGloryHole — Ошибка инициализации', err && err.stack ? err.stack : String(err));
});

app.on('before-quit', () => {
  isQuitting = true;
  if (manager) manager.stop();
});

app.on('window-all-closed', () => {
  if (isQuitting) {
    if (manager) manager.stop();
    if (process.platform !== 'darwin') app.quit();
  }
});
