// 版本管理：查看 / 导入 / 启用禁用 / 删除 某个版本的模组、光影、资源包
const fs = require('fs');
const path = require('path');
const versions = require('./versions');

const FOLDERS = { mod: 'mods', shader: 'shaderpacks', resourcepack: 'resourcepacks' };
const EXT = { mod: ['.jar', '.jar.disabled', '.zip.disabled'], shader: ['.zip', '.zip.disabled'], resourcepack: ['.zip', '.zip.disabled'] };

function dirOf(versionId, type) {
  if (!FOLDERS[type]) throw new Error('未知类型 ' + type);
  return path.join(versions.gameDirFor(versionId), FOLDERS[type]);
}

/** hlo 适配器：读写老版本兼容模式（存在版本自己的 json 里），并给出是否建议开启 */
function compatInfo(versionId) {
  const own = versions.readVersionJson(versionId);
  let base = own;
  try { base = versions.resolveVersion(versionId); } catch {}
  const t = base.releaseTime || own.releaseTime || '';
  const old = /^old_/.test(base.type || '') || (t && t < '2013-06-25') ; // 1.6 之前（Applet / 远古资源格式）
  const lwjgl2 = !(base.libraries || []).some(l => /^org\.lwjgl:lwjgl:3\./.test(l.name || ''));
  return { compat: !!(own.hlomc && own.hlomc.compat), recommended: !!(old || (lwjgl2 && t && t < '2014-09-02')), lwjgl2, bits32: process.platform === 'win32' };
}
function setCompat(versionId, on) {
  const p = require('./config').gamePaths();
  const file = path.join(p.versions, versionId, versionId + '.json');
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  j.hlomc = { ...(j.hlomc || {}), compat: !!on };
  fs.writeFileSync(file, JSON.stringify(j, null, 2));
  return compatInfo(versionId);
}

function list(versionId) {
  const out = { gameDir: versions.gameDirFor(versionId), compat: compatInfo(versionId) };
  for (const type of Object.keys(FOLDERS)) {
    const dir = dirOf(versionId, type);
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch {}
    out[type] = entries
      .filter(e => (type !== 'mod' && e.isDirectory()) || (e.isFile() && EXT[type].some(x => e.name.toLowerCase().endsWith(x))))
      .map(e => {
        const full = path.join(dir, e.name);
        const st = fs.statSync(full);
        const enabled = !e.name.endsWith('.disabled');
        const item = { file: e.name, name: e.name.replace(/\.disabled$/, ''), enabled, size: e.isDirectory() ? 0 : st.size, dir: e.isDirectory(), mtime: st.mtimeMs };
        if (type === 'mod') { try { const m = require('./modcheck').readMeta(full); item.title = m.name !== e.name ? m.name : ''; item.loaders = m.loaders.filter(l => l !== 'optifine'); } catch {} }
        return item;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  return out;
}

/** 复制本地文件到版本目录；返回导入的文件名。类型不符的文件会被跳过 */
function importFiles(versionId, type, files) {
  const dir = dirOf(versionId, type);
  fs.mkdirSync(dir, { recursive: true });
  const ok = [], skipped = [];
  for (const f of files) {
    const lower = f.toLowerCase();
    const allowed = type === 'mod' ? lower.endsWith('.jar') : lower.endsWith('.zip');
    if (!allowed) { skipped.push(path.basename(f)); continue; }
    fs.copyFileSync(f, path.join(dir, path.basename(f)));
    ok.push(path.basename(f));
  }
  return { ok, skipped };
}

function safeName(file) {
  if (!file || file.includes('/') || file.includes('\\') || file.includes('..')) throw new Error('文件名不合法');
  return file;
}

function toggle(versionId, type, file) {
  const dir = dirOf(versionId, type);
  safeName(file);
  const from = path.join(dir, file);
  const to = file.endsWith('.disabled') ? path.join(dir, file.slice(0, -9)) : from + '.disabled';
  fs.renameSync(from, to);
  return path.basename(to);
}

function remove(versionId, type, file) {
  fs.rmSync(path.join(dirOf(versionId, type), safeName(file)), { recursive: true, force: true });
  return true;
}

module.exports = { compatInfo, setCompat, list, importFiles, toggle, remove, dirOf, FOLDERS };
