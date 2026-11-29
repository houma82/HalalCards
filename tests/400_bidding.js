// 400 bidding: the strength proxy, reading bids, the score value and expected value bidding.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', '400.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const triples = n => { const o = out(3 * n), r = []; for (let i = 0; i < n; i++) r.push(o.slice(3 * i, 3 * i + 3)); return r; };

// The strength proxy tracks the playout estimate it was fitted to (fresh deals, not the fitting ones).
{
  let err = 0, n = 0;
  for (let k = 0; k < 150; k++) {
    W.init(70000 + k); W.set_options(0); W.set_totals(0, 0, 0, 0); W.start_hand(k % 4);
    for (let seat = 0; seat < 4; seat++) { err += Math.abs(W.bid_strength(seat) - W.est_tricks(seat, 200)); n++; }
  }
  console.log(`strength proxy: mean error ${(err / n).toFixed(2)} tricks`);
  assert.ok(err / n < 0.6, 'proxy error');
}

// Reading bids: a player who bid 7 is imagined stronger than one who bid the minimum; mode 0 reads nothing.
{
  let readGap = 0, blindGap = 0;
  const N = 60;
  for (let k = 0; k < N; k++) {
    for (const mode of [1, 0]) {
      W.init(8000 + k); W.set_options(0); W.set_totals(0, 0, 0, 0); W.start_hand(3); // bidding order 0, 1, 2, 3
      W.make_bid(0, 7); W.make_bid(1, 2);
      W.set_bidding(2, mode);
      const gap = W.sample_strength(2, 0, 200) - W.sample_strength(2, 1, 200);
      if (mode) readGap += gap; else blindGap += gap;
    }
  }
  console.log(`reading bids: strength gap ${(readGap / N).toFixed(2)} with reading, ${(blindGap / N).toFixed(2)} without`);
  assert.ok(readGap / N > 1.5, 'a high bidder is imagined clearly stronger than a minimum bidder');
  assert.ok(Math.abs(blindGap / N) < 0.3, 'mode 0 reads nothing');
}

// Imagined hands keep the known facts (no played cards, none of mine, shown voids), and a wild bid
// (13 on any hand) does not break sampling or play.
{
  for (let k = 0; k < 20; k++) {
    W.init(8500 + k); W.set_options(k & 1); W.set_totals(0, 0, 0, 0); W.start_hand(3);
    for (let s = 0; s < 4; s++) { W.set_persona(s, 20, 0); W.set_bidding(s, 3); }
    W.make_bid(0, 13);
    for (const s of [1, 2, 3]) W.make_bid(s, W.ai_bid(s));
    if (W.get_phase() !== 2) continue;
    const voids = [0, 0, 0, 0].map(() => new Set()), played = new Set();
    let lead = -1;
    while (W.get_phase() === 2) {
      const s = W.get_turn();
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
}

// Score value: settled once the game is decided, otherwise between 0 and 1 and following the scores.
{
  W.set_target(41);
  const sv = (t, s) => W.score_value(t, ...s);
  assert.strictEqual(sv(0, [41, 0, 0, 0]), 1);
  assert.strictEqual(sv(1, [41, 0, 0, 0]), 0);
  const blocked = sv(0, [41, 0, -3, 0]);
  assert.ok(blocked > 0 && blocked < 1, 'at the target with a partner below 0 is not a win yet');
  assert.ok(Math.abs(sv(0, [0, 0, 0, 0]) - 0.5) < 1e-6);
  assert.ok(sv(0, [20, 10, 20, 10]) > 0.5);
  assert.ok(sv(0, [30, 10, 0, 10]) > sv(0, [20, 10, 0, 10]), 'more points is better');
  assert.ok(sv(0, [20, 10, -10, 10]) < sv(0, [20, 10, 0, 10]), 'a partner below 0 is worse');
  assert.ok(Math.abs(sv(0, [12, 30, -4, 3]) + sv(1, [12, 30, -4, 3]) - 1) < 1e-6, 'the two teams sum to 1');
}

// Expected value bidding: each legal bid once with sensible figures, and the bot bids the best one.
{
  let checks = 0;
  for (let k = 0; k < 30; k++) {
    const tot = [[0, 0, 0, 0], [31, 5, 12, 40], [-6, 20, 35, 2]][k % 3];
    W.init(9000 + k); W.set_options(k % 2); W.set_target(41); W.set_totals(...tot); W.start_hand(k % 4);
    for (let s = 0; s < 4; s++) { W.set_persona(s, 40, 0); W.set_bidding(s, 3); }
    while (W.get_phase() === 0) {
      const s = W.bid_turn();
      const legal = out(W.legal_bids(s));
      const n = W.bid_analyze(s), list = triples(n);
      assert.deepStrictEqual(list.map(x => x[0]), legal, 'each legal bid once');
      for (const [, v, m] of list) assert.ok(v >= 0 && v <= 1000 && m >= 0 && m <= 100);
      const b = W.ai_bid(s);
      const best = Math.max(...list.map(x => x[1]));
      assert.ok(list.find(x => x[0] === b)[1] >= best - 1, `bid ${b} is the best valued`);
      assert.strictEqual(W.make_bid(s, b), 1);
      checks++;
    }
  }
  assert.ok(checks >= 100);
}

// Behaviour: reading a partner's high bid lowers a bot's estimate of its own tricks (the partner holds
// the winners), and bots bid higher when the opponents are close to winning.
{
  const N = 60;
  let estHigh = 0, estLow = 0, calm = 0, pressed = 0;
  for (let k = 0; k < N; k++) {
    const setup = (bids, tot) => {
      W.init(9500 + k); W.set_options(0); W.set_target(41); W.set_totals(...tot); W.start_hand(3);
      for (const [s, b] of bids) W.make_bid(s, b);
      W.set_persona(2, 200, 0); W.set_bidding(2, 3);
    };
    setup([[0, 8], [1, 2]], [0, 0, 0, 0]); estHigh += W.est_tricks(2, 200);
    setup([[0, 2], [1, 2]], [0, 0, 0, 0]); estLow += W.est_tricks(2, 200);
    setup([[0, 3], [1, 3]], [0, 0, 0, 0]); calm += W.ai_bid(2);
    setup([[0, 3], [1, 3]], [0, 36, 0, 36]); pressed += W.ai_bid(2);
  }
  console.log(`behaviour over ${N} deals: own estimate after partner's 8 ${(estHigh / N).toFixed(2)} vs after 2 ${(estLow / N).toFixed(2)}; bid at 0-0 ${(calm / N).toFixed(2)} vs opponents on 36 ${(pressed / N).toFixed(2)}`);
  assert.ok(estHigh < estLow - 0.08, 'reads the partner');
  assert.ok(pressed > calm, 'plays the score');
}

// Hard bots bid quickly enough for a phone.
{
  W.init(9900); W.set_options(0); W.set_totals(0, 0, 0, 0); W.start_hand(3);
  W.set_persona(0, 300, 0); W.set_bidding(0, 3);
  const t0 = Date.now();
  for (let i = 0; i < 5; i++) W.ai_bid(0);
  const ms = (Date.now() - t0) / 5;
  console.log(`hard ai_bid: ${ms.toFixed(0)} ms`);
  assert.ok(ms < 400, 'hard bid under 400 ms');
}
console.log('400 bidding: ok');
