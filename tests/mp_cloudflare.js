'use strict';
// The Cloudflare adapter with fake Durable Objects, fake sockets and a fake clock: routing, origins, limits,
// room objects, sockets and the clean-up alarm.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const H = require('./mp_helpers.js');
const games = require('../server/games/index.js');
const { CODE_RE } = require('../server/ids.js');
const { makeServer, ipKey, HOURLY, GC_MS } = require('../server/cloudflare.js');

class FakeStorage {
  constructor() { this.m = new Map(); this.alarm = null; this.gets = 0; }
  async get(k) { this.gets++; return this.m.has(k) ? structuredClone(this.m.get(k)) : undefined; }
  async put(k, v) { this.m.set(k, structuredClone(v)); }
  async delete(k) { return this.m.delete(k); }
  async deleteAll() { this.m.clear(); }
  async setAlarm(t) { this.alarm = t; }
  async getAlarm() { return this.alarm; }
  async deleteAlarm() { this.alarm = null; }
}
class FakeSocket {
  constructor() { this.sent = []; this.closed = false; this.accepted = false; this.on = {}; }
  accept() { this.accepted = true; }
  send(text) { if (this.closed) throw new Error('socket closed'); this.sent.push(text); }
  close() { this.closed = true; }
  addEventListener(type, fn) { (this.on[type] ||= []).push(fn); }
  emit(type, e) { for (const fn of this.on[type] || []) fn(e); }
}
class FakePair { constructor() { const c = new FakeSocket(), s = new FakeSocket(); c.peer = s; s.peer = c; this[0] = c; this[1] = s; } }
// serial: run one request at a time per object, as Cloudflare's input gates do for an object that awaits only
// its own storage (the limit object). Room objects await wasm loading too, so their requests interleave.
class FakeNamespace {
  constructor(make, serial = false) { this.make = make; this.serial = serial; this.objects = new Map(); this.queues = new Map(); this.ids = new Map(); }
  // Like Cloudflare's ids, the string form does not show the name.
  idFromName(name) {
    if (!this.ids.has(name)) this.ids.set(name, 'id' + this.ids.size);
    const text = this.ids.get(name);
    return { name, toString: () => text };
  }
  idFromString(text) { for (const [name, t] of this.ids) if (t === text) return this.idFromName(name); throw new Error('unknown id'); }
  get(id) {
    if (!this.objects.has(id.name)) this.objects.set(id.name, this.make());
    const o = this.objects.get(id.name);
    const call = (input, init) => o.fetch(input instanceof Request ? input : new Request(input, init));
    if (!this.serial) return { fetch: call };
    return { fetch: (input, init) => {
      const p = (this.queues.get(id.name) || Promise.resolve()).then(() => call(input, init));
      this.queues.set(id.name, p.catch(() => {}));
      return p;
    } };
  }
  // A restart or an eviction: a new object over the same storage.
  restart(name) { this.objects.set(name, this.make(this.objects.get(name).ctx.storage)); }
}

const ORIGIN = 'https://houma82.github.io';
function setup() {
  const clock = new H.FakeClock();
  const wasm = {};
  for (const m of Object.values(games)) wasm[m.wasm] = new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', m.wasm)));
  const server = makeServer({ games, wasm, platform: {
    WebSocketPair: FakePair, upgrade: client => ({ status: 101, webSocket: client }), clock, random: H.seededRandom(7) } });
  const env = {};
  env.ROOMS = new FakeNamespace((storage = new FakeStorage()) => new server.RoomObject({ storage }, env));
  env.LIMITS = new FakeNamespace((storage = new FakeStorage()) => new server.LimitObject({ storage }, env), true);
  const req = (method, p, { ip = '203.0.113.7', origin = ORIGIN, ws = false, base = 'https://rooms.example.workers.dev' } = {}) =>
    server.fetch(new Request(base + p, { method, headers: {
      ...(origin ? { Origin: origin } : {}), 'CF-Connecting-IP': ip, ...(ws ? { Upgrade: 'websocket' } : {}) } }), env);
  const obj = code => env.ROOMS.objects.get(code);
  const tick = (code, ms) => clock.advance(ms, obj(code).room);
  return { server, env, clock, req, obj, tick };
}
async function newRoom(t, game, opts) {
  const r = await t.req('POST', '/new/' + game, opts);
  assert.strictEqual(r.status, 200);
  return (await r.json()).code;
}
// A client socket on a room; send() waits for the room to finish what the message started.
async function open(t, code, opts) {
  const res = await t.req('GET', '/room/' + code, { ws: true, ...opts });
  assert.strictEqual(res.status, 101);
  const server = res.webSocket.peer, obj = t.obj(code);
  const c = {
    server, obj,
    msgs: () => server.sent.map(x => JSON.parse(x)),
    last: type => c.msgs().filter(m => m.t === type).pop(),
    async send(o) {
      server.emit('message', { data: typeof o === 'string' || o instanceof ArrayBuffer ? o : JSON.stringify(o) });
      await H.settle(obj.room);
    },
  };
  return c;
}
const hello = (c, name, token) => c.send({ t: 'hello', v: H.VERSION, name, ...(token ? { token } : {}) });

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('ipKey: IPv4 as is, IPv6 by its /64, anything else in one bucket', () => {
  assert.strictEqual(ipKey('203.0.113.7'), '203.0.113.7');
  assert.strictEqual(ipKey('2001:db8:a:b::9'), '2001:db8:a:b::/64');
  assert.strictEqual(ipKey('2001:0DB8:a:b:1:2:3:4'), ipKey('2001:db8:a:b::9'));
  assert.notStrictEqual(ipKey('2001:db8:a:c::9'), ipKey('2001:db8:a:b::9'));
  assert.strictEqual(ipKey('::1'), '0:0:0:0::/64');
  for (const bad of [null, undefined, '', 'x', '1:2:3:4:5:6:7:8:9', '1::2::3', 'zz::1', '1:2:3:4:5:6:7']) assert.strictEqual(ipKey(bad), 'none');
});

test('other origins, a missing origin and plain http are refused without CORS headers', async () => {
  const t = setup();
  for (const opts of [{ origin: 'https://evil.example' }, { origin: null }, { origin: 'https://houma82.github.io.evil.example' },
    { base: 'http://rooms.example.workers.dev' }]) {
    const r = await t.req('POST', '/new/tarneeb', opts);
    assert.strictEqual(r.status, 403, JSON.stringify(opts));
    assert.strictEqual(r.headers.get('Access-Control-Allow-Origin'), null);
    assert.strictEqual((await t.req('GET', '/room/BCDFG', { ...opts, ws: true })).status, 403);
  }
  assert.strictEqual(t.env.ROOMS.objects.size, 0);
  assert.strictEqual(t.env.LIMITS.objects.size, 0);
  const ok = await t.req('POST', '/new/tarneeb');
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.strictEqual(ok.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.strictEqual(ok.headers.get('Cache-Control'), 'no-store');
  assert.strictEqual((await t.req('POST', '/new/tarneeb', { origin: 'http://localhost:8000', base: 'http://127.0.0.1:8787' })).status, 403, 'deployed: no local origins');
  t.env.DEV = '1';
  assert.strictEqual((await t.req('POST', '/new/tarneeb', { origin: 'http://localhost:8000', base: 'http://127.0.0.1:8787' })).status, 200, 'wrangler dev: local origins');
  delete t.env.DEV;
});

test('a new room gets a code, and the code tells which game it is', async () => {
  const t = setup();
  for (const [i, game] of Object.keys(games).entries()) {
    const code = await newRoom(t, game, { ip: `203.0.113.${7 + i}` }); // one address may hold only 3 rooms at once
    assert.ok(CODE_RE.test(code), code);
    const info = await t.req('GET', '/room/' + code);
    assert.strictEqual(info.status, 200);
    assert.deepStrictEqual(await info.json(), { game });
    const stored = [...t.obj(code).ctx.storage.m.values()];
    assert.strictEqual(typeof t.obj(code).ctx.storage.m.get('room'), 'string');
    assert.ok(!JSON.stringify(stored).includes('203.0.113.'), 'the room stores no address');
  }
});

test('a room object refuses to create a second room over its own', async () => {
  const t = setup();
  const code = await newRoom(t, 'tarneeb');
  const again = await t.env.ROOMS.get({ name: code }).fetch('https://room/create', { method: 'POST', body: JSON.stringify({ game: '400' }) });
  assert.strictEqual(again.status, 409);
  assert.deepStrictEqual(await (await t.req('GET', '/room/' + code)).json(), { game: 'tarneeb' });
});

test('unknown games, paths and methods get 404 and create nothing', async () => {
  const t = setup();
  for (const [m, p] of [['POST', '/new/chess'], ['POST', '/new/__proto__'], ['POST', '/new/toString'], ['GET', '/new/tarneeb'],
    ['PUT', '/new/tarneeb'], ['POST', '/room/BCDFG'], ['GET', '/'], ['GET', '/room/BCDFG/x'], ['GET', '/rooms/BCDFG']])
    assert.strictEqual((await t.req(m, p)).status, 404, `${m} ${p}`);
  assert.strictEqual(t.env.ROOMS.objects.size, 0);
});

test('room creation is limited per address and per hour', async () => {
  const t = setup();
  const made = async (game, opts) => {
    const r = await t.req('POST', '/new/' + game, opts);
    if (r.status === 200) await t.tick((await r.json()).code, 61000); // an empty room ends, freeing its open-room place
    return r.status;
  };
  for (let i = 0; i < HOURLY.create; i++) assert.strictEqual(await made('tarneeb'), 200);
  assert.strictEqual((await t.req('POST', '/new/tarneeb')).status, 429);
  assert.strictEqual((await t.req('POST', '/new/tarneeb', { ip: '198.51.100.1' })).status, 200);
  for (let i = 0; i < HOURLY.create; i++) assert.strictEqual(await made('400', { ip: `2001:db8:1:2::${i + 1}` }), 200);
  assert.strictEqual((await t.req('POST', '/new/400', { ip: '2001:db8:1:2:aa:bb:cc:dd' })).status, 429, 'one /64 is one address');
  t.clock.t = (Math.floor(t.clock.t / 3600000) + 1) * 3600000;
  assert.strictEqual(await made('tarneeb'), 200);
  const lim = t.env.LIMITS.objects.get('203.0.113.7');
  assert.ok(lim.ctx.storage.alarm > t.clock.now());
  await lim.alarm();
  assert.strictEqual(lim.ctx.storage.m.size, 0);
});

test('one address keeps at most 3 rooms open at once, and an ended room frees its place', async () => {
  const t = setup();
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push(await newRoom(t, 'tarneeb'));
  assert.strictEqual((await t.req('POST', '/new/tarneeb')).status, 429);
  assert.strictEqual((await t.req('POST', '/new/tarneeb', { ip: '198.51.100.1' })).status, 200);
  const a = await open(t, codes[0]);
  await hello(a, 'Ali');
  await a.send({ t: 'leave' });
  assert.strictEqual(t.obj(codes[0]).room.dead, true);
  assert.strictEqual((await t.req('POST', '/new/tarneeb')).status, 200);
  for (const c of codes.slice(1)) assert.ok(!JSON.stringify([...t.obj(c).ctx.storage.m]).includes('203.0.113'), 'no address in room storage');
});

test('open-room places last while the room lives, and expire if a room vanishes without ending', async () => {
  const t = setup();
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push(await newRoom(t, '400'));
  t.clock.t += 30 * 60000;
  for (const c of codes) await t.obj(c).alarm(); // live rooms renew their places
  t.clock.t += 30 * 60000;
  assert.strictEqual((await t.req('POST', '/new/400')).status, 429, 'still three live rooms');
  t.clock.t += 45 * 60000; // no alarms: as if the rooms vanished
  assert.strictEqual((await t.req('POST', '/new/400')).status, 200);
  const lim = t.env.LIMITS.objects.get('203.0.113.7');
  t.clock.t += 24 * 3600000;
  await lim.alarm();
  assert.strictEqual(lim.ctx.storage.m.size, 0, 'nothing about the address stays once everything expired');
  assert.strictEqual(lim.ctx.storage.alarm, null);
});

test('wrong codes are limited per address, and the limit also blocks real codes', async () => {
  const t = setup();
  const code = await newRoom(t, 'tarneeb');
  for (let i = 0; i < HOURLY.wrong; i++)
    assert.strictEqual((await t.req('GET', i % 2 ? '/room/BBBBB' : '/room/abc', { ws: i % 3 === 0 })).status, 404);
  assert.strictEqual((await t.req('GET', '/room/' + code)).status, 429);
  assert.strictEqual((await t.req('GET', '/room/' + code, { ws: true })).status, 429);
  assert.strictEqual((await t.req('GET', '/room/' + code, { ip: '198.51.100.1' })).status, 200);
  assert.strictEqual(t.env.ROOMS.objects.has('abc'), false, 'a malformed code never reaches a room object');
});

test('wrong codes sent all at once are limited too, and real codes cost nothing', async () => {
  const t = setup();
  const code = await newRoom(t, 'tarneeb');
  for (let i = 0; i < HOURLY.wrong + 5; i++) assert.strictEqual((await t.req('GET', '/room/' + code)).status, 200);
  const res = await Promise.all(Array.from({ length: 50 }, () => t.req('GET', '/room/BBBBB')));
  const count = st => res.filter(r => r.status === st).length;
  assert.deepStrictEqual([count(404), count(429)], [HOURLY.wrong, 50 - HOURLY.wrong]);
});

test('a socket reaches its room, and bad frames are refused by the room', async () => {
  const t = setup();
  const code = await newRoom(t, 'tarneeb');
  const a = await open(t, code);
  assert.ok(a.server.accepted);
  await hello(a, 'Ali');
  assert.ok(a.last('welcome').token);
  await a.send({ t: 'sit', seat: 0 });
  assert.strictEqual(a.obj.room.st.seats[0], a.obj.room.st.people[0].id);
  await a.send('x'.repeat(3000));
  assert.strictEqual(a.last('error').k, 'mp.badMessage');
  await a.send(new ArrayBuffer(8));
  assert.strictEqual(a.msgs().filter(m => m.t === 'error').length, 2);
  a.server.emit('close', {});
  await H.settle(a.obj.room);
  assert.strictEqual(a.obj.sockets.size, 0);
  assert.strictEqual(a.obj.room.staying().length, 0);
});

test('a ninth connection to a room is refused and not counted as a wrong code', async () => {
  const t = setup();
  const code = await newRoom(t, 'tarneeb');
  for (let i = 0; i < 8; i++) await open(t, code);
  assert.strictEqual((await t.req('GET', '/room/' + code, { ws: true })).status, 503);
  const counts = t.env.LIMITS.objects.get('203.0.113.7').ctx.storage.m.get('c');
  assert.strictEqual(counts ? counts.wrong : 0, 0);
});

test('a restarted room object rebuilds the room from storage, and players rejoin with their tokens', async () => {
  const t = setup();
  const code = await newRoom(t, 'tarneeb');
  const a = await open(t, code);
  await hello(a, 'Ali');
  const token = a.last('welcome').token;
  await a.send({ t: 'sit', seat: 0 });
  await t.tick(code, 2000); // the pending save lands
  t.env.ROOMS.restart(code);
  assert.deepStrictEqual(await (await t.req('GET', '/room/' + code)).json(), { game: 'tarneeb' });
  const a2 = await open(t, code);
  await hello(a2, 'Ali', token);
  const room = a2.obj.room;
  assert.strictEqual(room.staying().length, 1);
  assert.strictEqual(room.st.seats[0], room.staying()[0].id);
  assert.strictEqual(a2.obj.ctx.storage.alarm, t.clock.now() + GC_MS);
});

test('two requests to a cold room object load the room once', async () => {
  const t = setup();
  const code = await newRoom(t, '400');
  t.env.ROOMS.restart(code);
  const storage = t.obj(code).ctx.storage;
  storage.gets = 0;
  const [r1, r2] = await Promise.all([t.req('GET', '/room/' + code), t.req('GET', '/room/' + code)]);
  assert.deepStrictEqual([r1.status, r2.status], [200, 200]);
  assert.strictEqual(storage.gets, 1);
});

test('the clean-up alarm keeps live rooms and deletes rooms nobody came back to', async () => {
  const t = setup();
  const code = await newRoom(t, 'leekha');
  const storage = t.obj(code).ctx.storage;
  assert.strictEqual(storage.alarm, t.clock.now() + GC_MS);
  const a = await open(t, code);
  await hello(a, 'Ali');
  t.clock.t += GC_MS;
  await t.obj(code).alarm();
  assert.strictEqual(storage.alarm, t.clock.now() + GC_MS);
  assert.ok(storage.m.has('room'));
  t.env.ROOMS.restart(code);
  await t.obj(code).alarm(); // the first alarm after a restart leaves time to come back
  assert.ok(storage.m.has('room'));
  assert.ok(storage.alarm > t.clock.now() && storage.alarm < t.clock.now() + GC_MS);
  t.clock.t = storage.alarm;
  await t.obj(code).alarm();
  assert.strictEqual(storage.m.size, 0);
  assert.strictEqual(storage.alarm, null);
  assert.strictEqual((await t.req('GET', '/room/' + code)).status, 404);
});

test('a room restarted just before its alarm is kept for players coming back', async () => {
  const t = setup();
  const code = await newRoom(t, 'tarneeb');
  const a = await open(t, code);
  await hello(a, 'Ali');
  const token = a.last('welcome').token;
  await a.send({ t: 'sit', seat: 0 });
  await t.tick(code, 2000);
  const storage = t.obj(code).ctx.storage;
  t.clock.t += GC_MS - 2000;
  t.env.ROOMS.restart(code); // a deploy restarts every room
  await t.obj(code).alarm();
  t.clock.t += 10000;
  const a2 = await open(t, code);
  await hello(a2, 'Ali', token);
  assert.strictEqual(a2.obj.room.st.seats[0], a2.obj.room.staying()[0].id);
  assert.strictEqual(storage.alarm, t.clock.now() + GC_MS);
  t.clock.t = storage.alarm;
  t.env.ROOMS.restart(code);
  await t.obj(code).alarm();
  assert.ok(storage.m.has('room'), 'the mark from the first restart was cleared when the room came back');
});

test('a deleted room leaves no storage, no alarm and no open sockets', async () => {
  const t = setup();
  const code = await newRoom(t, 'tarneeb');
  const a = await open(t, code), b = await open(t, code);
  await hello(a, 'Ali');
  await hello(b, 'Badr');
  await a.send({ t: 'leave' });
  await b.send({ t: 'leave' });
  const storage = t.obj(code).ctx.storage;
  assert.strictEqual(t.obj(code).room.dead, true);
  assert.strictEqual(storage.m.size, 0);
  assert.strictEqual(storage.alarm, null);
  assert.ok(a.server.closed && b.server.closed);
  assert.strictEqual(t.obj(code).sockets.size, 0);
  assert.strictEqual((await t.req('GET', '/room/' + code)).status, 404);
});

test('a socket that fails to send counts as a drop', async () => {
  const t = setup();
  const code = await newRoom(t, 'tarneeb');
  const a = await open(t, code), b = await open(t, code);
  await hello(a, 'Ali');
  await hello(b, 'Badr');
  const errors = [];
  a.obj.room.onError = e => errors.push(e);
  a.server.closed = true; // the peer vanished without a close event
  await b.send({ t: 'sit', seat: 2 });
  await H.settle(a.obj.room);
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(a.obj.room.staying().map(p => p.name), ['Badr']);
  assert.strictEqual(a.obj.sockets.size, 1);
});
(async () => {
  for (const [name, fn] of tests) { await fn(); console.log('ok:', name); }
  console.log('mp_cloudflare: all passed');
})().catch(e => { console.error(e); process.exit(1); });
