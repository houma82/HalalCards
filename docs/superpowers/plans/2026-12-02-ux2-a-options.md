# UX round 2, Part A: options Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatic plays wait 500 ms online, a new "Play equivalent cards automatically" option in all four games, and Leekha saving its device options while online.

**Architecture:** Each engine gets `auto_card(seat)`, built on the solver's existing reducer of interchangeable cards. Each page's `maybeAutoPlay` uses it (solo through the engine worker; online through the view's `auto`, which Part C's server work adds, so online equivalent play lights up with protocol 6). `humanPlay` gains an `auto` flag so undo skips automatic plays and the coach does not judge them.

**Tech Stack:** freestanding C++ compiled to wasm with clang (`sh scripts/build.sh`), plain browser JavaScript, Node test scripts.

**Spec:** `docs/superpowers/specs/2026-12-02-ux-round-2-design.md` (Part A).

## Global Constraints

- No packages installed; Node 26.12.1 (`export PATH=$HOME/.nvm/versions/node/v26.12.1/bin:$PATH`).
- Commit as houma82: `git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit`, message ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Plain English in texts, no em or en dashes; every interface text in English and Arabic (`tests/i18n.js`).
- `auto_card` uses only public cards and the seat's own hand.
- Online delay for any automatic play: 500 ms. Solo pause unchanged: `450 * pace() + 150`.
- The option key is `autoEquiv`, off by default.

## Review Focus

- A new view or reconnect arriving during the 500 ms online wait: the stale card must not be sent (covered by the existing re-check after `sleep`, kept in every page).
- Leekha with hearts and a leekha in one legal set (a heart lead while holding only spades is impossible, but a spade follow with the queen among 2 spades): never auto plays (test in Task 1).
- Trex doubled king or queen: a doubled card is a penalty card in every contract where it can be doubled, so `cardBase` already excludes it (test in Task 1 doubles the king in contract 0).
- `autoEquiv` on and `autoForced` off with one legal card: nothing plays itself (Task 2 keeps the two options separate).
- Undo after an automatic equivalent play: it goes back past it like a forced play (Task 2's `forced` flag).

---

### Task 1: `auto_card` in the four engines

**Files:**
- Modify: `src/leekha.cpp` (after `reduceEquivalent`, near `ai_move` exports), `src/tarneeb.cpp`, `src/400.cpp`, `src/trex.cpp` (each after its `ddReduce` is declared, near `legal_list`)
- Create: `tests/auto_card.js`
- Modify: `.github/workflows/deploy.yml` (add the test), `CLAUDE.md` (export lists and test list)

**Interfaces:**
- Produces: wasm export `auto_card(seat) -> int` in all four engines: the highest legal card when the seat is to play, holds two or more legal cards, and the reducer leaves exactly one of them; else -1.

- [ ] **Step 1: Write the failing test** `tests/auto_card.js`

```js
// auto_card(seat): when every legal card is interchangeable, the highest of them, else -1.
// Checked against the rule written out here on random play in all four engines.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const load = f => new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', f))), {}).exports;
let seed = 7;
const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const suit = c => Math.floor(c / 13);

function list(W, fn, ...a) { const n = W[fn](...a); return Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n)); }
function deal(W) {
  const d = [...Array(52).keys()];
  for (let i = 51; i > 0; i--) { const j = rand(i + 1); [d[i], d[j]] = [d[j], d[i]]; }
  const o = new Int32Array(W.memory.buffer, W.out_ptr(), 256);
  d.forEach((c, i) => { o[c] = i % 4; });
}
// The rule: two or more legal cards, one suit, none excluded, and every card between two of them
// is out of play (in no hand and not in the trick) or in the mover's own hand.
function expected(W, s, excluded) {
  const L = list(W, 'legal_list', s).sort((a, b) => a - b);
  if (L.length < 2 || L.some(c => suit(c) !== suit(L[0]) || excluded(c))) return -1;
  const own = new Set(list(W, 'hand_list', s)), inHands = new Set();
  for (let t = 0; t < 4; t++) for (const c of list(W, 'hand_list', t)) inHands.add(c);
  const trick = new Set(Array.from({ length: W.get_trick_len() }, (_, i) => W.get_trick_card(i)));
  for (let i = 1; i < L.length; i++)
    for (let c = L[i - 1] + 1; c < L[i]; c++) if (trick.has(c) || (inHands.has(c) && !own.has(c))) return -1;
  return L[L.length - 1];
}
function playOut(W, name, done, excluded) {
  let hits = 0, checks = 0;
  while (!done()) {
    const s = W.get_turn(), want = expected(W, s, excluded), got = W.auto_card(s);
    assert.strictEqual(got, want, `${name}: seat ${s} legal ${list(W, 'legal_list', s)} gave ${got}, expected ${want}`);
    assert.strictEqual(W.auto_card((s + 1) & 3), -1, `${name}: a seat not on turn gets -1`);
    checks++; if (got >= 0) hits++;
    const L = list(W, 'legal_list', s);
    W.play(L[rand(L.length)]);
  }
  return [hits, checks];
}
const tally = {};
const add = (k, [h, c]) => { tally[k] = tally[k] || [0, 0]; tally[k][0] += h; tally[k][1] += c; };

const LK = load('leekha.wasm'), QS = 36, TD = 21;
for (let k = 0; k < 150; k++) {
  LK.init(100 + k); LK.set_options(k & 1, 1, 1, 1); deal(LK); LK.load_deal(k & 3);
  add('leekha', playOut(LK, 'leekha', () => LK.get_tricks_done() >= 13, c => c === QS || c === TD));
}
const TB = load('tarneeb.wasm');
for (let k = 0; k < 150; k++) {
  TB.init(200 + k); TB.set_options(0, 1, 0, 0); deal(TB); TB.load_deal(k & 3);
  for (let i = 0; i < 4; i++) { const s = TB.bid_turn(); TB.make_bid(s, i === 0 ? 7 : 0, k & 3); }
  if (TB.get_phase() === 1) TB.set_trump(k & 3);
  add('tarneeb', playOut(TB, 'tarneeb', () => TB.get_phase() !== 2, () => false));
}
const FH = load('400.wasm');
for (let k = 0; k < 150; k++) {
  FH.init(300 + k); deal(FH); FH.load_deal(k & 3);
  for (let i = 0; i < 4; i++) FH.make_bid(FH.bid_turn(), 4);
  add('400', playOut(FH, '400', () => FH.get_phase() !== 2, () => false));
}
const TX = load('trex.wasm'), KH = 49;
const base = (k, c) => ((k === 0 || k === 5) && c === KH) || ((k === 1 || k === 5) && c % 13 === 10) || ((k === 2 || k === 5) && suit(c) === 1);
for (let k = 0; k < 200; k++) {
  const contract = [0, 1, 2, 3, 5][k % 5];
  TX.init(400 + k); TX.set_options(k & 1); TX.start_deal(k & 3); TX.choose_contract(contract);
  if (TX.get_phase() === 1) { for (let s = 0; s < 4; s++) TX.set_doubles(s, TX.doublable(s)); TX.apply_doubles(); }
  add('trex', playOut(TX, 'trex', () => TX.get_phase() !== 2, c => base(contract, c)));
}
// The layout never plays itself.
for (let k = 0; k < 20; k++) {
  TX.init(500 + k); TX.start_deal(k & 3); TX.choose_contract(4);
  while (TX.get_phase() === 3) {
    const s = TX.get_turn(), L = list(TX, 'legal_list', s);
    assert.strictEqual(TX.auto_card(s), -1, 'trex layout');
    if (L.length) TX.play(L[rand(L.length)]); else TX.pass_turn();
  }
}
for (const [k, [h, c]] of Object.entries(tally)) {
  assert.ok(h > 0 && h < c, `${k}: the rule fired ${h} times in ${c} turns`);
  console.log(`${k}: ${h} automatic of ${c} turns`);
}
console.log('auto_card ok');
```

- [ ] **Step 2: Run it to see it fail**

Run: `node tests/auto_card.js`
Expected: FAIL with `TypeError: LK.auto_card is not a function`.

- [ ] **Step 3: Add the export to each engine**

`src/leekha.cpp`, after `ai_move`:

```cpp
// The highest legal card when every legal card is interchangeable (the page's "play equivalent cards"), else -1.
EXPORT(auto_card) int auto_card(int seat) {
  seat &= 3;
  if (G.tricksDone >= 13 || G.turn != seat) return -1;
  u64 L = legalMask(G, seat);
  if (popc(L) < 2 || popc(reduceEquivalent(G, seat, L)) != 1) return -1;
  return highestBit(L);
}
```

`src/tarneeb.cpp` and `src/400.cpp`, after `legal_list`:

```cpp
// The highest legal card when every legal card is interchangeable (the page's "play equivalent cards"), else -1.
EXPORT(auto_card) int auto_card(int seat) {
  seat &= 3;
  if (phase != 2 || G.turn != seat) return -1;
  u64 L = legalMask(G, seat);
  if (popc(L) < 2 || popc(ddReduce(G, seat, L)) != 1) return -1;
  return highestBit(L);
}
```

`src/trex.cpp`, after `legal_list` (phase 2 only, so the layout never qualifies; `ddReduce` already keeps penalty cards apart, and every doublable card is a penalty card in the contracts that allow doubling):

```cpp
// The highest legal card when every legal card is interchangeable (the page's "play equivalent cards"), else -1.
EXPORT(auto_card) int auto_card(int seat) {
  seat &= 3;
  if (G.phase != 2 || G.turn != seat) return -1;
  u64 L = legalMask(G, seat);
  if (popc(L) < 2 || popc(ddReduce(G, seat, L)) != 1) return -1;
  return highestBit(L);
}
```

If `ddReduce` is declared after `legal_list` in a file, place the export after `ddReduce` instead.

- [ ] **Step 4: Build and run**

Run: `sh scripts/build.sh && node tests/auto_card.js`
Expected: four lines `<game>: N automatic of M turns` with 0 < N < M, then `auto_card ok`.

- [ ] **Step 5: Add the test to CI and CLAUDE.md, run the engine suites, commit**

In `.github/workflows/deploy.yml` add `node tests/auto_card.js` after `node tests/trex_twos.js`. In CLAUDE.md add `auto_card` to each engine's export list and `node tests/auto_card.js` to the test list. Run `node tests/rules_crosscheck.js && node tests/tarneeb_rules.js && node tests/400_rules.js && node tests/trex_rules.js`.

```bash
git add src/leekha.cpp src/tarneeb.cpp src/400.cpp src/trex.cpp tests/auto_card.js .github/workflows/deploy.yml CLAUDE.md
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -m "Engines: auto_card for interchangeable legal cards

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 2: pages use it, with the online delay

**Files:**
- Modify: `web/leekha.js`, `web/tarneeb.js`, `web/four-hundred.js`, `web/trex.js` (`maybeAutoPlay`, `humanPlay`, default settings, settings form fill, checkbox handler)
- Modify: `web/leekha.html`, `web/tarneeb.html`, `web/four-hundred.html`, `web/trex.html` (checkbox after `chkAutoForced`)
- Modify: `web/text-common.js` (`c.autoEquiv`, `c.autoEquivDesc`, `c.sameCards`)
- Test: `tests/i18n.js` (existing, checks keys), browser check

**Interfaces:**
- Consumes: `auto_card(seat)` from Task 1; online `V.auto` (a card or -1; absent until Part C, read as -1).
- Produces: setting `autoEquiv` (boolean) in each game's settings; `humanPlay(card, auto)`.

- [ ] **Step 1: Add the texts** in `web/text-common.js` next to `c.autoForced`:

```js
    'c.autoEquiv': { en: 'Play equivalent cards automatically', ar: 'العب الأوراق المتساوية تلقائيًا' },
    'c.autoEquivDesc': { en: 'When all your allowed cards are the same (one suit, nothing left between them), the highest plays itself. Never a leekha or a penalty card.', ar: 'إذا كانت كل أوراقك المسموحة متساوية (من لون واحد ولا ورقة بينها عند غيرك)، تُلعب أعلاها وحدها. لا تُلعب ليخة ولا ورقة عليها عقوبة.' },
    'c.sameCards': { en: 'Your cards are all the same here: {card} plays itself.', ar: 'أوراقك كلها متساوية هنا: تُلعب {card} وحدها.' },
```

- [ ] **Step 2: Run `node tests/i18n.js`** to see it fail with the three keys defined but unused.

- [ ] **Step 3: Add the checkbox** in each page's HTML right after the `chkAutoForced` label:

```html
      <label class="opt"><input type="checkbox" name="autoEquiv" id="chkAutoEquiv"><span data-t="c.autoEquiv">Play equivalent cards automatically</span>
        <small data-t="c.autoEquivDesc">When all your allowed cards are the same (one suit, nothing left between them), the highest plays itself. Never a leekha or a penalty card.</small></label>
```

- [ ] **Step 4: Settings plumbing** in each page script: add `autoEquiv: false` beside `autoForced: false` in the default settings; in the form fill add `f.autoEquiv.checked = !!st.autoEquiv;`; next to the `chkAutoForced` handler add:

```js
  $('chkAutoEquiv').onchange = e => { S.settings.autoEquiv = e.target.checked; saveSettings(); maybeAutoPlay(); };
```

- [ ] **Step 5: `maybeAutoPlay`** in each page. Keep each page's own guard and position key; the Leekha version:

```js
async function maybeAutoPlay() {
  if (S.phase !== 'play' || S.busy || V.turn !== 0 || !V.legal.length) return;
  let card = -1;
  if (S.settings.autoForced && V.legal.length === 1) card = V.legal[0];
  else if (S.settings.autoEquiv && V.legal.length > 1) card = M.on ? (V.auto ?? -1) : await call('auto_card', 0);
  if (card < 0) return;
  const hand = S.handNo, at = V.histLen;
  render(E(V.legal.length === 1 ? 'c.onlyCard' : 'c.sameCards', { card }));
  await sleep(M.on ? 500 : 450 * pace() + 150); // online a fixed wait, so the timing says nothing
  // Skip if anything moved on meanwhile (you played, undid, or started a new hand).
  if (S.handNo !== hand || V.histLen !== at || S.busy || S.phase !== 'play' || V.turn !== 0) return;
  humanPlay(card, true);
}
```

Tarneeb and 400: same, with the guard `V.phase !== 2` kept and the position key `V.tricksDone * 4 + V.trick.length`. Trex: guard `!playing()` kept, key `S.dealNo`/`V.hand.length`, and `auto_card` is asked only when `!isLayout()`.

- [ ] **Step 6: `humanPlay(card, auto = false)`** in each page: the undo point becomes `forced: legal.length === 1 || auto` (Leekha's local is `legal`, the others use `V.legal.length === 1 || auto`), and the coach block's condition `if (legal.length > 1)` (or `V.legal.length > 1`) becomes `if (legal.length > 1 && !auto)`. The online branch is unchanged.

- [ ] **Step 7: Run the page tests**

Run: `node tests/i18n.js && node tests/csp.js && node tests/ui.js`
Expected: all pass.

- [ ] **Step 8: Browser check** (preview server "leekha", clear the service worker first): solo Leekha with `autoEquiv` on; follow a suit with a run (for example holding g5 g6 g7 when g2 to g4 are out) and see the message and the highest card play; undo goes back past it; with the option off nothing plays. Repeat once in Trex during a trick contract.

- [ ] **Step 9: Commit**

```bash
git add web/*.js web/*.html
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -m "Pages: play equivalent cards automatically; online automatic plays wait 500 ms

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

### Task 3: Leekha saves every device option online

**Files:**
- Modify: `web/leekha.js:101-106` (`saveSettings`)

**Interfaces:**
- Consumes: `autoEquiv` from Task 2.
- Produces: `DEVICE_KEYS` in `web/leekha.js`.

- [ ] **Step 1: Write the check** in `tests/ui.js`? The page is DOM-bound, so this task is verified in the browser (Step 3). The change is one line.

- [ ] **Step 2: Implement**

```js
// The settings that belong to this device; online the rest of S.settings are the room's rules.
const DEVICE_KEYS = ['speed', 'autoForced', 'autoEquiv', 'stopAtPoints'];
function saveSettings() {
  let st = S.settings;
  if (M.on) st = S.solo = { ...S.solo, ...Object.fromEntries(DEVICE_KEYS.map(k => [k, S.settings[k]])) };
  try { localStorage.setItem('leekha-settings', JSON.stringify(st)); } catch (e) {}
}
```

Check where `startOnline` copies device settings from `S.solo` into `S.settings` and make it copy all `DEVICE_KEYS` too.

- [ ] **Step 3: Browser check**: two tabs (localhost and 127.0.0.1) with `wrangler dev`, open a Leekha room, turn `autoEquiv` on, reload: it stays on; leave the room: solo settings keep it and the solo rules are unchanged.

- [ ] **Step 4: Commit**

```bash
git add web/leekha.js
git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit -m "Leekha: save every device option while online

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
