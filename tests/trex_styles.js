// Trex bot styles: Steady and every style at rate 0 play exactly like a bot with no style; each style's
// habit shows at its dials; the partnership styles stay quiet in individual mode; the coach's exports
// ignore styles; and the style is part of the saved state.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const mod = new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'trex.wasm')));
const make = () => new WebAssembly.Instance(mod, {}).exports;
const A = make(), B = make();
const list = (W, n) => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));

// Plays one deal of contract k with every decision by the bots; returns the history and doubles.
function playDeal(W, seed, k, part, style, rate) {
  W.init(seed); W.set_options(part);
  for (let s = 0; s < 4; s++) W.set_persona(s, 20, 0.05);
  for (let s = 0; s < 4; s++) if (style !== null) { W.set_style(s, style); if (rate !== null) W.set_style_dials(s, 3, 5, rate); }
  W.start_deal(seed % 4);
  W.choose_contract(k);
  if (W.get_phase() === 1) { for (let s = 0; s < 4; s++) W.set_doubles(s, W.ai_double(s)); W.apply_doubles(); }
  let g = 0;
  while (W.get_phase() === 2 || W.get_phase() === 3) {
    assert(++g < 300);
    const t = W.get_turn(), c = W.ai_move(t);
    if (c < 0) assert.strictEqual(W.pass_turn(), 1); else assert.notStrictEqual(W.play(c), -2, 'a habit card is legal');
  }
  return list(W, W.history_list()).join() + '|' + list(W, W.doubled_list()).join();
}

// (a) Steady, and every style at rate 0, play card for card like a bot with no style.
for (let k = 0; k < 6; k++) {
  for (let d = 0; d < 40; d++) {
    const seed = 1000 * k + d, part = d & 1;
    const plain = playDeal(A, seed, k, part, null, null);
    assert.strictEqual(playDeal(B, seed, k, part, 0, null), plain, `Steady, contract ${k} deal ${d}`);
    const style = 1 + (d % 4);
    assert.strictEqual(playDeal(B, seed, k, part, style, 0), plain, `style ${style} at rate 0, contract ${k} deal ${d}`);
  }
}

// (b) Each style at its own dials shows its habit; (c) Team player and Lone wolf never do in individual mode.
for (let style = 1; style <= 4; style++) {
  for (const part of [1, 0]) {
    let habits = 0;
    for (let d = 0; d < 60; d++) {
      playDeal(B, 50000 + d, d % 6, part, style, null);
      for (let s = 0; s < 4; s++) habits += B.habit_count(s);
    }
    if (part === 0 && style >= 3) assert.strictEqual(habits, 0, `style ${style} has no partner in individual mode`);
    else assert(habits > 0, `style ${style} (partnership ${part}) shows its habit: ${habits}`);
  }
}

// (d) The coach's exports give the same values with or without a style on the seat.
for (let d = 0; d < 12; d++) {
  const k = [0, 1, 5][d % 3];
  const prep = (W, style) => {
    W.init(7000 + d); W.set_options(d & 1); W.set_persona(0, 30, 0); W.start_deal(0);
    if (style) { W.set_style(0, style); W.set_style_dials(0, 50, 50, 1); }
  };
  prep(A, 0); prep(B, 1 + (d % 4));
  A.set_remaining(0, 31); B.set_remaining(0, 31);
  assert.deepStrictEqual(list(B, B.contract_analyze(0, 30)), list(A, A.contract_analyze(0, 30)), 'contract_analyze');
  A.choose_contract(k); B.choose_contract(k);
  assert.deepStrictEqual(list(B, B.double_analyze(0, 30)), list(A, A.double_analyze(0, 30)), 'double_analyze');
  A.apply_doubles(); B.apply_doubles();
  for (let i = 0; i < 6; i++) { const t = A.get_turn(), c = list(A, A.legal_list(t))[0]; A.play(c); B.play(c); }
  const t = A.get_turn();
  assert.deepStrictEqual(list(B, 2 * B.analyze(t, 30)), list(A, 2 * A.analyze(t, 30)), 'analyze');
}

// (e) Saved with the state; ids out of range read as Steady.
B.init(1); B.set_style(1, 2); B.save_state(3); B.set_style(1, 0);
B.load_state(3);
assert.strictEqual(B.get_style(1), 2, 'load_state restores the style');
B.set_style(2, 9); assert.strictEqual(B.get_style(2), 0);
B.set_style(2, -1); assert.strictEqual(B.get_style(2), 0);
B.init(2); assert.strictEqual(B.get_style(1), 0, 'init clears styles');
// (f) Moods in partnership read the team totals as the page sends them (the team's total in both partners'
// seats): 100 behind is not the "more than 150 behind" mood, 200 behind is. At rate 0.0001 a habit almost
// never fires without the mood, and the mood's +0.1 makes it fire often.
function moodHabits(totals) {
  let n = 0;
  for (let d = 0; d < 30; d++) {
    B.init(80000 + d); B.set_options(1);
    for (let s = 0; s < 4; s++) { B.set_persona(s, 20, 0.05); B.set_style(s, 1); B.set_style_dials(s, 3, 0, 0.0001); }
    B.set_totals(...totals); B.set_kingdoms_left(3);
    B.start_deal(d % 4); B.choose_contract([1, 2, 3][d % 3]);
    if (B.get_phase() === 1) { for (let s = 0; s < 4; s++) B.set_doubles(s, 0); B.apply_doubles(); }
    while (B.get_phase() === 2) { const t = B.get_turn(); B.play(B.ai_move(t)); }
    for (let s = 0; s < 4; s++) n += B.habit_count(s);
  }
  return n;
}
assert(moodHabits([-200, 0, -200, 0]) > 5, 'a team 200 behind is in the behind mood');
assert.strictEqual(moodHabits([-100, 0, -100, 0]), 0, 'a team 100 behind is not in the behind mood');
console.log('trex_styles: all passed');
