const { app, BrowserWindow, ipcMain, clipboard, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { EasyTierManager } = require('./easytier');
const { downloadEasyTier } = require('./downloader');

app.commandLine.appendSwitch('no-sandbox');

const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
let autoUpdater = null;
if (!isPortable) {
  try {
    autoUpdater = require('electron-updater').autoUpdater;
  } catch (err) {
    console.warn('electron-updater unavailable:', err.message);
  }
}

process.on('uncaughtException', (err) => {
  try {
    dialog.showErrorBox('GachiGloryHole — Ошибка запуска', err && err.stack ? err.stack : String(err));
  } catch (_) {}
});

let mainWindow = null;
let manager = null;

function getConfigPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function getDefaultConfig() {
  return {
    nickname: os.userInfo().username || 'Player',
    lastRoom: '',
    lastSecret: '',
    relayPeers: ['tcp://public.easytier.top:11010'],
    latencyFirst: true,
    savedRooms: []
  };
}

function loadConfig() {
  const cfgPath = getConfigPath();
  try {
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      return { ...getDefaultConfig(), ...parsed };
    }
  } catch (_) {}
  return getDefaultConfig();
}

function saveConfig(partial) {
  const current = loadConfig();
  const next = { ...current, ...partial };
  const cfgPath = getConfigPath();
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1020,
    height: 700,
    minWidth: 860,
    minHeight: 600,
    backgroundColor: '#0d0f17',
    title: 'GachiGloryHole',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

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
      manager.start(payload);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('engine:disconnect', async () => {
    manager.stop();
    return { ok: true };
  });

  ipcMain.handle('config:load', () => loadConfig());
  ipcMain.handle('config:save', (_event, partial) => saveConfig(partial));

  ipcMain.handle('app:copy', (_event, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('app:paste', () => clipboard.readText() || '');

  ipcMain.handle('app:get-version', () => app.getVersion());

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
    if (manager) manager.stop();
    autoUpdater.quitAndInstall();
    return { ok: true };
  });

  createWindow();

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
  if (manager) manager.stop();
});

app.on('window-all-closed', () => {
  if (manager) manager.stop();
  if (process.platform !== 'darwin') app.quit();
});
