// End-to-end checks of scripts/tournament.js: determinism across thread counts, the sync
// check, option errors. Needs web/leekha.wasm, and clang with lld for the sync check.
const assert = require('assert');
const { spawnSync, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WASM = path.join(ROOT, 'web', 'leekha.wasm');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'leekha-tournament-test-'));
const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'tournament.js'), ...args], { encoding: 'utf8' });

try {
  // Same deals with 1 and 4 threads give identical per-deal results.
  const j1 = path.join(tmp, 't1.json'), j4 = path.join(tmp, 't4.json');
  for (const [t, j] of [['1', j1], ['4', j4]]) {
    const r = run('--base-wasm', WASM, '--cand-wasm', WASM, '--deals', '30', '--threads', t, '--json', j);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /self-test/);
  }
  const a = JSON.parse(fs.readFileSync(j1)), b = JSON.parse(fs.readFileSync(j4));
  assert.strictEqual(a.perDeal.length, 30);
  assert.deepStrictEqual(a.perDeal, b.perDeal);
  assert.ok(a.perDeal.every(r => r.candPts + r.basePts === 72), 'each deal is two hands of 36 points');
  assert.ok(Number.isFinite(a.summary.mean) && Number.isFinite(a.summary.lo));
  // With a shared random stream, an engine against itself plays both seatings identically.
  assert.ok(a.perDeal.every(r => r.gain === 0), 'shared-stream self-play should score exactly 0');

  // Independent streams give real noise, still reproducible across thread counts.
  const i1 = path.join(tmp, 'i1.json'), i3 = path.join(tmp, 'i3.json');
  for (const [t, j] of [['1', i1], ['3', i3]])
    assert.strictEqual(run('--base-wasm', WASM, '--cand-wasm', WASM, '--deals', '20', '--threads', t, '--independent-rng', '--json', j).status, 0);
  const ia = JSON.parse(fs.readFileSync(i1)), ib = JSON.parse(fs.readFileSync(i3));
  assert.deepStrictEqual(ia.perDeal, ib.perDeal);
  assert.ok(ia.perDeal.some(r => r.gain !== 0), 'independent streams should not score all zeros');
  assert.ok(ia.summary.sd > 0 && ia.rng === 'independent');

  // The confirm set uses different deals.
  const jc = path.join(tmp, 'c.json');
  assert.strictEqual(run('--base-wasm', WASM, '--cand-wasm', WASM, '--deals', '2', '--threads', '1', '--set', 'confirm', '--json', jc).status, 0);
  assert.strictEqual(JSON.parse(fs.readFileSync(jc)).perDeal[0].k, 1000000000);

  // A candidate that deals differently must stop with a sync error and exit 1.
  const bad = path.join(tmp, 'bad');
  for (const d of ['src', 'scripts']) fs.cpSync(path.join(ROOT, d), path.join(bad, d), { recursive: true });
  const cpp = path.join(bad, 'src', 'leekha.cpp');
  const src = fs.readFileSync(cpp, 'utf8');
  const shuffle = 'for (int i = 51; i > 0; i--)';
  assert.ok(src.includes(shuffle), 'shuffle loop not found; update this test');
  fs.writeFileSync(cpp, src.replace(shuffle, 'for (int i = 51; i > 1; i--)'));
  fs.mkdirSync(path.join(bad, 'web'));
  execFileSync('sh', [path.join(bad, 'scripts', 'build.sh')], { stdio: 'ignore' });
  const s = run('--base-wasm', WASM, '--cand-wasm', path.join(bad, 'web', 'leekha.wasm'), '--deals', '4', '--threads', '2');
  assert.strictEqual(s.status, 1, s.stdout + s.stderr);
  assert.match(s.stderr, /deal \d+: engines out of sync after dealing/);

  // Option errors exit 2 without a stack trace.
  for (const args of [['--deals', 'x'], ['--base', 'no-such-ref-xyz'], ['--cand-opts', 'sims'], ['--alpha', '0.7'], ['--frobnicate']]) {
    const r = run(...args);
    assert.strictEqual(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.doesNotMatch(r.stderr, /at .*\.js:\d+/);
  }
  console.log('tournament runs: all checks passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
