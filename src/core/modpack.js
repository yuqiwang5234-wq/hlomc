// 导入本地整合包：Modrinth（.mrpack）与 CurseForge（.zip，含 manifest.json）
// CurseForge 文件通过 MCIM 镜像查询下载地址（无需 CurseForge API Key）
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const config = require('./config');
const dl = require('./download');
const loaders = require('./loaders');
const versions = require('./versions');
const modrinth = require('./modrinth');

const MCIM_CF = 'https://mod.mcimirror.top/curseforge/v1';

function detect(file) {
  const zip = new AdmZip(file);
  if (zip.getEntry('modrinth.index.json')) return 'modrinth';
  if (zip.getEntry('manifest.json')) {
    try { const m = JSON.parse(zip.readAsText('manifest.json')); if (m.minecraft) return 'curseforge'; } catch {}
  }
  return null;
}

async function cfFiles(ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    try {
      const res = await fetch(`${MCIM_CF}/mods/files`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'hlomc/0.99.0' },
        body: JSON.stringify({ fileIds: chunk }), signal: AbortSignal.timeout(30000)
      });
      if (res.ok) { const j = await res.json(); for (const f of j.data || []) out.set(f.id, f); }
    } catch {}
  }
  return out;
}

async function importCurseForge(file, name, onProgress, onLog) {
  const p = config.gamePaths();
  const zip = new AdmZip(file);
  const m = JSON.parse(zip.readAsText('manifest.json'));
  const mc = m.minecraft.version;
  const primary = (m.minecraft.modLoaders || []).find(l => l.primary) || (m.minecraft.modLoaders || [])[0];
  let loader = null, loaderVersion = null;
  if (primary) {
    const [l, ...rest] = primary.id.split('-');
    loader = { forge: 'forge', neoforge: 'neoforge', fabric: 'fabric', quilt: 'quilt' }[l.toLowerCase()] || null;
    loaderVersion = rest.join('-');
    if (loader === 'neoforge' && /^1\.20\.1-/.test(loaderVersion)) loaderVersion = loaderVersion; // 1.20.1 的 NeoForge 旧格式保持原样
  }
  const versionName = (name || m.name || 'modpack').replace(/[\\/:*?"<>|]/g, '_');
  onLog(`CurseForge 整合包：${m.name} ${m.version || ''} · MC ${mc} · ${primary ? primary.id : 'vanilla'}\n`);

  const id = loader ? await loaders.install({ mc, loader, loaderVersion, name: versionName }, onProgress, onLog)
    : await versions.installVanilla(mc, onProgress, versionName);
  const gameRoot = path.join(p.versions, id);

  onProgress('pack');
  const wanted = (m.files || []).filter(f => f.required !== false);
  const info = await cfFiles(wanted.map(f => f.fileID));
  const tasks = [], missing = [];
  for (const f of wanted) {
    const d = info.get(f.fileID);
    if (!d || !d.downloadUrl) { missing.push(d ? d.fileName : `projectID ${f.projectID} / fileID ${f.fileID}`); continue; }
    const sha1 = (d.hashes || []).find(h => h.algo === 1);
    // 资源包、光影按文件名判断放置位置（CurseForge 清单不区分类型）
    const folder = /\.zip$/i.test(d.fileName) ? (d.classId === 6552 ? 'shaderpacks' : 'resourcepacks') : 'mods';
    tasks.push({ url: d.downloadUrl, path: path.join(gameRoot, folder, d.fileName), sha1: sha1 && sha1.value, size: d.fileLength });
  }
  await dl.downloadAll(tasks, prog => onProgress('files', prog));

  const prefix = (m.overrides || 'overrides').replace(/\/?$/, '/');
  for (const e of zip.getEntries()) {
    if (e.isDirectory || !e.entryName.startsWith(prefix)) continue;
    const out = path.join(gameRoot, e.entryName.slice(prefix.length));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, e.getData());
  }
  markIsolated(gameRoot, id, { modpack: m.name, packVersion: m.version, source: 'curseforge' });
  if (missing.length) onLog(`以下 ${missing.length} 个文件镜像中没有，需要手动下载：\n${missing.join('\n')}\n`);
  return { id, missing };
}

function markIsolated(gameRoot, id, extra) {
  const vj = path.join(gameRoot, id + '.json');
  const json = JSON.parse(fs.readFileSync(vj, 'utf8'));
  json.hlomc = { ...(json.hlomc || {}), isolated: true, ...extra };
  fs.writeFileSync(vj, JSON.stringify(json, null, 2));
}

async function importLocal(file, onProgress = () => {}, onLog = () => {}, name) {
  const kind = detect(file);
  if (kind === 'modrinth') return { id: await modrinth.installModpack({ file, name }, onProgress, onLog), missing: [] };
  if (kind === 'curseforge') return importCurseForge(file, name, onProgress, onLog);
  throw new Error('err.packFormat');
}

module.exports = { importLocal, detect, cfFiles };
