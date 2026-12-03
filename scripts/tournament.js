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
  normal: { sims: 300, noise: 0.03, passSims: 1500, solver: 0 },
  hard: { sims: 1500, noise: 0, passSims: 1500, solver: 0 },
};
// Guest levels are the page's (web/leekha.js DIFF), for a stand-in human at seat 0.
const GUEST_LEVELS = {
  easy: { sims: 40, noise: 0.22, passSims: 20, solver: 0 },
  normal: { sims: 60, noise: 0.1, passSims: 1500, solver: 0 },
  hard: { sims: 1500, noise: 0, passSims: 1500, solver: 0 },
};
const OPT_KEYS = ['sims', 'noise', 'passSims', 'solver', 'ws', 'wp', 'wo', 'risk', 'policy', 'jitter', 'style', 'tol', 'rate', 'forget', 'read', 'rmix', 'rpool', 'belief'];

const USAGE = `Compares two Leekha engine builds on duplicate deals (all optional rules).

  node scripts/tournament.js [options]

  --base <git ref>       baseline built from this commit (default HEAD)
  --base-wasm <file>     use a prebuilt baseline instead
  --cand-wasm <file>     use a prebuilt candidate instead of the working tree
  --level normal|hard    bot strength for both sides (default normal)
  --base-opts k=v,...    baseline overrides, keys: ${OPT_KEYS.join(', ')}
  --cand-opts k=v,...    candidate overrides, same keys
  --deals N              fixed-length run of N deals (default 10000)
  --games N              play N pairs of whole games to 101 instead of single deals, and report the
                         candidate's win rate (fixed length only)
  --sprt                 sequential test instead: stops when the answer is clear
  --h1 X                 SPRT: gain to detect, points per hand (default 0.25)
  --alpha A, --beta B    SPRT error rates (default 0.05 each)
  --max-deals N          SPRT: give up after N deals (default 40000)
  --set tune|confirm     deal set (default tune); confirm is for a final check only
  --threads N            worker threads (default cores minus 2)
  --individual           individual mode: one candidate seat against three baseline seats, each
                         deal played four times so the candidate sits in every seat
  --independent-rng      give each side its own random stream after dealing, for checking
                         the statistics with self-play (default: both continue the deal's stream)
  --guest easy|normal|hard  seat 0 in every copy is a stand-in player at this page level, its cards
                         chosen by the baseline engine with no card model: the candidate's partner in
                         one copy and its opponent in the other (partnership only)
  --guest-opts k=v,...   guest overrides, same keys (style= picks its style)
  --json <file>          write the full result record

Gain is points per hand the candidate saves against the baseline: positive is better.
With --games, each game is played twice with the teams swapped; a draw counts as half a win.
With --individual --games, the result is how much less often the candidate loses than a baseline seat.`;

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
    base: 'HEAD', baseWasm: null, candWasm: null, level: 'normal', baseOpts: {}, candOpts: {}, guest: null, guestOpts: {},
    deals: 10000, games: 0, sprt: false, h1: 0.25, alpha: 0.05, beta: 0.05, maxDeals: 40000, set: 'tune',
    threads: Math.max(1, os.cpus().length - 2), json: null, help: false, independentRng: false, individual: false,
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
      case '--guest': a.guest = val(); if (!GUEST_LEVELS[a.guest]) throw new UsageError('--guest must be easy, normal or hard'); break;
      case '--guest-opts': a.guestOpts = parseSideOpts(val()); break;
      case '--deals': a.deals = int('--deals', val(), 2); break;
      case '--games': a.games = int('--games', val(), 1); break;
      case '--sprt': a.sprt = true; break;
      case '--h1': a.h1 = Number(val()); if (!(a.h1 > 0)) throw new UsageError('--h1 must be a positive number'); break;
      case '--alpha': a.alpha = rate('--alpha', val()); break;
      case '--beta': a.beta = rate('--beta', val()); break;
      case '--max-deals':
        a.maxDeals = int('--max-deals', val(), SPRT_STEP);
        if (a.maxDeals % SPRT_STEP) throw new UsageError(`--max-deals must be a multiple of ${SPRT_STEP}, since the test is checked every ${SPRT_STEP} deals`);
        break;
      case '--set': a.set = val(); if (a.set !== 'tune' && a.set !== 'confirm') throw new UsageError('--set must be tune or confirm'); break;
      case '--threads': a.threads = int('--threads', val(), 1); break;
      case '--json': a.json = val(); break;
      case '--independent-rng': a.independentRng = true; break;
      case '--individual': a.individual = true; break;
      case '-h': case '--help': a.help = true; break;
      default: throw new UsageError(`unknown option ${flag} (see --help)`);
    }
  }
  if (a.games && a.sprt) throw new UsageError('--games runs a fixed number of games; it does not combine with --sprt');
  if (a.guest && a.individual) throw new UsageError('--guest is for partnership games only');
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
  const srcFiles = fs.readdirSync(path.join(ROOT, 'src')).sort().map(f => path.join('src', f));
  for (const f of [...srcFiles, 'scripts/build.sh']) h.update(f).update(fs.readFileSync(path.join(ROOT, f)));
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
  const limit = a.games || (a.sprt ? a.maxDeals : a.deals);
  const results = new Array(limit);
  const bounds = stats.sprtBounds(a.alpha, a.beta);
  let next = 0, stopAt = limit, inFlight = 0, prefix = 0, checked = 0, failure = null, finished = false;
  let sprt = a.sprt ? { h1: a.h1, alpha: a.alpha, beta: a.beta, bounds, llr: 0, decision: 'continue', deals: 0 } : null;
  const workerData = {
    baseBytes: fs.readFileSync(base.file), candBytes: fs.readFileSync(cand.file), baseCfg: base.cfg, candCfg: cand.cfg,
    guestCfg: a.guest ? { ...GUEST_LEVELS[a.guest], ...STYLE, ...a.guestOpts } : null,
    independentRng: a.independentRng, games: a.games > 0, individual: a.individual,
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
const rulesText = a => (a.individual ? 'individual (one candidate seat against three baseline seats)' : 'partnership') + ', all optional rules';
const pct = x => `${(100 * x).toFixed(1)}%`;

// Individual games: each game set plays the candidate once on every seat. Equal engines lose equally
// often (about a quarter of the games each), so the result is a baseline seat's losses less the candidate's.
function reportSoloGames(a, base, cand, run, started) {
  const s = stats.summarize(run.perDeal.map(r => r.lossGap));
  const games = 4 * run.perDeal.length;
  const hands = run.perDeal.reduce((t, r) => t + r.hands, 0);
  const candLoss = run.perDeal.reduce((t, r) => t + r.candLoss, 0) / games;
  const baseLoss = run.perDeal.reduce((t, r) => t + r.baseLoss, 0) / games;
  const candPtsPerHand = run.perDeal.reduce((t, r) => t + r.candPts, 0) / hands;
  const basePtsPerHand = run.perDeal.reduce((t, r) => t + r.basePts, 0) / hands;
  const verdict = s.n < 2 ? 'not enough games' : s.lo > 0 ? 'stronger' : s.hi < 0 ? 'weaker' : 'no clear difference';
  console.log([
    '',
    `Result over ${run.perDeal.length} game sets (${games} games, ${hands} hands, ${(hands / games).toFixed(1)} hands per game):`,
    `  the candidate lost ${pct(candLoss)} of games, each baseline seat ${pct(baseLoss)} (equal engines: the same, about 25%)`,
    `  difference ${fmt(100 * s.mean, 1)} points of loss rate in the candidate's favour, 95% interval ${fmt(100 * s.lo, 1)} to ${fmt(100 * s.hi, 1)}`,
    `  candidate takes ${candPtsPerHand.toFixed(2)} points per hand, a baseline seat ${basePtsPerHand.toFixed(2)}`,
    `  verdict: ${verdict}`,
  ].join('\n'));
  if (a.json) {
    const record = {
      version: 1, started: started.toISOString(), durationSec: Math.round((Date.now() - started) / 1000),
      node: process.version, threads: a.threads, level: a.level, guest: a.guest ? { level: a.guest, opts: a.guestOpts } : null, rules: `${rulesText(a)}, games to 101`,
      set: a.set, firstGame: run.first, mode: 'games', rng: a.independentRng ? 'independent' : 'shared',
      base: { label: base.label, commit: base.commit, dirty: base.dirty, sha256: base.sha256, cfg: base.cfg },
      cand: { label: cand.label, commit: cand.commit, dirty: cand.dirty, sha256: cand.sha256, cfg: cand.cfg },
      summary: s, candLoss, baseLoss, verdict, candPtsPerHand, basePtsPerHand, perGame: run.perDeal,
    };
    fs.writeFileSync(a.json, JSON.stringify(record, null, 1) + '\n');
    console.log(`  record written to ${a.json}`);
  }
}

function reportGames(a, base, cand, run, started) {
  const s = stats.summarize(run.perDeal.map(r => r.score));
  const hands = run.perDeal.reduce((t, r) => t + r.hands, 0);
  const candPtsPerHand = run.perDeal.reduce((t, r) => t + r.candPts, 0) / hands;
  const basePtsPerHand = run.perDeal.reduce((t, r) => t + r.basePts, 0) / hands;
  const copies = run.perDeal.flatMap(r => r.copies);
  const wins = copies.filter(c => c.score === 1).length, draws = copies.filter(c => c.score === 0.5).length;
  const verdict = s.n < 2 ? 'not enough games' : s.lo > 0.5 ? 'stronger' : s.hi < 0.5 ? 'weaker' : 'no clear difference';
  console.log([
    '',
    `Result over ${run.perDeal.length} game pairs (${copies.length} games, ${hands} hands, ${(hands / copies.length).toFixed(1)} hands per game):`,
    `  candidate won ${wins}, drew ${draws}, lost ${copies.length - wins - draws}`,
    `  win rate ${pct(s.mean)}, 95% interval ${pct(s.lo)} to ${pct(s.hi)} (draws count as half)`,
    `  candidate takes ${candPtsPerHand.toFixed(2)} points per hand, baseline ${basePtsPerHand.toFixed(2)}`,
    cand.cfg.style !== undefined ? `  candidate habit plays per hand per seat: ${(run.perDeal.reduce((t, r) => t + r.habits, 0) / hands / 2).toFixed(2)}` : null,
    `  verdict: ${verdict}`,
  ].filter(Boolean).join('\n'));
  if (a.json) {
    const record = {
      version: 1, started: started.toISOString(), durationSec: Math.round((Date.now() - started) / 1000),
      node: process.version, threads: a.threads, level: a.level, guest: a.guest ? { level: a.guest, opts: a.guestOpts } : null, rules: `${rulesText(a)}, games to 101`,
      set: a.set, firstGame: run.first, mode: 'games', rng: a.independentRng ? 'independent' : 'shared',
      base: { label: base.label, commit: base.commit, dirty: base.dirty, sha256: base.sha256, cfg: base.cfg },
      cand: { label: cand.label, commit: cand.commit, dirty: cand.dirty, sha256: cand.sha256, cfg: cand.cfg },
      selfTest: base.sha256 === cand.sha256 && JSON.stringify(base.cfg) === JSON.stringify(cand.cfg),
      summary: s, winRate: s.mean, wins, draws, losses: copies.length - wins - draws, verdict, candPtsPerHand, basePtsPerHand, perGame: run.perDeal,
    };
    fs.writeFileSync(a.json, JSON.stringify(record, null, 1) + '\n');
    console.log(`  record written to ${a.json}`);
  }
}

function report(a, base, cand, run, started) {
  const gains = run.perDeal.map(r => r.gain);
  const summary = stats.summarize(gains);
  const hands = (a.individual ? 4 : 2) * run.perDeal.length;
  const candPtsPerHand = run.perDeal.reduce((t, r) => t + r.candPts, 0) / hands;
  const basePtsPerHand = run.perDeal.reduce((t, r) => t + r.basePts, 0) / hands;
  let verdict;
  if (run.sprt) verdict = { accept: 'stronger (SPRT accepted)', reject: 'not stronger by the target (SPRT rejected)', continue: 'inconclusive (SPRT reached --max-deals)' }[run.sprt.decision];
  else verdict = stats.fixedVerdict(summary);

  const lines = [
    '',
    `Result over ${run.perDeal.length} deals (${hands} hands per side):`,
    `  candidate takes ${candPtsPerHand.toFixed(2)} points per hand, baseline ${basePtsPerHand.toFixed(2)}${a.individual ? ' (per seat)' : ''}`,
    // After a sequential stop the mean is biased toward the side that ended the test and the usual
    // interval loses its coverage, so SPRT runs report the estimate without one.
    run.sprt
      ? `  gain ${fmt(summary.mean)} points per hand (estimate after a sequential stop, not a confidence interval)`
      : `  gain ${fmt(summary.mean)} points per hand, 95% interval ${fmt(summary.lo)} to ${fmt(summary.hi)}`,
  ];
  if (run.sprt) lines.push(`  SPRT: LLR ${run.sprt.llr.toFixed(2)}, bounds ${run.sprt.bounds.lower.toFixed(2)} and ${run.sprt.bounds.upper.toFixed(2)}, H1 gain ${a.h1}`);
  if (cand.cfg.style !== undefined)
    lines.push(`  candidate habit plays per hand per seat: ${(run.perDeal.reduce((t, r) => t + r.habits, 0) / hands / 2).toFixed(2)}`);
  lines.push(`  verdict: ${verdict}`);
  if (!run.sprt && verdict === 'no clear difference' && summary.se > 0)
    lines.push(`  the interval is ${(summary.hi - summary.lo).toFixed(2)} wide; four times the deals would halve it`);
  console.log(lines.join('\n'));

  if (a.json) {
    const record = {
      version: 1, started: started.toISOString(), durationSec: Math.round((Date.now() - started) / 1000),
      node: process.version, threads: a.threads, level: a.level, guest: a.guest ? { level: a.guest, opts: a.guestOpts } : null, rules: rulesText(a),
      set: a.set, firstDeal: run.first, mode: run.sprt ? 'sprt' : 'fixed', rng: a.independentRng ? 'independent' : 'shared',
      base: { label: base.label, commit: base.commit, dirty: base.dirty, sha256: base.sha256, cfg: base.cfg },
      cand: { label: cand.label, commit: cand.commit, dirty: cand.dirty, sha256: cand.sha256, cfg: cand.cfg },
      selfTest: base.sha256 === cand.sha256 && JSON.stringify(base.cfg) === JSON.stringify(cand.cfg),
      summary: run.sprt ? { n: summary.n, mean: summary.mean, sd: summary.sd } : summary, verdict, sprt: run.sprt, candPtsPerHand, basePtsPerHand, perDeal: run.perDeal,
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
    if (a.independentRng && !WebAssembly.Module.exports(new WebAssembly.Module(fs.readFileSync(e.file))).some(x => x.name === 'set_seed'))
      throw new UsageError(`--independent-rng needs an engine with set_seed, which ${e.label} predates`);
    if (e.cfg.policy !== undefined && !WebAssembly.Module.exports(new WebAssembly.Module(fs.readFileSync(e.file))).some(x => x.name === 'set_policy'))
      throw new UsageError(`policy= needs an engine with set_policy, which ${e.label} predates`);
    if (e.cfg.style !== undefined && !WebAssembly.Module.exports(new WebAssembly.Module(fs.readFileSync(e.file))).some(x => x.name === 'set_style'))
      throw new UsageError(`style= needs an engine with set_style, which ${e.label} predates`);
    if (e.cfg.jitter !== undefined && !WebAssembly.Module.exports(new WebAssembly.Module(fs.readFileSync(e.file))).some(x => x.name === 'set_policy_jitter'))
      throw new UsageError(`jitter= needs an engine with set_policy_jitter, which ${e.label} predates`);
    if (e.cfg.read !== undefined && !WebAssembly.Module.exports(new WebAssembly.Module(fs.readFileSync(e.file))).some(x => x.name === 'set_reader'))
      throw new UsageError(`read= needs an engine with set_reader, which ${e.label} predates`);
    if ((e.cfg.rmix !== undefined || e.cfg.rpool !== undefined) && !WebAssembly.Module.exports(new WebAssembly.Module(fs.readFileSync(e.file))).some(x => x.name === 'set_reader_opts'))
      throw new UsageError(`rmix= and rpool= need an engine with set_reader_opts, which ${e.label} predates`);
    if (e.cfg.belief !== undefined && !WebAssembly.Module.exports(new WebAssembly.Module(fs.readFileSync(e.file))).some(x => x.name === 'set_belief'))
      throw new UsageError(`belief= needs an engine with set_belief, which ${e.label} predates`);
  }
  const selfTest = base.sha256 === cand.sha256 && JSON.stringify(base.cfg) === JSON.stringify(cand.cfg);
  const first = a.set === 'confirm' ? CONFIRM_START : 0;
  const count = a.games ? `${a.games} game ${a.individual ? 'sets' : 'pairs'} to 101` : a.sprt ? `up to ${a.maxDeals} deals` : `${a.deals} deals`;
  console.log([
    'Leekha tournament',
    `  baseline:  ${base.label}  engine ${base.sha256.slice(0, 12)}  ${JSON.stringify(a.baseOpts)}`,
    `  candidate: ${cand.label}  engine ${cand.sha256.slice(0, 12)}  ${JSON.stringify(a.candOpts)}`,
    a.guest ? `  guest at seat 0: ${a.guest} ${JSON.stringify(a.guestOpts)}` : null,
    `  ${a.level}, ${rulesText(a)}, ${a.set} set from ${first}, ${count}, ${a.threads} threads`,
    a.independentRng ? '  each side has its own random stream (--independent-rng)' : null,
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
    process.stderr.write(`\r  ${n} of ${limit} ${a.games ? 'game pairs' : 'deals'}, ${Math.round(secs)} s, ${(n / Math.max(secs, 0.001)).toFixed(a.games ? 1 : 0)} per second${extra}   `);
  };
  const run = await runDeals(a, base, cand, progress);
  process.stderr.write('\n');
  if (run.failure) {
    console.error(run.failure.sync ? `Sync error: ${run.failure.error}\nThe two engines disagree about the game, so the comparison is meaningless. Did the candidate change a rule or the dealing?` : run.failure.error);
    return 1;
  }
  (a.games ? (a.individual ? reportSoloGames : reportGames) : report)(a, base, cand, run, started);
  return 0;
}

main().then(code => { process.exitCode = code; }, e => {
  console.error(e instanceof UsageError ? `${e.message}\n\nRun with --help for the options.` : e.message);
  process.exitCode = e instanceof UsageError ? 2 : 1;
});
