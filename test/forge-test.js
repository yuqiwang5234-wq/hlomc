process.env.HLOMC_DATA = require('path').join(require('os').tmpdir(), 'hlomc-test');
const loaders = require('../src/core/loaders');
const loader = process.argv[2] || 'forge', mc = process.argv[3] || '1.20.1';
(async () => {
  const t0 = Date.now();
  const list = await loaders.listLoaderVersions(loader, mc);
  console.log(loader, mc, 'versions', list.length, 'latest', list[0].version);
  let last = 0;
  const id = await loaders.install({ mc, loader, loaderVersion: list[0].version }, (s, p) => {
    if (!p || Date.now() - last > 4000) { last = Date.now(); console.log(((Date.now() - t0) / 1000).toFixed(0) + 's', s, p ? (p.total ? p.done + '/' + p.total : p.current) : ''); }
  }, () => {});
  console.log('INSTALLED', id, 'in', ((Date.now() - t0) / 1000).toFixed(0) + 's');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
