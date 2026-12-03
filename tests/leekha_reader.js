// The Expert reader: the network's inputs against the rules written out here, the engine's network against
// src/read_weights.h, and readers that are off or belong to other seats changing nothing.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'leekha.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 64).slice(0, n));
const suit = c => Math.floor(c / 13), rank = c => c % 13, QS = 36, TD = 21;
const pts = c => (c === QS ? 13 : c === TD ? 10 : suit(c) === 3 ? 1 : 0);
const NF = W.feat_count(), NI = W.read_inputs();
assert.strictEqual(NI, NF + 13);

function setup(seed, partnership, sims = 60) {
  W.init(seed); W.set_options(partnership, 1, 1, 1); W.set_solver(0, 200); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, sims, 0, 1, 1, 0.5, 0); W.set_reader(s, 0); }
  W.start_hand(seed % 4);
  const packs = [0, 1, 2, 3].map(s => W.ai_pass(s));
  W.apply_passes(...packs);
}
const trick = () => Array.from({ length: W.get_trick_len() }, (_, i) => W.get_trick_card(i));
const winIdx = t => { let w = 0; t.forEach((c, i) => { if (suit(c) === suit(t[0]) && rank(c) > rank(t[w])) w = i; }); return w; };

// Each seat's public history, as the engine should keep it.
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
function histInputs(h, p, c, partnership, situation) {
  const s = suit(c), partner = (p + 2) % 4;
  let others = 0;
  for (let o = 0; o < 4; o++) if (o !== p && !(partnership && o === partner)) others += h.lead[o][s];
  return [h.lead[p][s] / 3, partnership ? h.lead[partner][s] / 3 : 0, others / 3, h.lastLead[p] === s ? 1 : 0, h.disc[p][s] / 3,
    h.over[p][s] / 3, h.duck[p][s] / 3, h.top[p][s] / 13, h.won[p] / 13, h.discPts[p], situation === 0 ? 1 : 0, situation === 1 ? 1 : 0, situation === 2 ? 1 : 0];
}

// 1. Inputs: the recorded hand's decisions match the live card features plus the history written out above.
let decisions = 0;
for (const partnership of [1, 0]) {
  for (let k = 0; k < 6; k++) {
    setup(900 + k, partnership);
    const want = [], h = newHist();
    while (W.get_tricks_done() < 13) {
      const p = W.get_turn(), legal = out(W.legal_list(p)), t = trick(), leader = W.get_leader();
      const card = W.ai_move(p);
      if (legal.length > 1) {
        const rows = legal.map(c => {
          const sit = W.card_features(p, c);
          const f = Array.from(new Float32Array(W.memory.buffer, W.feat_ptr(), NF));
          return f.concat(histInputs(h, p, c, partnership, sit));
        });
        want.push({ p, n: legal.length, ai: legal.indexOf(card), rows, sit: W.card_features(p, card) });
      }
      note(h, p, card, t, leader);
      W.play(card);
    }
    const nd = W.read_decisions();
    assert.strictEqual(nd, want.length, 'one record per decision with a choice');
    const meta = new Int32Array(W.memory.buffer, W.read_meta_ptr(), 4 * nd);
    let total = 0;
    for (const d of want) total += d.n;
    const feat = new Float32Array(W.memory.buffer, W.read_feat_ptr(), total * NI);
    let row = 0;
    want.forEach((d, i) => {
      assert.deepStrictEqual([meta[4 * i], meta[4 * i + 1], meta[4 * i + 2], meta[4 * i + 3]], [d.p, d.sit, d.n, d.ai], `decision ${i}`);
      for (const r of d.rows) {
        for (let j = 0; j < NI; j++) assert.ok(Math.abs(feat[row * NI + j] - r[j]) < 1e-5, `decision ${i} input ${j}: ${feat[row * NI + j]} against ${r[j]}`);
        row++;
      }
    });
    decisions += nd;
  }
}
console.log(`reader: inputs of ${decisions} decisions match`);

// 2. The engine's network matches src/read_weights.h evaluated here.
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'read_weights.h'), 'utf8');
  const nums = name => src.slice(src.indexOf(name)).split('=')[1].split(';')[0].match(/-?\d+(\.\d+)?(e[-+]?\d+)?/g).map(Number);
  const H1 = +src.match(/RH1 = (\d+)/)[1], H2 = +src.match(/RH2 = (\d+)/)[1];
  const W1 = nums('RW1['), B1 = nums('RB1['), W2 = nums('RW2['), B2 = nums('RB2['), W3 = nums('RW3['), B3 = nums('RB3 =')[0];
  assert.strictEqual(W1.length, NI * H1); assert.strictEqual(W2.length, H1 * H2);
  const net = x => {
    const a = B1.map((b, j) => Math.max(0, b + x.reduce((v, xi, i) => v + xi * W1[i * H1 + j], 0)));
    const c = B2.map((b, k) => Math.max(0, b + a.reduce((v, aj, j) => v + aj * W2[j * H2 + k], 0)));
    return B3 + c.reduce((v, ck, k) => v + ck * W3[k], 0);
  };
  setup(950, 1);
  while (W.get_tricks_done() < 13) W.play(W.ai_move(W.get_turn()));
  const nd = W.read_decisions(), meta = new Int32Array(W.memory.buffer, W.read_meta_ptr(), 4 * nd);
  let rows = 0;
  for (let i = 0; i < nd; i++) rows += meta[4 * i + 2];
  const feat = new Float32Array(W.memory.buffer, W.read_feat_ptr(), rows * NI);
  let worst = 0;
  for (let r = 0; r < rows; r++) worst = Math.max(worst, Math.abs(W.read_score(r) / 10000 - net(Array.from(feat.slice(r * NI, (r + 1) * NI)))));
  assert.ok(worst < 2e-3, `network differs by ${worst}`);
  console.log(`reader: network matches the header on ${rows} cards`);
}

// 3. A reader turned off plays exactly as one never turned on.
function playHand(seed, readers) {
  setup(seed, 1);
  for (let s = 0; s < 4; s++) W.set_reader(s, readers[s]);
  const cards = [];
  while (W.get_tricks_done() < 13) { const c = W.ai_move(W.get_turn()); cards.push(c); W.play(c); }
  return cards;
}
for (let k = 0; k < 3; k++) {
  const plain = playHand(970 + k, [0, 0, 0, 0]);
  setup(970 + k, 1);
  for (let s = 0; s < 4; s++) { W.set_reader(s, 500); W.set_reader(s, 0); }
  const cards = [];
  while (W.get_tricks_done() < 13) { const c = W.ai_move(W.get_turn()); cards.push(c); W.play(c); }
  assert.deepStrictEqual(cards, plain, 'a reader set back to 0 is off');
}
console.log('reader: off means unchanged');

// 4. Readers belong to their seats: seats 0 and 2 choose the same card whether 1 and 3 read or not, and a reading
// seat sometimes chooses differently, which shows the reader is wired in.
{
  let same = 0, differ = 0, reads = 0;
  for (let k = 0; k < 4; k++) {
    setup(990 + k, 1, 200);
    while (W.get_tricks_done() < 13) {
      const p = W.get_turn();
      W.save_state(5);
      for (let s = 0; s < 4; s++) W.set_reader(s, s % 2 ? 500 : 0);
      const on = W.ai_move(p);
      W.load_state(5);
      for (let s = 0; s < 4; s++) W.set_reader(s, 0);
      const off = W.ai_move(p);
      W.load_state(5);
      if (p % 2 === 0) { assert.strictEqual(on, off, `seat ${p} changed by another seat's reader`); same++; }
      else if (out(W.legal_list(p)).length > 1) { reads++; if (on !== off) differ++; }
      W.play(on);
    }
  }
  assert.ok(differ > 0, 'the reader never changed a card');
  console.log(`reader: ${same} plays by other seats unchanged; the reader changed ${differ} of ${reads} choices`);
}

// 5. Bad arguments are harmless: a seat outside 0 to 3 is ignored, a negative temperature is off.
{
  const plain = playHand(1010, [0, 0, 0, 0]);
  setup(1010, 1);
  for (const s of [4, 9, -1, 1 << 30]) W.set_reader(s, 500);
  for (let s = 0; s < 4; s++) W.set_reader(s, -300 - s);
  const cards = [];
  while (W.get_tricks_done() < 13) { const c = W.ai_move(W.get_turn()); cards.push(c); W.play(c); }
  assert.deepStrictEqual(cards, plain);
  console.log('reader: bad arguments ignored');
}
// 6. The experimental options: (0, 1) is the same as never set; a pool weights more deals than it plays out (its
// effective count is at most the pool's size); a mix keeps more deals in play; bad seats are ignored.
{
  const readHand = (seed, opts) => {
    setup(seed, 1, 100);
    for (let s = 0; s < 4; s++) { W.set_reader(s, 500); if (opts) W.set_reader_opts(s, ...opts); }
    const cards = [];
    while (W.get_tricks_done() < 13) { const c = W.ai_move(W.get_turn()); cards.push(c); W.play(c); }
    return cards;
  };
  assert.deepStrictEqual(readHand(1030, [0, 1]), readHand(1030, null), 'options (0, 1) change nothing');
  for (const s of [4, -1, 99]) W.set_reader_opts(s, 500, 8);
  const ess = { plain: 0, mix: 0, pool: 0 };
  let positions = 0;
  setup(1040, 1, 100);
  while (W.get_tricks_done() < 13) {
    const p = W.get_turn();
    if (W.get_tricks_done() >= 2 && out(W.legal_list(p)).length > 1) {
      positions++;
      W.save_state(5);
      for (const [k, mix, pool] of [['plain', 0, 1], ['mix', 100, 1], ['pool', 0, 4]]) {
        W.load_state(5);
        W.set_reader(p, 500); W.set_reader_opts(p, mix, pool);
        const c = W.ai_move(p);
        assert.ok(out(W.legal_list(p)).includes(c), `${k}: an illegal card`);
        const e = W.read_ess() / 10;
        assert.ok(e >= 1 && e <= (k === 'pool' ? 400 : 100) + 1e-6, `${k}: effective count ${e}`);
        ess[k] += e;
      }
      W.load_state(5);
    }
    for (let s = 0; s < 4; s++) { W.set_reader(s, 0); W.set_reader_opts(s, 0, 1); }
    W.play(W.ai_move(p));
  }
  assert.ok(ess.mix > ess.plain, `a mix keeps more deals: ${ess.mix} against ${ess.plain}`);
  assert.ok(ess.pool > ess.plain, `a pool of 4 weights more deals: ${ess.pool} against ${ess.plain}`);
  const f = x => (x / positions).toFixed(1);
  console.log(`reader: effective deals per decision of 100 played out: plain ${f(ess.plain)}, mix 0.1 ${f(ess.mix)}, pool 4 ${f(ess.pool)} (of 400 weighted)`);
}
console.log('reader: all checks passed');
