// Tarneeb computer players: always legal, stronger with search, and reproducible after a restore.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));

// Plays one hand with the bots; returns the cards played, or null if it was thrown in.
function playHand(check) {
  while (W.get_phase() === 0) {
    const s = W.bid_turn(), x = W.ai_bid(s);
    if (check && x) assert.ok(out(W.legal_bids(s)).includes(x), `bid ${x} is not legal`);
    assert.strictEqual(W.make_bid(s, x >> 2, x & 3), 1);
  }
  if (W.get_phase() === 4) return null;
  if (W.get_phase() === 1) { const info = out(W.contract_info()); assert.strictEqual(W.set_trump(W.ai_trump(info[0])), 1); }
  const cards = [];
  while (W.get_phase() === 2) {
    const s = W.get_turn(), c = W.ai_move(s);
    if (check) assert.ok(out(W.legal_list(s)).includes(c), `card ${c} is not legal`);
    assert.notStrictEqual(W.play(c), -2);
    cards.push(c);
  }
  return cards;
}

// Every bidding mode (0 today's, 3 reading bids and expected value) bids and plays legally.
for (const mode of [0, 3]) {
  for (const opts of [[0, 1, 1], [1, 0, 0]]) {
    for (let k = 0; k < 40; k++) {
      W.init(300 + k); W.set_options(...opts); W.set_totals(0, 0);
      for (let s = 0; s < 4; s++) { W.set_persona(s, 20, 0.05); W.set_bidding(s, mode); }
      W.start_hand(k % 4);
      playHand(true);
    }
  }
}
for (let s = 0; s < 4; s++) W.set_bidding(s, 0);

// Search beats random play: team 0 searches, team 1 plays random cards and bids like Easy.
let diff = 0, played = 0;
for (let k = 0; k < 80; k++) {
  W.init(900 + k); W.set_options(0, 1, 1);
  W.set_persona(0, 100, 0); W.set_persona(2, 100, 0); W.set_persona(1, 100, 1); W.set_persona(3, 100, 1);
  W.start_hand(k % 4);
  if (!playHand(false)) continue;
  const r = out(W.hand_result());
  diff += r[0] - r[1];
  played++;
}
assert.ok(diff / played > 1, `searching team gained only ${(diff / played).toFixed(2)} points per hand over random play`);

// A restored deal replays the same bot bids and cards.
W.init(55); W.set_options(0, 1, 1);
for (let s = 0; s < 4; s++) W.set_persona(s, 30, 0.05);
W.start_hand(2);
W.save_state(3);
const a = playHand(false);
W.load_state(3);
const b = playHand(false);
assert.deepStrictEqual(a, b);
// Bots at Normal settings should not throw in too many deals: four passes mean a redeal.
let thrown = 0;
for (let k = 0; k < 300; k++) {
  W.init(2000 + k); W.set_options(0, 1, 1);
  for (let s = 0; s < 4; s++) W.set_persona(s, 30, 0.1);
  W.start_hand(k % 4);
  while (W.get_phase() === 0) { const s = W.bid_turn(), x = W.ai_bid(s); W.make_bid(s, x >> 2, x & 3); }
  if (W.get_phase() === 4) thrown++;
}
assert.ok(thrown < 45, `${thrown} of 300 deals were thrown in`);
let thrownNew = 0;
for (let k = 0; k < 300; k++) {
  W.init(2000 + k); W.set_options(0, 1, 1); W.set_totals(0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 30, 0.1); W.set_bidding(s, 3); }
  W.start_hand(k % 4);
  while (W.get_phase() === 0) { const s = W.bid_turn(), x = W.ai_bid(s); W.make_bid(s, x >> 2, x & 3); }
  if (W.get_phase() === 4) thrownNew++;
}
for (let s = 0; s < 4; s++) W.set_bidding(s, 0);
assert.ok(thrownNew < 45, `${thrownNew} of 300 deals were thrown in with the new bidding`);
console.log(`tarneeb ai: all checks passed (search gains ${(diff / played).toFixed(2)} points per hand over random play; thrown in ${thrown} and ${thrownNew} of 300 deals)`);
