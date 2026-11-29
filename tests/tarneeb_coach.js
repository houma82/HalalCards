// Tarneeb coach: the card and bid evaluations match the bots' choices and leave the bots' play unchanged.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const triples = n => { const o = out(3 * n), r = []; for (let i = 0; i < n; i++) r.push(o.slice(3 * i, 3 * i + 3)); return r; };

let cardChecks = 0, bidChecks = 0;
for (let k = 0; k < 30; k++) {
  const limit = k % 2;
  W.init(4000 + k); W.set_options(0, 1, limit); W.set_totals(0, 0); W.set_target(41);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 40, 0); W.set_bidding(s, 7); }
  W.start_hand(k % 4);
  while (W.get_phase() === 0) {
    const s = W.bid_turn();
    W.save_state(3);
    const alts = triples(W.bid_analyze(s));
    const legal = out(W.legal_bids(s));
    const packs = alts.map(a => a[0]);
    assert.strictEqual(packs[0], 0, 'pass first');
    assert.strictEqual(new Set(packs).size, packs.length, 'each bid once');
    for (const p of legal) assert.ok(packs.includes(p), `legal bid ${p} listed`);
    assert.strictEqual(packs.length, legal.length + 1);
    for (const [p, v, m] of alts) { assert.ok(v >= 0 && v <= 1000); assert.ok(p === 0 ? m === -1 : m >= 0 && m <= 100); }
    const x = W.ai_bid(s);
    const best = Math.max(...alts.map(a => a[1]));
    assert.strictEqual(alts.find(a => a[0] === x)[1], best, 'the bot bids the best-valued action');
    W.load_state(3);
    assert.strictEqual(W.ai_bid(s), x, 'the coach did not change the bid');
    W.make_bid(s, x >> 2, x & 3);
    bidChecks++;
  }
  if (W.get_phase() === 4) continue;
  if (W.get_phase() === 1) W.set_trump(W.ai_trump(out(W.contract_info())[0]));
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
assert.ok(cardChecks > 100 && bidChecks > 60);
console.log(`tarneeb coach: ok (${bidChecks} bids, ${cardChecks} cards)`);
