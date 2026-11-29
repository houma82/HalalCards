# Tarneeb Hand Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Tarneeb hand review like Leekha's: every hand visible, each card's perfect-play value in tricks, a costly plays scan, a Best play column in the end-of-hand table, and Copy hand.

**Architecture:** The Tarneeb engine records each hand (deal, bids with hidden suits, cards played) and gains a trick-counting perfect-play solver (alpha-beta with a transposition table, equivalent cards and an estimated mode for early positions, as in Leekha). The page adds the review dialog and Best play column; the Copy hand text format lives in a small shared script that the page and the Node tests both load.

**Tech Stack:** Freestanding C++17 to WebAssembly (`sh scripts/build.sh`), Node tests loading `web/tarneeb.wasm`, plain JS in `web/tarneeb.html`.

**Spec:** `docs/superpowers/specs/2026-11-29-tarneeb-review-design.md`

## Global Constraints

- Engine stays freestanding: no libc, no allocation, no system headers.
- Leekha's engine and page are not touched.
- The solver never changes the live game or the bots' random state (`rngS` is restored after every analysis export).
- Plain English in UI text, comments and docs; no em or en dashes.
- No new packages; Node built-ins only.
- Card text: g/y/b/r plus the shown rank (2 to 10, 11 to 13, 1 for the ace); seats 0 to 3, 0 is you.
- Run `sh scripts/build.sh` after every engine change before running tests.

## Review Focus

1. Undo or Replay after opening the review, then reviewing again: the record and solver tables must match the hand as it now stands. (Task 1 save/restore test; Task 5 stops the line and calls `dd_done` on undo, replay and new hand.)
2. Analysis must not change what the bots play next. (Task 2 test.)
3. A hand won with all 13 tricks or a hand where the contract went down: values and "made / down" text stay right at both extremes. (Task 3 consistency test covers every position of many hands; Task 5 browser check includes a failed contract.)
4. Early positions where the exact solve runs out of budget must come back as estimates, not wrong exact values or hangs. (Task 3 status and speed test.)
5. Copy hand with the suit limit off (trumps chosen after bidding) and on (hidden suits): both replay exactly. (Task 4 test covers both.)

---

### Task 1: Hand record

**Files:**
- Modify: `src/tarneeb.cpp`
- Create: `tests/tarneeb_review.js`
- Modify: `.github/workflows/deploy.yml`

**Interfaces:**
- Produces (C++): `dealt[4]` (hands as dealt), `hist[52]`, `histLen`, `bidLogSuit[40]` (suit of each bidding action, -1 for a pass or without the suit limit); all saved in snapshots.
- Produces (exports): `dealt_list(seat)` writes the seat's dealt cards to OUT and returns 13; `history_len()`; `history_card(i)` (or -1); `bid_suits()` writes one suit per `bid_log` entry to OUT and returns the count.
- Test helpers in `tests/tarneeb_review.js`: `W`, `out(n)`, `playOut(W)`.

- [ ] **Step 1: Write the failing test**

Create `tests/tarneeb_review.js`:

```js
// Tarneeb hand review: the hand record, the perfect-play solver, review analysis and Copy hand.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const bytes = fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'));
const load = () => new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
const W = load();
const outOf = X => n => Array.from(new Int32Array(X.memory.buffer, X.out_ptr(), 256).slice(0, n));
const out = outOf(W);
function playOut(X, stopAt = 52) {
  const o = outOf(X);
  while (X.get_phase() === 0) { const s = X.bid_turn(), x = X.ai_bid(s); X.make_bid(s, x >> 2, x & 3); }
  if (X.get_phase() === 1) X.set_trump(X.ai_trump(o(X.contract_info())[0]));
  while (X.get_phase() === 2 && X.history_len() < stopAt) X.play(X.ai_move(X.get_turn()));
}
function newHand(X, seed, suitLimit = 1) {
  X.init(seed); X.set_options(0, 1, suitLimit);
  for (let s = 0; s < 4; s++) X.set_persona(s, 6, 0.1);
  X.start_hand(seed % 4);
}

// Hand record: the deal, every card in order, and each bid's hidden suit; restored with undo.
{
  newHand(W, 11);
  const dealt = [0, 1, 2, 3].map(s => out(W.hand_list(s)));
  playOut(W, 20);
  W.save_state(4);
  const before = W.history_len();
  playOut(W);
  assert.strictEqual(W.get_phase(), 3);
  for (let s = 0; s < 4; s++) assert.deepStrictEqual(out(W.dealt_list(s)), dealt[s]);
  assert.strictEqual(W.history_len(), 52);
  const hist = Array.from({ length: 52 }, (_, i) => W.history_card(i));
  assert.strictEqual(new Set(hist).size, 52);
  assert.strictEqual(W.history_card(52), -1);
  const nBids = W.bid_log(), log = out(3 * nBids), suits = out(W.bid_suits());
  assert.strictEqual(suits.length, nBids);
  for (let i = 0; i < nBids; i++) assert.ok(log[3 * i + 1] === 0 ? suits[i] === -1 : suits[i] >= 0 && suits[i] <= 3);
  W.load_state(4);
  assert.strictEqual(W.history_len(), before);
}

console.log('tarneeb review: ok');
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `sh scripts/build.sh && node tests/tarneeb_review.js`
Expected: FAIL with `TypeError: X.history_len is not a function`.

- [ ] **Step 3: Implement**

In `src/tarneeb.cpp`, next to the bidding record statics:

```cpp
// Hand record for the review and Copy hand.
static u64 dealt[4];
static int hist[52], histLen, bidLogSuit[40];
```

In `resetHand`, after the existing lines, add:

```cpp
  for (int s = 0; s < 4; s++) dealt[s] = G.hand[s];
  histLen = 0;
```

(`resetHand` runs after `start_hand` and `load_deal` have set the hands.)

In `make_bid`, inside the `if (bidLogN < 40) { ... }` record line, before `bidLogN++`, add `bidLogSuit[bidLogN] = (b && optSuitLimit) ? s : -1;`, so the line reads:

```cpp
  if (bidLogN < 40) { bidLog[bidLogN][0] = seat; bidLog[bidLogN][1] = b; bidLog[bidLogN][2] = minAt; bidLogSuit[bidLogN] = (b && optSuitLimit) ? s : -1; bidLogN++; }
```

In `play`, after the legality check and before `int ld = G.leader;`, add `hist[histLen++] = card;`.

Exports, next to `bid_log`:

```cpp
EXPORT(dealt_list) int dealt_list(int seat) { int n = 0; for (u64 m = dealt[seat & 3]; m; m &= m - 1) OUT[n++] = lowestBit(m); return n; }
EXPORT(history_len) int history_len() { return histLen; }
EXPORT(history_card) int history_card(int i) { return i >= 0 && i < histLen ? hist[i] : -1; }
EXPORT(bid_suits) int bid_suits() { for (int i = 0; i < bidLogN; i++) OUT[i] = bidLogSuit[i]; return bidLogN; }
```

Snapshot: add `u64 dealt[4]; int hist[52], histLen, bidLogSuit[40];` to `struct Snapshot`. In `save_state` add:

```cpp
  for (int i = 0; i < 4; i++) s.dealt[i] = dealt[i];
  for (int i = 0; i < 52; i++) s.hist[i] = hist[i];
  for (int i = 0; i < 40; i++) s.bidLogSuit[i] = bidLogSuit[i];
  s.histLen = histLen;
```

and the reverse in `load_state`:

```cpp
  for (int i = 0; i < 4; i++) dealt[i] = s.dealt[i];
  for (int i = 0; i < 52; i++) hist[i] = s.hist[i];
  for (int i = 0; i < 40; i++) bidLogSuit[i] = s.bidLogSuit[i];
  histLen = s.histLen;
```

In `.github/workflows/deploy.yml`, add `node tests/tarneeb_review.js` after `node tests/tarneeb_shuffle.js`, same indentation.

- [ ] **Step 4: Run the tests**

Run: `sh scripts/build.sh && node tests/tarneeb_review.js && node tests/tarneeb_rules.js && node tests/tarneeb_ai.js && node tests/tarneeb_bidding.js && node tests/tarneeb_shuffle.js`
Expected: `tarneeb review: ok` and every other test passes unchanged.

- [ ] **Step 5: Commit**

```bash
git add src/tarneeb.cpp tests/tarneeb_review.js .github/workflows/deploy.yml
git commit -m "Record each Tarneeb hand for the review"
```

---

### Task 2: Perfect-play solver

**Files:**
- Modify: `src/tarneeb.cpp`
- Modify: `tests/tarneeb_review.js`

**Interfaces:**
- Consumes: `State`, `legalMask`, `trickWinIdx`, `applyMove`, `policyMove`, `rngS`.
- Produces (C++): `ddSearch(const State&, int alpha, int beta)` returns tricks team 0 takes from the position to the end (team 0 maximises); globals `ddGen`, `ddNodes`, `ddLimit`, `ddAborted`, `ddApprox`, `ddApproxRoot`, `ddApproxDepth`, `DD_LEAF_EXACT`; `ddNextGen()`, `ddReduce(st, p, L)`, `ddCardsLeft(st)`.
- Produces (export, test helper): `dd_solve_current(nodeLimitK)` returns team 0's exact tricks from the live position to the end, or -1 if the budget ran out; restores `rngS`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/tarneeb_review.js`, before the final `console.log`:

```js
// Solver against brute force: plain minimax over the live position, team 0 maximising its tricks.
function bruteForce(hands, trick, leader, turn, trump) {
  const suit = c => Math.floor(c / 13), rank = c => c % 13;
  function winner(t, ld) {
    let w = 0;
    for (let i = 1; i < 4; i++) {
      const c = t[i], b = t[w];
      if ((suit(c) === trump && suit(b) !== trump) || (suit(c) === suit(b) && rank(c) > rank(b))) w = i;
    }
    return (ld + w) % 4;
  }
  function go(trick, leader, turn) {
    if (hands.every(h => h.length === 0) && trick.length === 0) return 0;
    const h = hands[turn];
    const follow = trick.length ? h.filter(c => suit(c) === suit(trick[0])) : [];
    const legal = follow.length ? follow : h;
    let best = turn % 2 === 0 ? -1 : 99;
    for (const c of legal) {
      hands[turn] = h.filter(x => x !== c);
      const t = trick.concat([c]);
      let v;
      if (t.length === 4) { const w = winner(t, leader); v = (w % 2 === 0 ? 1 : 0) + go([], w, w); }
      else v = go(t, leader, (turn + 1) % 4);
      hands[turn] = h;
      best = turn % 2 === 0 ? Math.max(best, v) : Math.min(best, v);
    }
    return best;
  }
  return go(trick, leader, turn);
}
{
  let checked = 0;
  for (let k = 0; k < 60; k++) {
    newHand(W, 2000 + k, k % 2);
    const stopAt = 52 - 4 * (3 + (k % 2)) + (k % 4); // 3 or 4 tricks left, sometimes mid-trick
    playOut(W, stopAt);
    if (W.get_phase() !== 2) continue;
    const hands = [0, 1, 2, 3].map(s => out(W.hand_list(s)));
    const trick = Array.from({ length: W.get_trick_len() }, (_, i) => W.get_trick_card(i));
    const trump = out(W.contract_info())[2];
    const expect = bruteForce(hands, trick, W.get_leader(), W.get_turn(), trump);
    assert.strictEqual(W.dd_solve_current(100000), expect, `position ${k}`);
    checked++;
  }
  assert.ok(checked >= 50, 'enough endgames checked');
}

// Analysis leaves the bots' random state alone: the next bot card is the same with or without it.
{
  newHand(W, 3100);
  playOut(W, 30);
  W.save_state(6);
  const a = W.ai_move(W.get_turn());
  W.load_state(6);
  W.dd_solve_current(100000);
  assert.strictEqual(W.ai_move(W.get_turn()), a);
}
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `sh scripts/build.sh && node tests/tarneeb_review.js`
Expected: FAIL with `TypeError: W.dd_solve_current is not a function`.

- [ ] **Step 3: Implement**

In `src/tarneeb.cpp`, after `rollout` and `policyMove` (the solver's estimates use `policyMove`), add:

```cpp
// ---------- Perfect-play solver (hand review) ----------
// Values are the tricks team 0 (seats 0 and 2) takes from a position to the end of the hand with
// all hands visible, team 0 maximising and team 1 minimising.
struct DDE { u64 key; signed char val, flag, best; unsigned short gen; };
static const int DD_BITS = 18;
static DDE DT[1 << DD_BITS];
static unsigned short ddGen = 1, ddGenCounter = 1;
static long long ddNodes, ddLimit;
static bool ddAborted, ddApprox;
static int ddApproxRoot, ddApproxDepth;
static const int DD_LEAF_EXACT = 16; // estimates play out to this many cards, then solve exactly
enum { DD_EXACT = 1, DD_LOWER = 2, DD_UPPER = 3 };
static unsigned short ddNextGen() { if (++ddGenCounter == 0) ddGenCounter = 1; return ddGenCounter; }

static u64 mix64(u64 x) { x ^= x >> 33; x *= 0xff51afd7ed558ccdull; x ^= x >> 33; x *= 0xc4ceb9fe1a85ec53ull; x ^= x >> 33; return x; }
// At a trick boundary the hands, the leader and the trumps decide everything that follows.
static u64 ddKey(const State& st) {
  return mix64(st.hand[0]) ^ mix64(st.hand[1] ^ 0x9E3779B97F4A7C15ull) ^ mix64(st.hand[2] ^ 0xC2B2AE3D27D4EB4Full) ^
         mix64(st.hand[3] ^ 0x165667B19E3779F9ull) ^ mix64((u64)(st.leader * 8 + st.trump + 1) * 0x27D4EB2F165667C5ull);
}
static int ddCardsLeft(const State& st) { return popc(st.hand[0] | st.hand[1] | st.hand[2] | st.hand[3]); }

// Cards of one suit in one hand with no card between them still out elsewhere (in another hand or
// the current trick) win and lose the same tricks; keep the lowest of each run.
static u64 ddReduce(const State& st, int p, u64 L) {
  u64 trickCards = 0;
  for (int i = 0; i < st.trickLen; i++) trickCards |= bit(st.trick[i]);
  u64 transparent = (st.played & ~trickCards) | st.hand[p];
  u64 res = 0;
  for (int s = 0; s < 4; s++) {
    int prev = -1;
    for (u64 m = L & suitMask(s); m; m &= m - 1) {
      int c = lowestBit(m);
      if (prev >= 0) {
        u64 between = (bit(c) - 1) & ~((bit(prev) << 1) - 1);
        if ((between & ~transparent) == 0) continue;
      }
      res |= bit(c);
      prev = c;
    }
  }
  return res;
}

// Moves most likely to be best first: the table's best move, then winning cheaply, else low cards.
static int ddOrder(const State& st, int p, u64 L, int* mv, int ttBest) {
  int key[13], n = 0;
  int wi = st.trickLen ? trickWinIdx(st) : -1, win = wi >= 0 ? st.trick[wi] : -1;
  bool partnerWins = wi >= 0 && ((st.leader + wi) & 3) == ((p + 2) & 3);
  for (u64 m = L; m; m &= m - 1) {
    int c = lowestBit(m), r = rankOf(c), k;
    if (wi < 0) k = r;
    else {
      bool beats = (suitOf(c) == suitOf(win) && rankOf(c) > rankOf(win)) || (suitOf(c) == st.trump && suitOf(win) != st.trump);
      k = (!partnerWins && beats) ? 50 - r : -r;
    }
    if (c == ttBest) k = 1000;
    mv[n] = c; key[n] = k; n++;
  }
  for (int i = 1; i < n; i++) {
    int c = mv[i], k = key[i], j = i - 1;
    while (j >= 0 && key[j] < k) { mv[j + 1] = mv[j]; key[j + 1] = key[j]; j--; }
    mv[j + 1] = c; key[j + 1] = k;
  }
  return n;
}

static int ddSearch(const State& st, int alpha, int beta);
// Estimate: play out with the bots' playout policy, then solve the last cards exactly.
static int ddLeaf(const State& st) {
  State sim = st;
  while (sim.tricksDone < 13 && ddCardsLeft(sim) > DD_LEAF_EXACT) applyMove(sim, policyMove(sim, sim.turn));
  int v = sim.tricks[0] - st.tricks[0];
  if (sim.tricksDone < 13) { ddApprox = false; v += ddSearch(sim, -1, 14); ddApprox = true; }
  return v;
}

static int ddSearch(const State& st, int alpha, int beta) {
  int rem = 13 - st.tricksDone;
  if (rem == 0) return 0;
  if (rem <= alpha) return rem; // the value is between 0 and the tricks left
  if (beta <= 0) return 0;
  if (++ddNodes > ddLimit) { ddAborted = true; return 0; }
  if (ddApprox && st.trickLen == 0 && st.tricksDone - ddApproxRoot >= ddApproxDepth && ddCardsLeft(st) > DD_LEAF_EXACT) return ddLeaf(st);
  DDE* e = 0;
  u64 key = 0;
  int ttBest = -1;
  if (st.trickLen == 0) {
    key = ddKey(st);
    e = &DT[key & ((1u << DD_BITS) - 1)];
    if (e->key == key && e->gen == ddGen) {
      ttBest = e->best;
      if (e->flag == DD_EXACT) return e->val;
      if (e->flag == DD_LOWER && e->val > alpha) alpha = e->val;
      else if (e->flag == DD_UPPER && e->val < beta) beta = e->val;
      if (alpha >= beta) return e->val;
    }
  }
  int a0 = alpha, b0 = beta, p = st.turn;
  bool isMax = (p & 1) == 0;
  int mv[13];
  int n = ddOrder(st, p, ddReduce(st, p, legalMask(st, p)), mv, ttBest);
  int best = isMax ? -1 : 14, bestCard = mv[0];
  for (int i = 0; i < n; i++) {
    State ch = st;
    int w = applyMove(ch, mv[i]);
    int gain = (w >= 0 && (w & 1) == 0) ? 1 : 0;
    int v = gain + ddSearch(ch, alpha - gain, beta - gain);
    if (ddAborted) return 0;
    if (isMax) { if (v > best) { best = v; bestCard = mv[i]; } if (best > alpha) alpha = best; }
    else { if (v < best) { best = v; bestCard = mv[i]; } if (best < beta) beta = best; }
    if (alpha >= beta) break;
  }
  if (e) {
    e->key = key; e->val = (signed char)best; e->gen = ddGen; e->best = (signed char)bestCard;
    e->flag = best <= a0 ? DD_UPPER : (best >= b0 ? DD_LOWER : DD_EXACT);
  }
  return best;
}

// Test helper: team 0's exact tricks from the live position to the end, or -1 over budget.
EXPORT(dd_solve_current) int dd_solve_current(int nodeLimitK) {
  u64 keepRng = rngS;
  ddGen = ddNextGen(); ddNodes = 0; ddLimit = (long long)nodeLimitK * 1000; ddAborted = false; ddApprox = false;
  int v = ddSearch(G, -1, 14);
  rngS = keepRng;
  return ddAborted ? -1 : v;
}
```

`ddSearch` must be placed after `G` is declared (the export uses it); if `G` is declared below `policyMove`, put the solver block after the game state statics. Keep the solver above any export that uses it.

- [ ] **Step 4: Run the tests**

Run: `sh scripts/build.sh && node tests/tarneeb_review.js`
Expected: `tarneeb review: ok`. If a brute-force position disagrees, the failing position number is in the message; debug with superpowers:systematic-debugging (most likely culprits: `ddReduce` treating trick cards as gone, or a table entry stored after an aborted search).

- [ ] **Step 5: Commit**

```bash
git add src/tarneeb.cpp tests/tarneeb_review.js
git commit -m "Add a perfect-play trick solver to the Tarneeb engine"
```

---

### Task 3: Review analysis and the perfect-play line

**Files:**
- Modify: `src/tarneeb.cpp`
- Modify: `tests/tarneeb_review.js`

**Interfaces:**
- Consumes: `ddSearch`, `ddReduce`, `ddNextGen`, solver globals (Task 2); `dealt`, `hist`, `histLen` (Task 1); `highBidder`, `G.trump`, `phase`.
- Produces (exports): `dd_analyze(k, nodeLimitK, approxDepth)` writes (card, mover's team's total tricks for the hand x 10, status 0 exact / 1 estimated / 2 unknown) triples for every legal card after the first k recorded cards, returns the count (0 if not in play or hand over at k); `dd_line_start(k)`; `dd_line_step(nodeLimitK, approxDepth)` plays one perfect-play card, returns cards left, OUT[0] team 0 tricks, OUT[1] team 1 tricks, OUT[2] 1 if any choice was estimated; `dd_done()` makes the next analysis start with fresh tables.

- [ ] **Step 1: Write the failing tests**

Append to `tests/tarneeb_review.js`, before the final `console.log`:

```js
// Review values: for the last six tricks of finished hands (exact), the best card's value equals the
// tricks the mover's team ends with when everyone then plays the perfect-play line.
{
  for (let h = 0; h < 8; h++) {
    newHand(W, 4000 + h, h % 2);
    playOut(W);
    assert.strictEqual(W.get_phase(), 3);
    for (let k = 28; k < 52; k += 3) {
      const o = out(3 * W.dd_analyze(k, 100000, 0));
      const vals = [], stats = [];
      for (let i = 0; i < o.length; i += 3) { vals.push(o[i + 1]); stats.push(o[i + 2]); }
      assert.ok(stats.every(s => s === 0), 'exact late in the hand');
      W.dd_line_start(k);
      const mover = (() => { // the seat to play after k cards, from the record
        let leader = out(W.contract_info())[0], trick = [];
        const trump = out(W.contract_info())[2];
        for (let i = 0; i < k; i++) {
          trick.push(W.history_card(i));
          if (trick.length === 4) {
            let w = 0;
            for (let j = 1; j < 4; j++) {
              const c = trick[j], b = trick[w], sc = Math.floor(c / 13), sb = Math.floor(b / 13);
              if ((sc === trump && sb !== trump) || (sc === sb && c % 13 > b % 13)) w = j;
            }
            leader = (leader + w) % 4; trick = [];
          }
        }
        return (leader + trick.length) % 4;
      })();
      let left;
      do left = W.dd_line_step(100000, 0); while (left > 0);
      const t = out(3);
      assert.strictEqual(Math.max(...vals), 10 * t[mover % 2], `hand ${h} position ${k}`);
      assert.strictEqual(t[2], 0);
    }
  }
  W.dd_done();
}

// Early positions: within the page's budget every card gets a value (exact or estimated), quickly.
{
  newHand(W, 5000, 1);
  playOut(W);
  let t0 = Date.now();
  const o = out(3 * W.dd_analyze(0, 1500, 1));
  const first = Date.now() - t0;
  assert.ok(o.length >= 3);
  for (let i = 0; i < o.length; i += 3) assert.ok(o[i + 2] !== 2 && o[i + 1] >= 0 && o[i + 1] <= 130);
  t0 = Date.now();
  W.dd_line_start(0);
  let left;
  do left = W.dd_line_step(1500, 1); while (left > 0);
  const line = Date.now() - t0;
  const t = out(3);
  assert.strictEqual(t[0] + t[1], 13);
  console.log(`review speed: first card's analysis ${first} ms, whole perfect-play line ${line} ms`);
  assert.ok(first < 4000 && line < 20000, 'fast enough for the page');
  W.dd_done();
}
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `sh scripts/build.sh && node tests/tarneeb_review.js`
Expected: FAIL with `TypeError: W.dd_analyze is not a function`.

- [ ] **Step 3: Implement**

In `src/tarneeb.cpp`, after the Task 2 solver and after `dealt`, `hist` and the game state statics are declared:

```cpp
static unsigned short ddGenExact, ddGenApprox;
static bool ddFresh = false; // false after dd_done: the next analysis starts with fresh tables

// Values every legal card of the player to move: the mover's team's tricks for the whole hand with
// perfect play from here (x10), and a status (0 exact, 1 estimated, 2 unknown).
static int ddScore(const State& st, int nodeLimitK, int approxDepth, int* cards, int* vals, int* stats) {
  if (!ddFresh) { ddGenExact = ddNextGen(); ddGenApprox = ddNextGen(); ddFresh = true; }
  u64 keepRng = rngS;
  int team = st.turn & 1, n = 0, repVal[52], repStat[52];
  u64 L = legalMask(st, st.turn), reps = ddReduce(st, st.turn, L);
  for (u64 m = L; m; m &= m - 1) {
    int c = lowestBit(m), rep = c;
    if (!(reps & bit(c))) rep = highestBit(reps & suitMask(suitOf(c)) & (bit(c) - 1));
    if (rep == c) {
      State ch = st;
      applyMove(ch, c);
      ddGen = ddGenExact; ddNodes = 0; ddLimit = (long long)nodeLimitK * 1000; ddAborted = false; ddApprox = false;
      int f = ddSearch(ch, -1, 14), status = 0;
      if (ddAborted && approxDepth > 0) {
        ddGen = ddGenApprox; ddApprox = true; ddApproxRoot = ch.tricksDone; ddApproxDepth = approxDepth;
        ddNodes = 0; ddAborted = false;
        f = ddSearch(ch, -1, 14);
        ddApprox = false; status = 1;
      }
      if (ddAborted) status = 2;
      int t0 = ch.tricks[0] + f;
      repVal[c] = 10 * (team == 0 ? t0 : 13 - t0);
      repStat[c] = status;
    } else { repVal[c] = repVal[rep]; repStat[c] = repStat[rep]; }
    cards[n] = c; vals[n] = repVal[c]; stats[n] = repStat[c]; n++;
  }
  rngS = keepRng;
  return n;
}

// The recorded hand after its first k cards, with every hand visible.
static void ddStart(State& st, int k) {
  for (int s = 0; s < 4; s++) { st.hand[s] = dealt[s]; st.voids[s] = 0; st.playedBy[s] = 0; }
  st.played = 0; st.trickLen = 0; st.tricksDone = 0; st.tricks[0] = st.tricks[1] = 0;
  st.trump = G.trump; st.leader = st.turn = highBidder < 0 ? 0 : highBidder;
  if (k > histLen) k = histLen;
  for (int i = 0; i < k; i++) applyMove(st, hist[i]);
}

EXPORT(dd_analyze) int dd_analyze(int k, int nodeLimitK, int approxDepth) {
  if (phase != 2 && phase != 3) return 0;
  State st;
  ddStart(st, k);
  if (st.tricksDone >= 13) return 0;
  int cards[13], vals[13], stats[13];
  int n = ddScore(st, nodeLimitK, approxDepth, cards, vals, stats);
  for (int i = 0; i < n; i++) { OUT[3 * i] = cards[i]; OUT[3 * i + 1] = vals[i]; OUT[3 * i + 2] = stats[i]; }
  return n;
}

// Perfect-play line from position k, one card per call so the page can stop it.
static State lineSt;
static bool lineApprox;
EXPORT(dd_line_start) void dd_line_start(int k) { ddStart(lineSt, k); lineApprox = false; }
EXPORT(dd_line_step) int dd_line_step(int nodeLimitK, int approxDepth) {
  if ((phase == 2 || phase == 3) && lineSt.tricksDone < 13) {
    int cards[13], vals[13], stats[13];
    int n = ddScore(lineSt, nodeLimitK, approxDepth, cards, vals, stats), best = -1;
    for (int i = 0; i < n; i++) if (stats[i] != 2 && (best < 0 || vals[i] > vals[best])) best = i;
    if (best < 0) best = 0;
    if (stats[best] != 0) lineApprox = true;
    applyMove(lineSt, cards[best]);
  }
  OUT[0] = lineSt.tricks[0]; OUT[1] = lineSt.tricks[1]; OUT[2] = lineApprox ? 1 : 0;
  return ddCardsLeft(lineSt);
}
EXPORT(dd_done) void dd_done() { ddFresh = false; }
```

- [ ] **Step 4: Run the tests and tune the budget if needed**

Run: `sh scripts/build.sh && node tests/tarneeb_review.js`
Expected: the speed line prints and `tarneeb review: ok`. If the speed bound fails, lower the page budget (the 1500 in the test and in Task 5, for example to 500) or raise `DD_LEAF_EXACT` cost down by lowering it to 12; rerun, and record a ruling with the measured times.

- [ ] **Step 5: Commit**

```bash
git add src/tarneeb.cpp tests/tarneeb_review.js
git commit -m "Analyse recorded Tarneeb hands card by card and along the perfect-play line"
```

---

### Task 4: Copy hand text

**Files:**
- Create: `web/tarneeb-handtext.js`
- Modify: `tests/tarneeb_review.js`, `web/sw.js`

**Interfaces:**
- Produces (JS, browser global `TarneebText` and Node module): `handText(rec)` and `parseHandText(text)`, where `rec = { rules: { scoring, kaboot, suitLimit, target, shuffle }, level, scores: [us, them], dealer, bids: [[seat, bid, suit]], trump, dealt: [[13 cards] x4], hist: [cards] }`. `parseHandText(handText(rec))` returns an equal record (dealt hands sorted).

- [ ] **Step 1: Write the failing test**

Append to `tests/tarneeb_review.js`, before the final `console.log`:

```js
// Copy hand: the text replays to the same hand in a fresh engine, with the suit limit on and off.
{
  const { handText, parseHandText } = require(path.join(__dirname, '..', 'web', 'tarneeb-handtext.js'));
  for (const suitLimit of [1, 0]) {
    newHand(W, 6000 + suitLimit, suitLimit);
    playOut(W);
    const nBids = W.bid_log(), log = out(3 * nBids), suits = out(W.bid_suits());
    const rec = {
      rules: { scoring: 0, kaboot: true, suitLimit: !!suitLimit, target: 41, shuffle: 2 }, level: 'normal', scores: [12, -3],
      dealer: (6000 + suitLimit) % 4,
      bids: Array.from({ length: nBids }, (_, i) => [log[3 * i], log[3 * i + 1], suits[i]]),
      trump: out(W.contract_info())[2],
      dealt: [0, 1, 2, 3].map(s => out(W.dealt_list(s))),
      hist: Array.from({ length: 52 }, (_, i) => W.history_card(i)),
    };
    const text = handText(rec);
    assert.strictEqual(text.split('\n').length, 4);
    assert.ok(text.startsWith('tarneeb1 '));
    const p = parseHandText(text);
    assert.deepStrictEqual(p, rec);
    // Replay in a fresh engine.
    const X = load(), xo = outOf(X);
    X.init(1); X.set_options(p.rules.scoring, p.rules.kaboot ? 1 : 0, p.rules.suitLimit ? 1 : 0);
    const m = new Int32Array(X.memory.buffer, X.out_ptr(), 256);
    p.dealt.forEach((h, s) => h.forEach(c => { m[c] = s; }));
    assert.strictEqual(X.load_deal(p.dealer), 1);
    for (const [s, b, su] of p.bids) assert.strictEqual(X.make_bid(s, b, su < 0 ? 0 : su), 1);
    if (X.get_phase() === 1) X.set_trump(p.trump);
    for (const c of p.hist) assert.notStrictEqual(X.play(c), -2);
    assert.strictEqual(X.get_phase(), 3);
    assert.deepStrictEqual(xo(X.hand_result()), out(W.hand_result()));
  }
}
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node tests/tarneeb_review.js`
Expected: FAIL with `Cannot find module '.../web/tarneeb-handtext.js'`.

- [ ] **Step 3: Implement**

Create `web/tarneeb-handtext.js`:

```js
// A Tarneeb hand as four lines of compact text (Copy hand), and back. Seats are 0 to 3 (0 is you);
// cards are g/y/b/r (clubs, diamonds, spades, hearts) plus the shown rank (2 to 10, 11 to 13, 1 the ace).
// Used by tarneeb.html (as the global TarneebText) and by the Node tests.
(function (root) {
  const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '1'];
  const SUITS = 'gybr';
  const cc = c => SUITS[Math.floor(c / 13)] + RANKS[c % 13];
  const card = t => SUITS.indexOf(t[0]) * 13 + RANKS.indexOf(t.slice(1));

  function handText(r) {
    const tricks = [];
    for (let i = 0; i < r.hist.length; i += 4) tricks.push(r.hist.slice(i, i + 4).map(cc).join(','));
    return [
      `tarneeb1 rules=${r.rules.scoring}${r.rules.kaboot ? 1 : 0}${r.rules.suitLimit ? 1 : 0} target=${r.rules.target}` +
        ` shuffle=${r.rules.shuffle} level=${r.level} scores=${r.scores.join(',')} dealer=${r.dealer}`,
      `bids ${r.bids.map(([s, b, su]) => `${s}:${b}${b && su >= 0 ? SUITS[su] : ''}`).join(' ')} trump=${SUITS[r.trump]}`,
      `hand ${r.dealt.map(h => h.slice().sort((a, b) => a - b).map(cc).join(',')).join(' ')}`,
      `play ${tricks.join(' ')}`,
    ].join('\n');
  }

  function parseHandText(text) {
    const lines = {};
    for (const l of text.trim().split('\n')) { const i = l.indexOf(' '); lines[l.slice(0, i)] = l.slice(i + 1); }
    const kv = {};
    for (const x of lines.tarneeb1.split(' ')) { const [k, v] = x.split('='); kv[k] = v; }
    const parts = lines.bids.split(' ').filter(Boolean);
    const trump = SUITS.indexOf(parts.pop().split('=')[1]);
    const bids = parts.map(x => {
      const [s, rest] = x.split(':');
      const m = rest.match(/^(\d+)([gybr]?)$/);
      return [Number(s), Number(m[1]), m[2] ? SUITS.indexOf(m[2]) : -1];
    });
    return {
      rules: { scoring: Number(kv.rules[0]), kaboot: kv.rules[1] === '1', suitLimit: kv.rules[2] === '1', target: Number(kv.target), shuffle: Number(kv.shuffle) },
      level: kv.level,
      scores: kv.scores.split(',').map(Number),
      dealer: Number(kv.dealer),
      bids,
      trump,
      dealt: lines.hand.split(' ').map(h => h.split(',').map(card)),
      hist: (lines.play || '').split(' ').filter(Boolean).flatMap(t => t.split(',').map(card)),
    };
  }

  const api = { handText, parseHandText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TarneebText = api;
})(this);
```

In `web/sw.js`, add `'./tarneeb-handtext.js'` to `FILES` after `'./tarneeb-worker.js'`.

- [ ] **Step 4: Run the tests**

Run: `node tests/tarneeb_review.js`
Expected: `tarneeb review: ok`. (`dealt_list` returns cards in ascending order, which is also the sorted order `parseHandText` produces, so the records compare equal.)

- [ ] **Step 5: Commit**

```bash
git add web/tarneeb-handtext.js web/sw.js tests/tarneeb_review.js
git commit -m "Add the Tarneeb Copy hand text format"
```

---

### Task 5: The page: Best play column, review dialog, costly plays, Copy hand

**Files:**
- Modify: `web/tarneeb.html`, `web/tarneeb-worker.js`, `CLAUDE.md`

**Interfaces:**
- Consumes: exports `dealt_list`, `history_len`, `history_card`, `bid_log`, `bid_suits`, `dd_analyze`, `dd_line_start`, `dd_line_step`, `dd_done` (Tasks 1 to 3); `TarneebText.handText` (Task 4).
- Produces: `computeBestLine()`, `stopBestLine()`, `openReview()`, `reviewGo(k)`, `scanMistakes()`, `copyHand()`, `closeReview()`, `chip(c, extra)` in `web/tarneeb.html`.

- [ ] **Step 1: Worker list widths**

In `web/tarneeb-worker.js`, replace the `WIDTH` line with:

```js
const WIDTH = { hand_list: 1, legal_list: 1, legal_bids: 1, contract_info: 1, hand_result: 1, dealt_list: 1, bid_log: 3, bid_suits: 1, dd_analyze: 3 };
// Exports that write a fixed number of ints to OUT whatever they return.
const FIXED = { dd_line_step: 3 };
```

and the `list` line in `onmessage` with:

```js
    const list = WIDTH[fn] ? out(r * WIDTH[fn]) : FIXED[fn] ? out(FIXED[fn]) : null;
```

- [ ] **Step 2: Markup and styles**

In `web/tarneeb.html`, load the text helper before the page script: add `<script src="tarneeb-handtext.js"></script>` immediately before the `<script>` tag that starts the page code.

In `<dialog id="dlgHand">`, add after the table: `<p class="hand-note" id="handNote"></p>`, and add `<button class="btn" id="btnReview">Review hand</button>` before the Next hand button.

After `</dialog>` of `dlgHand`, add the review dialog (the `rv-*` styles already exist in the page):

```html
<dialog id="dlgReview">
  <div class="rv-top">
    <h3>Hand review</h3>
    <button class="btn" id="rvFirst" aria-label="Start of hand">⏮</button>
    <button class="btn" id="rvPrev" aria-label="Previous card">◀</button>
    <span class="rv-step" id="rvStep"></span>
    <button class="btn" id="rvNext" aria-label="Next card">▶</button>
    <button class="btn" id="rvLast" aria-label="End of hand">⏭</button>
  </div>
  <div class="rv-board">
    <div class="rv-seat" id="rvSeat2" style="grid-area: top"></div>
    <div class="rv-seat" id="rvSeat3" style="grid-area: left"></div>
    <div class="rv-mid" id="rvMid"></div>
    <div class="rv-seat" id="rvSeat1" style="grid-area: right"></div>
    <div class="rv-seat" id="rvSeat0" style="grid-area: bottom"></div>
  </div>
  <div class="rv-info" id="rvInfo"></div>
  <ul class="rv-alts" id="rvAlts"></ul>
  <div class="rv-mistakes" id="rvMistakes"></div>
  <div class="dlg-actions wrap">
    <button class="btn" id="rvScan">Find my costly plays</button>
    <button class="btn" id="rvCopy">Copy hand</button>
    <button class="btn primary" id="rvClose">Back to scores</button>
  </div>
</dialog>
```

Add to the second `<style>` block:

```css
.hand-note { font-size: 12.5px; color: var(--muted); margin: 6px 0 0; }
.rv-bids { margin-top: 6px; font-size: 13.5px; }
```

- [ ] **Step 3: Page code**

Add near the other small helpers (after `dot`):

```js
const chip = (c, extra = '') => `<span class="cc s${suitOf(c)}${extra}">${RANKS[rankOf(c)]}</span>`;
```

Replace the `$('handTable').innerHTML = ...` statement in `endHand` with a call to `renderHandTable()`, and after `$('dlgHand').showModal();` in `endHand` add `computeBestLine();`. Set `S.bestLine = null;` just before `renderHandTable()` there. Then add:

```js
// ---------- Best play column ----------
// Tricks each team takes if all four play perfectly with every card visible, from the deal.
// Computed one card at a time, so a new hand, undo or replay can stop it.
let lineToken = 0;
function renderHandTable() {
  const b = S.bestLine;
  $('handTable').innerHTML = `<tr><td></td><td>Tricks</td><td title="Tricks with perfect play by all four, all cards visible">Best play</td><td>Hand</td><td>Total</td></tr>` +
    [0, 1].map(t => `<tr><td>${t === 0 ? 'Us (You, Nada)' : 'Them (Rami, Ziad)'}</td><td>${V.teamTricks[t]}</td>` +
      `<td class="best">${b ? (b.approx ? '≈' : '') + b.tricks[t] : '…'}</td>` +
      `<td>${S.lastDelta[t] > 0 ? '+' : ''}${S.lastDelta[t]}</td><td>${S.totals[t]}</td></tr>`).join('');
  $('handNote').textContent = (b ? '' : 'Working out best play… ') +
    'Best play: tricks each team takes if all four play perfectly with every card visible, from the deal.' +
    (b && b.approx ? ' ≈ marks an estimate: the opening tricks are too long to solve exactly.' : '');
}
async function computeBestLine() {
  const token = ++lineToken;
  await call('dd_line_start', 0);
  let step;
  do {
    step = await eng('dd_line_step', 1500, 1); // r: cards left; list: each team's tricks and an estimate flag
    if (token !== lineToken) return;
  } while (step.r > 0);
  S.bestLine = { tricks: step.list.slice(0, 2), approx: step.list[2] === 1 };
  if ($('dlgHand').open) renderHandTable();
}
async function stopBestLine() {
  lineToken++;
  await call('dd_done');
}
```

Call `await stopBestLine();` at the start of `startHand` (before `start_hand`), in `undo` (after `$('dlgHand').close();`) and in `replayHand` (after `$('dlgHand').close();`).

Add the review:

```js
// ---------- Hand review (perfect play) ----------
const R = { k: 0, hist: [], dealt: [], bids: [], suits: [], leader: 0, trump: 0, bid: 0, bidder: 0, cache: new Map(), scanning: false, token: 0 };

async function openReview() {
  $('dlgHand').close();
  R.dealt = [];
  for (let s = 0; s < 4; s++) R.dealt.push(await list('dealt_list', s));
  R.hist = [];
  for (let i = 0, n = await call('history_len'); i < n; i++) R.hist.push(await call('history_card', i));
  const log = await list('bid_log');
  R.bids = [];
  for (let i = 0; i < log.length; i += 3) R.bids.push([log[i], log[i + 1]]);
  R.suits = await list('bid_suits');
  R.bidder = V.contract.bidder; R.bid = V.contract.bid; R.trump = V.contract.trump; R.leader = R.bidder;
  R.cache = new Map();
  R.scanning = false;
  $('rvMistakes').innerHTML = '';
  $('rvScan').disabled = false;
  $('dlgReview').showModal();
  reviewGo(0);
}

function trickWinner(trick, leader, trump) {
  let w = 0;
  for (let i = 1; i < trick.length; i++) {
    const c = trick[i], b = trick[w];
    if ((suitOf(c) === trump && suitOf(b) !== trump) || (suitOf(c) === suitOf(b) && rankOf(c) > rankOf(b))) w = i;
  }
  return (leader + w) % 4;
}

function replay(k) {
  const hands = R.dealt.map(h => new Set(h));
  let trick = [], leader = R.leader, turn = leader;
  const tricks = [0, 0];
  for (let i = 0; i < k; i++) {
    const c = R.hist[i];
    hands[turn].delete(c);
    trick.push(c);
    if (trick.length === 4) {
      const w = trickWinner(trick, leader, R.trump);
      tricks[w % 2]++;
      trick = []; leader = w; turn = w;
    } else turn = (turn + 1) % 4;
  }
  return { hands, trick, leader, turn, tricks };
}

async function ddAt(k) {
  if (R.cache.has(k)) return R.cache.get(k);
  const o = await list('dd_analyze', k, 1500, 1);
  const a = [];
  for (let i = 0; i < o.length; i += 3) a.push({ c: o[i], v: o[i + 1] / 10, st: o[i + 2] });
  R.cache.set(k, a);
  return a;
}

// Values are the mover's team's tricks for the whole hand, so the mover always wants the highest.
function lossOf(alts, card) {
  const known = alts.filter(a => a.st !== 2), mine = alts.find(a => a.c === card);
  if (!known.length || !mine || mine.st === 2) return null;
  const best = Math.max(...known.map(a => a.v));
  return { best, loss: best - mine.v, approx: known.some(a => a.st === 1) };
}
const fmtV = a => (a.st === 2 ? '?' : (a.st === 1 ? '≈' : '') + a.v);
// Whether the contract is made when the mover's team ends with v tricks.
const contractNote = (turn, v) => {
  const bidderTricks = turn % 2 === R.bidder % 2 ? v : 13 - v;
  return bidderTricks >= R.bid ? 'made' : 'down';
};

function reviewGo(k) {
  k = Math.max(0, Math.min(R.hist.length, k));
  R.k = k;
  const token = ++R.token;
  const pos = replay(k);
  const next = k < R.hist.length ? R.hist[k] : -1;
  for (let s = 0; s < 4; s++) {
    let rows = '';
    for (const su of DISPLAY_SUIT_ORDER) {
      const cs = [...pos.hands[s]].filter(c => suitOf(c) === su).sort((a, b) => rankOf(b) - rankOf(a));
      rows += `<div>${dot(su)}${su === R.trump ? ' trumps' : ''} ${cs.length ? cs.map(c => chip(c, c === next ? ' next' : '')).join('') : 'none'}</div>`;
    }
    const el = $('rvSeat' + s);
    el.className = 'rv-seat' + (next >= 0 && pos.turn === s ? ' mover' : '');
    el.innerHTML = `<b>${NAMES[s]}${s === 2 ? ' (partner)' : ''}</b>${rows}`;
  }
  const areas = ['b', 'r', 't', 'l'];
  $('rvMid').innerHTML = pos.trick.map((c, i) => `<span style="grid-area:${areas[(pos.leader + i) % 4]}">${chip(c)}</span>`).join('');
  const done = k >= R.hist.length;
  $('rvStep').textContent = done ? 'End of hand' : `Trick ${Math.floor(k / 4) + 1}, card ${(k % 4) + 1}`;
  $('rvFirst').disabled = $('rvPrev').disabled = k === 0;
  $('rvNext').disabled = $('rvLast').disabled = done;
  $('rvAlts').innerHTML = '';
  const bidsLine = k === 0
    ? `<div class="rv-bids">Bidding: ${R.bids.map(([s, b], i) => `${NAMES[s]} ${b ? b + (R.suits[i] >= 0 ? ' ' + dot(R.suits[i]) : '') : 'pass'}`).join(', ')}. ` +
      `${NAMES[R.bidder]} won with ${R.bid}, trumps ${dot(R.trump)} ${COLORS[R.trump]}.</div>`
    : '';
  if (done) {
    $('rvInfo').innerHTML = `Your team took ${pos.tricks[0]} tricks, they took ${pos.tricks[1]}. ${NAMES[R.bidder]} bid ${R.bid}: ` +
      `${(R.bidder % 2 === 0 ? pos.tricks[0] : pos.tricks[1]) >= R.bid ? 'made' : 'went down'}.`;
    return;
  }
  if (!R.cache.has(k)) $('rvInfo').innerHTML = `${NAMES[pos.turn]} to play. Solving with all hands visible…` + bidsLine;
  setTimeout(async () => {
    if (token !== R.token) return;
    const alts = await ddAt(k);
    if (token !== R.token) return;
    const res = lossOf(alts, next);
    const side = pos.turn % 2 === 0 ? 'your team' : 'their team';
    let info = `${NAMES[pos.turn]} to play.`;
    if (res) info += ` With perfect play from here, ${side} ends with ${res.approx ? 'about ' : ''}${res.best} tricks (contract ${contractNote(pos.turn, res.best)}).`;
    if (res && res.loss >= (res.approx ? 2 : 1))
      info += ` <span class="cost">${NAMES[pos.turn]} played ${label(next)}, which costs ${side} ${res.approx ? 'about ' : ''}${res.loss} trick${res.loss === 1 ? '' : 's'}.</span>`;
    if (alts.some(a => a.st === 1)) info += '<div class="note">≈ marks estimates: this early in the hand an exact solve takes too long, so the engine looks a trick ahead, plays on with the bots\' habits and solves the last tricks exactly.</div>';
    if (alts.some(a => a.st === 2)) info += '<div class="note">? marks cards the engine ran out of time on.</div>';
    $('rvInfo').innerHTML = info + bidsLine;
    const sorted = alts.slice().sort((a, b) => (a.st === 2) - (b.st === 2) || b.v - a.v);
    $('rvAlts').innerHTML = sorted.map(a => {
      const tags = [];
      if (a.c === next) tags.push('played');
      if (res && a.st !== 2 && a.v === res.best) tags.push('best');
      return `<li class="${a.c === next ? 'played' : ''}">${chip(a.c)}<span>${side}: ${fmtV(a)} tricks, ${a.st === 2 ? '' : contractNote(pos.turn, a.v)}</span><span class="tag">${tags.join(', ')}</span></li>`;
    }).join('');
  }, 30);
}

async function scanMistakes() {
  if (R.scanning) return;
  R.scanning = true;
  $('rvScan').disabled = true;
  const ks = [];
  for (let k = 0; k < R.hist.length; k++) if (replay(k).turn === 0) ks.push(k);
  ks.reverse(); // late positions solve fastest
  const found = [], box = $('rvMistakes');
  for (let i = 0; i < ks.length; i++) {
    if (!R.scanning) return;
    box.innerHTML = `<div class="msg">Checking your plays: ${i + 1} of ${ks.length}…</div>`;
    await sleep(20);
    if (!R.scanning) return;
    const k = ks[i], res = lossOf(await ddAt(k), R.hist[k]);
    if (res && res.loss >= (res.approx ? 2 : 1)) found.push({ k, loss: res.loss, approx: res.approx });
  }
  R.scanning = false;
  found.sort((a, b) => a.k - b.k);
  box.innerHTML = found.length
    ? `<div>${found.length} of your plays cost tricks with perfect play:</div>` + found.map(f =>
        `<button type="button" data-k="${f.k}">Trick ${Math.floor(f.k / 4) + 1}: you played ${label(R.hist[f.k])}, costing ${f.approx ? 'about ' : ''}${f.loss} trick${f.loss === 1 ? '' : 's'}</button>`).join('')
    : '<div>None of your plays lost a trick against perfect play.</div>';
  box.querySelectorAll('button').forEach(b => { b.onclick = () => reviewGo(+b.dataset.k); });
}

function handTextNow() {
  const start = S.undo[0];
  return TarneebText.handText({
    rules: { scoring: S.rules.scoring, kaboot: !!S.rules.kaboot, suitLimit: !!S.rules.suitLimit, target: S.rules.target, shuffle: S.rules.shuffle || 0 },
    level: S.rules.difficulty, scores: start ? start.totals : S.totals, dealer: (S.dealer + 3) % 4, // S.dealer already names the next dealer
    bids: R.bids.map(([s, b], i) => [s, b, R.suits[i]]), trump: R.trump, dealt: R.dealt, hist: R.hist,
  });
}
async function copyHand() {
  const text = handTextNow(), b = $('rvCopy');
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
    const t = document.createElement('textarea');
    t.value = text;
    $('dlgReview').appendChild(t);
    t.select();
    try { ok = document.execCommand('copy'); } catch (e2) {}
    t.remove();
  }
  b.textContent = ok ? 'Copied' : 'Copy failed';
  setTimeout(() => { b.textContent = 'Copy hand'; }, 2000);
}

function closeReview() {
  R.scanning = false;
  R.token++;
  $('dlgReview').close();
  call('dd_done');
  renderHandTable();
  $('dlgHand').showModal();
}
```

Wire the buttons where the other `onclick` handlers are set:

```js
  $('btnReview').onclick = openReview;
  $('rvFirst').onclick = () => reviewGo(0);
  $('rvPrev').onclick = () => reviewGo(R.k - 1);
  $('rvNext').onclick = () => reviewGo(R.k + 1);
  $('rvLast').onclick = () => reviewGo(R.hist.length);
  $('rvScan').onclick = scanMistakes;
  $('rvCopy').onclick = copyHand;
  $('rvClose').onclick = closeReview;
  $('dlgReview').addEventListener('cancel', e => { e.preventDefault(); closeReview(); });
```

If the page's existing `.cc` chip style lacks `.cc.next`, add `.cc.next { box-shadow: 0 0 0 2px var(--glow); }` (it exists in the copied styles; check with grep first).

- [ ] **Step 4: Check in the browser**

Clear service workers and caches in the preview, open `tarneeb.html`, set speed to Off, play a hand to the end (bots plus your plays), and check:
- the end-of-hand table shows "…" then Best play numbers, with ≈ when estimated;
- Review hand opens at step 0 with the bidding line; stepping forward shows values, "made" or "down", the played and best tags; the board stacks at phone width (375 px);
- Find my costly plays finishes and its links jump to steps;
- Copy hand puts four lines on the clipboard (read with `navigator.clipboard.readText()` in the preview, or check the button says Copied), and the text parses with `TarneebText.parseHandText`;
- Back to scores returns to the end-of-hand dialog; Undo last card and Replay hand still work after reviewing, and the next hand starts normally;
- at least one hand where the contract went down.
No errors in the console.

- [ ] **Step 5: Document and commit**

In `CLAUDE.md`, Tarneeb section: replace "Not yet: coach, hand review, personalities, Copy hand." with a sentence on the review (solver `ddSearch` with `ddReduce`, table and estimates, exports `dd_analyze`, `dd_line_start`, `dd_line_step`, `dd_done`, `dealt_list`, `history_len`, `history_card`, `bid_suits`, test helper `dd_solve_current`; the review dialog, costly plays, Best play column, Copy hand in `web/tarneeb-handtext.js` with its line format) and the measured speed from Task 3, then "Not yet: coach, personalities." Add `node tests/tarneeb_review.js` to the Tests line.

```bash
git add web/tarneeb.html web/tarneeb-worker.js CLAUDE.md
git commit -m "Add the Tarneeb hand review, Best play column and Copy hand"
```
