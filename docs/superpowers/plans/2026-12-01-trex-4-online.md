# Trex Step 4: Online Play Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trex rooms on the multiplayer server and the Trex page playing them, with the same lobby, timer, reconnect, review, Copy deal and online statistics as the other three games.

**Architecture:** A new game module `server/games/trex.js` wraps `web/trex.wasm` behind the Room's game contract (the same one Tarneeb, 400 and Leekha use). The game's progress between deals (first owner, kingdom, used contracts, results) lives in the Room's `carry`. Doubles are held in the module until every seat that may double has declared, then applied together, as Leekha's passes are. The page reuses `mp-page.js` and `mp-ui.js`; the client reader in `web/mp.js` gets strict Trex checks.

**Tech Stack:** Plain JavaScript (no packages), the Trex wasm engine, Cloudflare Worker and Durable Objects (existing), Node tests with fakes.

**Spec:** `docs/superpowers/specs/2026-12-01-trex-design.md` (section "Online (step 4)"), house rules `docs/rules/trex.md`.

## Global Constraints

- No packages, no Node-only APIs in `server/` (the same code runs on Cloudflare).
- Every client message is checked strictly; every server message is read strictly by `web/mp.js`; a seat's hand and its undeclared doubles never reach anyone else.
- Room rule values are booleans or integers (the client reader refuses strings), so the game kind is `complex: false | true`.
- If any message format of the existing games changes, protocol `VERSION` goes up and the server is deployed before the pages. Adding a game is not such a change.
- Plain English in texts; every page text in English and Arabic (`tests/i18n.js`).
- Content Security Policy unchanged; `tests/csp.js` passes.
- Commit as houma82 (`362426530+houma82@users.noreply.github.com`), messages end with the Co-Authored-By line.

## Review Focus

1. A player who reconnects in the middle of the doubling phase: their own declared mask comes back in the view, nobody else's does, and the shared deadline is not restarted by each declaration.
2. A room restarted (deploy) in the middle of a deal, and in the first deal of a game (owner = the 7 of hearts holder): `load` must rebuild the same owner and the same position.
3. A layout seat with no legal card whose player is away or out of time: the server passes for them; a human's client sends `{ pass: 0 }` itself.
4. The last deal of the game: `over` names the winners (both partners, or the top seats on a tie) and a rematch starts a fresh kingdom sequence.
5. A hostile client sending a double mask with cards it does not hold, a contract already used, or a pass while holding a legal card: refused with no effect.

---

### Task 1: The server module

**Files:**
- Create: `server/games/trex.js`
- Modify: `server/games/index.js`, `server/worker.js`, `server/room.js` (the shared deadline for simultaneous phases), `tests/mp_helpers.js` (a Trex test player), `tests/mp_contract.js` (accept `winners`), `tests/mp_games.js`, `tests/mp_privacy.js`, `tests/mp_fuzz.js`, `tests/mp_room.js`

**Interfaces:**
- Produces module `{ id: 'trex', wasm: 'trex.wasm', rules: { partnership: [true, false], complex: [false, true] }, create, publicMove, turnRecord, turnScores, turnOver }`.
- Moves: `{ contract: k }` (owner, phase choose, k open), `{ double: mask }` (mask a subset of `doublable(seat)`, 0 for none, phase double), `{ play: c }`, `{ pass: 0 }` (layout, only with no legal card).
- Phases (`phase()`): `'choose'`, `'double'`, `'play'` (tricks and layout), `'handOver'`.
- View (turned for the viewer): `{ phase, turn, owner, contract, leader, tricksDone, trick, counts, points, lastTrick, lastLeader, layout (8 ints: low, high per suit, -1 before the jack), doubled (flat card, seat pairs, after the reveal), dblDone (4 booleans), myDouble (-1 or own mask), doublable (own mask), open (the owner's open contracts mask), used (4 masks), results (list of [owner, contract, d0, d1, d2, d3]), kingdom, dealsDone, hand, legal }`.
- Record: `{ owner, contract, doubles (pairs [card, seat]), dealt, play (52 is a pass), points (4), delta (4) }`.
- Over: `{ winners: [seats] }` (partnership: the top team's two seats, or all four on a tie).
- Room: `turnKeyNow` treats `'double'` like `'pass'` (one deadline for everyone).

- [ ] **Step 1: Failing tests.** `tests/mp_helpers.js` MOVES.trex: owner chooses its lowest open contract, doubles nothing, plays the first legal card, passes when it has none. `tests/mp_games.js`: (a) only the owner may choose, only open contracts; (b) doubling waits for all four seats that can double, an early declaration changes nobody else's view, a mask with an undoubled-able card is refused; (c) a pass with a legal card is refused; (d) a Complex game ends after 8 deals with `over.winners`, scores equal for partners; (e) the first deal's owner is the 7 of hearts holder and `load` rebuilds it. `tests/mp_privacy.js` adds Trex and fails on another seat's double mask in an event. `tests/mp_fuzz.js` adds Trex. `tests/mp_contract.js` accepts `winners`.
- [ ] **Step 2: Run** `node tests/mp_games.js`. Expected: FAIL (no trex module).
- [ ] **Step 3: Implement** the module (begin/startHand/load with `carry`, holding doubles, bots through `set_remaining`, `ai_contract`, `ai_double`, `ai_move`), index, worker import, room deadline.
- [ ] **Step 4: Run** `node tests/mp_contract.js && node tests/mp_games.js && node tests/mp_privacy.js && node tests/mp_fuzz.js && node tests/mp_room.js && node tests/mp_cloudflare.js && node tests/mp_worker.js`. Expected: PASS.
- [ ] **Step 5: Commit** "Trex rooms on the server".

### Task 2: The client reader

**Files:** Modify `web/mp.js`, `tests/mp_client.js`.

**Interfaces:** `GAMES.trex = 'trex.html'`, `ONLINE` adds `'trex'`, `GAME_CHECKS.trex = TREX { view, move, record, scores, over }` matching Task 1's shapes exactly; another player's double reads as `{ double: true }`.

- [ ] **Step 1: Failing test:** `tests/mp_client.js` feeds every message of real Trex games (both rule sets) through `MP.read`, and checks junk views, records and moves are refused.
- [ ] **Step 2: Run**, expect FAIL. **Step 3: Implement.** **Step 4: Run** `node tests/mp_client.js`, PASS. **Step 5: Commit** "Trex in the online client's reader".

### Task 3: Online statistics

**Files:** Modify `web/stats.js`, `tests/stats_online.js`.

**Interfaces:** `Stats.onlineHand('trex', m, rules)` returns `{ ...gameInfo, hand: { delta, contract, ... }, perfect }` in the same form `recordStats` files solo Trex deals, and `perfect` in the form `Stats.perfectTrex` reads (`rules.partnership`, owner, contract, doubles, dealt, hist, claimAt: null).

- [ ] **Step 1: Failing test** in `tests/stats_online.js`: real server records turned for every seat give each seat its own figures; a rematch starts a new game.
- [ ] **Step 2-4:** run, implement, run `node tests/stats_online.js && node tests/stats.js`. **Step 5: Commit** "Trex online statistics".

### Task 4: The page online

**Files:** Modify `web/trex.html` (scripts `mp.js`, `mp-ui.js`, `mp-page.js`; the room dialogs' markup and CSS as in `four-hundred.html`; `online` class hiding solo controls), `web/trex.js`, `web/text-trex.js`, `tests/mp_names.js`, `tests/i18n.js` if it lists pages.

**Interfaces:** `startOnline(code)`, `createOnline()`, `onlineLobby`, `onlineView`, `onlineHandOver`, `loadRecord(rec)`, `onlineTimer`, `recordOnlineStats`; moves sent with `M.conn.send({ t: 'move', m })`; `TX_RULES` for the room dialog (partnership, Kingdoms or Complex).

- [ ] **Step 1:** Wire it as 400 does: `?room=` starts online, `?friends=1` creates; solo controls hidden online; the view drives the table, contract panel (owner only), doubling panel (declare once, then "Waiting for the others"), layout passes sent automatically; events log choices, doubles (once revealed) and plays; a deal's end loads the record into the page's engine for the deal dialog, Best play, the review and Copy deal; Next sends `next`, Rematch `rematch`.
- [ ] **Step 2:** Run `node tests/i18n.js && node tests/csp.js && node tests/ui.js && node tests/mp_names.js && node tests/mp_page.js`. Browser check with `wrangler dev` and two tabs (`localhost` and `127.0.0.1`), a whole Complex game in partnership, desktop and phone, English and Arabic, console read.
- [ ] **Step 3: Commit** "Trex page: online play".

### Task 5: Docs, CI, deploy

- [ ] **Step 1:** CLAUDE.md (Trex online, server module list, roadmap), deploy.yml (no new test files unless added), `scripts/mp_smoke.js` unchanged.
- [ ] **Step 2:** Full suite. Commit "Document Trex online play".
- [ ] **Step 3:** Deploy the server, run `node scripts/mp_smoke.js https://halalcards-rooms.houma.workers.dev`, push the site, check the live page.
