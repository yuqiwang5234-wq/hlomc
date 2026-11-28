// 解析版本 json 中的 rules（操作系统 / 架构 / features）
const os = require('os');

function osName() {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'osx';
  return 'linux';
}
// hlo 适配器（老版本兼容模式）会临时把目标架构切到 32 位（ia32）
let archOverride = null;
function setArch(a) { archOverride = a || null; }
function arch() { return archOverride || process.arch; }
function archName() { return arch() === 'ia32' ? 'x86' : arch(); }

function ruleMatches(rule, features = {}) {
  if (rule.os) {
    if (rule.os.name && rule.os.name !== osName()) return false;
    if (rule.os.arch && rule.os.arch !== archName()) return false;
    if (rule.os.version) {
      try { if (!new RegExp(rule.os.version).test(os.release())) return false; } catch {}
    }
  }
  if (rule.features) {
    for (const [k, v] of Object.entries(rule.features)) if (!!features[k] !== v) return false;
  }
  return true;
}

function allowed(rules, features) {
  if (!rules || !rules.length) return true;
  let result = false;
  for (const r of rules) if (ruleMatches(r, features)) result = r.action === 'allow';
  return result;
}

/** maven 坐标 -> 相对路径  group:artifact:version[:classifier][@ext] */
function mavenPath(name) {
  let ext = 'jar';
  if (name.includes('@')) { [name, ext] = name.split('@'); }
  const [group, artifact, version, classifier] = name.split(':');
  const file = `${artifact}-${version}${classifier ? '-' + classifier : ''}.${ext}`;
  return [...group.split('.'), artifact, version, file].join('/');
}

module.exports = { osName, archName, allowed, mavenPath, arch, setArch };
