// Leekha's early end when one player holds all winners (claim_seat, claim_move): every claim must hold
// against any defence, and the plain play-out must give the claimer every remaining trick.
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'leekha.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), n));
let rng = 12345;
const rand = n => { rng = (rng * 1103515245 + 12345) >>> 0; return (rng >>> 16) % n; };

// Plays the rest of the hand with random legal cards; true when seat p wins every trick.
function randomDefenceHolds(p) {
  while (W.get_tricks_done() < 13) {
    const legal = out(W.legal_list(W.get_turn()));
    const r = W.play(legal[rand(legal.length)]);
    if (r >= 0 && r !== p) return false;
  }
  return true;
}

let claims = 0, checked = 0;
for (let h = 0; h < 300; h++) {
  W.init(500 + h); W.set_options(h % 2, 1, 1, 1); W.set_solver(0, 200); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) W.set_persona(s, 8, 0.3, 1, 1, 0.5, 0);
  W.start_hand(h % 4);
  W.apply_passes(W.ai_pass(0), W.ai_pass(1), W.ai_pass(2), W.ai_pass(3));
  while (W.get_tricks_done() < 13) {
    const p = W.claim_seat();
    if (W.get_trick_len() !== 0 || W.get_tricks_done() > 11) assert.strictEqual(p, -1, 'no claim mid-trick or on the last trick');
    if (p >= 0) {
      assert.strictEqual(p, W.get_leader());
      claims++;
      W.save_state(3);
      for (let k = 0; k < 20; k++) { W.load_state(3); assert.ok(randomDefenceHolds(p), `hand ${h}: claim by ${p} lost a trick`); checked++; }
      W.load_state(3);
      const before = [0, 1, 2, 3].map(s => W.get_hand_pts(s));
      while (W.get_tricks_done() < 13) {
        const c = W.claim_move();
        assert.ok(out(W.legal_list(W.get_turn())).includes(c), 'claim_move plays a legal card');
        const r = W.play(c);
        if (r >= 0) assert.strictEqual(r, p, 'the play-out gives the claimer every trick');
      }
      const gained = [0, 1, 2, 3].map(s => W.get_hand_pts(s) - before[s]);
      assert.ok(gained.every((g, s) => s === p || g === 0));
      break;
    }
    W.play(W.ai_move(W.get_turn()));
  }
  assert.strictEqual(W.claim_seat(), -1, 'no claim once the hand is over');
  assert.strictEqual(W.claim_move(), -1);
}
assert.ok(claims > 20, `only ${claims} claims`);
console.log(`leekha claim: ${claims} claims in 300 hands, ${checked} random defences, all held`);
