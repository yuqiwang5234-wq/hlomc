// 启动前模组检查：找出“装了但不会被加载”的模组
// 1. 版本没有加载器（原版）却有模组  2. 模组的加载器与版本不符（Fabric 会静默跳过 Forge 模组，反之亦然）
// 3. 模组放在 .minecraft/mods，而版本启用了隔离（实际读取 versions/<版本>/mods）  4. Fabric 模组缺少 Fabric API
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const config = require('./config');
const versions = require('./versions');

const cache = new Map(); // path|mtime|size -> meta

/** 读取模组 jar 的元数据：支持哪些加载器、mod id、依赖 */
function readMeta(file) {
  const st = fs.statSync(file);
  const key = `${file}|${st.mtimeMs}|${st.size}`;
  if (cache.has(key)) return cache.get(key);
  const meta = { loaders: [], ids: [], depends: [], name: path.basename(file) };
  try {
    const zip = new AdmZip(file);
    const fab = zip.getEntry('fabric.mod.json');
    if (fab) {
      meta.loaders.push('fabric', 'quilt');
      try {
        const j = JSON.parse(zip.readAsText(fab).replace(/^\uFEFF/, '').replace(/[\u0000-\u001f]+/g, ' '));
        if (j.id) meta.ids.push(j.id);
        if (j.name) meta.name = j.name;
        (j.provides || []).forEach(p => meta.ids.push(typeof p === 'string' ? p : p.id));
        meta.depends = Object.keys(j.depends || {});
      } catch {}
      // 内嵌（Jar-in-Jar）的子模组也算已提供
      for (const e of zip.getEntries()) {
        if (!/^META-INF\/jars\/.+\.jar$/.test(e.entryName)) continue;
        try {
          const inner = new AdmZip(e.getData()).getEntry('fabric.mod.json');
          if (inner) { const j = JSON.parse(inner.getData().toString('utf8').replace(/^\uFEFF/, '').replace(/[\u0000-\u001f]+/g, ' ')); if (j.id) meta.ids.push(j.id); (j.provides || []).forEach(p => meta.ids.push(typeof p === 'string' ? p : p.id)); }
        } catch {}
      }
    }
    if (zip.getEntry('quilt.mod.json')) meta.loaders.push('quilt');
    const neo = zip.getEntry('META-INF/neoforge.mods.toml');
    const forge = zip.getEntry('META-INF/mods.toml');
    if (neo) meta.loaders.push('neoforge');
    if (forge) meta.loaders.push('forge', 'neoforge'); // NeoForge 1.20.x 也读 mods.toml
    for (const e of [neo, forge]) {
      if (!e) continue;
      const toml = zip.readAsText(e);
      const m = toml.match(/modId\s*=\s*["']([^"']+)["']/); if (m) meta.ids.push(m[1]);
      const n = toml.match(/displayName\s*=\s*["']([^"']+)["']/); if (n) meta.name = n[1];
      // [[dependencies.xxx]] 中 mandatory=true 或 type="required" 的前置
      for (const block of toml.split(/\[\[\s*dependencies\.[^\]]+\]\]/).slice(1)) {
        const body = block.split(/\n\s*\[/)[0];
        const id = (body.match(/modId\s*=\s*["']([^"']+)["']/) || [])[1];
        const required = /mandatory\s*=\s*true/.test(body) || /type\s*=\s*["']required["']/i.test(body);
        if (id && required) meta.depends.push(id);
      }
    }
    // 老 Forge（mcmod.info）/ LiteLoader / OptiFine 等
    if (!meta.loaders.length && (zip.getEntry('mcmod.info') || zip.getEntry('META-INF/MANIFEST.MF') && /FMLCorePlugin|TweakClass/.test(zip.readAsText('META-INF/MANIFEST.MF')))) meta.loaders.push('forge');
    if (!meta.loaders.length && zip.getEntries().some(e => /^optifine\//i.test(e.entryName) || /^net\/optifine\//.test(e.entryName))) { meta.loaders.push('forge', 'optifine'); meta.name = 'OptiFine'; }
  } catch { meta.broken = true; }
  meta.loaders = [...new Set(meta.loaders)];
  cache.set(key, meta);
  return meta;
}

function jarsIn(dir) {
  try { return fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.jar')).map(f => path.join(dir, f)); } catch { return []; }
}

function check(versionId) {
  const own = versions.readVersionJson(versionId);
  const loader = versions.detectLoader(versions.resolveVersion(versionId));
  const gameDir = versions.gameDirFor(versionId);
  const rootMods = path.join(config.gamePaths().root, 'mods');
  const modsDir = path.join(gameDir, 'mods');
  const jars = jarsIn(modsDir);
  const issues = [];

  if (loader === 'vanilla') {
    const any = jars.length || jarsIn(rootMods).length;
    if (any) issues.push({ kind: 'vanilla', count: any });
    return { loader, modsDir, total: jars.length, issues };
  }

  // 隔离版本的 mods 目录是空的，但 .minecraft/mods 里有模组 → 多半是放错了位置
  if (path.resolve(modsDir) !== path.resolve(rootMods)) {
    const stray = jarsIn(rootMods).filter(f => !fs.existsSync(path.join(modsDir, path.basename(f))));
    const mc = own.inheritsFrom || '';
    const fitMc = f => { const vs = path.basename(f).match(/(?<![\d.])1\.\d+(?:\.\d+)?(?![\d])/g); return !vs || !mc || vs.includes(mc); };
    const fit = stray.filter(f => { const m = readMeta(f); return (!m.loaders.length || m.loaders.includes(loader)) && fitMc(f); });
    if (fit.length) issues.push({ kind: 'wrongDir', files: fit.map(f => path.basename(f)), from: rootMods, to: modsDir });
  }

  const metas = jars.map(f => ({ file: path.basename(f), ...readMeta(f) }));
  const wrong = metas.filter(m => m.loaders.length && !m.loaders.includes(loader));
  if (wrong.length) issues.push({ kind: 'wrongLoader', loader, files: wrong.map(m => ({ file: m.file, name: m.name, loaders: m.loaders.filter(l => l !== 'optifine') })) });
  const broken = metas.filter(m => m.broken);
  if (broken.length) issues.push({ kind: 'broken', files: broken.map(m => m.file) });

  const have = new Set(metas.filter(m => m.loaders.includes(loader)).flatMap(m => m.ids));
  const BUILTIN = new Set(['minecraft', 'java', 'fabricloader', 'fabric-loader', 'quilt_loader', 'quilt_base', 'forge', 'neoforge', 'javafml', 'lowcodefml', 'mixinextras', 'fabric', 'fabric-api']);
  const apiPresent = have.has('fabric-api') || have.has('fabric') || have.has('quilted_fabric_api');
  const missing = metas.filter(m => m.loaders.includes(loader)).map(m => ({
    file: m.file, name: m.name,
    missing: [...new Set(m.depends.filter(d => !BUILTIN.has(d) && !have.has(d) && !(apiPresent && /^fabric-/.test(d)) && !(/^fabric-/.test(d) && (loader === 'fabric' || loader === 'quilt'))))]
  })).filter(m => m.missing.length);
  if (missing.length) issues.push({ kind: 'missingDeps', files: missing });

  if (loader === 'fabric' || loader === 'quilt') {
    const needApi = metas.filter(m => m.loaders.includes('fabric') && m.depends.some(d => d === 'fabric-api' || d === 'fabric'));
    if (needApi.length && !have.has('fabric-api') && !have.has('fabric') && !have.has('quilted_fabric_api'))
      issues.push({ kind: 'noFabricApi', files: needApi.map(m => m.name) });
  }
  return { loader, modsDir, total: jars.length, issues, mc: own.inheritsFrom || null };
}

/** 用 Modrinth 按文件哈希查出模组版本，再安装它声明的必需前置 */
async function installMissingDeps(versionId, r, onProgress) {
  const crypto = require('crypto');
  const modrinth = require('./modrinth');
  const dl = require('./download');
  const want = r.issues.filter(i => i.kind === 'missingDeps').flatMap(i => i.files.map(f => f.file));
  if (!want.length) return { installed: [], unresolved: [] };
  const hashes = {};
  for (const f of want) hashes[crypto.createHash('sha1').update(fs.readFileSync(path.join(r.modsDir, f))).digest('hex')] = f;
  let found = {};
  try {
    const res = await fetch('https://api.modrinth.com/v2/version_files', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'hlomc/0.99.0' }, body: JSON.stringify({ hashes: Object.keys(hashes), algorithm: 'sha1' }), signal: AbortSignal.timeout(20000) });
    if (res.ok) found = await res.json();
  } catch {}
  const installed = [], unresolved = [];
  const seen = new Set();
  for (const [h, file] of Object.entries(hashes)) {
    const v = found[h];
    if (!v) { unresolved.push(file); continue; }
    for (const d of v.dependencies || []) {
      if (d.dependency_type !== 'required' || !d.project_id || seen.has(d.project_id)) continue;
      seen.add(d.project_id);
      try { installed.push(...await modrinth.installProject({ projectId: d.project_id, type: 'mod', gameVersion: r.mc, loader: r.loader === 'quilt' ? 'fabric' : r.loader, versionId }, onProgress, new Set())); }
      catch { unresolved.push(file); }
    }
  }
  void dl;
  return { installed, unresolved };
}

/** 一键修复：移动放错位置的模组、禁用加载器不符的模组 */
function fix(versionId) {
  const r = check(versionId);
  const done = [];
  for (const i of r.issues) {
    if (i.kind === 'wrongDir') {
      fs.mkdirSync(i.to, { recursive: true });
      for (const f of i.files) { fs.copyFileSync(path.join(i.from, f), path.join(i.to, f)); done.push('copy:' + f); }
    }
    if (i.kind === 'wrongLoader' || i.kind === 'broken') {
      for (const x of i.files) { const f = typeof x === 'string' ? x : x.file; fs.renameSync(path.join(r.modsDir, f), path.join(r.modsDir, f + '.disabled')); done.push('disable:' + f); }
    }
  }
  return { done, needFabricApi: r.issues.some(i => i.kind === 'noFabricApi'), mc: r.mc, loader: r.loader };
}

module.exports = { check, fix, readMeta, installMissingDeps };
