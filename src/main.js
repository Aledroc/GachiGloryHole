const { app, BrowserWindow, ipcMain, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { EasyTierManager } = require('./easytier');
const { downloadEasyTier } = require('./downloader');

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

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  if (manager) manager.stop();
});

app.on('window-all-closed', () => {
  if (manager) manager.stop();
  if (process.platform !== 'darwin') app.quit();
});
