// Cross-checks the Trex engine against an independent JavaScript implementation of the rules
// (tests/trex_ref.js): every contract in both modes with random doubles and random legal play, then the
// fixed totals, each doubling case, the layout's passing and finishing, early ends, save and load.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const R = require('./trex_ref');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'trex.wasm'))), {}).exports;
const outArr = () => new Int32Array(W.memory.buffer, W.out_ptr(), 256);
const out = n => Array.from(outArr().slice(0, n));
const list = (fn, ...a) => out(W[fn](...a));
const KH = R.KH;
let seed = 777;
const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const maskCards = m => [KH, 10, 23, 36, 49].filter((c, i) => m & (1 << i));
const cardsMask = cs => cs.reduce((m, c) => m | (1 << (c === KH ? 0 : 1 + Math.floor(c / 13))), 0);
const sorted = a => [...a].sort((x, y) => x - y);

function hands() { return [0, 1, 2, 3].map(s => list('hand_list', s)); }

function compare(st, tag) {
  assert.strictEqual(W.get_turn(), st.turn, tag + ' turn');
  for (let s = 0; s < 4; s++) assert.strictEqual(W.get_pts(s), st.pts[s], tag + ' pts ' + s);
  assert.deepStrictEqual(hands(), st.hands.map(h => sorted(h)), tag + ' hands');
  if (!st.over) assert.deepStrictEqual(list('legal_list', st.turn), R.legal(st), tag + ' legal');
  if (st.contract === 4) {
    const lay = list('layout_list');
    for (let s = 0; s < 4; s++) assert.deepStrictEqual([lay[2 * s], lay[2 * s + 1]], [st.lo[s], st.hi[s]], tag + ' layout');
  } else {
    assert.strictEqual(W.get_trick_len(), st.trick.length, tag + ' trick len');
    assert.strictEqual(W.get_tricks_done(), st.tricks, tag + ' tricks');
  }
}

// Plays the deal to the end with random legal moves in both, comparing after every move.
function playOut(st, tag) {
  let guard = 0;
  while (!st.over) {
    assert(++guard < 400, tag + ' runaway');
    const lg = R.legal(st);
    if (!lg.length) {
      assert.strictEqual(W.pass_turn(), 1, tag + ' pass');
      R.pass(st);
    } else {
      assert.strictEqual(W.pass_turn(), 0, tag + ' pass refused with a playable card');
      const c = lg[rand(lg.length)];
      assert.strictEqual(W.play(c), R.play(st, c), tag + ' play result');
    }
    compare(st, tag);
  }
  assert.strictEqual(W.get_phase(), 4, tag + ' phase over');
}

// ---- Random cross-check ----
let deals = 0;
for (let k = 0; k < 3600; k++) {
  const contract = k % 6, partnership = (k >> 3) & 1, owner = (k >> 1) % 4;
  W.init(5000 + k); W.set_options(partnership);
  W.start_deal(owner);
  assert.strictEqual(W.get_phase(), 0);
  assert.strictEqual(W.get_owner(), owner);
  const h = hands();
  assert.deepStrictEqual(h.flat().sort((a, b) => a - b), [...Array(52).keys()], 'a whole deck');
  assert(h.every(x => x.length === 13));
  assert.strictEqual(W.deal_owner7(), h.findIndex(x => x.includes(44)));
  assert.strictEqual(W.play(h[owner][0]), -2, 'no play before the contract');
  assert.strictEqual(W.choose_contract(contract), 1);
  assert.strictEqual(W.choose_contract(contract), 0, 'the contract is chosen once');
  const st = R.create(h, owner, contract, partnership);
  if (contract === 0 || contract === 1 || contract === 5) {
    assert.strictEqual(W.get_phase(), 1);
    assert.strictEqual(W.play(h[owner][0]), -2, 'no play while doubling');
    for (let s = 0; s < 4; s++) {
      const d = R.doublable(st, s);
      const m = W.doublable(s);
      assert.deepStrictEqual(sorted(maskCards(m)), d, 'doublable ' + s);
      assert.strictEqual(W.set_doubles(s, 31 & ~m), (31 & ~m) ? 0 : 1, 'only own cards');
      const pick = d.filter(() => rand(2));
      assert.strictEqual(W.set_doubles(s, cardsMask(pick)), 1);
      for (const c of pick) R.double(st, s, c);
    }
    assert.strictEqual(W.apply_doubles(), 1);
    const dl = list('doubled_list');
    const pairs = []; for (let i = 0; i < dl.length; i += 2) pairs.push([dl[i], dl[i + 1]]);
    assert.deepStrictEqual(pairs.sort((a, b) => a[0] - b[0]), [...st.doubles].sort((a, b) => a[0] - b[0]), 'doubled list');
  } else {
    assert.strictEqual(W.doublable(owner), 0);
  }
  assert.strictEqual(W.get_phase(), contract === 4 ? 3 : 2);
  compare(st, 'deal ' + k);
  playOut(st, 'deal ' + k);
  assert.strictEqual(W.deal_result(), R.TOTAL[contract]);
  const res = out(4);
  assert.deepStrictEqual(res, st.pts);
  assert.strictEqual(res.reduce((a, b) => a + b, 0), R.TOTAL[contract], 'fixed total');
  if (contract === 4) {
    const fo = list('finish_order');
    assert.deepStrictEqual(fo, st.out, 'finish order');
    assert(hands()[fo[3]].length > 0, 'the last player keeps their cards');
  }
  if (contract === 0) assert(W.history_len() <= 52);
  deals++;
}

// ---- Built deals ----
// Places the fixed cards, then fills each seat to 13 with cards it may hold.
function build(fixed, allowed) {
  const at = new Array(52).fill(-1), n = [0, 0, 0, 0];
  for (const [c, s] of Object.entries(fixed)) { at[c] = s; n[s]++; }
  const free = [...Array(52).keys()].filter(c => at[c] < 0);
  const ways = c => [0, 1, 2, 3].filter(x => allowed(x, c)).length;
  free.sort((a, b) => ways(a) - ways(b) || a - b);
  for (const c of free) {
    const s = [0, 1, 2, 3].find(x => n[x] < 13 && allowed(x, c));
    assert(s !== undefined, 'cannot build card ' + c);
    at[c] = s; n[s]++;
  }
  const o = outArr();
  for (let c = 0; c < 52; c++) o[c] = at[c];
  return at;
}
const hearts = c => Math.floor(c / 13) === 3;

// King of hearts: seat 0 leads the ace of hearts; seat `holder` must play the doubled king.
function kingCase(partnership, holder, doubler) {
  W.init(1); W.set_options(partnership);
  build({ 51: 0, [KH]: holder }, (s, c) => !hearts(c) || s === 0 && s !== holder);
  assert.strictEqual(W.load_deal(0), 1);
  W.choose_contract(0);
  W.set_doubles(doubler, 1);
  W.apply_doubles();
  W.play(51);
  for (let i = 0; i < 3; i++) { const t = W.get_turn(); W.play(list('legal_list', t)[0]); }
  assert.strictEqual(W.get_phase(), 4, 'King ends when the king is taken');
  assert.strictEqual(W.get_tricks_done(), 1);
  return [0, 1, 2, 3].map(s => W.get_pts(s));
}
assert.deepStrictEqual(kingCase(0, 1, 1), [-150, 75, 0, 0], 'taken by another: double and single');
assert.deepStrictEqual(kingCase(1, 1, 1), [-150, 75, 0, 0], 'partnership, opponent takes it');
assert.deepStrictEqual(kingCase(1, 2, 2), [-75, 0, 0, 0], 'partnership, the partner takes it: single');
assert.deepStrictEqual(kingCase(0, 2, 2), [-150, 0, 75, 0], 'individual: the player across is not a partner');

// Complex: a doubled queen of diamonds doubles only its queen penalty; its diamond penalty stays single.
// Seat 0 leads the ace of diamonds; `holder` has the queen of diamonds as its only diamond and doubled it.
function complexQueen(partnership, holder) {
  W.init(5); W.set_options(partnership);
  const others = [1, 2, 3].filter(s => s !== holder);
  build({ 25: 0, 23: holder, 0: others[0], 1: others[1] },
    (s, c) => Math.floor(c / 13) !== 1 || s === 0);
  assert.strictEqual(W.load_deal(0), 1);
  W.choose_contract(5);
  W.set_doubles(holder, cardsMask([23]));
  W.apply_doubles();
  W.play(25);
  for (let i = 0; i < 3; i++) W.play(list('legal_list', W.get_turn())[0]);
  assert.strictEqual(W.get_tricks_done(), 1);
  return [0, 1, 2, 3].map(s => W.get_pts(s));
}
// Taker: trick 15, two diamonds 20, the doubled queen 50; the doubler gains the queen's 25.
assert.deepStrictEqual(complexQueen(0, 1), [-85, 25, 0, 0], 'complex: doubled queen of diamonds');
assert.deepStrictEqual(complexQueen(1, 1), [-85, 25, 0, 0], 'complex partnership: opponent doubled');
assert.deepStrictEqual(complexQueen(1, 2), [-60, 0, 0, 0], 'complex partnership: partner doubled, single');
{
  const st = R.create([[], [], [], []], 0, 5, 0);
  st.doubles.set(23, 1); R.take(st, 0, 23, 0);
  assert.deepStrictEqual(st.pts, [-60, 25, 0, 0], 'reference: doubled queen of diamonds');
}

// The doubler's side takes the doubled king in a trick an opponent led: the leader gets the bonus.
function ownKingLedBy(partnership) {
  W.init(2); W.set_options(partnership);
  build({ [KH]: 0, 39: 1 }, (s, c) => !hearts(c) || s === 1);
  W.load_deal(1); W.choose_contract(0); W.set_doubles(0, 1); W.apply_doubles();
  W.play(39);
  for (let i = 0; i < 3; i++) W.play(list('legal_list', W.get_turn())[0]);
  return [0, 1, 2, 3].map(s => W.get_pts(s));
}
assert.deepStrictEqual(ownKingLedBy(0), [-150, 75, 0, 0], 'own doubled king in a trick another player led');
assert.deepStrictEqual(ownKingLedBy(1), [-150, 75, 0, 0], 'own doubled king in a trick an opponent led');
{
  const st = R.create([[], [], [], []], 0, 0, 1);
  st.doubles.set(KH, 0); R.take(st, 2, KH, 3);
  assert.deepStrictEqual(st.pts, [0, 0, -150, 75], 'reference: the partner takes it in a trick an opponent led');
  const st2 = R.create([[], [], [], []], 0, 0, 1);
  st2.doubles.set(KH, 0); R.take(st2, 2, KH, 0);
  assert.deepStrictEqual(st2.pts, [0, 0, -75, 0], 'reference: in a trick its own side led, single');
}

// The doubler takes their own king.
{
  W.init(2); W.set_options(0);
  build({ [KH]: 0 }, (s, c) => !hearts(c) || s === 0);
  W.load_deal(0); W.choose_contract(0); W.set_doubles(0, 1); W.apply_doubles();
  W.play(KH);
  for (let i = 0; i < 3; i++) W.play(list('legal_list', W.get_turn())[0]);
  assert.deepStrictEqual([0, 1, 2, 3].map(s => W.get_pts(s)), [-75, 0, 0, 0], 'own doubled king: single');
}

// Queens: each queen doubled on its own; the deal ends once all four are taken.
{
  W.init(3); W.set_options(0);
  // Seat 1 holds three queens and doubles two; seat 0 holds the aces and leads them.
  build({ 12: 0, 25: 0, 38: 0, 10: 1, 23: 1, 36: 1, 49: 2 }, (s, c) => true);
  W.load_deal(0); W.choose_contract(1);
  assert.deepStrictEqual(sorted(maskCards(W.doublable(1))), [10, 23, 36]);
  W.set_doubles(1, cardsMask([10, 23])); W.apply_doubles();
  const st = R.create(hands(), 0, 1, 0);
  R.double(st, 1, 10); R.double(st, 1, 23);
  playOut(st, 'queens built');
  assert(st.taken.has(10) && st.taken.has(49));
  assert.strictEqual([0, 1, 2, 3].reduce((a, s) => a + W.get_pts(s), 0), -100);
}

// Layout: a seat with a playable card cannot pass; three out ends it with 50 for the last.
{
  W.init(4); W.set_options(0);
  W.start_deal(2); W.choose_contract(4);
  assert.strictEqual(W.get_turn(), 2, 'the owner plays first');
  const st = R.create(hands(), 2, 4, 0);
  playOut(st, 'layout');
  const fo = list('finish_order');
  assert.deepStrictEqual(fo.map(s => W.get_pts(s)), [200, 150, 100, 50]);
}

// Diamonds can end before the last trick.
{
  let early = 0;
  for (let k = 0; k < 200; k++) {
    W.init(9000 + k); W.set_options(0); W.start_deal(k % 4); W.choose_contract(2);
    const st = R.create(hands(), k % 4, 2, 0);
    playOut(st, 'diamonds ' + k);
    if (W.get_tricks_done() < 13) early++;
    assert.strictEqual(W.history_len(), W.get_tricks_done() * 4);
  }
  assert(early > 50, 'diamonds often end early: ' + early);
}

// History, dealt hands and load_deal rebuild the deal.
{
  W.init(11); W.set_options(1); W.start_deal(3); W.choose_contract(4);
  const dealt = [0, 1, 2, 3].map(s => list('dealt_list', s));
  const st = R.create(hands(), 3, 4, 1);
  playOut(st, 'history');
  const n = W.history_len(), hist = [];
  for (let i = 0; i < n; i++) hist.push(W.history_card(i));
  const o = outArr();
  for (let s = 0; s < 4; s++) for (const c of dealt[s]) o[c] = s;
  assert.strictEqual(W.load_deal(3), 1);
  W.choose_contract(4);
  for (const c of hist) { if (c === 52) assert.strictEqual(W.pass_turn(), 1); else assert(W.play(c) >= 0); }
  assert.deepStrictEqual([0, 1, 2, 3].map(s => W.get_pts(s)), st.pts, 'replayed history gives the same result');
}

// Save and load mid-deal, random state included.
{
  W.init(12); W.set_options(0); W.start_deal(1); W.choose_contract(3);
  for (let i = 0; i < 9; i++) W.play(list('legal_list', W.get_turn())[0]);
  W.save_state(5);
  const snap = JSON.stringify([hands(), W.get_turn(), W.get_trick_len(), [0, 1, 2, 3].map(s => W.get_pts(s))]);
  for (let i = 0; i < 20; i++) W.play(list('legal_list', W.get_turn())[0]);
  assert.strictEqual(W.load_state(5), 1);
  assert.strictEqual(JSON.stringify([hands(), W.get_turn(), W.get_trick_len(), [0, 1, 2, 3].map(s => W.get_pts(s))]), snap);
  assert.strictEqual(W.load_state(40), 0, 'slot out of range');
  assert.strictEqual(W.load_state(6), 0, 'empty slot');
}

// load_deal refuses a deal that is not 13 each.
{
  const o = outArr();
  for (let c = 0; c < 52; c++) o[c] = c < 14 ? 0 : 1 + (c % 3);
  assert.strictEqual(W.load_deal(0), 0);
  for (let c = 0; c < 52; c++) o[c] = c % 4;
  o[0] = 7;
  assert.strictEqual(W.load_deal(0), 0);
}

// start_deal(-1): the first deal of a game is owned by whoever holds the 7 of hearts.
for (let k = 0; k < 40; k++) {
  W.init(20 + k); W.start_deal(-1);
  const h7 = hands().findIndex(x => x.includes(44));
  assert.strictEqual(W.get_owner(), h7, 'the 7 of hearts owns the first kingdom');
  W.choose_contract(3);
  assert.strictEqual(W.get_turn(), h7, 'and plays first');
}

// Bad arguments do nothing.
{
  W.init(13); W.set_options(0); W.start_deal(0);
  assert.strictEqual(W.choose_contract(6), 0);
  assert.strictEqual(W.choose_contract(-1), 0);
  assert.strictEqual(W.get_phase(), 0);
  W.choose_contract(3);
  assert.strictEqual(W.play(60), -2);
  assert.strictEqual(W.play(-1), -2);
}

{ // Redeal on 2s: four 2s, or three 2s and the 3 of the fourth suit, when Trex is chosen.
  const two = s => s * 13, three = s => s * 13 + 1;
  const dealWith = cards => { // seat 1 gets `cards`, the rest is filled in order
    const o = new Int32Array(W.memory.buffer, W.out_ptr(), 52), cnt = [0, 0, 0, 0];
    o.fill(-1);
    for (const c of cards) { o[c] = 1; cnt[1]++; }
    let s = 0;
    for (let c = 0; c < 52; c++) if (o[c] < 0) { while (cnt[s] >= 13) s++; o[c] = s; cnt[s]++; }
  };
  const tryIt = (cards, on) => { W.init(9); W.set_options(1, on); dealWith(cards); W.load_deal(2); W.choose_contract(4); return W.get_phase(); };
  const fill = n => [5, 6, 7, 8, 9, 18, 19, 20, 31, 32, 33, 44, 45].slice(0, n);
  assert.strictEqual(tryIt([two(0), two(1), two(2), two(3), ...fill(9)], 1), 5, 'four 2s redeal');
  assert.strictEqual(W.redeal_holder(), 1);
  assert.strictEqual(tryIt([two(0), two(1), two(2), three(3), ...fill(9)], 1), 5, 'three 2s and the 3 of the fourth suit');
  assert.strictEqual(tryIt([two(0), two(1), two(2), three(2), ...fill(9)], 1), 3, 'three 2s and another 3: no redeal');
  assert.strictEqual(tryIt([two(0), two(1), two(2), two(3), ...fill(9)], 0), 3, 'rule off');
  tryIt([two(0), two(1), two(2), two(3), ...fill(9)], 1);
  W.start_deal(W.get_owner());
  assert.strictEqual(W.get_owner(), 2, 'the owner deals again and keeps the kingdom');
  assert.strictEqual(W.get_phase(), 0);
  assert.strictEqual(W.redeal_holder(), -1);
  // a contract other than Trex never redeals
  W.init(9); W.set_options(1, 1); dealWith([two(0), two(1), two(2), two(3), ...fill(9)]); W.load_deal(2); W.choose_contract(3);
  assert.strictEqual(W.get_phase(), 2);
  console.log('trex redeal ok');
}

console.log('trex_rules: all passed (' + deals + ' random deals)');
