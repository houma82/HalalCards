'use strict';
// What an online hand records, from real server records: each game's module plays a hand, the record is
// turned for a receiver as the room sends it, and Stats.onlineHand must read the receiver's own figures.
const assert = require('assert');
const H = require('./mp_helpers.js');
const Stats = require('../web/stats.js');

async function make(id, rules = {}, seed = 1) {
  const mod = H.games[id];
  const full = Object.fromEntries(Object.entries(mod.rules).map(([k, v]) => [k, Object.hasOwn(rules, k) ? rules[k] : v[0]]));
  return { mod, g: mod.create(await H.instantiate(mod), full, seed) };
}
function finish(g) {
  for (let i = 0; i < 400 && !['handOver', 'thrown'].includes(g.phase()); i++) {
    const s = g.toAct()[0];
    assert.strictEqual(g.apply(s, g.bot(s, 'easy', 0)), true);
  }
}
// The handOver message as the room sends it to seat p.
const message = (mod, r, p) => ({ t: 'handOver', record: mod.turnRecord(r.record, p), scores: mod.turnScores(r.scores, p), over: mod.turnOver(r.over, p) });
const turned = (x, p) => [0, 1, 2, 3].map(i => x[(i + p) % 4]);

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('leekha: points, team points, fresh, perfect-play record and result for each receiver', async () => {
  for (const partnership of [true, false]) {
    for (const sc of [[0, 0, 0, 0], [30, 50, 40, 60]]) {
      const { mod, g } = await make('leekha', { partnership }, 3);
      g.startHand(1, sc, [0, 0, 0, 0]);
      finish(g);
      const r = g.handResult(sc, [0, 0, 0, 0]), rec = r.record;
      for (let p = 0; p < 4; p++) {
        const rules = { mode: partnership ? 'team' : 'solo', passRestrict: true, queenFirst: true, avoid: true };
        const o = Stats.onlineHand('leekha', message(mod, r, p), rules);
        assert.strictEqual(o.hand.pts, rec.points[p]);
        assert.strictEqual(o.hand.team, partnership ? rec.points[p] + rec.points[(p + 2) % 4] : null);
        assert.strictEqual(o.fresh, sc.every(x => x === 0));
        assert.deepStrictEqual(o.game.rules, rules);
        assert.strictEqual(o.sig, turned(rec.dealt, p).map(h => h.join('.')).join('/'));
        assert.deepStrictEqual(o.perfect.dealt, turned(rec.dealt, p));
        assert.strictEqual(o.perfect.leader, (rec.leader + 4 - p) % 4);
        assert.strictEqual(o.perfect.solo, !partnership);
        assert.deepStrictEqual(o.perfect.rules, { partnership: partnership ? 1 : 0, passRestrict: 1, queenFirst: 1, avoid: 1 });
        assert.strictEqual(o.result, null);
      }
    }
  }
  // Results: the losing player's team loses; a tie between teams is a draw.
  const m = losers => ({ record: null, scores: null, over: { losers } });
  const res = (losers, mode) => Stats.onlineResult('leekha', m(losers), mode === 'team');
  assert.strictEqual(res([0], 'team'), 'loss');
  assert.strictEqual(res([2], 'team'), 'loss');
  assert.strictEqual(res([1], 'team'), 'win');
  assert.strictEqual(res([0, 1], 'team'), 'draw');
  assert.strictEqual(res([2], 'solo'), 'win');
  assert.strictEqual(res([1, 3], 'solo'), 'draw');
});

test('tarneeb: score, bid, made (against the tricks taken) and fresh for each receiver', async () => {
  const seen = new Set();
  for (let seed = 1; seed <= 30; seed++) {
    const scoring = seed % 2;
    const sc = seed % 3 ? [12, 7] : [0, 0];
    const { mod, g } = await make('tarneeb', { scoring }, seed);
    g.startHand(seed % 4, sc, null);
    finish(g);
    if (g.phase() === 'thrown') continue;
    const r = g.handResult(sc, null);
    const rules = { scoring, kaboot: true, suitLimit: true, endMade: true, target: 41 };
    for (let p = 0; p < 4; p++) {
      const o = Stats.onlineHand('tarneeb', message(mod, r, p), rules);
      const c = mod.turnRecord(r.record, p).contract;
      const tricks = g.view(p, false).teamTricks;
      assert.strictEqual(o.hand.score, r.record.delta[p % 2]);
      assert.strictEqual(o.hand.bid, c.bidder === 0 ? 1 : c.bidder === 2 ? 2 : 0);
      assert.strictEqual(o.hand.made, tricks[c.bidder % 2] >= c.bid, `seed ${seed} seat ${p}`);
      assert.strictEqual(o.fresh, sc[0] === 0 && sc[1] === 0);
      assert.strictEqual(o.perfect.trump, c.trump);
      assert.deepStrictEqual(o.perfect.dealt, turned(r.record.dealt, p));
      seen.add(o.hand.made);
    }
  }
  assert.ok(seen.has(true) && seen.has(false), 'hands both made and failed were checked');
  assert.strictEqual(Stats.onlineResult('tarneeb', { over: { winner: 0 } }), 'win');
  assert.strictEqual(Stats.onlineResult('tarneeb', { over: { winner: 1 } }), 'loss');
  assert.strictEqual(Stats.onlineResult('tarneeb', { over: null }), null);
});

test('400: score, team score, made, scores before the hand and fresh for each receiver', async () => {
  let checked = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const sc = seed % 2 ? [0, 0, 0, 0] : [8, -4, 15, 3];
    const { mod, g } = await make('400', {}, seed);
    g.startHand(seed % 4, sc, null);
    finish(g);
    const r = g.handResult(sc, null);
    if (r.thrown) continue;
    for (let p = 0; p < 4; p++) {
      const o = Stats.onlineHand('400', message(mod, r, p), { win13: false, target: 41 });
      const bid = r.record.bids.find(([s]) => s === p)[1];
      assert.strictEqual(o.hand.score, r.record.delta[p]);
      assert.strictEqual(o.hand.team, r.record.delta[p] + r.record.delta[(p + 2) % 4]);
      assert.strictEqual(o.hand.made, r.record.tricks[p] >= bid);
      assert.deepStrictEqual(o.perfect.totals, turned(sc, p));
      assert.strictEqual(o.fresh, sc.every(x => x === 0));
      checked++;
    }
  }
  assert.ok(checked >= 8, 'enough hands were played');
});

test('trex: score, contract, fresh, perfect-play record and result for each receiver', async () => {
  for (const partnership of [true, false]) {
    const { mod, g } = await make('trex', { partnership }, 4);
    let { scores, carry } = g.newGame();
    for (let d = 0; d < 2; d++) {
      g.startHand(0, scores, carry);
      finish(g);
      const r = g.handResult(scores, carry), rec = r.record;
      for (let p = 0; p < 4; p++) {
        const rules = { mode: partnership ? 'team' : 'solo', kind: 'kingdoms' };
        const o = Stats.onlineHand('trex', message(mod, r, p), rules);
        assert.strictEqual(o.hand.score, rec.delta[p]);
        assert.strictEqual(o.hand.contract, rec.contract);
        assert.strictEqual(o.fresh, d === 0);
        assert.deepStrictEqual(o.game.rules, rules);
        assert.deepStrictEqual(o.perfect.rules, { partnership: partnership ? 1 : 0 });
        assert.strictEqual(o.perfect.owner, (rec.owner + 4 - p) % 4);
        assert.strictEqual(o.perfect.contract, rec.contract);
        assert.deepStrictEqual(o.perfect.doubles, rec.doubles.map(([c, s]) => [c, (s + 4 - p) % 4]));
        assert.deepStrictEqual(o.perfect.dealt, turned(rec.dealt, p));
        assert.deepStrictEqual(o.perfect.hist, rec.play);
        assert.strictEqual(o.perfect.claimAt, null);
        assert.strictEqual(o.result, null);
      }
      ({ scores, carry } = r);
    }
  }
  const res = (winners, team) => Stats.onlineResult('trex', { over: { winners } }, team);
  assert.strictEqual(res([0, 2], true), 'win');
  assert.strictEqual(res([1, 3], true), 'loss');
  assert.strictEqual(res([0, 1, 2, 3], true), 'draw');
  assert.strictEqual(res([0], false), 'win');
  assert.strictEqual(res([2], false), 'loss');
  assert.strictEqual(res([0, 3], false), 'draw');
  assert.strictEqual(res([1, 3], false), 'loss');
});

test('trex: an online deal replays for perfect play from a turned record', async () => {
  const { mod, g } = await make('trex', {}, 6);
  const { scores, carry } = g.newGame();
  g.startHand(0, scores, carry);
  const o0 = g.toAct()[0];
  assert.strictEqual(g.apply(o0, { contract: 5 }), false);
  assert.strictEqual(g.apply(o0, { contract: 1 }), true); // Queens, so doubles are part of the replay
  finish(g);
  const r = g.handResult(scores, carry);
  const W = await H.instantiate(mod);
  const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
  const per = { dd_analyze: 3 }; // dd_analyze returns how many cards, each a (card, value, status) triple
  const api = { call: async (fn, ...a) => W[fn](...a), list: async (fn, ...a) => out(W[fn](...a) * (per[fn] || 1)),
    setOut: async v => new Int32Array(W.memory.buffer, W.out_ptr(), 52).set(v) };
  for (const p of [0, 1]) {
    W.init(1);
    const lost = await Stats.perfectTrex(api, Stats.onlineHand('trex', message(mod, r, p), { mode: 'team', kind: 'kingdoms' }).perfect);
    assert.ok(typeof lost === 'number' && lost >= 0, `seat ${p}: ${lost}`);
  }
});

(async () => {
  let fails = 0;
  for (const [name, fn] of tests) {
    try { await fn(); } catch (e) { fails++; console.log('FAIL ' + name + '\n  ' + (e && e.message)); }
  }
  console.log(fails ? `${fails} failures` : 'stats_online: all passed');
  process.exit(fails ? 1 : 0);
})();
