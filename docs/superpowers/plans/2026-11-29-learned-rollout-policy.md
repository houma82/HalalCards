# Learned Rollout Policy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A playout policy whose card scores are a weighted sum of features, with weights fitted to the search's own choices, adopted only if it wins in the tournament.

**Architecture:** The engine gains a feature function (one seat's view: its hand plus public information), a learned policy that scores legal cards with weights from a generated header, and exports to read features and switch policies. A data script records the search's scores for every card at every decision in self-play; a training script fits softmax regression per situation (lead, follow, discard) and writes the header. The harness can switch policy per side, so one build compares both.

**Tech Stack:** C++17 freestanding engine (wasm32), Node 20 built-ins only.

**Spec:** `docs/superpowers/specs/2026-11-29-learned-rollout-policy-design.md`

## Global Constraints

- No new packages; numpy is not available. Node built-ins only.
- Features may read only `st.hand[p]` (the playing seat), `st.played`, `st.trick`, `st.trickLen`, `st.leader`, `st.excl`, `st.pts`, `st.tricksDone` and `g_opts`. Never other seats' hands.
- `NF = 32` features; three weight sets: 0 lead, 1 follow suit, 2 discard.
- The learned policy keeps the hand-written policy's 1-in-16 random move.
- Default `policyKind` stays 0 (hand-written) until the learned policy wins its SPRT and confirm run.
- Data: Normal strength (play 300 samples, no random moves; passing 1500 samples), partnership, all optional rules.
- Adoption rule: SPRT accept (H1 +0.25), then 10000 confirm deals with the whole interval above 0, as for every change so far.
- Plain English, no em or en dashes, in code comments and docs.

## Review Focus

1. A feature that silently reads another seat's hand would make the policy cheat inside playouts: the blind-feature test must cover every situation (lead, follow, discard, last to play).
2. Training on degenerate decisions (all cards scored equal) must not produce NaN weights.
3. A header with the wrong array shape must fail the build, not run with garbage.
4. The harness must refuse `policy=` for an engine without `set_policy`, as it does for `--independent-rng`.
5. A stale build cache after editing `policy_weights.h` would test old weights: the cache key must cover all of `src/`.

---

### Task 1: Engine features, learned policy and exports

**Files:**
- Modify: `src/leekha.cpp` (new section before `policyMove`; first line of `policyMove`; exports)
- Create: `src/policy_weights.h`
- Test: `tests/policy_features.js`

**Interfaces:**
- Produces exports: `set_policy(kind)`, `feat_count() -> 32`, `feat_ptr() -> address of float[32]`, `card_features(seat, card) -> situation (0, 1, 2)` (fills the float buffer, from the live game `G`), `card_features_blind(seat, card)` (same with other hands zeroed), `policy_pick(seat) -> card`.
- Produces header format: `static const float POLICY_W[3][32] = { {...}, {...}, {...} };`

- [ ] **Step 1: Write the failing test**

File: `tests/policy_features.js`
```js
// The learned policy's features must depend only on the playing seat's hand and public
// information: computed with every other hand hidden, they must not change.
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'leekha.wasm'))), {}).exports;
const OUT = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 128).slice(0, n));
const NF = W.feat_count();
const feats = () => Array.from(new Float32Array(W.memory.buffer, W.feat_ptr(), NF));
let checks = 0, fails = 0;
const seen = new Set();
W.init(321); W.set_solver(0, 200);
for (let g = 0; g < 40; g++) {
  W.set_options(g % 2 ? 0 : 1, 1, 1, 1); W.set_totals(0, 0, 0, 0); W.start_hand(g % 4);
  for (let s = 0; s < 4; s++) W.set_persona(s, 40, 0.1, 1, 1, 0.5, 0);
  W.apply_passes(...[0, 1, 2, 3].map(s => W.ai_pass(s)));
  while (W.get_tricks_done() < 13) {
    const p = W.get_turn();
    for (const c of OUT(W.legal_list(p))) {
      const sit = W.card_features(p, c); const a = feats();
      const sitB = W.card_features_blind(p, c); const b = feats();
      checks++;
      seen.add(`${sit}:${W.get_trick_len()}`);
      if (sit !== sitB || a.some((x, i) => x !== b[i]) || a.some(x => !Number.isFinite(x))) { fails++; if (fails < 4) console.log('differs', g, p, c, a, b); }
    }
    W.play(W.ai_move(p));
  }
}
// Every situation and trick position was covered: leads (0:0), follows and discards at seats 2 to 4.
for (const k of ['0:0', '1:1', '1:2', '1:3', '2:1', '2:2', '2:3']) if (!seen.has(k)) { fails++; console.log('situation not covered', k); }
if (NF !== 32) { fails++; console.log('feature count', NF); }
const pick = W.policy_pick(W.get_turn());
console.log({ checks, fails, NF, pickIsNumber: Number.isInteger(pick) });
process.exitCode = fails ? 1 : 0;
```

- [ ] **Step 2: Run it to verify it fails**

Run: `sh scripts/build.sh && node tests/policy_features.js`
Expected: FAIL with `W.feat_count is not a function`

- [ ] **Step 3: Create the initial header**

File: `src/policy_weights.h`
```c
// Weights of the learned playout policy, written by scripts/policy_train.js. Do not edit by hand.
// Rows: 0 lead, 1 follow suit, 2 discard. Columns: the features in cardFeatures, in order.
// Initial placeholder: all zero (the learned policy is off by default).
static const float POLICY_W[3][32] = {
  {0}, {0}, {0},
};
```

- [ ] **Step 4: Add the engine code**

In `src/leekha.cpp`, insert before `// ---------- Rollout policy (fast heuristic) ----------`:

```cpp
// ---------- Learned playout policy ----------
// Each legal card gets a score: a weighted sum of features seen from the playing seat (its own hand
// plus public information only). The weights are fitted by scripts/policy_train.js to the search's
// own choices and live in policy_weights.h. policyKind 0 keeps the hand-written rules below.
static const int NF = 32;
#include "policy_weights.h"
static_assert(sizeof(POLICY_W) == sizeof(float) * 3 * NF, "policy_weights.h has the wrong shape");
static int policyKind = 0;
static float FEAT[NF];

static int situationOf(const State& st, int p) {  // 0 lead, 1 follow suit, 2 discard
  if (st.trickLen == 0) return 0;
  return (legalMask(st, p) & suitMask(suitOf(st.trick[0]))) ? 1 : 2;
}
static inline bool voidIn(const State& st, int o, int s) { return (st.excl[o] & suitMask(s)) == suitMask(s); }

static void cardFeatures(const State& st, int p, int c, float* f) {
  int s = suitOf(c), r = rankOf(c);
  u64 mine = st.hand[p], unseen = ALL & ~st.played & ~mine;
  u64 su = unseen & suitMask(s), mySuit = mine & suitMask(s);
  int lo = popc(su & belowMask(c)), hi = popc(su) - lo;
  int partner = (p + 2) & 3, next = (p + 1) & 3, prev = (p + 3) & 3;
  int trickPts = 0;
  for (int i = 0; i < st.trickLen; i++) trickPts += cardPts(st.trick[i]);
  bool beats = false, partnerWin = false, partnerPlayed = false;
  int win = -1;
  if (st.trickLen > 0) {
    int wi = trickWinIdx(st);
    win = st.trick[wi];
    beats = s == suitOf(st.trick[0]) && r > rankOf(win);
    partnerWin = g_opts.partnership && ((st.leader + wi) & 3) == partner;
    for (int i = 0; i < st.trickLen; i++) if (((st.leader + i) & 3) == partner) partnerPlayed = true;
  }
  int led = st.trickLen ? suitOf(st.trick[0]) : s;
  int top = (st.trickLen == 0 || beats) ? c : win;
  bool overtake = st.trickLen < 3 && (unseen & suitMask(led) & ~belowMask(top) & ~bit(top)) != 0;
  bool qsOut = (unseen & bit(QS)) != 0, tdOut = (unseen & bit(TD)) != 0;
  int heartsUnseen = popc(unseen & suitMask(3));
  int pointsOut = s == 3 ? heartsUnseen : s == 2 ? 13 * qsOut : s == 1 ? 10 * tdOut : 0;
  int team = st.pts[p] + (g_opts.partnership ? st.pts[partner] : 0);
  int opp = st.pts[0] + st.pts[1] + st.pts[2] + st.pts[3] - team;
  int i = 0;
  f[i++] = 1.0f;                                   // 0 bias
  f[i++] = r / 12.0f;                              // 1 rank
  f[i++] = lo / 12.0f;                             // 2 unseen lower cards in the suit
  f[i++] = hi / 12.0f;                             // 3 unseen higher cards in the suit
  f[i++] = popc(mySuit) / 13.0f;                   // 4 cards I hold in the suit
  f[i++] = pointsOut / 13.0f;                      // 5 points of this suit still unseen
  f[i++] = (bit(c) & LEEKHAS) ? 1.0f : 0.0f;       // 6 is a leekha
  f[i++] = cardPts(c) / 13.0f;                     // 7 points on this card
  f[i++] = beats;                                  // 8 beats the current winner
  f[i++] = st.trickLen / 3.0f;                     // 9 position in the trick
  f[i++] = trickPts / 13.0f;                       // 10 points already in the trick
  f[i++] = partnerWin;                             // 11 partner is winning the trick
  f[i++] = overtake;                               // 12 a later player could still take it
  f[i++] = g_opts.partnership && voidIn(st, partner, s);  // 13 partner shown void in this suit
  f[i++] = voidIn(st, next, s);                    // 14 next seat shown void
  f[i++] = voidIn(st, prev, s);                    // 15 previous seat shown void
  f[i++] = (s == 2 && c != QS && (mine & bit(QS))) || (s == 1 && c != TD && (mine & bit(TD)));  // 16 I hold this suit's leekha
  f[i++] = (s == 2 && qsOut) || (s == 1 && tdOut); // 17 this suit's leekha is unseen
  f[i++] = (13 - st.tricksDone) / 13.0f;           // 18 tricks left
  f[i++] = team / 36.0f;                           // 19 my team's points this hand
  f[i++] = opp / 36.0f;                            // 20 the opponents' points this hand
  f[i++] = s == 2 && r > rankOf(QS) && qsOut;      // 21 spade above the unseen queen
  f[i++] = s == 1 && r > rankOf(TD) && tdOut;      // 22 diamond above the unseen ten
  f[i++] = s == 3;                                 // 23 heart
  f[i++] = st.trickLen == 0 && su && hi == 0;      // 24 a lead nobody can beat
  f[i++] = su == 0;                                // 25 nobody else has the suit
  f[i++] = (st.trickLen == 0 || beats) && trickPts > 0;  // 26 takes the points now on the table
  f[i++] = st.trickLen == 3;                       // 27 last to play
  f[i++] = (mySuit & belowMask(c)) == 0;           // 28 my lowest in the suit
  f[i++] = (mySuit & ~belowMask(c) & ~bit(c)) == 0;  // 29 my highest in the suit
  f[i++] = (13 - heartsUnseen - popc(mine & suitMask(3))) / 13.0f;  // 30 hearts already played
  f[i++] = partnerPlayed;                          // 31 partner already played to this trick
}

static int learnedPolicy(const State& st, int p) {
  u64 L = legalMask(st, p);
  if (popc(L) == 1) return lowestBit(L);
  if ((rnd() & 15) == 0) return randomFromMask(L);
  const float* w = POLICY_W[situationOf(st, p)];
  float f[NF];
  int best = -1;
  float bestScore = 0;
  for (u64 m = L; m; m &= m - 1) {
    int c = lowestBit(m);
    cardFeatures(st, p, c, f);
    float sc = 0;
    for (int i = 0; i < NF; i++) sc += w[i] * f[i];
    if (best < 0 || sc > bestScore) { best = c; bestScore = sc; }
  }
  return best;
}

```

As the first statement of `policyMove`, before `u64 L = legalMask(st, p);`:
```cpp
  if (policyKind == 1) return learnedPolicy(st, p);
```

In the exports section, after `EXPORT(set_solver)`:
```cpp
EXPORT(set_policy) void set_policy(int kind) { policyKind = kind ? 1 : 0; }
EXPORT(feat_count) int feat_count() { return NF; }
EXPORT(feat_ptr) int feat_ptr() { return (int)(unsigned long)FEAT; }
// Features of a card for `seat` in the game in play; returns the situation (0 lead, 1 follow, 2 discard).
EXPORT(card_features) int card_features(int seat, int card) {
  cardFeatures(G, seat & 3, card, FEAT);
  return situationOf(G, seat & 3);
}
// The same with every other hand hidden. Tests use it to prove the features don't peek.
EXPORT(card_features_blind) int card_features_blind(int seat, int card) {
  State b = G;
  for (int s = 0; s < 4; s++) if (s != (seat & 3)) b.hand[s] = 0;
  cardFeatures(b, seat & 3, card, FEAT);
  return situationOf(b, seat & 3);
}
// The card the current playout policy would choose for `seat` now.
EXPORT(policy_pick) int policy_pick(int seat) { return policyMove(G, seat & 3); }
```

- [ ] **Step 5: Run the tests**

Run: `sh scripts/build.sh && node tests/policy_features.js && node tests/rules_crosscheck.js | grep -E "mismatches|teamPts" && node tests/save_restore.js`
Expected: policy features `fails: 0, NF: 32`; rules crosscheck `mismatches: 0` and unchanged `teamPts` (policyKind 0 is untouched); save_restore `fails: 0`.

- [ ] **Step 6: Commit**

```bash
git add src/leekha.cpp src/policy_weights.h tests/policy_features.js
git commit -m "Add features and a switchable learned playout policy to the engine"
```

### Task 2: Harness support

**Files:**
- Modify: `scripts/tournament.js` (OPT_KEYS, engine checks, working-tree cache key)
- Modify: `scripts/tournament-worker.js` (apply `policy`)
- Test: `tests/tournament_runs.js`

**Interfaces:**
- Consumes: `set_policy` export (Task 1).
- Produces: side option `policy=0|1`.

- [ ] **Step 1: Write the failing test**

Append before the "Option errors" block in `tests/tournament_runs.js`:
```js
  // The policy switch: policy=1 runs on an engine that has it; the record keeps it in cfg.
  const jp = path.join(tmp, 'p.json');
  const pr = run('--base-wasm', WASM, '--cand-wasm', WASM, '--cand-opts', 'policy=1', '--deals', '4', '--threads', '2', '--json', jp);
  assert.strictEqual(pr.status, 0, pr.stderr);
  assert.strictEqual(JSON.parse(fs.readFileSync(jp)).cand.cfg.policy, 1);
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node tests/tournament_runs.js`
Expected: FAIL, exit 2 with `bad option "policy=1"`

- [ ] **Step 3: Implement**

In `scripts/tournament.js`: `const OPT_KEYS = ['sims', 'noise', 'passSims', 'solver', 'ws', 'wp', 'wo', 'risk', 'policy'];`

After the `--independent-rng` export check in `main`, add:
```js
    if (e.cfg.policy !== undefined && !WebAssembly.Module.exports(new WebAssembly.Module(fs.readFileSync(e.file))).some(x => x.name === 'set_policy'))
      throw new UsageError(`policy= needs an engine with set_policy, which ${e.label} predates`);
```

Replace the working-tree hash in `workingEngine` so it covers all of `src/`:
```js
  const h = crypto.createHash('sha1');
  const srcFiles = fs.readdirSync(path.join(ROOT, 'src')).sort().map(f => path.join('src', f));
  for (const f of [...srcFiles, 'scripts/build.sh']) h.update(f).update(fs.readFileSync(path.join(ROOT, f)));
```

In `scripts/tournament-worker.js`, after `W.set_solver(cfg[side].solver, 200);`:
```js
    if (cfg[side].policy !== undefined) W.set_policy(cfg[side].policy);
```

- [ ] **Step 4: Run the tests**

Run: `node tests/tournament_runs.js && node tests/tournament_stats.js`
Expected: both pass.

- [ ] **Step 5: Commit**

```bash
git add scripts/tournament.js scripts/tournament-worker.js tests/tournament_runs.js
git commit -m "Let the tournament switch playout policy per side"
```

### Task 3: Training data from self-play

**Files:**
- Create: `scripts/policy_data.js`

**Interfaces:**
- Consumes: `analyze`, `legal_list`, `card_features`, `feat_ptr`, `feat_count`, `policy_pick`, `set_policy` (Task 1).
- Produces: NDJSON, one decision per line: `{"h": hand, "sit": 0|1|2, "pick": handWrittenPolicyCard, "cards": [{"c": card, "s": searchScorePoints, "f": [32 numbers]}]}`.

- [ ] **Step 1: Write the script**

File: `scripts/policy_data.js`
```js
// Training data for the learned playout policy. Self-play at Normal (play 300 samples, no random
// moves; passing 1500 samples). At every decision with two or more legal cards, the search scores
// every card (analyze), and each card's features are recorded with its score; the bot then plays
// the search's best card. Writes one JSON object per line.
// Usage: node scripts/policy_data.js --hands N --out file [--policy 0|1] [--seed S] [--threads N] [--wasm file]
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (!isMainThread) {
  const W = new WebAssembly.Instance(new WebAssembly.Module(workerData.wasm), {}).exports;
  const OUT = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 128).slice(0, n));
  const NF = W.feat_count();
  const feats = () => Array.from(new Float32Array(W.memory.buffer, W.feat_ptr(), NF), x => Math.round(x * 1000) / 1000);
  parentPort.on('message', ({ hands }) => {
    const lines = [];
    for (const h of hands) {
      W.init((workerData.seed * 7919 + h * 104729 + 1) >>> 0);
      W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_policy(workerData.policy); W.set_totals(0, 0, 0, 0);
      W.start_hand(h % 4);
      for (let s = 0; s < 4; s++) W.set_persona(s, 1500, 0, 1, 1, 0.5, 0);
      const packs = [0, 1, 2, 3].map(s => W.ai_pass(s));
      for (let s = 0; s < 4; s++) W.set_persona(s, 300, 0, 1, 1, 0.5, 0);
      W.apply_passes(...packs);
      while (W.get_tricks_done() < 13) {
        const p = W.get_turn();
        const legal = OUT(W.legal_list(p));
        let card = legal[0];
        if (legal.length > 1) {
          W.set_policy(0); const pick = W.policy_pick(p); W.set_policy(workerData.policy);
          const pairs = OUT(2 * W.analyze(p, 300));
          const cards = [];
          let best = -Infinity;
          for (let i = 0; i < pairs.length; i += 2) {
            const c = pairs[i], s = pairs[i + 1] / 100;
            const sit = W.card_features(p, c);
            cards.push({ c, s, f: feats(), sit });
            if (s > best || (s === best && c < card)) { best = s; card = c; }
          }
          lines.push(JSON.stringify({ h, sit: cards[0].sit, pick, cards: cards.map(({ c, s, f }) => ({ c, s, f })) }));
        }
        W.play(card);
      }
    }
    parentPort.postMessage({ lines, n: hands.length });
  });
} else {
  const args = process.argv.slice(2);
  const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
  const nHands = Number(opt('--hands', 3000)), out = opt('--out', null);
  if (!out) { console.error('--out <file> is required'); process.exit(2); }
  const threads = Number(opt('--threads', Math.max(1, os.cpus().length - 2)));
  const wasm = fs.readFileSync(opt('--wasm', path.join(__dirname, '..', 'web', 'leekha.wasm')));
  const policy = Number(opt('--policy', 0)), seed = Number(opt('--seed', 1));
  const fd = fs.openSync(out, 'w');
  let next = 0, done = 0, active = threads, decisions = 0;
  const t0 = Date.now();
  for (let i = 0; i < threads; i++) {
    const w = new Worker(__filename, { workerData: { wasm, policy, seed } });
    const send = () => {
      if (next >= nHands) { w.terminate(); if (--active === 0) { fs.closeSync(fd); console.log(`\n${done} hands, ${decisions} decisions written to ${out}`); } return; }
      const hands = [];
      while (hands.length < 10 && next < nHands) hands.push(next++);
      w.postMessage({ hands });
    };
    w.on('message', m => {
      if (m.lines.length) fs.writeSync(fd, m.lines.join('\n') + '\n');
      done += m.n; decisions += m.lines.length;
      process.stderr.write(`\r  ${done} of ${nHands} hands, ${Math.round((Date.now() - t0) / 1000)} s   `);
      send();
    });
    w.on('error', e => { console.error(e); process.exit(1); });
    send();
  }
}
```

- [ ] **Step 2: Small run**

Run: `node scripts/policy_data.js --hands 20 --out /tmp/pd.ndjson && head -c 400 /tmp/pd.ndjson && wc -l /tmp/pd.ndjson`
Expected: about 20 x 40 decisions; each line has `sit`, `pick` and `cards` with 32-number `f` arrays.

- [ ] **Step 3: Commit**

```bash
git add scripts/policy_data.js
git commit -m "Add training data generation for the learned playout policy"
```

### Task 4: Training

**Files:**
- Create: `scripts/policy_train.js`
- Test: `tests/policy_train.js`

**Interfaces:**
- Consumes: NDJSON from Task 3.
- Produces: `module.exports = { train(decisions, opts) -> W (3 x 32 arrays), evaluate(decisions, W) -> { n, top1, regret }, header(W, meta) -> string }`; CLI writes `src/policy_weights.h` unless `--report-only`.

- [ ] **Step 1: Write the failing test**

File: `tests/policy_train.js`
```js
// Training must recover a known policy from synthetic decisions, and survive degenerate ones.
const assert = require('assert');
const { train, evaluate, header } = require('../scripts/policy_train');
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
const NF = 32;
const truth = [0, 1, 2].map(() => Array.from({ length: NF }, () => rnd() * 4 - 2));
const make = n => Array.from({ length: n }, (_, k) => {
  const sit = k % 3;
  const cards = Array.from({ length: 2 + (k % 5) }, (_, j) => {
    const f = Array.from({ length: NF }, (_, i) => (i === 0 ? 1 : rnd() < 0.5 ? rnd() : 0));
    return { c: j, f, s: f.reduce((a, x, i) => a + x * truth[sit][i], 0) };
  });
  return { h: k, sit, pick: 0, cards };
});
const W = train(make(3000), { temp: 0.25, l2: 1e-4, epochs: 300, quiet: true });
const r = evaluate(make(1000), W);
assert.ok(r.top1 > 0.9, `recovered policy agrees on only ${(r.top1 * 100).toFixed(1)}%`);
// Degenerate: every card scored the same. No NaN.
const flat = make(300).map(d => ({ ...d, cards: d.cards.map(c => ({ ...c, s: 0 })) }));
const W2 = train(flat, { temp: 0.25, l2: 1e-4, epochs: 50, quiet: true });
assert.ok(W2.flat().every(Number.isFinite), 'NaN weights on flat scores');
const hdr = header(W, { note: 'test' });
assert.match(hdr, /static const float POLICY_W\[3\]\[32\] = \{/);
assert.strictEqual((hdr.match(/-?\d[\d.e+-]*f\b/g) || []).length, 96, 'header should hold 3 x 32 weights');
console.log(`policy train: recovered ${(r.top1 * 100).toFixed(1)}% agreement; all checks passed`);
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node tests/policy_train.js`
Expected: FAIL with `Cannot find module '../scripts/policy_train'`

- [ ] **Step 3: Write the script**

File: `scripts/policy_train.js`
```js
// Fits the learned playout policy to the search's choices and writes src/policy_weights.h.
// One softmax regression per situation (0 lead, 1 follow suit, 2 discard): the model's card
// probabilities are fitted to the search's scores turned into probabilities, softmax(score / temp).
// Usage: node scripts/policy_train.js --data file [--temp 0.5] [--l2 1e-4] [--epochs 400]
//        [--out src/policy_weights.h] [--report-only]
const fs = require('fs');
const path = require('path');
const NF = 32;

function softmax(xs) {
  const m = Math.max(...xs), e = xs.map(x => Math.exp(x - m)), z = e.reduce((a, b) => a + b, 0);
  return e.map(x => x / z);
}

function train(decisions, { temp = 0.5, l2 = 1e-4, epochs = 400, lr = 0.05, quiet = false } = {}) {
  const W = [0, 1, 2].map(() => new Array(NF).fill(0));
  for (let sit = 0; sit < 3; sit++) {
    const data = decisions.filter(d => d.sit === sit).map(d => ({ F: d.cards.map(c => c.f), q: softmax(d.cards.map(c => c.s / temp)) }));
    if (!data.length) continue;
    const w = W[sit], m = new Array(NF).fill(0), v = new Array(NF).fill(0);
    for (let ep = 1; ep <= epochs; ep++) {
      const g = new Array(NF).fill(0);
      let loss = 0;
      for (const { F, q } of data) {
        const p = softmax(F.map(f => f.reduce((a, x, i) => a + x * w[i], 0)));
        for (let j = 0; j < F.length; j++) {
          const d = p[j] - q[j];
          if (q[j] > 0) loss -= q[j] * Math.log(Math.max(p[j], 1e-12));
          for (let i = 0; i < NF; i++) g[i] += d * F[j][i];
        }
      }
      for (let i = 0; i < NF; i++) {
        const gi = g[i] / data.length + l2 * w[i];
        m[i] = 0.9 * m[i] + 0.1 * gi;
        v[i] = 0.999 * v[i] + 0.001 * gi * gi;
        w[i] -= (lr * (m[i] / (1 - 0.9 ** ep))) / (Math.sqrt(v[i] / (1 - 0.999 ** ep)) + 1e-8);
      }
      if (!quiet && (ep % 100 === 0 || ep === epochs)) process.stderr.write(`  situation ${sit} epoch ${ep} loss ${(loss / data.length).toFixed(4)}\n`);
    }
  }
  return W;
}

// How often the policy picks the search's top card, and the average score it gives up (points).
function evaluate(decisions, W, pickOf = null) {
  let top1 = 0, regret = 0;
  for (const d of decisions) {
    const best = Math.max(...d.cards.map(c => c.s));
    let choice;
    if (pickOf) choice = d.cards.find(c => c.c === pickOf(d)) || d.cards[0];
    else {
      let bs = -Infinity;
      for (const c of d.cards) { const sc = c.f.reduce((a, x, i) => a + x * W[d.sit][i], 0); if (sc > bs) { bs = sc; choice = c; } }
    }
    if (choice.s === best) top1++;
    regret += best - choice.s;
  }
  return { n: decisions.length, top1: top1 / decisions.length, regret: regret / decisions.length };
}

function header(W, meta) {
  const rows = W.map(r => '  {' + r.map(x => `${x.toPrecision(6)}f`).join(', ') + '},').join('\n');
  return `// Weights of the learned playout policy, written by scripts/policy_train.js. Do not edit by hand.\n` +
    `// Rows: 0 lead, 1 follow suit, 2 discard. Columns: the features in cardFeatures, in order.\n` +
    `// ${Object.entries(meta).map(([k, v]) => `${k}: ${v}`).join(', ')}\n` +
    `static const float POLICY_W[3][32] = {\n${rows}\n};\n`;
}

module.exports = { train, evaluate, header, NF };

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
  const dataFile = opt('--data', null);
  if (!dataFile) { console.error('--data <file> is required'); process.exit(2); }
  const temp = Number(opt('--temp', 0.5)), l2 = Number(opt('--l2', 1e-4)), epochs = Number(opt('--epochs', 400));
  const out = opt('--out', path.join(__dirname, '..', 'src', 'policy_weights.h'));
  const all = fs.readFileSync(dataFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const valid = all.filter(d => d.h % 10 === 0), trainSet = all.filter(d => d.h % 10 !== 0);
  console.log(`${all.length} decisions: ${trainSet.length} for training, ${valid.length} held out (every tenth hand)`);
  const W = train(trainSet, { temp, l2, epochs });
  const names = ['lead', 'follow', 'discard'];
  for (let sit = -1; sit < 3; sit++) {
    const set = valid.filter(d => sit < 0 || d.sit === sit);
    const learned = evaluate(set, W), hand = evaluate(set, W, d => d.pick);
    console.log(`${(sit < 0 ? 'all' : names[sit]).padEnd(8)} n=${String(set.length).padStart(6)}  agrees with search: learned ${(learned.top1 * 100).toFixed(1)}%, hand-written ${(hand.top1 * 100).toFixed(1)}%;  points given up: learned ${learned.regret.toFixed(3)}, hand-written ${hand.regret.toFixed(3)}`);
  }
  if (!args.includes('--report-only')) {
    fs.writeFileSync(out, header(W, { data: path.basename(dataFile), decisions: trainSet.length, temp, l2, epochs }));
    console.log(`weights written to ${path.relative(process.cwd(), out)}`);
  }
}
```

- [ ] **Step 4: Run the tests**

Run: `node tests/policy_train.js`
Expected: `policy train: recovered 9x.x% agreement; all checks passed`

- [ ] **Step 5: Commit, add tests to CI, document**

Add `node tests/policy_features.js` and `node tests/policy_train.js` to the "Test engine" step of `.github/workflows/deploy.yml`. In `CLAUDE.md`: list the new exports (set_policy, feat_count, feat_ptr, card_features, card_features_blind, policy_pick), `src/policy_weights.h`, the two scripts, and the two tests.

```bash
git add scripts/policy_train.js tests/policy_train.js .github/workflows/deploy.yml CLAUDE.md
git commit -m "Add training for the learned playout policy"
```

### Task 5: Round 1 (runs only after the current experiments finish)

**Files:**
- Modify: `src/policy_weights.h` (generated), `src/leekha.cpp` (default `policyKind` only if adopted), `CLAUDE.md` (results)

- [ ] **Step 1: Generate data with the hand-written policy (v0)**

Run: `node scripts/policy_data.js --hands 3000 --policy 0 --out .tournament/results/policy-v0.ndjson`
Expected: about 120000 decisions.

- [ ] **Step 2: Train v1 and read the offline report**

Run: `node scripts/policy_train.js --data .tournament/results/policy-v0.ndjson`
Expected: held-out agreement and points given up for learned vs hand-written. Proceed only if learned gives up fewer points than hand-written overall; otherwise try `--temp 0.25` and `--temp 1`, keeping the best by held-out points given up, and record each in the ledger.

- [ ] **Step 3: Speed check**

Build, then time `ai_move` at Normal over 6 hands with `set_policy(0)` and `set_policy(1)` (the same script as the reading-variant timing). Expected: policy 1 at most about 3x slower. If slower, stop and report rather than trimming features unplanned.

- [ ] **Step 4: SPRT, then confirm**

Run: `node scripts/tournament.js --base-wasm web/leekha.wasm --cand-wasm web/leekha.wasm --cand-opts policy=1 --sprt --json .tournament/results/policy-v1-sprt.json`
If accepted: `node scripts/tournament.js --base-wasm web/leekha.wasm --cand-wasm web/leekha.wasm --cand-opts policy=1 --deals 10000 --set confirm --json .tournament/results/policy-v1-confirm.json`
Adopt only if the confirm interval is wholly above 0.

- [ ] **Step 5: Adopt or record**

If adopted: set `static int policyKind = 1;`, rebuild, run all tests, update `LEVELS`-independent docs in CLAUDE.md ("Bot strength experiments" and "Engine" sections), commit "Use the learned playout policy" with the numbers. Either way, record the round's numbers in CLAUDE.md and commit.

- [ ] **Step 6: Round 2 if round 1 was adopted**

Repeat Steps 1 to 4 with `--policy 1` data, training v2, comparing v2 (candidate, new header) against v1 (baseline, the committed build). Stop when a round is rejected.
