// Java：自动检测本机 Java，或按版本需求从 Mojang 官方运行时（经 BMCLAPI 镜像）下载
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('./config');
const dl = require('./download');

const RUNTIME_ALL = 'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';
const isWin = process.platform === 'win32';
const exeName = isWin ? 'java.exe' : 'java';

function runtimePlatform() {
  const a = process.arch;
  if (isWin) return a === 'arm64' ? 'windows-arm64' : a === 'ia32' ? 'windows-x86' : 'windows-x64';
  if (process.platform === 'darwin') return a === 'arm64' ? 'mac-os-arm64' : 'mac-os';
  return a === 'ia32' ? 'linux-i386' : 'linux';
}

function probe(javaExe) {
  return new Promise(resolve => {
    execFile(javaExe, ['-version'], { timeout: 8000, windowsHide: true }, (err, stdout, stderr) => {
      if (err && !stderr) return resolve(null);
      const out = String(stderr || stdout);
      const m = out.match(/version "([^"]+)"/);
      if (!m) return resolve(null);
      const v = m[1];
      const major = v.startsWith('1.') ? parseInt(v.split('.')[1]) : parseInt(v);
      resolve({ path: javaExe, version: v, major, is64: /64-Bit/i.test(out) });
    });
  });
}

function candidateDirs() {
  const dirs = new Set();
  if (process.env.JAVA_HOME) dirs.add(process.env.JAVA_HOME);
  const roots = isWin
    ? ['C:\\Program Files\\Java', 'C:\\Program Files\\Eclipse Adoptium', 'C:\\Program Files\\Zulu', 'C:\\Program Files\\Microsoft', 'C:\\Program Files\\BellSoft', 'C:\\Program Files (x86)\\Java',
       path.join(process.env.APPDATA || '', '.minecraft', 'runtime'), path.join(process.env.LOCALAPPDATA || '', 'Packages', 'Microsoft.4297127D64EC6_8wekyb3d8bbwe', 'LocalCache', 'Local', 'runtime')]
    : process.platform === 'darwin' ? ['/Library/Java/JavaVirtualMachines'] : ['/usr/lib/jvm', '/opt/java'];
  roots.push(config.gamePaths().runtime);
  for (const r of roots) {
    try { for (const d of fs.readdirSync(r)) dirs.add(path.join(r, d)); } catch {}
  }
  return [...dirs];
}

function findExeUnder(dir, depth = 4) {
  const found = [];
  (function walk(d, n) {
    if (n < 0) return;
    let entries; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isFile() && e.name === exeName && path.basename(d) === 'bin') found.push(full);
      else if (e.isDirectory()) walk(full, n - 1);
    }
  })(dir, depth);
  return found;
}

async function detectAll() {
  const exes = new Set();
  for (const d of candidateDirs()) findExeUnder(d).forEach(e => exes.add(e));
  for (const p of (process.env.PATH || '').split(path.delimiter)) {
    const e = path.join(p, exeName); if (fs.existsSync(e)) exes.add(e);
  }
  const results = (await Promise.all([...exes].map(probe))).filter(Boolean);
  const uniq = new Map(results.map(r => [fs.realpathSync(r.path), r]));
  return [...uniq.values()].sort((a, b) => b.major - a.major);
}

/** 按版本 json 的 javaVersion 选择合适的 Java，没有就下载 */
async function ensureJava(json, onProgress = () => {}, opts = {}) {
  const cfg = config.load();
  if (opts.compat) return ensureLegacyJava(onProgress, opts.bits32);
  const need = (json.javaVersion && json.javaVersion.majorVersion) || 8;
  const component = (json.javaVersion && json.javaVersion.component) || 'jre-legacy';
  if (cfg.javaPath && fs.existsSync(cfg.javaPath)) return cfg.javaPath;
  // 已下载好的 Mojang 运行时 / Temurin：直接用，不再联网拉清单、不再扫描全盘
  const ready = readyRuntime(component, need);
  if (ready) return ready;
  const all = await detectAllCached();
  // 优先完全匹配主版本；Java 17+ 的游戏允许更高版本
  const exact = all.find(j => j.major === need && j.is64 !== false);
  if (exact) return exact.path;
  if (need >= 17) { const higher = all.find(j => j.major >= need && j.major <= 25); if (higher) return higher.path; }
  return downloadRuntime(component, onProgress);
}

// 扫描结果缓存 10 分钟（扫描要启动每个 java -version，较慢）
let detectCache = null;
async function detectAllCached() {
  if (detectCache && Date.now() - detectCache.t < 600000) return detectCache.list;
  const list = await detectAll();
  detectCache = { t: Date.now(), list };
  return list;
}
function readyRuntime(component, major) {
  const rt = config.gamePaths().runtime;
  for (const dir of [path.join(rt, component), path.join(rt, 'temurin-' + major)]) {
    if (!fs.existsSync(path.join(dir, '.hlomc-complete'))) continue;
    const exe = findExeUnder(dir, 6)[0];
    if (exe) return exe;
  }
  return null;
}

/**
 * hlo 适配器：远古版本统一用 Java 8；Windows 上可用 32 位 Java 8（Mojang 官方 windows-x86 jre-legacy）
 * 不用用户全局指定的 Java（多半是新版 Java，会让老版本直接崩溃）
 */
async function ensureLegacyJava(onProgress, bits32) {
  const want32 = bits32 && isWin;
  const dirName = want32 ? 'jre-legacy-x86' : 'jre-legacy';
  const dir = path.join(config.gamePaths().runtime, dirName);
  if (fs.existsSync(path.join(dir, '.hlomc-complete'))) { const e = findExeUnder(dir, 6)[0]; if (e) return e; }
  const all = await detectAllCached();
  const hit = all.find(j => j.major === 8 && (want32 ? j.is64 === false : j.is64 !== false));
  if (hit) return hit.path;
  if (want32) return downloadRuntime('jre-legacy', onProgress, 'windows-x86', dirName);
  return ensureJava({ javaVersion: { majorVersion: 8, component: 'jre-legacy' } }, onProgress);
}

async function downloadRuntime(component, onProgress = () => {}, platform, dirName) {
  const all = await dl.getJSON(RUNTIME_ALL);
  const plat = all[platform || runtimePlatform()] || {};
  const entry = (plat[component] || [])[0];
  if (!entry || (process.platform === 'linux' && process.arch === 'arm64')) return downloadAdoptium(COMPONENT_MAJOR[component] || 17, onProgress);
  onProgress('java-manifest');
  const manifest = await dl.getJSON(entry.manifest.url);
  const base = path.join(config.gamePaths().runtime, dirName || component);
  const tasks = [], execs = [];
  for (const [rel, f] of Object.entries(manifest.files)) {
    const full = path.join(base, rel);
    if (f.type === 'directory') { fs.mkdirSync(full, { recursive: true }); continue; }
    if (f.type === 'file' && f.downloads && f.downloads.raw) {
      tasks.push({ url: f.downloads.raw.url, path: full, sha1: f.downloads.raw.sha1, size: f.downloads.raw.size });
      if (f.executable) execs.push(full);
    }
  }
  await dl.downloadAll(tasks, p => onProgress('java', p));
  for (const e of execs) { try { fs.chmodSync(e, 0o755); } catch {} }
  const exe = findExeUnder(base, 6)[0];
  if (!exe) throw new Error('Java 下载完成但未找到可执行文件');
  fs.writeFileSync(path.join(base, '.hlomc-complete'), entry.version ? entry.version.name : '1');
  detectCache = null;
  return exe;
}

const COMPONENT_MAJOR = { 'jre-legacy': 8, 'java-runtime-alpha': 16, 'java-runtime-beta': 17, 'java-runtime-gamma': 17, 'java-runtime-delta': 21, 'java-runtime-epsilon': 25 };

/** 备用：Mojang 不提供的平台（如 Linux ARM），从 Adoptium(Temurin) 下载 JRE */
async function downloadAdoptium(major, onProgress = () => {}) {
  const osMap = { win32: 'windows', darwin: 'mac', linux: 'linux' };
  const archMap = { x64: 'x64', arm64: 'aarch64', ia32: 'x32' };
  const url = `https://api.adoptium.net/v3/binary/latest/${major}/ga/${osMap[process.platform]}/${archMap[process.arch] || 'x64'}/jre/hotspot/normal/eclipse`;
  const dir = path.join(config.gamePaths().runtime, 'temurin-' + major);
  const existing = findExeUnder(dir, 6)[0];
  if (existing) return existing;
  const archive = path.join(config.gamePaths().temp, `temurin-${major}${isWin ? '.zip' : '.tar.gz'}`);
  onProgress('java', { done: 0, total: 1, current: path.basename(archive) });
  await dl.downloadFile({ url, path: archive });
  fs.mkdirSync(dir, { recursive: true });
  if (isWin) new (require('adm-zip'))(archive).extractAllTo(dir, true);
  else await new Promise((res, rej) => execFile('tar', ['-xzf', archive, '-C', dir], e => e ? rej(e) : res()));
  onProgress('java', { done: 1, total: 1, current: path.basename(archive) });
  const exe = findExeUnder(dir, 6)[0];
  if (!exe) throw new Error('Java 解压后未找到可执行文件');
  fs.writeFileSync(path.join(dir, '.hlomc-complete'), String(major));
  fs.rmSync(archive, { force: true });
  return exe;
}

/** Windows 下用 javaw 启动游戏（不弹黑框） */
function toJavaw(exe) {
  if (!isWin) return exe;
  const w = exe.replace(/java\.exe$/i, 'javaw.exe');
  return fs.existsSync(w) ? w : exe;
}

module.exports = { detectAll, ensureJava, downloadRuntime, downloadAdoptium, probe, toJavaw };
