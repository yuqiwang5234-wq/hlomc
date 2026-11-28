// hlomc 渲染进程逻辑
const api = window.hlomc;
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let cfg = {}, remote = null, installed = [], runningVersion = null;
let resState = { type: 'mod', offset: 0, total: 0 };

function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), 2200);
}
const errText = e => {
  let m = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  if (m.startsWith('err.')) return t(m);
  const nf = m.match(/ENOENT: no such file or directory, (?:open|stat|scandir|rename) '([^']+)'/);
  if (nf) return t('err.enoent', nf[1]);
  return m;
};

/* ---------------- 任务进度 ---------------- */
const tasks = new Map();
let taskSeq = 0;
function newTask(title) {
  const id = 'task' + (++taskSeq);
  const el = document.createElement('div');
  el.className = 'task';
  el.innerHTML = `<div class="t-title">${esc(title)}</div><div class="t-stage">…</div><div class="bar"><div></div></div>`;
  $('#tasks').appendChild(el);
  tasks.set(id, el);
  return id;
}
function endTask(id, ok, msg) {
  const el = tasks.get(id); if (!el) return;
  el.classList.add(ok ? 'ok' : 'fail');
  el.querySelector('.t-stage').textContent = msg;
  el.querySelector('.bar > div').style.width = '100%';
  if (ok) { setTimeout(() => { el.remove(); tasks.delete(id); }, 2500); return; }
  // 失败：完整显示错误（不截断），点击复制，右上角 × 关闭
  el.title = t('task.clickCopy');
  el.onclick = e => {
    if (e.target.closest('.t-x')) { el.remove(); tasks.delete(id); return; }
    navigator.clipboard.writeText(msg).then(() => toast(t('crash.copied'))).catch(() => {});
  };
  el.insertAdjacentHTML('afterbegin', '<button class="t-x" title="×">×</button>');
  setTimeout(() => { if (el.isConnected) { el.remove(); tasks.delete(id); } }, 60000);
}
api.on('task:progress', d => {
  const el = tasks.get(d.taskId); if (!el) return;
  let s = t('task.' + d.stage);
  if (d.total) {
    s += ` ${d.done}/${d.total}`;
    el.querySelector('.bar > div').style.width = (d.done / d.total * 100).toFixed(1) + '%';
  }
  if (d.speed) s += ' · ' + fmtSpeed(d.speed);
  if (d.eta != null && d.done < d.total) s += ' · ' + t('task.eta', fmtEta(d.eta));
  if (d.current) el.dataset.cur = d.current;
  if (d.current && !d.speed) s += ' · ' + d.current;
  el.querySelector('.t-stage').textContent = s;
});
function fmtSpeed(b) { return b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB/s' : Math.round(b / 1024) + ' KB/s'; }
function fmtEta(s) { return s >= 3600 ? Math.floor(s / 3600) + 'h' + Math.round(s % 3600 / 60) + 'm' : s >= 60 ? Math.floor(s / 60) + 'm' + (s % 60) + 's' : s + 's'; }
async function runTask(title, okMsg, fn) {
  const id = newTask(title);
  try { const r = await fn(id); endTask(id, true, okMsg); return r; }
  catch (e) { endTask(id, false, t('task.failed', errText(e))); throw e; }
}

/* ---------------- 导航 ---------------- */
$$('.nav').forEach(b => b.onclick = () => {
  $$('.nav').forEach(x => x.classList.toggle('active', x === b));
  $$('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + b.dataset.page));
  if (b.dataset.page === 'download' && !remote) loadRemote();
  if (b.dataset.page === 'versions') renderInstalled();
  if (b.dataset.page === 'dv') refreshDV();
});
$$('.tab').forEach(b => b.onclick = () => {
  $$('.tab').forEach(x => x.classList.toggle('active', x === b));
  const tab = b.dataset.tab;
  $('#tab-game').classList.toggle('active', tab === 'game');
  $('#tab-res').classList.toggle('active', tab !== 'game');
  if (tab !== 'game') {
    resState.type = tab;
    $('#btnImportPack').classList.toggle('hidden', tab !== 'modpack');
    $('#targetRow').classList.toggle('hidden', tab === 'modpack');
    $('#resLoader').classList.toggle('hidden', tab === 'shader' || tab === 'resourcepack');
    searchRes(true);
  }
});
$('#btnMin').onclick = () => api.minimize();
$('#btnClose').onclick = () => api.close();

/* ---------------- 语言 ---------------- */
async function applyLang(lang, persist = true) {
  setLang(lang);
  $('#langQuick').value = lang; $('#sLanguage').value = lang;
  if (persist) cfg = await api.call('config:set', { language: lang });
  renderAccounts(); renderVersionSelect(); renderGameList(); renderInstalled(false);
}
$('#langQuick').onchange = e => applyLang(e.target.value);
$('#sLanguage').onchange = e => applyLang(e.target.value);

/* ---------------- 账号 ---------------- */
function renderAccounts() {
  const sel = $('#accountSelect');
  sel.innerHTML = cfg.accounts.map((a, i) => `<option value="${i}">${esc(a.name)}</option>`).join('');
  sel.value = cfg.selectedAccount;
  $('#btnRemoveAccount').disabled = !cfg.accounts.length;
}
$('#btnAddAccount').onclick = async () => {
  const name = $('#newAccountName').value.trim();
  try {
    cfg = await api.call('account:add', name);
    $('#newAccountName').value = ''; $('#accountErr').textContent = '';
    renderAccounts();
  } catch (e) { $('#accountErr').textContent = errText(e); }
};
$('#newAccountName').onkeydown = e => { if (e.key === 'Enter') $('#btnAddAccount').click(); };
$('#accountSelect').onchange = async e => { cfg = await api.call('config:set', { selectedAccount: Number(e.target.value) }); };
$('#btnRemoveAccount').onclick = async () => { cfg = await api.call('account:remove', Number($('#accountSelect').value)); renderAccounts(); };

/* ---------------- 已安装版本 ---------------- */
async function refreshInstalled() {
  installed = await api.call('versions:installed');
  renderVersionSelect(); renderInstalled(false); renderTargets();
}
function loaderBadge(v) { return (v.loader && v.loader !== 'vanilla' ? `<span class="badge ${v.loader}">${v.loader}</span>` : '') + (v.compat ? '<span class="badge hlo">hlo</span>' : ''); }
function renderVersionSelect() {
  const sel = $('#versionSelect');
  sel.innerHTML = installed.map(v => `<option value="${esc(v.id)}">${esc(v.id)}${v.loader !== 'vanilla' ? ' · ' + v.loader : ''}</option>`).join('');
  if (installed.some(v => v.id === cfg.selectedVersion)) sel.value = cfg.selectedVersion;
  $('#noVersionHint').classList.toggle('hidden', installed.length > 0);
}
$('#versionSelect').onchange = async e => { cfg = await api.call('config:set', { selectedVersion: e.target.value }); };
function renderInstalled() {
  const box = $('#installedList');
  if (!installed.length) { box.innerHTML = `<div class="empty">${t('ver.empty')}</div>`; return; }
  box.innerHTML = installed.map(v => `
    <div class="item"><div class="ph">⛏</div>
      <div class="meta"><div class="name">${esc(v.id)}${loaderBadge(v)}</div><div class="desc">${esc(v.inheritsFrom || v.type)}</div></div>
      <button class="ghost" data-act="select" data-id="${esc(v.id)}">${t('ver.select')}</button>
      <button class="ghost icon-btn" data-act="more" data-id="${esc(v.id)}" title="${t('ver.more')}">⋯</button>
    </div>`).join('');
}
let menuVersion = null;
function hideVerMenu() { $('#verMenu').classList.add('hidden'); menuVersion = null; }
document.addEventListener('click', e => { if (!e.target.closest('#verMenu') && !e.target.closest('[data-act=more]')) hideVerMenu(); });
$('#verMenu').onclick = e => {
  const b = e.target.closest('button'); if (!b || !menuVersion) return;
  const id = menuVersion; hideVerMenu();
  versionAction(b.dataset.act, id);
};
$('#installedList').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return;
  const id = b.dataset.id;
  if (b.dataset.act === 'more') {
    const m = $('#verMenu'), r = b.getBoundingClientRect();
    if (menuVersion === id && !m.classList.contains('hidden')) return hideVerMenu();
    menuVersion = id;
    m.classList.remove('hidden');
    m.style.top = Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8) + 'px';
    m.style.left = (r.right - m.offsetWidth) + 'px';
    return;
  }
  versionAction(b.dataset.act, id);
};
async function versionAction(act, id) {
  const b = { dataset: { act } };
  if (act === 'manage') return openManage(id);
  if (b.dataset.act === 'select') { cfg = await api.call('config:set', { selectedVersion: id }); renderVersionSelect(); $('.nav[data-page=launch]').click(); }
  if (b.dataset.act === 'folder') api.call('versions:openFolder', id);
  if (b.dataset.act === 'complete') runTask(t('ver.complete') + ' ' + id, t('task.done'), tid => api.call('versions:complete', tid, id)).catch(() => {});
  if (b.dataset.act === 'delete') {
    const deps = installed.filter(v => v.inheritsFrom === id).map(v => v.id);
    if (confirm(deps.length ? t('ver.confirmDeleteParent', id, deps.join('、')) : t('ver.confirmDelete', id))) { await api.call('versions:delete', id); refreshInstalled(); }
  }
}

/* ---------------- 版本管理（白色界面 + 十字架金光） ---------------- */
let manageId = null, manageType = 'mod', manageData = null, introTimer = null;
function openManage(id) {
  manageId = id; manageType = 'mod';
  const v = installed.find(x => x.id === id) || {};
  $('#manageTitle').textContent = id;
  $('#manageLoader').textContent = v.loader && v.loader !== 'vanilla' ? v.loader : '';
  const intro = $('#manageIntro'), body = $('#manageBody');
  body.classList.remove('show');
  intro.classList.remove('done', 'hidden');
  // 重新触发开场动画
  intro.querySelectorAll('div').forEach(el => { el.style.animation = 'none'; void el.offsetWidth; el.style.animation = ''; });
  $('#manage').classList.remove('hidden');
  clearTimeout(introTimer);
  introTimer = setTimeout(finishIntro, 1950);
  loadManage();
}
function finishIntro() {
  clearTimeout(introTimer);
  $('#manageIntro').classList.add('done');
  $('#manageBody').classList.add('show');
}
$('#manageIntro').onclick = finishIntro;
function closeManage() { $('#manage').classList.add('hidden'); clearTimeout(introTimer); manageId = null; }
$('#manageBack').onclick = closeManage;
document.addEventListener('keydown', e => { if (e.key === 'Escape' && manageId) closeManage(); });
$('#manageFolder').onclick = () => manageId && api.call('versions:openFolder', manageId);
async function loadManage() {
  try { manageData = await api.call('manage:list', manageId); } catch (e) { manageData = { mod: [], shader: [], resourcepack: [] }; toast(errText(e)); }
  renderCompat(manageData.compat);
  const on = a => a.filter(x => x.enabled).length;
  $('#mCountMod').textContent = t('manage.count', manageData.mod.length, on(manageData.mod));
  $('#mCountShader').textContent = t('manage.countShader', manageData.shader.length);
  $('#mTabMod').textContent = manageData.mod.length;
  $('#mTabShader').textContent = manageData.shader.length;
  $('#mTabRes').textContent = manageData.resourcepack.length;
  renderManageList();
}
function modTag(x) {
  if (manageType !== 'mod' || !x.loaders) return '';
  const v = installed.find(y => y.id === manageId) || {};
  if (!x.loaders.length) return '';
  if (v.loader && v.loader !== 'vanilla' && !x.loaders.includes(v.loader)) return `<span class="m-tag bad">${t('manage.incompatible', x.loaders.filter(l => l !== 'quilt' || x.loaders.length === 1).join('/'))}</span>`;
  return `<span class="m-tag">${x.loaders.filter(l => l !== 'quilt' || x.loaders.length === 1).join('/')}</span>`;
}
/* hlo 适配器：老版本兼容模式 */
function renderCompat(c) {
  if (!c) return;
  $('#hloCompatSw').checked = c.compat;
  $('#hloCompat').classList.toggle('on', c.compat);
  $('#hloSub').textContent = c.compat ? (c.bits32 ? t('hlo.on32') : t('hlo.on')) : (c.recommended ? t('hlo.recommended') : t('hlo.off'));
  $('#hloCompat').title = t('hlo.desc');
}
$('#hloCompatSw').onchange = async e => {
  try {
    const c = await api.call('manage:compat', manageId, e.target.checked);
    manageData.compat = c; renderCompat(c);
    toast(c.compat ? t('hlo.toastOn') : t('hlo.toastOff'));
    refreshInstalled();
  } catch (err) { toast(errText(err)); e.target.checked = !e.target.checked; }
};
function fmtSize(n) { return !n ? '' : n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
function renderManageList() {
  $$('.m-tab').forEach(b => b.classList.toggle('active', b.dataset.type === manageType));
  const items = (manageData && manageData[manageType]) || [];
  $('#manageList').innerHTML = items.length ? items.map(x => `
    <div class="m-row ${x.enabled ? '' : 'off'}">
      ${manageType === 'mod' ? `<label class="switch" title="${t(x.enabled ? 'manage.disable' : 'manage.enable')}"><input type="checkbox" data-do="toggle" data-file="${esc(x.file)}" ${x.enabled ? 'checked' : ''}/><i></i></label>` : ''}
      <div class="m-name">${esc(x.title || x.name)}${x.dir ? ' /' : ''}${x.title ? `<span class="m-sub">${esc(x.name)}</span>` : ''}${modTag(x)}</div>
      <div class="m-size">${fmtSize(x.size)}</div>
      <button class="del" data-do="remove" data-file="${esc(x.file)}">${t('ver.delete')}</button>
    </div>`).join('') : `<div class="m-empty">${t('manage.empty')}</div>`;
  const v = installed.find(x => x.id === manageId) || {};
  const vanilla = !v.loader || v.loader === 'vanilla';
  $('#manageHint').textContent = manageType === 'shader' ? t('manage.shaderHint') : (manageType === 'mod' && vanilla ? t('manage.vanillaHint') : '');
}
$$('.m-tab').forEach(b => b.onclick = () => { manageType = b.dataset.type; renderManageList(); });
$('#manageList').onclick = async e => {
  const el = e.target.closest('[data-do]'); if (!el) return;
  try {
    if (el.dataset.do === 'toggle') { await api.call('manage:toggle', manageId, manageType, el.dataset.file); await loadManage(); }
    if (el.dataset.do === 'remove' && confirm(t('manage.confirmRemove', el.dataset.file))) { await api.call('manage:remove', manageId, manageType, el.dataset.file); await loadManage(); }
  } catch (err) { toast(errText(err)); loadManage(); }
};
$$('.m-card').forEach(card => card.onclick = async e => {
  const b = e.target.closest('button'); if (!b) return;
  const type = card.dataset.type, id = manageId;
  if (b.dataset.do === 'import') {
    try {
      const r = await api.call('manage:import', id, type);
      if (!r) return;
      toast(t('manage.imported', r.ok.length) + (r.skipped.length ? ' ' + t('manage.skipped', r.skipped.length) : ''));
      manageType = type; await loadManage();
      if (type === 'mod') { try { const c = await api.call('mods:check', id); const w = c.issues.find(i => i.kind === 'wrongLoader' || i.kind === 'vanilla'); if (w) toast(w.kind === 'vanilla' ? t('mc.vanilla') : t('mc.wrongLoader', w.files.length, w.loader)); } catch {} }
    } catch (err) { toast(errText(err)); }
  }
  if (b.dataset.do === 'download') gotoDownload(type, id);
});
// 前往下载：切到下载页对应分类，并把“安装到”设为这个版本
function gotoDownload(type, id) {
  closeManage();
  $('.nav[data-page=download]').click();
  const v = installed.find(x => x.id === id);
  if (v) {
    $('#resTarget').value = id;
    if (remote) $('#resGameVer').value = v.inheritsFrom || v.id;
    if (v.loader !== 'vanilla') $('#resLoader').value = v.loader;
  }
  $(`.tab[data-tab=${type}]`).click();
}

// 安装完成后自动选中新版本（避免装了加载器却还在启动原版）
async function selectNew(id) {
  if (typeof id === 'string' && id) { cfg = await api.call('config:set', { selectedVersion: id }); }
  await refreshInstalled();
}

/* ---------------- 导入整合包（.mrpack / CurseForge .zip） ---------------- */
async function importPack() {
  let pick;
  try { pick = await api.call('modpack:pick'); } catch (e) { return toast(errText(e)); }
  if (!pick) return;
  const name = pick.name;
  try {
    const r = await runTask(t('pack.importing', name), t('task.installed', name), id => api.call('modpack:import', id, pick.file, name));
    await selectNew(r && r.id);
    if (r && r.missing && r.missing.length) alert(t('pack.missing', r.missing.length) + '\n\n' + r.missing.slice(0, 30).join('\n'));
  } catch {}
}
$('#btnVerImportPack').onclick = importPack;

/* ---------------- 启动 ---------------- */
// 启动前检查模组：有问题时弹窗，返回 'go' / 'cancel'
function modCheckDialog(v, r) {
  const L = l => ({ fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge' }[l] || l);
  const li = a => '<ul>' + a.slice(0, 12).map(x => `<li>${esc(x)}</li>`).join('') + (a.length > 12 ? `<li>… +${a.length - 12}</li>` : '') + '</ul>';
  const html = r.issues.map(i => {
    if (i.kind === 'vanilla') return `<div class="mc-issue"><b>${t('mc.vanilla')}</b>${t('mc.vanillaDesc', i.count)}</div>`;
    if (i.kind === 'wrongDir') return `<div class="mc-issue"><b>${t('mc.wrongDir', i.files.length)}</b>${t('mc.wrongDirDesc')}${li(i.files)}</div>`;
    if (i.kind === 'wrongLoader') return `<div class="mc-issue"><b>${t('mc.wrongLoader', i.files.length, L(i.loader))}</b>${t('mc.wrongLoaderDesc')}${li(i.files.map(f => `${f.name} (${f.loaders.map(L).join(' / ')})`))}</div>`;
    if (i.kind === 'noFabricApi') return `<div class="mc-issue"><b>${t('mc.noApi')}</b>${t('mc.noApiDesc')}${li(i.files)}</div>`;
    if (i.kind === 'missingDeps') return `<div class="mc-issue"><b>${t('mc.missingDeps', i.files.length)}</b>${t('mc.missingDepsDesc')}${li(i.files.map(f => `${f.name} → ${f.missing.join(', ')}`))}</div>`;
    if (i.kind === 'broken') return `<div class="mc-issue"><b>${t('mc.broken', i.files.length)}</b>${li(i.files)}</div>`;
    return '';
  }).join('');
  $('#mcIssues').innerHTML = html;
  const vanilla = r.issues.some(i => i.kind === 'vanilla');
  $('#mcFix').textContent = vanilla ? t('mc.installLoader') : t('mc.fix');
  $('#modCheckModal').classList.remove('hidden');
  return new Promise(res => {
    const close = val => { $('#modCheckModal').classList.add('hidden'); res(val); };
    $('#mcCancel').onclick = () => close('cancel');
    $('#mcAnyway').onclick = () => close('go');
    $('#mcFix').onclick = async () => {
      if (vanilla) { close('cancel'); $('.nav[data-page=download]').click(); $('.tab[data-tab=game]').click(); return; }
      $('#mcFix').disabled = true;
      try {
        const fr = await runTask(t('mc.fixing', v), t('mc.fixed'), id => api.call('mods:fix', id, v));
        const left = (await api.call('mods:check', v)).issues.filter(i => i.kind === 'missingDeps');
        if (left.length) { toast(t('mc.stillMissing', left[0].files.map(f => f.missing.join(', ')).join('; '))); close('cancel'); }
        else close('go');
        void fr;
      }
      catch { close('cancel'); }
      finally { $('#mcFix').disabled = false; }
    };
  });
}
$('#btnLaunch').onclick = async () => {
  const v = $('#versionSelect').value;
  if (!cfg.accounts.length) return toast(t('err.noAccount'));
  if (!v) return toast(t('err.noVersion'));
  try {
    const r = await api.call('mods:check', v);
    if (r.issues.length && await modCheckDialog(v, r) === 'cancel') return;
  } catch {}
  $('#btnLaunch').disabled = true;
  $('#gameLog').textContent = '';
  try {
    await runTask(t('task.launch', v), t('launch.running'), id => api.call('game:launch', id, v));
    runningVersion = v;
    $('#btnLaunch').textContent = t('launch.running');
    $('#btnKill').classList.remove('hidden');
  } catch { $('#btnLaunch').disabled = false; }
};
$('#btnKill').onclick = () => runningVersion && api.call('game:kill', runningVersion);
$('#btnToggleLog').onclick = () => $('#gameLog').classList.toggle('hidden');
api.on('game:log', d => {
  const log = $('#gameLog');
  log.textContent += d.line;
  if (log.textContent.length > 200000) log.textContent = log.textContent.slice(-150000);
  log.scrollTop = log.scrollHeight;
});
api.on('game:exit', d => {
  runningVersion = null;
  $('#btnLaunch').disabled = false; $('#btnLaunch').textContent = t('launch.button');
  $('#btnKill').classList.add('hidden');
  if (d.crashed) showCrash(d);
});
function showCrash(d) {
  const reasons = (d.reasons || []).map(k => t(k));
  if (!reasons.length) reasons.push((d.early ? t('crash.early') + ' ' : '') + t('crash.unknown'));
  $('#crashReason').innerHTML = esc(t('crash.code', d.code == null ? '?' : d.code)) + reasons.map(esc).join('<br>');
  const lines = (d.log || '').split(/\r?\n/);
  $('#crashLog').textContent = lines.slice(-60).join('\n');
  $('#crashLog').scrollTop = 1e9;
  $('#crashModal').classList.remove('hidden');
  $('#crashCopy').onclick = () => { navigator.clipboard.writeText(d.log || ''); toast(t('crash.copied')); };
}
$('#crashClose').onclick = () => $('#crashModal').classList.add('hidden');

/* ---------------- 下载：游戏本体 ---------------- */
async function loadRemote() {
  $('#gameList').innerHTML = `<div class="empty">${t('dl.loading')}</div>`;
  try { remote = await api.call('versions:remote'); renderGameList(); fillGameVersions(); }
  catch (e) { $('#gameList').innerHTML = `<div class="empty">${esc(errText(e))}</div>`; }
}
function renderGameList() {
  if (!remote) return;
  const q = $('#fGameSearch').value.trim();
  const show = { release: $('#fRelease').checked, snapshot: $('#fSnapshot').checked, old_beta: $('#fOld').checked, old_alpha: $('#fOld').checked };
  const list = remote.versions.filter(v => show[v.type] && (!q || v.id.includes(q))).slice(0, 300);
  const label = { release: t('dl.release'), snapshot: t('dl.snapshot'), old_beta: t('dl.old'), old_alpha: t('dl.old') };
  const cls = { release: 'release', snapshot: 'snapshot', old_beta: 'old', old_alpha: 'old' };
  $('#gameList').innerHTML = list.map(v => `
    <div class="item"><div class="ph">⛰</div>
      <div class="meta"><div class="name">${esc(v.id)}<span class="badge ${cls[v.type]}">${label[v.type]}</span>${v.id === remote.latest.release ? '<span class="badge release">latest</span>' : ''}</div>
      <div class="desc">${new Date(v.releaseTime).toLocaleDateString(LANG)}</div></div>
      <button class="primary" data-id="${esc(v.id)}">${t('dl.install')}</button></div>`).join('') || `<div class="empty">${t('dl.noResult')}</div>`;
}
['#fRelease', '#fSnapshot', '#fOld'].forEach(s => $(s).onchange = renderGameList);
$('#fGameSearch').oninput = renderGameList;
$('#gameList').onclick = e => { const b = e.target.closest('button'); if (b) openInstallModal(b.dataset.id); };

let modalMc = null;
function openInstallModal(mc) {
  modalMc = mc;
  $('#mTitle').textContent = mc;
  $('#mName').value = mc;
  document.querySelector('input[name=loader][value=vanilla]').checked = true;
  $('#mLoaderVerField').classList.add('hidden');
  $('#modal').classList.remove('hidden');
}
$$('input[name=loader]').forEach(r => r.onchange = async () => {
  const loader = r.value;
  if (loader === 'vanilla') { $('#mLoaderVerField').classList.add('hidden'); $('#mName').value = modalMc; return; }
  $('#mLoaderVerField').classList.remove('hidden');
  const sel = $('#mLoaderVer');
  sel.innerHTML = `<option>${t('dl.loading')}</option>`;
  try {
    const list = await api.call('loader:list', loader, modalMc);
    sel.innerHTML = list.length ? list.slice(0, 80).map(v => `<option value="${esc(v.version)}">${esc(v.version)}${v.stable ? '' : ' (beta)'}</option>`).join('') : `<option value="">${t('dl.noResult')}</option>`;
    const updateName = () => { $('#mName').value = sel.value ? `${modalMc}-${loader}-${sel.value}` : modalMc; };
    sel.onchange = updateName; updateName();
  } catch (e) { sel.innerHTML = `<option value="">${esc(errText(e))}</option>`; }
});
$('#mCancel').onclick = () => $('#modal').classList.add('hidden');
$('#mOk').onclick = () => {
  const loader = document.querySelector('input[name=loader]:checked').value;
  const loaderVersion = $('#mLoaderVer').value;
  if (loader !== 'vanilla' && !loaderVersion) return;
  const name = $('#mName').value.trim().replace(/[\\/:*?"<>|]/g, '_') || modalMc;
  $('#modal').classList.add('hidden');
  runTask(t('task.installing', name), t('task.installed', name), id => api.call('install:game', id, { mc: modalMc, loader, loaderVersion, name }))
    .then(selectNew).catch(() => {});
};

/* ---------------- 下载：模组 / 光影 / 整合包 / 资源包 ---------------- */
function fillGameVersions() {
  if (!remote) return;
  const releases = remote.versions.filter(v => v.type === 'release').map(v => v.id);
  $('#resGameVer').innerHTML = `<option value="">${t('dl.anyVersion')}</option>` + releases.map(v => `<option>${v}</option>`).join('');
}
function renderTargets() {
  const sel = $('#resTarget');
  const prev = sel.value;
  sel.innerHTML = installed.map(v => `<option value="${esc(v.id)}">${esc(v.id)}${v.loader !== 'vanilla' ? ' · ' + v.loader : ''}</option>`).join('');
  if (prev) sel.value = prev; else if (cfg.selectedVersion) sel.value = cfg.selectedVersion;
}
// 选择目标版本时，自动填入它的游戏版本与加载器作为筛选
$('#resTarget').onchange = () => {
  const v = installed.find(x => x.id === $('#resTarget').value);
  if (!v) return;
  $('#resGameVer').value = v.inheritsFrom || v.id;
  if (v.loader !== 'vanilla') $('#resLoader').value = v.loader;
  searchRes(true);
};
// 名称显示：有中文名时显示“中文名 English Name”
function nameHtml(title, cnName) {
  return cnName ? `<span class="cn">${esc(cnName)}</span><span class="en">${esc(title)}</span>` : `<span class="cn">${esc(title)}</span>`;
}
async function fillCnNames(titles) {
  if (!titles.length) return;
  try {
    const map = await api.call('mod:cnNames', titles);
    $$('#resList .name[data-title]').forEach(el => {
      const cnName = map[el.dataset.title];
      if (!cnName) return;
      const badges = [...el.querySelectorAll('.badge')].map(b => b.outerHTML).join('');
      el.innerHTML = nameHtml(el.dataset.title, cnName) + badges;
    });
  } catch {}
}
async function searchRes(reset) {
  if (reset) { resState.offset = 0; $('#resList').innerHTML = `<div class="empty">${t('dl.loading')}</div>`; }
  if (!remote) { try { remote = await api.call('versions:remote'); fillGameVersions(); renderGameList(); } catch {} }
  try {
    const r = await api.call('mod:search', {
      query: $('#resQuery').value.trim(), type: resState.type,
      gameVersion: $('#resGameVer').value, loader: $('#resLoader').value, offset: resState.offset, limit: 20,
      sort: $('#resQuery').value.trim() ? 'relevance' : 'downloads'
    });
    resState.total = r.total_hits;
    const html = r.hits.map(h => `
      <div class="item">${h.icon_url ? `<img src="${esc(h.icon_url)}" loading="lazy" />` : '<div class="ph">◆</div>'}
        <div class="meta"><div class="name" data-title="${esc(h.title)}">${nameHtml(h.title, h.title_cn)}${(h.categories || []).filter(c => ['fabric', 'forge', 'neoforge', 'quilt'].includes(c)).map(c => `<span class="badge ${c}">${c}</span>`).join('')}</div>
          <div class="desc">${esc(h.description)}</div>
          <div class="desc">${esc(h.author)} · ${Number(h.downloads).toLocaleString()} ${t('dl.downloads')}</div></div>
        <button class="primary" data-id="${esc(h.project_id)}" data-title="${esc(h.title)}">${t('dl.install')}</button></div>`).join('');
    const tr = (r.translated || []).filter(Boolean);
    $('#resHint').textContent = tr.length ? t('dl.translated', tr.join(' / ')) : '';
    $('#resHint').classList.toggle('hidden', !tr.length);
    if (reset) $('#resList').innerHTML = html || `<div class="empty">${t('dl.noResult')}</div>`;
    else $('#resList').insertAdjacentHTML('beforeend', html);
    resState.offset += r.hits.length;
    fillCnNames(r.hits.filter(h => h.title_cn === undefined).map(h => h.title));
    $('#btnResMore').classList.toggle('hidden', resState.offset >= resState.total);
  } catch (e) { $('#resList').innerHTML = `<div class="empty">${esc(errText(e))}</div>`; }
}
$('#btnResSearch').onclick = () => searchRes(true);
$('#resQuery').onkeydown = e => { if (e.key === 'Enter') searchRes(true); };
$('#resGameVer').onchange = () => searchRes(true);
$('#resLoader').onchange = () => searchRes(true);
$('#btnResMore').onclick = () => searchRes(false);
$('#resList').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  const title = b.dataset.title;
  if (resState.type === 'modpack') {
    runTask(t('task.installing', title), t('task.installed', title), id => api.call('modpack:install', id, { projectId: b.dataset.id, name: title }))
      .then(selectNew).catch(() => {});
    return;
  }
  const target = installed.find(v => v.id === $('#resTarget').value);
  if (!target) return toast(t('dl.mustSelectTarget'));
  if (resState.type === 'mod' && target.loader === 'vanilla') return toast(t('mc.vanillaTarget'));
  const gameVersion = $('#resGameVer').value || target.inheritsFrom || target.id;
  const loader = target.loader !== 'vanilla' ? target.loader : ($('#resLoader').value || undefined);
  runTask(t('task.installing', title), t('task.installed', title),
    id => api.call('mod:install', id, { projectId: b.dataset.id, type: resState.type, gameVersion, loader, versionId: target.id })).catch(() => {});
};
$('#btnImportPack').onclick = importPack;

/* ---------------- 设置 ---------------- */
function renderSettings() {
  $('#sSplash').checked = cfg.playSplash;
  $('#sGameDir').value = cfg.gameDir;
  $('#sSource').value = cfg.downloadSource;
  $('#sModSource').value = cfg.modSource;
  $('#sConcurrency').value = cfg.concurrency;
  $('#sMemory').value = cfg.maxMemoryMB; $('#memVal').textContent = (cfg.maxMemoryMB / 1024).toFixed(1) + ' GB';
  $('#sWidth').value = cfg.windowWidth; $('#sHeight').value = cfg.windowHeight;
  $('#sJvm').value = cfg.jvmArgs;
  renderJava([]);
}
function renderJava(list) {
  const opts = [`<option value="">${t('set.javaAuto')}</option>`];
  const known = new Set();
  for (const j of list) { known.add(j.path); opts.push(`<option value="${esc(j.path)}">Java ${esc(j.version)} — ${esc(j.path)}</option>`); }
  if (cfg.javaPath && !known.has(cfg.javaPath)) opts.push(`<option value="${esc(cfg.javaPath)}">${esc(cfg.javaPath)}</option>`);
  $('#sJava').innerHTML = opts.join(''); $('#sJava').value = cfg.javaPath || '';
}
const saveSetting = async patch => { cfg = await api.call('config:set', patch); toast(t('set.saved')); };
$('#sSplash').onchange = e => saveSetting({ playSplash: e.target.checked });
$('#sSource').onchange = e => saveSetting({ downloadSource: e.target.value });
$('#sModSource').onchange = e => saveSetting({ modSource: e.target.value });
$('#sConcurrency').onchange = e => saveSetting({ concurrency: Math.max(1, Math.min(125, Number(e.target.value) || 125)) });
$('#sMemory').oninput = e => { $('#memVal').textContent = (e.target.value / 1024).toFixed(1) + ' GB'; };
$('#sMemory').onchange = e => saveSetting({ maxMemoryMB: Number(e.target.value) });
$('#sWidth').onchange = e => saveSetting({ windowWidth: Number(e.target.value) || 854 });
$('#sHeight').onchange = e => saveSetting({ windowHeight: Number(e.target.value) || 480 });
$('#sJvm').onchange = e => saveSetting({ jvmArgs: e.target.value.trim() });
$('#sJava').onchange = e => saveSetting({ javaPath: e.target.value });
$('#btnJavaDetect').onclick = async () => { $('#btnJavaDetect').disabled = true; try { renderJava(await api.call('java:detect')); } finally { $('#btnJavaDetect').disabled = false; } };
$('#btnJavaPick').onclick = async () => { const p = await api.call('java:pick'); if (p) { await saveSetting({ javaPath: p }); renderJava([]); } };
$('#btnGameDir').onclick = async () => { const d = await api.call('dir:pick'); if (d) { await saveSetting({ gameDir: d }); $('#sGameDir').value = d; refreshInstalled(); } };

/* ---------------- 启动流程 ---------------- */
(async function boot() {
  cfg = await api.call('config:get');
  setLang(cfg.language);
  const showApp = () => {
    $('#splash').classList.add('hidden'); $('#skipHint').classList.add('hidden');
    $('#app').classList.remove('hidden');
  };
  if (cfg.playSplash) playSplash($('#splash'), showApp); else showApp();
  $('#langQuick').value = cfg.language; $('#sLanguage').value = cfg.language;
  renderAccounts(); renderSettings();
  await refreshInstalled();
})();

/* ---------------- 左上角 hlomc：密码小框 ----------------
   密码不写在代码里：手机号用密码派生的密钥（PBKDF2 + AES-GCM）加密，只有输入正确密码才能解开 */
const SECRET = { salt: 'fSRMEE2IRT3Txv3+xwhWLg==', iv: 'oyfqCclD6yMAIDJ0', ct: 'YtEzVYoEUKCE96MDLiO+Na0xBzyr2soxOPRX' };
const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function unlockSecret(pwd) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pwd), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64(SECRET.salt), iterations: 300000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(SECRET.iv) }, key, b64(SECRET.ct)));
}
function openSecret() {
  $('#secretPwd').value = '';
  $('#secretErr').classList.add('hidden');
  $('#secretResult').classList.add('hidden');
  $('#secretPwd').classList.remove('hidden');
  $('#secretOk').classList.remove('hidden');
  $('#secretModal h3').textContent = t('secret.title');
  $('#secretClose').textContent = t('common.cancel');
  $('#secretModal').classList.remove('hidden');
  setTimeout(() => $('#secretPwd').focus(), 50);
}
async function trySecret() {
  const pwd = $('#secretPwd').value;
  if (!pwd) return;
  $('#secretOk').disabled = true;
  try {
    $('#secretPhone').textContent = await unlockSecret(pwd);
    $('#secretResult').classList.remove('hidden');
    $('#secretErr').classList.add('hidden');
    $('#secretPwd').classList.add('hidden');
    $('#secretOk').classList.add('hidden');
    $('#secretModal h3').textContent = t('secret.contact');
    $('#secretClose').textContent = t('secret.close');
  } catch {
    $('#secretErr').classList.remove('hidden');
    const box = $('#secretModal .secret-box'); box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake');
    $('#secretPwd').select();
  } finally { $('#secretOk').disabled = false; }
}
$('#brandLogo').onclick = openSecret;
$('#secretOk').onclick = trySecret;
$('#secretPwd').onkeydown = e => { if (e.key === 'Enter') trySecret(); if (e.key === 'Escape') $('#secretModal').classList.add('hidden'); };
$('#secretClose').onclick = () => $('#secretModal').classList.add('hidden');
$('#authorMail').onclick = e => { e.preventDefault(); api.openUrl('mailto:xhchddu78@outlook.com'); };

/* ---------------- DV 通行卡（hlo 服务器） ---------------- */
let dv = { logged: false };
const fmtMB = b => (b / 1048576).toFixed(2) + ' MB';
function renderDV() {
  const conn = $('#dvConn');
  conn.className = 'dv-conn ' + (dv.logged ? (dv.offline ? 'off' : 'on') : '');
  conn.textContent = dv.logged ? (dv.offline ? t('dv.offline') : t('dv.online')) : t('dv.notLogged');
  $('#dvLogin').classList.toggle('hidden', !!dv.logged);
  $('#dvMain').classList.toggle('hidden', !dv.logged);
  const chip = $('#dvChip');
  if (!dv.logged) { chip.classList.add('hidden'); return; }
  const cards = dv.cards || [];
  const cur = cards.find(c => c.number === dv.card);
  $('#dvEmailShow').textContent = dv.email || '';
  $('#dvNum').textContent = cur ? cur.number : '—';
  $('#dvName').textContent = cur ? cur.name : '';
  $('#dvBal').textContent = cur ? fmtMB(cur.balance) : t('dv.noCard');
  const p = dv.play || { pending_sec: 0, total_sec: 0, earned_mb: 0 };
  const left = Math.max(0, Math.ceil((600 - p.pending_sec) / 60));
  let line = t(dv.ticking ? 'dv.playLive' : 'dv.playIdle', left, Math.floor(p.total_sec / 60), p.earned_mb);
  if (p.daily_cap_mb != null) line += ' · ' + (p.today_mb >= p.daily_cap_mb ? t('dv.capped', p.daily_cap_mb) : t('dv.today', p.today_mb, p.daily_cap_mb));
  $('#dvPlay').textContent = line;
  $('#dvBarFill').style.width = Math.min(100, p.pending_sec / 6) + '%';
  $('#dvList').innerHTML = cards.length ? cards.map(c => `<div class="dv-item ${c.number === dv.card ? 'on' : ''}" data-num="${esc(c.number)}"><b>${esc(c.number)}</b><span>${esc(c.name)}</span><span>${fmtMB(c.balance)}</span></div>`).join('') : `<p class="muted small">${t('dv.noCardTip')}</p>`;
  chip.classList.toggle('hidden', !cur);
  chip.classList.toggle('live', !!dv.ticking);
  if (cur) chip.innerHTML = `<b>◈ ${esc(cur.number)}</b><span>${fmtMB(cur.balance)}</span><span class="muted">${dv.ticking ? t('dv.chipLive', left) : t('dv.chipIdle')}</span>`;
}
async function refreshDV() {
  try { dv = await api.call('hlo:status'); } catch (e) { dv = { logged: false }; }
  renderDV();
}
$('#dvBtnLogin').onclick = async () => {
  $('#dvErr').textContent = '';
  const btn = $('#dvBtnLogin'); btn.disabled = true;
  try { dv = await api.call('hlo:login', $('#dvEmail').value, $('#dvPwd').value); $('#dvPwd').value = ''; renderDV(); toast(t('dv.loggedIn')); }
  catch (e) { $('#dvErr').textContent = errText(e); }
  finally { btn.disabled = false; }
};
$('#dvPwd').onkeydown = e => { if (e.key === 'Enter') $('#dvBtnLogin').click(); };
$('#dvBtnSite').onclick = () => api.openUrl(dv.site || 'https://yuqiwang5234-hlo.static.hf.space');
$('#dvBtnShop').onclick = () => api.openUrl(dv.site || 'https://yuqiwang5234-hlo.static.hf.space');
$('#dvBtnLogout').onclick = async () => { dv = await api.call('hlo:logout'); renderDV(); };
$('#dvBtnNew').onclick = async () => {
  try { const c = await api.call('hlo:createCard', ''); await refreshDV(); toast(c && c.giftDenied ? t('dv.giftDenied') : t('dv.created')); } catch (e) { toast(errText(e)); }
};
$('#dvList').onclick = async e => {
  const it = e.target.closest('.dv-item'); if (!it) return;
  dv = await api.call('hlo:bind', it.dataset.num); renderDV();
};
$('#dvChip').onclick = () => $('.nav[data-page=dv]').click();
api.on('hlo:tick', r => {
  if (r.error) { if (dv.logged) { dv.offline = r.error === 'err.hloNet'; renderDV(); } return; }
  dv.offline = false; dv.ticking = true;
  dv.play = { pending_sec: r.pending_sec, total_sec: r.total_sec, earned_mb: r.earned_mb, today_mb: r.today_mb, daily_cap_mb: r.daily_cap_mb };
  const c = (dv.cards || []).find(x => x.number === r.card); if (c) c.balance = r.balance;
  if (r.awarded_mb > 0) toast(t('dv.reward', r.awarded_mb));
  renderDV();
});
api.on('game:exit', () => { setTimeout(refreshDV, 500); });
refreshDV();
