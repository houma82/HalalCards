// The Trex computer players: every choice is legal, the coach's analysis leaves the random state alone,
// and the searching bot beats a random player on the same deals in every contract.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const file = process.argv[2] || path.join(__dirname, '..', 'web', 'trex.wasm');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(file)), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const list = (fn, ...a) => out(W[fn](...a));
let seed = 99;
const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };

// Plays the current deal to the end; chooser(seat) gives each card, or -1 to pass in the layout.
function finish(chooser) {
  let guard = 0;
  while (W.get_phase() === 2 || W.get_phase() === 3) {
    assert(++guard < 400);
    const t = W.get_turn(), lg = list('legal_list', t), c = chooser(t, lg);
    if (!lg.length) { assert.strictEqual(c, -1, 'nothing to play'); assert.strictEqual(W.pass_turn(), 1); continue; }
    assert(lg.includes(c), 'legal card');
    assert(W.play(c) !== -2);
  }
}
const bot = t => W.ai_move(t);

// ---- Every choice is legal ----
for (let k = 0; k < 360; k++) {
  W.init(300 + k); W.set_options(k & 1);
  for (let s = 0; s < 4; s++) W.set_persona(s, 8, s === 3 ? 0.2 : 0);
  const owner = k % 4, open = 1 + rand(63);
  W.set_remaining(owner, open);
  W.start_deal(owner);
  const c = W.ai_contract(owner);
  assert(open >> c & 1, 'an open contract');
  assert.strictEqual(W.choose_contract(c), 1);
  if (W.get_phase() === 1) {
    for (let s = 0; s < 4; s++) {
      const m = W.ai_double(s);
      assert.strictEqual(m & ~W.doublable(s), 0, 'doubles own cards only');
      assert.strictEqual(W.set_doubles(s, m), 1);
    }
    W.apply_doubles();
  }
  finish(bot);
  assert.strictEqual(W.get_phase(), 4);
}

// ---- One or no open contract ----
W.init(1); W.set_options(0); W.start_deal(2);
W.set_remaining(2, 1 << 3);
assert.strictEqual(W.ai_contract(2), 3);
W.set_remaining(2, 0);
assert.strictEqual(W.ai_contract(2), -1);

// ---- analyze restores the random state ----
for (let k = 0; k < 20; k++) {
  W.init(700 + k); W.set_options(0);
  for (let s = 0; s < 4; s++) W.set_persona(s, 20, 0.3);
  W.start_deal(0); W.choose_contract(k % 2 ? 4 : 3);
  for (let i = 0; i < 6 && W.get_phase() !== 4; i++) {
    const t = W.get_turn(), lg = list('legal_list', t);
    if (!lg.length) W.pass_turn(); else W.play(lg[0]);
  }
  if (W.get_phase() === 4 || !list('legal_list', W.get_turn()).length) continue;
  W.save_state(0);
  const a = W.ai_move(W.get_turn());
  W.load_state(0);
  const n = W.analyze(W.get_turn(), 30);
  assert(n >= 1);
  assert.strictEqual(W.ai_move(W.get_turn()), a, 'analyze changed the bots\' play');
}

// ---- Searching beats random play on the same deals ----
const names = ['King', 'Queens', 'Diamonds', 'Tricks', 'Trex', 'Complex'];
for (let contract = 0; contract < 6; contract++) {
  let botSum = 0, rndSum = 0;
  const DEALS = 40;
  for (let d = 0; d < DEALS; d++) {
    for (const mode of ['bot', 'random']) {
      W.init(5000 + d); W.set_options(0);
      W.set_persona(0, 60, 0);
      for (let s = 1; s < 4; s++) W.set_persona(s, 15, 0);
      const owner = d % 4;
      W.start_deal(owner); W.choose_contract(contract);
      if (W.get_phase() === 1) W.apply_doubles();
      seed = 1 + d;
      finish((t, lg) => (t === 0 && mode === 'random') ? (lg.length ? lg[rand(lg.length)] : -1) : W.ai_move(t));
      if (mode === 'bot') botSum += W.get_pts(0); else rndSum += W.get_pts(0);
    }
  }
  console.log(`  ${names[contract]}: bot ${(botSum / DEALS).toFixed(1)}, random ${(rndSum / DEALS).toFixed(1)} per deal`);
  assert(botSum > rndSum, names[contract] + ': the bot should beat random play');
}

console.log('trex_ai: all passed');
