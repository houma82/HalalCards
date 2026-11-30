// Plays one 400 bidding mode against another at the same level over whole games, each game twice with
// the teams swapped and the same cards, and reports the candidate's win rate.
// Usage: node scripts/400_match.js <level> [games] [candMode] [baseMode] [target] [firstGame] [style]
// style: the candidate team's bot style (0 Steady, 1 Bold bidder, 2 Cautious, 3 Partner's backer, 4 Spoiler);
// environment variables TOL, BTOL and RATE override its dials (card tolerance, bid tolerance, habit rate).
// PAIRS=<file> also writes each game pair's result there, for pooling runs split across processes.
// Modes (bits): 1 reads bids, 2 bids by expected game value.
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', '400.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const LEVELS = { easy: { sims: 10, noise: 0.35 }, normal: { sims: 30, noise: 0.1 }, hard: { sims: 300, noise: 0 } };
const level = process.argv[2] || 'normal', games = Number(process.argv[3] || 300);
const cand = Number(process.argv[4] ?? 3), base = Number(process.argv[5] ?? 0), target = Number(process.argv[6] || 41);
const first = Number(process.argv[7] || 0), style = Number(process.argv[8] || 0);
const L = LEVELS[level];
const dials = process.env.TOL ? [Number(process.env.TOL), Number(process.env.BTOL), Number(process.env.RATE)] : null;
let habits = 0, botHands = 0, hands = 0, thrown = 0, played = 0;

function playGame(g, cTeam) {
  const totals = [0, 0, 0, 0];
  let dealer = g % 4;
  for (let h = 0; h < 300; h++) {
    W.init(100000 + g * 1000 + h);
    W.set_options(0); W.set_target(target); W.set_totals(...totals);
    for (let s = 0; s < 4; s++) { W.set_persona(s, L.sims, L.noise); W.set_bidding(s, s % 2 === cTeam ? cand : base); }
    for (let s = 0; s < 4; s++) if (s % 2 === cTeam && style) { W.set_style(s, style); if (dials) W.set_style_dials(s, ...dials); }
    W.start_hand(dealer);
    dealer = (dealer + 1) % 4;
    hands++;
    while (W.get_phase() === 0) { const s = W.bid_turn(); W.make_bid(s, W.ai_bid(s)); }
    if (W.get_phase() === 4) { thrown++; habits += W.habit_count(cTeam) + W.habit_count(cTeam + 2); botHands += 2; continue; }
    while (W.get_phase() === 2) W.play(W.ai_move(W.get_turn()));
    habits += W.habit_count(cTeam) + W.habit_count(cTeam + 2); botHands += 2;
    const r = out(W.hand_result());
    for (let p = 0; p < 4; p++) totals[p] += r[4 + p];
    const o = W.game_outcome(...totals);
    if (o >= 0) { played++; return o === cTeam ? 1 : 0; }
  }
  played++;
  return 0.5;
}

const pairs = [];
for (let g = first; g < first + games; g++) pairs.push((playGame(g, 0) + playGame(g, 1)) / 2);
if (process.env.PAIRS) fs.writeFileSync(process.env.PAIRS, JSON.stringify({ pairs, hands, thrown, habits, botHands }));
const mean = pairs.reduce((a, b) => a + b, 0) / games;
const sd = Math.sqrt(pairs.reduce((t, x) => t + (x - mean) ** 2, 0) / (games - 1));
const half = 1.96 * sd / Math.sqrt(games);
console.log(`${level}, mode ${cand} against mode ${base}: wins ${(100 * mean).toFixed(1)}% of games (95% interval ${(100 * (mean - half)).toFixed(1)}% to ${(100 * (mean + half)).toFixed(1)}%), ${games} game pairs, ${(hands / played).toFixed(1)} deals per game, ${thrown} thrown in` +
  (style ? `, style ${style}${dials ? ` dials ${dials.join('/')}` : ''}: ${(habits / botHands).toFixed(2)} habits per bot per hand` : ''));
