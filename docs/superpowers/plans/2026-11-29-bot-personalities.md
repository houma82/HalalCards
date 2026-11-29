# Bot Personalities Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give each bot style visible habits and score-driven moods, add the Avenger style, and measure each style's visibility and cost.

**Architecture:** A habit layer in the engine runs after the search has scored the legal cards (or the pass candidates): the style's first applicable habit proposes a card, which is played when it is within the style's tolerance of the best score and a random roll is below its rate. Moods scale tolerance and rate from the running totals and a per-hand memory (grudge, tilt) that the page and the harness send before each hand. All styles use Steady's objective weights.

**Tech Stack:** Freestanding C++ compiled to wasm32 (`sh scripts/build.sh`), Node tests, single-file page `web/index.html` with `web/engine-worker.js`, harness `scripts/tournament*.js`.

**Spec:** `docs/superpowers/specs/2026-11-29-bot-personalities-design.md`

## Global Constraints

- Engine stays freestanding: no libc, no allocation.
- Style ids: 0 Steady, 1 Careful, 2 Gambler, 3 Team player, 4 Lone wolf, 5 Avenger.
- Starting dials (tolerance points, rate): Gambler 3.0/0.8, Careful 1.5/0.9, Team player 2.0/0.9, Lone wolf 2.0/0.8, Avenger 3.0/0.9.
- Moods (all styles but Steady): Nervous at own total >= 80 halves tolerance and rate; Reckless at own total >= 25 above the lowest and < 80: tolerance x1.5, rate +0.1 capped at 1; Tilted (Gambler, Avenger, took the queen last hand): tolerance x1.5. Nervous wins over Reckless; Tilted stacks.
- Grudge lasts 3 hands; a newer grudge replaces an older one; never against the partner.
- Steady must draw exactly the same random numbers as today: the habit layer draws nothing for style 0, and draws only when a habit applies and the rate is above 0 (so rate 0 reproduces Steady card for card).
- Danger cards: QS, KS, AS, and TD through AD.
- Writing style: plain English, no em or en dashes, comments only for non-obvious why.

## Review Focus

- Undo or Replay with a grudge active: the next hand must use the memory from before the undone hand, not a doubled grudge countdown.
- A hand ended early by "stop at points": `queen_giver()` must still be right (the queen was taken).
- Easy bots (heuristic passing path, noise moves): habits must not crash or pick an invalid pass; random moves still come first.
- Individual mode: "partner" habits and the grudge's partner exclusion must not misfire (Team player and Lone wolf partner habits apply only in partnership mode).
- The harness baseline engine (older commit) lacks the new exports: calls must be skipped when the export is missing, and both engines must stay in sync.

---

### Task 1: Style storage and play habits in the engine

**Files:**
- Modify: `src/leekha.cpp` (persona area near line 45, `ai_move` near line 887, `Snapshot` near line 1043, `init`)
- Create: `tests/personalities.js`
- Modify: `.github/workflows/deploy.yml` (add the new test)

**Interfaces:**
- Produces exports: `set_style(seat, style)`, `set_style_dials(style, tolMilli, rateMilli)`, `habit_card(seat)` (proposed card or -1, sets `last_habit()`), `last_habit()` (habit id, see table), `habit_count(seat)`.
- Habit ids: 1 queen hunt, 2 high on clean trick, 3 duck, 4 shed high, 5 never overtake, 6 lead to partner's void, 7 dump on partner, 8 take over, 9 target the giver. Pass habits (Task 2): 21 keep queen, 22 pass danger, 23 pass to giver.

- [ ] **Step 1: Write the failing test** `tests/personalities.js`

```js
// Personality habits: wiring, properties of each habit's proposal, and Steady being unchanged.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'leekha.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 64).slice(0, n));
const suit = c => Math.floor(c / 13), rank = c => c % 13, QS = 36, TD = 21;
const pts = c => (c === QS ? 13 : c === TD ? 10 : suit(c) === 3 ? 1 : 0);
const DANGER = new Set([QS, 37, 38, 21, 22, 23, 24, 25]);

function setup(seed, style, dials) {
  W.init(seed); W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 60, 0, 1, 1, 0.5, 0); W.set_style(s, style); }
  if (dials) W.set_style_dials(style, dials[0], dials[1]);
  W.start_hand(seed % 4);
  const packs = [0, 1, 2, 3].map(s => W.ai_pass(s));
  W.apply_passes(...packs);
}
const hand = s => new Set(out(W.hand_list(s)));
const trick = () => Array.from({ length: W.get_trick_len() }, (_, i) => W.get_trick_card(i));
function winnerIdx(t) { let w = 0; t.forEach((c, i) => { if (suit(c) === suit(t[0]) && rank(c) > rank(t[w])) w = i; }); return w; }

// Walks every decision of a few hands; calls check(seat, card, habit, t, h) whenever a habit proposes.
function walk(style, check, hands = 40) {
  let seen = 0;
  for (let k = 0; k < hands; k++) {
    setup(500 + k, style);
    while (W.get_tricks_done() < 13) {
      const seat = W.get_turn(), n = W.legal_list(seat), legal = out(n);
      const c = W.habit_card(seat), id = W.last_habit();
      if (c >= 0) {
        assert.ok(legal.includes(c), `habit ${id} proposed an illegal card`);
        check(seat, c, id, trick(), hand(seat));
        seen++;
      }
      W.play(W.ai_move(seat));
    }
  }
  return seen;
}

// Steady proposes nothing and plays exactly as before: same cards with style 0 set explicitly or not.
assert.strictEqual(walk(0, () => assert.fail('Steady has no habits')), 0);

// Each style's proposals satisfy their habit's definition.
const ledSuitCards = (t, h) => [...h].filter(c => suit(c) === suit(t[0]));
assert.ok(walk(2, (seat, c, id, t, h) => {
  if (id === 1) { assert.strictEqual(t.length, 0); assert.strictEqual(suit(c), 2); assert.ok(rank(c) < rank(QS)); assert.ok(!h.has(QS)); assert.strictEqual(c, Math.min(...[...h].filter(x => suit(x) === 2))); }
  else if (id === 2) { assert.ok(t.length > 0 && t.length < 3); assert.ok(t.every(x => pts(x) === 0)); assert.strictEqual(c, Math.max(...ledSuitCards(t, h))); }
  else assert.fail(`Gambler proposed habit ${id}`);
}) > 0, 'Gambler habits never applied');
assert.ok(walk(1, (seat, c, id, t, h) => {
  if (id === 3) { const w = t[winnerIdx(t)]; const under = ledSuitCards(t, h).filter(x => rank(x) < rank(w)); assert.strictEqual(c, Math.max(...under)); }
  else if (id === 4) { assert.ok(ledSuitCards(t, h).length === 0); const d = [...h].filter(x => DANGER.has(x)); assert.strictEqual(c, d.length ? Math.max(...d) : [...h].sort((a, b) => rank(b) - rank(a))[0]); }
  else assert.fail(`Careful proposed habit ${id}`);
}) > 0, 'Careful habits never applied');
assert.ok(walk(3, (seat, c, id, t, h) => {
  if (id === 5) { const w = winnerIdx(t); assert.strictEqual((W.get_leader() + w) % 4, seat ^ 2); assert.ok(rank(c) < rank(t[w]) && suit(c) === suit(t[0])); }
  else if (id === 6) { assert.strictEqual(t.length, 0); }
  else assert.fail(`Team player proposed habit ${id}`);
}) > 0, 'Team player habits never applied');
assert.ok(walk(4, (seat, c, id, t, h) => {
  const w = winnerIdx(t);
  assert.strictEqual((W.get_leader() + w) % 4, seat ^ 2, 'Lone wolf habits need the partner winning');
  if (id === 7) assert.ok(ledSuitCards(t, h).length === 0);
  else if (id === 8) { assert.ok(t.every(x => pts(x) === 0)); assert.ok(suit(c) === suit(t[0]) && rank(c) > rank(t[w])); }
  else assert.fail(`Lone wolf proposed habit ${id}`);
}) > 0, 'Lone wolf habits never applied');

// With rate 0 a style plays exactly like Steady, card for card, with the same random state.
function cards(style, dials) {
  const seq = [];
  for (let k = 0; k < 10; k++) { setup(900 + k, style, dials); while (W.get_tricks_done() < 13) { const c = W.ai_move(W.get_turn()); seq.push(c); W.play(c); } }
  return seq;
}
const steady = cards(0);
for (const style of [1, 2, 3, 4, 5]) assert.deepStrictEqual(cards(style, [3000, 0]), steady, `style ${style} at rate 0 differs from Steady`);
// With a huge tolerance and rate 1 the habits change play and are counted.
cards(2, [100000, 1000]);
assert.ok([0, 1, 2, 3].some(s => W.habit_count(s) > 0), 'no habit plays counted');

console.log('personalities: all checks passed');
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `sh scripts/build.sh && node tests/personalities.js`
Expected: FAIL with `TypeError: W.set_style is not a function`

- [ ] **Step 3: Implement** in `src/leekha.cpp`

After `static Persona personas[4];` add:

```cpp
// Personality: habits chosen after the search, with moods from the score and a per-hand memory.
static int styleOf[4];
static float styleTol[6] = {0.f, 1.5f, 3.0f, 2.0f, 2.0f, 3.0f};
static float styleRate[6] = {0.f, 0.9f, 0.8f, 0.9f, 0.8f, 0.9f};
static int grudgeOf[4] = {-1, -1, -1, -1};
static int tiltedOf[4];
static int habitCount[4];
static int lastHabit;
static bool partnershipMode = true;
```

`partnershipMode` must be set wherever `set_options` stores the partnership flag (read `set_options` and assign it there). In `init`, reset `styleOf[s] = 0; grudgeOf[s] = -1; tiltedOf[s] = 0; habitCount[s] = 0;` for every seat.

Helpers and proposal (place after `evaluate`):

```cpp
static bool isDanger(int c) { return c == QS || c == QS + 1 || c == QS + 2 || (suitOf(c) == 1 && rankOf(c) >= rankOf(TD)); }
static int cardPoints(int c) { return c == QS ? 13 : c == TD ? 10 : suitOf(c) == 3 ? 1 : 0; }
static int highestIn(u64 m) { int b = -1; for (; m; m &= m - 1) { int c = lowestBit(m); if (b < 0 || rankOf(c) > rankOf(b)) b = c; } return b; }
static int lowestIn(u64 m) { int b = -1; for (; m; m &= m - 1) { int c = lowestBit(m); if (b < 0 || rankOf(c) < rankOf(b)) b = c; } return b; }
static bool knownVoid(const State& st, int p, int s) { return (st.excl[p] & suitMask(s)) == suitMask(s); }

// The style's first applicable habit, as a legal card, or -1. Sets lastHabit.
static int habitCard(const State& st, int me) {
  lastHabit = 0;
  int style = styleOf[me];
  if (style == 0) return -1;
  u64 L = legalMask(st, me), h = st.hand[me];
  int partner = me ^ 2;
  if (st.trickLen == 0) {
    if (style == 2 && !(st.played & bit(QS)) && !(h & bit(QS))) {
      u64 low = L & suitMask(2) & (bit(QS) - 1);
      if (low) { lastHabit = 1; return lowestIn(low); }
    }
    if (style == 3 && partnershipMode)
      for (int s = 0; s < 4; s++)
        if ((L & suitMask(s)) && knownVoid(st, partner, s)) { lastHabit = 6; return lowestIn(L & suitMask(s)); }
    return -1;
  }
  int led = suitOf(st.trick[0]), wi = 0, trickPts = 0;
  for (int i = 0; i < st.trickLen; i++) {
    if (suitOf(st.trick[i]) == led && rankOf(st.trick[i]) > rankOf(st.trick[wi])) wi = i;
    trickPts += cardPoints(st.trick[i]);
  }
  int winCard = st.trick[wi], winSeat = (st.leader + wi) & 3;
  u64 follow = L & suitMask(led);
  u64 under = 0, over = 0;
  for (u64 m = follow; m; m &= m - 1) { int c = lowestBit(m); if (rankOf(c) < rankOf(winCard)) under |= bit(c); else over |= bit(c); }
  bool partnerWins = partnershipMode && winSeat == partner;
  switch (style) {
    case 2:
      if (follow && st.trickLen < 3 && trickPts == 0) { lastHabit = 2; return highestIn(follow); }
      break;
    case 1:
      if (follow && under) { lastHabit = 3; return highestIn(under); }
      if (!follow) { u64 d = 0; for (u64 m = L; m; m &= m - 1) if (isDanger(lowestBit(m))) d |= bit(lowestBit(m)); lastHabit = 4; return highestIn(d ? d : L); }
      break;
    case 3:
      if (partnerWins && under) { lastHabit = 5; return highestIn(under); }
      break;
    case 4:
      if (partnerWins && !follow) {
        int best = -1; for (u64 m = L; m; m &= m - 1) { int c = lowestBit(m); if (cardPoints(c) > 0 && (best < 0 || cardPoints(c) > cardPoints(best))) best = c; }
        lastHabit = 7; return best >= 0 ? best : highestIn(L);
      }
      if (partnerWins && trickPts == 0 && over) { lastHabit = 8; return lowestIn(over); }
      break;
    case 5:
      if (!follow && grudgeOf[me] >= 0 && winSeat == grudgeOf[me]) {
        int best = -1; for (u64 m = L; m; m &= m - 1) { int c = lowestBit(m); if (cardPoints(c) > 0 && (best < 0 || cardPoints(c) > cardPoints(best))) best = c; }
        if (best >= 0) { lastHabit = 9; return best; }
      }
      break;
  }
  return -1;
}

// Tolerance and rate after moods (Task 3 fills in the moods; here they are the style's dials).
static void styleDials(int me, float& tol, float& rate) { tol = styleTol[styleOf[me]]; rate = styleRate[styleOf[me]]; }
```

Note for the Careful "shed high" habit: when void and a leekha is forced, `legalMask` already holds only the leekha, so `ai_move` returns before the habit layer; no special case is needed.

In `ai_move`, replace the final `return moveList[best];` with:

```cpp
  int hc = habitCard(G, seat);
  if (hc >= 0 && hc != moveList[best]) {
    int hi = 0;
    while (moveList[hi] != hc) hi++;
    float tol, rate;
    styleDials(seat, tol, rate);
    if (moveScore[best] - moveScore[hi] <= tol && rate > 0 && rndF() < rate) { habitCount[seat]++; return hc; }
  }
  return moveList[best];
```

Exports (next to `set_persona`):

```cpp
EXPORT(set_style) void set_style(int seat, int style) { styleOf[seat & 3] = (style >= 0 && style <= 5) ? style : 0; }
EXPORT(set_style_dials) void set_style_dials(int style, int tolMilli, int rateMilli) {
  if (style < 1 || style > 5) return;
  styleTol[style] = tolMilli / 1000.f; styleRate[style] = rateMilli / 1000.f;
}
EXPORT(habit_card) int habit_card(int seat) { return habitCard(G, seat & 3); }
EXPORT(last_habit) int last_habit() { return lastHabit; }
EXPORT(habit_count) int habit_count(int seat) { return habitCount[seat & 3]; }
```

Add `int styleOf[4], grudgeOf[4], tiltedOf[4];` to `Snapshot` and copy them in `save_state` / `load_state` alongside `totals`.

Add `node tests/personalities.js` after `node tests/policy_train.js` in `.github/workflows/deploy.yml`.

- [ ] **Step 4: Run tests and make sure they pass**

Run: `sh scripts/build.sh && node tests/personalities.js && node tests/save_restore.js && node tests/tournament_runs.js`
Expected: `personalities: all checks passed`, and the existing tests pass (the self-play sync check proves Steady is unchanged).

- [ ] **Step 5: Commit**

```bash
git add src/leekha.cpp tests/personalities.js .github/workflows/deploy.yml
git commit -m "Add play habits for the bot styles"
```

### Task 2: Pass habits

**Files:**
- Modify: `src/leekha.cpp` (`simulatePasses`, `ai_pass`)
- Modify: `tests/personalities.js`

**Interfaces:**
- Consumes: `styleOf`, `styleDials`, `habitCount`, `lastHabit`, `grudgeOf`, `isDanger` from Task 1.
- Produces: export `pass_habit(seat)` (packed pass or -1, sets `last_habit()` to 21, 22 or 23).

- [ ] **Step 1: Add the failing test** (append before the final `console.log`)

```js
// Pass habits: the proposal is a valid pass with the habit's property.
const unpack = p => [p & 63, (p >> 8) & 63, (p >> 16) & 63];
let passHabits = 0;
for (let k = 0; k < 60; k++) for (const style of [1, 2]) {
  W.init(700 + k); W.set_options(1, 1, 1, 1); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 60, 0, 1, 1, 0.5, 0); W.set_style(s, style); }
  W.start_hand(k % 4);
  for (let s = 0; s < 4; s++) {
    const h = new Set(out(W.hand_list(s)));
    const p = W.pass_habit(s), id = W.last_habit();
    if (p < 0) continue;
    const cs = unpack(p);
    assert.ok(W.valid_pass(s, ...cs), 'pass habit proposed an invalid pass');
    if (id === 21) { assert.ok(h.has(QS) && !cs.includes(QS)); }
    else if (id === 22) { const n = cs.filter(c => DANGER.has(c)).length; assert.ok(n === Math.min(3, [...h].filter(c => DANGER.has(c)).length) || n >= 1); }
    else assert.fail(`unexpected pass habit ${id}`);
    passHabits++;
  }
}
assert.ok(passHabits > 0, 'no pass habits applied');
// Avenger passes a leekha to its grudge target when it passes to that seat.
let aven = 0;
for (let k = 0; k < 80 && !aven; k++) {
  W.init(800 + k); W.set_options(1, 1, 1, 1); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 60, 0, 1, 1, 0.5, 0); W.set_style(s, 5); W.set_memory(s, (s + 1) % 4, 0); }
  W.start_hand(k % 4);
  for (let s = 0; s < 4; s++) {
    const h = new Set(out(W.hand_list(s)));
    if (!h.has(QS) && !h.has(TD)) continue;
    const p = W.pass_habit(s);
    if (p >= 0) { assert.strictEqual(W.last_habit(), 23); assert.ok(unpack(p).some(c => c === QS || c === TD)); aven++; }
  }
}
assert.ok(aven > 0, 'Avenger never passed a leekha to its target');
```

`set_memory` is added in Task 3; for this task add it as a minimal export now (`grudgeOf[seat & 3] = target; tiltedOf[seat & 3] = tilted;`) so the test can run. Task 3 adds its tests.

- [ ] **Step 2: Run it to make sure it fails**

Run: `sh scripts/build.sh && node tests/personalities.js`
Expected: FAIL with `TypeError: W.pass_habit is not a function`

- [ ] **Step 3: Implement**

```cpp
// The style's pass habit as a pass mask, or 0. Searches the 64 best heuristic passes. Sets lastHabit.
static u64 passHabit(int seat) {
  lastHabit = 0;
  int style = styleOf[seat];
  u64 h = G.hand[seat];
  if (style != 1 && style != 2 && style != 5) return 0;
  if (style == 2 && !(h & bit(QS))) return 0;
  if (style == 5 && (grudgeOf[seat] != ((seat + 1) & 3) || !(h & (bit(QS) | bit(TD))))) return 0;
  static u64 P[64]; static float Sc[64];
  int k = topPasses(h, P, Sc, 64, false), best = -1, bestN = -1;
  for (int i = 0; i < k; i++) {
    if (style == 2 && !(P[i] & bit(QS))) { lastHabit = 21; return P[i]; }
    if (style == 5 && (P[i] & (bit(QS) | bit(TD)))) { lastHabit = 23; return P[i]; }
    if (style == 1) { int n = 0; for (u64 m = P[i]; m; m &= m - 1) n += isDanger(lowestBit(m)); if (n > bestN) { bestN = n; best = i; } }
  }
  if (style == 1 && bestN > 0) { lastHabit = 22; return P[best]; }
  return 0;
}
```

`simulatePasses` gains a parameter `u64 extra`: after `topPasses`, if `extra` is nonzero and not among the candidates, put it in slot `k` when `k < PASS_K` (then `k++`), else in slot `PASS_K - 1`. Existing callers pass `0`, so their behavior is unchanged.

`ai_pass` becomes:

```cpp
EXPORT(ai_pass) int ai_pass(int seat) {
  seat &= 3;
  int sims = personas[seat].sims / 4;
  u64 hp = styleOf[seat] ? passHabit(seat) : 0;
  if (sims < 8 || (personas[seat].noise > 0 && rndF() < personas[seat].noise)) {
    float tol, rate;
    if (hp) { styleDials(seat, tol, rate); if (rate > 0 && rndF() < rate) { habitCount[seat]++; return packPass(hp); } }
    return packPass(heuristicPass(G.hand[seat], true));
  }
  int k = simulatePasses(seat, sims, hp);
  int best = 0, hi = -1;
  for (int i = 1; i < k; i++) if (passScore[i] > passScore[best]) best = i;
  for (int i = 0; i < k; i++) if (passCand[i] == hp) hi = i;
  if (hp && hi >= 0 && hi != best) {
    float tol, rate;
    styleDials(seat, tol, rate);
    if (passScore[best] - passScore[hi] <= tol && rate > 0 && rndF() < rate) { habitCount[seat]++; return packPass(hp); }
  }
  return packPass(passCand[best]);
}

EXPORT(pass_habit) int pass_habit(int seat) { u64 p = passHabit(seat & 3); return p ? packPass(p) : -1; }
```

Steady draws no extra random numbers: `passHabit` returns 0 without drawing, and the rolls only happen when `hp` is nonzero.

- [ ] **Step 4: Run tests**

Run: `sh scripts/build.sh && node tests/personalities.js && node tests/save_restore.js && node tests/tournament_runs.js`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/leekha.cpp tests/personalities.js
git commit -m "Add pass habits for the bot styles"
```

### Task 3: Moods, memory and the queen giver

**Files:**
- Modify: `src/leekha.cpp` (`styleDials`, `play`, `start_hand`, `Snapshot`, new exports)
- Modify: `tests/personalities.js`

**Interfaces:**
- Consumes: `totals[]` (set by `set_totals`), `grudgeOf`, `tiltedOf`, `styleOf`.
- Produces: exports `set_memory(seat, grudgeTarget, tilted)` (made complete here), `queen_giver()`.

- [ ] **Step 1: Add the failing tests**

```js
// Moods: at 85 points (Nervous) a style deviates less often than at 0, on the same positions.
function habitsAt(total) {
  let n = 0;
  for (let k = 0; k < 30; k++) {
    W.init(1200 + k); W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_totals(total, total, total, total);
    for (let s = 0; s < 4; s++) { W.set_persona(s, 60, 0, 1, 1, 0.5, 0); W.set_style(s, 2); }
    W.start_hand(k % 4);
    W.apply_passes(...[0, 1, 2, 3].map(s => W.ai_pass(s)));
    while (W.get_tricks_done() < 13) W.play(W.ai_move(W.get_turn()));
    n += [0, 1, 2, 3].reduce((t, s) => t + W.habit_count(s), 0);
  }
  return n;
}
const calm = habitsAt(0), nervous = habitsAt(85);
assert.ok(nervous < 0.75 * calm, `Nervous should deviate less: ${nervous} against ${calm}`);

// queen_giver: whoever played the queen onto the taker's trick, else whoever passed it to the taker, else -1.
const cases = new Set();
for (let k = 0; k < 200 && cases.size < 3; k++) {
  W.init(1500 + k); W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_totals(0, 0, 0, 0);
  for (let s = 0; s < 4; s++) W.set_persona(s, 30, 0, 1, 1, 0.5, 0);
  W.start_hand(k % 4);
  const packs = [0, 1, 2, 3].map(s => W.ai_pass(s));
  W.apply_passes(...packs);
  let player = -1;
  while (W.get_tricks_done() < 13) { const s = W.get_turn(), c = W.ai_move(s); if (c === QS) player = s; W.play(c); }
  const taker = W.get_qs_taker(), from = (taker + 3) % 4;
  const passedToTaker = unpack(packs[from]).includes(QS);
  const want = player !== taker ? player : passedToTaker ? from : -1;
  assert.strictEqual(W.queen_giver(), want, `deal ${1500 + k}`);
  cases.add(player !== taker ? 'played' : passedToTaker ? 'passed' : 'kept');
}
assert.strictEqual(cases.size, 3, `only saw ${[...cases]}`);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `sh scripts/build.sh && node tests/personalities.js`
Expected: FAIL on `Nervous should deviate less` (no moods yet) or on `W.queen_giver is not a function`.

- [ ] **Step 3: Implement**

```cpp
static int qsPlayer = -1; // seat that played the queen of spades this hand

static void styleDials(int me, float& tol, float& rate) {
  int st = styleOf[me];
  tol = styleTol[st]; rate = styleRate[st];
  if (st == 0) return;
  float lo = totals[0];
  for (int s = 1; s < 4; s++) if (totals[s] < lo) lo = totals[s];
  if (totals[me] >= 80.f) { tol *= 0.5f; rate *= 0.5f; }
  else if (totals[me] - lo >= 25.f) { tol *= 1.5f; rate += 0.1f; if (rate > 1.f) rate = 1.f; }
  if (tiltedOf[me] && (st == 2 || st == 5)) tol *= 1.5f;
}

EXPORT(set_memory) void set_memory(int seat, int grudgeTarget, int tilted) {
  seat &= 3;
  grudgeOf[seat] = (grudgeTarget >= 0 && grudgeTarget <= 3 && grudgeTarget != seat) ? grudgeTarget : -1;
  tiltedOf[seat] = tilted ? 1 : 0;
}

EXPORT(queen_giver) int queen_giver() {
  int t = G.qsTaker;
  if (t < 0) return -1;
  if (qsPlayer >= 0 && qsPlayer != t) return qsPlayer;
  int from = (t + 3) & 3;
  return (passedMask[from] & bit(QS)) ? from : -1;
}
```

In `play`, record the seat before applying: `int who = G.turn;` and after a legal play `if (card == QS) qsPlayer = who;`. In `start_hand` set `qsPlayer = -1;`. Add `qsPlayer` to `Snapshot`, `save_state` and `load_state`. Delete the minimal `set_memory` from Task 2.

- [ ] **Step 4: Run tests**

Run: `sh scripts/build.sh && node tests/personalities.js && node tests/save_restore.js && node tests/tournament_runs.js`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/leekha.cpp tests/personalities.js
git commit -m "Add moods, grudge memory and the queen giver"
```

### Task 4: Harness support

**Files:**
- Modify: `scripts/tournament.js` (`OPT_KEYS`, export checks, report lines)
- Modify: `scripts/tournament-worker.js` (`setPersonas`, game memory, habit counts)
- Modify: `tests/tournament_runs.js`

**Interfaces:**
- Consumes: `set_style`, `set_style_dials`, `set_memory`, `queen_giver`, `habit_count`.
- Produces: option keys `style`, `tol`, `rate`; result fields `habits` per deal or game pair; report line `candidate habit plays per hand per seat: X`.

- [ ] **Step 1: Add the failing test** to `tests/tournament_runs.js`, before "Option errors"

```js
  // Styles: the option reaches the engine and the habits are counted, in deals and in whole games.
  const js = path.join(tmp, 's.json'), jg = path.join(tmp, 'sg.json');
  let r = run('--base-wasm', WASM, '--cand-wasm', WASM, '--cand-opts', 'style=2', '--deals', '6', '--threads', '2', '--json', js);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /habit plays per hand/);
  const sj = JSON.parse(fs.readFileSync(js));
  assert.strictEqual(sj.cand.cfg.style, 2);
  assert.ok(sj.perDeal.some(d => d.habits > 0), 'Gambler made no habit plays');
  r = run('--base-wasm', WASM, '--cand-wasm', WASM, '--cand-opts', 'style=5', '--games', '2', '--threads', '2', '--json', jg);
  assert.strictEqual(r.status, 0, r.stderr);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node tests/tournament_runs.js`
Expected: FAIL with `bad option "style=2"`.

- [ ] **Step 3: Implement**

`scripts/tournament.js`:
- `OPT_KEYS` gains `'style', 'tol', 'rate'`.
- In `main`, beside the `set_policy` check: if `e.cfg.style !== undefined` and the engine lacks `set_style`, throw `UsageError(`style= needs an engine with set_style, which ${e.label} predates`)`.
- `report` and `reportGames`: when `cand.cfg.style` is set, add the line `  candidate habit plays per hand per seat: ${(totalHabits / hands / 2).toFixed(2)}`, where `totalHabits` sums `r.habits` and `hands` is the hands played per side (deals: `2 * perDeal.length`; games: half the summed `r.hands`, since both copies count).

`scripts/tournament-worker.js`:
- `setPersonas(side, sims)` also calls, when the side has a style, `W.set_style(s, c.style)` for every seat and, when `c.tol` or `c.rate` is set, `W.set_style_dials(c.style, Math.round((c.tol ?? -1) * 1000), Math.round((c.rate ?? -1) * 1000))`. Treat a missing dial as "keep the default": read the current default from a `DEFAULT_DIALS` table in the worker (`{1:[1.5,0.9],2:[3,0.8],3:[2,0.9],4:[2,0.8],5:[3,0.9]}`), so the call always sends both numbers.
- `playHand` gains a `memory` argument (array of `{grudge, tilt}` per seat, or null). After the personas are set for both engines, when `memory` is given and the engine has `set_memory`, call `W.set_memory(s, memory[s].grudge, memory[s].tilt)` for every seat on both engines.
- `playHand` returns `habits`: the sum of `eng.cand.W.habit_count(s)` over the candidate's seats when the export exists, else 0, and `giver`: `eng.cand.W.queen_giver()` when it exists, else -1.
- `playWholeGame` keeps `memory = [0,1,2,3].map(() => ({ grudge: -1, left: 0, tilt: 0 }))`. After each hand: every seat's `tilt = (h.qsTaker === s) ? 1 : 0`; every grudge with `left > 0` counts down and clears at 0; then if the taker's side has style 5 and `h.giver >= 0 && h.giver !== (taker ^ 2)`, set the taker's `grudge = h.giver, left = 3`. Pass `memory` to the next `playHand`. Sum `habits` into the game copy and the pair result.
- `playDeal` sums `habits` from both seatings into its result.

- [ ] **Step 4: Run tests**

Run: `node tests/tournament_runs.js && node tests/tournament_stats.js`
Expected: `tournament runs: all checks passed`.

- [ ] **Step 5: Commit**

```bash
git add scripts/tournament.js scripts/tournament-worker.js tests/tournament_runs.js
git commit -m "Let the tournament harness test bot styles"
```

### Task 5: Page

**Files:**
- Modify: `web/index.html` (`STYLES`, `setBots`, `endHand`, `newHand`, `undoPoint`, `restorePoint`, settings descriptions)
- Modify: `web/engine-worker.js` (snapshot gains `qsGiver`)
- Modify: `CLAUDE.md`

**Interfaces:**
- Consumes: `set_style`, `set_memory`, `queen_giver`.
- Produces: `S.memory` (per seat `{grudge, left, tilt}`), carried in undo points.

- [ ] **Step 1: Implement**

`STYLES` entries gain `id` and `desc`; every style's weights become Steady's (`ws: 1, wp: 1, wo: 0.5, risk: 0`):

```js
const STYLES = {
  steady:  { id: 0, label: 'Steady',      desc: 'Plays the best card it finds.' },
  careful: { id: 1, label: 'Careful',     desc: 'Passes its dangerous cards, ducks whenever it can and sheds high cards early.' },
  gambler: { id: 2, label: 'Gambler',     desc: 'Keeps the queen of spades, hunts for it with low spades and plays high on clean tricks.' },
  loyal:   { id: 3, label: 'Team player', desc: 'Never overtakes its partner and leads suits its partner is out of.' },
  loner:   { id: 4, label: 'Lone wolf',   desc: 'Ignores its partner: dumps points on them and takes over their tricks.' },
  avenger: { id: 5, label: 'Avenger',     desc: 'Holds a grudge against whoever gave it the queen and aims points at them for 3 hands.' },
};
```

`setBots` sends `set_persona(s, sims, noise, 1, 1, 0.5, 0)` and `set_style(s, p.id)`. The settings dialog shows each bot's `desc` under its style menu (reuse the existing hint text style). Saved settings with an unknown style keep falling back to Steady.

`web/engine-worker.js` snapshot: add `qsGiver: W.queen_giver ? W.queen_giver() : -1` next to `qsTaker`.

`S.memory = [0, 1, 2, 3].map(() => ({ grudge: -1, left: 0, tilt: 0 }))` in `newGame`. In `endHand`, after the totals update:

```js
  const giver = V.qsGiver;
  S.memory.forEach((m, s) => { m.tilt = q === s ? 1 : 0; if (m.left > 0 && --m.left === 0) m.grudge = -1; });
  if (q > 0 && S.settings.styles[q] === 'avenger' && giver >= 0 && !(team() && giver === (q ^ 2))) Object.assign(S.memory[q], { grudge: giver, left: 3 });
```

In `newHand`, after `setBots`, call `set_memory(s, m.grudge, m.tilt)` for seats 1 to 3. `undoPoint` stores `memory: S.memory.map(m => ({ ...m }))` and `restorePoint` restores it the same way; replaying a hand therefore starts from the memory before that hand.

`CLAUDE.md`: update the Personas paragraph (habits, moods, memory, the new exports), the page's style list, and the harness option keys.

- [ ] **Step 2: Check in the browser**

Start the `leekha` preview, unregister the service worker and clear caches, reload, then:
- settings: six styles with descriptions; pick Avenger for Ziad and Gambler for Rami;
- play a hand with animations off through the page's functions (as in earlier checks), confirm no console errors, and that `S.memory` updates after a hand where Ziad took the queen from someone else;
- undo once after such a hand and confirm `S.memory` returns to its previous value.

Expected: no console errors; memory values as described.

- [ ] **Step 3: Run all tests and commit**

Run: `for t in rules_crosscheck solver_vs_bruteforce save_restore dd_line policy_features policy_train personalities tournament_stats tournament_runs; do node tests/$t.js || break; done`
Expected: every test prints its pass line.

```bash
git add web/index.html web/engine-worker.js CLAUDE.md
git commit -m "Give the bot styles habits, moods and an Avenger"
```

### Task 6: Measure and tune the dials

**Files:**
- Modify: `src/leekha.cpp` (default dials only, if tuning changes them), `scripts/tournament-worker.js` (`DEFAULT_DIALS`, to match), `CLAUDE.md`

- [ ] **Step 1: Measure every style against Steady**

Run, for style in 1 to 5:
`node scripts/tournament.js --cand-opts style=$S --deals 4000 --json .tournament/results/style2-$S.json`
and `node scripts/tournament.js --cand-opts style=$S --games 1000 --json .tournament/results/style2-games-$S.json`
Expected: each prints the gain with an interval, and the habit plays per hand per seat.

- [ ] **Step 2: Tune**

For any style with habit plays below 1 per hand per seat, raise its rate (to at most 1) or tolerance by half and remeasure once. For any style costing more than 3 points per hand, lower its tolerance by a third and remeasure once. Change the defaults in `styleTol`/`styleRate` and `DEFAULT_DIALS` together; rebuild; rerun `node tests/personalities.js`.

- [ ] **Step 3: Record and commit**

Add a findings line to CLAUDE.md with each style's habit rate per hand, cost per hand, and game win rate against Steady, and the final dials.

```bash
git add src/leekha.cpp scripts/tournament-worker.js CLAUDE.md
git commit -m "Tune the bot style dials from measurements"
git push origin main
```
