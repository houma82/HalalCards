// Cross-checks the 400 engine's rules against an independent JavaScript implementation: bidding
// minimums, throw-ins, legal plays, trick winners, scoring and the end of the game.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', '400.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const suit = c => Math.floor(c / 13), rank = c => c % 13;
let seed = 4242;
const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const minBid = score => (score >= 40 ? 4 : score >= 30 ? 3 : 2);
const delta = (b, t) => { const v = b * (b >= 9 ? 3 : b >= 5 ? 2 : 1); return t >= b ? v : -v; };
function winnerIdx(trick) {
  let w = 0;
  for (let i = 1; i < trick.length; i++) {
    const c = trick[i], b = trick[w];
    if ((suit(c) === 3 && suit(b) !== 3) || (suit(c) === suit(b) && rank(c) > rank(b))) w = i;
  }
  return w;
}
function outcomeJS(s, target) {
  const best = [-1, -1];
  for (let p = 0; p < 4; p++) if (s[p] >= target && s[p ^ 2] >= 0 && (best[p & 1] < 0 || s[p] > s[best[p & 1]])) best[p & 1] = p;
  if (best[0] < 0 && best[1] < 0) return -1;
  if (best[1] < 0) return 0;
  if (best[0] < 0) return 1;
  const [a, b] = best;
  if (s[a] !== s[b]) return s[a] > s[b] ? 0 : 1;
  if (s[a ^ 2] !== s[b ^ 2]) return s[a ^ 2] > s[b ^ 2] ? 0 : 1;
  return -1;
}

let hands = 0, thrown = 0;
for (let k = 0; k < 1200; k++) {
  const target = k % 2 ? 31 : 41, win13 = (k >> 1) & 1;
  W.init(1000 + k); W.set_options(win13); W.set_target(target);
  const totals = [0, 1, 2, 3].map(() => rand(60) - 12);
  W.set_totals(...totals);
  const dealer = k % 4;
  W.start_hand(dealer);
  const hand = [0, 1, 2, 3].map(s => out(W.hand_list(s)));
  assert.ok(hand.every(h => h.length === 13));
  assert.strictEqual(new Set(hand.flat()).size, 52);
  const bids = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    const p = (dealer + 1 + i) % 4;
    assert.strictEqual(W.get_phase(), 0);
    assert.strictEqual(W.bid_turn(), p);
    const want = [];
    for (let b = minBid(totals[p]); b <= 13; b++) want.push(b);
    assert.deepStrictEqual(out(W.legal_bids(p)), want);
    assert.strictEqual(W.make_bid((p + 1) % 4, 7), 0, 'only the seat to bid may bid');
    if (minBid(totals[p]) > 2) assert.strictEqual(W.make_bid(p, minBid(totals[p]) - 1), 0, 'below the minimum');
    assert.strictEqual(W.make_bid(p, 14), 0);
    const b = rand(3) ? want[rand(Math.min(3, want.length))] : want[rand(want.length)];
    assert.strictEqual(W.make_bid(p, b), 1);
    assert.strictEqual(W.get_bid(p), b);
    bids[p] = b;
  }
  const log = out(3 * W.bid_log());
  for (let i = 0; i < 4; i++) {
    const p = (dealer + 1 + i) % 4;
    assert.deepStrictEqual(log.slice(3 * i, 3 * i + 3), [p, bids[p], minBid(totals[p])]);
  }
  if (bids.reduce((a, b) => a + b, 0) < 11) { assert.strictEqual(W.get_phase(), 4); thrown++; continue; }
  assert.strictEqual(W.get_phase(), 2);
  const h = hand.map(x => x.slice());
  let leader = (dealer + 1) % 4;
  const tricks = [0, 0, 0, 0];
  for (let t = 0; t < 13; t++) {
    const trick = [];
    for (let i = 0; i < 4; i++) {
      const p = (leader + i) % 4;
      assert.strictEqual(W.get_turn(), p);
      const follow = trick.length ? h[p].filter(c => suit(c) === suit(trick[0])) : [];
      const legal = (follow.length ? follow : h[p]).slice().sort((a, b) => a - b);
      assert.deepStrictEqual(out(W.legal_list(p)), legal);
      const illegal = h[p].find(c => !legal.includes(c));
      if (illegal !== undefined) assert.strictEqual(W.play(illegal), -2);
      const c = legal[rand(legal.length)];
      const r = W.play(c);
      h[p].splice(h[p].indexOf(c), 1);
      trick.push(c);
      if (i < 3) assert.strictEqual(r, -1);
      else {
        const w = (leader + winnerIdx(trick)) % 4;
        assert.strictEqual(r, w);
        assert.deepStrictEqual([0, 1, 2, 3].map(j => W.last_trick_card(j)), trick);
        assert.strictEqual(W.last_trick_leader(), leader);
        tricks[w]++;
        leader = w;
      }
    }
    assert.deepStrictEqual([0, 1, 2, 3].map(s => W.player_tricks(s)), tricks);
  }
  assert.strictEqual(W.get_phase(), 3);
  const made13 = [0, 1, 2, 3].find(p => bids[p] === 13 && tricks[p] === 13);
  assert.deepStrictEqual(out(W.hand_result()), [...tricks, ...[0, 1, 2, 3].map(p => delta(bids[p], tricks[p])), made13 === undefined ? -1 : made13 & 1]);
  const after = totals.map((v, p) => v + delta(bids[p], tricks[p]));
  assert.strictEqual(W.game_outcome(...after), outcomeJS(after, target));
  hands++;
}
assert.ok(thrown > 20, `only ${thrown} thrown in`);
assert.ok(hands > 500, `only ${hands} hands played`);

// game_outcome: the cases from the rules, at 41.
W.set_target(41);
const cases = [
  [[41, 0, 0, 0], 0], [[41, 0, -1, 0], -1], [[0, 41, 0, 5], 1], [[0, 41, 0, -5], -1],
  [[45, 41, 0, 0], 0], [[41, 45, 0, 0], 1], [[41, 41, 3, 2], 0], [[41, 41, 2, 3], 1], [[41, 41, 2, 2], -1],
  [[41, 50, 0, -1], 0], [[44, 0, 42, 0], 0], [[30, 30, 30, 30], -1],
];
for (const [s, want] of cases) { assert.strictEqual(W.game_outcome(...s), want, JSON.stringify(s)); assert.strictEqual(outcomeJS(s, 41), want); }

// Scoring multipliers at the edges.
assert.deepStrictEqual([2, 4, 5, 8, 9, 13].map(b => delta(b, b)), [2, 4, 10, 16, 27, 39]);

// load_deal sets the deal and the dealer; a bad deal is refused.
{
  const m = new Int32Array(W.memory.buffer, W.out_ptr(), 256);
  for (let c = 0; c < 52; c++) m[c] = c % 4;
  assert.strictEqual(W.load_deal(2), 1);
  assert.strictEqual(W.bid_turn(), 3);
  assert.deepStrictEqual(out(W.hand_list(1)), Array.from({ length: 13 }, (_, i) => 4 * i + 1));
  for (let c = 0; c < 52; c++) m[c] = 0;
  assert.strictEqual(W.load_deal(0), 0);
}

// Save and restore bring back the bidding and the play exactly.
W.init(9); W.set_options(0); W.set_totals(0, 0, 0, 0); W.start_hand(0);
assert.strictEqual(W.save_state(0), 1);
W.make_bid(1, 5);
assert.strictEqual(W.load_state(0), 1);
assert.strictEqual(W.bid_turn(), 1);
assert.strictEqual(W.get_bid(1), 0);
for (const p of [1, 2, 3, 0]) W.make_bid(p, 4);
assert.strictEqual(W.get_phase(), 2);
for (let i = 0; i < 9; i++) W.play(out(W.legal_list(W.get_turn()))[0]);
assert.strictEqual(W.history_len(), 9);
W.save_state(5);
const hist = out(W.history_list());
W.play(out(W.legal_list(W.get_turn()))[0]);
W.load_state(5);
assert.deepStrictEqual(out(W.history_list()), hist);
assert.strictEqual(W.get_tricks_done(), 2);
console.log(`400 rules: all checks passed (${hands} hands, ${thrown} thrown in)`);
