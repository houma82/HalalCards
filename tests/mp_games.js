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
  const W = await H.instantiate(mod);
  return { mod, W, g: mod.create(W, full, seed) };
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

test('every game: auto(seat) is the engine\'s auto_card for the seat to play, -1 for the others and outside play', async () => {
  for (const id of ['tarneeb', '400', 'leekha', 'trex']) {
    let hits = 0, checks = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const { g, W } = await make(id, {}, seed);
      const { scores, carry } = g.newGame();
      g.startHand(seed % 4, scores, carry);
      for (let i = 0; i < 400 && !['handOver', 'thrown'].includes(g.phase()); i++) {
        const who = g.toAct();
        for (let s = 0; s < 4; s++) {
          const want = g.phase() === 'play' && who.includes(s) ? W.auto_card(s) : -1;
          assert.strictEqual(g.auto(s), want, `${id} seed ${seed} seat ${s} in ${g.phase()}`);
          checks++; if (want >= 0) hits++;
        }
        const s = who[0];
        assert.strictEqual(g.apply(s, g.bot(s, 'easy', 0)), true);
      }
    }
    assert.ok(hits > 0, `${id}: auto never fired in ${checks} checks`);
  }
});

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

test('Tarneeb, 400 and Trex: the claim is a room rule, on by default, and never changes the result', async () => {
  const starts = {
    tarneeb: (g, seed) => g.startHand(seed % 4, [0, 0], null),
    400: (g, seed) => g.startHand(seed % 4, [0, 0, 0, 0], null),
    // one open trick contract for every seat (King, Queens, Diamonds, Tricks in turn), so the owner must play it
    trex: (g, seed) => g.startHand(0, [0, 0, 0, 0], { first: -1, kingdom: 0, used: [0, 1, 2, 3].map(() => 31 & ~(1 << (seed % 4))), dealsDone: 0, results: [] }),
  };
  const scoreOf = (id, res) => (id === 'trex' ? res.record.points : res.scores);
  for (const id of ['tarneeb', '400', 'trex']) {
    const { mod } = await make(id);
    assert.deepStrictEqual(mod.rules.endClaim, [true, false], id);
    let claims = 0;
    for (let seed = 1; seed <= 120 && claims < 3; seed++) {
      const res = [];
      let view = null;
      for (const endClaim of [true, false]) {
        const { g } = await make(id, { endClaim }, seed);
        starts[id](g, seed);
        for (let i = 0; i < 400 && !['handOver', 'thrown'].includes(g.phase()); i++) {
          const s = g.toAct()[0];
          assert.strictEqual(g.apply(s, g.bot(s, 'easy', 0)), true);
        }
        if (g.phase() === 'thrown') break;
        assert.strictEqual(g.phase(), 'handOver', `${id} seed ${seed}`);
        if (endClaim && id === 'tarneeb') view = g.view(1, false);
        res.push(g.handResult(id === 'tarneeb' ? [0, 0] : [0, 0, 0, 0], id === 'trex' ? { first: -1, kingdom: 0, used: [0, 0, 0, 0], dealsDone: 0, results: [] } : null));
      }
      if (res.length < 2) continue;
      const [on, off] = res;
      assert.deepStrictEqual(scoreOf(id, on), scoreOf(id, off), `${id} seed ${seed}: same result`);
      assert.deepStrictEqual([off.record.claimer, off.record.claimAt], [-1, 13]);
      const r = on.record;
      if (r.claimer < 0) { assert.strictEqual(r.claimAt, 13); continue; }
      claims++;
      assert.ok(r.claimAt >= 1 && r.claimAt <= 11, `${id}: claimAt ${r.claimAt}`);
      if (id !== 'trex') assert.strictEqual(r.play.length, 52, 'a claim plays the rest out');
      assert.strictEqual(mod.turnRecord(r, 1).claimer, (r.claimer + 3) % 4);
      if (view) assert.strictEqual(view.claimer, (r.claimer + 3) % 4, 'the Tarneeb view names the claimer, turned');
    }
    assert.ok(claims >= 1, `${id}: claims seen ${claims}`);
  }
});

test('leekha: the early ends are room rules, on by default, and never change the hand\'s points', async () => {
  const { mod } = await make('leekha');
  assert.deepStrictEqual(mod.rules.endPoints, [true, false]);
  assert.deepStrictEqual(mod.rules.endClaim, [true, false]);
  const seen = { points: 0, claim: 0 };
  for (let seed = 1; seed <= 200 && !(seen.points >= 2 && seen.claim >= 2); seed++) {
    const res = [];
    for (const on of [true, false]) {
      const { g } = await make('leekha', { endPoints: on, endClaim: on }, seed);
      g.startHand(seed % 4, [0, 0, 0, 0], [0, 0, 0, 0]);
      finish(g);
      assert.strictEqual(g.phase(), 'handOver');
      assert.deepStrictEqual(g.toAct(), []);
      assert.strictEqual(g.view(0, false).turn, -1);
      res.push(g.handResult([0, 0, 0, 0], [0, 0, 0, 0]));
    }
    const [on, off] = res;
    assert.deepStrictEqual(on.record.points, off.record.points, `seed ${seed}: same points`);
    assert.strictEqual(on.record.qsTaker, off.record.qsTaker);
    assert.deepStrictEqual([off.record.end, off.record.endedAt, off.record.claimer, off.record.play.length], [null, 13, -1, 52]);
    const r = on.record;
    if (r.end === 'points') {
      seen.points++;
      assert.strictEqual(r.play.length, r.endedAt * 4, 'the hand stops at the trick that took the last point');
      assert.strictEqual(r.claimer, -1);
    } else if (r.end === 'claim') {
      seen.claim++;
      assert.strictEqual(r.play.length, 52, 'a claim plays the rest out');
      assert.ok(r.claimer >= 0 && r.endedAt <= 11);
      assert.strictEqual(mod.turnRecord(r, 1).claimer, (r.claimer + 3) % 4);
    } else assert.deepStrictEqual([r.end, r.endedAt, r.claimer], [null, 13, -1]);
  }
  assert.ok(seen.points > 0 && seen.claim > 0, `early ends seen: ${JSON.stringify(seen)}`);
});

test('leekha: no move is taken once the points are all out', async () => {
  for (let seed = 1; seed <= 200; seed++) {
    const { g, W } = await make('leekha', { endClaim: false }, seed);
    g.startHand(0, [0, 0, 0, 0], [0, 0, 0, 0]);
    finish(g);
    if (W.get_tricks_done() === 13) continue;
    const t = W.get_turn(), n = W.legal_list(t);
    assert.ok(n > 0, 'the engine still has cards to play');
    assert.strictEqual(g.apply(t, { play: new Int32Array(W.memory.buffer, W.out_ptr(), 1)[0] }), false);
    return;
  }
  assert.fail('no hand ended on points');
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

// Trex: a whole game of bots, recording each step for the checks below.
function trexBots(g, level = 'easy') {
  for (let i = 0; i < 400 && !['handOver', 'thrown'].includes(g.phase()); i++) {
    const s = g.toAct()[0];
    assert.strictEqual(g.apply(s, g.bot(s, level, 0)), true, `bot move refused in ${g.phase()}`);
  }
  assert.ok(['handOver', 'thrown'].includes(g.phase()));
}
const holder = (deal, c) => deal[c];
const H7 = 44, KH = 50, QUEENS = [10, 23, 36, 49];

test('Trex: the first owner holds the 7 of hearts; only the owner chooses, only open contracts', async () => {
  const { g } = await make('trex');
  const { scores, carry } = g.newGame();
  g.startHand(2, scores, carry);
  const deal = g.deal(), o = holder(deal, H7);
  assert.strictEqual(g.phase(), 'choose');
  assert.deepStrictEqual(g.toAct(), [o]);
  assert.strictEqual(g.view(o, false).owner, 0);
  assert.strictEqual(g.view(o, false).turn, 0);
  assert.strictEqual(g.view(o, false).open, 31);
  assert.strictEqual(g.apply((o + 1) % 4, { contract: 2 }), false, 'not the owner');
  assert.strictEqual(g.apply(o, { contract: 5 }), false, 'Complex is not a Kingdoms contract');
  assert.strictEqual(g.apply(o, { contract: 2, play: 3 }), false, 'one key only');
  assert.strictEqual(g.apply(o, { play: 3 }), false, 'no play before the contract');
  assert.strictEqual(g.apply(o, { contract: 2 }), true);
  assert.strictEqual(g.phase(), 'play');
  assert.strictEqual(g.view(0, false).contract, 2);
  trexBots(g);
  const r = g.handResult(scores, carry);
  assert.strictEqual(r.carry.first, o);
  assert.strictEqual(r.carry.used[o], 4);
  assert.deepStrictEqual(carry.used, [0, 0, 0, 0], 'the carry passed in is not changed');
  assert.strictEqual(r.nextDealer, o);
  assert.strictEqual(r.record.owner, o);
  assert.strictEqual(r.record.contract, 2);
  // The next deal: same owner, Diamonds closed.
  g.startHand(r.nextDealer, r.scores, r.carry);
  assert.deepStrictEqual(g.toAct(), [o]);
  assert.strictEqual(g.view(o, false).open, 31 & ~4);
  assert.strictEqual(g.apply(o, { contract: 2 }), false, 'already played');
});

test('Trex: doubles wait for every holder, stay private until all are in, and are checked', async () => {
  const { g } = await make('trex', {}, 5);
  const { scores, carry } = g.newGame();
  g.startHand(0, scores, carry);
  const deal = g.deal(), o = holder(deal, H7);
  assert.strictEqual(g.apply(o, { contract: 1 }), true); // Queens
  assert.strictEqual(g.phase(), 'double');
  const can = [0, 1, 2, 3].filter(s => QUEENS.some(c => deal[c] === s));
  assert.deepStrictEqual(g.toAct(), can);
  const first = can[0], qMask = QUEENS.reduce((m, c, i) => (deal[c] === first ? m | (2 << i) : m), 0);
  assert.strictEqual(g.apply(first, { double: 1 }), false, 'the king does not count in Queens');
  assert.strictEqual(g.apply(first, { double: 32 }), false);
  assert.strictEqual(g.apply(first, { double: qMask }), true);
  assert.strictEqual(g.apply(first, { double: 0 }), false, 'declared once');
  assert.ok(!g.toAct().includes(first));
  for (const s of [0, 1, 2, 3]) {
    const V = g.view(s, false);
    assert.deepStrictEqual(V.doubled, [], 'nothing is public yet');
    assert.strictEqual(V.myDouble, s === first ? qMask : can.includes(s) ? -1 : 0, 'own declaration only; a seat with nothing to double has declared none');
    assert.deepStrictEqual(V.dblDone, [s === first || !can.includes(s), false, false, false], 'only your own progress: the rest would show who holds a queen');
  }
  for (const s of can.slice(1)) {
    const mask = QUEENS.reduce((m, c, i) => (deal[c] === s ? m | (2 << i) : m), 0);
    const bad = 30 & ~mask;
    if (bad) assert.strictEqual(g.apply(s, { double: bad }), false, 'a queen not held');
    assert.strictEqual(g.apply(s, { double: 0 }), true);
  }
  assert.strictEqual(g.phase(), 'play');
  const V = g.view(first, false);
  assert.strictEqual(V.doubled.length, 2 * QUEENS.filter(c => deal[c] === first).length);
  for (let i = 1; i < V.doubled.length; i += 2) assert.strictEqual(V.doubled[i], 0, 'doubled by the viewer');
  assert.strictEqual(V.myDouble, -1);
  assert.strictEqual(g.view(first, true).hand.length, 0, 'spectators see no hand');
  trexBots(g);
  assert.deepStrictEqual(g.handResult(scores, carry).record.doubles.map(d => d[1]).filter(s => s !== first), []);
});

test('Trex: a layout pass only without a legal card; bots and the timer pass for a seat with none', async () => {
  let checked = 0;
  for (let seed = 1; seed <= 30 && checked < 3; seed++) {
    const { g } = await make('trex', {}, seed);
    const { scores, carry } = g.newGame();
    g.startHand(0, scores, carry);
    assert.strictEqual(g.apply(g.toAct()[0], { contract: 4 }), true);
    for (let i = 0; i < 300 && g.phase() === 'play'; i++) {
      const s = g.toAct()[0], V = g.view(s, false);
      if (V.legal.length) assert.strictEqual(g.apply(s, { pass: 0 }), false, 'a pass with a legal card');
      else { assert.deepStrictEqual(g.bot(s, 'easy', 0), { pass: 0 }); assert.strictEqual(g.apply(s, { pass: 1 }), false); checked++; }
      assert.strictEqual(g.apply(s, g.bot(s, 'easy', 0)), true);
    }
    assert.strictEqual(g.phase(), 'handOver');
    if (checked) assert.ok(g.handResult(scores, carry).record.play.includes(52), 'a pass is recorded as 52');
  }
  assert.ok(checked >= 3, `passes seen: ${checked}`);
});

test('Trex: rules saved before the redeal rule existed (no redeal2) play on without redealing', async () => {
  const deal = Array.from({ length: 52 }, (_, c) => c % 4);
  for (const [two, other] of [[0, 1], [26, 5], [39, 9]]) { deal[other] = deal[two]; deal[two] = 1; }
  const mod = H.games.trex, W = await H.instantiate(mod);
  const g = mod.create(W, { partnership: true, complex: false }, 1);
  const { scores, carry } = g.newGame();
  assert.strictEqual(g.load(0, deal, scores, carry), true);
  assert.strictEqual(g.apply(0, { contract: 4 }), true);
  assert.strictEqual(g.phase(), 'play', 'a missing key reads as off, so an old room replays as it was played');
});

test('Trex: four 2s in one hand redeal when Trex is chosen; the holder is named and the same owner chooses again', async () => {
  const deal = Array.from({ length: 52 }, (_, c) => c % 4); // the 7 of hearts (44) is seat 0's
  for (const [two, other] of [[0, 1], [26, 5], [39, 9]]) { deal[other] = deal[two]; deal[two] = 1; } // seat 1 gets every 2
  for (const redeal2 of [true, false]) {
    const { g } = await make('trex', { redeal2 });
    const { scores, carry } = g.newGame();
    assert.strictEqual(g.load(0, deal, scores, carry), true);
    assert.deepStrictEqual(g.toAct(), [0]);
    assert.strictEqual(g.apply(0, { contract: 4 }), true);
    if (!redeal2) { assert.strictEqual(g.phase(), 'play', 'the rule off plays Trex'); continue; }
    assert.strictEqual(g.phase(), 'thrown');
    assert.deepStrictEqual(g.toAct(), []);
    assert.strictEqual(g.view(1, false).turn, -1);
    const r = g.handResult(scores, carry);
    assert.strictEqual(r.thrown, true);
    assert.strictEqual(r.record, null);
    assert.deepStrictEqual(r.notice, { k: 'mp.redeal2', seat: 1 });
    assert.deepStrictEqual(r.scores, scores);
    assert.strictEqual(r.carry.first, 0, 'the owner is kept');
    assert.strictEqual(r.carry.dealsDone, 0);
    assert.deepStrictEqual(r.carry.used, [0, 0, 0, 0]);
    assert.strictEqual(r.nextDealer, 0);
    g.startHand(r.nextDealer, r.scores, r.carry);
    assert.strictEqual(g.phase(), 'choose');
    assert.deepStrictEqual(g.toAct(), [0], 'the same owner chooses again');
    assert.strictEqual(g.view(0, false).open, 31);
  }
});
test('Trex: dblGone lists each doubled card once it has been played, for every viewer', async () => {
  let checked = 0;
  for (let seed = 1; seed <= 20 && checked < 3; seed++) {
    const { g } = await make('trex', { complex: true }, seed);
    const { scores, carry } = g.newGame();
    g.startHand(0, scores, carry);
    const deal = g.deal();
    assert.strictEqual(g.apply(g.toAct()[0], { contract: 5 }), true); // Complex: all five cards may be doubled
    for (const s of g.toAct()) assert.strictEqual(g.apply(s, { double: g.view(s, false).doublable }), true); // everyone doubles all
    const played = new Set();
    for (let i = 0; i < 60 && g.phase() === 'play'; i++) {
      for (let v = 0; v < 4; v++) {
        const V = g.view(v, false), doubled = V.doubled.filter((x, k) => k % 2 === 0);
        assert.deepStrictEqual(V.dblGone, doubled.filter(c => played.has(c)), 'played doubled cards, in doubled order');
        assert.deepStrictEqual(g.view(v, true).dblGone, V.dblGone);
      }
      const s = g.toAct()[0], m = g.bot(s, 'easy', 0);
      assert.strictEqual(g.apply(s, m), true);
      played.add(m.play);
    }
    if ([...played].some(c => [50, 10, 23, 36, 49].includes(c))) checked++;
  }
  assert.ok(checked >= 3, `deals with a doubled card played: ${checked}`);
});

test('Trex: the shown 2s reach every viewer, turned to their seats, once everyone has had a layout turn', async () => {
  let seen = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const { g } = await make('trex', {}, seed);
    const { scores, carry } = g.newGame();
    g.startHand(0, scores, carry);
    const deal = g.deal();
    assert.strictEqual(g.apply(g.toAct()[0], { contract: 4 }), true);
    if (g.phase() === 'thrown') continue; // too many 2s in one hand: dealt again
    for (let i = 0; i < 4; i++) {
      for (let v = 0; v < 4; v++) assert.deepStrictEqual(g.view(v, false).shown, [], 'nothing before the fourth turn');
      const s = g.toAct()[0];
      assert.strictEqual(g.apply(s, g.bot(s, 'easy', 0)), true);
    }
    const twos = [0, 13, 26, 39], A = twos.every(c => deal[c] % 2 === 0), B = twos.every(c => deal[c] % 2 === 1);
    for (let v = 0; v < 4; v++) {
      const V = g.view(v, false), spect = g.view(v, true);
      assert.deepStrictEqual(spect.shown, V.shown, 'watchers see them too');
      assert.deepStrictEqual(V.shown, A || B ? [] : twos.flatMap(c => [c, (deal[c] - v + 4) % 4]));
    }
    if (!A && !B) seen++;
  }
  assert.ok(seen >= 6, `deals with shown 2s: ${seen}`);
});

test('Trex: a Complex game is 8 deals; partners share their team total; winners turn per viewer', async () => {
  const { g, mod } = await make('trex', { complex: true }, 3);
  let { scores, carry } = g.newGame(), r = null, deals = 0, d = 0;
  for (; deals < 20; deals++) {
    g.startHand(d, scores, carry);
    assert.ok(g.view(0, false).open === 48 || g.view(0, false).open === 16 || g.view(0, false).open === 32);
    trexBots(g);
    r = g.handResult(scores, carry);
    if (r.thrown) { ({ scores, carry } = r); d = r.nextDealer; deals--; continue; } // dealt again: not a deal of the game
    assert.strictEqual(r.scores[0], r.scores[2]);
    assert.strictEqual(r.scores[1], r.scores[3]);
    ({ scores, carry } = r);
    d = r.nextDealer;
    if (r.over) break;
  }
  assert.strictEqual(deals + 1, 8);
  assert.strictEqual(carry.results.length, 8);
  const max = Math.max(...scores);
  assert.deepStrictEqual(r.over.winners, [0, 1, 2, 3].filter(s => scores[s] === max));
  assert.deepStrictEqual(mod.turnOver({ winners: [1, 3] }, 1), { winners: [0, 2] });
  assert.deepStrictEqual(mod.turnOver(null, 1), null);
  const rec = mod.turnRecord(r.record, 1);
  assert.strictEqual(rec.owner, (r.record.owner + 3) % 4);
  assert.deepStrictEqual(rec.delta, [...r.record.delta.slice(1), r.record.delta[0]]);
  assert.strictEqual(mod.publicMove(1, 2, { double: 4 }), null);
  assert.deepStrictEqual(mod.publicMove(2, 2, { double: 4 }), { double: 4 });
});

test('Trex: individual Kingdoms keeps separate scores and moves the kingdom after five deals', async () => {
  const { g } = await make('trex', { partnership: false }, 8);
  let { scores, carry } = g.newGame(), d = 0;
  const owners = [];
  for (let i = 0; i < 6; i++) {
    g.startHand(d, scores, carry);
    owners.push(g.toAct()[0]);
    trexBots(g);
    const r = g.handResult(scores, carry);
    assert.strictEqual(r.over, null);
    ({ scores, carry } = r); d = r.nextDealer;
    if (r.thrown) { owners.pop(); i--; }
  }
  assert.ok(owners.slice(0, 5).every(o => o === owners[0]));
  assert.strictEqual(owners[5], (owners[0] + 1) % 4);
  assert.strictEqual(carry.kingdom, 1);
});

test('Trex: load rebuilds the first deal (owner from the 7 of hearts) and a later one, refusing bad deals', async () => {
  for (const later of [false, true]) {
    const { g } = await make('trex', {}, 21);
    let { scores, carry } = g.newGame();
    if (later) { g.startHand(0, scores, carry); trexBots(g); ({ scores, carry } = g.handResult(scores, carry)); }
    g.startHand(1, scores, carry);
    const deal = g.deal(), moves = [];
    for (let i = 0; i < 12; i++) {
      const s = g.toAct()[0], m = g.bot(s, 'easy', 0);
      assert.strictEqual(g.apply(s, m), true);
      moves.push([s, m]);
    }
    const g2 = (await make('trex', {}, 99)).g;
    assert.strictEqual(g2.load(3, deal, scores, carry), true);
    for (const [s, m] of moves) assert.strictEqual(g2.apply(s, m), true);
    for (let s = 0; s < 4; s++) assert.deepStrictEqual(g2.view(s, false), g.view(s, false));
    assert.strictEqual(g2.load(1, deal.slice(1), scores, carry), false);
    assert.strictEqual(g2.load(1, deal.map((s, c) => (c === 0 ? '1' : s)), scores, carry), false);
    assert.strictEqual(g2.load(1, deal.map((s, c) => (c === deal.indexOf(0) ? 1 : s)), scores, carry), false);
  }
});

(async () => {
  for (const [name, fn] of tests) { await fn(); console.log('ok:', name); }
  console.log('mp_games: all passed');
})().catch(e => { console.error(e); process.exit(1); });
