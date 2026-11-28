// Checks the perfect-play line (dd_line_start / dd_line_step) against brute-force minimax from
// late positions, where both are exact, and that a line from the deal adds up to 36 points.
const fs = require('fs');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(require('path').join(__dirname, '..', 'web', 'leekha.wasm'))), {}).exports;
const OUT = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 128).slice(0, n));
const QS = 36, TD = 21, suit = c => Math.floor(c / 13), rank = c => c % 13, pts = c => (c === QS ? 13 : c === TD ? 10 : c >= 39 ? 1 : 0);
function refLegal(hand, trick, o) {
  if (!trick.length) return hand.slice();
  const led = suit(trick[0]); let win = trick[0]; for (const c of trick) if (suit(c) === led && rank(c) > rank(win)) win = c;
  const f = hand.filter(c => suit(c) === led);
  if (f.length) {
    if (led === 2 && hand.includes(QS) && rank(win) > rank(QS)) return [QS];
    if (led === 1 && hand.includes(TD) && rank(win) > rank(TD)) return [TD];
    if (o.avoid && trick.some(c => c === QS || c === TD)) { const l = f.filter(c => rank(c) < rank(win)); if (l.length) return l; }
    return f;
  }
  const lk = hand.filter(c => c === QS || c === TD); if (lk.length) { if (o.qf && lk.includes(QS)) return [QS]; return lk; }
  return hand.slice();
}
const winner = (t, leader) => { const led = suit(t[0]); let wi = 0; t.forEach((x, i) => { if (suit(x) === led && rank(x) > rank(t[wi])) wi = i; }); return (leader + wi) % 4; };
// Value: points of team A (seats 0 and 2), or of seat 0 when solo, from here on with perfect play.
function mm(h, trick, leader, turn, o, solo) {
  if (h.every(x => !x.length)) return 0;
  const mini = solo ? turn === 0 : turn % 2 === 0; let best = mini ? 1e9 : -1e9;
  for (const c of refLegal(h[turn], trick, o)) {
    const nh = h.map(x => x.slice()); nh[turn] = nh[turn].filter(x => x !== c); const nt = [...trick, c]; let v;
    if (nt.length === 4) { const w = winner(nt, leader); const p = nt.reduce((a, x) => a + pts(x), 0); v = ((solo ? w === 0 : w % 2 === 0) ? p : 0) + mm(nh, [], w, w, o, solo); }
    else v = mm(nh, nt, leader, (turn + 1) % 4, o, solo);
    best = mini ? Math.min(best, v) : Math.max(best, v);
  }
  return best;
}
W.init(77); W.set_solver(0, 200);
let checks = 0, fails = 0;
for (let g = 0; g < 16; g++) {
  const o = { p: g % 2 ? 0 : 1, qf: (g >> 1) % 2, avoid: (g >> 2) % 2 }; const solo = !o.p;
  W.set_options(o.p, 1, o.qf, o.avoid); for (let s = 0; s < 4; s++) W.set_persona(s, 60, 0, 1, 1, 0.5, 0); W.set_totals(0, 0, 0, 0);
  W.start_hand(g % 4); W.apply_passes(...[0, 1, 2, 3].map(s => W.ai_pass(s)));
  while (W.get_tricks_done() < 13) W.play(W.ai_move(W.get_turn()));
  const dealt = [0, 1, 2, 3].map(s => OUT(W.dealt_list(s))); const hist = [...Array(52)].map((_, i) => W.history_card(i));
  for (const k of [40, 44, 47]) {
    let h = dealt.map(x => x.slice()), trick = [], leader = W.deal_leader(), turn = leader, base = [0, 0, 0, 0];
    for (let i = 0; i < k; i++) {
      const c = hist[i]; h[turn] = h[turn].filter(x => x !== c); trick.push(c);
      if (trick.length === 4) { const w = winner(trick, leader); base[w] += trick.reduce((a, x) => a + pts(x), 0); trick = []; leader = w; turn = w; } else turn = (turn + 1) % 4;
    }
    W.dd_line_start(solo ? 1 : 0, k);
    let left; while ((left = W.dd_line_step(100000, 0)) > 0);
    const line = OUT(5);
    const got = solo ? line[0] : line[0] + line[2];
    const want = (solo ? base[0] : base[0] + base[2]) + mm(h, trick, leader, turn, o, solo);
    checks++;
    if (got !== want || line[4] !== 0) { fails++; if (fails < 5) console.log('mismatch', { g, k, got, want, approx: line[4] }); }
  }
  // Whole line from the deal (a few hands only: about 5 seconds each): four seats' points add up to 36.
  if (g >= 3) continue;
  W.dd_line_start(solo ? 1 : 0, 0);
  while (W.dd_line_step(1500, 1) > 0);
  const full = OUT(5); checks++;
  if (full.slice(0, 4).reduce((a, b) => a + b, 0) !== 36) { fails++; console.log('line does not add to 36', g, full); }
}
W.dd_done();
console.log({ checks, fails });
process.exitCode = fails ? 1 : 0;
