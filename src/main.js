// hlomc 0.99.0 - Electron 主进程
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const config = require('./core/config');
const versions = require('./core/versions');
const loaders = require('./core/loaders');
const modrinth = require('./core/modrinth');
const java = require('./core/java');
const auth = require('./core/auth');
const launcher = require('./core/launch');

let win;
const running = new Map();

function createWindow() {
  win = new BrowserWindow({
    width: 1000, height: 640, minWidth: 880, minHeight: 560,
    frame: false, backgroundColor: '#000000', show: false,
    title: 'hlomc 0.99.0',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
}

const send = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };
const progress = (taskId) => (stage, p) => send('task:progress', { taskId, stage, ...(p || {}) });

// 统一包装：任务进度通过 task:progress 推送
function handle(name, fn) {
  ipcMain.handle(name, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; }
    catch (e) { console.error(name, e); return { ok: false, error: String(e.message || e) }; }
  });
}

handle('config:get', () => config.load());
handle('config:set', patch => config.save(patch));
handle('app:info', () => ({ version: app.getVersion(), dataDir: config.DATA_DIR, platform: process.platform }));

handle('account:add', name => {
  const err = auth.validateName(name);
  if (err) throw new Error(err);
  const cfg = config.load();
  const accounts = cfg.accounts.filter(a => a.name !== name);
  accounts.push(auth.createOffline(name));
  return config.save({ accounts, selectedAccount: accounts.length - 1 });
});
handle('account:remove', idx => {
  const cfg = config.load();
  const accounts = cfg.accounts.filter((_, i) => i !== idx);
  return config.save({ accounts, selectedAccount: Math.min(cfg.selectedAccount, accounts.length - 1) });
});

handle('versions:remote', () => versions.listRemote());
handle('versions:installed', () => versions.listInstalled());
handle('versions:complete', (taskId, id) => versions.completeFiles(id, progress(taskId)));
handle('versions:delete', id => versions.deleteVersion(id));
handle('versions:openFolder', id => shell.openPath(id ? versions.gameDirFor(id) : config.gamePaths().root));
handle('loader:list', (loader, mc) => loaders.listLoaderVersions(loader, mc));
handle('install:game', (taskId, opts) => opts.loader && opts.loader !== 'vanilla'
  ? loaders.install(opts, progress(taskId), l => send('task:log', { taskId, line: l }))
  : versions.installVanilla(opts.mc, progress(taskId), opts.name));

handle('mod:search', o => modrinth.search(o));
handle('mod:cnNames', titles => require('./core/cnsearch').lookupCnNames(titles));
handle('mod:versions', (id, o) => modrinth.projectVersions(id, o));
handle('mod:install', (taskId, o) => modrinth.installProject(o, progress(taskId)));
handle('modpack:install', (taskId, o) => modrinth.installModpack(o, progress(taskId), l => send('task:log', { taskId, line: l })));
handle('modpack:pick', async () => {
  const r = await dialog.showOpenDialog(win, { filters: [{ name: 'Modpack (.mrpack / CurseForge .zip)', extensions: ['mrpack', 'zip'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  const kind = require('./core/modpack').detect(file);
  if (!kind) throw new Error('err.packFormat');
  return { file, kind, name: path.basename(file).replace(/\.(mrpack|zip)$/i, '') };
});
handle('modpack:import', (taskId, file, name) => require('./core/modpack').importLocal(file, progress(taskId), l => send('task:log', { taskId, line: l }), name));

// 启动前模组检查
const modcheck = require('./core/modcheck');
handle('mods:check', id => modcheck.check(id));
handle('mods:fix', async (taskId, id) => {
  const r = modcheck.fix(id);
  if (r.needFabricApi && r.mc) {
    // Fabric API（Modrinth 项目 P7dR8mSH）
    const files = await modrinth.installProject({ projectId: 'P7dR8mSH', type: 'mod', gameVersion: r.mc, loader: r.loader === 'quilt' ? 'fabric' : r.loader, versionId: id }, progress(taskId));
    r.done.push(...files.map(f => 'install:' + f));
  }
  const deps = await modcheck.installMissingDeps(id, modcheck.check(id), progress(taskId));
  r.done.push(...deps.installed.map(f => 'install:' + f));
  r.unresolved = deps.unresolved;
  return r;
});

// 版本管理
const manage = require('./core/manage');
handle('manage:list', id => manage.list(id));
// hlo 服务器 / DV 通行卡
const hlo = require('./core/hlo');
handle('hlo:status', () => hlo.status());
handle('hlo:login', (email, pw) => hlo.login(email, pw));
handle('hlo:logout', () => { hlo.logout(); return { logged: false }; });
handle('hlo:createCard', name => hlo.createCard(name));
handle('hlo:bind', num => { hlo.bind(num); return hlo.status(); });
handle('manage:compat', (id, on) => on === undefined ? manage.compatInfo(id) : manage.setCompat(id, on));
handle('manage:import', async (id, type) => {
  const filters = type === 'mod' ? [{ name: 'Mod (.jar)', extensions: ['jar'] }] : [{ name: type === 'shader' ? 'Shader (.zip)' : 'Resource pack (.zip)', extensions: ['zip'] }];
  const r = await dialog.showOpenDialog(win, { filters, properties: ['openFile', 'multiSelections'] });
  if (r.canceled || !r.filePaths.length) return null;
  return manage.importFiles(id, type, r.filePaths);
});
handle('manage:toggle', (id, type, file) => manage.toggle(id, type, file));
handle('manage:remove', (id, type, file) => manage.remove(id, type, file));
handle('manage:open', (id, type) => { const d = manage.dirOf(id, type); require('fs').mkdirSync(d, { recursive: true }); return shell.openPath(d); });

handle('java:detect', () => java.detectAll());
handle('java:pick', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: process.platform === 'win32' ? [{ name: 'java', extensions: ['exe'] }] : [] });
  return r.canceled ? null : r.filePaths[0];
});
handle('java:download', (taskId, component) => java.downloadRuntime(component, progress(taskId)));
handle('dir:pick', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

handle('game:launch', async (taskId, versionId) => {
  const cfg = config.load();
  const account = cfg.accounts[cfg.selectedAccount];
  if (!account) throw new Error('err.noAccount');
  const tail = [];
  const started = Date.now();
  const child = await launcher.launch(versionId, account, progress(taskId), l => {
    send('game:log', { versionId, line: l });
    tail.push(l); if (tail.length > 400) tail.splice(0, tail.length - 400);
  });
  running.set(versionId, child);
  hlo.startTicking(r => send('hlo:tick', r)); // 游戏运行时累计时长，每满 10 分钟 +1 MB
  child.on('error', e => { tail.push(String(e && e.message)); });
  child.on('exit', (code, signal) => {
    running.delete(versionId);
    if (!running.size) hlo.stopTicking();
    const log = tail.join('');
    const killed = signal === 'SIGTERM' || killedByUser.delete(versionId);
    const crashed = !killed && (code !== 0 || Date.now() - started < 10000);
    send('game:exit', { versionId, code, crashed, reasons: crashed ? launcher.analyzeCrash(log, config.gamePaths().root) : [], early: Date.now() - started < 30000, log: crashed ? log.slice(-20000) : '' });
  });
  config.save({ selectedVersion: versionId });
  return { pid: child.pid };
});
const killedByUser = new Set();
handle('game:kill', versionId => { const c = running.get(versionId); if (c) { killedByUser.add(versionId); c.kill(); } return !!c; });

ipcMain.on('win:min', () => win.minimize());
ipcMain.on('win:close', () => win.close());
ipcMain.on('open:url', (_e, url) => { if (/^https:\/\//.test(url) || /^mailto:[^\s]+$/.test(url)) shell.openExternal(url); });

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
