// Shows what one bot forgets during a hand: node scripts/memory_show.js <leekha|tarneeb|400|trex> <rate> [seed] [seat]
// The seat (default 1) plays at the given forgetting rate (per mille); the others remember everything.
// After each trick it prints the trick and the cards the seat has forgotten so far, by class, and its forgotten voids.
'use strict';
const fs = require('fs');
const path = require('path');

const [game, rateArg, seedArg, seatArg] = process.argv.slice(2);
const FILES = { leekha: 'leekha.wasm', tarneeb: 'tarneeb.wasm', 400: '400.wasm', trex: 'trex.wasm' };
if (!FILES[game] || !Number.isFinite(Number(rateArg))) {
  console.error('usage: node scripts/memory_show.js <leekha|tarneeb|400|trex> <rate per mille> [seed] [seat]');
  process.exit(1);
}
const rate = Number(rateArg), seed = Number(seedArg || 1), me = Number(seatArg || 1);
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', FILES[game]))), {}).exports;
const list = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));

const COLORS = 'gybr', SUITS = ['clubs', 'diamonds', 'spades', 'hearts'];
const card = c => COLORS[Math.floor(c / 13)] + (c % 13 === 12 ? 1 : c % 13 + 2);
const TREX_PEN = [[50], [10, 23, 36, 49], [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25], [], [],
  [50, 10, 23, 36, 49, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]];
const TREX_NAMES = ['King of hearts', 'Queens', 'Diamonds', 'Tricks', 'Trex', 'Complex'];
let slow = () => false, note = '';

W.init(seed);
if (game === 'leekha') {
  W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) W.set_persona(s, 60, 0, 1, 1, 0.5, 0);
} else if (game === 'tarneeb') {
  W.set_options(0, 1, 1, 0); W.set_target(41); W.set_totals(0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 60, 0); W.set_bidding(s, 7); }
} else if (game === '400') {
  W.set_options(0); W.set_target(41); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 60, 0); W.set_bidding(s, 3); }
} else {
  W.set_options(1, 1);
  for (let s = 0; s < 4; s++) W.set_persona(s, 60, 0);
}
W.set_recall(me, rate);

if (game === 'leekha') {
  W.start_hand(seed % 4);
  W.apply_passes(...[0, 1, 2, 3].map(s => W.ai_pass(s)));
  note = 'leekhas and passed or received cards never fade';
} else if (game === 'tarneeb' || game === '400') {
  W.start_hand(seed % 4);
  while (W.get_phase() === 0) {
    const s = W.bid_turn(), x = W.ai_bid(s);
    if (game === 'tarneeb') W.make_bid(s, x >> 2, x & 3); else W.make_bid(s, x);
  }
  if (W.get_phase() === 1) W.set_trump(W.ai_trump(list(W.contract_info())[0]));
  if (W.get_phase() === 4) { console.log('thrown in, try another seed'); process.exit(0); }
  const trump = game === '400' ? 3 : list(W.contract_info())[2];
  slow = c => Math.floor(c / 13) === trump;
  note = `slow class: ${SUITS[trump]} (trumps)`;
} else {
  const k = seed % 6 === 4 ? 3 : seed % 6;  // the layout never fades, so show a trick contract
  W.start_deal(seed % 4);
  W.choose_contract(k);
  if (W.get_phase() === 1) { for (let s = 0; s < 4; s++) W.set_doubles(s, W.ai_double(s)); W.apply_doubles(); }
  slow = c => TREX_PEN[k].includes(c);
  note = `${TREX_NAMES[k]}; slow class: ${TREX_PEN[k].length ? 'its penalty cards' : 'none'}`;
}

console.log(`${game}, seed ${seed}, seat ${me} forgets at ${rate} per mille; ${note}`);
const playing = () => (game === 'leekha' ? W.get_tricks_done() < 13 : W.get_phase() === 2);
let shown = '';
while (playing()) {
  const t = W.get_turn(), c = W.ai_move(t);
  if (W.play(c) < 0) continue;
  const trick = [0, 1, 2, 3].map(i => W.last_trick_card(i)).filter(x => x >= 0).map(card).join(' ');
  const gone = list(W.forgotten_list(me));
  const by = { slow: [], high: [], small: [] };
  for (const x of gone) by[slow(x) ? 'slow' : x % 13 >= 11 ? 'high' : 'small'].push(card(x));
  const voids = [];
  for (let s = 0; s < 4; s++) {
    if (s === me) continue;
    const n = W.forgotten_inf(me, s);
    if (n === 0) continue;
    const cs = list(n), parts = [];
    for (let u = 0; u < 4; u++) {
      const inSuit = cs.filter(x => Math.floor(x / 13) === u);
      if (inSuit.length === 13) parts.push(`void in ${SUITS[u]}`); else parts.push(...inSuit.map(card));
    }
    voids.push(`seat ${s}: ${parts.join(' ')}`);
  }
  const line = `small ${by.small.join(' ') || '-'} | high ${by.high.join(' ') || '-'} | slow ${by.slow.join(' ') || '-'}` +
    (voids.length ? ` | inferences ${voids.join('; ')}` : '');
  console.log(`trick ${String(W.get_tricks_done()).padStart(2)}: ${trick.padEnd(15)} forgot ${line === shown ? '(same)' : line}`);
  shown = line;
}
