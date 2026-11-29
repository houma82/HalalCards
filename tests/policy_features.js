// The learned policy's features must depend only on the playing seat's hand and public
// information: computed with every other hand hidden, they must not change.
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'leekha.wasm'))), {}).exports;
const OUT = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 128).slice(0, n));
const NF = W.feat_count();
const feats = () => Array.from(new Float32Array(W.memory.buffer, W.feat_ptr(), NF));
let checks = 0, fails = 0;
const seen = new Set();
W.init(321); W.set_solver(0, 200);
for (let g = 0; g < 40; g++) {
  W.set_options(g % 2 ? 0 : 1, 1, 1, 1); W.set_totals(0, 0, 0, 0); W.start_hand(g % 4);
  for (let s = 0; s < 4; s++) W.set_persona(s, 40, 0.1, 1, 1, 0.5, 0);
  W.apply_passes(...[0, 1, 2, 3].map(s => W.ai_pass(s)));
  while (W.get_tricks_done() < 13) {
    const p = W.get_turn();
    for (const c of OUT(W.legal_list(p))) {
      const sit = W.card_features(p, c); const a = feats();
      const sitB = W.card_features_blind(p, c); const b = feats();
      checks++;
      seen.add(`${sit}:${W.get_trick_len()}`);
      if (sit !== sitB || a.some((x, i) => x !== b[i]) || a.some(x => !Number.isFinite(x))) { fails++; if (fails < 4) console.log('differs', g, p, c, a, b); }
    }
    W.play(W.ai_move(p));
  }
}
// Every situation and trick position was covered: leads (0:0), follows and discards at seats 2 to 4.
for (const k of ['0:0', '1:1', '1:2', '1:3', '2:1', '2:2', '2:3']) if (!seen.has(k)) { fails++; console.log('situation not covered', k); }
if (NF !== 32) { fails++; console.log('feature count', NF); }
// The learned policy must not be a pure argmax: imagined hands need some variety (the spec's jitter).
{
  W.init(77); W.set_options(1, 1, 1, 1); W.set_totals(0, 0, 0, 0); W.start_hand(1);
  for (let s = 0; s < 4; s++) W.set_persona(s, 40, 0, 1, 1, 0.5, 0);
  W.apply_passes(...[0, 1, 2, 3].map(s => W.ai_pass(s)));
  W.set_policy(1);
  let varied = 0, positions = 0;
  while (W.get_tricks_done() < 6) {
    const p = W.get_turn();
    if (OUT(W.legal_list(p)).length > 2) {
      positions++;
      const n = {}; for (let i = 0; i < 64; i++) { const c = W.policy_pick(p); n[c] = (n[c] || 0) + 1; }
      // A 1-in-16 random move alone leaves about 4 of 64 off the favorite; jitter between close cards gives far more.
      if (64 - Math.max(...Object.values(n)) >= 16) varied++;
    }
    W.play(W.ai_move(p));
  }
  W.set_policy(0);
  if (varied < 1) { fails++; console.log('learned policy too deterministic', { varied, positions }); }
}
const pick = W.policy_pick(W.get_turn());
console.log({ checks, fails, NF, pickIsNumber: Number.isInteger(pick) });
process.exitCode = fails ? 1 : 0;
