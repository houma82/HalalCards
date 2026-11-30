'use strict';
// The multiplayer Room with the Tarneeb module: lobby, whole games, refusals, connections, late joins,
// timers, deletion, limits and restarts. Fake clients, a fake clock and an in-memory store.
const assert = require('assert');
const H = require('./mp_helpers.js');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const EASY = { level: 'easy', style: 0 };

// A started game: Ali (host) at seat 0, Badr at seat 1, Easy bots at seats 2 and 3, target 31.
async function started(opts = {}) {
  const env = H.newEnv(opts);
  await env.room.create('tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 1 });
  await a.send({ t: 'setup', rules: { target: 31 }, bots: [null, null, EASY, EASY], timer: opts.timer || 0 });
  await a.send({ t: 'start' });
  return { env, a, b };
}

test('lobby: host, seats, setup and refusals', async () => {
  const env = H.newEnv();
  assert.strictEqual(await env.room.create('tarneeb'), true);
  assert.strictEqual(await H.newEnv().room.create('chess'), false);
  const a = await env.join('Ali'), b = await env.join('Badr');
  assert.strictEqual(a.last('welcome').host, true);
  assert.strictEqual(b.last('welcome').host, false);
  assert.match(a.token, /^[0-9a-f]{32}$/);
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 0 });
  assert.strictEqual(b.last('error').k, 'mp.seatTaken');
  await b.send({ t: 'sit', seat: 1 });
  const lob = b.last('lobby'); // Badr sits at engine seat 1, so Badr sees their own seat at 0 and Ali at 3
  assert.strictEqual(lob.seats[0].name, 'Badr');
  assert.strictEqual(lob.seats[3].name, 'Ali');
  assert.strictEqual(lob.seats[3].host, true);
  assert.deepStrictEqual(lob.seats[1].bot, { level: 'normal', style: 0 });
  await b.send({ t: 'setup', rules: {}, bots: [null, null, null, null], timer: 0 });
  assert.strictEqual(b.last('error').k, 'mp.hostOnly');
  await b.send({ t: 'start' });
  assert.strictEqual(b.last('error').k, 'mp.hostOnly');
  await a.send({ t: 'setup', rules: { target: 50 }, bots: [null, null, null, null], timer: 0 });
  assert.strictEqual(a.last('error').k, 'mp.badMessage');
  await a.send({ t: 'setup', rules: { nope: 1 }, bots: [null, null, null, null], timer: 0 });
  assert.strictEqual(a.last('error').k, 'mp.badMessage');
  await a.send({ t: 'setup', rules: { target: 31 }, bots: [null, null, { level: 'hard', style: 4 }, null], timer: 60 });
  const l2 = b.last('lobby');
  assert.strictEqual(l2.rules.target, 31);
  assert.strictEqual(l2.timer, 60);
  assert.deepStrictEqual(l2.seats[1].bot, { level: 'hard', style: 4 }); // Ali's seat 2 is Badr's seat 1
  await a.send({ t: 'move', m: { play: 0 } });
  assert.strictEqual(a.last('error').k, 'mp.notNow');
  await a.send('garbage');
  assert.strictEqual(a.last('error').k, 'mp.badMessage');
  await a.send({ t: 'hello', v: H.VERSION, name: 'Again' });
  assert.strictEqual(a.last('error').k, 'mp.badMessage');
  const c = env.connect();
  await c.send({ t: 'hello', v: 999, name: 'Old' });
  assert.strictEqual(c.last('error').k, 'mp.update');
  assert.strictEqual(c.closed, true);
  const d = env.connect();
  await d.send({ t: 'hello', v: H.VERSION, name: '‮' });
  assert.strictEqual(d.last('error').k, 'mp.badName');
  const e = await env.join('Eli');
  await e.send({ t: 'start' });
  assert.strictEqual(e.last('error').k, 'mp.hostOnly');
  await a.send({ t: 'stand' });
  await a.send({ t: 'start' });
  assert.strictEqual(a.last('error').k, 'mp.sitFirst');
  assert.deepStrictEqual(env.errors, []);
});

test('a whole game with two players and two bots', async () => {
  const { env, a, b } = await started();
  assert.strictEqual(a.last('view').V.hand.length, 13);
  assert.strictEqual(b.last('view').V.hand.length, 13);
  assert.ok(await H.drive(env, [a, b], () => env.room.st.phase === 'gameOver'), 'the game did not end');
  const ho = a.last('handOver');
  assert.ok(ho.over && (ho.over.winner === 0 || ho.over.winner === 1));
  assert.strictEqual(ho.record.dealt.length, 4);
  assert.ok(ho.record.dealt.every(h => h.length === 13));
  assert.ok(Math.max(...ho.scores) >= 31 || ho.record.kaboot >= 0);
  const kinds = a.msgs.map(m => m.t);
  assert.ok(kinds.includes('event'));
  assert.ok(kinds.lastIndexOf('event') < kinds.lastIndexOf('view'));
  assert.deepStrictEqual(b.last('handOver').scores, [ho.scores[1], ho.scores[0]]); // Badr is on the other team
  await b.send({ t: 'rematch' });
  assert.strictEqual(b.last('error').k, 'mp.hostOnly');
  await a.send({ t: 'rematch' });
  assert.strictEqual(env.room.st.phase, 'hand');
  assert.deepStrictEqual(env.room.st.scores, [0, 0]);
  assert.deepStrictEqual(env.errors, []);
});

test('moves out of turn, illegal moves and moves for others are refused', async () => {
  const { env, a, b } = await started();
  assert.ok(await H.drive(env, [a, b], () => { const v = a.last('view').V; return v.phase === 2 && v.turn === 0 && v.legal.length > 0; }));
  const v = a.last('view').V, before = JSON.stringify(env.room.st);
  await b.send({ t: 'move', m: { play: b.last('view').V.hand[0] } });
  assert.strictEqual(b.last('error').k, 'mp.notYourTurn');
  const notMine = [...Array(52).keys()].find(c => !v.hand.includes(c));
  await a.send({ t: 'move', m: { play: notMine } });
  assert.strictEqual(a.last('error').k, 'mp.illegal');
  const notLegal = v.hand.find(c => !v.legal.includes(c));
  if (notLegal !== undefined) {
    await a.send({ t: 'move', m: { play: notLegal } });
    assert.strictEqual(a.last('error').k, 'mp.illegal');
  }
  await a.send({ t: 'move', m: { bid: 9, suit: 1 } });
  assert.strictEqual(a.last('error').k, 'mp.illegal');
  await a.send({ t: 'next' });
  assert.strictEqual(a.last('error').k, 'mp.notNow');
  await a.send({ t: 'sit', seat: 2 });
  assert.strictEqual(a.last('error').k, 'mp.notNow');
  assert.strictEqual(JSON.stringify(env.room.st), before);
  await a.send({ t: 'move', m: { play: v.legal[0] } });
  assert.notStrictEqual(JSON.stringify(env.room.st), before);
  assert.deepStrictEqual(env.errors, []);
});

// ---- run ----
(async () => {
  for (const [name, fn] of tests) { await fn(); console.log('ok:', name); }
  console.log('mp_room: all passed');
})().catch(e => { console.error(e); process.exit(1); });
