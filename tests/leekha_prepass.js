'use strict';
// load_prepass: a deal loaded before passing plays exactly like the same deal from start_hand, even in an
// engine that has played a hand already, and a bad deal is refused without changing anything.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const mod = new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'leekha.wasm')));
const fresh = () => new WebAssembly.Instance(mod, {}).exports;
const out = (W, n) => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 64).slice(0, n));
const setOut = (W, a) => new Int32Array(W.memory.buffer, W.out_ptr(), 52).set(a);

function setup(W, seed) {
  W.init(seed);
  W.set_options(1, 1, 1, 1);
  W.set_solver(0, 200);
  for (let s = 0; s < 4; s++) W.set_persona(s, 40, 0.22, 1, 1, 0.5, 0);
  W.set_totals(0, 0, 0, 0);
}
function playOut(W) {
  const passes = [0, 1, 2, 3].map(s => W.ai_pass(s));
  assert.strictEqual(W.apply_passes(...passes), 1);
  const cards = [];
  while (W.get_tricks_done() < 13) {
    const c = W.ai_move(W.get_turn());
    assert.notStrictEqual(W.play(c), -2);
    cards.push(c);
  }
  return { passes, cards };
}
const owners = W => {
  const o = new Array(52).fill(-1);
  for (let s = 0; s < 4; s++) for (const c of out(W, W.hand_list(s))) o[c] = s;
  return o;
};
const cleared = W => {
  for (let i = 0; i < 4; i++) assert.strictEqual(W.last_trick_card(i), -1);
  assert.strictEqual(W.last_trick_leader(), -1);
  assert.strictEqual(W.get_tricks_done(), 0);
  assert.strictEqual(W.get_trick_len(), 0);
  assert.strictEqual(W.get_qs_taker(), -1);
  assert.strictEqual(W.history_len(), 0);
  for (let s = 0; s < 4; s++) assert.strictEqual(W.get_hand_pts(s), 0);
};

for (let k = 0; k < 20; k++) {
  const dealer = k % 4;
  const A = fresh();
  setup(A, 100 + k);
  if (k % 2) { A.start_hand(1); playOut(A); }
  A.start_hand(dealer);
  cleared(A); // start_hand clears the last trick of the hand before
  const deal = owners(A), before = [0, 1, 2, 3].map(s => out(A, A.hand_list(s)));
  const { passes, cards } = playOut(A);

  const B = fresh();
  setup(B, 900 + k);
  if (k % 2) { B.start_hand(2); playOut(B); }
  setOut(B, deal);
  assert.strictEqual(B.load_prepass(dealer), 1);
  cleared(B);
  assert.strictEqual(B.get_leader(), (dealer + 1) % 4);
  assert.strictEqual(B.get_turn(), (dealer + 1) % 4);
  for (let s = 0; s < 4; s++) assert.deepStrictEqual(out(B, B.hand_list(s)), before[s]);
  assert.strictEqual(B.apply_passes(...passes), 1);
  for (const c of cards) assert.notStrictEqual(B.play(c), -2);
  for (let s = 0; s < 4; s++) {
    assert.strictEqual(B.get_hand_pts(s), A.get_hand_pts(s));
    assert.deepStrictEqual(out(B, B.dealt_list(s)), out(A, A.dealt_list(s)));
  }
  assert.strictEqual(B.get_qs_taker(), A.get_qs_taker());
  assert.strictEqual(B.deal_leader(), A.deal_leader());
}

// Refused deals: a seat with 12 or 14 cards, an owner out of range. Nothing changes.
const W = fresh();
setup(W, 7);
W.start_hand(0);
const good = owners(W), hands = [0, 1, 2, 3].map(s => out(W, W.hand_list(s)));
const bad = [good.map((s, c) => (c === good.indexOf(0) ? 1 : s)), good.map((s, c) => (c === 0 ? 4 : s)), good.map((s, c) => (c === 5 ? -1 : s))];
for (const d of bad) {
  setOut(W, d);
  assert.strictEqual(W.load_prepass(3), 0);
  for (let s = 0; s < 4; s++) assert.deepStrictEqual(out(W, W.hand_list(s)), hands[s]);
  assert.strictEqual(W.get_turn(), 1);
}
console.log('leekha_prepass: all passed');
