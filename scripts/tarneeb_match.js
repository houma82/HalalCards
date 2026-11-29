// Plays one Tarneeb bidding mode against another at the same level over whole games, each game twice
// with the teams swapped and the same cards, and reports the candidate's win rate.
// Usage: node scripts/tarneeb_match.js <level> [games] [candMode] [baseMode] [target] [shuffle] [firstGame] [style]
// style: the candidate team's bot style (0 Steady, 1 Bold bidder, 2 Cautious, 3 Partner's backer, 4 Spoiler);
// environment variables TOL, BTOL and RATE override its dials (card tolerance, bid tolerance, habit rate).
// Modes (bits): 1 reads bids, 2 bids by expected game value, 4 knows table dealing's hand shapes.
// shuffle: 0 a full shuffle every hand, else table dealing with that many overhand shuffles.
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const LEVELS = { easy: { sims: 10, noise: 0.35 }, normal: { sims: 30, noise: 0.1 }, hard: { sims: 300, noise: 0 } };
const level = process.argv[2] || 'normal', games = Number(process.argv[3] || 300);
const cand = Number(process.argv[4] ?? 3), base = Number(process.argv[5] ?? 0), target = Number(process.argv[6] || 41);
const shuffle = Number(process.argv[7] || 0), first = Number(process.argv[8] || 0); // first: game number to start from, for fresh deals
const L = LEVELS[level];
const style = Number(process.argv[9] || 0);
const dials = process.env.TOL ? [Number(process.env.TOL), Number(process.env.BTOL), Number(process.env.RATE)] : null;
let habits = 0, botHands = 0;

function playGame(g, cTeam) {
  const totals = [0, 0];
  let dealer = g % 4;
  W.set_shuffle(shuffle); // also makes the game's first deal a full shuffle
  for (let h = 0; h < 200; h++) {
    W.init(100000 + g * 1000 + h);
    W.set_options(0, 1, 1); W.set_target(target); W.set_totals(totals[0], totals[1]);
    for (let s = 0; s < 4; s++) { W.set_persona(s, L.sims, L.noise); W.set_bidding(s, s % 2 === cTeam ? cand : base); }
    for (let s = 0; s < 4; s++) if (s % 2 === cTeam && style) { W.set_style(s, style); if (dials) W.set_style_dials(s, ...dials); }
    W.start_hand(dealer);
    dealer = (dealer + 1) % 4;
    while (W.get_phase() === 0) { const s = W.bid_turn(), x = W.ai_bid(s); W.make_bid(s, x >> 2, x & 3); }
    if (W.get_phase() === 4) { habits += W.habit_count(cTeam) + W.habit_count(cTeam + 2); botHands += 2; continue; }
    if (W.get_phase() === 1) W.set_trump(W.ai_trump(out(W.contract_info())[0]));
    while (W.get_phase() === 2) W.play(W.ai_move(W.get_turn()));
    habits += W.habit_count(cTeam) + W.habit_count(cTeam + 2); botHands += 2;
    const r = out(W.hand_result());
    if (r[2] >= 0) return r[2] === cTeam ? 1 : 0;
    totals[0] += r[0]; totals[1] += r[1];
    if (totals[0] >= target || totals[1] >= target) return totals[cTeam] >= target ? 1 : 0;
  }
  return 0.5;
}

const pairs = [];
for (let g = first; g < first + games; g++) pairs.push((playGame(g, 0) + playGame(g, 1)) / 2);
const mean = pairs.reduce((a, b) => a + b, 0) / games;
const sd = Math.sqrt(pairs.reduce((t, x) => t + (x - mean) ** 2, 0) / (games - 1));
const half = 1.96 * sd / Math.sqrt(games);
console.log(`${level}, mode ${cand} against mode ${base}${shuffle ? `, table dealing with ${shuffle} shuffles` : ''}: wins ${(100 * mean).toFixed(1)}% of games (95% interval ${(100 * (mean - half)).toFixed(1)}% to ${(100 * (mean + half)).toFixed(1)}%), ${games} game pairs` +
  (style ? `, style ${style}${dials ? ` dials ${dials.join('/')}` : ''}: ${(habits / botHands).toFixed(2)} habits per bot per hand` : ''));
