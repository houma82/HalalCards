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

  // A candidate that scores differently stays in step on cards but must still stop: points are checked too.
  const scoring = path.join(tmp, 'scoring');
  for (const d of ['src', 'scripts']) fs.cpSync(path.join(ROOT, d), path.join(scoring, d), { recursive: true });
  const cpp2 = path.join(scoring, 'src', 'leekha.cpp');
  const ten = 'c == TD ? 10 :';
  assert.ok(fs.readFileSync(cpp2, 'utf8').includes(ten), 'card points not found; update this test');
  fs.writeFileSync(cpp2, fs.readFileSync(cpp2, 'utf8').replace(ten, 'c == TD ? 9 :'));
  fs.mkdirSync(path.join(scoring, 'web'));
  execFileSync('sh', [path.join(scoring, 'scripts', 'build.sh')], { stdio: 'ignore' });
  const sc = run('--base-wasm', WASM, '--cand-wasm', path.join(scoring, 'web', 'leekha.wasm'), '--deals', '20', '--threads', '2');
  assert.strictEqual(sc.status, 1, 'scoring change not caught: ' + sc.stdout);
  assert.match(sc.stderr, /out of sync/);

  // After a sequential stop the spread is not a confidence interval, so it must not be reported as one.
  const js = path.join(tmp, 's.json');
  const sp = run('--base-wasm', WASM, '--cand-wasm', WASM, '--base-opts', 'sims=40,noise=0.22', '--sprt', '--threads', '4', '--json', js);
  assert.strictEqual(sp.status, 0, sp.stderr);
  assert.doesNotMatch(sp.stdout, /95% interval/);
  assert.match(sp.stdout, /not a confidence interval/);
  const sj = JSON.parse(fs.readFileSync(js));
  assert.ok(!('lo' in sj.summary) && !('hi' in sj.summary), 'SPRT record should not carry an interval');
  assert.strictEqual(sj.perDeal.length, sj.sprt.deals);

  // The policy switch: policy=1 runs on an engine that has it; the record keeps it in cfg.
  const jp = path.join(tmp, 'p.json');
  const pr = run('--base-wasm', WASM, '--cand-wasm', WASM, '--cand-opts', 'policy=1', '--deals', '4', '--threads', '2', '--json', jp);
  assert.strictEqual(pr.status, 0, pr.stderr);
  assert.strictEqual(JSON.parse(fs.readFileSync(jp)).cand.cfg.policy, 1);

  // Whole games to 101: reproducible across thread counts, and shared-stream self-play wins exactly
  // half of every pair (the same game is played with the teams swapped).
  const g1 = path.join(tmp, 'g1.json'), g3 = path.join(tmp, 'g3.json');
  for (const [t, j] of [['1', g1], ['3', g3]]) {
    const r = run('--base-wasm', WASM, '--cand-wasm', WASM, '--games', '4', '--threads', t, '--json', j);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /win rate/);
  }
  const ga = JSON.parse(fs.readFileSync(g1)), gb = JSON.parse(fs.readFileSync(g3));
  assert.strictEqual(ga.mode, 'games');
  assert.strictEqual(ga.perGame.length, 4);
  assert.deepStrictEqual(ga.perGame, gb.perGame);
  for (const r of ga.perGame) {
    assert.strictEqual(r.score, 0.5, 'shared-stream self-play should win exactly half of each pair');
    assert.ok(r.hands >= 2 && r.candPts + r.basePts === 36 * r.hands, 'every hand deals 36 points');
    assert.ok(r.copies.every(c => Math.max(...c.totals) >= 101), 'each copy ends with someone at 101 or more');
  }

  // Styles: the option reaches the engine and the habits are counted, in deals and in whole games.
  const jsty = path.join(tmp, 's.json'), jgam = path.join(tmp, 'sg.json');
  let sr = run('--base-wasm', WASM, '--cand-wasm', WASM, '--cand-opts', 'style=2', '--deals', '6', '--threads', '2', '--json', jsty);
  assert.strictEqual(sr.status, 0, sr.stderr);
  assert.match(sr.stdout, /habit plays per hand/);
  const sty = JSON.parse(fs.readFileSync(jsty));
  assert.strictEqual(sty.cand.cfg.style, 2);
  assert.ok(sty.perDeal.some(d => d.habits > 0), 'Gambler made no habit plays');
  sr = run('--base-wasm', WASM, '--cand-wasm', WASM, '--cand-opts', 'style=2', '--games', '2', '--threads', '2', '--json', jgam);
  assert.strictEqual(sr.status, 0, sr.stderr);

  // Option errors exit 2 without a stack trace.
  for (const args of [['--games', '0'], ['--games', '10', '--sprt'], ['--deals', 'x'], ['--base', 'no-such-ref-xyz'], ['--cand-opts', 'sims'], ['--alpha', '0.7'], ['--frobnicate'], ['--sprt', '--max-deals', '500']]) {
    const r = run(...args);
    assert.strictEqual(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.doesNotMatch(r.stderr, /at .*\.js:\d+/);
  }
  console.log('tournament runs: all checks passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
