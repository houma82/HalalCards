// The Trex claim: whenever claim_seat() names a player, that player takes every remaining trick against
// every defence, and claim_move played to the end gives the same points.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'trex.wasm'))), {}).exports;
const outArr = () => new Int32Array(W.memory.buffer, W.out_ptr(), 256);
const out = n => Array.from(outArr().slice(0, n));
const list = (fn, ...a) => out(W[fn](...a));
let seed = 31;
const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const pts = () => [0, 1, 2, 3].map(s => W.get_pts(s));

// Depth-first over every defence: the claimer leads its highest card, the others try every legal card.
// Collects the point outcomes; false if the claimer ever loses a trick.
function allDefences(s, depth, outcomes) {
  if (W.get_phase() === 4) { outcomes.add(pts().join(',')); return true; }
  const t = W.get_turn();
  const L = list('legal_list', t);
  const tries = t === s ? [L.reduce((b, x) => (x % 13 > b % 13 ? x : b))] : L;
  W.save_state(depth);
  for (const c of tries) {
    const r = W.play(c);
    if (r >= 0 && r !== s) { W.load_state(depth); return false; }
    if (!allDefences(s, depth + 1, outcomes)) { W.load_state(depth); return false; }
    W.load_state(depth);
  }
  return true;
}

let claims = 0, checked = 0;
for (let k = 0; k < 400; k++) {
  const contract = [0, 1, 2, 3, 5][k % 5];
  W.init(600 + k); W.set_options(k & 1); W.start_deal(k % 4); W.choose_contract(contract);
  if (W.get_phase() === 1) {
    for (let s = 0; s < 4; s++) W.set_doubles(s, W.doublable(s) & rand(32));
    W.apply_doubles();
  }
  while (W.get_phase() === 2) {
    const s = W.claim_seat();
    if (s >= 0) {
      claims++;
      assert.strictEqual(W.get_trick_len(), 0, 'claims only at a trick boundary');
      assert(13 - W.get_tricks_done() >= 2, 'claims only with 2 or more tricks left');
      assert.strictEqual(s, W.get_leader());
      if (checked < 60 && 13 - W.get_tricks_done() <= 5) {
        W.save_state(0);
        const outcomes = new Set();
        assert(allDefences(s, 1, outcomes), `deal ${k}: the claimer can lose a trick`);
        W.load_state(0);
        let g = 0;
        while (W.get_phase() === 2) { assert(W.claim_move() !== -2); assert(++g < 60); }
        assert.strictEqual(outcomes.size, 1, 'one outcome whatever the defence');
        assert.strictEqual(pts().join(','), [...outcomes][0], 'claim_move gives the same points');
        checked++;
      } else {
        let g = 0;
        while (W.get_phase() === 2) {
          const before = W.get_tricks_done();
          const r = W.claim_move();
          assert(r !== -2); assert(++g < 60);
          if (r >= 0) assert.strictEqual(r, s, 'the claimer takes every trick');
          if (W.get_phase() === 2) assert(W.get_tricks_done() >= before);
        }
      }
      break;
    }
    const L = list('legal_list', W.get_turn());
    W.play(L[rand(L.length)]);
  }
}
assert(claims > 50, 'claims ' + claims);
assert(checked > 20, 'checked against every defence ' + checked);

// No claim in the layout, mid-trick, or with one trick left; claim_move refuses without a claim.
{
  W.init(1); W.set_options(0); W.start_deal(0); W.choose_contract(4);
  assert.strictEqual(W.claim_seat(), -1, 'no claim in the layout');
  assert.strictEqual(W.claim_move(), -2);
  W.init(2); W.start_deal(0); W.choose_contract(3);
  W.play(list('legal_list', W.get_turn())[0]);
  assert.strictEqual(W.claim_seat(), -1, 'no claim mid trick');
}
console.log(`trex_claim: all passed (${claims} claims, ${checked} checked against every defence)`);
