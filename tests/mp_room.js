'use strict';
// The multiplayer Room, mostly with the Tarneeb module, plus whole games of 400 and Leekha: lobby, refusals, connections, late joins,
// timers, deletion, limits and restarts. Fake clients, a fake clock and an in-memory store.
const assert = require('assert');
const H = require('./mp_helpers.js');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const EASY = { level: 'easy', style: 0 };

// A started game: Ali (host) at seat 0, Badr at seat 1, Easy bots at seats 2 and 3. Tarneeb to 31 unless
// opts.game and opts.rules say otherwise.
async function started(opts = {}) {
  const env = H.newEnv(opts);
  await env.room.create(opts.game || 'tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 1 });
  await a.send({ t: 'setup', rules: opts.rules || { target: 31 }, bots: [null, null, EASY, EASY], timer: opts.timer || 0 });
  await b.send({ t: 'ready', on: true });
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

test('ready: the host starts only when every connected seated player is ready', async () => {
  const env = H.newEnv();
  await env.room.create('tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr'), c = await env.join('Carl');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 1 });
  await a.send({ t: 'start' });
  assert.strictEqual(a.last('error').k, 'mp.notReady');
  await b.send({ t: 'ready', on: true });
  assert.strictEqual(a.last('lobby').seats[1].ready, true);
  assert.strictEqual(a.last('lobby').seats[0].ready, false, 'the host has no Ready flag');
  await a.send({ t: 'setup', rules: { target: 31 }, bots: [null, null, null, null], timer: 0 });
  assert.strictEqual(a.last('lobby').seats[1].ready, false, 'a change of setup clears Ready');
  await a.send({ t: 'start' });
  assert.strictEqual(a.last('error').k, 'mp.notReady');
  await b.send({ t: 'ready', on: true });
  await b.send({ t: 'stand' });
  await b.send({ t: 'sit', seat: 1 });
  assert.strictEqual(a.last('lobby').seats[1].ready, false, 'standing up clears Ready');
  for (const [who, why] of [[a, 'host'], [c, 'unseated']]) {
    const n = who.all('error').length;
    await who.send({ t: 'ready', on: true });
    assert.strictEqual(who.all('error').length, n + 1, why);
    assert.strictEqual(who.last('error').k, 'mp.notNow', why);
  }
  // people and seat details
  const lob = a.last('lobby');
  assert.deepStrictEqual(lob.people, [{ id: c.last('welcome').you, name: 'Carl', waiting: false }]);
  assert.deepStrictEqual(lob.seats.map(s => s.abs), [0, 1, 2, 3]);
  assert.deepStrictEqual(lob.seats.map(s => s.id), [a.last('welcome').you, b.last('welcome').you, null, null]);
  assert.deepStrictEqual(b.last('lobby').seats.map(s => s.abs), [1, 2, 3, 0], 'abs is the room seat, whoever looks');
  // a seated player who dropped does not block Start
  await env.room.disconnect(b.id);
  await a.send({ t: 'sit', seat: 0 });
  await c.send({ t: 'sit', seat: 2 });
  await c.send({ t: 'ready', on: true });
  await a.send({ t: 'start' });
  assert.strictEqual(env.room.st.phase, 'hand');
  await c.send({ t: 'ready', on: false });
  assert.strictEqual(c.last('error').k, 'mp.notNow', 'no Ready after the lobby');
  assert.deepStrictEqual(env.errors, []);
});

test('kick in the lobby: closed, gone, and back only as a request the host admits', async () => {
  const env = H.newEnv();
  await env.room.create('tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 1 });
  const bid = b.last('welcome').you;
  await b.send({ t: 'kick', id: a.last('welcome').you });
  assert.strictEqual(b.last('error').k, 'mp.hostOnly');
  await a.send({ t: 'kick', id: a.last('welcome').you });
  assert.strictEqual(a.last('error').k, 'mp.badMessage', 'not the host');
  await a.send({ t: 'kick', id: 999 });
  assert.strictEqual(a.last('error').k, 'mp.badMessage', 'not an unknown id');
  await a.send({ t: 'kick', id: bid });
  assert.strictEqual(b.last('error').k, 'mp.kicked');
  assert.strictEqual(b.closed, true);
  assert.strictEqual(a.last('lobby').seats[1].name, null);
  assert.deepStrictEqual(a.last('lobby').people, []);
  const b2 = await env.join('Badr', b.token);
  assert.strictEqual(b2.last('welcome').token, b.token, 'the same token comes back');
  assert.strictEqual(b2.last('lobby').waiting, true);
  assert.strictEqual(b2.last('lobby').seated, false);
  const asks = a.last('asks');
  assert.strictEqual(asks.list.length, 1);
  assert.strictEqual(asks.list[0].name, 'Badr');
  assert.deepStrictEqual(asks.list[0].seats, [1, 2, 3]);
  assert.deepStrictEqual(a.last('lobby').people, [{ id: asks.list[0].id, name: 'Badr', waiting: true }]);
  await a.send({ t: 'admit', id: asks.list[0].id, seat: 2 });
  assert.strictEqual(a.last('lobby').seats[2].name, 'Badr', 'admitted in the lobby: seated at once');
  assert.strictEqual(b2.last('lobby').waiting, false);
  assert.deepStrictEqual(env.room.st.kicked, []);
  await env.room.disconnect(b2.id);
  const b3 = await env.join('Badr', b.token);
  assert.strictEqual(b3.last('lobby').waiting, false, 'a second reconnect is normal');
  assert.strictEqual(b3.last('lobby').seated, true);
  assert.deepStrictEqual(env.errors, []);
});

test('a kicked person asking to come back cannot sit, move or hold two seats', async () => {
  const env = H.newEnv();
  await env.room.create('tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 1 });
  await a.send({ t: 'kick', id: b.last('welcome').you });
  const b2 = await env.join('Badr', b.token);
  await b2.send({ t: 'sit', seat: 1 });
  assert.strictEqual(b2.last('error').k, 'mp.notNow', 'only the host lets them in');
  assert.deepStrictEqual(env.room.st.seats, [env.room.st.seats[0], null, null, null]);
  const ask = a.last('asks').list[0];
  await a.send({ t: 'admit', id: ask.id, seat: 2 });
  assert.strictEqual(env.room.st.seats.filter(x => x === ask.id).length, 1);
});

test('a waiting person cannot move even if a seat number is set', async () => {
  const { env, a, b } = await started();
  const c = await env.join('Carl');
  const p = env.room.person(c.last('welcome').you);
  p.seat = env.room.game.toAct()[0]; // as if a stale seat were left on an asker
  await c.send({ t: 'move', m: { play: 0 } });
  assert.strictEqual(c.last('error').k, 'mp.notNow');
});

test('the lobby lists at most 8 unseated people', async () => {
  const env = H.newEnv();
  await env.room.create('tarneeb');
  const a = await env.join('Ali');
  for (let i = 0; i < 10; i++) env.room.st.people.push({ id: 100 + i, name: 'P' + i, seat: -1, waiting: true, wantSeat: -1, hash: 'h' + i });
  await env.room.changed();
  assert.strictEqual(a.last('lobby').people.length, 8);
});

test('kick mid-game: a bot takes the seat, the game goes on, the kicked player may ask again', async () => {
  const { env, a, b } = await started();
  await a.send({ t: 'kick', id: b.last('welcome').you });
  assert.strictEqual(b.last('error').k, 'mp.kicked');
  assert.strictEqual(b.closed, true);
  assert.strictEqual(env.room.isBot(1), true);
  assert.deepStrictEqual(env.room.st.bots[1], { level: 'normal', style: 0 });
  assert.ok(a.all('notice').some(m => m.k === 'mp.left'));
  const b2 = await env.join('Badr', b.token);
  assert.strictEqual(b2.last('lobby').waiting, true);
  const ask = a.last('asks').list[0];
  assert.strictEqual(ask.name, 'Badr');
  assert.ok(ask.seats.includes(1), 'the seat is free for an asker');
  await a.send({ t: 'admit', id: ask.id, seat: 1 });
  assert.ok(await H.drive(env, [a, b2], () => env.room.st.handNo >= 2), 'the game goes on');
  assert.strictEqual(env.room.st.seats[1], ask.id, 'admitted for the next deal');
  assert.deepStrictEqual(env.errors, []);
});

test('the kicked list keeps the 16 latest, and an old room without kicked or ready loads', async () => {
  const env = H.newEnv();
  await env.room.create('tarneeb');
  const a = await env.join('Ali');
  for (let i = 0; i < 18; i++) {
    const x = await env.join('X' + i);
    await a.send({ t: 'kick', id: x.last('welcome').you });
    await env.tick(1000); // the per-second message limit
  }
  assert.strictEqual(env.room.st.kicked.length, 16);
  const st = JSON.parse(H.snapshot(env.room).m.get('room'));
  delete st.kicked;
  for (const p of st.people) delete p.ready;
  const store = new H.MemStore();
  await store.put('room', JSON.stringify(st));
  const env2 = H.newEnv({ store });
  assert.strictEqual(await env2.room.restore(), true);
  const a2 = await env2.join('Ali', a.token), b2 = await env2.join('Badr');
  await a2.send({ t: 'sit', seat: 0 });
  await b2.send({ t: 'sit', seat: 1 });
  await b2.send({ t: 'ready', on: true });
  assert.strictEqual(a2.last('lobby').seats[1].ready, true);
  await a2.send({ t: 'start' });
  assert.strictEqual(env2.room.st.phase, 'hand');
  assert.deepStrictEqual(env2.errors, []);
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

test('400, Leekha and Trex: a whole game with two players and two bots', async () => {
  for (const [game, rules] of [['400', { target: 31 }], ['leekha', {}], ['trex', { complex: true }], ['trex', { partnership: false }]]) {
    const { env, a, b } = await started({ game, rules });
    assert.strictEqual(a.last('view').V.hand.length, 13, game);
    assert.ok(await H.drive(env, [a, b], () => env.room.st.phase === 'gameOver'), `${game}: the game did not end`);
    const ho = a.last('handOver');
    assert.ok(ho.over, game);
    assert.ok(ho.record.dealt.every(h => h.length === 13), game);
    assert.deepStrictEqual(b.last('handOver').scores, [1, 2, 3, 0].map(i => ho.scores[i]), game); // Badr sits one seat on
    assert.deepStrictEqual(env.errors, [], game);
  }
});

test('levels: Expert bots only where the game has them', async () => {
  const EXPERT = { level: 'expert', style: 0 };
  for (const game of ['tarneeb', '400', 'trex']) {
    const env = H.newEnv();
    await env.room.create(game);
    const a = await env.join('Ali');
    await a.send({ t: 'setup', rules: game === 'trex' ? {} : { target: 31 }, bots: [null, EXPERT, null, null], timer: 0 });
    assert.strictEqual(a.last('error').k, 'mp.badMessage', game);
  }
  const env2 = H.newEnv({ seed: 5 });
  await env2.room.create('leekha');
  const a2 = await env2.join('Ali'), b2 = await env2.join('Badr');
  await a2.send({ t: 'sit', seat: 0 });
  await b2.send({ t: 'sit', seat: 1 });
  await a2.send({ t: 'setup', rules: {}, bots: [null, null, EXPERT, EXPERT], timer: 0 });
  assert.deepStrictEqual(b2.last('lobby').seats[1].bot, EXPERT);
  await b2.send({ t: 'ready', on: true });
  await a2.send({ t: 'start' });
  assert.ok(await H.drive(env2, [a2, b2], () => env2.room.st.handNo >= 2), 'a hand with Expert bots');
  assert.deepStrictEqual(env2.errors, []);
});

test('leekha: passes wait for all four, stay hidden, and survive a restart', async () => {
  const { env, a, b } = await started({ game: 'leekha', rules: {}, seed: 3 });
  const V0 = a.last('view').V;
  assert.strictEqual(V0.phase, 'pass');
  const pa = H.leekhaPass(V0.hand);
  await a.send({ t: 'move', m: { pass: pa } });
  assert.deepStrictEqual(a.last('view').V.passed, pa);
  assert.deepStrictEqual(b.last('event'), { t: 'event', seat: 3, move: { pass: true } });
  assert.deepStrictEqual(b.last('view').V.passDone, [false, false, false, true]);
  await a.send({ t: 'move', m: { pass: pa } });
  assert.strictEqual(a.last('error').k, 'mp.notYourTurn');
  assert.strictEqual(env.room.game.phase(), 'pass');

  const env2 = H.newEnv({ store: H.snapshot(env.room), seed: 9 });
  assert.strictEqual(await env2.room.restore(), true);
  for (let s = 0; s < 4; s++) assert.deepStrictEqual(env2.room.game.view(s, false), env.room.game.view(s, false), `seat ${s}`);
  const a2 = await env2.join('Ali', a.token), b2 = await env2.join('Badr', b.token);
  assert.deepStrictEqual(a2.last('view').V.passed, pa);
  await a2.send({ t: 'move', m: { pass: pa } });
  assert.strictEqual(a2.last('error').k, 'mp.notYourTurn');
  await env2.tick(5000); // the bots pass
  assert.strictEqual(env2.room.game.phase(), 'pass');
  await b2.send({ t: 'move', m: { pass: H.leekhaPass(b2.last('view').V.hand) } });
  assert.strictEqual(env2.room.game.phase(), 'play');
  assert.deepStrictEqual(b2.last('view').V.received, pa); // Ali passes to Badr
  assert.ok(pa.every(c => b2.last('view').V.hand.includes(c)));
  assert.ok(await H.drive(env2, [a2, b2], () => env2.room.st.handNo >= 2), 'play goes on after a restart');
  assert.deepStrictEqual(env2.errors, []);
  assert.deepStrictEqual(env.errors, []);
});

test('leekha: the turn timer passes for everyone who runs out of time', async () => {
  const { env } = await started({ game: 'leekha', rules: {}, timer: 30 });
  let waited = 0;
  for (; waited < 10000 && env.room.st.hand.moves.length < 2; waited += 100) await env.tick(100); // the bots pass
  assert.deepStrictEqual(env.room.st.hand.moves.map(([s]) => s).sort(), [2, 3]);
  await env.tick(29000 - waited);
  assert.strictEqual(env.room.st.hand.moves.length, 2);
  await env.tick(1500);
  assert.deepStrictEqual(env.room.st.hand.moves.slice(2, 4).map(([s]) => s).sort(), [0, 1]);
  assert.notStrictEqual(env.room.game.phase(), 'pass');
  assert.deepStrictEqual(env.errors, []);
});

test('views say why the table waits: passes, doubles, next, rematch and a dropped player', async () => {
  { // Leekha: a seat that passed waits for the others' passes; one still to pass is not waiting
    const { env, a, b } = await started({ game: 'leekha', rules: {}, seed: 3 });
    await a.send({ t: 'move', m: { pass: H.leekhaPass(a.last('view').V.hand) } });
    assert.strictEqual(a.last('view').V.wait, 'pass');
    assert.strictEqual(b.last('view').V.wait, null);
    assert.strictEqual(a.last('view').V.auto, -1);
    assert.deepStrictEqual(env.errors, []);
  }
  { // Trex: a seat not declaring sees 'double'
    let found = false;
    for (let seed = 1; seed <= 12 && !found; seed++) {
      const { env, a, b } = await started({ game: 'trex', rules: { complex: true }, seed });
      await H.drive(env, [a, b], () => (env.room.st.phase === 'hand' && env.room.game.phase() === 'double') || env.room.st.phase === 'gameOver');
      if (env.room.st.phase !== 'hand' || env.room.game.phase() !== 'double') continue;
      for (const [c, seat] of [[a, 0], [b, 1]]) {
        const acting = env.room.game.toAct().includes(seat);
        assert.strictEqual(c.last('view').V.wait, acting ? null : 'double');
        if (!acting) found = true;
      }
      assert.deepStrictEqual(env.errors, []);
    }
    assert.ok(found, 'no deal with a player who had nothing to double');
  }
  { // next, rematch, and auto only for the mover
    const { env, a, b } = await started({ seed: 4 });
    const autoOk = () => {
      for (const c of [a, b]) {
        const V = c.last('view').V;
        if (V.auto !== -1) { assert.strictEqual(V.turn, 0, 'auto only for the mover'); assert.ok(V.legal.includes(V.auto)); }
      }
      return env.room.st.phase === 'handOver';
    };
    await H.drive(env, [a, b], autoOk);
    await a.send({ t: 'next' });
    assert.strictEqual(a.last('view').V.wait, 'next');
    assert.ok(await H.drive(env, [a, b], () => env.room.st.phase === 'gameOver'));
    assert.strictEqual(b.last('view').V.wait, 'rematch');
    assert.strictEqual(a.last('view').V.wait, null, 'the host is the one to act');
    assert.deepStrictEqual(env.errors, []);
  }
  { // with no timer, a dropped player whose turn it is holds the table
    const { env, a, b } = await started({ seed: 2 });
    await H.drive(env, [a, b], () => env.room.game.phase() === 'play' && env.room.game.toAct().includes(1));
    await env.room.disconnect(b.id);
    assert.strictEqual(a.last('view').V.wait, 'hold');
    const b2 = await env.join('Badr', b.token);
    assert.strictEqual(a.last('view').V.wait, null);
    assert.strictEqual(b2.last('view').V.wait, null);
    assert.deepStrictEqual(env.errors, []);
  }
});

test('trex: doubles share one deadline, and the timer declares for whoever runs out', async () => {
  let found = false;
  for (let seed = 1; seed <= 12 && !found; seed++) {
    const { env, a, b } = await started({ game: 'trex', rules: { complex: true }, timer: 30, seed });
    const both = () => env.room.st.phase === 'hand' && env.room.game.phase() === 'double' && [0, 1].every(s => env.room.game.toAct().includes(s));
    await H.drive(env, [a, b], () => both() || env.room.st.phase === 'gameOver');
    if (!both()) continue;
    found = true;
    const n = env.room.st.hand.moves.length;
    await env.tick(29000);
    await a.send({ t: 'move', m: { double: 0 } });
    assert.ok(env.room.st.hand.moves.length > n);
    await env.tick(1500);
    assert.notStrictEqual(env.room.game.phase(), 'double', 'Badr\'s time ran out with everyone else\'s');
    const ali = b.all('event').filter(e => e.seat === 3 && e.move.double !== undefined); // Ali sits at Badr's left
    assert.deepStrictEqual(ali, [], 'Badr never learns that Ali declared, which would show Ali holds a doublable card');
    assert.deepStrictEqual(env.errors, []);
  }
  assert.ok(found, 'no deal had both players doubling');
});

test('trex: too many 2s for Trex deal again; everyone hears who held them; a restart deals on', async () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { env, a, b } = await started({ game: 'trex', rules: { complex: true }, seed });
    let thrown = false;
    await H.drive(env, [a, b], () => (thrown = env.room.st.phase === 'hand' && env.room.game.phase() === 'thrown') || env.room.st.phase === 'gameOver');
    if (!thrown) continue;
    const na = a.all('notice').filter(m => m.k === 'mp.redeal2'), nb = b.all('notice').filter(m => m.k === 'mp.redeal2');
    assert.strictEqual(na.length, 1);
    assert.strictEqual(nb.length, 1);
    assert.strictEqual(nb[0].p.seat, (na[0].p.seat + 3) % 4, 'Badr sits at Ali\'s right, so seats turn by one');
    assert.ok(!a.all('notice').some(m => m.k === 'mp.thrown'));
    const hand = env.room.st.handNo, done = env.room.st.carry.dealsDone, owner = env.room.game.view(0, false).owner;
    const env2 = H.newEnv({ store: H.snapshot(env.room), seed: 9 });
    assert.strictEqual(await env2.room.restore(), true);
    const a2 = await env2.join('Ali', a.token), b2 = await env2.join('Badr', b.token);
    await env2.tick(5000);
    assert.strictEqual(env2.room.st.handNo, hand + 1, 'a new deal after the restart');
    assert.strictEqual(env2.room.st.carry.dealsDone, done, 'the redeal is not a deal of the game');
    assert.strictEqual(env2.room.game.view(0, false).owner, owner, 'the same owner chooses again');
    assert.ok(a2.last('view') && b2.last('view'));
    assert.deepStrictEqual(env.errors, []);
    assert.deepStrictEqual(env2.errors, []);
    return;
  }
  assert.fail('no redeal in 60 seeds');
});

test('leekha: a late pass does not give the other passers more time', async () => {
  const { env, a } = await started({ game: 'leekha', rules: {}, timer: 30 });
  await env.tick(29000);
  await a.send({ t: 'move', m: { pass: H.leekhaPass(a.last('view').V.hand) } });
  assert.strictEqual(env.room.st.hand.moves.length, 3);
  await env.tick(1500);
  assert.notStrictEqual(env.room.game.phase(), 'pass');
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
  // The lobby (names, rules, timer) comes before the view, so the page never draws a view without them.
  const kinds = a2.msgs.map(m => m.t);
  assert.ok(kinds.indexOf('lobby') >= 0 && kinds.indexOf('lobby') < kinds.indexOf('view'), kinds.join(' '));
  assert.strictEqual(a2.last('lobby').hand, 1); // the hand number, so a page that rejoins numbers its hands right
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
  await a2.send({ t: 'admit', id: c.last('welcome').you, seat: 1 }); // one player alone would end the room at the hand's end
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

test('limits: hello time, connections, message size and rate', async () => {
  const env = H.newEnv();
  await env.room.create('tarneeb');
  const idle = env.connect();
  await env.tick(10000);
  assert.strictEqual(idle.closed, true);
  const conns = [];
  for (let i = 0; i < 8; i++) conns.push(env.connect());
  assert.ok(conns.every(c => c.accepted));
  assert.strictEqual(env.connect().accepted, false);
  for (const c of conns) await env.room.disconnect(c.id);
  const a = await env.join('Ali');
  await a.send('x'.repeat(3000));
  assert.strictEqual(a.last('error').k, 'mp.badMessage');
  await env.tick(1000);
  for (let i = 0; i < 10; i++) await a.send({ t: 'stand' });
  assert.strictEqual(a.last('error').k, 'mp.badMessage');
  await a.send({ t: 'stand' });
  assert.strictEqual(a.last('error').k, 'mp.tooFast');
  for (let i = 0; i < 19; i++) await a.send({ t: 'stand' });
  assert.strictEqual(a.closed, false);
  await a.send({ t: 'stand' });
  assert.strictEqual(a.closed, true);
  assert.deepStrictEqual(env.errors, []);
});

test('deletion: a room nobody joins, the last player leaving, everyone dropping, and idling', async () => {
  {
    const env = H.newEnv();
    await env.room.create('tarneeb');
    await env.tick(59000);
    assert.ok(!env.room.dead);
    await env.tick(2000);
    assert.ok(env.room.dead);
    assert.strictEqual(env.store.m.size, 0);
  }
  {
    const env = H.newEnv();
    await env.room.create('tarneeb');
    const a = await env.join('Ali'), b = await env.join('Badr');
    await b.send({ t: 'leave' });
    assert.ok(!env.room.dead);
    await a.send({ t: 'leave' });
    assert.ok(env.room.dead);
    assert.strictEqual(env.store.m.size, 0);
    assert.ok(a.closed && b.closed);
  }
  {
    const { env, a, b } = await started();
    await env.room.disconnect(a.id);
    await env.room.disconnect(b.id);
    await env.tick(30000);
    const a2 = await env.join('Ali', a.token);
    await env.tick(60000);
    assert.ok(!env.room.dead, 'someone came back in time');
    await env.room.disconnect(a2.id);
    await env.tick(59000);
    assert.ok(!env.room.dead);
    await env.tick(2000);
    assert.ok(env.room.dead);
    assert.strictEqual(env.store.m.size, 0);
    assert.deepStrictEqual(env.errors, []);
  }
  {
    const { env, a, b } = await started();
    await env.tick(29 * 60000);
    assert.ok(!env.room.dead);
    const mover = [a, b].find(c => c.last('view') && H.humanMove('tarneeb', c.last('view').V));
    await mover.send({ t: 'move', m: H.humanMove('tarneeb', mover.last('view').V) });
    await env.tick(29 * 60000);
    assert.ok(!env.room.dead);
    await env.tick(2 * 60000);
    assert.ok(env.room.dead);
    assert.ok(a.closed);
    assert.deepStrictEqual(env.errors, []);
  }
});

test('quota: a room where no hand starts closes after 10 minutes, even with players active', async () => {
  const env = H.newEnv();
  await env.room.create('tarneeb');
  const a = await env.join('Ali');
  await a.send({ t: 'sit', seat: 0 });
  await env.tick(9 * 60000);
  await a.send({ t: 'stand' });
  assert.ok(!env.room.dead);
  await env.tick(61000);
  assert.ok(env.room.dead);
  assert.ok(a.closed);
  assert.strictEqual(env.store.m.size, 0);
  const s = await started();
  await s.env.tick(11 * 60000);
  assert.ok(!s.env.room.dead, 'a started game is not ended by the lobby limit');
  assert.deepStrictEqual([...env.errors, ...s.env.errors], []);
});

test('quota: a room takes a limited number of messages a minute from everyone together', async () => {
  const L = require('../server/protocol.js').LIMITS.roomPerMinute;
  const env = H.newEnv();
  await env.room.create('tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr');
  a.silent = b.silent = true; // only the messages below count (both stay under the 75-second silence limit)
  for (let i = 0; i < (L - 2) / 2; i++) {
    await a.send({ t: 'stand' });
    await b.send({ t: 'stand' });
    if (i % 5 === 4) await env.tick(1000);
  }
  assert.ok(!a.closed && !b.closed, 'up to the limit is fine');
  await a.send({ t: 'stand' });
  assert.ok(a.closed, 'one more closes the connection that sent it');
  assert.ok(!b.closed);
  await env.tick(60000);
  await b.send({ t: 'stand' });
  assert.ok(!b.closed, 'a new minute, a new allowance');
  assert.deepStrictEqual(env.errors, []);
});

const RESTART = [['tarneeb', { target: 31 }, ['phase0', 'phase2', 'handOver', 'gameOver']], ['400', { target: 31 }, ['phase0', 'phase2', 'handOver', 'gameOver']],
  ['leekha', {}, ['phasepass', 'phaseplay', 'handOver', 'gameOver']], ['trex', { complex: true }, ['phasechoose', 'phasedouble', 'phaseplay', 'handOver', 'gameOver']]];
test('a restarted room rebuilds every phase from storage, in every game', async () => {
  for (const [game, rules, keys] of RESTART) {
    const { env, a, b } = await started({ seed: 5, game, rules });
    const points = [];
    const snap = label => points.push({ label, store: H.snapshot(env.room), phase: env.room.st.phase, scores: JSON.stringify(env.room.st.scores),
      views: env.room.st.hand && [0, 1, 2, 3].map(s => env.room.game.view(s, false)), handNo: env.room.st.handNo });
    snap('start');
    const seen = new Set();
    await H.drive(env, [a, b], () => {
      const key = env.room.st.phase === 'hand' ? 'phase' + a.last('view').V.phase : env.room.st.phase;
      if (!seen.has(key)) { seen.add(key); snap(key); }
      return env.room.st.phase === 'gameOver';
    });
    for (const k of keys) assert.ok(seen.has(k), `${game} never saw ${k}: ${[...seen]}`);
    for (const pt of points) {
      const label = `${game} ${pt.label}`;
      const env2 = H.newEnv({ store: pt.store, seed: 9 });
      assert.strictEqual(await env2.room.restore(), true, label);
      assert.strictEqual(env2.room.st.phase, pt.phase, label);
      assert.strictEqual(JSON.stringify(env2.room.st.scores), pt.scores, label);
      if (pt.views) for (let s = 0; s < 4; s++) assert.deepStrictEqual(env2.room.game.view(s, false), pt.views[s], `${label} seat ${s}`);
      const a2 = await env2.join('Ali', a.token);
      assert.ok(a2.last('welcome'), label);
      assert.strictEqual(a2.last('welcome').host, true, label);
      assert.ok(a2.last('view'), label);
      if (pt.label === keys[1]) {
        const b2 = await env2.join('Badr', b.token);
        assert.ok(await H.drive(env2, [a2, b2], () => env2.room.st.handNo > pt.handNo), `${label}: play goes on after a restart`);
      }
      assert.deepStrictEqual(env2.errors, [], label);
    }
    assert.deepStrictEqual(env.errors, [], game);
  }
  assert.strictEqual(await H.newEnv().room.restore(), false);
});

test('review: people who drop in the lobby do not pile up', async () => {
  const env = H.newEnv();
  await env.room.create('tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 1 });
  for (let i = 0; i < 20; i++) { const c = await env.join('Ghost'); await env.room.disconnect(c.id); }
  assert.strictEqual(env.room.st.people.length, 2);
  await env.room.disconnect(b.id);
  await env.tick(61000);
  assert.strictEqual(env.room.st.people.length, 1);
  assert.strictEqual(env.room.st.seats[1], null);
  assert.deepStrictEqual(env.errors, []);
});

test('review: after a restart the host role goes to whoever comes back', async () => {
  const { env, a, b } = await started();
  const env2 = H.newEnv({ store: H.snapshot(env.room), seed: 3 });
  assert.strictEqual(await env2.room.restore(), true);
  const b2 = await env2.join('Badr', b.token);
  assert.strictEqual(b2.last('welcome').host, true);
  const c = await env2.join('Cara');
  assert.strictEqual(b2.last('asks').list[0].name, 'Cara');
  const a2 = await env2.join('Ali', a.token);
  assert.strictEqual(a2.last('welcome').host, false);
  assert.ok(c.last('view'));
  assert.deepStrictEqual(env2.errors, []);
});

test('review: storage writes are limited to about one a second', async () => {
  const env = H.newEnv();
  await env.room.create('tarneeb');
  const a = await env.join('Ali');
  await env.tick(2000);
  let puts = 0;
  const put = env.store.put.bind(env.store);
  env.store.put = (k, v) => { puts++; return put(k, v); };
  for (let i = 0; i < 5; i++) { await a.send({ t: 'sit', seat: 0 }); await a.send({ t: 'stand' }); }
  assert.ok(puts <= 1, `${puts} writes`);
  await env.tick(1000);
  assert.ok(puts <= 2, `${puts} writes`);
  assert.strictEqual(env.store.m.get('room'), JSON.stringify(env.room.st), 'the last change was written');
  await env.tick(5000);
  puts = 0;
  for (let i = 0; i < 10; i++) await a.send({ t: 'stand' });
  await env.tick(2000);
  assert.strictEqual(puts, 0, 'standing without a seat changes nothing');
  assert.deepStrictEqual(env.errors, []);
});

test('review: one failed bot step does not stop the game, repeated failures end the room', async () => {
  {
    const { env, a, b } = await started();
    const bot = env.room.game.bot;
    let once = true;
    env.room.game.bot = (...x) => { if (once) { once = false; throw new Error('injected'); } return bot(...x); };
    assert.ok(await H.drive(env, [a, b], () => env.room.st.handNo >= 2), 'play goes on');
    assert.strictEqual(env.errors.length, 1);
  }
  {
    const { env, a } = await started();
    env.room.game.bot = () => { throw new Error('injected'); };
    await env.tick(20000);
    assert.ok(env.room.dead);
    assert.ok(a.closed);
    assert.ok(a.all('notice').some(m => m.k === 'mp.ended'));
    assert.strictEqual(env.store.m.size, 0);
  }
});

test('review: a room that cannot be restored ends cleanly', async () => {
  const { env, a, b } = await started();
  assert.ok(await H.drive(env, [a, b], () => env.room.st.hand.moves.length >= 6));
  const st = JSON.parse(JSON.stringify(env.room.st));
  st.hand.moves[5][1] = { play: st.hand.moves[2][1].play ?? 0 };
  const store = new H.MemStore();
  store.m.set('room', JSON.stringify(st));
  const env2 = H.newEnv({ store });
  assert.strictEqual(await env2.room.restore(), false);
  assert.ok(env2.room.dead);
  assert.strictEqual(store.m.size, 0);
  assert.strictEqual(env2.connect().accepted, false);
  assert.strictEqual(env2.errors.length, 1);
});

test('review: an admitted joiner keeps the room alive when the others leave', async () => {
  const { env, a, b } = await started();
  const c = await env.join('Cara'), d = await env.join('Dana');
  await a.send({ t: 'admit', id: c.last('welcome').you, seat: 3 });
  await a.send({ t: 'admit', id: d.last('welcome').you, seat: 2 }); // two, since one player alone ends the room
  await b.send({ t: 'leave' });
  await a.send({ t: 'leave' });
  assert.ok(!env.room.dead);
  await env.tick(120000);
  assert.ok(!env.room.dead);
  assert.ok(await H.drive(env, [c, d], () => env.room.st.handNo >= 2));
  assert.strictEqual(c.last('view').V.hand.length, 13);
  assert.ok(c.last('lobby').host !== d.last('lobby').host, 'one of the two joiners hosts');
  assert.deepStrictEqual(env.errors, []);
});

test('two players: a room needs two seated people to start or rematch', async () => {
  const env = H.newEnv();
  await env.room.create('tarneeb');
  const a = await env.join('Ali');
  await a.send({ t: 'sit', seat: 0 });
  await a.send({ t: 'start' });
  assert.strictEqual(a.last('error').k, 'mp.needTwo');
  assert.strictEqual(env.room.st.phase, 'lobby');
  const b = await env.join('Badr');
  await a.send({ t: 'start' });
  assert.strictEqual(a.last('error').k, 'mp.needTwo', 'an unseated visitor does not count');
  await b.send({ t: 'sit', seat: 2 });
  await a.send({ t: 'setup', rules: { target: 31 }, bots: [null, EASY, null, EASY], timer: 0 });
  await b.send({ t: 'ready', on: true });
  await a.send({ t: 'start' });
  assert.strictEqual(env.room.st.phase, 'hand');
  assert.ok(await H.drive(env, [a, b], () => env.room.st.phase === 'gameOver'), 'the game did not end');
  await b.send({ t: 'leave' });
  await a.send({ t: 'rematch' });
  assert.strictEqual(a.last('error').k, 'mp.needTwo');
  assert.strictEqual(env.room.st.phase, 'gameOver');
  assert.strictEqual(a.last('notice').k, 'mp.alone');
  await env.tick(31000);
  assert.ok(env.room.dead);
  assert.ok(a.closed);
  assert.ok(a.all('notice').some(m => m.k === 'mp.endedAlone'));
  assert.deepStrictEqual(env.errors, []);
});

test('two players: someone left alone finishes the hand, then the room ends after 30 seconds', async () => {
  const { env, a, b } = await started();
  await b.send({ t: 'leave' });
  assert.ok(await H.drive(env, [a], () => env.room.st.phase === 'handOver'), 'the hand did not end');
  assert.ok(a.all('notice').some(m => m.k === 'mp.alone'));
  await a.send({ t: 'next' });
  assert.strictEqual(env.room.st.phase, 'handOver', 'no new hand for one player');
  await env.tick(29000);
  assert.ok(!env.room.dead);
  await env.tick(2000);
  assert.ok(env.room.dead);
  assert.ok(a.closed);
  assert.ok(a.all('notice').some(m => m.k === 'mp.endedAlone'));
  assert.strictEqual(env.store.m.size, 0);
  assert.deepStrictEqual(env.errors, []);
});

test('two players: a joiner admitted or a player back within 30 seconds keeps the room going', async () => {
  {
    const { env, a, b } = await started();
    await b.send({ t: 'leave' });
    const c = await env.join('Cara');
    assert.ok(await H.drive(env, [a], () => env.room.st.phase === 'handOver'));
    await env.tick(10000);
    await a.send({ t: 'admit', id: c.last('welcome').you, seat: 1 });
    await a.send({ t: 'next' });
    assert.strictEqual(env.room.st.handNo, 2);
    await env.tick(31000);
    assert.ok(!env.room.dead);
    assert.deepStrictEqual(env.errors, []);
  }
  {
    const { env, a, b } = await started();
    await env.room.disconnect(b.id);
    await env.tick(61000); // past the hold: a bot plays Badr's seat, so Ali is alone
    assert.ok(await H.drive(env, [a], () => env.room.st.phase === 'handOver'));
    assert.ok(a.all('notice').some(m => m.k === 'mp.alone'));
    const b2 = await env.join('Badr', b.token);
    await env.tick(31000);
    assert.ok(!env.room.dead);
    assert.strictEqual(env.room.st.handNo, 2);
    assert.ok(b2.last('view'));
    assert.deepStrictEqual(env.errors, []);
  }
});

test('two players: a thrown-in deal with one player left also waits, then ends the room', async () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { env, a, b } = await started({ game: '400', seed });
    await b.send({ t: 'leave' });
    let thrown = false;
    await H.drive(env, [a], () => (thrown = env.room.game.phase() === 'thrown') || env.room.st.phase !== 'hand');
    if (!thrown) continue;
    await env.tick(5000);
    assert.strictEqual(env.room.st.handNo, 1, 'no new deal for one player');
    assert.ok(a.all('notice').some(m => m.k === 'mp.alone'));
    await env.tick(30000); // the wait starts when the next deal would have come
    assert.ok(env.room.dead);
    assert.deepStrictEqual(env.errors, []);
    return;
  }
  assert.fail('no thrown-in deal in 40 seeds');
});

test('heartbeat: ping gets a pong, a silent connection is closed, and pings alone do not keep a room alive', async () => {
  const { env, a, b } = await started();
  const sent = [];
  const onSend = env.room.onSend;
  env.room.onSend = (cid, text) => { sent.push(JSON.parse(text)); onSend(cid, text); };
  await a.send({ t: 'ping' });
  assert.deepStrictEqual(sent, [{ t: 'pong' }]);
  // b goes silent, like a half-open socket: closed after ALIVE_MS, then the usual hold.
  b.silent = true;
  await env.tick(80000);
  assert.strictEqual(a.closed, false, 'a pinging player stays');
  assert.strictEqual(b.closed, true, 'a silent player is closed');
  assert.ok(a.all('notice').some(n => n.k === 'mp.dropped'));
  assert.deepStrictEqual(env.errors, []);
  const env2 = H.newEnv();
  await env2.room.create('tarneeb');
  const c = await env2.join('Ali'), c2 = await env2.join('Badr');
  await c.send({ t: 'sit', seat: 0 });
  await c2.send({ t: 'sit', seat: 2 });
  await c2.send({ t: 'ready', on: true });
  await c.send({ t: 'start' });
  assert.strictEqual(env2.room.st.phase, 'hand');
  await env2.tick(31 * 60000);
  assert.strictEqual(env2.room.dead, true, 'the idle limit still ends the room');
});

test('lobby says whether you are seated, and Tarneeb views name the dealer', async () => {
  const env = H.newEnv();
  await env.room.create('tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr');
  assert.strictEqual(a.last('lobby').seated, false);
  await a.send({ t: 'sit', seat: 2 });
  assert.strictEqual(a.last('lobby').seated, true);
  await b.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'ready', on: true });
  await a.send({ t: 'start' });
  assert.strictEqual(a.last('view').V.dealer, (env.room.st.dealer - 2 + 4) % 4);
});

test('400 and Leekha views name the dealer, turned for each player', async () => {
  for (const [game, rules] of [['400', { target: 31 }], ['leekha', {}]]) {
    const { env, a, b } = await started({ game, rules });
    const d = env.room.st.hand.dealer;
    assert.strictEqual(a.last('view').V.dealer, d, game); // Ali sits at 0
    assert.strictEqual(b.last('view').V.dealer, (d + 3) % 4, game); // Badr sits at 1
    assert.deepStrictEqual(env.errors, [], game);
  }
});

test('leekha: a player whose pass time runs out gets their own pass back and the cards they received', async () => {
  const { env, a } = await started({ game: 'leekha', rules: {}, timer: 30 });
  await env.tick(31000);
  const mine = a.all('event').find(e => e.seat === 0 && e.move.pass !== undefined);
  assert.ok(Array.isArray(mine.move.pass) && mine.move.pass.length === 3, 'the cards passed for them');
  const V = a.last('view').V;
  assert.strictEqual(V.phase, 'play');
  assert.deepStrictEqual(V.passed, mine.move.pass);
  assert.strictEqual(V.received.length, 3);
  assert.deepStrictEqual(env.errors, []);
});

// ---- run ----
(async () => {
  for (const [name, fn] of tests) { await fn(); console.log('ok:', name); }
  console.log('mp_room: all passed');
})().catch(e => { console.error(e); process.exit(1); });
