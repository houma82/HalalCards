'use strict';
// The 400 and Leekha modules on their own: rules the contract test does not reach in three hands of bots
// (minimum bids, throw-ins, game ends, passing), and how records and results turn for each receiver.
const assert = require('assert');
const H = require('./mp_helpers.js');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
async function make(id, rules = {}, seed = 1) {
  const mod = H.games[id];
  const full = Object.fromEntries(Object.entries(mod.rules).map(([k, v]) => [k, Object.hasOwn(rules, k) ? rules[k] : v[0]]));
  return { mod, g: mod.create(await H.instantiate(mod), full, seed) };
}
// Easy bots play the rest of the hand.
function finish(g) {
  for (let i = 0; i < 400 && !['handOver', 'thrown'].includes(g.phase()); i++) {
    const s = g.toAct()[0];
    assert.strictEqual(g.apply(s, g.bot(s, 'easy', 0)), true);
  }
  assert.ok(['handOver', 'thrown'].includes(g.phase()), 'hand does not end');
}
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test('Tarneeb: the early end is a room rule, on by default; the record keeps all 52 cards and the same score', async () => {
  const { mod } = await make('tarneeb');
  assert.deepStrictEqual(mod.rules.endMade, [true, false]);
  let early = 0;
  for (let seed = 1; seed <= 40 && early < 3; seed++) {
    const res = [];
    for (const endMade of [true, false]) {
      const { g } = await make('tarneeb', { scoring: 0, endMade }, seed);
      g.startHand(seed % 4, [0, 0], null);
      finish(g);
      if (g.phase() === 'thrown') break;
      res.push(g.handResult([0, 0], null));
    }
    if (res.length < 2) continue;
    const [on, off] = res;
    assert.strictEqual(on.record.play.length, 52);
    assert.deepStrictEqual(on.scores, off.scores, `seed ${seed}: same score`);
    assert.strictEqual(off.record.endedAt, 13);
    assert.ok(on.record.endedAt >= 1 && on.record.endedAt <= 13);
    if (on.record.endedAt < 13) early++;
  }
  assert.ok(early >= 3, `early ends seen: ${early}`);
});

test('400: the first bidder sits at the dealer\'s right, and the minimum bid follows the score', async () => {
  const { g } = await make('400');
  g.startHand(3, [30, 0, 0, 40], null);
  assert.strictEqual(g.phase(), 'bid');
  assert.deepStrictEqual(g.toAct(), [0]);
  assert.deepStrictEqual(g.view(0, false).legalBids, range(3, 13));
  assert.deepStrictEqual(g.view(1, false).legalBids, []);
  assert.strictEqual(g.apply(1, { bid: 5 }), false, 'not your turn');
  assert.strictEqual(g.apply(0, { bid: 2 }), false, 'under the minimum at 30 points');
  assert.strictEqual(g.apply(0, { bid: 14 }), false);
  assert.strictEqual(g.apply(0, { bid: 3, suit: 1 }), false, 'no suits in 400');
  assert.strictEqual(g.apply(0, { bid: 3 }), true);
  assert.strictEqual(g.apply(1, { bid: 2 }), true);
  assert.strictEqual(g.apply(2, { bid: 2 }), true);
  assert.deepStrictEqual(g.view(3, false).legalBids, range(4, 13));
  assert.strictEqual(g.apply(3, { bid: 3 }), false, 'under the minimum at 40 points');
  assert.strictEqual(g.apply(3, { bid: 4 }), true);
  assert.strictEqual(g.phase(), 'play');
  assert.strictEqual(g.toAct().length, 1);
  assert.deepStrictEqual(g.view(1, false).bids, [2, 2, 4, 3]);
});

test('400: bids totalling under 11 throw the deal in', async () => {
  const { g } = await make('400');
  g.startHand(1, [0, 0, 0, 0], null);
  for (const s of [2, 3, 0, 1]) assert.strictEqual(g.apply(s, { bid: 2 }), true);
  assert.strictEqual(g.phase(), 'thrown');
  assert.deepStrictEqual(g.toAct(), []);
  assert.deepStrictEqual(g.handResult([5, 6, 7, 8], null), { thrown: true, scores: [5, 6, 7, 8], carry: null, nextDealer: 2, over: null, record: null });
});

test('400: a player at the target with a partner at 0 or more wins, and the record turns', async () => {
  const { mod, g } = await make('400');
  const sc = [100, -50, 100, -50];
  let r = null;
  for (let d = 0; !r || r.thrown; d++) {
    assert.ok(d < 20, 'every deal thrown in');
    g.startHand(d % 4, sc, null);
    finish(g);
    r = g.handResult(sc, null);
  }
  assert.deepStrictEqual(r.over, { winner: 0 });
  assert.deepStrictEqual(mod.turnOver(r.over, 1), { winner: 1 });
  assert.strictEqual(mod.turnOver(null, 1), null);
  assert.deepStrictEqual(r.scores, sc.map((x, i) => x + r.record.delta[i]));
  assert.strictEqual(r.nextDealer, (r.record.dealer + 1) % 4);
  assert.ok(r.record.dealt.every(h => h.length === 13));
  assert.strictEqual(r.record.bids.length, 4);
  assert.strictEqual(r.record.play.length, 52);
  assert.strictEqual(r.record.tricks.reduce((a, b) => a + b, 0), 13);
  const tr = mod.turnRecord(r.record, 1);
  assert.strictEqual(tr.dealer, (r.record.dealer + 3) % 4);
  assert.deepStrictEqual(tr.dealt[0], r.record.dealt[1]);
  assert.deepStrictEqual(tr.delta[0], r.record.delta[1]);
  assert.deepStrictEqual(tr.bids.map(b => b[0]), r.record.bids.map(b => (b[0] + 3) % 4));
  assert.deepStrictEqual(mod.turnScores(r.scores, 1), [1, 2, 3, 0].map(i => r.scores[i]));
});

test('400: a made 13 wins outright only with the win13 rule', async () => {
  // Seat 0 holds every heart, so with hearts as trumps it takes all 13 tricks.
  const deal = range(0, 51).map(c => (c >= 39 ? 0 : 1 + (c % 3)));
  for (const win13 of [true, false]) {
    const { g } = await make('400', { win13 }, 3);
    assert.strictEqual(g.load(3, deal, [0, 0, 0, 0], null), true);
    assert.deepStrictEqual(g.view(0, false).hand, range(39, 51));
    for (const [s, b] of [[0, 13], [1, 2], [2, 2], [3, 2]]) assert.strictEqual(g.apply(s, { bid: b }), true);
    finish(g);
    const r = g.handResult([0, 0, 0, 0], null);
    assert.strictEqual(r.record.made13, 0);
    assert.strictEqual(r.record.tricks[0], 13);
    assert.deepStrictEqual(r.over, win13 ? { winner: 0 } : null);
  }
  const { g } = await make('400');
  assert.strictEqual(g.load(0, deal.slice(1), [0, 0, 0, 0], null), false);
  assert.strictEqual(g.load(0, deal.map((s, c) => (c === 0 ? 7 : s)), [0, 0, 0, 0], null), false);
});

test('leekha: passing waits for all four and hides each pass from the others', async () => {
  const { mod, g } = await make('leekha');
  g.startHand(0, [0, 0, 0, 0], [0, 0, 0, 0]);
  assert.strictEqual(g.phase(), 'pass');
  assert.deepStrictEqual(g.toAct(), [0, 1, 2, 3]);
  assert.strictEqual(g.view(0, false).turn, -1);
  const m2 = g.bot(2, 'easy', 0), h2 = g.view(2, false).hand;
  assert.strictEqual(m2.pass.length, 3);
  assert.ok(m2.pass.every(c => h2.includes(c)));
  assert.strictEqual(g.apply(2, { pass: [m2.pass[0], m2.pass[0], m2.pass[1]] }), false, 'a card twice');
  assert.strictEqual(g.apply(2, { pass: [m2.pass[0], m2.pass[1], g.view(3, false).hand[0]] }), false, 'a card not held');
  assert.strictEqual(g.apply(2, { pass: m2.pass, play: 3 }), false);
  assert.strictEqual(g.apply(2, m2), true);
  assert.strictEqual(g.apply(2, m2), false, 'a second pass');
  assert.deepStrictEqual(g.toAct(), [0, 1, 3]);
  assert.deepStrictEqual(g.view(2, false).passed, m2.pass);
  assert.deepStrictEqual(g.view(3, false).passed, []);
  assert.deepStrictEqual(g.view(3, false).received, []);
  assert.deepStrictEqual(g.view(3, false).passDone, [false, false, false, true]);
  assert.deepStrictEqual(g.view(2, true).passed, []);
  assert.deepStrictEqual(mod.publicMove(3, 2, m2), { pass: true });
  assert.deepStrictEqual(mod.publicMove(-1, 2, m2), { pass: true });
  assert.deepStrictEqual(mod.publicMove(2, 2, m2), m2);
  assert.deepStrictEqual(mod.publicMove(3, 2, { play: 5 }), { play: 5 });
  for (const s of [0, 1, 3]) assert.strictEqual(g.apply(s, g.bot(s, 'easy', 0)), true);
  assert.strictEqual(g.phase(), 'play');
  assert.deepStrictEqual(g.toAct(), [1]);
  assert.strictEqual(g.view(1, false).turn, 0);
  assert.strictEqual(g.apply(2, { play: g.view(2, false).hand[0] }), false, 'not your turn');
  assert.deepStrictEqual(g.view(3, false).received, m2.pass);
  assert.ok(m2.pass.every(c => g.view(3, false).hand.includes(c)));
  assert.ok(m2.pass.every(c => !g.view(2, false).hand.includes(c)));
  assert.ok(g.view(1, false).legal.length > 0);
  assert.deepStrictEqual(g.view(2, false).legal, []);
});

test('leekha: the hand record, next dealer and Tilted memory', async () => {
  const { mod, g } = await make('leekha');
  const sc = [10, 20, 30, 40];
  g.startHand(2, sc, [0, 0, 0, 0]);
  finish(g);
  assert.strictEqual(g.phase(), 'handOver');
  assert.deepStrictEqual(g.toAct(), []);
  const r = g.handResult(sc, [0, 0, 0, 0]), rec = r.record, q = rec.qsTaker;
  assert.strictEqual(r.thrown, false);
  assert.strictEqual(r.over, null);
  assert.strictEqual(rec.points.reduce((a, b) => a + b, 0), 36);
  assert.deepStrictEqual(r.scores, sc.map((x, i) => x + rec.points[i]));
  assert.ok(q >= 0 && q <= 3);
  assert.strictEqual(r.nextDealer, q);
  assert.deepStrictEqual(r.carry, [0, 1, 2, 3].map(s => (s === q ? 1 : 0)));
  assert.strictEqual(rec.dealer, 2);
  assert.strictEqual(rec.leader, 3);
  assert.strictEqual(rec.play.length, 52);
  assert.ok(rec.passes.every(p => p.length === 3));
  for (let s = 0; s < 4; s++) assert.ok(rec.passes[(s + 3) % 4].every(c => rec.dealt[s].includes(c)));
  const tr = mod.turnRecord(rec, 1);
  assert.strictEqual(tr.dealer, 1);
  assert.strictEqual(tr.leader, 2);
  assert.deepStrictEqual(tr.passes[0], rec.passes[1]);
  assert.deepStrictEqual(tr.points[0], rec.points[1]);
  assert.strictEqual(tr.qsTaker, (q + 3) % 4);
  assert.deepStrictEqual(mod.turnScores(r.scores, 1), [1, 2, 3, 0].map(i => r.scores[i]));
  // The next hand in the same engine starts clean.
  g.startHand(r.nextDealer, r.scores, r.carry);
  const v = g.view(0, false);
  assert.strictEqual(v.phase, 'pass');
  assert.deepStrictEqual(v.lastTrick, [-1, -1, -1, -1]);
  assert.deepStrictEqual([v.passed, v.received, v.trick], [[], [], []]);
  assert.deepStrictEqual(v.points, [0, 0, 0, 0]);
  assert.strictEqual(v.hand.length, 13);
});

test('leekha: who loses the game', async () => {
  const { mod, g } = await make('leekha');
  const O = mod.outcome;
  assert.strictEqual(O([100, 0, 0, 0], true), null);
  assert.deepStrictEqual(O([101, 0, 50, 0], true), { winner: 1, losers: [0] });
  assert.deepStrictEqual(O([0, 105, 0, 3], true), { winner: 0, losers: [1] });
  assert.deepStrictEqual(O([101, 0, 101, 0], true), { winner: 1, losers: [0, 2] });
  assert.deepStrictEqual(O([101, 101, 10, 0], true), { winner: 1, losers: [0] }, 'opponents tied: the higher team total loses');
  assert.deepStrictEqual(O([101, 101, 0, 0], true), { winner: -1, losers: [0, 1] }, 'team totals tied too: a draw');
  assert.deepStrictEqual(O([101, 0, 0, 0], false), { losers: [0] });
  assert.deepStrictEqual(O([101, 101, 0, 0], false), { losers: [0, 1] });
  assert.deepStrictEqual(mod.turnOver({ winner: 1, losers: [0] }, 1), { winner: 0, losers: [3] });
  assert.deepStrictEqual(mod.turnOver({ losers: [0, 1] }, 2), { losers: [2, 3] });
  assert.strictEqual(mod.turnOver(null, 2), null);
  g.startHand(0, [150, 0, 0, 0], [0, 0, 0, 0]);
  finish(g);
  assert.deepStrictEqual(g.handResult([150, 0, 0, 0], [0, 0, 0, 0]).over, { winner: 1, losers: [0] });
  const solo = (await make('leekha', { partnership: false })).g;
  solo.startHand(0, [150, 0, 0, 0], [0, 0, 0, 0]);
  finish(solo);
  assert.deepStrictEqual(solo.handResult([150, 0, 0, 0], [0, 0, 0, 0]).over, { losers: [0] });
});

test('leekha: a deal loads before passing and refuses bad deals', async () => {
  const { g } = await make('leekha');
  g.startHand(1, [0, 0, 0, 0], [0, 0, 0, 0]);
  const deal = g.deal(), moves = [];
  for (let i = 0; i < 10; i++) {
    const s = g.toAct()[0], m = g.bot(s, 'easy', 0);
    assert.strictEqual(g.apply(s, m), true);
    moves.push([s, m]);
  }
  const g2 = (await make('leekha', {}, 99)).g;
  assert.strictEqual(g2.load(1, deal, [0, 0, 0, 0], [0, 0, 0, 0]), true);
  for (const [s, m] of moves) assert.strictEqual(g2.apply(s, m), true);
  for (let s = 0; s < 4; s++) assert.deepStrictEqual(g2.view(s, false), g.view(s, false));
  assert.strictEqual(g2.load(1, deal.slice(1), [0, 0, 0, 0], [0, 0, 0, 0]), false);
  assert.strictEqual(g2.load(1, deal.map((s, c) => (c === 0 ? '1' : s)), [0, 0, 0, 0], [0, 0, 0, 0]), false);
  assert.strictEqual(g2.load(1, deal.map((s, c) => (c === deal.indexOf(0) ? 1 : s)), [0, 0, 0, 0], [0, 0, 0, 0]), false);
});

(async () => {
  for (const [name, fn] of tests) { await fn(); console.log('ok:', name); }
  console.log('mp_games: all passed');
})().catch(e => { console.error(e); process.exit(1); });
