// auto_card(seat): when every legal card is interchangeable, the highest of them, else -1.
// Checked against the rule written out here on random play in all four engines.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const load = f => new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', f))), {}).exports;
let seed = 7;
const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const suit = c => Math.floor(c / 13);

function list(W, fn, ...a) { const n = W[fn](...a); return Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n)); }
function deal(W) {
  const d = [...Array(52).keys()];
  for (let i = 51; i > 0; i--) { const j = rand(i + 1); [d[i], d[j]] = [d[j], d[i]]; }
  const o = new Int32Array(W.memory.buffer, W.out_ptr(), 256);
  d.forEach((c, i) => { o[c] = i % 4; });
}
// The rule: two or more legal cards, one suit, none excluded, consecutive in rank (a card already
// played between two of them does not count, so the player is never reminded it is gone), and the
// engine's own check agrees they are interchangeable.
function expected(W, s, excluded) {
  const L = list(W, 'legal_list', s).sort((a, b) => a - b);
  if (L.length < 2 || L.some(c => suit(c) !== suit(L[0]) || excluded(c))) return -1;
  for (let i = 1; i < L.length; i++) if (L[i] !== L[i - 1] + 1) return -1;
  const own = new Set(list(W, 'hand_list', s)), inHands = new Set();
  for (let t = 0; t < 4; t++) for (const c of list(W, 'hand_list', t)) inHands.add(c);
  const trick = new Set(Array.from({ length: W.get_trick_len() }, (_, i) => W.get_trick_card(i)));
  for (let i = 1; i < L.length; i++)
    for (let c = L[i - 1] + 1; c < L[i]; c++) if (trick.has(c) || (inHands.has(c) && !own.has(c))) return -1;
  return L[L.length - 1];
}
function playOut(W, name, done, excluded) {
  let hits = 0, checks = 0;
  while (!done()) {
    const s = W.get_turn(), want = expected(W, s, excluded), got = W.auto_card(s);
    assert.strictEqual(got, want, `${name}: seat ${s} legal ${list(W, 'legal_list', s)} gave ${got}, expected ${want}`);
    assert.strictEqual(W.auto_card((s + 1) & 3), -1, `${name}: a seat not on turn gets -1`);
    checks++; if (got >= 0) hits++;
    const L = list(W, 'legal_list', s);
    W.play(L[rand(L.length)]);
  }
  return [hits, checks];
}
const tally = {};
const add = (k, [h, c]) => { tally[k] = tally[k] || [0, 0]; tally[k][0] += h; tally[k][1] += c; };

const LK = load('leekha.wasm'), QS = 36, TD = 21;
for (let k = 0; k < 150; k++) {
  LK.init(100 + k); LK.set_options(k & 1, 1, 1, 1); deal(LK); LK.load_deal(k & 3);
  add('leekha', playOut(LK, 'leekha', () => LK.get_tricks_done() >= 13, c => c === QS || c === TD));
}
const TB = load('tarneeb.wasm');
for (let k = 0; k < 150; k++) {
  TB.init(200 + k); TB.set_options(0, 1, 0, 0); deal(TB); TB.load_deal(k & 3);
  for (let i = 0; i < 4; i++) { const s = TB.bid_turn(); TB.make_bid(s, i === 0 ? 7 : 0, k & 3); }
  if (TB.get_phase() === 1) TB.set_trump(k & 3);
  add('tarneeb', playOut(TB, 'tarneeb', () => TB.get_phase() !== 2, () => false));
}
const FH = load('400.wasm');
for (let k = 0; k < 150; k++) {
  FH.init(300 + k); deal(FH); FH.load_deal(k & 3);
  for (let i = 0; i < 4; i++) FH.make_bid(FH.bid_turn(), 4);
  add('400', playOut(FH, '400', () => FH.get_phase() !== 2, () => false));
}
const TX = load('trex.wasm'), KH = 50;
const base = (k, c) => ((k === 0 || k === 5) && c === KH) || ((k === 1 || k === 5) && c % 13 === 10) || ((k === 2 || k === 5) && suit(c) === 1);
for (let k = 0; k < 200; k++) {
  const contract = [0, 1, 2, 3, 5][k % 5];
  TX.init(400 + k); TX.set_options(k & 1); TX.start_deal(k & 3); TX.choose_contract(contract);
  if (TX.get_phase() === 1) { for (let s = 0; s < 4; s++) TX.set_doubles(s, TX.doublable(s)); TX.apply_doubles(); }
  add('trex', playOut(TX, 'trex', () => TX.get_phase() !== 2, c => base(contract, c)));
}
// The layout never plays itself.
for (let k = 0; k < 20; k++) {
  TX.init(500 + k); TX.start_deal(k & 3); TX.choose_contract(4);
  while (TX.get_phase() === 3) {
    const s = TX.get_turn(), L = list(TX, 'legal_list', s);
    assert.strictEqual(TX.auto_card(s), -1, 'trex layout');
    if (L.length) TX.play(L[rand(L.length)]); else TX.pass_turn();
  }
}
for (const [k, [h, c]] of Object.entries(tally)) {
  assert.ok(h > 0 && h < c, `${k}: the rule fired ${h} times in ${c} turns`);
  console.log(`${k}: ${h} automatic of ${c} turns`);
}
console.log('auto_card ok');
