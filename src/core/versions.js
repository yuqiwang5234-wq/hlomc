// 游戏本体：版本列表、安装（客户端 / 依赖库 / 资源 / natives）、版本 json 合并
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const config = require('./config');
const dl = require('./download');
const { allowed, mavenPath, osName, archName } = require('./rules');

const MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';

async function listRemote() {
  return dl.getJSON(MANIFEST); // { latest:{release,snapshot}, versions:[{id,type,url,releaseTime,sha1}] }
}

function readVersionJson(id) {
  const p = config.gamePaths();
  const file = path.join(p.versions, id, id + '.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function listInstalled() {
  const p = config.gamePaths();
  if (!fs.existsSync(p.versions)) return [];
  return fs.readdirSync(p.versions).filter(id => fs.existsSync(path.join(p.versions, id, id + '.json'))).map(id => {
    let json = {};
    try { json = readVersionJson(id); } catch {}
    return { id, type: json.type || 'release', inheritsFrom: json.inheritsFrom || null, loader: detectLoader(json), time: json.releaseTime || '', compat: !!(json.hlomc && json.hlomc.compat) };
  });
}

function detectLoader(json) {
  const libs = (json.libraries || []).map(l => l.name || '').join(' ');
  if (/net\.neoforged/.test(libs)) return 'neoforge';
  if (/net\.minecraftforge/.test(libs) || /forge/i.test(json.id || '')) return 'forge';
  if (/org\.quiltmc:quilt-loader/.test(libs)) return 'quilt';
  if (/net\.fabricmc:fabric-loader/.test(libs)) return 'fabric';
  return 'vanilla';
}

/** 合并 inheritsFrom（Fabric / Forge 等加载器的版本） */
function resolveVersion(id) {
  const json = readVersionJson(id);
  if (!json.inheritsFrom) return json;
  const parent = resolveVersion(json.inheritsFrom);
  const merged = { ...parent, ...json };
  merged.libraries = [...(json.libraries || []), ...(parent.libraries || [])];
  merged.jar = json.jar || parent.jar || parent.id;
  merged.assetIndex = json.assetIndex || parent.assetIndex;
  merged.assets = json.assets || parent.assets;
  merged.downloads = json.downloads || parent.downloads;
  merged.javaVersion = json.javaVersion || parent.javaVersion;
  if (parent.arguments || json.arguments) {
    merged.arguments = {
      game: [...((parent.arguments || {}).game || []), ...((json.arguments || {}).game || [])],
      jvm: [...((parent.arguments || {}).jvm || []), ...((json.arguments || {}).jvm || [])]
    };
  }
  if (json.minecraftArguments) merged.minecraftArguments = json.minecraftArguments;
  // 依赖库去重：同 group:artifact(:classifier) 保留子版本的
  const seen = new Set();
  merged.libraries = merged.libraries.filter(l => {
    const parts = (l.name || '').split(':');
    const key = parts[0] + ':' + parts[1] + (parts[3] ? ':' + parts[3] : '') + (l.natives ? ':n' : '');
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  return merged;
}

function nativeClassifier(lib) {
  if (!lib.natives) return null;
  const key = lib.natives[osName()];
  if (!key) return null;
  return key.replace('${arch}', archName() === 'x64' || archName() === 'arm64' ? '64' : '32');
}

function isNativeLib(lib) {
  return !!lib.natives || /:natives-/.test(lib.name || '');
}

// 新版（1.19+）原生库按架构拆成多个 jar：natives-windows（x64）、natives-windows-x86、natives-windows-arm64……
// 版本 json 只按系统筛选，不按架构筛选，必须由启动器自己挑出本机架构那一个。
// 之前把三个都解压到同一个目录，32 位的 lwjgl.dll 覆盖了 64 位的，导致游戏在创建窗口前崩溃。
function nativeArchSuffix() {
  switch (require('./rules').arch()) { case 'ia32': return 'x86'; case 'arm64': return 'arm64'; case 'arm': return 'arm32'; default: return ''; }
}
function splitNativeName(name) {
  const m = (name || '').match(/^([^:]+:[^:]+):[^:]+:natives-([a-z]+)(?:-([a-z0-9]+))?$/);
  return m ? { key: m[1] + ':' + m[2], suffix: m[3] || '' } : null;
}
function pickNativeArch(libs) {
  const want = nativeArchSuffix();
  const have = new Map();
  for (const l of libs) { const n = splitNativeName(l.name); if (n) { if (!have.has(n.key)) have.set(n.key, new Set()); have.get(n.key).add(n.suffix); } }
  const out = [];
  for (const l of libs) {
    const n = splitNativeName(l.name);
    if (!n) { out.push(l); continue; }
    const set = have.get(n.key);
    if (set.has(want)) { if (n.suffix === want) out.push(l); continue; }
    if (n.suffix !== '') continue;
    // 版本 json 没有本机架构的包（如 Linux ARM64）：LWJGL 3.3+ 从 Maven Central 补上对应架构
    const parts = l.name.split(':');
    if (want && parts[0] === 'org.lwjgl' && /^3\.(3|[4-9])/.test(parts[2])) {
      const name = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3]}-${want}`;
      out.push({ name, url: 'https://repo1.maven.org/maven2/', hlomcOptional: true }); // Mojang 自编版本 Maven 上可能没有，下载失败不阻止启动
    } else out.push(l);
  }
  return out;
}

/** 把依赖库转换为下载任务与 classpath */
function libraryTasks(json) {
  const p = config.gamePaths();
  const tasks = [], classpath = [], natives = [];
  const libsForOs = (json.libraries || []).filter(lib => allowed(lib.rules));
  for (const lib of pickNativeArch(libsForOs)) {
    const art = lib.downloads && lib.downloads.artifact;
    const cls = nativeClassifier(lib);
    if (cls) {
      const info = lib.downloads && lib.downloads.classifiers && lib.downloads.classifiers[cls];
      const rel = info ? info.path : mavenPath(lib.name + ':' + cls);
      const url = info ? info.url : (lib.url || 'https://libraries.minecraft.net/') + rel;
      const file = path.join(p.libraries, rel);
      tasks.push({ url, path: file, sha1: info && info.sha1, size: info && info.size });
      natives.push(file);
      if (!art) continue;
    }
    if (art && art.url === '') { classpath.push(path.join(p.libraries, art.path)); continue; } // Forge 本地生成的库
    const rel = art ? art.path : mavenPath(lib.name);
    const base = lib.url || 'https://libraries.minecraft.net/';
    const url = art && art.url ? art.url : base.replace(/\/?$/, '/') + rel;
    const file = path.join(p.libraries, rel);
    tasks.push({ url, path: file, sha1: art && art.sha1, size: art && art.size, optional: !!lib.hlomcOptional });
    if (/:natives-/.test(lib.name || '')) natives.push(file);
    classpath.push(file); // 与官方启动器一致，原生库 jar 也放进 classpath，LWJGL 可作为后备从中加载
  }
  return { tasks, classpath, natives };
}

async function assetTasks(json) {
  const p = config.gamePaths();
  const idx = json.assetIndex;
  if (!idx) return [];
  const idxFile = path.join(p.assets, 'indexes', idx.id + '.json');
  await dl.downloadFile({ url: idx.url, path: idxFile, sha1: idx.sha1 });
  const index = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
  const tasks = [];
  for (const [name, o] of Object.entries(index.objects)) {
    const h = o.hash, sub = h.slice(0, 2);
    const target = index.map_to_resources ? path.join(p.root, 'resources', name)
      : index.virtual ? path.join(p.assets, 'virtual', idx.id, name)
      : path.join(p.assets, 'objects', sub, h);
    tasks.push({ url: `https://resources.download.minecraft.net/${sub}/${h}`, path: target, sha1: h, size: o.size });
  }
  return tasks;
}

/**
 * 安装原版
 * @param {string} id 版本号
 * @param {(stage:string, p?:object)=>void} onProgress
 */
async function installVanilla(id, onProgress = () => {}, customName) {
  const p = config.gamePaths();
  const name = customName || id;
  const manifest = await listRemote();
  const v = manifest.versions.find(x => x.id === id);
  if (!v) throw new Error('找不到版本 ' + id);
  onProgress('json');
  const dir = path.join(p.versions, name);
  const jsonFile = path.join(dir, name + '.json');
  await dl.downloadFile({ url: v.url, path: jsonFile, sha1: name === id ? v.sha1 : undefined });
  const json = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
  if (name !== id) { json.id = name; fs.writeFileSync(jsonFile, JSON.stringify(json, null, 2)); }
  await completeFiles(name, onProgress);
  return name;
}

/** 确保继承链上的原版 json 都在（例如用户删掉了 26.1.2 原版，Fabric 版本仍依赖它），缺了就自动补回 */
async function ensureParents(id, onProgress = () => {}) {
  const p = config.gamePaths();
  const own = path.join(p.versions, id, id + '.json');
  if (!fs.existsSync(own)) throw new Error('版本文件不存在：' + own);
  let cur = readVersionJson(id);
  const seen = new Set([id]);
  while (cur.inheritsFrom && !seen.has(cur.inheritsFrom)) {
    const pid = cur.inheritsFrom;
    seen.add(pid);
    const file = path.join(p.versions, pid, pid + '.json');
    if (!fs.existsSync(file)) {
      onProgress('json');
      const manifest = await listRemote();
      const v = manifest.versions.find(x => x.id === pid);
      if (!v) throw new Error(`此版本依赖的原版 ${pid} 已被删除，且官方列表中找不到它`);
      await dl.downloadFile({ url: v.url, path: file, sha1: v.sha1 });
    }
    cur = readVersionJson(pid);
  }
}

/** 补全某个版本的全部文件（启动前也会调用，相当于 PCL2 的“文件补全”） */
async function completeFiles(id, onProgress = () => {}) {
  const p = config.gamePaths();
  await ensureParents(id, onProgress);
  const json = resolveVersion(id);
  const tasks = [];
  const client = json.downloads && json.downloads.client;
  const jarId = json.jar || id;
  if (client) tasks.push({ url: client.url, path: path.join(p.versions, jarId, jarId + '.jar'), sha1: client.sha1, size: client.size });
  tasks.push(...libraryTasks(json).tasks);
  if (json.logging && json.logging.client && json.logging.client.file) {
    const f = json.logging.client.file;
    tasks.push({ url: f.url, path: path.join(p.assets, 'log_configs', f.id), sha1: f.sha1, size: f.size });
  }
  onProgress('assets-index');
  tasks.push(...(await assetTasks(json)));
  // 去重
  const uniq = [...new Map(tasks.map(t => [t.path, t])).values()];
  await dl.downloadAll(uniq, prog => onProgress('files', prog));
  onProgress('done');
}

function extractNatives(nativeJars, dir) {
  // 原生库没变就不重复解压（每次启动省几百毫秒到几秒）
  const stamp = JSON.stringify([require('./rules').arch(), ...nativeJars.map(j => { try { const st = fs.statSync(j); return j + '|' + st.size; } catch { return j + '|-'; } })]);
  const stampFile = path.join(dir, '.hlomc-natives');
  try { if (fs.readFileSync(stampFile, 'utf8') === stamp) return; } catch {}
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const jar of nativeJars) {
    if (!fs.existsSync(jar)) continue;
    const zip = new AdmZip(jar);
    for (const e of zip.getEntries()) {
      if (e.isDirectory || e.entryName.startsWith('META-INF')) continue;
      if (!/\.(dll|so|dylib|jnilib)$/i.test(e.entryName)) continue;
      // 一个 jar 内含多个架构目录时，只取本机架构
      const archDir = (e.entryName.match(/(?:^|\/)(x64|x86|arm64|arm32)\//) || [])[1];
      if (archDir && archDir !== ({ ia32: 'x86', arm64: 'arm64', arm: 'arm32' }[require('./rules').arch()] || 'x64')) continue;
      fs.writeFileSync(path.join(dir, path.basename(e.entryName)), e.getData());
    }
  }
  fs.writeFileSync(stampFile, stamp);
}

/** 版本隔离（与 PCL2 默认行为一致）：装了加载器或整合包的版本，使用 versions/<id>/ 作为游戏目录 */
function gameDirFor(id) {
  const p = config.gamePaths();
  try {
    const own = readVersionJson(id);
    if ((own.hlomc && own.hlomc.isolated) || own.inheritsFrom || detectLoader(own) !== 'vanilla') return path.join(p.versions, id);
  } catch {}
  return p.root;
}

function deleteVersion(id) {
  const p = config.gamePaths();
  fs.rmSync(path.join(p.versions, id), { recursive: true, force: true });
}

module.exports = { ensureParents, gameDirFor, listRemote, listInstalled, readVersionJson, resolveVersion, installVanilla, completeFiles, libraryTasks, extractNatives, deleteVersion, detectLoader };
