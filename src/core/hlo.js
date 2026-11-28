// hlo 服务器（官网 + DV 通行卡）：登录、卡片、游戏时长奖励
// 后端是 Supabase：公开的 anon key 只能做“登录后本人能做的事”，余额只能由服务器函数修改。
const fs = require('fs');
const path = require('path');
const config = require('./config');

const HLO = {
  url: 'https://nnqkvylsrprhnmrxrvdr.supabase.co',
  anon: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5ucWt2eWxzcnByaG5tcnhydmRyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU4NjgxMDMsImV4cCI6MjExMTQ0NDEwM30.j4_W9AL46Chdea5ziPRi3abp22u3rB6_zHh-yj0atM8',
  site: 'https://yuqiwang5234-hlo.static.hf.space'
};
const TICK_MS = 60 * 1000; // 每分钟报一次在线

function sessFile() { return path.join(config.DATA_DIR, 'hlo-session.json'); }
function loadSess() { try { return JSON.parse(fs.readFileSync(sessFile(), 'utf8')); } catch { return null; } }
function saveSess(s) {
  fs.mkdirSync(path.dirname(sessFile()), { recursive: true });
  if (s) fs.writeFileSync(sessFile(), JSON.stringify(s)); else fs.rmSync(sessFile(), { force: true });
}

async function req(method, p, body, token) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(HLO.url + p, {
      method, signal: ctrl.signal,
      headers: { apikey: HLO.anon, 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) {
      const msg = (data && (data.msg || data.message || data.error_description || data.error)) || ('HTTP ' + res.status);
      const e = new Error(/Invalid login credentials/i.test(msg) ? 'err.hloLogin' : msg);
      e.status = res.status; throw e;
    }
    return data;
  } catch (e) {
    if (e.name === 'AbortError' || /fetch failed/i.test(e.message)) throw new Error('err.hloNet');
    throw e;
  } finally { clearTimeout(timer); }
}

function keep(d, card) {
  const raw = d.user && d.user.email || '';
  const shown = /@phone\.hlo\.invalid$/.test(raw) ? '+' + raw.split('@')[0] : raw; // 手机号账号显示成号码
  const s = { access: d.access_token, refresh: d.refresh_token, expires: Date.now() + (d.expires_in || 3600) * 1000, email: shown, card: card || null };
  saveSess(s); return s;
}

/** 有效的登录态（过期前 2 分钟自动续期），没登录返回 null */
async function session() {
  const s = loadSess();
  if (!s) return null;
  if (Date.now() < s.expires - 120000) return s;
  try { return keep(await req('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: s.refresh }), s.card); }
  catch (e) { if (e.status === 400 || e.status === 401) { saveSess(null); return null; } throw e; }
}

/** 官网手机号注册的账号在后台存成 <国家码+号码>@phone.hlo.invalid（11 位 1 开头默认补 86），与官网规则一致 */
function toLoginEmail(input) {
  const v = String(input || '').trim();
  if (v.includes('@')) return v;
  let n = v.replace(/[\s\-()（）]/g, '').replace(/^\+/, '');
  if (/^1\d{10}$/.test(n)) n = '86' + n;
  return n + '@phone.hlo.invalid';
}

async function login(email, password) {
  const d = await req('POST', '/auth/v1/token?grant_type=password', { email: toLoginEmail(email), password });
  const s = keep(d, null);
  const cards = await listCards();
  if (cards.length) bind(cards[0].number);
  return status();
}
function logout() { stopTicking(); saveSess(null); }

async function listCards() {
  const s = await session(); if (!s) return [];
  return req('GET', '/rest/v1/cards?select=number,name,balance,created_at&order=created_at.asc', null, s.access);
}
/** 本机持久化的随机设备 ID（字母数字，32 位），官网用它防止重复领取首卡赠送 */
function deviceId() {
  const f = path.join(config.DATA_DIR, 'hlo-device.json');
  try { const id = JSON.parse(fs.readFileSync(f, 'utf8')).id; if (/^[A-Za-z0-9]{8,64}$/.test(id)) return id; } catch {}
  const id = require('crypto').randomBytes(16).toString('hex');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ id }));
  return id;
}
/** 机器特征指纹：CPU 型号、核数、内存、系统与架构的 SHA-256 前 40 位（不含任何个人信息） */
function fingerprint() {
  const os = require('os');
  const cpu = (os.cpus()[0] || {}).model || '';
  const raw = [cpu, os.cpus().length, Math.round(os.totalmem() / 1073741824), os.platform(), os.release(), os.arch(), os.hostname()].join('|');
  return require('crypto').createHash('sha256').update(raw).digest('hex').slice(0, 40);
}

async function createCard(name) {
  const s = await session(); if (!s) throw new Error('err.hloNotLogged');
  const before = (await listCards()).length;
  const c = await req('POST', '/rest/v1/rpc/create_card', { p_name: name || '', p_device: deviceId(), p_fp: fingerprint() }, s.access);
  if (!s.card) bind(c.number);
  // 首张卡却是 0 余额：这台设备或网络已经领过赠送
  return { ...c, giftDenied: before === 0 && Number(c.balance) === 0 };
}
function bind(number) { const s = loadSess(); if (s) { s.card = number; saveSess(s); } }

async function status() {
  const s = await session();
  if (!s) return { logged: false, site: HLO.site };
  let cards = [], play = null;
  try {
    cards = await listCards();
    const r = await req('GET', '/rest/v1/play_sessions?select=pending_sec,total_sec,earned_mb', null, s.access);
    play = r && r[0] || null;
    if (play && lastDaily) Object.assign(play, lastDaily);
  } catch (e) { if (e.message !== 'err.hloNet') throw e; return { logged: true, offline: true, email: s.email, card: s.card, cards: [], site: HLO.site }; }
  if (s.card && !cards.some(c => c.number === s.card)) { s.card = cards[0] ? cards[0].number : null; bind(s.card); }
  return { logged: true, email: s.email, card: s.card, cards, play, site: HLO.site, ticking: !!timer };
}

/* ---------- 游戏时长：游戏运行期间每分钟报一次 ---------- */
let timer = null, onTickCb = () => {}, lastDaily = null;
async function tick() {
  try {
    const s = await session();
    if (!s || !s.card) return;
    const r = await req('POST', '/rest/v1/rpc/play_tick', { p_card: s.card }, s.access);
    if (r && r.daily_cap_mb != null) lastDaily = { today_mb: r.today_mb, daily_cap_mb: r.daily_cap_mb };
    onTickCb({ ...r, card: s.card });
  } catch (e) { onTickCb({ error: e.message }); }
}
function startTicking(cb) {
  if (cb) onTickCb = cb;
  if (timer) return;
  tick();
  timer = setInterval(tick, TICK_MS);
}
function stopTicking() { if (timer) { clearInterval(timer); timer = null; } }

module.exports = { deviceId, fingerprint, toLoginEmail, HLO, login, logout, status, listCards, createCard, bind, startTicking, stopTicking, tick, session };
