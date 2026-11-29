// Training must recover a known policy from synthetic decisions, and survive degenerate ones.
const assert = require('assert');
const { train, evaluate, header } = require('../scripts/policy_train');
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
const NF = 32;
const truth = [0, 1, 2].map(() => Array.from({ length: NF }, () => rnd() * 4 - 2));
const make = n => Array.from({ length: n }, (_, k) => {
  const sit = k % 3;
  const cards = Array.from({ length: 2 + (k % 5) }, (_, j) => {
    const f = Array.from({ length: NF }, (_, i) => (i === 0 ? 1 : rnd() < 0.5 ? rnd() : 0));
    return { c: j, f, s: f.reduce((a, x, i) => a + x * truth[sit][i], 0) };
  });
  return { h: k, sit, pick: 0, cards };
});
const W = train(make(3000), { temp: 0.25, l2: 1e-4, epochs: 300, quiet: true });
const r = evaluate(make(1000), W);
assert.ok(r.top1 > 0.9, `recovered policy agrees on only ${(r.top1 * 100).toFixed(1)}%`);
// Degenerate: every card scored the same. No NaN.
const flat = make(300).map(d => ({ ...d, cards: d.cards.map(c => ({ ...c, s: 0 })) }));
const W2 = train(flat, { temp: 0.25, l2: 1e-4, epochs: 50, quiet: true });
assert.ok(W2.flat().every(Number.isFinite), 'NaN weights on flat scores');
const hdr = header(W, { note: 'test' });
assert.match(hdr, /static const float POLICY_W\[3\]\[32\] = \{/);
assert.strictEqual((hdr.match(/-?\d[\d.e+-]*f\b/g) || []).length, 96, 'header should hold 3 x 32 weights');
// Fair comparison: with every move random, the measured cost is the average cost of a random card.
const sample = make(200);
const avgRandom = sample.reduce((a, d) => { const b = Math.max(...d.cards.map(c => c.s)); return a + d.cards.reduce((x, c) => x + b - c.s, 0) / d.cards.length; }, 0) / sample.length;
const allRandom = evaluate(sample, W, null, 1);
assert.ok(Math.abs(allRandom.regret - avgRandom) < 1e-9, `random rate 1 should cost the random average: ${allRandom.regret} vs ${avgRandom}`);
console.log(`policy train: recovered ${(r.top1 * 100).toFixed(1)}% agreement; all checks passed`);
