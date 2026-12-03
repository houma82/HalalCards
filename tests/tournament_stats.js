// Unit tests for scripts/tournament-stats.js. Hand-computed values plus SPRT on synthetic data.
const assert = require('assert');
const S = require('../scripts/tournament-stats');

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// summarize: [1, 2, 3, 4] has mean 2.5, sample sd sqrt(5/3).
const s = S.summarize([1, 2, 3, 4]);
assert.strictEqual(s.n, 4);
close(s.mean, 2.5);
close(s.sd, Math.sqrt(5 / 3));
close(s.se, Math.sqrt(5 / 3) / 2);
close(s.lo, 2.5 - S.Z95 * Math.sqrt(5 / 3) / 2);
close(s.hi, 2.5 + S.Z95 * Math.sqrt(5 / 3) / 2);

// Empty and constant inputs never produce NaN.
const e = S.summarize([]);
assert.deepStrictEqual([e.n, e.mean, e.sd, e.se, e.lo, e.hi], [0, 0, 0, 0, 0, 0]);
const c = S.summarize([0, 0, 0]);
assert.deepStrictEqual([c.mean, c.sd, c.lo, c.hi], [0, 0, 0, 0]);

// Verdicts.
assert.strictEqual(S.fixedVerdict(S.summarize([1])), 'not enough deals');
assert.strictEqual(S.fixedVerdict(c), 'no clear difference');
assert.strictEqual(S.fixedVerdict(S.summarize([1, 2, 3, 4])), 'stronger');
assert.strictEqual(S.fixedVerdict(S.summarize([-1, -2, -3, -4])), 'weaker');
assert.strictEqual(S.fixedVerdict(S.summarize([-3, 3, -2, 2])), 'no clear difference');

// SPRT bounds for alpha = beta = 0.05: ln(0.05 / 0.95) and its negative.
const b = S.sprtBounds(0.05, 0.05);
close(b.lower, Math.log(0.05 / 0.95));
close(b.upper, -Math.log(0.05 / 0.95));

// LLR for [1, 2, 3, 4], H0 = 0, H1 = 1: (1 / (5/3)) * (10 - 4 * 0.5) = 4.8.
close(S.sprtLLR([1, 2, 3, 4], 0, 1), 4.8);
assert.strictEqual(S.sprtLLR([0, 0, 0], 0, 1), 0);
assert.strictEqual(S.sprtLLR([1], 0, 1), 0);
assert.strictEqual(S.sprtDecision(3, b), 'accept');
assert.strictEqual(S.sprtDecision(-3, b), 'reject');
assert.strictEqual(S.sprtDecision(0, b), 'continue');

// Synthetic runs with sd 11 (like real deals): a true gain of 0.5 must be accepted,
// a true gain of 0 rejected, each well before 40000 deals.
function rng(seed) { return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function sprtRun(trueGain, seed) {
  const r = rng(seed), xs = [];
  while (xs.length < 40000) {
    for (let i = 0; i < 200; i++) { const u = r() || 1e-12, v = r(); xs.push(trueGain + 11 * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)); }
    const d = S.sprtDecision(S.sprtLLR(xs, 0, 0.25), b);
    if (d !== 'continue') return { d, n: xs.length };
  }
  return { d: 'inconclusive', n: xs.length };
}
for (const seed of [1, 2, 3]) {
  assert.strictEqual(sprtRun(0.5, seed).d, 'accept', `seed ${seed}: gain 0.5 not accepted`);
  assert.strictEqual(sprtRun(0, seed).d, 'reject', `seed ${seed}: gain 0 not rejected`);
}
console.log('tournament stats: all checks passed');

// End of a game to 101: the highest score loses; a tie at the top between opponents goes against the
// team with the higher combined score, otherwise a draw. Teams are seats 0+2 (team 0) and 1+3 (team 1).
assert.deepStrictEqual(S.gameOutcome([50, 60, 70, 100]), { over: false, loser: null });
assert.deepStrictEqual(S.gameOutcome([101, 20, 30, 40]), { over: true, loser: 0 });
assert.deepStrictEqual(S.gameOutcome([90, 20, 30, 105]), { over: true, loser: 1 });
assert.deepStrictEqual(S.gameOutcome([101, 101, 10, 20]), { over: true, loser: 1 });
assert.deepStrictEqual(S.gameOutcome([101, 101, 20, 20]), { over: true, loser: -1 });
assert.deepStrictEqual(S.gameOutcome([102, 50, 102, 60]), { over: true, loser: 0 });
assert.deepStrictEqual(S.gameOutcome([60, 110, 90, 110]), { over: true, loser: 1 });

// Individual mode: the highest score loses (loser is a seat); any tie at the top is a draw.
assert.deepStrictEqual(S.soloOutcome([50, 60, 70, 100]), { over: false, loser: null });
assert.deepStrictEqual(S.soloOutcome([90, 20, 30, 105]), { over: true, loser: 3 });
assert.deepStrictEqual(S.soloOutcome([102, 50, 101, 60]), { over: true, loser: 0 });
assert.deepStrictEqual(S.soloOutcome([101, 101, 10, 20]), { over: true, loser: -1 });
console.log('tournament stats: individual game ends checked');
