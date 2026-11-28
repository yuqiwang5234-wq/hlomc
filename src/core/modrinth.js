// 模组 / 光影 / 资源包 / 整合包：Modrinth（可切换 MCIM 国内镜像）
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const config = require('./config');
const dl = require('./download');
const loaders = require('./loaders');
const cn = require('./cnsearch');

const API = 'https://api.modrinth.com/v2';

const FOLDER = { mod: 'mods', shader: 'shaderpacks', resourcepack: 'resourcepacks', datapack: 'datapacks' };

/**
 * 搜索
 * @param {{query, type:'mod'|'shader'|'modpack'|'resourcepack', gameVersion?, loader?, offset?, limit?, sort?}} o
 */
async function search(o) {
  const q = (o.query || '').trim();
  if (!cn.hasCJK(q)) return withCn(await searchRaw(o), null);
  // 中文：翻译成英文后分别搜索，再合并去重
  const queries = await cn.translateQuery(q, o.type || 'mod');
  const per = Math.max(10, Math.ceil((o.limit || 20) / queries.length) + 5);
  const results = await Promise.all(queries.map(eq => searchRaw({ ...o, query: eq, limit: per, sort: eq ? 'relevance' : 'downloads' }).catch(() => ({ hits: [], total_hits: 0 }))));
  const seen = new Set(), hits = [];
  // 轮流取每个关键词的结果，保证第一关键词（最可信）排在最前
  for (let i = 0; i < per; i++) for (const r of results) {
    const h = r.hits[i];
    if (h && !seen.has(h.project_id)) { seen.add(h.project_id); hits.push(h); }
  }
  const total = Math.max(...results.map(r => r.total_hits), 0);
  return withCn({ hits: hits.slice(0, (o.limit || 20) + 10), total_hits: Math.min(total, hits.length < per ? hits.length + (o.offset || 0) : total) }, queries);
}

function withCn(r, translated) {
  r.hits.forEach(h => { const c = cn.cachedCnName(h.title); h.title_cn = c === undefined ? undefined : c; });
  r.translated = translated;
  return r;
}

async function searchRaw(o) {
  const facets = [[`project_type:${o.type || 'mod'}`]];
  if (o.gameVersion) facets.push([`versions:${o.gameVersion}`]);
  if (o.loader && o.type !== 'shader' && o.type !== 'resourcepack') facets.push([`categories:${o.loader}`]);
  const q = new URLSearchParams({
    query: o.query || '',
    facets: JSON.stringify(facets),
    index: o.sort || 'relevance',
    offset: String(o.offset || 0),
    limit: String(o.limit || 20)
  });
  return dl.getJSON(`${API}/search?${q}`); // { hits:[{project_id,slug,title,description,icon_url,downloads,categories,versions,author}], total_hits }
}

async function projectVersions(projectId, { gameVersion, loader } = {}) {
  const q = new URLSearchParams();
  if (gameVersion) q.set('game_versions', JSON.stringify([gameVersion]));
  if (loader) q.set('loaders', JSON.stringify([loader]));
  return dl.getJSON(`${API}/project/${projectId}/version?${q}`);
}

function primaryFile(version) {
  return version.files.find(f => f.primary) || version.files[0];
}

/** 安装单个资源到当前游戏目录（附带必需前置） */
async function installProject({ projectId, type, gameVersion, loader, versionId }, onProgress = () => {}, _seen = new Set()) {
  if (_seen.has(projectId)) return [];
  _seen.add(projectId);
  const vs = await projectVersions(projectId, { gameVersion, loader: type === 'mod' ? loader : undefined });
  if (!vs.length) throw new Error('没有适配该游戏版本 / 加载器的文件');
  const v = vs[0];
  const f = primaryFile(v);
  const base = versionId ? require('./versions').gameDirFor(versionId) : config.gamePaths().root;
  const dest = path.join(base, FOLDER[type] || 'mods', f.filename);
  onProgress('file', { done: 0, total: 1, current: f.filename });
  await dl.downloadFile({ url: f.url, path: dest, sha1: f.hashes && f.hashes.sha1, size: f.size });
  const installed = [f.filename];
  if (type === 'mod') {
    for (const dep of v.dependencies || []) {
      if (dep.dependency_type !== 'required' || !dep.project_id) continue;
      try { installed.push(...(await installProject({ projectId: dep.project_id, type: 'mod', gameVersion, loader, versionId }, onProgress, _seen))); } catch {}
    }
  }
  return installed;
}

/** 整合包：下载 .mrpack 并安装（或导入本地 .mrpack） */
async function installModpack({ projectId, versionId, file, name }, onProgress = () => {}, onLog = () => {}) {
  const p = config.gamePaths();
  let packPath = file;
  if (!packPath) {
    const v = versionId ? await dl.getJSON(`${API}/version/${versionId}`) : (await projectVersions(projectId))[0];
    const f = primaryFile(v);
    packPath = path.join(p.temp, f.filename);
    onProgress('pack');
    await dl.downloadFile({ url: f.url, path: packPath, sha1: f.hashes && f.hashes.sha1 });
  }
  const zip = new AdmZip(packPath);
  const index = JSON.parse(zip.readAsText('modrinth.index.json'));
  const deps = index.dependencies || {};
  const mc = deps.minecraft;
  const loader = deps['fabric-loader'] ? 'fabric' : deps['quilt-loader'] ? 'quilt' : deps.neoforge ? 'neoforge' : deps.forge ? 'forge' : null;
  const loaderVersion = deps['fabric-loader'] || deps['quilt-loader'] || deps.neoforge || deps.forge;
  const versionName = (name || index.name || 'modpack').replace(/[\\/:*?"<>|]/g, '_');

  // 1. 游戏本体 + 加载器
  const id = loader ? await loaders.install({ mc, loader, loaderVersion, name: versionName }, onProgress, onLog)
    : await require('./versions').installVanilla(mc, onProgress, versionName);

  // 2. 整合包文件（版本隔离：放在 versions/<名称>/ 下）
  const gameRoot = path.join(p.versions, id);
  const tasks = index.files.filter(f => !f.env || f.env.client !== 'unsupported').map(f => ({
    url: f.downloads[0], path: path.join(gameRoot, f.path), sha1: f.hashes.sha1, size: f.fileSize
  }));
  await dl.downloadAll(tasks, prog => onProgress('files', prog));

  // 3. overrides
  for (const e of zip.getEntries()) {
    for (const prefix of ['overrides/', 'client-overrides/']) {
      if (e.entryName.startsWith(prefix) && !e.isDirectory) {
        const out = path.join(gameRoot, e.entryName.slice(prefix.length));
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, e.getData());
      }
    }
  }
  // 标记版本隔离
  const vj = path.join(gameRoot, id + '.json');
  const json = JSON.parse(fs.readFileSync(vj, 'utf8'));
  json.hlomc = { isolated: true, modpack: index.name, packVersion: index.versionId };
  fs.writeFileSync(vj, JSON.stringify(json, null, 2));
  return id;
}

module.exports = { search, projectVersions, installProject, installModpack };
