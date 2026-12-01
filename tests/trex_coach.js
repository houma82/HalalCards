// The Trex coach: analyze, double_analyze and contract_analyze never change the bots' play, list exactly
// the cards and contracts open, and agree with the bots' own choice. Also prints the coach's run-to-run
// spread, which sets the page's Flag my mistakes thresholds (MEASURE=1 for a larger sample).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'trex.wasm'))), {}).exports;
const outArr = () => new Int32Array(W.memory.buffer, W.out_ptr(), 256);
const out = n => Array.from(outArr().slice(0, n));
const list = (fn, ...a) => out(W[fn](...a));
let seed = 99;
const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const pairs = a => { const r = []; for (let i = 0; i < a.length; i += 2) r.push([a[i], a[i + 1]]); return r; };
const bits = m => [0, 1, 2, 3, 4].filter(i => m >> i & 1);

// Contract choice: the coach lists the open contracts and leaves the bot's choice unchanged.
let agree = 0;
for (let k = 0; k < 24; k++) {
  W.init(10 + k); W.set_options(k & 1); W.start_deal(k % 4);
  const seat = W.get_owner(), open = [63, 31, 0b110101, 0b011010, 48][k % 5];
  W.set_remaining(seat, open);
  W.set_persona(seat, 40, 0);
  W.save_state(1);
  const before = W.ai_contract(seat);
  W.load_state(1);
  const ca = pairs(list('contract_analyze', seat, 40));
  assert.deepStrictEqual(ca.map(p => p[0]), [0, 1, 2, 3, 4, 5].filter(c => open >> c & 1), 'open contracts');
  assert.strictEqual(W.ai_contract(seat), before, 'contract_analyze keeps the random state');
  W.load_state(1);
  let best = ca[0];
  for (const p of ca) if (p[1] > best[1]) best = p;
  if (ca.length === 1 || best[0] === before) agree++;
}
assert(agree >= 22, 'the coach agrees with the bot on the contract: ' + agree);

// Doubling: the coach lists the doublable cards and leaves the bot's doubles unchanged.
let dseen = 0;
for (let k = 0; k < 60 && dseen < 12; k++) {
  W.init(200 + k); W.set_options(k & 1); W.start_deal(k % 4); W.choose_contract([0, 1, 5][k % 3]);
  for (let s = 0; s < 4; s++) {
    const m = W.doublable(s);
    if (!m) continue;
    dseen++;
    W.set_persona(s, 30, 0);
    W.save_state(1);
    const before = W.ai_double(s);
    W.load_state(1);
    const da = pairs(list('double_analyze', s, 30));
    assert.deepStrictEqual(da.map(p => p[0]), bits(m), 'doublable cards');
    assert.strictEqual(W.ai_double(s), before, 'double_analyze keeps the random state');
    W.load_state(1);
    assert.strictEqual(da.reduce((r, p) => r | (p[1] > 0 ? 1 << p[0] : 0), 0), before, 'the bot doubles what the coach values above 0');
  }
}
assert(dseen >= 12);
W.apply_doubles();
for (let s = 0; s < 4; s++) assert.strictEqual(W.double_analyze(s, 30), 0, 'nothing to double once play has started');

// Cards: analyze keeps the random state.
for (let k = 0; k < 10; k++) {
  W.init(400 + k); W.set_options(k & 1); W.start_deal(k % 4); W.choose_contract(k % 6);
  if (W.get_phase() === 1) W.apply_doubles();
  for (let i = 0; i < 5 + k; i++) { const L = list('legal_list', W.get_turn()); if (!L.length) W.pass_turn(); else W.play(L[0]); }
  const t = W.get_turn();
  if (!W.legal_list(t)) continue;
  W.set_persona(t, 30, 0);
  W.save_state(1);
  const before = W.ai_move(t);
  W.load_state(1);
  W.analyze(t, 30);
  assert.strictEqual(W.ai_move(t), before, 'analyze keeps the random state');
}

// Spread: the same position analysed with two random streams. For the best card and one other card,
// how much the gap between them moves, in points.
const N = process.env.MEASURE ? 200 : 24;
const SIMS = Number(process.env.SIMS) || 300;
function spreadCards() {
  let sum = 0, n = 0;
  for (let k = 0; k < N; k++) {
    W.init(1000 + k); W.set_options(k & 1); W.start_deal(k % 4); W.choose_contract(k % 6);
    if (W.get_phase() === 1) W.apply_doubles();
    for (let i = rand(30); i > 0 && W.get_phase() !== 4; i--) {
      const L = list('legal_list', W.get_turn());
      if (!L.length) W.pass_turn(); else W.play(L[rand(L.length)]);
    }
    if (W.get_phase() === 4) continue;
    const t = W.get_turn();
    if (W.legal_list(t) < 2) continue;
    W.set_seed(1); const a = pairs(out(2 * W.analyze(t, SIMS)));
    W.set_seed(2); const b = pairs(out(2 * W.analyze(t, SIMS)));
    let bi = 0;
    for (let i = 1; i < a.length; i++) if (a[i][1] > a[bi][1]) bi = i;
    const oi = (bi + 1 + rand(a.length - 1)) % a.length;
    sum += Math.abs((a[bi][1] - a[oi][1]) - (b[bi][1] - b[oi][1])) / 100; n++;
  }
  return [sum / n, n];
}
function spreadContracts() {
  let sum = 0, n = 0;
  for (let k = 0; k < N; k++) {
    W.init(2000 + k); W.set_options(k & 1); W.start_deal(k % 4);
    const s = W.get_owner(); W.set_remaining(s, k & 1 ? 31 : 48);
    W.set_seed(1); const a = pairs(list('contract_analyze', s, SIMS));
    W.set_seed(2); const b = pairs(list('contract_analyze', s, SIMS));
    let bi = 0;
    for (let i = 1; i < a.length; i++) if (a[i][1] > a[bi][1]) bi = i;
    const oi = (bi + 1 + rand(a.length - 1)) % a.length;
    sum += Math.abs((a[bi][1] - a[oi][1]) - (b[bi][1] - b[oi][1])) / 100; n++;
  }
  return [sum / n, n];
}
function spreadDoubles() {
  let sum = 0, n = 0;
  for (let k = 0; k < 3 * N && n < N; k++) {
    W.init(3000 + k); W.set_options(k & 1); W.start_deal(k % 4); W.choose_contract([0, 1, 5][k % 3]);
    for (let s = 0; s < 4; s++) {
      if (!W.doublable(s)) continue;
      W.set_seed(1); const a = pairs(list('double_analyze', s, SIMS));
      W.set_seed(2); const b = pairs(list('double_analyze', s, SIMS));
      sum += Math.abs(a[0][1] - b[0][1]) / 100; n++;
      break;
    }
  }
  return [sum / n, n];
}
const [sc, nc] = spreadCards(), [sk, nk] = spreadContracts(), [sd, nd] = spreadDoubles();
console.log(`  spread at ${SIMS} sims: cards ${sc.toFixed(2)} (${nc}), contracts ${sk.toFixed(2)} (${nk}), doubles ${sd.toFixed(2)} (${nd}) points`);
console.log('trex_coach: all passed');
