# Tarneeb Smarter Bidding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tarneeb bots read everyone's bids when imagining hidden hands and choose each bid by its expected effect on the game score, winning clearly more games than today's bidding.

**Architecture:** All engine work is in `src/tarneeb.cpp`. A bidding record and a fitted hand strength proxy let the sampler weight imagined worlds by how well each seat's hand fits its bids (mode bit 1). A score value function turns each bid's outcome distribution into an expected game value (mode bit 2). A per-seat mode keeps today's behaviour available, so one build can play old against new for measurement.

**Tech Stack:** Freestanding C++17 compiled to WebAssembly (`sh scripts/build.sh`), Node scripts and tests that load `web/tarneeb.wasm` directly, plain JS in `web/tarneeb.html`.

**Spec:** `docs/superpowers/specs/2026-11-29-tarneeb-bidding-design.md`

## Global Constraints

- Engine stays freestanding: no libc, no allocation, no `#include` of system headers. Math helpers are written by hand.
- Leekha's engine and page are not touched.
- Plain English in comments and docs; no em or en dashes; comments only where the why is not obvious.
- No new packages. Node built-ins only.
- Easy keeps today's bidding (mode 0); Normal and Hard get the new bidding only if it wins.
- Ship rule: the new bidding is kept only if its win rate's 95% interval is above 50% at Normal and at Hard.
- Card encoding `suit*13 + rank`, suits 0 clubs, 1 diamonds, 2 spades, 3 hearts; rank 12 is the ace. Seats 0 to 3 in play order, teams `seat & 1`. Bids packed as `bid * 4 + suit`, a pass is 0.
- Run `sh scripts/build.sh` after every engine change before running tests.

## Review Focus

1. Undo or Replay in the middle of bidding: the bidding record must roll back with the hand, or bots read bids that were taken back. (Task 1 test.)
2. A wild human bid (13 on a weak hand) must not make sampling fail, hang or produce illegal moves; every candidate world gets a small but non-zero weight. (Task 3 test.)
3. Suit length limit on: every bid the new bidding returns must be in `legal_bids`. (Task 4 test.)
4. Throw-in rate with the new bidding must stay under the existing bound (45 of 300 deals). (Task 4 test.)
5. Hard bots must still bid quickly on a phone: one `ai_bid` at 300 samples under 250 ms in Node. (Task 4 test.)

---

### Task 1: Bidding record, scores, modes and a deal loader

**Files:**
- Modify: `src/tarneeb.cpp` (State, applyMove, game state statics, make_bid, start_hand, Persona, set_persona, Snapshot, save_state, load_state; new exports)
- Create: `tests/tarneeb_bidding.js`
- Modify: `.github/workflows/deploy.yml` (run the new test)

**Interfaces:**
- Produces (C++, used by later tasks): `State.playedBy[4]` (cards each seat has played, updated by `applyMove`); `bidLog[40][3]` and `bidLogN` (seat, bid or 0 for a pass, lowest legal bid at that moment); `totals[2]`, `target`; `Persona.mode` (bit 1 read bids, bit 2 expected value bidding).
- Produces (exports): `bid_log()` writes `seat, bid, minBid` triples to OUT and returns the count; `set_totals(t0, t1)`; `set_target(points)`; `set_bidding(seat, mode)`; `load_deal(dealer)` reads OUT[0..51] as the owning seat of each card, returns 1 and starts bidding as `start_hand` does, or 0 if any seat does not get 13 cards.
- Test helpers (JS, in `tests/tarneeb_bidding.js`): `W`, `out(n)`, `mem()`, `deal(owner, dealer)`.

- [ ] **Step 1: Write the failing test**

Create `tests/tarneeb_bidding.js`:

```js
// Tarneeb smarter bidding: the bidding record, reading bids, and expected value bidding.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const mem = () => new Int32Array(W.memory.buffer, W.out_ptr(), 256);
function deal(owner, dealer) { const m = mem(); for (let c = 0; c < 52; c++) m[c] = owner[c]; return W.load_deal(dealer); }
const triples = n => { const o = out(3 * n), r = []; for (let i = 0; i < n; i++) r.push(o.slice(3 * i, 3 * i + 3)); return r; };

// Bidding record: every action in order, with the lowest legal bid at that moment; undo rolls it back.
W.init(1); W.set_options(0, 1, 0); W.start_hand(0);
assert.strictEqual(W.bid_turn(), 1);
for (const [s, b] of [[1, 7], [2, 0], [3, 8], [0, 0]]) assert.strictEqual(W.make_bid(s, b, 0), 1);
assert.deepStrictEqual(triples(W.bid_log()), [[1, 7, 7], [2, 0, 8], [3, 8, 8], [0, 0, 9]]);
W.save_state(5);
assert.strictEqual(W.make_bid(1, 0, 0), 1);
assert.strictEqual(W.bid_log(), 5);
assert.deepStrictEqual(triples(5)[4], [1, 0, 9]);
W.load_state(5);
assert.strictEqual(W.bid_log(), 4);
assert.strictEqual(W.make_bid(1, 6, 0), 0, 'an illegal bid is refused');
assert.strictEqual(W.bid_log(), 4, 'and not recorded');
W.start_hand(1);
assert.strictEqual(W.bid_log(), 0, 'a new hand clears the record');

// Deal loader: card c goes to seat owner[c]; a deal without 13 cards each is refused.
const owner = Array.from({ length: 52 }, (_, c) => c % 4);
assert.strictEqual(deal(owner, 3), 1);
for (let s = 0; s < 4; s++) assert.deepStrictEqual(out(W.hand_list(s)), owner.map((o, c) => (o === s ? c : -1)).filter(c => c >= 0));
assert.strictEqual(W.bid_turn(), 0);
assert.strictEqual(W.bid_log(), 0);
assert.strictEqual(deal(new Array(52).fill(0), 3), 0);

// Scores, target and bidding mode are accepted (their effect is tested in later tasks).
W.set_totals(10, -5); W.set_target(31); W.set_bidding(0, 3);

console.log('tarneeb bidding: ok');
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `sh scripts/build.sh && node tests/tarneeb_bidding.js`
Expected: FAIL with `TypeError: W.bid_log is not a function`.

- [ ] **Step 3: Implement**

In `src/tarneeb.cpp`:

State gains the cards each seat has played:

```cpp
struct State {
  u64 hand[4], voids[4], played, playedBy[4];
  int trick[4], trickLen, leader, turn, tricksDone, tricks[2], trump;
};
```

In `applyMove`, after `st.played |= bit(c);` add `st.playedBy[p] |= bit(c);`.

Next to the other game state statics:

```cpp
static int bidLog[40][3], bidLogN; // seat, bid (0 a pass), lowest legal bid at that moment
static int totals[2], target = 41;  // game scores before this hand, for score-aware bidding
```

Persona gains a mode (bit 1 reads bids, bit 2 bids by expected game value):

```cpp
struct Persona { int sims; float noise; int mode; };
static Persona personas[4];
static void initPersonas() { for (int s = 0; s < 4; s++) personas[s] = {60, 0.05f, 0}; }
```

Replace `set_persona` so it keeps the mode:

```cpp
EXPORT(set_persona) void set_persona(int seat, int sims, float noise) { personas[seat & 3].sims = sims < 1 ? 1 : sims; personas[seat & 3].noise = noise; }
EXPORT(set_bidding) void set_bidding(int seat, int mode) { personas[seat & 3].mode = mode & 3; }
EXPORT(set_totals) void set_totals(int a, int b) { totals[0] = a; totals[1] = b; }
EXPORT(set_target) void set_target(int p) { target = p > 0 ? p : 41; }
```

Split `start_hand` into dealing and a shared reset, and add the loader:

```cpp
static void resetHand(int dealer) {
  for (int s = 0; s < 4; s++) { G.voids[s] = 0; G.playedBy[s] = 0; bidOf[s] = 0; bidSuit[s] = -1; }
  G.played = 0; G.trickLen = 0; G.tricksDone = 0; G.tricks[0] = G.tricks[1] = 0; G.trump = -1;
  G.leader = G.turn = (dealer + 1) & 3;
  phase = 0;
  bidTurn = (dealer + 1) & 3;
  highBid = 0; highBidder = -1; highSuit = -1;
  bidLogN = 0;
  lastLeader = -1;
  for (int i = 0; i < 4; i++) lastTrick[i] = -1;
}

EXPORT(start_hand) void start_hand(int dealer) {
  int deck[52];
  for (int i = 0; i < 52; i++) deck[i] = i;
  for (int i = 51; i > 0; i--) { int j = rndInt(i + 1); int t = deck[i]; deck[i] = deck[j]; deck[j] = t; }
  for (int s = 0; s < 4; s++) G.hand[s] = 0;
  for (int i = 0; i < 52; i++) G.hand[i % 4] |= bit(deck[i]);
  resetHand(dealer);
}

// Test helper: OUT[c] is the seat that holds card c.
EXPORT(load_deal) int load_deal(int dealer) {
  u64 h[4] = {0, 0, 0, 0};
  for (int c = 0; c < 52; c++) { if (OUT[c] < 0 || OUT[c] > 3) return 0; h[OUT[c]] |= bit(c); }
  for (int s = 0; s < 4; s++) if (popc(h[s]) != 13) return 0;
  for (int s = 0; s < 4; s++) G.hand[s] = h[s];
  resetHand(dealer);
  return 1;
}
```

In `make_bid`, record each accepted action. Replace the opening of the function down to the closing brace of the `else` with:

```cpp
EXPORT(make_bid) int make_bid(int seat, int b, int s) {
  if (phase != 0 || seat != bidTurn) return 0;
  int minAt = highBid + 1 < 7 ? 7 : highBid + 1;
  if (b == 0) bidOf[seat] = -1;
  else {
    if (!legalBid(seat, b, optSuitLimit ? s : 0)) return 0;
    highBid = b; highBidder = seat; highSuit = optSuitLimit ? s : -1;
    bidOf[seat] = b; bidSuit[seat] = highSuit;
  }
  if (bidLogN < 40) { bidLog[bidLogN][0] = seat; bidLog[bidLogN][1] = b; bidLog[bidLogN][2] = minAt; bidLogN++; }
```

(the rest of `make_bid` is unchanged).

Add the record export:

```cpp
EXPORT(bid_log) int bid_log() {
  for (int i = 0; i < bidLogN; i++) for (int k = 0; k < 3; k++) OUT[3 * i + k] = bidLog[i][k];
  return bidLogN;
}
```

Snapshot keeps the record: add `int bidLog[40][3], bidLogN;` to `struct Snapshot`; in `save_state` add `for (int i = 0; i < 40; i++) for (int k = 0; k < 3; k++) s.bidLog[i][k] = bidLog[i][k]; s.bidLogN = bidLogN;` and in `load_state` the reverse: `for (int i = 0; i < 40; i++) for (int k = 0; k < 3; k++) bidLog[i][k] = s.bidLog[i][k]; bidLogN = s.bidLogN;`.

In `.github/workflows/deploy.yml`, add `node tests/tarneeb_bidding.js` on the line after `node tests/tarneeb_ai.js`, with the same indentation.

- [ ] **Step 4: Run the tests**

Run: `sh scripts/build.sh && node tests/tarneeb_bidding.js && node tests/tarneeb_rules.js && node tests/tarneeb_ai.js`
Expected: `tarneeb bidding: ok`, and the two existing tests pass unchanged (`start_hand` still deals the same cards for the same seed).

- [ ] **Step 5: Commit**

```bash
git add src/tarneeb.cpp tests/tarneeb_bidding.js .github/workflows/deploy.yml
git commit -m "Record Tarneeb bidding and add scores, modes and a deal loader to the engine"
```

---

### Task 2: Hand strength proxy, fitted offline

**Files:**
- Modify: `src/tarneeb.cpp` (features, proxy, exports)
- Create: `src/tarneeb_bid_weights.h` (generated)
- Create: `scripts/tarneeb_bid_fit.js`
- Modify: `tests/tarneeb_bidding.js`

**Interfaces:**
- Consumes: `estimateTricks(seat, s, sims)` (existing; with mode 0 it samples uniform worlds).
- Produces (C++): `NFEAT = 11`; `strengthFeatures(u64 h, int s, float* f)`; `strengthIn(u64 h, int s)` (expected team tricks with trumps s); `bidStrength(u64 h)` (best over the four suits); `BIDW[11]` from the header.
- Produces (exports): `strength_features(seat, s)` writes 11 ints to OUT; `est_tricks(seat, s, sims)` returns float; `strength_in(seat, s)` and `bid_strength(seat)` return floats for the seat's current hand.

- [ ] **Step 1: Write the failing test**

Append to `tests/tarneeb_bidding.js`, before the final `console.log`:

```js
// The strength proxy tracks the playout estimate it was fitted to (fresh deals, not the fitting ones).
{
  let errBest = 0, errSuit = 0, n = 0;
  for (let k = 0; k < 150; k++) {
    W.init(7000 + k); W.set_options(0, 1, 0); W.start_hand(k % 4);
    const seat = W.bid_turn();
    let best = -1;
    for (let s = 0; s < 4; s++) { const e = W.est_tricks(seat, s, 200); best = Math.max(best, e); errSuit += Math.abs(W.strength_in(seat, s) - e); }
    errBest += Math.abs(W.bid_strength(seat) - best); n++;
  }
  console.log(`strength proxy: mean error ${(errBest / n).toFixed(2)} tricks (best suit), ${(errSuit / n / 4).toFixed(2)} (each suit)`);
  assert.ok(errBest / n < 0.75, 'proxy error on the best suit');
  assert.ok(errSuit / n / 4 < 0.85, 'proxy error per suit');
}
```

- [ ] **Step 2: Add the features, the proxy and a placeholder header**

Create `src/tarneeb_bid_weights.h` with zero weights so the engine builds before fitting:

```cpp
// Generated by scripts/tarneeb_bid_fit.js. Do not edit.
static const float BIDW[11] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0};
```

In `src/tarneeb.cpp`, put the proxy block right after `sampleWorld` and before `ai_move` (Task 3 adds code between it and `ai_move` that both use), and put the four exports after `estimateTricks`, which `est_tricks` calls:

```cpp
// Bid strength proxy: the team tricks one hand promises with trumps s, from simple counts, so a bid
// can be read against an imagined hand without playouts. Weights are fitted by scripts/tarneeb_bid_fit.js.
#include "tarneeb_bid_weights.h"
static const int NFEAT = 11;
static void strengthFeatures(u64 h, int s, float* f) {
  u64 t = h & suitMask(s);
  int base = 13 * s;
  f[0] = 1; f[1] = (float)popc(t);
  f[2] = (float)((t >> (base + 12)) & 1); f[3] = (float)((t >> (base + 11)) & 1);
  f[4] = (float)((t >> (base + 10)) & 1); f[5] = (float)((t >> (base + 9)) & 1);
  float sa = 0, sk = 0, sq = 0, shortS = 0, voidS = 0;
  for (int x = 0; x < 4; x++) {
    if (x == s) continue;
    u64 m = h & suitMask(x);
    int n = popc(m), b = 13 * x;
    sa += (float)((m >> (b + 12)) & 1); sk += (float)((m >> (b + 11)) & 1); sq += (float)((m >> (b + 10)) & 1);
    if (n <= 1) shortS += 1;
    if (n == 0) voidS += 1;
  }
  f[6] = sa; f[7] = sk; f[8] = sq; f[9] = shortS; f[10] = voidS;
}
static float strengthIn(u64 h, int s) { float f[NFEAT]; strengthFeatures(h, s, f); float v = 0; for (int i = 0; i < NFEAT; i++) v += BIDW[i] * f[i]; return v; }
static float bidStrength(u64 h) { float b = -99; for (int s = 0; s < 4; s++) { float v = strengthIn(h, s); if (v > b) b = v; } return b; }
```

After `estimateTricks`:

```cpp
EXPORT(strength_features) int strength_features(int seat, int s) {
  float f[NFEAT]; strengthFeatures(G.hand[seat & 3], s & 3, f);
  for (int i = 0; i < NFEAT; i++) OUT[i] = (int)f[i];
  return NFEAT;
}
EXPORT(est_tricks) float est_tricks(int seat, int s, int sims) { return estimateTricks(seat & 3, s & 3, sims < 1 ? 1 : sims); }
EXPORT(strength_in) float strength_in(int seat, int s) { return strengthIn(G.hand[seat & 3], s & 3); }
EXPORT(bid_strength) float bid_strength(int seat) { return bidStrength(G.hand[seat & 3]); }
```

- [ ] **Step 3: Run the test to see it fail**

Run: `sh scripts/build.sh && node tests/tarneeb_bidding.js`
Expected: FAIL at `proxy error on the best suit` (zero weights give an error of about 7 tricks).

- [ ] **Step 4: Write the fitting script**

Create `scripts/tarneeb_bid_fit.js`:

```js
// Fits the Tarneeb bid strength proxy to the playout trick estimate and writes src/tarneeb_bid_weights.h.
// Usage: node scripts/tarneeb_bid_fit.js [hands] [sims]
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const hands = Number(process.argv[2] || 1000), sims = Number(process.argv[3] || 200);

const X = [], y = [];
for (let k = 0; k < hands; k++) {
  W.init(5000 + k); W.set_options(0, 1, 0); W.start_hand(k % 4);
  const seat = W.bid_turn();
  for (let s = 0; s < 4; s++) { X.push(out(W.strength_features(seat, s))); y.push(W.est_tricks(seat, s, sims)); }
}
const n = X[0].length;
const A = Array.from({ length: n }, () => new Array(n).fill(0)), b = new Array(n).fill(0);
X.forEach((x, r) => { for (let i = 0; i < n; i++) { b[i] += x[i] * y[r]; for (let j = 0; j < n; j++) A[i][j] += x[i] * x[j]; } });
for (let i = 0; i < n; i++) A[i][i] += 1e-3; // a little ridge keeps rare features (voids) stable
for (let i = 0; i < n; i++) { // Gaussian elimination with partial pivoting
  let p = i;
  for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
  [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
  for (let r = i + 1; r < n; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < n; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; }
}
const w = new Array(n).fill(0);
for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < n; c++) s -= A[i][c] * w[c]; w[i] = s / A[i][i]; }
const mae = X.reduce((t, x, r) => t + Math.abs(x.reduce((u, v, i) => u + v * w[i], 0) - y[r]), 0) / X.length;
const header = `// Generated by scripts/tarneeb_bid_fit.js (${hands} hands, ${sims} samples, mean error ${mae.toFixed(3)} tricks). Do not edit.\n` +
  `static const float BIDW[${n}] = {${w.map(v => v.toFixed(5) + 'f').join(', ')}};\n`;
fs.writeFileSync(path.join(__dirname, '..', 'src', 'tarneeb_bid_weights.h'), header);
console.log(header);
```

- [ ] **Step 5: Fit, rebuild, and run the test**

Run: `node scripts/tarneeb_bid_fit.js && sh scripts/build.sh && node tests/tarneeb_bidding.js`
Expected: the header prints with non-zero weights and a mean error under 0.75; the test prints the proxy errors and `tarneeb bidding: ok`. If the error bound fails, add features (for example trump tens, or side-suit length beyond 4) to `strengthFeatures` with `NFEAT` and the header size updated, refit, and record a ruling.

- [ ] **Step 6: Commit**

```bash
git add src/tarneeb.cpp src/tarneeb_bid_weights.h scripts/tarneeb_bid_fit.js tests/tarneeb_bidding.js
git commit -m "Add a fitted hand strength proxy for reading Tarneeb bids"
```

---

### Task 3: Bid-consistent imagined hands (mode bit 1)

**Files:**
- Modify: `src/tarneeb.cpp` (new sampler; `ai_move` and `estimateTricks` use it; test exports)
- Modify: `tests/tarneeb_bidding.js`

**Interfaces:**
- Consumes: `bidLog`, `bidLogN`, `State.playedBy`, `Persona.mode` (Task 1); `strengthIn`, `bidStrength` (Task 2).
- Produces (C++): `bidFit(int q, u64 wholeHand)`; `sampleWorldBids(const State&, int me, State&)`; `sampleFor(int seat, State& out)` (mode bit 1 chooses the bid-consistent sampler, else `sampleWorld`). `ai_move`, `estimateTricks` (and so the old `ai_bid` and `ai_trump`) sample through `sampleFor`.
- Produces (exports): `sample_strength(seat, q, n)` returns the average `bidStrength` of q's whole imagined hand over n samples drawn for `seat`; `sample_hand(seat, q)` writes q's imagined current hand to OUT and returns the count.

- [ ] **Step 1: Write the failing tests**

Append to `tests/tarneeb_bidding.js`, before the final `console.log`:

```js
// Reading bids: a seat that bid 9 is imagined stronger than one that passed; with mode 0 bids are ignored.
{
  let readGap = 0, blindGap = 0;
  const N = 60;
  for (let k = 0; k < N; k++) {
    for (const mode of [1, 0]) {
      W.init(8000 + k); W.set_options(0, 1, 0); W.start_hand(1); // bidding order 2, 3, 0, 1
      W.make_bid(2, 9, 0); W.make_bid(3, 0, 0);
      W.set_bidding(0, mode);
      const gap = W.sample_strength(0, 2, 200) - W.sample_strength(0, 3, 200);
      if (mode) readGap += gap; else blindGap += gap;
    }
  }
  console.log(`reading bids: strength gap ${(readGap / N).toFixed(2)} with reading, ${(blindGap / N).toFixed(2)} without`);
  assert.ok(readGap / N > 1.0, 'a bidder is imagined clearly stronger than a passer');
  assert.ok(Math.abs(blindGap / N) < 0.3, 'mode 0 reads nothing');
  W.set_bidding(0, 0);
}

// Imagined hands keep the known facts (no played cards, none of mine, shown voids), and a wild bid
// (13 on any hand) does not break sampling or play.
{
  for (let k = 0; k < 20; k++) {
    W.init(8500 + k); W.set_options(0, 1, 0); W.start_hand(3); // seat 0 bids first
    for (let s = 0; s < 4; s++) { W.set_persona(s, 20, 0); W.set_bidding(s, 3); }
    W.make_bid(0, 13, 0); // a wild human bid
    for (const s of [1, 2, 3]) W.make_bid(s, 0, 0);
    assert.strictEqual(W.get_phase(), 1);
    W.set_trump(0);
    const voids = [0, 0, 0, 0].map(() => new Set()), played = new Set();
    let lead = -1;
    while (W.get_phase() === 2) {
      const s = W.get_turn();
      if (W.get_trick_len() === 0) lead = -1;
      if (s !== 0 && W.get_tricks_done() >= 3) {
        const mine = new Set(out(W.hand_list(s)));
        for (let q = 0; q < 4; q++) {
          if (q === s) continue;
          const got = out(W.sample_hand(s, q));
          assert.strictEqual(got.length, W.hand_list(q));
          for (const c of got) {
            assert.ok(!played.has(c) && !mine.has(c), 'imagined card is unseen');
            assert.ok(!voids[q].has(Math.floor(c / 13)), 'imagined hand respects a shown void');
          }
        }
      }
      const c = W.ai_move(s);
      if (W.get_trick_len() === 0) lead = Math.floor(c / 13);
      else if (Math.floor(c / 13) !== lead) voids[s].add(lead);
      assert.notStrictEqual(W.play(c), -2);
      played.add(c);
    }
  }
  for (let s = 0; s < 4; s++) W.set_bidding(s, 0);
}
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `sh scripts/build.sh && node tests/tarneeb_bidding.js`
Expected: FAIL with `TypeError: W.sample_strength is not a function`.

- [ ] **Step 3: Implement the sampler**

In `src/tarneeb.cpp`, right after the proxy block from Task 2 and before `ai_move` (so `ai_move` and `estimateTricks` can call `sampleFor`; the two test exports may sit anywhere after it):

```cpp
// ---------- Reading bids ----------
static const float BID_TAU = 0.75f; // how softly a hand's strength must match its bids, in tricks
static float smoothStep(float x) { return 0.5f + 0.5f * x / (1.f + (x < 0 ? -x : x)); } // 0..1, never 0
// How well seat q's whole hand fits its bidding: a bid of b fits strength near b or above, a pass at
// minimum m fits strength below m. Once trumps are known, the bidder is read in the trump suit.
static float bidFit(int q, u64 h) {
  float all = bidStrength(h);
  float asBidder = (phase >= 2 && q == highBidder && G.trump >= 0) ? strengthIn(h, G.trump) : all;
  float w = 1;
  for (int i = 0; i < bidLogN; i++) {
    if (bidLog[i][0] != q) continue;
    int b = bidLog[i][1], m = bidLog[i][2];
    w *= b ? smoothStep((asBidder - ((float)b - 0.5f)) / BID_TAU) : smoothStep((((float)m - 0.5f) - all) / BID_TAU);
  }
  return w;
}
static const int CANDIDATES = 12;
static State cand[CANDIDATES];
// Like sampleWorld, then picks one of several candidates in proportion to how well its hands fit the bids.
static void sampleWorldBids(const State& real, int me, State& out) {
  float wt[CANDIDATES], sum = 0;
  for (int k = 0; k < CANDIDATES; k++) {
    sampleWorld(real, me, cand[k]);
    float w = 1;
    for (int q = 0; q < 4; q++) if (q != me) w *= bidFit(q, cand[k].hand[q] | real.playedBy[q]);
    wt[k] = w; sum += w;
  }
  float r = rndF() * sum;
  for (int k = 0; k < CANDIDATES - 1; k++) { r -= wt[k]; if (r <= 0) { out = cand[k]; return; } }
  out = cand[CANDIDATES - 1];
}
static void sampleFor(int seat, State& out) {
  if (personas[seat & 3].mode & 1) sampleWorldBids(G, seat & 3, out);
  else sampleWorld(G, seat & 3, out);
}

EXPORT(sample_strength) float sample_strength(int seat, int q, int n) {
  State w; float t = 0;
  for (int i = 0; i < n; i++) { sampleFor(seat, w); t += bidStrength(w.hand[q & 3] | G.playedBy[q & 3]); }
  return n > 0 ? t / (float)n : 0.f;
}
EXPORT(sample_hand) int sample_hand(int seat, int q) {
  State w; sampleFor(seat, w);
  int n = 0;
  for (u64 m = w.hand[q & 3]; m; m &= m - 1) OUT[n++] = lowestBit(m);
  return n;
}
```

In `ai_move`, replace `sampleWorld(G, seat, world);` with `sampleFor(seat, world);`. In `estimateTricks`, replace `sampleWorld(G, seat, world);` with `sampleFor(seat, world);`.

Note that `sampleWorld` already returns the last attempt when voids cannot be honoured (a known minor), so `sampleWorldBids` never fails, and `smoothStep` never returns 0, so `sum` is always positive.

- [ ] **Step 4: Run the tests**

Run: `sh scripts/build.sh && node tests/tarneeb_bidding.js && node tests/tarneeb_ai.js && node tests/tarneeb_rules.js`
Expected: the reading line prints a gap above 1.0 with reading and near 0 without, then `tarneeb bidding: ok`; the existing tests pass (all seats default to mode 0, so their behaviour is unchanged). If the reading gap is below 1.0, lower `BID_TAU` to 0.5 or raise `CANDIDATES` to 16, record a ruling, and rerun.

- [ ] **Step 5: Commit**

```bash
git add src/tarneeb.cpp tests/tarneeb_bidding.js
git commit -m "Imagine Tarneeb hands that fit everyone's bids"
```

---

### Task 4: Bidding by expected game value (mode bit 2)

**Files:**
- Modify: `src/tarneeb.cpp` (`scoreValue`, `contractValue`, `evBid`; `ai_bid` dispatch; `score_value` export)
- Modify: `tests/tarneeb_bidding.js`, `tests/tarneeb_ai.js`

**Interfaces:**
- Consumes: `totals`, `target`, `Persona.mode` (Task 1); `strengthIn` (Task 2); `sampleFor` (Task 3); existing `rollout`, `legalBid`, `highBid`, `highBidder`, `optScoring`, `optKaboot`, `optSuitLimit`.
- Produces (C++): `scoreValue(int us, int them)` (0 to 1); `contractValue(int t, int bt, int bid, int tb)`; `evBid(int seat)` returning a packed bid; `ai_bid` calls `evBid` when `mode & 2`.
- Produces (exports): `score_value(us, them)` returns float.

- [ ] **Step 1: Write the failing tests**

Append to `tests/tarneeb_bidding.js`, before the final `console.log`:

```js
// Score value: reaching the target wins, the opponents reaching it loses, more points is better.
{
  W.set_target(41);
  assert.strictEqual(W.score_value(41, 10), 1);
  assert.strictEqual(W.score_value(10, 41), 0);
  assert.ok(Math.abs(W.score_value(0, 0) - 0.5) < 1e-6);
  assert.ok(W.score_value(20, 0) > W.score_value(10, 0) && W.score_value(10, 0) > W.score_value(0, 0));
  assert.ok(W.score_value(-20, 0) < W.score_value(0, 0) && W.score_value(0, 20) < 0.5);
}

// Behaviour on the same deals with only the bidding (or the score) changed. Suit limit off, seat 0 decides.
function decide(k, bids, dealer, tot, mode = 3) {
  W.init(9000 + k); W.set_options(0, 1, 0); W.set_target(41); W.set_totals(...tot);
  W.start_hand(dealer);
  for (const [s, b] of bids) W.make_bid(s, b, 0);
  W.set_persona(0, 200, 0); W.set_bidding(0, mode);
  const x = W.ai_bid(0);
  let est = 0;
  for (let s = 0; s < 4; s++) est = Math.max(est, W.est_tricks(0, s, 100));
  return { bid: x >> 2, est };
}
{
  const N = 120;
  let withPartner = 0, alone = 0, oppBid = 0, oppPass = 0, calm = 0, threatened = 0, pushCalm = 0, pushThreat = 0;
  for (let k = 0; k < N; k++) {
    // Count on partner: partner (2) bid 7, opponent (3) bid 8, against partner passed and opponent bid 8.
    if (decide(k, [[2, 7], [3, 8]], 1, [0, 0]).bid) withPartner++;
    if (decide(k, [[2, 0], [3, 8]], 1, [0, 0]).bid) alone++;
    // Read opponents: seat 0's best estimate after opponent 3 bid 9, against after it passed.
    oppBid += decide(k, [[3, 9]], 2, [0, 0]).est;
    oppPass += decide(k, [[3, 0]], 2, [0, 0]).est;
    // Play the score and push: opponent 3 bid 7 at 0 to 0, against with the opponents on 34 of 41.
    const a = decide(k, [[3, 7]], 2, [0, 0]), b = decide(k, [[3, 7]], 2, [0, 34]);
    if (a.bid) calm++;
    if (b.bid) threatened++;
    if (a.bid && a.bid > a.est) pushCalm++;
    if (b.bid && b.bid > b.est) pushThreat++;
  }
  console.log(`behaviour over ${N} deals: raise with partner ${withPartner} vs alone ${alone}; estimate after opponent bid ${(oppBid / N).toFixed(2)} vs passed ${(oppPass / N).toFixed(2)}; bids at 0-0 ${calm} vs opponents near target ${threatened}; bids above own estimate ${pushCalm} vs ${pushThreat}`);
  assert.ok(withPartner >= alone + 5, 'counts on partner');
  assert.ok(oppBid / N <= oppPass / N - 0.3, 'reads opponents');
  assert.ok(threatened >= calm + 5, 'plays the score');
  assert.ok(pushThreat > pushCalm && pushThreat >= 3, 'pushes when the opponents are close');
  W.set_bidding(0, 0); W.set_totals(0, 0);
}

// Hard bots bid quickly enough for a phone.
{
  W.init(9900); W.set_options(0, 1, 1); W.set_totals(0, 0); W.start_hand(3);
  W.set_persona(0, 300, 0); W.set_bidding(0, 3);
  const t0 = Date.now();
  for (let i = 0; i < 5; i++) W.ai_bid(0);
  const ms = (Date.now() - t0) / 5;
  console.log(`hard ai_bid: ${ms.toFixed(0)} ms`);
  assert.ok(ms < 250, 'hard bid under 250 ms');
  W.set_bidding(0, 0);
}
```

In `tests/tarneeb_ai.js`, the legality loop and the throw-in check must also cover the new bidding. Wrap the existing legality loop so it runs once per mode:

```js
for (const mode of [0, 3]) {
  for (const opts of [[0, 1, 1], [1, 0, 0]]) {
    for (let k = 0; k < 40; k++) {
      W.init(300 + k); W.set_options(...opts); W.set_totals(0, 0);
      for (let s = 0; s < 4; s++) { W.set_persona(s, 20, 0.05); W.set_bidding(s, mode); }
      W.start_hand(k % 4);
      playHand(true);
    }
  }
}
for (let s = 0; s < 4; s++) W.set_bidding(s, 0);
```

and duplicate the existing throw-in check (find the loop that counts `null` results over 300 deals and asserts under 45) with every seat set to `W.set_bidding(s, 3)` and `W.set_totals(0, 0)` before each deal, asserting the same bound, then reset the modes to 0.

- [ ] **Step 2: Run them to make sure they fail**

Run: `sh scripts/build.sh && node tests/tarneeb_bidding.js`
Expected: FAIL with `TypeError: W.score_value is not a function`.

- [ ] **Step 3: Implement**

In `src/tarneeb.cpp`, after the reading-bids block from Task 3 and before `ai_bid`:

```cpp
// ---------- Bidding by expected game value ----------
// Chance of winning from these totals: settled once a team reaches the target, otherwise the opponents'
// distance to the target over both distances (0.5 when level).
static float scoreValue(int us, int them) {
  if (us >= target) return them >= target ? 0.5f : 1.f;
  if (them >= target) return 0.f;
  float du = (float)(target - us), dt = (float)(target - them);
  return dt / (du + dt);
}
// Game value for team t after a hand where team bt held a contract of `bid` and took `tb` tricks.
static float contractValue(int t, int bt, int bid, int tb) {
  if (optKaboot && (tb == 13 || tb == 0)) return ((tb == 13) == (bt == t)) ? 1.f : 0.f;
  int d[2] = {0, 0};
  if (tb >= bid) d[bt] = optScoring ? tb : bid;
  else { d[bt] = -bid; d[1 - bt] = 13 - tb; }
  return scoreValue(totals[t] + d[t], totals[1 - t] + d[1 - t]);
}
// The legal action with the highest expected game value. Each bid is valued as if it became the
// contract; a pass leaves the current high bid (valued with its bidder leading and its likely trumps).
static int evBid(int seat) {
  const Persona& P = personas[seat];
  int sims = P.sims / 4 < 8 ? 8 : P.sims / 4;
  int t = seat & 1, minBid = highBid + 1 < 7 ? 7 : highBid + 1;
  float val[4][14], pass = 0;
  for (int s = 0; s < 4; s++) for (int b = 0; b < 14; b++) val[s][b] = 0;
  State world, sim;
  for (int w = 0; w < sims; w++) {
    sampleFor(seat, world);
    for (int s = 0; s < 4; s++) {
      sim = world; sim.trump = s; sim.leader = sim.turn = seat; rollout(sim);
      for (int b = minBid; b <= 13; b++) val[s][b] += contractValue(t, t, b, sim.tricks[t]);
    }
    if (highBidder < 0) { pass += scoreValue(totals[t], totals[1 - t]); continue; }
    int q = highBidder, qs = 0;
    float bs = -99;
    for (int s = 0; s < 4; s++) { float v = strengthIn(world.hand[q], s); if (v > bs) { bs = v; qs = s; } }
    sim = world; sim.trump = qs; sim.leader = sim.turn = q; rollout(sim);
    pass += contractValue(t, q & 1, highBid, sim.tricks[q & 1]);
  }
  int bestPack = 0;
  float best = pass;
  for (int s = 0; s < 4; s++)
    for (int b = minBid; b <= 13; b++)
      if (legalBid(seat, b, optSuitLimit ? s : 0) && val[s][b] > best) { best = val[s][b]; bestPack = b * 4 + (optSuitLimit ? s : 0); }
  return bestPack;
}

EXPORT(score_value) float score_value(int us, int them) { return scoreValue(us, them); }
```

In `ai_bid`, right after `const Persona& P = personas[seat];` add:

```cpp
  if (P.mode & 2) return evBid(seat);
```

Without the suit limit every suit packs as suit 0, so the loop picks the best suit's value for each bid level, matching how trumps are chosen after winning.

- [ ] **Step 4: Run the tests**

Run: `sh scripts/build.sh && node tests/tarneeb_bidding.js && node tests/tarneeb_ai.js && node tests/tarneeb_rules.js`
Expected: the behaviour line and the timing print, then `tarneeb bidding: ok`; `tarneeb_ai.js` passes with both modes, including the throw-in bound. A behaviour threshold that misses by a small margin is a finding about the design, not the test: look at the printed counts, and if the behaviour points the right way but weaker than the bound, record a ruling with the numbers rather than loosening silently.

- [ ] **Step 5: Commit**

```bash
git add src/tarneeb.cpp tests/tarneeb_bidding.js tests/tarneeb_ai.js
git commit -m "Choose Tarneeb bids by their expected effect on the game"
```

---

### Task 5: Measure, ship by the rule, wire the page, document

**Files:**
- Create: `scripts/tarneeb_match.js`
- Modify: `scripts/tarneeb_levels.js`, `web/tarneeb.html` (`LEVELS`, `pushEngineSettings`, `startHand`), `CLAUDE.md`

**Interfaces:**
- Consumes: exports `set_bidding`, `set_totals`, `set_target` (Task 1) and the modes from Tasks 3 and 4.
- Produces: `node scripts/tarneeb_match.js <level> [games] [candMode] [baseMode] [target]` printing the candidate's win rate with a 95% interval; `LEVELS` entries gain `bid` (the engine mode).

- [ ] **Step 1: Write the comparison script**

Create `scripts/tarneeb_match.js`:

```js
// Plays one Tarneeb bidding mode against another at the same level over whole games, each game twice
// with the teams swapped and the same cards, and reports the candidate's win rate.
// Usage: node scripts/tarneeb_match.js <level> [games] [candMode] [baseMode] [target]
// Modes: 0 today's bidding, 1 reads bids, 2 bids by expected game value, 3 both.
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const LEVELS = { easy: { sims: 10, noise: 0.35 }, normal: { sims: 30, noise: 0.1 }, hard: { sims: 300, noise: 0 } };
const level = process.argv[2] || 'normal', games = Number(process.argv[3] || 300);
const cand = Number(process.argv[4] ?? 3), base = Number(process.argv[5] ?? 0), target = Number(process.argv[6] || 41);
const L = LEVELS[level];

function playGame(g, cTeam) {
  const totals = [0, 0];
  let dealer = g % 4;
  for (let h = 0; h < 200; h++) {
    W.init(100000 + g * 1000 + h);
    W.set_options(0, 1, 1); W.set_target(target); W.set_totals(totals[0], totals[1]);
    for (let s = 0; s < 4; s++) { W.set_persona(s, L.sims, L.noise); W.set_bidding(s, s % 2 === cTeam ? cand : base); }
    W.start_hand(dealer);
    dealer = (dealer + 1) % 4;
    while (W.get_phase() === 0) { const s = W.bid_turn(), x = W.ai_bid(s); W.make_bid(s, x >> 2, x & 3); }
    if (W.get_phase() === 4) continue;
    if (W.get_phase() === 1) W.set_trump(W.ai_trump(out(W.contract_info())[0]));
    while (W.get_phase() === 2) W.play(W.ai_move(W.get_turn()));
    const r = out(W.hand_result());
    if (r[2] >= 0) return r[2] === cTeam ? 1 : 0;
    totals[0] += r[0]; totals[1] += r[1];
    if (totals[0] >= target || totals[1] >= target) return totals[cTeam] >= target ? 1 : 0;
  }
  return 0.5;
}

const pairs = [];
for (let g = 0; g < games; g++) pairs.push((playGame(g, 0) + playGame(g, 1)) / 2);
const mean = pairs.reduce((a, b) => a + b, 0) / games;
const sd = Math.sqrt(pairs.reduce((t, x) => t + (x - mean) ** 2, 0) / (games - 1));
const half = 1.96 * sd / Math.sqrt(games);
console.log(`${level}, mode ${cand} against mode ${base}: wins ${(100 * mean).toFixed(1)}% of games (95% interval ${(100 * (mean - half)).toFixed(1)}% to ${(100 * (mean + half)).toFixed(1)}%), ${games} game pairs`);
```

- [ ] **Step 2: Measure the full change**

Run lengths are fixed here, before looking at results. Run in the background and redirect to files in the workspace:

Run: `node scripts/tarneeb_match.js normal 300 3 0` and `node scripts/tarneeb_match.js hard 150 3 0`
Expected: each prints a win rate with an interval. If both intervals are above 50%, the shipped mode is 3. Otherwise run the parts at the level(s) that failed: `node scripts/tarneeb_match.js <level> <same games> 1 0` and `... 2 0`; the shipped mode keeps only the bits whose runs have intervals above 50% at both levels (mode 1, 2, or 0 if neither). Record every result and the decision in the ledger as a ruling.

- [ ] **Step 3: Wire the shipped mode into the page and the level script**

Let `M` be the shipped mode from Step 2. In `web/tarneeb.html`, replace the `LEVELS` line (and its comment, updated in Step 4) with:

```js
const LEVELS = { easy: { sims: 10, noise: 0.35, bid: 0 }, normal: { sims: 30, noise: 0.1, bid: M }, hard: { sims: 300, noise: 0, bid: M } };
```

(with `M` written as the number). In `pushEngineSettings`, after the `set_persona` loop line, add:

```js
  for (let s = 1; s < 4; s++) await call('set_bidding', s, L.bid);
  await call('set_target', st.target);
```

In `startHand`, immediately before `await call('start_hand', S.dealer);`, add:

```js
  await call('set_totals', S.totals[0], S.totals[1]);
```

In `scripts/tarneeb_levels.js`, use the same `LEVELS` line, and inside the hand loop after `W.set_options(0, 1, 1);` add `W.set_target(target); W.set_totals(totals[0], totals[1]);`, and in the persona loop add `W.set_bidding(s, L.bid);` after `W.set_persona(...)`.

If `M` is 0, the new bidding lost: skip this step and Step 4's level runs, leave the page unchanged, and only document the results in Step 5.

- [ ] **Step 4: Re-measure the levels and check the page**

Run: `node scripts/tarneeb_levels.js normal easy 300` and `node scripts/tarneeb_levels.js hard normal 300`
Expected: Normal beats Easy and Hard beats Normal, each clearly above 50%. Update the comment above `LEVELS` in `web/tarneeb.html` with the two new numbers.

Check the page in the browser preview (clear service workers and caches first): start a Tarneeb game at Normal with the suit limit on and off, bid through two hands, and confirm the bots bid and play without errors in the console.

- [ ] **Step 5: Document**

In `CLAUDE.md`, in the Tarneeb section, replace the sentence that starts "They bid by estimating their team's tricks per trump suit" through "Other players' bids are not read." with a description of what shipped: the bidding record (`bid_log`), the fitted strength proxy (`scripts/tarneeb_bid_fit.js`, `src/tarneeb_bid_weights.h`, its measured error), bid-consistent sampling (`set_bidding` mode bit 1, `sampleWorldBids`), expected value bidding (mode bit 2, `scoreValue`, `set_totals`, `set_target`), which mode each level uses, and every measured result from Step 2 and Step 4 (including any part that was rejected). Add `node tests/tarneeb_bidding.js` to the Tests line and `scripts/tarneeb_match.js` next to `tarneeb_levels.js`.

- [ ] **Step 6: Run everything and commit**

Run: `sh scripts/build.sh && node tests/tarneeb_rules.js && node tests/tarneeb_ai.js && node tests/tarneeb_bidding.js`
Expected: all pass.

```bash
git add scripts/tarneeb_match.js scripts/tarneeb_levels.js web/tarneeb.html CLAUDE.md
git commit -m "Ship the Tarneeb bidding that won, and record the measurements"
```
