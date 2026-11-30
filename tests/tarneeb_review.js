// Tarneeb hand review: the hand record, the perfect-play solver, review analysis and Copy hand.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const bytes = fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'));
const load = () => new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
const W = load();
const outOf = X => n => Array.from(new Int32Array(X.memory.buffer, X.out_ptr(), 256).slice(0, n));
const out = outOf(W);
function playOut(X, stopAt = 52) {
  const o = outOf(X);
  while (X.get_phase() === 0) { const s = X.bid_turn(), x = X.ai_bid(s); X.make_bid(s, x >> 2, x & 3); }
  if (X.get_phase() === 1) X.set_trump(X.ai_trump(o(X.contract_info())[0]));
  while (X.get_phase() === 2 && X.history_len() < stopAt) X.play(X.ai_move(X.get_turn()));
}
function newHand(X, seed, suitLimit = 1) {
  X.init(seed); X.set_options(0, 1, suitLimit);
  for (let s = 0; s < 4; s++) X.set_persona(s, 6, 0.1);
  X.start_hand(seed % 4);
}

// Hand record: the deal, every card in order, and each bid's hidden suit; restored with undo.
{
  newHand(W, 11);
  const dealt = [0, 1, 2, 3].map(s => out(W.hand_list(s)));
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
  const nBids = W.bid_log(), log = out(3 * nBids), suits = out(W.bid_suits());
  assert.strictEqual(suits.length, nBids);
  for (let i = 0; i < nBids; i++) assert.ok(log[3 * i + 1] === 0 ? suits[i] === -1 : suits[i] >= 0 && suits[i] <= 3);
  W.load_state(4);
  assert.strictEqual(W.history_len(), before);
}

// Solver against brute force: plain minimax over the live position, team 0 maximising its tricks.
function bruteForce(hands, trick, leader, turn, trump) {
  const suit = c => Math.floor(c / 13), rank = c => c % 13;
  function winner(t, ld) {
    let w = 0;
    for (let i = 1; i < 4; i++) {
      const c = t[i], b = t[w];
      if ((suit(c) === trump && suit(b) !== trump) || (suit(c) === suit(b) && rank(c) > rank(b))) w = i;
    }
    return (ld + w) % 4;
  }
  function go(trick, leader, turn) {
    if (hands.every(h => h.length === 0) && trick.length === 0) return 0;
    const h = hands[turn];
    const follow = trick.length ? h.filter(c => suit(c) === suit(trick[0])) : [];
    const legal = follow.length ? follow : h;
    let best = turn % 2 === 0 ? -1 : 99;
    for (const c of legal) {
      hands[turn] = h.filter(x => x !== c);
      const t = trick.concat([c]);
      let v;
      if (t.length === 4) { const w = winner(t, leader); v = (w % 2 === 0 ? 1 : 0) + go([], w, w); }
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
  for (let k = 0; k < 60; k++) {
    newHand(W, 2000 + k, k % 2);
    const stopAt = 52 - 4 * (3 + (k % 2)) + (k % 4); // 3 or 4 tricks left, sometimes mid-trick
    playOut(W, stopAt);
    if (W.get_phase() !== 2) continue;
    const hands = [0, 1, 2, 3].map(s => out(W.hand_list(s)));
    const trick = Array.from({ length: W.get_trick_len() }, (_, i) => W.get_trick_card(i));
    const trump = out(W.contract_info())[2];
    const expect = bruteForce(hands, trick, W.get_leader(), W.get_turn(), trump);
    assert.strictEqual(W.dd_solve_current(100000), expect, `position ${k}`);
    checked++;
  }
  assert.ok(checked >= 50, 'enough endgames checked');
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

// Review values: for the last six tricks of finished hands (exact), the best card's value equals the
// tricks the mover's team ends with when everyone then plays the perfect-play line.
{
  for (let h = 0; h < 8; h++) {
    newHand(W, 4000 + h, h % 2);
    playOut(W);
    assert.strictEqual(W.get_phase(), 3);
    for (let k = 28; k < 52; k += 3) {
      const o = out(3 * W.dd_analyze(k, 100000, 0));
      const vals = [], stats = [];
      for (let i = 0; i < o.length; i += 3) { vals.push(o[i + 1]); stats.push(o[i + 2]); }
      assert.ok(stats.every(s => s === 0), 'exact late in the hand');
      W.dd_line_start(k);
      const mover = (() => { // the seat to play after k cards, from the record
        let leader = out(W.contract_info())[0], trick = [];
        const trump = out(W.contract_info())[2];
        for (let i = 0; i < k; i++) {
          trick.push(W.history_card(i));
          if (trick.length === 4) {
            let w = 0;
            for (let j = 1; j < 4; j++) {
              const c = trick[j], b = trick[w], sc = Math.floor(c / 13), sb = Math.floor(b / 13);
              if ((sc === trump && sb !== trump) || (sc === sb && c % 13 > b % 13)) w = j;
            }
            leader = (leader + w) % 4; trick = [];
          }
        }
        return (leader + trick.length) % 4;
      })();
      let left;
      do left = W.dd_line_step(100000, 0); while (left > 0);
      const t = out(3);
      assert.strictEqual(Math.max(...vals), 10 * t[mover % 2], `hand ${h} position ${k}`);
      assert.strictEqual(t[2], 0);
    }
  }
  W.dd_done();
}

// Early positions: within the page's budget every card gets a value (exact or estimated), quickly.
{
  newHand(W, 5000, 1);
  playOut(W);
  let t0 = Date.now();
  const o = out(3 * W.dd_analyze(0, 1500, 1));
  const first = Date.now() - t0;
  assert.ok(o.length >= 3);
  for (let i = 0; i < o.length; i += 3) assert.ok(o[i + 2] !== 2 && o[i + 1] >= 0 && o[i + 1] <= 130);
  t0 = Date.now();
  W.dd_line_start(0);
  let left;
  do left = W.dd_line_step(1500, 1); while (left > 0);
  const line = Date.now() - t0;
  const t = out(3);
  assert.strictEqual(t[0] + t[1], 13);
  console.log(`review speed: first card's analysis ${first} ms, whole perfect-play line ${line} ms`);
  assert.ok(first < 4000 && line < 20000, 'fast enough for the page');
  W.dd_done();
}

// Copy hand: the text replays to the same hand in a fresh engine, with the suit limit on and off.
{
  const { handText, parseHandText } = require(path.join(__dirname, '..', 'web', 'tarneeb-handtext.js'));
  for (const suitLimit of [1, 0]) {
    newHand(W, 6000 + suitLimit, suitLimit);
    playOut(W);
    const nBids = W.bid_log(), log = out(3 * nBids), suits = out(W.bid_suits());
    const rec = {
      rules: { scoring: 0, kaboot: true, suitLimit: !!suitLimit, endMade: !!suitLimit, target: 41, shuffle: 2 }, levels: ['hard', 'easy', 'normal'], scores: [12, -3],
      styles: ['steady', 'bold', 'spoiler'],
      dealer: (6000 + suitLimit) % 4,
      bids: Array.from({ length: nBids }, (_, i) => [log[3 * i], log[3 * i + 1], suits[i]]),
      trump: out(W.contract_info())[2],
      dealt: [0, 1, 2, 3].map(s => out(W.dealt_list(s))),
      hist: Array.from({ length: 52 }, (_, i) => W.history_card(i)),
    };
    const text = handText(rec);
    assert.strictEqual(text.split('\n').length, 4);
    assert.ok(text.startsWith('tarneeb1 '));
    const p = parseHandText(text);
    assert.deepStrictEqual(p, rec);
    assert.ok(text.split('\n')[0].includes(' styles=steady,bold,spoiler'));
    assert.ok(text.includes(' level=hard,easy,normal '), 'one level per bot');
    assert.deepStrictEqual(parseHandText(text.replace(' level=hard,easy,normal ', ' level=normal ')).levels, ['normal', 'normal', 'normal'], 'a single level reads as all three');
    const old = parseHandText(text.replace(' styles=steady,bold,spoiler', ''));
    assert.deepStrictEqual(old.styles, ['steady', 'steady', 'steady'], 'older text reads as all Steady');
    assert.ok(text.includes(` rules=01${suitLimit}${suitLimit} `), 'four rules digits');
    const three = parseHandText(text.replace(/ rules=(\d{3})\d /, ' rules=$1 '));
    assert.strictEqual(three.rules.endMade, false, 'a three-digit rules field reads as endMade off');
    // Replay in a fresh engine.
    const X = load(), xo = outOf(X);
    X.init(1); X.set_options(p.rules.scoring, p.rules.kaboot ? 1 : 0, p.rules.suitLimit ? 1 : 0);
    const m = new Int32Array(X.memory.buffer, X.out_ptr(), 256);
    p.dealt.forEach((h, s) => h.forEach(c => { m[c] = s; }));
    assert.strictEqual(X.load_deal(p.dealer), 1);
    for (const [s, b, su] of p.bids) assert.strictEqual(X.make_bid(s, b, su < 0 ? 0 : su), 1);
    if (X.get_phase() === 1) X.set_trump(p.trump);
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

console.log('tarneeb review: ok');
