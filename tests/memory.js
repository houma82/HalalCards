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
// opts.script replays a recorded decision list instead of asking the bots; opts.onTurn(W, seat) runs
// before each card decision.
const picker = opts => { let i = 0; return f => (opts.script ? opts.script[i++] : f()); };
function playLeekha(W, seed, opts = {}) {
  const pick = picker(opts);
  W.init(seed); W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) W.set_persona(s, 30, 0, 1, 1, 0.5, 0);
  if (opts.recall !== undefined) for (let s = 0; s < 4; s++) W.set_recall(s, opts.recall[s]);
  W.start_hand(seed % 4);
  const before = [0, 1, 2, 3].map(s => list(W, W.hand_list(s)));
  const seq = [0, 1, 2, 3].map(s => pick(() => W.ai_pass(s)));
  W.apply_passes(...seq);
  if (opts.ctx) {
    const after = [0, 1, 2, 3].map(s => list(W, W.hand_list(s)));
    opts.ctx.passed = before.map((b, s) => b.filter(c => !after[s].includes(c)));
    opts.ctx.received = after.map((a, s) => a.filter(c => !before[s].includes(c)));
  }
  while (W.get_tricks_done() < 13) {
    if (opts.onTurn) opts.onTurn(W, W.get_turn());
    const c = pick(() => W.ai_move(W.get_turn()));
    seq.push(c);
    const r = W.play(c);
    if (r >= 0 && opts.onTrick) opts.onTrick(W);
  }
  return seq;
}
function playTarneeb(W, seed, opts = {}) {
  const pick = picker(opts);
  W.init(seed); W.set_options(0, 1, 1, opts.endMade ? 1 : 0); W.set_target(41); W.set_totals(0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 30, 0); W.set_bidding(s, 7); }
  if (opts.recall !== undefined) for (let s = 0; s < 4; s++) W.set_recall(s, opts.recall[s]);
  W.start_hand(seed % 4);
  const seq = [];
  while (W.get_phase() === 0) { const s = W.bid_turn(), x = pick(() => W.ai_bid(s)); seq.push(x); W.make_bid(s, x >> 2, x & 3); }
  if (W.get_phase() === 4) return seq;
  if (W.get_phase() === 1) { const t = pick(() => W.ai_trump(list(W, W.contract_info())[0])); seq.push(t); W.set_trump(t); }
  while (W.get_phase() === 2) {
    if (opts.onTurn) opts.onTurn(W, W.get_turn());
    const c = pick(() => W.ai_move(W.get_turn()));
    seq.push(c);
    const r = W.play(c);
    if (r >= 0 && opts.onTrick) opts.onTrick(W);
  }
  return seq;
}
function play400(W, seed, opts = {}) {
  const pick = picker(opts);
  W.init(seed); W.set_options(0); W.set_target(41); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 30, 0); W.set_bidding(s, 3); }
  if (opts.recall !== undefined) for (let s = 0; s < 4; s++) W.set_recall(s, opts.recall[s]);
  W.start_hand(seed % 4);
  const seq = [];
  while (W.get_phase() === 0) { const s = W.bid_turn(), x = pick(() => W.ai_bid(s)); seq.push(x); W.make_bid(s, x); }
  if (W.get_phase() === 4) return seq;
  while (W.get_phase() === 2) {
    if (opts.onTurn) opts.onTurn(W, W.get_turn());
    const c = pick(() => W.ai_move(W.get_turn()));
    seq.push(c);
    const r = W.play(c);
    if (r >= 0 && opts.onTrick) opts.onTrick(W);
  }
  return seq;
}
function playTrex(W, seed, opts = {}) {
  const pick = picker(opts);
  const k = opts.contract !== undefined ? opts.contract : seed % 6;
  W.init(seed); W.set_options(seed & 1, 1);
  for (let s = 0; s < 4; s++) W.set_persona(s, 30, 0);
  if (opts.recall !== undefined) for (let s = 0; s < 4; s++) W.set_recall(s, opts.recall[s]);
  W.start_deal(seed % 4);
  W.choose_contract(k);
  const seq = [pick(() => k)];
  if (W.get_phase() === 1) { for (let s = 0; s < 4; s++) { const m = pick(() => W.ai_double(s)); seq.push(m); W.set_doubles(s, m); } W.apply_doubles(); }
  let g = 0;
  while (W.get_phase() === 2 || W.get_phase() === 3) {
    assert(++g < 300, 'trex deal runs away');
    if (opts.onTurn && W.get_phase() === 2) opts.onTurn(W, W.get_turn());
    const c = pick(() => W.ai_move(W.get_turn()));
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

// ---------- Memory checks, per game ----------
const suit = c => Math.floor(c / 13), rank = c => c % 13;
const TREX_PEN = [[50], [10, 23, 36, 49], [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25], [], [],
  [50, 10, 23, 36, 49, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]];
const plainClass = c => (rank(c) >= 11 ? 'med' : 'fast');
const CFG = {
  leekha: {
    width: 2, inPlay: W => W.get_tricks_done() < 13,
    never: (W, c, s, ctx) => c === 21 || c === 36 || ctx.passed[s].includes(c) || ctx.received[s].includes(c),
    cls: (W, c) => plainClass(c),
    result: W => [0, 1, 2, 3].map(s => W.get_hand_pts(s)),
    resets: [W => W.start_hand(0), W => (setDeal(W), W.load_prepass(0)), W => (setDeal(W), W.load_deal(0))],
  },
  tarneeb: {
    width: 3, opts: { endMade: true }, inPlay: W => W.get_phase() === 2,
    never: () => false,
    cls: (W, c) => (suit(c) === list(W, W.contract_info())[2] ? 'slow' : plainClass(c)),
    result: W => list(W, W.hand_result()),
    resets: [W => W.start_hand(0), W => (setDeal(W), W.load_deal(0))],
  },
  four: {
    width: 3, inPlay: W => W.get_phase() === 2,
    never: () => false,
    cls: (W, c) => (suit(c) === 3 ? 'slow' : plainClass(c)),
    result: W => list(W, W.hand_result()),
    resets: [W => W.start_hand(0), W => (setDeal(W), W.load_deal(0))],
  },
  trex: {
    width: 2, inPlay: W => W.get_phase() === 2 || W.get_phase() === 3,
    never: () => false,
    cls: (W, c) => (TREX_PEN[W.get_contract()].includes(c) ? 'slow' : plainClass(c)),
    result: W => (W.deal_result(), list(W, 4)),
    infNever: W => { const d = list(W, W.doubled_list()); return d.filter((_, i) => i % 2 === 0); },
    resets: [W => W.start_deal(0), W => (setDeal(W), W.load_deal(0))],
  },
};
const ENABLED = (process.env.MEM_GAMES || 'leekha,tarneeb,four,trex').split(',');
function setDeal(W) { const o = new Int32Array(W.memory.buffer, W.out_ptr(), 52); for (let c = 0; c < 52; c++) o[c] = c % 4; }
const forgotten = (W, s) => list(W, W.forgotten_list(s));
const held = W => new Set([0, 1, 2, 3].flatMap(s => list(W, W.hand_list(s))));
const lastTrick = W => [0, 1, 2, 3].map(i => W.last_trick_card(i)).filter(c => c >= 0);
const trickNow = W => Array.from({ length: W.get_trick_len() }, (_, i) => W.get_trick_card(i));
// Trex deals: every contract, layout included; the other games ignore opts.contract.
const seedOpts = (g, seed, extra) => Object.assign({}, CFG[g].opts, g === 'trex' ? { contract: seed % 6 } : {}, extra);

for (const g of ENABLED) {
  const W = E[g], cfg = CFG[g], play = GAMES[g];
  assert.deepStrictEqual(SEEDS.map(seed => fingerprint(play(W, seed, { recall: [0, 0, 0, 0] }))), want[g], `${g}: rate 0 changed play`);

  // What can fade: only played cards, never the last trick or the game's protected cards, nothing for a
  // seat with perfect memory; forgotten inferences are about other seats only.
  let faded = 0, infFaded = 0;
  for (let seed = 100; seed < 130; seed++) {
    const ctx = {};
    play(W, seed, seedOpts(g, seed, { recall: [0, 1000, 1000, 1000], ctx, onTrick: W => {
      const h = held(W), last = new Set(lastTrick(W));
      assert.deepStrictEqual(forgotten(W, 0), [], `${g}: seat 0 has perfect memory`);
      for (let s = 1; s < 4; s++) for (const c of forgotten(W, s)) {
        faded++;
        assert(!h.has(c), `${g}: seat ${s} forgot card ${c} still in a hand`);
        assert(!last.has(c), `${g}: seat ${s} forgot card ${c} of the last trick`);
        assert(!cfg.never(W, c, s, ctx), `${g}: seat ${s} forgot protected card ${c}`);
      }
      for (let s = 0; s < 4; s++) assert.deepStrictEqual(list(W, W.forgotten_inf(s, s)), [], `${g}: no inference about oneself`);
      const keep = cfg.infNever ? cfg.infNever(W) : [];
      for (let s = 0; s < 4; s++) for (let t = 0; t < 4; t++) {
        const fi = list(W, W.forgotten_inf(s, t));
        infFaded += fi.length;
        for (const c of keep) assert(!fi.includes(c), `${g}: seat ${s} forgot that doubled card ${c} is not with seat ${t}`);
      }
    } }));
    if (g === 'trex' && seed % 6 === 4) for (let s = 0; s < 4; s++) assert.deepStrictEqual(forgotten(W, s), [], 'trex: nothing fades in the layout');
  }
  assert(faded > 0 && infFaded > 0, `${g}: rate 1000 forgot ${faded} cards and ${infFaded} inferences`);

  // Fading order: fast cards fade more often than medium ones, medium more often than slow ones.
  const tally = { fast: [0, 0], med: [0, 0], slow: [0, 0] };
  for (let seed = 200; seed < 400; seed++) {
    if (g === 'trex' && seed % 6 === 4) continue;
    const ctx = {};
    play(W, seed, seedOpts(g, seed, { recall: [0, 120, 120, 120], ctx, onTrick: W => {
      if (W.get_tricks_done() !== 7) return;
      const h = held(W), last = new Set(lastTrick(W));
      for (let s = 1; s < 4; s++) {
        const f = new Set(forgotten(W, s));
        for (let c = 0; c < 52; c++) {
          if (h.has(c) || last.has(c) || cfg.never(W, c, s, ctx)) continue;
          const t = tally[cfg.cls(W, c)];
          t[1]++; if (f.has(c)) t[0]++;
        }
      }
    } }));
  }
  const share = k => tally[k][0] / Math.max(1, tally[k][1]);
  if (process.env.VERBOSE) console.log(g, 'fade shares', share('fast').toFixed(3), share('med').toFixed(3), share('slow').toFixed(3));
  assert(share('fast') > 1.3 * share('med') && share('med') > 0, `${g}: fast ${share('fast')} medium ${share('med')}`);
  if (tally.slow[1] > 0) assert(share('med') > 1.3 * share('slow'), `${g}: medium ${share('med')} slow ${share('slow')}`);

  // Saved state: load_state restores memory and the random stream, so the rest of the hand replays exactly.
  for (let seed = 300; seed < 306; seed++) {
    let saved = null;
    const seq = play(W, seed, seedOpts(g, seed, { recall: [0, 600, 600, 600], onTrick: W => {
      if (saved || W.get_tricks_done() !== 4) return;
      W.save_state(5);
      saved = [0, 1, 2, 3].map(s => [forgotten(W, s), [0, 1, 2, 3].map(t => list(W, W.forgotten_inf(s, t)))]);
    } }));
    if (!saved) continue;
    W.load_state(5);
    assert.deepStrictEqual([0, 1, 2, 3].map(s => [forgotten(W, s), [0, 1, 2, 3].map(t => list(W, W.forgotten_inf(s, t)))]), saved, `${g}: load_state restores memory`);
    const rest = [];
    while (cfg.inPlay(W)) {
      const c = W.ai_move(W.get_turn());
      rest.push(c);
      if (c < 0) W.pass_turn(); else W.play(c);
    }
    const tail = seq.slice(seq.length - rest.length);
    assert.deepStrictEqual(rest, tail, `${g}: seed ${seed} replays the same cards after load_state`);
  }

  // A new or loaded deal starts with full memory.
  for (const reset of cfg.resets) {
    play(W, 600, seedOpts(g, 600, { recall: [1000, 1000, 1000, 1000], contract: 0 }));
    reset(W);
    for (let s = 0; s < 4; s++) {
      assert.deepStrictEqual(forgotten(W, s), [], `${g}: memory cleared by ${reset}`);
      for (let t = 0; t < 4; t++) assert.deepStrictEqual(list(W, W.forgotten_inf(s, t)), [], `${g}: inferences cleared by ${reset}`);
    }
  }

  // Imagined deals: true hand sizes, the seat's own hand, nothing visible or remembered as played dealt.
  let checked = 0, back = 0;
  for (let seed = 400; seed < 440; seed++) {
    play(W, seed, seedOpts(g, seed, { recall: [0, 1000, 1000, 1000], onTurn: (W, seat) => {
      if (seat === 0 || (g === 'trex' && W.get_contract() === 4)) return;
      const f = new Set(forgotten(W, seat)), h = held(W), visible = new Set([...trickNow(W), ...lastTrick(W)]);
      const mine = list(W, W.hand_list(seat)), sizes = [0, 1, 2, 3].map(t => list(W, W.hand_list(t)).length);
      assert.strictEqual(W.sample_world(seat), 52);
      const o = list(W, 52), count = [0, 0, 0, 0];
      for (let c = 0; c < 52; c++) {
        if (o[c] >= 0) count[o[c]]++;
        if (o[c] >= 0 && f.has(c)) back++;
        if (mine.includes(c)) assert.strictEqual(o[c], seat, `${g}: own card ${c}`);
        else if (o[c] === seat) assert.fail(`${g}: card ${c} dealt to the seat imagining`);
        if (visible.has(c) || (!h.has(c) && !f.has(c))) assert.strictEqual(o[c], -1, `${g}: card ${c} is known to be played`);
      }
      assert.deepStrictEqual(count, sizes, `${g}: imagined hand sizes`);
      checked++;
    } }));
  }
  assert(checked > 100, `${g}: only ${checked} imagined deals checked`);
  assert(back > checked, `${g}: forgotten cards came back into imagined hands only ${back} times`);

  // The coach (seat 0, perfect memory) sees the same whatever the other seats forget, and forgetting
  // never changes the table: the same cards give the same result.
  for (let seed = 500; seed < 508; seed++) {
    const runs = [[0, 0, 0, 0], [0, 1000, 1000, 1000]].map((recall, i, all) => {
      const got = [];
      const seq = play(W, seed, seedOpts(g, seed, { recall, script: i ? all.seq : undefined, onTurn: (W, seat) => {
        if (seat !== 0 || (g === 'trex' && W.get_contract() === 4)) return;
        W.set_seed(77);
        got.push(list(W, cfg.width * W.analyze(0, 60)));
      } }));
      if (!i) all.seq = seq;
      return [got, cfg.result(W)];
    });
    assert.deepStrictEqual(runs[1], runs[0], `${g}: seed ${seed} coach or result changed by bot memory`);
  }
  console.log(`memory: ${g} ok`);
}

module.exports = { fingerprint };
