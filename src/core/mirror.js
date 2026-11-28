// 下载源镜像（与 PCL2 的方式一致：官方源 / BMCLAPI 镜像自动替换）
const config = require('./config');

const BMCL = 'https://bmclapi2.bangbang93.com';

const MOJANG_RULES = [
  ['https://piston-meta.mojang.com', BMCL],
  ['https://launchermeta.mojang.com', BMCL],
  ['https://piston-data.mojang.com', BMCL],
  ['https://launcher.mojang.com', BMCL],
  ['https://resources.download.minecraft.net', BMCL + '/assets'],
  ['https://libraries.minecraft.net', BMCL + '/maven'],
  ['https://maven.minecraftforge.net', BMCL + '/maven'],
  ['https://files.minecraftforge.net/maven', BMCL + '/maven'],
  ['https://maven.neoforged.net/releases', BMCL + '/maven'],
  ['https://maven.fabricmc.net', BMCL + '/maven'],
  ['https://meta.fabricmc.net', BMCL + '/fabric-meta'],
  ['https://maven.quiltmc.org/repository/release', BMCL + '/maven'],
  ['https://meta.quiltmc.org', BMCL + '/quilt-meta']
];

const MODRINTH_RULES = [
  ['https://api.modrinth.com', 'https://mod.mcimirror.top/modrinth'],
  ['https://cdn.modrinth.com', 'https://mod.mcimirror.top']
];

function apply(url, rules) {
  for (const [from, to] of rules) if (url.startsWith(from)) return to + url.slice(from.length);
  return url;
}

/** 返回按优先级排列的候选地址（镜像优先，失败自动回落到官方） */
function candidates(url) {
  const cfg = config.load();
  const list = [];
  if (cfg.downloadSource === 'bmclapi') list.push(apply(url, MOJANG_RULES));
  if (cfg.modSource === 'mcim') list.push(apply(url, MODRINTH_RULES));
  // CurseForge 文件：默认先走 MCIM（国内快），失败回落 forgecdn
  if (url.startsWith('https://edge.forgecdn.net/')) list.push('https://mod.mcimirror.top' + url.slice('https://edge.forgecdn.net'.length));
  list.push(url);
  return [...new Set(list)];
}

module.exports = { candidates, BMCL };
