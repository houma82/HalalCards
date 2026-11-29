// Tarneeb "end the hand when one player holds all winners": the check is right, and the play-out gives
// that player every remaining trick.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const mem = () => new Int32Array(W.memory.buffer, W.out_ptr(), 256);
const S = { g: 0, y: 1, b: 2, r: 3 }, RK = { 2: 0, 3: 1, 4: 2, 5: 3, 6: 4, 7: 5, 8: 6, 9: 7, 10: 8, 11: 9, 12: 10, 13: 11, 1: 12 };
const card = t => S[t[0]] * 13 + RK[t.slice(1)];

// Deals the given hands (lists of card names; seat 0 first), seat 0 bids 13 and names trumps, the rest pass.
function setup(hands, trump) {
  W.init(1); W.set_options(0, 1, 0);
  const m = mem();
  hands.forEach((h, s) => h.forEach(t => { m[card(t)] = s; }));
  assert.strictEqual(W.load_deal(3), 1);
  W.make_bid(0, 13, 0); W.make_bid(1, 0, 0); W.make_bid(2, 0, 0); W.make_bid(3, 0, 0);
  W.set_trump(trump);
}
const suit = (s, ranks) => ranks.map(r => s + r);
const all = s => suit(s, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 1]);

// All thirteen trumps: seat 0 takes everything.
setup([all('r'), all('g'), all('y'), all('b')], 3);
assert.strictEqual(W.claim_seat(), 0);
// The extremes: all 13 tricks wins outright, and the review counts 13 for the bidders.
{
  const o = out(3 * W.dd_analyze(0, 100000, 0));
  assert.strictEqual(Math.max(...o.filter((_, i) => i % 3 === 1)), 130);
  while (W.get_phase() === 2) W.play(W.claim_move());
  assert.deepStrictEqual(out(W.hand_result()), [13, 0, 0]);
}

// The king of blue while someone else holds the ace: not all winners.
setup([suit('r', [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 1]).concat(['b13']), all('g'), all('y'),
  suit('b', [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 1]).concat(['r2'])], 3);
assert.strictEqual(W.claim_seat(), -1);
// A bid of 13 that loses the blue king's trick goes down: minus 13, and the opponents score their tricks.
{
  const o = out(3 * W.dd_analyze(0, 100000, 0));
  assert.ok(Math.max(...o.filter((_, i) => i % 3 === 1)) <= 120, 'perfect play cannot take all 13');
  for (let s = 0; s < 4; s++) W.set_persona(s, 20, 0);
  while (W.get_phase() === 2) W.play(W.ai_move(W.get_turn()));
  const r = out(W.hand_result()), t1 = W.team_tricks(1);
  assert.ok(t1 >= 1);
  assert.deepStrictEqual(r, [-13, t1, -1]);
}

// Top trumps and top blues, but Rami has more trumps and runs out of blues, then ruffs, so no claim.
setup([['r1', 'r13'].concat(suit('b', [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 1])),
  suit('r', [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).concat(['b2', 'b3']), all('g'), all('y')], 3);
assert.strictEqual(W.claim_seat(), -1);

// Top blues and more trumps than anyone: drawing trumps first makes every blue safe.
setup([suit('r', [5, 6, 7, 8, 9, 10, 11, 12, 13, 1]).concat(['b1', 'b13', 'b12']),
  suit('r', [2, 3, 4]).concat(suit('g', [2, 3, 4, 5, 6, 7, 8, 9, 10, 11])), suit('b', [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]).concat(['g12', 'g13', 'g1']),
  all('y')], 3);
assert.strictEqual(W.claim_seat(), 0);
let left = 13;
while (W.get_phase() === 2) assert.notStrictEqual(W.play(W.claim_move()), -2);
assert.strictEqual(W.team_tricks(0), left);

// Random hands: whenever the check says yes, perfect play agrees, and the play-out takes every trick.
let claims = 0;
for (let k = 0; k < 400; k++) {
  W.init(9000 + k); W.set_options(0, 1, k % 2);
  for (let s = 0; s < 4; s++) W.set_persona(s, 4, 0.2);
  W.start_hand(k % 4);
  while (W.get_phase() === 0) { const s = W.bid_turn(), x = W.ai_bid(s); W.make_bid(s, x >> 2, x & 3); }
  if (W.get_phase() === 4) continue;
  if (W.get_phase() === 1) W.set_trump(W.ai_trump(out(W.contract_info())[0]));
  while (W.get_phase() === 2) {
    const p = W.claim_seat();
    if (p >= 0) {
      claims++;
      const rem = 13 - W.get_tricks_done(), before = W.team_tricks(p % 2);
      const team0 = W.dd_solve_current(100000);
      assert.strictEqual(p % 2 === 0 ? team0 : rem - team0, rem, `deal ${k}: perfect play agrees`);
      while (W.get_phase() === 2) {
        const leader = W.get_trick_len() === 0 ? W.get_turn() : -1;
        if (leader >= 0) assert.strictEqual(leader, p, `deal ${k}: the claimer keeps the lead`);
        assert.notStrictEqual(W.play(W.claim_move()), -2);
      }
      assert.strictEqual(W.team_tricks(p % 2), before + rem);
      break;
    }
    W.play(W.ai_move(W.get_turn()));
  }
}
console.log(`tarneeb claim: ok (${claims} claims in 400 deals)`);
assert.ok(claims >= 40, 'claims come up regularly');
