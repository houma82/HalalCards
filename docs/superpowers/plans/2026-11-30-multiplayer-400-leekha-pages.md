# Multiplayer page, part 2: online 400 and Leekha

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Friends can create, join and play 400 and Leekha rooms from those games' pages, as they already can for Tarneeb: the lobby, the rules, bots, the move timer, passing in Leekha, the hand dialog with Best play, the review and Copy hand, Next hand and Rematch, in English or Arabic.

**Architecture:** The glue every game page needs to go online moves out of `web/tarneeb.html` into a new `web/mp-page.js` (global `MPPage`, browser only, with a Node test that gives it fake browser globals): creating a room, starting a room (name ask, `MP.Connection`, the one-at-a-time message queue, the end dialog, `MPUI.init`, waking on `visibilitychange`), capped animations and seat names from the lobby. Tarneeb is moved onto it first with no change in behaviour. `web/mp.js` learns the 400 and Leekha message shapes. The server adds `dealer` to the 400 and Leekha views (both pages show a dealer chip). Then the 400 page and the Leekha page each get an online mode built like Tarneeb's: `V` comes from the server's view, events drive the existing animations and the log, moves are sent, and the finished hand's record is loaded into the page's own engine so the hand dialog, Best play, the review and Copy hand work unchanged.

**Tech Stack:** Plain browser JavaScript (no packages), Node 26.12.1 tests, the existing Cloudflare Worker (`wrangler` 4.166.0, installed outside the repository).

**Spec:** `docs/superpowers/specs/2026-11-29-multiplayer-design.md` (sections Seats and views, Protocol, The page, Order of work step 5). The CSP and the Online statistics heading, also in step 5, are not in this plan.

## Global Constraints

- No packages, no installs. Pages make no requests except to the game server; system fonts only.
- Server address: `https://halalcards-rooms.houma.workers.dev`; pages served from `localhost` or `127.0.0.1` use `http://127.0.0.1:8787` (`wrangler dev`).
- WebSockets are accepted only with an `Origin` of `https://houma82.github.io`; `http://localhost` and `http://127.0.0.1` only on a local `wrangler dev` (`--var DEV:1`).
- Protocol `VERSION` stays 3 (`server/protocol.js`, `web/mp.js`). Adding `dealer` to two views does not break the published Tarneeb page, which never reads 400 or Leekha messages.
- Rooms need two seated players: Start and Rematch are refused with `mp.needTwo` otherwise, and a player left alone finishes the hand, then the room ends after 30 seconds (`mp.alone`, `mp.endedAlone`).
- Names: 1 to 16 characters after trimming, with control, zero-width, bidi and markup characters removed by the server and again by the page (`MP.cleanName`). Pages show names only through `I18n.seatName` (cleaned and isolated) or `textContent`; a name inside a sentence is wrapped with `I18n.isolate`.
- The page reads every server message through `MP.read`, which checks types, ranges and lengths per game and drops anything else.
- Room links carry only the code (`leekha.html?room=KTBRM`); the rejoin token lives in localStorage, never in a URL.
- Online, these are off: the coach (hints, flags, coach figures), undo, replay, claims, statistics, Leekha's `stopAtPoints`, and settings that change the game. `autoForced` and the animation speed still work.
- Online, a page never writes the room's rules into its saved solo settings.
- New text has English and Arabic: shared text under `mp.` in `web/text-common.js`, game text under `fh.` (`web/text-400.js`) or `lk.` (`web/text-leekha.js`). Standard Arabic in simple words, Western digits, no Latin letters in Arabic. `node tests/i18n.js` must pass after every task that touches a page.
- Plain English in code, comments and commits: no em or en dashes.
- Commits: `git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit`, with the message ending in `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Work on `main`; never push without Ali's OK. Every deploy needs Ali's OK.
- Shell: `export PATH=$HOME/.nvm/versions/node/v26.12.1/bin:$PATH` before any `node` command.

## Review Focus

1. A Leekha player who does not pass in time (away, or a phone in a pocket). Expected: the other three wait on "Waiting for the others to pass." with the passed players marked; when the shared pass timer runs out, the server passes for them, and their page shows the cards passed for them in the log and the received-cards panel like everyone else. (Task 2 test "a player whose pass time runs out gets their own pass back"; Task 6 browser check.)
2. A page that falls behind: a hidden tab or a phone back from another app gets many views at once, and a reconnect sends the last `handOver` again. Expected: messages are handled strictly one at a time and in order, a view with others queued behind it is drawn without animation, a stuck animation holds the queue for 2.5 seconds at most, and a repeated `handOver` opens the hand dialog once. (Task 1 `tests/mp_page.js`.)
3. A 400 or Leekha message that does not fit the game: a Tarneeb-shaped view, a bid of 1, a pass of two cards, a Leekha `over` with an unknown winner or no losers, scores for two teams. Expected: dropped by the reader; the real shapes, including a Leekha individual game's `over` with no winner and a team draw's `winner: -1`, are accepted. (Task 3 reader tests, with every message of real 400 and Leekha games run through the reader.)
4. A hostile name (`<img src=x onerror=alert(1)>`, bidi overrides) on a 400 or Leekha seat. Expected: shown as cleaned, isolated text in the seats, the log, "Badr passed you", the notices, the lobby (including Leekha's bot style names) and the hand dialog; no element or attribute created. (Task 1 and Task 5 additions to `tests/mp_names.js`; Task 7 browser check.)
5. Leekha rules in a room differ from the device's solo settings (for example the room is Individual and the device plays Partnership). Expected: the review, Best play and Copy hand use the room's rules; the server's `over` decides the end of the game; after leaving the room, the saved solo settings in `leekha-settings` are unchanged. (Task 3 reader test for both `over` shapes; Task 6 browser check of localStorage after an online game.)

---

### Task 1: web/mp-page.js, with Tarneeb moved onto it

**Files:**
- Create: `web/mp-page.js`
- Create: `tests/mp_page.js`
- Modify: `web/tarneeb.html` (online section, lines 922 to 1094; the `M` object at line 624; script tags)
- Modify: `web/sw.js` (cache `./mp-page.js`)
- Modify: `tests/i18n.js` (read `mp-page.js`)
- Modify: `tests/mp_names.js` (scan `mp-page.js`; every game page draws names through `I18n.seatName`)
- Modify: `.github/workflows/deploy.yml` (run `tests/mp_page.js`)

**Interfaces:**
- Consumes: `MP` (`loadName`, `saveName`, `loadToken`, `createRoom`, `serverFor`, `Connection`), `MPUI` (`askName`, `init`, `asks`, `timer`, `ended`, `show`, `onLeave`), `I18n` (`t`, `setNames`, `isolate`).
- Produces (global `MPPage`, also `module.exports`):
  - `MPPage.state(extra)` returns `{ on: false, code: null, conn: null, lobby: null, host: false, events: [], queue: Promise.resolve(), record: null, recordKey: '', turnKey: '', behind: 0, ...extra }`.
  - `MPPage.capMs` (2500) and `MPPage.capped(promise)`: resolves when the promise does or after `capMs`.
  - `MPPage.names(lobbyMsg)`: `I18n.setNames` from the lobby, seat 0 left to "You" only when seated.
  - `MPPage.serverOpts()`: `{ fetch, server }` for `MP.createRoom` and `MP.Connection`.
  - `MPPage.create({ game, file, setMsg })`: asks the name, creates the room, sets `mp-made` in sessionStorage, `location.replace(file + '?room=' + code)`.
  - `MPPage.start(o)` returns `true`, or `false` after going back to solo play when the name ask is cancelled. `o = { M, code, game, file, rules, styleNames, roomButton, setMsg, lobby(m), view(V), handOver(m), error(m), notice(m) }`. It handles `event` (pushed to `M.events`), `asks` (`MPUI.asks`), `notice` (unless `o.notice(m)` returns true, `setMsg({ k, p })` with the name isolated), the `M.lobby` / `M.host` / names part of `lobby`, and drops a `handOver` whose record equals the last one. `o.notice` and `o.styleNames` are optional.

- [ ] **Step 1: Write the failing test**

Create `tests/mp_page.js`:

```js
'use strict';
// web/mp-page.js with fake browser globals: the message queue, repeated hand records, notices and the name ask.
const assert = require('assert');
const replaced = [];
const store = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
global.localStorage = store();
global.sessionStorage = store();
global.document = { hidden: false, body: { classList: { add() {} } }, addEventListener() {} };
global.location = { hostname: 'localhost', search: '', origin: 'http://localhost:8000', pathname: '/leekha.html', replace: u => replaced.push(u) };
global.WebSocket = function () {};
global.I18n = require('../web/i18n.js');
I18n.add(require('../web/text-common.js'));
I18n.init();
let conn = null;
class FakeConn { constructor(o) { this.o = o; this.started = false; conn = this; } start() { this.started = true; } wake() {} send() { return true; } }
global.MP = { ...require('../web/mp.js'), Connection: FakeConn };
const asked = [];
global.MPUI = { askName: async n => { asked.push(n); return 'Ali'; }, init() {}, asks() {}, timer() {}, ended() {}, show() {}, lobby() {} };
const P = require('../web/mp-page.js');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const button = () => ({ dataset: {}, textContent: '', onclick: null });
function opts(M, log) {
  return {
    M, code: 'BCDFG', game: 'leekha', file: 'leekha.html', rules: [], roomButton: button(), setMsg: e => log.push(['msg', e]),
    lobby: m => log.push(['lobby', m.hand]), error: m => log.push(['error', m.k]), handOver: m => log.push(['handOver', m.record.n]),
    view: async V => { log.push(['view start', V.n, M.behind]); await sleep(5); log.push(['view end', V.n]); },
  };
}

test('right after creating a room the name is not asked; the room button opens the room', async () => {
  localStorage.setItem('mp-name', 'Ali');
  sessionStorage.setItem('mp-made', 'BCDFG');
  const M = P.state(), o = opts(M, []);
  assert.strictEqual(await P.start(o), true);
  assert.deepStrictEqual(asked, []);
  assert.ok(M.on && M.code === 'BCDFG' && conn.started);
  assert.strictEqual(sessionStorage.getItem('mp-made'), null, 'the flag is used once');
  assert.strictEqual(o.roomButton.dataset.t, 'mp.room');
  assert.strictEqual(conn.o.game, 'leekha');
});

test('messages are handled one at a time and in order, queued views are counted, a repeated record is dropped', async () => {
  const M = P.state(), log = [];
  await P.start(opts(M, log));
  const send = m => conn.o.onMessage(m);
  send({ t: 'view', V: { n: 1 } });
  send({ t: 'event', seat: 1, move: { play: 3 } });
  send({ t: 'view', V: { n: 2 } });
  send({ t: 'handOver', record: { n: 7 }, scores: [], over: null });
  send({ t: 'handOver', record: { n: 7 }, scores: [], over: null });
  await M.queue;
  assert.deepStrictEqual(log, [['view start', 1, 2], ['view end', 1], ['view start', 2, 1], ['view end', 2], ['handOver', 7]]);
  assert.deepStrictEqual(M.events, [{ t: 'event', seat: 1, move: { play: 3 } }], 'events wait for the view that includes them');
  assert.strictEqual(M.behind, 0);
});

test('notices isolate names, a page can take a notice itself, and errors reach the page', async () => {
  const M = P.state(), log = [];
  await P.start({ ...opts(M, log), notice: m => m.k === 'mp.thrown' });
  conn.o.onMessage({ t: 'notice', k: 'mp.back', p: { name: 'Badr' } });
  conn.o.onMessage({ t: 'notice', k: 'mp.thrown', p: {} });
  conn.o.onMessage({ t: 'error', k: 'mp.illegal', p: {} });
  await M.queue;
  assert.deepStrictEqual(log, [['msg', { k: 'mp.back', p: { name: '⁨Badr⁩' } }], ['error', 'mp.illegal']]);
  conn.o.onState('reconnecting');
  assert.deepStrictEqual(log[log.length - 1], ['msg', { k: 'mp.reconnecting' }]);
});

test('the lobby sets the seat names and the host before the page sees it', async () => {
  const M = P.state(), log = [];
  await P.start(opts(M, log));
  const seats = ['Ali', 'Badr', null, null].map((name, i) => ({ name, bot: null, connected: true, host: i === 0 }));
  conn.o.onMessage({ t: 'lobby', seats, seated: true, host: true, hand: 2 });
  await M.queue;
  assert.strictEqual(I18n.seatName(1), '⁨Badr⁩');
  assert.strictEqual(I18n.seatName(0), I18n.t('c.seat0'));
  assert.ok(M.host && M.lobby.hand === 2);
  assert.deepStrictEqual(log, [['lobby', 2]]);
  I18n.setNames(null);
});

test('a stuck animation holds the queue for capMs at most', async () => {
  P.capMs = 20;
  const t0 = Date.now();
  await P.capped(new Promise(() => {}));
  assert.ok(Date.now() - t0 < 1000);
  assert.strictEqual(await P.capped(Promise.resolve(5)), 5);
  P.capMs = 2500;
});

test('creating a room asks the name and opens the page for the room', async () => {
  MP.createRoom = async game => ({ code: game === 'leekha' ? 'KTBRM' : 'XXXXX' });
  const log = [];
  await P.create({ game: 'leekha', file: 'leekha.html', setMsg: e => log.push(e) });
  assert.strictEqual(sessionStorage.getItem('mp-made'), 'KTBRM');
  assert.strictEqual(replaced[replaced.length - 1], 'leekha.html?room=KTBRM');
  assert.deepStrictEqual(log, [{ k: 'mp.creating' }]);
  MP.createRoom = async () => ({ err: 'mp.tooFast' });
  await P.create({ game: 'leekha', file: 'leekha.html', setMsg: e => log.push(e) });
  assert.deepStrictEqual(log[log.length - 1], { k: 'mp.tooFast' });
});

test('cancelling the name goes back to solo play', async () => {
  MPUI.askName = async () => null;
  localStorage.setItem('mp-name', '');
  const M = P.state();
  assert.strictEqual(await P.start(opts(M, [])), false);
  assert.strictEqual(replaced[replaced.length - 1], 'leekha.html');
  assert.strictEqual(M.conn, null);
});

(async () => {
  for (const [name, fn] of tests) { await fn(); console.log('ok:', name); }
  console.log('mp_page: all passed');
})().catch(e => { console.error(e); process.exit(1); });
```

In `tests/mp_names.js`, before the last line, add:

```js
// mp-page.js isolates names in notices and builds no HTML; every game page draws seat names through I18n.seatName.
const web = f => require('fs').readFileSync(require('path').join(__dirname, '..', 'web', f), 'utf8');
const pg = web('mp-page.js');
assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(pg), 'mp-page.js never builds HTML from strings');
assert.ok(/I18n\.isolate\(m\.p\.name\)/.test(pg), 'mp-page.js isolates names in notices');
for (const f of ['tarneeb.html']) {
  const src = web(f);
  assert.ok(/const name = s => I18n\.seatName\(s\);/.test(src), f + ' draws seat names through I18n.seatName');
  assert.ok(src.includes('<script src="mp-page.js"></script>'), f + ' loads mp-page.js');
}
```

(Tasks 4 and 5 add `four-hundred.html` and `leekha.html` to that list.)

- [ ] **Step 2: Run the tests to see them fail**

Run: `export PATH=$HOME/.nvm/versions/node/v26.12.1/bin:$PATH; node tests/mp_page.js; node tests/mp_names.js`
Expected: FAIL: `Cannot find module '../web/mp-page.js'`, and `mp_names` fails reading `mp-page.js` (ENOENT).

- [ ] **Step 3: Write web/mp-page.js**

```js
// Online play glue shared by the game pages: creating a room, joining it, the queue of server messages,
// capped animations and seat names. Browser only; tests/mp_page.js runs it with fake globals.
(function (root) {
  'use strict'; // i18n-ok
  const P = { capMs: 2500 };
  const store = () => root.localStorage;

  // M: the page's online state. Pages add their own fields through extra.
  P.state = extra => ({ on: false, code: null, conn: null, lobby: null, host: false, events: [], queue: Promise.resolve(),
    record: null, recordKey: '', turnKey: '', behind: 0, ...extra });

  P.serverOpts = () => ({ fetch: (...a) => root.fetch(...a), server: root.MP.serverFor(root.location.hostname) });

  // An animation in a tab the browser stops drawing may never finish; the next server message must not wait on it.
  P.capped = p => Promise.race([p, new Promise(r => root.setTimeout(r, P.capMs))]);

  // Seat 0 is you only when you hold a seat; until then it is the seat you would take.
  P.names = m => root.I18n.setNames(m.seats.map((s, i) => (i === 0 && m.seated ? null : s.name)));

  // Settings, Play with friends.
  P.create = async o => {
    const nm = await root.MPUI.askName(root.MP.loadName(store()));
    if (!nm) return;
    root.MP.saveName(store(), nm);
    o.setMsg({ k: 'mp.creating' });
    const r = await root.MP.createRoom(o.game, P.serverOpts());
    if (r.err) { o.setMsg({ k: r.err }, true); return; }
    try { root.sessionStorage.setItem('mp-made', r.code); } catch (e) {} // i18n-ok
    root.location.replace(o.file + '?room=' + r.code); // i18n-ok
  };

  P.start = async o => {
    const { M, code } = o, MP = root.MP, MPUI = root.MPUI, back = () => root.location.replace(o.file);
    M.on = true;
    M.code = code;
    root.document.body.classList.add('online');
    o.roomButton.dataset.t = 'mp.room';
    o.roomButton.textContent = root.I18n.t('mp.room');
    o.roomButton.onclick = () => MPUI.show();
    // Ask for the name only on a first visit to this room: not after creating it here, nor when this device holds a seat.
    const saved = MP.loadName(store());
    let made = false;
    try { made = root.sessionStorage.getItem('mp-made') === code; root.sessionStorage.removeItem('mp-made'); } catch (e) {} // i18n-ok
    const nm = saved && (made || MP.loadToken(store(), code)) ? saved : await MPUI.askName(saved);
    if (!nm) { back(); return false; }
    MP.saveName(store(), nm);
    const handle = async m => {
      if (m.t === 'lobby') { M.lobby = m; M.host = m.host; P.names(m); return o.lobby(m); }
      if (m.t === 'event') { M.events.push(m); return; }
      if (m.t === 'view') return o.view(m.V);
      if (m.t === 'handOver') {
        const key = JSON.stringify(m.record);
        if (key === M.recordKey) return; // sent again after a reconnect
        M.recordKey = key;
        return o.handOver(m);
      }
      if (m.t === 'asks') return MPUI.asks(m.list);
      if (m.t === 'notice') {
        if (!(o.notice && o.notice(m))) o.setMsg({ k: m.k, p: m.p.name !== undefined ? { name: root.I18n.isolate(m.p.name) } : {} });
        return;
      }
      if (m.t === 'error') return o.error(m);
    };
    M.conn = new MP.Connection({
      code, game: o.game, name: nm, ...P.serverOpts(), WebSocket: root.WebSocket, storage: store(),
      timers: { set: (ms, fn) => root.setTimeout(fn, ms), clear: id => root.clearTimeout(id), now: () => Date.now() },
      // Server messages are handled one at a time, so animations finish before the next view is drawn.
      onMessage: m => {
        if (m.t === 'view') M.behind++;
        M.queue = M.queue.then(() => handle(m)).catch(e => console.error('online', e)).finally(() => { if (m.t === 'view') M.behind--; });
      },
      onState: (st, k) => {
        if (st === 'reconnecting') o.setMsg({ k: 'mp.reconnecting' });
        if (st === 'open') o.setMsg('');
        if (st === 'stopped' && k !== null) { MPUI.timer(0); MPUI.ended(k, back); }
      },
    });
    MPUI.init({ conn: M.conn, code, game: o.game, rules: o.rules, styleNames: o.styleNames, link: root.location.origin + root.location.pathname + '?room=' + code });
    MPUI.onLeave = back;
    root.document.addEventListener('visibilitychange', () => { if (!root.document.hidden) M.conn.wake(); });
    M.conn.start();
    return true;
  };

  root.MPPage = P;
  if (typeof module === 'object' && module.exports) module.exports = P;
})(typeof window !== 'undefined' ? window : globalThis);
```

- [ ] **Step 4: Run the new test**

Run: `node tests/mp_page.js`
Expected: `mp_page: all passed` (`mp_names` still fails until Step 5 adds the script tag).

- [ ] **Step 5: Move Tarneeb onto it**

In `web/tarneeb.html`:
- Load `<script src="mp-page.js"></script>` right after `<script src="mp-ui.js"></script>`.
- Line 624: `const M = MPPage.state({ tricks: null });` (keep the comment above it).
- Replace `backSolo`, `serverOpts`, `startOnline` and `createOnline` (lines 923 to 971) with:

```js
async function startOnline(code) {
  V = null; // the engine's own table means nothing online
  S.rules = { difficulty: 'normal', scoring: 0, kaboot: true, suitLimit: true, target: 41, shuffle: 0, styles: NO_STYLES.slice() };
  S.phase = 'lobby';
  await MPPage.start({ M, code, game: GAME, file: 'tarneeb.html', rules: TB_RULES, roomButton: $('btnNew'), setMsg, // i18n-ok
    lobby: onlineLobby, view: onlineView, handOver: onlineHandOver, error: onlineError });
}
function createOnline() {
  $('dlgSettings').close('cancel');
  return MPPage.create({ game: GAME, file: 'tarneeb.html', setMsg }); // i18n-ok
}
function onlineError(m) { S.busy = false; setMsg(E(m.k), true); if (V) render(); }
```

- Delete `onlineMessage` (lines 973 to 982): `MPPage.start` routes the messages now.
- In `onlineLobby`, delete the first four lines (`M.lobby = m;`, `M.host = m.host;`, the comment and the `I18n.setNames` line): `MPPage.start` does them before calling it.
- Delete `const capped = ...` (line 1014) and its comment; in `onlineView` write `MPPage.capped(` in place of the three `capped(` calls.
- In `onlineHandOver`, delete the first three lines (`const key = ...`, the `recordKey` check, `M.recordKey = key;`).
- Check nothing else uses the deleted names: `grep -n "backSolo\|serverOpts\|onlineMessage\|[^.]capped(" web/tarneeb.html` prints nothing.

In `web/sw.js`, add `'./mp-page.js'` after `'./mp-ui.js'` in `FILES`.

In `tests/i18n.js`: add `'mp-page.js'` to the `sources` list (line 97) and to the list of files without review CSS (line 114: `['index.html', 'stats.js', 'mp.js', 'mp-ui.js', 'mp-page.js']`).

In `.github/workflows/deploy.yml`, add `node tests/mp_page.js` after `node tests/mp_names.js`.

- [ ] **Step 6: Run the checks**

Run: `node tests/mp_page.js && node tests/mp_names.js && node tests/i18n.js && node tests/mp_client.js`
Expected: all pass.

- [ ] **Step 7: Check Tarneeb in the browser**

Start the local server pair (as in Task 7 Step 2), open `http://localhost:8000/tarneeb.html`, Settings, Play with friends, name "Ali"; the room dialog opens with no name ask. Open `http://127.0.0.1:8000/tarneeb.html?room=<code>` in a second tab, name "Badr", sit both, Start, play two tricks, check the log, the timer, a notice when one tab reloads ("Badr is back"), and that solo play at `http://localhost:8000/tarneeb.html` still starts a game.
Expected: same behaviour as before the move, no console errors (`read_console_messages`).

- [ ] **Step 8: Commit**

```bash
git add web/mp-page.js tests/mp_page.js web/tarneeb.html web/sw.js tests/i18n.js tests/mp_names.js .github/workflows/deploy.yml
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -F - <<'EOF'
Move the online glue every game page needs into mp-page.js, with Tarneeb on it

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

### Task 2: Server: the 400 and Leekha views name the dealer

**Files:**
- Modify: `server/games/400.js` (view, line 62)
- Modify: `server/games/leekha.js` (view, line 95)
- Test: `tests/mp_room.js`

**Interfaces:**
- Produces: 400 `view.dealer` and Leekha `view.dealer` (the hand's dealer, turned to the viewer: `T.seat(dealer, seat)`).

- [ ] **Step 1: Write the failing tests**

In `tests/mp_room.js`, after the test "lobby says whether you are seated, and Tarneeb views name the dealer", add:

```js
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
```

- [ ] **Step 2: Run to see the first fail**

Run: `node tests/mp_room.js`
Expected: FAIL in "400 and Leekha views name the dealer" (`undefined !== <n>`). The pass timeout test already passes once the first is fixed; it pins down what Task 6 relies on.

- [ ] **Step 3: Add the field**

`server/games/400.js`, in `view`, the line starting `phase: ph, turn:` ends with `tricksDone: W.get_tricks_done(),`; add ` dealer: T.seat(dealer, seat),` after it.

`server/games/leekha.js`, in `view`, same: after `tricksDone: W.get_tricks_done(),` add ` dealer: T.seat(dealer, seat),`.

- [ ] **Step 4: Run the server tests**

Run: `node tests/mp_room.js && node tests/mp_games.js && node tests/mp_privacy.js && node tests/mp_contract.js && node tests/mp_fuzz.js && node tests/mp_cloudflare.js && node tests/mp_worker.js`
Expected: all pass. (`mp_privacy.js` scans only card arrays, so a seat number is fine. A restarted room compares whole views in "a restarted room rebuilds every phase", which now also checks that `dealer` survives a restart.)

- [ ] **Step 5: Commit**

```bash
git add server/games/400.js server/games/leekha.js tests/mp_room.js
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -F - <<'EOF'
Name the dealer in 400 and Leekha views, for the pages' dealer chip

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

The deployed server needs this before the pages are pushed (Task 7).

### Task 3: web/mp.js reads 400 and Leekha messages

**Files:**
- Modify: `web/mp.js` (`ONLINE`, line 12; checks next to `TARNEEB`, lines 54 to 66)
- Test: `tests/mp_client.js`

**Interfaces:**
- Consumes: the server shapes in `server/games/400.js` and `server/games/leekha.js` (`view`, `publicMove`, `handResult` record, `turnRecord`, `turnOver`), with `dealer` from Task 2.
- Produces: `MP.read(text, '400')` and `MP.read(text, 'leekha')`; `MP.ONLINE` is `['tarneeb', '400', 'leekha']`.

- [ ] **Step 1: Write the failing tests**

In `tests/mp_client.js`, after "the reader accepts every message of a real game, its lobby and a late join", add:

```js
for (const [game, rules] of [['400', { target: 31, win13: true }], ['leekha', {}], ['leekha', { partnership: false }]]) {
  test(`the reader accepts every message of a real ${game} game ${JSON.stringify(rules)}`, async () => {
    const seen = new Set();
    const env = H.newEnv({ seed: 11 });
    await env.room.create(game);
    const a = await env.join('Ali'), b = await env.join('Badr');
    await a.send({ t: 'sit', seat: 0 });
    await b.send({ t: 'sit', seat: 2 });
    await a.send({ t: 'setup', rules, bots: [null, { level: 'easy', style: 1 }, null, { level: 'easy', style: 4 }], timer: 30 });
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
  assert.deepStrictEqual(MP.ONLINE, ['tarneeb', '400', 'leekha']);
  const ev = (game, move) => MP.read(JSON.stringify({ t: 'event', seat: 1, move }), game);
  assert.ok(ev('400', { bid: 13 }) && ev('400', { bid: 2 }) && ev('400', { play: 51 }));
  for (const m of [{ bid: 1 }, { bid: 14 }, { bid: 7, suit: 2 }, { bid: 0 }, { trump: 1 }, { pass: true }]) assert.strictEqual(ev('400', m), null, JSON.stringify(m));
  assert.ok(ev('leekha', { pass: true }) && ev('leekha', { pass: [1, 2, 3] }) && ev('leekha', { play: 0 }));
  for (const m of [{ pass: false }, { pass: [1, 2] }, { pass: [1, 1, 2] }, { pass: [1, 2, 52] }, { bid: 7 }, { pass: true, play: 1 }]) assert.strictEqual(ev('leekha', m), null, JSON.stringify(m));
  const deal = [0, 1, 2, 3].map(s => Array.from({ length: 13 }, (_, i) => s * 13 + i));
  const lk = { dealer: 1, leader: 2, passes: [[0, 1, 2], [13, 14, 15], [26, 27, 28], [39, 40, 41]], dealt: deal, play: [], points: [0, 13, 10, 13], qsTaker: 1 };
  const ho = (game, record, scores, over) => MP.read(JSON.stringify({ t: 'handOver', record, scores, over }), game);
  assert.ok(ho('leekha', lk, [0, 13, 10, 13], null));
  assert.ok(ho('leekha', lk, [101, 13, 10, 13], { losers: [0] }), 'individual: no winner');
  assert.ok(ho('leekha', lk, [101, 101, 0, 0], { winner: -1, losers: [0, 1] }), 'team draw');
  assert.ok(ho('leekha', lk, [101, 13, 10, 13], { winner: 1, losers: [0] }));
  for (const over of [{ winner: 2, losers: [0] }, { losers: [] }, { losers: [0, 0] }, { winner: 1 }, { losers: [0], x: 1 }])
    assert.strictEqual(ho('leekha', lk, [101, 13, 10, 13], over), null, JSON.stringify(over));
  assert.strictEqual(ho('leekha', lk, [0, 13], null), null, 'four scores in Leekha');
  assert.strictEqual(ho('leekha', { ...lk, passes: lk.passes.slice(0, 3) }, [0, 0, 0, 0], null), null);
  const fh = { dealer: 0, dealt: deal, bids: [[1, 3, 2], [2, 4, 2], [3, 2, 2], [0, 5, 2]], play: [], tricks: [3, 4, 2, 4], delta: [5, 3, -2, 4], made13: -1 };
  assert.ok(ho('400', fh, [5, 3, -2, 4], null) && ho('400', fh, [41, 3, -2, 4], { winner: 0 }));
  assert.strictEqual(ho('400', { ...fh, bids: fh.bids.slice(0, 3) }, [5, 3, -2, 4], null), null, 'four bids');
  assert.strictEqual(ho('400', fh, [5, 3], null), null, 'four scores in 400');
  assert.strictEqual(ho('400', fh, [41, 3, -2, 4], { winner: -1 }), null);
});
```

- [ ] **Step 2: Run to see them fail**

Run: `node tests/mp_client.js`
Expected: FAIL: "refused: {"t":"lobby",..." for the 400 game (no checks for '400' yet, so every game message is refused).

- [ ] **Step 3: Write the checks**

In `web/mp.js`:
- Line 12: `const ONLINE = ['tarneeb', '400', 'leekha'];`
- Before `const TARNEEB`, add `const deal = d => Array.isArray(d) && d.length === 4 && d.every(h => cards(h, 13) && h.length === 13) && new Set(d.flat()).size === 52;` and in `TARNEEB.record` replace `Array.isArray(r.dealt) && r.dealt.length === 4 && r.dealt.every(h => cards(h, 13) && h.length === 13) && new Set(r.dealt.flat()).size === 52` with `deal(r.dealt)`.
- After `TARNEEB`, replace `const GAME_CHECKS = { tarneeb: TARNEEB };` with:

```js
  const FOUR = {
    view: V => shape(V, ['phase', 'turn', 'bidTurn', 'leader', 'tricksDone', 'dealer', 'bids', 'tricks', 'trick', 'counts', 'lastTrick',
      'lastLeader', 'hand', 'legal', 'legalBids']) &&
      [0, 2, 3, 4].includes(V.phase) && [V.turn, V.bidTurn, V.leader, V.dealer, V.lastLeader].every(seat) && isInt(V.tricksDone, 0, 13) &&
      ints(V.bids, 0, 13, 4, 4) && ints(V.tricks, 0, 13, 4, 4) && cards(V.trick, 4) && ints(V.counts, 0, 13, 4, 4) &&
      ints(V.lastTrick, -1, 51, 4, 4) && cards(V.hand, 13) && cards(V.legal, 13) && ints(V.legalBids, 2, 13, 0, 12),
    move: m => (shape(m, ['bid']) && isInt(m.bid, 2, 13)) || (shape(m, ['play']) && isInt(m.play, 0, 51)),
    record: r => shape(r, ['dealer', 'dealt', 'bids', 'play', 'tricks', 'delta', 'made13']) && isInt(r.dealer, 0, 3) && deal(r.dealt) &&
      Array.isArray(r.bids) && r.bids.length === 4 && r.bids.every(b => ints(b, 0, 13, 3, 3) && isInt(b[0], 0, 3) && isInt(b[1], 2, 13)) &&
      cards(r.play, 52) && ints(r.tricks, 0, 13, 4, 4) && ints(r.delta, -100, 100, 4, 4) && isInt(r.made13, -1, 1),
    scores: s => Array.isArray(s) && s.length === 4 && s.every(score),
    over: o => o === null || (shape(o, ['winner']) && isInt(o.winner, 0, 1)),
  };
  const LK_PHASES = ['pass', 'play', 'handOver'];
  const three = a => cards(a, 3) && (a.length === 0 || a.length === 3);
  const LEEKHA = {
    view: V => shape(V, ['phase', 'turn', 'leader', 'tricksDone', 'dealer', 'trick', 'counts', 'points', 'lastTrick', 'lastLeader',
      'passDone', 'passed', 'received', 'hand', 'legal']) &&
      LK_PHASES.includes(V.phase) && [V.turn, V.leader, V.dealer, V.lastLeader].every(seat) && isInt(V.tricksDone, 0, 13) &&
      cards(V.trick, 4) && ints(V.counts, 0, 13, 4, 4) && ints(V.points, 0, 36, 4, 4) && ints(V.lastTrick, -1, 51, 4, 4) &&
      Array.isArray(V.passDone) && V.passDone.length === 4 && V.passDone.every(bool) && three(V.passed) && three(V.received) &&
      cards(V.hand, 13) && cards(V.legal, 13),
    // Another player's pass is only { pass: true }; your own comes back with its cards.
    move: m => (shape(m, ['pass']) && (m.pass === true || (cards(m.pass, 3) && m.pass.length === 3))) || (shape(m, ['play']) && isInt(m.play, 0, 51)),
    record: r => shape(r, ['dealer', 'leader', 'passes', 'dealt', 'play', 'points', 'qsTaker']) && isInt(r.dealer, 0, 3) && isInt(r.leader, 0, 3) &&
      Array.isArray(r.passes) && r.passes.length === 4 && r.passes.every(p => cards(p, 3) && p.length === 3) && deal(r.dealt) &&
      cards(r.play, 52) && ints(r.points, 0, 36, 4, 4) && seat(r.qsTaker),
    scores: s => Array.isArray(s) && s.length === 4 && s.every(score),
    // Individual games name no winner; a team draw names -1.
    over: o => o === null || (shape(o, ['losers'], ['winner']) && ints(o.losers, 0, 3, 1, 4) && new Set(o.losers).size === o.losers.length &&
      (o.winner === undefined || isInt(o.winner, -1, 1))),
  };
  const GAME_CHECKS = { tarneeb: TARNEEB, 400: FOUR, leekha: LEEKHA };
```

- [ ] **Step 4: Run the client tests**

Run: `node tests/mp_client.js && node tests/mp_names.js && node tests/i18n.js`
Expected: all pass, including the three real games.

- [ ] **Step 5: Commit**

```bash
git add web/mp.js tests/mp_client.js
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -F - <<'EOF'
Read 400 and Leekha server messages, and let the picker join their rooms

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

### Task 4: Online mode in the 400 page

**Files:**
- Modify: `web/four-hundred.html`
- Modify: `tests/mp_names.js` (add `four-hundred.html` to the page list)

**Interfaces:**
- Consumes: `MPPage` (Task 1), `MP.read(..., '400')` (Task 3), 400 `view.dealer` (Task 2), `MPUI`, `I18n.seatName`.
- Produces: `four-hundred.html?room=<CODE>` plays online; Settings has "Play with friends"; moves sent are `{ bid }` and `{ play }`; `FH_RULES` (target 41 or 31, win13 No or Yes).

- [ ] **Step 1: Markup and CSS**

- After `<script src="stats.js"></script>` (line 499), load `<script src="mp.js"></script>`, `<script src="mp-ui.js"></script>` and `<script src="mp-page.js"></script>`.
- Give the coach panel (the `<div class="panel">` holding `<h2 data-t="c.coach">`, line 375) `id="coachPanel"`.
- Add `<div class="mp-timer" id="mpTimer" hidden></div>` in the felt, right before `<div class="center" id="center">`.
- Mark the settings dialog's Rules fieldset (line 404) and Computer players fieldset (line 410) `class="solo-only"`, the `claimEnd` label `class="opt solo-only"`, and the `value="apply"` button `class="btn primary solo-only"`.
- Before the Display fieldset (line 422), add:

```html
    <fieldset class="solo-only">
      <legend data-t="mp.playFriends">Play with friends</legend>
      <small class="hint" data-t="mp.playFriendsDesc">Creates a room online. Friends join with its code or link.</small>
      <div class="row"><button type="button" class="btn" id="btnFriends" data-t="mp.playFriends">Play with friends</button></div>
    </fieldset>
```

- In the hand dialog, before `<button class="btn primary" id="btnNext"></button>`, add `<button class="btn online-only" id="btnHandRoom" data-t="mp.room">Room</button>`.
- At the end of the first `<style>` block, copy the 16 rules from `/* Online play */` to `.chip.away { opacity: .7; }` in `web/tarneeb.html` (lines 301 to 316), unchanged.

- [ ] **Step 2: Engine glue and state**

- Line 506: `const name = s => I18n.seatName(s); // online, other players' names (cleaned and isolated)` (keep the `i18n-keys: c.seat0 ...` comment above it).
- Replace `eng` (lines 552 to 559) with Tarneeb's `eng` and `engOut` (tarneeb.html lines 591 to 599); in `onEngineMessage`, `V = view;` becomes `if (!M.on) V = view; // online, V comes from the server and the engine only replays finished hands`.
- After the `S` object, add:

```js
// ---------- Online play ----------
// M.on: this page plays a room on the server. V then comes from the server's view (already turned so you
// are seat 0), moves are sent instead of played, and the engine only replays finished hands for the review.
const GAME = '400';
const M = MPPage.state({ hand: null }); // hand: the finished hand's bids and tricks per seat, for the hand dialog
const STYLE_KEYS = Object.keys(STYLES); // in engine id order, 0 to 4
// The rules the host can set, with the settings dialog's labels; the first option is the server's default.
const FH_RULES = [
  { rule: 'target', label: 'c.gameTo', options: [[41, 'mp.n41'], [31, 'mp.n31']] },
  { rule: 'win13', label: 'fh.win13', options: [[false, 'mp.no'], [true, 'mp.yes']] },
];
```

and line 1493 `Stats.summarize(ST, statsDiff, '400', I18n.t)` becomes `Stats.summarize(ST, statsDiff, GAME, I18n.t)`.

- [ ] **Step 3: The online functions**

Add after `fillHandDialog` (line 835):

```js
async function startOnline(code) {
  V = null; // the engine's own table means nothing online
  S.rules = { difficulty: 'normal', target: 41, win13: false, styles: NO_STYLES.slice() };
  S.phase = 'lobby';
  await MPPage.start({ M, code, game: GAME, file: 'four-hundred.html', rules: FH_RULES, roomButton: $('btnNew'), setMsg, // i18n-ok
    lobby: onlineLobby, view: onlineView, handOver: onlineHandOver, error: onlineError,
    notice: m => m.k === 'mp.thrown' }); // the page says why the deal was thrown in (fh.newDeal)
}
function createOnline() {
  $('dlgSettings').close('cancel');
  return MPPage.create({ game: GAME, file: 'four-hundred.html', setMsg }); // i18n-ok
}
function onlineError(m) { S.busy = false; setMsg(E(m.k), true); if (V) render(); }

function onlineLobby(m) {
  S.rules = { ...S.rules, ...m.rules, styles: m.seats.map((s, i) => (i && s.name === null && s.bot ? STYLE_KEYS[s.bot.style] : 'steady')) };
  S.totals = m.scores ? m.scores.slice() : [0, 0, 0, 0];
  S.handNo = m.hand;
  if (!m.scores) S.lastDelta = [0, 0, 0, 0];
  if (m.phase === 'lobby') S.phase = 'lobby';
  MPUI.lobby(m);
  if ($('dlgHand').open) fillHandDialog(); // a player who just became host gets the Rematch button
  if (V) render(); else drawTexts();
}

// Your turn, as the server's view shows it (a watcher holds no cards).
const myTurnOnline = () => !!V && V.hand.length > 0 && ((V.phase === 0 && V.bidTurn === 0) || (V.phase === 2 && V.turn === 0));
function onlineTimer() {
  const key = myTurnOnline() ? `${S.handNo}:${V.phase}:${V.bids.join(',')}:${V.tricksDone * 4 + V.trick.length}` : '';
  if (key === M.turnKey) return;
  M.turnKey = key;
  MPUI.timer(key && M.lobby ? M.lobby.timer : 0);
}

async function onlineView(nv) {
  const old = V, events = M.events;
  M.events = [];
  const fresh = nv.phase === 0 && nv.bids.every(b => b === 0);
  if (fresh && (!old || old.phase !== 0 || old.bids.some(b => b !== 0))) { // a new deal
    S.log = []; S.shownTrick = null; S.raised = null; S.gameOver = null; S.tiedTop = false; M.record = null; M.hand = null;
    if ($('dlgHand').open) $('dlgHand').close();
  }
  const plays = events.filter(e => e.move.play !== undefined), play = plays[plays.length - 1];
  const from = play ? sourceRect(play.seat, play.move.play) : null;
  for (const { seat, move } of events) if (move.bid !== undefined) S.log.push(E('fh.bids', { b: move.bid }, { s: seat }));
  V = nv;
  S.dealer = V.dealer;
  S.busy = false;
  S.phase = V.phase === 0 ? 'bid' : V.phase === 2 ? 'play' : V.phase === 3 ? 'handEnd' : 'thrown';
  if (old && old.phase === 0 && V.phase === 2) S.log.push(E('fh.bidsDone', { bids: V.bids.slice() }, { s: V.turn }));
  const tot = V.bids.reduce((a, b) => a + b, 0);
  if (V.phase === 4 && (!old || old.phase !== 4)) S.log.push(E('fh.thrownIn', { tot }));
  // A view with another one queued behind it is drawn without animation, so a page that fell behind catches up at once.
  const animate = M.behind <= 1 && !document.hidden;
  const ended = old && V.phase >= 2 && V.tricksDone > old.tricksDone;
  if (ended) S.log.push({ parts: [E('c.led', { n: V.tricksDone, card: V.lastTrick[0] }, { s: V.lastLeader }), E('c.took', {}, { s: trickWinner(V.lastTrick, V.lastLeader) })] });
  if (play && ended && animate) {
    const cards = V.lastTrick.slice(), leader = V.lastLeader, r = trickWinner(cards, leader);
    S.shownTrick = { cards, leader, winner: r };
    render(E('c.takes', {}, { s: r }));
    await MPPage.capped(flyIn(play.seat, from));
    await sleep(1000 * pace());
    await MPPage.capped(sweepTo(r));
    S.shownTrick = null;
    render(myTurnOnline() ? E('c.yourTurn') : '');
  } else {
    render(myTurnOnline() ? E(V.phase === 0 ? 'fh.yourBid' : 'c.yourTurn') : V.phase === 4 ? E('fh.newDeal', { tot }) : '');
    if (play && animate) await MPPage.capped(flyIn(play.seat, from));
  }
  onlineTimer();
  maybeAutoPlay();
}

// The finished hand goes into this page's own engine, so the hand dialog, Best play, the review and Copy hand
// work as in solo play. The scores before the hand set each player's minimum bid.
async function loadRecord(rec) {
  await call('set_options', S.rules.win13 ? 1 : 0);
  await call('set_target', S.rules.target);
  await call('set_totals', ...S.totals.map((x, i) => x - rec.delta[i]));
  const owner = new Array(52).fill(0);
  rec.dealt.forEach((h, s) => h.forEach(c => { owner[c] = s; }));
  if (!(await engOut(owner, 'load_deal', rec.dealer)).r) return false;
  for (const [s, b] of rec.bids) if (!(await call('make_bid', s, b))) return false;
  for (const c of rec.play) if ((await call('play', c)) === -2) return false;
  return true;
}

async function onlineHandOver(m) {
  const rec = m.record;
  M.record = rec;
  const bids = [0, 0, 0, 0];
  rec.bids.forEach(([s, b]) => { bids[s] = b; });
  M.hand = { bids, tricks: rec.tricks.slice() };
  M.turnKey = '';
  MPUI.timer(0);
  S.phase = 'handEnd';
  S.handDealer = rec.dealer;
  S.lastDelta = rec.delta.slice();
  S.totals = m.scores.slice();
  S.tiedTop = false;
  // i18n-keys: fh.made13_0 fh.made13_1 fh.reached0 fh.reached1
  S.gameOver = m.over ? { winner: m.over.winner, how: S.rules.win13 && rec.made13 >= 0 ? E('fh.made13_' + rec.made13) : E('fh.reached' + m.over.winner, { n: S.rules.target }) } : null;
  if (!S.gameOver) S.tiedTop = [0, 1].every(t => [t, t + 2].some(p => S.totals[p] >= S.rules.target && S.totals[p ^ 2] >= 0));
  const made = [0, 1, 2, 3].filter(p => M.hand.tricks[p] >= bids[p]);
  S.handResult = { parts: [made.length === 4 ? E('fh.allMade') : made.length === 0 ? E('fh.noneMade')
    : E('fh.madeFailed', { seatsMade: made, seatsFailed: [0, 1, 2, 3].filter(p => !made.includes(p)) }),
  ...(S.gameOver ? [S.gameOver.how] : S.tiedTop ? [E('fh.tiedTop')] : [])] };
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

- [ ] **Step 4: Online branches in the existing code**

- `humanBid` (line 681), after its first line:

```js
  if (M.on) {
    if (M.conn.send({ t: 'move', m: { bid: b } })) { S.busy = true; render(); } else setMsg(E('mp.reconnecting'), true);
    return;
  }
```

- `humanPlay` (line 784), after its first line:

```js
  if (M.on) {
    S.raised = null;
    if (M.conn.send({ t: 'move', m: { play: card } })) { S.busy = true; setMsg(''); render(); } else setMsg(E('mp.reconnecting'), true);
    return;
  }
```

- `fillHandDialog` (line 830): its last line becomes

```js
  const b = $('btnNext');
  if (M.on && S.gameOver) { b.textContent = t(M.host ? 'mp.rematch' : 'mp.waitRematch'); b.disabled = !M.host; }
  else { b.textContent = t(S.gameOver ? 'c.newGame' : 'c.nextHand'); b.disabled = false; }
```

- `wantsCheck` (line 855) and `showHint` (line 876): first line `if (M.on) return false;` and `if (M.on) return;`.
- `renderHandTable` (line 976): add `const hb = M.on && M.hand ? M.hand : V;` after `const b = S.bestLine;`, and use `hb.bids[p]` and `hb.tricks[p]` in place of `V.bids[p]` and `V.tricks[p]` (three places, including inside `res`).
- `handTextNow` (line 1171): `level: M.on ? 'normal' : S.rules.difficulty`, `scores: M.on ? S.totals.map((x, i) => x - S.lastDelta[i]) : start ? start.totals : S.totals`.
- `closeReview` (line 1194): before `renderHandTable();` add `if (M.on && S.phase !== 'handEnd') return; // online, the next deal has begun`.
- `relang` (line 1466): first line `if (M.on) MPUI.relang();`.
- `wire` (line 1501): add `$('btnFriends').onclick = createOnline;` and `$('btnHandRoom').onclick = () => MPUI.show();`; in the `btnNext` handler, after `$('dlgHand').close();` add `if (M.on) { M.conn.send(S.gameOver ? { t: 'rematch' } : { t: 'next' }); return; }`; in the settings dialog's `close` handler, `if ($('dlgSettings').returnValue !== 'apply') return;` becomes `if ($('dlgSettings').returnValue !== 'apply' || M.on) return;`.
- `boot` (line 1676): replace the final `newGame();` with

```js
  const room = new URLSearchParams(location.search).get('room');
  if (room !== null) {
    const code = MP.normCode(room);
    if (code) { startOnline(code); return; }
    setMsg(E('mp.badCode'), true);
  }
  newGame();
```

`endHand`, `recordStats`, `runBots`, `runBidding`, `claim` and the undo code are unchanged and never reached online.

In `tests/mp_names.js`, change the page list to `['tarneeb.html', 'four-hundred.html']`.

- [ ] **Step 5: Run the checks**

Run: `node tests/i18n.js && node tests/mp_names.js && node tests/mp_client.js && node tests/400_rules.js`
Expected: all pass. If `i18n.js` names a line of new code as "English outside t()", it is a file name or a storage key: mark that line `// i18n-ok`.

- [ ] **Step 6: Check in two browsers**

With the local server pair running (Task 7 Step 2):
1. `http://localhost:8000/four-hundred.html`: a solo game still starts, bids and plays.
2. Settings, Play with friends, name "Ali"; room dialog with Target and "A made bid of 13 wins the game" (No first). Set target 31, one bot Hard and Bold, timer 30 s, sit at Bottom.
3. `http://127.0.0.1:8000/index.html`, Join a room with the code, name "Badr", sit at Across; Start.
4. Bid from both tabs: only legal bids are offered, the log says who bid what, the dealer chip sits on the right seat in both tabs (one seat apart turned), the timer counts down on your turn only.
5. Play: cards fly in, tricks sweep to the winner, the log names Badr, each seat shows bid and tricks.
6. A deal whose bids total under 11: the log says it was thrown in, the status shows the new-deal line, no "Everyone passed" notice, and the next deal starts.
7. Hand dialog: bids, tricks, made or failed, Best play fills in, Review steps through the hand with the bids, Copy hand starts `four1 rules=` with the room's rules and the scores before the hand; Next hand in both tabs.
8. Arabic in one tab mid-hand: everything redraws.

Expected: as described, no console errors (`read_console_messages`).

- [ ] **Step 7: Commit**

```bash
git add web/four-hundred.html tests/mp_names.js
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -F - <<'EOF'
Play 400 online: rooms, the lobby, server views and moves, and the review of online hands

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

### Task 5: Online mode in the Leekha page: lobby, rules, passing, play and the hand dialog

**Files:**
- Modify: `web/leekha.html`
- Modify: `web/mp-ui.js` (bot style names per game)
- Modify: `web/text-leekha.js` (`lk.passWait`)
- Modify: `tests/mp_names.js` (add `leekha.html`; mp-ui style names)

**Interfaces:**
- Consumes: `MPPage` (Task 1), `MP.read(..., 'leekha')` (Task 3), Leekha `view.dealer` (Task 2), `MPUI`, `I18n.seatName`; engine exports `load_deal(leader)` (OUT[c] is the seat holding card c after passing), `set_options`, `play`, `history_len`.
- Produces: `leekha.html?room=<CODE>` plays online; moves sent are `{ pass: [a, b, c] }` and `{ play }`; `LK_RULES`; `MPUI.init` takes `styleNames` (text keys by engine style id; Tarneeb's `c.style.*.name` when missing).

- [ ] **Step 1: Bot style names in the room dialog**

In `web/mp-ui.js`:
- Line 6: `const STYLE_NAMES = ['c.style.steady.name', 'c.style.bold.name', 'c.style.cautious.name', 'c.style.backer.name', 'c.style.spoiler.name']; // engine style ids 0 to 4; a page may pass its own`
- Line 27: add `styleNames: STYLE_NAMES,` to `U`.
- Line 44: `U.init = o => { Object.assign(U, o); if (!Array.isArray(U.styleNames)) U.styleNames = STYLE_NAMES; if (!dRoom) { ... } };` (the `dRoom` part unchanged).
- Line 72: `select(U.styleNames.map((k, id) => [id, t(k)]), b.style, ...)`.
- Line 75: `style: t(U.styleNames[b.style])`.

In `tests/mp_names.js`, after the `mp-ui.js` check, add:

```js
assert.ok(/U\.styleNames\.map\(\(k, id\) => \[id, t\(k\)\]\)/.test(ui), 'mp-ui.js names bot styles with the page\'s keys');
```

- [ ] **Step 2: Text**

In `web/text-leekha.js`, after `'lk.passedYouMsg'`, add:

```js
    'lk.passWait': { en: 'Waiting for the others to pass.', ar: 'بانتظار هدايا اللاعبين الآخرين.' },
```

- [ ] **Step 3: Markup and CSS**

- After `<script src="stats.js"></script>` (line 477), load `mp.js`, `mp-ui.js` and `mp-page.js`.
- Give the coach panel (`<div class="panel">` at line 344) `id="coachPanel"`.
- Add `<div class="mp-timer" id="mpTimer" hidden></div>` right before `<div class="center" id="center">` (line 320).
- Mark the Game fieldset (line 372) and the Computer players fieldset (line 385) `class="solo-only"`, the `stopAtPoints` label (line 407) `class="opt solo-only"`, and the `value="apply"` button (line 415) `class="btn primary solo-only"`.
- Before the Play and display fieldset (line 401), the same Play with friends fieldset as in Task 4.
- In the hand dialog, before `btnNext` (line 444), `<button class="btn online-only" id="btnHandRoom" data-t="mp.room">Room</button>`.
- Copy the 16 online CSS rules from `web/tarneeb.html` (lines 301 to 316) to the end of the first `<style>` block.

- [ ] **Step 4: Engine glue, state and settings**

- Line 484: `const name = s => I18n.seatName(s); // online, other players' names (cleaned and isolated)`.
- Replace `eng` (lines 532 to 539) with Tarneeb's `eng` and `engOut`; in `onEngineMessage`, `V = view;` becomes `if (!M.on) V = view;` with Tarneeb's comment.
- After `const GAME = 'leekha';` (line 572), add:

```js
// ---------- Online play ----------
// M.on: this page plays a room on the server. V then comes from the server's view (turned so you are seat 0)
// in the engine worker's shape, moves are sent, and the engine only replays finished hands for the review.
// Online, S.settings holds the room's rules; S.solo keeps this device's own settings for saving.
const M = MPPage.state();
const STYLE_KEYS = Object.keys(STYLES); // in engine id order, 0 to 4
// The rules the host can set, with the settings dialog's labels; the first option is the server's default.
const LK_RULES = [
  { rule: 'partnership', label: 'lk.legendGame', options: [[true, 'lk.partnership'], [false, 'lk.individual']] },
  { rule: 'passRestrict', label: 'lk.passRestrict', options: [[true, 'mp.yes'], [false, 'mp.no']] },
  { rule: 'queenFirst', label: 'lk.queenFirst', options: [[true, 'mp.yes'], [false, 'mp.no']] },
  { rule: 'avoid', label: 'lk.avoid', options: [[true, 'mp.yes'], [false, 'mp.no']] },
];
```

- `saveSettings` (line 567) becomes:

```js
function saveSettings() {
  let st = S.settings;
  // Online, only the display options are this device's; the rest are the room's rules.
  if (M.on) st = S.solo = { ...S.solo, speed: S.settings.speed, autoForced: S.settings.autoForced };
  try { localStorage.setItem('leekha-settings', JSON.stringify(st)); } catch (e) {}
}
```

- [ ] **Step 5: The online functions**

Add after `fillHandDialog` (line 1043):

```js
async function startOnline(code) {
  V = null; // the engine's own table means nothing online
  S.solo = JSON.parse(JSON.stringify(S.settings));
  Object.assign(S.settings, { stopAtPoints: false, difficulty: 'normal' });
  S.phase = 'lobby';
  await MPPage.start({ M, code, game: GAME, file: 'leekha.html', rules: LK_RULES, roomButton: $('btnNew'), setMsg, // i18n-ok
    styleNames: STYLE_KEYS.map(k => 'lk.style.' + k + '.name'),
    lobby: onlineLobby, view: onlineView, handOver: onlineHandOver, error: onlineError });
}
function createOnline() {
  $('dlgSettings').close('cancel');
  return MPPage.create({ game: GAME, file: 'leekha.html', setMsg }); // i18n-ok
}
function onlineError(m) { S.busy = false; setMsg(E(m.k), true); if (V) render(); }

function onlineLobby(m) {
  const r = m.rules;
  // Human seats have no style (null), so render() shows none for them.
  Object.assign(S.settings, { mode: r.partnership === false ? 'solo' : 'team', passRestrict: r.passRestrict !== false,
    queenFirst: r.queenFirst !== false, avoid: r.avoid !== false,
    styles: m.seats.map((s, i) => (i && s.name === null && s.bot ? STYLE_KEYS[s.bot.style] : null)) });
  S.totals = m.scores ? m.scores.slice() : [0, 0, 0, 0];
  if (!m.scores) S.lastHand = [0, 0, 0, 0];
  S.handNo = m.hand;
  if (m.phase === 'lobby') S.phase = 'lobby';
  MPUI.lobby(m);
  if ($('dlgHand').open) fillHandDialog();
  if (V) render(); else drawTexts();
}

// The server's view in the engine worker's shape, which render() and maybeAutoPlay() read.
const fromServer = nv => ({ ...nv, pts: nv.points, histLen: nv.tricksDone * 4 + nv.trick.length, qsTaker: -1 });
const myTurnOnline = () => !!V && V.hand.length > 0 && V.phase === 'play' && V.turn === 0;
function onlineTimer() {
  const key = S.phase === 'pass' ? `${S.handNo}:pass` : myTurnOnline() ? `${S.handNo}:${V.tricksDone * 4 + V.trick.length}` : '';
  if (key === M.turnKey) return;
  M.turnKey = key;
  MPUI.timer(key && M.lobby ? M.lobby.timer : 0);
}
function onlinePhase() {
  if (V.phase === 'pass') S.phase = V.hand.length === 13 && !V.passDone[0] ? 'pass' : 'passWait';
  else S.phase = V.phase === 'handOver' ? 'handEnd' : 'play';
}

async function onlineView(nv) {
  const old = V, events = M.events;
  M.events = [];
  if (nv.phase === 'pass' && (!old || old.phase !== 'pass')) { // a new deal
    S.log = []; S.played.clear(); S.selected.clear(); S.received.clear(); S.shownTrick = null; S.raised = null;
    S.gameOver = null; M.record = null;
    if ($('dlgHand').open) $('dlgHand').close();
    if (nv.hand.length === 13 && !nv.passDone[0]) setMsg(E('lk.pickPass', { seat: 1 }));
  }
  const plays = events.filter(e => e.move.play !== undefined), play = plays[plays.length - 1];
  const from = play ? sourceRect(play.seat, play.move.play) : null;
  for (const e of plays) S.played.add(e.move.play);
  V = fromServer(nv);
  S.dealer = V.dealer;
  S.busy = false;
  onlinePhase();
  if (S.phase === 'passWait') { S.selected.clear(); if (old && old.phase === 'pass' && old.hand.length === 13 && V.hand.length === 10) setMsg(''); }
  if (old && old.phase === 'pass' && V.phase !== 'pass') setMsg('');
  const animate = M.behind <= 1 && !document.hidden;
  const ended = old && V.phase !== 'pass' && V.tricksDone > old.tricksDone;
  let shown = false;
  if (ended) {
    const cards = V.lastTrick.slice(), leader = V.lastLeader, r = trickWinner(cards, leader), pts = cards.reduce((a, c) => a + cardPts(c), 0);
    S.log.push({ parts: [E('c.led', { n: V.tricksDone, card: cards[0] }, { s: leader }), pts ? E('lk.tookPts', { pts: signed(pts) }, { s: r }) : E('c.took', {}, { s: r })] });
    if (play && animate) {
      S.shownTrick = { cards, leader, winner: r };
      render(pts ? E('lk.takesPts', { pts: signed(pts) }, { s: r }) : E('c.takes', {}, { s: r }));
      await MPPage.capped(flyIn(play.seat, from));
      await sleep(1150 * pace());
      await MPPage.capped(sweepTo(r));
      S.shownTrick = null;
      shown = true;
    }
  }
  render(myTurnOnline() ? E('c.yourTurn') : S.phase === 'passWait' && V.hand.length ? E('lk.passWait') : '');
  if (play && animate && !shown) await MPPage.capped(flyIn(play.seat, from));
  onlineTimer();
  maybeAutoPlay();
}

// The finished hand goes into this page's own engine, with the room's rules, so the hand dialog, Best play,
// the review and Copy hand work as in solo play.
async function loadRecord(rec) {
  await call('set_options', team() ? 1 : 0, S.settings.passRestrict ? 1 : 0, S.settings.queenFirst ? 1 : 0, S.settings.avoid ? 1 : 0);
  const owner = new Array(52).fill(0);
  rec.dealt.forEach((h, s) => h.forEach(c => { owner[c] = s; }));
  if (!(await engOut(owner, 'load_deal', rec.leader)).r) return false;
  for (const c of rec.play) if ((await call('play', c)) === -2) return false;
  return true;
}

// The server decides the end of the game; this writes it with the texts gameOutcome() uses in solo play.
function outcomeText(over) {
  const max = Math.max(...S.totals), losers = over.losers;
  if (team()) {
    if (over.winner === -1) return { text: E('lk.drawTeams'), losers };
    return { text: E(over.winner === 1 ? 'lk.teamLoses' : 'lk.teamWins', { seats: losers, max }), losers };
  }
  if (losers.length > 1) return { text: E('lk.drawSeats', { seats: losers, max }), losers };
  return { text: losers[0] === 0 ? E('lk.youLose', { max }) : E('lk.loses', { max }, { s: losers[0] }), losers };
}

async function onlineHandOver(m) {
  const rec = m.record;
  M.record = rec;
  M.turnKey = '';
  MPUI.timer(0);
  S.phase = 'handEnd';
  S.lastHand = rec.points.slice();
  S.totals = m.scores.slice();
  S.dealer = rec.qsTaker >= 0 ? rec.qsTaker : (rec.dealer + 1) % 4; // who deals next, as fillHandDialog says
  S.gameOver = m.over ? outcomeText(m.over) : null;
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

(`trickWinner` is at line 1133 and `cardPts` at line 1070; both exist before any server message arrives.)

- [ ] **Step 6: Online branches in the existing code**

- `confirmPass` (line 638), after `const cs = [...S.selected];`:

```js
  if (M.on) { // the server checks the pass; a refused one comes back as an error and the selection stays
    if (M.conn.send({ t: 'move', m: { pass: cs } })) { S.busy = true; render(); } else setMsg(E('mp.reconnecting'), true);
    return;
  }
```

- `humanPlay` (line 854), after `if (!legal.includes(card)) return;`:

```js
  if (M.on) {
    if (M.conn.send({ t: 'move', m: { play: card } })) { S.busy = true; S.received.clear(); setMsg(''); render(); } else setMsg(E('mp.reconnecting'), true);
    return;
  }
```

- `showHint` (line 877) first line `if (M.on) return;`; `wantsCheck` (line 914) first line `if (M.on) return false;`.
- `fillHandDialog` (line 1038): its last line becomes the same three lines as in Task 4 (Rematch for the host, Waiting for the host for the others).
- `openReview` (line 1072): `for (let i = 0, n = V.histLen; ...` becomes `for (let i = 0, n = M.on ? await call('history_len') : V.histLen; ...` (online, `V` is the server's view and the engine holds the replayed hand).
- `handText` (line 1093): online, the passes, scores, level and styles come from the room:

```js
  const start = S.undo.find(p => p.phase === 'pass');
  const passes = M.on && M.record ? M.record.passes : [S.myPass, S.botPasses[1], S.botPasses[2], S.botPasses[3]].map(p => (p === undefined ? [] : unpack(p)));
  const scores = M.on ? S.totals.map((x, i) => x - S.lastHand[i]).join(',') : start ? start.totals.join(',') : '?';
```

and in the first line use `level=${M.on ? 'normal' : st.difficulty} styles=${st.styles.slice(1).map(x => x || 'steady').join(',')} scores=${scores}`.
- `closeReview` (line 1124): before `renderHandTable();` add `if (M.on && S.phase !== 'handEnd') return; // online, the next deal has begun`.
- `render` (line 1299): `const style = s === 0 ? '' : styleName(...)` becomes `const style = s === 0 || !S.settings.styles[s] ? '' : styleName(STYLES[S.settings.styles[s]] ? S.settings.styles[s] : 'steady');`.
- `relang` (line 1466): first line `if (M.on) MPUI.relang();`.
- `wire` (line 1481): add `$('btnFriends').onclick = createOnline;` and `$('btnHandRoom').onclick = () => MPUI.show();`; the `btnNext` handler gets `if (M.on) { M.conn.send(S.gameOver ? { t: 'rematch' } : { t: 'next' }); return; }` after `$('dlgHand').close();`; the settings `close` handler returns when `M.on` (as in Task 4).
- `boot` (line 1634): the same room check as in Task 4 before the final `newGame();`.

In `tests/mp_names.js`, the page list becomes `['tarneeb.html', 'four-hundred.html', 'leekha.html']`.

- [ ] **Step 7: Run the checks**

Run: `node tests/i18n.js && node tests/mp_names.js && node tests/mp_client.js && node tests/mp_page.js && node tests/rules_crosscheck.js`
Expected: all pass.

- [ ] **Step 8: Check in two browsers**

With the local server pair running:
1. `http://localhost:8000/leekha.html`: a solo game still passes and plays; the settings dialog shows every fieldset.
2. Play with friends as "Ali"; the room dialog lists Game (Partnership first), Pass restriction, Queen first, Avoid taking a leekha, and bot styles named Steady, Careful, Gambler, Team player, Lone wolf. Set Individual, one bot Gambler.
3. Second tab at `http://127.0.0.1:8000/index.html`, join as "Badr", sit at Left; Start.
4. Passing: choose three cards in each tab and pass; the passer's hand drops to 10 and the status says "Waiting for the others to pass."; a refused pass (with pass restriction on, try to pass your last two clubs and a heart) shows the error and keeps the selection.
5. Play: dealer chip on the right seat in both tabs, cards fly in, points in the log, the timer only on your turn.
6. Hand dialog: points, Best play (individual objective), Review, Copy hand starting `leekha1 team=0`, and `pass` with all four passes; Next hand in both tabs; the next dealer is whoever took the blue 12.
7. Back at `http://localhost:8000/leekha.html` without `?room=`: the solo settings are what they were before step 2 (Partnership if it was).

Expected: as described, no console errors.

- [ ] **Step 9: Commit**

```bash
git add web/leekha.html web/mp-ui.js web/text-leekha.js tests/mp_names.js
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -F - <<'EOF'
Play Leekha online: rooms, the lobby, passing, server views and moves, and the review of online hands

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

### Task 6: Leekha online: who has passed, the received cards, and a slow passer

**Files:**
- Modify: `web/leekha.html` (`onlineView`, `startPlay`, `render`)
- Modify: `web/text-leekha.js` (`lk.passDoneTag`, `lk.youPassed`)

**Interfaces:**
- Consumes: Leekha `view.passDone`, `view.passed`, `view.received`; your own pass event `{ pass: [a, b, c] }` (also when the timer passed for you, Task 2 test); others' `{ pass: true }`.
- Produces: the received-cards panel online (phase `received`), which closes when you tap Start playing or as soon as anyone plays a card; "Passed" under each seat that has passed; your pass in the log.

Behaviour decided here: play does not wait for the panel online (the server does not know about it). When someone else leads, the panel closes itself with the first card so the trick is visible. When you lead, the panel stays until you tap Start playing, with the move timer showing in the corner; if the timer runs out the server plays for you and the panel closes with that card. The three received cards stay highlighted in your hand until your first play, as in solo play.

- [ ] **Step 1: Text**

In `web/text-leekha.js`, after `'lk.passWait'`:

```js
    'lk.passDoneTag': { en: 'Passed', ar: 'أعطى الهدية' },
    'lk.youPassed': { en: 'You passed {cards} to {seat}.', ar: 'أعطيت {cards} هدية إلى {seat}.' },
```

- [ ] **Step 2: The received panel and the pass log**

In `onlineView`, after `for (const e of plays) S.played.add(e.move.play);` add:

```js
  // Your own pass comes back with its cards, also when the timer passed for you; others' passes show only as done.
  for (const { seat, move } of events) if (seat === 0 && Array.isArray(move.pass)) S.log.push(E('lk.youPassed', { cards: move.pass, seat: 1 }));
```

Replace `onlinePhase` with:

```js
function onlinePhase(old) {
  if (V.phase === 'pass') { S.phase = V.hand.length === 13 && !V.passDone[0] ? 'pass' : 'passWait'; return; }
  if (V.phase === 'handOver') { S.phase = 'handEnd'; return; }
  // Before any card of the hand, a player who received cards sees them on the panel, as in solo play.
  const before = V.tricksDone === 0 && V.trick.length === 0;
  if (before && V.received.length === 3 && (S.phase === 'received' || !old || old.phase === 'pass')) {
    if (S.phase !== 'received') {
      S.received = new Set(V.received);
      S.log.push(E('lk.passedYou', { seat: 3, cards: V.received }));
      setMsg(E('lk.passedYouMsg', { seat: 3, cards: V.received }));
    }
    S.phase = 'received';
    return;
  }
  if (S.phase === 'received') setMsg('');
  if (!S.received.size && before && V.received.length === 3) S.received = new Set(V.received);
  S.phase = 'play';
}
```

and call it as `onlinePhase(old);`. Remove the line `if (old && old.phase === 'pass' && V.phase !== 'pass') setMsg('');` (the received panel's message replaces it). After the final `render(...)` in `onlineView`, add `if (S.phase === 'received') $('btnStartPlay').focus();` only when the phase just became `received`: write it as

```js
  if (S.phase === 'received' && (!old || old.phase === 'pass')) $('btnStartPlay').focus();
```

`startPlay` (line 666) becomes:

```js
function startPlay() {
  if (S.phase !== 'received') return;
  S.phase = 'play';
  setMsg('');
  if (M.on) { render(myTurnOnline() ? E('c.yourTurn') : ''); maybeAutoPlay(); return; } // the server runs the bots
  render();
  runBots();
}
```

- [ ] **Step 3: Who has passed**

In `render`, inside the seat template, after the `.score` line, add:

```js
      ${M.on && V.phase === 'pass' && V.passDone[s] ? `<div class="meta">${t('lk.passDoneTag')}</div>` : ''}
```

(`V.phase` is undefined in solo play, so nothing changes there.)

- [ ] **Step 4: Run the checks**

Run: `node tests/i18n.js && node tests/mp_names.js && node tests/mp_room.js`
Expected: all pass, with both new keys used.

- [ ] **Step 5: Check in two browsers**

With the local server pair, a Leekha room with Ali and Badr seated and two bots, timer 30 s:
1. Ali passes, Badr does not: Ali's tab marks Ali and the bots as Passed and says "Waiting for the others to pass."; the corner timer is gone in Ali's tab and counts in Badr's.
2. Let Badr's time run out: Badr's log says "You passed ... to ..." with the cards the server chose; both tabs show the received-cards panel naming the player on their left.
3. When a bot leads, the panel closes with that card and the received cards stay highlighted; when Ali leads (replay until the leader is Ali, or a new hand), the panel stays until Start playing, with the timer showing.
4. Reload Badr's tab during passing and during the panel: it comes back to the same state (passing, or the panel before any card).

Expected: as described, no console errors.

- [ ] **Step 6: Commit**

```bash
git add web/leekha.html web/text-leekha.js
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -F - <<'EOF'
Leekha online: show who has passed, the cards you received, and passes the timer made for you

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

### Task 7: Check it end to end, document, then ask Ali

**Files:**
- Modify: `CLAUDE.md` (Repository layout: `web/mp-page.js`; Tests line: `node tests/mp_page.js`; "Online play (Tarneeb)" becomes "Online play" for the three games; Roadmap)
- Modify: `docs/superpowers/specs/2026-11-29-multiplayer-design.md` (Seats and views; Order of work step 5)

- [ ] **Step 1: Run the whole suite**

Run every test in the CLAUDE.md Tests line plus `node tests/mp_page.js`, after `sh scripts/build.sh`.
Expected: all pass.

- [ ] **Step 2: Play both games locally in two browsers**

Start the Worker and a static server:

```bash
WRANGLER_SEND_METRICS=false ~/.local/share/halalcards-wrangler/node_modules/.bin/wrangler dev --config server/wrangler.json --ip 127.0.0.1 --port 8787 --var DEV:1
```

```bash
python3 -m http.server 8000 --bind 127.0.0.1 --directory web
```

(`localhost:8000` and `127.0.0.1:8000` are different origins with separate storage, so they act as two devices. Rooms need two seated players.) For 400 and then Leekha:
1. Create the room at `http://localhost:8000/<page>` as "Ali"; join from `http://127.0.0.1:8000/index.html` with the code typed in lower case, as `<b>Badr</b>`: shown as `bBadr/b` in the lobby, seats, log, notices, "passed you" lines and the hand dialog.
2. Start with Ali alone seated: refused ("needs two"); then both seated: starts.
3. Play a whole game to its end (target 31 in 400; in Leekha Individual for one game and Partnership for another, so both `over` shapes are seen): the game-over line matches the scores, the host sees Rematch and the other "Waiting for the host"; Rematch starts a new game in both tabs.
4. Switch one tab to Arabic mid-hand: everything redraws, names read correctly.
5. Stop the Worker for 10 seconds and start it again: both tabs say Reconnecting and come back to their seats and views; a hand dialog already open is not opened twice.
6. Badr leaves mid-hand: Ali finishes the hand, then the room ends after 30 seconds with the end dialog and a way back to solo play.
7. After the Leekha games, in DevTools for `localhost:8000`: `localStorage.getItem('leekha-settings')` is the same as before step 1, apart from speed and the forced-card option if changed online.

Expected: no console errors (`read_console_messages`), every step as described.

- [ ] **Step 3: Update the docs**

- `CLAUDE.md`, Repository layout: after `mp-ui.js (...)` add `` `mp-page.js` (the online glue each game page uses: creating and starting a room, the one-at-a-time message queue, capped animations, seat names from the lobby) ``; Tests line: add `node tests/mp_page.js` after `node tests/mp_names.js`.
- `CLAUDE.md`, rename "## Online play (Tarneeb)" to "## Online play" and rewrite its first bullet to cover all three pages (Settings, Play with friends; `?room=<code>`), then add bullets: the 400 page sends `{ bid }` and `{ play }` and swallows the `mp.thrown` notice for its own "thrown in" line; the Leekha page sends `{ pass }` and `{ play }`, keeps the room's rules in `S.settings` while online and saves only speed and `autoForced` (`S.solo`), shows Passed per seat and "Waiting for the others to pass.", and shows the received-cards panel until Start playing or the first card; both load the finished hand's record into their engine (`loadRecord`) for the dialog, Best play, the review and Copy hand; Leekha's end of game comes from the server's `over` (`outcomeText`); `MPUI.init` takes `styleNames` (Leekha passes its own style names).
- `CLAUDE.md`, Multiplayer server section: the 400 and Leekha views carry `dealer`.
- `CLAUDE.md`, Roadmap: "Done: ... online Tarneeb, 400 and Leekha (plans `docs/superpowers/plans/2026-11-30-multiplayer-tarneeb-page.md` and `docs/superpowers/plans/2026-11-30-multiplayer-400-leekha-pages.md`). Next: a test on phones over mobile data, then the CSP and the Online statistics heading."
- Spec, Seats and views, second paragraph: "the contract and trumps once chosen, tricks, scores" becomes "the contract and trumps once chosen, the dealer, tricks, scores".
- Spec, Order of work, step 5 becomes: "5. The same for the 400 and Leekha pages (done, plan `docs/superpowers/plans/2026-11-30-multiplayer-400-leekha-pages.md`), then the CSP and Online statistics."

- [ ] **Step 4: Commit**

```bash
git add CLAUDE.md docs/superpowers/specs/2026-11-29-multiplayer-design.md
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -F - <<'EOF'
Document online 400 and Leekha

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

- [ ] **Step 5: Stop and ask Ali, one question at a time**

1. Redeploy the server (needed: the new pages' reader refuses 400 and Leekha views without `dealer`; VERSION stays 3, so the published Tarneeb page keeps working). After a yes: `WRANGLER_SEND_METRICS=false ~/.local/share/halalcards-wrangler/node_modules/.bin/wrangler deploy --config server/wrangler.json`, then `node scripts/mp_smoke.js https://halalcards-rooms.houma.workers.dev`.
2. Only after the redeploy: push `main`, which publishes the pages to GitHub Pages. Pushing first would publish 400 and Leekha pages that cannot read the live server's views.

Then suggest the test on two or three phones over mobile data, in English and Arabic, for all three games.
