const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const AdmZip = require('adm-zip');

const RELEASES_API = 'https://api.github.com/repos/EasyTier/EasyTier/releases/latest';
const USER_AGENT = 'GachiGloryHole/1.0.0';

function getPlatformKey() {
  return `${process.platform}-${process.arch}`;
}

function getAssetPattern() {
  const platform = process.platform;
  const arch = process.arch;

  if (platform === 'win32' && arch === 'x64') {
    return /^easytier-windows-x86_64-.*\.zip$/i;
  }
  if (platform === 'linux' && arch === 'x64') {
    return /^easytier-linux-x86_64-.*\.zip$/i;
  }
  if (platform === 'linux' && arch === 'arm64') {
    return /^easytier-linux-aarch64-.*\.zip$/i;
  }
  if (platform === 'darwin' && arch === 'arm64') {
    return /^easytier-macos-aarch64-.*\.zip$/i;
  }
  if (platform === 'darwin' && arch === 'x64') {
    return /^easytier-macos-x86_64-.*\.zip$/i;
  }
  throw new Error(`Unsupported platform/architecture: ${platform}-${arch}`);
}

function getRequiredFiles() {
  if (process.platform === 'win32') {
    return ['easytier-core.exe', 'easytier-cli.exe', 'wintun.dll'];
  }
  return ['easytier-core', 'easytier-cli'];
}

function httpsGetJson(url) {
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' };
    if (process.env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }
    const req = https.get(url, { headers }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(httpsGetJson(res.headers.location));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`GitHub API returned HTTP ${res.statusCode}`));
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (err) {
          reject(new Error(`Failed to parse GitHub API JSON: ${err.message}`));
        }
      });
    });
    req.on('error', reject);
  });
}

function downloadFile(url, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': USER_AGENT } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(downloadFile(res.headers.location, destPath, onProgress));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Download failed with HTTP ${res.statusCode}`));
      }

      const totalBytes = parseInt(res.headers['content-length'] || '0', 10);
      let downloadedBytes = 0;
      const file = fs.createWriteStream(destPath);

      res.on('data', (chunk) => {
        downloadedBytes += chunk.length;
        if (onProgress && totalBytes > 0) {
          onProgress({
            stage: 'downloading',
            percent: Math.round((downloadedBytes / totalBytes) * 100),
            downloadedBytes,
            totalBytes
          });
        }
      });

      res.pipe(file);
      file.on('finish', () => {
        file.close(() => resolve(destPath));
      });
      file.on('error', (err) => {
        fs.unlink(destPath, () => {});
        reject(err);
      });
    });
    req.on('error', reject);
  });
}

async function downloadEasyTier(targetDir, onProgress = () => {}) {
  const pattern = getAssetPattern();
  onProgress({ stage: 'checking', percent: 0, message: 'Поиск последнего релиза EasyTier...' });

  const release = await httpsGetJson(RELEASES_API);
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const asset = assets.find((a) => pattern.test(a.name));

  if (!asset) {
    throw new Error(
      `No matching EasyTier asset found in release ${release.tag_name || 'unknown'} for ${getPlatformKey()}`
    );
  }

  const tempZip = path.join(os.tmpdir(), `easytier-${Date.now()}.zip`);
  onProgress({
    stage: 'downloading',
    percent: 0,
    message: `Загрузка ${asset.name}...`
  });

  try {
    await downloadFile(asset.browser_download_url, tempZip, (p) => {
      onProgress({
        ...p,
        message: `Загрузка ${asset.name} (${p.percent}%)...`
      });
    });

    onProgress({ stage: 'extracting', percent: 95, message: 'Распаковка файлов EasyTier...' });
    fs.mkdirSync(targetDir, { recursive: true });

    const zip = new AdmZip(tempZip);
    const wanted = new Set(getRequiredFiles().map((f) => f.toLowerCase()));
    const extracted = [];

    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      const baseName = path.basename(entry.entryName);
      if (wanted.has(baseName.toLowerCase())) {
        const outPath = path.join(targetDir, baseName);
        fs.writeFileSync(outPath, entry.getData());
        if (process.platform !== 'win32' && (baseName === 'easytier-core' || baseName === 'easytier-cli')) {
          fs.chmodSync(outPath, 0o755);
        }
        extracted.push(outPath);
      }
    }

    if (!extracted.some((f) => path.basename(f).toLowerCase().startsWith('easytier-core'))) {
      throw new Error('easytier-core was not found inside the downloaded archive');
    }

    onProgress({
      stage: 'done',
      percent: 100,
      version: release.tag_name || 'latest',
      message: `EasyTier ${release.tag_name || ''} готов!`,
      files: extracted
    });

    return {
      version: release.tag_name || 'latest',
      asset: asset.name,
      targetDir,
      files: extracted
    };
  } finally {
    if (fs.existsSync(tempZip)) {
      fs.unlinkSync(tempZip);
    }
  }
}

module.exports = {
  downloadEasyTier,
  getPlatformKey,
  getRequiredFiles
};
