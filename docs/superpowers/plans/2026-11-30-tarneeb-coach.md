# Tarneeb Coach Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Tarneeb coach like Leekha's for card play and bidding: Show best play, and Flag my mistakes, reasoning as a Hard bot in your seat.

**Architecture:** Two engine exports expose the bots' own evaluations (`analyze` for cards, `bid_analyze` for bids) without touching the bots' random state; the page adds a Coach panel, a phone Hint button, hints in the hand and the bidding panel, and flags after your card or bid.

**Tech Stack:** Freestanding C++17 to WebAssembly, Node tests, plain JS in `web/tarneeb.html`.

**Spec:** `docs/superpowers/specs/2026-11-30-tarneeb-coach-design.md`

## Global Constraints

- Engine stays freestanding; Leekha untouched; no new packages; plain English, no em or en dashes.
- Coach exports restore `rngS`, so asking the coach never changes the bots' play.
- Coach persona for seat 0: 300 samples, no random moves, bidding mode 7.
- Flag thresholds: a card 1.5 points worse than the best on average; a bid or pass 0.03 lower in game value.

## Review Focus

1. The coach running between your play and the bots' replies must not change the bots' cards (covered by the Task 1 random-state tests).
2. Without the suit limit, every suit packs as suit 0: `bid_analyze` must list each bid once, and your bid must be found in the list for the flag. (Task 1 test, suit limit off.)
3. A hint left on screen after you play, undo, or a new hand starts must be cleared. (Task 2 browser check.)
4. Forced and auto-played cards are never flagged. (Task 2: only checked when more than one card is legal.)
5. Phone layout: the Hint button and message fit under the hand at 375 px. (Task 2 browser check.)

---

### Task 1: Engine coach exports

**Files:** Modify `src/tarneeb.cpp`; create `tests/tarneeb_coach.js`; add it to `.github/workflows/deploy.yml` after `node tests/tarneeb_claim.js`.

**Interfaces:** Produces `analyze(seat, sims)` writing (card, average `handValue` x100, average team tricks x100) per legal card; `bid_analyze(seat)` writing (pack, expected game value x1000, chance of making x100 or -1 for pass) per action, pass first, each bid once; `evBidAll(seat, packs, vals, makes)` used by both `evBid` and `bid_analyze`.

- [ ] **Step 1: Failing test** `tests/tarneeb_coach.js`:

```js
// Tarneeb coach: the card and bid evaluations match the bots' choices and leave the bots' play unchanged.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
const triples = n => { const o = out(3 * n), r = []; for (let i = 0; i < n; i++) r.push(o.slice(3 * i, 3 * i + 3)); return r; };

let cardChecks = 0, bidChecks = 0;
for (let k = 0; k < 30; k++) {
  const limit = k % 2;
  W.init(4000 + k); W.set_options(0, 1, limit); W.set_totals(0, 0); W.set_target(41);
  for (let s = 0; s < 4; s++) { W.set_persona(s, 40, 0); W.set_bidding(s, 7); }
  W.start_hand(k % 4);
  while (W.get_phase() === 0) {
    const s = W.bid_turn();
    W.save_state(3);
    const alts = triples(W.bid_analyze(s));
    const legal = out(W.legal_bids(s));
    const packs = alts.map(a => a[0]);
    assert.strictEqual(packs[0], 0, 'pass first');
    assert.strictEqual(new Set(packs).size, packs.length, 'each bid once');
    for (const p of legal) assert.ok(packs.includes(p), `legal bid ${p} listed`);
    assert.strictEqual(packs.length, legal.length + 1);
    for (const [p, v, m] of alts) { assert.ok(v >= 0 && v <= 1000); assert.ok(p === 0 ? m === -1 : m >= 0 && m <= 100); }
    const x = W.ai_bid(s);
    const best = Math.max(...alts.map(a => a[1]));
    assert.strictEqual(alts.find(a => a[0] === x)[1], best, 'the bot bids the best-valued action');
    W.load_state(3);
    assert.strictEqual(W.ai_bid(s), x, 'the coach did not change the bid');
    W.make_bid(s, x >> 2, x & 3);
    bidChecks++;
  }
  if (W.get_phase() === 4) continue;
  if (W.get_phase() === 1) W.set_trump(W.ai_trump(out(W.contract_info())[0]));
  while (W.get_phase() === 2) {
    const s = W.get_turn(), legal = out(W.legal_list(s));
    if (legal.length > 1) {
      W.save_state(4);
      const alts = triples(W.analyze(s, 40));
      assert.deepStrictEqual(alts.map(a => a[0]).sort((a, b) => a - b), legal.slice().sort((a, b) => a - b));
      for (const [, , t] of alts) assert.ok(t >= 0 && t <= 1300);
      const c = W.ai_move(s);
      W.load_state(4);
      W.analyze(s, 40);
      assert.strictEqual(W.ai_move(s), c, 'the coach did not change the card');
      W.load_state(4);
      const again = triples(W.analyze(s, 40));
      const top = Math.max(...again.map(a => a[1]));
      assert.ok(again.find(a => a[0] === c)[1] >= top - 1, 'the bot plays the best-valued card');
      cardChecks++;
    }
    W.play(W.ai_move(s));
  }
}
assert.ok(cardChecks > 100 && bidChecks > 60);
console.log(`tarneeb coach: ok (${bidChecks} bids, ${cardChecks} cards)`);
```

- [ ] **Step 2:** Run `sh scripts/build.sh && node tests/tarneeb_coach.js`. Expected: FAIL, `W.bid_analyze is not a function`.

- [ ] **Step 3: Implement.** Replace `evBid` with `evBidAll` plus a thin `evBid` (same values and the same choice as today: pass first, then suits outer and bids inner, strictly greater wins), and add the exports after it:

```cpp
// Every legal action's expected game value and chance of making it (pass first, then each suit's bids).
// Without the suit limit every suit packs as suit 0, so a bid appears once per suit.
static int evBidAll(int seat, int* packs, float* vals, float* makes) {
  const Persona& P = personas[seat];
  int sims = P.sims / 4 < 60 ? 60 : P.sims / 4;
  int t = seat & 1, minBid = highBid + 1 < 7 ? 7 : highBid + 1;
  float val[4][14], mk[4][14], pass = 0;
  for (int s = 0; s < 4; s++) for (int b = 0; b < 14; b++) val[s][b] = mk[s][b] = 0;
  State world, sim;
  for (int w = 0; w < sims; w++) {
    sampleFor(seat, world);
    for (int s = 0; s < 4; s++) {
      sim = world; sim.trump = s; sim.leader = sim.turn = seat; rollout(sim);
      for (int b = minBid; b <= 13; b++) { val[s][b] += contractValue(t, t, b, sim.tricks[t]); if (sim.tricks[t] >= b) mk[s][b] += 1; }
    }
    if (highBidder < 0) { pass += scoreValue(totals[t], totals[1 - t]); continue; }
    int q = highBidder, qs = 0;
    float bs = -99;
    for (int s = 0; s < 4; s++) { float v = strengthIn(world.hand[q], s); if (v > bs) { bs = v; qs = s; } }
    sim = world; sim.trump = qs; sim.leader = sim.turn = q; rollout(sim);
    pass += contractValue(t, q & 1, highBid, sim.tricks[q & 1]);
  }
  int n = 0;
  packs[n] = 0; vals[n] = pass / (float)sims; makes[n] = -1; n++;
  for (int s = 0; s < 4; s++)
    for (int b = minBid; b <= 13; b++)
      if (legalBid(seat, b, optSuitLimit ? s : 0)) { packs[n] = b * 4 + (optSuitLimit ? s : 0); vals[n] = val[s][b] / (float)sims; makes[n] = mk[s][b] / (float)sims; n++; }
  return n;
}
static int evBid(int seat) {
  int packs[60], n; float vals[60], makes[60];
  n = evBidAll(seat, packs, vals, makes);
  int best = 0;
  for (int i = 1; i < n; i++) if (vals[i] > vals[best]) best = i;
  return packs[best];
}

// Coach: the bid evaluation for a seat, each action once (without the suit limit, a bid's best suit).
EXPORT(bid_analyze) int bid_analyze(int seat) {
  seat &= 3;
  if (phase != 0 || seat != bidTurn) return 0;
  u64 keep = rngS;
  int packs[60], n; float vals[60], makes[60];
  n = evBidAll(seat, packs, vals, makes);
  int m = 0;
  for (int i = 0; i < n; i++) {
    int j = 0;
    while (j < m && OUT[3 * j] != packs[i]) j++;
    int v = (int)(vals[i] * 1000.f + 0.5f), mk = packs[i] ? (int)(makes[i] * 100.f + 0.5f) : -1;
    if (j == m) { OUT[3 * m] = packs[i]; OUT[3 * m + 1] = v; OUT[3 * m + 2] = mk; m++; }
    else if (v > OUT[3 * j + 1]) { OUT[3 * j + 1] = v; OUT[3 * j + 2] = mk; }
  }
  rngS = keep;
  return m;
}
```

Add after `ai_move`:

```cpp
// Coach: the card search for a seat, as ai_move runs it, with each card's average score value and tricks.
EXPORT(analyze) int analyze(int seat, int sims) {
  seat &= 3;
  if (phase != 2 || seat != G.turn) return 0;
  if (sims < 1) sims = 1;
  u64 keep = rngS;
  u64 L = legalMask(G, seat);
  int n = 0;
  float T[13];
  for (u64 m = L; m; m &= m - 1) { moveList[n] = lowestBit(m); U[n] = 0; T[n] = 0; n++; }
  State world, sim;
  for (int w = 0; w < sims; w++) {
    sampleFor(seat, world);
    for (int i = 0; i < n; i++) {
      sim = world;
      applyMove(sim, moveList[i]);
      rollout(sim);
      U[i] += handValue(sim, seat & 1, highBidder, highBid);
      T[i] += (float)sim.tricks[seat & 1];
    }
  }
  for (int i = 0; i < n; i++) {
    float u = U[i] / (float)sims * 100.f;
    OUT[3 * i] = moveList[i]; OUT[3 * i + 1] = (int)(u + (u >= 0 ? 0.5f : -0.5f)); OUT[3 * i + 2] = (int)(T[i] / (float)sims * 100.f + 0.5f);
  }
  rngS = keep;
  return n;
}
```

Note: the ties rule in `evBid` (first strictly greater, pass first, suits outer) is the same as before, so bots bid exactly as today.

- [ ] **Step 4:** Run `sh scripts/build.sh && node tests/tarneeb_coach.js && node tests/tarneeb_bidding.js && node tests/tarneeb_ai.js`. Expected: all pass; the bidding numbers printed by `tarneeb_bidding.js` are unchanged.

- [ ] **Step 5:** Commit `src/tarneeb.cpp tests/tarneeb_coach.js .github/workflows/deploy.yml` as "Add the Tarneeb coach's card and bid evaluations".

---

### Task 2: The page

**Files:** Modify `web/tarneeb.html`, `web/tarneeb-worker.js` (`WIDTH`: `analyze: 3, bid_analyze: 3`), `CLAUDE.md`.

- [ ] **Step 1: Markup.** In `<aside>`, first panel:

```html
      <div class="panel">
        <h2>Coach</h2>
        <div class="coach-row">
          <button class="btn" id="btnHint">Show best play</button>
          <label class="toggle"><input type="checkbox" id="chkFlag"> Flag my mistakes</label>
        </div>
        <div class="coach-msg" id="coachMsg"></div>
        <ul class="alts" id="alts"></ul>
      </div>
```

In `.actions` under the hand, after the Replay button: `<button class="btn m-only" id="btnHintM">Hint</button><div class="coach-msg m-only" id="coachMsgM"></div>`. CSS (second style block): `.bid-panel .btn.hint { box-shadow: 0 0 0 2px var(--glow); }` and, in the 600 px media block, `#btnHint { display: none; }` if not already present.

- [ ] **Step 2: Code.** Settings default `flag: true`. In `pushEngineSettings` add `await call('set_persona', 0, 300, 0); await call('set_bidding', 0, 7);` (the coach reasons as Hard). Add:

```js
// ---------- Coach ----------
// Reasons as a Hard bot in your seat from what you can see; asking it never changes the bots' play.
const COACH_SIMS = 300;
const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
function setCoach(t, warn) {
  $('coachMsg').textContent = t; $('coachMsg').className = 'coach-msg' + (warn ? ' warn' : '');
  $('coachMsgM').textContent = t; $('coachMsgM').className = 'coach-msg m-only' + (warn ? ' warn' : '');
}
function clearHints() { S.hintCard = null; S.bidHint = null; $('alts').innerHTML = ''; }
const bidName = p => (p ? `${p >> 2}${S.rules.suitLimit ? ' in ' + COLORS[p & 3] : ''}` : 'pass');
async function bidAlts() {
  const o = await list('bid_analyze', 0), a = [];
  for (let i = 0; i < o.length; i += 3) a.push({ p: o[i], v: o[i + 1] / 1000, make: o[i + 2] });
  return a.sort((x, y) => y.v - x.v);
}
async function cardAlts() {
  const o = await list('analyze', 0, COACH_SIMS), a = [];
  for (let i = 0; i < o.length; i += 3) a.push({ c: o[i], s: o[i + 1] / 100, t: o[i + 2] / 100 });
  return a.sort((x, y) => y.s - x.s);
}
function renderAlts(rows) {
  $('alts').innerHTML = rows.map((r, i) => `<li><span class="lbl">${r.label}</span><span>${r.text}</span><span class="tag">${i === 0 ? 'best' : ''}</span></li>`).join('');
}
async function showHint() {
  if (S.busy) { setCoach('Wait for your turn.'); return; }
  if (S.phase === 'bid' && V.phase === 0 && V.bidTurn === 0) {
    S.busy = true; setCoach('Thinking…'); render();
    const alts = await bidAlts();
    S.busy = false;
    const best = alts[0];
    S.bidHint = best.p;
    if (best.p && S.rules.suitLimit) S.bidSuit = best.p & 3;
    setCoach(best.p ? `Suggested: ${bidName(best.p)}, about ${best.make}% to make it.` : 'Suggested: pass.');
    renderAlts(alts.slice(0, 6).map(a => ({ label: cap(bidName(a.p)), text: `${Math.round(a.v * 100)}% to win the game${a.p ? `, ${a.make}% to make it` : ''}` })));
    render();
    return;
  }
  if (S.phase !== 'play' || V.phase !== 2 || V.turn !== 0) { setCoach('Wait for your turn.'); return; }
  S.busy = true; setCoach('Thinking…'); render();
  const alts = await cardAlts();
  S.busy = false;
  S.hintCard = alts[0].c;
  setCoach(alts.length === 1 ? `${cap(label(alts[0].c))} is your only legal card.` : `Best play: ${label(alts[0].c)}.`);
  renderAlts(alts.map(a => ({ label: chip(a.c), text: `${a.t.toFixed(1)} tricks, ${a.s >= 0 ? '+' : ''}${a.s.toFixed(1)} points` })));
  render();
}
// Flag my mistakes: after your card or bid, warn when the coach's choice was clearly better.
async function flagCard(card) {
  if (!$('chkFlag').checked || V.legal.length < 2) { setCoach(''); return; }
  const alts = await cardAlts(), best = alts[0], mine = alts.find(a => a.c === card);
  const d = best.s - mine.s;
  if (best.c !== card && d >= 1.5) setCoach(`${cap(label(best.c))} was stronger here: about ${d.toFixed(1)} points better on average.`, true);
  else setCoach('');
}
async function flagBid(pack) {
  if (!$('chkFlag').checked) { setCoach(''); return; }
  const alts = await bidAlts(), best = alts[0], mine = alts.find(a => a.p === pack);
  const d = mine ? best.v - mine.v : 0;
  if (mine && best.p !== pack && d >= 0.03) setCoach(`${best.p ? cap(bidName(best.p)) : 'Passing'} was stronger here: about ${Math.round(d * 100)} points more chance to win the game.`, true);
  else setCoach('');
}
```

Wire: in `humanPlay`, after `S.undo.push(...)`, add `await flagCard(card); clearHints();`. In `humanBid`, after the `if (b && s === null) return;` and `S.busy = true;` lines, add `await flagBid(b ? b * 4 + (S.rules.suitLimit ? s : 0) : 0); clearHints();`. In `startHand` and `undo`, call `clearHints(); setCoach('');`. In `render`, add `if (S.hintCard === c) b.classList.add('hinted');` in the hand loop (inside `if (legal)`), and in the number buttons loop add `if (S.bidHint && (S.bidHint >> 2) === n && (!lim || (S.bidHint & 3) === S.bidSuit)) b.classList.add('hint');`; the Pass button gets `classList.toggle('hint', S.bidHint === 0)` when the panel shows (set `S.bidHint = null` initially; pass hint is `0`, so test with `=== 0`). Handlers: `$('btnHint').onclick = showHint; $('btnHintM').onclick = showHint; $('chkFlag').checked = S.settings.flag !== false; $('chkFlag').onchange = e => { S.settings.flag = e.target.checked; saveSettings(); };`.

- [ ] **Step 3: Browser check** (clear service workers and caches first): Show best play during your bid (suit limit on and off) preselects and highlights; a deliberately weak bid or pass gets flagged; during play the best card is raised and the list shows tricks and points; a deliberately bad card gets flagged; hints clear after playing, undo and a new hand; phone width 375 px; no console errors.

- [ ] **Step 4: Document and commit.** CLAUDE.md Tarneeb section: replace "Not yet: coach, personalities." with a sentence on the coach (`analyze`, `bid_analyze`, persona, thresholds) and "Not yet: personalities."; add `node tests/tarneeb_coach.js` to the Tests line. Commit `web/tarneeb.html web/tarneeb-worker.js CLAUDE.md` as "Add the Tarneeb coach".
