// Fits the learned playout policy to the search's choices and writes src/policy_weights.h.
// One softmax regression per situation (0 lead, 1 follow suit, 2 discard): the model's card
// probabilities are fitted to the search's scores turned into probabilities, softmax(score / temp).
// Usage: node scripts/policy_train.js --data file [--temp 0.5] [--l2 1e-4] [--epochs 400]
//        [--out src/policy_weights.h] [--report-only]
const fs = require('fs');
const path = require('path');
const NF = 32;

function softmax(xs) {
  const m = Math.max(...xs), e = xs.map(x => Math.exp(x - m)), z = e.reduce((a, b) => a + b, 0);
  return e.map(x => x / z);
}

function train(decisions, { temp = 0.5, l2 = 1e-4, epochs = 400, lr = 0.05, quiet = false } = {}) {
  const W = [0, 1, 2].map(() => new Array(NF).fill(0));
  for (let sit = 0; sit < 3; sit++) {
    const data = decisions.filter(d => d.sit === sit).map(d => ({ F: d.cards.map(c => c.f), q: softmax(d.cards.map(c => c.s / temp)) }));
    if (!data.length) continue;
    const w = W[sit], m = new Array(NF).fill(0), v = new Array(NF).fill(0);
    for (let ep = 1; ep <= epochs; ep++) {
      const g = new Array(NF).fill(0);
      let loss = 0;
      for (const { F, q } of data) {
        const p = softmax(F.map(f => f.reduce((a, x, i) => a + x * w[i], 0)));
        for (let j = 0; j < F.length; j++) {
          const d = p[j] - q[j];
          if (q[j] > 0) loss -= q[j] * Math.log(Math.max(p[j], 1e-12));
          for (let i = 0; i < NF; i++) g[i] += d * F[j][i];
        }
      }
      for (let i = 0; i < NF; i++) {
        const gi = g[i] / data.length + l2 * w[i];
        m[i] = 0.9 * m[i] + 0.1 * gi;
        v[i] = 0.999 * v[i] + 0.001 * gi * gi;
        w[i] -= (lr * (m[i] / (1 - 0.9 ** ep))) / (Math.sqrt(v[i] / (1 - 0.999 ** ep)) + 1e-8);
      }
      if (!quiet && (ep % 100 === 0 || ep === epochs)) process.stderr.write(`  situation ${sit} epoch ${ep} loss ${(loss / data.length).toFixed(4)}\n`);
    }
  }
  return W;
}

// How often the policy picks the search's top card, and the average score it gives up (points).
// randomRate charges a policy for its own random moves (the engine's learned policy makes one in 16),
// so it is compared fairly with recorded hand-written picks, which already include theirs.
function evaluate(decisions, W, pickOf = null, randomRate = 0) {
  let top1 = 0, regret = 0;
  for (const d of decisions) {
    const best = Math.max(...d.cards.map(c => c.s));
    const randHit = d.cards.filter(c => c.s === best).length / d.cards.length;
    const randRegret = d.cards.reduce((a, c) => a + best - c.s, 0) / d.cards.length;
    let choice;
    if (pickOf) choice = d.cards.find(c => c.c === pickOf(d)) || d.cards[0];
    else {
      let bs = -Infinity;
      for (const c of d.cards) { const sc = c.f.reduce((a, x, i) => a + x * W[d.sit][i], 0); if (sc > bs) { bs = sc; choice = c; } }
    }
    top1 += (1 - randomRate) * (choice.s === best ? 1 : 0) + randomRate * randHit;
    regret += (1 - randomRate) * (best - choice.s) + randomRate * randRegret;
  }
  return { n: decisions.length, top1: top1 / decisions.length, regret: regret / decisions.length };
}

function header(W, meta) {
  const rows = W.map(r => '  {' + r.map(x => `${x.toPrecision(6)}f`).join(', ') + '},').join('\n');
  return `// Weights of the learned playout policy, written by scripts/policy_train.js. Do not edit by hand.\n` +
    `// Rows: 0 lead, 1 follow suit, 2 discard. Columns: the features in cardFeatures, in order.\n` +
    `// ${Object.entries(meta).map(([k, v]) => `${k}: ${v}`).join(', ')}\n` +
    `static const float POLICY_W[3][32] = {\n${rows}\n};\n`;
}

module.exports = { train, evaluate, header, NF };

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
  const dataFile = opt('--data', null);
  if (!dataFile) { console.error('--data <file> is required'); process.exit(2); }
  const temp = Number(opt('--temp', 0.5)), l2 = Number(opt('--l2', 1e-4)), epochs = Number(opt('--epochs', 400));
  const out = opt('--out', path.join(__dirname, '..', 'src', 'policy_weights.h'));
  const all = fs.readFileSync(dataFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const valid = all.filter(d => d.h % 10 === 0), trainSet = all.filter(d => d.h % 10 !== 0);
  console.log(`${all.length} decisions: ${trainSet.length} for training, ${valid.length} held out (every tenth hand)`);
  const W = train(trainSet, { temp, l2, epochs });
  const names = ['lead', 'follow', 'discard'];
  for (let sit = -1; sit < 3; sit++) {
    const set = valid.filter(d => sit < 0 || d.sit === sit);
    const learned = evaluate(set, W, null, 1 / 16), hand = evaluate(set, W, d => d.pick);
    console.log(`${(sit < 0 ? 'all' : names[sit]).padEnd(8)} n=${String(set.length).padStart(6)}  agrees with search: learned ${(learned.top1 * 100).toFixed(1)}%, hand-written ${(hand.top1 * 100).toFixed(1)}%;  points given up: learned ${learned.regret.toFixed(3)}, hand-written ${hand.regret.toFixed(3)}`);
  }
  if (!args.includes('--report-only')) {
    fs.writeFileSync(out, header(W, { data: path.basename(dataFile), decisions: trainSet.length, temp, l2, epochs }));
    console.log(`weights written to ${path.relative(process.cwd(), out)}`);
  }
}
