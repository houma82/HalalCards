// Checks the Trex perfect-play solver (hand review) against a brute-force minimax over the live engine:
// the value of a position, every card's value, the perfect-play line, layout passes and early ends.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'trex.wasm'))), {}).exports;
const outArr = () => new Int32Array(W.memory.buffer, W.out_ptr(), 256);
const out = n => Array.from(outArr().slice(0, n));
const list = (fn, ...a) => out(W[fn](...a));
const TOTAL = [-75, -100, -130, -195, 500, -500];
let seed = 4242;
const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const cardsLeft = () => [0, 1, 2, 3].reduce((a, s) => a + W.hand_list(s), 0);

let part = 0;
const sameSide = (a, b) => a === b || (part && (a & 1) === (b & 1));
const sideVal = me => [0, 1, 2, 3].reduce((a, s) => a + (sameSide(s, me) ? W.get_pts(s) : 0), 0);

// Minimax over the engine itself; slot = depth. Returns null past 31 levels.
function brute(me, depth) {
  if (W.get_phase() === 4) return sideVal(me);
  if (depth > 31) return null;
  const t = W.get_turn(), L = list('legal_list', t);
  W.save_state(depth);
  if (!L.length) {
    assert.strictEqual(W.pass_turn(), 1);
    const v = brute(me, depth + 1);
    W.load_state(depth);
    return v;
  }
  const max = sameSide(t, me);
  let best = null;
  for (const c of L) {
    assert(W.play(c) !== -2);
    const v = brute(me, depth + 1);
    W.load_state(depth);
    if (v === null) return null;
    if (best === null || (max ? v > best : v < best)) best = v;
  }
  return best;
}

// Starts a deal with the contract and random doubles, then plays random legal moves (passing when
// needed) until `left` cards remain in the hands or the deal ends.
function position(k, contract, left) {
  W.init(700 + k); W.set_options(part); W.start_deal(k % 4);
  W.choose_contract(contract);
  if (W.get_phase() === 1) {
    for (let s = 0; s < 4; s++) W.set_doubles(s, W.doublable(s) & rand(32));
    W.apply_doubles();
  }
  while (W.get_phase() !== 4 && cardsLeft() > left) {
    const L = list('legal_list', W.get_turn());
    if (!L.length) W.pass_turn(); else W.play(L[rand(L.length)]);
  }
}

let checked = 0, cardChecks = 0, lines = 0, early = 0, skipped = 0, passRoots = 0;
for (let k = 0; k < 120; k++) {
  const contract = k % 6;
  part = (k >> 1) & 1;
  const left = 8 + rand(3);
  position(k, contract, left);
  if (W.get_phase() === 4) {
    early++;
    assert.strictEqual(W.dd_analyze(W.history_len(), 50000, 0), 0, 'nothing to analyze once the deal is over');
    continue;
  }
  const me = W.get_turn(), hl = W.history_len();
  W.save_state(0);
  const bv = brute(me, 1);
  W.load_state(0);
  if (bv === null) { skipped++; continue; }
  const dv = W.dd_solve_current(50000);
  assert.strictEqual(dv, bv, `position ${k} (contract ${contract}, partnership ${part}): solver ${dv}, brute force ${bv}`);
  checked++;

  const L = list('legal_list', me);
  const n = W.dd_analyze(hl, 50000, 0);
  if (!L.length) { assert.strictEqual(n, 0, 'a seat that must pass has no cards to value'); passRoots++; continue; }
  const tri = out(3 * n);
  assert.deepStrictEqual(tri.filter((_, i) => i % 3 === 0), L, 'dd_analyze lists the legal cards');
  if (k < 60) {
    for (let i = 0; i < n; i++) {
      assert.strictEqual(tri[3 * i + 2], 0, 'exact');
      W.save_state(0);
      W.play(tri[3 * i]);
      const v = brute(me, 1);
      W.load_state(0);
      assert.strictEqual(tri[3 * i + 1], 10 * v, `position ${k} card ${tri[3 * i]}`);
      cardChecks++;
    }
  }
  assert.strictEqual(Math.max(...tri.filter((_, i) => i % 3 === 1)), 10 * bv, 'the best card has the position value');

  W.dd_line_start(hl, me);
  let guard = 0, r;
  while ((r = W.dd_line_step(50000, 0)) > 0) assert(++guard < 200, 'line runaway');
  const pts = out(5);
  assert.strictEqual(pts[4], 0, 'line exact');
  assert.strictEqual(pts.slice(0, 4).reduce((a, b) => a + b, 0), TOTAL[contract], 'line totals the contract');
  assert.strictEqual([0, 1, 2, 3].reduce((a, s) => a + (sameSide(s, me) ? pts[s] : 0), 0), bv, 'line reaches the value');
  lines++;
  W.dd_done();
}
assert(checked >= 90, 'checked ' + checked + ', skipped ' + skipped);

// Deeper layout positions (13 to 16 cards), still against brute force.
{
  let n = 0;
  for (let k = 0; k < 16; k++) {
    part = k & 1;
    position(400 + k, 4, 13 + (k & 3));
    if (W.get_phase() === 4) continue;
    const me = W.get_turn();
    W.save_state(0);
    const bv = brute(me, 1);
    W.load_state(0);
    if (bv === null) continue;
    assert.strictEqual(W.dd_solve_current(50000), bv, 'deep layout ' + k);
    n++;
  }
  assert(n >= 8, 'deep layout positions ' + n);
}

// A layout seat that must pass: dd_analyze gives nothing, and the line steps over the pass.
{
  let found = 0;
  for (let k = 0; k < 40 && found < 5; k++) {
    part = k & 1;
    W.init(300 + k); W.set_options(part); W.start_deal(k % 4); W.choose_contract(4);
    while (W.get_phase() === 3) {
      const L = list('legal_list', W.get_turn());
      if (!L.length) {
        assert.strictEqual(W.dd_analyze(W.history_len(), 1500, 1), 0, 'must pass: nothing to value');
        W.dd_line_start(W.history_len(), W.get_turn());
        let g = 0;
        while (W.dd_line_step(1500, 1) > 0) assert(++g < 300);
        assert.strictEqual(out(4).reduce((a, b) => a + b, 0), 500, 'line from a pass finishes the layout');
        found++;
        break;
      }
      W.play(L[rand(L.length)]);
    }
  }
  assert(found >= 3, 'found pass positions: ' + found);
}

// Early ends: after the king of hearts falls, there is nothing left to analyze, and the line from the
// start stops when the deal ends.
{
  let ends = 0;
  for (let k = 0; k < 30; k++) {
    part = k & 1;
    W.init(900 + k); W.set_options(part); W.start_deal(k % 4); W.choose_contract(0); W.apply_doubles();
    while (W.get_phase() === 2) { const L = list('legal_list', W.get_turn()); W.play(L[rand(L.length)]); }
    if (W.get_tricks_done() < 13) ends++;
    assert.strictEqual(W.dd_analyze(W.history_len(), 1500, 1), 0);
    W.dd_line_start(0, 0);
    let g = 0;
    while (W.dd_line_step(20, 1) > 0) assert(++g < 60);
    assert.strictEqual(out(4).reduce((a, b) => a + b, 0), -75, 'King line takes the king once');
    W.dd_done();
  }
  assert(ends > 10, 'early ends ' + ends);
}

// history_list returns the whole history.
{
  W.init(5); W.set_options(0); W.start_deal(0); W.choose_contract(4);
  for (let i = 0; i < 20; i++) { const L = list('legal_list', W.get_turn()); if (!L.length) W.pass_turn(); else W.play(L[0]); }
  const n = W.history_len();
  assert.deepStrictEqual(list('history_list'), [...Array(n).keys()].map(i => W.history_card(i)));
}

// Undo snapshots keep the contract and doubles the review starts from.
{
  part = 1;
  W.init(77); W.set_options(1); W.start_deal(0); W.choose_contract(1);
  for (let s = 0; s < 4; s++) W.set_doubles(s, W.doublable(s));
  W.apply_doubles();
  W.save_state(5);
  W.init(78); W.start_deal(1); W.choose_contract(4);
  W.load_state(5);
  const a = list('dd_analyze', 0, 1500, 1);
  W.dd_done();
  assert(a.length > 0, 'review after load_state');
  assert.deepStrictEqual(a.filter((_, i) => i % 3 === 0), list('legal_list', W.get_turn()));
}

// Timing: the first card of each contract at the page's settings (1500K nodes, 1 trick ahead).
for (let c = 0; c < 6; c++) {
  part = 1;
  W.init(50 + c); W.set_options(1); W.start_deal(c % 4); W.choose_contract(c);
  if (W.get_phase() === 1) W.apply_doubles();
  const t0 = Date.now();
  const n = W.dd_analyze(0, 1500, 1);
  const ms = Date.now() - t0;
  W.dd_done();
  assert(n > 0);
  console.log(`  contract ${c}: first card analysis ${ms} ms, ${out(3 * n).filter((_, i) => i % 3 === 2).map(s => 'eau'[s]).join('')}`);
}

console.log(`trex_review: all passed (${checked} positions, ${cardChecks} card values, ${lines} lines, ${early} early ends, ${passRoots} pass roots, ${skipped} too deep)`);
