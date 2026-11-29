// Plays two Tarneeb bot levels against each other over whole games, each game twice with the
// teams swapped and the same cards, and reports the first level's win rate.
// Usage: node scripts/tarneeb_levels.js <levelA> <levelB> [games] [target]
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const LEVELS = { easy: { sims: 10, noise: 0.35, bid: 0 }, normal: { sims: 30, noise: 0.1, bid: 7 }, hard: { sims: 300, noise: 0, bid: 7 } };
const [a, b] = [process.argv[2] || 'normal', process.argv[3] || 'easy'];
const games = Number(process.argv[4] || 200), target = Number(process.argv[5] || 41);

function playGame(g, aTeam) {
  const totals = [0, 0];
  let dealer = g % 4;
  for (let h = 0; h < 200; h++) {
    W.init(g * 1000 + h);
    W.set_options(0, 1, 1); W.set_target(target); W.set_totals(totals[0], totals[1]);
    for (let s = 0; s < 4; s++) { const L = LEVELS[s % 2 === aTeam ? a : b]; W.set_persona(s, L.sims, L.noise); W.set_bidding(s, L.bid); }
    W.start_hand(dealer);
    dealer = (dealer + 1) % 4;
    while (W.get_phase() === 0) { const s = W.bid_turn(), x = W.ai_bid(s); W.make_bid(s, x >> 2, x & 3); }
    if (W.get_phase() === 4) continue;
    if (W.get_phase() === 1) W.set_trump(W.ai_trump(out(W.contract_info())[0]));
    while (W.get_phase() === 2) W.play(W.ai_move(W.get_turn()));
    const r = out(W.hand_result());
    if (r[2] >= 0) return r[2] === aTeam ? 1 : 0;
    totals[0] += r[0]; totals[1] += r[1];
    if (totals[0] >= target || totals[1] >= target) return totals[aTeam] >= target ? 1 : 0;
  }
  return 0.5;
}

let score = 0;
const pairs = [];
for (let g = 0; g < games; g++) { const p = (playGame(g, 0) + playGame(g, 1)) / 2; pairs.push(p); score += p; }
const mean = score / games;
const sd = Math.sqrt(pairs.reduce((t, x) => t + (x - mean) ** 2, 0) / (games - 1));
const half = 1.96 * sd / Math.sqrt(games);
console.log(`${a} against ${b}: wins ${(100 * mean).toFixed(1)}% of games (95% interval ${(100 * (mean - half)).toFixed(1)}% to ${(100 * (mean + half)).toFixed(1)}%), ${games} game pairs`);
