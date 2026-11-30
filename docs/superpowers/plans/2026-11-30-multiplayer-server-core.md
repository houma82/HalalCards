# Multiplayer Server Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A game-agnostic multiplayer Room plus the Tarneeb game module, with the protocol checks, security limits, lifecycle rules and storage the spec describes, all tested in Node with the real wasm.

**Architecture:** `server/room.js` holds seats, host, lobby, timers, scores and storage and knows no game rules; `server/games/tarneeb.js` wraps `web/tarneeb.wasm` behind the game contract; `server/protocol.js` checks every client message before the Room sees it. The Room talks to its host only through injected `store`, `clock`, `random` and `instantiate`, so the tests drive it with fakes and a later Cloudflare adapter drives it for real.

**Tech Stack:** Plain JavaScript (CommonJS, `'use strict'`), Node 20 built-ins, WebAssembly. No packages.

**Spec:** `docs/superpowers/specs/2026-11-29-multiplayer-design.md`

This is the first of four plans. Later plans, written after this one lands: (2) the 400 and Leekha modules with Leekha's new pre-pass export; (3) the Cloudflare adapter, the per-IP rate-limit object and the on-Cloudflare check of step 0 (needs Ali's account and an approved `wrangler`); (4) `web/mp.js`, the pages, the CSP, the picker's Join a room and Online statistics.

## Global Constraints

- No packages: server code and tests use only Node 20 built-ins. Never run `npm install` or edit a manifest or lockfile.
- Server code (`server/`) uses only what Cloudflare Workers also has: `crypto.getRandomValues`, `crypto.subtle`, `TextEncoder`, `JSON`, `WebAssembly`. No `fs`, `Buffer`, `process` or timers in `server/` (the Room gets time and timers from `clock`). Tests may use `fs`.
- Limits, verbatim from the spec: 2 KB per message; 10 messages a second per connection, closing the connection above 30; at most 8 connections per room; names 1 to 16 characters; seat hold 60 seconds; idle deletion after 30 minutes; next-hand wait 30 seconds; turn timer off, 30 s, 60 s or 2 min; codes are 5 letters from 20 consonants; tokens are 128 random bits and only their SHA-256 hashes are stored.
- Allowed WebSocket origins: `https://houma82.github.io`, plus `http://localhost` and `http://127.0.0.1` with any port.
- Message text goes out as keys with the prefix `mp.` and a params object, never as English sentences.
- Logs hold no names, tokens or cards.
- Writing: no em or en dashes anywhere (code, comments, commits); comments only for a non-obvious why.
- Commits: author `houma82 <362426530+houma82@users.noreply.github.com>` (the repo's local config already sets it; check with `git config user.email`), message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Commit on `main`; never push.
- Leave the untracked file named `orker = new Worker('engine-worker.js');,+22p` alone.
- Build the engines first if `web/tarneeb.wasm` is missing: `sh scripts/build.sh`.

## Review Focus

1. A message on a connection the room already replaced (the old device after a takeover) must be ignored, never applied: pinned in Task 4's one-device test.
2. A bot timer that fires after the dropped player came back must not play their card: pinned in Task 4's drop test (return within the hold, then time passes, the seat still waits for them).
3. `next` from a waiting spectator, or twice from one player, must not start a hand early: pinned in Task 4's late-join test.
4. A token whose person has left is a stranger: rejoining with it after Leave makes a new late joiner, not the old seat: pinned in Task 4's host-succession test.
5. Late-join prompts follow the host role: when the host drops, the new host gets the open requests: pinned in Task 4's host-succession test.

---

### Task 1: Seat turning, ids and the message checker

**Files:**
- Create: `server/turn.js`, `server/ids.js`, `server/protocol.js`
- Test: `tests/mp_protocol.js`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `turn.js`: `seat(s, p)` (engine seat to the receiver's turned seat, -1 stays -1), `unseat(t, p)` (back), `seats(arr, p)` (per-seat array, receiver first), `teams(arr, p)` (per-team array, receiver's team first), `team(t, p)`.
  - `ids.js`: `newCode(random) -> string`, `newToken(random) -> string` (32 hex), `async hashToken(token) -> string` (64 hex), `randomBytes(n) -> Uint8Array`, `CODE_RE`, `TOKEN_RE`. `random(n)` everywhere means a function returning n random bytes.
  - `protocol.js`: `VERSION` (1), `LIMITS`, `TIMERS`, `LEVELS`, `allowedOrigin(origin) -> bool`, `parseClient(text) -> object|null`, `checkRules(schema, rules) -> object|null`, `cleanName(s) -> string|null`.

- [ ] **Step 1: Write the failing test**

Create `tests/mp_protocol.js`:

```js
'use strict';
// The multiplayer server's building blocks: seat turning, room codes and tokens, names, rules and the message checker.
const assert = require('assert');
const T = require('../server/turn.js');
const ids = require('../server/ids.js');
const P = require('../server/protocol.js');

// Turning: each player sees themselves at seat 0.
assert.deepStrictEqual([0, 1, 2, 3].map(s => T.seat(s, 1)), [3, 0, 1, 2]);
for (let p = 0; p < 4; p++) for (let s = 0; s < 4; s++) assert.strictEqual(T.unseat(T.seat(s, p), p), s);
assert.strictEqual(T.seat(-1, 2), -1);
assert.deepStrictEqual(T.seats(['a', 'b', 'c', 'd'], 1), ['b', 'c', 'd', 'a']);
assert.deepStrictEqual(T.teams([5, 9], 1), [9, 5]);
assert.deepStrictEqual(T.teams([5, 9], 2), [5, 9]);
assert.strictEqual(T.team(0, 1), 1);
assert.strictEqual(T.team(1, 3), 0);
assert.strictEqual(T.team(-1, 1), -1);

// Names: plain text only, invisible and direction-changing characters removed, at most 16 characters.
assert.strictEqual(P.cleanName('  Rami  '), 'Rami');
assert.strictEqual(P.cleanName('<img src=x onerror=alert(1)>'), '<img src=x onerr');
assert.strictEqual(P.cleanName('Ra‮mi\u0007'), 'Rami');
assert.strictEqual(P.cleanName('a⁦b⁩c​d﻿'), 'abcd');
assert.strictEqual(P.cleanName('a\n\tb'), 'a b');
assert.strictEqual(P.cleanName('علي'), 'علي');
assert.strictEqual(P.cleanName('😀'.repeat(20)), '😀'.repeat(16));
for (const bad of ['', '   ', '‮', '​⁠', 42, null, undefined, 'x'.repeat(201), '\ud800x'])
  assert.strictEqual(P.cleanName(bad), null, JSON.stringify(bad));

// Rules: only the game's keys, only allowed values, defaults for the rest, no prototype tricks.
const schema = { target: [41, 31], kaboot: [true, false] };
assert.deepStrictEqual(P.checkRules(schema, {}), { target: 41, kaboot: true });
assert.deepStrictEqual(P.checkRules(schema, { target: 31 }), { target: 31, kaboot: true });
assert.strictEqual(P.checkRules(schema, { target: 30 }), null);
assert.strictEqual(P.checkRules(schema, { target: '31' }), null);
assert.strictEqual(P.checkRules(schema, { other: 1 }), null);
assert.strictEqual(P.checkRules(schema, []), null);
assert.strictEqual(P.checkRules(schema, JSON.parse('{"__proto__":{"target":31}}')), null);
assert.strictEqual(({}).target, undefined);

// Origins.
for (const o of ['https://houma82.github.io', 'http://localhost', 'http://localhost:8000', 'http://127.0.0.1:5173'])
  assert.ok(P.allowedOrigin(o), o);
for (const o of ['https://houma82.github.io.evil.com', 'https://evil.github.io', 'http://houma82.github.io', 'null', '',
  undefined, 'http://localhost.evil.com', 'http://localhost:8000/x', 'https://localhost'])
  assert.ok(!P.allowedOrigin(o), String(o));

// Messages.
const ok = o => assert.ok(P.parseClient(JSON.stringify(o)), JSON.stringify(o));
const no = x => assert.strictEqual(P.parseClient(typeof x === 'string' ? x : JSON.stringify(x)), null, typeof x === 'string' ? x.slice(0, 80) : JSON.stringify(x));
ok({ t: 'hello', v: P.VERSION, name: 'Rami' });
ok({ t: 'hello', v: 1, name: 'Rami', token: 'a'.repeat(32) });
ok({ t: 'sit', seat: 3 });
for (const t of ['stand', 'start', 'next', 'rematch', 'leave']) ok({ t });
ok({ t: 'setup', rules: { target: 31 }, bots: [null, { level: 'hard', style: 4 }, null, null], timer: 60 });
ok({ t: 'move', m: { play: 37 } });
ok({ t: 'move', m: { bid: 8, suit: 2 } });
ok({ t: 'move', m: { pass: [1, 2, 3] } });
ok({ t: 'admit', id: 4, seat: 2 });
ok({ t: 'refuse', id: 4 });
for (const s of ['not json', '[]', 'null', '1', '{}', '{"t":1}']) no(s);
for (const t of ['nope', 'constructor', '__proto__', 'toString', 'hasOwnProperty']) no({ t });
no({ t: 'sit', seat: 4 });
no({ t: 'sit', seat: '1' });
no({ t: 'sit', seat: 1.5 });
no({ t: 'sit' });
no({ t: 'stand', x: 1 });
no({ t: 'hello', v: 1, name: 'R', token: 'A'.repeat(32) });
no({ t: 'hello', v: 1, name: 'R', token: 'a'.repeat(33) });
no({ t: 'hello', v: 1 });
no({ t: 'hello', v: -1, name: 'R' });
no({ t: 'setup', rules: [], bots: [null, null, null, null], timer: 0 });
no({ t: 'setup', rules: {}, bots: [null, null, null], timer: 0 });
no({ t: 'setup', rules: {}, bots: [null, null, null, { level: 'god', style: 0 }], timer: 0 });
no({ t: 'setup', rules: {}, bots: [null, null, null, { level: 'easy', style: 5 }], timer: 0 });
no({ t: 'setup', rules: {}, bots: [null, null, null, null], timer: 45 });
no({ t: 'move', m: { play: 52 } });
no({ t: 'move', m: { play: -1 } });
no({ t: 'move', m: [] });
no({ t: 'move', m: { pass: [1, 2, 3, 4] } });
no({ t: 'move', m: { a: 1, b: 2, c: 3, d: 4, e: 5 } });
no({ t: 'move', m: { play: { x: 1 } } });
no({ t: 'admit', id: 0, seat: 1 });
no({ t: 'refuse', id: 'x' });
no('{"t":"move","m":{"__proto__":{"x":1}}}');
no(JSON.stringify({ t: 'hello', v: 1, name: 'x'.repeat(3000) }));
no(JSON.stringify({ t: 'hello', v: 1, name: 'ع'.repeat(1100) })); // under 2048 characters, over 2048 bytes

(async () => {
  const codes = new Set();
  for (let i = 0; i < 1000; i++) {
    const c = ids.newCode(ids.randomBytes);
    assert.match(c, ids.CODE_RE);
    codes.add(c);
  }
  assert.ok(codes.size > 990);
  const t = ids.newToken(ids.randomBytes);
  assert.match(t, ids.TOKEN_RE);
  const h = await ids.hashToken(t);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.strictEqual(h, await ids.hashToken(t));
  assert.notStrictEqual(h, await ids.hashToken(ids.newToken(ids.randomBytes)));
  console.log('mp_protocol: all passed');
})().catch(e => { console.error(e); process.exit(1); });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node tests/mp_protocol.js`
Expected: FAIL with `Cannot find module '../server/turn.js'`

- [ ] **Step 3: Write `server/turn.js`**

```js
'use strict';
// Each player sees the table turned so they sit at seat 0. p is the receiver's engine seat.
const seat = (s, p) => (s < 0 ? s : (s - p + 4) % 4);
const unseat = (t, p) => (t + p) % 4;
const seats = (arr, p) => [0, 1, 2, 3].map(i => arr[(i + p) % 4]);
const teams = (arr, p) => [arr[p % 2], arr[(p + 1) % 2]];
const team = (t, p) => (t < 0 ? t : (t + p) % 2);
module.exports = { seat, unseat, seats, teams, team };
```

- [ ] **Step 4: Write `server/ids.js`**

```js
'use strict';
// Room codes and rejoin tokens. random(n) returns n bytes from crypto.getRandomValues.
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';
const CODE_RE = /^[BCDFGHJKLMNPQRSTVWXZ]{5}$/;
const TOKEN_RE = /^[0-9a-f]{32}$/;
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

function newCode(random) {
  let code = '';
  while (code.length < 5) for (const b of random(8)) if (b < 240 && code.length < 5) code += CODE_LETTERS[b % 20]; // 240 = 12 * 20, so no letter is likelier
  return code;
}
const newToken = random => hex(random(16));
async function hashToken(token) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
}
const randomBytes = n => crypto.getRandomValues(new Uint8Array(n));
module.exports = { newCode, newToken, hashToken, randomBytes, CODE_RE, TOKEN_RE };
```

- [ ] **Step 5: Write `server/protocol.js`**

```js
'use strict';
// Every message a client sends is checked here, strictly, before the Room looks at it.
const { TOKEN_RE } = require('./ids.js');

const VERSION = 1; // raise when pages and server stop understanding each other
const LIMITS = { bytes: 2048, perSecond: 10, closeAbove: 30, connections: 8, name: 16 };
const TIMERS = [0, 30, 60, 120];
const LEVELS = ['easy', 'normal', 'hard'];
const ORIGINS = ['https://houma82.github.io'];
const DEV_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

const allowedOrigin = o => typeof o === 'string' && (ORIGINS.includes(o) || DEV_ORIGIN.test(o));
const isInt = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
const plain = x => x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype;
const only = (o, keys) => Object.keys(o).every(k => keys.includes(k));
const bot = b => b === null || (plain(b) && only(b, ['level', 'style']) && LEVELS.includes(b.level) && isInt(b.style, 0, 4));
const moveValue = v => isInt(v, 0, 51) || (Array.isArray(v) && v.length <= 3 && v.every(x => isInt(x, 0, 51)));

const SHAPES = {
  hello: o => only(o, ['t', 'v', 'name', 'token']) && isInt(o.v, 0, 1e9) && typeof o.name === 'string' &&
    (o.token === undefined || (typeof o.token === 'string' && TOKEN_RE.test(o.token))),
  sit: o => only(o, ['t', 'seat']) && isInt(o.seat, 0, 3),
  stand: o => only(o, ['t']),
  setup: o => only(o, ['t', 'rules', 'bots', 'timer']) && plain(o.rules) && Array.isArray(o.bots) && o.bots.length === 4 &&
    o.bots.every(bot) && TIMERS.includes(o.timer),
  start: o => only(o, ['t']),
  move: o => only(o, ['t', 'm']) && plain(o.m) && Object.keys(o.m).length <= 4 && Object.values(o.m).every(moveValue),
  next: o => only(o, ['t']),
  rematch: o => only(o, ['t']),
  admit: o => only(o, ['t', 'id', 'seat']) && isInt(o.id, 1, 1e9) && isInt(o.seat, 0, 3),
  refuse: o => only(o, ['t', 'id']) && isInt(o.id, 1, 1e9),
  leave: o => only(o, ['t']),
};

function parseClient(text) {
  if (typeof text !== 'string' || text.length > LIMITS.bytes || new TextEncoder().encode(text).length > LIMITS.bytes) return null;
  let o;
  try { o = JSON.parse(text); } catch (e) { return null; }
  if (!plain(o) || typeof o.t !== 'string' || !Object.hasOwn(SHAPES, o.t)) return null;
  return SHAPES[o.t](o) ? o : null;
}

// The first value in each of the game's lists is its default.
function checkRules(schema, rules) {
  if (!plain(rules) || !Object.keys(rules).every(k => Object.hasOwn(schema, k))) return null;
  const r = {};
  for (const k of Object.keys(schema)) {
    if (!Object.hasOwn(rules, k)) r[k] = schema[k][0];
    else if (schema[k].includes(rules[k])) r[k] = rules[k];
    else return null;
  }
  return r;
}

// Control characters, zero-width marks and bidi embeddings, overrides and isolates could hide or reorder the text around a name.
const STRIP = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿]/g;
function cleanName(s) {
  if (typeof s !== 'string' || s.length > 200 || !s.isWellFormed()) return null;
  const t = s.normalize('NFC').replace(/\s+/g, ' ').replace(STRIP, '').trim();
  return Array.from(t).slice(0, LIMITS.name).join('').trim() || null;
}

module.exports = { VERSION, LIMITS, TIMERS, LEVELS, allowedOrigin, parseClient, checkRules, cleanName };
```

- [ ] **Step 6: Run test to verify it passes**

Run: `node tests/mp_protocol.js`
Expected: `mp_protocol: all passed`

- [ ] **Step 7: Commit**

```bash
git add server/turn.js server/ids.js server/protocol.js tests/mp_protocol.js
git commit -m "Add the multiplayer message checker, ids and seat turning

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: The Tarneeb game module and the contract test

**Files:**
- Create: `server/games/tarneeb.js`, `server/games/index.js`, `tests/mp_helpers.js`
- Test: `tests/mp_contract.js`

**Interfaces:**
- Consumes: `server/turn.js` from Task 1.
- Produces (the game contract every module follows; Plan 2 adds 400 and Leekha to `index.js`):
  - Module fields: `id`, `wasm` (file name in `web/`), `rules` (schema: key to list of allowed values, first is the default).
  - Module functions: `create(W, rules, seed) -> game`, `publicMove(viewer, actor, move) -> move|null` (viewer -1 for a spectator), `turnRecord(record, p)`, `turnScores(scores, p)`, `turnOver(over, p)`.
  - `game` methods: `newGame() -> { scores, carry }`; `startHand(dealer, scores, carry)`; `deal() -> int[52]` (seat holding each card); `load(dealer, deal, scores, carry) -> bool`; `phase() -> 'pass'|'bid'|'trump'|'play'|'handOver'|'thrown'`; `toAct() -> int[]`; `apply(seat, move) -> bool`; `bot(seat, level, style) -> move`; `view(seat, spectator) -> object` (turned for `seat`); `handResult(scores, carry) -> { thrown, scores, carry, nextDealer, over, record }` with `over` null or `{ winner }` (team 0 or 1, -1 a draw).
  - `tests/mp_helpers.js`: `games`, `instantiate(mod) -> Promise<exports>`, `seededRandom(seed) -> random`, `VERSION`.

- [ ] **Step 1: Write the test helpers**

Create `tests/mp_helpers.js` (Task 3 extends it):

```js
'use strict';
// Shared by the multiplayer tests.
const fs = require('fs');
const path = require('path');
const games = require('../server/games/index.js');
const P = require('../server/protocol.js');

const compiled = new Map();
async function instantiate(mod) {
  if (!compiled.has(mod.wasm)) compiled.set(mod.wasm, new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', mod.wasm))));
  return new WebAssembly.Instance(compiled.get(mod.wasm), {}).exports;
}

// Repeatable random bytes, so a failing run can be replayed.
function seededRandom(seed) {
  let x = seed >>> 0 || 1;
  return n => {
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; b[i] = x & 255; }
    return b;
  };
}

module.exports = { games, instantiate, seededRandom, VERSION: P.VERSION };
```

- [ ] **Step 2: Write the failing contract test**

Create `tests/mp_contract.js`:

```js
'use strict';
// Every game module in server/games/index.js against the game contract: shape, junk refused without effect,
// bots finish hands under every rule choice, and a deal plus its moves rebuilds the same game.
const assert = require('assert');
const H = require('./mp_helpers.js');

const JUNK = [null, [], {}, { x: 1 }, { play: -1 }, { play: 52 }, { play: 1.5 }, { play: '3' }, { bid: 99 }, { bid: '8' },
  { bid: 8, suit: 9 }, { trump: 9 }, { trump: -1 }, { pass: 'x' }, { pass: [1, 2] }, { play: 3, bid: 8 }];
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
      assert.ok(r.over === null || [-1, 0, 1].includes(r.over.winner));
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
```

- [ ] **Step 3: Run test to verify it fails**

Run: `node tests/mp_contract.js`
Expected: FAIL with `Cannot find module '../server/games/index.js'`

- [ ] **Step 4: Write `server/games/tarneeb.js`**

```js
'use strict';
// Tarneeb behind the game contract (see server/room.js): checks and applies moves, runs bots, and builds
// each player's view and the hand record. Mirrors how web/tarneeb.html drives the same engine.
const T = require('../turn.js');

const LEVELS = { easy: { sims: 10, noise: 0.35, bid: 0 }, normal: { sims: 30, noise: 0.1, bid: 7 }, hard: { sims: 300, noise: 0, bid: 7 } };
const PHASES = ['bid', 'trump', 'play', 'handOver', 'thrown'];
const isInt = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
const isMove = m => m !== null && typeof m === 'object' && !Array.isArray(m);
const keysIn = (m, keys) => Object.keys(m).every(k => keys.includes(k));

function create(W, rules, seed) {
  const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
  W.init(seed >>> 0);
  W.set_options(rules.scoring, rules.kaboot ? 1 : 0, rules.suitLimit ? 1 : 0);
  W.set_target(rules.target);
  W.set_shuffle(rules.shuffle);
  let dealer = 0;
  const bidder = () => { W.contract_info(); return out(1)[0]; };

  return {
    newGame: () => ({ scores: [0, 0], carry: null }),
    startHand(d, scores) {
      dealer = d;
      W.set_totals(scores[0], scores[1]);
      W.start_hand(d);
    },
    deal() {
      const owner = new Array(52).fill(-1);
      for (let s = 0; s < 4; s++) for (const c of out(W.dealt_list(s))) owner[c] = s;
      return owner;
    },
    load(d, deal, scores) {
      if (!Array.isArray(deal) || deal.length !== 52 || !deal.every(s => isInt(s, 0, 3))) return false;
      dealer = d;
      W.set_totals(scores[0], scores[1]);
      new Int32Array(W.memory.buffer, W.out_ptr(), 52).set(deal);
      return W.load_deal(d) === 1;
    },
    phase: () => PHASES[W.get_phase()],
    toAct() {
      const p = W.get_phase();
      return p === 0 ? [W.bid_turn()] : p === 1 ? [bidder()] : p === 2 ? [W.get_turn()] : [];
    },
    apply(seat, m) {
      if (!isInt(seat, 0, 3) || !isMove(m)) return false;
      const p = W.get_phase();
      if (p === 0) {
        if (!keysIn(m, ['bid', 'suit']) || seat !== W.bid_turn() || !(m.bid === 0 || isInt(m.bid, 7, 13))) return false;
        const needSuit = rules.suitLimit && m.bid > 0;
        if (needSuit ? !isInt(m.suit, 0, 3) : m.suit !== undefined) return false;
        return W.make_bid(seat, m.bid, needSuit ? m.suit : 0) === 1;
      }
      if (p === 1) return keysIn(m, ['trump']) && isInt(m.trump, 0, 3) && seat === bidder() && W.set_trump(m.trump) === 1;
      if (p === 2) return keysIn(m, ['play']) && isInt(m.play, 0, 51) && seat === W.get_turn() && W.play(m.play) !== -2;
      return false;
    },
    bot(seat, level, style) {
      const L = LEVELS[level] || LEVELS.normal;
      W.set_persona(seat, L.sims, L.noise);
      W.set_bidding(seat, L.bid);
      W.set_style(seat, style);
      const p = W.get_phase();
      if (p === 0) {
        const x = W.ai_bid(seat), b = x >> 2;
        return b === 0 ? { bid: 0 } : rules.suitLimit ? { bid: b, suit: x & 3 } : { bid: b };
      }
      if (p === 1) return { trump: W.ai_trump(seat) };
      return { play: W.ai_move(seat) };
    },
    view(seat, spectator) {
      const ph = W.get_phase(), turn = W.get_turn(), bt = W.bid_turn();
      W.contract_info();
      const c = out(3);
      const trick = [];
      for (let i = 0, n = W.get_trick_len(); i < n; i++) trick.push(W.get_trick_card(i));
      const counts = [0, 1, 2, 3].map(i => W.hand_list((i + seat) % 4));
      return {
        phase: ph, turn: T.seat(turn, seat), bidTurn: T.seat(bt, seat), leader: T.seat(W.get_leader(), seat), tricksDone: W.get_tricks_done(),
        contract: { bidder: T.seat(c[0], seat), bid: c[1], trump: c[2] },
        bids: T.seats([0, 1, 2, 3].map(s => W.get_bid(s)), seat),
        teamTricks: T.teams([W.team_tricks(0), W.team_tricks(1)], seat),
        trick, counts,
        lastTrick: [0, 1, 2, 3].map(i => W.last_trick_card(i)), lastLeader: T.seat(W.last_trick_leader(), seat),
        hand: spectator ? [] : out(W.hand_list(seat)),
        legal: !spectator && ph === 2 && turn === seat ? out(W.legal_list(seat)) : [],
        legalBids: !spectator && ph === 0 && bt === seat ? out(W.legal_bids(seat)) : [],
      };
    },
    handResult(scores, carry) {
      if (W.get_phase() === 4) return { thrown: true, scores, carry, nextDealer: (dealer + 1) % 4, over: null, record: null };
      W.hand_result();
      const [d0, d1, kaboot] = out(3);
      const s = [scores[0] + d0, scores[1] + d1];
      let over = null;
      if (kaboot >= 0) over = { winner: kaboot };
      else for (const x of [0, 1]) if (s[x] >= rules.target) over = { winner: x }; // same order as the solo page
      const dealt = [0, 1, 2, 3].map(q => out(W.dealt_list(q)));
      const n = W.bid_log(), log = out(n * 3), bids = [];
      for (let i = 0; i < n; i++) bids.push([log[3 * i], log[3 * i + 1], log[3 * i + 2]]);
      const suits = out(W.bid_suits()), play = out(W.history_list());
      W.contract_info();
      const c = out(3);
      return { thrown: false, scores: s, carry, nextDealer: (dealer + 1) % 4, over,
        record: { dealer, dealt, bids, suits, play, contract: { bidder: c[0], bid: c[1], trump: c[2] }, delta: [d0, d1], kaboot } };
    },
  };
}

module.exports = {
  id: 'tarneeb',
  wasm: 'tarneeb.wasm',
  rules: { scoring: [0, 1], kaboot: [true, false], suitLimit: [true, false], target: [41, 31], shuffle: [0, 6, 2] }, // defaults as in the solo page
  create,
  publicMove: (viewer, actor, m) => (viewer !== actor && m.suit !== undefined ? { bid: m.bid } : m),
  turnRecord: (r, p) => ({ ...r, dealer: T.seat(r.dealer, p), dealt: T.seats(r.dealt, p), bids: r.bids.map(([s, b, min]) => [T.seat(s, p), b, min]),
    contract: { ...r.contract, bidder: T.seat(r.contract.bidder, p) }, delta: T.teams(r.delta, p), kaboot: T.team(r.kaboot, p) }),
  turnScores: (s, p) => T.teams(s, p),
  turnOver: (o, p) => (o ? { winner: T.team(o.winner, p) } : null),
};
```

- [ ] **Step 5: Write `server/games/index.js`**

```js
'use strict';
// Every game the multiplayer server offers. A new game needs only its module here and its page wired up.
module.exports = {
  tarneeb: require('./tarneeb.js'),
};
```

- [ ] **Step 6: Run test to verify it passes**

Run: `node tests/mp_contract.js`
Expected: `mp_contract: tarneeb passed 7 rule sets` then `mp_contract: all passed`

- [ ] **Step 7: Commit**

```bash
git add server/games/tarneeb.js server/games/index.js tests/mp_helpers.js tests/mp_contract.js
git commit -m "Add the Tarneeb game module for multiplayer

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: The Room, part 1: lobby and play

**Files:**
- Create: `server/room.js`
- Modify: `tests/mp_helpers.js` (replace the whole file)
- Test: `tests/mp_room.js`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces:
  - `new Room({ games, store, clock, random, instantiate })`; `room.create(game) -> Promise<bool>`; `room.connect(cid) -> bool`; `room.receive(cid, text) -> Promise`; `room.disconnect(cid) -> Promise`; callbacks `room.onSend(cid, text)`, `room.onClose(cid)`, `room.onError(e)`; `room.queue` (the promise of the last queued step); `room.st` (saved state); `room.dead`.
  - Saved state `st`: `{ v, game, people: [{ id, name, hash, seat, waiting, wantSeat, away }], host, nextId, seats: [personId|null x4], rules, bots: [{ level, style } x4], timer, phase: 'lobby'|'hand'|'handOver'|'gameOver', scores, carry, dealer, handNo, hand: { dealer, deal, scores, carry, moves: [[seat, move]] }|null, last: { record, over }|null, ready: [personId] }`.
  - Server messages: `welcome { you, token, host }`, `lobby { game, seats: [{ name, bot, connected, host }], rules, bots, timer, host, phase, waiting, scores }`, `view { V }`, `event { seat, move }`, `handOver { record, scores, over }`, `notice { k, p }`, `error { k, p }`, and from Task 4 `asks { list }`.
  - Error keys: `mp.badMessage`, `mp.hostOnly`, `mp.notNow`, `mp.seatTaken`, `mp.sitFirst`, `mp.notYourTurn`, `mp.illegal`, `mp.update`, `mp.badName`; Task 4 adds `mp.roomFull`, `mp.refused`; Task 5 adds `mp.tooFast`. Notice keys: `mp.thrown`; Task 4 adds `mp.waitHost`, `mp.admitted`, `mp.otherDevice`, `mp.dropped`, `mp.botFor`, `mp.back`, `mp.newHost`, `mp.left`.
  - `tests/mp_helpers.js` adds `newEnv(opts)`, `MemStore`, `FakeClock`, `copyStore`, `settle`, `tarneebMove(V)`, `myTurn(client)`, `drive(env, humans, done, limit)`.

- [ ] **Step 1: Replace `tests/mp_helpers.js`**

```js
'use strict';
// Shared by the multiplayer tests: a Room with fake clients, a fake clock and an in-memory store.
const fs = require('fs');
const path = require('path');
const games = require('../server/games/index.js');
const P = require('../server/protocol.js');
const { Room } = require('../server/room.js');

const compiled = new Map();
async function instantiate(mod) {
  if (!compiled.has(mod.wasm)) compiled.set(mod.wasm, new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', mod.wasm))));
  return new WebAssembly.Instance(compiled.get(mod.wasm), {}).exports;
}

// Repeatable random bytes, so a failing run can be replayed.
function seededRandom(seed) {
  let x = seed >>> 0 || 1;
  return n => {
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; b[i] = x & 255; }
    return b;
  };
}

async function settle(room) { for (let q = null; q !== room.queue;) { q = room.queue; await q; } }

class FakeClock {
  constructor() { this.t = 1000000; this.n = 0; this.due = new Map(); }
  now() { return this.t; }
  setTimer(ms, fn) { const id = ++this.n; this.due.set(id, { at: this.t + ms, fn }); return id; }
  clearTimer(id) { this.due.delete(id); }
  // Runs every timer due within ms in time order, letting the room finish what each one started.
  async advance(ms, room) {
    const end = this.t + ms;
    for (;;) {
      let id = 0, next = null;
      for (const [k, x] of this.due) if (x.at <= end && (!next || x.at < next.at)) { id = k; next = x; }
      if (!next) break;
      this.due.delete(id);
      this.t = next.at;
      next.fn();
      await settle(room);
    }
    this.t = end;
  }
}

class MemStore {
  constructor() { this.m = new Map(); }
  async get(k) { return this.m.has(k) ? this.m.get(k) : null; }
  async put(k, v) { this.m.set(k, v); }
  async deleteAll() { this.m.clear(); }
}
function copyStore(store) { const s = new MemStore(); for (const [k, v] of store.m) s.m.set(k, v); return s; }

class Client {
  constructor(env, id) { this.env = env; this.id = id; this.msgs = []; this.closed = false; this.nexts = 0; this.token = null; this.accepted = false; }
  send(o) { return this.env.room.receive(this.id, typeof o === 'string' ? o : JSON.stringify(o)); }
  all(t) { return this.msgs.filter(m => m.t === t); }
  last(t) { for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].t === t) return this.msgs[i]; return null; }
}

function newEnv({ seed = 1, store = new MemStore(), clock = new FakeClock() } = {}) {
  const room = new Room({ games, store, clock, random: seededRandom(seed), instantiate });
  const env = { room, clock, store, clients: new Map(), errors: [], n: 0 };
  room.onSend = (cid, text) => { const c = env.clients.get(cid); if (c) c.msgs.push(JSON.parse(text)); };
  room.onClose = cid => { const c = env.clients.get(cid); if (c) c.closed = true; };
  room.onError = e => env.errors.push(e);
  env.connect = () => {
    const c = new Client(env, 'c' + ++env.n);
    env.clients.set(c.id, c);
    c.accepted = room.connect(c.id);
    return c;
  };
  env.join = async (name, token) => {
    const c = env.connect();
    await c.send({ t: 'hello', v: P.VERSION, name, ...(token ? { token } : {}) });
    const w = c.last('welcome');
    if (w) c.token = w.token;
    return c;
  };
  env.tick = ms => clock.advance(ms, room);
  return env;
}

// A test player's move on its own turn, from its turned view: pass, pick clubs, play the first legal card.
function tarneebMove(V) {
  if (V.phase === 0 && V.bidTurn === 0) return { bid: 0 };
  if (V.phase === 1 && V.contract.bidder === 0) return { trump: 0 };
  if (V.phase === 2 && V.turn === 0 && V.legal.length) return { play: V.legal[0] };
  return null;
}
const myTurn = c => { const v = c.last('view'); return !!v && !c.closed && tarneebMove(v.V) !== null; };

// Plays the humans' moves and runs the clock for the bots until done() holds. Returns done().
async function drive(env, humans, done, limit = 20000) {
  for (let i = 0; i < limit; i++) {
    if (done()) return true;
    let acted = false;
    for (const h of humans) {
      if (h.closed) continue;
      const overs = h.all('handOver').length;
      if (overs > h.nexts) {
        h.nexts = overs;
        if (env.room.st.phase === 'handOver') { await h.send({ t: 'next' }); acted = true; }
      } else if (env.room.st.phase === 'hand' && myTurn(h)) {
        await h.send({ t: 'move', m: tarneebMove(h.last('view').V) });
        acted = true;
      }
      if (done()) return true;
    }
    if (!acted) await env.tick(1000);
  }
  return done();
}

module.exports = { games, instantiate, seededRandom, VERSION: P.VERSION, newEnv, MemStore, FakeClock, copyStore, settle, tarneebMove, myTurn, drive };
```

- [ ] **Step 2: Write the failing Room test**

Create `tests/mp_room.js`:

```js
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
```

- [ ] **Step 3: Run test to verify it fails**

Run: `node tests/mp_room.js`
Expected: FAIL with `Cannot find module '../server/room.js'`

- [ ] **Step 4: Write `server/room.js`**

The methods marked "Task 4" and "Task 5" are placeholders on purpose: those tasks replace them, test first.

```js
'use strict';
// One game room: seats, host, lobby, timers, scores and storage. It knows no game rules: the game's module
// in server/games/ checks and applies moves. It uses no host APIs, so the Node tests run it unchanged.
const P = require('./protocol.js');
const T = require('./turn.js');
const { newToken, hashToken } = require('./ids.js');

const HOLD_MS = 60000, IDLE_MS = 30 * 60000, NEXT_MS = 30000, HELLO_MS = 10000, BOT_MS = 700, DEAL_MS = 1500;
const FILL = { level: 'normal', style: 0 }; // the default bot, and the one that plays for a dropped or slow player
const HOST_ONLY = new Set(['setup', 'start', 'rematch', 'admit', 'refuse']);
const HANDLERS = { sit: 'onSit', stand: 'onStand', setup: 'onSetup', start: 'onStart', move: 'onMove', next: 'onNext',
  rematch: 'onRematch', admit: 'onAdmit', refuse: 'onRefuse', leave: 'onLeave' };

class Room {
  constructor({ games, store, clock, random, instantiate }) {
    Object.assign(this, { games, store, clock, random, instantiate });
    this.st = null;
    this.mod = null;
    this.game = null;
    this.conns = new Map();  // clientId -> { pid, win, count }
    this.connOf = new Map(); // person id -> clientId
    this.timers = {};
    this.turnKey = null;
    this.queue = Promise.resolve();
    this.dead = false;
    this.onSend = () => {};
    this.onClose = () => {};
    this.onError = e => console.error('room error', e && e.stack);
  }

  // Every step runs alone, in arrival order, so no step sees another half done.
  run(fn) { this.queue = this.queue.then(fn).catch(e => this.onError(e)); return this.queue; }
  create(game) { return this.run(() => this.doCreate(game)); }
  receive(cid, text) { return this.run(() => this.handle(cid, text)); }
  disconnect(cid) { return this.run(() => this.gone(cid)); }

  later(name, ms, fn) {
    this.stop(name);
    this.timers[name] = this.clock.setTimer(ms, () => { this.timers[name] = null; this.run(fn); });
  }
  stop(name) {
    if (!this.timers[name]) return;
    this.clock.clearTimer(this.timers[name]);
    this.timers[name] = null;
  }

  async doCreate(game) {
    if (!Object.hasOwn(this.games, game)) return false;
    this.mod = this.games[game];
    this.st = { v: 1, game, people: [], host: null, nextId: 1, seats: [null, null, null, null],
      rules: P.checkRules(this.mod.rules, {}), bots: [0, 1, 2, 3].map(() => ({ ...FILL })), timer: 0,
      phase: 'lobby', scores: null, carry: null, dealer: 0, handNo: 0, hand: null, last: null, ready: [] };
    this.touch();
    this.watchEmpty();
    await this.save();
    return true;
  }

  connect(cid) { // Task 5 adds the connection cap and the hello timer
    if (!this.st || this.dead || this.conns.has(cid)) return false;
    this.conns.set(cid, { pid: null, win: 0, count: 0 });
    return true;
  }

  async handle(cid, text) { // Task 5 adds the rate limit
    const c = this.conns.get(cid);
    if (!c || this.dead) return;
    const o = P.parseClient(text);
    if (!o || (c.pid === null) !== (o.t === 'hello')) return this.err(cid, 'mp.badMessage');
    if (o.t === 'hello') return this.hello(cid, o);
    const me = this.person(c.pid);
    if (!me) return this.cut(cid);
    if (HOST_ONLY.has(o.t) && this.st.host !== me.id) return this.err(cid, 'mp.hostOnly');
    return this[HANDLERS[o.t]](cid, me, o);
  }

  async hello(cid, o) { // Task 4 adds rejoining with a token and late joins
    if (o.v !== P.VERSION) { this.err(cid, 'mp.update'); return this.close(cid); }
    const name = P.cleanName(o.name);
    if (!name) return this.err(cid, 'mp.badName');
    if (this.st.phase !== 'lobby') return this.err(cid, 'mp.notNow');
    const token = newToken(this.random);
    const p = { id: this.st.nextId++, name, hash: await hashToken(token), seat: -1, waiting: false, wantSeat: -1, away: false };
    this.st.people.push(p);
    this.bind(cid, p);
    if (this.st.host === null) this.st.host = p.id;
    this.send(cid, { t: 'welcome', you: p.id, token, host: this.st.host === p.id });
    await this.changed();
  }

  // ---- connections ----
  bind(cid, p) { this.conns.get(cid).pid = p.id; this.connOf.set(p.id, cid); }
  cut(cid) { // the room ends a connection without treating it as a drop
    this.stop('hello:' + cid);
    if (this.conns.delete(cid)) this.onClose(cid);
  }
  async close(cid) {
    const c = this.conns.get(cid);
    if (!c) return;
    this.cut(cid);
    await this.lost(c.pid, cid);
  }
  async gone(cid) {
    const c = this.conns.get(cid);
    if (!c) return;
    this.stop('hello:' + cid);
    this.conns.delete(cid);
    await this.lost(c.pid, cid);
  }
  async lost(pid, cid) { // Task 4 adds the seat hold and host succession
    if (pid === null || this.connOf.get(pid) !== cid) return;
    this.connOf.delete(pid);
    await this.changed();
  }
  removePerson(p) {
    this.st.people = this.st.people.filter(q => q !== p);
    if (p.seat >= 0) this.st.seats[p.seat] = null;
    this.st.ready = this.st.ready.filter(id => id !== p.id);
    this.stop('hold:' + p.id);
    const cid = this.connOf.get(p.id);
    this.connOf.delete(p.id);
    if (cid !== undefined) this.cut(cid);
  }

  // ---- people and messages ----
  person(id) { return id === null || id === undefined ? null : this.st.people.find(p => p.id === id) || null; }
  eye(p) { return p.seat >= 0 ? p.seat : p.wantSeat >= 0 ? p.wantSeat : 0; } // the seat a person sees the table from
  live() { return this.st.people.filter(p => !p.waiting && this.connOf.has(p.id)); }
  bound() { return [...this.conns].map(([cid, c]) => [cid, this.person(c.pid)]).filter(([, p]) => p); }
  send(cid, msg) { if (this.conns.has(cid)) this.onSend(cid, JSON.stringify(msg)); }
  err(cid, k) { this.send(cid, { t: 'error', k, p: {} }); }
  noticeAll(k, who) {
    for (const [cid, q] of this.bound())
      this.send(cid, { t: 'notice', k, p: who ? { name: who.name, seat: who.seat >= 0 ? T.seat(who.seat, this.eye(q)) : -1 } : {} });
  }
  sendLobby(cid, p) {
    const e = this.eye(p);
    const seats = [0, 1, 2, 3].map(i => {
      const s = T.unseat(i, e), q = this.person(this.st.seats[s]);
      return { name: q ? q.name : null, bot: !q ? this.st.bots[s] : q.away ? FILL : null,
        connected: !!q && this.connOf.has(q.id), host: !!q && q.id === this.st.host };
    });
    this.send(cid, { t: 'lobby', game: this.st.game, seats, rules: this.st.rules, bots: T.seats(this.st.bots, e), timer: this.st.timer,
      host: this.st.host === p.id, phase: this.st.phase, waiting: p.waiting,
      scores: this.st.scores && this.mod.turnScores(this.st.scores, e) });
  }
  sendView(cid, p) { this.send(cid, { t: 'view', V: this.game.view(this.eye(p), p.waiting) }); }
  sendViews() { for (const [cid, p] of this.bound()) this.sendView(cid, p); }
  sendHandOver(cid, p) {
    const e = this.eye(p), l = this.st.last;
    this.send(cid, { t: 'handOver', record: this.mod.turnRecord(l.record, e), scores: this.mod.turnScores(this.st.scores, e),
      over: this.mod.turnOver(l.over, e) });
  }
  sendState(cid, p) { // what a newly connected person needs besides the lobby
    if (this.st.phase === 'lobby') return;
    this.sendView(cid, p);
    if (this.st.last) this.sendHandOver(cid, p);
  }
  sendAsks() {} // Task 4
  touch() {} // Task 5
  watchEmpty() {} // Task 5
  async changed() {
    for (const [cid, p] of this.bound()) this.sendLobby(cid, p);
    this.sendAsks();
    this.watchEmpty();
    await this.save();
  }
  async save() { if (!this.dead) await this.store.put('room', JSON.stringify(this.st)); }

  // ---- lobby ----
  async onSit(cid, me, o) {
    if (this.st.phase !== 'lobby') return this.err(cid, 'mp.notNow');
    const s = T.unseat(o.seat, this.eye(me));
    if (this.st.seats[s] !== null) return this.err(cid, 'mp.seatTaken');
    if (me.seat >= 0) this.st.seats[me.seat] = null;
    this.st.seats[s] = me.id;
    me.seat = s;
    this.touch();
    await this.changed();
  }
  async onStand(cid, me) {
    if (this.st.phase !== 'lobby') return this.err(cid, 'mp.notNow');
    if (me.seat >= 0) this.st.seats[me.seat] = null;
    me.seat = -1;
    this.touch();
    await this.changed();
  }
  async onSetup(cid, me, o) {
    if (this.st.phase !== 'lobby') return this.err(cid, 'mp.notNow');
    const rules = P.checkRules(this.mod.rules, o.rules);
    if (!rules) return this.err(cid, 'mp.badMessage');
    const e = this.eye(me);
    this.st.rules = rules;
    this.st.bots = [0, 1, 2, 3].map(s => ({ ...(o.bots[T.seat(s, e)] || FILL) }));
    this.st.timer = o.timer;
    this.touch();
    await this.changed();
  }
  async onStart(cid, me) { // Task 4 turns unseated people into late joiners
    if (this.st.phase !== 'lobby') return this.err(cid, 'mp.notNow');
    if (me.seat < 0) return this.err(cid, 'mp.sitFirst');
    this.touch();
    await this.newGame();
  }
  async onRematch(cid) {
    if (this.st.phase !== 'gameOver') return this.err(cid, 'mp.notNow');
    this.touch();
    await this.newGame();
  }
  async onAdmit(cid) { this.err(cid, 'mp.notNow'); } // Task 4
  async onRefuse(cid) { this.err(cid, 'mp.notNow'); } // Task 4
  async onLeave(cid, me) { // Task 4 passes the host role on, Task 5 deletes an empty room
    this.removePerson(me);
    if (this.st.host === me.id) this.st.host = null;
    if (this.st.phase === 'hand') this.schedule();
    await this.changed();
  }

  // ---- the game ----
  async newEngine() {
    const W = await this.instantiate(this.mod), b = this.random(4);
    this.game = this.mod.create(W, this.st.rules, (b[0] | b[1] << 8 | b[2] << 16 | b[3] << 24) >>> 0);
  }
  async newGame() {
    await this.newEngine();
    const g = this.game.newGame();
    this.st.scores = g.scores;
    this.st.carry = g.carry;
    this.st.dealer = this.random(1)[0] % 4;
    await this.startHand();
  }
  async startHand() { // Task 4 seats admitted late joiners here
    this.stop('next');
    this.stop('deal');
    this.game.startHand(this.st.dealer, this.st.scores, this.st.carry);
    this.st.hand = { dealer: this.st.dealer, deal: this.game.deal(), scores: this.st.scores, carry: this.st.carry, moves: [] };
    this.st.phase = 'hand';
    this.st.handNo++;
    this.st.ready = [];
    this.st.last = null;
    this.sendViews();
    this.schedule();
    await this.changed();
  }
  async onMove(cid, me, o) {
    if (this.st.phase !== 'hand' || me.seat < 0) return this.err(cid, 'mp.notNow');
    if (!this.game.toAct().includes(me.seat)) return this.err(cid, 'mp.notYourTurn');
    if (!this.act(me.seat, o.m)) return this.err(cid, 'mp.illegal');
    this.touch();
    await this.afterMove();
  }
  act(seat, m) {
    if (!this.game.apply(seat, m)) return false;
    this.st.hand.moves.push([seat, m]);
    for (const [cid, q] of this.bound()) {
      const pm = this.mod.publicMove(q.waiting ? -1 : q.seat, seat, m);
      if (pm) this.send(cid, { t: 'event', seat: T.seat(seat, this.eye(q)), move: pm });
    }
    return true;
  }
  async afterMove() {
    const ph = this.game.phase();
    if (ph === 'handOver' || ph === 'thrown') return this.endHand();
    this.sendViews();
    this.schedule();
    await this.save();
  }
  async endHand() {
    this.stop('turn');
    this.stop('bot');
    this.turnKey = null;
    const r = this.game.handResult(this.st.scores, this.st.carry);
    this.st.scores = r.scores;
    this.st.carry = r.carry;
    this.st.dealer = r.nextDealer;
    this.sendViews();
    if (r.thrown) {
      this.noticeAll('mp.thrown', null);
      this.later('deal', DEAL_MS, () => this.startHand());
      return this.save();
    }
    this.st.last = { record: r.record, over: r.over };
    this.st.phase = r.over ? 'gameOver' : 'handOver';
    for (const [cid, p] of this.bound()) this.sendHandOver(cid, p);
    if (!r.over) this.later('next', NEXT_MS, () => this.nextHand());
    await this.changed();
  }
  async onNext(cid, me) {
    if (this.st.phase !== 'handOver' || me.seat < 0) return this.err(cid, 'mp.notNow');
    if (!this.st.ready.includes(me.id)) this.st.ready.push(me.id);
    this.touch();
    if (this.live().every(p => p.seat < 0 || this.st.ready.includes(p.id))) return this.nextHand();
    await this.save();
  }
  async nextHand() { if (this.st.phase === 'handOver') await this.startHand(); }

  // Bots move one at a time on the room's own timer, so clients cannot make the server compute more.
  schedule() { // Task 4 adds the turn timer
    if (this.dead || this.st.phase !== 'hand') { this.stop('bot'); return; }
    if (this.game.phase() === 'thrown') { if (!this.timers.deal) this.later('deal', DEAL_MS, () => this.startHand()); return; }
    if (!this.game.toAct().some(s => this.isBot(s))) this.stop('bot');
    else if (!this.timers.bot) this.later('bot', BOT_MS, () => this.botMove());
  }
  isBot(s) { const p = this.person(this.st.seats[s]); return !p || p.away; }
  async botMove() {
    if (this.st.phase !== 'hand') return;
    const s = this.game.toAct().find(x => this.isBot(x));
    if (s === undefined) return this.schedule();
    const b = this.person(this.st.seats[s]) ? FILL : this.st.bots[s];
    if (!this.act(s, this.game.bot(s, b.level, b.style))) throw new Error('bot move refused');
    await this.afterMove();
  }
}

module.exports = { Room, HOLD_MS, IDLE_MS, NEXT_MS, HELLO_MS };
```

- [ ] **Step 5: Run test to verify it passes**

Run: `node tests/mp_room.js`
Expected: three `ok:` lines, then `mp_room: all passed`

- [ ] **Step 6: Run the earlier tests too**

Run: `node tests/mp_protocol.js && node tests/mp_contract.js`
Expected: `mp_protocol: all passed` and `mp_contract: all passed`

- [ ] **Step 7: Commit**

```bash
git add server/room.js tests/mp_helpers.js tests/mp_room.js
git commit -m "Add the multiplayer room: lobby and play

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: The Room, part 2: connections, host, late joins and the turn timer

**Files:**
- Modify: `server/room.js` (replace the methods named below, add new ones)
- Test: `tests/mp_room.js` (add tests above `// ---- run ----`)

**Interfaces:**
- Consumes: Task 3's Room.
- Produces: `asks { list: [{ id, name, seats }] }` to the host; notices `mp.waitHost`, `mp.admitted`, `mp.otherDevice`, `mp.dropped`, `mp.botFor`, `mp.back`, `mp.newHost`, `mp.left` (params `{ name, seat }`, seat turned for the receiver or -1); errors `mp.roomFull`, `mp.refused`.

- [ ] **Step 1: Add the failing tests**

Insert into `tests/mp_room.js` just above `// ---- run ----`:

```js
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
```

Note on the late-join test: `drive` with `[a, b]` sends one `next` per hand each, so the two extra `next` calls from Ali come before it. Ali's second `next` must not start the hand, because Badr has not sent one yet.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node tests/mp_room.js`
Expected: the three Task 3 tests pass, then FAIL in `one device per seat` (the second hello with Ali's token gets `mp.notNow` instead of taking the seat).

- [ ] **Step 3: Replace `hello` and `lost` in `server/room.js`**

```js
  async hello(cid, o) {
    if (o.v !== P.VERSION) { this.err(cid, 'mp.update'); return this.close(cid); }
    const name = P.cleanName(o.name);
    if (!name) return this.err(cid, 'mp.badName');
    const hash = o.token ? await hashToken(o.token) : null;
    let p = hash ? this.st.people.find(q => q.hash === hash) || null : null;
    let token = o.token;
    if (p) {
      const old = this.connOf.get(p.id);
      if (old !== undefined) { this.send(old, { t: 'notice', k: 'mp.otherDevice', p: {} }); this.cut(old); }
      p.name = name;
      this.stop('hold:' + p.id);
      if (p.away) { p.away = false; this.noticeAll('mp.back', p); }
    } else {
      if (this.st.phase !== 'lobby' && !this.freeSeats().length) { this.err(cid, 'mp.roomFull'); return this.close(cid); }
      token = newToken(this.random);
      p = { id: this.st.nextId++, name, hash: await hashToken(token), seat: -1, waiting: this.st.phase !== 'lobby', wantSeat: -1, away: false };
      this.st.people.push(p);
    }
    this.stop('hello:' + cid);
    this.bind(cid, p);
    if (this.st.host === null && !p.waiting) this.st.host = p.id;
    this.send(cid, { t: 'welcome', you: p.id, token, host: this.st.host === p.id });
    if (p.waiting && p.wantSeat < 0) this.send(cid, { t: 'notice', k: 'mp.waitHost', p: {} });
    this.touch();
    this.sendState(cid, p);
    this.schedule();
    await this.changed();
  }

  async lost(pid, cid) {
    if (pid === null || this.connOf.get(pid) !== cid) return;
    this.connOf.delete(pid);
    const p = this.person(pid);
    if (!p) return;
    if (p.waiting && p.wantSeat < 0) this.removePerson(p); // an open request ends with its connection
    else if (p.seat >= 0) {
      this.later('hold:' + pid, HOLD_MS, () => this.holdOver(pid));
      if (this.st.phase !== 'lobby') this.noticeAll('mp.dropped', p);
    }
    if (this.st.host === pid) this.passHost(p.seat >= 0 ? p.seat : 0);
    await this.changed();
  }
```

- [ ] **Step 4: Add `holdOver`, `passHost`, `freeSeats`, `outOfTime`; replace `sendAsks`**

Put these after `lost`:

```js
  async holdOver(pid) {
    const p = this.person(pid);
    if (!p || this.connOf.has(pid) || p.seat < 0) return;
    if (this.st.phase === 'lobby') { this.st.seats[p.seat] = null; p.seat = -1; }
    else { p.away = true; this.noticeAll('mp.botFor', p); this.schedule(); }
    await this.changed();
  }
  // The next connected player after the old host's seat, then unseated players by arrival.
  passHost(from) {
    const order = p => (p.seat >= 0 ? (p.seat - from + 4) % 4 : 4 + p.id);
    const next = this.live().filter(p => p.id !== this.st.host).sort((a, b) => order(a) - order(b))[0];
    this.st.host = next ? next.id : null;
    if (next) this.noticeAll('mp.newHost', next);
  }
  freeSeats() { return [0, 1, 2, 3].filter(s => this.st.seats[s] === null && !this.st.people.some(p => p.wantSeat === s)); }
```

Replace the `sendAsks() {} // Task 4` line with:

```js
  sendAsks() {
    const h = this.person(this.st.host);
    if (!h || !this.connOf.has(h.id) || this.st.phase === 'lobby') return;
    const e = this.eye(h), seats = this.freeSeats().map(s => T.seat(s, e));
    const list = this.st.people.filter(p => p.waiting && p.wantSeat < 0).map(p => ({ id: p.id, name: p.name, seats }));
    this.send(this.connOf.get(h.id), { t: 'asks', list });
  }
```

Put `outOfTime` after `botMove`:

```js
  async outOfTime(key) {
    if (this.st.phase !== 'hand' || `${this.st.handNo}:${this.st.hand.moves.length}` !== key) return;
    this.turnKey = null;
    for (const s of this.game.toAct()) {
      if (this.isBot(s) || !this.game.toAct().includes(s)) continue;
      if (!this.act(s, this.game.bot(s, FILL.level, FILL.style))) throw new Error('timer move refused');
      if (['handOver', 'thrown'].includes(this.game.phase())) break;
    }
    await this.afterMove();
  }
```

- [ ] **Step 5: Replace `schedule`, `onStart`, `startHand`, `onAdmit`, `onRefuse`, `onLeave`**

```js
  schedule() {
    if (this.dead || this.st.phase !== 'hand') { this.stop('bot'); this.stop('turn'); this.turnKey = null; return; }
    if (this.game.phase() === 'thrown') { if (!this.timers.deal) this.later('deal', DEAL_MS, () => this.startHand()); return; }
    const who = this.game.toAct();
    if (!who.some(s => this.isBot(s))) this.stop('bot');
    else if (!this.timers.bot) this.later('bot', BOT_MS, () => this.botMove());
    const key = `${this.st.handNo}:${this.st.hand.moves.length}`;
    if (!this.st.timer || who.every(s => this.isBot(s))) { this.stop('turn'); this.turnKey = null; }
    else if (this.turnKey !== key) { this.turnKey = key; this.later('turn', this.st.timer * 1000, () => this.outOfTime(key)); }
  }

  async onStart(cid, me) {
    if (this.st.phase !== 'lobby') return this.err(cid, 'mp.notNow');
    if (me.seat < 0) return this.err(cid, 'mp.sitFirst');
    for (const p of this.st.people) {
      if (p.seat >= 0) continue;
      p.waiting = true; // unseated people ask the host for a seat, like late joiners
      if (this.connOf.has(p.id)) this.send(this.connOf.get(p.id), { t: 'notice', k: 'mp.waitHost', p: {} });
    }
    this.touch();
    await this.newGame();
  }

  async startHand() {
    this.stop('next');
    this.stop('deal');
    for (const p of this.st.people) {
      if (!p.waiting || p.wantSeat < 0) continue;
      this.st.seats[p.wantSeat] = p.id;
      p.seat = p.wantSeat;
      p.wantSeat = -1;
      p.waiting = false;
      if (!this.connOf.has(p.id)) this.later('hold:' + p.id, HOLD_MS, () => this.holdOver(p.id));
    }
    this.game.startHand(this.st.dealer, this.st.scores, this.st.carry);
    this.st.hand = { dealer: this.st.dealer, deal: this.game.deal(), scores: this.st.scores, carry: this.st.carry, moves: [] };
    this.st.phase = 'hand';
    this.st.handNo++;
    this.st.ready = [];
    this.st.last = null;
    this.sendViews();
    this.schedule();
    await this.changed();
  }

  async onAdmit(cid, me, o) {
    const a = this.st.people.find(p => p.id === o.id && p.waiting && p.wantSeat < 0);
    if (!a) return this.err(cid, 'mp.badMessage');
    const s = T.unseat(o.seat, this.eye(me));
    if (!this.freeSeats().includes(s)) return this.err(cid, 'mp.seatTaken');
    a.wantSeat = s;
    this.touch();
    const ac = this.connOf.get(a.id);
    if (ac !== undefined) {
      this.send(ac, { t: 'notice', k: 'mp.admitted', p: {} });
      this.sendView(ac, a); // from now on they watch from their future seat
    }
    await this.changed();
  }

  async onRefuse(cid, me, o) {
    const a = this.st.people.find(p => p.id === o.id && p.waiting && p.wantSeat < 0);
    if (!a) return this.err(cid, 'mp.badMessage');
    const ac = this.connOf.get(a.id);
    if (ac !== undefined) this.err(ac, 'mp.refused');
    this.removePerson(a);
    this.touch();
    await this.changed();
  }

  async onLeave(cid, me) { // Task 5 deletes the room when nobody is left
    const wasHost = this.st.host === me.id, seat = me.seat;
    this.removePerson(me);
    if (wasHost) this.passHost(seat >= 0 ? seat : 0);
    if (seat >= 0 && this.st.phase !== 'lobby') { this.noticeAll('mp.left', me); this.schedule(); }
    this.touch();
    await this.changed();
  }
```

`removePerson` leaves `me.seat` as it was, so the `mp.left` notice still names the seat.

- [ ] **Step 6: Run tests to verify they pass**

Run: `node tests/mp_room.js`
Expected: eight `ok:` lines, then `mp_room: all passed`

- [ ] **Step 7: Commit**

```bash
git add server/room.js tests/mp_room.js
git commit -m "Hold dropped seats, pass the host role and admit late joiners

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: The Room, part 3: limits, deletion and restarts

**Files:**
- Modify: `server/room.js`
- Test: `tests/mp_room.js` (add tests above `// ---- run ----`)

**Interfaces:**
- Consumes: Task 4's Room.
- Produces: `room.restore() -> Promise<bool>` (false when the store holds no room); error `mp.tooFast`.

- [ ] **Step 1: Add the failing tests**

Insert into `tests/mp_room.js` just above `// ---- run ----`:

```js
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
    const env = H.newEnv();
    await env.room.create('tarneeb');
    const a = await env.join('Ali');
    await env.tick(29 * 60000);
    assert.ok(!env.room.dead);
    await a.send({ t: 'sit', seat: 0 });
    await env.tick(29 * 60000);
    assert.ok(!env.room.dead);
    await env.tick(2 * 60000);
    assert.ok(env.room.dead);
    assert.ok(a.closed);
    assert.deepStrictEqual(env.errors, []);
  }
});

test('a restarted room rebuilds every phase from storage', async () => {
  const { env, a, b } = await started({ seed: 5 });
  const points = [];
  const snap = label => points.push({ label, store: H.copyStore(env.store), phase: env.room.st.phase, scores: JSON.stringify(env.room.st.scores),
    views: env.room.st.hand && [0, 1, 2, 3].map(s => env.room.game.view(s, false)), handNo: env.room.st.handNo });
  snap('start');
  const seen = new Set();
  await H.drive(env, [a, b], () => {
    const key = env.room.st.phase === 'hand' ? 'phase' + a.last('view').V.phase : env.room.st.phase;
    if (!seen.has(key)) { seen.add(key); snap(key); }
    return env.room.st.phase === 'gameOver';
  });
  for (const k of ['phase0', 'phase2', 'handOver', 'gameOver']) assert.ok(seen.has(k), `never saw ${k}: ${[...seen]}`);
  for (const pt of points) {
    const env2 = H.newEnv({ store: pt.store, seed: 9 });
    assert.strictEqual(await env2.room.restore(), true, pt.label);
    assert.strictEqual(env2.room.st.phase, pt.phase, pt.label);
    assert.strictEqual(JSON.stringify(env2.room.st.scores), pt.scores, pt.label);
    if (pt.views) for (let s = 0; s < 4; s++) assert.deepStrictEqual(env2.room.game.view(s, false), pt.views[s], `${pt.label} seat ${s}`);
    const a2 = await env2.join('Ali', a.token);
    assert.ok(a2.last('welcome'), pt.label);
    assert.strictEqual(a2.last('welcome').host, true, pt.label);
    assert.ok(a2.last('view'), pt.label);
    if (pt.label === 'phase2') {
      const b2 = await env2.join('Badr', b.token);
      assert.ok(await H.drive(env2, [a2, b2], () => env2.room.st.handNo > pt.handNo), 'play goes on after a restart');
    }
    assert.deepStrictEqual(env2.errors, [], pt.label);
  }
  assert.strictEqual(await H.newEnv().room.restore(), false);
  assert.deepStrictEqual(env.errors, []);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node tests/mp_room.js`
Expected: the eight earlier tests pass, then FAIL in `limits` (`idle.closed` is false: no hello timer yet).

- [ ] **Step 3: Replace `connect`, `handle`, `touch`, `watchEmpty`; add `destroy`**

```js
  connect(cid) {
    if (!this.st || this.dead || this.conns.has(cid) || this.conns.size >= P.LIMITS.connections) return false;
    this.conns.set(cid, { pid: null, win: 0, count: 0 });
    this.later('hello:' + cid, HELLO_MS, () => {
      const c = this.conns.get(cid);
      return c && c.pid === null ? this.close(cid) : null;
    });
    return true;
  }

  async handle(cid, text) {
    const c = this.conns.get(cid);
    if (!c || this.dead) return;
    const now = this.clock.now();
    if (now - c.win >= 1000) { c.win = now; c.count = 0; }
    c.count++;
    if (c.count > P.LIMITS.closeAbove) return this.close(cid);
    if (c.count > P.LIMITS.perSecond) return this.err(cid, 'mp.tooFast');
    const o = P.parseClient(text);
    if (!o || (c.pid === null) !== (o.t === 'hello')) return this.err(cid, 'mp.badMessage');
    if (o.t === 'hello') return this.hello(cid, o);
    const me = this.person(c.pid);
    if (!me) return this.cut(cid);
    if (HOST_ONLY.has(o.t) && this.st.host !== me.id) return this.err(cid, 'mp.hostOnly');
    return this[HANDLERS[o.t]](cid, me, o);
  }

  touch() { this.later('idle', IDLE_MS, () => this.destroy()); }

  watchEmpty() {
    if (this.dead) return;
    if (this.live().length) this.stop('empty');
    else if (!this.timers.empty) this.later('empty', HOLD_MS, () => (this.live().length ? null : this.destroy()));
  }

  async destroy() {
    if (this.dead) return;
    this.dead = true;
    for (const name of Object.keys(this.timers)) this.stop(name);
    for (const cid of [...this.conns.keys()]) this.cut(cid);
    this.connOf.clear();
    await this.store.deleteAll();
  }
```

- [ ] **Step 4: Replace `onLeave`; add `restore` and `doRestore`**

```js
  async onLeave(cid, me) {
    const wasHost = this.st.host === me.id, seat = me.seat;
    this.removePerson(me);
    if (!this.live().length) return this.destroy();
    if (wasHost) this.passHost(seat >= 0 ? seat : 0);
    if (seat >= 0 && this.st.phase !== 'lobby') { this.noticeAll('mp.left', me); this.schedule(); }
    this.touch();
    await this.changed();
  }
```

Add `restore` next to `create`:

```js
  restore() { return this.run(() => this.doRestore()); }
```

Add `doRestore` after `doCreate`:

```js
  // After a restart: load the deal into a fresh engine and replay the recorded moves; bots' past moves come
  // from the record, so the random state does not matter. Everyone is disconnected and gets the usual hold.
  async doRestore() {
    const text = await this.store.get('room');
    if (!text) return false;
    this.st = JSON.parse(text);
    this.mod = this.games[this.st.game];
    this.st.people = this.st.people.filter(p => !p.waiting || p.wantSeat >= 0); // open requests ended with their connections
    for (const p of this.st.people) p.away = false;
    if (this.st.hand) {
      const h = this.st.hand;
      await this.newEngine();
      if (!this.game.load(h.dealer, h.deal, h.scores, h.carry)) throw new Error('restore: deal refused');
      for (const [s, m] of h.moves) if (!this.game.apply(s, m)) throw new Error('restore: move refused');
    }
    for (const p of this.st.people) if (p.seat >= 0) this.later('hold:' + p.id, HOLD_MS, () => this.holdOver(p.id));
    if (this.st.phase === 'handOver') this.later('next', NEXT_MS, () => this.nextHand());
    this.touch();
    this.watchEmpty();
    this.schedule();
    return true;
  }
```

Also delete the "Task 4" and "Task 5" placeholder comments left on `connect`, `handle`, `hello`, `lost`, `onStart`, `startHand`, `onLeave` and `schedule`; they no longer apply.

- [ ] **Step 5: Run tests to verify they pass**

Run: `node tests/mp_room.js`
Expected: eleven `ok:` lines, then `mp_room: all passed`

- [ ] **Step 6: Run every multiplayer test**

Run: `node tests/mp_protocol.js && node tests/mp_contract.js && node tests/mp_room.js`
Expected: each prints its `all passed` line.

- [ ] **Step 7: Commit**

```bash
git add server/room.js tests/mp_room.js
git commit -m "Limit, delete and restore multiplayer rooms

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Privacy and fuzz tests, CI, and the docs

**Files:**
- Create: `tests/mp_privacy.js`, `tests/mp_fuzz.js`
- Modify: `.github/workflows/deploy.yml` (the test step), `CLAUDE.md`

**Interfaces:**
- Consumes: everything above.
- Produces: nothing new in code; CI runs the five multiplayer tests.

- [ ] **Step 1: Write the privacy test**

Create `tests/mp_privacy.js`:

```js
'use strict';
// Every message a player receives, checked against what that player may see before the hand ends:
// no other hand's cards, no hidden bid suits, no hand record, no tokens or token hashes.
const assert = require('assert');
const H = require('./mp_helpers.js');

(async () => {
  const env = H.newEnv({ seed: 11 });
  const problems = [];
  const deliver = env.room.onSend;
  env.room.onSend = (cid, text) => {
    deliver(cid, text);
    const msg = JSON.parse(text), room = env.room, c = room.conns.get(cid), p = c && room.person(c.pid);
    if (msg.t !== 'welcome' && /[0-9a-f]{32}/.test(text)) problems.push('token or hash in ' + msg.t);
    if (!p || msg.t === 'handOver') return;
    if (/"(dealt|deal|record|moves|hash|suits)"/.test(text)) problems.push('hand record field in ' + msg.t);
    if (!room.st.hand || room.st.phase !== 'hand') return;
    const own = p.waiting || p.seat < 0 ? [] : room.game.view(p.seat, false).hand;
    const played = room.st.hand.moves.filter(([, m]) => m.play !== undefined).map(([, m]) => m.play);
    const seen = new Set([...own, ...played, -1]);
    const scan = (x, key) => {
      if (Array.isArray(x) && ['hand', 'legal', 'trick', 'lastTrick'].includes(key)) {
        for (const card of x) if (!seen.has(card)) problems.push(`card ${card} in ${msg.t}.${key}`);
      } else if (x && typeof x === 'object') for (const k of Object.keys(x)) scan(x[k], k);
    };
    scan(msg, '');
    if (msg.t === 'event' && msg.move.suit !== undefined && msg.seat !== 0) problems.push("another player's bid suit");
  };
  await env.room.create('tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 1 });
  await a.send({ t: 'setup', rules: { suitLimit: true }, bots: [null, null, null, null], timer: 0 });
  await a.send({ t: 'start' });
  const c = await env.join('Cara'); // a spectator until the host seats them, which never happens here
  assert.ok(await H.drive(env, [a, b], () => env.room.st.handNo >= 4));
  assert.deepStrictEqual(problems, []);
  assert.deepStrictEqual(env.errors, []);
  assert.ok(a.last('handOver').record.dealt.every(h => h.length === 13));
  assert.ok(c.all('view').length > 0 && c.all('view').every(m => m.V.hand.length === 0));
  console.log('mp_privacy: all passed');
})().catch(e => { console.error(e); process.exit(1); });
```

- [ ] **Step 2: Run it**

Run: `node tests/mp_privacy.js`
Expected: `mp_privacy: all passed`. If it fails, the failure lists each leak; fix the cause in `server/games/tarneeb.js` or `server/room.js`, never in the test.

- [ ] **Step 3: Write the fuzz test**

Create `tests/mp_fuzz.js`:

```js
'use strict';
// Thousands of random and malformed messages from players and a stranger: the room never throws,
// never lets an object's prototype be changed, and a refused message changes nothing.
const assert = require('assert');
const H = require('./mp_helpers.js');

let x = 2463534242;
const rnd = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
const pick = a => a[rnd(a.length)];
const VALUES = [0, 1, 2, 3, 4, -1, 7, 13, 51, 52, 1e9, 1e10, 1.5, -0.5, '', 'x', '1', 'ع'.repeat(10), null, true, false, [], {},
  [1, 2, 3], [1, 2, 3, 4], { a: 1 }, { level: 'hard', style: 1 }, { level: 'easy', style: 9 }];
const TYPES = ['hello', 'sit', 'stand', 'setup', 'start', 'move', 'next', 'rematch', 'admit', 'refuse', 'x', '', 'constructor', '__proto__', 'toString', 'hasOwnProperty'];
const KEYS = ['seat', 'm', 'rules', 'bots', 'timer', 'id', 'name', 'token', 'v', 'extra'];
const RAW = ['', 'null', '[]', '{', '{"t":', '"hello"', '1e999', 'x'.repeat(5000), '['.repeat(1000) + ']'.repeat(1000),
  '{"t":"setup","rules":{"__proto__":{"polluted":1}},"bots":[null,null,null,null],"timer":0}',
  '{"t":"move","m":{"__proto__":{"polluted":1}}}',
  '{"t":"sit","seat":1,"__proto__":{"polluted":1}}',
  '{"t":"move","m":{"constructor":{"prototype":{"polluted":1}}}}'];

function junk() {
  const k = rnd(10);
  if (k === 0) return pick(RAW);
  if (k === 1) return JSON.stringify(pick(VALUES));
  const o = { t: pick(TYPES) };
  for (let i = rnd(4); i > 0; i--) o[pick(KEYS)] = pick(VALUES);
  if (k < 5) o.m = pick([{ play: pick(VALUES) }, { bid: pick(VALUES), suit: pick(VALUES) }, { trump: pick(VALUES) }, { pass: pick(VALUES) }, pick(VALUES)]);
  if (k === 5) o.bots = [pick(VALUES), pick(VALUES), pick(VALUES), pick(VALUES)];
  return JSON.stringify(o);
}

(async () => {
  const env = H.newEnv({ seed: 21 });
  await env.room.create('tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 2 });
  await a.send({ t: 'setup', rules: {}, bots: [null, { level: 'easy', style: 0 }, null, { level: 'easy', style: 0 }], timer: 0 });
  await a.send({ t: 'start' });
  const senders = [a, b, env.connect()];
  let refused = 0;
  for (let i = 0; i < 4000; i++) {
    const c = pick(senders);
    if (c.closed) continue;
    const before = JSON.stringify(env.room.st), n = c.msgs.length;
    await c.send(junk());
    if (c.msgs.slice(n).some(m => m.t === 'error')) {
      refused++;
      assert.strictEqual(JSON.stringify(env.room.st), before, 'a refused message changed the room');
    }
    if (i % 5 === 4) await env.tick(1000);
  }
  assert.ok(refused > 2000, `only ${refused} refused`);
  assert.strictEqual(({}).polluted, undefined);
  assert.strictEqual(Object.prototype.polluted, undefined);
  assert.deepStrictEqual(env.errors, []);
  assert.strictEqual(env.room.dead, false);
  const h = env.room.st.handNo;
  assert.ok(await H.drive(env, [a, b], () => env.room.st.handNo > h + 1), 'the room still plays normally');
  assert.deepStrictEqual(env.errors, []);
  console.log('mp_fuzz: all passed');
})().catch(e => { console.error(e); process.exit(1); });
```

- [ ] **Step 4: Run it**

Run: `node tests/mp_fuzz.js`
Expected: `mp_fuzz: all passed`. As with privacy, a failure is a bug in `server/`, not in the test.

- [ ] **Step 5: Run the multiplayer tests in CI**

In `.github/workflows/deploy.yml`, in the step that runs the Node tests, add these lines right after the line `node tests/i18n.js`, with the same indentation:

```
          node tests/mp_protocol.js
          node tests/mp_contract.js
          node tests/mp_room.js
          node tests/mp_privacy.js
          node tests/mp_fuzz.js
```

Check the edit: `grep -n "node tests/mp_" .github/workflows/deploy.yml` lists five lines.

- [ ] **Step 6: Update `CLAUDE.md`**

In "Repository layout", after the `tests/` bullet, add:

```
- `server/`: the multiplayer server (design `docs/superpowers/specs/2026-11-29-multiplayer-design.md`, first plan `docs/superpowers/plans/2026-11-30-multiplayer-server-core.md`). `room.js` (seats, host, lobby, timers, scores, storage and limits; no game rules), `protocol.js` (the strict message checker, names, rules, allowed origins, `VERSION`), `ids.js` (room codes, tokens and their hashes), `turn.js` (turning seats so each player sits at 0), `games/` (one module per game wrapping its wasm, listed in `games/index.js`; only Tarneeb so far). No packages and no Node-only APIs, so the same code runs on Cloudflare.
```

In the Tests paragraph, after `node tests/i18n.js`, add ``and `node tests/mp_protocol.js`, `node tests/mp_contract.js`, `node tests/mp_room.js`, `node tests/mp_privacy.js`, `node tests/mp_fuzz.js` (the multiplayer server, with fake clients, a fake clock and an in-memory store)``.

In "Roadmap", replace the "Now" line with:

```
Now: multiplayer. Done: the server core with Tarneeb (Room, protocol, limits, storage, tests). Next plans: the 400 and Leekha modules (with Leekha's export that loads a deal before passing), the Cloudflare adapter (needs Ali's Cloudflare account and an approved, pinned `wrangler`), then `web/mp.js` and the pages.
```

and remove "multiplayer (draft design, ...)" from the "Later" line, keeping "better playout heuristics for bot strength".

- [ ] **Step 7: Run every test the CI runs**

Run: `for t in rules_crosscheck solver_vs_bruteforce save_restore tarneeb_rules tarneeb_review stats i18n mp_protocol mp_contract mp_room mp_privacy mp_fuzz; do node tests/$t.js > /dev/null || echo "FAILED $t"; done; echo done`
Expected: only `done` is printed.

- [ ] **Step 8: Commit**

```bash
git add tests/mp_privacy.js tests/mp_fuzz.js .github/workflows/deploy.yml CLAUDE.md
git commit -m "Test multiplayer privacy and junk messages, run the tests in CI

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
