// 400 "end the hand when one player holds all winners": the check is right, and the play-out gives
// that player every remaining trick.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', '400.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const mem = () => new Int32Array(W.memory.buffer, W.out_ptr(), 256);
const S = { g: 0, y: 1, b: 2, r: 3 }, RK = { 2: 0, 3: 1, 4: 2, 5: 3, 6: 4, 7: 5, 8: 6, 9: 7, 10: 8, 11: 9, 12: 10, 13: 11, 1: 12 };
const card = t => S[t[0]] * 13 + RK[t.slice(1)];
const suitOf = c => Math.floor(c / 13), rankOf = c => c % 13;

// Deals the given hands (lists of card names; seat 0 first); seat 0 bids 13 and the others 2.
function setup(hands, win13 = 0) {
  W.init(1); W.set_options(win13); W.set_target(41); W.set_totals(0, 0, 0, 0);
  const m = mem();
  hands.forEach((h, s) => h.forEach(t => { m[card(t)] = s; }));
  assert.strictEqual(W.load_deal(3), 1);
  for (const [s, b] of [[0, 13], [1, 2], [2, 2], [3, 2]]) assert.strictEqual(W.make_bid(s, b), 1);
  assert.strictEqual(W.get_phase(), 2);
}
const suit = (s, ranks) => ranks.map(r => s + r);
const all = s => suit(s, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 1]);
const best = () => Math.max(...out(3 * W.dd_analyze(0, 100000, 0)).filter((_, i) => i % 3 === 1));

// All thirteen hearts: seat 0 takes everything. Its 13 scores 39, its partner's failed 2 costs 2 and
// each opponent's failed 2 counts for team 0: 41 points, or a win (100) with the 13 option.
setup([all('r'), all('g'), all('y'), all('b')]);
assert.strictEqual(W.claim_seat(), 0);
assert.strictEqual(best(), 410);
while (W.get_phase() === 2) W.play(W.claim_move());
assert.deepStrictEqual(out(W.hand_result()), [13, 0, 0, 0, 39, -2, -2, -2, 0]);
setup([all('r'), all('g'), all('y'), all('b')], 1);
assert.strictEqual(best(), 1000);

// The king of blue while someone else holds the ace: not all winners, and perfect play cannot make 13.
setup([suit('r', [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 1]).concat(['b13']), all('g'), all('y'),
  suit('b', [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 1]).concat(['r2'])], 1);
assert.strictEqual(W.claim_seat(), -1);
assert.ok(best() < 1000, 'the 13 cannot be made');

// Top hearts and top blues, but Rami has more hearts and runs out of blues, then ruffs, so no claim.
setup([['r1', 'r13'].concat(suit('b', [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 1])),
  suit('r', [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).concat(['b2', 'b3']), all('g'), all('y')]);
assert.strictEqual(W.claim_seat(), -1);

// Top blues and more hearts than anyone: drawing hearts first makes every blue safe.
setup([suit('r', [5, 6, 7, 8, 9, 10, 11, 12, 13, 1]).concat(['b1', 'b13', 'b12']),
  suit('r', [2, 3, 4]).concat(suit('g', [2, 3, 4, 5, 6, 7, 8, 9, 10, 11])), suit('b', [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]).concat(['g12', 'g13', 'g1']),
  all('y')]);
assert.strictEqual(W.claim_seat(), 0);
while (W.get_phase() === 2) assert.notStrictEqual(W.play(W.claim_move()), -2);
assert.strictEqual(W.player_tricks(0), 13);

// Whether the claimer, playing the claim's line, wins every trick whatever the others play.
function claimHolds(hands, p) {
  const memo = new Map();
  function go(hands) {
    if (hands[p].length === 0) return true;
    const key = hands.map(h => h.join(',')).join('|');
    if (memo.has(key)) return memo.get(key);
    const hearts = hands[p].filter(c => suitOf(c) === 3);
    const lead = Math.max(...(hearts.length ? hearts : hands[p]));
    // Every combination of the others' legal answers.
    const opts = [1, 2, 3].map(i => {
      const q = (p + i) % 4, f = hands[q].filter(c => suitOf(c) === suitOf(lead));
      return { q, cards: f.length ? f : hands[q] };
    });
    let ok = true;
    for (const a of opts[0].cards) { for (const b of opts[1].cards) { for (const c of opts[2].cards) {
      const t = [lead, a, b, c];
      let w = 0;
      for (let j = 1; j < 4; j++) if ((suitOf(t[j]) === 3 && suitOf(t[w]) !== 3) || (suitOf(t[j]) === suitOf(t[w]) && rankOf(t[j]) > rankOf(t[w]))) w = j;
      if (w !== 0) { ok = false; break; }
      const next = hands.slice();
      next[p] = hands[p].filter(x => x !== lead);
      opts.forEach((o, i) => { next[o.q] = hands[o.q].filter(x => x !== t[i + 1]); });
      if (!go(next)) { ok = false; break; }
    } if (!ok) break; } if (!ok) break; }
    memo.set(key, ok);
    return ok;
  }
  return go(hands);
}

// Random hands: whenever the check says yes, the claimer wins every trick against any defence
// (checked exhaustively with up to 5 tricks left), and the play-out takes every trick.
let claims = 0, exhaustive = 0;
for (let k = 0; k < 400; k++) {
  W.init(9000 + k); W.set_options(k % 2); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 4, 0.2); W.set_bidding(s, 0); }
  W.start_hand(k % 4);
  while (W.get_phase() === 0) { const s = W.bid_turn(); W.make_bid(s, W.ai_bid(s)); }
  if (W.get_phase() === 4) continue;
  while (W.get_phase() === 2) {
    const p = W.claim_seat();
    if (p >= 0) {
      claims++;
      const rem = 13 - W.get_tricks_done(), before = W.player_tricks(p);
      if (rem <= 5) { assert.ok(claimHolds([0, 1, 2, 3].map(s => out(W.hand_list(s))), p), `deal ${k}: the claim holds`); exhaustive++; }
      while (W.get_phase() === 2) {
        if (W.get_trick_len() === 0) assert.strictEqual(W.get_turn(), p, `deal ${k}: the claimer keeps the lead`);
        assert.notStrictEqual(W.play(W.claim_move()), -2);
      }
      assert.strictEqual(W.player_tricks(p), before + rem);
      break;
    }
    W.play(W.ai_move(W.get_turn()));
  }
}
console.log(`400 claim: ok (${claims} claims in 400 deals, ${exhaustive} checked against every defence)`);
assert.ok(claims >= 40, 'claims come up regularly');
assert.ok(exhaustive >= 20, 'enough claims checked exhaustively');
