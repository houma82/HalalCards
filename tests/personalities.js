// Personality habits: wiring, properties of each habit's proposal, and Steady being unchanged.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'leekha.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 64).slice(0, n));
const suit = c => Math.floor(c / 13), rank = c => c % 13, QS = 36, TD = 21;
const pts = c => (c === QS ? 13 : c === TD ? 10 : suit(c) === 3 ? 1 : 0);
const DANGER = new Set([QS, 37, 38, 21, 22, 23, 24, 25]);

function setup(seed, style, dials) {
  W.init(seed); W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 60, 0, 1, 1, 0.5, 0); W.set_style(s, style); }
  if (dials) W.set_style_dials(style, dials[0], dials[1]);
  W.start_hand(seed % 4);
  const packs = [0, 1, 2, 3].map(s => W.ai_pass(s));
  W.apply_passes(...packs);
}
const hand = s => new Set(out(W.hand_list(s)));
const trick = () => Array.from({ length: W.get_trick_len() }, (_, i) => W.get_trick_card(i));
function winnerIdx(t) { let w = 0; t.forEach((c, i) => { if (suit(c) === suit(t[0]) && rank(c) > rank(t[w])) w = i; }); return w; }

// Walks every decision of a few hands; calls check(seat, card, habit, t, h) whenever a habit proposes.
function walk(style, check, hands = 40) {
  let seen = 0;
  for (let k = 0; k < hands; k++) {
    setup(500 + k, style);
    while (W.get_tricks_done() < 13) {
      const seat = W.get_turn(), n = W.legal_list(seat), legal = out(n);
      const c = W.habit_card(seat), id = W.last_habit();
      if (c >= 0) {
        assert.ok(legal.includes(c), `habit ${id} proposed an illegal card`);
        check(seat, c, id, trick(), hand(seat), new Set(legal));
        seen++;
      }
      W.play(W.ai_move(seat));
    }
  }
  return seen;
}

// Steady proposes nothing and plays exactly as before: same cards with style 0 set explicitly or not.
assert.strictEqual(walk(0, () => assert.fail('Steady has no habits')), 0);

// Each style's proposals satisfy their habit's definition.
const ledSuitCards = (t, cs) => [...cs].filter(c => suit(c) === suit(t[0]));
// Proposals choose among legal cards (forced leekha rules can narrow them); voids are about the hand.
assert.ok(walk(2, (seat, c, id, t, h, L) => {
  if (id === 1) { assert.strictEqual(t.length, 0); assert.strictEqual(suit(c), 2); assert.ok(rank(c) < rank(QS)); assert.ok(!h.has(QS)); assert.strictEqual(c, Math.min(...[...h].filter(x => suit(x) === 2))); }
  else if (id === 10) { assert.strictEqual(t.length, 0); assert.strictEqual(suit(c), 1); assert.ok(rank(c) < rank(TD) && !h.has(TD)); }
  else if (id === 2) { assert.ok(t.length > 0 && t.length < 3); assert.ok(t.every(x => pts(x) === 0)); assert.strictEqual(c, [...ledSuitCards(t, L)].sort((a, b) => rank(b) - rank(a))[0]); }
  else assert.fail(`Gambler proposed habit ${id}`);
}) > 0, 'Gambler habits never applied');
assert.ok(walk(1, (seat, c, id, t, h, L) => {
  if (id === 3) { const w = t[winnerIdx(t)]; const under = ledSuitCards(t, L).filter(x => rank(x) < rank(w)); assert.strictEqual(c, Math.max(...under)); }
  else if (id === 4) { assert.ok(ledSuitCards(t, h).length === 0); const d = [...L].filter(x => DANGER.has(x)); assert.strictEqual(c, d.length ? [...d].sort((a, b) => rank(b) - rank(a))[0] : [...L].sort((a, b) => rank(b) - rank(a))[0]); }
  else assert.fail(`Careful proposed habit ${id}`);
}) > 0, 'Careful habits never applied');
assert.ok(walk(3, (seat, c, id, t, h, L) => {
  if (id === 5) { const w = winnerIdx(t); assert.strictEqual((W.get_leader() + w) % 4, seat ^ 2); assert.ok(rank(c) < rank(t[w]) && suit(c) === suit(t[0])); }
  else if (id === 6) { assert.strictEqual(t.length, 0); }
  else assert.fail(`Team player proposed habit ${id}`);
}) > 0, 'Team player habits never applied');
assert.ok(walk(4, (seat, c, id, t, h, L) => {
  const w = winnerIdx(t);
  assert.strictEqual((W.get_leader() + w) % 4, seat ^ 2, 'Lone wolf habits need the partner winning');
  if (id === 7) assert.ok(ledSuitCards(t, h).length === 0);
  else if (id === 8) { assert.ok(t.every(x => pts(x) === 0)); assert.ok(suit(c) === suit(t[0]) && rank(c) > rank(t[w])); }
  else assert.fail(`Lone wolf proposed habit ${id}`);
}) > 0, 'Lone wolf habits never applied');

// With rate 0 a style plays exactly like Steady, card for card, with the same random state.
function cards(style, dials) {
  const seq = [];
  for (let k = 0; k < 10; k++) { setup(900 + k, style, dials); while (W.get_tricks_done() < 13) { const c = W.ai_move(W.get_turn()); seq.push(c); W.play(c); } }
  return seq;
}
const steady = cards(0);
for (const style of [1, 2, 3, 4, 5]) assert.deepStrictEqual(cards(style, [3000, 0]), steady, `style ${style} at rate 0 differs from Steady`);
// With a huge tolerance and rate 1 the habits change play and are counted.
cards(2, [100000, 1000]);
assert.ok([0, 1, 2, 3].some(s => W.habit_count(s) > 0), 'no habit plays counted');

// Pass habits: the proposal is a valid pass with the habit's property.
const unpack = p => [p & 63, (p >> 8) & 63, (p >> 16) & 63];
let passHabits = 0;
for (let k = 0; k < 60; k++) for (const style of [1, 2]) {
  W.init(700 + k); W.set_options(1, 1, 1, 1); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 60, 0, 1, 1, 0.5, 0); W.set_style(s, style); }
  W.start_hand(k % 4);
  for (let s = 0; s < 4; s++) {
    const h = new Set(out(W.hand_list(s)));
    const p = W.pass_habit(s), id = W.last_habit();
    if (p < 0) continue;
    const cs = unpack(p);
    assert.ok(W.valid_pass(s, ...cs), 'pass habit proposed an invalid pass');
    if (id === 21) { assert.ok(h.has(QS) && !cs.includes(QS)); }
    else if (id === 22) { const n = cs.filter(c => DANGER.has(c)).length; assert.ok(n === Math.min(3, [...h].filter(c => DANGER.has(c)).length) || n >= 1); }
    else assert.fail(`unexpected pass habit ${id}`);
    passHabits++;
  }
}
assert.ok(passHabits > 0, 'no pass habits applied');
// Avenger passes a leekha to its grudge target when it passes to that seat.
let aven = 0;
for (let k = 0; k < 80 && !aven; k++) {
  W.init(800 + k); W.set_options(1, 1, 1, 1); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 60, 0, 1, 1, 0.5, 0); W.set_style(s, 5); W.set_memory(s, (s + 1) % 4, 0); }
  W.start_hand(k % 4);
  for (let s = 0; s < 4; s++) {
    const h = new Set(out(W.hand_list(s)));
    if (!h.has(QS) && !h.has(TD)) continue;
    const p = W.pass_habit(s);
    if (p >= 0) { assert.strictEqual(W.last_habit(), 23); assert.ok(unpack(p).some(c => c === QS || c === TD)); aven++; }
  }
}
assert.ok(aven > 0, 'Avenger never passed a leekha to its target');

// Moods: at 85 points (Nervous) a style deviates less often than at 0, on the same positions.
function habitsAt(total) {
  let n = 0;
  for (let k = 0; k < 30; k++) {
    W.init(1200 + k); W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_totals(total, total, total, total);
    for (let s = 0; s < 4; s++) { W.set_persona(s, 60, 0, 1, 1, 0.5, 0); W.set_style(s, 2); }
    W.start_hand(k % 4);
    W.apply_passes(...[0, 1, 2, 3].map(s => W.ai_pass(s)));
    while (W.get_tricks_done() < 13) W.play(W.ai_move(W.get_turn()));
    n += [0, 1, 2, 3].reduce((t, s) => t + W.habit_count(s), 0);
  }
  return n;
}
const calm = habitsAt(0), nervous = habitsAt(85);
assert.ok(nervous < 0.75 * calm, `Nervous should deviate less: ${nervous} against ${calm}`);

// queen_giver: whoever played the queen onto the taker's trick, else whoever passed it to the taker, else -1.
const cases = new Set();
for (let k = 0; k < 200 && cases.size < 3; k++) {
  W.init(1500 + k); W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) W.set_persona(s, 30, 0, 1, 1, 0.5, 0);
  W.start_hand(k % 4);
  const packs = [0, 1, 2, 3].map(s => W.ai_pass(s));
  W.apply_passes(...packs);
  let player = -1;
  while (W.get_tricks_done() < 13) { const s = W.get_turn(), c = W.ai_move(s); if (c === QS) player = s; W.play(c); }
  const taker = W.get_qs_taker(), from = (taker + 3) % 4;
  const passedToTaker = unpack(packs[from]).includes(QS);
  const want = player !== taker ? player : passedToTaker ? from : -1;
  assert.strictEqual(W.queen_giver(), want, `deal ${1500 + k}`);
  cases.add(player !== taker ? 'played' : passedToTaker ? 'passed' : 'kept');
}
assert.strictEqual(cases.size, 3, `only saw ${[...cases]}`);

console.log('personalities: all checks passed');
