// 400 hand review: the hand record, the perfect-play solver, review analysis and Copy hand.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const bytes = fs.readFileSync(path.join(__dirname, '..', 'web', '400.wasm'));
const load = () => new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
const W = load();
const outOf = X => n => Array.from(new Int32Array(X.memory.buffer, X.out_ptr(), 256).slice(0, n));
const out = outOf(W);
const suit = c => Math.floor(c / 13), rank = c => c % 13;
const mult = b => (b >= 9 ? 3 : b >= 5 ? 2 : 1);
// Team 0's hand value: its players' score changes minus the opponents', or 100 either way for a made 13.
function value0(bids, tricks, win13) {
  if (win13) for (let p = 0; p < 4; p++) if (bids[p] === 13 && tricks[p] === 13) return p % 2 === 0 ? 100 : -100;
  let v = 0;
  for (let p = 0; p < 4; p++) { const d = bids[p] * mult(bids[p]) * (tricks[p] >= bids[p] ? 1 : -1); v += p % 2 === 0 ? d : -d; }
  return v;
}
function playOut(X, stopAt = 52) {
  while (X.get_phase() === 0) { const s = X.bid_turn(); X.make_bid(s, X.ai_bid(s)); }
  while (X.get_phase() === 2 && X.history_len() < stopAt) X.play(X.ai_move(X.get_turn()));
}
// A dealt hand that is played (not thrown in), from the first seed at or after `seed`.
function newHand(X, seed, win13 = 0) {
  for (let k = seed; ; k += 1000) {
    X.init(k); X.set_options(win13); X.set_target(41); X.set_totals(0, 0, 0, 0);
    for (let s = 0; s < 4; s++) { X.set_persona(s, 6, 0.1); X.set_bidding(s, 0); }
    X.start_hand(k % 4);
    X.save_state(31);
    while (X.get_phase() === 0) { const s = X.bid_turn(); X.make_bid(s, X.ai_bid(s)); }
    if (X.get_phase() === 2) return k % 4;
  }
}

// Hand record: the deal and every card in order; restored with undo.
{
  newHand(W, 11);
  const dealt = [0, 1, 2, 3].map(s => out(W.dealt_list(s)));
  playOut(W, 20);
  W.save_state(4);
  const before = W.history_len();
  playOut(W);
  assert.strictEqual(W.get_phase(), 3);
  for (let s = 0; s < 4; s++) assert.deepStrictEqual(out(W.dealt_list(s)), dealt[s]);
  assert.strictEqual(W.history_len(), 52);
  const hist = Array.from({ length: 52 }, (_, i) => W.history_card(i));
  assert.strictEqual(new Set(hist).size, 52);
  assert.strictEqual(W.history_card(52), -1);
  W.load_state(4);
  assert.strictEqual(W.history_len(), before);
}

// Solver against brute force: plain minimax over the live position, team 0 maximising its value.
function bruteForce(hands, trick, leader, turn, bids, tricks, win13) {
  function winner(t, ld) {
    let w = 0;
    for (let i = 1; i < 4; i++) {
      const c = t[i], b = t[w];
      if ((suit(c) === 3 && suit(b) !== 3) || (suit(c) === suit(b) && rank(c) > rank(b))) w = i;
    }
    return (ld + w) % 4;
  }
  function go(trick, leader, turn) {
    if (hands.every(h => h.length === 0) && trick.length === 0) return value0(bids, tricks, win13);
    const h = hands[turn];
    const follow = trick.length ? h.filter(c => suit(c) === suit(trick[0])) : [];
    const legal = follow.length ? follow : h;
    let best = turn % 2 === 0 ? -1e9 : 1e9;
    for (const c of legal) {
      hands[turn] = h.filter(x => x !== c);
      const t = trick.concat([c]);
      let v;
      if (t.length === 4) { const w = winner(t, leader); tricks[w]++; v = go([], w, w); tricks[w]--; }
      else v = go(t, leader, (turn + 1) % 4);
      hands[turn] = h;
      best = turn % 2 === 0 ? Math.max(best, v) : Math.min(best, v);
    }
    return best;
  }
  return go(trick, leader, turn);
}
{
  let checked = 0;
  for (let k = 0; k < 70; k++) {
    const win13 = k % 3 === 0 ? 1 : 0;
    newHand(W, 2000 + k, win13);
    const stopAt = 52 - 4 * (3 + (k % 2)) + (k % 4); // 3 or 4 tricks left, sometimes mid-trick
    playOut(W, stopAt);
    if (W.get_phase() !== 2) continue;
    const hands = [0, 1, 2, 3].map(s => out(W.hand_list(s)));
    const trick = Array.from({ length: W.get_trick_len() }, (_, i) => W.get_trick_card(i));
    const bids = [0, 1, 2, 3].map(s => W.get_bid(s)), tricks = [0, 1, 2, 3].map(s => W.player_tricks(s));
    const expect = bruteForce(hands, trick, W.get_leader(), W.get_turn(), bids, tricks, win13);
    assert.strictEqual(W.dd_solve_current(100000), expect, `position ${k}`);
    checked++;
  }
  assert.ok(checked >= 60, 'enough endgames checked');
}

// The same check where one player has bid 13 with a strong hand and may still make it.
{
  let checked = 0, open = 0;
  for (let k = 0; k < 24; k++) {
    const win13 = k % 2, dealer = k % 4, bidder = (dealer + 1) % 4;
    const strong = [43, 44, 45, 46, 47, 48, 49, 50, 51, 38, 37, 12, 24];
    const rest = Array.from({ length: 52 }, (_, c) => c).filter(c => !strong.includes(c));
    let r = 7919 * (k + 1);
    for (let i = rest.length - 1; i > 0; i--) { r = (r * 1103515245 + 12345) % 2147483648; const j = r % (i + 1); [rest[i], rest[j]] = [rest[j], rest[i]]; }
    W.init(500 + k); W.set_options(win13); W.set_target(41); W.set_totals(0, 0, 0, 0);
    for (let s = 0; s < 4; s++) { W.set_persona(s, 6, 0.1); W.set_bidding(s, 0); }
    const m = new Int32Array(W.memory.buffer, W.out_ptr(), 256);
    strong.forEach(c => { m[c] = bidder; });
    const others = [1, 2, 3].map(i => (bidder + i) % 4);
    rest.forEach((c, i) => { m[c] = others[Math.floor(i / 13)]; });
    assert.strictEqual(W.load_deal(dealer), 1);
    assert.strictEqual(W.make_bid(bidder, 13), 1);
    while (W.get_phase() === 0) { const s = W.bid_turn(); W.make_bid(s, W.ai_bid(s)); }
    playOut(W, 52 - 4 * (3 + (k % 2)) + (k % 4));
    if (W.get_phase() !== 2) continue;
    const hands = [0, 1, 2, 3].map(s => out(W.hand_list(s)));
    const trick = Array.from({ length: W.get_trick_len() }, (_, i) => W.get_trick_card(i));
    const bids = [0, 1, 2, 3].map(s => W.get_bid(s)), tricks = [0, 1, 2, 3].map(s => W.player_tricks(s));
    if (tricks[bidder] === W.get_tricks_done()) open++;
    const expect = bruteForce(hands, trick, W.get_leader(), W.get_turn(), bids, tricks, win13);
    assert.strictEqual(W.dd_solve_current(100000), expect, `13 bid position ${k}`);
    checked++;
  }
  console.log(`13 bid endgames: ${checked}, ${open} still open`); assert.ok(checked >= 20 && open >= 6, `enough 13 bid endgames checked (${checked}, ${open} still open)`);
}

// Analysis leaves the bots' random state alone: the next bot card is the same with or without it.
{
  newHand(W, 3100);
  playOut(W, 30);
  W.save_state(6);
  const a = W.ai_move(W.get_turn());
  W.load_state(6);
  W.dd_solve_current(100000);
  assert.strictEqual(W.ai_move(W.get_turn()), a);
}

// Review values: for the last tricks of finished hands (exact), the best card's value equals the
// mover's team's value when everyone then plays the perfect-play line.
{
  for (let h = 0; h < 8; h++) {
    const win13 = h % 2;
    const dealer = newHand(W, 4000 + h, win13);
    playOut(W);
    assert.strictEqual(W.get_phase(), 3);
    const bids = [0, 1, 2, 3].map(s => W.get_bid(s));
    for (let k = 28; k < 52; k += 3) {
      const o = out(3 * W.dd_analyze(k, 100000, 0));
      const vals = [], stats = [];
      for (let i = 0; i < o.length; i += 3) { vals.push(o[i + 1]); stats.push(o[i + 2]); }
      assert.ok(stats.every(s => s === 0), 'exact late in the hand');
      let leader = (dealer + 1) % 4, trick = [];
      for (let i = 0; i < k; i++) {
        trick.push(W.history_card(i));
        if (trick.length === 4) {
          let w = 0;
          for (let j = 1; j < 4; j++) {
            const c = trick[j], b = trick[w];
            if ((suit(c) === 3 && suit(b) !== 3) || (suit(c) === suit(b) && rank(c) > rank(b))) w = j;
          }
          leader = (leader + w) % 4; trick = [];
        }
      }
      const mover = (leader + trick.length) % 4;
      W.dd_line_start(k);
      let left;
      do left = W.dd_line_step(100000, 0); while (left > 0);
      const t = out(5);
      assert.strictEqual(t.slice(0, 4).reduce((a, b) => a + b, 0), 13);
      const v0 = value0(bids, t.slice(0, 4), win13);
      assert.strictEqual(Math.max(...vals), 10 * (mover % 2 === 0 ? v0 : -v0), `hand ${h} position ${k}`);
      assert.strictEqual(t[4], 0);
    }
  }
  W.dd_done();
}

// Early positions: within the page's budget every card gets a value (exact or estimated), quickly.
{
  newHand(W, 5000);
  playOut(W);
  let t0 = Date.now();
  const o = out(3 * W.dd_analyze(0, 1500, 1));
  const first = Date.now() - t0;
  assert.ok(o.length >= 3);
  for (let i = 0; i < o.length; i += 3) assert.ok(o[i + 2] !== 2 && Math.abs(o[i + 1]) <= 1560);
  t0 = Date.now();
  W.dd_line_start(0);
  let left;
  do left = W.dd_line_step(1500, 1); while (left > 0);
  const line = Date.now() - t0;
  const t = out(5);
  assert.strictEqual(t[0] + t[1] + t[2] + t[3], 13);
  console.log(`review speed: first card's analysis ${first} ms, whole perfect-play line ${line} ms`);
  assert.ok(first < 4000 && line < 20000, 'fast enough for the page');
  W.dd_done();
}

// Copy hand: the text replays to the same hand in a fresh engine.
{
  const { handText, parseHandText } = require(path.join(__dirname, '..', 'web', '400-handtext.js'));
  for (const win13 of [1, 0]) {
    const dealer = newHand(W, 6000 + win13, win13);
    playOut(W);
    const nBids = W.bid_log(), log = out(3 * nBids);
    const rec = {
      rules: { win13: !!win13, target: 41 }, levels: ['hard', 'easy', 'normal'], scores: [12, -3, 20, 25],
      styles: ['steady', 'bold', 'spoiler'],
      dealer,
      bids: Array.from({ length: nBids }, (_, i) => [log[3 * i], log[3 * i + 1]]),
      dealt: [0, 1, 2, 3].map(s => out(W.dealt_list(s))),
      hist: Array.from({ length: 52 }, (_, i) => W.history_card(i)),
    };
    const text = handText(rec);
    assert.strictEqual(text.split('\n').length, 4);
    assert.ok(text.startsWith('four1 '));
    const p = parseHandText(text);
    assert.deepStrictEqual(p, rec);
    assert.ok(text.split('\n')[0].includes(' styles=steady,bold,spoiler'));
    assert.ok(text.includes(' level=hard,easy,normal '), 'one level per bot');
    assert.deepStrictEqual(parseHandText(text.replace(' level=hard,easy,normal ', ' level=normal ')).levels, ['normal', 'normal', 'normal'], 'a single level reads as all three');
    const old = parseHandText(text.replace(' styles=steady,bold,spoiler', ''));
    assert.deepStrictEqual(old.styles, ['steady', 'steady', 'steady'], 'text without styles reads as all Steady');
    const X = load(), xo = outOf(X);
    X.init(1); X.set_options(p.rules.win13 ? 1 : 0); X.set_target(p.rules.target); X.set_totals(...p.scores);
    const m = new Int32Array(X.memory.buffer, X.out_ptr(), 256);
    p.dealt.forEach((h, s) => h.forEach(c => { m[c] = s; }));
    assert.strictEqual(X.load_deal(p.dealer), 1);
    for (const [s, b] of p.bids) assert.strictEqual(X.make_bid(s, b), 1);
    for (const c of p.hist) assert.notStrictEqual(X.play(c), -2);
    assert.strictEqual(X.get_phase(), 3);
    assert.deepStrictEqual(xo(X.hand_result()), out(W.hand_result()));
  }
}

// The whole history in one call (the review reads it while the Best play line may be running).
{
  newHand(W, 7100);
  playOut(W, 30);
  assert.deepStrictEqual(out(W.history_list()), Array.from({ length: 30 }, (_, i) => W.history_card(i)));
}

// The estimate path (analysis from the deal and the Best play line) leaves the bots' next card alone too.
{
  newHand(W, 3200);
  playOut(W, 20);
  W.save_state(7);
  const a = W.ai_move(W.get_turn());
  W.load_state(7);
  W.dd_analyze(0, 1500, 1);
  W.dd_line_start(0);
  for (let i = 0; i < 8; i++) W.dd_line_step(1500, 1);
  W.dd_done();
  assert.strictEqual(W.ai_move(W.get_turn()), a);
}

console.log('400 review: ok');
