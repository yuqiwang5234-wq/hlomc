// 中文搜索：把中文关键词翻译成英文再去 Modrinth 搜索，并给结果配上中文名
// 翻译来源优先级：内置词典 -> MC 百科（mcmod.cn，中文名 ↔ 英文名）-> 机器翻译（MyMemory / Google）
const fs = require('fs');
const path = require('path');
const config = require('./config');
const dl = require('./download');

const CACHE_FILE = path.join(config.DATA_DIR, 'cn-names.json');
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 hlomc/0.99.0';

// 常用模组 / 光影 / 整合包的中文俗名（离线可用，MC 百科连不上时兜底）
const POPULAR = {
  '鸢尾花光影': 'Iris Shaders', '互补光影重制版': 'Complementary Shaders - Reimagined', '互补光影无界版': 'Complementary Shaders - Unbound',
  '钠': 'Sodium', '锂': 'Lithium', '磷': 'Phosphor', '铷': 'Embeddium', '镁': 'Magnesium', '铁': 'Iris', '鸢尾花': 'Iris', '鸢尾': 'Iris',
  '高清修复': 'OptiFine', '光影加载器': 'Iris', '钠额外': 'Sodium Extra', '实体剔除': 'Entity Culling', '内存优化': 'FerriteCore', '铁氧体磁芯': 'FerriteCore',
  '模组菜单': 'Mod Menu', '物品管理器': 'Just Enough Items', 'jei': 'Just Enough Items', '物品信息': 'Jade', '玉': 'Jade', '小地图': "Xaero's Minimap",
  '世界地图': "Xaero's World Map", '旅行地图': 'JourneyMap', '机械动力': 'Create', '应用能源': 'Applied Energistics 2', '应用能源2': 'Applied Energistics 2',
  '精致存储': 'Refined Storage', '暮色森林': 'The Twilight Forest', '植物魔法': 'Botania', '匠魂': "Tinkers' Construct", '工业2': 'IndustrialCraft 2',
  '通用机械': 'Mekanism', '热力膨胀': 'Thermal Expansion', '沉浸工程': 'Immersive Engineering', '神秘时代': 'Thaumcraft', '农夫乐事': "Farmer's Delight",
  '更多生物群系': "Biomes O' Plenty", '超多生物群系': "Biomes O' Plenty", '时运': 'Fortune', '精妙背包': 'Sophisticated Backpacks', '背包': 'Backpacks',
  '连锁挖矿': 'FTB Ultimine', '连锁采集': 'FTB Ultimine', '箱子整理': 'Inventory Profiles Next', '一键整理': 'Mouse Tweaks', '时装工坊': 'Armourers Workshop',
  '车万女仆': 'Touhou Little Maid', '女仆': 'Touhou Little Maid', '冰与火之歌': 'Ice and Fire', '更多村民': 'MCA Reborn', '史诗战斗': 'Epic Fight',
  '原版增强': 'Vanilla Tweaks', '精致的光影': 'Complementary Shaders', '互补光影': 'Complementary Shaders', 'bsl光影': 'BSL Shaders', '追光': 'SEUS',
  '光追光影': 'SEUS PTGI', '千万光影': 'Sildurs', '整合包': '', '光影': '', '模组': '', '材质包': '', '资源包': ''
};

// 通用词（整句里替换）
const WORDS = {
  '优化': 'optimization', '性能': 'performance', '帧数': 'fps', '光影': 'shader', '材质': 'texture', '资源包': 'resource pack', '小地图': 'minimap',
  '地图': 'map', '科技': 'tech', '魔法': 'magic', '冒险': 'adventure', '生存': 'survival', '空岛': 'skyblock', '恐怖': 'horror', '建筑': 'building',
  '装饰': 'decoration', '家具': 'furniture', '生物': 'mobs', '怪物': 'monsters', '武器': 'weapons', '盔甲': 'armor', '工具': 'tools', '食物': 'food',
  '农业': 'farming', '存储': 'storage', '背包': 'backpack', '传送': 'teleport', '多人': 'multiplayer', '服务器': 'server', '原版': 'vanilla', '写实': 'realistic',
  '卡通': 'cartoon', '中世纪': 'medieval', '现代': 'modern', '龙': 'dragon', '枪': 'gun', '车': 'vehicle', '飞机': 'plane', '村民': 'villager', '结构': 'structures',
  '地牢': 'dungeons', '维度': 'dimension', '矿物': 'ores', '矿石': 'ores', '天气': 'weather', '水': 'water', '树叶': 'leaves', '动画': 'animation', '界面': 'ui',
  '菜单': 'menu', '快捷': 'shortcut', '整理': 'sorting', '轻量': 'lite', '高清': 'hd', '像素': 'pixel', '水反': 'water reflection', '体积云': 'volumetric clouds',
  '整合包': 'modpack', '模组': '', '的': ' '
};

let cache = null;
function loadCache() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { cache = { en2cn: {}, q2en: {} }; }
  cache.en2cn = cache.en2cn || {}; cache.q2en = cache.q2en || {};
  return cache;
}
let saveTimer;
function saveCache() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { fs.mkdirSync(config.DATA_DIR, { recursive: true }); fs.writeFileSync(CACHE_FILE, JSON.stringify(cache)); } catch {} }, 500);
}
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim();
const hasCJK = s => /[\u3400-\u9fff]/.test(s || '');

function decode(s) {
  return s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').trim();
}

/** 解析 MC 百科标题："[SO] 钠 (Sodium)" -> { cn: '钠', en: 'Sodium' } */
function parseTitle(t) {
  t = t.replace(/^\[[^\]]*\]\s*/, '').trim();
  const m = t.match(/^(.*?)\s*\(([^()]*[A-Za-z][^()]*)\)\s*$/);
  if (m) return { cn: m[1].trim(), en: m[2].trim() };
  return hasCJK(t) ? { cn: t, en: '' } : { cn: '', en: t };
}

/** MC 百科搜索  filter: 0 全部 / 1 模组 / 2 整合包 */
async function mcmod(key, filter = 1) {
  const url = `https://search.mcmod.cn/s?key=${encodeURIComponent(key)}&filter=${filter}&mold=0`;
  const html = await dl.getText(url, { noMirror: true, attempts: 1, timeout: 8000, headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'zh-CN,zh;q=0.9' } });
  const out = [];
  const re = /<div class="head">[\s\S]*?<a\s+target="_blank"\s+href="https:\/\/www\.mcmod\.cn\/(class|modpack)\/\d+\.html">([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) && out.length < 12) {
    const p = parseTitle(decode(m[2]));
    if (p.en) out.push({ ...p, kind: m[1] });
  }
  return out;
}

async function machineTranslate(q) {
  // MyMemory（免费，无需密钥）
  try {
    const r = await dl.getJSON(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(q)}&langpair=zh-CN|en`, { noMirror: true, attempts: 1, timeout: 6000 });
    const t = r && r.responseData && r.responseData.translatedText;
    if (t && !/MYMEMORY WARNING|QUERY LENGTH/i.test(t) && !hasCJK(t)) return t;
  } catch {}
  // Google（部分网络可用）
  try {
    const r = await dl.getJSON(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=zh-CN&tl=en&dt=t&q=${encodeURIComponent(q)}`, { noMirror: true, attempts: 1, timeout: 5000 });
    const t = r[0].map(x => x[0]).join('');
    if (t && !hasCJK(t)) return t;
  } catch {}
  return null;
}

function wordTranslate(q) {
  let s = q;
  for (const [cn, en] of Object.entries(WORDS).sort((a, b) => b[0].length - a[0].length)) s = s.split(cn).join(' ' + en + ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return hasCJK(s) ? null : s;
}

/**
 * 把中文搜索词变成若干个英文搜索词（按可信度排序）
 * @returns {Promise<string[]>}  英文为空字符串表示“不限关键词”（例如只搜了“光影”）
 */
async function translateQuery(q, type = 'mod') {
  q = (q || '').trim();
  if (!hasCJK(q)) return [q];
  const c = loadCache();
  const key = type + ':' + q;
  if (c.q2en[key]) return c.q2en[key];
  const out = [];
  const lower = q.toLowerCase();
  if (lower in POPULAR) {
    out.push(POPULAR[lower]);
    if (POPULAR[lower] === '') { c.q2en[key] = ['']; saveCache(); return ['']; } // 只搜了“光影”“整合包”这类类别词
  }
  // MC 百科：中文名完全匹配的条目最可信
  let partial = [];
  try {
    const filter = type === 'modpack' ? 2 : type === 'mod' ? 1 : 0;
    const hits = await mcmod(q, filter);
    hits.forEach(h => { if (h.cn) c.en2cn[norm(h.en)] = h.cn; });
    const exact = hits.filter(h => h.cn === q || h.cn.split(/\s*\/\s*/).includes(q));
    exact.slice(0, 2).forEach(h => out.push(h.en));
    partial = hits.filter(h => !exact.includes(h) && h.cn && (h.cn.includes(q) || q.includes(h.cn))).slice(0, 2).map(h => h.en);
  } catch {}
  // 通用词直译（“优化整合包” -> “optimization modpack”）
  const w = wordTranslate(q);
  if (w) out.push(w);
  if (!out.length) out.push(...partial);
  if (!out.length) {
    const mt = await machineTranslate(q);
    if (mt) out.push(mt);
  }
  const uniq = [...new Set(out.map(s => s.trim()))].slice(0, 4);
  const result = uniq.length ? uniq : [q];
  c.q2en[key] = result; saveCache();
  return result;
}

/** 给搜索结果补中文名（先查缓存，未命中的去 MC 百科按英文名精确匹配） */
function cachedCnName(title) {
  const c = loadCache();
  const n = norm(title);
  if (c.en2cn[n] !== undefined) return c.en2cn[n] || null;
  for (const [cn, en] of Object.entries(POPULAR)) if (en && norm(en) === n) return cn.replace(/^[a-z]+/, m => m.toUpperCase());
  return undefined; // 未知
}

async function lookupCnNames(titles) {
  const c = loadCache();
  const result = {};
  const todo = [];
  for (const t of titles) {
    const v = cachedCnName(t);
    if (v === undefined) todo.push(t); else result[t] = v;
  }
  let i = 0;
  async function worker() {
    while (i < todo.length) {
      const t = todo[i++];
      let cn = null;
      try {
        const hits = await mcmod(t, 0);
        hits.forEach(h => { if (h.cn && h.en) c.en2cn[norm(h.en)] = h.cn; });
        const n = norm(t);
        const hit = hits.find(h => norm(h.en) === n) || hits.find(h => norm(h.en).replace(/ shaders?$/, '') === n.replace(/ shaders?$/, ''));
        cn = hit && hit.cn ? hit.cn : null;
      } catch { continue; } // 网络失败不写缓存，下次再试
      c.en2cn[norm(t)] = cn || '';
      result[t] = cn;
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  saveCache();
  return result;
}

module.exports = { hasCJK, translateQuery, lookupCnNames, cachedCnName, mcmod, parseTitle };
