// Plays two Tarneeb bot levels against each other over whole games, each game twice with the
// teams swapped and the same cards, and reports the first level's win rate.
// Usage: node scripts/tarneeb_levels.js <levelA> <levelB> [games] [target] [firstGame]
// A level may carry overrides: hard,forget=250,sims=100,noise=0,bid=7 (forget: per mille, see set_recall).
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const LEVELS = { easy: { sims: 10, noise: 0.35, bid: 0 }, normal: { sims: 30, noise: 0.1, bid: 7 }, hard: { sims: 300, noise: 0, bid: 7 } };
const [a, b] = [process.argv[2] || 'normal', process.argv[3] || 'easy'];
const games = Number(process.argv[4] || 200), target = Number(process.argv[5] || 41), firstGame = Number(process.argv[6] || 0);
// A level name, optionally followed by key=number overrides.
function parseLevel(text) {
  const [name, ...over] = text.split(',');
  if (!LEVELS[name]) throw new Error(`unknown level ${name}: use ${Object.keys(LEVELS).join(', ')}`);
  const L = { ...LEVELS[name], forget: 0 };
  for (const part of over) {
    const [k, v] = part.split('=');
    if (!(k in L) || v === undefined || !Number.isFinite(Number(v))) throw new Error(`bad override ${part}: use ${Object.keys(L).join(', ')}=number`);
    L[k] = Number(v);
  }
  return L;
}
const A = parseLevel(a), B = parseLevel(b);

function playGame(g, aTeam) {
  const totals = [0, 0];
  let dealer = g % 4;
  for (let h = 0; h < 200; h++) {
    W.init(g * 1000 + h);
    W.set_options(0, 1, 1); W.set_target(target); W.set_totals(totals[0], totals[1]);
    for (let s = 0; s < 4; s++) { const L = s % 2 === aTeam ? A : B; W.set_persona(s, L.sims, L.noise); W.set_bidding(s, L.bid); W.set_recall(s, L.forget); }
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
for (let g = 0; g < games; g++) { const p = (playGame(firstGame + g, 0) + playGame(firstGame + g, 1)) / 2; pairs.push(p); score += p; }
const mean = score / games;
const sd = Math.sqrt(pairs.reduce((t, x) => t + (x - mean) ** 2, 0) / (games - 1));
const half = 1.96 * sd / Math.sqrt(games);
const desc = L => `${L.sims} samples, ${L.noise} random, forget ${L.forget}`;
console.log(`${a} (${desc(A)}) against ${b} (${desc(B)}), games from ${firstGame}: wins ${(100 * mean).toFixed(1)}% of games (95% interval ${(100 * (mean - half)).toFixed(1)}% to ${(100 * (mean + half)).toFixed(1)}%), ${games} game pairs`);
// PAIRS=<file> writes the raw pairs, so runs split by firstGame can be pooled with scripts/400_pool.js.
if (process.env.PAIRS) require('fs').writeFileSync(process.env.PAIRS, JSON.stringify({ a, b, firstGame, pairs, hands: 0, thrown: 0 }));
