// Trains the Expert reader's network on scripts/read_data.js output and writes src/read_weights.h.
// The network (inputs, H1 relu, H2 relu, 1) scores each legal card; a softmax over the legal cards is fitted
// to the card actually played (cross-entropy, Adam, minibatches of 64 decisions). 15% of hands are held out
// and reported: loss (lower is better) and how often the network's top card was the one played.
// Usage: node scripts/read_train.js --data prefix[,prefix2] [--h1 32] [--h2 16] [--epochs 30] [--lr 0.003]
//        [--out src/read_weights.h]
const fs = require('fs');
const path = require('path');
const NI = 45, BATCH = 64, HOLD = 0.15;

function load(prefixes) {
  const rd = (p, T) => { const b = fs.readFileSync(p); return new T(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
  const decs = [], parts = [];
  let row = 0;
  for (const pre of prefixes) {
    const m = rd(pre + '.meta', Int32Array), f = rd(pre + '.feat', Float32Array);
    let rows = 0;
    for (let d = 0; d < m.length / 5; d++) {
      decs.push({ hand: pre + ':' + m[5 * d], sit: m[5 * d + 2], n: m[5 * d + 3], ai: m[5 * d + 4], off: row + rows });
      rows += m[5 * d + 3];
    }
    if (rows * NI !== f.length) throw new Error(`${pre}: ${rows} card rows in .meta but ${f.length / NI} in .feat`);
    parts.push(f);
    row += rows;
  }
  const X = new Float32Array(row * NI);
  let o = 0;
  for (const f of parts) { X.set(f, o); o += f.length; }
  return { decs, X };
}

// A hand's decisions all go to one side of the split.
function heldOut(hand) {
  let h = 2166136261;
  for (const ch of hand) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
  return (h >>> 0) / 4294967296 < HOLD;
}

function shuffle(a, seed) {
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; const j = s % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
}

function makeNet(H1, H2) {
  const o = { W1: 0 };
  o.B1 = o.W1 + NI * H1; o.W2 = o.B1 + H1; o.B2 = o.W2 + H1 * H2; o.W3 = o.B2 + H2; o.B3 = o.W3 + H2;
  const P = new Float64Array(o.B3 + 1);
  let s = 12345;
  const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296 - 0.5; };
  for (let i = 0; i < NI * H1; i++) P[o.W1 + i] = rnd() * 2 * Math.sqrt(6 / NI);
  for (let i = 0; i < H1 * H2; i++) P[o.W2 + i] = rnd() * 2 * Math.sqrt(6 / H1);
  for (let i = 0; i < H2; i++) P[o.W3 + i] = rnd() * 2 * Math.sqrt(3 / H2);
  return { H1, H2, o, P };
}

// Scores of a decision's legal cards; keeps the activations for backward().
function forward(net, X, d, act) {
  const { H1, H2, o, P } = net;
  for (let j = 0; j < d.n; j++) {
    const r = (d.off + j) * NI;
    for (let h = 0; h < H1; h++) {
      let v = P[o.B1 + h];
      for (let i = 0; i < NI; i++) v += X[r + i] * P[o.W1 + i * H1 + h];
      act.a1[j * H1 + h] = v > 0 ? v : 0;
    }
    for (let k = 0; k < H2; k++) {
      let v = P[o.B2 + k];
      for (let h = 0; h < H1; h++) v += act.a1[j * H1 + h] * P[o.W2 + h * H2 + k];
      act.a2[j * H2 + k] = v > 0 ? v : 0;
    }
    let v = P[o.B3];
    for (let k = 0; k < H2; k++) v += act.a2[j * H2 + k] * P[o.W3 + k];
    act.out[j] = v;
  }
}

function backward(net, X, d, act, G, scale) {
  const { H1, H2, o, P } = net;
  let mx = -Infinity;
  for (let j = 0; j < d.n; j++) mx = Math.max(mx, act.out[j]);
  let z = 0;
  for (let j = 0; j < d.n; j++) { act.e[j] = Math.exp(act.out[j] - mx); z += act.e[j]; }
  for (let j = 0; j < d.n; j++) {
    const go = (act.e[j] / z - (j === d.ai ? 1 : 0)) * scale, r = (d.off + j) * NI;
    G[o.B3] += go;
    for (let k = 0; k < H2; k++) { G[o.W3 + k] += go * act.a2[j * H2 + k]; act.g2[k] = act.a2[j * H2 + k] > 0 ? go * P[o.W3 + k] : 0; }
    for (let h = 0; h < H1; h++) {
      let v = 0;
      for (let k = 0; k < H2; k++) { G[o.W2 + h * H2 + k] += act.g2[k] * act.a1[j * H1 + h]; v += act.g2[k] * P[o.W2 + h * H2 + k]; }
      act.g1[h] = act.a1[j * H1 + h] > 0 ? v : 0;
    }
    for (let k = 0; k < H2; k++) G[o.B2 + k] += act.g2[k];
    for (let h = 0; h < H1; h++) {
      G[o.B1 + h] += act.g1[h];
      if (act.g1[h] !== 0) for (let i = 0; i < NI; i++) G[o.W1 + i * H1 + h] += act.g1[h] * X[r + i];
    }
  }
}

// Held-out loss and top-card rate, overall and per situation (0 lead, 1 follow, 2 discard).
function evaluate(net, X, decs) {
  const act = acts(net);
  const by = [0, 1, 2, 3].map(() => ({ loss: 0, top: 0, n: 0 }));
  for (const d of decs) {
    forward(net, X, d, act);
    let mx = -Infinity;
    for (let j = 0; j < d.n; j++) mx = Math.max(mx, act.out[j]);
    let z = 0;
    for (let j = 0; j < d.n; j++) z += Math.exp(act.out[j] - mx);
    let best = 0;
    for (let j = 1; j < d.n; j++) if (act.out[j] > act.out[best]) best = j;
    for (const b of [by[d.sit], by[3]]) { b.loss += mx + Math.log(z) - act.out[d.ai]; b.top += best === d.ai ? 1 : 0; b.n++; }
  }
  return by.map(b => ({ loss: b.loss / b.n, top: b.top / b.n, n: b.n }));
}

const acts = net => ({ a1: new Float64Array(13 * net.H1), a2: new Float64Array(13 * net.H2), out: new Float64Array(13), e: new Float64Array(13),
  g1: new Float64Array(net.H1), g2: new Float64Array(net.H2) });

function train({ decs, X }, { h1 = 32, h2 = 16, epochs = 30, lr = 0.003, log = () => {} } = {}) {
  const trainSet = decs.filter(d => !heldOut(d.hand)), testSet = decs.filter(d => heldOut(d.hand));
  const net = makeNet(h1, h2), { P } = net;
  const G = new Float64Array(P.length), m = new Float64Array(P.length), v = new Float64Array(P.length);
  const act = acts(net);
  let t = 0;
  for (let ep = 0; ep < epochs; ep++) {
    shuffle(trainSet, 100 + ep);
    const rate = lr * (ep < epochs * 0.6 ? 1 : ep < epochs * 0.85 ? 0.3 : 0.1);
    for (let b = 0; b < trainSet.length; b += BATCH) {
      const end = Math.min(trainSet.length, b + BATCH);
      for (let k = b; k < end; k++) { forward(net, X, trainSet[k], act); backward(net, X, trainSet[k], act, G, 1 / (end - b)); }
      t++;
      const c1 = 1 - 0.9 ** t, c2 = 1 - 0.999 ** t;
      for (let i = 0; i < P.length; i++) {
        m[i] = 0.9 * m[i] + 0.1 * G[i]; v[i] = 0.999 * v[i] + 0.001 * G[i] * G[i];
        P[i] -= rate * (m[i] / c1) / (Math.sqrt(v[i] / c2) + 1e-8);
        G[i] = 0;
      }
    }
    if (testSet.length && (ep % 5 === 4 || ep === epochs - 1)) log(ep + 1, evaluate(net, X, testSet));
  }
  return { net, trainSet, testSet };
}

function header(net, note) {
  const { H1, H2, o, P } = net;
  const f = x => (Math.abs(x) < 1e-9 ? '0.0' : x.toPrecision(6)) + 'f';
  const rows = (at, r, c) => Array.from({ length: r }, (_, i) => '  {' + Array.from({ length: c }, (_, j) => f(P[at + i * c + j])).join(', ') + '}').join(',\n');
  const vec = (at, n) => '{' + Array.from({ length: n }, (_, i) => f(P[at + i])).join(', ') + '}';
  return `// Generated by scripts/read_train.js (${note}). The Expert reader's ${NI}-${H1}-${H2}-1 network over each legal card.\n` +
    `static const int RH1 = ${H1}, RH2 = ${H2};\n` +
    `static const float RW1[NI][RH1] = {\n${rows(o.W1, NI, H1)}\n};\nstatic const float RB1[RH1] = ${vec(o.B1, H1)};\n` +
    `static const float RW2[RH1][RH2] = {\n${rows(o.W2, H1, H2)}\n};\nstatic const float RB2[RH2] = ${vec(o.B2, H2)};\n` +
    `static const float RW3[RH2] = ${vec(o.W3, H2)};\nstatic const float RB3 = ${f(P[o.B3])};\n`;
}

module.exports = { NI, load, train, evaluate, header, heldOut };

if (require.main === module) {
  const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const data = opt('--data', null);
  if (!data) { console.error('usage: node scripts/read_train.js --data prefix[,prefix2] [--h1 32] [--h2 16] [--epochs 30] [--lr 0.003] [--out file]'); process.exit(2); }
  const o = { h1: Number(opt('--h1', 32)), h2: Number(opt('--h2', 16)), epochs: Number(opt('--epochs', 30)), lr: Number(opt('--lr', 0.003)) };
  const D = load(data.split(','));
  const pct = x => (100 * x).toFixed(1) + '%';
  const line = r => `all ${r[3].loss.toFixed(3)} / ${pct(r[3].top)}, lead ${r[0].loss.toFixed(3)} / ${pct(r[0].top)}, follow ${r[1].loss.toFixed(3)} / ${pct(r[1].top)}, discard ${r[2].loss.toFixed(3)} / ${pct(r[2].top)}`;
  const t0 = Date.now();
  const { net, trainSet, testSet } = train(D, { ...o, log: (ep, r) => console.log(`epoch ${ep}, ${((Date.now() - t0) / 1000).toFixed(0)} s: held-out loss / top card ${line(r)}`) });
  const uniform = testSet.reduce((a, d) => a + Math.log(d.n), 0) / testSet.length;
  console.log(`${trainSet.length} training and ${testSet.length} held-out decisions; guessing at random would lose ${uniform.toFixed(3)}`);
  const out = opt('--out', path.join(__dirname, '..', 'src', 'read_weights.h'));
  fs.writeFileSync(out, header(net, `${path.basename(data)}, ${o.epochs} epochs`));
  console.log('wrote', out);
}
