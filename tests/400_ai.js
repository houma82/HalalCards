// 400 bots: legal bids and cards, replayable play, search against random play, throw-in rates.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', '400.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
function playHand(check) {
  const seq = [];
  while (W.get_phase() === 0) {
    const s = W.bid_turn(), b = W.ai_bid(s);
    if (check) assert.ok(out(W.legal_bids(s)).includes(b), `bid ${b} is not legal`);
    assert.strictEqual(W.make_bid(s, b), 1);
    seq.push(b);
  }
  if (W.get_phase() === 4) return null;
  while (W.get_phase() === 2) {
    const s = W.get_turn(), c = W.ai_move(s);
    if (check) assert.ok(out(W.legal_list(s)).includes(c), `card ${c} is not legal`);
    assert.notStrictEqual(W.play(c), -2);
    seq.push(c);
  }
  return seq;
}
for (const mode of [0, 3]) for (const win13 of [0, 1]) for (let k = 0; k < 40; k++) {
  W.init(300 + k); W.set_options(win13); W.set_target(41); W.set_totals(k % 45, 0, 31, -5);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 20, 0.05); W.set_bidding(s, mode); }
  W.start_hand(k % 4);
  playHand(true);
}
for (const mode of [0, 3]) {
  W.init(55); W.set_options(0); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 30, 0.05); W.set_bidding(s, mode); }
  W.start_hand(2);
  W.save_state(3);
  const a = playHand(false);
  W.load_state(3);
  assert.deepStrictEqual(playHand(false), a);
}
let diff = 0, played = 0;
for (let k = 0; k < 80; k++) {
  W.init(900 + k); W.set_options(0); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 100, s % 2 ? 1 : 0); W.set_bidding(s, 0); }
  W.start_hand(k % 4);
  if (!playHand(false)) continue;
  const r = out(W.hand_result());
  diff += r[4] + r[6] - r[5] - r[7]; played++;
}
assert.ok(diff / played > 2, `searching team gained only ${(diff / played).toFixed(2)} points per hand`);
const thrownAt = mode => {
  let n = 0;
  for (let k = 0; k < 300; k++) {
    W.init(2000 + k); W.set_options(0); W.set_totals(0, 0, 0, 0);
    for (let s = 0; s < 4; s++) { W.set_persona(s, 30, 0.1); W.set_bidding(s, mode); }
    W.start_hand(k % 4);
    while (W.get_phase() === 0) { const s = W.bid_turn(); W.make_bid(s, W.ai_bid(s)); }
    if (W.get_phase() === 4) n++;
  }
  return n;
};
const t0 = thrownAt(0), t3 = thrownAt(3);
assert.ok(t0 < 50, `thrown in with mode 0: ${t0} of 300`); // measured 33
assert.ok(t3 < 80, `thrown in with mode 3: ${t3} of 300`); // measured 51
console.log(`400 ai: ok (search gains ${(diff / played).toFixed(2)} points per hand; thrown in ${t0} (mode 0) and ${t3} (mode 3) of 300)`);
