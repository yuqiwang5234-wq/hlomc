process.env.HLOMC_DATA = require('path').join(require('os').tmpdir(), 'hlomc-test');
const launch = require('../src/core/launch');
const auth = require('../src/core/auth');
const id = process.argv[2] || 'fabric-loader-0.20.1-1.20.1';
let last = 0;
launch.launch(id, auth.createOffline('hlomcTester'), (s, p) => {
  if (p && Date.now() - last > 3000) { last = Date.now(); console.log(s, p.done + '/' + p.total); }
  else if (!p) console.log('stage', s);
}, l => process.stdout.write(l)).then(c => {
  setTimeout(() => { console.log('\n[test] still running after 100s -> kill'); c.kill(); process.exit(0); }, 100000);
  c.on('exit', code => { console.log('\n[test] exit', code); process.exit(0); });
}).catch(e => { console.error(e); process.exit(1); });
