// Checks that load_state restores a hand exactly: replaying from a saved slot with the same
// choices must give the same bot plays, history and points as the first time.
const fs = require('fs');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(require('path').join(__dirname, '..', 'web', 'leekha.wasm'))), {}).exports;
const OUT = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 128).slice(0, n));

function playOut(firstSeatCard) {
  const plays = [];
  while (W.get_tricks_done() < 13) {
    const t = W.get_turn();
    const c = t === 0 && firstSeatCard ? firstSeatCard(OUT(W.legal_list(0))) : W.ai_move(t);
    if (W.play(c) === -2) throw new Error('illegal play');
    plays.push(c);
  }
  return { plays, pts: [0, 1, 2, 3].map(W.get_hand_pts), hist: [...Array(W.history_len())].map((_, i) => W.history_card(i)) };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

W.init(4242); W.set_solver(0, 200);
let fails = 0, checks = 0;
for (let g = 0; g < 30; g++) {
  W.set_options(g % 2, 1, 1, 1);
  for (let s = 0; s < 4; s++) W.set_persona(s, 40, 0.1, 1, 1, 0.5, 0);
  W.set_totals(g, 0, 0, 0);
  W.start_hand(g % 4);
  W.save_state(0); // before passing
  const passes = [0, 1, 2, 3].map(s => W.ai_pass(s));
  W.apply_passes(...passes);
  // play a few cards, save at an arbitrary point mid-hand
  const cut = 5 + (g % 30);
  for (let i = 0; i < cut; i++) W.play(W.ai_move(W.get_turn()));
  W.save_state(1);
  const a = playOut();
  W.load_state(1);
  const b = playOut();
  checks++; if (!same(a, b)) { fails++; console.log('mid-hand mismatch', g); }
  // replay the whole hand from before passing
  W.load_state(0);
  const passes2 = [0, 1, 2, 3].map(s => W.ai_pass(s));
  checks++; if (!same(passes, passes2)) { fails++; console.log('pass mismatch', g); }
  W.apply_passes(...passes2);
  for (let i = 0; i < cut; i++) W.play(W.ai_move(W.get_turn()));
  const c = playOut();
  checks++; if (!same(a, c)) { fails++; console.log('replay mismatch', g); }
}
checks++; if (W.load_state(31) !== 0 || W.load_state(99) !== 0) { fails++; console.log('unused or bad slot accepted'); }
console.log({ checks, fails });
process.exitCode = fails ? 1 : 0;
