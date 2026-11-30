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

(async () => {
  for (const [name, fn] of tests) { await fn(); console.log('ok:', name); }
  console.log('mp_games: all passed');
})().catch(e => { console.error(e); process.exit(1); });
