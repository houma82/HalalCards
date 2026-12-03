// The coach's card reading (web/leekha-reading.js): which notes it picks from the card-location model's chances,
// and that the engine's chances it reads are well formed in real hands.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const R = require('../web/leekha-reading.js');

const QS = 36, TD = 21, card = (suit, rank) => suit * 13 + rank;
// P[c * 4 + s]: millionths. Builds one from a map of card -> [p0, p1, p2, p3].
function probs(map) {
  const P = new Array(208).fill(0);
  for (const [c, ps] of Object.entries(map)) ps.forEach((p, s) => { P[c * 4 + s] = Math.round(p * 1e6); });
  return P;
}
let n = 0;
const test = (name, fn) => { fn(); n++; };

test('a leekha with a clear holder is named with its chance', () => {
  const r = R.read(probs({ [QS]: [0, 0.1, 0.8, 0.1] }));
  assert.deepStrictEqual(r, [{ kind: 'leekha', card: QS, seat: 2, pct: 80 }]);
});

test('an even leekha is not named', () => {
  assert.deepStrictEqual(R.read(probs({ [TD]: [0, 0.4, 0.3, 0.3] })), []);
});

test('a certain holder shows as 99 at most', () => {
  assert.strictEqual(R.read(probs({ [QS]: [0, 1, 0, 0] }))[0].pct, 99);
});

test('a probable void is named, from the chance of holding none of the suit', () => {
  // Seat 3 holds each of four unseen clubs with chance 0.05: no club at all 0.95^4 = 81%.
  const m = {};
  for (let r = 0; r < 4; r++) m[card(0, r)] = [0, 0.5, 0.45, 0.05];
  const got = R.read(probs(m));
  assert.deepStrictEqual(got, [{ kind: 'void', seat: 3, suit: 0, pct: 81 }]);
});

test('a void everyone can see (all chances 0) is not news', () => {
  const m = {};
  for (let r = 0; r < 4; r++) m[card(0, r)] = [0, 0.5, 0.5, 0];
  assert.deepStrictEqual(R.read(probs(m)), []);
});

test('a single unseen card of a suit says nothing about voids', () => {
  assert.deepStrictEqual(R.read(probs({ [card(3, 5)]: [0, 0.5, 0.48, 0.02] })), []);
});

test('leekhas come first, then voids, at most three notes', () => {
  const m = { [QS]: [0, 0.7, 0.2, 0.1], [TD]: [0, 0.1, 0.1, 0.8] };
  for (const suit of [0, 3]) for (let r = 0; r < 3; r++) m[card(suit, r)] = [0, 0.02, 0.49, 0.49];
  for (let r = 0; r < 3; r++) m[card(1, r)] = [0, 0.49, 0.02, 0.49];
  const got = R.read(probs(m));
  assert.strictEqual(got.length, 3);
  assert.deepStrictEqual(got.slice(0, 2).map(x => x.card), [TD, QS]);
  assert.strictEqual(got[2].kind, 'void');
});

// The engine's chances in real hands: each unseen card's chances add up to 1 over the other seats, seat 0 gets none,
// and a known void (a seat that did not follow) gets 0 for every card of that suit.
test('engine chances are well formed', () => {
  const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'leekha.wasm'))), {}).exports;
  const out = (n) => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), n));
  let notes = 0;
  for (let h = 0; h < 6; h++) {
    W.init(100 + h); W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_totals(0, 0, 0, 0);
    for (let s = 0; s < 4; s++) W.set_persona(s, 30, 0.1, 1, 1, 0.5, 0);
    W.start_hand(h % 4);
    W.apply_passes(W.ai_pass(0), W.ai_pass(1), W.ai_pass(2), W.ai_pass(3));
    while (W.get_tricks_done() < 12) {
      if (W.get_turn() === 0) {
        const nOut = W.belief_marginals(0, 0, 1, 1000);
        assert.strictEqual(nOut, 208);
        const P = Array.from(new Int32Array(W.memory.buffer, W.belief_out_ptr(), 208));
        const mine = out(W.hand_list(0));
        for (let c = 0; c < 52; c++) {
          assert.strictEqual(P[c * 4], 0);
          const sum = P[c * 4 + 1] + P[c * 4 + 2] + P[c * 4 + 3];
          if (mine.includes(c)) assert.strictEqual(sum, 0);
          else if (sum) assert.ok(Math.abs(sum - 1e6) < 50, `card ${c}: ${sum}`);
        }
        notes += R.read(P).length;
      }
      W.play(W.ai_move(W.get_turn()));
    }
  }
  assert.ok(notes > 0, 'some notes in six hands');
});

console.log(`leekha reading: ${n} tests passed`);
