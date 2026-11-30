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

test('one device per seat, and the seat comes back with its token', async () => {
  const { env, a } = await started();
  const a2 = await env.join('Ali', a.token);
  assert.strictEqual(a.closed, true);
  assert.strictEqual(a.last('notice').k, 'mp.otherDevice');
  assert.strictEqual(a2.last('welcome').host, true);
  assert.strictEqual(a2.last('view').V.hand.length, 13);
  assert.strictEqual(env.room.st.people.length, 2);
  const before = JSON.stringify(env.room.st), n = a.msgs.length;
  await a.send({ t: 'move', m: { play: a.last('view').V.hand[0] } }); // the old device is ignored
  assert.strictEqual(JSON.stringify(env.room.st), before);
  assert.strictEqual(a.msgs.length, n);
  const stranger = await env.join('Ali', 'f'.repeat(32)); // an unknown token is a new person, here a late joiner
  assert.strictEqual(stranger.last('notice').k, 'mp.waitHost');
  assert.deepStrictEqual(env.errors, []);
});

test('a dropped player keeps the seat for 60 seconds, then a bot plays it until they return', async () => {
  const { env, a, b } = await started();
  assert.ok(await H.drive(env, [a, b], () => H.myTurn(b)));
  const n = env.room.st.hand.moves.length;
  await env.room.disconnect(b.id);
  assert.strictEqual(a.last('notice').k, 'mp.dropped');
  assert.strictEqual(a.last('notice').p.seat, 1);
  await env.tick(30000);
  const b2 = await env.join('Badr', b.token); // back within the hold
  await env.tick(60000);
  assert.strictEqual(env.room.st.hand.moves.length, n, 'nobody may play for a player who came back');
  assert.ok(H.myTurn(b2));
  await env.room.disconnect(b2.id);
  await env.tick(59000);
  assert.strictEqual(env.room.st.hand.moves.length, n);
  await env.tick(2000);
  assert.ok(env.room.st.hand.moves.length > n);
  assert.strictEqual(env.room.st.hand.moves[n][0], 1);
  assert.ok(a.all('notice').some(m => m.k === 'mp.botFor'));
  const b3 = await env.join('Badr', b.token);
  assert.strictEqual(env.room.st.people.find(p => p.name === 'Badr').away, false);
  assert.strictEqual(a.last('notice').k, 'mp.back');
  assert.ok(b3.last('view'));
  assert.deepStrictEqual(env.errors, []);
});

test('the host role passes on when the host drops or leaves', async () => {
  const { env, a, b } = await started();
  await env.room.disconnect(a.id);
  assert.strictEqual(b.last('lobby').host, true);
  assert.ok(b.all('notice').some(m => m.k === 'mp.newHost'));
  const c = await env.join('Cara');
  assert.strictEqual(b.last('asks').list[0].name, 'Cara'); // requests go to the new host
  const a2 = await env.join('Ali', a.token);
  assert.strictEqual(a2.last('lobby').host, false);
  assert.strictEqual(a2.last('asks'), null);
  await b.send({ t: 'leave' });
  assert.strictEqual(b.closed, true);
  assert.strictEqual(a2.last('lobby').host, true);
  assert.strictEqual(a2.last('asks').list[0].name, 'Cara');
  assert.strictEqual(env.room.st.seats[1], null);
  assert.ok(a2.all('notice').some(m => m.k === 'mp.left'));
  const b2 = await env.join('Badr', b.token); // a token whose person left is a stranger's
  assert.strictEqual(b2.last('notice').k, 'mp.waitHost');
  assert.notStrictEqual(b2.token, b.token);
  assert.ok(await H.drive(env, [a2], () => env.room.st.handNo >= 2), 'play goes on with a bot in the seat');
  assert.ok(c.last('view'));
  assert.deepStrictEqual(env.errors, []);
});

test('late joiners wait for the host, who admits or refuses them', async () => {
  const { env, a, b } = await started();
  const c = await env.join('Cara');
  assert.strictEqual(c.last('notice').k, 'mp.waitHost');
  assert.deepStrictEqual(c.last('view').V.hand, []);
  const ask = a.last('asks').list;
  assert.deepStrictEqual(ask, [{ id: c.last('welcome').you, name: 'Cara', seats: [2, 3] }]);
  assert.strictEqual(b.last('asks'), null);
  await b.send({ t: 'admit', id: ask[0].id, seat: 3 });
  assert.strictEqual(b.last('error').k, 'mp.hostOnly');
  await a.send({ t: 'admit', id: ask[0].id, seat: 1 });
  assert.strictEqual(a.last('error').k, 'mp.seatTaken');
  await a.send({ t: 'admit', id: 999, seat: 3 });
  assert.strictEqual(a.last('error').k, 'mp.badMessage');
  await a.send({ t: 'admit', id: ask[0].id, seat: 3 });
  assert.strictEqual(c.last('notice').k, 'mp.admitted');
  assert.deepStrictEqual(a.last('asks').list, []);
  const d = await env.join('Dana');
  const dAsk = a.last('asks').list;
  assert.deepStrictEqual(dAsk.map(x => x.seats), [[2]]);
  await a.send({ t: 'refuse', id: dAsk[0].id });
  assert.strictEqual(d.last('error').k, 'mp.refused');
  assert.strictEqual(d.closed, true);
  assert.ok(await H.drive(env, [a, b], () => env.room.st.phase === 'handOver'));
  await c.send({ t: 'next' });
  assert.strictEqual(c.last('error').k, 'mp.notNow');
  await a.send({ t: 'next' });
  await a.send({ t: 'next' });
  assert.strictEqual(env.room.st.phase, 'handOver', 'one player twice is not everyone');
  assert.ok(await H.drive(env, [a, b], () => env.room.st.handNo >= 2));
  assert.strictEqual(env.room.st.seats[3], c.last('welcome').you);
  assert.strictEqual(c.last('view').V.hand.length, 13);
  assert.deepStrictEqual(env.errors, []);
});

test('the turn timer plays one move for a player who runs out of time', async () => {
  const { env, a, b } = await started({ timer: 30 });
  assert.ok(await H.drive(env, [a, b], () => H.myTurn(a)));
  const n = env.room.st.hand.moves.length;
  await env.tick(29000);
  assert.strictEqual(env.room.st.hand.moves.length, n);
  await env.tick(1500);
  assert.ok(env.room.st.hand.moves.length > n);
  assert.strictEqual(env.room.st.hand.moves[n][0], 0);
  assert.strictEqual(env.room.st.seats[0], a.last('welcome').you);
  assert.strictEqual(env.room.st.people[0].away, false);
  assert.deepStrictEqual(env.errors, []);
});

// ---- run ----
(async () => {
  for (const [name, fn] of tests) { await fn(); console.log('ok:', name); }
  console.log('mp_room: all passed');
})().catch(e => { console.error(e); process.exit(1); });
