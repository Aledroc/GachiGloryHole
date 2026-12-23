const { spawn, execFile, execFileSync } = require('child_process');
const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { getPlatformKey } = require('./downloader');

class EasyTierManager extends EventEmitter {
  constructor(userDataPath) {
    super();
    this.userDataPath = userDataPath;
    this.process = null;
    this.pollTimer = null;
    this.running = false;
    this.connected = false;
    this.stopping = false;
    this.startedAt = Date.now();
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.currentConfig = null;
    this.lastStatus = this._emptyStatus();
  }

  _emptyStatus() {
    return {
      running: false,
      connected: false,
      localIp: '',
      hostname: '',
      peers: []
    };
  }

  _binNames() {
    const isWin = process.platform === 'win32';
    return {
      core: isWin ? 'easytier-core.exe' : 'easytier-core',
      cli: isWin ? 'easytier-cli.exe' : 'easytier-cli'
    };
  }

  resolveBinaries() {
    const { core, cli } = this._binNames();
    const platformKey = getPlatformKey();
    const candidates = [
      path.join(this.userDataPath, 'bin'),
      path.join(process.resourcesPath || '', 'bin', platformKey),
      path.join(process.resourcesPath || '', 'bin'),
      path.join(__dirname, '..', 'bin', platformKey),
      path.join(__dirname, '..', 'bin')
    ];

    for (const dir of candidates) {
      if (!dir) continue;
      const corePath = path.join(dir, core);
      const cliPath = path.join(dir, cli);
      if (fs.existsSync(corePath)) {
        return {
          installed: true,
          dir,
          corePath,
          cliPath: fs.existsSync(cliPath) ? cliPath : null
        };
      }
    }

    return {
      installed: false,
      dir: path.join(this.userDataPath, 'bin'),
      corePath: null,
      cliPath: null
    };
  }

  _sanitizeHostname(name) {
    const cleaned = String(name || '')
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32);
    return cleaned || os.hostname().slice(0, 32) || 'player';
  }

  start(config) {
    if (this.process) {
      throw new Error('EasyTier уже запущен');
    }

    const bins = this.resolveBinaries();
    if (!bins.installed || !bins.corePath) {
      throw new Error('EasyTier не установлен. Нажмите «Скачать EasyTier».');
    }

    const networkName = String(config.networkName || '').trim();
    const networkSecret = String(config.networkSecret || '').trim();
    if (!networkName) {
      throw new Error('Укажите название комнаты');
    }

    const hostname = this._sanitizeHostname(config.hostname);
    const peers = Array.isArray(config.peers) && config.peers.length > 0
      ? config.peers.map((p) => String(p).trim()).filter(Boolean)
      : ['tcp://225284.xyz:11010', 'tcp://easytier.weiai.org.cn:11010', 'tcp://et1.fuis.top:11010', 'tcp://183.230.36.171:11010'];

    const args = [
      '--network-name', networkName,
      '--network-secret', networkSecret,
      '--hostname', hostname
    ];

    const ipv4 = config.ipv4 || `10.126.126.${2 + Math.floor(Math.random() * 248)}`;
    args.push('--ipv4', ipv4);

    for (const peer of peers) {
      args.push('--peers', peer);
    }

    if (config.latencyFirst) {
      args.push('--latency-first');
    }

    args.push('-l', 'tcp://0.0.0.0:0', '-l', 'udp://0.0.0.0:0');

    this.currentConfig = { ...config, networkName, hostname, peers, ipv4 };
    this._emitLog('info', `Запуск: easytier-core --network-name "${networkName}" --ipv4 ${ipv4} --hostname "${hostname}"`);

    try {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/F', '/IM', 'easytier-core.exe'], { windowsHide: true, stdio: 'ignore' });
      } else {
        execFileSync('pkill', ['-9', '-x', 'easytier-core'], { stdio: 'ignore' });
      }
    } catch (_) {}

    const child = spawn(bins.corePath, args, {
      cwd: bins.dir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    this.process = child;
    this.running = true;
    this.connected = false;
    this.stopping = false;
    this.startedAt = Date.now();
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.lastStatus = {
      ...this._emptyStatus(),
      running: true,
      roomName: networkName,
      hostname
    };
    this.emit('status-update', this.lastStatus);

    const handleOutput = (level, chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) this._emitLog(level, trimmed);
      }
      if (text.includes('Failed to create adapter')) {
        this.lastStatus = {
          ...this.lastStatus,
          lastError: 'Нет прав для создания сетевого адаптера WinTun. Нажмите «Перезапустить от имени админа» вверху окна.'
        };
        this.emit('status-update', this.lastStatus);
      }
    };

    child.stdout.on('data', (chunk) => handleOutput('info', chunk));
    child.stderr.on('data', (chunk) => handleOutput('warn', chunk));

    child.on('error', (err) => {
      if (this.process !== child) return;
      const msg = `Ошибка запуска EasyTier: ${err.message}`;
      this._emitLog('error', msg);
      this._cleanup(msg);
    });

    child.on('exit', (code, signal) => {
      if (this.process !== child) return;
      const wasStopping = this.stopping;
      const savedConfig = this.currentConfig;
      const uptimeMs = Date.now() - (this.startedAt || 0);
      this._emitLog('info', `EasyTier остановлен (code=${code}, signal=${signal || 'none'})`);
      if (!wasStopping && code !== 0) {
        this._cleanup(`EasyTier завершился с ошибкой (код ${code}). Проверьте права администратора и логи.`);
      } else {
        this._cleanup('');
      }
      if (!wasStopping && uptimeMs > 5000 && savedConfig) {
        this._emitLog('warn', 'Соединение оборвалось — автопереподключение через 3 сек...');
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          if (!this.running && !this.stopping) {
            try { this.start(savedConfig); } catch (_) {}
          }
        }, 3000);
      }
    });

    if (bins.cliPath) {
      this.pollTimer = setInterval(() => this._pollStatus(bins.cliPath), 2000);
      setTimeout(() => this._pollStatus(bins.cliPath), 1200);
    }
  }

  _emitLog(level, message) {
    this.emit('log', {
      ts: new Date().toLocaleTimeString('ru-RU'),
      level,
      message
    });
  }

  _execCli(cliPath, args) {
    return new Promise((resolve) => {
      execFile(cliPath, args, { windowsHide: true, timeout: 3000 }, (err, stdout) => {
        if (err) return resolve(null);
        resolve(stdout || '');
      });
    });
  }

  async _pollStatus(cliPath) {
    if (!this.running) return;

    const [nodeRaw, peerRaw] = await Promise.all([
      this._execCli(cliPath, ['-o', 'json', 'node']),
      this._execCli(cliPath, ['-o', 'json', 'peer'])
    ]);

    let localIp = this.lastStatus.localIp;
    let hostname = this.lastStatus.hostname;
    let peerId = null;
    let peers = [];

    if (nodeRaw) {
      try {
        const node = JSON.parse(nodeRaw);
        peerId = node.peer_id || null;
        localIp = node.ipv4_addr || (node.virtual_ipv4 && node.virtual_ipv4.address) || localIp;
        if (localIp && typeof localIp === 'object') {
          localIp = localIp.address || '';
        }
        if (node.hostname) hostname = node.hostname;
      } catch (_) {
        // Ignore parse failure, fallback below
      }
    }

    if (peerRaw) {
      try {
        const list = JSON.parse(peerRaw);
        const arr = Array.isArray(list) ? list : (Array.isArray(list.peers) ? list.peers : []);
        peers = arr.map((p) => {
          const ipv4 = typeof p.ipv4 === 'string'
            ? p.ipv4.split('/')[0]
            : (p.ipv4 && p.ipv4.address ? p.ipv4.address : '');
          const cost = String(p.cost || p.route_cost || '');
          const isLocal = cost.toLowerCase().includes('local');
          return {
            hostname: p.hostname || 'Unknown',
            ipv4,
            latencyMs: typeof p.lat_ms === 'number' ? p.lat_ms : (parseFloat(p.lat_ms) || 0),
            tunnelProto: p.tunnel_proto || '',
            cost: isLocal ? 'LOCAL' : (cost || 'P2P'),
            rxBytes: Number(p.rx_bytes) || 0,
            txBytes: Number(p.tx_bytes) || 0,
            isLocal
          };
        });
      } catch (_) {
        // Ignore parse failure
      }
    }

    // Fallback: if JSON output returned nothing, try parsing plain table
    if (!localIp && !nodeRaw) {
      const tableNode = await this._execCli(cliPath, ['node']);
      if (tableNode) {
        const ipMatch = tableNode.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\/\d+/);
        if (ipMatch) localIp = ipMatch[1];
      }
    }

    const cleanLocalIp = typeof localIp === 'string' ? localIp.split('/')[0] : '';
    const remoteCount = peers.filter((p) => !p.isLocal).length;
    const connected = Boolean(cleanLocalIp && remoteCount > 0);

    const visiblePeers = peers.filter((p) => {
      if (p.isLocal) return true;
      if (p.hostname && p.hostname.startsWith('PublicServer_')) return false;
      if (!p.ipv4) return false;
      return true;
    });

    this.connected = connected;
    this.lastStatus = {
      running: this.running,
      connected,
      roomName: this.currentConfig ? this.currentConfig.networkName : '',
      localIp: cleanLocalIp,
      hostname,
      peers: visiblePeers
    };
    this.emit('status-update', this.lastStatus);
  }

  stop() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    const child = this.process;
    if (!child) {
      this._cleanup();
      return;
    }

    this.stopping = true;
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { windowsHide: true });
      } else {
        child.kill('SIGTERM');
      }
    } catch (_) {
      try { child.kill(); } catch (__) {}
    }

    this._cleanup('');
  }

  _cleanup(lastError = '') {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.process = null;
    this.running = false;
    this.connected = false;
    this.stopping = false;
    this.startedAt = Date.now();
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.lastStatus = { ...this._emptyStatus(), lastError };
    this.emit('status-update', this.lastStatus);
  }
}

module.exports = { EasyTierManager };
