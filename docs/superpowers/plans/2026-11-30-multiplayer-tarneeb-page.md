# Multiplayer page, part 1: web/mp.js, the picker and the Tarneeb page

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Friends can create a Tarneeb room from the Tarneeb page, share its code or link, join from the picker or the link, sit, set the rules and bots, and play whole games on the live server, in English or Arabic.

**Architecture:** `web/mp.js` (global `MP`, also loaded by Node tests) holds everything without a DOM: the server address, the strict reader for every server message, names and codes, the token store, the `Connection` (hello, rejoin, ping, silence detection, reconnect with backoff) and `createRoom` / `lookup`. `web/mp-ui.js` (global `MPUI`) builds the name, room and late-join dialogs with `textContent` only. The Tarneeb page gets an online mode: `V` comes from the server's `view`, `event` drives the existing animations, moves are sent instead of played locally, and the finished hand's record is loaded into the page's own engine so the hand dialog, Best play, the review and Copy hand work unchanged. A small server change adds the heartbeat the plan 3 review asked for and a few fields the page needs.

**Tech Stack:** Plain browser JavaScript (no packages), Node 26.12.1 tests, the existing Cloudflare Worker (`wrangler` 4.166.0, installed).

**Spec:** `docs/superpowers/specs/2026-11-29-multiplayer-design.md` (sections Protocol, Room lifecycle, Security, The page, Order of work step 4).

## Global Constraints

- No packages, no installs. Pages make no requests except to the game server; system fonts only.
- Server address: `https://halalcards-rooms.houma.workers.dev`; pages served from `localhost` or `127.0.0.1` use `http://127.0.0.1:8787` (`wrangler dev`).
- WebSockets are accepted only with an `Origin` of `https://houma82.github.io`; `http://localhost` and `http://127.0.0.1` only on a local `wrangler dev` (`--var DEV:1`).
- Names: 1 to 16 characters after trimming; control, zero-width and bidi characters removed, and (new in this plan) `<`, `>`, `&`, `"`, `'` and `` ` `` removed, by the server and again by the page. Pages insert names only through `textContent` or after that cleaning.
- The page reads every server message through `MP.read`, which checks types, ranges and lengths and drops anything else.
- Room links carry only the code (`tarneeb.html?room=KTBRM`); the rejoin token lives in localStorage, never in a URL.
- Coach always off online: no hints, no flags, no coach statistics. Undo, replay and claims are off online.
- Online hands are not recorded in statistics in this plan (the Online heading is step 5).
- All new text has English and Arabic under `mp.` keys in `web/text-common.js`; standard Arabic in simple words, Western digits, no Latin letters in Arabic.
- Plain English in code, comments and commits: no em or en dashes.
- Commits: `git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit`, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Work on `main`; never push without Ali's OK. Every deploy needs Ali's OK.
- Shell: `export PATH=$HOME/.nvm/versions/node/v26.12.1/bin:$PATH`.

## Review Focus

1. A phone that sleeps or switches networks mid-hand: the socket dies without a close event. Expected: the page notices within a minute, says "Reconnecting…", rejoins with its token, and gets its seat and view back; the server notices within 75 seconds and starts the 60-second hold. (Task 1 server test, Task 2 client test.)
2. A room that ended (everyone left, idle, or an error) while a player was away. Expected: the page stops retrying after a few tries and says the room has ended, with a way back to solo play, instead of retrying forever. (Task 2 test "a room that is gone stops the retries".)
3. A hostile name (`<img src=x onerror=alert(1)>`, bidi overrides, 200 characters) from another player. Expected: shown as cleaned plain text in the lobby, seats, log, notices and hand dialog; no element or attribute created. (Task 3 `tests/mp_names.js`.)
4. A message from an older or broken server (unknown type, wrong field types, a card 99, an unknown text key, a huge array). Expected: dropped silently, the page keeps its last good state. (Task 2 reader tests, including every message of real games run through the reader.)
5. A typed code with lower case, spaces or a dash (`ktb-rm`). Expected: read as `KTBRM`; a code with other letters is refused with a clear message before any request. (Task 2 test, Task 4 picker.)

---

### Task 1: Server: heartbeat, development origins, safer names and two view fields

**Files:**
- Modify: `server/protocol.js` (VERSION 2, `ping`, `allowedOrigin(o, dev)`, name stripping)
- Modify: `server/room.js` (`ALIVE_MS`, `pong`, lobby `seated`)
- Modify: `server/games/tarneeb.js` (view `dealer`)
- Modify: `server/cloudflare.js` (dev origins only with `env.DEV === '1'`)
- Modify: `scripts/mp_smoke.js` (usage note for local runs)
- Test: `tests/mp_protocol.js`, `tests/mp_room.js`, `tests/mp_cloudflare.js`, `tests/mp_contract.js` if it lists view keys

**Interfaces:**
- Produces: client message `{ t: 'ping' }` answered by `{ t: 'pong' }`; `P.VERSION === 2`; `P.allowedOrigin(origin, dev)`; `lobby.seated` (boolean: the receiver holds a seat, so turned seat 0 is them); Tarneeb `view.dealer` (turned seat); `ALIVE_MS = 75000` exported from `server/room.js`.

- [ ] **Step 1: Write the failing tests**

In `tests/mp_protocol.js`, replace the origin loop at lines 42 to 46 with:

```js
for (const o of ['https://houma82.github.io']) assert.ok(P.allowedOrigin(o, false), o);
for (const o of ['http://localhost', 'http://localhost:8000', 'http://127.0.0.1:5173']) {
  assert.ok(P.allowedOrigin(o, true), o + ' on a local server');
  assert.ok(!P.allowedOrigin(o, false), o + ' refused by the deployed server');
}
for (const o of [null, undefined, 'http://localhost.evil.com', 'http://localhost:8000/x', 'https://localhost'])
  assert.ok(!P.allowedOrigin(o, true), String(o));
```

and add:

```js
assert.strictEqual(P.VERSION, 2);
assert.deepStrictEqual(P.parseClient('{"t":"ping"}'), { t: 'ping' });
assert.strictEqual(P.parseClient('{"t":"ping","x":1}'), null);
assert.strictEqual(P.cleanName('<b>Ali</b> & "co"'), 'bAli/b co');
assert.strictEqual(P.cleanName("it's `x`"), 'its x');
assert.strictEqual(P.cleanName('<>&'), null);
```

In `tests/mp_room.js` add:

```js
test('heartbeat: ping gets a pong, does not keep the room alive, and a silent connection is closed', async () => {
  const { env, a, b } = await started();
  await a.send({ t: 'ping' });
  assert.deepStrictEqual(a.msgs[a.msgs.length - 1], { t: 'pong' });
  // b goes silent (a half-open socket): closed after ALIVE_MS, then the usual hold and bot.
  for (let i = 0; i < 4; i++) { await env.tick(20000); await a.send({ t: 'ping' }); }
  assert.strictEqual(a.closed, false, 'a pinging player stays');
  assert.strictEqual(b.closed, true, 'a silent player is closed');
  assert.ok(a.all('notice').some(n => n.k === 'mp.dropped'));
  // pings alone do not count as activity: the idle limit still ends the room
  const env2 = H.newEnv();
  await env2.room.create('tarneeb');
  const c = await env2.join('Ali');
  await c.send({ t: 'sit', seat: 0 });
  await c.send({ t: 'start' });
  for (let i = 0; i < 31 * 3; i++) { await env2.tick(20000); if (!c.closed) await c.send({ t: 'ping' }); }
  assert.strictEqual(env2.room.dead, true);
  assert.deepStrictEqual(env.errors, []);
});

test('lobby says whether you are seated, and Tarneeb views name the dealer', async () => {
  const env = H.newEnv();
  await env.room.create('tarneeb');
  const a = await env.join('Ali');
  assert.strictEqual(a.last('lobby').seated, false);
  await a.send({ t: 'sit', seat: 2 });
  assert.strictEqual(a.last('lobby').seated, true);
  await a.send({ t: 'start' });
  const V = a.last('view').V;
  assert.strictEqual(V.dealer, (env.room.st.dealer - 2 + 4) % 4);
});
```

In `tests/mp_cloudflare.js`, change the local-origin assertion (line 125) to two checks:

```js
  assert.strictEqual((await t.req('POST', '/new/tarneeb', { origin: 'http://localhost:8000', base: 'http://127.0.0.1:8787' })).status, 403, 'deployed: no local origins');
  t.env.DEV = '1';
  assert.strictEqual((await t.req('POST', '/new/tarneeb', { origin: 'http://localhost:8000', base: 'http://127.0.0.1:8787' })).status, 200, 'wrangler dev: local origins');
  delete t.env.DEV;
```

- [ ] **Step 2: Run them to verify they fail**

Run: `node tests/mp_protocol.js; node tests/mp_room.js; node tests/mp_cloudflare.js`
Expected: FAIL on VERSION, ping, the cleaned names, the dev origin, `pong`, `seated` and `dealer`.

- [ ] **Step 3: Implement**

`server/protocol.js`:

```js
const VERSION = 2; // raise when pages and server stop understanding each other (2: ping)
...
const allowedOrigin = (o, dev) => typeof o === 'string' && (ORIGINS.includes(o) || (dev === true && DEV_ORIGIN.test(o)));
...
  ping: o => only(o, ['t']),
...
// Control characters, zero-width marks and bidi embeddings, overrides and isolates could hide or reorder the text
// around a name; markup characters are dropped too, so a name is safe even where a page builds HTML.
const STRIP = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿<>&"'`]/g;
```

(The current STRIP holds the same ranges as literal characters; write it with escapes as above.)

`server/room.js`:

```js
const HOLD_MS = 60000, IDLE_MS = 30 * 60000, LOBBY_MS = 10 * 60000, NEXT_MS = 30000, HELLO_MS = 10000, BOT_MS = 700, DEAL_MS = 1500;
// Pages ping every 25 seconds. A connection silent for longer is a half-open socket (a phone that slept or
// changed networks) and is closed, which starts the usual hold.
const ALIVE_MS = 75000;
const HANDLERS = { ..., ping: 'onPing' };
```

In `connect(cid)` after `this.conns.set(...)`: `this.alive(cid);`. In `handle()` right after `if (!c || this.dead) return;`: `this.alive(cid);`. Add:

```js
  alive(cid) { this.later('alive:' + cid, ALIVE_MS, () => this.close(cid)); }
  onPing(cid) { this.send(cid, { t: 'pong' }); } // not activity: touch() is left alone
```

In `cut(cid)` and `gone(cid)` add `this.stop('alive:' + cid);` next to `this.stop('hello:' + cid);`. In `sendLobby` add `seated: p.seat >= 0` to the message. Export `ALIVE_MS`.

`server/games/tarneeb.js` view: add `dealer: T.seat(dealer, seat),` after `tricksDone`.

`server/cloudflare.js` fetch: `if (!P.allowedOrigin(origin, env.DEV === '1') || ...) return reply(null, 403);`

`scripts/mp_smoke.js` usage comment: the local server is `wrangler dev --var DEV:1 ...`.

- [ ] **Step 4: Run the server suite**

Run: `for f in mp_protocol mp_contract mp_games mp_room mp_privacy mp_fuzz mp_cloudflare mp_worker; do node tests/$f.js || echo FAIL $f; done`
Expected: all pass. If `mp_contract.js` lists the Tarneeb view keys, add `dealer` there.

- [ ] **Step 5: Commit**

```bash
git add server tests/mp_*.js scripts/mp_smoke.js
git commit -m "Add a server heartbeat, keep local origins to wrangler dev, and strip markup from names"
```

### Task 2: web/mp.js: reader, names, codes, tokens and the connection

**Files:**
- Create: `web/mp.js`
- Create: `tests/mp_client.js`
- Modify: `.github/workflows/deploy.yml` (run `tests/mp_client.js`)

**Interfaces:**
- Consumes: the server messages of Task 1 (`lobby.seated`, `view.V.dealer`, `pong`, VERSION 2).
- Produces (global `MP` in pages, `module.exports` in Node):
  - `MP.VERSION` (2), `MP.LIVE`, `MP.serverFor(hostname) -> string`, `MP.GAMES` (`{ tarneeb: 'tarneeb.html', 400: 'four-hundred.html', leekha: 'leekha.html' }`), `MP.ONLINE` (games with online pages: `['tarneeb']`), `MP.KEYS` (every `mp.` key the server may send), `MP.TIMERS` (`[0, 30, 60, 120]`), `MP.LEVELS`.
  - `MP.normCode(text) -> 'KTBRM' | null`, `MP.cleanName(text) -> string | null`.
  - `MP.read(text, game) -> message | null` (names inside are cleaned copies).
  - `MP.loadName(storage) / MP.saveName(storage, name)` (key `mp-name`), `MP.loadToken(storage, code) / MP.saveToken(storage, code, token)` (key `mp-tokens`, the 5 newest rooms).
  - `MP.createRoom(game, { fetch, server }) -> Promise<{ code } | { err }>`, `MP.lookup(code, { fetch, server }) -> Promise<{ game } | { err }>`; `err` is a text key: `mp.tooMany`, `mp.noRoom`, `mp.offline`.
  - `new MP.Connection({ code, game, name, server, WebSocket, storage, timers, fetch, onMessage(m), onState(state, key) })` with `start()`, `send(obj) -> boolean`, `leave()`, `stop(key)`, `wake()`; states `'connecting' | 'open' | 'reconnecting' | 'stopped'`. `timers` is `{ set(ms, fn) -> id, clear(id), now() }`.

- [ ] **Step 1: Write the failing test**

`tests/mp_client.js`:

```js
'use strict';
// web/mp.js: the strict reader (fed every message of real games), names, codes, tokens, room creation and
// lookup, and the connection's hello, rejoin, ping, silence, reconnect and stop rules. Fakes only.
const assert = require('assert');
const MP = require('../web/mp.js');
const H = require('./mp_helpers.js');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('codes and names', () => {
  assert.strictEqual(MP.normCode(' ktb-rm '), 'KTBRM');
  assert.strictEqual(MP.normCode('KTBRA'), null, 'vowels are never in a code');
  assert.strictEqual(MP.normCode('KTBR'), null);
  assert.strictEqual(MP.normCode(5), null);
  assert.strictEqual(MP.cleanName('  <img src=x onerror=alert(1)>  '), 'img src=x onerror=alert(1)');
  assert.strictEqual(MP.cleanName('‮Ali⁦'), 'Ali');
  assert.strictEqual(MP.cleanName('x'.repeat(40)).length, 16);
  assert.strictEqual(MP.cleanName('   '), null);
  assert.strictEqual(MP.serverFor('houma82.github.io'), MP.LIVE);
  assert.strictEqual(MP.serverFor('localhost'), 'http://127.0.0.1:8787');
});

test('the reader accepts every message of real games, lobbies, late joins and restarts', async () => {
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
  await a.send({ t: 'start' });
  const late = await env.join('Late');
  await a.send({ t: 'ping' });
  await H.drive(env, [a, b], () => a.all('asks').some(x => x.list.length));
  const ask = a.all('asks').find(x => x.list.length).list[0];
  await a.send({ t: 'admit', id: ask.id, seat: ask.seats[0] });
  await b.send({ t: 'move', m: { play: 99 } });
  await H.drive(env, [a, b], () => env.room.st.phase === 'gameOver');
  for (const c of [a, b, late]) check(c);
  for (const t of ['welcome', 'lobby', 'view', 'event', 'handOver', 'asks', 'notice', 'error', 'pong']) assert.ok(seen.has(t), 'saw ' + t);
});

test('the reader refuses malformed messages', () => {
  const good = { t: 'event', seat: 1, move: { play: 12 } };
  assert.ok(MP.read(JSON.stringify(good), 'tarneeb'));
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
  await f.tick(2000);
  assert.ok(ws.closedByClient, 'the silent socket is closed');
  assert.strictEqual(f.states[f.states.length - 1][0], 'reconnecting');
  const before = f.sockets.length;
  await f.tick(1000); f.last().fail();
  await f.tick(2000); f.last().fail();
  await f.tick(3999);
  assert.strictEqual(f.sockets.length, before + 2, 'the third retry waits 4 seconds');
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

test('fatal answers stop the connection; leave says so and stops', async () => {
  for (const [m, key] of [[{ t: 'error', k: 'mp.update', p: {} }, 'mp.update'], [{ t: 'error', k: 'mp.refused', p: {} }, 'mp.refused'],
    [{ t: 'notice', k: 'mp.otherDevice', p: {} }, 'mp.otherDevice'], [{ t: 'error', k: 'mp.roomFull', p: {} }, 'mp.roomFull']]) {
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
function fakes({ lookup = 200 } = {}) {
  const f = { sockets: [], msgs: [], states: [], storage: fakeStorage(), t: 0, due: new Map(), n: 0 };
  f.timers = { now: () => f.t, set: (ms, fn) => { const id = ++f.n; f.due.set(id, { at: f.t + ms, fn }); return id; }, clear: id => f.due.delete(id) };
  f.tick = async ms => {
    const end = f.t + ms;
    for (;;) {
      let id = 0, next = null;
      for (const [k, x] of f.due) if (x.at <= end && (!next || x.at < next.at)) { id = k; next = x; }
      if (!next) break;
      f.due.delete(id); f.t = next.at; next.fn();
      await new Promise(r => setImmediate(r));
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
    timers: f.timers, fetch: async () => ({ status: lookup, ok: lookup === 200, json: async () => ({ game: 'tarneeb' }) }),
    onMessage: m => f.msgs.push(m), onState: (s, k) => f.states.push(k === undefined ? [s] : [s, k]) });
  return f;
}

(async () => {
  let fails = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('ok', name); } catch (e) { fails++; console.log('FAIL', name, '\n', e && e.stack); }
  }
  console.log(fails ? `${fails} failed` : 'mp_client: all passed');
  process.exit(fails ? 1 : 0);
})();
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node tests/mp_client.js`
Expected: FAIL: `Cannot find module '../web/mp.js'`.

- [ ] **Step 3: Write `web/mp.js`**

```js
// Online play: everything that needs no page. The server address, the strict reader for server messages,
// names and room codes, the rejoin tokens and the connection. Loaded by the pages (global MP) and the Node tests.
(function (root) {
  'use strict';
  const LIVE = 'https://halalcards-rooms.houma.workers.dev';
  const LOCAL = 'http://127.0.0.1:8787'; // wrangler dev, for pages served from this computer
  const VERSION = 2; // server/protocol.js
  const CODE_RE = /^[BCDFGHJKLMNPQRSTVWXZ]{5}$/;
  const TOKEN_RE = /^[0-9a-f]{32}$/;
  const PING_MS = 25000, SILENT_MS = 60000, BACKOFF = [1000, 2000, 4000, 8000, 15000], MAX_TEXT = 65536;
  const GAMES = { tarneeb: 'tarneeb.html', 400: 'four-hundred.html', leekha: 'leekha.html' };
  const ONLINE = ['tarneeb'];
  const LEVELS = ['easy', 'normal', 'hard'], TIMERS = [0, 30, 60, 120], PHASES = ['lobby', 'hand', 'handOver', 'gameOver'];
  // Every text key the server sends; anything else is dropped.
  const KEYS = ['mp.admitted', 'mp.back', 'mp.badMessage', 'mp.badName', 'mp.botFor', 'mp.dropped', 'mp.ended', 'mp.hostOnly',
    'mp.illegal', 'mp.left', 'mp.newHost', 'mp.notNow', 'mp.notYourTurn', 'mp.otherDevice', 'mp.refused', 'mp.roomFull',
    'mp.seatTaken', 'mp.sitFirst', 'mp.thrown', 'mp.tooFast', 'mp.update', 'mp.waitHost'];
  // Answers after which retrying cannot help.
  const FATAL = new Set(['mp.update', 'mp.refused', 'mp.roomFull', 'mp.otherDevice', 'mp.ended', 'mp.badName']);

  const serverFor = host => (host === 'localhost' || host === '127.0.0.1' ? LOCAL : LIVE);
  const normCode = s => {
    if (typeof s !== 'string') return null;
    const c = s.replace(/[\s-]/g, '').toUpperCase();
    return CODE_RE.test(c) ? c : null;
  };
  // The same cleaning as server/protocol.js cleanName.
  const STRIP = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿<>&"'`]/g;
  function cleanName(s) {
    if (typeof s !== 'string' || s.length > 200 || !s.isWellFormed()) return null;
    const t = s.normalize('NFC').replace(/\s+/g, ' ').replace(STRIP, '').trim();
    return Array.from(t).slice(0, 16).join('').trim() || null;
  }

  // ---- the reader ----
  const isInt = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
  const plain = x => x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype;
  const shape = (o, req, opt = []) => plain(o) && req.every(k => Object.hasOwn(o, k)) && Object.keys(o).every(k => req.includes(k) || opt.includes(k));
  const ints = (a, lo, hi, min, max) => Array.isArray(a) && a.length >= min && a.length <= max && a.every(x => isInt(x, lo, hi));
  const cards = (a, max) => ints(a, 0, 51, 0, max) && new Set(a).size === a.length;
  const bool = x => typeof x === 'boolean';
  const seat = x => isInt(x, -1, 3);
  const bot = b => shape(b, ['level', 'style']) && LEVELS.includes(b.level) && isInt(b.style, 0, 4);
  const score = x => isInt(x, -100000, 100000);

  const TARNEEB = {
    view: V => shape(V, ['phase', 'turn', 'bidTurn', 'leader', 'tricksDone', 'dealer', 'contract', 'bids', 'teamTricks', 'trick', 'counts',
      'lastTrick', 'lastLeader', 'hand', 'legal', 'legalBids']) &&
      isInt(V.phase, 0, 4) && [V.turn, V.bidTurn, V.leader, V.dealer, V.lastLeader].every(seat) && isInt(V.tricksDone, 0, 13) &&
      shape(V.contract, ['bidder', 'bid', 'trump']) && seat(V.contract.bidder) && isInt(V.contract.bid, 0, 13) && isInt(V.contract.trump, -1, 3) &&
      ints(V.bids, -1, 13, 4, 4) && ints(V.teamTricks, 0, 13, 2, 2) && cards(V.trick, 4) && ints(V.counts, 0, 13, 4, 4) &&
      ints(V.lastTrick, -1, 51, 4, 4) && cards(V.hand, 13) && cards(V.legal, 13) && ints(V.legalBids, 0, 55, 0, 29),
    move: m => (shape(m, ['bid'], ['suit']) && (m.bid === 0 || isInt(m.bid, 7, 13)) && (m.suit === undefined || isInt(m.suit, 0, 3))) ||
      (shape(m, ['trump']) && isInt(m.trump, 0, 3)) || (shape(m, ['play']) && isInt(m.play, 0, 51)),
    record: r => shape(r, ['dealer', 'dealt', 'bids', 'suits', 'play', 'contract', 'delta', 'kaboot']) && isInt(r.dealer, 0, 3) &&
      Array.isArray(r.dealt) && r.dealt.length === 4 && r.dealt.every(h => cards(h, 13) && h.length === 13) && new Set(r.dealt.flat()).size === 52 &&
      Array.isArray(r.bids) && r.bids.length <= 40 && r.bids.every(b => ints(b, -1, 14, 3, 3) && isInt(b[0], 0, 3)) &&
      ints(r.suits, -1, 3, 0, 40) && cards(r.play, 52) && shape(r.contract, ['bidder', 'bid', 'trump']) && seat(r.contract.bidder) &&
      isInt(r.contract.bid, 0, 13) && isInt(r.contract.trump, -1, 3) && ints(r.delta, -100, 100, 2, 2) && isInt(r.kaboot, -1, 1),
    scores: s => Array.isArray(s) && s.length === 2 && s.every(score),
    over: o => o === null || (shape(o, ['winner']) && isInt(o.winner, 0, 1)),
  };
  const GAME_CHECKS = { tarneeb: TARNEEB };

  // Returns a cleaned name, or undefined when the value is not a usable name.
  const nameOf = s => (typeof s === 'string' ? cleanName(s) || undefined : undefined);

  function read(text, game) {
    if (typeof text !== 'string' || text.length > MAX_TEXT) return null;
    let m;
    try { m = JSON.parse(text); } catch (e) { return null; }
    if (!plain(m) || typeof m.t !== 'string') return null;
    const G = Object.hasOwn(GAME_CHECKS, game) ? GAME_CHECKS[game] : null;
    switch (m.t) {
      case 'pong': return shape(m, ['t']) ? m : null;
      case 'welcome': return shape(m, ['t', 'you', 'token', 'host']) && isInt(m.you, 1, 1e9) && typeof m.token === 'string' && TOKEN_RE.test(m.token) && bool(m.host) ? m : null;
      case 'lobby': {
        if (!shape(m, ['t', 'game', 'seats', 'rules', 'bots', 'timer', 'host', 'phase', 'waiting', 'scores', 'seated']) || m.game !== game) return null;
        if (!Array.isArray(m.seats) || m.seats.length !== 4 || !Array.isArray(m.bots) || m.bots.length !== 4 || !m.bots.every(bot)) return null;
        const seats = [];
        for (const s of m.seats) {
          if (!shape(s, ['name', 'bot', 'connected', 'host']) || !bool(s.connected) || !bool(s.host) || !(s.bot === null || bot(s.bot))) return null;
          const name = s.name === null ? null : nameOf(s.name);
          if (name === undefined) return null;
          seats.push({ ...s, name });
        }
        if (!plain(m.rules) || Object.keys(m.rules).length > 12 || !Object.values(m.rules).every(v => bool(v) || isInt(v, -1000, 1000))) return null;
        if (!TIMERS.includes(m.timer) || !bool(m.host) || !PHASES.includes(m.phase) || !bool(m.waiting) || !bool(m.seated)) return null;
        if (!(m.scores === null || (G && G.scores(m.scores)))) return null;
        return { ...m, seats };
      }
      case 'view': return G && shape(m, ['t', 'V']) && G.view(m.V) ? m : null;
      case 'event': return G && shape(m, ['t', 'seat', 'move']) && isInt(m.seat, 0, 3) && G.move(m.move) ? m : null;
      case 'handOver': return G && shape(m, ['t', 'record', 'scores', 'over']) && G.record(m.record) && G.scores(m.scores) && G.over(m.over) ? m : null;
      case 'asks': {
        if (!shape(m, ['t', 'list']) || !Array.isArray(m.list) || m.list.length > 8) return null;
        const list = [];
        for (const a of m.list) {
          if (!shape(a, ['id', 'name', 'seats']) || !isInt(a.id, 1, 1e9) || !ints(a.seats, 0, 3, 0, 4)) return null;
          const name = nameOf(a.name);
          if (!name) return null;
          list.push({ id: a.id, name, seats: a.seats.slice() });
        }
        return { t: 'asks', list };
      }
      case 'notice': case 'error': {
        if (!shape(m, ['t', 'k', 'p']) || !KEYS.includes(m.k) || !shape(m.p, [], ['name', 'seat'])) return null;
        const p = {};
        if (m.p.name !== undefined) { p.name = nameOf(m.p.name); if (!p.name) return null; }
        if (m.p.seat !== undefined) { if (!seat(m.p.seat)) return null; p.seat = m.p.seat; }
        return { t: m.t, k: m.k, p };
      }
      default: return null;
    }
  }

  // ---- storage (bad or blocked storage reads as empty) ----
  function loadName(st) { try { return cleanName(st.getItem('mp-name') || '') || ''; } catch (e) { return ''; } }
  function saveName(st, name) { try { st.setItem('mp-name', name); } catch (e) {} }
  function tokens(st) {
    try { const o = JSON.parse(st.getItem('mp-tokens') || '{}'); return plain(o) ? o : {}; } catch (e) { return {}; }
  }
  function loadToken(st, code) {
    const t = tokens(st)[code];
    return typeof t === 'string' && TOKEN_RE.test(t) ? t : null;
  }
  function saveToken(st, code, token) {
    const o = tokens(st);
    delete o[code];
    o[code] = token;
    const keys = Object.keys(o);
    for (const k of keys.slice(0, Math.max(0, keys.length - 5))) delete o[k];
    try { st.setItem('mp-tokens', JSON.stringify(o)); } catch (e) {}
  }

  // ---- rooms over HTTP: plain requests with no headers or body, so browsers send no preflight ----
  async function createRoom(game, { fetch, server }) {
    try {
      const r = await fetch(`${server}/new/${game}`, { method: 'POST' });
      if (r.status === 429) return { err: 'mp.tooMany' };
      const b = r.ok ? await r.json() : null;
      return b && normCode(b.code) === b.code ? { code: b.code } : { err: 'mp.offline' };
    } catch (e) { return { err: 'mp.offline' }; }
  }
  async function lookup(code, { fetch, server }) {
    if (!normCode(code)) return { err: 'mp.noRoom' };
    try {
      const r = await fetch(`${server}/room/${code}`);
      if (r.status === 404) return { err: 'mp.noRoom' };
      if (r.status === 429) return { err: 'mp.tooMany' };
      const b = r.ok ? await r.json() : null;
      return b && Object.hasOwn(GAMES, b.game) ? { game: b.game } : { err: 'mp.offline' };
    } catch (e) { return { err: 'mp.offline' }; }
  }

  // ---- the connection ----
  // Says hello (with the saved token when there is one), pings every 25 seconds, gives up on a socket that has
  // been silent for a minute (a sleeping phone leaves it half open), and reconnects with backoff. After every
  // third failed try in a row it asks whether the room still exists, and stops if not.
  class Connection {
    constructor(o) {
      Object.assign(this, o);
      this.ws = null; this.stopped = false; this.fails = 0; this.timer = { ping: null, silent: null, retry: null };
    }
    start() { this.open(); }
    clear(name) { if (this.timer[name] !== null) { this.timers.clear(this.timer[name]); this.timer[name] = null; } }
    open() {
      if (this.stopped) return;
      this.clear('retry');
      this.state(this.fails ? 'reconnecting' : 'connecting');
      let ws;
      try { ws = new this.WebSocket(this.server.replace(/^http/, 'ws') + '/room/' + this.code); } catch (e) { return this.lost(); }
      this.ws = ws;
      ws.onopen = () => {
        const token = loadToken(this.storage, this.code);
        this.raw({ t: 'hello', v: VERSION, name: this.name, ...(token ? { token } : {}) });
        this.heard();
        this.timer.ping = this.timers.set(PING_MS, () => this.ping());
      };
      ws.onmessage = e => {
        this.heard();
        const m = read(e.data, this.game);
        if (!m || m.t === 'pong') return;
        if (m.t === 'welcome') { this.fails = 0; saveToken(this.storage, this.code, m.token); this.state('open'); }
        this.onMessage(m);
        if ((m.t === 'error' || m.t === 'notice') && FATAL.has(m.k)) this.stop(m.k);
      };
      ws.onclose = () => { if (this.ws === ws) this.lost(); };
      ws.onerror = () => {};
    }
    ping() { this.raw({ t: 'ping' }); this.timer.ping = this.timers.set(PING_MS, () => this.ping()); }
    heard() { this.clear('silent'); this.timer.silent = this.timers.set(SILENT_MS, () => this.abandon()); }
    abandon() {
      const ws = this.ws;
      this.ws = null;
      if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; try { ws.close(); } catch (e) {} }
      this.lost();
    }
    async lost() {
      this.ws = null;
      this.clear('ping'); this.clear('silent');
      if (this.stopped) return;
      this.fails++;
      this.state('reconnecting');
      if (this.fails % 3 === 0) {
        const r = await lookup(this.code, { fetch: this.fetch, server: this.server });
        if (r.err === 'mp.noRoom') return this.stop('mp.gone');
      }
      if (this.stopped) return;
      this.timer.retry = this.timers.set(BACKOFF[Math.min(this.fails - 1, BACKOFF.length - 1)], () => this.open());
    }
    // Try at once, for example when the page becomes visible again.
    wake() { if (!this.stopped && !this.ws) this.open(); }
    raw(o) {
      const ws = this.ws;
      if (!ws || ws.readyState !== 1) return false;
      try { ws.send(JSON.stringify(o)); return true; } catch (e) { return false; }
    }
    send(o) { return !this.stopped && this.raw(o); }
    leave() { this.raw({ t: 'leave' }); this.stop(null); }
    stop(key) {
      if (this.stopped) return;
      this.stopped = true;
      for (const k of Object.keys(this.timer)) this.clear(k);
      const ws = this.ws;
      this.ws = null;
      if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; try { ws.close(1000); } catch (e) {} }
      this.state('stopped', key);
    }
    state(s, key) { if (s !== this.last || key !== undefined) { this.last = s; this.onState(s, key); } }
  }

  const api = { VERSION, LIVE, GAMES, ONLINE, KEYS, LEVELS, TIMERS, serverFor, normCode, cleanName, read, loadName, saveName,
    loadToken, saveToken, createRoom, lookup, Connection };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MP = api;
})(this);
```

Notes for the implementer: `state()` only reports changes, except a stop, which always carries its key (`null` after Leave). `stop(null)` passes `null` as the key, so the page knows the player left on purpose. In the "fatal" test, the fake socket's `drop()` after `stop` finds `onclose` already removed.

- [ ] **Step 4: Run it to verify it passes, and add it to CI**

Run: `node tests/mp_client.js`
Expected: `mp_client: all passed`. Then add `node tests/mp_client.js` after `node tests/mp_worker.js` in `.github/workflows/deploy.yml`.

- [ ] **Step 5: Commit**

```bash
git add web/mp.js tests/mp_client.js .github/workflows/deploy.yml
git commit -m "Add the online client: strict reader, names, codes, tokens and a reconnecting connection"
```

### Task 3: Names in the interface, and the mp. texts

**Files:**
- Modify: `web/i18n.js` (`setNames`, `seatName`, `tSeat` uses them)
- Modify: `web/text-common.js` (the `mp.` entries)
- Create: `tests/mp_names.js`
- Modify: `tests/i18n.js` (scan `mp.js` and `mp-ui.js`, count `mp.` keys as used)
- Modify: `.github/workflows/deploy.yml`

**Interfaces:**
- Consumes: `MP.cleanName`, `MP.KEYS` (Task 2).
- Produces: `I18n.setNames([null, n1, n2, n3])` (seat 0 is always You; null keeps the default seat name; the base, masculine form is used for a named seat, since the person's gender is unknown) and `I18n.seatName(s)` (a named seat comes back wrapped in U+2068 and U+2069, so a name in the other script does not reorder the sentence). Every key listed below.

- [ ] **Step 1: Write the failing test**

`tests/mp_names.js`:

```js
'use strict';
// Hostile player names: cleaned by the server and by the page, and drawn by I18n without markup.
const assert = require('assert');
const P = require('../server/protocol.js');
const MP = require('../web/mp.js');
global.localStorage = { getItem: () => null, setItem: () => {} };
const I18n = require('../web/i18n.js');
I18n.add(require('../web/text-common.js'));
I18n.init();

const HOSTILE = ['<img src=x onerror=alert(1)>', '"><script>alert(1)</script>', "a' onmouseover='x", '`${x}`', '&lt;b&gt;',
  '‮evil‬', '⁦x⁩', 'a\u0000b\u001b[31m', '​zero‍', 'x'.repeat(300), '<<<>>>', 'Ali'];
const BAD = /[<>&"'`\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿]/;

for (const h of HOSTILE) {
  const s = P.cleanName(h), c = MP.cleanName(h);
  assert.strictEqual(s, c, 'server and page clean alike: ' + h);
  if (s !== null) { assert.ok(!BAD.test(s), h); assert.ok(Array.from(s).length <= 16, h); }
}
// What the server sends, read by the page, then drawn.
const names = HOSTILE.map(h => P.cleanName(h)).filter(Boolean).map(n => MP.read(JSON.stringify({ t: 'notice', k: 'mp.back', p: { name: n } }), 'tarneeb').p.name);
for (const lang of ['en', 'ar']) {
  I18n.setLang(lang);
  for (const n of names) {
    I18n.setNames([null, n, n, n]);
    for (const s of [1, 2, 3]) {
      const shown = I18n.seatName(s);
      assert.ok(!/[<>&"'`]/.test(shown), shown);
      assert.ok(shown.startsWith('⁨') && shown.endsWith('⁩'), 'isolated: ' + shown);
      const line = I18n.tSeat('c.took', s);
      assert.ok(!/[<>&"'`]/.test(line.replace(/<\/?b>/g, '')), line);
      assert.ok(line.includes(n), 'the name is in the line');
    }
    assert.strictEqual(I18n.seatName(0), I18n.t('c.seat0'), 'seat 0 is always you');
  }
}
// setNames cleans markup again, whoever calls it.
I18n.setNames([null, '<b>x</b>', null, 3]);
assert.ok(!/[<>]/.test(I18n.seatName(1)));
assert.strictEqual(I18n.seatName(2), I18n.t('c.seat2'), 'null keeps the default name');
assert.strictEqual(I18n.seatName(3), I18n.t('c.seat3'), 'a non-string keeps the default name');
I18n.setNames(null);
assert.strictEqual(I18n.seatName(1), I18n.t('c.seat1'));
// mp-ui.js builds its dialogs with textContent only.
const ui = require('fs').readFileSync(require('path').join(__dirname, '..', 'web', 'mp-ui.js'), 'utf8');
assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(ui), 'mp-ui.js never builds HTML from strings');
console.log('mp_names: all passed');
```

Check `c.took` exists in `text-common.js`; if it does not, use any `tSeat` key that the common table defines with `{who}`.

- [ ] **Step 2: Run it to verify it fails**

Run: `node tests/mp_names.js`
Expected: FAIL: `I18n.setNames is not a function` (and `mp-ui.js` missing until Task 5; create it empty with a one-line comment in this task so the test can read it).

- [ ] **Step 3: Implement**

`web/i18n.js`, inside the module:

```js
  // Online play: other players' names, by seat as the page shows them (seat 0 is always you).
  let names = [null, null, null, null];
  I.setNames = function (list) {
    names = [0, 1, 2, 3].map(s => (s > 0 && Array.isArray(list) && typeof list[s] === 'string' && list[s].replace(/[<>&"'`]/g, '').trim()
      ? list[s].replace(/[<>&"'`]/g, '').trim() : null));
  };
  I.seatName = s => (names[s] ? '⁨' + names[s] + '⁩' : I.t('c.seat' + s));
  I.tSeat = function (key, seat, params) {
    const form = names[seat] ? 'm' : FORMS[seat];
    const k = tables[key + '.' + form] ? key + '.' + form : key;
    const p = { who: I.seatName(seat), ...params };
    return params && 'n' in params ? I.tn(k, params.n, p) : I.t(k, p);
  };
```

`web/text-common.js`: add these entries (keep the table's style; one key per line):

| key | en | ar |
|---|---|---|
| mp.admitted | The host let you in. You join at the next deal. | سمح لك المضيف بالدخول. تنضم في التوزيعة التالية. |
| mp.back | {name} is back. | عاد {name}. |
| mp.badMessage | The server did not understand that. | لم يفهم الخادم ذلك. |
| mp.badName | Choose a name of 1 to 16 letters. | اختر اسمًا من 1 إلى 16 حرفًا. |
| mp.botFor | A bot is playing for {name} until they come back. | يلعب الكمبيوتر بدل {name} حتى يعود. |
| mp.dropped | {name}'s connection dropped. A bot plays for now. | انقطع اتصال {name}. يلعب الكمبيوتر بدلًا منه الآن. |
| mp.ended | The room had a problem and was closed. | حدثت مشكلة في الغرفة فأُغلقت. |
| mp.hostOnly | Only the host can do that. | المضيف وحده يستطيع ذلك. |
| mp.illegal | That move is not allowed. | هذه الحركة غير مسموحة. |
| mp.left | {name} left. A bot takes the seat. | غادر {name}. يأخذ الكمبيوتر المقعد. |
| mp.newHost | {name} is the host now. | {name} هو المضيف الآن. |
| mp.notNow | Not now. | ليس الآن. |
| mp.notYourTurn | It is not your turn. | ليس دورك. |
| mp.otherDevice | You are playing on another device. | أنت تلعب على جهاز آخر. |
| mp.refused | The host did not let you in. | لم يسمح لك المضيف بالدخول. |
| mp.roomFull | This room is full. | هذه الغرفة ممتلئة. |
| mp.seatTaken | That seat is taken. | هذا المقعد مأخوذ. |
| mp.sitFirst | Take a seat first. | اجلس في مقعد أولًا. |
| mp.thrown | Everyone passed. New deal. | الجميع مرّروا. توزيعة جديدة. |
| mp.tooFast | Too fast. Wait a moment. | بسرعة كبيرة. انتظر قليلًا. |
| mp.update | A newer version is needed. Update the app and try again. | يلزم إصدار أحدث. حدّث التطبيق وحاول مجددًا. |
| mp.waitHost | Waiting for the host to let you in. | بانتظار أن يسمح لك المضيف بالدخول. |
| mp.gone | This room has ended. | انتهت هذه الغرفة. |
| mp.offline | Could not reach the game server. Check your connection. | تعذّر الوصول إلى خادم اللعب. تحقق من اتصالك. |
| mp.tooMany | Too many rooms from this network. Try again later. | غرف كثيرة من هذه الشبكة. حاول لاحقًا. |
| mp.noRoom | No room has that code. | لا توجد غرفة بهذا الرمز. |
| mp.badCode | A room code is 5 letters, like KTBRM. | رمز الغرفة 5 أحرف، مثل KTBRM. |
| mp.soon | Online play for this game is coming soon. | اللعب عبر الإنترنت لهذه اللعبة قريبًا. |
| mp.reconnecting | Reconnecting… | جارٍ إعادة الاتصال… |
| mp.playFriends | Play with friends | العب مع الأصدقاء |
| mp.playFriendsDesc | Creates a room online. Friends join with its code or link. | ينشئ غرفة على الإنترنت. ينضم الأصدقاء برمزها أو رابطها. |
| mp.yourName | Your name | اسمك |
| mp.nameNote | Other players see this name. | يرى اللاعبون الآخرون هذا الاسم. |
| mp.continue | Continue | متابعة |
| mp.creating | Creating the room… | جارٍ إنشاء الغرفة… |
| mp.roomTitle | Room {code} | الغرفة {code} |
| mp.shareNote | Send this code or link to your friends. | أرسل هذا الرمز أو الرابط إلى أصدقائك. |
| mp.copyLink | Copy link | نسخ الرابط |
| mp.share | Share | مشاركة |
| mp.pos0 | Bottom | أسفل |
| mp.pos1 | Right | يمين |
| mp.pos2 | Across | مقابل |
| mp.pos3 | Left | يسار |
| mp.you | You | أنت |
| mp.hostTag | host | المضيف |
| mp.awayTag | offline | غير متصل |
| mp.botDesc | Computer, {level}, {style} | الكمبيوتر، {level}، {style} |
| mp.sitHere | Sit here | اجلس هنا |
| mp.stand | Stand up | قم من المقعد |
| mp.start | Start the game | ابدأ اللعبة |
| mp.startNote | Empty seats are played by the computer. | يلعب الكمبيوتر في المقاعد الفارغة. |
| mp.leave | Leave the room | غادر الغرفة |
| mp.room | Room | الغرفة |
| mp.timer | Time per move | الوقت لكل حركة |
| mp.timerOff | No limit | بلا حد |
| mp.seconds | {n} seconds | {n} ثانية |
| mp.timeLeft | {n} s left | باقي {n} ث |
| mp.asks | {name} wants to join. | {name} يريد الانضمام. |
| mp.acceptAt | Accept: {pos} | اقبل: {pos} |
| mp.decline | Decline | ارفض |
| mp.backSolo | Play on my own | العب وحدي |
| mp.joinTitle | Join a room | انضم إلى غرفة |
| mp.join | Join | انضم |
| mp.codeLabel | Room code | رمز الغرفة |
| mp.rematch | Play again | العب مجددًا |
| mp.waitRematch | Waiting for the host to start a new game. | بانتظار أن يبدأ المضيف لعبة جديدة. |
| mp.yes | Yes | نعم |
| mp.no | No | لا |

`mp.badCode` keeps the Latin example in both languages, so add `'mp.badCode'` to `LATIN_OK` in `tests/i18n.js` with a comment that a room code is Latin letters.

`tests/i18n.js`: add `'mp.js', 'mp-ui.js'` to `sources`; add `mp` to the prefix group in the "mentioned" regex: `/['"`]((?:c|pk|lk|tb|fh|stats|mp)\.[\w.]+)['"`]/g`; exclude `mp.js` and `mp-ui.js` from the review-findings CSS loop (`if (!['index.html', 'stats.js', 'mp.js', 'mp-ui.js'].includes(f))`).

- [ ] **Step 4: Run the tests**

Run: `node tests/mp_names.js && node tests/i18n.js`
Expected: `mp_names: all passed`; `i18n.js` passes except "defined key ... is used" for the `mp.` keys that only later tasks use. Those are used by Tasks 4 to 6; until then, keep this task's commit honest by running `i18n.js` again at the end of Task 6, where it must pass fully. Add `node tests/mp_names.js` to `deploy.yml`.

- [ ] **Step 5: Commit**

```bash
git add web/i18n.js web/text-common.js web/mp-ui.js tests/mp_names.js tests/i18n.js .github/workflows/deploy.yml
git commit -m "Show other players' names safely, and add the online texts"
```

### Task 4: The picker's Join a room

**Files:**
- Modify: `web/index.html`
- Modify: `web/sw.js` (cache `mp.js` and `mp-ui.js`)

**Interfaces:**
- Consumes: `MP.normCode`, `MP.lookup`, `MP.serverFor`, `MP.GAMES`, `MP.ONLINE`.
- Produces: `index.html` sends a player to `<page>?room=<CODE>`.

- [ ] **Step 1: Add the form**

After the games grid in `web/index.html`:

```html
  <form class="join" id="joinForm" autocomplete="off">
    <h2 data-t="mp.joinTitle">Join a room</h2>
    <div class="join-row">
      <input id="joinCode" maxlength="9" autocapitalize="characters" spellcheck="false" inputmode="latin" dir="ltr" aria-label="Room code" data-t-aria="mp.codeLabel" placeholder="KTBRM"><!-- i18n-ok -->
      <button class="btn primary" id="joinBtn" data-t="mp.join">Join</button>
    </div>
    <p class="join-msg" id="joinMsg" role="status"></p>
  </form>
```

CSS (inside the page's `<style>`):

```css
.join { margin-top: 22px; background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px; }
.join h2 { font-size: 18px; margin: 0 0 8px; }
.join-row { display: flex; gap: 8px; }
.join-row input { flex: 1; min-width: 0; font: inherit; font-size: 18px; letter-spacing: 3px; text-transform: uppercase; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); color: var(--ink); }
.join-msg { margin: 8px 0 0; min-height: 1.4em; color: var(--warn); }
```

Script: load `mp.js` after `text-common.js`, and add:

```js
// Join a room: the server says which game a code belongs to, and its page opens in online mode.
let joinKey = '';
$('joinForm').addEventListener('submit', async e => {
  e.preventDefault();
  const code = MP.normCode($('joinCode').value);
  const say = k => { joinKey = k; $('joinMsg').textContent = k ? t(k) : ''; };
  if (!code) return say('mp.badCode');
  say('');
  $('joinBtn').disabled = true;
  const r = await MP.lookup(code, { fetch: (...a) => fetch(...a), server: MP.serverFor(location.hostname) });
  $('joinBtn').disabled = false;
  if (r.err) return say(r.err);
  if (!MP.ONLINE.includes(r.game)) return say('mp.soon');
  location.replace(MP.GAMES[r.game] + '?room=' + code);
});
```

and in `relang()`: `if (joinKey) $('joinMsg').textContent = t(joinKey);`.

`web/sw.js`: add `'./mp.js', './mp-ui.js'` to `FILES`.

- [ ] **Step 2: Check it in a browser**

Start the local server and a static server (Task 7 lists the commands), open `http://localhost:8000/index.html`, type `zzzzz`: "A room code is 5 letters, like KTBRM." Type `bcdfg`: "No room has that code." In Arabic the same messages show in Arabic. `node tests/i18n.js` reports no English outside `t()` for `index.html`.

- [ ] **Step 3: Commit**

```bash
git add web/index.html web/sw.js
git commit -m "Let the picker join a room by its code"
```

### Task 5: web/mp-ui.js: name, room and late-join dialogs, and the move timer

**Files:**
- Modify: `web/mp-ui.js` (replace the placeholder comment from Task 3)

**Interfaces:**
- Consumes: `MP` (Task 2), `I18n.t` (pages), the page's CSS classes `.btn`, `.primary`, `dialog`, `fieldset`, `.row`, `.dlg-actions`, `.hint`.
- Produces (global `MPUI`):
  - `MPUI.askName(initial) -> Promise<string | null>`: a modal with one text input (maxlength 16) and Continue / Cancel; resolves the cleaned name, or null on Cancel.
  - `MPUI.init({ conn, code, link, rules, game })`: `rules` is the page's list `[{ key, label, options: [[value, labelKey], ...] }]`; the first option is the default.
  - `MPUI.lobby(m)`: redraws the room dialog from a `lobby` message; opens it while `m.phase === 'lobby'` or `m.waiting`, closes it when the game starts (unless the player opened it with `MPUI.show()`).
  - `MPUI.show()`: opens the room dialog (the page's Room button).
  - `MPUI.asks(list)`: shows the host's late-join dialog, or closes it when the list is empty.
  - `MPUI.timer(seconds)`: counts down in an element `#mpTimer` that the page provides; 0 hides it.
  - `MPUI.ended(key, onBack)`: a modal with the text for `key` (or `mp.gone` when `key` is null or undefined) and a "Play on my own" button that calls `onBack`.
  - `MPUI.relang()`: redraws every open dialog after a language switch.
  - `MPUI.onLeave`: set by the page; called when the player taps Leave the room.

- [ ] **Step 1: Write `web/mp-ui.js`**

```js
// Online play: the dialogs every game page shares. Built with createElement and textContent only, so no
// text from other players can ever become markup.
(function (root) {
  'use strict';
  const t = (k, p) => root.I18n.t(k, p);
  const STYLE_KEYS = ['steady', 'bold', 'cautious', 'backer', 'spoiler']; // engine style ids 0 to 4
  // i18n-keys: c.style.steady.name c.style.bold.name c.style.cautious.name c.style.backer.name c.style.spoiler.name c.easy c.normal c.hard mp.pos0 mp.pos1 mp.pos2 mp.pos3
  const el = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'text') e.textContent = v;
      else if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
      else if (k in e) e[k] = v;
      else e.setAttribute(k, v);
    }
    for (const kid of kids) if (kid) e.append(kid);
    return e;
  };
  const button = (key, fn, primary, params) => el('button', { type: 'button', className: 'btn' + (primary ? ' primary' : ''), text: t(key, params), on: { click: fn } });
  const dialog = () => { const d = el('dialog', { className: 'mp-dlg' }); document.body.append(d); return d; };
  const select = (opts, value, onChange) => {
    const s = el('select', { on: { change: () => onChange(s.selectedIndex) } });
    opts.forEach(([v, label], i) => { s.append(el('option', { value: String(i), text: label })); if (v === value) s.selectedIndex = i; });
    return s;
  };

  const U = { conn: null, code: '', link: '', rules: [], lobbyMsg: null, asked: [], userOpened: false, endKey: undefined, onLeave: () => {} };
  let dRoom = null, dAsks = null, dEnd = null, dName = null, tick = null;

  U.askName = initial => new Promise(resolve => {
    if (!dName) dName = dialog();
    const input = el('input', { maxLength: 16, value: initial || '', autocomplete: 'nickname', className: 'mp-name' });
    const msg = el('p', { className: 'hint' });
    const done = v => { dName.close(); resolve(v); };
    const ok = () => { const n = root.MP.cleanName(input.value); if (!n) { msg.textContent = t('mp.badName'); return; } done(n); };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    dName.replaceChildren(el('h3', { text: t('mp.yourName') }), input, el('p', { className: 'hint', text: t('mp.nameNote') }), msg,
      el('div', { className: 'dlg-actions' }, button('c.cancel', () => done(null)), button('mp.continue', ok, true)));
    dName.oncancel = e => { e.preventDefault(); done(null); };
    dName.showModal();
    input.focus();
  });

  U.init = o => { Object.assign(U, o); if (!dRoom) { dRoom = dialog(); dRoom.addEventListener('close', () => { U.userOpened = false; }); } };

  function drawRoom() {
    const m = U.lobbyMsg;
    if (!m || !dRoom) return;
    const lobby = m.phase === 'lobby', host = m.host && lobby;
    const parts = [el('h3', { text: t('mp.roomTitle', { code: U.code }) })];
    if (lobby) {
      const link = el('input', { value: U.link, readOnly: true, className: 'mp-link', dir: 'ltr' });
      const copy = button('mp.copyLink', async () => {
        try { await navigator.clipboard.writeText(U.link); copy.textContent = t('c.copied'); } catch (e) { link.select(); }
      });
      const row = el('div', { className: 'row mp-share' }, link, copy);
      if (navigator.share) row.append(button('mp.share', () => navigator.share({ url: U.link }).catch(() => {})));
      parts.push(el('p', { className: 'hint', text: t('mp.shareNote') }), row);
    }
    if (m.waiting) parts.push(el('p', { className: 'mp-wait', text: t('mp.waitHost') }));
    // Seats, in the page's order: bottom, right, across, left.
    const list = el('div', { className: 'mp-seats' });
    m.seats.forEach((s, i) => {
      const who = el('span', { className: 'mp-who' });
      if (s.name !== null) {
        who.append(el('b', { text: i === 0 && m.seated ? t('mp.you') : s.name }));
        if (s.host) who.append(' ', el('span', { className: 'chip', text: t('mp.hostTag') }));
        if (!s.connected) who.append(' ', el('span', { className: 'chip away', text: t('mp.awayTag') }));
      } else if (host) {
        const b = m.bots[i];
        who.append(select(root.MP.LEVELS.map(l => [l, t('c.' + l)]), b.level, k => setup({ bot: [i, { level: root.MP.LEVELS[k], style: b.style }] })),
          select(STYLE_KEYS.map((k, id) => [id, t('c.style.' + k + '.name')]), b.style, k => setup({ bot: [i, { level: b.level, style: k }] })));
      } else {
        const b = s.bot || m.bots[i];
        who.append(t('mp.botDesc', { level: t('c.' + b.level), style: t('c.style.' + STYLE_KEYS[b.style] + '.name') }));
      }
      const row = el('div', { className: 'mp-seat' }, el('span', { className: 'mp-pos', text: t('mp.pos' + i) }), who);
      if (lobby && s.name === null && !m.waiting) row.append(button('mp.sitHere', () => U.conn.send({ t: 'sit', seat: i })));
      list.append(row);
    });
    parts.push(list);
    // Rules and the timer: the host changes them, everyone else reads them.
    const rules = el('fieldset', {}, el('legend', { text: t('c.rules') }));
    for (const f of U.rules) {
      const v = Object.hasOwn(m.rules, f.key) ? m.rules[f.key] : f.options[0][0];
      const opt = f.options.find(o => o[0] === v) || f.options[0];
      rules.append(el('div', { className: 'row' }, el('span', { text: t(f.label) }),
        host ? select(f.options.map(([val, k]) => [val, t(k)]), v, k => setup({ rule: [f.key, f.options[k][0]] })) : el('b', { text: t(opt[1]) })));
    }
    const timers = root.MP.TIMERS.map(s => [s, s ? t('mp.seconds', { n: s }) : t('mp.timerOff')]);
    rules.append(el('div', { className: 'row' }, el('span', { text: t('mp.timer') }),
      host ? select(timers, m.timer, k => setup({ timer: root.MP.TIMERS[k] })) : el('b', { text: timers.find(x => x[0] === m.timer)[1] })));
    parts.push(rules);
    const acts = el('div', { className: 'dlg-actions' });
    acts.append(button('mp.leave', () => { U.conn.leave(); U.onLeave(); }));
    if (lobby && m.seated) acts.append(button('mp.stand', () => U.conn.send({ t: 'stand' })));
    if (host) {
      const start = button('mp.start', () => U.conn.send({ t: 'start' }), true);
      start.disabled = !m.seated;
      acts.append(start);
      parts.push(el('p', { className: 'hint', text: t(m.seated ? 'mp.startNote' : 'mp.sitFirst') }));
    }
    if (!lobby) acts.append(button('c.close', () => dRoom.close(), true));
    parts.push(acts);
    dRoom.replaceChildren(...parts);
    dRoom.oncancel = e => { if (lobby) e.preventDefault(); };
  }
  // The host's changes go out whole: the server keeps the last setup.
  function setup(ch) {
    const m = U.lobbyMsg, rules = { ...m.rules }, bots = m.seats.map((s, i) => (s.name === null ? { ...m.bots[i] } : null));
    let timer = m.timer;
    if (ch.rule) rules[ch.rule[0]] = ch.rule[1];
    if (ch.bot) bots[ch.bot[0]] = ch.bot[1];
    if (ch.timer !== undefined) timer = ch.timer;
    U.conn.send({ t: 'setup', rules, bots, timer });
  }

  U.lobby = m => {
    U.lobbyMsg = m;
    drawRoom();
    const want = m.phase === 'lobby' || m.waiting || U.userOpened;
    if (want && !dRoom.open && !(dEnd && dEnd.open)) dRoom.showModal();
    if (!want && dRoom.open) dRoom.close();
  };
  U.show = () => { if (!U.lobbyMsg) return; U.userOpened = true; drawRoom(); if (!dRoom.open) dRoom.showModal(); };

  U.asks = list => {
    U.asked = list;
    if (!dAsks) dAsks = dialog();
    if (!list.length) { if (dAsks.open) dAsks.close(); return; }
    dAsks.replaceChildren(...list.map(a => el('div', { className: 'mp-ask' }, el('p', { text: t('mp.asks', { name: a.name }) }),
      el('div', { className: 'dlg-actions' }, button('mp.decline', () => U.conn.send({ t: 'refuse', id: a.id })),
        ...a.seats.map(s => button('mp.acceptAt', () => U.conn.send({ t: 'admit', id: a.id, seat: s }), true, { pos: t('mp.pos' + s) }))))));
    dAsks.oncancel = e => e.preventDefault();
    if (!dAsks.open) dAsks.showModal();
  };

  U.timer = seconds => {
    const box = document.getElementById('mpTimer');
    if (tick) { clearInterval(tick); tick = null; }
    if (!box) return;
    if (!seconds) { box.hidden = true; return; }
    const end = Date.now() + seconds * 1000;
    const draw = () => {
      const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      box.textContent = t('mp.timeLeft', { n: left });
      box.classList.toggle('low', left <= 10);
      if (!left && tick) { clearInterval(tick); tick = null; }
    };
    box.hidden = false;
    draw();
    tick = setInterval(draw, 250);
  };

  U.ended = (key, onBack) => {
    U.endKey = key;
    U.onBack = onBack;
    for (const d of [dRoom, dAsks, dName]) if (d && d.open) d.close();
    if (!dEnd) dEnd = dialog();
    dEnd.replaceChildren(el('p', { text: t(key || 'mp.gone') }), el('div', { className: 'dlg-actions' }, button('mp.backSolo', () => onBack(), true)));
    dEnd.oncancel = e => e.preventDefault();
    if (!dEnd.open) dEnd.showModal();
  };

  U.relang = () => {
    drawRoom();
    if (U.asked.length) U.asks(U.asked);
    if (dEnd && dEnd.open) U.ended(U.endKey, U.onBack);
  };

  root.MPUI = U;
})(this);
```

Note on `mp.timeLeft` and `MPUI.timer`: the count starts when the page sees that the move is yours, so it can run a second or two behind the server's clock; when it reaches 0 the server's bot plays the move.

- [ ] **Step 2: Run the static checks**

Run: `node tests/mp_names.js && node tests/i18n.js 2>&1 | tail -5`
Expected: `mp_names: all passed`; `i18n.js` shows no "English outside t()" for `mp-ui.js` (unused-key failures for keys Task 6 uses may remain).

- [ ] **Step 3: Commit**

```bash
git add web/mp-ui.js
git commit -m "Add the shared online dialogs: name, room, late joiners and the move timer"
```

### Task 6: Online mode in the Tarneeb page

**Files:**
- Modify: `web/tarneeb.html`

**Interfaces:**
- Consumes: `MP` (Task 2), `MPUI` (Task 5), `I18n.setNames` / `I18n.seatName` (Task 3), server messages with `lobby.seated` and `view.V.dealer` (Task 1).
- Produces: `tarneeb.html?room=<CODE>` plays online; Settings has "Play with friends".

- [ ] **Step 1: Markup and CSS**

- Load `<script src="mp.js"></script>` and `<script src="mp-ui.js"></script>` after `stats.js`.
- Give the coach panel `id="coachPanel"`.
- Add `<div class="mp-timer" id="mpTimer" hidden></div>` right after `<div class="status" id="status"></div>`.
- In the settings dialog, a fieldset before Display:

```html
    <fieldset class="solo-only">
      <legend data-t="mp.playFriends">Play with friends</legend>
      <small class="hint" data-t="mp.playFriendsDesc">Creates a room online. Friends join with its code or link.</small>
      <div class="row"><button type="button" class="btn" id="btnFriends" data-t="mp.playFriends">Play with friends</button></div>
    </fieldset>
```

and add `class="solo-only"` to the Rules and Computer players fieldsets, the `claimEnd` label and the Start new game button.
- CSS:

```css
.online .solo-only, .online #coachPanel, .online #btnUndo, .online #btnReplay, .online #btnHandUndo, .online #btnHandReplay, .online #btnHintM, .online .coach-msg { display: none !important; }
.mp-timer { font-weight: 600; color: var(--table-ink); }
.mp-timer.low { color: var(--glow); }
.mp-dlg { max-width: 440px; }
.mp-seats { display: grid; gap: 6px; margin: 10px 0; }
.mp-seat { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.mp-pos { min-width: 64px; color: var(--muted); }
.mp-who { flex: 1; unicode-bidi: plaintext; }
.mp-share input { flex: 1; min-width: 0; }
.mp-wait { font-weight: 600; }
.chip.away { opacity: .7; }
```

- [ ] **Step 2: Online state and boot**

Near `S`, add:

```js
// ---------- Online play ----------
// M.on: this page plays a room on the server. V then comes from the server's view (already turned so you
// are seat 0), moves are sent instead of played, and the engine only replays finished hands for the review.
const M = { on: false, code: null, conn: null, lobby: null, host: false, events: [], queue: Promise.resolve(), record: null, recordKey: '', turnKey: '' };
const STYLE_KEYS = Object.keys(STYLES); // in engine id order, 0 to 4
// The rules the host can set, with the settings dialog's labels; the first option is the default.
const TB_RULES = [
  { key: 'scoring', label: 'tb.scoring', options: [[0, 'tb.scoreBid'], [1, 'tb.scoreTricks']] },
  { key: 'kaboot', label: 'tb.kaboot', options: [[true, 'mp.yes'], [false, 'mp.no']] },
  { key: 'suitLimit', label: 'tb.suitLimit', options: [[true, 'mp.yes'], [false, 'mp.no']] },
  { key: 'target', label: 'c.gameTo', options: [[41, 'c.n41'], [31, 'c.n31']] },
  { key: 'shuffle', label: 'tb.dealing', options: [[0, 'tb.shuffleFull'], [6, 'tb.shuffle6'], [2, 'tb.shuffle2']] },
];
```

`c.n41` / `c.n31` do not exist: add `'mp.n41': { en: '41', ar: '41' }` and `'mp.n31': { en: '31', ar: '31' }` to the table in this task and use those keys.

Change `const name = s => t('c.seat' + s);` to `const name = s => I18n.seatName(s);`.

`onEngineMessage`: `if (!M.on) V = view;` (online, `V` belongs to the server).

`boot()`: replace the final `newGame();` with:

```js
  const room = new URLSearchParams(location.search).get('room');
  if (room !== null) { const code = MP.normCode(room); if (code) { startOnline(code); return; } setMsg(E('mp.badCode'), true); }
  newGame();
```

Add, in a new section:

```js
const backSolo = () => location.replace('tarneeb.html');
async function startOnline(code) {
  M.on = true;
  M.code = code;
  document.body.classList.add('online');
  S.rules = { difficulty: 'normal', scoring: 0, kaboot: true, suitLimit: true, target: 41, shuffle: 0, styles: NO_STYLES.slice() };
  S.phase = 'lobby';
  $('btnNew').textContent = t('mp.room');
  $('btnNew').onclick = () => MPUI.show();
  const nm = await MPUI.askName(MP.loadName(localStorage));
  if (!nm) return backSolo();
  MP.saveName(localStorage, nm);
  M.conn = new MP.Connection({
    code, game: GAME, name: nm, server: MP.serverFor(location.hostname), WebSocket, storage: localStorage, fetch: (...a) => fetch(...a),
    timers: { set: (ms, fn) => setTimeout(fn, ms), clear: id => clearTimeout(id), now: () => Date.now() },
    onMessage: m => { M.queue = M.queue.then(() => onlineMessage(m)).catch(e => console.error('online', e)); },
    onState: (s, k) => {
      if (s === 'reconnecting') setMsg(E('mp.reconnecting'));
      if (s === 'open') setMsg('');
      if (s === 'stopped' && k !== null) MPUI.ended(k, backSolo);
    },
  });
  MPUI.init({ conn: M.conn, code, game: GAME, rules: TB_RULES, link: location.origin + location.pathname + '?room=' + code });
  MPUI.onLeave = backSolo;
  document.addEventListener('visibilitychange', () => { if (!document.hidden) M.conn.wake(); });
  M.conn.start();
}

async function createOnline() {
  $('dlgSettings').close('cancel');
  const nm = await MPUI.askName(MP.loadName(localStorage));
  if (!nm) return;
  MP.saveName(localStorage, nm);
  setMsg(E('mp.creating'));
  const r = await MP.createRoom(GAME, { fetch: (...a) => fetch(...a), server: MP.serverFor(location.hostname) });
  if (r.err) { setMsg(E(r.err), true); return; }
  location.replace('tarneeb.html?room=' + r.code);
}
```

In `wire()`: `$('btnFriends').onclick = createOnline;` and make `$('btnNew').onclick` keep its solo behaviour only when `!M.on` (startOnline replaces it).

- [ ] **Step 3: Handle server messages**

```js
async function onlineMessage(m) {
  if (m.t === 'lobby') return onlineLobby(m);
  if (m.t === 'event') { M.events.push(m); return; }
  if (m.t === 'view') return onlineView(m.V);
  if (m.t === 'handOver') return onlineHandOver(m);
  if (m.t === 'asks') return MPUI.asks(m.list);
  if (m.t === 'notice') { setMsg(E(m.k, m.p.name !== undefined ? { name: m.p.name } : {})); return; }
  if (m.t === 'error') { S.busy = false; setMsg(E(m.k), true); render(); }
}

function onlineLobby(m) {
  M.lobby = m;
  M.host = m.host;
  // Seat 0 is you only when you are seated; a watcher sees the seat they will take, or seat 0.
  I18n.setNames(m.seats.map((s, i) => (i === 0 && m.seated ? null : s.name)));
  S.rules = { ...S.rules, ...m.rules, styles: m.seats.map((s, i) => (i && s.name === null && s.bot ? STYLE_KEYS[s.bot.style] : 'steady')) };
  if (m.scores) S.totals = m.scores.slice();
  if (m.phase === 'lobby') S.phase = 'lobby';
  MPUI.lobby(m);
  if (V) render(); else drawTexts();
}

const myTurnOnline = () => !!V && V.hand.length > 0 && ((V.phase === 0 && V.bidTurn === 0) || (V.phase === 1 && V.contract.bidder === 0) || (V.phase === 2 && V.turn === 0));
function onlinePhase() {
  S.phase = V.phase === 0 ? 'bid' : V.phase === 1 ? (V.contract.bidder === 0 && V.hand.length ? 'trump' : 'waitTrump') : V.phase === 2 ? 'play' : V.phase === 3 ? 'handEnd' : 'thrown';
}
function onlineTimer() {
  const key = myTurnOnline() ? `${V.phase}:${V.bids.join(',')}:${V.tricksDone * 4 + V.trick.length}` : '';
  if (key === M.turnKey) return;
  M.turnKey = key;
  MPUI.timer(key && M.lobby ? M.lobby.timer : 0);
}

async function onlineView(nv) {
  const old = V, events = M.events;
  M.events = [];
  const fresh = nv.phase === 0 && nv.bids.every(b => b === 0) && nv.counts.every(n => n === 13 || n === 0);
  if (fresh && (!old || old.phase !== 0 || old.bids.some(b => b !== 0))) { // a new deal
    S.log = []; S.shownTrick = null; S.raised = null; S.bidSuit = null; S.gameOver = null; M.record = null;
    if ($('dlgHand').open) $('dlgHand').close();
    S.handNo++;
  }
  const play = events.find(e => e.move.play !== undefined);
  const from = play ? sourceRect(play.seat, play.move.play) : null;
  for (const e of events) {
    const { seat, move } = e;
    if (move.bid !== undefined) S.log.push(move.bid === 0 ? E('tb.passes', {}, { s: seat }) : seat === 0 && move.suit !== undefined ? E('tb.bidsSuit.you', { b: move.bid, color: move.suit }) : E('tb.bids', { b: move.bid }, { s: seat }));
  }
  V = nv;
  S.dealer = V.dealer;
  S.busy = false;
  onlinePhase();
  if (events.some(e => e.move.trump !== undefined) || (old && old.phase < 2 && V.phase === 2)) S.log.push(E('tb.wonBid', { b: V.contract.bid, color: V.contract.trump }, { s: V.contract.bidder }));
  if (play && old && V.tricksDone > old.tricksDone) {
    const cards = V.lastTrick.slice(), leader = V.lastLeader, r = trickWinner(cards, leader, V.contract.trump);
    S.shownTrick = { cards, leader, winner: r };
    S.log.push({ parts: [E('c.led', { n: V.tricksDone, card: cards[0] }, { s: leader }), E('c.took', {}, { s: r })] });
    render(E('c.takes', {}, { s: r }));
    await flyIn(play.seat, from);
    await sleep(1000 * pace());
    await sweepTo(r);
    S.shownTrick = null;
    render(myTurnOnline() ? E('c.yourTurn') : '');
  } else {
    render(myTurnOnline() ? E(V.phase === 0 ? 'tb.yourBid' : V.phase === 1 ? 'tb.chooseTrumps' : 'c.yourTurn') : '');
    if (play) await flyIn(play.seat, from);
  }
  onlineTimer();
  maybeAutoPlay();
}
```

`trickWinner` is a function declaration in the review section, so it is available here.

- [ ] **Step 4: Send moves instead of playing them**

`humanBid(b)`: after `if (b && s === null) return;` insert:

```js
  if (M.on) {
    const sent = M.conn.send({ t: 'move', m: b && S.rules.suitLimit ? { bid: b, suit: s } : { bid: b } });
    if (!sent) { setMsg(E('mp.reconnecting'), true); return; }
    S.busy = true; S.bidSuit = null; render();
    return;
  }
```

`chooseTrump(s)`: after the guard: `if (M.on) { if (M.conn.send({ t: 'move', m: { trump: s } })) { S.busy = true; render(); } return; }`

`humanPlay(card)`: after the guard: `if (M.on) { S.raised = null; if (M.conn.send({ t: 'move', m: { play: card } })) { S.busy = true; setMsg(''); render(); } else setMsg(E('mp.reconnecting'), true); return; }`

`render()`: bidding panel condition: `const myBid = S.phase === 'bid' && V.phase === 0 && V.bidTurn === 0 && !S.busy && V.legalBids.length > 0;` (a watcher has no legal bids). Trump panel: `const choosing = S.phase === 'trump' && !S.busy;` already covers it since `onlinePhase` sets `'trump'` only for you.

`wantsCheck()`: first line `if (M.on) return false;`. `showHint()`: first line `if (M.on) return;`.

- [ ] **Step 5: The end of a hand**

```js
// The finished hand goes into this page's own engine, so the hand dialog, Best play, the review and Copy hand
// work as in solo play.
async function loadRecord(rec) {
  await call('set_options', S.rules.scoring, S.rules.kaboot ? 1 : 0, S.rules.suitLimit ? 1 : 0);
  const owner = new Array(52).fill(0);
  rec.dealt.forEach((h, s) => h.forEach(c => { owner[c] = s; }));
  if (!(await engOut('load_deal', owner, rec.dealer))) return false;
  for (let i = 0; i < rec.bids.length; i++) if (!(await call('make_bid', rec.bids[i][0], rec.bids[i][1], rec.suits[i] >= 0 ? rec.suits[i] : 0))) return false;
  if ((await call('get_phase')) === 1 && !(await call('set_trump', rec.contract.trump))) return false;
  for (const c of rec.play) if ((await call('play', c)) === -2) return false;
  return true;
}

async function onlineHandOver(m) {
  const key = JSON.stringify(m.record);
  if (key === M.recordKey) return; // sent again after a reconnect
  M.recordKey = key;
  M.record = m.record;
  MPUI.timer(0);
  const rec = m.record, c = rec.contract, bt = c.bidder % 2;
  S.phase = 'handEnd';
  S.lastDelta = rec.delta.slice();
  S.totals = m.scores.slice();
  // i18n-keys: tb.kaboot0 tb.kaboot1 tb.reached0 tb.reached1
  S.gameOver = m.over ? { winner: m.over.winner, how: rec.kaboot >= 0 ? E('tb.kaboot' + rec.kaboot) : E('tb.reached' + m.over.winner, { n: S.rules.target }) } : null;
  S.handResult = { parts: [E(V.teamTricks[bt] >= c.bid ? 'tb.resultMade' : 'tb.resultDown', { b: c.bid, color: c.trump }, { s: c.bidder }),
    E(bt === 0 ? 'tb.weTook' : 'tb.theyTook', {}, { n: V.teamTricks[bt] }), ...(S.gameOver ? [S.gameOver.how] : [])] };
  S.bestLine = null;
  await stopBestLine();
  const loaded = await loadRecord(rec).catch(() => false);
  fillHandDialog();
  $('btnReview').disabled = !loaded;
  render('');
  if (!$('dlgHand').open && !$('dlgReview').open) $('dlgHand').showModal();
  if (loaded) computeBestLine();
}
```

`engOut(fn, out, ...args)`: like `eng`, but posts `{ id, fn, args, out }` (the worker already writes `out` to OUT before the call); returns `.r`.

`fillHandDialog()`: online, the Next button says `c.nextHand`, or on a finished game `mp.rematch` for the host and `mp.waitRematch` (disabled) for the others:

```js
  const b = $('btnNext');
  if (M.on && S.gameOver) { b.textContent = t(M.host ? 'mp.rematch' : 'mp.waitRematch'); b.disabled = !M.host; }
  else { b.textContent = t(S.gameOver ? 'c.newGame' : 'c.nextHand'); b.disabled = false; }
```

`btnNext.onclick`: `$('dlgHand').close(); if (M.on) { M.conn.send(S.gameOver ? { t: 'rematch' } : { t: 'next' }); return; }` before the solo lines.

`openReview()`: `R.bidder = ...` line becomes `const c = M.on && M.record ? M.record.contract : V.contract; R.bidder = c.bidder; R.bid = c.bid; R.trump = c.trump; R.leader = R.bidder;`.

`renderHandTable()`: uses `V.teamTricks`; online after a new deal has begun under an open dialog it would show 0s, so read tricks from the engine instead when online: keep `V.teamTricks` but capture them at hand over: `M.tricks = V.teamTricks.slice()` in `onlineHandOver`, and in `renderHandTable` use `const tt = M.on && M.tricks ? M.tricks : V.teamTricks;`.

`handTextNow()`: online, `scores: M.on ? S.totals.map((x, i) => x - S.lastDelta[i]) : start ? start.totals : S.totals`, `dealer: M.on && M.record ? M.record.dealer : (S.dealer + 3) % 4`, `level: M.on ? 'normal' : S.rules.difficulty`.

`endHand`, `recordStats`, `runBots`, `runBidding`: unchanged and never reached online.

`relang()`: add `if (M.on) MPUI.relang();`.

- [ ] **Step 6: Run the checks**

Run: `node tests/i18n.js && node tests/mp_names.js && node tests/mp_client.js`
Expected: all pass, with every `mp.` key used.

- [ ] **Step 7: Commit**

```bash
git add web/tarneeb.html web/text-common.js
git commit -m "Play Tarneeb online: rooms, the lobby, server views and moves, and the review of online hands"
```

### Task 7: Check it end to end, document, deploy with Ali's OK

**Files:**
- Modify: `CLAUDE.md` (Repository layout: `web/mp.js`, `web/mp-ui.js`; Tests line: `mp_client.js`, `mp_names.js`; the Multiplayer server section: heartbeat, `--var DEV:1`; a short Online play section for the page; Roadmap)
- Modify: `docs/superpowers/specs/2026-11-29-multiplayer-design.md` (Protocol: `ping`/`pong`, `lobby.seated`; Security: markup characters stripped, dev origins only on `wrangler dev`)

- [ ] **Step 1: Run the whole suite**

Run every test in the CLAUDE.md Tests line plus `tests/mp_client.js` and `tests/mp_names.js`.
Expected: all pass.

- [ ] **Step 2: Play it locally in two browsers**

Start the Worker and a static server:

```bash
WRANGLER_SEND_METRICS=false ~/.local/share/halalcards-wrangler/node_modules/.bin/wrangler dev --config server/wrangler.json --ip 127.0.0.1 --port 8787 --var DEV:1
```

```bash
python3 -m http.server 8000 --bind 127.0.0.1 --directory web
```

(`localhost:8000` and `127.0.0.1:8000` are different origins with separate storage, so they act as two devices.) In the in-app browser:
1. `http://localhost:8000/tarneeb.html` → Settings → Play with friends → name "Ali" → room dialog with code and link; sit at Bottom; set one bot to Hard and Bold, target 31, timer 30 s.
2. Second tab: `http://127.0.0.1:8000/index.html` → Join a room with the code typed in lower case → name `<b>Badr</b>` → shown as `bBadr/b` everywhere; sit at Across.
3. Start; play a hand from both tabs: bids, trumps, cards fly in, tricks sweep, the log names Badr, the move timer counts down.
4. Hand dialog: Best play fills in, Review steps through the hand, Copy hand works; Next hand in both tabs starts the next deal.
5. Switch one tab to Arabic mid-hand: everything redraws, names read correctly.
6. Kill the Worker for 10 seconds, restart it: both tabs show Reconnecting… and come back to their seats.
7. Host leaves: the other becomes host. Leave the last player: the room ends.

Expected: no console errors (`read_console_messages`), every step as described.

- [ ] **Step 3: Update the docs and commit**

```bash
git add CLAUDE.md docs/superpowers/specs/2026-11-29-multiplayer-design.md
git commit -m "Document online Tarneeb"
```

- [ ] **Step 4: Stop and ask Ali**

Ask Ali (one question at a time): redeploy the server (VERSION 2: pages that are already published do not use the server, so nothing breaks), then run `node scripts/mp_smoke.js https://halalcards-rooms.houma.workers.dev`; then push `main`, which publishes the pages to GitHub Pages. Then a manual test on two or three phones over mobile data, in English and Arabic, before telling friends.
