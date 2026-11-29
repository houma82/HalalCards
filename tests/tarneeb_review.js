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

console.log('tarneeb review: ok');
