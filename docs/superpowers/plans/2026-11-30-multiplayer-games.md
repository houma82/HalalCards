# Multiplayer Game Modules (400 and Leekha) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The multiplayer room plays 400 and Leekha as well as Tarneeb, including a restart during Leekha's passing.

**Architecture:** Each game is one module in `server/games/` behind the contract plan 1 defined (`create`, `publicMove`, `turnRecord`, `turnScores`, `turnOver`). The 400 module mirrors the Tarneeb module. The Leekha engine applies all four passes at once, so the Leekha module keeps each pass until the fourth arrives, and a new engine export `load_prepass(dealer)` loads a deal before passing so a restarted room can replay the passes. The room does not change.

**Tech Stack:** Freestanding C++ compiled to WebAssembly (`sh scripts/build.sh`), plain JavaScript for the server modules (no packages, no Node-only APIs), Node test scripts with `assert`.

**Spec:** `docs/superpowers/specs/2026-11-29-multiplayer-design.md` (sections "Game modules", "Privacy", "Storage and restarts", "Timers"). Plan 1, `docs/superpowers/plans/2026-11-30-multiplayer-server-core.md`, is built: read `server/room.js` and `server/games/tarneeb.js` before Task 2.

## Global Constraints

- `server/` code uses no packages and no Node-only APIs, so the same code runs on Cloudflare.
- Seats in everything a player receives are that player's turned seats (`server/turn.js`): you sit at 0.
- `apply(seat, move)` checks types and ranges itself before calling the engine, and returns false for anything refused, changing nothing.
- A player may see: their own hand, card counts, the current and last trick, every bid, tricks, scores, and in Leekha the cards they passed and received. Nothing else before the hand ends. After the hand, the full record goes to everyone.
- A Leekha pass counts as one move for the turn timer.
- Rules schemas list the solo page's default first.
- Bot levels match the solo pages exactly (`LEVELS` in `web/four-hundred.html`, `DIFF` in `web/leekha.html`).
- `web/*.wasm` is built, not committed: run `sh scripts/build.sh` after changing `src/` (Apple clang with Homebrew `lld` works here).
- Commits as `houma82 <362426530+houma82@users.noreply.github.com>`, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Work on `main`, do not push.
- Plain English in code and docs: no em or en dashes, comments only for a non-obvious why, they/them for people.
- Each test file runs in seconds and exits non-zero on failure.

## Review Focus

1. A room restarted during Leekha's passing, with some passes in and some not: the passes already made come back, nobody can pass twice, and passing completes normally. Test: Task 4, "leekha: passes wait for all four, stay hidden, and survive a restart".
2. Another player's passed cards reaching anyone (seated player, spectator, or through `event` messages) before the hand ends. Test: Task 4, the privacy scan over all three games, which now checks `passed`, `received` and pass events.
3. State from the previous hand leaking into the next in a reused engine (Leekha's last trick, pending passes, received cards). Tests: Task 1 (`last_trick_card` is -1 after `start_hand` and `load_prepass` on a used engine), Task 3 ("the hand record, next dealer and Tilted memory" starts a second hand).
4. A 400 player whose minimum bid has risen (3 at 30 points, 4 at 40) sending a lower bid. Test: Task 2, "400: the first bidder sits at the dealer's right, and the minimum bid follows the score".
5. The turn timer running out during Leekha's passing for two humans at once: both get a bot's pass and play starts. Test: Task 4, "leekha: the turn timer passes for everyone who runs out of time".

---

### Task 1: Leekha engine export that loads a deal before passing

**Files:**
- Modify: `src/leekha.cpp` (`start_hand`, about line 896; new `beginHand` and `load_prepass`)
- Create: `tests/leekha_prepass.js`
- Modify: `.github/workflows/deploy.yml` (test list)
- Modify: `CLAUDE.md` (Leekha exports, tests list)

**Interfaces:**
- Consumes: nothing new.
- Produces: `load_prepass(dealer)`: reads `OUT[c]` (0 to 3, the seat holding card c before passing, 13 each), returns 1 and starts the hand as `start_hand(dealer)` would after its shuffle, or returns 0 and changes nothing. `start_hand` and `load_prepass` both set `last_trick_card(i)` to -1 and `last_trick_leader()` to -1.

- [ ] **Step 1: Write the failing test**

Create `tests/leekha_prepass.js`:

```js
'use strict';
// load_prepass: a deal loaded before passing plays exactly like the same deal from start_hand, even in an
// engine that has played a hand already, and a bad deal is refused without changing anything.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const mod = new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'leekha.wasm')));
const fresh = () => new WebAssembly.Instance(mod, {}).exports;
const out = (W, n) => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 64).slice(0, n));
const setOut = (W, a) => new Int32Array(W.memory.buffer, W.out_ptr(), 52).set(a);

function setup(W, seed) {
  W.init(seed);
  W.set_options(1, 1, 1, 1);
  W.set_solver(0, 200);
  for (let s = 0; s < 4; s++) W.set_persona(s, 40, 0.22, 1, 1, 0.5, 0);
  W.set_totals(0, 0, 0, 0);
}
function playOut(W) {
  const passes = [0, 1, 2, 3].map(s => W.ai_pass(s));
  assert.strictEqual(W.apply_passes(...passes), 1);
  const cards = [];
  while (W.get_tricks_done() < 13) {
    const c = W.ai_move(W.get_turn());
    assert.notStrictEqual(W.play(c), -2);
    cards.push(c);
  }
  return { passes, cards };
}
const owners = W => {
  const o = new Array(52).fill(-1);
  for (let s = 0; s < 4; s++) for (const c of out(W, W.hand_list(s))) o[c] = s;
  return o;
};
const cleared = W => {
  for (let i = 0; i < 4; i++) assert.strictEqual(W.last_trick_card(i), -1);
  assert.strictEqual(W.last_trick_leader(), -1);
  assert.strictEqual(W.get_tricks_done(), 0);
  assert.strictEqual(W.get_trick_len(), 0);
  assert.strictEqual(W.get_qs_taker(), -1);
  assert.strictEqual(W.history_len(), 0);
  for (let s = 0; s < 4; s++) assert.strictEqual(W.get_hand_pts(s), 0);
};

for (let k = 0; k < 20; k++) {
  const dealer = k % 4;
  const A = fresh();
  setup(A, 100 + k);
  if (k % 2) { A.start_hand(1); playOut(A); }
  A.start_hand(dealer);
  cleared(A); // start_hand clears the last trick of the hand before
  const deal = owners(A), before = [0, 1, 2, 3].map(s => out(A, A.hand_list(s)));
  const { passes, cards } = playOut(A);

  const B = fresh();
  setup(B, 900 + k);
  if (k % 2) { B.start_hand(2); playOut(B); }
  setOut(B, deal);
  assert.strictEqual(B.load_prepass(dealer), 1);
  cleared(B);
  assert.strictEqual(B.get_leader(), (dealer + 1) % 4);
  assert.strictEqual(B.get_turn(), (dealer + 1) % 4);
  for (let s = 0; s < 4; s++) assert.deepStrictEqual(out(B, B.hand_list(s)), before[s]);
  assert.strictEqual(B.apply_passes(...passes), 1);
  for (const c of cards) assert.notStrictEqual(B.play(c), -2);
  for (let s = 0; s < 4; s++) {
    assert.strictEqual(B.get_hand_pts(s), A.get_hand_pts(s));
    assert.deepStrictEqual(out(B, B.dealt_list(s)), out(A, A.dealt_list(s)));
  }
  assert.strictEqual(B.get_qs_taker(), A.get_qs_taker());
  assert.strictEqual(B.deal_leader(), A.deal_leader());
}

// Refused deals: a seat with 12 or 14 cards, an owner out of range. Nothing changes.
const W = fresh();
setup(W, 7);
W.start_hand(0);
const good = owners(W), hands = [0, 1, 2, 3].map(s => out(W, W.hand_list(s)));
const bad = [good.map((s, c) => (c === good.indexOf(0) ? 1 : s)), good.map((s, c) => (c === 0 ? 4 : s)), good.map((s, c) => (c === 5 ? -1 : s))];
for (const d of bad) {
  setOut(W, d);
  assert.strictEqual(W.load_prepass(3), 0);
  for (let s = 0; s < 4; s++) assert.deepStrictEqual(out(W, W.hand_list(s)), hands[s]);
  assert.strictEqual(W.get_turn(), 1);
}
console.log('leekha_prepass: all passed');
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `sh scripts/build.sh && node tests/leekha_prepass.js`
Expected: FAIL. The first `cleared(A)` on a used engine (k = 1) fails because `start_hand` keeps the last trick of the hand before, or the run stops with `TypeError: B.load_prepass is not a function`.

- [ ] **Step 3: Write the implementation**

In `src/leekha.cpp`, replace the whole `start_hand` export with:

```cpp
// Starts a hand from the dealt hands h, before passing: the player to the dealer's right leads.
static void beginHand(const u64 h[4], int dealer) {
  for (int s = 0; s < 4; s++) { G.hand[s] = h[s]; G.excl[s] = 0; G.pts[s] = 0; passedMask[s] = 0; }
  G.played = 0;
  G.trickLen = 0;
  G.tricksDone = 0;
  G.qsTaker = -1;
  G.leader = G.turn = (dealer + 1) & 3;
  for (int i = 0; i < 4; i++) lastTrick[i] = -1;
  lastLeader = -1;
  rehash(G);
  histLen = 0;
}

EXPORT(start_hand) void start_hand(int dealer) {
  int deck[52];
  for (int i = 0; i < 52; i++) deck[i] = i;
  for (int i = 51; i > 0; i--) { int j = rndInt(i + 1); int t = deck[i]; deck[i] = deck[j]; deck[j] = t; }
  u64 h[4] = {0, 0, 0, 0};
  for (int i = 0; i < 52; i++) h[i % 4] |= bit(deck[i]);
  beginHand(h, dealer);
}

// Loads a deal before passing: OUT[c] is the seat holding card c. A restarted multiplayer room rebuilds the
// hand with it and replays the passes and plays. Returns 0, changing nothing, unless every seat gets 13.
EXPORT(load_prepass) int load_prepass(int dealer) {
  u64 h[4] = {0, 0, 0, 0};
  for (int c = 0; c < 52; c++) { if (OUT[c] < 0 || OUT[c] > 3) return 0; h[OUT[c]] |= bit(c); }
  for (int s = 0; s < 4; s++) if (popc(h[s]) != 13) return 0;
  beginHand(h, dealer);
  return 1;
}
```

The shuffle draws the same random numbers as before, so every deal is unchanged.

- [ ] **Step 4: Run the test and the Leekha engine tests**

Run: `sh scripts/build.sh && node tests/leekha_prepass.js && node tests/rules_crosscheck.js && node tests/save_restore.js && node tests/dd_line.js && node tests/personalities.js && node tests/stats_engine.js && node tests/tournament_runs.js`
Expected: `leekha_prepass: all passed`, and every other test passes as before.

- [ ] **Step 5: Add the test to CI and CLAUDE.md**

In `.github/workflows/deploy.yml`, after the line `          node tests/save_restore.js`, add:

```yaml
          node tests/leekha_prepass.js
```

In `CLAUDE.md`, in the Engine section's exports list, replace `load_deal(leader) (OUT[c] is the seat holding card c after passing; rebuilds a finished hand for statistics), get_turn` with:

```
load_deal(leader) (OUT[c] is the seat holding card c after passing; rebuilds a finished hand for statistics), load_prepass(dealer) (the same before passing, so a restarted multiplayer room can replay the passes; start_hand and load_prepass also clear the last trick), get_turn
```

In the Tests line, replace `` `node tests/dd_line.js`, `` with `` `node tests/dd_line.js`, `node tests/leekha_prepass.js`, ``.

- [ ] **Step 6: Commit**

```bash
git add src/leekha.cpp tests/leekha_prepass.js .github/workflows/deploy.yml CLAUDE.md
git commit -m "Load a Leekha deal before passing

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: The 400 module

**Files:**
- Create: `server/games/400.js`
- Modify: `server/games/index.js`
- Create: `tests/mp_games.js`
- Modify: `tests/mp_contract.js` (junk list, game result check)
- Modify: `tests/mp_helpers.js` (per-game test player moves)
- Modify: `.github/workflows/deploy.yml` (test list)

**Interfaces:**
- Consumes: the contract from plan 1 (see `server/games/tarneeb.js`), `server/turn.js`.
- Produces:
  - Module `require('./400.js')` with `id: '400'`, `wasm: '400.wasm'`, `rules: { target: [41, 31], win13: [false, true] }`.
  - Scores are per player `[a, b, c, d]`; `carry` is null.
  - Moves: `{ bid: n }` (2 to 13, at least the player's minimum), `{ play: card }`.
  - View: `{ phase (engine number: 0 bidding, 2 playing, 3 over, 4 thrown in), turn, bidTurn, leader, tricksDone, bids[4], tricks[4], trick, counts[4], lastTrick[4], lastLeader, hand, legal, legalBids }`.
  - Record: `{ dealer, dealt[4][13], bids [[seat, bid, minimum] x4], play[52], tricks[4], delta[4], made13 }`.
  - `over`: `{ winner: team }` or null.
  - `tests/mp_helpers.js` exports `humanMove(game, V)` and `leekhaPass(hand)` (the Leekha branch is added in Task 3), and keeps `tarneebMove`.

- [ ] **Step 1: Write the failing tests**

Create `tests/mp_games.js`:

```js
'use strict';
// The 400 and Leekha modules on their own: rules the contract test does not reach in three hands of bots
// (minimum bids, throw-ins, game ends, passing), and how records and results turn for each receiver.
const assert = require('assert');
const H = require('./mp_helpers.js');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
async function make(id, rules = {}, seed = 1) {
  const mod = H.games[id];
  const full = Object.fromEntries(Object.entries(mod.rules).map(([k, v]) => [k, Object.hasOwn(rules, k) ? rules[k] : v[0]]));
  return { mod, g: mod.create(await H.instantiate(mod), full, seed) };
}
// Easy bots play the rest of the hand.
function finish(g) {
  for (let i = 0; i < 400 && !['handOver', 'thrown'].includes(g.phase()); i++) {
    const s = g.toAct()[0];
    assert.strictEqual(g.apply(s, g.bot(s, 'easy', 0)), true);
  }
  assert.ok(['handOver', 'thrown'].includes(g.phase()), 'hand does not end');
}
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test('400: the first bidder sits at the dealer\'s right, and the minimum bid follows the score', async () => {
  const { g } = await make('400');
  g.startHand(3, [30, 0, 0, 40], null);
  assert.strictEqual(g.phase(), 'bid');
  assert.deepStrictEqual(g.toAct(), [0]);
  assert.deepStrictEqual(g.view(0, false).legalBids, range(3, 13));
  assert.deepStrictEqual(g.view(1, false).legalBids, []);
  assert.strictEqual(g.apply(1, { bid: 5 }), false, 'not your turn');
  assert.strictEqual(g.apply(0, { bid: 2 }), false, 'under the minimum at 30 points');
  assert.strictEqual(g.apply(0, { bid: 14 }), false);
  assert.strictEqual(g.apply(0, { bid: 3, suit: 1 }), false, 'no suits in 400');
  assert.strictEqual(g.apply(0, { bid: 3 }), true);
  assert.strictEqual(g.apply(1, { bid: 2 }), true);
  assert.strictEqual(g.apply(2, { bid: 2 }), true);
  assert.deepStrictEqual(g.view(3, false).legalBids, range(4, 13));
  assert.strictEqual(g.apply(3, { bid: 3 }), false, 'under the minimum at 40 points');
  assert.strictEqual(g.apply(3, { bid: 4 }), true);
  assert.strictEqual(g.phase(), 'play');
  assert.strictEqual(g.toAct().length, 1);
  assert.deepStrictEqual(g.view(1, false).bids, [2, 2, 4, 3]);
});

test('400: bids totalling under 11 throw the deal in', async () => {
  const { g } = await make('400');
  g.startHand(1, [0, 0, 0, 0], null);
  for (const s of [2, 3, 0, 1]) assert.strictEqual(g.apply(s, { bid: 2 }), true);
  assert.strictEqual(g.phase(), 'thrown');
  assert.deepStrictEqual(g.toAct(), []);
  assert.deepStrictEqual(g.handResult([5, 6, 7, 8], null), { thrown: true, scores: [5, 6, 7, 8], carry: null, nextDealer: 2, over: null, record: null });
});

test('400: a player at the target with a partner at 0 or more wins, and the record turns', async () => {
  const { mod, g } = await make('400');
  const sc = [100, -50, 100, -50];
  let r = null;
  for (let d = 0; !r || r.thrown; d++) {
    assert.ok(d < 20, 'every deal thrown in');
    g.startHand(d % 4, sc, null);
    finish(g);
    r = g.handResult(sc, null);
  }
  assert.deepStrictEqual(r.over, { winner: 0 });
  assert.deepStrictEqual(mod.turnOver(r.over, 1), { winner: 1 });
  assert.strictEqual(mod.turnOver(null, 1), null);
  assert.deepStrictEqual(r.scores, sc.map((x, i) => x + r.record.delta[i]));
  assert.strictEqual(r.nextDealer, (r.record.dealer + 1) % 4);
  assert.ok(r.record.dealt.every(h => h.length === 13));
  assert.strictEqual(r.record.bids.length, 4);
  assert.strictEqual(r.record.play.length, 52);
  assert.strictEqual(r.record.tricks.reduce((a, b) => a + b, 0), 13);
  const tr = mod.turnRecord(r.record, 1);
  assert.strictEqual(tr.dealer, (r.record.dealer + 3) % 4);
  assert.deepStrictEqual(tr.dealt[0], r.record.dealt[1]);
  assert.deepStrictEqual(tr.delta[0], r.record.delta[1]);
  assert.deepStrictEqual(tr.bids.map(b => b[0]), r.record.bids.map(b => (b[0] + 3) % 4));
  assert.deepStrictEqual(mod.turnScores(r.scores, 1), [1, 2, 3, 0].map(i => r.scores[i]));
});

test('400: a made 13 wins outright only with the win13 rule', async () => {
  // Seat 0 holds every heart, so with hearts as trumps it takes all 13 tricks.
  const deal = range(0, 51).map(c => (c >= 39 ? 0 : 1 + (c % 3)));
  for (const win13 of [true, false]) {
    const { g } = await make('400', { win13 }, 3);
    assert.strictEqual(g.load(3, deal, [0, 0, 0, 0], null), true);
    assert.deepStrictEqual(g.view(0, false).hand, range(39, 51));
    for (const [s, b] of [[0, 13], [1, 2], [2, 2], [3, 2]]) assert.strictEqual(g.apply(s, { bid: b }), true);
    finish(g);
    const r = g.handResult([0, 0, 0, 0], null);
    assert.strictEqual(r.record.made13, 0);
    assert.strictEqual(r.record.tricks[0], 13);
    assert.deepStrictEqual(r.over, win13 ? { winner: 0 } : null);
  }
  const { g } = await make('400');
  assert.strictEqual(g.load(0, deal.slice(1), [0, 0, 0, 0], null), false);
  assert.strictEqual(g.load(0, deal.map((s, c) => (c === 0 ? 7 : s)), [0, 0, 0, 0], null), false);
});

(async () => {
  for (const [name, fn] of tests) { await fn(); console.log('ok:', name); }
  console.log('mp_games: all passed');
})().catch(e => { console.error(e); process.exit(1); });
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node tests/mp_games.js`
Expected: FAIL with `TypeError: Cannot read properties of undefined (reading 'rules')`, since `H.games['400']` does not exist yet.

- [ ] **Step 3: Write the 400 module**

Create `server/games/400.js`:

```js
'use strict';
// 400 behind the game contract (see server/room.js). Mirrors how web/four-hundred.html drives the engine:
// per-player scores, the deal moving on every hand and after a throw-in, hearts always trumps.
const T = require('../turn.js');

const LEVELS = { easy: { sims: 10, noise: 0.35, bid: 0 }, normal: { sims: 30, noise: 0.1, bid: 3 }, hard: { sims: 300, noise: 0, bid: 3 } };
const PHASES = ['bid', 'bid', 'play', 'handOver', 'thrown']; // the engine has no phase 1
const isInt = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
const isMove = m => m !== null && typeof m === 'object' && !Array.isArray(m);
const keysIn = (m, keys) => Object.keys(m).every(k => keys.includes(k));

function create(W, rules, seed) {
  const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
  W.init(seed >>> 0);
  W.set_options(rules.win13 ? 1 : 0);
  W.set_target(rules.target);
  let dealer = 0;

  return {
    newGame: () => ({ scores: [0, 0, 0, 0], carry: null }),
    startHand(d, scores) {
      dealer = d;
      W.set_totals(...scores);
      W.start_hand(d);
    },
    deal() {
      const owner = new Array(52).fill(-1);
      for (let s = 0; s < 4; s++) for (const c of out(W.hand_list(s))) owner[c] = s;
      return owner;
    },
    load(d, deal, scores) {
      if (!Array.isArray(deal) || deal.length !== 52 || !deal.every(s => isInt(s, 0, 3))) return false;
      dealer = d;
      W.set_totals(...scores);
      new Int32Array(W.memory.buffer, W.out_ptr(), 52).set(deal);
      return W.load_deal(d) === 1;
    },
    phase: () => PHASES[W.get_phase()],
    toAct() {
      const p = W.get_phase();
      return p === 0 ? [W.bid_turn()] : p === 2 ? [W.get_turn()] : [];
    },
    apply(seat, m) {
      if (!isInt(seat, 0, 3) || !isMove(m)) return false;
      const p = W.get_phase();
      if (p === 0) return keysIn(m, ['bid']) && isInt(m.bid, 2, 13) && seat === W.bid_turn() && W.make_bid(seat, m.bid) === 1;
      if (p === 2) return keysIn(m, ['play']) && isInt(m.play, 0, 51) && seat === W.get_turn() && W.play(m.play) !== -2;
      return false;
    },
    bot(seat, level, style) {
      const L = LEVELS[level] || LEVELS.normal;
      W.set_persona(seat, L.sims, L.noise);
      W.set_bidding(seat, L.bid);
      W.set_style(seat, style);
      return W.get_phase() === 0 ? { bid: W.ai_bid(seat) } : { play: W.ai_move(seat) };
    },
    view(seat, spectator) {
      const ph = W.get_phase(), turn = W.get_turn(), bt = W.bid_turn();
      const trick = [];
      for (let i = 0, n = W.get_trick_len(); i < n; i++) trick.push(W.get_trick_card(i));
      return {
        phase: ph, turn: T.seat(turn, seat), bidTurn: T.seat(bt, seat), leader: T.seat(W.get_leader(), seat), tricksDone: W.get_tricks_done(),
        bids: T.seats([0, 1, 2, 3].map(s => W.get_bid(s)), seat),
        tricks: T.seats([0, 1, 2, 3].map(s => W.player_tricks(s)), seat),
        trick, counts: [0, 1, 2, 3].map(i => W.hand_list((i + seat) % 4)),
        lastTrick: [0, 1, 2, 3].map(i => W.last_trick_card(i)), lastLeader: T.seat(W.last_trick_leader(), seat),
        hand: spectator ? [] : out(W.hand_list(seat)),
        legal: !spectator && ph === 2 && turn === seat ? out(W.legal_list(seat)) : [],
        legalBids: !spectator && ph === 0 && bt === seat ? out(W.legal_bids(seat)) : [],
      };
    },
    handResult(scores, carry) {
      if (W.get_phase() === 4) return { thrown: true, scores, carry, nextDealer: (dealer + 1) % 4, over: null, record: null };
      W.hand_result();
      const r = out(9), tricks = r.slice(0, 4), delta = r.slice(4, 8), made13 = r[8];
      const s = scores.map((x, i) => x + delta[i]);
      let over = null;
      if (rules.win13 && made13 >= 0) over = { winner: made13 };
      else {
        const o = W.game_outcome(...s);
        if (o >= 0) over = { winner: o };
      }
      const dealt = [0, 1, 2, 3].map(q => out(W.dealt_list(q)));
      const n = W.bid_log(), log = out(n * 3), bids = [];
      for (let i = 0; i < n; i++) bids.push([log[3 * i], log[3 * i + 1], log[3 * i + 2]]);
      const play = out(W.history_list());
      return { thrown: false, scores: s, carry, nextDealer: (dealer + 1) % 4, over,
        record: { dealer, dealt, bids, play, tricks, delta, made13 } };
    },
  };
}

module.exports = {
  id: '400',
  wasm: '400.wasm',
  rules: { target: [41, 31], win13: [false, true] }, // defaults as in the solo page
  create,
  publicMove: (viewer, actor, m) => m, // every 400 bid is public
  turnRecord: (r, p) => ({ ...r, dealer: T.seat(r.dealer, p), dealt: T.seats(r.dealt, p), bids: r.bids.map(([s, b, min]) => [T.seat(s, p), b, min]),
    tricks: T.seats(r.tricks, p), delta: T.seats(r.delta, p), made13: T.team(r.made13, p) }),
  turnScores: (s, p) => T.seats(s, p),
  turnOver: (o, p) => (o ? { winner: T.team(o.winner, p) } : null),
};
```

Replace `server/games/index.js` with:

```js
'use strict';
// Every game the multiplayer server offers. A new game needs only its module here and its page wired up.
module.exports = {
  tarneeb: require('./tarneeb.js'),
  400: require('./400.js'),
};
```

- [ ] **Step 4: Run the new tests**

Run: `node tests/mp_games.js`
Expected: four `ok:` lines and `mp_games: all passed`.

- [ ] **Step 5: Widen the contract test**

In `tests/mp_contract.js`, replace the `JUNK` constant with:

```js
const JUNK = [null, [], {}, { x: 1 }, { play: -1 }, { play: 52 }, { play: 1.5 }, { play: '3' }, { bid: 99 }, { bid: '8' }, { bid: 1 }, { bid: 14 },
  { bid: 8, suit: 9 }, { trump: 9 }, { trump: -1 }, { pass: 'x' }, { pass: true }, { pass: [1, 2] }, { pass: [1, 1, 2] }, { pass: [0, 1, 2, 3] },
  { pass: [0, 1, 52] }, { pass: [0, 1, '2'] }, { play: 3, bid: 8 }];
```

and replace the line `      assert.ok(r.over === null || [-1, 0, 1].includes(r.over.winner));` with:

```js
      const o = r.over, seat = s => Number.isInteger(s) && s >= 0 && s <= 3;
      assert.ok(o === null || ((o.winner !== undefined || o.losers !== undefined) && (o.winner === undefined || [-1, 0, 1].includes(o.winner)) &&
        (o.losers === undefined || (o.losers.length > 0 && o.losers.every(seat)))), JSON.stringify(o));
      assert.deepStrictEqual(JSON.parse(JSON.stringify(mod.turnOver(o, 2))), mod.turnOver(o, 2));
```

Run: `node tests/mp_contract.js`
Expected: `mp_contract: tarneeb passed 7 rule sets`, `mp_contract: 400 passed 3 rule sets`, `mp_contract: all passed`.

- [ ] **Step 6: Per-game test players in the helpers**

In `tests/mp_helpers.js`, replace everything from the comment `// A test player's move on its own turn` through the end of `myTurn` with:

```js
// A Leekha pass that the strictest passing rule allows: never the last of a suit unless every card passed
// from it is a leekha or higher. A hand of 13 always holds a suit of 4 or more, so one exists.
function leekhaPass(hand) {
  const suit = c => Math.floor(c / 13);
  const ok = p => [0, 1, 2, 3].every(s => {
    const inS = hand.filter(c => suit(c) === s), pS = p.filter(c => suit(c) === s);
    return pS.length < inS.length || pS.length === 0 || ((s === 1 || s === 2) && pS.every(c => c % 13 >= (s === 2 ? 10 : 8)));
  });
  for (let i = 0; i < hand.length; i++)
    for (let j = i + 1; j < hand.length; j++)
      for (let k = j + 1; k < hand.length; k++) if (ok([hand[i], hand[j], hand[k]])) return [hand[i], hand[j], hand[k]];
  return null;
}

// A test player's move on its own turn, from its turned view, or null when it is not their turn.
// Tarneeb: pass, clubs as trumps, the first legal card. 400: one above the minimum bid (so throw-ins stay
// rare) and the highest legal card, which usually makes it. Leekha: the first allowed pass, the first legal card.
const MOVES = {
  tarneeb: V => (V.phase === 0 && V.bidTurn === 0 ? { bid: 0 } : V.phase === 1 && V.contract.bidder === 0 ? { trump: 0 }
    : V.phase === 2 && V.turn === 0 && V.legal.length ? { play: V.legal[0] } : null),
  400: V => (V.phase === 0 && V.bidTurn === 0 && V.legalBids.length ? { bid: V.legalBids[Math.min(1, V.legalBids.length - 1)] }
    : V.phase === 2 && V.turn === 0 && V.legal.length ? { play: V.legal[V.legal.length - 1] } : null),
};
const humanMove = (game, V) => MOVES[game](V);
const tarneebMove = MOVES.tarneeb;
const myTurn = c => { const v = c.last('view'); return !!v && !c.closed && humanMove(c.env.room.st.game, v.V) !== null; };
```

In `drive`, replace `await h.send({ t: 'move', m: tarneebMove(h.last('view').V) });` with:

```js
        await h.send({ t: 'move', m: humanMove(env.room.st.game, h.last('view').V) });
```

and in `module.exports` add `humanMove, leekhaPass,` before `myTurn`.

Run: `node tests/mp_room.js && node tests/mp_privacy.js && node tests/mp_fuzz.js`
Expected: all pass as before (they still play Tarneeb).

- [ ] **Step 7: Add the test to CI**

In `.github/workflows/deploy.yml`, after `          node tests/mp_contract.js`, add:

```yaml
          node tests/mp_games.js
```

- [ ] **Step 8: Commit**

```bash
git add server/games/400.js server/games/index.js tests/mp_games.js tests/mp_contract.js tests/mp_helpers.js .github/workflows/deploy.yml
git commit -m "Add the 400 game module for multiplayer

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: The Leekha module

**Files:**
- Create: `server/games/leekha.js`
- Modify: `server/games/index.js`
- Modify: `tests/mp_games.js` (Leekha tests)
- Modify: `tests/mp_helpers.js` (Leekha test player)

**Interfaces:**
- Consumes: `load_prepass(dealer)` from Task 1; `humanMove`, `leekhaPass` and `MOVES` in `tests/mp_helpers.js` from Task 2; the contract checks widened in Task 2 (`over.losers`).
- Produces:
  - Module `require('./leekha.js')` with `id: 'leekha'`, `wasm: 'leekha.wasm'`, `rules: { partnership: [true, false], passRestrict: [true, false], queenFirst: [true, false], avoid: [true, false] }`, and `outcome(totals, partnership)`.
  - Scores per player `[a, b, c, d]`; `carry` is the Tilted memory `[0|1 x4]` (1 for whoever took the queen of spades last hand).
  - Moves: `{ pass: [c1, c2, c3] }`, `{ play: card }`.
  - View: `{ phase ('pass' | 'play' | 'handOver'), turn (-1 outside play), leader, tricksDone, trick, counts[4], points[4], lastTrick[4], lastLeader, passDone[4] (booleans), passed (your pass, or []), received (the cards passed to you once all four are in, or []), hand, legal }`.
  - Record: `{ dealer, leader, passes[4][3], dealt[4][13] (after passing), play[52], points[4], qsTaker }`.
  - `over`: `{ winner: team (-1 for a draw), losers: [seats] }` in partnership, `{ losers: [seats] }` in individual play (more than one loser is a draw), or null.

- [ ] **Step 1: Write the failing tests**

In `tests/mp_games.js`, add these tests after the last `test(...)` and before the `(async () => {` runner:

```js
test('leekha: passing waits for all four and hides each pass from the others', async () => {
  const { mod, g } = await make('leekha');
  g.startHand(0, [0, 0, 0, 0], [0, 0, 0, 0]);
  assert.strictEqual(g.phase(), 'pass');
  assert.deepStrictEqual(g.toAct(), [0, 1, 2, 3]);
  assert.strictEqual(g.view(0, false).turn, -1);
  const m2 = g.bot(2, 'easy', 0), h2 = g.view(2, false).hand;
  assert.strictEqual(m2.pass.length, 3);
  assert.ok(m2.pass.every(c => h2.includes(c)));
  assert.strictEqual(g.apply(2, { pass: [m2.pass[0], m2.pass[0], m2.pass[1]] }), false, 'a card twice');
  assert.strictEqual(g.apply(2, { pass: [m2.pass[0], m2.pass[1], g.view(3, false).hand[0]] }), false, 'a card not held');
  assert.strictEqual(g.apply(2, { pass: m2.pass, play: 3 }), false);
  assert.strictEqual(g.apply(2, m2), true);
  assert.strictEqual(g.apply(2, m2), false, 'a second pass');
  assert.deepStrictEqual(g.toAct(), [0, 1, 3]);
  assert.deepStrictEqual(g.view(2, false).passed, m2.pass);
  assert.deepStrictEqual(g.view(3, false).passed, []);
  assert.deepStrictEqual(g.view(3, false).received, []);
  assert.deepStrictEqual(g.view(3, false).passDone, [false, false, false, true]);
  assert.deepStrictEqual(g.view(2, true).passed, []);
  assert.deepStrictEqual(mod.publicMove(3, 2, m2), { pass: true });
  assert.deepStrictEqual(mod.publicMove(-1, 2, m2), { pass: true });
  assert.deepStrictEqual(mod.publicMove(2, 2, m2), m2);
  assert.deepStrictEqual(mod.publicMove(3, 2, { play: 5 }), { play: 5 });
  for (const s of [0, 1, 3]) assert.strictEqual(g.apply(s, g.bot(s, 'easy', 0)), true);
  assert.strictEqual(g.phase(), 'play');
  assert.deepStrictEqual(g.toAct(), [1]);
  assert.strictEqual(g.view(1, false).turn, 0);
  assert.strictEqual(g.apply(2, { play: g.view(2, false).hand[0] }), false, 'not your turn');
  assert.deepStrictEqual(g.view(3, false).received, m2.pass);
  assert.ok(m2.pass.every(c => g.view(3, false).hand.includes(c)));
  assert.ok(m2.pass.every(c => !g.view(2, false).hand.includes(c)));
  assert.ok(g.view(1, false).legal.length > 0);
  assert.deepStrictEqual(g.view(2, false).legal, []);
});

test('leekha: the hand record, next dealer and Tilted memory', async () => {
  const { mod, g } = await make('leekha');
  const sc = [10, 20, 30, 40];
  g.startHand(2, sc, [0, 0, 0, 0]);
  finish(g);
  assert.strictEqual(g.phase(), 'handOver');
  assert.deepStrictEqual(g.toAct(), []);
  const r = g.handResult(sc, [0, 0, 0, 0]), rec = r.record, q = rec.qsTaker;
  assert.strictEqual(r.thrown, false);
  assert.strictEqual(r.over, null);
  assert.strictEqual(rec.points.reduce((a, b) => a + b, 0), 36);
  assert.deepStrictEqual(r.scores, sc.map((x, i) => x + rec.points[i]));
  assert.ok(q >= 0 && q <= 3);
  assert.strictEqual(r.nextDealer, q);
  assert.deepStrictEqual(r.carry, [0, 1, 2, 3].map(s => (s === q ? 1 : 0)));
  assert.strictEqual(rec.dealer, 2);
  assert.strictEqual(rec.leader, 3);
  assert.strictEqual(rec.play.length, 52);
  assert.ok(rec.passes.every(p => p.length === 3));
  for (let s = 0; s < 4; s++) assert.ok(rec.passes[(s + 3) % 4].every(c => rec.dealt[s].includes(c)));
  const tr = mod.turnRecord(rec, 1);
  assert.strictEqual(tr.dealer, 1);
  assert.strictEqual(tr.leader, 2);
  assert.deepStrictEqual(tr.passes[0], rec.passes[1]);
  assert.deepStrictEqual(tr.points[0], rec.points[1]);
  assert.strictEqual(tr.qsTaker, (q + 3) % 4);
  assert.deepStrictEqual(mod.turnScores(r.scores, 1), [1, 2, 3, 0].map(i => r.scores[i]));
  // The next hand in the same engine starts clean.
  g.startHand(r.nextDealer, r.scores, r.carry);
  const v = g.view(0, false);
  assert.strictEqual(v.phase, 'pass');
  assert.deepStrictEqual(v.lastTrick, [-1, -1, -1, -1]);
  assert.deepStrictEqual([v.passed, v.received, v.trick], [[], [], []]);
  assert.deepStrictEqual(v.points, [0, 0, 0, 0]);
  assert.strictEqual(v.hand.length, 13);
});

test('leekha: who loses the game', async () => {
  const { mod, g } = await make('leekha');
  const O = mod.outcome;
  assert.strictEqual(O([100, 0, 0, 0], true), null);
  assert.deepStrictEqual(O([101, 0, 50, 0], true), { winner: 1, losers: [0] });
  assert.deepStrictEqual(O([0, 105, 0, 3], true), { winner: 0, losers: [1] });
  assert.deepStrictEqual(O([101, 0, 101, 0], true), { winner: 1, losers: [0, 2] });
  assert.deepStrictEqual(O([101, 101, 10, 0], true), { winner: 1, losers: [0] }, 'opponents tied: the higher team total loses');
  assert.deepStrictEqual(O([101, 101, 0, 0], true), { winner: -1, losers: [0, 1] }, 'team totals tied too: a draw');
  assert.deepStrictEqual(O([101, 0, 0, 0], false), { losers: [0] });
  assert.deepStrictEqual(O([101, 101, 0, 0], false), { losers: [0, 1] });
  assert.deepStrictEqual(mod.turnOver({ winner: 1, losers: [0] }, 1), { winner: 0, losers: [3] });
  assert.deepStrictEqual(mod.turnOver({ losers: [0, 1] }, 2), { losers: [2, 3] });
  assert.strictEqual(mod.turnOver(null, 2), null);
  g.startHand(0, [150, 0, 0, 0], [0, 0, 0, 0]);
  finish(g);
  assert.deepStrictEqual(g.handResult([150, 0, 0, 0], [0, 0, 0, 0]).over, { winner: 1, losers: [0] });
  const solo = (await make('leekha', { partnership: false })).g;
  solo.startHand(0, [150, 0, 0, 0], [0, 0, 0, 0]);
  finish(solo);
  assert.deepStrictEqual(solo.handResult([150, 0, 0, 0], [0, 0, 0, 0]).over, { losers: [0] });
});

test('leekha: a deal loads before passing and refuses bad deals', async () => {
  const { g } = await make('leekha');
  g.startHand(1, [0, 0, 0, 0], [0, 0, 0, 0]);
  const deal = g.deal(), moves = [];
  for (let i = 0; i < 10; i++) {
    const s = g.toAct()[0], m = g.bot(s, 'easy', 0);
    assert.strictEqual(g.apply(s, m), true);
    moves.push([s, m]);
  }
  const g2 = (await make('leekha', {}, 99)).g;
  assert.strictEqual(g2.load(1, deal, [0, 0, 0, 0], [0, 0, 0, 0]), true);
  for (const [s, m] of moves) assert.strictEqual(g2.apply(s, m), true);
  for (let s = 0; s < 4; s++) assert.deepStrictEqual(g2.view(s, false), g.view(s, false));
  assert.strictEqual(g2.load(1, deal.slice(1), [0, 0, 0, 0], [0, 0, 0, 0]), false);
  assert.strictEqual(g2.load(1, deal.map((s, c) => (c === 0 ? '1' : s)), [0, 0, 0, 0], [0, 0, 0, 0]), false);
  assert.strictEqual(g2.load(1, deal.map((s, c) => (c === deal.indexOf(0) ? 1 : s)), [0, 0, 0, 0], [0, 0, 0, 0]), false);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node tests/mp_games.js`
Expected: the four 400 tests pass, then FAIL with `TypeError: Cannot read properties of undefined (reading 'rules')` in the first Leekha test.

- [ ] **Step 3: Write the Leekha module**

Create `server/games/leekha.js`:

```js
'use strict';
// Leekha behind the game contract (see server/room.js). The engine applies the four passes together, so each
// pass waits here until the fourth arrives; bots choose their pass from the hand before any card moves.
// Mirrors how web/leekha.html drives the engine.
const T = require('../turn.js');

// passSims: samples while choosing a pass (below 32 the engine uses its rule of thumb).
const LEVELS = { easy: { sims: 40, noise: 0.22, passSims: 20 }, normal: { sims: 60, noise: 0.1, passSims: 1500 }, hard: { sims: 1500, noise: 0, passSims: 1500 } };
const isInt = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
const isMove = m => m !== null && typeof m === 'object' && !Array.isArray(m);
const keysIn = (m, keys) => Object.keys(m).every(k => keys.includes(k));

// Once anyone has 101, the highest score loses. In partnership the losing player's team loses; when the top
// is shared by both teams, the team with more points in total loses, and equal totals are a draw.
function outcome(tot, partnership) {
  const max = Math.max(...tot);
  if (max < 101) return null;
  const top = [0, 1, 2, 3].filter(s => tot[s] === max);
  if (!partnership) return { losers: top };
  let losing = top[0] % 2;
  if (top.some(s => s % 2 !== losing)) {
    const a = tot[0] + tot[2], b = tot[1] + tot[3];
    if (a === b) return { winner: -1, losers: top };
    losing = a > b ? 0 : 1;
  }
  return { winner: 1 - losing, losers: top.filter(s => s % 2 === losing) };
}

function create(W, rules, seed) {
  const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
  W.init(seed >>> 0);
  W.set_options(rules.partnership ? 1 : 0, rules.passRestrict ? 1 : 0, rules.queenFirst ? 1 : 0, rules.avoid ? 1 : 0);
  W.set_solver(0, 200); // heuristic playouts, as in the solo page: the endgame solver showed no strength gain
  let dealer = 0, passes = [null, null, null, null], passed = false;
  const begin = (d, scores, carry) => {
    dealer = d;
    passes = [null, null, null, null];
    passed = false;
    W.set_totals(...scores);
    for (let s = 0; s < 4; s++) W.set_memory(s, carry[s]);
  };
  const over = () => W.get_tricks_done() === 13;
  const phase = () => (!passed ? 'pass' : over() ? 'handOver' : 'play');

  return {
    newGame: () => ({ scores: [0, 0, 0, 0], carry: [0, 0, 0, 0] }),
    startHand(d, scores, carry) {
      begin(d, scores, carry);
      W.start_hand(d);
    },
    deal() {
      const owner = new Array(52).fill(-1);
      for (let s = 0; s < 4; s++) for (const c of out(W.hand_list(s))) owner[c] = s;
      return owner;
    },
    load(d, deal, scores, carry) {
      if (!Array.isArray(deal) || deal.length !== 52 || !deal.every(s => isInt(s, 0, 3))) return false;
      begin(d, scores, carry);
      new Int32Array(W.memory.buffer, W.out_ptr(), 52).set(deal);
      return W.load_prepass(d) === 1;
    },
    phase,
    toAct() {
      if (!passed) return [0, 1, 2, 3].filter(s => !passes[s]);
      return over() ? [] : [W.get_turn()];
    },
    apply(seat, m) {
      if (!isInt(seat, 0, 3) || !isMove(m)) return false;
      if (!passed) {
        if (!keysIn(m, ['pass']) || passes[seat] || !Array.isArray(m.pass) || m.pass.length !== 3 || !m.pass.every(c => isInt(c, 0, 51))) return false;
        if (!W.valid_pass(seat, ...m.pass)) return false; // also refuses a card twice or a card not held
        passes[seat] = m.pass.slice();
        if (passes.every(Boolean)) {
          const pack = p => p[0] | (p[1] << 8) | (p[2] << 16);
          if (W.apply_passes(...passes.map(pack)) !== 1) throw new Error('leekha: checked passes refused');
          passed = true;
        }
        return true;
      }
      return keysIn(m, ['play']) && isInt(m.play, 0, 51) && seat === W.get_turn() && !over() && W.play(m.play) !== -2;
    },
    bot(seat, level, style) {
      const L = LEVELS[level] || LEVELS.normal;
      W.set_persona(seat, passed ? L.sims : L.passSims, L.noise, 1, 1, 0.5, 0);
      W.set_style(seat, style);
      if (passed) return { play: W.ai_move(seat) };
      const p = W.ai_pass(seat);
      return { pass: [p & 63, (p >> 8) & 63, (p >> 16) & 63] };
    },
    view(seat, spectator) {
      const ph = phase(), turn = W.get_turn();
      const trick = [];
      for (let i = 0, n = W.get_trick_len(); i < n; i++) trick.push(W.get_trick_card(i));
      return {
        phase: ph, turn: ph === 'play' ? T.seat(turn, seat) : -1, leader: T.seat(W.get_leader(), seat), tricksDone: W.get_tricks_done(),
        trick, counts: [0, 1, 2, 3].map(i => W.hand_list((i + seat) % 4)),
        points: T.seats([0, 1, 2, 3].map(s => W.get_hand_pts(s)), seat),
        lastTrick: [0, 1, 2, 3].map(i => W.last_trick_card(i)), lastLeader: T.seat(W.last_trick_leader(), seat),
        passDone: T.seats(passes.map(Boolean), seat),
        passed: !spectator && passes[seat] ? passes[seat].slice() : [],
        received: !spectator && passed ? passes[(seat + 3) % 4].slice() : [],
        hand: spectator ? [] : out(W.hand_list(seat)),
        legal: !spectator && ph === 'play' && turn === seat ? out(W.legal_list(seat)) : [],
      };
    },
    handResult(scores, carry) {
      const points = [0, 1, 2, 3].map(s => W.get_hand_pts(s)), q = W.get_qs_taker();
      const s = scores.map((x, i) => x + points[i]);
      const dealt = [0, 1, 2, 3].map(p => out(W.dealt_list(p)));
      const play = Array.from({ length: W.history_len() }, (_, i) => W.history_card(i));
      return { thrown: false, scores: s, carry: [0, 1, 2, 3].map(i => (i === q ? 1 : 0)), nextDealer: q >= 0 ? q : (dealer + 1) % 4,
        over: outcome(s, rules.partnership),
        record: { dealer, leader: W.deal_leader(), passes: passes.map(p => p.slice()), dealt, play, points, qsTaker: q } };
    },
  };
}

module.exports = {
  id: 'leekha',
  wasm: 'leekha.wasm',
  rules: { partnership: [true, false], passRestrict: [true, false], queenFirst: [true, false], avoid: [true, false] }, // defaults as in the solo page
  create,
  outcome,
  publicMove: (viewer, actor, m) => (m.pass && viewer !== actor ? { pass: true } : m),
  turnRecord: (r, p) => ({ ...r, dealer: T.seat(r.dealer, p), leader: T.seat(r.leader, p), passes: T.seats(r.passes, p), dealt: T.seats(r.dealt, p),
    points: T.seats(r.points, p), qsTaker: T.seat(r.qsTaker, p) }),
  turnScores: (s, p) => T.seats(s, p),
  turnOver: (o, p) => (o ? { ...(o.winner === undefined ? {} : { winner: T.team(o.winner, p) }), losers: o.losers.map(s => T.seat(s, p)) } : null),
};
```

In `server/games/index.js`, add `  leekha: require('./leekha.js'),` after the `400` line.

- [ ] **Step 4: Run the tests**

Run: `node tests/mp_games.js && node tests/mp_contract.js`
Expected: eight `ok:` lines and `mp_games: all passed`; then `mp_contract: tarneeb passed 7 rule sets`, `mp_contract: 400 passed 3 rule sets`, `mp_contract: leekha passed 5 rule sets`, `mp_contract: all passed`.

- [ ] **Step 5: The Leekha test player**

In `tests/mp_helpers.js`, add a `leekha` entry to `MOVES` after the `400` entry:

```js
  leekha: V => (V.phase === 'pass' && !V.passDone[0] && V.hand.length === 13 ? { pass: leekhaPass(V.hand) }
    : V.phase === 'play' && V.turn === 0 && V.legal.length ? { play: V.legal[0] } : null),
```

Run: `node tests/mp_room.js`
Expected: `mp_room: all passed` (unchanged; it still plays Tarneeb).

- [ ] **Step 6: Commit**

```bash
git add server/games/leekha.js server/games/index.js tests/mp_games.js tests/mp_helpers.js
git commit -m "Add the Leekha game module for multiplayer

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Room, privacy and fuzz coverage for every game

**Files:**
- Modify: `tests/mp_room.js` (`started`, the restart test, new tests)
- Modify: `tests/mp_privacy.js` (all games, pass fields and events)
- Modify: `tests/mp_fuzz.js` (all games)
- Modify: `CLAUDE.md` (server bullet, tests list, roadmap)

**Interfaces:**
- Consumes: modules `400` and `leekha` (Tasks 2 and 3); `H.humanMove`, `H.leekhaPass`, `H.snapshot`, `H.drive`, `H.myTurn`.
- Produces: tests only, plus documentation.

- [ ] **Step 1: Let `started` pick the game**

In `tests/mp_room.js`, replace the `started` function and its comment with:

```js
// A started game: Ali (host) at seat 0, Badr at seat 1, Easy bots at seats 2 and 3. Tarneeb to 31 unless
// opts.game and opts.rules say otherwise.
async function started(opts = {}) {
  const env = H.newEnv(opts);
  await env.room.create(opts.game || 'tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 1 });
  await a.send({ t: 'setup', rules: opts.rules || { target: 31 }, bots: [null, null, EASY, EASY], timer: opts.timer || 0 });
  await a.send({ t: 'start' });
  return { env, a, b };
}
```

Change the file's first comment line from `// The multiplayer Room with the Tarneeb module: lobby, whole games, refusals, connections, late joins,` to `// The multiplayer Room, mostly with the Tarneeb module, plus whole games of 400 and Leekha: lobby, refusals, connections, late joins,`.

- [ ] **Step 2: Add the new room tests**

Add after the test `'a whole game with two players and two bots'`:

```js
test('400 and Leekha: a whole game with two players and two bots', async () => {
  for (const [game, rules] of [['400', { target: 31 }], ['leekha', {}]]) {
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
  for (let i = 0; i < 100 && env.room.st.hand.moves.length < 2; i++) await env.tick(100); // the bots pass
  assert.deepStrictEqual(env.room.st.hand.moves.map(([s]) => s).sort(), [2, 3]);
  await env.tick(29000);
  assert.strictEqual(env.room.st.hand.moves.length, 2);
  await env.tick(1500);
  assert.deepStrictEqual(env.room.st.hand.moves.slice(2, 4).map(([s]) => s).sort(), [0, 1]);
  assert.notStrictEqual(env.room.game.phase(), 'pass');
  assert.deepStrictEqual(env.errors, []);
});
```

- [ ] **Step 3: Run the room tests**

Run: `node tests/mp_room.js`
Expected: every test prints `ok:` and the file ends with `mp_room: all passed`. If the 400 game does not end, look at the scores in `env.room.st.scores` before changing anything: the test players bid one above their minimum and play their highest legal card, which should make most bids.

- [ ] **Step 4: Run the restart test for every game**

In `tests/mp_room.js`, replace the test `'a restarted room rebuilds every phase from storage'` with:

```js
const RESTART = [['tarneeb', { target: 31 }, ['phase0', 'phase2', 'handOver', 'gameOver']], ['400', { target: 31 }, ['phase0', 'phase2', 'handOver', 'gameOver']],
  ['leekha', {}, ['phasepass', 'phaseplay', 'handOver', 'gameOver']]];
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
```

Run: `node tests/mp_room.js`
Expected: `ok: a restarted room rebuilds every phase from storage, in every game` and `mp_room: all passed`.

- [ ] **Step 5: Privacy for every game**

Replace the body of `tests/mp_privacy.js` from `(async () => {` to the end with:

```js
const GAMES = [['tarneeb', { suitLimit: true }], ['400', {}], ['leekha', {}]];

async function check(game, rules) {
  const env = H.newEnv({ seed: 11 });
  const problems = [];
  const deliver = env.room.onSend;
  env.room.onSend = (cid, text) => {
    deliver(cid, text);
    const msg = JSON.parse(text), room = env.room, c = room.conns.get(cid), p = c && room.person(c.pid);
    if (msg.t !== 'welcome' && /[0-9a-f]{32}/.test(text)) problems.push('token or hash in ' + msg.t);
    if (!p || msg.t === 'handOver') return;
    if (/"(dealt|deal|record|moves|hash|suits|passes)"/.test(text)) problems.push('hand record field in ' + msg.t);
    if (msg.t === 'event' && msg.seat !== 0 && (msg.move.suit !== undefined || Array.isArray(msg.move.pass))) problems.push("another player's bid suit or pass");
    if (!room.st.hand || room.st.phase !== 'hand') return;
    const seated = !p.waiting && p.seat >= 0;
    const own = seated ? room.game.view(p.seat, false).hand : [];
    const mine = room.st.hand.moves.find(([s, m]) => seated && s === p.seat && m.pass);
    const played = room.st.hand.moves.filter(([, m]) => m.play !== undefined).map(([, m]) => m.play);
    const seen = new Set([...own, ...played, ...(mine ? mine[1].pass : []), -1]);
    const scan = (x, key) => {
      if (Array.isArray(x) && ['hand', 'legal', 'trick', 'lastTrick', 'passed', 'received'].includes(key)) {
        for (const card of x) if (!seen.has(card)) problems.push(`card ${card} in ${msg.t}.${key}`);
      } else if (x && typeof x === 'object') for (const k of Object.keys(x)) scan(x[k], k);
    };
    scan(msg, '');
  };
  await env.room.create(game);
  const a = await env.join('Ali'), b = await env.join('Badr');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 1 });
  await a.send({ t: 'setup', rules, bots: [null, null, null, null], timer: 0 });
  await a.send({ t: 'start' });
  const c = await env.join('Cara'); // a spectator until the host seats them, which never happens here
  assert.ok(await H.drive(env, [a, b], () => env.room.st.handNo >= 4), game);
  assert.deepStrictEqual(problems, [], game);
  assert.deepStrictEqual(env.errors, [], game);
  assert.ok(a.last('handOver').record.dealt.every(h => h.length === 13), game);
  assert.ok(c.all('view').length > 0 && c.all('view').every(m => m.V.hand.length === 0), game);
  console.log(`mp_privacy: ${game} passed`);
}

(async () => {
  for (const [game, rules] of GAMES) await check(game, rules);
  console.log('mp_privacy: all passed');
})().catch(e => { console.error(e); process.exit(1); });
```

Change the file's comment lines to:

```js
// Every message a player receives in each game, checked against what that player may see before the hand
// ends: no other hand's cards, no other player's pass, no hidden bid suits, no hand record, no tokens or hashes.
```

Run: `node tests/mp_privacy.js`
Expected: `mp_privacy: tarneeb passed`, `mp_privacy: 400 passed`, `mp_privacy: leekha passed`, `mp_privacy: all passed`.

Then check that the scan catches a leak: temporarily change Leekha's `publicMove` in `server/games/leekha.js` to `(viewer, actor, m) => m`, run `node tests/mp_privacy.js`, and see it fail on leekha with `another player's bid suit or pass`. Restore the line and run it again to see it pass.

- [ ] **Step 6: Fuzz every game**

In `tests/mp_fuzz.js`, replace everything from `(async () => {` to the end with:

```js
async function fuzz(game, seed) {
  const env = H.newEnv({ seed });
  await env.room.create(game);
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
      assert.strictEqual(JSON.stringify(env.room.st), before, `${game}: a refused message changed the room`);
    }
    if (i % 5 === 4) await env.tick(1000);
  }
  assert.ok(refused > 2000, `${game}: only ${refused} refused`);
  assert.strictEqual(({}).polluted, undefined);
  assert.strictEqual(Object.prototype.polluted, undefined);
  assert.deepStrictEqual(env.errors, [], game);
  assert.strictEqual(env.room.dead, false, game);
  const h = env.room.st.handNo;
  assert.ok(await H.drive(env, [a, b], () => env.room.st.handNo > h + 1), `${game}: the room still plays normally`);
  assert.deepStrictEqual(env.errors, [], game);
  console.log(`mp_fuzz: ${game} passed`);
}

(async () => {
  await fuzz('tarneeb', 21);
  await fuzz('400', 22);
  await fuzz('leekha', 23);
  console.log('mp_fuzz: all passed');
})().catch(e => { console.error(e); process.exit(1); });
```

In `junk()`, replace the line that sets `o.m` with one that also sends three-card passes, so some of them name real cards:

```js
  if (k < 5) o.m = pick([{ play: pick(VALUES) }, { bid: pick(VALUES), suit: pick(VALUES) }, { trump: pick(VALUES) }, { pass: pick(VALUES) },
    { pass: [rnd(52), rnd(52), rnd(52)] }, { bid: rnd(16) }, pick(VALUES)]);
```

Run: `node tests/mp_fuzz.js`
Expected: `mp_fuzz: tarneeb passed`, `mp_fuzz: 400 passed`, `mp_fuzz: leekha passed`, `mp_fuzz: all passed`.

- [ ] **Step 7: Run the whole CI test list**

Run: `sh scripts/build.sh && for t in rules_crosscheck solver_vs_bruteforce save_restore leekha_prepass dd_line policy_features policy_train personalities tarneeb_rules tarneeb_ai tarneeb_bidding tarneeb_shuffle tarneeb_review tarneeb_claim tarneeb_coach tarneeb_styles 400_rules 400_ai 400_bidding 400_review 400_claim 400_coach 400_styles stats i18n mp_protocol mp_contract mp_games mp_room mp_privacy mp_fuzz stats_engine tournament_stats tournament_runs; do node tests/$t.js > /dev/null || echo "FAILED $t"; done; echo done`
Expected: only `done`, no `FAILED` line.

- [ ] **Step 8: Update CLAUDE.md**

In the Repository layout's `server/` bullet, replace `` `games/` (one module per game wrapping its wasm, listed in `games/index.js`; only Tarneeb so far) `` with:

```
`games/` (one module per game wrapping its wasm, listed in `games/index.js`: Tarneeb, 400 and Leekha; Leekha's module holds each pass until all four are in, then applies them together, and rebuilds a hand after a restart with `load_prepass`)
```

In the Tests line, replace `` `node tests/mp_contract.js`, `` with `` `node tests/mp_contract.js`, `node tests/mp_games.js`, ``.

In the Roadmap, replace the line beginning `Now: multiplayer.` with:

```
Now: multiplayer. Done: the server core (Room, protocol, limits, storage, tests) and the Tarneeb, 400 and Leekha modules. Next plans: the Cloudflare adapter (needs Ali's Cloudflare account and an approved, pinned `wrangler`), then `web/mp.js` and the pages.
```

- [ ] **Step 9: Commit**

```bash
git add tests/mp_room.js tests/mp_privacy.js tests/mp_fuzz.js CLAUDE.md
git commit -m "Test multiplayer rooms, privacy and junk messages for all three games

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
