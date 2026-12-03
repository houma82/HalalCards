// Plays two Trex engines (or two levels, or a style against Steady) on the same deals with the sides
// swapped, in worker threads, and reports the candidate's game win rate and points per deal, by contract.
// Both engines get every decision and must agree on the rules after each step; a difference stops the run.
// Run with --help for the options.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ROOT = path.join(__dirname, '..');
const CACHE = path.join(ROOT, '.tournament');
const CONFIRM_START = 10000000;
// Kept equal to LEVELS in web/trex.js. policy: rule-of-thumb cards, an 8-sample contract choice, no doubles.
const LEVELS = { easy: { sims: 40, noise: 0.22 }, normal: { sims: 90, noise: 0.07 }, hard: { sims: 300, noise: 0 }, policy: { sims: 8, noise: 0 } };
const KINDS = { kingdoms: { mask: 31, perKingdom: 5 }, complex: { mask: 48, perKingdom: 2 } };

const HELP = `Usage: node scripts/trex_match.js [options]
  --cand <working|file.wasm>   candidate engine (default working: built from the working tree)
  --base <ref|working|file>    baseline engine (default HEAD)
  --level L                    both sides' level: easy, normal, hard or policy (default normal)
  --cand-level L, --base-level L
  --cand-persona S,N           candidate samples and random-move rate instead of a level (also --base-persona)
  --cand-forget N              candidate bots forget: per mille chance per trick for a small card (also --base-forget)
  --cand-style N               candidate bots' style (1 Careful, 2 Gambler, 3 Team player, 4 Lone wolf)
  --tol T --dtol D --rate R    override that style's dials, all three together (card tolerance, double tolerance, habit rate)
  --mode team|solo             partnership or each for themselves (default team)
  --kind kingdoms|complex      (default kingdoms)
  --games N                    whole game pairs (default 300)
  --deals N                    single deal pairs instead of games, each contract in turn (owner n % 4)
  --contracts 0,3              with --deals: only these contracts (0 King, 1 Queens, 2 Diamonds, 3 Tricks, 4 Trex, 5 Complex)
  --set tune|confirm           deal set (default tune)
  --sprt [--h1 P] [--max N]    stop when a gain of P points per deal (default 3) is accepted or rejected
  --threads N                  (default: cores less 2)
  --json file                  write the results`;

class UsageError extends Error {}

function parseArgs(argv) {
  const a = { cand: 'working', base: 'HEAD', level: 'normal', candLevel: null, baseLevel: null, candPersona: null, basePersona: null, candForget: 0, baseForget: 0, candStyle: 0, tol: null, dtol: null, rate: null,
    mode: 'team', kind: 'kingdoms', contracts: null, games: 300, deals: 0, set: 'tune', sprt: false, h1: 3, max: 20000, threads: Math.max(1, os.cpus().length - 2), json: null };
  const num = (k, v) => { const n = Number(v); if (!Number.isFinite(n)) throw new UsageError(`${k} needs a number`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = () => { if (i + 1 >= argv.length) throw new UsageError(`${k} needs a value`); return argv[++i]; };
    switch (k) {
      case '--help': console.log(HELP); process.exit(0); break;
      case '--cand': a.cand = v(); break;
      case '--base': a.base = v(); break;
      case '--level': a.level = v(); break;
      case '--cand-level': a.candLevel = v(); break;
      case '--base-level': a.baseLevel = v(); break;
      case '--cand-persona': a.candPersona = v().split(',').map(Number); break;
      case '--base-persona': a.basePersona = v().split(',').map(Number); break;
      case '--cand-forget': a.candForget = num(k, v()); break;
      case '--base-forget': a.baseForget = num(k, v()); break;
      case '--cand-style': a.candStyle = num(k, v()); break;
      case '--tol': a.tol = num(k, v()); break;
      case '--dtol': a.dtol = num(k, v()); break;
      case '--rate': a.rate = num(k, v()); break;
      case '--mode': a.mode = v(); break;
      case '--kind': a.kind = v(); break;
      case '--contracts': a.contracts = v().split(',').map(Number); break;
      case '--games': a.games = num(k, v()); a.deals = 0; break;
      case '--deals': a.deals = num(k, v()); break;
      case '--set': a.set = v(); break;
      case '--sprt': a.sprt = true; break;
      case '--h1': a.h1 = num(k, v()); break;
      case '--max': a.max = num(k, v()); break;
      case '--threads': a.threads = Math.max(1, num(k, v())); break;
      case '--json': a.json = v(); break;
      default: throw new UsageError(`unknown option ${k}`);
    }
  }
  a.candLevel = a.candLevel || a.level;
  a.baseLevel = a.baseLevel || a.level;
  for (const l of [a.candLevel, a.baseLevel]) if (!LEVELS[l]) throw new UsageError(`unknown level ${l}`);
  if (!['team', 'solo'].includes(a.mode)) throw new UsageError('--mode is team or solo');
  if (!KINDS[a.kind]) throw new UsageError('--kind is kingdoms or complex');
  if (a.contracts && (!a.deals || !a.contracts.length || a.contracts.some(k => !(KINDS[a.kind].mask >> k & 1)))) throw new UsageError('--contracts needs --deals and contracts of the kind (0 to 4 Kingdoms, 4 and 5 Complex)');
  if (!['tune', 'confirm'].includes(a.set)) throw new UsageError('--set is tune or confirm');
  const dials = [a.tol, a.dtol, a.rate].filter(x => x !== null).length;
  if (dials && !a.candStyle) throw new UsageError('--tol, --dtol and --rate need --cand-style');
  if (dials && dials < 3) throw new UsageError('give all three of --tol, --dtol and --rate');
  return a;
}

// ---------- Engines ----------
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

function buildIn(dir) {
  fs.mkdirSync(path.join(dir, 'web'), { recursive: true });
  try {
    execFileSync('sh', [path.join(dir, 'scripts', 'build.sh')], { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (e) {
    throw new Error(`engine build failed in ${path.relative(ROOT, dir)}:\n${String(e.stderr || e.message).trim()}`);
  }
  const wasm = path.join(dir, 'web', 'trex.wasm');
  if (!fs.existsSync(wasm)) throw new Error(`no Trex engine built in ${path.relative(ROOT, dir)}`);
  return wasm;
}

function engine(spec) {
  if (spec === 'working') {
    const h = crypto.createHash('sha1');
    const files = fs.readdirSync(path.join(ROOT, 'src')).sort().map(f => path.join('src', f));
    for (const f of [...files, 'scripts/build.sh']) h.update(f).update(fs.readFileSync(path.join(ROOT, f)));
    const dir = path.join(CACHE, `working-${h.digest('hex').slice(0, 12)}`);
    let wasm = path.join(dir, 'web', 'trex.wasm');
    if (!fs.existsSync(wasm)) {
      fs.rmSync(dir, { recursive: true, force: true });
      for (const d of ['src', 'scripts']) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true });
      wasm = buildIn(dir);
    }
    const dirty = git('status', '--porcelain', '--', 'src', 'scripts/build.sh') !== '';
    return { label: dirty ? 'working tree (uncommitted engine changes)' : `working tree (${git('rev-parse', '--short', 'HEAD')})`, file: wasm };
  }
  if (spec.endsWith('.wasm')) {
    const abs = path.resolve(spec);
    if (!fs.existsSync(abs)) throw new UsageError(`no engine file at ${spec}`);
    return { label: path.relative(ROOT, abs) || abs, file: abs };
  }
  let commit = '';
  try { commit = git('rev-parse', '--verify', '--quiet', `${spec}^{commit}`); } catch (e) { commit = ''; }
  if (!commit) throw new UsageError(`no commit called "${spec}"`);
  const dir = path.join(CACHE, commit);
  let wasm = path.join(dir, 'web', 'trex.wasm');
  if (!fs.existsSync(wasm)) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('tar', ['-x', '-C', dir], { input: execFileSync('git', ['archive', commit, 'src', 'scripts'], { cwd: ROOT, maxBuffer: 1 << 30 }) });
    wasm = buildIn(dir);
  }
  return { label: `${spec} (${commit.slice(0, 7)})`, file: wasm };
}

// ---------- Playing (worker side) ----------
function load(file) {
  const W = { ...new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(file)), {}).exports };
  W.list = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
  return W;
}

class Disagree extends Error {}

function makePlayer(d) {
  const cand = load(d.candFile), base = load(d.baseFile);
  const o = d.opts, team = o.mode === 'team', kind = KINDS[o.kind];
  const both = [cand, base];
  const first = o.set === 'confirm' ? CONFIRM_START : 0;

  // One deal in copy c (candidate seats have (s & 1) === c). Returns the four seats' points.
  function playDeal(c, seed, owner, totals, kingdomsLeft, open, where, forced = -1) {
    const isCand = s => (s & 1) === c;
    const E = s => (isCand(s) ? cand : base);
    const persona = p => (p ? { sims: p[0], noise: p[1] } : null);
    const lvl = s => (isCand(s) ? persona(o.candPersona) || LEVELS[o.candLevel] : persona(o.basePersona) || LEVELS[o.baseLevel]);
    const fail = what => { throw new Disagree(`engines disagree: ${where}: ${what}`); };
    for (const W of both) {
      W.init(seed);
      W.set_options(team ? 1 : 0);
      for (let s = 0; s < 4; s++) W.set_persona(s, lvl(s).sims, lvl(s).noise);
      for (let s = 0; s < 4; s++) if (W.set_recall) W.set_recall(s, isCand(s) ? o.candForget : o.baseForget);
      W.set_totals(...totals);
      W.set_kingdoms_left(kingdomsLeft);
      if (o.candStyle && W === cand && W.set_style) {
        for (let s = 0; s < 4; s++) if (isCand(s)) {
          W.set_style(s, o.candStyle);
          if (o.tol !== null || o.dtol !== null || o.rate !== null) W.set_style_dials(s, o.tol, o.dtol, o.rate);
        }
      }
      W.start_deal(owner);
    }
    for (let s = 0; s < 4; s++) if (cand.list(cand.dealt_list(s)).join() !== base.list(base.dealt_list(s)).join()) fail(`dealing (seat ${s})`);
    const own = cand.get_owner();
    if (base.get_owner() !== own) fail('owner');
    for (const W of both) W.set_remaining(own, open[own]);
    const choice = forced >= 0 ? forced : E(own).ai_contract(own);
    if (forced < 0 && !(open[own] >> choice & 1)) fail(`contract ${choice} not open (already played)`);
    for (const W of both) W.choose_contract(choice);
    if (cand.get_phase() !== base.get_phase()) fail('phase after the contract');
    if (cand.get_phase() === 1) {
      const masks = [0, 1, 2, 3].map(s => (cand.doublable(s) && o[isCand(s) ? 'candLevel' : 'baseLevel'] !== 'policy' ? E(s).ai_double(s) : 0));
      for (const W of both) { for (let s = 0; s < 4; s++) W.set_doubles(s, masks[s]); W.apply_doubles(); }
      if (cand.list(cand.doubled_list()).join() !== base.list(base.doubled_list()).join()) fail('doubles');
    }
    let step = 0;
    while (cand.get_phase() === 2 || cand.get_phase() === 3) {
      if (++step > 400) fail('the deal does not end');
      const t = cand.get_turn();
      if (base.get_turn() !== t) fail(`turn at step ${step}`);
      const W = E(t);
      const card = !(isCand(t) ? o.candPersona : o.basePersona) && (isCand(t) ? o.candLevel : o.baseLevel) === 'policy' ? W.policy_pick(t) : W.ai_move(t);
      let r1, r2;
      if (card < 0) { r1 = cand.pass_turn(); r2 = base.pass_turn(); if (r1 !== 1) fail(`pass refused at step ${step}`); }
      else { r1 = cand.play(card); r2 = base.play(card); if (r1 === -2) fail(`illegal card ${card} at step ${step}`); }
      if (r1 !== r2 || cand.get_phase() !== base.get_phase()) fail(`step ${step} (card ${card})`);
      for (let s = 0; s < 4; s++) if (cand.get_pts(s) !== base.get_pts(s)) fail(`points at step ${step}`);
    }
    if (base.get_phase() !== 4) fail('end of deal');
    const pts = [0, 1, 2, 3].map(s => cand.get_pts(s));
    let habits = 0;
    if (o.candStyle && cand.habit_count) for (let s = 0; s < 4; s++) if (isCand(s)) habits += cand.habit_count(s);
    return { pts, contract: choice, habits };
  }

  function sideDiff(c, pts) { let v = 0; for (let s = 0; s < 4; s++) v += (s & 1) === c ? pts[s] : -pts[s]; return v; }

  // A whole game in copy c: the deal list (contract, candidate-side difference) and the result.
  function playGame(c, g) {
    const totals = [0, 0, 0, 0], open = [kind.mask, kind.mask, kind.mask, kind.mask], deals = [];
    let owner = -1, habits = 0;
    for (let k = 0; k < 4; k++) {
      for (let j = 0; j < kind.perKingdom; j++) {
        const i = k * kind.perKingdom + j;
        const where = `game ${g} copy ${c} deal ${i}`;
        const r = playDeal(c, (first + g * 100 + i) >>> 0, owner, totals, 4 - k, open, where);
        if (owner < 0) owner = cand.get_owner();
        open[owner] &= ~(1 << r.contract);
        const delta = team ? r.pts.map((x, s) => x + r.pts[s ^ 2]) : r.pts;
        for (let s = 0; s < 4; s++) totals[s] += delta[s];
        deals.push({ contract: r.contract, diff: sideDiff(c, r.pts) });
        habits += r.habits;
      }
      owner = (owner + 1) & 3;
    }
    const seats = team ? [0, 1] : [0, 1, 2, 3];
    const top = Math.max(...seats.map(s => totals[s]));
    const best = seats.filter(s => totals[s] === top);
    const candTop = best.filter(s => (s & 1) === c).length;
    const result = candTop === best.length ? 1 : candTop === 0 ? 0 : 0.5;
    return { deals, result, habits };
  }

  function playJob(n) {
    if (o.deals) {
      const seed = (first + n) >>> 0, open = [kind.mask, kind.mask, kind.mask, kind.mask];
      const contracts = o.contracts || [0, 1, 2, 3, 4, 5].filter(k => kind.mask >> k & 1);
      const k = contracts[Math.floor(n / 4) % contracts.length];
      const r = [0, 1].map(c => playDeal(c, seed, n % 4, [0, 0, 0, 0], 4, open, `deal ${n} copy ${c}`, k));
      return { deals: [{ c0: r[0].contract, c1: r[1].contract, gain: (sideDiff(0, r[0].pts) + sideDiff(1, r[1].pts)) / 2 }],
        result: null, habits: r[0].habits + r[1].habits, botDeals: 4 };
    }
    const a = playGame(0, n), b = playGame(1, n);
    return { deals: a.deals.map((d, i) => ({ c0: d.contract, c1: b.deals[i].contract, gain: (d.diff + b.deals[i].diff) / 2 })),
      result: (a.result + b.result) / 2, habits: a.habits + b.habits, botDeals: 2 * (a.deals.length + b.deals.length) };
  }
  return playJob;
}

if (!isMainThread) {
  const playJob = makePlayer(workerData);
  parentPort.on('message', n => {
    if (n < 0) { process.exit(0); return; }
    try { parentPort.postMessage({ n, r: playJob(n) }); }
    catch (e) { parentPort.postMessage({ n, error: e instanceof Disagree ? e.message : String(e.stack || e) }); }
  });
  parentPort.postMessage({ ready: true });
}

// ---------- Statistics ----------
function meanCI(xs) {
  const n = xs.length;
  if (!n) return { mean: 0, lo: 0, hi: 0, n };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, lo: mean, hi: mean, n };
  const sd = Math.sqrt(xs.reduce((t, x) => t + (x - mean) ** 2, 0) / (n - 1));
  const half = 1.96 * sd / Math.sqrt(n);
  return { mean, lo: mean - half, hi: mean + half, n };
}

// Gaussian sequential probability ratio test on deal gains: H0 mean 0, H1 mean h1, 5% error rates.
function sprtState(gains, h1) {
  const n = gains.length;
  if (n < 40) return { llr: 0, decision: null };
  const m = gains.reduce((a, b) => a + b, 0) / n;
  const v = gains.reduce((t, x) => t + (x - m) ** 2, 0) / (n - 1) || 1;
  const sum = m * n;
  const llr = (h1 / v) * (sum - n * h1 / 2);
  const A = Math.log(19), B = -Math.log(19);
  return { llr, decision: llr >= A ? 'accept' : llr <= B ? 'reject' : null };
}

// ---------- Main ----------
async function main() {
  let a;
  try { a = parseArgs(process.argv.slice(2)); } catch (e) { if (e instanceof UsageError) { console.error(e.message + '\n\n' + HELP); process.exit(2); } throw e; }
  const cand = engine(a.cand), base = engine(a.base);
  const total = a.sprt ? (a.deals ? a.max : Math.ceil(a.max / 20)) : (a.deals || a.games);
  const started = Date.now();
  const results = new Map();
  const gains = [], byC = {}, wins = [];
  let next = 0, consumed = 0, habits = 0, botDeals = 0, stopped = null, failure = null, sprt = { llr: 0, decision: null };

  function consume() {
    while (results.has(consumed)) {
      const r = results.get(consumed);
      results.delete(consumed);
      consumed++;
      for (const d of r.deals) {
        gains.push(d.gain);
        if (d.c0 === d.c1) (byC[d.c0] = byC[d.c0] || []).push(d.gain);
      }
      if (r.result !== null) wins.push(r.result);
      habits += r.habits; botDeals += r.botDeals;
      if (a.sprt && !stopped) { sprt = sprtState(gains, a.h1); if (sprt.decision || gains.length >= a.max) stopped = sprt.decision || 'max'; }
    }
  }

  await new Promise((resolve) => {
    let live = 0;
    const threads = Math.min(a.threads, total);
    for (let t = 0; t < threads; t++) {
      const w = new Worker(__filename, { workerData: { candFile: cand.file, baseFile: base.file, opts: a } });
      live++;
      const feed = () => { if (failure || stopped || next >= total) w.postMessage(-1); else w.postMessage(next++); };
      w.on('message', m => {
        if (m.ready) return feed();
        if (m.error) failure = failure || m.error;
        else { results.set(m.n, m.r); consume(); }
        feed();
      });
      w.on('error', e => { failure = failure || String(e.stack || e); });
      w.on('exit', () => { if (--live === 0) resolve(); });
    }
  });
  if (failure) { console.error(failure); process.exit(1); }

  const secs = (Date.now() - started) / 1000;
  const g = meanCI(gains), w = meanCI(wins);
  const NAMES = ['King', 'Queens', 'Diamonds', 'Tricks', 'Trex', 'Complex'];
  const byContract = {};
  for (const k of Object.keys(byC).sort()) { const x = meanCI(byC[k]); byContract[k] = { name: NAMES[k], n: x.n, gain: x.mean, lo: x.lo, hi: x.hi }; }
  const f = x => (x >= 0 ? '+' : '') + x.toFixed(2);
  const lines = [];
  lines.push(`candidate ${cand.label} at ${a.candLevel}${a.candStyle ? `, style ${a.candStyle}` : ''} against ${base.label} at ${a.baseLevel}; ${a.mode}, ${a.kind}, ${a.set} deals`);
  if (!a.deals) lines.push(`games: wins ${(100 * w.mean).toFixed(1)}% (95% interval ${(100 * w.lo).toFixed(1)}% to ${(100 * w.hi).toFixed(1)}%), ${w.n} game pairs`);
  lines.push(`points per deal: ${f(g.mean)} (${f(g.lo)} to ${f(g.hi)}), ${g.n} deal pairs, ${(2 * g.n / secs).toFixed(0)} deals a second`);
  for (const k of Object.keys(byContract)) { const x = byContract[k]; lines.push(`  ${x.name.padEnd(9)} ${f(x.gain)} (${f(x.lo)} to ${f(x.hi)}), ${x.n} deal pairs with the same contract`); }
  if (a.candStyle) lines.push(`habit plays per candidate bot per deal: ${(habits / botDeals).toFixed(2)}`);
  if (a.sprt) lines.push(`SPRT (H1 ${a.h1} points per deal): ${stopped || 'no decision'}, LLR ${sprt.llr.toFixed(2)}`);
  console.log(lines.join('\n'));
  if (a.json) {
    fs.writeFileSync(a.json, JSON.stringify({ cand: cand.label, base: base.label, opts: a, pairs: a.deals ? g.n : w.n, deals: g.n,
      gain: g.mean, gainCI: [g.lo, g.hi], winRate: a.deals ? null : w.mean, winCI: a.deals ? null : [w.lo, w.hi], byContract,
      habitsPerBotDeal: a.candStyle ? habits / botDeals : null, sprt: a.sprt ? { decision: stopped, llr: sprt.llr } : null, seconds: secs }, null, 2));
  }
}

if (isMainThread) main().catch(e => { console.error(e.message || e); process.exit(1); });
