// Where Trex bots lose points against perfect play. Plays bot deals (each contract in turn, both modes),
// and at every bot decision with a choice and at most `cards` cards left in the hands, solves the position
// exactly and records how much the bot's card cost its side, by contract and situation.
// Usage: node scripts/trex_mine.js [deals] [level] [cards]
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'trex.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const LEVELS = { easy: { sims: 40, noise: 0.22 }, normal: { sims: 60, noise: 0.1 }, hard: { sims: 300, noise: 0 } };
const deals = Number(process.argv[2] || 1500), level = process.argv[3] || 'normal', maxCards = Number(process.argv[4] || 24);
const L = LEVELS[level];
const NAMES = ['King', 'Queens', 'Diamonds', 'Tricks', 'Trex', 'Complex'];
const SITS = ['lead', 'follow', 'discard', 'layout'];
const cardsLeft = () => [0, 1, 2, 3].reduce((a, s) => a + W.hand_list(s), 0);
const name = c => 'gybr'[Math.floor(c / 13)] + ['2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '1'][c % 13];

const loss = {}, count = {}, dealsOf = {}, worst = [];
let solved = 0, skipped = 0;
const t0 = Date.now();
for (let d = 0; d < deals; d++) {
  const k = d % 6, part = (d >> 1) & 1 ? 1 : 0;
  W.init(777000 + d); W.set_options(part);
  for (let s = 0; s < 4; s++) W.set_persona(s, L.sims, L.noise);
  W.start_deal(d % 4);
  W.choose_contract(k);
  if (W.get_phase() === 1) { for (let s = 0; s < 4; s++) W.set_doubles(s, W.ai_double(s)); W.apply_doubles(); }
  dealsOf[k] = (dealsOf[k] || 0) + 1;
  while (W.get_phase() === 2 || W.get_phase() === 3) {
    const t = W.get_turn(), legal = out(W.legal_list(t));
    if (!legal.length) { W.pass_turn(); continue; }
    let rec = null;
    if (legal.length > 1 && cardsLeft() <= maxCards) {
      const sit = W.get_phase() === 3 ? 3 : W.get_trick_len() === 0 ? 0 : legal.every(c => Math.floor(c / 13) === Math.floor(W.get_trick_card(0) / 13)) ? 1 : 2;
      W.save_state(31);
      const n = W.dd_analyze(W.history_len(), 50000, 0);
      const tri = out(3 * n);
      W.dd_done();
      W.load_state(31);
      if (n && tri.every((_, i) => i % 3 !== 2 || tri[i] === 0)) rec = { sit, tri };
      else skipped++;
    }
    const c = W.ai_move(t);
    if (rec) {
      let best = -1e9, mine = null;
      for (let i = 0; i < rec.tri.length; i += 3) { best = Math.max(best, rec.tri[i + 1]); if (rec.tri[i] === c) mine = rec.tri[i + 1]; }
      const l = (best - mine) / 10, key = `${k}:${rec.sit}`;
      loss[key] = (loss[key] || 0) + l; count[key] = (count[key] || 0) + 1; solved++;
      if (l > 0) worst.push({ l, k, sit: rec.sit, card: name(c), part, at: 52 - cardsLeft() });
    }
    W.play(c);
  }
}
const secs = (Date.now() - t0) / 1000;
console.log(`${deals} deals at ${level}, positions with at most ${maxCards} cards left: ${solved} solved exactly, ${skipped} not exact (skipped), ${secs.toFixed(0)} s`);
console.log('points lost per deal against perfect play, all four bots together (positions)');
console.log('contract   ' + SITS.map(s => s.padStart(14)).join('') + '         total');
for (let k = 0; k < 6; k++) {
  let tot = 0;
  const cells = SITS.map((_, s) => { const key = `${k}:${s}`, v = (loss[key] || 0) / dealsOf[k]; tot += v; return count[key] ? `${v.toFixed(2)} (${count[key]})`.padStart(14) : '-'.padStart(14); });
  console.log(NAMES[k].padEnd(11) + cells.join('') + tot.toFixed(2).padStart(14));
}
worst.sort((a, b) => b.l - a.l);
const avg = {};
for (const w of worst) { const key = `${NAMES[w.k]} ${SITS[w.sit]}`; avg[key] = (avg[key] || []).concat(w.l); }
console.log('costly choices by contract and situation: count, average cost');
for (const [key, ls] of Object.entries(avg).sort((a, b) => b[1].reduce((x, y) => x + y, 0) - a[1].reduce((x, y) => x + y, 0)).slice(0, 10))
  console.log(`  ${key.padEnd(18)} ${String(ls.length).padStart(5)}  ${(ls.reduce((x, y) => x + y, 0) / ls.length).toFixed(1)}`);
