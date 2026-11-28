// 模组加载器：Fabric / Quilt（直接写入版本 json）、Forge / NeoForge（调用官方安装器的无界面模式）
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const { mavenPath } = require('./rules');
const config = require('./config');
const dl = require('./download');
const versions = require('./versions');
const java = require('./java');

async function listLoaderVersions(loader, mc) {
  switch (loader) {
    case 'fabric': {
      const list = await dl.getJSON(`https://meta.fabricmc.net/v2/versions/loader/${mc}`);
      return list.map(x => ({ version: x.loader.version, stable: x.loader.stable }));
    }
    case 'quilt': {
      const list = await dl.getJSON(`https://meta.quiltmc.org/v3/versions/loader/${mc}`);
      return list.map(x => ({ version: x.loader.version, stable: !/beta|pre/.test(x.loader.version) }));
    }
    case 'forge': {
      // 优先 BMCLAPI，失败回落 Forge 官方 maven-metadata
      try {
        const list = await dl.getJSON(`https://bmclapi2.bangbang93.com/forge/minecraft/${mc}`, { noMirror: true, attempts: 2 });
        if (Array.isArray(list) && list.length) return list.sort((a, b) => b.build - a.build).map(x => ({ version: x.version, stable: true, branch: x.branch || null }));
      } catch {}
      const xml = await dl.getText('https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml', { noMirror: true });
      const vs = [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map(m => m[1]).filter(v => v.startsWith(mc + '-'));
      return vs.map(v => v.slice(mc.length + 1).replace(new RegExp('-' + mc.replace(/\./g, '\\.') + '$'), '')).sort(cmpVer).reverse().map(v => ({ version: v, stable: true }));
    }
    case 'neoforge': {
      // 优先 BMCLAPI（国内快），失败再查 NeoForge 官方 maven
      try {
        const list = await dl.getJSON(`https://bmclapi2.bangbang93.com/neoforge/list/${mc}`, { noMirror: true, attempts: 2 });
        if (Array.isArray(list) && list.length) {
          return list.map(x => x.version).sort(cmpVer).reverse().map(v => ({ version: v, stable: !/beta/.test(v) }));
        }
      } catch {}
      const r = await dl.getJSON('https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge', { noMirror: true });
      return r.versions.filter(v => neoToMc(v) === mc).sort(cmpVer).reverse().map(v => ({ version: v, stable: !/beta/.test(v) }));
    }
  }
  return [];
}

function cmpVer(a, b) {
  const pa = a.split(/[.-]/), pb = b.split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = parseInt(pa[i]) || 0, y = parseInt(pb[i]) || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

// NeoForge 版本号 -> MC 版本号：20.4.x -> 1.20.4，21.0.x -> 1.21，26.1.x -> 26.1
function neoToMc(v) {
  const [a, b] = v.split('.').map(Number);
  if (a >= 26) return `${a}.${b}`;
  return b === 0 ? `1.${a}` : `1.${a}.${b}`;
}

async function ensureVanilla(mc, onProgress) {
  const p = config.gamePaths();
  if (!fs.existsSync(path.join(p.versions, mc, mc + '.json'))) await versions.installVanilla(mc, onProgress);
}

function writeProfile(json, customName) {
  const p = config.gamePaths();
  const id = customName || json.id;
  json.id = id;
  const dir = path.join(p.versions, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(json, null, 2));
  return id;
}

function ensureLauncherProfiles() {
  const p = config.gamePaths();
  fs.mkdirSync(p.root, { recursive: true });
  const f = path.join(p.root, 'launcher_profiles.json');
  if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({ profiles: {}, selectedProfile: '', clientToken: '', authenticationDatabase: {} }, null, 2));
}

/**
 * 预下载：在运行 Forge/NeoForge 安装器之前，先用 BMCLAPI 多线程把它要的依赖库下好。
 * 安装器发现文件已存在且 SHA-1 正确就会跳过下载——这是“安装加载器卡住”的主要解法。
 */
async function predownloadInstallerLibs(installer, mc, onProgress) {
  const p = config.gamePaths();
  const zip = new AdmZip(installer);
  const libs = [];
  for (const name of ['install_profile.json', 'version.json']) {
    const entry = zip.getEntry(name);
    if (!entry) continue;
    const j = JSON.parse(entry.getData().toString('utf8'));
    libs.push(...(j.libraries || []));
    if (j.versionInfo && j.versionInfo.libraries) libs.push(...j.versionInfo.libraries); // 老格式
  }
  const tasks = [];
  for (const lib of libs) {
    const art = lib.downloads && lib.downloads.artifact;
    const rel = art && art.path ? art.path : (lib.name ? mavenPath(lib.name) : null);
    if (!rel) continue;
    const file = path.join(p.libraries, rel);
    const inJar = zip.getEntry('maven/' + rel);
    if (inJar) { // 安装器自带的文件（例如 forge 本体），直接解出
      if (!fs.existsSync(file)) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, inJar.getData()); }
      continue;
    }
    if (!art || !art.url) continue;
    tasks.push({ url: art.url, path: file, sha1: art.sha1, size: art.size });
  }
  // 官方混淆映射表（新版 Forge/NeoForge 安装时需要）
  try {
    const prof = JSON.parse(zip.getEntry('install_profile.json').getData().toString('utf8'));
    const mojmaps = prof.data && prof.data.MOJMAPS && prof.data.MOJMAPS.client;
    const vj = versions.readVersionJson(mc);
    const cm = vj.downloads && vj.downloads.client_mappings;
    if (mojmaps && cm && /^\[.+\]$/.test(mojmaps)) {
      tasks.push({ url: cm.url, path: path.join(p.libraries, mavenPath(mojmaps.slice(1, -1))), sha1: cm.sha1, size: cm.size });
    }
  } catch {}
  const uniq = [...new Map(tasks.map(t => [t.path, t])).values()];
  if (uniq.length) await dl.downloadAll(uniq, prog => onProgress('loader-libs', prog));
}

/** 下载安装器。老版 Forge 的文件名带分支后缀（如 1.7.10-10.13.4.1614-1.7.10），逐个尝试 */
async function downloadInstaller(loader, mc, v, p) {
  const urls = loader === 'forge'
    ? [`${mc}-${v}`, `${mc}-${v}-${mc}`, `${mc}-${v}-mnull`].map(f => `https://maven.minecraftforge.net/net/minecraftforge/forge/${f}/forge-${f}-installer.jar`)
    : [/^1\.20\.1-/.test(v) ? `https://maven.neoforged.net/releases/net/neoforged/forge/${v}/forge-${v}-installer.jar` : `https://maven.neoforged.net/releases/net/neoforged/neoforge/${v}/neoforge-${v}-installer.jar`];
  let last;
  for (const url of urls) {
    const file = path.join(p.temp, path.basename(url));
    try { await dl.downloadFile({ url, path: file }); new AdmZip(file).getEntry('install_profile.json') || (() => { throw new Error('不是有效的安装器'); })(); return file; }
    catch (e) { last = e; fs.rmSync(file, { force: true }); }
  }
  throw last;
}

/** 老版 Forge：versionInfo 即版本 json，universal jar 解到 libraries */
function installLegacyForge(zip, profile, p) {
  const vi = profile.versionInfo;
  const inst = profile.install || {};
  const id = vi.id;
  // 修正老库地址（http -> https，旧 files.minecraftforge.net -> maven.minecraftforge.net）
  vi.libraries = (vi.libraries || []).filter(l => l.clientreq !== false).map(l => {
    const o = { ...l };
    if (o.url) o.url = o.url.replace(/^http:\/\//, 'https://').replace('files.minecraftforge.net/maven', 'maven.minecraftforge.net');
    if (!o.url && !/^net\.minecraft:/.test(o.name)) o.url = 'https://libraries.minecraft.net/';
    if (/^net\.minecraftforge:(forge|minecraftforge)/.test(o.name)) o.url = 'https://maven.minecraftforge.net/';
    delete o.checksums; delete o.serverreq; delete o.clientreq;
    return o;
  });
  if (inst.filePath && inst.path) {
    const target = path.join(p.libraries, mavenPath(inst.path));
    const e = zip.getEntry(inst.filePath);
    if (e) { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, e.getData()); }
  }
  if (!vi.inheritsFrom) vi.inheritsFrom = inst.minecraft || profile.minecraft;
  if (!vi.jar) vi.jar = vi.inheritsFrom;
  fs.mkdirSync(path.join(p.versions, id), { recursive: true });
  fs.writeFileSync(path.join(p.versions, id, id + '.json'), JSON.stringify(vi, null, 2));
  return id;
}

/** 内置安装处理器（等同安装器的 --installClient），用于不支持命令行的旧安装器 */
async function runProcessors(zip, profile, mc, javaExe, installer, onLog, onProgress) {
  const p = config.gamePaths();
  const tmp = path.join(p.temp, 'hlomc-proc-' + Date.now());
  fs.mkdirSync(tmp, { recursive: true });
  const lib = coord => path.join(p.libraries, mavenPath(coord));
  const data = {
    SIDE: 'client', MINECRAFT_JAR: path.join(p.versions, mc, mc + '.jar'), MINECRAFT_VERSION: mc,
    ROOT: p.root, INSTALLER: installer, LIBRARY_DIR: p.libraries
  };
  for (const [k, v] of Object.entries(profile.data || {})) {
    let val = v.client;
    if (val == null) continue;
    if (/^\[.+\]$/.test(val)) val = lib(val.slice(1, -1));
    else if (val.startsWith('/')) { const out = path.join(tmp, val.slice(1)); fs.mkdirSync(path.dirname(out), { recursive: true }); const e = zip.getEntry(val.slice(1)); if (e) fs.writeFileSync(out, e.getData()); val = out; }
    else if (/^'.*'$/.test(val)) val = val.slice(1, -1);
    data[k] = val;
  }
  const sub = a => a.replace(/\{([A-Z_]+)\}/g, (m, k) => (k in data ? data[k] : m)).replace(/^\[(.+)\]$/, (m, c) => lib(c));
  const procs = (profile.processors || []).filter(x => !x.sides || x.sides.includes('client'));
  let i = 0;
  for (const pr of procs) {
    i++;
    const jar = lib(pr.jar);
    const mf = new AdmZip(jar).readAsText('META-INF/MANIFEST.MF');
    const main = (mf.match(/^Main-Class:\s*(.+)$/m) || [])[1].trim();
    const cp = [jar, ...(pr.classpath || []).map(lib)].join(process.platform === 'win32' ? ';' : ':');
    const args = (pr.args || []).map(sub);
    // 输出已存在且哈希正确就跳过
    if (pr.outputs && Object.entries(pr.outputs).every(([f, h]) => { const file = sub(f); try { return require('crypto').createHash('sha1').update(fs.readFileSync(file)).digest('hex') === sub(h).replace(/'/g, ''); } catch { return false; } })) continue;
    onProgress('installer', { done: i - 1, total: procs.length, current: main.split('.').pop() });
    await new Promise((res, rej) => {
      const c = spawn(javaExe, ['-cp', cp, main, ...args], { cwd: tmp, windowsHide: true });
      c.stdout.on('data', d => onLog(String(d)));
      c.stderr.on('data', d => onLog(String(d)));
      c.on('error', rej);
      c.on('exit', code => code === 0 ? res() : rej(new Error(`处理器 ${main} 退出码 ${code}`)));
    });
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

let lastInstallerOutput = '';
function runInstaller(javaExe, installer, onLog, onProgress) {
  lastInstallerOutput = '';
  return new Promise((resolve, reject) => {
    let lastLine = '';
    const child = spawn(javaExe, ['-jar', installer, '--installClient', config.gamePaths().root], { cwd: path.dirname(installer), windowsHide: true });
    // 安装器长时间没有任何输出才判定为卡死（15 分钟总上限）
    let idle;
    const kick = () => { clearTimeout(idle); idle = setTimeout(() => { child.kill(); reject(new Error('安装器 5 分钟无响应，已终止。最后输出：' + lastLine)); }, 5 * 60 * 1000); };
    const total = setTimeout(() => { child.kill(); reject(new Error('安装器超时（15 分钟）')); }, 15 * 60 * 1000);
    kick();
    const onData = d => {
      kick();
      const text = String(d);
      lastInstallerOutput = (lastInstallerOutput + text).slice(-4000);
      onLog(text);
      const lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      if (lines.length) { lastLine = lines[lines.length - 1]; onProgress('installer', { current: lastLine.slice(0, 90) }); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', e => { clearTimeout(idle); clearTimeout(total); reject(e); });
    child.on('exit', code => {
      clearTimeout(idle); clearTimeout(total);
      if (code === 0) resolve(); else reject(new Error(`安装器退出码 ${code}：${lastLine}`));
    });
  });
}

/**
 * 安装 原版+加载器
 * @returns 新版本的 id
 */
async function install({ mc, loader, loaderVersion, name }, onProgress = () => {}, onLog = () => {}) {
  // 名称不能和原版相同，否则加载器配置会覆盖原版 json（自己继承自己，模组不会加载）
  if (!name || name === mc) name = `${mc}-${loader}-${loaderVersion}`;
  await ensureVanilla(mc, onProgress);
  const p = config.gamePaths();
  onProgress('loader');
  let id;
  if (loader === 'fabric') {
    const json = await dl.getJSON(`https://meta.fabricmc.net/v2/versions/loader/${mc}/${loaderVersion}/profile/json`);
    id = writeProfile(json, name);
  } else if (loader === 'quilt') {
    const json = await dl.getJSON(`https://meta.quiltmc.org/v3/versions/loader/${mc}/${loaderVersion}/profile/json`);
    id = writeProfile(json, name);
  } else if (loader === 'forge' || loader === 'neoforge') {
    const installer = await downloadInstaller(loader, mc, loaderVersion, p);
    ensureLauncherProfiles();
    const zip = new AdmZip(installer);
    const profile = JSON.parse(zip.readAsText('install_profile.json'));
    const javaExe = await java.ensureJava(versions.resolveVersion(mc), onProgress);
    onProgress('loader-libs');
    await predownloadInstallerLibs(installer, mc, onProgress);
    let made;
    if (profile.versionInfo) {
      // 老版 Forge（1.12.2 及更早）：没有处理器，直接写入 versionInfo 并解出 universal 本体
      made = installLegacyForge(zip, profile, p);
    } else {
      const vj = JSON.parse(zip.readAsText(profile.json ? profile.json.replace(/^\//, '') : 'version.json'));
      made = vj.id;
      onProgress('installer');
      try {
        await runInstaller(javaExe, installer, onLog, onProgress);
      } catch (e) {
        // 1.13 ~ 1.16 的旧安装器不认 --installClient：改由 hlomc 自己执行安装处理器
        if (!/installClient|UnrecognizedOption|is not a recognized option|joptsimple/i.test(String(e.message) + lastInstallerOutput)) throw e;
        onLog('\n[hlomc] 安装器不支持命令行安装，改用内置处理器\n');
        await runProcessors(zip, profile, mc, javaExe, installer, onLog, onProgress);
        fs.mkdirSync(path.join(p.versions, made), { recursive: true });
        fs.writeFileSync(path.join(p.versions, made, made + '.json'), JSON.stringify(vj, null, 2));
      }
    }
    if (!fs.existsSync(path.join(p.versions, made, made + '.json'))) throw new Error('安装器已运行，但没有生成版本 ' + made);
    id = made;
    if (name && name !== id) {
      const dst = path.join(p.versions, name);
      fs.rmSync(dst, { recursive: true, force: true });
      fs.renameSync(path.join(p.versions, id), dst);
      fs.renameSync(path.join(dst, id + '.json'), path.join(dst, name + '.json'));
      const j = JSON.parse(fs.readFileSync(path.join(dst, name + '.json'), 'utf8'));
      j.id = name; fs.writeFileSync(path.join(dst, name + '.json'), JSON.stringify(j, null, 2));
      id = name;
    }
  } else {
    return mc;
  }
  await versions.completeFiles(id, onProgress);
  return id;
}

module.exports = { listLoaderVersions, install, neoToMc };
