# Multiplayer Cloudflare Adapter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The room server runs on Cloudflare: a Worker routes requests, one Durable Object per room runs `server/room.js`, a Durable Object per address enforces the hourly limits, and a smoke script plays a real hand against it, first under `wrangler dev` and then on Ali's account.

**Architecture:** `server/cloudflare.js` holds all the Cloudflare logic as plain CommonJS that takes its platform pieces (`WebSocketPair`, the 101 response, clock, random bytes, compiled wasm) as arguments, so the Node tests run it unchanged against fake Durable Objects and fake sockets. `server/worker.js` is the only file that knows it runs on Cloudflare: it imports the three wasm files and exports the Worker and the two Durable Object classes. `server/wrangler.json` configures them as SQLite-backed Durable Objects, the only kind the free plan allows.

**One departure from the spec:** the spec's goal says a new game needs no change to the adapter. Cloudflare only loads wasm through static imports, so a new game needs one import line and one map entry in `server/worker.js`; `tests/mp_worker.js` fails until they are there, so a game cannot be forgotten.

**Tech Stack:** Plain JavaScript, no runtime packages. Node 26.12.1 (`nvm`, and `actions/setup-node` in CI). `wrangler` 4.166.0 as a development tool only, installed outside the repository with Ali's approval.

**Spec:** `docs/superpowers/specs/2026-11-29-multiplayer-design.md` (sections "Hosting", "Adapter", "Room lifecycle", "Security", "Order of work" step 3, "Approvals needed"). Plans 1 and 2 are built: read `server/room.js` (constructor, `connect`, `receive`, `disconnect`, `restore`, `destroy`, `save`), `server/ids.js` and `server/protocol.js` before Task 1.

## Global Constraints

- `server/` code other than `server/worker.js` uses no packages, no Node-only APIs and no Cloudflare globals; `server/worker.js` is the only file that uses `WebSocketPair`, wasm imports or ES module syntax.
- WebSockets and HTTP requests are accepted only with an `Origin` that `allowedOrigin` in `server/protocol.js` accepts (`https://houma82.github.io`, plus `http://localhost` and `http://127.0.0.1` with any port), and only over https except on `localhost` and `127.0.0.1`.
- Limits (spec, "Security"): 2 KB per message, 10 messages a second per connection closing above 30, at most 8 connections per room (all already in the Room), room creation 10 an hour per address and wrong-code joins 20 an hour per address (this plan), counted in a separate Durable Object.
- Stored: only what the Room stores. No IP addresses except as the rate-limit object's name, and its counters are deleted at the end of each hour.
- Logs hold no names, tokens or cards. Workers observability stays off.
- Room deletion follows the Room's rules; Cloudflare adds one safety net: an alarm 35 minutes out deletes the storage of a room that is no longer in memory.
- `wrangler`: exactly 4.166.0 (released 2026-11-20), installed only after Ali approves, outside the repository, with `--ignore-scripts`. No `package.json`, lockfile or `.npmrc` in the repository. Telemetry off (`WRANGLER_SEND_METRICS=false`).
- Ali creates the Cloudflare account and runs `wrangler login` personally. Never read, print or commit wrangler's credentials.
- Node 26.12.1. In a shell that started before the switch, put `$HOME/.nvm/versions/node/v26.12.1/bin` first on `PATH`.
- Commits as `houma82 <362426530+houma82@users.noreply.github.com>` (`git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit`), ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Work on `main`, do not push.
- Plain English in code and docs: no em or en dashes, comments only for a non-obvious why, they/them for people.
- Each test file runs in seconds and exits non-zero on failure.

## Review Focus

1. A Durable Object restarted mid-game (a deploy or an eviction) while players are away: the next request rebuilds the room from storage, and players rejoin with their tokens. Test: Task 2, "a restarted room object rebuilds the room from storage, and players rejoin with their tokens".
2. Code guessing: after 20 wrong codes in an hour, an address is refused even for a real code, and malformed codes count too. Test: Task 1, "wrong codes are limited per address, and the limit also blocks real codes".
3. A socket that is already dead when the room sends to it: the room treats it as a dropped connection, with no error and no stuck seat. Test: Task 2, "a socket that fails to send counts as a drop".
4. A room nobody comes back to after an eviction: its storage does not stay forever. Test: Task 2, "the clean-up alarm keeps live rooms and deletes rooms nobody came back to".
5. Requests from other sites, without an origin, or over plain http: refused with no CORS header, before any Durable Object is touched. Test: Task 1, "other origins, a missing origin and plain http are refused without CORS headers".

---

### Task 1: Worker routing, hourly limits and room objects

**Files:**
- Create: `server/cloudflare.js`
- Test: `tests/mp_cloudflare.js`
- Modify: `.github/workflows/deploy.yml` (test list)

**Interfaces:**
- Consumes: `Room` from `server/room.js` (`new Room({ games, store, clock, random, instantiate })`, `create(game)`, `connect(cid)`, `receive(cid, text)`, `disconnect(cid)`, `onSend(cid, text)`, `onClose(cid)`, `dead`, `st.game`); `newCode`, `randomBytes`, `CODE_RE` from `server/ids.js`; `allowedOrigin` from `server/protocol.js`.
- Produces: `makeServer({ games, wasm, platform })` returning `{ fetch(request, env), RoomObject, LimitObject }`, where `wasm` maps a module's `wasm` file name to a compiled `WebAssembly.Module` and `platform` is `{ WebSocketPair, upgrade(client), clock?, random? }`; `ipKey(ip)`; `HOURLY` (`{ create: 10, wrong: 20 }`); `GC_MS`. Bindings expected in `env`: `ROOMS` (RoomObject) and `LIMITS` (LimitObject). Routes: `POST /new/<game>` gives `{ code }`; `GET /room/<code>` gives `{ game }`, or with `Upgrade: websocket` the room's socket.

- [ ] **Step 1: Write the failing tests**

Create `tests/mp_cloudflare.js`:

```js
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
class FakeNamespace {
  constructor(make) { this.make = make; this.objects = new Map(); }
  idFromName(name) { return { name }; }
  get(id) {
    if (!this.objects.has(id.name)) this.objects.set(id.name, this.make());
    const o = this.objects.get(id.name);
    return { fetch: (input, init) => o.fetch(input instanceof Request ? input : new Request(input, init)) };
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
  env.LIMITS = new FakeNamespace((storage = new FakeStorage()) => new server.LimitObject({ storage }, env));
  const req = (method, p, { ip = '203.0.113.7', origin = ORIGIN, ws = false, base = 'https://rooms.example.workers.dev' } = {}) =>
    server.fetch(new Request(base + p, { method, headers: {
      ...(origin ? { Origin: origin } : {}), 'CF-Connecting-IP': ip, ...(ws ? { Upgrade: 'websocket' } : {}) } }), env);
  const obj = code => env.ROOMS.objects.get(code);
  const tick = (code, ms) => clock.advance(ms, obj(code).room);
  return { server, env, clock, req, obj, tick };
}
async function newRoom(t, game) {
  const r = await t.req('POST', '/new/' + game);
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
  assert.strictEqual((await t.req('POST', '/new/tarneeb', { origin: 'http://localhost:8000', base: 'http://127.0.0.1:8787' })).status, 200);
});

test('a new room gets a code, and the code tells which game it is', async () => {
  const t = setup();
  for (const game of Object.keys(games)) {
    const code = await newRoom(t, game);
    assert.ok(CODE_RE.test(code), code);
    const info = await t.req('GET', '/room/' + code);
    assert.strictEqual(info.status, 200);
    assert.deepStrictEqual(await info.json(), { game });
    const stored = [...t.obj(code).ctx.storage.m.values()];
    assert.strictEqual(typeof t.obj(code).ctx.storage.m.get('room'), 'string');
    assert.ok(!JSON.stringify(stored).includes('203.0.113.7'), 'the room stores no address');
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
  for (let i = 0; i < HOURLY.create; i++) assert.strictEqual((await t.req('POST', '/new/tarneeb')).status, 200);
  assert.strictEqual((await t.req('POST', '/new/tarneeb')).status, 429);
  assert.strictEqual((await t.req('POST', '/new/tarneeb', { ip: '198.51.100.1' })).status, 200);
  for (let i = 0; i < HOURLY.create; i++) assert.strictEqual((await t.req('POST', '/new/400', { ip: `2001:db8:1:2::${i + 1}` })).status, 200);
  assert.strictEqual((await t.req('POST', '/new/400', { ip: '2001:db8:1:2:aa:bb:cc:dd' })).status, 429, 'one /64 is one address');
  t.clock.t = (Math.floor(t.clock.t / 3600000) + 1) * 3600000;
  assert.strictEqual((await t.req('POST', '/new/tarneeb')).status, 200);
  const lim = t.env.LIMITS.objects.get('203.0.113.7');
  assert.ok(lim.ctx.storage.alarm > t.clock.now());
  await lim.alarm();
  assert.strictEqual(lim.ctx.storage.m.size, 0);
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

(async () => {
  for (const [name, fn] of tests) { await fn(); console.log('ok:', name); }
  console.log('mp_cloudflare: all passed');
})().catch(e => { console.error(e); process.exit(1); });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node tests/mp_cloudflare.js`
Expected: FAIL with `Cannot find module '../server/cloudflare.js'`.

- [ ] **Step 3: Write the adapter**

Create `server/cloudflare.js`:

```js
'use strict';
// Cloudflare host for the room. A Worker routes requests, one Durable Object per room code runs a Room, and one
// Durable Object per address counts room creations and wrong codes. Platform pieces come in through `platform`,
// so the Node tests run this file unchanged; server/worker.js passes the real ones.
const P = require('./protocol.js');
const { Room } = require('./room.js');
const { newCode, randomBytes, CODE_RE } = require('./ids.js');

const HOURLY = { create: 10, wrong: 20 };
const HOUR = 3600000;
const GC_MS = 35 * 60000; // past the room's 30-minute idle limit, so it only clears rooms nobody came back to
const LOCAL = ['localhost', '127.0.0.1'];

// One IPv6 user usually holds a whole /64, so a /64 counts as one address.
function ipKey(ip) {
  if (typeof ip !== 'string') return 'none';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip;
  const halves = ip.toLowerCase().split('::');
  if (halves.length > 2) return 'none';
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return 'none';
  const parts = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (!parts.every(p => /^[0-9a-f]{1,4}$/.test(p))) return 'none';
  return parts.slice(0, 4).map(p => p.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

function reply(origin, status, body) {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (origin) Object.assign(headers, { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' });
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
}
const isUpgrade = request => (request.headers.get('Upgrade') || '').toLowerCase() === 'websocket';

function makeServer({ games, wasm, platform }) {
  const clock = platform.clock || { now: () => Date.now(), setTimer: (ms, fn) => setTimeout(fn, ms), clearTimer: id => clearTimeout(id) };
  const random = platform.random || randomBytes;
  async function instantiate(mod) {
    if (!Object.hasOwn(wasm, mod.wasm)) throw new Error('no wasm for ' + mod.wasm);
    return (await WebAssembly.instantiate(wasm[mod.wasm], {})).exports;
  }

  class LimitObject {
    constructor(ctx) { this.ctx = ctx; }
    // take: count one and say whether it was allowed; check: say whether one more is allowed; add: count one.
    async fetch(request) {
      const [, op, kind] = new URL(request.url).pathname.split('/');
      if (!Object.hasOwn(HOURLY, kind) || !['take', 'check', 'add'].includes(op)) return new Response(null, { status: 404 });
      const hour = Math.floor(clock.now() / HOUR);
      let c = await this.ctx.storage.get('c');
      if (!c || c.hour !== hour) c = { hour, create: 0, wrong: 0 };
      if (op === 'check') return Response.json({ ok: c[kind] < HOURLY[kind] });
      if (op === 'take' && c[kind] >= HOURLY[kind]) return Response.json({ ok: false });
      c[kind]++;
      await this.ctx.storage.put('c', c);
      await this.ctx.storage.setAlarm((hour + 1) * HOUR);
      return Response.json({ ok: true });
    }
    async alarm() { await this.ctx.storage.deleteAll(); }
  }

  class RoomObject {
    constructor(ctx) { this.ctx = ctx; this.room = null; this.sockets = new Map(); this.n = 0; }
    newRoom() {
      const s = this.ctx.storage;
      const room = new Room({ games, clock, random, instantiate,
        store: { get: k => s.get(k), put: (k, v) => s.put(k, v), deleteAll: () => s.deleteAll() } });
      room.onSend = (cid, text) => { const ws = this.sockets.get(cid); if (ws) ws.send(text); };
      room.onClose = cid => {
        const ws = this.sockets.get(cid);
        this.sockets.delete(cid);
        if (ws) try { ws.close(1000); } catch (e) { /* already closed */ }
      };
      return room;
    }
    async current() { return this.room && !this.room.dead ? this.room : null; }
    async fetch(request) {
      if (new URL(request.url).pathname === '/create' && request.method === 'POST') {
        if (await this.current()) return new Response(null, { status: 409 });
        let game = null;
        try { game = (await request.json()).game; } catch (e) { /* refused below */ }
        if (typeof game !== 'string' || !Object.hasOwn(games, game)) return new Response(null, { status: 404 });
        const room = this.newRoom();
        if (!await room.create(game)) return new Response(null, { status: 404 });
        this.room = room;
        return new Response(null, { status: 201 });
      }
      const room = await this.current();
      if (!room) return new Response(null, { status: 404 });
      if (!isUpgrade(request)) return Response.json({ game: room.st.game });
      return this.accept(room);
    }
    accept(room) {
      const cid = ++this.n;
      if (!room.connect(cid)) return new Response(null, { status: 503 });
      const [client, server] = Object.values(new platform.WebSocketPair());
      server.accept();
      this.sockets.set(cid, server);
      server.addEventListener('message', e => room.receive(cid, typeof e.data === 'string' ? e.data : ''));
      const gone = () => this.drop(room, cid);
      server.addEventListener('close', gone);
      server.addEventListener('error', gone);
      return platform.upgrade(client);
    }
    drop(room, cid) {
      const ws = this.sockets.get(cid);
      if (!this.sockets.delete(cid)) return;
      try { ws.close(1000); } catch (e) { /* already closed */ }
      room.disconnect(cid);
    }
  }

  async function limit(env, request, op, kind) {
    const stub = env.LIMITS.get(env.LIMITS.idFromName(ipKey(request.headers.get('CF-Connecting-IP'))));
    const r = await stub.fetch(`https://limits/${op}/${kind}`, { method: 'POST' });
    return r.ok && (await r.json()).ok === true;
  }
  const roomStub = (env, code) => env.ROOMS.get(env.ROOMS.idFromName(code));

  async function fetch(request, env) {
    const url = new URL(request.url), origin = request.headers.get('Origin');
    if (!P.allowedOrigin(origin) || (url.protocol !== 'https:' && !LOCAL.includes(url.hostname))) return reply(null, 403);
    const parts = url.pathname.split('/');
    if (parts.length !== 3 || parts[0] !== '') return reply(origin, 404);
    const [, kind, arg] = parts, upgrade = isUpgrade(request);
    if (kind === 'new' && request.method === 'POST' && !upgrade) {
      if (!Object.hasOwn(games, arg)) return reply(origin, 404);
      if (!await limit(env, request, 'take', 'create')) return reply(origin, 429);
      for (let i = 0; i < 3; i++) {
        const code = newCode(random);
        const r = await roomStub(env, code).fetch('https://room/create', { method: 'POST', body: JSON.stringify({ game: arg }) });
        if (r.status === 201) return reply(origin, 200, { code });
        if (r.status !== 409) break;
      }
      return reply(origin, 503);
    }
    if (kind === 'room' && request.method === 'GET') {
      if (!await limit(env, request, 'check', 'wrong')) return reply(origin, 429);
      const res = CODE_RE.test(arg) ? await roomStub(env, arg).fetch(upgrade ? request : new Request('https://room/info')) : null;
      if (!res || res.status === 404) { await limit(env, request, 'add', 'wrong'); return reply(origin, 404); }
      if (upgrade) return res;
      return reply(origin, res.status, res.status === 200 ? await res.json() : undefined);
    }
    return reply(origin, 404);
  }

  return { fetch, RoomObject, LimitObject };
}

module.exports = { makeServer, ipKey, HOURLY, GC_MS };
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node tests/mp_cloudflare.js`
Expected: one `ok:` line per test, then `mp_cloudflare: all passed`.

- [ ] **Step 5: Add the test to CI**

In `.github/workflows/deploy.yml`, after the line `          node tests/mp_fuzz.js`, add:

```yaml
          node tests/mp_cloudflare.js
```

- [ ] **Step 6: Commit**

```bash
git add server/cloudflare.js tests/mp_cloudflare.js .github/workflows/deploy.yml
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -m "Route rooms and limits through Cloudflare Durable Objects

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 2: Restarts, dead sockets and the clean-up alarm

**Files:**
- Modify: `server/cloudflare.js` (`RoomObject`: `newRoom`, `current`, `fetch`, new `load` and `alarm`)
- Test: `tests/mp_cloudflare.js`

**Interfaces:**
- Consumes: Task 1's `RoomObject`, `GC_MS`, the test file's `setup`, `newRoom`, `open`, `hello`, `FakeNamespace.restart`; `Room.restore()` (resolves to true when a stored room was rebuilt), `Room.staying()`.
- Produces: `RoomObject.alarm()`; a RoomObject with no room in memory rebuilds the stored one on its next request; `storage.alarm` is set to `now + GC_MS` whenever a room is created or rebuilt.

- [ ] **Step 1: Write the failing tests**

In `tests/mp_cloudflare.js`, add before the final `(async () => {` block:

```js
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
  await t.obj(code).alarm();
  assert.strictEqual(storage.m.size, 0);
  assert.strictEqual(storage.alarm, null);
  assert.strictEqual((await t.req('GET', '/room/' + code)).status, 404);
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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node tests/mp_cloudflare.js`
Expected: the Task 1 tests print `ok:`, then FAIL on "a restarted room object rebuilds the room from storage" with `SyntaxError: Unexpected end of JSON input` (the restarted object has no room in memory, so the Worker answers 404 with an empty body).

- [ ] **Step 3: Rebuild on demand, arm the alarm, and treat a failed send as a drop**

In `server/cloudflare.js`, replace the `RoomObject` class's `constructor`, `newRoom`, `current` and the `/create` branch of `fetch` with the following, and add `load` and `alarm` (`accept` and `drop` stay as they are):

```js
    constructor(ctx) { this.ctx = ctx; this.room = null; this.loading = null; this.sockets = new Map(); this.n = 0; }
    newRoom() {
      const s = this.ctx.storage;
      const room = new Room({ games, clock, random, instantiate,
        store: { get: k => s.get(k), put: (k, v) => s.put(k, v), deleteAll: async () => { await s.deleteAlarm(); await s.deleteAll(); } } });
      room.onSend = (cid, text) => {
        const ws = this.sockets.get(cid);
        if (ws) try { ws.send(text); } catch (e) { this.drop(room, cid); }
      };
      room.onClose = cid => {
        const ws = this.sockets.get(cid);
        this.sockets.delete(cid);
        if (ws) try { ws.close(1000); } catch (e) { /* already closed */ }
      };
      return room;
    }
    // The room in memory, or the stored one rebuilt after a restart or an eviction; null when there is none.
    // Requests that arrive while it loads wait for the same load.
    current() {
      if (this.room && !this.room.dead) return Promise.resolve(this.room);
      if (!this.loading) this.loading = this.load().finally(() => { this.loading = null; });
      return this.loading;
    }
    async load() {
      this.room = null;
      const room = this.newRoom();
      if (!await room.restore()) return null;
      this.room = room;
      await this.ctx.storage.setAlarm(clock.now() + GC_MS);
      return room;
    }
    // A safety net for storage the Room could not delete itself, for example after an eviction during the hold.
    async alarm() {
      if (this.room && !this.room.dead) return this.ctx.storage.setAlarm(clock.now() + GC_MS);
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
    }
    async fetch(request) {
      if (new URL(request.url).pathname === '/create' && request.method === 'POST') {
        if (await this.current()) return new Response(null, { status: 409 });
        let game = null;
        try { game = (await request.json()).game; } catch (e) { /* refused below */ }
        if (typeof game !== 'string' || !Object.hasOwn(games, game)) return new Response(null, { status: 404 });
        const room = this.newRoom();
        if (!await room.create(game)) return new Response(null, { status: 404 });
        this.room = room;
        await this.ctx.storage.setAlarm(clock.now() + GC_MS);
        return new Response(null, { status: 201 });
      }
      const room = await this.current();
      if (!room) return new Response(null, { status: 404 });
      if (!isUpgrade(request)) return Response.json({ game: room.st.game });
      return this.accept(room);
    }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node tests/mp_cloudflare.js`
Expected: every test prints `ok:`, then `mp_cloudflare: all passed`.

- [ ] **Step 5: Run the multiplayer suite**

Run: `for t in mp_protocol mp_contract mp_games mp_room mp_privacy mp_fuzz mp_cloudflare; do node tests/$t.js > /dev/null || echo "FAILED $t"; done; echo done`
Expected: only `done`.

- [ ] **Step 6: Commit**

```bash
git add server/cloudflare.js tests/mp_cloudflare.js
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -m "Rebuild rooms after a restart and clear storage nobody came back to

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 3: Worker entry, wrangler config and a local smoke test

**Files:**
- Create: `server/worker.js`, `server/wrangler.json`, `scripts/mp_smoke.js`
- Test: `tests/mp_worker.js`
- Modify: `.github/workflows/deploy.yml` (test list)

**Interfaces:**
- Consumes: `makeServer` from Task 2; `games` from `server/games/index.js`; `humanMove` from `tests/mp_helpers.js`; `VERSION` from `server/protocol.js`.
- Produces: the deployable Worker (`server/wrangler.json`, Worker name `halalcards-rooms`, bindings `ROOMS` and `LIMITS`); `node scripts/mp_smoke.js <server-url> [origin]`, which exits 0 after one played hand and prints the server time per bot move.

- [ ] **Step 1: Write the failing test**

Create `tests/mp_worker.js`:

```js
'use strict';
// The Cloudflare entry and its config, read as text (Node cannot import wasm modules): every game's wasm is
// imported and mapped, both Durable Objects are bound and SQLite-backed, and nothing logs to Cloudflare.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const games = require('../server/games/index.js');

const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'worker.js'), 'utf8');
for (const m of Object.values(games)) {
  const imp = new RegExp(`^import (\\w+) from '\\.\\./web/${m.wasm.replace('.', '\\.')}';$`, 'm').exec(src);
  assert.ok(imp, `server/worker.js imports ../web/${m.wasm}`);
  assert.ok(src.includes(`'${m.wasm}': ${imp[1]}`), `server/worker.js maps ${m.wasm}`);
}
assert.ok(/^export \{ RoomObject, LimitObject \};$/m.test(src));

const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'server', 'wrangler.json'), 'utf8'));
assert.strictEqual(cfg.main, 'worker.js');
assert.deepStrictEqual(cfg.durable_objects.bindings, [{ name: 'ROOMS', class_name: 'RoomObject' }, { name: 'LIMITS', class_name: 'LimitObject' }]);
assert.deepStrictEqual(cfg.migrations, [{ tag: 'v1', new_sqlite_classes: ['RoomObject', 'LimitObject'] }]);
assert.deepStrictEqual(cfg.observability, { enabled: false });
assert.strictEqual(cfg.workers_dev, true);
assert.ok(!('vars' in cfg) && !('routes' in cfg), 'no secrets or routes in the repository config');
console.log('mp_worker: all passed');
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node tests/mp_worker.js`
Expected: FAIL with `ENOENT` for `server/worker.js`.

- [ ] **Step 3: Write the entry and the config**

Create `server/worker.js`:

```js
// The Cloudflare entry: the only server file that uses Cloudflare globals or imports wasm. Everything else is
// in cloudflare.js, which the Node tests run with fakes.
import cloudflare from './cloudflare.js';
import games from './games/index.js';
import tarneebWasm from '../web/tarneeb.wasm';
import fourHundredWasm from '../web/400.wasm';
import leekhaWasm from '../web/leekha.wasm';

const { fetch, RoomObject, LimitObject } = cloudflare.makeServer({
  games,
  wasm: { 'tarneeb.wasm': tarneebWasm, '400.wasm': fourHundredWasm, 'leekha.wasm': leekhaWasm },
  platform: { WebSocketPair, upgrade: client => new Response(null, { status: 101, webSocket: client }) },
});

export default { fetch };
export { RoomObject, LimitObject };
```

Create `server/wrangler.json`:

```json
{
  "name": "halalcards-rooms",
  "main": "worker.js",
  "compatibility_date": "2026-11-01",
  "workers_dev": true,
  "durable_objects": {
    "bindings": [
      { "name": "ROOMS", "class_name": "RoomObject" },
      { "name": "LIMITS", "class_name": "LimitObject" }
    ]
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["RoomObject", "LimitObject"] }],
  "observability": { "enabled": false }
}
```

- [ ] **Step 4: Run it to verify it passes, and add it to CI**

Run: `node tests/mp_worker.js`
Expected: `mp_worker: all passed`.

In `.github/workflows/deploy.yml`, after the line `          node tests/mp_cloudflare.js`, add:

```yaml
          node tests/mp_worker.js
```

- [ ] **Step 5: Write the smoke script**

Create `scripts/mp_smoke.js`:

```js
'use strict';
// Plays one Tarneeb hand with two humans and two Hard bots against a running server, after checking that other
// origins and wrong codes are refused. Prints the server time per bot move (the gap before it, less the bots' pause).
// Run: node scripts/mp_smoke.js <server-url> [origin]
//   local:    node scripts/mp_smoke.js http://127.0.0.1:8787 http://localhost
//   deployed: node scripts/mp_smoke.js https://halalcards-rooms.<subdomain>.workers.dev
// Each run counts 2 wrong codes for your address (20 an hour are allowed).
const { VERSION } = require('../server/protocol.js');
const { humanMove } = require('../tests/mp_helpers.js');

const base = process.argv[2], origin = process.argv[3] || 'https://houma82.github.io';
if (!base) { console.error('usage: node scripts/mp_smoke.js <server-url> [origin]'); process.exit(2); }
const wsBase = base.replace(/^http/, 'ws');
const BOT_PAUSE = 700; // BOT_MS in server/room.js
const HARD = { level: 'hard', style: 0 };
const fail = m => { console.error('mp_smoke: FAILED:', m); process.exit(1); };

async function status(p, method, want, o = origin) {
  const r = await fetch(base + p, { method, headers: { Origin: o } });
  if (r.status !== want) fail(`${method} ${p} gave ${r.status}, expected ${want}`);
  return r;
}
function until(cond, ms, what) {
  return new Promise(resolve => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (cond()) { clearInterval(iv); resolve(); } else if (Date.now() - t0 > ms) { clearInterval(iv); fail('timed out waiting for ' + what); }
    }, 20);
  });
}
function player(code, name) {
  const ws = new WebSocket(`${wsBase}/room/${code}`, { headers: { Origin: origin } });
  const p = { name, msgs: [], times: [] };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    p.msgs.push(m);
    p.times.push(Date.now());
    if (m.t === 'view' && p.playing) { const mv = humanMove('tarneeb', m.V); if (mv) p.send({ t: 'move', m: mv }); }
  };
  p.send = o => ws.send(JSON.stringify(o));
  p.count = t => p.msgs.filter(m => m.t === t).length;
  p.lobby = () => p.msgs.filter(m => m.t === 'lobby').pop();
  p.open = new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('socket error')); });
  return p;
}

(async () => {
  await status('/new/tarneeb', 'POST', 403, 'https://evil.example');
  const { code } = await (await status('/new/tarneeb', 'POST', 200)).json();
  const info = await (await status('/room/' + code, 'GET', 200)).json();
  if (info.game !== 'tarneeb') fail('the code says ' + JSON.stringify(info));
  await status('/room/BBBBB', 'GET', 404);
  const bad = new WebSocket(`${wsBase}/room/${code}`, { headers: { Origin: 'https://evil.example' } });
  if (await new Promise(resolve => { bad.onopen = () => resolve(true); bad.onerror = () => resolve(false); })) fail('a socket from another origin opened');

  const a = player(code, 'Smoke A'), b = player(code, 'Smoke B');
  await Promise.all([a.open, b.open]);
  a.send({ t: 'hello', v: VERSION, name: a.name });
  await until(() => a.count('welcome'), 5000, 'the first welcome'); // the first person in is the host
  b.send({ t: 'hello', v: VERSION, name: b.name });
  await until(() => b.count('welcome'), 5000, 'the second welcome');
  a.send({ t: 'sit', seat: 0 });
  b.send({ t: 'sit', seat: 2 });
  await until(() => { const l = a.lobby(); return l && l.seats[0].name === a.name && l.seats[2].name === b.name; }, 5000, 'both players seated');
  a.send({ t: 'setup', rules: {}, bots: [null, HARD, null, HARD], timer: 0 });
  await until(() => { const l = a.lobby(); return l && l.bots[1] && l.bots[1].level === 'hard'; }, 5000, 'the setup');
  a.playing = b.playing = true;
  const t0 = Date.now();
  a.send({ t: 'start' });
  await until(() => a.count('handOver') && b.count('handOver'), 300000, 'the end of the hand');
  const secs = ((Date.now() - t0) / 1000).toFixed(1);

  const gaps = [];
  let prev = null;
  a.msgs.forEach((m, i) => {
    if (m.t !== 'event') return;
    if (prev !== null && (m.seat === 1 || m.seat === 3)) gaps.push(a.times[i] - prev - BOT_PAUSE);
    prev = a.times[i];
  });
  gaps.sort((x, y) => x - y);
  const errors = [...a.msgs, ...b.msgs].filter(m => m.t === 'error').map(m => m.k);
  console.log(`hand played in ${secs} s; bot moves: ${gaps.length}, server time median ${gaps[gaps.length >> 1]} ms, max ${gaps[gaps.length - 1]} ms`);
  console.log(`errors refused by the room (moves sent from a stale view are expected): ${JSON.stringify(errors)}`);
  if (errors.some(k => k !== 'mp.notYourTurn' && k !== 'mp.notNow')) fail('unexpected errors');

  a.send({ t: 'leave' });
  b.send({ t: 'leave' });
  await new Promise(r => setTimeout(r, 1500));
  await status('/room/' + code, 'GET', 404);
  console.log('mp_smoke: passed');
  process.exit(0);
})().catch(e => fail(e.stack || e));
```

- [ ] **Step 6: Stop and ask Ali to approve installing wrangler**

This is an approval gate. Ask Ali, in one message, to approve exactly this, and do nothing further in this task until they say yes:

```bash
npm install --prefix "$HOME/.local/share/halalcards-wrangler" --save-exact --ignore-scripts wrangler@4.166.0
```

Say that it installs `wrangler` 4.166.0 (released 2026-11-20, more than 7 days old; it needs Node 22.12 or newer, and this Mac has 26.12.1) into a folder outside the repository, so nothing in the repository changes, and that `--ignore-scripts` skips install hooks. First check that it is still the newest version older than 7 days with `npm view wrangler time --json`, and if a newer one qualifies, name it and ask about that one instead. If Ali declines, mark Steps 7 and 8 as not run, commit Steps 1 to 5 (Step 9), and stop the plan before Task 4.

- [ ] **Step 7: Run the Worker locally**

After approval, run the install command from Step 6, then check it:

Run: `WRANGLER_SEND_METRICS=false "$HOME/.local/share/halalcards-wrangler/node_modules/.bin/wrangler" --version`
Expected: `4.166.0` in the output.

Start the local server in the background (from the repository root):

Run: `WRANGLER_SEND_METRICS=false "$HOME/.local/share/halalcards-wrangler/node_modules/.bin/wrangler" dev --config server/wrangler.json --ip 127.0.0.1 --port 8787`
Expected: a line saying it is ready on `http://127.0.0.1:8787`, with no bundling errors about `../web/*.wasm`. If it says the wasm files are missing, run `sh scripts/build.sh` and start it again.

- [ ] **Step 8: Smoke test against the local Worker**

Run: `node scripts/mp_smoke.js http://127.0.0.1:8787 http://localhost`
Expected: `hand played in ...`, a server time line, an errors line holding only `mp.notYourTurn` or nothing, then `mp_smoke: passed`. Stop the local server afterwards.

- [ ] **Step 9: Commit**

```bash
git add server/worker.js server/wrangler.json scripts/mp_smoke.js tests/mp_worker.js .github/workflows/deploy.yml
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -m "Add the Cloudflare entry, its config and a smoke test

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 4: Deploy to Ali's Cloudflare account

**Files:**
- Modify: `CLAUDE.md` (Repository layout `server/` bullet, Tests line, Roadmap, a new Multiplayer server section)

**Interfaces:**
- Consumes: Task 3's `server/wrangler.json`, `scripts/mp_smoke.js` and the installed `wrangler`.
- Produces: the live server address `https://halalcards-rooms.<subdomain>.workers.dev`, which plan 4 puts in `web/mp.js` and in the pages' Content Security Policy.

- [ ] **Step 1: Stop and ask Ali to create the account and log in**

This is an approval gate. Ask Ali to:
1. Create a free Cloudflare account (Workers free plan; no payment method is needed) and choose a workers.dev subdomain. The subdomain becomes part of the public server address, so it should not be a personal name they mind showing.
2. Run, in their own terminal (Claude never sees the password or the login):

```bash
WRANGLER_SEND_METRICS=false "$HOME/.local/share/halalcards-wrangler/node_modules/.bin/wrangler" login
```

3. Say when it is done.

Then check the login without printing anything secret:

Run: `WRANGLER_SEND_METRICS=false "$HOME/.local/share/halalcards-wrangler/node_modules/.bin/wrangler" whoami 2>&1 | grep -c "You are logged in"`
Expected: `1`. Do not paste the rest of `whoami`'s output anywhere: it holds Ali's email address and account id.

- [ ] **Step 2: Deploy, with Ali's go-ahead**

Deploying publishes the server to the internet, so confirm with Ali first in one line ("Deploy halalcards-rooms to your Cloudflare account now?"). Then:

Run: `WRANGLER_SEND_METRICS=false "$HOME/.local/share/halalcards-wrangler/node_modules/.bin/wrangler" deploy --config server/wrangler.json`
Expected: an upload summary listing the bindings `ROOMS (RoomObject)` and `LIMITS (LimitObject)`, and the address `https://halalcards-rooms.<subdomain>.workers.dev`.

- [ ] **Step 3: Smoke test the deployed Worker**

Run: `node scripts/mp_smoke.js https://halalcards-rooms.<subdomain>.workers.dev`
Expected: `mp_smoke: passed`, with a median server time per Hard Tarneeb bot move in the tens of milliseconds (8 ms in Node on the Mac; the spec's spike expects a similar speed, and anything under 1000 ms is fine for play). Also check plain http is refused:

Run: `curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Origin: https://houma82.github.io' http://halalcards-rooms.<subdomain>.workers.dev/new/tarneeb`
Expected: `403`, or a `301` redirect to https if the account redirects http (either way no room is made over http).

- [ ] **Step 4: Document the server**

In `CLAUDE.md`, in the Repository layout `server/` bullet, after `` `games/` (...) `` add:

```markdown
, `cloudflare.js` (the Cloudflare host: a Worker routes `POST /new/<game>` and `GET /room/<code>` (with `Upgrade: websocket` for play), one Durable Object per room code runs a Room, and one per address keeps the hourly limits; platform pieces are passed in, so `tests/mp_cloudflare.js` runs it with fakes), `worker.js` (the only Cloudflare-specific file: imports the wasm files and exports the classes) and `wrangler.json`
```

Add this section after the Statistics section:

```markdown
## Multiplayer server

Live at `https://halalcards-rooms.<subdomain>.workers.dev` (Ali's Cloudflare account, free plan, Worker `halalcards-rooms`). `wrangler` 4.166.0 is installed outside the repository in `~/.local/share/halalcards-wrangler` (no `package.json` here). Deploy by hand from the repository root after the tests pass: `WRANGLER_SEND_METRICS=false ~/.local/share/halalcards-wrangler/node_modules/.bin/wrangler deploy --config server/wrangler.json`, then `node scripts/mp_smoke.js <address>`. Local: the same with `dev --ip 127.0.0.1 --port 8787` and `node scripts/mp_smoke.js http://127.0.0.1:8787 http://localhost`. Rooms are SQLite-backed Durable Objects; a room's storage is deleted by the Room's own rules, with an alarm 35 minutes out as a safety net. Hourly limits per address (an IPv6 /64 counts as one): 10 room creations, 20 wrong codes. Measured on deploy: <median> ms per Hard Tarneeb bot move.
```

with `<subdomain>` and `<median>` filled in from Steps 2 and 3. In the Tests line, after `` `node tests/mp_fuzz.js` `` add `` `node tests/mp_cloudflare.js`, `node tests/mp_worker.js` ``. Replace the Roadmap's `Now: multiplayer.` line with:

```markdown
Now: multiplayer. Done: the server core (Room, protocol, limits, storage, tests), the Tarneeb, 400 and Leekha modules, and the Cloudflare adapter, deployed. Next plan: `web/mp.js` and multiplayer mode in the pages, starting with Tarneeb and the picker's Join a room.
```

- [ ] **Step 5: Run the whole suite**

Run: `sh scripts/build.sh && for t in rules_crosscheck solver_vs_bruteforce save_restore leekha_prepass dd_line policy_features policy_train personalities tarneeb_rules tarneeb_ai tarneeb_bidding tarneeb_shuffle tarneeb_review tarneeb_claim tarneeb_coach tarneeb_styles 400_rules 400_ai 400_bidding 400_review 400_claim 400_coach 400_styles stats i18n mp_protocol mp_contract mp_games mp_room mp_privacy mp_fuzz mp_cloudflare mp_worker stats_engine tournament_stats tournament_runs; do node tests/$t.js > /dev/null || echo "FAILED $t"; done; echo done`
Expected: only `done` after the build lines.

- [ ] **Step 6: Commit**

```bash
git add CLAUDE.md
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -m "Document the deployed multiplayer server

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
