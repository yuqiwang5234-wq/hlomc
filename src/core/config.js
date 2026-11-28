// hlomc 配置与路径管理
const fs = require('fs');
const path = require('path');
const os = require('os');

function defaultDataDir() {
  const home = os.homedir();
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'hlomc');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'hlomc');
  return path.join(home, '.hlomc');
}

const DATA_DIR = process.env.HLOMC_DATA || defaultDataDir();
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

const DEFAULTS = {
  language: 'zh-CN',              // zh-CN | en-US
  gameDir: path.join(DATA_DIR, '.minecraft'),
  downloadSource: 'bmclapi',      // bmclapi | official （与 PCL2 相同：默认走 BMCLAPI 镜像）
  modSource: 'modrinth',          // modrinth | mcim （MCIM 为 Modrinth 国内镜像）
  maxMemoryMB: 4096,
  minMemoryMB: 512,
  javaPath: '',                   // 留空 = 自动选择
  jvmArgs: '',
  windowWidth: 854,
  windowHeight: 480,
  concurrency: 125,               // 下载线程数（1-125）
  accounts: [],                   // [{ name, uuid, type: 'offline' }]
  selectedAccount: -1,
  selectedVersion: '',
  playSplash: true
};

let cache = null;

function load() {
  if (cache) return cache;
  try {
    cache = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) };
    // 旧配置迁移：之前默认 16 线程，升级为 125
    if (!cache.migratedThreads) { if (cache.concurrency === 16) cache.concurrency = 125; cache.migratedThreads = true; }
  } catch {
    cache = { ...DEFAULTS };
  }
  return cache;
}

function save(patch = {}) {
  cache = { ...load(), ...patch };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cache, null, 2));
  return cache;
}

function gamePaths(cfg = load()) {
  const root = cfg.gameDir;
  return {
    root,
    versions: path.join(root, 'versions'),
    libraries: path.join(root, 'libraries'),
    assets: path.join(root, 'assets'),
    runtime: path.join(DATA_DIR, 'runtime'),
    temp: path.join(DATA_DIR, 'temp')
  };
}

module.exports = { DATA_DIR, load, save, gamePaths, DEFAULTS };
