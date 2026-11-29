// 400 coach: the card and bid evaluations match the bots' choices and leave the bots' play unchanged.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', '400.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const triples = n => { const o = out(3 * n), r = []; for (let i = 0; i < n; i++) r.push(o.slice(3 * i, 3 * i + 3)); return r; };

let cardChecks = 0, bidChecks = 0;
for (let k = 0; k < 30; k++) {
  const tot = [[0, 0, 0, 0], [32, 8, -4, 41], [12, 30, 20, 3]][k % 3];
  W.init(4000 + k); W.set_options(k % 2); W.set_totals(...tot); W.set_target(41);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 40, 0); W.set_bidding(s, 3); }
  W.start_hand(k % 4);
  while (W.get_phase() === 0) {
    const s = W.bid_turn();
    W.save_state(3);
    const alts = triples(W.bid_analyze(s));
    assert.deepStrictEqual(alts.map(a => a[0]), out(W.legal_bids(s)), 'each legal bid once');
    for (const [, v, m] of alts) { assert.ok(v >= 0 && v <= 1000); assert.ok(m >= 0 && m <= 100); }
    const x = W.ai_bid(s);
    const best = Math.max(...alts.map(a => a[1]));
    assert.ok(alts.find(a => a[0] === x)[1] >= best - 1, 'the bot bids the best-valued bid');
    W.load_state(3);
    assert.strictEqual(W.ai_bid(s), x, 'the coach did not change the bid');
    W.make_bid(s, x);
    bidChecks++;
  }
  if (W.get_phase() === 4) continue;
  while (W.get_phase() === 2) {
    const s = W.get_turn(), legal = out(W.legal_list(s));
    if (legal.length > 1) {
      W.save_state(4);
      const alts = triples(W.analyze(s, 40));
      assert.deepStrictEqual(alts.map(a => a[0]).sort((a, b) => a - b), legal.slice().sort((a, b) => a - b));
      for (const [, , t] of alts) assert.ok(t >= 0 && t <= 1300);
      const c = W.ai_move(s);
      W.load_state(4);
      W.analyze(s, 40);
      assert.strictEqual(W.ai_move(s), c, 'the coach did not change the card');
      W.load_state(4);
      const again = triples(W.analyze(s, 40));
      const top = Math.max(...again.map(a => a[1]));
      assert.ok(again.find(a => a[0] === c)[1] >= top - 1, 'the bot plays the best-valued card');
      cardChecks++;
    }
    W.play(W.ai_move(s));
  }
}
assert.ok(cardChecks > 100 && bidChecks > 60, `${cardChecks} cards, ${bidChecks} bids`);
console.log(`400 coach: ok (${bidChecks} bids, ${cardChecks} cards)`);
