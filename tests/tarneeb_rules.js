// Cross-checks the Tarneeb engine's rules against an independent JavaScript implementation:
// bidding, legal plays, trick winners and scoring, over random hands and every variant.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const suit = c => Math.floor(c / 13), rank = c => c % 13;
let seed = 12345;
const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };

function legalBidsJS(hand, high, suitLimit) {
  const res = [];
  for (let b = Math.max(7, high + 1); b <= 13; b++)
    if (!suitLimit) res.push(b * 4);
    else for (let s = 0; s < 4; s++) if (b > hand.filter(c => suit(c) === s).length) res.push(b * 4 + s);
  return res;
}
function winnerIdx(trick, trump) {
  let w = 0;
  for (let i = 1; i < trick.length; i++) {
    const c = trick[i], b = trick[w];
    if ((suit(c) === trump && suit(b) !== trump) || (suit(c) === suit(b) && rank(c) > rank(b))) w = i;
  }
  return w;
}

let hands = 0, redeals = 0;
for (let combo = 0; combo < 8; combo++) {
  const scoring = combo & 1, kaboot = (combo >> 1) & 1, suitLimit = (combo >> 2) & 1;
  for (let k = 0; k < 250; k++) {
    W.init(1000 + combo * 1000 + k);
    W.set_options(scoring, kaboot, suitLimit);
    const dealer = k % 4;
    W.start_hand(dealer);
    const hand = [0, 1, 2, 3].map(s => out(W.hand_list(s)));
    assert.ok(hand.every(h => h.length === 13));
    assert.strictEqual(new Set(hand.flat()).size, 52);

    let turn = (dealer + 1) % 4, high = 0, highBidder = -1, highSuit = -1;
    const passed = [false, false, false, false];
    const passBias = rand(4);
    for (;;) {
      assert.strictEqual(W.get_phase(), 0);
      assert.strictEqual(W.bid_turn(), turn);
      const want = legalBidsJS(hand[turn], high, suitLimit);
      assert.deepStrictEqual(out(W.legal_bids(turn)), want);
      assert.strictEqual(W.make_bid((turn + 1) % 4, 0, 0), 0, 'only the seat to bid may bid');
      if (high > 0) assert.strictEqual(W.make_bid(turn, high, 0), 0, 'a bid must beat the highest');
      let b = 0, s = 0;
      if (want.length && rand(4) >= passBias) { const x = want[rand(Math.min(want.length, 3))]; b = x >> 2; s = x & 3; }
      assert.strictEqual(W.make_bid(turn, b, s), 1);
      assert.strictEqual(W.get_bid(turn), b ? b : -1);
      if (b) { high = b; highBidder = turn; highSuit = s; } else passed[turn] = true;
      let next = -1;
      for (let i = 1; i <= 4; i++) { const q = (turn + i) % 4; if (!passed[q] && q !== highBidder) { next = q; break; } }
      if (next < 0) break;
      turn = next;
    }
    if (highBidder < 0) { assert.strictEqual(W.get_phase(), 4); redeals++; continue; }
    let trump = highSuit;
    if (!suitLimit) {
      assert.strictEqual(W.get_phase(), 1);
      assert.deepStrictEqual(out(W.contract_info()), [highBidder, high, -1]);
      trump = rand(4);
      assert.strictEqual(W.set_trump(trump), 1);
    }
    assert.strictEqual(W.get_phase(), 2);
    assert.deepStrictEqual(out(W.contract_info()), [highBidder, high, trump]);

    const h = hand.map(x => x.slice());
    let leader = highBidder;
    const tricks = [0, 0];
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
          const w = (leader + winnerIdx(trick, trump)) % 4;
          assert.strictEqual(r, w);
          assert.deepStrictEqual([0, 1, 2, 3].map(j => W.last_trick_card(j)), trick);
          assert.strictEqual(W.last_trick_leader(), leader);
          tricks[w % 2]++;
          leader = w;
        }
      }
      assert.deepStrictEqual([W.team_tricks(0), W.team_tricks(1)], tricks);
    }
    assert.strictEqual(W.get_phase(), 3);
    const bt = highBidder % 2, d = [0, 0];
    if (tricks[bt] >= high) d[bt] = scoring ? tricks[bt] : high;
    else { d[bt] = -high; d[1 - bt] = tricks[1 - bt]; }
    const kTeam = high === 13 && tricks[bt] === 13 ? bt : -1; // only a made 13 wins the game
    assert.deepStrictEqual(out(W.hand_result()), [d[0], d[1], kaboot && kTeam >= 0 ? kTeam : -1]);
    hands++;
  }
}
assert.ok(redeals > 0, 'no hand was thrown in');
assert.ok(hands > 1000, `only ${hands} hands were played`);

// The fourth player alone after three passes still gets to bid.
W.init(7); W.set_options(0, 1, 0); W.start_hand(3);
for (const s of [0, 1, 2]) assert.strictEqual(W.make_bid(s, 0, 0), 1);
assert.strictEqual(W.bid_turn(), 3);
assert.strictEqual(W.make_bid(3, 7, 0), 1);
assert.strictEqual(W.get_phase(), 1);

// Save and restore bring back bidding and play exactly.
W.init(9); W.set_options(0, 1, 1); W.start_hand(0);
assert.strictEqual(W.save_state(0), 1);
const firstBids = out(W.legal_bids(1));
W.make_bid(1, firstBids[0] >> 2, firstBids[0] & 3);
assert.strictEqual(W.load_state(0), 1);
assert.strictEqual(W.bid_turn(), 1);
assert.strictEqual(W.get_bid(1), 0);
console.log(`tarneeb rules: all checks passed (${hands} hands, ${redeals} thrown in)`);
