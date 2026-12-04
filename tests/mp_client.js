'use strict';
// web/mp.js: the strict reader (fed every message of real games), names, codes, tokens, room creation and
// lookup, and the connection's hello, rejoin, ping, silence, reconnect and stop rules. Fakes only.
const assert = require('assert');
const MP = require('../web/mp.js');
const H = require('./mp_helpers.js');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('every notice and error key the server sends is one the page accepts', async () => {
  const fs = require('fs'), path = require('path'), dir = path.join(__dirname, '..', 'server');
  const files = [...fs.readdirSync(dir), ...fs.readdirSync(path.join(dir, 'games')).map(f => 'games/' + f)].filter(f => f.endsWith('.js'));
  const sent = new Set(files.flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').match(/'mp\.[A-Za-z]+'/g) || []).map(k => k.slice(1, -1)));
  assert.ok(sent.has('mp.needTwo'));
  for (const k of sent) assert.ok(MP.KEYS.includes(k), k + ' is not in MP.KEYS');
});

test('codes and names', () => {
  assert.strictEqual(MP.normCode(' ktb-rm '), 'KTBRM');
  assert.strictEqual(MP.normCode('KTBRA'), null, 'vowels are never in a code');
  assert.strictEqual(MP.normCode('KTBR'), null);
  assert.strictEqual(MP.normCode(5), null);
  assert.strictEqual(MP.cleanName('  <img src=x onerror=alert(1)>  '), 'img src=x onerro');
  assert.strictEqual(MP.cleanName('a & b'), 'a b');
  assert.strictEqual(MP.cleanName('‮Ali⁦'), 'Ali');
  assert.strictEqual(MP.cleanName('x'.repeat(40)).length, 16);
  assert.strictEqual(MP.cleanName('   '), null);
  assert.strictEqual(MP.serverFor('houma82.github.io'), MP.LIVE);
  assert.strictEqual(MP.serverFor('localhost'), 'http://127.0.0.1:8787');
});

test('the reader accepts every message of a real game, its lobby and a late join', async () => {
  const seen = new Set();
  const check = c => {
    for (const m of c.msgs) {
      const r = MP.read(JSON.stringify(m), 'tarneeb');
      assert.ok(r, 'refused: ' + JSON.stringify(m).slice(0, 200));
      seen.add(m.t);
    }
  };
  const env = H.newEnv({ seed: 7 });
  await env.room.create('tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 1 });
  await a.send({ t: 'setup', rules: { target: 31, suitLimit: true }, bots: [null, null, { level: 'easy', style: 1 }, { level: 'easy', style: 4 }], timer: 30 });
  await b.send({ t: 'ready', on: true });
  await a.send({ t: 'start' });
  const late = await env.join('Late');
  await a.send({ t: 'ping' });
  await H.drive(env, [a, b], () => a.all('asks').some(x => x.list.length));
  const ask = a.all('asks').find(x => x.list.length).list[0];
  await a.send({ t: 'admit', id: ask.id, seat: ask.seats[0] });
  await b.send({ t: 'move', m: { play: 99 } });
  await H.drive(env, [a, b], () => env.room.st.phase === 'gameOver');
  for (const c of [a, b, late]) check(c);
  for (const t of ['welcome', 'lobby', 'view', 'event', 'handOver', 'asks', 'notice', 'error']) assert.ok(seen.has(t), 'saw ' + t);
});

for (const [game, rules] of [['400', { target: 31, win13: true }], ['leekha', {}], ['leekha', { partnership: false }], ['trex', {}],
  ['trex', { partnership: false, complex: true }]]) {
  test(`the reader accepts every message of a real ${game} game ${JSON.stringify(rules)}`, async () => {
    const seen = new Set();
    const env = H.newEnv({ seed: 11 });
    await env.room.create(game);
    const a = await env.join('Ali'), b = await env.join('Badr');
    await a.send({ t: 'sit', seat: 0 });
    await b.send({ t: 'sit', seat: 2 });
    await a.send({ t: 'setup', rules, bots: [null, { level: 'easy', style: 1 }, null, { level: 'easy', style: 4 }], timer: 30 });
    await b.send({ t: 'ready', on: true });
    await a.send({ t: 'start' });
    const late = await env.join('Late');
    await H.drive(env, [a, b], () => env.room.st.phase === 'gameOver');
    for (const c of [a, b, late]) for (const m of c.msgs) {
      assert.ok(MP.read(JSON.stringify(m), game), 'refused: ' + JSON.stringify(m).slice(0, 200));
      seen.add(m.t);
    }
    for (const t of ['welcome', 'lobby', 'view', 'event', 'handOver']) assert.ok(seen.has(t), 'saw ' + t);
    assert.strictEqual(MP.read(JSON.stringify(a.last('view')), game === '400' ? 'leekha' : '400'), null, 'a view of the other game');
  });
}

test('the 400 and Leekha readers refuse what does not fit the game', () => {
  assert.deepStrictEqual(MP.ONLINE, ['tarneeb', '400', 'leekha', 'trex']);
  assert.strictEqual(MP.GAMES.trex, 'trex.html');
  const ev = (game, move) => MP.read(JSON.stringify({ t: 'event', seat: 1, move }), game);
  assert.ok(ev('400', { bid: 13 }) && ev('400', { bid: 2 }) && ev('400', { play: 51 }));
  for (const m of [{ bid: 1 }, { bid: 14 }, { bid: 7, suit: 2 }, { bid: 0 }, { trump: 1 }, { pass: true }]) assert.strictEqual(ev('400', m), null, JSON.stringify(m));
  assert.ok(ev('leekha', { pass: true }) && ev('leekha', { pass: [1, 2, 3] }) && ev('leekha', { play: 0 }));
  for (const m of [{ pass: false }, { pass: [1, 2] }, { pass: [1, 1, 2] }, { pass: [1, 2, 52] }, { bid: 7 }, { pass: true, play: 1 }]) assert.strictEqual(ev('leekha', m), null, JSON.stringify(m));
  const deal = [0, 1, 2, 3].map(s => Array.from({ length: 13 }, (_, i) => s * 13 + i));
  const lk = { dealer: 1, leader: 2, passes: [[0, 1, 2], [13, 14, 15], [26, 27, 28], [39, 40, 41]], dealt: deal, play: [], points: [0, 13, 10, 13], qsTaker: 1,
    end: null, endedAt: 13, claimer: -1 };
  const ho = (game, record, scores, over) => MP.read(JSON.stringify({ t: 'handOver', record, scores, over }), game);
  assert.ok(ho('leekha', lk, [0, 13, 10, 13], null));
  assert.ok(ho('leekha', lk, [101, 13, 10, 13], { losers: [0] }), 'individual: no winner');
  assert.ok(ho('leekha', lk, [101, 101, 0, 0], { winner: -1, losers: [0, 1] }), 'team draw');
  assert.ok(ho('leekha', lk, [101, 13, 10, 13], { winner: 1, losers: [0] }));
  for (const over of [{ winner: 2, losers: [0] }, { losers: [] }, { losers: [0, 0] }, { winner: 1 }, { losers: [0], x: 1 }])
    assert.strictEqual(ho('leekha', lk, [101, 13, 10, 13], over), null, JSON.stringify(over));
  assert.strictEqual(ho('leekha', lk, [0, 13], null), null, 'four scores in Leekha');
  assert.strictEqual(ho('leekha', { ...lk, passes: lk.passes.slice(0, 3) }, [0, 0, 0, 0], null), null);
  assert.ok(ho('leekha', { ...lk, end: 'points', endedAt: 9 }, [0, 13, 10, 13], null), 'all points out after trick 9');
  assert.ok(ho('leekha', { ...lk, end: 'claim', endedAt: 8, claimer: 2 }, [0, 13, 10, 13], null), 'a claim names its claimer');
  for (const bad of [{ end: 'claim', endedAt: 8, claimer: -1 }, { end: 'points', endedAt: 9, claimer: 1 }, { end: 'won' }, { endedAt: 0 }, { endedAt: 14 }, { claimer: 4 }])
    assert.strictEqual(ho('leekha', { ...lk, ...bad }, [0, 13, 10, 13], null), null, JSON.stringify(bad));
  const { end, ...noEnd } = lk;
  assert.strictEqual(ho('leekha', noEnd, [0, 13, 10, 13], null), null, 'the early end fields are always sent');
  const fh = { dealer: 0, dealt: deal, bids: [[1, 3, 2], [2, 4, 2], [3, 2, 2], [0, 5, 2]], play: [], tricks: [3, 4, 2, 4], delta: [5, 3, -2, 4], made13: -1, claimer: -1, claimAt: 13 };
  assert.ok(ho('400', fh, [5, 3, -2, 4], null) && ho('400', fh, [41, 3, -2, 4], { winner: 0 }));
  assert.strictEqual(ho('400', { ...fh, bids: fh.bids.slice(0, 3) }, [5, 3, -2, 4], null), null, 'four bids');
  assert.strictEqual(ho('400', fh, [5, 3], null), null, 'four scores in 400');
  assert.strictEqual(ho('400', fh, [41, 3, -2, 4], { winner: -1 }), null);
  assert.ok(ho('400', { ...fh, claimer: 3, claimAt: 9 }, [5, 3, -2, 4], null), 'a claim names its claimer and trick');
  for (const bad of [{ claimer: 3 }, { claimAt: 9 }, { claimer: 1, claimAt: 12 }, { claimer: 4, claimAt: 9 }, { claimAt: 0 }, { claimer: null }])
    assert.strictEqual(ho('400', { ...fh, ...bad }, [5, 3, -2, 4], null), null, JSON.stringify(bad));
  const { claimer, ...noClaim } = fh;
  assert.strictEqual(ho('400', noClaim, [5, 3, -2, 4], null), null, 'the claim fields are always sent');
});

test('the reader refuses malformed messages', () => {
  const good = { t: 'event', seat: 1, move: { play: 12 } };
  assert.ok(MP.read(JSON.stringify(good), 'tarneeb'));
  assert.deepStrictEqual(MP.read('{"t":"pong"}', 'tarneeb'), { t: 'pong' });
  const bad = [
    'not json', '[]', '{"t":"nope"}', JSON.stringify({ ...good, seat: 4 }), JSON.stringify({ ...good, move: { play: 99 } }),
    JSON.stringify({ ...good, move: { play: 1, x: 2 } }), JSON.stringify({ ...good, extra: 1 }),
    JSON.stringify({ t: 'notice', k: 'mp.unknown', p: {} }), JSON.stringify({ t: 'notice', k: 'c.seat1', p: {} }),
    JSON.stringify({ t: 'notice', k: 'mp.back', p: { name: 3 } }), JSON.stringify({ t: 'welcome', you: 1, token: 'abc', host: true }),
    JSON.stringify({ t: 'asks', list: new Array(9).fill({ id: 1, name: 'A', seats: [1] }) }),
    JSON.stringify({ t: 'view', V: { phase: 2 } }), 'x'.repeat(70000), JSON.stringify({ t: 'pong', x: 1 }),
  ];
  for (const s of bad) assert.strictEqual(MP.read(s, 'tarneeb'), null, s.slice(0, 80));
  assert.strictEqual(MP.read(JSON.stringify(good), 'unknown-game'), null, 'game messages need a known game');
  const n = MP.read(JSON.stringify({ t: 'notice', k: 'mp.back', p: { name: '‮<b>Ali', seat: 1 } }), 'tarneeb');
  assert.strictEqual(n.p.name, 'bAli', 'names come back cleaned');
});

test('lobby people, Ready, room seats and ids; view wait and auto', async () => {
  const env = H.newEnv({ seed: 3 });
  await env.room.create('tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr'), c = await env.join('Carl');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 1 });
  await b.send({ t: 'ready', on: true });
  const raw = a.last('lobby');
  const L = MP.read(JSON.stringify(raw), 'tarneeb');
  assert.ok(L, 'a real lobby is read');
  assert.deepStrictEqual(L.people, [{ id: c.last('welcome').you, name: 'Carl', waiting: false }]);
  assert.deepStrictEqual(L.seats.map(s => [s.ready, s.abs, s.id]), [[false, 0, a.last('welcome').you], [true, 1, b.last('welcome').you], [false, 2, null], [false, 3, null]]);
  const lob = f => MP.read(JSON.stringify(f(JSON.parse(JSON.stringify(raw)))), 'tarneeb');
  for (const [why, f] of [
    ['abs out of range', m => { m.seats[2].abs = 4; return m; }],
    ['abs twice', m => { m.seats[2].abs = 3; return m; }],
    ['ready not boolean', m => { m.seats[1].ready = 1; return m; }],
    ['id not an int', m => { m.seats[2].id = 'x'; return m; }],
    ['too many people', m => { m.people = new Array(9).fill({ id: 5, name: 'A', waiting: false }); return m; }],
    ['a person without a name', m => { m.people = [{ id: 5, name: '<>', waiting: false }]; return m; }],
    ['a person with an extra key', m => { m.people = [{ id: 5, name: 'A', waiting: false, token: 'x' }]; return m; }],
    ['no people', m => { delete m.people; return m; }],
  ]) assert.strictEqual(lob(f), null, why);
  await a.send({ t: 'start' });
  const V = a.last('view');
  const v = MP.read(JSON.stringify(V), 'tarneeb');
  assert.ok(v && v.V.wait === V.V.wait && v.V.auto === V.V.auto, 'wait and auto are kept');
  for (const [k, x] of [['wait', 'x'], ['auto', 52], ['auto', -2]]) assert.strictEqual(MP.read(JSON.stringify({ t: 'view', V: { ...V.V, [k]: x } }), 'tarneeb'), null, k + ' ' + x);
  const noWait = { ...V.V }; delete noWait.wait;
  assert.strictEqual(MP.read(JSON.stringify({ t: 'view', V: noWait }), 'tarneeb'), null, 'wait is required');
  for (const w of ['pass', 'double', 'next', 'rematch', 'hold', null]) assert.ok(MP.read(JSON.stringify({ t: 'view', V: { ...V.V, wait: w } }), 'tarneeb'), String(w));
  assert.ok(MP.KEYS.includes('mp.notReady') && MP.KEYS.includes('mp.kicked'));
});

test('tokens and names are stored per device, five rooms at most', () => {
  const st = fakeStorage();
  MP.saveName(st, 'Ali');
  assert.strictEqual(MP.loadName(st), 'Ali');
  for (const c of ['BBBBB', 'CCCCC', 'DDDDD', 'FFFFF', 'GGGGG', 'HHHHH']) MP.saveToken(st, c, 'a'.repeat(32));
  assert.strictEqual(MP.loadToken(st, 'BBBBB'), null, 'the oldest room is forgotten');
  assert.strictEqual(MP.loadToken(st, 'HHHHH'), 'a'.repeat(32));
  st.m['mp-tokens'] = '{bad';
  assert.strictEqual(MP.loadToken(st, 'HHHHH'), null, 'bad storage reads as empty');
  assert.strictEqual(MP.loadName(fakeStorage({}, true)), '', 'blocked storage reads as empty');
});

test('creating and looking up rooms', async () => {
  const calls = [];
  const fetch = (status, body) => async (url, opts) => { calls.push([url, opts]); return { status, ok: status === 200, json: async () => body }; };
  assert.deepStrictEqual(await MP.createRoom('tarneeb', { fetch: fetch(200, { code: 'KTBRM' }), server: 'https://s' }), { code: 'KTBRM' });
  assert.deepStrictEqual(calls[0], ['https://s/new/tarneeb', { method: 'POST' }], 'a simple request: no headers, no body, no preflight');
  assert.deepStrictEqual(await MP.createRoom('tarneeb', { fetch: fetch(200, { code: 'bad' }), server: 'https://s' }), { err: 'mp.offline' });
  assert.deepStrictEqual(await MP.createRoom('tarneeb', { fetch: fetch(429), server: 'https://s' }), { err: 'mp.tooMany' });
  assert.deepStrictEqual(await MP.createRoom('tarneeb', { fetch: async () => { throw new Error('down'); }, server: 'https://s' }), { err: 'mp.offline' });
  assert.deepStrictEqual(await MP.lookup('KTBRM', { fetch: fetch(200, { game: '400' }), server: 'https://s' }), { game: '400' });
  assert.deepStrictEqual(await MP.lookup('KTBRM', { fetch: fetch(200, { game: 'chess' }), server: 'https://s' }), { err: 'mp.offline' });
  assert.deepStrictEqual(await MP.lookup('KTBRM', { fetch: fetch(404), server: 'https://s' }), { err: 'mp.noRoom' });
  assert.deepStrictEqual(await MP.lookup('kt', { fetch: fetch(200, { game: '400' }), server: 'https://s' }), { err: 'mp.noRoom' });
});

test('the connection says hello, keeps the token, pings, and rejoins with it', async () => {
  const f = fakes();
  const conn = f.conn();
  conn.start();
  const ws = f.last();
  assert.strictEqual(ws.url, 'wss://s/room/KTBRM');
  ws.open();
  assert.deepStrictEqual(ws.sent(), [{ t: 'hello', v: MP.VERSION, name: 'Ali' }]);
  ws.recv({ t: 'welcome', you: 3, token: 'f'.repeat(32), host: true });
  assert.strictEqual(MP.loadToken(f.storage, 'KTBRM'), 'f'.repeat(32));
  await f.tick(25000);
  assert.deepStrictEqual(ws.sent().pop(), { t: 'ping' });
  ws.recv({ t: 'pong' });
  assert.ok(!f.msgs.some(m => m.t === 'pong'), 'pongs are not passed on');
  ws.drop();
  assert.strictEqual(f.states.pop()[0], 'reconnecting');
  await f.tick(1000);
  const ws2 = f.last();
  assert.notStrictEqual(ws2, ws);
  ws2.open();
  assert.deepStrictEqual(ws2.sent()[0], { t: 'hello', v: MP.VERSION, name: 'Ali', token: 'f'.repeat(32) });
});

test('a silent socket is given up after a minute, and retries back off', async () => {
  const f = fakes();
  f.conn().start();
  const ws = f.last();
  ws.open();
  ws.recv({ t: 'welcome', you: 1, token: 'f'.repeat(32), host: false });
  await f.tick(59000);
  assert.strictEqual(f.sockets.length, 1);
  await f.tick(1000);
  assert.ok(ws.closedByClient, 'the silent socket is closed');
  assert.strictEqual(f.states[f.states.length - 1][0], 'reconnecting');
  assert.strictEqual(f.sockets.length, 1);
  await f.tick(1000);
  assert.strictEqual(f.sockets.length, 2, 'the first retry comes after 1 second');
  f.last().fail(); await f.tick(2000);
  assert.strictEqual(f.sockets.length, 3, 'the second after 2');
  f.last().fail(); await f.tick(3999);
  assert.strictEqual(f.sockets.length, 3, 'the third waits 4 seconds');
  await f.tick(1);
  assert.strictEqual(f.sockets.length, 4);
});

test('a room that is gone stops the retries', async () => {
  const f = fakes({ lookup: 404 });
  f.conn().start();
  for (let i = 0; i < 3; i++) { f.last().fail(); await f.tick(16000); }
  assert.deepStrictEqual(f.states[f.states.length - 1], ['stopped', 'mp.gone']);
  const n = f.sockets.length;
  await f.tick(60000);
  assert.strictEqual(f.sockets.length, n);
});

test('waking the page during the room check opens one socket, and an old socket is ignored', async () => {
  const f = fakes({ gate: true });
  const conn = f.conn();
  conn.start();
  for (let i = 0; i < 3; i++) { f.last().fail(); await f.tick(16000); } // the third failure waits on the room check
  const n = f.sockets.length;
  conn.wake(); // the phone comes back while the check is out
  assert.strictEqual(f.sockets.length, n + 1);
  f.release();
  await f.tick(20000);
  assert.strictEqual(f.sockets.length, n + 1, 'no second socket after the check returns');
  f.last().open();
  f.sockets[n - 1].recv({ t: 'notice', k: 'mp.otherDevice', p: {} }); // a late word on an older socket
  assert.notDeepStrictEqual(f.states[f.states.length - 1], ['stopped', 'mp.otherDevice']);
});

test('a connect that never opens is given up within a minute', async () => {
  const f = fakes();
  f.conn().start();
  await f.tick(61000);
  assert.ok(f.sockets.length >= 2, 'a new try after the stalled one');
  assert.strictEqual(f.sockets[0].closedByClient, true);
});

test('names are checked on browsers without isWellFormed', () => {
  const had = String.prototype.isWellFormed;
  delete String.prototype.isWellFormed;
  try {
    assert.strictEqual(MP.cleanName('Ali'), 'Ali');
    assert.strictEqual(MP.cleanName('a\uD800b'), null);
    assert.strictEqual(MP.cleanName('😀 x'), '😀 x');
  } finally { String.prototype.isWellFormed = had; }
});

test('fatal answers stop the connection; leave says so and stops', async () => {
  for (const [m, key] of [[{ t: 'error', k: 'mp.update', p: {} }, 'mp.update'], [{ t: 'error', k: 'mp.refused', p: {} }, 'mp.refused'],
    [{ t: 'notice', k: 'mp.otherDevice', p: {} }, 'mp.otherDevice'], [{ t: 'error', k: 'mp.roomFull', p: {} }, 'mp.roomFull'],
    [{ t: 'error', k: 'mp.kicked', p: {} }, 'mp.kicked']]) {
    const f = fakes();
    f.conn().start();
    f.last().open();
    f.last().recv(m);
    f.last().drop();
    await f.tick(30000);
    assert.strictEqual(f.sockets.length, 1, key + ' is not retried');
    assert.deepStrictEqual(f.states[f.states.length - 1], ['stopped', key]);
  }
  const f = fakes();
  const conn = f.conn();
  conn.start();
  f.last().open();
  conn.leave();
  assert.deepStrictEqual(f.last().sent().pop(), { t: 'leave' });
  assert.strictEqual(conn.send({ t: 'next' }), false, 'nothing is sent after leaving');
});

// ---- fakes ----
function fakeStorage(init = {}, broken = false) {
  const m = { ...init };
  return { m, getItem: k => { if (broken) throw new Error('blocked'); return k in m ? m[k] : null; },
    setItem: (k, v) => { if (broken) throw new Error('blocked'); m[k] = String(v); } };
}
function fakes({ lookup = 200, gate = false } = {}) {
  const f = { sockets: [], msgs: [], states: [], storage: fakeStorage(), t: 0, due: new Map(), n: 0 };
  let open = null;
  const held = gate ? new Promise(r => { open = r; }) : null;
  f.release = () => open && open();
  f.timers = { now: () => f.t, set: (ms, fn) => { const id = ++f.n; f.due.set(id, { at: f.t + ms, fn }); return id; }, clear: id => f.due.delete(id) };
  const flush = () => new Promise(r => setImmediate(r));
  f.tick = async ms => {
    await flush();
    const end = f.t + ms;
    for (;;) {
      let id = 0, next = null;
      for (const [k, x] of f.due) if (x.at <= end && (!next || x.at < next.at)) { id = k; next = x; }
      if (!next) break;
      f.due.delete(id); f.t = next.at; next.fn();
      await flush();
    }
    f.t = end;
  };
  class FakeWS {
    constructor(url) { this.url = url; this.readyState = 0; this.out = []; f.sockets.push(this); }
    send(s) { if (this.readyState !== 1) throw new Error('not open'); this.out.push(s); }
    close() { this.closedByClient = true; this.readyState = 3; }
    sent() { return this.out.map(s => JSON.parse(s)); }
    open() { this.readyState = 1; this.onopen && this.onopen(); }
    recv(o) { this.onmessage && this.onmessage({ data: JSON.stringify(o) }); }
    drop() { this.readyState = 3; this.onclose && this.onclose({}); }
    fail() { this.readyState = 3; this.onclose && this.onclose({}); }
  }
  FakeWS.OPEN = 1;
  f.last = () => f.sockets[f.sockets.length - 1];
  f.conn = () => new MP.Connection({ code: 'KTBRM', game: 'tarneeb', name: 'Ali', server: 'https://s', WebSocket: FakeWS, storage: f.storage,
    timers: f.timers, fetch: async () => (held && await held, { status: lookup, ok: lookup === 200, json: async () => ({ game: 'tarneeb' }) }),
    onMessage: m => f.msgs.push(m), onState: (s, k) => f.states.push(k === undefined ? [s] : [s, k]) });
  return f;
}

test('the Trex reader refuses what does not fit the game', () => {
  const ev = move => MP.read(JSON.stringify({ t: 'event', seat: 1, move }), 'trex');
  for (const m of [{ contract: 0 }, { contract: 5 }, { double: 0 }, { double: 31 }, { play: 51 }, { pass: 0 }]) assert.ok(ev(m), JSON.stringify(m));
  for (const m of [{ contract: 6 }, { contract: -1 }, { double: true }, { double: false }, { double: 32 }, { double: [1] }, { pass: 1 }, { pass: true }, { bid: 7 },
    { play: 52 }, { contract: 1, double: 0 }]) assert.strictEqual(ev(m), null, JSON.stringify(m));
  const deal = [0, 1, 2, 3].map(s => Array.from({ length: 13 }, (_, i) => s * 13 + i));
  const rec = { owner: 2, contract: 1, doubles: [[23, 1], [49, 3]], dealt: deal, play: [0, 13, 26, 39, 52], points: [-25, -50, 0, 0], delta: [-25, -50, -25, -50], claimer: -1, claimAt: 13 };
  const ho = (record, scores, over) => MP.read(JSON.stringify({ t: 'handOver', record, scores, over }), 'trex');
  assert.ok(ho(rec, [-25, -50, -25, -50], null));
  assert.ok(ho(rec, [100, 0, 100, 0], { winners: [0, 2] }) && ho(rec, [0, 0, 0, 0], { winners: [0, 1, 2, 3] }));
  for (const over of [{ winners: [] }, { winners: [0, 0] }, { winners: [4] }, { winner: 0 }, { losers: [1] }, { winners: [1], x: 1 }])
    assert.strictEqual(ho(rec, [0, 0, 0, 0], over), null, JSON.stringify(over));
  for (const bad of [{ ...rec, owner: 4 }, { ...rec, contract: 6 }, { ...rec, doubles: [[22, 1]] }, { ...rec, doubles: [[23, 4]] },
    { ...rec, play: [0, 0] }, { ...rec, play: [53] }, { ...rec, delta: [0, 0, 0] }, { ...rec, extra: 1 }, { ...rec, dealt: deal.slice(1) },
    { ...rec, claimer: 2 }, { ...rec, claimer: 2, claimAt: 12 }])
    assert.strictEqual(ho(bad, [0, 0, 0, 0], null), null, JSON.stringify(bad).slice(0, 80));
  assert.strictEqual(ho(rec, [0, 0], null), null, 'four scores in Trex');
  const view = { phase: 'double', turn: -1, owner: 1, contract: 1, leader: 1, tricksDone: 0, trick: [], counts: [13, 13, 13, 13], points: [0, 0, 0, 0],
    lastTrick: [-1, -1, -1, -1], lastLeader: -1, layout: [-1, -1, -1, -1, -1, -1, -1, -1], out: [], shown: [0, 1, 39, 3], doubled: [23, 2, 50, 0], dblGone: [50], dblDone: [true, false, false, true],
    myDouble: -1, doublable: 2, open: 29, used: [0, 2, 0, 0], results: [[1, 1, -25, 0, -25, 0]], kingdom: 0, dealsDone: 1, deals: 20, hand: deal[0], legal: [], wait: null, auto: -1 };
  const V = v => MP.read(JSON.stringify({ t: 'view', V: v }), 'trex');
  assert.ok(V(view));
  for (const [k, x] of [['phase', 'pass'], ['contract', 6], ['doubled', [22, 1]], ['doubled', [23]], ['myDouble', 32], ['open', 64], ['dblDone', [true]],
    ['results', [[1, 1, 0, 0, 0]]], ['layout', [13, -1, -1, -1, -1, -1, -1, -1]], ['out', [1, 1]], ['shown', [1, 1]], ['shown', [0]], ['shown', [0, 4]], ['shown', [0, 1, 0, 2]], ['shown', [0, 1, 13, 1, 26, 1, 39, 1, 0, 1]], ['dblGone', [10]], ['dblGone', [50, 50]], ['dblGone', 50], ['deals', 10], ['hand', [52]], ['x', 1]])
    assert.strictEqual(V({ ...view, [k]: x }), null, k);
});

(async () => {
  let fails = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('ok', name); } catch (e) { fails++; console.log('FAIL', name, '\n', e && e.stack); }
  }
  console.log(fails ? `${fails} failed` : 'mp_client: all passed');
  process.exit(fails ? 1 : 0);
})();
