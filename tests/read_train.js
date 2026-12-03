// The Expert reader's scripts: data from a few quick hands, the same files whatever the thread count, and a short
// training run that beats guessing on held-out hands and writes a header of the right shape.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const R = require('../scripts/read_train.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'read-train-'));
try {
  const run = (out, threads) => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'read_data.js'),
    '--hands', '60', '--sims', '40', '--noise', '0.1', '--seed', '3', '--threads', String(threads), '--out', path.join(dir, out)]);
  run('a', 1); run('b', 4);
  for (const ext of ['.meta', '.feat'])
    assert.ok(fs.readFileSync(path.join(dir, 'a' + ext)).equals(fs.readFileSync(path.join(dir, 'b' + ext))), `${ext} depends on the thread count`);
  const D = R.load([path.join(dir, 'a')]);
  assert.ok(D.decs.length > 60 * 20, `only ${D.decs.length} decisions from 60 hands`);
  for (const d of D.decs) assert.ok(d.n > 1 && d.ai >= 0 && d.ai < d.n && d.sit >= 0 && d.sit <= 2);
  const { net, testSet } = R.train(D, { epochs: 6 });
  assert.ok(testSet.length > 50, 'held-out hands missing');
  const r = R.evaluate(net, D.X, testSet)[3];
  const uniform = testSet.reduce((a, d) => a + Math.log(d.n), 0) / testSet.length;
  assert.ok(r.loss < uniform - 0.05, `held-out loss ${r.loss.toFixed(3)} against ${uniform.toFixed(3)} for guessing`);
  const h = R.header(net, 'test');
  assert.ok(/RW1\[NI\]\[RH1\]/.test(h) && /RB3 = /.test(h) && !/NaN|Infinity/.test(h));
  console.log(`read train: ${D.decs.length} decisions, held-out loss ${r.loss.toFixed(3)} against ${uniform.toFixed(3)} for guessing`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('read train: all checks passed');
