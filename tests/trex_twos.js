// The Trex layout's shown 2s: in partnership, once all four players have had their first layout turn
// (a play or a pass), every 2 still in a hand is shown to the table, unless one team holds all four.
// Not in individual mode. A shown 2 leaves the list when it is played, and the list is saved with the state.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'trex.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const list = (fn, ...a) => out(W[fn](...a));
const TWOS = [0, 13, 26, 39];
const LAYOUT = 4;

let tests = 0;
const test = (name, fn) => { fn(); tests++; console.log('ok: ' + name); };

// Deals by seat array (owner[c] = seat), chooses the layout and returns the seat of each 2.
function deal(owner, partnership) {
  W.init(5);
  W.set_options(partnership ? 1 : 0);
  new Int32Array(W.memory.buffer, W.out_ptr(), 52).set(owner);
  assert.strictEqual(W.load_deal(0), 1);
  assert.strictEqual(W.choose_contract(LAYOUT), 1);
}
// One layout turn: the first legal card, or a pass.
function turn() {
  const legal = list('legal_list', W.get_turn());
  if (legal.length) assert.notStrictEqual(W.play(legal[0]), -2); else assert.strictEqual(W.pass_turn(), 1);
}
function shown() {
  const v = list('shown_list'), pairs = [];
  for (let i = 0; i < v.length; i += 2) pairs.push([v[i], v[i + 1]]);
  return pairs;
}
// A deal where each seat holds a run of 13 cards cut from a rotated deck, so the 2s spread as asked.
function dealWithTwos(twoSeats) {
  const owner = new Array(52).fill(-1);
  TWOS.forEach((c, i) => { owner[c] = twoSeats[i]; });
  const count = [0, 0, 0, 0];
  for (const s of twoSeats) count[s]++;
  let s = 0;
  for (let c = 0; c < 52; c++) {
    if (owner[c] >= 0) continue;
    while (count[s] >= 13) s++;
    owner[c] = s; count[s]++;
  }
  return owner;
}

test('in partnership the 2s are shown after everyone\'s first layout turn, with their holders', () => {
  const seats = [0, 1, 2, 3];
  deal(dealWithTwos(seats), true);
  for (let i = 0; i < 3; i++) { turn(); assert.deepStrictEqual(shown(), [], 'not before the fourth turn'); }
  turn();
  assert.deepStrictEqual(shown(), TWOS.map((c, i) => [c, seats[i]]));
});

test('a 2 leaves the list once played, and the list survives save and load', () => {
  deal(dealWithTwos([1, 1, 2, 3]), true);
  for (let i = 0; i < 4; i++) turn();
  const before = shown();
  assert.strictEqual(before.length, 4);
  W.save_state(3);
  let guard = 0;
  while (shown().length === 4 && W.get_phase() === 3 && guard++ < 300) turn();
  const after = shown();
  assert.ok(after.length < 4, 'some 2 was played');
  for (const [c] of after) assert.ok(list('hand_list', after.find(p => p[0] === c)[1]).includes(c), 'a shown 2 is still in its holder\'s hand');
  W.load_state(3);
  assert.deepStrictEqual(shown(), before);
});

test('nothing is shown when one team holds all four 2s', () => {
  deal(dealWithTwos([0, 2, 0, 2]), true);
  for (let i = 0; i < 8; i++) turn();
  assert.deepStrictEqual(shown(), []);
  deal(dealWithTwos([1, 1, 3, 3]), true);
  for (let i = 0; i < 8; i++) turn();
  assert.deepStrictEqual(shown(), []);
});

test('nothing is shown in individual mode, nor in a trick contract', () => {
  deal(dealWithTwos([0, 1, 2, 3]), false);
  for (let i = 0; i < 8; i++) turn();
  assert.deepStrictEqual(shown(), []);
  W.init(5); W.set_options(1);
  new Int32Array(W.memory.buffer, W.out_ptr(), 52).set(dealWithTwos([0, 1, 2, 3]));
  W.load_deal(0); W.choose_contract(3);
  for (let i = 0; i < 8; i++) W.play(list('legal_list', W.get_turn())[0]);
  assert.deepStrictEqual(shown(), []);
});

test('bots still play legal layout moves after the 2s are shown', () => {
  for (let k = 0; k < 20; k++) {
    W.init(100 + k); W.set_options(1);
    W.start_deal(-1);
    W.choose_contract(LAYOUT);
    for (let s = 0; s < 4; s++) W.set_persona(s, 20, 0);
    let guard = 0;
    while (W.get_phase() === 3 && guard++ < 300) {
      const t = W.get_turn(), legal = list('legal_list', t), c = W.ai_move(t);
      if (legal.length) { assert.ok(legal.includes(c)); W.play(c); } else { assert.ok(c < 0); W.pass_turn(); }
    }
    assert.strictEqual(W.get_phase(), 4);
  }
});

console.log(`trex_twos: all passed (${tests})`);
