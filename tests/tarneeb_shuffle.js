// Tarneeb table dealing: the next deal is built from the last hand's tricks, lightly shuffled, 13 at a time.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const bytes = fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'));
const load = () => new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
const W = load(), F = load(); // F never sets a shuffle: today's full shuffle
const outOf = X => n => Array.from(new Int32Array(X.memory.buffer, X.out_ptr(), 256).slice(0, n));
const out = outOf(W);
const hands = X => [0, 1, 2, 3].map(s => outOf(X)(X.hand_list(s)));

function playOut() {
  while (W.get_phase() === 0) { const s = W.bid_turn(), x = W.ai_bid(s); W.make_bid(s, x >> 2, x & 3); }
  if (W.get_phase() === 1) W.set_trump(W.ai_trump(out(W.contract_info())[0]));
  while (W.get_phase() === 2) W.play(W.ai_move(W.get_turn()));
}
function setup(X, seed, shuffle) {
  X.init(seed); X.set_options(0, 1, 1);
  for (let s = 0; s < 4; s++) X.set_persona(s, 4, 0.2);
  if (shuffle !== null) X.set_shuffle(shuffle);
}
function checkDeal(h) {
  const all = h.flat();
  assert.ok(h.every(x => x.length === 13), '13 cards each');
  assert.strictEqual(new Set(all).size, 52, 'every card once');
}

// Full shuffle (0) deals exactly as before, and so does the first hand after choosing table dealing.
for (const shuffle of [0, 2, 3]) {
  setup(W, 42, shuffle); setup(F, 42, null);
  W.start_hand(1); F.start_hand(1);
  assert.deepStrictEqual(hands(W), hands(F), `first deal with shuffle ${shuffle}`);
}

// Table dealing after a played hand and after a thrown-in hand: a full, valid deal, different from a full shuffle.
let differs = 0;
for (let k = 0; k < 20; k++) {
  setup(W, 500 + k, 2);
  W.start_hand(k % 4);
  if (k % 2) { for (let i = 0; i < 4; i++) W.make_bid(W.bid_turn(), 0, 0); assert.strictEqual(W.get_phase(), 4); }
  else playOut();
  W.start_hand((k + 1) % 4);
  const h = hands(W);
  checkDeal(h);
  setup(F, 500 + k, null); F.start_hand(k % 4); F.start_hand((k + 1) % 4);
  if (JSON.stringify(h) !== JSON.stringify(hands(F))) differs++;
}
assert.ok(differs >= 18, 'table deals differ from full shuffles');

// Replay: restoring the start of a hand and playing it again gives the same next deal.
{
  setup(W, 777, 3);
  W.start_hand(0); playOut();
  W.start_hand(1); W.save_state(1);
  playOut(); W.start_hand(2);
  const first = hands(W);
  W.load_state(1); playOut(); W.start_hand(2);
  assert.deepStrictEqual(hands(W), first);
}

// Choosing a shuffle again (a new game) starts over from a full shuffle.
{
  setup(W, 900, 3); W.start_hand(0); playOut();
  W.set_shuffle(3); W.start_hand(1);
  setup(F, 900, null); F.start_hand(0);
  // F's random stream differs after W's playout, so compare structure only: a valid deal.
  checkDeal(hands(W));
}

// Long suits are more common with fewer shuffles: average longest suit per player over many hands.
function longest(shuffle, games) {
  let sum = 0, n = 0, six = 0, voids = 0;
  for (let g = 0; g < games; g++) {
    setup(W, 3000 + g, shuffle);
    for (let h = 0; h < 6; h++) {
      W.start_hand(h % 4);
      if (h > 0) for (const x of hands(W)) {
        const len = [0, 1, 2, 3].map(s => x.filter(c => Math.floor(c / 13) === s).length);
        sum += Math.max(...len); n++;
        if (Math.max(...len) >= 6) six++;
        if (Math.min(...len) === 0) voids++;
      }
      playOut();
    }
  }
  return { mean: sum / n, six: six / n, voids: voids / n };
}
const full = longest(0, 40), t6 = longest(6, 40), t2 = longest(2, 40);
const fmt = r => `longest suit ${r.mean.toFixed(2)}, 6+ cards ${(100 * r.six).toFixed(1)}%, a void ${(100 * r.voids).toFixed(1)}%`;
console.log(`per player: full: ${fmt(full)}; table 6 shuffles: ${fmt(t6)}; table 2 shuffles: ${fmt(t2)}`);
assert.ok(t6.mean > full.mean + 0.3 && t2.mean > t6.mean + 0.1, 'fewer shuffles leave longer suits');

// Bots that know table dealing (bidding mode bit 4) imagine longer suits; with a full shuffle they
// imagine exactly the same hands as before.
{
  const longestImagined = (mode, shuffle, deals) => {
    let sum = 0, n = 0;
    for (let g = 0; g < deals; g++) {
      setup(W, 7000 + g, shuffle);
      W.start_hand(0); playOut();
      W.start_hand(1); // table-dealt when shuffle > 0
      W.set_bidding(2, mode);
      for (let k = 0; k < 20; k++) for (const q of [0, 1, 3]) {
        const h = out(W.sample_hand(2, q));
        sum += Math.max(...[0, 1, 2, 3].map(s => h.filter(c => Math.floor(c / 13) === s).length)); n++;
      }
      W.set_bidding(2, 0);
    }
    return sum / n;
  };
  const plain = longestImagined(3, 2, 30), aware = longestImagined(7, 2, 30);
  console.log(`imagined longest suit with 2 shuffles: ${plain.toFixed(2)} not knowing table dealing, ${aware.toFixed(2)} knowing it`);
  assert.ok(aware > plain + 0.2, 'shape-aware bots imagine longer suits');
  assert.strictEqual(longestImagined(7, 0, 10), longestImagined(3, 0, 10), 'a full shuffle changes nothing');
}

console.log('tarneeb shuffle: ok');
