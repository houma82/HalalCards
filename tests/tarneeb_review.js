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

console.log('tarneeb review: ok');
