// Plays two 400 bot levels against each other over whole games, each game twice with the teams swapped
// and the same cards, and reports the first level's win rate.
// Usage: node scripts/400_levels.js <levelA> <levelB> [games] [target]
// Environment variables SIMS, NOISE and BID override the first level's samples, random moves and bidding mode.
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', '400.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const LEVELS = { easy: { sims: 10, noise: 0.35, bid: 0 }, normal: { sims: 30, noise: 0.1, bid: 3 }, hard: { sims: 300, noise: 0, bid: 3 } };
const [a, b] = [process.argv[2] || 'normal', process.argv[3] || 'easy'];
const games = Number(process.argv[4] || 200), target = Number(process.argv[5] || 41);
const A = { ...LEVELS[a] };
if (process.env.SIMS) A.sims = Number(process.env.SIMS);
if (process.env.NOISE) A.noise = Number(process.env.NOISE);
if (process.env.BID) A.bid = Number(process.env.BID);

function playGame(g, aTeam) {
  const totals = [0, 0, 0, 0];
  let dealer = g % 4;
  for (let h = 0; h < 300; h++) {
    W.init(g * 1000 + h);
    W.set_options(0); W.set_target(target); W.set_totals(...totals);
    for (let s = 0; s < 4; s++) { const L = s % 2 === aTeam ? A : LEVELS[b]; W.set_persona(s, L.sims, L.noise); W.set_bidding(s, L.bid); }
    W.start_hand(dealer);
    dealer = (dealer + 1) % 4;
    while (W.get_phase() === 0) { const s = W.bid_turn(); W.make_bid(s, W.ai_bid(s)); }
    if (W.get_phase() === 4) continue;
    while (W.get_phase() === 2) W.play(W.ai_move(W.get_turn()));
    const r = out(W.hand_result());
    for (let p = 0; p < 4; p++) totals[p] += r[4 + p];
    const o = W.game_outcome(...totals);
    if (o >= 0) return o === aTeam ? 1 : 0;
  }
  return 0.5;
}

const pairs = [];
for (let g = 0; g < games; g++) pairs.push((playGame(g, 0) + playGame(g, 1)) / 2);
const mean = pairs.reduce((x, y) => x + y, 0) / games;
const sd = Math.sqrt(pairs.reduce((t, x) => t + (x - mean) ** 2, 0) / (games - 1));
const half = 1.96 * sd / Math.sqrt(games);
console.log(`${a}${process.env.SIMS || process.env.NOISE || process.env.BID ? ` (${A.sims}, ${A.noise}, mode ${A.bid})` : ''} against ${b}: wins ${(100 * mean).toFixed(1)}% of games (95% interval ${(100 * (mean - half)).toFixed(1)}% to ${(100 * (mean + half)).toFixed(1)}%), ${games} game pairs`);
