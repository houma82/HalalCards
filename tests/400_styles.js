// 400 bot styles: habits after the search, Steady unchanged, the coach unaffected.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', '400.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));

// Exports and defaults.
W.init(1);
for (let s = 0; s < 4; s++) { assert.strictEqual(W.get_style(s), 0); assert.strictEqual(W.habit_count(s), 0); }
W.set_style(1, 3); assert.strictEqual(W.get_style(1), 3);
W.set_style(2, 9); assert.strictEqual(W.get_style(2), 0, 'unknown styles are Steady');
W.init(2); assert.strictEqual(W.get_style(1), 0, 'init resets styles');

const suitOf = c => Math.floor(c / 13), rankOf = c => c % 13;
// Plays one hand with the given style on seats 1 to 3 (seat 0 Steady); calls onBid and onMove before each
// choice with the position, and returns every bot choice.
function playHand(seed, style, opts = {}) {
  const { tol = 1e9, rate = 1, mode = 3, sims = 20, onMove, onBid, totals = [0, 0, 0, 0] } = opts;
  W.init(seed); W.set_options(0); W.set_target(41); W.set_totals(...totals);
  for (let s = 0; s < 4; s++) { W.set_persona(s, sims, 0); W.set_bidding(s, mode); }
  for (let s = 1; s < 4; s++) { W.set_style(s, style); if (style) W.set_style_dials(s, tol, tol, rate); }
  W.start_hand(seed % 4);
  const seq = [];
  while (W.get_phase() === 0) {
    const s = W.bid_turn(), legal = out(W.legal_bids(s));
    const bids = [0, 1, 2, 3].map(q => W.get_bid(q)), nBid = bids.filter(Boolean).length;
    const x = W.ai_bid(s);
    if (onBid) onBid({ s, x, legal, bids, nBid });
    seq.push(x); W.make_bid(s, x);
  }
  if (W.get_phase() === 4) return seq;
  const bids = [0, 1, 2, 3].map(q => W.get_bid(q));
  const voids = [0, 0, 0, 0].map(() => new Set()), lastLed = [-1, -1, -1, -1], played = new Set();
  let trick = [], leader = W.get_leader();
  while (W.get_phase() === 2) {
    const s = W.get_turn(), legal = out(W.legal_list(s)), hand = out(W.hand_list(s));
    const tricks = [0, 1, 2, 3].map(q => W.player_tricks(q));
    const c = W.ai_move(s);
    if (onMove) onMove({ s, c, legal, hand, trick: trick.slice(), leader, bids, tricks, voids, lastLed, played });
    seq.push(c);
    if (trick.length === 0) lastLed[s] = suitOf(c);
    else if (suitOf(c) !== suitOf(trick[0])) voids[s].add(suitOf(trick[0]));
    trick.push(c); played.add(c);
    const r = W.play(c);
    if (r >= 0) { trick = []; leader = r; }
  }
  return seq;
}
function winIdx(trick) {
  let w = 0;
  for (let i = 1; i < trick.length; i++) {
    const c = trick[i], b = trick[w];
    if ((suitOf(c) === 3 && suitOf(b) !== 3) || (suitOf(c) === suitOf(b) && rankOf(c) > rankOf(b))) w = i;
  }
  return w;
}
const beats = (c, trick) => { const t = trick.concat([c]); return winIdx(t) === t.length - 1; };

// Steady, and every style at rate 0, play and bid exactly alike (also behind, where the mood raises the rate).
for (const totals of [[0, 0, 0, 0], [0, 25, 0, 25]]) {
  for (let k = 0; k < 12; k++) {
    const steady = playHand(7000 + k, 0, { tol: 0, rate: 0, totals });
    for (let style = 1; style <= 4; style++) assert.deepStrictEqual(playHand(7000 + k, style, { tol: 1e9, rate: 0, totals }), steady, `deal ${k} style ${style} at rate 0`);
  }
}

// Card habits, forced on (huge tolerance, rate 1).
const checks = { bold: 0, cautious: 0, under: 0, lead: 0, spoil: 0 };
for (let k = 0; k < 40; k++) {
  for (const style of [1, 2, 3, 4]) {
    playHand(7100 + k, style, { onMove: p => {
      const { s, c, legal, hand, trick, leader, bids, tricks, voids, lastLed, played } = p;
      if (s === 0 || legal.length === 1) return;
      const needs = q => tricks[q] < bids[q];
      if (style === 1 && trick.length === 0) {
        const side = [0, 1, 2].filter(x => hand.some(h => suitOf(h) === x));
        if (side.length) {
          const len = x => hand.filter(h => suitOf(h) === x).length, high = x => hand.filter(h => suitOf(h) === x && rankOf(h) >= 9).length;
          side.sort((a, b) => len(b) - len(a) || high(b) - high(a) || b - a);
          assert.strictEqual(suitOf(c), side[0], 'Bold bidder runs its long suit'); checks.bold++;
        }
      }
      if (style === 2 && legal.some(x => suitOf(x) !== 3)) { assert.notStrictEqual(suitOf(c), 3, 'Cautious saves hearts'); checks.cautious++; }
      const partner = (s + 2) & 3;
      if (style === 3 && trick.length > 0 && ((leader + winIdx(trick)) & 3) === partner && needs(partner)) {
        if (legal.some(x => !beats(x, trick))) { assert.ok(!beats(c, trick), 'Backer never overtakes a partner who needs the trick'); checks.under++; }
      }
      if (style === 3 && trick.length === 0) {
        const ps = lastLed[partner];
        if (ps >= 0 && hand.some(h => suitOf(h) === ps)) { assert.strictEqual(suitOf(c), ps, 'Backer leads its partner\'s suit'); checks.lead++; }
      }
      if (style === 4 && trick.length === 0 && hand.some(h => suitOf(h) === 3)) {
        const rest = Array.from({ length: 13 }, (_, r) => 39 + r).filter(x => !played.has(x) && !hand.includes(x));
        const target = [(s + 1) & 3, (s + 3) & 3].some(o => needs(o) && !voids[o].has(3));
        if (rest.length && target) { assert.strictEqual(suitOf(c), 3, 'Spoiler draws hearts'); checks.spoil++; }
      }
    } });
  }
}
for (const [k, v] of Object.entries(checks)) assert.ok(v >= 10, `habit check ${k} ran (${v})`);
console.log('400 styles: card habits ok', JSON.stringify(checks));

// Bid habits at Normal's bidding (mode 3), forced on.
const bidChecks = { bold: 0, cautious: 0, backer: 0, spoiler: 0 };
for (let k = 0; k < 40; k++) {
  for (const style of [1, 2, 3, 4]) {
    playHand(7300 + k, style, { onBid: ({ s, x, legal, bids, nBid }) => {
      if (s === 0) return;
      if (style === 1) { assert.strictEqual(x, 13, 'Bold bids the highest'); bidChecks.bold++; }
      if (style === 2) { assert.strictEqual(x, legal[0], 'Cautious bids the lowest'); bidChecks.cautious++; }
      const pb = bids[(s + 2) & 3];
      if (style === 3 && pb && legal.some(b => b + pb <= 13)) {
        assert.strictEqual(x, Math.max(...legal.filter(b => b + pb <= 13)), 'Backer brings the team to 13'); bidChecks.backer++;
      }
      if (style === 4 && nBid === 3) { assert.strictEqual(x, 13, 'Spoiler bidding last bids the highest that keeps the deal'); bidChecks.spoiler++; }
    } });
  }
}
for (const [k, v] of Object.entries(bidChecks)) assert.ok(v >= 10, `bid check ${k} ran (${v})`);

// Easy bidding (mode 0): Bold bids more than Steady, Cautious less.
const bidSum = style => { let n = 0; for (let k = 0; k < 150; k++) playHand(7500 + k, style, { mode: 0, sims: 10, tol: 0, rate: 1, onBid: ({ s, x }) => { if (s) n += x; } }); return n; };
const nSteady = bidSum(0), nBold = bidSum(1), nCautious = bidSum(2);
assert.ok(nBold > nSteady && nCautious < nSteady, `Easy bids: bold ${nBold}, steady ${nSteady}, cautious ${nCautious}`);

// Mood: near the end (36 of 41), habits show less than at 0 to 0.
const habits = totals => { let n = 0; for (let k = 0; k < 30; k++) { playHand(7700 + k, 1, { tol: 1, rate: 0.8, totals }); for (let s = 1; s < 4; s++) n += W.habit_count(s); } return n; };
const hEarly = habits([0, 0, 0, 0]), hLate = habits([36, 36, 36, 36]);
assert.ok(hLate < hEarly, `mood: ${hLate} habits near the end against ${hEarly}`);

// The coach is the same whatever the bots' styles.
for (let k = 0; k < 6; k++) {
  W.init(7900 + k); W.set_options(0); W.set_target(41); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 20, 0); W.set_bidding(s, 3); }
  W.start_hand(k % 4);
  while (W.bid_turn() !== 0) { const s = W.bid_turn(); W.make_bid(s, W.ai_bid(s)); }
  W.save_state(5);
  const a = out(3 * W.bid_analyze(0));
  for (let style = 1; style <= 4; style++) {
    W.load_state(5);
    for (let q = 1; q < 4; q++) W.set_style(q, style);
    assert.deepStrictEqual(out(3 * W.bid_analyze(0)), a, 'coach unchanged by styles');
  }
}
let coachCards = 0;
for (let k = 0; k < 6; k++) {
  playHand(7950 + k, 0, { onMove: p => {
    if (p.s !== 0 || p.legal.length < 2) return;
    W.save_state(6);
    const a = out(3 * W.analyze(0, 20));
    for (let style = 1; style <= 4; style++) {
      W.load_state(6);
      for (let q = 1; q < 4; q++) W.set_style(q, style);
      assert.deepStrictEqual(out(3 * W.analyze(0, 20)), a, 'coach card analysis unchanged by styles');
    }
    W.load_state(6);
    for (let q = 1; q < 4; q++) W.set_style(q, 0);
    coachCards++;
  } });
}
assert.ok(coachCards >= 10, `coach card checks ran (${coachCards})`);
console.log('400 styles: bid habits, mood and coach ok', JSON.stringify(bidChecks), `easy bids ${nBold}/${nSteady}/${nCautious}, habits ${hEarly} then ${hLate}`);
