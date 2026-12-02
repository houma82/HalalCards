// Bot memory: perfect memory plays exactly as before, what never fades, fading order, saved state,
// imagined deals and the coach. RECORD=1 rewrites the Expert fingerprints from the current engines.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const load = f => new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', f))), {}).exports;
const E = { leekha: load('leekha.wasm'), tarneeb: load('tarneeb.wasm'), four: load('400.wasm'), trex: load('trex.wasm') };
const list = (W, n) => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const FP_FILE = path.join(__dirname, 'memory-fingerprints.json');

// FNV-1a over a list of small integers.
function fingerprint(xs) {
  let h = 0x811c9dc5;
  for (const x of xs) { h ^= (x + 3) & 0xff; h = Math.imul(h, 0x01000193) >>> 0; }
  return h;
}

// Each loop plays one whole hand with every decision by the bots and returns the decisions. opts.recall
// sets every seat's forgetting rate, opts.onTrick runs after each finished trick.
function playLeekha(W, seed, opts = {}) {
  W.init(seed); W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) W.set_persona(s, 30, 0, 1, 1, 0.5, 0);
  if (opts.recall !== undefined) for (let s = 0; s < 4; s++) W.set_recall(s, opts.recall[s]);
  W.start_hand(seed % 4);
  const seq = [0, 1, 2, 3].map(s => W.ai_pass(s));
  W.apply_passes(...seq);
  while (W.get_tricks_done() < 13) {
    const c = W.ai_move(W.get_turn());
    seq.push(c);
    const r = W.play(c);
    if (r >= 0 && opts.onTrick) opts.onTrick(W);
  }
  return seq;
}
function playTarneeb(W, seed, opts = {}) {
  W.init(seed); W.set_options(0, 1, 1, opts.endMade ? 1 : 0); W.set_target(41); W.set_totals(0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 30, 0); W.set_bidding(s, 7); }
  if (opts.recall !== undefined) for (let s = 0; s < 4; s++) W.set_recall(s, opts.recall[s]);
  W.start_hand(seed % 4);
  const seq = [];
  while (W.get_phase() === 0) { const s = W.bid_turn(), x = W.ai_bid(s); seq.push(x); W.make_bid(s, x >> 2, x & 3); }
  if (W.get_phase() === 4) return seq;
  if (W.get_phase() === 1) { const t = W.ai_trump(list(W, W.contract_info())[0]); seq.push(t); W.set_trump(t); }
  while (W.get_phase() === 2) {
    const c = W.ai_move(W.get_turn());
    seq.push(c);
    const r = W.play(c);
    if (r >= 0 && opts.onTrick) opts.onTrick(W);
  }
  return seq;
}
function play400(W, seed, opts = {}) {
  W.init(seed); W.set_options(0); W.set_target(41); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 30, 0); W.set_bidding(s, 3); }
  if (opts.recall !== undefined) for (let s = 0; s < 4; s++) W.set_recall(s, opts.recall[s]);
  W.start_hand(seed % 4);
  const seq = [];
  while (W.get_phase() === 0) { const s = W.bid_turn(), x = W.ai_bid(s); seq.push(x); W.make_bid(s, x); }
  if (W.get_phase() === 4) return seq;
  while (W.get_phase() === 2) {
    const c = W.ai_move(W.get_turn());
    seq.push(c);
    const r = W.play(c);
    if (r >= 0 && opts.onTrick) opts.onTrick(W);
  }
  return seq;
}
function playTrex(W, seed, opts = {}) {
  const k = opts.contract !== undefined ? opts.contract : seed % 6;
  W.init(seed); W.set_options(seed & 1, 1);
  for (let s = 0; s < 4; s++) W.set_persona(s, 30, 0);
  if (opts.recall !== undefined) for (let s = 0; s < 4; s++) W.set_recall(s, opts.recall[s]);
  W.start_deal(seed % 4);
  W.choose_contract(k);
  const seq = [k];
  if (W.get_phase() === 1) { for (let s = 0; s < 4; s++) { const m = W.ai_double(s); seq.push(m); W.set_doubles(s, m); } W.apply_doubles(); }
  let g = 0;
  while (W.get_phase() === 2 || W.get_phase() === 3) {
    assert(++g < 300, 'trex deal runs away');
    const c = W.ai_move(W.get_turn());
    seq.push(c);
    if (c < 0) { assert.strictEqual(W.pass_turn(), 1); continue; }
    const r = W.play(c);
    assert.notStrictEqual(r, -2, 'bot card is legal');
    if (r >= 0 && W.get_phase() === 2 && opts.onTrick) opts.onTrick(W);
  }
  return seq;
}
const GAMES = { leekha: playLeekha, tarneeb: playTarneeb, four: play400, trex: playTrex };
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

// Expert fingerprints: with perfect memory (no set_recall, or every rate 0) each engine plays exactly as
// the engine did before bot memory existed.
const fps = {};
for (const g in GAMES) fps[g] = SEEDS.map(seed => fingerprint(GAMES[g](E[g], seed)));
if (process.env.RECORD) {
  fs.writeFileSync(FP_FILE, JSON.stringify(fps, null, 1) + '\n');
  console.log('memory: fingerprints recorded');
  process.exit(0);
}
const want = JSON.parse(fs.readFileSync(FP_FILE, 'utf8'));
for (const g in GAMES) assert.deepStrictEqual(fps[g], want[g], `${g}: perfect memory changed play`);
console.log('memory: expert fingerprints ok');

module.exports = { fingerprint };
