// The card-location network (Expert): its inputs and targets against the rules written out here, the engine's
// guesses against src/belief_weights.h, deals drawn from the guesses keeping to what is known, and bad arguments.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'leekha.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 64).slice(0, n));
const suit = c => Math.floor(c / 13), rank = c => c % 13, QS = 36, TD = 21;
const pts = c => (c === QS ? 13 : c === TD ? 10 : suit(c) === 3 ? 1 : 0);
W.init(1);
const BN = W.belief_inputs(), REC = W.belief_record();
assert.strictEqual(REC, BN + 107);
const SCALE = new Float32Array(W.memory.buffer, W.belief_scale_ptr(), BN).slice();

// The header as plain arrays.
function loadNet() {
  let code = fs.readFileSync(path.join(__dirname, '..', 'src', 'belief_weights.h'), 'utf8').replace(/\/\/.*$/gm, '');
  code = code.replace(/static const int (\w+) = (\d+), (\w+) = (\d+);/, 'H.$1 = $2; H.$3 = $4;')
    .replace(/static const float (\w+)(\[\d+\])+ = /g, 'H.$1 = ').replace(/([\d.])f\b/g, '$1').replace(/\{/g, '[').replace(/\}/g, ']');
  const H = {};
  new Function('H', code)(H);
  return H;
}
const NET = loadNet();
function netScores(x) {
  const a = NET.BB1.slice();
  for (let i = 0; i < BN; i++) if (x[i]) for (let j = 0; j < NET.BH1; j++) a[j] += x[i] * SCALE[i] * NET.BW1[i][j];
  const b = NET.BB2.slice();
  for (let k = 0; k < NET.BH2; k++) { for (let j = 0; j < NET.BH1; j++) b[k] += Math.max(0, a[j]) * NET.BW2[j][k]; }
  return NET.BB3.map((v, o) => { for (let k = 0; k < NET.BH2; k++) v += Math.max(0, b[k]) * NET.BW3[k][o]; return v; });
}

const trick = () => Array.from({ length: W.get_trick_len() }, (_, i) => W.get_trick_card(i));
const winIdx = t => { let w = 0; t.forEach((c, i) => { if (suit(c) === suit(t[0]) && rank(c) > rank(t[w])) w = i; }); return w; };
function newHist() {
  const z = () => [0, 1, 2, 3].map(() => [0, 0, 0, 0]);
  return { lead: z(), disc: z(), over: z(), duck: z(), top: z(), won: [0, 0, 0, 0], discPts: [0, 0, 0, 0], lastLead: [-1, -1, -1, -1] };
}
function note(h, p, c, t, leader) {
  const s = suit(c), r = rank(c);
  if (!t.length) { h.lead[p][s]++; h.lastLead[p] = s; }
  else if (s !== suit(t[0])) { h.disc[p][s]++; if (pts(c)) h.discPts[p] = 1; }
  else if (r > rank(t[winIdx(t)])) h.over[p][s]++;
  else h.duck[p][s]++;
  h.top[p][s] = Math.max(h.top[p][s], r + 1);
  if (t.length === 3) h.won[(leader + winIdx([...t, c])) % 4]++;
}
// What a play proves the player does not hold (all optional rules on).
function infer(ex, p, c, t) {
  if (!t.length) return;
  const led = suit(t[0]), win = t[winIdx(t)];
  if (suit(c) !== led) {
    for (let r = 0; r < 13; r++) ex[p].add(led * 13 + r);
    if (c !== QS && c !== TD) { ex[p].add(QS); ex[p].add(TD); } else if (c === TD) ex[p].add(QS);
  } else {
    if (led === 2 && rank(win) > rank(QS) && c !== QS) ex[p].add(QS);
    if (led === 1 && rank(win) > rank(TD) && c !== TD) ex[p].add(TD);
    if ((t.includes(QS) || t.includes(TD)) && rank(c) > rank(win)) for (let r = 0; r < rank(win); r++) ex[p].add(suit(win) * 13 + r);
  }
}
// Seat me's inputs and targets, as the engine should build them.
function expected(g, me) {
  const x = new Array(BN).fill(0), rel = s => (s - me + 4) % 4;
  for (const c of g.hand[me]) x[c] = 1;
  for (let s = 0; s < 4; s++) for (const c of g.by[s]) x[52 + rel(s) * 52 + c] = 1;
  for (const c of g.passed[me]) x[260 + c] = 1;
  for (const c of g.passed[(me + 3) % 4]) x[312 + c] = 1;
  for (let r = 1; r < 4; r++) for (const c of g.ex[(me + r) % 4]) x[364 + (r - 1) * 52 + c] = 1;
  if (g.trick.length) x[520 + rel(g.leader)] = 1;
  for (let r = 1; r < 4; r++) x[524 + r - 1] = g.hand[(me + r) % 4].size;
  for (let r = 0; r < 4; r++) {
    const s = (me + r) % 4, h = g.h;
    for (let k = 0; k < 4; k++) {
      const o = 527 + (r * 4 + k) * 5;
      x[o] = h.lead[s][k]; x[o + 1] = h.disc[s][k]; x[o + 2] = h.over[s][k]; x[o + 3] = h.duck[s][k]; x[o + 4] = h.top[s][k];
    }
    x[607 + r] = h.won[s]; x[611 + r] = h.discPts[s];
    if (h.lastLead[s] >= 0) x[615 + r * 4 + h.lastLead[s]] = 1;
    x[631 + r] = g.pts[s];
  }
  x[635] = g.tricks;
  const right = (me + 1) % 4, need = [0, 0, 0, 0], who = new Array(52).fill(0), may = new Array(52).fill(0);
  for (let s = 0; s < 4; s++) if (s !== me) need[s] = g.hand[s].size;
  for (const c of g.passed[me]) if (g.hand[right].has(c)) need[right]--;
  for (let c = 0; c < 52; c++) {
    if (g.played.has(c) || g.hand[me].has(c) || g.passed[me].includes(c)) continue;
    for (let r = 1; r < 4; r++) {
      const s = (me + r) % 4;
      if (g.hand[s].has(c)) who[c] = r;
      if (need[s] > 0 && !g.ex[s].has(c)) may[c] |= 1 << (r - 1);
    }
  }
  return { x, who, may, need: [1, 2, 3].map(r => need[(me + r) % 4]) };
}

function setup(seed) {
  W.init(seed); W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 60, 0, 1, 1, 0.5, 0); W.set_belief(s, 0); W.set_reader(s, 0); }
  W.start_hand(seed % 4);
  const packs = [0, 1, 2, 3].map(s => W.ai_pass(s));
  W.apply_passes(...packs);
  const g = { hand: [], by: [0, 1, 2, 3].map(() => new Set()), ex: [0, 1, 2, 3].map(() => new Set()), played: new Set(), h: newHist(),
    passed: packs.map(p => [p & 63, (p >> 8) & 63, (p >> 16) & 63]), pts: [0, 0, 0, 0], tricks: 0, trick: [], leader: 0 };
  for (let s = 0; s < 4; s++) g.hand[s] = new Set(out(W.hand_list(s)));
  return g;
}
function step(g, card) {
  const p = W.get_turn(), t = trick(), leader = W.get_leader();
  infer(g.ex, p, card, t);
  note(g.h, p, card, t, leader);
  g.hand[p].delete(card); g.by[p].add(card); g.played.add(card);
  W.play(card);
  if (t.length === 3) {
    const w = (leader + winIdx([...t, card])) % 4;
    for (const c of [...t, card]) g.pts[w] += pts(c);
    g.tricks++;
  }
  g.trick = trick(); g.leader = W.get_leader();
}

// 1. Inputs and targets of every decision with a choice, and the engine's guesses against the header.
let decisions = 0, guesses = 0;
for (let k = 0; k < 6; k++) {
  const g = setup(700 + k), want = [];
  g.leader = W.get_leader();
  while (W.get_tricks_done() < 13) {
    const p = W.get_turn();
    if (W.legal_list(p) > 1) {
      const e = expected(g, p);
      want.push(e);
      if (want.length % 7 === 3) {
        // The guesses: the network's scores plus the log of the hand sizes, softmax over the seats that may hold the card.
        W.belief_marginals(p, 0, 0, 1000);
        const got = Array.from(new Int32Array(W.memory.buffer, W.belief_out_ptr(), 208));
        const sc = netScores(e.x);
        for (let c = 0; c < 52; c++) {
          const l = [1, 2, 3].map(r => (e.who[c] && e.may[c] & (1 << (r - 1)) ? sc[c * 3 + r - 1] + Math.log(e.need[r - 1]) : null));
          const z = l.reduce((a, v) => (v === null ? a : a + Math.exp(v)), 0);
          for (let r = 1; r < 4; r++) {
            const s = (p + r) % 4, w = l[r - 1] !== null ? Math.exp(l[r - 1]) / z : 0;
            assert.ok(Math.abs(got[c * 4 + s] / 1e6 - w) < 2e-4, `card ${c} seat ${s}: ${got[c * 4 + s] / 1e6} against ${w}`);
            guesses++;
          }
        }
      }
    }
    step(g, W.ai_move(p));
  }
  const nd = W.belief_decisions();
  assert.strictEqual(nd, want.length, 'one record per decision with a choice');
  const D = new Uint8Array(W.memory.buffer, W.belief_data_ptr(), nd * REC);
  want.forEach((e, i) => {
    const o = i * REC;
    for (let j = 0; j < BN; j++) assert.strictEqual(D[o + j], e.x[j], `decision ${i} input ${j}`);
    for (let c = 0; c < 52; c++) {
      assert.strictEqual(D[o + BN + c], e.who[c], `decision ${i} card ${c} holder`);
      assert.strictEqual(D[o + BN + 52 + c], e.may[c], `decision ${i} card ${c} possible seats`);
    }
    assert.deepStrictEqual(Array.from(D.slice(o + BN + 104, o + BN + 107)), e.need, `decision ${i} hand sizes`);
  });
  decisions += nd;
}
console.log(`inputs and targets of ${decisions} decisions and ${guesses} guesses match`);

// 2. Deals drawn from the guesses keep to what is known (hand sizes, voids, the cards passed) and follow the guesses.
{
  const g = setup(41);
  for (let i = 0; i < 17; i++) step(g, W.ai_move(W.get_turn()));
  const me = W.get_turn(), e = expected(g, me);
  W.belief_marginals(me, 0, 0, 1000);
  const net = Array.from(new Int32Array(W.memory.buffer, W.belief_out_ptr(), 208));
  W.belief_marginals(me, 3, 4000, 1000);
  const deals = Array.from(new Int32Array(W.memory.buffer, W.belief_out_ptr(), 208));
  const right = (me + 1) % 4;
  let diff = 0, n = 0;
  for (let s = 0; s < 4; s++) {
    if (s === me) continue;
    let held = 0;
    for (let c = 0; c < 52; c++) held += deals[c * 4 + s];
    assert.ok(Math.abs(held / 1e6 - g.hand[s].size) < 1e-3, `seat ${s} holds ${held / 1e6} cards, not ${g.hand[s].size}`);
    for (const c of g.ex[s]) if (!g.played.has(c)) assert.strictEqual(deals[c * 4 + s], 0, `seat ${s} was given card ${c} it cannot hold`);
  }
  for (const c of g.passed[me]) if (!g.played.has(c)) assert.strictEqual(deals[c * 4 + right], 1e6, `passed card ${c} stays with seat ${right}`);
  for (let c = 0; c < 52; c++) if (e.who[c] && (e.may[c] & (e.may[c] - 1))) for (let s = 0; s < 4; s++) { diff += Math.abs(deals[c * 4 + s] - net[c * 4 + s]) / 1e6; n++; }
  assert.ok(diff / n < 0.03, `deals follow the guesses (mean difference ${(diff / n).toFixed(4)})`);
  console.log(`deals keep to what is known; mean difference from the guesses ${(diff / n).toFixed(4)}`);
}

// 3. Bad arguments are ignored, and a believing bot still plays legal cards.
{
  W.init(5);
  W.set_belief(-1, 1000); W.set_belief(4, 1000); W.set_belief(1, -3);
  const g = setup(52);
  for (let s = 1; s < 4; s++) W.set_belief(s, 1000);
  while (W.get_tricks_done() < 13) {
    const p = W.get_turn(), legal = out(W.legal_list(p)), c = W.ai_move(p);
    assert.ok(legal.includes(c), `seat ${p} played a legal card`);
    step(g, c);
  }
  console.log('bad arguments ignored; believing bots play legal cards');
}
console.log('leekha_belief: passed');
