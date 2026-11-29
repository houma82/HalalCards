// Tarneeb bot styles: habits after the search, Steady unchanged, the coach unaffected.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));

// Exports and defaults.
W.init(1);
for (let s = 0; s < 4; s++) { assert.strictEqual(W.get_style(s), 0); assert.strictEqual(W.habit_count(s), 0); }
W.set_style(1, 3); assert.strictEqual(W.get_style(1), 3);
W.set_style(2, 9); assert.strictEqual(W.get_style(2), 0, 'unknown styles are Steady');
W.init(2); assert.strictEqual(W.get_style(1), 0, 'init resets styles');
console.log('tarneeb styles: exports ok');

const suitOf = c => Math.floor(c / 13), rankOf = c => c % 13;
// Plays one hand with the given styles on seats 1 to 3 (seat 0 Steady) and dials; calls onMove before each
// card with the position, and returns every bot choice.
function playHand(seed, style, opts = {}) {
  const { tol = 1e9, rate = 1, limit = 1, mode = 7, sims = 20, onMove, onBid, totals = [0, 0] } = opts;
  W.init(seed); W.set_options(0, 1, limit); W.set_target(41); W.set_totals(totals[0], totals[1]);
  for (let s = 0; s < 4; s++) { W.set_persona(s, sims, 0); W.set_bidding(s, mode); }
  for (let s = 1; s < 4; s++) { W.set_style(s, style); if (style) W.set_style_dials(s, tol, tol, rate); }
  W.start_hand(seed % 4);
  const seq = [], hasBid = [false, false, false, false];
  while (W.get_phase() === 0) {
    const s = W.bid_turn(), info = out(W.contract_info()), legal = out(W.legal_bids(s));
    const x = W.ai_bid(s);
    if (onBid) onBid({ s, x, legal, highBidder: info[0], partnerHasBid: hasBid[(s + 2) & 3] });
    if (x) hasBid[s] = true;
    seq.push(x); W.make_bid(s, x >> 2, x & 3);
  }
  if (W.get_phase() === 4) return seq;
  if (W.get_phase() === 1) W.set_trump(W.ai_trump(out(W.contract_info())[0]));
  const trump = out(W.contract_info())[2], bidder = out(W.contract_info())[0];
  const voids = [0, 0, 0, 0].map(() => new Set()), lastLed = [-1, -1, -1, -1], played = new Set();
  let trick = [], leader = W.get_leader();
  while (W.get_phase() === 2) {
    const s = W.get_turn(), legal = out(W.legal_list(s)), hand = out(W.hand_list(s));
    const c = W.ai_move(s);
    if (onMove) onMove({ s, c, legal, hand, trick: trick.slice(), leader, trump, bidder, voids, lastLed, played });
    seq.push(c);
    if (trick.length === 0) lastLed[s] = suitOf(c);
    else if (suitOf(c) !== suitOf(trick[0])) voids[s].add(suitOf(trick[0]));
    trick.push(c); played.add(c);
    const r = W.play(c);
    if (r >= 0) { trick = []; leader = r; }
  }
  return seq;
}
// The index in trick of the card winning it so far.
function winIdx(trick, trump) {
  let w = 0;
  for (let i = 1; i < trick.length; i++) {
    const c = trick[i], b = trick[w];
    if ((suitOf(c) === trump && suitOf(b) !== trump) || (suitOf(c) === suitOf(b) && rankOf(c) > rankOf(b))) w = i;
  }
  return w;
}
const beats = (c, trick, trump) => { const t = trick.concat([c]); return winIdx(t, trump) === t.length - 1; };

// Steady, and every style at rate 0, play and bid exactly alike.
for (let k = 0; k < 12; k++) {
  const steady = playHand(7000 + k, 0, { tol: 0, rate: 0 });
  for (let style = 1; style <= 4; style++) assert.deepStrictEqual(playHand(7000 + k, style, { tol: 1e9, rate: 0 }), steady, `deal ${k} style ${style} at rate 0`);
}
// Also when the team is behind, where the mood raises the rate: rate 0 stays off.
for (let k = 0; k < 12; k++) {
  const steady = playHand(7050 + k, 0, { tol: 0, rate: 0, totals: [0, 20] });
  for (let style = 1; style <= 4; style++) assert.deepStrictEqual(playHand(7050 + k, style, { tol: 1e9, rate: 0, totals: [0, 20] }), steady, `deal ${k} style ${style} at rate 0, behind`);
}

// Card habits, forced on (huge tolerance, rate 1).
let checks = { bold: 0, cautious: 0, under: 0, lead: 0, spoil: 0, single: 0 };
for (let k = 0; k < 40; k++) {
  for (const style of [1, 2, 3, 4]) {
    playHand(7100 + k, style, { limit: k % 2, onMove: p => {
      const { s, c, legal, hand, trick, leader, trump, bidder, voids, lastLed, played } = p;
      if (legal.length === 1) { assert.strictEqual(c, legal[0]); checks.single++; return; }
      if (s === 0) return;
      if (style === 1 && trick.length === 0) {
        const side = [0, 1, 2, 3].filter(x => x !== trump && hand.some(h => suitOf(h) === x));
        if (side.length) {
          const len = x => hand.filter(h => suitOf(h) === x).length, high = x => hand.filter(h => suitOf(h) === x && rankOf(h) >= 9).length;
          side.sort((a, b) => len(b) - len(a) || high(b) - high(a) || b - a);
          assert.strictEqual(suitOf(c), side[0], 'Bold bidder runs its long suit'); checks.bold++;
        }
      }
      if (style === 2 && legal.some(x => suitOf(x) !== trump)) { assert.notStrictEqual(suitOf(c), trump, 'Cautious saves trumps'); checks.cautious++; }
      if (style === 3 && trick.length > 0 && ((leader + winIdx(trick, trump)) & 3) === ((s + 2) & 3)) {
        if (legal.some(x => !beats(x, trick, trump))) { assert.ok(!beats(c, trick, trump), 'Backer never overtakes'); checks.under++; }
      }
      if (style === 3 && trick.length === 0) {
        const ps = lastLed[(s + 2) & 3];
        if (ps >= 0 && ps !== trump && hand.some(h => suitOf(h) === ps)) { assert.strictEqual(suitOf(c), ps, 'Backer leads its partner\'s suit'); checks.lead++; }
      }
      if (style === 4 && trick.length === 0 && (bidder & 1) !== (s & 1) && hand.some(h => suitOf(h) === trump)) {
        const rest = Array.from({ length: 13 }, (_, r) => trump * 13 + r).filter(x => !played.has(x) && !hand.includes(x));
        const oppsVoid = [(s + 1) & 3, (s + 3) & 3].every(o => voids[o].has(trump));
        if (rest.length && !oppsVoid) { assert.strictEqual(suitOf(c), trump, 'Spoiler draws trumps'); checks.spoil++; }
      }
    } });
  }
}
for (const [k, v] of Object.entries(checks)) assert.ok(v >= 10, `habit check ${k} ran (${v})`);
console.log('tarneeb styles: card habits ok', JSON.stringify(checks));

// Bid habits at Normal's bidding (mode 7), forced on.
let bidChecks = { bold: 0, cautious: 0, backer: 0, spoiler: 0 };
for (let k = 0; k < 40; k++) {
  for (const style of [1, 2, 3, 4]) {
    playHand(7300 + k, style, { limit: k % 2, onBid: ({ s, x, legal, highBidder, partnerHasBid }) => {
      if (s === 0) return;
      if (style === 1) { const top = legal.length ? Math.max(...legal.map(p => p >> 2)) : 0; assert.strictEqual(x >> 2, top, 'Bold bids the highest'); bidChecks.bold++; }
      if (style === 2) { assert.strictEqual(x, 0, 'Cautious passes'); bidChecks.cautious++; }
      if (style === 3 && partnerHasBid && legal.length) { assert.ok(x > 0, 'Backer supports'); bidChecks.backer++; }
      if (style === 4 && highBidder >= 0 && (highBidder & 1) !== (s & 1) && legal.length) { assert.ok(x > 0, 'Spoiler outbids'); bidChecks.spoiler++; }
    } });
  }
}
for (const [k, v] of Object.entries(bidChecks)) assert.ok(v >= 10, `bid check ${k} ran (${v})`);
// Partner's backer still backs a partner who bid and then passed: dealer 1, so seats bid 2, 3, 0, 1.
for (let k = 0; k < 10; k++) {
  W.init(7400 + k); W.set_options(0, 1, 0); W.set_target(41); W.set_totals(0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 20, 0); W.set_bidding(s, 7); }
  W.set_style(1, 3); W.set_style_dials(1, 1e9, 1e9, 1);
  W.start_hand(1);
  W.make_bid(2, 0, 0); W.make_bid(3, 7, 0); W.make_bid(0, 8, 0); W.make_bid(1, 9, 0); // partner 3 bids 7
  W.make_bid(3, 0, 0); W.make_bid(0, 10, 0); // partner passes, opponent overbids
  assert.strictEqual(W.bid_turn(), 1);
  assert.ok(W.ai_bid(1) > 0, `deal ${k}: Backer supports a partner who bid earlier`);
}

// Easy bidding (mode 0): Bold bids more often than Steady, Cautious less.
const bidsMade = style => { let n = 0; for (let k = 0; k < 150; k++) playHand(7500 + k, style, { mode: 0, sims: 10, tol: 0, rate: 1, onBid: ({ s, x }) => { if (s && x) n++; } }); return n; };
const nSteady = bidsMade(0), nBold = bidsMade(1), nCautious = bidsMade(2);
assert.ok(nBold > nSteady && nCautious < nSteady, `Easy bids: bold ${nBold}, steady ${nSteady}, cautious ${nCautious}`);

// Mood: near the end (34 of 41), habits show less than at 0 to 0.
const habits = totals => { let n = 0; for (let k = 0; k < 30; k++) { playHand(7700 + k, 1, { tol: 1, rate: 0.8, totals }); for (let s = 1; s < 4; s++) n += W.habit_count(s); } return n; };
const hEarly = habits([0, 0]), hLate = habits([34, 34]);
assert.ok(hLate < hEarly, `mood: ${hLate} habits near the end against ${hEarly}`);

// The coach is the same whatever the bots' styles: at seat 0's first bid, bid_analyze gives the same list.
for (let k = 0; k < 6; k++) {
  W.init(7900 + k); W.set_options(0, 1, k % 2); W.set_target(41); W.set_totals(0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 20, 0); W.set_bidding(s, 7); }
  W.start_hand(k % 4);
  while (W.bid_turn() !== 0) { const s = W.bid_turn(), x = W.ai_bid(s); W.make_bid(s, x >> 2, x & 3); }
  W.save_state(5);
  const a = out(3 * W.bid_analyze(0));
  for (let style = 1; style <= 4; style++) {
    W.load_state(5);
    for (let q = 1; q < 4; q++) W.set_style(q, style);
    assert.deepStrictEqual(out(3 * W.bid_analyze(0)), a, 'coach unchanged by styles');
  }
}
// And the coach's card analysis: at each of seat 0's choices, analyze gives the same list whatever the styles.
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
console.log('tarneeb styles: bid habits, mood and coach ok', JSON.stringify(bidChecks), `easy bids ${nBold}/${nSteady}/${nCautious}, habits ${hEarly} then ${hLate}`);
