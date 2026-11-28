// 核心逻辑自检（无需 Electron）：node test/core-test.js
process.env.HLOMC_DATA = process.env.HLOMC_DATA || require('path').join(require('os').tmpdir(), 'hlomc-test');
const fs = require('fs');
const path = require('path');
const config = require('../src/core/config');
const versions = require('../src/core/versions');
const loaders = require('../src/core/loaders');
const modrinth = require('../src/core/modrinth');
const auth = require('../src/core/auth');
const dl = require('../src/core/download');

(async () => {
  const ok = (m) => console.log('✔', m);
  if (auth.offlineUUID('Notch') !== 'b50ad385-829d-3141-a216-7e7d7539ba7f') throw new Error('offline uuid');
  ok('离线 UUID 正确 (Notch -> b50ad385-829d-3141-a216-7e7d7539ba7f)');

  const m = await versions.listRemote();
  ok(`版本列表：${m.versions.length} 个，最新正式版 ${m.latest.release}`);

  const id = '1.20.1';
  const v = m.versions.find(x => x.id === id);
  const p = config.gamePaths();
  const jf = path.join(p.versions, id, id + '.json');
  await dl.downloadFile({ url: v.url, path: jf, sha1: v.sha1 });
  const json = versions.resolveVersion(id);
  const libs = versions.libraryTasks(json);
  ok(`${id} 依赖库 ${libs.tasks.length} 个，classpath ${libs.classpath.length}，natives ${libs.natives.length}`);
  await dl.downloadAll(libs.tasks.slice(0, 5), () => {});
  ok('BMCLAPI 依赖库下载 + SHA1 校验通过（抽样 5 个）');

  const fab = await loaders.listLoaderVersions('fabric', id);
  ok(`Fabric 加载器版本 ${fab.length} 个，最新 ${fab[0].version}`);
  const forge = await loaders.listLoaderVersions('forge', id);
  ok(`Forge 版本 ${forge.length} 个，最新 ${forge[0] && forge[0].version}`);
  const neo = await loaders.listLoaderVersions('neoforge', '1.21.1');
  ok(`NeoForge(1.21.1) 版本 ${neo.length} 个`);

  const fj = await dl.getJSON(`https://meta.fabricmc.net/v2/versions/loader/${id}/${fab[0].version}/profile/json`);
  fs.mkdirSync(path.join(p.versions, fj.id), { recursive: true });
  fs.writeFileSync(path.join(p.versions, fj.id, fj.id + '.json'), JSON.stringify(fj));
  const merged = versions.resolveVersion(fj.id);
  ok(`Fabric 版本合并：${fj.id} mainClass=${merged.mainClass} libs=${merged.libraries.length} 隔离目录=${versions.gameDirFor(fj.id).endsWith(fj.id)}`);

  for (const type of ['mod', 'shader', 'modpack']) {
    const r = await modrinth.search({ query: type === 'mod' ? 'sodium' : '', type, gameVersion: id, loader: 'fabric', limit: 3 });
    ok(`Modrinth 搜索 ${type}：${r.total_hits} 条，例如 ${r.hits.map(h => h.title).join(' / ')}`);
  }
  const files = await modrinth.installProject({ projectId: 'AANobbMI', type: 'mod', gameVersion: id, loader: 'fabric', versionId: fj.id });
  ok('模组安装（Sodium）：' + files.join(', '));
  console.log('\n全部通过');
})().catch(e => { console.error('✘', e); process.exit(1); });
