// 多线程下载器：sha1 校验、校验缓存、断点续传、大文件分段并行、镜像回落、速度/剩余时间
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const mirror = require('./mirror');
const config = require('./config');

const UA = 'hlomc/0.99.0';

const HEADER_TIMEOUT = 12000;  // 12 秒拿不到响应头就换源 / 重试（防止“卡住”）
const IDLE_TIMEOUT = 15000;    // 下载中 15 秒没有任何数据就中断，从断点续传
const SEGMENT_MIN = 8 * 1024 * 1024;   // 大于 8 MB 的文件分段并行下载
const SEGMENTS = 6;

/* ---------- 全局字节统计（速度 / 剩余时间） ---------- */
const meter = { bytes: 0 };
function addBytes(n) { meter.bytes += n; }

/* ---------- 校验缓存：路径 -> 大小+修改时间+sha1。命中就不用重新计算 sha1，启动快很多 ---------- */
let vcache = null, vdirty = false, vtimer = null;
function cacheFile() { return path.join(config.DATA_DIR, 'verified.json'); }
function loadCache() {
  if (vcache) return vcache;
  try { vcache = JSON.parse(fs.readFileSync(cacheFile(), 'utf8')); } catch { vcache = {}; }
  return vcache;
}
function saveCacheSoon() {
  vdirty = true;
  if (vtimer) return;
  vtimer = setTimeout(flushCache, 2000);
}
function flushCache() {
  clearTimeout(vtimer); vtimer = null;
  if (!vdirty || !vcache) return;
  vdirty = false;
  try {
    fs.mkdirSync(path.dirname(cacheFile()), { recursive: true });
    fs.writeFileSync(cacheFile() + '.tmp', JSON.stringify(vcache));
    fs.renameSync(cacheFile() + '.tmp', cacheFile());
  } catch {}
}
function remember(file, sha1) {
  try { const st = fs.statSync(file); loadCache()[file] = [st.size, Math.floor(st.mtimeMs), sha1]; saveCacheSoon(); } catch {}
}

async function fetchWithFallback(url, opts = {}) {
  let lastErr;
  const list = opts.noMirror ? [url] : mirror.candidates(url);
  for (const u of list) {
    for (let attempt = 0; attempt < (opts.attempts || 3); attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error('请求超时 ' + u)), opts.timeout || HEADER_TIMEOUT);
      try {
        const res = await fetch(u, { redirect: 'follow', signal: ctrl.signal, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
        clearTimeout(timer);
        if (!res.ok) throw new Error(`HTTP ${res.status} ${u}`);
        res.abortController = ctrl;
        res.usedUrl = u;
        return res;
      } catch (e) {
        clearTimeout(timer);
        lastErr = e;
        if (/HTTP 40[34]/.test(e.message)) break; // 403/404 不重试，直接换源
        if (/HTTP 429/.test(e.message)) await new Promise(r => setTimeout(r, 1500 * (attempt + 1) + Math.random() * 1000));
        else await new Promise(r => setTimeout(r, 300 * (attempt + 1)));
      }
    }
  }
  throw lastErr;
}

/** 把响应体写入文件（可追加），长时间无数据则中断 */
async function streamToFile(res, file, append = false) {
  const out = fs.createWriteStream(file, { flags: append ? 'a' : 'w' });
  let idle;
  const kick = () => { clearTimeout(idle); idle = setTimeout(() => res.abortController && res.abortController.abort(new Error('下载停滞')), IDLE_TIMEOUT); };
  kick();
  const body = Readable.fromWeb(res.body);
  body.on('data', d => { kick(); addBytes(d.length); });
  try { await pipeline(body, out); } finally { clearTimeout(idle); }
}

async function readBody(res, kind) {
  const t = setTimeout(() => res.abortController && res.abortController.abort(new Error('读取超时')), IDLE_TIMEOUT);
  try { return kind === 'json' ? await res.json() : await res.text(); } finally { clearTimeout(t); }
}
async function getJSON(url, opts) { return readBody(await fetchWithFallback(url, opts), 'json'); }
async function getText(url, opts) { return readBody(await fetchWithFallback(url, opts), 'text'); }

function sha1File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    fs.createReadStream(file, { highWaterMark: 1 << 20 }).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

async function isValid(file, sha1, size) {
  let st;
  try { st = fs.statSync(file); } catch { return false; }
  if (size && st.size !== size) return false;
  if (!sha1) return st.size > 0;
  const c = loadCache()[file];
  if (c && c[0] === st.size && c[1] === Math.floor(st.mtimeMs) && c[2] === sha1) return true; // 校验缓存命中
  const ok = (await sha1File(file)) === sha1;
  if (ok) remember(file, sha1);
  return ok;
}

/** 大文件：按 Range 分段并行下载，再按顺序拼接 */
async function segmented(url, tmp, size) {
  const probe = await fetchWithFallback(url, { headers: { Range: 'bytes=0-0' } });
  const real = probe.usedUrl;
  try { probe.abortController.abort(); } catch {}
  if (probe.status !== 206) return false; // 服务器不支持分段
  const step = Math.ceil(size / SEGMENTS);
  const parts = [];
  await Promise.all(Array.from({ length: SEGMENTS }, async (_, i) => {
    const from = i * step, to = Math.min(size, from + step) - 1;
    const part = `${tmp}.${i}`;
    parts[i] = part;
    for (let a = 0; a < 4; a++) {
      let have = 0; try { have = fs.statSync(part).size; } catch {}
      if (have >= to - from + 1) return;
      try {
        const res = await fetchWithFallback(real, { noMirror: true, headers: { Range: `bytes=${from + have}-${to}` } });
        if (res.status !== 206) throw new Error('不支持分段');
        await streamToFile(res, part, true);
      } catch (e) { if (a === 3) throw e; }
    }
  }));
  const out = fs.openSync(tmp, 'w');
  try { for (const p of parts) { fs.writeSync(out, fs.readFileSync(p)); fs.rmSync(p, { force: true }); } } finally { fs.closeSync(out); }
  return true;
}

async function downloadFile({ url, path: dest, sha1, size }) {
  if (await isValid(dest, sha1, size)) return false;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + '.part';
  let lastErr;
  for (let i = 0; i < 4; i++) {
    try {
      let done = false;
      if (size && size >= SEGMENT_MIN) { try { done = await segmented(url, tmp, size); } catch (e) { lastErr = e; } }
      if (!done) {
        // 断点续传：.part 已有一部分就只请求剩下的
        let have = 0; try { have = fs.statSync(tmp).size; } catch {}
        if (size && have >= size) have = 0, fs.rmSync(tmp, { force: true });
        const res = await fetchWithFallback(url, have ? { headers: { Range: `bytes=${have}-` } } : {});
        await streamToFile(res, tmp, have > 0 && res.status === 206);
      }
    } catch (e) { lastErr = e; continue; } // 保留 .part，下一次从断点继续
    if (size) { const got = fs.statSync(tmp).size; if (got !== size) { lastErr = new Error(`大小不符 ${got}/${size}: ${url}`); if (got > size) fs.rmSync(tmp, { force: true }); continue; } }
    if (sha1 && (await sha1File(tmp)) !== sha1) { lastErr = new Error('SHA1 校验失败: ' + url); fs.rmSync(tmp, { force: true }); continue; }
    fs.renameSync(tmp, dest);
    if (sha1) remember(dest, sha1);
    return true;
  }
  throw lastErr;
}

/**
 * 批量下载
 * @param {Array<{url,path,sha1?,size?,optional?}>} tasks
 * @param {(p:{done,total,failed,current,speed,eta})=>void} onProgress
 */
async function downloadAll(tasks, onProgress = () => {}, concurrency) {
  concurrency = Math.max(1, Math.min(125, concurrency || config.load().concurrency || 125));
  const total = tasks.length;
  const totalBytes = tasks.reduce((s, t) => s + (t.size || 0), 0);
  let done = 0, idx = 0, doneBytes = 0;
  const failed = [];
  // 大文件先下（分段并行），小文件随后填满线程，避免最后几个大文件拖尾
  const order = tasks.slice().sort((a, b) => (b.size || 0) - (a.size || 0));
  const start = meter.bytes, t0 = Date.now();
  let lastEmit = 0, samples = [[t0, start]];
  const emit = (current, force) => {
    const now = Date.now();
    if (!force && now - lastEmit < 250) return;
    lastEmit = now;
    samples.push([now, meter.bytes]); if (samples.length > 12) samples.shift();
    const [t1, b1] = samples[0];
    const speed = now > t1 ? Math.max(0, (meter.bytes - b1) / ((now - t1) / 1000)) : 0;
    const left = totalBytes ? Math.max(0, totalBytes - doneBytes) : 0;
    onProgress({ done, total, failed: failed.length, current, speed: Math.round(speed), eta: speed > 1024 && left ? Math.round(left / speed) : null, bytes: meter.bytes - start });
  };
  const ticker = setInterval(() => emit(undefined), 500);
  async function worker() {
    while (idx < order.length) {
      const t = order[idx++];
      try { await downloadFile(t); }
      catch (e) { if (!t.optional) failed.push({ task: t, error: String(e.message || e) }); }
      done++; doneBytes += t.size || 0;
      emit(path.basename(t.path));
    }
  }
  try { await Promise.all(Array.from({ length: Math.min(concurrency, total || 1) }, worker)); }
  finally { clearInterval(ticker); flushCache(); }
  emit(undefined, true);
  if (failed.length) {
    const err = new Error(`${failed.length} 个文件下载失败，例如：${failed[0].task.url} (${failed[0].error})`);
    err.failed = failed;
    throw err;
  }
}

module.exports = { fetchWithFallback, getJSON, getText, downloadFile, downloadAll, sha1File, flushCache, UA };
