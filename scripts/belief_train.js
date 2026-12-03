// Trains the card-location network on scripts/belief_data.js output and writes src/belief_weights.h.
// For each card the decider cannot see, the network gives a score per other seat; with the log of each seat's hand
// size added, a softmax over the seats that may hold it is fitted to where the card really is (cross-entropy per
// card, Adam, minibatches of 32 decisions). A network of zeros is the plain sampler's guess (in proportion to hand
// sizes). 15% of hands are held out: loss per card for the network and for that plain guess.
// Usage: node scripts/belief_train.js --data prefix [--h1 128] [--h2 64] [--epochs 12] [--lr 0.002] [--out file]
const fs = require('fs');
const path = require('path');
const BATCH = 32, HOLD = 0.15, NO = 156;

const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'leekha.wasm'))), {}).exports;
W.init(1);
const BN = W.belief_inputs(), REC = W.belief_record();
const SCALE = new Float32Array(W.memory.buffer, W.belief_scale_ptr(), BN).slice();
const LOGN = Array.from({ length: 14 }, (_, n) => (n > 0 ? Math.log(n) : 0));

function load(pre) {
  const b = fs.readFileSync(pre + '.bel'), h = fs.readFileSync(pre + '.hand');
  const hands = new Int32Array(h.buffer.slice(h.byteOffset, h.byteOffset + h.length));
  const D = new Uint8Array(b.buffer, b.byteOffset, b.length);
  if (hands.length * REC !== D.length) throw new Error(`${pre}: ${hands.length} decisions but ${D.length / REC} records`);
  return { D, hands, n: hands.length };
}
function heldOut(hand) {
  let h = Math.imul(hand + 1, 0x9e3779b1) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
  return (h >>> 0) / 4294967296 < HOLD;
}
function shuffle(a, seed) {
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; const j = s % (i + 1); const t = a[i]; a[i] = a[j]; a[j] = t; }
}
function makeNet(H1, H2) {
  const o = { W1: 0 };
  o.B1 = o.W1 + BN * H1; o.W2 = o.B1 + H1; o.B2 = o.W2 + H1 * H2; o.W3 = o.B2 + H2; o.B3 = o.W3 + H2 * NO;
  const P = new Float32Array(o.B3 + NO);
  let s = 12345;
  const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296 - 0.5; };
  for (let i = 0; i < BN * H1; i++) P[o.W1 + i] = rnd() * 2 * Math.sqrt(6 / 60);  // about 60 inputs are on at once
  for (let i = 0; i < H1 * H2; i++) P[o.W2 + i] = rnd() * 2 * Math.sqrt(6 / H1);
  for (let i = 0; i < H2 * NO; i++) P[o.W3 + i] = rnd() * 2 * Math.sqrt(1 / H2) * 0.1;  // start near the plain guess
  return { H1, H2, o, P };
}
const acts = net => ({ idx: new Int32Array(BN), val: new Float32Array(BN), nz: 0, a1: new Float32Array(net.H1), a2: new Float32Array(net.H2),
  out: new Float32Array(NO), g3: new Float32Array(NO), g2: new Float32Array(net.H2), g1: new Float32Array(net.H1) });

function forward(net, D, r, A) {
  const { H1, H2, o, P } = net, base = r * REC;
  let nz = 0;
  for (let i = 0; i < BN; i++) { const x = D[base + i]; if (x) { A.idx[nz] = i; A.val[nz++] = x * SCALE[i]; } }
  A.nz = nz;
  for (let j = 0; j < H1; j++) A.a1[j] = P[o.B1 + j];
  for (let q = 0; q < nz; q++) { const w = o.W1 + A.idx[q] * H1, v = A.val[q]; for (let j = 0; j < H1; j++) A.a1[j] += v * P[w + j]; }
  for (let j = 0; j < H1; j++) if (A.a1[j] < 0) A.a1[j] = 0;
  for (let k = 0; k < H2; k++) A.a2[k] = P[o.B2 + k];
  for (let j = 0; j < H1; j++) { const a = A.a1[j]; if (a) { const w = o.W2 + j * H2; for (let k = 0; k < H2; k++) A.a2[k] += a * P[w + k]; } }
  for (let k = 0; k < H2; k++) if (A.a2[k] < 0) A.a2[k] = 0;
  for (let c = 0; c < NO; c++) A.out[c] = P[o.B3 + c];
  for (let k = 0; k < H2; k++) { const a = A.a2[k]; if (a) { const w = o.W3 + k * NO; for (let c = 0; c < NO; c++) A.out[c] += a * P[w + c]; } }
}
// Loss over the cards with a real choice; fills g3 with its gradient (times scale) when grad is set. stats gets
// the loss with and without the network and the count, overall and for the two leekhas.
function lossOf(D, r, out, g3, scale, stats) {
  const base = r * REC, who = base + BN, may = base + BN + 52, need = base + BN + 104;
  if (g3) g3.fill(0);
  let tot = 0, cnt = 0;
  for (let c = 0; c < 52; c++) {
    const t = D[who + c], m = D[may + c];
    if (!t || !(m & (m - 1))) continue;
    let mx = -Infinity, z = 0, z0 = 0;
    const l = [0, 0, 0, 0];
    for (let q = 1; q < 4; q++) if (m & (1 << (q - 1))) { l[q] = out[c * 3 + q - 1] + LOGN[D[need + q - 1]]; if (l[q] > mx) mx = l[q]; z0 += D[need + q - 1]; }
    for (let q = 1; q < 4; q++) if (m & (1 << (q - 1))) z += Math.exp(l[q] - mx);
    const loss = mx + Math.log(z) - l[t], loss0 = Math.log(z0) - LOGN[D[need + t - 1]];
    tot += loss; cnt++;
    if (stats) {
      stats.loss += loss; stats.base += loss0; stats.n++;
      if (c === 36 || c === 21) { stats.lkLoss += loss; stats.lkBase += loss0; stats.lkN++; }
    }
    if (g3) for (let q = 1; q < 4; q++) if (m & (1 << (q - 1))) g3[c * 3 + q - 1] = (Math.exp(l[q] - mx) / z - (q === t ? 1 : 0)) * scale;
  }
  return cnt;
}
function countCards(D, r) {
  const who = r * REC + BN, may = who + 52;
  let k = 0;
  for (let c = 0; c < 52; c++) { const m = D[may + c]; if (D[who + c] && (m & (m - 1))) k++; }
  return k;
}
function backward(net, A, G) {
  const { H1, H2, o, P } = net;
  for (let c = 0; c < NO; c++) G[o.B3 + c] += A.g3[c];
  for (let k = 0; k < H2; k++) {
    let v = 0;
    const w = o.W3 + k * NO, a = A.a2[k];
    if (a > 0) { for (let c = 0; c < NO; c++) { G[w + c] += a * A.g3[c]; v += P[w + c] * A.g3[c]; } }
    A.g2[k] = a > 0 ? v : 0;
  }
  for (let k = 0; k < H2; k++) G[o.B2 + k] += A.g2[k];
  for (let j = 0; j < H1; j++) {
    const a = A.a1[j];
    if (!(a > 0)) { A.g1[j] = 0; continue; }
    const w = o.W2 + j * H2;
    let v = 0;
    for (let k = 0; k < H2; k++) { G[w + k] += a * A.g2[k]; v += P[w + k] * A.g2[k]; }
    A.g1[j] = v;
  }
  for (let j = 0; j < H1; j++) G[o.B1 + j] += A.g1[j];
  for (let q = 0; q < A.nz; q++) { const w = o.W1 + A.idx[q] * H1, v = A.val[q]; for (let j = 0; j < H1; j++) G[w + j] += v * A.g1[j]; }
}
function evaluate(net, D, rows) {
  const A = acts(net), st = { loss: 0, base: 0, n: 0, lkLoss: 0, lkBase: 0, lkN: 0 };
  for (const r of rows) { forward(net, D, r, A); lossOf(D, r, A.out, null, 0, st); }
  return st;
}
function train(data, { h1 = 128, h2 = 64, epochs = 12, lr = 0.002, log = () => {} } = {}) {
  const { D, hands, n } = data;
  const trainRows = [], testRows = [];
  for (let r = 0; r < n; r++) (heldOut(hands[r]) ? testRows : trainRows).push(r);
  const net = makeNet(h1, h2), { P } = net;
  const G = new Float32Array(P.length), m = new Float32Array(P.length), v = new Float32Array(P.length);
  const A = acts(net);
  let t = 0;
  for (let ep = 0; ep < epochs; ep++) {
    shuffle(trainRows, 100 + ep);
    const rate = lr * (ep < epochs * 0.6 ? 1 : ep < epochs * 0.85 ? 0.3 : 0.1);
    for (let b = 0; b < trainRows.length; b += BATCH) {
      const end = Math.min(trainRows.length, b + BATCH);
      let cards = 0;
      for (let k = b; k < end; k++) cards += countCards(D, trainRows[k]);
      if (!cards) continue;
      for (let k = b; k < end; k++) { forward(net, D, trainRows[k], A); if (lossOf(D, trainRows[k], A.out, A.g3, 1 / cards, null)) backward(net, A, G); }
      t++;
      const c1 = 1 - 0.9 ** t, c2 = 1 - 0.999 ** t;
      for (let i = 0; i < P.length; i++) {
        const g = G[i];
        if (g === 0 && m[i] === 0) continue;
        m[i] = 0.9 * m[i] + 0.1 * g; v[i] = 0.999 * v[i] + 0.001 * g * g;
        P[i] -= rate * (m[i] / c1) / (Math.sqrt(v[i] / c2) + 1e-8);
        G[i] = 0;
      }
    }
    log(ep + 1, evaluate(net, D, testRows));
  }
  return { net, trainRows, testRows };
}
function header(net, note) {
  const { H1, H2, o, P } = net;
  const f = x => (Math.abs(x) < 1e-9 ? '0' : x.toPrecision(5)) + 'f';
  const rows = (at, r, c) => Array.from({ length: r }, (_, i) => '  {' + Array.from({ length: c }, (_, j) => f(P[at + i * c + j])).join(',') + '}').join(',\n');
  const vec = (at, k) => '{' + Array.from({ length: k }, (_, i) => f(P[at + i])).join(',') + '}';
  return `// Generated by scripts/belief_train.js (${note}). The card-location network, ${BN}-${H1}-${H2}-${NO}.\n` +
    `static const int BH1 = ${H1}, BH2 = ${H2};\n` +
    `static const float BW1[${BN}][${H1}] = {\n${rows(o.W1, BN, H1)}\n};\nstatic const float BB1[${H1}] = ${vec(o.B1, H1)};\n` +
    `static const float BW2[${H1}][${H2}] = {\n${rows(o.W2, H1, H2)}\n};\nstatic const float BB2[${H2}] = ${vec(o.B2, H2)};\n` +
    `static const float BW3[${H2}][${NO}] = {\n${rows(o.W3, H2, NO)}\n};\nstatic const float BB3[${NO}] = ${vec(o.B3, NO)};\n`;
}
module.exports = { load, train, evaluate, header, heldOut, makeNet, acts, forward, backward, lossOf, countCards };

if (require.main === module) {
  const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const data = opt('--data', null);
  if (!data) { console.error('usage: node scripts/belief_train.js --data prefix [--h1 128] [--h2 64] [--epochs 12] [--lr 0.002] [--out file]'); process.exit(2); }
  const o = { h1: Number(opt('--h1', 128)), h2: Number(opt('--h2', 64)), epochs: Number(opt('--epochs', 12)), lr: Number(opt('--lr', 0.002)) };
  const t0 = Date.now();
  const { net, trainRows, testRows } = train(load(data), { ...o, log: (ep, s) =>
    console.log(`epoch ${ep}, ${((Date.now() - t0) / 1000).toFixed(0)} s: held-out loss per card ${(s.loss / s.n).toFixed(4)} (plain guess ${(s.base / s.n).toFixed(4)}), leekhas ${(s.lkLoss / s.lkN).toFixed(4)} (plain ${(s.lkBase / s.lkN).toFixed(4)})`) });
  console.log(`${trainRows.length} training and ${testRows.length} held-out decisions`);
  const out = opt('--out', path.join(__dirname, '..', 'src', 'belief_weights.h'));
  fs.writeFileSync(out, header(net, `${path.basename(data)}, ${o.epochs} epochs`));
  console.log('wrote', out);
}
