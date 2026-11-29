// Tarneeb smarter bidding: the bidding record, reading bids, and expected value bidding.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const mem = () => new Int32Array(W.memory.buffer, W.out_ptr(), 256);
function deal(owner, dealer) { const m = mem(); for (let c = 0; c < 52; c++) m[c] = owner[c]; return W.load_deal(dealer); }
const triples = n => { const o = out(3 * n), r = []; for (let i = 0; i < n; i++) r.push(o.slice(3 * i, 3 * i + 3)); return r; };

// Bidding record: every action in order, with the lowest legal bid at that moment; undo rolls it back.
W.init(1); W.set_options(0, 1, 0); W.start_hand(0);
assert.strictEqual(W.bid_turn(), 1);
for (const [s, b] of [[1, 7], [2, 0], [3, 8], [0, 0]]) assert.strictEqual(W.make_bid(s, b, 0), 1);
assert.deepStrictEqual(triples(W.bid_log()), [[1, 7, 7], [2, 0, 8], [3, 8, 8], [0, 0, 9]]);
W.save_state(5);
assert.strictEqual(W.make_bid(1, 0, 0), 1);
assert.strictEqual(W.bid_log(), 5);
assert.deepStrictEqual(triples(5)[4], [1, 0, 9]);
W.load_state(5);
assert.strictEqual(W.bid_log(), 4);
assert.strictEqual(W.make_bid(1, 6, 0), 0, 'an illegal bid is refused');
assert.strictEqual(W.bid_log(), 4, 'and not recorded');
W.start_hand(1);
assert.strictEqual(W.bid_log(), 0, 'a new hand clears the record');

// Deal loader: card c goes to seat owner[c]; a deal without 13 cards each is refused.
const owner = Array.from({ length: 52 }, (_, c) => c % 4);
assert.strictEqual(deal(owner, 3), 1);
for (let s = 0; s < 4; s++) assert.deepStrictEqual(out(W.hand_list(s)), owner.map((o, c) => (o === s ? c : -1)).filter(c => c >= 0));
assert.strictEqual(W.bid_turn(), 0);
assert.strictEqual(W.bid_log(), 0);
assert.strictEqual(deal(new Array(52).fill(0), 3), 0);

// Scores, target and bidding mode are accepted (their effect is tested in later tasks).
W.set_totals(10, -5); W.set_target(31); W.set_bidding(0, 3);
W.set_totals(0, 0); W.set_target(41); W.set_bidding(0, 0);

// The strength proxy tracks the playout estimate it was fitted to (fresh deals, not the fitting ones).
{
  let errBest = 0, errSuit = 0, n = 0;
  for (let k = 0; k < 150; k++) {
    W.init(7000 + k); W.set_options(0, 1, 0); W.start_hand(k % 4);
    const seat = W.bid_turn();
    let best = -1;
    for (let s = 0; s < 4; s++) { const e = W.est_tricks(seat, s, 200); best = Math.max(best, e); errSuit += Math.abs(W.strength_in(seat, s) - e); }
    errBest += Math.abs(W.bid_strength(seat) - best); n++;
  }
  console.log(`strength proxy: mean error ${(errBest / n).toFixed(2)} tricks (best suit), ${(errSuit / n / 4).toFixed(2)} (each suit)`);
  assert.ok(errBest / n < 0.75, 'proxy error on the best suit');
  assert.ok(errSuit / n / 4 < 0.85, 'proxy error per suit');
}

console.log('tarneeb bidding: ok');
