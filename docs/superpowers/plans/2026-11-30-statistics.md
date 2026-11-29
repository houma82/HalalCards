# Statistics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Leekha and Tarneeb keep statistics on the device (results over time, and quality of play judged by the coach and by perfect play) and show them in a Statistics dialog, recent 20 games against overall, per difficulty.

**Architecture:** A shared, DOM-free module `web/stats.js` holds the records, the summaries and the perfect-play drivers, and is tested in Node. Each page runs the coach on every one of your decisions (cached per position, shared with the flag and hint), records each finished hand and game, and runs the perfect-play figure in a second engine copy on its own Web Worker. Leekha's engine gets a random-state restore in its coach exports and a `load_deal` export.

**Tech Stack:** Freestanding C++ compiled to WebAssembly (`sh scripts/build.sh`), plain JavaScript in single-file HTML pages, Node tests (no packages).

**Spec:** `docs/superpowers/specs/2026-11-30-statistics-design.md`

## Global Constraints

- No new packages, no manifest or lockfile changes, no network requests.
- Plain English in all user-visible text and comments; no em or en dashes (use a hyphen, comma or colon). A figure with no data shows `-`.
- Storage keys: `leekha-stats` and `tarneeb-stats`. Every localStorage read and write is in try/catch; blocked storage must never stop play.
- Thresholds as today's flags: 1.5 points for a card or a Leekha pass, 0.03 game value for a Tarneeb bid or pass.
- Recent means the last 20 games; a group keeps hand records for at most 21 games (the current one plus the 20 before it); older games fold into totals.
- Split by difficulty only: `easy`, `normal`, `hard`.
- The coach check must not change the bots' play (random state restored).
- `dd_analyze` settings as the review: 1500K nodes, 1 trick ahead; Leekha passes `solo` 1 in individual mode.
- Build the engines with `sh scripts/build.sh` after any change to `src/`.

## Review Focus

1. Opening the page or starting games without finishing a hand must not create empty games that push real ones out of "recent". Games are created on their first recorded hand (Task 1 test `noEmptyGames`).
2. A hand replayed while its perfect-play analysis is still running: the late result must not land on the new finish (Task 1 test `stalePerfect`).
3. Undo after a coach-checked card, then a different card: the hand's coach figures must count only the final card (Task 3 and Task 4 browser checks, undo point includes `coachRun`).
4. A Tarneeb thrown-in redeal keeps its hand number: the coach cache must not serve the previous deal's analysis (Task 4 uses a deal counter in the cache key; browser check with Full shuffle until a throw-in happens, or force one by passing).
5. Corrupt or blocked storage: the page loads, plays and shows empty statistics (Task 1 test `loadFallback`, Task 5 browser check).

## Rulings made while planning (deviations from the spec's wording)

- Games are created by the first `recordHand` for them, not by a `startGame` call at `newGame` (Review Focus 1). `recordHand` takes the game's `{ id, diff, rules }` and folds past 21 when it creates a game.
- Leekha's always-on check uses `analyze(0, 700)` as today's flag does; the flag reuses it. "Show best play" for cards keeps its own deeper `analyze(0, 1500)` run, because a player who asks for the ranking expects the stronger answer. Leekha passing uses `pass_analyze(0, 200)` for the check and the hint, as today. Tarneeb's check, hint and flag share `cardAlts()` and `bidAlts()` as today.
- A Leekha pass that is not among `pass_analyze`'s candidates is not counted as checked (its value is unknown).
- Tarneeb cards played by a claim (`claim_move`) are not your decisions: the perfect-play figure stops at the claim (`claimAt`).
- The perfect-play drivers live in `web/stats.js` and take an engine `api`, so Node tests run them on the real wasm.

---

### Task 1: The statistics module

**Files:**
- Create: `web/stats.js`
- Create: `tests/stats.js`

**Interfaces:**
- Produces (global `Stats` in the browser, `module.exports` in Node):
  - `Stats.emptyStats() -> stats`
  - `Stats.load(text: string|null) -> stats` (bad or wrong-version text gives `emptyStats()`)
  - `Stats.dump(stats) -> string`
  - `Stats.newId() -> string`
  - `Stats.recordHand(stats, game: {id, diff, rules}, hand) -> finishId: number`. `hand` is `{ n, undo, coach: {checked, mistakes, lost, bidLost?}, pts?, team?, score?, bid?, made? }`.
  - `Stats.setPerfect(stats, gameId, n, finishId, lost: number|null) -> boolean`
  - `Stats.finishGame(stats, gameId, result: 'win'|'loss'|'draw')`
  - `Stats.summarize(stats, diff, game: 'leekha'|'tarneeb') -> { oneColumn: boolean, games: number, rows: [{label, recent, overall}] }`

- [ ] **Step 1: Write the failing test**

Create `tests/stats.js`:

```js
// Statistics records and summaries (web/stats.js). Exits non-zero on failure.
const Stats = require('../web/stats.js');
let fails = 0;
const ok = (cond, name) => { if (!cond) { fails++; console.log('FAIL', name); } };
const coach = (checked = 3, mistakes = 1, lost = 2) => ({ checked, mistakes, lost });
const game = (id, diff = 'normal') => ({ id, diff, rules: { mode: 'team' } });
const lk = (n, pts, extra = {}) => ({ n, undo: 0, coach: coach(), pts, team: pts + 1, ...extra });
const row = (sum, label) => sum.rows.find(r => r.label === label);

// record, replace, drop later hands, result cleared on replace
{
  const s = Stats.emptyStats();
  Stats.recordHand(s, game('a'), lk(1, 10));
  Stats.recordHand(s, game('a'), lk(2, 4));
  Stats.recordHand(s, game('a'), lk(3, 7));
  Stats.finishGame(s, 'a', 'win');
  const g = s.groups.normal.games[0];
  ok(g.result === 'win', 'finish sets result');
  Stats.recordHand(s, game('a'), lk(2, 0));
  ok(g.hands.length === 2 && g.hands[1].pts === 0, 'replace drops later hands');
  ok(g.hands[1].undo === 1, 'a replaced hand is marked undo');
  ok(g.result === null, 'replace clears the result');
}

// noEmptyGames: games exist only once a hand is recorded
{
  const s = Stats.emptyStats();
  ok(s.groups.normal.games.length === 0, 'no game before a hand');
  Stats.recordHand(s, game('x', 'hard'), lk(1, 5));
  ok(s.groups.hard.games.length === 1 && s.groups.normal.games.length === 0, 'game filed under its difficulty');
}

// stalePerfect: a late result for an earlier finish is dropped
{
  const s = Stats.emptyStats();
  const f1 = Stats.recordHand(s, game('a'), lk(1, 10));
  const f2 = Stats.recordHand(s, game('a'), lk(1, 8));
  ok(!Stats.setPerfect(s, 'a', 1, f1, 3), 'stale perfect refused');
  ok(s.groups.normal.games[0].hands[0].perfect === null, 'stale perfect not stored');
  ok(Stats.setPerfect(s, 'a', 1, f2, 2.5), 'current perfect accepted');
  ok(s.groups.normal.games[0].hands[0].perfect.lost === 2.5, 'perfect stored');
}

// folding keeps overall equal to the sum over every game; recent is the last 20
{
  const s = Stats.emptyStats();
  let total = 0, wins = 0;
  for (let i = 0; i < 30; i++) {
    const id = 'g' + i;
    Stats.recordHand(s, game(id), lk(1, i));
    Stats.recordHand(s, game(id), lk(2, 1));
    total += i + 1;
    Stats.finishGame(s, id, i % 3 === 0 ? 'win' : 'loss');
    if (i % 3 === 0) wins++;
  }
  ok(s.groups.normal.games.length === 21, 'keeps 21 games');
  const sum = Stats.summarize(s, 'normal', 'leekha');
  ok(!sum.oneColumn, 'two columns past 20 games');
  ok(row(sum, 'Games finished').overall === '30', 'overall games finished');
  ok(row(sum, 'Games finished').recent === '20', 'recent games finished');
  ok(row(sum, 'Your points per hand (lower is better)').overall === (total / 60).toFixed(1), 'overall points per hand');
  ok(row(sum, 'Win rate').overall === Math.round(wins / 30 * 100) + '%', 'overall win rate');
  let rTotal = 0, rWins = 0;
  for (let i = 10; i < 30; i++) { rTotal += i + 1; if (i % 3 === 0) rWins++; }
  ok(row(sum, 'Your points per hand (lower is better)').recent === (rTotal / 40).toFixed(1), 'recent points per hand');
  ok(row(sum, 'Win rate').recent === Math.round(rWins / 20 * 100) + '%', 'recent win rate');
}

// summaries with no data, draws count half, unfinished games left out of the win rate
{
  const s = Stats.emptyStats();
  const empty = Stats.summarize(s, 'easy', 'tarneeb');
  ok(empty.oneColumn && empty.games === 0, 'empty summary');
  ok(row(empty, 'Win rate').overall === '-', 'no win rate without games');
  ok(row(empty, 'Your contracts made').overall === '-', 'no contracts');
  Stats.recordHand(s, game('d'), lk(1, 3));
  Stats.finishGame(s, 'd', 'draw');
  Stats.recordHand(s, game('u'), lk(1, 3));
  ok(row(Stats.summarize(s, 'normal', 'leekha'), 'Win rate').overall === '50%', 'draw counts half, unfinished left out');
}

// Tarneeb figures
{
  const s = Stats.emptyStats();
  const tb = (n, bid, made, score) => ({ n, undo: 0, coach: { checked: 4, mistakes: 0, lost: 1, bidLost: 0.02 }, score, bid, made });
  Stats.recordHand(s, game('t'), tb(1, 1, true, 8));
  Stats.recordHand(s, game('t'), tb(2, 1, false, -8));
  Stats.recordHand(s, game('t'), tb(3, 0, false, 4));
  const sum = Stats.summarize(s, 'normal', 'tarneeb');
  ok(row(sum, 'Your contracts made').overall === '1 of 2 (50%)', 'contracts made');
  ok(row(sum, "Your team's score per hand").overall === (4 / 3).toFixed(1), 'score per hand');
  ok(row(sum, 'Coach: game chance given up in bidding per hand').overall === '2.0%', 'bid value per hand');
  ok(row(sum, 'Perfect play: tricks given up per hand').overall === '-', 'no perfect figure yet');
}

// loadFallback: corrupt, wrong version, and round trip
{
  ok(Stats.load('not json').v === 1, 'corrupt text loads empty');
  ok(Stats.load(JSON.stringify({ v: 2 })).groups.normal.games.length === 0, 'wrong version loads empty');
  ok(Stats.load(null).v === 1, 'missing text loads empty');
  const s = Stats.emptyStats();
  Stats.recordHand(s, game('r'), lk(1, 9));
  ok(Stats.dump(Stats.load(Stats.dump(s))) === Stats.dump(s), 'round trip');
}

console.log(fails ? `${fails} failures` : 'stats: all passed');
process.exit(fails ? 1 : 0);
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node tests/stats.js`
Expected: FAIL with `Cannot find module '../web/stats.js'`.

- [ ] **Step 3: Write the module**

Create `web/stats.js`:

```js
// Statistics for Leekha and Tarneeb: game and hand records kept on the device, the figures the
// Statistics dialog shows, and the perfect-play figure worked out in a second engine copy.
// Used by leekha.html and tarneeb.html (as the global Stats) and by the Node tests.
(function (root) {
  const DIFFS = ['easy', 'normal', 'hard'];
  const KEEP = 21; // the current game plus the 20 before it keep their hand records
  const RECENT = 20;

  const emptyTotals = () => ({ games: 0, finished: 0, wins: 0, sums: {} });
  function emptyStats() {
    const groups = {};
    for (const d of DIFFS) groups[d] = { totals: emptyTotals(), games: [] };
    return { v: 1, seq: 0, groups };
  }
  function load(text) {
    try {
      const s = JSON.parse(text);
      if (s && s.v === 1 && typeof s.seq === 'number' && s.groups &&
          DIFFS.every(d => s.groups[d] && Array.isArray(s.groups[d].games) && s.groups[d].totals && s.groups[d].totals.sums)) return s;
    } catch (e) {}
    return emptyStats();
  }
  const dump = s => JSON.stringify(s);
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  // Per-hand figures: each gives a number, or null when the hand has no value for it.
  const val = x => (x === undefined || x === null ? null : x);
  const METRICS = {
    hands: () => 1,
    mistakes: h => h.coach.mistakes,
    coachLost: h => h.coach.lost,
    bidLost: h => val(h.coach.bidLost),
    perfect: h => (h.perfect ? h.perfect.lost : null),
    undo: h => (h.undo ? 1 : 0),
    pts: h => val(h.pts),
    team: h => val(h.team),
    score: h => val(h.score),
    myBids: h => (val(h.bid) === null ? null : h.bid === 1 ? 1 : 0),
    myMade: h => (val(h.bid) === null ? null : h.bid === 1 && h.made ? 1 : 0),
  };
  function addGame(t, g) {
    t.games++;
    if (g.result) { t.finished++; t.wins += g.result === 'win' ? 1 : g.result === 'draw' ? 0.5 : 0; }
    for (const h of g.hands) for (const k of Object.keys(METRICS)) {
      const v = METRICS[k](h);
      if (v === null) continue;
      const s = t.sums[k] || (t.sums[k] = [0, 0]);
      s[0] += v; s[1]++;
    }
  }
  function findGame(stats, id) {
    for (const d of DIFFS) { const g = stats.groups[d].games.find(x => x.id === id); if (g) return g; }
    return null;
  }

  // Games are created by their first hand, so opening the page never makes an empty game.
  function recordHand(stats, game, hand) {
    let g = findGame(stats, game.id);
    if (!g) {
      const grp = stats.groups[DIFFS.includes(game.diff) ? game.diff : 'normal'];
      g = { id: game.id, diff: game.diff, rules: game.rules, result: null, hands: [] };
      grp.games.push(g);
      while (grp.games.length > KEEP) addGame(grp.totals, grp.games.shift());
    }
    const existed = g.hands.some(h => h.n === hand.n);
    g.hands = g.hands.filter(h => h.n < hand.n);
    const rec = { ...hand, coach: { ...hand.coach }, undo: hand.undo || existed ? 1 : 0, perfect: null, finishId: ++stats.seq };
    g.hands.push(rec);
    g.result = null;
    return rec.finishId;
  }
  function setPerfect(stats, gameId, n, finishId, lost) {
    const g = findGame(stats, gameId);
    const h = g && g.hands.find(x => x.n === n);
    if (!h || h.finishId !== finishId) return false;
    h.perfect = lost === null ? null : { lost };
    return true;
  }
  function finishGame(stats, gameId, result) {
    const g = findGame(stats, gameId);
    if (g) g.result = result;
  }

  const avg = (t, k) => { const s = t.sums[k]; return s && s[1] ? s[0] / s[1] : null; };
  const perHand = (t, k) => { const s = t.sums[k], h = t.sums.hands; return s && h && h[0] ? s[0] / h[0] : null; };
  const num = (x, d = 1) => (x === null ? '-' : x.toFixed(d));
  const pct = x => (x === null ? '-' : Math.round(x * 100) + '%');
  const count = (t, k) => (t.sums[k] ? t.sums[k][0] : 0);
  const TOP = [
    { label: 'Games finished', fmt: t => String(t.finished) },
    { label: 'Win rate', fmt: t => pct(t.finished ? t.wins / t.finished : null) },
  ];
  const COACH = [
    { label: 'Coach: mistakes per hand', fmt: t => num(perHand(t, 'mistakes'), 2) },
    { label: 'Coach: points given up per hand', fmt: t => num(perHand(t, 'coachLost')) },
  ];
  const UNDO = { label: 'Hands finished after undo or replay', fmt: t => String(count(t, 'undo')) };
  const ROWS = {
    leekha: [...TOP,
      { label: 'Your points per hand (lower is better)', fmt: t => num(avg(t, 'pts')) },
      { label: "Your team's points per hand", when: t => !!t.sums.team, fmt: t => num(avg(t, 'team')) },
      ...COACH,
      { label: 'Perfect play: points given up per hand', fmt: t => num(avg(t, 'perfect')) },
      UNDO],
    tarneeb: [...TOP,
      { label: "Your team's score per hand", fmt: t => num(avg(t, 'score')) },
      { label: 'Your contracts made', fmt: t => { const b = count(t, 'myBids'), m = count(t, 'myMade'); return b ? `${m} of ${b} (${pct(m / b)})` : '-'; } },
      ...COACH,
      { label: 'Coach: game chance given up in bidding per hand', fmt: t => { const x = perHand(t, 'bidLost'); return x === null ? '-' : (x * 100).toFixed(1) + '%'; } },
      { label: 'Perfect play: tricks given up per hand', fmt: t => num(avg(t, 'perfect')) },
      UNDO],
  };
  function summarize(stats, diff, game) {
    const grp = stats.groups[diff];
    const recent = emptyTotals();
    grp.games.slice(-RECENT).forEach(g => addGame(recent, g));
    const overall = JSON.parse(JSON.stringify(grp.totals));
    grp.games.forEach(g => addGame(overall, g));
    const rows = ROWS[game].filter(r => !r.when || r.when(overall)).map(r => ({ label: r.label, recent: r.fmt(recent), overall: r.fmt(overall) }));
    return { oneColumn: grp.totals.games === 0 && grp.games.length <= RECENT, games: overall.games, rows };
  }

  const api = { emptyStats, load, dump, newId, recordHand, setPerfect, finishGame, summarize };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Stats = api;
})(this);
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node tests/stats.js`
Expected: `stats: all passed`, exit code 0.

- [ ] **Step 5: Commit**

```bash
git add web/stats.js tests/stats.js
git commit -m "Add the statistics records and summaries"
```

---

### Task 2: Engine support and the perfect-play drivers

**Files:**
- Modify: `src/leekha.cpp` (`pass_analyze` near line 958, `analyze` near line 1035, new `load_deal` after `apply_passes`)
- Modify: `web/engine-worker.js`, `web/tarneeb-worker.js` (`onmessage`: write an `out` array into OUT before the call)
- Modify: `web/stats.js` (add `perfectLeekha`, `perfectTarneeb`)
- Create: `tests/stats_engine.js`

**Interfaces:**
- Consumes: `Stats` from Task 1.
- Produces:
  - Leekha export `load_deal(leader) -> 1|0`: OUT[c] is the seat (0 to 3) holding card c after passing.
  - Worker message `{ id, fn, args, out }`: when `out` is an array, it is written to OUT before `fn` runs.
  - `Stats.perfectLeekha(api, rec, opts?) -> Promise<number|null>` with `rec = { rules: {partnership, passRestrict, queenFirst, avoid} (0/1 each), solo: boolean, dealt: [4 arrays], leader, hist: [cards] }`.
  - `Stats.perfectTarneeb(api, rec, opts?) -> Promise<number|null>` with `rec = { rules: {scoring, kaboot, suitLimit} (numbers), dealer, dealt: [4 arrays], bids: [[seat, bid, low], ...], suits: [suit or -1, ...], trump, hist: [cards], claimAt: number|null }`.
  - `api = { call(fn, ...args) -> Promise<number>, list(fn, ...args) -> Promise<number[]>, setOut(values) -> Promise }`; `opts = { nodeLimitK = 1500, approxDepth = 1, stale = () => false }`. Returns null when the hand cannot be rebuilt, a position of yours has no value, or `stale()` turns true.

- [ ] **Step 1: Write the failing test**

Create `tests/stats_engine.js`:

```js
// Engine support for statistics: Leekha's coach leaves the random state alone, Leekha's load_deal
// rebuilds a hand, and the perfect-play drivers in web/stats.js run on a rebuilt engine.
const fs = require('fs'), path = require('path');
const Stats = require('../web/stats.js');
const wasm = name => new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', name))), {}).exports;
const outOf = (W, size) => n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), size).slice(0, n));
let fails = 0;
const ok = (cond, name) => { if (!cond) { fails++; console.log('FAIL', name); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function apiFor(W, size, widths) {
  const OUT = outOf(W, size);
  return {
    call: async (fn, ...a) => W[fn](...a),
    list: async (fn, ...a) => OUT(W[fn](...a) * (widths[fn] || 1)),
    setOut: async v => { new Int32Array(W.memory.buffer, W.out_ptr(), v.length).set(v); },
  };
}

(async () => {
  // Leekha: analyze and pass_analyze must not change the bots' next choices.
  {
    const W = wasm('leekha.wasm'), OUT = outOf(W, 128);
    W.init(77); W.set_solver(0, 200); W.set_options(1, 1, 1, 1);
    for (let s = 0; s < 4; s++) W.set_persona(s, 60, 0.1, 1, 1, 0.5, 0);
    for (let g = 0; g < 6; g++) {
      W.start_hand(g % 4);
      W.save_state(3);
      const plain = [1, 2, 3].map(s => W.ai_pass(s));
      W.load_state(3);
      W.pass_analyze(0, 40);
      ok(same([1, 2, 3].map(s => W.ai_pass(s)), plain), `pass_analyze keeps bots' passes, game ${g}`);
      W.load_state(3);
      W.apply_passes(W.ai_pass(0), ...[1, 2, 3].map(s => W.ai_pass(s)));
      while (W.get_turn() !== 0) W.play(W.ai_move(W.get_turn()));
      W.save_state(4);
      const card = OUT(W.legal_list(0))[0];
      W.play(card);
      const a = []; for (let i = 0; i < 6 && W.get_tricks_done() < 13; i++) { const c = W.ai_move(W.get_turn()); a.push(c); W.play(c); }
      W.load_state(4);
      W.analyze(0, 60);
      W.play(card);
      const b = []; for (let i = 0; i < 6 && W.get_tricks_done() < 13; i++) { const c = W.ai_move(W.get_turn()); b.push(c); W.play(c); }
      ok(same(a, b), `analyze keeps bots' cards, game ${g}`);
    }
  }

  // Leekha: load_deal rebuilds a hand; the perfect-play driver runs on the copy.
  {
    const A = wasm('leekha.wasm'), OUTA = outOf(A, 128);
    A.init(91); A.set_solver(0, 200); A.set_options(1, 1, 1, 1);
    for (let s = 0; s < 4; s++) A.set_persona(s, 40, 0.1, 1, 1, 0.5, 0);
    for (let g = 0; g < 3; g++) {
      A.start_hand(g);
      A.apply_passes(...[0, 1, 2, 3].map(s => A.ai_pass(s)));
      while (A.get_tricks_done() < 13) A.play(A.ai_move(A.get_turn()));
      const rec = {
        rules: { partnership: 1, passRestrict: 1, queenFirst: 1, avoid: 1 }, solo: false,
        dealt: [0, 1, 2, 3].map(s => OUTA(A.dealt_list(s))), leader: A.deal_leader(),
        hist: [...Array(A.history_len())].map((_, i) => A.history_card(i)),
      };
      const B = wasm('leekha.wasm'), OUTB = outOf(B, 128);
      B.init(5); B.set_options(1, 1, 1, 1);
      const seatOf = Array(52).fill(-1);
      rec.dealt.forEach((cs, s) => cs.forEach(c => { seatOf[c] = s; }));
      new Int32Array(B.memory.buffer, B.out_ptr(), 52).set(seatOf);
      ok(B.load_deal(rec.leader) === 1, 'load_deal accepts a deal');
      for (const c of rec.hist) B.play(c);
      ok(same([0, 1, 2, 3].map(s => OUTB(B.dealt_list(s))), rec.dealt), 'rebuilt deal matches');
      ok(same([0, 1, 2, 3].map(B.get_hand_pts), [0, 1, 2, 3].map(A.get_hand_pts)), 'rebuilt points match');
      const k = rec.hist.length - 6;
      ok(same(OUTB(B.dd_analyze(k, 0, 1500, 1) * 3), OUTA(A.dd_analyze(k, 0, 1500, 1) * 3)), 'dd values match near the end');
      const C = wasm('leekha.wasm'); C.init(6);
      const lost = await Stats.perfectLeekha(apiFor(C, 128, { dd_analyze: 3 }), rec, { nodeLimitK: 60 });
      ok(lost === null || (typeof lost === 'number' && lost >= 0), 'perfectLeekha gives a cost');
      const stale = await Stats.perfectLeekha(apiFor(C, 128, { dd_analyze: 3 }), rec, { nodeLimitK: 60, stale: () => true });
      ok(stale === null, 'a stale run gives null');
    }
    const B = wasm('leekha.wasm');
    B.init(1);
    new Int32Array(B.memory.buffer, B.out_ptr(), 52).set(Array(52).fill(0));
    ok(B.load_deal(0) === 0, 'load_deal refuses a bad deal');
  }

  // Tarneeb: the perfect-play driver rebuilds the auction and the play.
  {
    const A = wasm('tarneeb.wasm'), OUTA = outOf(A, 256);
    A.init(33);
    for (let g = 0; g < 4; g++) {
      const suitLimit = g % 2;
      A.set_options(0, 1, suitLimit);
      A.start_hand(g);
      while (A.get_phase() === 0) { const t = A.bid_turn(), x = A.ai_bid(t); A.make_bid(t, x >> 2, x & 3); }
      if (A.get_phase() === 4) continue;
      if (A.get_phase() === 1) { A.contract_info(); A.set_trump(A.ai_trump(OUTA(1)[0])); }
      while (A.get_phase() === 2) A.play(A.ai_move(A.get_turn()));
      const log = OUTA(A.bid_log() * 3), bids = [];
      for (let i = 0; i < log.length; i += 3) bids.push(log.slice(i, i + 3));
      A.contract_info();
      const rec = {
        rules: { scoring: 0, kaboot: 1, suitLimit }, dealer: g,
        dealt: [0, 1, 2, 3].map(s => OUTA(A.dealt_list(s))), bids, suits: OUTA(A.bid_suits()),
        trump: OUTA(3)[2], hist: OUTA(A.history_list()), claimAt: null,
      };
      const C = wasm('tarneeb.wasm'); C.init(9);
      const api = apiFor(C, 256, { dd_analyze: 3, bid_log: 3 });
      const lost = await Stats.perfectTarneeb(api, rec, { nodeLimitK: 200 });
      ok(lost === null || (typeof lost === 'number' && lost >= 0), `perfectTarneeb gives a cost, deal ${g}`);
      ok(same(OUTA(A.history_list()), outOf(C, 256)(C.history_list())), `rebuilt play matches, deal ${g}`);
    }
  }

  console.log(fails ? `${fails} failures` : 'stats_engine: all passed');
  process.exit(fails ? 1 : 0);
})();
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node tests/stats_engine.js`
Expected: FAIL lines for "pass_analyze keeps bots' passes" and "analyze keeps bots' cards" in at least one game, then a crash `B.load_deal is not a function` (or `Stats.perfectLeekha is not a function`).

- [ ] **Step 3: Restore the random state in Leekha's coach exports, and add load_deal**

In `src/leekha.cpp`, change `pass_analyze` and `analyze`:

```cpp
// Writes (packed pass, score*100) pairs for the candidate passes of `seat`. Returns the count.
// Restores the random state, so asking the coach never changes the bots' play.
EXPORT(pass_analyze) int pass_analyze(int seat, int sims) {
  u64 keep = rngS;
  int k = simulatePasses(seat & 3, sims, 0);
  for (int i = 0; i < k; i++) { OUT[2 * i] = packPass(passCand[i]); OUT[2 * i + 1] = (int)(passScore[i] * 100.0f); }
  rngS = keep;
  return k;
}
```

```cpp
// Writes (card, score*100) pairs into OUT for every legal move of `seat`. Restores the random state.
EXPORT(analyze) int analyze(int seat, int sims) {
  u64 keep = rngS;
  int n = evaluate(G, seat & 3, sims);
  for (int i = 0; i < n; i++) {
    OUT[2 * i] = moveList[i];
    OUT[2 * i + 1] = (int)(moveScore[i] * 100.0f);
  }
  rngS = keep;
  return n;
}
```

After `apply_passes`, add:

```cpp
// Loads a deal after passing: OUT[c] is the seat holding card c. Used to rebuild a finished hand
// in a second engine copy (statistics). Returns 0 unless every seat gets 13 cards.
EXPORT(load_deal) int load_deal(int leader) {
  u64 h[4] = {0, 0, 0, 0};
  for (int c = 0; c < 52; c++) { if (OUT[c] < 0 || OUT[c] > 3) return 0; h[OUT[c]] |= bit(c); }
  for (int s = 0; s < 4; s++) if (popc(h[s]) != 13) return 0;
  for (int s = 0; s < 4; s++) { G.hand[s] = h[s]; G.excl[s] = 0; G.pts[s] = 0; passedMask[s] = 0; dealt[s] = h[s]; }
  G.played = 0; G.trickLen = 0; G.tricksDone = 0; G.qsTaker = -1;
  G.leader = G.turn = leader & 3;
  rehash(G);
  dealLeader = G.leader;
  histLen = 0;
  return 1;
}
```

`dealt`, `dealLeader` and `histLen` are declared near line 827, before `apply_passes`.

- [ ] **Step 4: Let the workers write OUT**

In both `web/engine-worker.js` and `web/tarneeb-worker.js`, change the top of `self.onmessage`:

```js
self.onmessage = async e => {
  const { id, fn, args, out: values } = e.data;
  try {
    await ready;
    if (typeof W[fn] !== 'function') throw new Error(`unknown engine call ${fn}`);
    if (values) new Int32Array(W.memory.buffer, W.out_ptr(), values.length).set(values); // load_deal reads its deal from OUT
    const r = W[fn](...args);
```

and update the comment on line 1 of each worker: `Messages: { id, fn, args, out? } calls an engine export, after writing out (if given) to OUT.`

- [ ] **Step 5: Add the perfect-play drivers to web/stats.js**

Add before `const api = ...`, and add `perfectLeekha, perfectTarneeb` to `api`:

```js
  // Perfect play: the sum over your cards (seat 0) of what each cost with every card visible.
  // api: { call, list, setOut }, all async, on a second engine copy. Null when the hand cannot be
  // rebuilt, one of your positions has no value, or the run went stale (a newer hand finished).
  const seatsOf = dealt => { const a = Array(52).fill(-1); dealt.forEach((cs, s) => cs.forEach(c => { a[c] = s; })); return a; };
  async function yourPositions(api, hist, end) {
    const mine = [];
    for (let k = 0; k < hist.length; k++) {
      if (k < end && (await api.call('get_turn')) === 0 && (await api.list('legal_list', 0)).length > 1) mine.push(k);
      if ((await api.call('play', hist[k])) === -2) return null;
    }
    return mine;
  }
  async function sumCosts(api, mine, analyzeArgs, cost, stale) {
    let lost = 0;
    for (const k of mine) {
      if (stale()) return null;
      const o = await api.list('dd_analyze', k, ...analyzeArgs);
      const alts = [];
      for (let i = 0; i < o.length; i += 3) alts.push({ c: o[i], v: o[i + 1] / 10, st: o[i + 2] });
      const known = alts.filter(a => a.st !== 2);
      const card = alts.find(a => a.c === mine.cards[k]);
      if (!known.length || !card || card.st === 2) return null;
      lost += cost(known.map(a => a.v), card.v);
    }
    return stale() ? null : lost;
  }
  async function perfectLeekha(api, rec, { nodeLimitK = 1500, approxDepth = 1, stale = () => false } = {}) {
    const o = rec.rules;
    await api.call('set_options', o.partnership, o.passRestrict, o.queenFirst, o.avoid);
    await api.setOut(seatsOf(rec.dealt));
    if (!(await api.call('load_deal', rec.leader))) return null;
    const mine = await yourPositions(api, rec.hist, rec.hist.length);
    if (!mine) return null;
    mine.cards = rec.hist;
    const lost = await sumCosts(api, mine, [rec.solo ? 1 : 0, nodeLimitK, approxDepth], (vals, v) => v - Math.min(...vals), stale);
    await api.call('dd_done');
    return lost;
  }
  async function perfectTarneeb(api, rec, { nodeLimitK = 1500, approxDepth = 1, stale = () => false } = {}) {
    const o = rec.rules;
    await api.call('set_options', o.scoring, o.kaboot, o.suitLimit);
    await api.setOut(seatsOf(rec.dealt));
    if (!(await api.call('load_deal', rec.dealer))) return null;
    for (let i = 0; i < rec.bids.length; i++) {
      const [seat, bid] = rec.bids[i];
      if (!(await api.call('make_bid', seat, bid, rec.suits[i] >= 0 ? rec.suits[i] : 0))) return null;
    }
    if ((await api.call('get_phase')) === 1 && !(await api.call('set_trump', rec.trump))) return null;
    const mine = await yourPositions(api, rec.hist, rec.claimAt === null ? rec.hist.length : rec.claimAt);
    if (!mine) return null;
    mine.cards = rec.hist;
    const lost = await sumCosts(api, mine, [nodeLimitK, approxDepth], (vals, v) => Math.max(...vals) - v, stale);
    await api.call('dd_done');
    return lost;
  }
```

- [ ] **Step 6: Build and run the tests**

Run: `sh scripts/build.sh && node tests/stats_engine.js && node tests/stats.js && node tests/save_restore.js && node tests/personalities.js && node tests/tarneeb_coach.js`
Expected: `stats_engine: all passed`, `stats: all passed`, and the three existing tests pass unchanged.

- [ ] **Step 7: Commit**

```bash
git add src/leekha.cpp web/engine-worker.js web/tarneeb-worker.js web/stats.js tests/stats_engine.js
git commit -m "Add engine support and perfect-play figures for statistics"
```

---

### Task 3: Leekha records its statistics

**Files:**
- Modify: `web/leekha.html` (script tag for `stats.js`; `S`; `newGame`; `startHand`; `confirmPass`; `humanPlay`; `showHint`; `undoPoint`/`restorePoint`; `undo`; `replayHand`; `endHand`; `render`; `boot`)

**Interfaces:**
- Consumes: `Stats.load`, `Stats.dump`, `Stats.newId`, `Stats.recordHand`, `Stats.setPerfect`, `Stats.finishGame`, `Stats.perfectLeekha`; Leekha `load_deal`; worker `out` messages.
- Produces (used by Task 5): page globals `ST` (the stats object) and `saveStats()`.

There is no page test runner: this task is verified in the browser (Step 6), as earlier page work was.

- [ ] **Step 1: Load the module and the storage helpers**

Before the page's main `<script>` (line 446), add `<script src="stats.js"></script>`. Near `loadSettings`, add:

```js
// ---------- Statistics ----------
let ST = Stats.emptyStats();
function loadStats() { try { ST = Stats.load(localStorage.getItem('leekha-stats')); } catch (e) { ST = Stats.emptyStats(); } }
function saveStats() { try { localStorage.setItem('leekha-stats', Stats.dump(ST)); } catch (e) {} }
```

Call `loadStats()` in `boot()` right after `loadSettings()`.

- [ ] **Step 2: Game, deal and coach state**

In `S`, add `gameId: null, dealNo: 0, coachRun: { checked: 0, mistakes: 0, lost: 0 }, undoUsed: false`.
In `newGame()`, after `S.gameOver = null;` add:

```js
  S.gameId = Stats.newId();
  S.gameInfo = { id: S.gameId, diff: S.settings.difficulty, rules: { mode: S.settings.mode, passRestrict: S.settings.passRestrict, queenFirst: S.settings.queenFirst, avoid: S.settings.avoid } };
```

In `startHand()`, after `S.handNo++;` add `S.dealNo++; S.coachRun = { checked: 0, mistakes: 0, lost: 0 }; S.undoUsed = false;`.
In `undoPoint` add `coachRun: { ...S.coachRun },` and in `restorePoint`'s `Object.assign` add `coachRun: { ...p.coachRun },`.
In `undo()` and `replayHand()`, right after `S.busy = true;`, add `S.undoUsed = true;`.

- [ ] **Step 3: The coach check**

Add after `showHint`:

```js
// The coach's view of your current decision, worked out once per position and shared by the
// flag, the passing hint and statistics. It starts as soon as the decision is yours.
let check = null;
const checkKey = () => `${S.dealNo}:${S.phase}:${V.histLen}`;
function wantsCheck() {
  return S.phase === 'pass' || (S.phase === 'play' && V.turn === 0 && V.legal.length > 1 && !handOver());
}
function coachCheck() {
  const key = checkKey();
  if (check && check.key === key) return check.promise;
  const pass = S.phase === 'pass';
  const promise = list(pass ? 'pass_analyze' : 'analyze', 0, pass ? 200 : 700).then(o => {
    const a = [];
    for (let i = 0; i < o.length; i += 2) a.push({ x: o[i], s: o[i + 1] / 100 });
    return a.sort((p, q) => q.s - p.s);
  }).catch(() => null); // a failed check must never block your play
  check = { key, promise };
  return promise;
}
// Adds one decision to the hand's coach figures; returns the coach's best and how much better it was.
function tallyCheck(alts, choice) {
  const mine = alts && alts.find(a => a.x === choice);
  if (!mine) return null;
  const best = alts[0], d = best.s - mine.s;
  S.coachRun.checked++;
  S.coachRun.lost += Math.max(0, d);
  if (best.x !== choice && d >= 1.5) S.coachRun.mistakes++;
  return { best: best.x, d };
}
```

At the end of `render(status)`, add: `if (!S.busy && wantsCheck()) coachCheck();`

- [ ] **Step 4: Use the check for passes, cards, the flag and the passing hint**

In `confirmPass()`, after the `valid_pass` check and before `const mine = ...`, add:

```js
  const sorted = cs.slice().sort((a, b) => a - b); // pass_analyze packs cards lowest first
  tallyCheck(await coachCheck(), sorted[0] | (sorted[1] << 8) | (sorted[2] << 16));
```

In `humanPlay(card)`, replace the whole `if ($('chkFlag').checked && legal.length > 1) { ... } else setCoach('');` block with:

```js
  if (legal.length > 1) {
    const r = tallyCheck(await coachCheck(), card);
    if ($('chkFlag').checked && r && r.best !== card && r.d >= 1.5) setCoach(`${cap(label(r.best))} was stronger here, about ${r.d.toFixed(1)} points better on average.`, true);
    else setCoach('');
  } else setCoach('');
```

In `showHint()`'s passing branch, replace `const o = await list('pass_analyze', 0, 200);` through the `alts.sort(...)` line with:

```js
    const got = await coachCheck();
    S.busy = false;
    if (!got || !got.length) { setCoach('The coach could not think this through.'); return; }
    const alts = got.map(a => ({ p: a.x, s: a.s }));
```

(remove the old `S.busy = false;` that followed the `list` call so it is not set twice; leave the rest of the branch as is).

- [ ] **Step 5: Record hands, games and the perfect-play figure**

Add the perfect-play worker next to the main worker's helpers:

```js
// A second engine copy works out the perfect-play figure for statistics, so play never waits for it.
let pworker = null, pseq = 0, perfectToken = 0;
const ppending = new Map();
function peng(fn, args, out) {
  return new Promise((resolve, reject) => {
    const id = ++pseq;
    ppending.set(id, { resolve, reject });
    pworker.postMessage({ id, fn, args, out });
  });
}
const papi = {
  call: async (fn, ...a) => (await peng(fn, a)).r,
  list: async (fn, ...a) => (await peng(fn, a)).list,
  setOut: async v => { await peng('get_turn', [], v); },
};
async function runPerfect(gameId, n, finishId) {
  if (!pworker) return;
  const token = ++perfectToken;
  try {
    const dealt = [];
    for (let s = 0; s < 4; s++) dealt.push(await list('dealt_list', s));
    const hist = [];
    for (let i = 0; i < V.histLen; i++) hist.push(await call('history_card', i));
    const rec = {
      rules: { partnership: team() ? 1 : 0, passRestrict: S.settings.passRestrict ? 1 : 0, queenFirst: S.settings.queenFirst ? 1 : 0, avoid: S.settings.avoid ? 1 : 0 },
      solo: !team(), dealt, leader: await call('deal_leader'), hist,
    };
    const lost = await Stats.perfectLeekha(papi, rec, { stale: () => token !== perfectToken });
    if (token === perfectToken && Stats.setPerfect(ST, gameId, n, finishId, lost)) saveStats();
  } catch (e) {} // the figure stays missing
}
```

In `boot()`, after the main worker starts, add:

```js
  try {
    pworker = new Worker('engine-worker.js');
    pworker.onmessage = e => { const { id, error, r, list } = e.data, p = ppending.get(id); ppending.delete(id); if (p) (error ? p.reject(new Error(error)) : p.resolve({ r, list })); };
    await peng('init', [1]);
  } catch (e) { pworker = null; }
```

Add the result helper and the recording call:

```js
// Your result: the highest score loses; in partnership the losing player's team loses.
function resultForYou(go) {
  if (!team()) return go.losers.length > 1 ? 'draw' : go.losers[0] === 0 ? 'loss' : 'win';
  const teams = new Set(go.losers.map(s => s % 2));
  return teams.size > 1 ? 'draw' : teams.has(0) ? 'loss' : 'win';
}
function recordStats() {
  const hand = { n: S.handNo, undo: S.undoUsed ? 1 : 0, coach: { ...S.coachRun }, pts: S.lastHand[0], team: team() ? S.lastHand[0] + S.lastHand[2] : null };
  const finishId = Stats.recordHand(ST, S.gameInfo, hand);
  if (S.gameOver) Stats.finishGame(ST, S.gameId, resultForYou(S.gameOver));
  saveStats();
  runPerfect(S.gameId, S.handNo, finishId);
}
```

In `endHand()`, after `S.gameOver = gameOutcome();`, add `recordStats();`.

- [ ] **Step 6: Verify in the browser**

Run the local preview (the project's usual static server over `web/`), open `leekha.html`, set Animation speed Off, and check:
- Play two hands. In the console: `JSON.parse(localStorage['leekha-stats']).groups.normal.games[0].hands` shows two records with `coach.checked` around 10 to 13 and points matching the end-of-hand table; within about a minute each hand's `perfect` becomes `{ lost: <number> }`.
- With "Flag my mistakes" on, a weak card still shows the warning, and play does not stall.
- Undo a card, play another, finish the hand: that hand's `undo` is 1 and `coach.checked` counts each decision once.
- Replay hand from the end-of-hand dialog and finish it: the record for that hand number is replaced, not added.
- Reload the page without playing: no new game appears in the stats.
- `node tests/stats.js && node tests/stats_engine.js` still pass.

- [ ] **Step 7: Commit**

```bash
git add web/leekha.html
git commit -m "Record Leekha statistics"
```

---

### Task 4: Tarneeb records its statistics

**Files:**
- Modify: `web/tarneeb.html` (script tag; `S`; `newGame`; `startHand`; `humanBid`; `humanPlay`; `flagCard`/`flagBid`; `showHint`; `undoPoint`/`restorePoint`; `undo`; `replayHand`; `finishClaim`; `endHand`; `render`; `boot`)

**Interfaces:**
- Consumes: `Stats.*` from Tasks 1 and 2; worker `out` messages; existing `bidAlts()` and `cardAlts()`.
- Produces (used by Task 5): page globals `ST` and `saveStats()`.

- [ ] **Step 1: Load the module and storage helpers**

Add `<script src="stats.js"></script>` next to `tarneeb-handtext.js` (line 485). Add:

```js
// ---------- Statistics ----------
let ST = Stats.emptyStats();
function loadStats() { try { ST = Stats.load(localStorage.getItem('tarneeb-stats')); } catch (e) { ST = Stats.emptyStats(); } }
function saveStats() { try { localStorage.setItem('tarneeb-stats', Stats.dump(ST)); } catch (e) {} }
```

Call `loadStats()` in `boot()` after `loadSettings()`.

- [ ] **Step 2: Game, deal and coach state**

In `S`, add `gameId: null, dealNo: 0, handDealer: 0, claimAt: null, coachRun: { checked: 0, mistakes: 0, lost: 0, bidLost: 0 }, undoUsed: false`.
In `newGame()`, after `S.gameOver = null;`:

```js
  S.gameId = Stats.newId();
  S.gameInfo = { id: S.gameId, diff: S.rules.difficulty, rules: { scoring: S.rules.scoring, kaboot: S.rules.kaboot, suitLimit: S.rules.suitLimit, target: S.rules.target, shuffle: S.rules.shuffle } };
```

In `startHand()`, after `S.handNo++;`: `S.dealNo++; S.handDealer = S.dealer; S.claimAt = null; S.coachRun = { checked: 0, mistakes: 0, lost: 0, bidLost: 0 }; S.undoUsed = false;`. (A thrown-in redeal calls `startHand` again, which resets these for the new deal, as it should: the thrown-in deal is not a hand.)
In `undoPoint` add `coachRun: { ...S.coachRun },`; in `restorePoint` add `coachRun: { ...p.coachRun },`.
In `undo()` and `replayHand()`, after `S.busy = true;`, add `S.undoUsed = true;`.

- [ ] **Step 3: The coach check**

Add after `cardAlts()`:

```js
// The coach's view of your current bid or card, worked out once per position and shared by the
// hint, the flag and statistics. It starts as soon as the decision is yours.
let check = null;
const checkKey = () => `${S.dealNo}:${S.phase}:${V.bids.join(',')}:${V.tricksDone * 4 + V.trick.length}`;
function wantsCheck() {
  if (S.phase === 'bid') return V.phase === 0 && V.bidTurn === 0;
  return S.phase === 'play' && V.phase === 2 && V.turn === 0 && V.legal.length > 1;
}
function coachCheck() {
  const key = checkKey();
  if (check && check.key === key) return check.promise;
  const promise = (S.phase === 'bid' ? bidAlts() : cardAlts()).catch(() => null);
  check = { key, promise };
  return promise;
}
```

Change `bidAlts()` and `cardAlts()` callers in `showHint()` to `coachCheck()`: replace `alts = await bidAlts();` with `alts = await coachCheck(); if (!alts) throw new Error('no check');` and likewise `alts = await cardAlts();`.

At the end of `render(status)`, add: `if (!S.busy && wantsCheck()) coachCheck();`

- [ ] **Step 4: Judge your bids and cards**

Replace `flagCard` and `flagBid` with:

```js
// Every bid and card you choose is added to the hand's coach figures; with Flag my mistakes on,
// a clearly weaker choice also shows a warning.
async function flagCard(card) {
  if (V.legal.length < 2) { setCoach(''); return; }
  const alts = await coachCheck(), best = alts && alts[0], mine = alts && alts.find(a => a.c === card);
  if (!mine) { setCoach(''); return; }
  const d = best.s - mine.s;
  S.coachRun.checked++; S.coachRun.lost += Math.max(0, d);
  const mistake = best.c !== card && d >= 1.5;
  if (mistake) S.coachRun.mistakes++;
  if (mistake && $('chkFlag').checked) setCoach(`${cap(label(best.c))} was stronger here: about ${d.toFixed(1)} points better on average.`, true);
  else setCoach('');
}
async function flagBid(pack) {
  const alts = await coachCheck(), best = alts && alts[0], mine = alts && alts.find(a => a.p === pack);
  if (!mine) { setCoach(''); return; }
  const d = best.v - mine.v;
  S.coachRun.checked++; S.coachRun.bidLost += Math.max(0, d);
  const mistake = best.p !== pack && d >= 0.03;
  if (mistake) S.coachRun.mistakes++;
  if (mistake && $('chkFlag').checked) setCoach(`${best.p ? cap(bidName(best.p)) : 'Passing'} was stronger here: about ${Math.round(d * 100)}% more chance to win the game.`, true);
  else setCoach('');
}
```

In `humanBid`, the existing call `await flagBid(...)` runs before `make_bid`. If `make_bid` then refuses the bid, undo the tally: before the `flagBid` line add `const before = { ...S.coachRun };` and in the refusal branch add `S.coachRun = before;` before `S.busy = false;`.

- [ ] **Step 5: Record hands, games and the perfect-play figure**

In `finishClaim()`, before the `while` loop, add `S.claimAt = V.tricksDone * 4;`.

Add the perfect-play worker (same shape as Leekha's, with `tarneeb-worker.js`):

```js
// A second engine copy works out the perfect-play figure for statistics, so play never waits for it.
let pworker = null, pseq = 0, perfectToken = 0;
const ppending = new Map();
function peng(fn, args, out) {
  return new Promise((resolve, reject) => {
    const id = ++pseq;
    ppending.set(id, { resolve, reject });
    pworker.postMessage({ id, fn, args, out });
  });
}
const papi = {
  call: async (fn, ...a) => (await peng(fn, a)).r,
  list: async (fn, ...a) => (await peng(fn, a)).list,
  setOut: async v => { await peng('get_turn', [], v); },
};
async function runPerfect(gameId, n, finishId) {
  if (!pworker) return;
  const token = ++perfectToken;
  try {
    const dealt = [];
    for (let s = 0; s < 4; s++) dealt.push(await list('dealt_list', s));
    const log = await list('bid_log'), bids = [];
    for (let i = 0; i < log.length; i += 3) bids.push(log.slice(i, i + 3));
    const rec = {
      rules: { scoring: S.rules.scoring, kaboot: S.rules.kaboot ? 1 : 0, suitLimit: S.rules.suitLimit ? 1 : 0 },
      dealer: S.handDealer, dealt, bids, suits: await list('bid_suits'), trump: V.contract.trump,
      hist: await list('history_list'), claimAt: S.claimAt,
    };
    const lost = await Stats.perfectTarneeb(papi, rec, { stale: () => token !== perfectToken });
    if (token === perfectToken && Stats.setPerfect(ST, gameId, n, finishId, lost)) saveStats();
  } catch (e) {} // the figure stays missing
}
```

In `boot()`, after the main worker starts:

```js
  try {
    pworker = new Worker('tarneeb-worker.js');
    pworker.onmessage = e => { const { id, error, r, list } = e.data, p = ppending.get(id); ppending.delete(id); if (p) (error ? p.reject(new Error(error)) : p.resolve({ r, list })); };
    await peng('init', [1]);
  } catch (e) { pworker = null; }
```

Add:

```js
function recordStats(d0) {
  const c = V.contract;
  const hand = {
    n: S.handNo, undo: S.undoUsed ? 1 : 0, coach: { ...S.coachRun }, score: d0,
    bid: c.bidder === 0 ? 1 : c.bidder === 2 ? 2 : 0, made: V.teamTricks[c.bidder % 2] >= c.bid,
  };
  const finishId = Stats.recordHand(ST, S.gameInfo, hand);
  if (S.gameOver) Stats.finishGame(ST, S.gameId, S.gameOver.winner === 0 ? 'win' : 'loss');
  saveStats();
  runPerfect(S.gameId, S.handNo, finishId);
}
```

In `endHand()`, after the `S.gameOver` lines (before `render('')`), add `recordStats(d0);`.

- [ ] **Step 6: Verify in the browser**

Open `tarneeb.html` with Animation speed Off and check:
- Play two hands: `JSON.parse(localStorage['tarneeb-stats']).groups.normal.games[0].hands` has two records with `coach.checked` counting your bids and cards, `bid` and `made` matching the end-of-hand text, and `perfect` filled within a few seconds.
- With "Flag my mistakes" off, no warnings appear but `coach.mistakes` still counts; with it on, warnings appear as before.
- "Show best play" answers at once when the check has finished, and bots play the same cards whether or not you asked for a hint (undo, play the same card again, compare).
- Pass on every bid until a deal is thrown in: the redeal's first bid gets a fresh analysis (the hint's suggestion matches the new hand).
- A claimed hand (End the hand when one player holds all winners on) records normally.
- Undo, play a different card, finish: `undo` is 1 and `coach.checked` counts each decision once.

- [ ] **Step 7: Commit**

```bash
git add web/tarneeb.html
git commit -m "Record Tarneeb statistics"
```

---

### Task 5: The Statistics dialog, offline cache, CI and docs

**Files:**
- Modify: `web/leekha.html`, `web/tarneeb.html` (dialog markup, CSS, `openStats`, `wire`)
- Modify: `web/sw.js` (cache `./stats.js`)
- Modify: `.github/workflows/deploy.yml` (run the new tests)
- Modify: `CLAUDE.md` (Statistics section, export list, tests list)

**Interfaces:**
- Consumes: `ST`, `saveStats()` (Tasks 3 and 4), `Stats.summarize`, `Stats.emptyStats`.

- [ ] **Step 1: Markup and CSS (both pages)**

In the settings dialog's "Play and display" fieldset, next to the Install app row, add:

```html
      <div class="row"><button type="button" class="btn" id="btnStats">Statistics</button></div>
```

After the settings dialog, add:

```html
<dialog id="dlgStats">
  <h3>Statistics</h3>
  <div class="row stats-diff" id="statsDiff" role="group" aria-label="Difficulty">
    <button type="button" class="btn" data-diff="easy">Easy</button>
    <button type="button" class="btn" data-diff="normal">Normal</button>
    <button type="button" class="btn" data-diff="hard">Hard</button>
  </div>
  <table class="stats" id="statsTable"></table>
  <p class="hand-note" id="statsNote"></p>
  <div class="dlg-actions">
    <button type="button" class="btn" id="statsClear">Clear statistics</button>
    <button type="button" class="btn primary" id="statsClose">Close</button>
  </div>
</dialog>
```

CSS, next to the other dialog styles:

```css
.stats { width: 100%; border-collapse: collapse; font-size: 14px; }
.stats td { padding: 5px 4px; border-bottom: 1px solid var(--line); }
.stats td + td { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.stats tr:first-child td { color: var(--muted); font-size: 12.5px; }
.stats-diff { gap: 6px; margin-bottom: 8px; }
.stats-diff .btn[aria-pressed="true"] { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
```

If `--line`, `--accent` or `--accent-ink` do not exist in the page's `:root`, use the variables the page already uses for table borders and the primary button (check `.btn.primary` and the hand table's CSS) instead of adding new ones.

- [ ] **Step 2: The dialog code (both pages; `GAME` is `'leekha'` or `'tarneeb'`)**

```js
// ---------- Statistics dialog ----------
let statsDiff = 'normal', clearArmed = false;
function openStats() {
  $('dlgSettings').close('cancel');
  statsDiff = S.settings.difficulty || 'normal';
  clearArmed = false;
  $('statsClear').textContent = 'Clear statistics';
  renderStats();
  $('dlgStats').showModal();
}
function renderStats() {
  const sum = Stats.summarize(ST, statsDiff, GAME);
  document.querySelectorAll('#statsDiff [data-diff]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.diff === statsDiff)));
  const head = sum.oneColumn ? '<tr><td></td><td>All games</td></tr>' : '<tr><td></td><td>Last 20 games</td><td>All games</td></tr>';
  $('statsTable').innerHTML = head + sum.rows.map(r => `<tr><td>${r.label}</td>${sum.oneColumn ? '' : `<td>${r.recent}</td>`}<td>${r.overall}</td></tr>`).join('');
  $('statsNote').textContent = sum.games
    ? 'The coach judges each choice from what you could see. Perfect play judges each card with every hand visible, so it is harsher.'
    : 'No hands played at this difficulty yet.';
}
```

In `wire()`:

```js
  $('btnStats').onclick = openStats;
  $('statsClose').onclick = () => $('dlgStats').close();
  document.querySelectorAll('#statsDiff [data-diff]').forEach(b => { b.onclick = () => { statsDiff = b.dataset.diff; renderStats(); }; });
  $('statsClear').onclick = () => {
    if (!clearArmed) { clearArmed = true; $('statsClear').textContent = 'Tap again to clear'; return; }
    ST = Stats.emptyStats(); saveStats();
    clearArmed = false; $('statsClear').textContent = 'Clear statistics';
    renderStats();
  };
```

Define `const GAME = 'leekha';` in `leekha.html` and `const GAME = 'tarneeb';` in `tarneeb.html`, next to `ST`. Clearing during a game keeps recording from the next finished hand: the current game is created again by its next `recordHand`.

- [ ] **Step 3: Offline cache and CI**

In `web/sw.js`, add `'./stats.js'` to the file list (on the Tarneeb line, after `'./tarneeb-handtext.js'`).
In `.github/workflows/deploy.yml`, after `node tests/tarneeb_styles.js`, add:

```yaml
          node tests/stats.js
          node tests/stats_engine.js
```

- [ ] **Step 4: Docs**

In `CLAUDE.md`:
- Repository layout: add `stats.js` to the `web/` list.
- Engine exports list: add `load_deal(leader)` (OUT[c] is the seat holding card c after passing; rebuilds a finished hand) and note that `analyze` and `pass_analyze` restore the random state; in the Page section remove "unless the coach ran in between (it uses the same random state)" from the undo paragraph.
- Add a "Statistics" paragraph under the Page section: what is recorded (per hand: points or score, coach checks on every decision with the flag thresholds, perfect-play cost from a second engine copy; per game: result), `leekha-stats` and `tarneeb-stats`, last finish counts, games created on their first hand, recent 20 against overall, split by difficulty, the dialog opened from settings, design `docs/superpowers/specs/2026-11-30-statistics-design.md`.
- Tests list: add `node tests/stats.js` and `node tests/stats_engine.js`.
- Roadmap Later: remove "statistics", and remove the tournament harness and Tarneeb items, which are done.

- [ ] **Step 5: Verify**

Run: `sh scripts/build.sh && for t in tests/*.js; do case $t in *pwa*) ;; *) node $t >/dev/null || echo "FAILED $t"; esac; done`
Expected: no `FAILED` lines.

In the browser, for each game: open Settings, Statistics; the table shows the hands played in Tasks 3 and 4; switch Easy, Normal, Hard; one column with under 20 games; on a phone width (375px) the table fits without sideways scrolling; "Clear statistics" needs two taps and empties the table; set `localStorage['leekha-stats'] = 'garbage'`, reload: the page plays and the statistics show as empty. Also check that the page still works offline after a reload (service worker cache includes `stats.js`).

- [ ] **Step 6: Commit**

```bash
git add web/leekha.html web/tarneeb.html web/sw.js .github/workflows/deploy.yml CLAUDE.md
git commit -m "Add the Statistics dialog"
```
