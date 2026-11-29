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

// Reading bids: a seat that bid 9 is imagined stronger than one that passed; with mode 0 bids are ignored.
{
  let readGap = 0, blindGap = 0;
  const N = 60;
  for (let k = 0; k < N; k++) {
    for (const mode of [1, 0]) {
      W.init(8000 + k); W.set_options(0, 1, 0); W.start_hand(1); // bidding order 2, 3, 0, 1
      W.make_bid(2, 9, 0); W.make_bid(3, 0, 0);
      W.set_bidding(0, mode);
      const gap = W.sample_strength(0, 2, 200) - W.sample_strength(0, 3, 200);
      if (mode) readGap += gap; else blindGap += gap;
    }
  }
  console.log(`reading bids: strength gap ${(readGap / N).toFixed(2)} with reading, ${(blindGap / N).toFixed(2)} without`);
  assert.ok(readGap / N > 1.0, 'a bidder is imagined clearly stronger than a passer');
  assert.ok(Math.abs(blindGap / N) < 0.3, 'mode 0 reads nothing');
  W.set_bidding(0, 0);
}

// Imagined hands keep the known facts (no played cards, none of mine, shown voids), and a wild bid
// (13 on any hand) does not break sampling or play.
{
  for (let k = 0; k < 20; k++) {
    W.init(8500 + k); W.set_options(0, 1, 0); W.start_hand(3); // seat 0 bids first
    for (let s = 0; s < 4; s++) { W.set_persona(s, 20, 0); W.set_bidding(s, 3); }
    W.make_bid(0, 13, 0); // a wild human bid
    for (const s of [1, 2, 3]) W.make_bid(s, 0, 0);
    assert.strictEqual(W.get_phase(), 1);
    W.set_trump(0);
    const voids = [0, 0, 0, 0].map(() => new Set()), played = new Set();
    let lead = -1;
    while (W.get_phase() === 2) {
      const s = W.get_turn();
      if (W.get_trick_len() === 0) lead = -1;
      if (s !== 0 && W.get_tricks_done() >= 3) {
        const mine = new Set(out(W.hand_list(s)));
        for (let q = 0; q < 4; q++) {
          if (q === s) continue;
          const got = out(W.sample_hand(s, q));
          assert.strictEqual(got.length, W.hand_list(q));
          for (const c of got) {
            assert.ok(!played.has(c) && !mine.has(c), 'imagined card is unseen');
            assert.ok(!voids[q].has(Math.floor(c / 13)), 'imagined hand respects a shown void');
          }
        }
      }
      const c = W.ai_move(s);
      if (W.get_trick_len() === 0) lead = Math.floor(c / 13);
      else if (Math.floor(c / 13) !== lead) voids[s].add(lead);
      assert.notStrictEqual(W.play(c), -2);
      played.add(c);
    }
  }
  for (let s = 0; s < 4; s++) W.set_bidding(s, 0);
}

// Score value: reaching the target wins, the opponents reaching it loses, more points is better.
{
  W.set_target(41);
  assert.strictEqual(W.score_value(41, 10), 1);
  assert.strictEqual(W.score_value(10, 41), 0);
  assert.ok(Math.abs(W.score_value(0, 0) - 0.5) < 1e-6);
  assert.ok(W.score_value(20, 0) > W.score_value(10, 0) && W.score_value(10, 0) > W.score_value(0, 0));
  assert.ok(W.score_value(-20, 0) < W.score_value(0, 0) && W.score_value(0, 20) < 0.5);
}

// Behaviour on the same deals with only the bidding (or the score) changed. Suit limit off, seat 0 decides.
function decide(k, bids, dealer, tot, mode = 3) {
  W.init(9000 + k); W.set_options(0, 1, 0); W.set_target(41); W.set_totals(...tot);
  W.start_hand(dealer);
  for (const [s, b] of bids) W.make_bid(s, b, 0);
  W.set_persona(0, 200, 0); W.set_bidding(0, mode);
  const x = W.ai_bid(0);
  let est = 0;
  for (let s = 0; s < 4; s++) est = Math.max(est, W.est_tricks(0, s, 100));
  return { bid: x >> 2, est };
}
{
  const N = 120;
  let withPartner = 0, alone = 0, estPartner = 0, estAlone = 0, oppBid = 0, oppPass = 0, calm = 0, threatened = 0, pushCalm = 0, pushThreat = 0;
  for (let k = 0; k < N; k++) {
    // Count on partner: partner (2) bid 7, opponent (3) bid 8, against partner passed and opponent bid 8.
    const p = decide(k, [[2, 7], [3, 8]], 1, [0, 0]), q = decide(k, [[2, 0], [3, 8]], 1, [0, 0]);
    if (p.bid) withPartner++;
    if (q.bid) alone++;
    estPartner += p.est; estAlone += q.est;
    // Read opponents: seat 0's best estimate after opponent 3 bid 9, against after it passed.
    oppBid += decide(k, [[3, 9]], 2, [0, 0]).est;
    oppPass += decide(k, [[3, 0]], 2, [0, 0]).est;
    // Play the score and push: opponent 3 bid 7 at 0 to 0, against with the opponents on 34 of 41.
    const a = decide(k, [[3, 7]], 2, [0, 0]), b = decide(k, [[3, 7]], 2, [0, 34]);
    if (a.bid) calm++;
    if (b.bid) threatened++;
    if (a.bid && a.bid > a.est) pushCalm++;
    if (b.bid && b.bid > b.est) pushThreat++;
  }
  console.log(`behaviour over ${N} deals: estimate with partner's bid ${(estPartner / N).toFixed(2)} vs passed ${(estAlone / N).toFixed(2)}, outbids ${withPartner} vs ${alone}; estimate after opponent bid ${(oppBid / N).toFixed(2)} vs passed ${(oppPass / N).toFixed(2)}; bids at 0-0 ${calm} vs opponents near target ${threatened}; bids above own estimate ${pushCalm} vs ${pushThreat}`);
  // Outbidding an 8 needs 9 tricks, which few hands reach, so the raise count only has to point the right way.
  assert.ok(estPartner / N >= estAlone / N + 0.3 && withPartner >= alone, 'counts on partner');
  assert.ok(oppBid / N <= oppPass / N - 0.3, 'reads opponents');
  assert.ok(threatened >= calm + 5, 'plays the score');
  assert.ok(pushThreat > pushCalm && pushThreat >= 3, 'pushes when the opponents are close');
  W.set_bidding(0, 0); W.set_totals(0, 0);
}

// Hard bots bid quickly enough for a phone.
{
  W.init(9900); W.set_options(0, 1, 1); W.set_totals(0, 0); W.start_hand(3);
  W.set_persona(0, 300, 0); W.set_bidding(0, 3);
  const t0 = Date.now();
  for (let i = 0; i < 5; i++) W.ai_bid(0);
  const ms = (Date.now() - t0) / 5;
  console.log(`hard ai_bid: ${ms.toFixed(0)} ms`);
  assert.ok(ms < 250, 'hard bid under 250 ms');
  W.set_bidding(0, 0);
}

// A late position with many shown voids, where whole-hand draws keep failing (it crashed the match run):
// every imagined world must still be complete, so every bot move is legal.
{
  W.init(165007); W.set_options(0, 1, 1); W.set_target(41); W.set_totals(-1, 37);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 30, 0.1); W.set_bidding(s, s % 2 === 1 ? 3 : 0); }
  W.start_hand(0);
  while (W.get_phase() === 0) { const s = W.bid_turn(), x = W.ai_bid(s); W.make_bid(s, x >> 2, x & 3); }
  for (const c of [37, 26, 33, 31, 4, 5, 3, 6, 21, 19, 25, 18, 39, 42, 48, 44, 27, 28, 34, 38, 41, 12, 40, 49, 22, 2, 14, 32, 1, 11, 0, 13, 30, 29, 23, 36, 7, 15])
    assert.notStrictEqual(W.play(c), -2);
  assert.strictEqual(W.get_turn(), 3);
  W.save_state(9);
  for (let i = 0; i < 200; i++) {
    W.load_state(9);
    W.init(i + 1); // a fresh random stream each time
    W.set_persona(3, 30, 0); W.set_bidding(3, 3);
    const c = W.ai_move(3);
    assert.ok(out(W.legal_list(3)).includes(c));
  }
}

console.log('tarneeb bidding: ok');
