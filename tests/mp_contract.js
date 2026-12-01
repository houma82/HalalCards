'use strict';
// Every game module in server/games/index.js against the game contract: shape, junk refused without effect,
// bots finish hands under every rule choice, and a deal plus its moves rebuilds the same game.
const assert = require('assert');
const H = require('./mp_helpers.js');

const JUNK = [null, [], {}, { x: 1 }, { play: -1 }, { play: 52 }, { play: 1.5 }, { play: '3' }, { bid: 99 }, { bid: '8' }, { bid: 1 }, { bid: 14 },
  { bid: 8, suit: 9 }, { trump: 9 }, { trump: -1 }, { pass: 'x' }, { pass: true }, { pass: [1, 2] }, { pass: [1, 1, 2] }, { pass: [0, 1, 2, 3] },
  { pass: [0, 1, 52] }, { pass: [0, 1, '2'] }, { play: 3, bid: 8 }, { pass: 1 }, { pass: -0.5 }, { contract: 6 }, { contract: -1 }, { contract: '2' },
  { double: 32 }, { double: -1 }, { double: '1' }, { double: 1.5 }, { contract: 2, double: 0 }];
const ENDS = ['handOver', 'thrown'];

async function hands(mod, rules, seed) {
  const g = mod.create(await H.instantiate(mod), rules, seed);
  let { scores, carry } = g.newGame(), dealer = seed % 4;
  for (let h = 0; h < 3; h++) {
    g.startHand(dealer, scores, carry);
    const deal = g.deal(), moves = [], snaps = new Map();
    assert.strictEqual(deal.length, 52);
    for (let s = 0; s < 4; s++) assert.strictEqual(deal.filter(x => x === s).length, 13);
    for (let guard = 0; !ENDS.includes(g.phase()); guard++) {
      assert.ok(guard < 400, 'hand does not end');
      const who = g.toAct();
      assert.ok(who.length >= 1 && who.every(s => s >= 0 && s <= 3));
      const s = who[0], before = JSON.stringify([0, 1, 2, 3].map(q => g.view(q, false)));
      for (const j of JUNK) assert.strictEqual(g.apply(s, j), false, JSON.stringify(j));
      const m = g.bot(s, 'easy', 0);
      const other = [0, 1, 2, 3].find(q => !who.includes(q));
      if (other !== undefined) assert.strictEqual(g.apply(other, m), false, 'move for a seat not on turn');
      assert.strictEqual(JSON.stringify([0, 1, 2, 3].map(q => g.view(q, false))), before, 'refused moves changed the game');
      assert.strictEqual(g.apply(s, JSON.parse(JSON.stringify(m))), true, JSON.stringify(m));
      moves.push([s, m]);
      for (let q = 0; q < 4; q++) assert.deepStrictEqual(g.view(q, true).hand, []);
      if (moves.length === 3 || moves.length === 20) snaps.set(moves.length, [0, 1, 2, 3].map(q => g.view(q, false)));
    }
    snaps.set(moves.length, [0, 1, 2, 3].map(q => g.view(q, false)));
    const g2 = mod.create(await H.instantiate(mod), rules, seed + 1000);
    assert.strictEqual(g2.load(dealer, deal, scores, carry), true);
    for (let i = 0; i < moves.length; i++) {
      assert.strictEqual(g2.apply(moves[i][0], moves[i][1]), true);
      if (snaps.has(i + 1)) assert.deepStrictEqual([0, 1, 2, 3].map(q => g2.view(q, false)), snaps.get(i + 1), `rebuilt view after ${i + 1} moves`);
    }
    assert.strictEqual(g2.phase(), g.phase());
    const r = g.handResult(scores, carry);
    assert.ok(r.nextDealer >= 0 && r.nextDealer <= 3);
    if (!r.thrown) {
      assert.strictEqual(r.record.dealt.length, 4);
      assert.deepStrictEqual(JSON.parse(JSON.stringify(mod.turnRecord(r.record, 1))), mod.turnRecord(r.record, 1));
      assert.ok(Array.isArray(mod.turnScores(r.scores, 3)));
      const o = r.over, seat = s => Number.isInteger(s) && s >= 0 && s <= 3;
      assert.ok(o === null || ((o.winner !== undefined || o.losers !== undefined || o.winners !== undefined) && (o.winner === undefined || [-1, 0, 1].includes(o.winner)) &&
        (o.losers === undefined || (o.losers.length > 0 && o.losers.every(seat))) &&
        (o.winners === undefined || (o.winners.length > 0 && o.winners.every(seat)))), JSON.stringify(o));
      assert.deepStrictEqual(JSON.parse(JSON.stringify(mod.turnOver(o, 2))), mod.turnOver(o, 2));
    }
    ({ scores, carry } = r);
    dealer = r.nextDealer;
    if (r.over) break;
  }
}

(async () => {
  for (const id of Object.keys(H.games)) {
    const mod = H.games[id];
    assert.strictEqual(mod.id, id);
    assert.strictEqual(typeof mod.wasm, 'string');
    for (const f of ['create', 'publicMove', 'turnRecord', 'turnScores', 'turnOver']) assert.strictEqual(typeof mod[f], 'function', f);
    const defaults = Object.fromEntries(Object.entries(mod.rules).map(([k, v]) => [k, v[0]]));
    const variants = [defaults];
    for (const [k, list] of Object.entries(mod.rules)) for (const v of list.slice(1)) variants.push({ ...defaults, [k]: v });
    for (let i = 0; i < variants.length; i++) await hands(mod, variants[i], 17 + i);
    console.log(`mp_contract: ${id} passed ${variants.length} rule sets`);
  }
  console.log('mp_contract: all passed');
})().catch(e => { console.error(e); process.exit(1); });
