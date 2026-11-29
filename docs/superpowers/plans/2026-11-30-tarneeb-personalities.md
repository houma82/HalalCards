# Tarneeb Bot Personalities Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Four Tarneeb bot styles (Bold bidder, Cautious, Partner's backer, Spoiler) on top of Steady, chosen per bot in settings, with habits applied after the search.

**Architecture:** The engine keeps a style and dials per seat. `ai_move` and `ai_bid` run their search unchanged, then a habit layer may swap the best choice for the style's proposal when it is within tolerance and a roll passes. The page sends the styles with the other engine settings, shows them, and records them in Copy hand. The match script measures each style against Steady.

**Tech Stack:** Freestanding C++ compiled to WebAssembly with clang and lld (`sh scripts/build.sh`), plain JS page, Node tests.

**Spec:** `docs/superpowers/specs/2026-11-30-tarneeb-personalities-design.md`

## Global Constraints

- No em or en dashes anywhere (code, comments, docs, UI text). Plain English.
- No new packages. Node built-ins only.
- Engine stays freestanding: no libc, no allocation.
- Steady (style 0) must play and bid exactly as before: no extra random numbers.
- The coach (`analyze`, `bid_analyze`) never applies habits; seat 0 is always Steady.
- Style ids: 0 Steady, 1 Bold bidder, 2 Cautious, 3 Partner's backer, 4 Spoiler.
- Starting dials (card tolerance points, bid tolerance game value, rate): Bold (1.0, 0.03, 0.8), Cautious (1.0, 0.03, 0.8), Backer (1.0, 0.03, 0.9), Spoiler (1.0, 0.03, 0.8).
- Mood: Near the end (team needs 7 or fewer points) halves tolerances and rate, and wins over Behind; Behind (opponents ahead by at least a quarter of the target, `(target + 2) / 4` in integers: 10 at 41, 8 at 31) multiplies tolerances by 1.5 and adds 0.1 to the rate, capped at 1.
- Bots never see hidden bid suits: Partner's backer learns its partner's suit only from the partner's leads.

## Review Focus

- A style bot with only one legal card: it must play it (no search, no habit). Tested in Task 2.
- Bidding with no legal bid (everything up to 13 taken): habits must still return pass. Tested in Task 3 (Bold's proposal falls back to pass).
- Backer's "partner last led" before any trick or after the partner never led: no habit, no crash. Tested in Task 2 (property only checked when a lead exists; the walk returns -1 otherwise).
- Copy hand text from before this change (no `styles=`): must still parse, as all Steady. Tested in Task 4.
- Changing styles mid-game: applies to the next game, like other rules. Checked in the browser in Task 5.

---

### Task 1: Style state and exports

**Files:**
- Modify: `src/tarneeb.cpp` (after `initPersonas`, and `init`)
- Test: `tests/tarneeb_styles.js` (create)

**Interfaces:**
- Produces: `set_style(seat, style)`, `set_style_dials(seat, cardTol, bidTol, rate)`, `habit_count(seat)`, `get_style(seat)`; C++ `styles[4]` (`struct Style { int id; float cardTol, bidTol, rate; }`), `habitN[4]`, `moodDials(int seat, float& tol, float& rate)`.

- [ ] **Step 1: Write the failing test**

```js
// Tarneeb bot styles: habits after the search, Steady unchanged, the coach unaffected.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));

// Exports and defaults.
W.init(1);
for (let s = 0; s < 4; s++) { assert.strictEqual(W.get_style(s), 0); assert.strictEqual(W.habit_count(s), 0); }
W.set_style(1, 3); assert.strictEqual(W.get_style(1), 3);
W.set_style(2, 9); assert.strictEqual(W.get_style(2), 0, 'unknown styles are Steady');
W.init(2); assert.strictEqual(W.get_style(1), 0, 'init resets styles');
console.log('tarneeb styles: exports ok');
```

- [ ] **Step 2: Run it to see it fail**

Run: `sh scripts/build.sh && node tests/tarneeb_styles.js`
Expected: FAIL, `W.get_style is not a function`.

- [ ] **Step 3: Implement**

After `initPersonas` in `src/tarneeb.cpp`:

```cpp
// ---------- Styles: habits played after the search when nearly as good (see the personalities spec) ----------
struct Style { int id; float cardTol, bidTol, rate; }; // id 0 Steady, 1 Bold bidder, 2 Cautious, 3 Partner's backer, 4 Spoiler
static Style styles[4];
static int habitN[4];
static const float STYLE_DIALS[5][3] = { {0, 0, 0}, {1.0f, 0.03f, 0.8f}, {1.0f, 0.03f, 0.8f}, {1.0f, 0.03f, 0.9f}, {1.0f, 0.03f, 0.8f} };
static void initStyles() { for (int s = 0; s < 4; s++) { styles[s] = {0, 0, 0, 0}; habitN[s] = 0; } }

// Near the end (7 points or fewer to go) a team is careful; far behind, bolder.
static void moodDials(int seat, float& tol, float& rate) {
  int t = seat & 1;
  if (target - totals[t] <= 7) { tol *= 0.5f; rate *= 0.5f; }
  else if (totals[1 - t] - totals[t] >= (target + 2) / 4) { tol *= 1.5f; rate = rate + 0.1f > 1 ? 1 : rate + 0.1f; }
}
```

Exports, next to `set_bidding`:

```cpp
EXPORT(set_style) void set_style(int seat, int style) {
  int id = style < 0 || style > 4 ? 0 : style;
  styles[seat & 3] = {id, STYLE_DIALS[id][0], STYLE_DIALS[id][1], STYLE_DIALS[id][2]};
}
EXPORT(set_style_dials) void set_style_dials(int seat, float cardTol, float bidTol, float rate) {
  Style& st = styles[seat & 3]; st.cardTol = cardTol; st.bidTol = bidTol; st.rate = rate;
}
EXPORT(get_style) int get_style(int seat) { return styles[seat & 3].id; }
EXPORT(habit_count) int habit_count(int seat) { return habitN[seat & 3]; }
```

In `init`, after `initPersonas();` add `initStyles();`. `moodDials` uses `totals` and `target`, so place the styles block after their declarations (it is: they are declared near the top).

- [ ] **Step 4: Run it to see it pass**

Run: `sh scripts/build.sh && node tests/tarneeb_styles.js`
Expected: `tarneeb styles: exports ok`

- [ ] **Step 5: Commit**

```bash
git add src/tarneeb.cpp tests/tarneeb_styles.js
git commit -m "Add Tarneeb bot style settings to the engine"
```

### Task 2: Card habits

**Files:**
- Modify: `src/tarneeb.cpp` (`ai_move`, new helpers before it)
- Test: `tests/tarneeb_styles.js`

**Interfaces:**
- Consumes: `styles`, `habitN`, `moodDials` from Task 1.
- Produces: `static u64 habitCards(int seat, u64 L)`, `static int cardHabit(int seat, int n, int best, int sims)`, `static int partnerLastLed(int seat)`, `static bool beatsTrick(const State& st, int c)`.

- [ ] **Step 1: Write the failing tests** (append to `tests/tarneeb_styles.js`)

```js
const suitOf = c => Math.floor(c / 13), rankOf = c => c % 13;
// Plays one hand with the given styles on seats 1 to 3 (seat 0 Steady) and dials; calls onMove before each
// card with the position, and returns every bot choice.
function playHand(seed, style, opts = {}) {
  const { tol = 1e9, rate = 1, limit = 1, mode = 7, sims = 20, onMove, onBid, totals = [0, 0] } = opts;
  W.init(seed); W.set_options(0, 1, limit); W.set_target(41); W.set_totals(totals[0], totals[1]);
  for (let s = 0; s < 4; s++) { W.set_persona(s, sims, 0); W.set_bidding(s, mode); }
  for (let s = 1; s < 4; s++) { W.set_style(s, style); if (style) W.set_style_dials(s, tol, tol, rate); }
  W.start_hand(seed % 4);
  const seq = [];
  while (W.get_phase() === 0) {
    const s = W.bid_turn(), info = out(W.contract_info()), legal = out(W.legal_bids(s));
    const pg = W.get_bid((s + 2) & 3), x = W.ai_bid(s);
    if (onBid) onBid({ s, x, legal, highBidder: info[0], partnerBid: pg });
    seq.push(x); W.make_bid(s, x >> 2, x & 3);
  }
  if (W.get_phase() === 4) return seq;
  if (W.get_phase() === 1) W.set_trump(W.ai_trump(out(W.contract_info())[0]));
  const trump = out(W.contract_info())[2], bidder = out(W.contract_info())[0];
  const voids = [0, 0, 0, 0].map(() => new Set()), lastLed = [-1, -1, -1, -1], played = new Set();
  let trick = [], leader = W.get_leader();
  while (W.get_phase() === 2) {
    const s = W.get_turn(), legal = out(W.legal_list(s)), hand = out(W.hand_list(s));
    const c = W.ai_move(s);
    if (onMove) onMove({ s, c, legal, hand, trick: trick.slice(), leader, trump, bidder, voids, lastLed, played });
    seq.push(c);
    if (trick.length === 0) lastLed[s] = suitOf(c);
    else if (suitOf(c) !== suitOf(trick[0])) voids[s].add(suitOf(trick[0]));
    trick.push(c); played.add(c);
    const r = W.play(c);
    if (r >= 0) { trick = []; leader = r; }
  }
  return seq;
}
// The index in trick of the card winning it so far.
function winIdx(trick, trump) {
  let w = 0;
  for (let i = 1; i < trick.length; i++) {
    const c = trick[i], b = trick[w];
    if ((suitOf(c) === trump && suitOf(b) !== trump) || (suitOf(c) === suitOf(b) && rankOf(c) > rankOf(b))) w = i;
  }
  return w;
}
const beats = (c, trick, trump) => { const t = trick.concat([c]); return winIdx(t, trump) === t.length - 1; };

// Steady, and every style at rate 0, play and bid exactly alike.
for (let k = 0; k < 12; k++) {
  const steady = playHand(7000 + k, 0, { tol: 0, rate: 0 });
  for (let style = 1; style <= 4; style++) assert.deepStrictEqual(playHand(7000 + k, style, { tol: 1e9, rate: 0 }), steady, `deal ${k} style ${style} at rate 0`);
}

// Card habits, forced on (huge tolerance, rate 1).
let checks = { bold: 0, cautious: 0, under: 0, lead: 0, spoil: 0, single: 0 };
for (let k = 0; k < 40; k++) {
  for (const style of [1, 2, 3, 4]) {
    playHand(7100 + k, style, { limit: k % 2, onMove: p => {
      const { s, c, legal, hand, trick, leader, trump, bidder, voids, lastLed, played } = p;
      if (legal.length === 1) { assert.strictEqual(c, legal[0]); checks.single++; return; }
      if (s === 0) return;
      if (style === 1 && trick.length === 0) {
        const side = [0, 1, 2, 3].filter(x => x !== trump && hand.some(h => suitOf(h) === x));
        if (side.length) {
          const len = x => hand.filter(h => suitOf(h) === x).length, high = x => hand.filter(h => suitOf(h) === x && rankOf(h) >= 9).length;
          side.sort((a, b) => len(b) - len(a) || high(b) - high(a) || b - a);
          assert.strictEqual(suitOf(c), side[0], 'Bold bidder runs its long suit'); checks.bold++;
        }
      }
      if (style === 2 && legal.some(x => suitOf(x) !== trump)) { assert.notStrictEqual(suitOf(c), trump, 'Cautious saves trumps'); checks.cautious++; }
      if (style === 3 && trick.length > 0 && ((leader + winIdx(trick, trump)) & 3) === ((s + 2) & 3)) {
        if (legal.some(x => !beats(x, trick, trump))) { assert.ok(!beats(c, trick, trump), 'Backer never overtakes'); checks.under++; }
      }
      if (style === 3 && trick.length === 0) {
        const ps = lastLed[(s + 2) & 3];
        if (ps >= 0 && ps !== trump && hand.some(h => suitOf(h) === ps)) { assert.strictEqual(suitOf(c), ps, 'Backer leads its partner\'s suit'); checks.lead++; }
      }
      if (style === 4 && trick.length === 0 && (bidder & 1) !== (s & 1) && hand.some(h => suitOf(h) === trump)) {
        const rest = Array.from({ length: 13 }, (_, r) => trump * 13 + r).filter(x => !played.has(x) && !hand.includes(x));
        const oppsVoid = [(s + 1) & 3, (s + 3) & 3].every(o => voids[o].has(trump));
        if (rest.length && !oppsVoid) { assert.strictEqual(suitOf(c), trump, 'Spoiler draws trumps'); checks.spoil++; }
      }
    } });
  }
}
for (const [k, v] of Object.entries(checks)) assert.ok(v >= 10, `habit check ${k} ran (${v})`);
console.log('tarneeb styles: card habits ok', JSON.stringify(checks));
```

- [ ] **Step 2: Run it to see it fail**

Run: `sh scripts/build.sh && node tests/tarneeb_styles.js`
Expected: FAIL on `Bold bidder runs its long suit` (no habits yet).

- [ ] **Step 3: Implement** (in `src/tarneeb.cpp`, before `ai_move`)

```cpp
// Whether card c would win the trick in progress so far.
static bool beatsTrick(const State& st, int c) {
  if (st.trickLen == 0) return true;
  int w = st.trick[trickWinIdx(st)];
  return (suitOf(c) == st.trump && suitOf(w) != st.trump) || (suitOf(c) == suitOf(w) && rankOf(c) > rankOf(w));
}

// The suit the partner of seat last led this hand, from the play record, or -1.
static int partnerLastLed(int seat) {
  int p = (seat + 2) & 3, lead = highBidder, last = -1;
  State t; t.trump = G.trump; t.trickLen = 4;
  for (int i = 0; i < histLen; i += 4) {
    if (lead == p) last = suitOf(hist[i]);
    if (i + 4 > histLen) break;
    for (int k = 0; k < 4; k++) t.trick[k] = hist[i + k];
    lead = (lead + trickWinIdx(t)) & 3;
  }
  return last;
}

// The style's habit as a set of legal cards to choose from, or 0 when no habit applies.
static u64 habitCards(int seat, u64 L) {
  int id = styles[seat].id, tr = G.trump;
  u64 trumps = tr >= 0 ? suitMask(tr) : 0, h = G.hand[seat];
  bool leading = G.trickLen == 0;
  if (id == 1 && leading) { // Bold bidder: run the long suit
    int bs = -1, bl = 0, bh = 0;
    for (int s = 3; s >= 0; s--) {
      if (s == tr) continue;
      u64 m = h & suitMask(s);
      int len = popc(m), hi = 0;
      for (u64 x = m; x; x &= x - 1) if (rankOf(lowestBit(x)) >= 9) hi++;
      if (len > bl || (len == bl && len && hi > bh)) { bs = s; bl = len; bh = hi; }
    }
    return bs >= 0 ? L & suitMask(bs) : 0;
  }
  if (id == 2) return L & trumps ? L & ~trumps : 0; // Cautious: save trumps
  if (id == 3) { // Partner's backer
    int p = (seat + 2) & 3;
    if (!leading) {
      if (((G.leader + trickWinIdx(G)) & 3) != p) return 0;
      u64 under = 0;
      for (u64 m = L; m; m &= m - 1) if (!beatsTrick(G, lowestBit(m))) under |= bit(lowestBit(m));
      return under; // never overtake a winning partner
    }
    int s = partnerLastLed(seat);
    return s >= 0 && s != tr ? L & suitMask(s) : 0; // lead the partner's suit
  }
  if (id == 4 && leading && tr >= 0 && highBidder >= 0 && (highBidder & 1) != (seat & 1) && (h & trumps)) { // Spoiler: draw trumps
    u64 outside = trumps & ~G.played & ~h;
    int o1 = (seat + 1) & 3, o2 = (seat + 3) & 3;
    bool oppsVoid = (G.voids[o1] & trumps) && (G.voids[o2] & trumps);
    return outside && !oppsVoid ? L & trumps : 0;
  }
  return 0;
}

// After the search (U[i] summed over sims), the style may play its habit card instead of the best one.
static int cardHabit(int seat, int n, int best, int sims) {
  if (!styles[seat].id) return best;
  u64 set = habitCards(seat, legalMask(G, seat));
  int prop = -1;
  for (int i = 0; i < n; i++) if ((set & bit(moveList[i])) && (prop < 0 || U[i] > U[prop])) prop = i;
  if (prop < 0 || prop == best) return best;
  float tol = styles[seat].cardTol, rate = styles[seat].rate;
  moodDials(seat, tol, rate);
  if (rate <= 0 || (U[best] - U[prop]) / (float)sims > tol || rndF() >= rate) return best; // rate 0 draws nothing, as Steady
  habitN[seat]++;
  return prop;
}
```

Bold's tie order matches the test: scanning suits from 3 down to 0 with strict `>` keeps the higher suit number on equal length and high cards.

In `ai_move`, replace `return moveList[best];` with `return moveList[cardHabit(seat, n, best, P.sims)];`. `analyze` is unchanged.

Check that `U` and `moveList` are file-level arrays (they are used by `ai_move` and `analyze`); `cardHabit` must be placed after their declarations.

- [ ] **Step 4: Run it to see it pass**

Run: `sh scripts/build.sh && node tests/tarneeb_styles.js`
Expected: `tarneeb styles: card habits ok` with every count at least 10.

- [ ] **Step 5: Commit**

```bash
git add src/tarneeb.cpp tests/tarneeb_styles.js
git commit -m "Add the Tarneeb card habits"
```

### Task 3: Bid habits, mood and the coach check

**Files:**
- Modify: `src/tarneeb.cpp` (`evBidAll`, `evBid`, `ai_bid`)
- Test: `tests/tarneeb_styles.js`

**Interfaces:**
- Consumes: `styles`, `habitN`, `moodDials`.
- Produces: `static int bidSims(const Persona& P)`, `static int bidHabit(int seat, const int* packs, const float* vals, int n, int best, float div)`, `static int easyPick(int seat, const float* est, const int* minB, float margin, bool needSpare)`.

- [ ] **Step 1: Write the failing tests** (append)

```js
// Bid habits at Normal's bidding (mode 7), forced on.
let bidChecks = { bold: 0, cautious: 0, backer: 0, spoiler: 0 };
for (let k = 0; k < 40; k++) {
  for (const style of [1, 2, 3, 4]) {
    playHand(7300 + k, style, { limit: k % 2, onBid: ({ s, x, legal, highBidder, partnerBid }) => {
      if (s === 0) return;
      if (style === 1) { const top = legal.length ? Math.max(...legal.map(p => p >> 2)) : 0; assert.strictEqual(x >> 2, top, 'Bold bids the highest'); bidChecks.bold++; }
      if (style === 2) { assert.strictEqual(x, 0, 'Cautious passes'); bidChecks.cautious++; }
      if (style === 3 && partnerBid > 0 && legal.length) { assert.ok(x > 0, 'Backer supports'); bidChecks.backer++; }
      if (style === 4 && highBidder >= 0 && (highBidder & 1) !== (s & 1) && legal.length) { assert.ok(x > 0, 'Spoiler outbids'); bidChecks.spoiler++; }
    } });
  }
}
for (const [k, v] of Object.entries(bidChecks)) assert.ok(v >= 10, `bid check ${k} ran (${v})`);

// Easy bidding (mode 0): Bold bids more often than Steady, Cautious less.
const bidsMade = style => { let n = 0; for (let k = 0; k < 150; k++) playHand(7500 + k, style, { mode: 0, sims: 10, tol: 0, rate: 1, onBid: ({ s, x }) => { if (s && x) n++; } }); return n; };
const nSteady = bidsMade(0), nBold = bidsMade(1), nCautious = bidsMade(2);
assert.ok(nBold > nSteady && nCautious < nSteady, `Easy bids: bold ${nBold}, steady ${nSteady}, cautious ${nCautious}`);

// Mood: near the end (34 of 41), habits show less than at 0 to 0.
const habits = totals => { let n = 0; for (let k = 0; k < 30; k++) { playHand(7700 + k, 1, { tol: 1, rate: 0.8, totals }); for (let s = 1; s < 4; s++) n += W.habit_count(s); } return n; };
const hEarly = habits([0, 0]), hLate = habits([34, 34]);
assert.ok(hLate < hEarly, `mood: ${hLate} habits near the end against ${hEarly}`);

// The coach is the same whatever the bots' styles: at seat 0's first bid, bid_analyze gives the same list.
for (let k = 0; k < 6; k++) {
  W.init(7900 + k); W.set_options(0, 1, k % 2); W.set_target(41); W.set_totals(0, 0);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 20, 0); W.set_bidding(s, 7); }
  W.start_hand(k % 4);
  while (W.bid_turn() !== 0) { const s = W.bid_turn(), x = W.ai_bid(s); W.make_bid(s, x >> 2, x & 3); }
  W.save_state(5);
  const a = out(3 * W.bid_analyze(0));
  for (let style = 1; style <= 4; style++) {
    W.load_state(5);
    for (let q = 1; q < 4; q++) W.set_style(q, style);
    assert.deepStrictEqual(out(3 * W.bid_analyze(0)), a, 'coach unchanged by styles');
  }
}
console.log('tarneeb styles: bid habits, mood and coach ok', JSON.stringify(bidChecks), `easy bids ${nBold}/${nSteady}/${nCautious}, habits ${hEarly} then ${hLate}`);
```

- [ ] **Step 2: Run it to see it fail**

Run: `sh scripts/build.sh && node tests/tarneeb_styles.js`
Expected: FAIL on `Bold bids the highest`.

- [ ] **Step 3: Implement**

Add before `evBidAll`:

```cpp
static int bidSims(const Persona& P) { return P.sims / 4 < 60 ? 60 : P.sims / 4; }
```

In `evBidAll`, replace `int sims = P.sims / 4 < 60 ? 60 : P.sims / 4;` with `int sims = bidSims(P);` and keep the comment above it.

Add after `evBidAll`:

```cpp
// After the bid search: the style may take its favourite action when within the bid tolerance of the best.
// vals are sums over div worlds; index 0 is pass.
static int bidHabit(int seat, const int* packs, const float* vals, int n, int best, float div) {
  int id = styles[seat].id;
  if (!id) return best;
  float tol = styles[seat].bidTol, rate = styles[seat].rate;
  moodDials(seat, tol, rate);
  float lim = vals[best] - tol * div;
  int prop = -1;
  if (id == 1) { // Bold bidder: the highest bid within tolerance
    for (int i = 0; i < n; i++)
      if (vals[i] >= lim && (prop < 0 || (packs[i] >> 2) > (packs[prop] >> 2) || ((packs[i] >> 2) == (packs[prop] >> 2) && vals[i] > vals[prop]))) prop = i;
  } else if (id == 2) { // Cautious: pass, else the lowest bid within tolerance
    if (vals[0] >= lim) prop = 0;
    else for (int i = 1; i < n; i++)
      if (vals[i] >= lim && (prop < 0 || (packs[i] >> 2) < (packs[prop] >> 2) || ((packs[i] >> 2) == (packs[prop] >> 2) && vals[i] > vals[prop]))) prop = i;
  } else if ((id == 3 && bidOf[(seat + 2) & 3] > 0) || (id == 4 && highBidder >= 0 && (highBidder & 1) != (seat & 1))) {
    for (int i = 1; i < n; i++) if (prop < 0 || vals[i] > vals[prop]) prop = i; // the best bid, not a pass
  }
  if (prop < 0 || prop == best || vals[prop] < lim || rate <= 0 || rndF() >= rate) return best;
  habitN[seat]++;
  return prop;
}
```

Change `evBid`:

```cpp
static int evBid(int seat) {
  int packs[60], n; float vals[60], makes[60];
  n = evBidAll(seat, packs, vals, makes, 0);
  int best = 0;
  for (int i = 1; i < n; i++) if (vals[i] > vals[best]) best = i;
  return packs[bidHabit(seat, packs, vals, n, best, (float)bidSims(personas[seat]))];
}
```

`bid_analyze` calls `evBidAll` directly, so the coach is unaffected.

Replace the mode 0 part of `ai_bid` (after `if (P.mode & 2) return evBid(seat);`) with:

```cpp
  int sims = P.sims / 4 < 8 ? 8 : P.sims / 4;
  float margin = P.noise >= 0.15f ? 0.f : 0.5f; // Easy bids its estimate and so overbids; 1 trick threw in a quarter of deals
  float est[4]; int minB[4];
  for (int s = 0; s < 4; s++) {
    int len = popc(G.hand[seat] & suitMask(s));
    minB[s] = highBid + 1 < 7 ? 7 : highBid + 1;
    if (optSuitLimit && minB[s] <= len) minB[s] = len + 1;
    est[s] = minB[s] > 13 ? -1 : estimateTricks(seat, s, sims);
  }
  int pick = easyPick(seat, est, minB, margin, true);
  int id = styles[seat].id;
  bool oppHigh = highBidder >= 0 && (highBidder & 1) != (seat & 1);
  if (!id || (id == 4 && !oppHigh)) return pick;
  int alt = id == 1 ? easyPick(seat, est, minB, margin - 0.5f, true)   // Bold bidder: half a trick short is enough
          : id == 2 ? easyPick(seat, est, minB, margin + 0.5f, true)   // Cautious: half a trick to spare
          : id == 3 ? easyPick(seat, est, minB, margin, false)         // Partner's backer: raises without the spare trick
          : easyPick(seat, est, minB, margin - 1.f, true);             // Spoiler: outbids an opponent a trick short
  if (alt == pick) return pick;
  float tol = 0, rate = styles[seat].rate;
  moodDials(seat, tol, rate);
  if (rate <= 0 || rndF() >= rate) return pick;
  habitN[seat]++;
  return alt;
}
```

and add before `ai_bid`:

```cpp
// Easy bidding: the minimum bid in the suit with the best estimate, when the estimate less the margin reaches it.
static int easyPick(int seat, const float* est, const int* minB, float margin, bool needSpare) {
  int bestPack = 0;
  float bestEst = -1;
  for (int s = 0; s < 4; s++) {
    if (minB[s] > 13) continue;
    int need = (int)(est[s] - margin);
    if (needSpare && highBidder == ((seat + 2) & 3)) need -= 1; // raise a partner's bid only with a trick to spare
    if (minB[s] <= need && est[s] > bestEst) { bestEst = est[s]; bestPack = minB[s] * 4 + (optSuitLimit ? s : 0); }
  }
  return bestPack;
}
```

Estimates are computed in the same order and only for suits with a legal bid, so Steady at Easy draws the same random numbers as before.

- [ ] **Step 4: Run the tests**

Run: `sh scripts/build.sh && node tests/tarneeb_styles.js && for t in rules ai bidding shuffle review claim coach; do node tests/tarneeb_$t.js || exit 1; done`
Expected: all pass; the styles test prints its bid counts.

- [ ] **Step 5: Commit**

```bash
git add src/tarneeb.cpp tests/tarneeb_styles.js
git commit -m "Add the Tarneeb bid habits and mood"
```

### Task 4: Page, Copy hand and CI

**Files:**
- Modify: `web/tarneeb.html`, `web/tarneeb-handtext.js`, `tests/tarneeb_review.js`, `.github/workflows/deploy.yml`
- Test: `tests/tarneeb_review.js` (Copy hand round trip with and without styles)

**Interfaces:**
- Consumes: `set_style` from Task 1.
- Produces: `STYLES` (page), `S.settings.styles` and `S.rules.styles` (`[null, key, key, key]`), handText field `styles` (array of 3 keys).

- [ ] **Step 1: Write the failing test** (in `tests/tarneeb_review.js`, Copy hand block)

Add `styles: ['steady', 'bold', 'spoiler']` to `rec`, and after `assert.deepStrictEqual(p, rec);` add:

```js
    assert.ok(text.split('\n')[0].includes(' styles=steady,bold,spoiler'));
    const old = parseHandText(text.replace(' styles=steady,bold,spoiler', ''));
    assert.deepStrictEqual(old.styles, ['steady', 'steady', 'steady'], 'older text reads as all Steady');
```

- [ ] **Step 2: Run it to see it fail**

Run: `node tests/tarneeb_review.js`
Expected: FAIL in the deepStrictEqual (no styles parsed).

- [ ] **Step 3: Implement**

`web/tarneeb-handtext.js`: in `handText`, after `` ` level=${r.level}` `` part, write the styles when present: change the first line's template to end with `` ` dealer=${r.dealer}` + (r.styles ? ` styles=${r.styles.join(',')}` : '') ``. In `parseHandText`, add to the result `styles: kv.styles ? kv.styles.split(',') : ['steady', 'steady', 'steady'],`.

`web/tarneeb.html`:

1. After `LEVELS`:

```js
// Bot styles: habits the bot plays when nearly as good as its best choice (engine ids in set_style).
const STYLES = {
  steady: { id: 0, label: 'Steady', desc: 'Plays the best card and bid it finds.' },
  bold: { id: 1, label: 'Bold bidder', desc: 'Bids high when it\'s close, and runs its long suit.' },
  cautious: { id: 2, label: 'Cautious', desc: 'Passes or bids low when it\'s close, and saves its trumps.' },
  backer: { id: 3, label: 'Partner\'s backer', desc: 'Supports its partner\'s bids, never overtakes its partner, and leads its partner\'s suit.' },
  spoiler: { id: 4, label: 'Spoiler', desc: 'Pushes the opponents\' bids up, and draws trumps against their contracts.' },
};
```

2. `S.settings` default gains `styles: [null, 'steady', 'steady', 'steady']`; `loadSettings` keeps a valid array: after the `Object.assign`, `if (!Array.isArray(S.settings.styles) || S.settings.styles.length !== 4) S.settings.styles = [null, 'steady', 'steady', 'steady'];`.

3. `newGame`: `S.rules = { difficulty, scoring, kaboot, suitLimit, target, shuffle, styles: S.settings.styles.slice() };` (destructure as now).

4. `pushEngineSettings`, after the `set_bidding` loop: `for (let s = 1; s < 4; s++) await call('set_style', s, (STYLES[st.styles[s]] || STYLES.steady).id);` and `await call('set_style', 0, 0);`.

5. Settings form, in the Computer players fieldset after Strength:

```html
      <div class="row"><span style="min-width:110px">Rami (right)</span><select name="style1"></select></div>
      <small class="hint" id="styleDesc1"></small>
      <div class="row"><span style="min-width:110px">Nada (partner)</span><select name="style2"></select></div>
      <small class="hint" id="styleDesc2"></small>
      <div class="row"><span style="min-width:110px">Ziad (left)</span><select name="style3"></select></div>
      <small class="hint" id="styleDesc3"></small>
```

6. `openSettings`, before `showModal`:

```js
  for (let s = 1; s < 4; s++) {
    const sel = f['style' + s];
    sel.innerHTML = Object.entries(STYLES).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
    sel.value = STYLES[st.styles[s]] ? st.styles[s] : 'steady';
    const desc = () => { $('styleDesc' + s).textContent = STYLES[sel.value].desc; };
    sel.onchange = desc;
    desc();
  }
```

7. The settings `close` handler adds `styles: [null, f.style1.value, f.style2.value, f.style3.value],` to the `Object.assign`.

8. Seat names: in the seat render, after `${NAMES[s]}`, add for bots whose style is not Steady `<span class="style-tag">${label}</span>` where `label = s && S.rules && S.rules.styles[s] !== 'steady' ? (STYLES[S.rules.styles[s]] || STYLES.steady).label : ''` (render nothing when empty). CSS: `.seat .style-tag { font-size: 11px; color: var(--muted); margin-left: 4px; }`.

9. `handTextNow`: add `styles: (S.rules.styles || [null, 'steady', 'steady', 'steady']).slice(1),` to the object.

10. `.github/workflows/deploy.yml`: add `node tests/tarneeb_styles.js` after `node tests/tarneeb_coach.js`.

- [ ] **Step 4: Run the tests**

Run: `sh scripts/build.sh && node tests/tarneeb_review.js && node tests/tarneeb_styles.js`
Expected: both pass.

- [ ] **Step 5: Browser check**

Start the `leekha` preview (port 8765), clear service workers and caches, open `/tarneeb.html`:
- Settings show three style pickers with descriptions that change with the selection, at phone (375 wide) and desktop widths.
- Pick Bold bidder, Cautious and Spoiler, apply: a new game starts and the seat names show the style tags (none for Steady).
- Play a few hands at Normal: no console errors; Copy hand's first line ends with `styles=bold,cautious,spoiler`.
- Change a style while a bot is thinking: the message says a new game starts after this move.

- [ ] **Step 6: Commit**

```bash
git add web/tarneeb.html web/tarneeb-handtext.js tests/tarneeb_review.js .github/workflows/deploy.yml
git commit -m "Add Tarneeb bot style pickers, seat tags and styles in Copy hand"
```

### Task 5: Measure, tune and document

**Files:**
- Modify: `scripts/tarneeb_match.js`, possibly `src/tarneeb.cpp` (`STYLE_DIALS`), `CLAUDE.md`

**Interfaces:**
- Consumes: `set_style`, `set_style_dials`, `habit_count`.

- [ ] **Step 1: Style option in the match script**

Add a 9th argument `style` (0 to 4, default 0) and optional `STYLE_DIALS` override through environment variables `TOL`, `BTOL`, `RATE`. After the persona loop in `playGame`:

```js
    for (let s = 0; s < 4; s++) if (s % 2 === cTeam && style) { W.set_style(s, style); if (dials) W.set_style_dials(s, ...dials); }
```

with `const style = Number(process.argv[9] || 0), dials = process.env.TOL ? [Number(process.env.TOL), Number(process.env.BTOL), Number(process.env.RATE)] : null;`. After every hand, thrown in or played out (just before `if (W.get_phase() === 4) continue;`), add `habits += W.habit_count(cTeam) + W.habit_count(cTeam + 2); botHands += 2;` (counts reset with `init` each hand). Report `, habits ${(habits / botHands).toFixed(2)} per bot per hand` when `style` is set. Update the usage comment.

Check that style 0 gives the same output as before: `node scripts/tarneeb_match.js normal 20 7 7` reports exactly 50.0% (self-play pairs split evenly).

- [ ] **Step 2: Measure each style**

Run, in the background, for style 1 to 4: `node scripts/tarneeb_match.js normal 300 7 7 41 0 0 <style>`.
Record win rate with interval and habits per bot per hand.

- [ ] **Step 3: Tune once**

For a style under 35% wins: lower its card and bid tolerances by half and rerun. For a style under 0.5 habits per bot per hand: raise its tolerances by half (and rate to 1) and rerun, unless that drops it under 35%; if no setting satisfies both, keep the visible one over 35% if any, else drop the habit and record why. Update `STYLE_DIALS` and the Global Constraints values in CLAUDE.md, rebuild, rerun `node tests/tarneeb_styles.js`.

- [ ] **Step 4: Document**

In `CLAUDE.md`'s Tarneeb section, replace "Not yet: personalities." with a Styles paragraph: ids, habits per style, dials, mood, the measured table (wins and habits per hand), exports `set_style`, `set_style_dials`, `get_style`, `habit_count` added to the export list, and `tests/tarneeb_styles.js` added to the test list.

- [ ] **Step 5: Commit**

```bash
git add scripts/tarneeb_match.js src/tarneeb.cpp CLAUDE.md
git commit -m "Measure and tune the Tarneeb bot styles"
```
