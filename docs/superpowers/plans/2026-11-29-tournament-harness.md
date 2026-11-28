# Tournament Harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A command, `node scripts/tournament.js`, that measures whether a candidate engine build plays Leekha better than a baseline build, with duplicate deals and honest statistics.

**Architecture:** The main script builds or loads two `leekha.wasm` files, starts worker threads, hands out deal numbers in batches, and does the statistics and reporting. Each worker loads both engines and plays every deal twice with the teams swapped, applying every pass and play to both engines and checking after each step that they agree. Statistics live in a separate pure module with its own unit tests.

**Tech Stack:** Node 20 built-ins only (`worker_threads`, `child_process`, `crypto`, `fs`). The engine is the existing freestanding WebAssembly module. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-28-tournament-harness-design.md`

## Global Constraints

- No new packages. Node built-ins and the existing build script only.
- Rules: partnership with all optional rules on: `set_options(1, 1, 1, 1)`.
- Bot style: the page's Steady style, `ws 1, wp 1, wo 0.5, risk 0`.
- Normal: `sims 300, noise 0.03, passSims 20, solver 0`. Hard: `sims 1500, noise 0, passSims 1500, solver 0`. Solver node limit 200 (thousands), as on the page.
- Defaults: `--base HEAD`, candidate = working tree, `--deals 10000`, `--level normal`, `--set tune`, threads = cores minus 2 (at least 1).
- SPRT defaults: `--h1 0.25` points per hand, `--alpha 0.05`, `--beta 0.05`, checked every 200 deals, stop at `--max-deals 40000`.
- Confirm deal set starts at deal number 1,000,000,000; tune starts at 0.
- Exit codes: 0 run completed, 1 sync error, engine failure or build failure, 2 bad options.
- Fixed-length runs print no running estimate.
- Writing style for all messages and docs: plain English, no em or en dashes.

## Review Focus

1. Both sides resolve to the same engine bytes and settings (for example `--base HEAD` with no uncommitted engine changes): the report must say it is a self-test, not present it as a comparison.
2. A `--base` ref that doesn't exist, or a build that fails: a clear message and exit code 2 or 1, never a stack trace or a hang.
3. An engine that traps or throws inside a worker: the run must stop with the error, terminate all workers and exit 1, not hang waiting for a reply.
4. Zero variance (every deal gives the same gain, as identical deterministic engines can): no division by zero, no NaN, verdict "no clear difference".
5. Ctrl-C during a run: workers stop, no partial estimate is printed (that would be peeking), exit 130.

Items 1, 2 and 4 are covered by tests in Tasks 1 and 4. Item 3 shares the "worker reports an error" path that the sync test in Task 4 exercises. Item 5 is checked by hand in Task 3, Step 4b.

---

### Task 1: Statistics module

**Files:**
- Create: `scripts/tournament-stats.js`
- Test: `tests/tournament_stats.js`

**Interfaces:**
- Produces: `summarize(gains) -> { n, mean, sd, se, lo, hi }`, `fixedVerdict(summary) -> 'stronger' | 'weaker' | 'no clear difference' | 'not enough deals'`, `sprtBounds(alpha, beta) -> { lower, upper }`, `sprtLLR(gains, h0, h1) -> number`, `sprtDecision(llr, bounds) -> 'accept' | 'reject' | 'continue'`, constant `Z95`. Gains are in points per hand, positive when the candidate took fewer points.

- [ ] **Step 1: Write the failing test**

File: `tests/tournament_stats.js`
```js
// Unit tests for scripts/tournament-stats.js. Hand-computed values plus SPRT on synthetic data.
const assert = require('assert');
const S = require('../scripts/tournament-stats');

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// summarize: [1, 2, 3, 4] has mean 2.5, sample sd sqrt(5/3).
const s = S.summarize([1, 2, 3, 4]);
assert.strictEqual(s.n, 4);
close(s.mean, 2.5);
close(s.sd, Math.sqrt(5 / 3));
close(s.se, Math.sqrt(5 / 3) / 2);
close(s.lo, 2.5 - S.Z95 * Math.sqrt(5 / 3) / 2);
close(s.hi, 2.5 + S.Z95 * Math.sqrt(5 / 3) / 2);

// Empty and constant inputs never produce NaN.
const e = S.summarize([]);
assert.deepStrictEqual([e.n, e.mean, e.sd, e.se, e.lo, e.hi], [0, 0, 0, 0, 0, 0]);
const c = S.summarize([0, 0, 0]);
assert.deepStrictEqual([c.mean, c.sd, c.lo, c.hi], [0, 0, 0, 0]);

// Verdicts.
assert.strictEqual(S.fixedVerdict(S.summarize([1])), 'not enough deals');
assert.strictEqual(S.fixedVerdict(c), 'no clear difference');
assert.strictEqual(S.fixedVerdict(S.summarize([1, 2, 3, 4])), 'stronger');
assert.strictEqual(S.fixedVerdict(S.summarize([-1, -2, -3, -4])), 'weaker');
assert.strictEqual(S.fixedVerdict(S.summarize([-3, 3, -2, 2])), 'no clear difference');

// SPRT bounds for alpha = beta = 0.05: ln(0.05 / 0.95) and its negative.
const b = S.sprtBounds(0.05, 0.05);
close(b.lower, Math.log(0.05 / 0.95));
close(b.upper, -Math.log(0.05 / 0.95));

// LLR for [1, 2, 3, 4], H0 = 0, H1 = 1: (1 / (5/3)) * (10 - 4 * 0.5) = 4.8.
close(S.sprtLLR([1, 2, 3, 4], 0, 1), 4.8);
assert.strictEqual(S.sprtLLR([0, 0, 0], 0, 1), 0);
assert.strictEqual(S.sprtLLR([1], 0, 1), 0);
assert.strictEqual(S.sprtDecision(3, b), 'accept');
assert.strictEqual(S.sprtDecision(-3, b), 'reject');
assert.strictEqual(S.sprtDecision(0, b), 'continue');

// Synthetic runs with sd 11 (like real deals): a true gain of 0.5 must be accepted,
// a true gain of 0 rejected, each well before 40000 deals.
function rng(seed) { return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function sprtRun(trueGain, seed) {
  const r = rng(seed), xs = [];
  while (xs.length < 40000) {
    for (let i = 0; i < 200; i++) { const u = r() || 1e-12, v = r(); xs.push(trueGain + 11 * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)); }
    const d = S.sprtDecision(S.sprtLLR(xs, 0, 0.25), b);
    if (d !== 'continue') return { d, n: xs.length };
  }
  return { d: 'inconclusive', n: xs.length };
}
for (const seed of [1, 2, 3]) {
  assert.strictEqual(sprtRun(0.5, seed).d, 'accept', `seed ${seed}: gain 0.5 not accepted`);
  assert.strictEqual(sprtRun(0, seed).d, 'reject', `seed ${seed}: gain 0 not rejected`);
}
console.log('tournament stats: all checks passed');
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node tests/tournament_stats.js`
Expected: FAIL with `Cannot find module '../scripts/tournament-stats'`

- [ ] **Step 3: Write the implementation**

File: `scripts/tournament-stats.js`
```js
// Statistics for duplicate tournaments. Inputs are per-deal gains in points per hand:
// positive means the candidate took fewer points than the baseline.
const Z95 = 1.959963984540054;

function summarize(gains) {
  const n = gains.length;
  if (n === 0) return { n: 0, mean: 0, sd: 0, se: 0, lo: 0, hi: 0 };
  let sum = 0;
  for (const x of gains) sum += x;
  const mean = sum / n;
  let ss = 0;
  for (const x of gains) ss += (x - mean) * (x - mean);
  const sd = n > 1 ? Math.sqrt(ss / (n - 1)) : 0;
  const se = sd / Math.sqrt(n);
  return { n, mean, sd, se, lo: mean - Z95 * se, hi: mean + Z95 * se };
}

function fixedVerdict(s) {
  if (s.n < 2) return 'not enough deals';
  if (s.lo > 0) return 'stronger';
  if (s.hi < 0) return 'weaker';
  return 'no clear difference';
}

// Sequential probability ratio test on the mean gain, normal approximation with the
// variance estimated from the data. H0: mean = h0, H1: mean = h1.
function sprtBounds(alpha, beta) {
  return { lower: Math.log(beta / (1 - alpha)), upper: Math.log((1 - beta) / alpha) };
}

function sprtLLR(gains, h0, h1) {
  const s = summarize(gains);
  if (s.n < 2 || s.sd === 0) return 0;
  return ((h1 - h0) / (s.sd * s.sd)) * (s.mean * s.n - (s.n * (h0 + h1)) / 2);
}

function sprtDecision(llr, bounds) {
  if (llr >= bounds.upper) return 'accept';
  if (llr <= bounds.lower) return 'reject';
  return 'continue';
}

module.exports = { Z95, summarize, fixedVerdict, sprtBounds, sprtLLR, sprtDecision };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node tests/tournament_stats.js`
Expected: `tournament stats: all checks passed`

- [ ] **Step 5: Commit**

```bash
git add scripts/tournament-stats.js tests/tournament_stats.js
git commit -m "Add statistics for the tournament harness"
```

### Task 2: Worker that plays duplicate deals in lockstep

**Files:**
- Create: `scripts/tournament-worker.js`

**Interfaces:**
- Consumes: `workerData = { baseBytes: Buffer, candBytes: Buffer, baseCfg, candCfg }`, where a cfg is `{ sims, noise, passSims, solver, ws, wp, wo, risk }`.
- Produces: listens for `{ deals: number[] }`; replies `{ results: [{ k, candPts, basePts, gain }] }` or `{ error: string, sync: boolean }`. `gain = (basePts - candPts) / 2` (points per hand; each deal is two hands per team).

Tested end to end in Task 4 (determinism, sync, self-play), since it only runs inside a worker.

- [ ] **Step 1: Write the worker**

File: `scripts/tournament-worker.js`
```js
// Plays duplicate deals with two engines in lockstep. Started by scripts/tournament.js.
// Each deal is played twice: candidate on seats 0 and 2, then on seats 1 and 3.
const { parentPort, workerData } = require('worker_threads');

function load(bytes) {
  const W = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
  return { W, out: n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 128).slice(0, n)) };
}
const eng = { base: load(workerData.baseBytes), cand: load(workerData.candBytes) };
const cfg = { base: workerData.baseCfg, cand: workerData.candCfg };

class SyncError extends Error {}

// Both engines get the same seed so they deal the same cards; it depends only on the deal number.
function dealSeed(k) {
  let x = (k + 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

function describe({ W, out }) {
  const hands = [0, 1, 2, 3].map(s => out(W.hand_list(s)).join(','));
  const trick = [];
  for (let i = 0, n = W.get_trick_len(); i < n; i++) trick.push(W.get_trick_card(i));
  return `hands ${hands.join(' | ')}; trick ${trick.join(',') || 'empty'}; turn ${W.get_turn()}; tricks ${W.get_tricks_done()}`;
}

function checkSync(k, step) {
  const a = describe(eng.cand), b = describe(eng.base);
  if (a !== b) throw new SyncError(`deal ${k}: engines out of sync after ${step}\n  candidate: ${a}\n  baseline:  ${b}`);
}

function setPersonas(side, sims) {
  const c = cfg[side];
  for (let s = 0; s < 4; s++) eng[side].W.set_persona(s, sims, c.noise, c.ws, c.wp, c.wo, c.risk);
}

// Seats s with s % 2 === candParity are played by the candidate.
function playGame(k, candParity) {
  const sideOf = s => (s % 2 === candParity ? 'cand' : 'base');
  for (const side of ['cand', 'base']) {
    const { W } = eng[side];
    W.init(dealSeed(k)); // also resets personas, so they are set after this
    W.set_options(1, 1, 1, 1);
    W.set_solver(cfg[side].solver, 200);
    W.set_totals(0, 0, 0, 0);
    W.start_hand(k % 4);
  }
  checkSync(k, 'dealing');

  const packs = [];
  for (let s = 0; s < 4; s++) {
    const side = sideOf(s);
    setPersonas(side, cfg[side].passSims);
    packs.push(eng[side].W.ai_pass(s));
    setPersonas(side, cfg[side].sims);
  }
  for (const side of ['cand', 'base'])
    if (!eng[side].W.apply_passes(...packs)) throw new SyncError(`deal ${k}: ${side === 'cand' ? 'candidate' : 'baseline'} rejected the passes ${packs.join(', ')}`);
  checkSync(k, 'passing');

  while (eng.cand.W.get_tricks_done() < 13) {
    const seat = eng.cand.W.get_turn();
    const card = eng[sideOf(seat)].W.ai_move(seat);
    const rc = eng.cand.W.play(card), rb = eng.base.W.play(card);
    if (rc === -2 || rb === -2 || rc !== rb)
      throw new SyncError(`deal ${k}: card ${card} from seat ${seat} gave ${rc} on the candidate and ${rb} on the baseline`);
    checkSync(k, `seat ${seat} played card ${card}`);
  }
  const pts = [0, 1, 2, 3].map(s => eng.cand.W.get_hand_pts(s));
  return { candPts: pts[candParity] + pts[candParity + 2], basePts: pts[1 - candParity] + pts[3 - candParity] };
}

function playDeal(k) {
  const g1 = playGame(k, 0), g2 = playGame(k, 1);
  const candPts = g1.candPts + g2.candPts, basePts = g1.basePts + g2.basePts;
  return { k, candPts, basePts, gain: (basePts - candPts) / 2 };
}

parentPort.on('message', ({ deals }) => {
  try {
    parentPort.postMessage({ results: deals.map(playDeal) });
  } catch (e) {
    parentPort.postMessage({ error: e instanceof SyncError ? e.message : `engine error: ${e && e.message || e}`, sync: e instanceof SyncError });
  }
});
```

- [ ] **Step 2: Syntax check**

Run: `node --check scripts/tournament-worker.js`
Expected: no output, exit 0

- [ ] **Step 3: Commit**

```bash
git add scripts/tournament-worker.js
git commit -m "Add the tournament worker that plays duplicate deals in lockstep"
```

### Task 3: Command line, builds, scheduling, SPRT and report

**Files:**
- Create: `scripts/tournament.js`
- Modify: `.gitignore` (already has `.tournament/` from the spec commit; verify)

**Interfaces:**
- Consumes: `scripts/tournament-stats.js` (Task 1), `scripts/tournament-worker.js` message protocol (Task 2).
- Produces: the command line in the spec, exit codes 0, 1, 2, 130, and the JSON record `{ version, started, durationSec, node, threads, level, rules, set, firstDeal, base, cand, selfTest, mode, summary, verdict, sprt, candPtsPerHand, basePtsPerHand, perDeal }` where `base`/`cand` are `{ label, commit, dirty, sha256, cfg }` and `perDeal` is `[{ k, candPts, basePts, gain }]`.

- [ ] **Step 1: Write the script**

File: `scripts/tournament.js`
```js
// Compares two engine builds on duplicate deals. See docs/superpowers/specs/2026-11-28-tournament-harness-design.md.
// Usage: node scripts/tournament.js --help
const { Worker } = require('worker_threads');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const stats = require('./tournament-stats');

const ROOT = path.join(__dirname, '..');
const CACHE = path.join(ROOT, '.tournament');
const CONFIRM_START = 1000000000;
const BATCH = 20;
const SPRT_STEP = 200;
const STYLE = { ws: 1, wp: 1, wo: 0.5, risk: 0 }; // the page's Steady style
const LEVELS = {
  normal: { sims: 300, noise: 0.03, passSims: 20, solver: 0 },
  hard: { sims: 1500, noise: 0, passSims: 1500, solver: 0 },
};
const OPT_KEYS = ['sims', 'noise', 'passSims', 'solver', 'ws', 'wp', 'wo', 'risk'];

const USAGE = `Compares two Leekha engine builds on duplicate deals (partnership, all optional rules).

  node scripts/tournament.js [options]

  --base <git ref>       baseline built from this commit (default HEAD)
  --base-wasm <file>     use a prebuilt baseline instead
  --cand-wasm <file>     use a prebuilt candidate instead of the working tree
  --level normal|hard    bot strength for both sides (default normal)
  --base-opts k=v,...    baseline overrides, keys: ${OPT_KEYS.join(', ')}
  --cand-opts k=v,...    candidate overrides, same keys
  --deals N              fixed-length run of N deals (default 10000)
  --sprt                 sequential test instead: stops when the answer is clear
  --h1 X                 SPRT: gain to detect, points per hand (default 0.25)
  --alpha A, --beta B    SPRT error rates (default 0.05 each)
  --max-deals N          SPRT: give up after N deals (default 40000)
  --set tune|confirm     deal set (default tune); confirm is for a final check only
  --threads N            worker threads (default cores minus 2)
  --json <file>          write the full result record

Gain is points per hand the candidate saves against the baseline: positive is better.`;

class UsageError extends Error {}

function parseSideOpts(text) {
  const o = {};
  for (const part of text.split(',').filter(Boolean)) {
    const [k, v] = part.split('=');
    if (!OPT_KEYS.includes(k) || v === undefined || v === '' || !Number.isFinite(Number(v)))
      throw new UsageError(`bad option "${part}": use key=number with keys ${OPT_KEYS.join(', ')}`);
    o[k] = Number(v);
  }
  return o;
}

function parseArgs(argv) {
  const a = {
    base: 'HEAD', baseWasm: null, candWasm: null, level: 'normal', baseOpts: {}, candOpts: {},
    deals: 10000, sprt: false, h1: 0.25, alpha: 0.05, beta: 0.05, maxDeals: 40000, set: 'tune',
    threads: Math.max(1, os.cpus().length - 2), json: null, help: false,
  };
  const int = (name, v, min) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min) throw new UsageError(`${name} needs a whole number of at least ${min}`);
    return n;
  };
  const rate = (name, v) => {
    const n = Number(v);
    if (!(n > 0 && n < 0.5)) throw new UsageError(`${name} must be between 0 and 0.5`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) throw new UsageError(`${flag} needs a value`);
      return argv[++i];
    };
    switch (flag) {
      case '--base': a.base = val(); break;
      case '--base-wasm': a.baseWasm = val(); break;
      case '--cand-wasm': a.candWasm = val(); break;
      case '--level': a.level = val(); if (!LEVELS[a.level]) throw new UsageError('--level must be normal or hard'); break;
      case '--base-opts': a.baseOpts = parseSideOpts(val()); break;
      case '--cand-opts': a.candOpts = parseSideOpts(val()); break;
      case '--deals': a.deals = int('--deals', val(), 2); break;
      case '--sprt': a.sprt = true; break;
      case '--h1': a.h1 = Number(val()); if (!(a.h1 > 0)) throw new UsageError('--h1 must be a positive number'); break;
      case '--alpha': a.alpha = rate('--alpha', val()); break;
      case '--beta': a.beta = rate('--beta', val()); break;
      case '--max-deals': a.maxDeals = int('--max-deals', val(), SPRT_STEP); break;
      case '--set': a.set = val(); if (a.set !== 'tune' && a.set !== 'confirm') throw new UsageError('--set must be tune or confirm'); break;
      case '--threads': a.threads = int('--threads', val(), 1); break;
      case '--json': a.json = val(); break;
      case '-h': case '--help': a.help = true; break;
      default: throw new UsageError(`unknown option ${flag} (see --help)`);
    }
  }
  return a;
}

// ---------- Engines ----------
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function buildIn(dir) {
  fs.mkdirSync(path.join(dir, 'web'), { recursive: true });
  try {
    execFileSync('sh', [path.join(dir, 'scripts', 'build.sh')], { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (e) {
    throw new Error(`engine build failed in ${path.relative(ROOT, dir)}:\n${String(e.stderr || e.message).trim()}`);
  }
  return path.join(dir, 'web', 'leekha.wasm');
}

function baseEngine(ref) {
  let commit;
  try { commit = git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`); } catch (e) { commit = ''; }
  if (!commit) throw new UsageError(`--base: no commit called "${ref}"`);
  const dir = path.join(CACHE, commit), wasm = path.join(dir, 'web', 'leekha.wasm');
  if (!fs.existsSync(wasm)) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('tar', ['-x', '-C', dir], { input: execFileSync('git', ['archive', commit, 'src', 'scripts'], { cwd: ROOT }) });
    buildIn(dir);
  }
  return { label: `${ref} (${commit.slice(0, 7)})`, commit, dirty: false, file: wasm };
}

function workingEngine() {
  const h = crypto.createHash('sha1');
  for (const f of ['src/leekha.cpp', 'scripts/build.sh']) h.update(fs.readFileSync(path.join(ROOT, f)));
  const dir = path.join(CACHE, `working-${h.digest('hex').slice(0, 12)}`), wasm = path.join(dir, 'web', 'leekha.wasm');
  if (!fs.existsSync(wasm)) {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const d of ['src', 'scripts']) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true });
    buildIn(dir);
  }
  const dirty = git('status', '--porcelain', '--', 'src', 'scripts/build.sh') !== '';
  const commit = git('rev-parse', 'HEAD');
  return { label: dirty ? 'working tree (uncommitted engine changes)' : `working tree (${commit.slice(0, 7)})`, commit, dirty, file: wasm };
}

function fileEngine(file) {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new UsageError(`no engine file at ${file}`);
  return { label: path.relative(ROOT, abs) || abs, commit: null, dirty: null, file: abs };
}

// ---------- Running ----------
function runDeals(a, base, cand, onProgress) {
  const first = a.set === 'confirm' ? CONFIRM_START : 0;
  const limit = a.sprt ? a.maxDeals : a.deals;
  const results = new Array(limit);
  const bounds = stats.sprtBounds(a.alpha, a.beta);
  let next = 0, stopAt = limit, inFlight = 0, prefix = 0, checked = 0, failure = null, finished = false;
  let sprt = a.sprt ? { h1: a.h1, alpha: a.alpha, beta: a.beta, bounds, llr: 0, decision: 'continue', deals: 0 } : null;
  const workerData = {
    baseBytes: fs.readFileSync(base.file), candBytes: fs.readFileSync(cand.file), baseCfg: base.cfg, candCfg: cand.cfg,
  };

  return new Promise(resolve => {
    const workers = [];
    const done = () => {
      if (finished || inFlight > 0) return;
      finished = true;
      process.removeListener('SIGINT', onInterrupt);
      Promise.all(workers.map(w => w.terminate())).then(() => {
        const n = sprt ? (sprt.decision === 'continue' ? prefix : sprt.deals) : limit;
        resolve({ failure, first, perDeal: failure ? [] : results.slice(0, n), sprt });
      });
    };
    const send = w => {
      if (failure || next >= stopAt) return;
      const deals = [];
      while (deals.length < BATCH && next < stopAt) deals.push(first + next++);
      inFlight++;
      w.postMessage({ deals });
    };
    const onResults = list => {
      for (const r of list) results[r.k - first] = r;
      while (prefix < limit && results[prefix]) prefix++;
      // SPRT decisions only ever look at a complete prefix of deals, so they don't depend on thread timing.
      while (sprt && sprt.decision === 'continue' && prefix >= checked + SPRT_STEP) {
        checked += SPRT_STEP;
        sprt.llr = stats.sprtLLR(results.slice(0, checked).map(r => r.gain), 0, a.h1);
        sprt.decision = stats.sprtDecision(sprt.llr, bounds);
        sprt.deals = checked;
        if (sprt.decision !== 'continue') stopAt = Math.min(stopAt, next);
      }
      onProgress(prefix, limit, sprt);
    };
    function onInterrupt() {
      for (const w of workers) w.terminate();
      process.stderr.write('\nStopped. Partial results are not reported, because stopping on a number you have seen biases it.\n');
      process.exit(130);
    }
    process.on('SIGINT', onInterrupt);

    for (let i = 0; i < a.threads; i++) {
      const w = new Worker(path.join(__dirname, 'tournament-worker.js'), { workerData });
      w.on('message', m => {
        inFlight--;
        if (m.error) failure = failure || m;
        else onResults(m.results);
        send(w);
        done();
      });
      w.on('error', e => {
        inFlight--;
        failure = failure || { error: `worker crashed: ${e && e.message || e}`, sync: false };
        done();
      });
      workers.push(w);
      send(w);
    }
  });
}

// ---------- Report ----------
const fmt = (x, d = 2) => (x >= 0 ? '+' : '') + x.toFixed(d);

function report(a, base, cand, run, started) {
  const gains = run.perDeal.map(r => r.gain);
  const summary = stats.summarize(gains);
  const hands = 2 * run.perDeal.length;
  const candPtsPerHand = run.perDeal.reduce((t, r) => t + r.candPts, 0) / hands;
  const basePtsPerHand = run.perDeal.reduce((t, r) => t + r.basePts, 0) / hands;
  let verdict;
  if (run.sprt) verdict = { accept: 'stronger (SPRT accepted)', reject: 'not stronger by the target (SPRT rejected)', continue: 'inconclusive (SPRT reached --max-deals)' }[run.sprt.decision];
  else verdict = stats.fixedVerdict(summary);

  const lines = [
    '',
    `Result over ${run.perDeal.length} deals (${hands} hands per side):`,
    `  candidate takes ${candPtsPerHand.toFixed(2)} points per hand, baseline ${basePtsPerHand.toFixed(2)}`,
    `  gain ${fmt(summary.mean)} points per hand, 95% interval ${fmt(summary.lo)} to ${fmt(summary.hi)}`,
  ];
  if (run.sprt) lines.push(`  SPRT: LLR ${run.sprt.llr.toFixed(2)}, bounds ${run.sprt.bounds.lower.toFixed(2)} and ${run.sprt.bounds.upper.toFixed(2)}, H1 gain ${a.h1}`);
  lines.push(`  verdict: ${verdict}`);
  if (!run.sprt && verdict === 'no clear difference' && summary.se > 0)
    lines.push(`  the interval is ${(summary.hi - summary.lo).toFixed(2)} wide; four times the deals would halve it`);
  console.log(lines.join('\n'));

  if (a.json) {
    const record = {
      version: 1, started: started.toISOString(), durationSec: Math.round((Date.now() - started) / 1000),
      node: process.version, threads: a.threads, level: a.level, rules: 'partnership, all optional rules',
      set: a.set, firstDeal: run.first, mode: run.sprt ? 'sprt' : 'fixed',
      base: { label: base.label, commit: base.commit, dirty: base.dirty, sha256: base.sha256, cfg: base.cfg },
      cand: { label: cand.label, commit: cand.commit, dirty: cand.dirty, sha256: cand.sha256, cfg: cand.cfg },
      selfTest: base.sha256 === cand.sha256 && JSON.stringify(base.cfg) === JSON.stringify(cand.cfg),
      summary, verdict, sprt: run.sprt, candPtsPerHand, basePtsPerHand, perDeal: run.perDeal,
    };
    fs.writeFileSync(a.json, JSON.stringify(record, null, 1) + '\n');
    console.log(`  record written to ${a.json}`);
  }
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.help) { console.log(USAGE); return 0; }
  const started = new Date();
  const base = a.baseWasm ? fileEngine(a.baseWasm) : baseEngine(a.base);
  const cand = a.candWasm ? fileEngine(a.candWasm) : workingEngine();
  for (const [e, o] of [[base, a.baseOpts], [cand, a.candOpts]]) {
    e.cfg = { ...LEVELS[a.level], ...STYLE, ...o };
    e.sha256 = sha256(e.file);
  }
  const selfTest = base.sha256 === cand.sha256 && JSON.stringify(base.cfg) === JSON.stringify(cand.cfg);
  const first = a.set === 'confirm' ? CONFIRM_START : 0;
  const count = a.sprt ? `up to ${a.maxDeals}` : String(a.deals);
  console.log([
    'Leekha tournament',
    `  baseline:  ${base.label}  engine ${base.sha256.slice(0, 12)}  ${JSON.stringify(a.baseOpts)}`,
    `  candidate: ${cand.label}  engine ${cand.sha256.slice(0, 12)}  ${JSON.stringify(a.candOpts)}`,
    `  ${a.level}, partnership with all optional rules, ${a.set} deals from ${first}, ${count} deals, ${a.threads} threads`,
    selfTest ? '  note: both sides are the same engine with the same settings, so this is a self-test' : null,
  ].filter(Boolean).join('\n'));

  const t0 = Date.now();
  let lastPrint = 0;
  const progress = (n, limit, sprt) => {
    const now = Date.now();
    if (now - lastPrint < 1000 && n < limit) return;
    lastPrint = now;
    const secs = (now - t0) / 1000;
    const extra = sprt ? `, LLR ${sprt.llr.toFixed(2)}` : '';
    process.stderr.write(`\r  ${n} of ${limit} deals, ${Math.round(secs)} s, ${Math.round(n / Math.max(secs, 0.001))} deals/s${extra}   `);
  };
  const run = await runDeals(a, base, cand, progress);
  process.stderr.write('\n');
  if (run.failure) {
    console.error(run.failure.sync ? `Sync error: ${run.failure.error}\nThe two engines disagree about the game, so the comparison is meaningless. Did the candidate change a rule or the dealing?` : run.failure.error);
    return 1;
  }
  report(a, base, cand, run, started);
  return 0;
}

main().then(code => { process.exitCode = code; }, e => {
  console.error(e instanceof UsageError ? `${e.message}\n\nRun with --help for the options.` : e.message);
  process.exitCode = e instanceof UsageError ? 2 : 1;
});
```

- [ ] **Step 2: Smoke run on prebuilt engines**

Run: `sh scripts/build.sh && node scripts/tournament.js --base-wasm web/leekha.wasm --cand-wasm web/leekha.wasm --deals 40 --threads 2`
Expected: header with the self-test note, then a result block with `verdict: no clear difference` (or, rarely with 40 deals, a 5% false alarm), exit 0.

- [ ] **Step 3: Default run builds both engines from git**

Run: `node scripts/tournament.js --deals 40`
Expected: `.tournament/<HEAD commit>/web/leekha.wasm` and `.tournament/working-<hash>/web/leekha.wasm` exist; self-test note is shown (no engine changes); exit 0. A second run reuses the cache and starts at once.

- [ ] **Step 4: Bad options**

Run: `node scripts/tournament.js --deals x; echo $?` then `node scripts/tournament.js --base no-such-ref; echo $?` then `node scripts/tournament.js --cand-opts sims; echo $?`
Expected: a one-line message plus the hint to use --help, exit code 2 each time.

- [ ] **Step 4b: Interrupt**

Run: `node scripts/tournament.js --base-wasm web/leekha.wasm --cand-wasm web/leekha.wasm --deals 2000 & sleep 3; kill -INT $!; wait $!; echo $?`
Expected: the "Stopped. Partial results are not reported" message, no result block, exit code 130.

- [ ] **Step 5: Commit**

```bash
git add scripts/tournament.js
git commit -m "Add the tournament command"
```

### Task 4: Determinism, sync and option tests; CI; docs

**Files:**
- Create: `tests/tournament_runs.js`
- Delete: `tests/duplicate_match.js`
- Modify: `.github/workflows/deploy.yml` (Test engine step), `CLAUDE.md` (new "Bot strength experiments" section, test list, layout)

**Interfaces:**
- Consumes: `scripts/tournament.js` command line and JSON record (Task 3).

- [ ] **Step 1: Write the test**

File: `tests/tournament_runs.js`
```js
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
```

- [ ] **Step 2: Run it**

Run: `node tests/tournament_runs.js`
Expected: `tournament runs: all checks passed`

- [ ] **Step 3: Remove the old prototype and wire up CI**

Delete `tests/duplicate_match.js`. In `.github/workflows/deploy.yml`, the "Test engine" step's `run:` block becomes:
```yaml
        run: |
          node tests/rules_crosscheck.js
          node tests/solver_vs_bruteforce.js
          node tests/save_restore.js
          node tests/tournament_stats.js
          node tests/tournament_runs.js
```

- [ ] **Step 4: Document in CLAUDE.md**

Add to the repository layout line for `scripts/`: "`tournament.js` (with `tournament-worker.js`, `tournament-stats.js`): compares two engine builds on duplicate deals." Extend the Tests line with `tournament_stats.js` and `tournament_runs.js`. Add a section after "Findings from prototyping":

```markdown
## Bot strength experiments

`node scripts/tournament.js` compares the engine in the working tree (candidate) with `HEAD` (baseline) on duplicate deals: every deal is played twice with the teams swapped, and both engines get every pass and play and are checked to agree after each step. It reports the gain in points per hand saved by the candidate (positive is better) with a 95% interval. `--help` lists the options.

Rules for trustworthy results:
- Decide the run length before starting. A fixed run (`--deals`, default 10000, about plus or minus 0.2 points per hand) shows no estimate until it ends; don't stop it early because a number looked good. To stop as soon as the answer is clear, use `--sprt`, which tests for a gain of at least `--h1` (default 0.25) with 5% error rates.
- Develop against the default `tune` deals. Before committing a change, confirm it once with `--set confirm`, which uses deals the change was never tuned on.
- Test at Normal; rerun promising changes with `--level hard`.
- Keep the `--json` record of any result a decision is based on.

Engine builds are cached in `.tournament/` (git-ignored) by commit and by source hash.
```

- [ ] **Step 5: Run all tests, commit**

Run: `node tests/rules_crosscheck.js && node tests/solver_vs_bruteforce.js && node tests/save_restore.js && node tests/tournament_stats.js && node tests/tournament_runs.js`
Expected: all pass.

```bash
git add -A tests scripts .github CLAUDE.md
git commit -m "Test the tournament command, run it in CI and document it"
```

### Task 5: Validation runs

No code. Runs the spec's validation and records the outcome in `CLAUDE.md` under "Findings from prototyping".

- [ ] **Step 1: Self-play over several deal ranges**

Run three self-tests of 4000 deals, using the `--json` records for the intervals:
`node scripts/tournament.js --base-wasm web/leekha.wasm --cand-wasm web/leekha.wasm --deals 4000 --json /tmp/self-tune.json`
`node scripts/tournament.js --base-wasm web/leekha.wasm --cand-wasm web/leekha.wasm --deals 4000 --set confirm --json /tmp/self-confirm.json`
Expected: each interval contains 0 (with 95% intervals, a miss in one of three is possible but rare; two misses means a bug).

- [ ] **Step 2: Known gap**

Run: `node scripts/tournament.js --base-wasm web/leekha.wasm --cand-wasm web/leekha.wasm --base-opts sims=40,noise=0.22 --deals 2000`
Expected: verdict "stronger", gain clearly positive (several points per hand), matching prototyping where Normal bots took far fewer points than weaker ones.

- [ ] **Step 3: Determinism at the spec's size**

Run 200 deals with `--threads 1` and `--threads 8`, each with `--json`, and compare `perDeal` arrays.
Expected: identical.

- [ ] **Step 4: Speed**

Note deals per second at Normal on the full thread count from the 4000-deal runs.

- [ ] **Step 5: Record and commit**

Add one line to "Findings from prototyping" with the self-play intervals, the Normal vs Easy gain, and the speed. Commit with message "Record tournament harness validation results".
