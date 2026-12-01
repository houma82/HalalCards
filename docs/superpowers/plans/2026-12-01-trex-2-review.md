# Trex step 2: review, coach and claim Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trex gets what the other games have after a hand: a perfect-play solver with the hand review, Best play column and Copy hand, the coach (cards, doubles, contract choice) with Flag my mistakes, the claim in trick contracts, and the coach and perfect-play figures in statistics.

**Architecture:** The engine (`src/trex.cpp`) gains an alpha-beta solver over both kinds of play (trick contracts and the layout) with the same export names and value conventions as `src/400.cpp`, two coach exports and the claim. The page mirrors `web/four-hundred.js` for the coach, review, claim and Best play, and a second engine copy works out perfect play for statistics through a new `Stats.perfectTrex`.

**Tech Stack:** freestanding C++ to wasm (clang, lld), plain browser JavaScript, Node tests.

**Spec:** `docs/superpowers/specs/2026-12-01-trex-design.md` (section "Hand review, coach and claim (step 2)" and the feature parity table). House rules: `docs/rules/trex.md`.

## Global Constraints

- No packages, no libc, no allocation in the engine; results in `OUT`; the module has no imports.
- Every interface text in English and Arabic (`tx.` keys in `web/text-trex.js`), no Latin letters in the Arabic, `tests/i18n.js` passes.
- No inline script; `tests/csp.js` passes; new scripts are listed in `web/sw.js`.
- The coach never changes the bots' play: every coach export restores the random state.
- Plain English, no em or en dashes, in code, comments, docs and commits.
- Commit as houma82 with the Co-Authored-By line.

## Review Focus

1. A layout position where the mover has no playable card: the review, the line and the costly-plays scan step over the pass instead of stalling or valuing a card the player never had.
2. An early-ended trick contract (King, Queens, Diamonds): the review stops at the last trick played; the line and perfect play never ask for a card after the deal is over.
3. Individual mode: values are the mover's own score change (the other three against them), in partnership the team's; the scan's costs use the same side as the dialog.
4. Undo, replay or a new deal while the Best play line or the perfect-play worker is still running: stale results are dropped and never shown on the wrong deal.
5. Coach on the doubling and contract panels: hint and flag use values for the cards and contracts actually open, and a stale analysis from an earlier position is never shown.

---

### Task 1: Solver and review exports

**Files:**
- Modify: `src/trex.cpp`
- Create: `tests/trex_review.js`

**Interfaces:**
- Produces (exports): `dd_analyze(k, nodeLimitK, approxDepth)` writes (card, value x10, status) triples for the player to move after the first k history entries (a pass counts as an entry) and returns their count, 0 when that player must pass or the deal is over; status 0 exact, 1 estimated, 2 unknown. Value: the mover's side's final score change for the deal (the team's in partnership, the mover's own otherwise), with all hands visible, the mover's side maximizing and everyone else minimizing.
- `dd_line_start(k)`, `dd_line_step(nodeLimitK, approxDepth)`: one move of the perfect-play line per call (passes are applied inside the step), OUT[0..3] each seat's points so far on the line, OUT[4] 1 if any choice was estimated; returns the cards still to be played, 0 once the deal is over.
- `dd_done()`: the next analysis starts with fresh tables.
- `dd_solve_current(nodeLimitK)`: test helper, the exact value for the side of the seat on turn from the live position, or -100000 over budget.
- `history_list()`: the whole history in OUT (passes as 52).
- Internal: `startSt`, the state when play began (set where the phase becomes 2 or 3, in `choose_contract` and `apply_doubles`), saved in snapshots.

Design:
- Objective seat `me` fixed per search. `isMax(p)`: `sameTeam(p, me)` in partnership, `p == me` otherwise. Terminal value: `valueFor(st, me)` as an int.
- Bounds: trick play: `lo = cur - maxLoss`, `hi = cur + maxGain` over the penalty cards still in hands or in the trick (doubled cards counted at 2b against, b for), plus 15 per trick left in Tricks and Complex. Layout: the finishing awards not yet given (from {200,150,100,50} minus those taken): `lo = cur + smallest k`, `hi = cur + largest k`, k = members of me's side still holding cards.
- Table: one `DT` of 2^18 entries as 400's, value stored as final minus current value so a key needs no scores. Trick play: at trick boundaries, key = hands, leader, me. Layout: every node, key = hands, the eight layout ends, turn, me.
- Moves: `ddReduce` as 400's, but a card joins a run only when its penalty and doubled state equal the run's; layout: no reduction; a layout node with no legal card has the single child "pass".
- Estimates as 400's: past `approxDepth` tricks (trick play) or `4 * approxDepth` moves (layout) from the root, with more than 16 cards left, play the policy forward to 16 cards and solve exactly.

- [ ] **Step 1: Write the failing test** `tests/trex_review.js`: (a) for 120 random deals of every contract and both modes, play random legal moves until 8 to 12 cards are left in hands (trick play: at a trick boundary or mid trick; layout: any point), then compare `dd_solve_current(50000)` with a brute-force minimax written in the test with `save_state`/`load_state` (slot = depth) over `legal_list`/`play`/`pass_turn`, value `get_pts` of the side of the seat on turn at the root; (b) for 30 of those positions, each card's `dd_analyze` value equals the brute-force value after that card; (c) `dd_line_start(k)` then steps until 0: the final OUT[0..3] equal the points of a deal played on with the line's cards, and with exact status the side's total equals the root value; (d) a layout position where the mover must pass returns 0 from `dd_analyze`; (e) early-ended deals: `dd_analyze(history_len())` returns 0.
- [ ] **Step 2: Run it** `node tests/trex_review.js`. Expected: fails (`dd_solve_current is not a function`).
- [ ] **Step 3: Implement** the solver and exports in `src/trex.cpp`; `sh scripts/build.sh`.
- [ ] **Step 4: Run** `node tests/trex_review.js`, then `node tests/trex_rules.js` and `node tests/trex_ai.js`. Expected: all pass; print the time per first-card analysis at 1500K nodes and 1 trick ahead for each contract (target under 1 s in Node).
- [ ] **Step 5: Commit** "Trex solver: perfect play for trick contracts and the layout, checked against brute force".

### Task 2: Coach exports and the claim

**Files:**
- Modify: `src/trex.cpp`
- Create: `tests/trex_coach.js`, `tests/trex_claim.js`

**Interfaces:**
- `double_analyze(seat, sims)`: (doubling bit index, gain x100) pairs for each card the seat may double, from `doubleValues`; restores the random state.
- `contract_analyze(seat, sims)`: (contract, value x100) pairs for each open contract of the seat (from `set_remaining`), from `contractValues` (value relative to the contract's fair share, so contracts compare); restores the random state.
- `claim_seat()`: in trick play at a trick boundary with at least 2 tricks left, the leader if every card in the leader's hand is higher than every card of its suit in the other hands; else -1.
- `claim_move()`: plays the next card of the claim (leader: its highest card; others: their lowest card of the suit led, else their lowest card) and returns `play`'s result; -2 when there is no claim in progress.

- [ ] **Step 1: Write the failing tests.** `tests/trex_coach.js`: after `analyze`, `double_analyze` and `contract_analyze`, `ai_move`/`ai_double`/`ai_contract` return what they returned before (save_state, call, load_state, compare); outputs list exactly the doublable cards and the open contracts; the best `contract_analyze` value is `ai_contract`'s choice at noise 0 with the same seed. Also measure the coach's own spread: run `analyze` at 300 sims on 200 positions with two seeds and print the mean absolute difference of the best card's value, likewise for doubles and contracts (the flag thresholds are set from these, Task 4). `tests/trex_claim.js`: for 400 random deals of contracts 0, 1, 2, 3 and 5 played randomly, whenever `claim_seat()` returns s, a depth-first search over every defence (claimer follows the claim line, the others try every legal card) finds that s wins every remaining trick, and `claim_move` played to the end gives the same points as that search; count claims (expect more than 50).
- [ ] **Step 2: Run them.** Expected: both fail (missing exports).
- [ ] **Step 3: Implement**; build.
- [ ] **Step 4: Run** both tests plus `trex_rules`, `trex_ai`, `trex_review`. Expected: pass; record the measured spreads in the ledger.
- [ ] **Step 5: Commit** "Trex coach for doubles and the contract choice, and the claim".

### Task 3: Hand text and statistics

**Files:**
- Create: `web/trex-handtext.js`
- Modify: `web/stats.js`, `web/sw.js`, `tests/stats.js`, `tests/stats_engine.js`, `web/text-common.js` (only if a new stats key is needed)

**Interfaces:**
- `TrexText.handText(r)` and `TrexText.parseHandText(text)`, r = `{ rules: { mode: 'team'|'solo', kind: 'kingdoms'|'complex' }, levels: [3], totals: [4], owner, contract, doubles: [[card, seat], ...], dealt: [4][13], hist: [cards, 52 for a pass] }`. Text: `trex1 rules=<t|s><k|c> level=a,b,c totals=a,b,c,d owner=o contract=c`, `doubles card:seat ...`, `hand` four hands, `play` the history with `-` for a pass (cards as g/y/b/r plus the shown rank).
- `Stats.perfectTrex(api, rec, opts)` with rec = `{ rules: { partnership }, owner, contract, doubles, dealt, hist, claimAt }`: rebuilds the deal (`load_deal(owner)` with the deal in OUT, `choose_contract`, `set_doubles` per doubler, `apply_doubles`), steps through the history (`pass_turn` for 52), and sums over your positions with more than one legal card the best value minus your card's value from `dd_analyze`. Null when the deal cannot be rebuilt or any of your positions has no value.
- `ROWS.trex` gains the coach rows (`COACH`) and `stats.perfectPts` before `UNDO`.

- [ ] **Step 1: Write the failing tests.** `tests/stats.js`: Trex hands with coach figures show the coach rows, and a hand with `perfect` shows the perfect row; `tests/stats_engine.js`: for 10 random Trex deals of each contract, `perfectTrex` on a played deal returns a number >= 0, returns 0 when seat 0 played the line's own card at every position (play the deal with `dd_analyze`'s best card for seat 0 and bots for the others), and returns null for a history with an illegal card; a round trip through `handText`/`parseHandText` keeps every field.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Implement**; add `trex-handtext.js` to `sw.js`.
- [ ] **Step 4: Run** `node tests/stats.js`, `node tests/stats_engine.js`, `node tests/i18n.js`, `node tests/csp.js`. Expected: pass.
- [ ] **Step 5: Commit** "Trex hand text and perfect play in statistics".

### Task 4: Page: coach, claim, review and Best play

**Files:**
- Modify: `web/trex.html`, `web/trex.js`, `web/text-trex.js`, `web/text-common.js` (shared keys only if missing)

Mirror `web/four-hundred.js` (its coach, claim, review, Best play and perfect-play code) with these Trex specifics:
- Coach panel under Scores (bulb button, Flag my mistakes toggle saved as `flag` in `trex-settings`), the phone's Hint button. Cards: `analyze(0, 300)` (seat 0's persona is a Hard bot). Doubling: `double_analyze(0, 300)`: Show best preselects the doubles with positive gain; Flag warns when the chosen set loses more than the threshold against the best set (the sum of the positive gains minus the chosen gains). Contract: `contract_analyze(0, 300)`: Show best highlights the best open contract; Flag warns when the chosen contract is worse than the best by more than the threshold. Thresholds from Task 2's measured spreads (at least twice the spread, rounded up), constants `FLAG_CARD`, `FLAG_DOUBLE`, `FLAG_CONTRACT` in `trex.js`, ledgered.
- `coachCheck` per position (deal counter, phase, history length) shared by hint, flag and statistics; `S.coachRun` counts checked decisions, mistakes and points lost, part of each undo point and recorded with the hand.
- Claim (`claimEnd` setting, on by default): at the start of a trick in a trick contract, `claim_seat()`; the panel shows every hand with the claimer outlined; Continue plays the rest with `claim_move()` quickly; the statistics' perfect play skips the claimed cards (`claimAt`).
- End-of-deal dialog: Best play column, each side's points on the perfect-play line (`computeBestLine` in the worker, one `dd_line_step(1500, 1)` per call, stopped by a new deal, undo or replay with `dd_done`), marked "about" when estimated; Review hand button.
- Review dialog (as the 400 page's): step through every move including passes ("passes" shown, no values), all hands visible, the layout or trick in the middle, each legal card's value with the best marked, Find my costly plays (exact values: any loss; estimated: 10 points or more), Copy hand (`TrexText.handText`).
- Perfect play for statistics in `pworker` with `Stats.perfectTrex`, dropped when stale (`finishId`).

- [ ] **Step 1: Write the page code and texts.**
- [ ] **Step 2: Run** `node tests/i18n.js`, `node tests/csp.js`, `node tests/stats.js`. Expected: pass.
- [ ] **Step 3: Browser check** (desktop and phone width, English and Arabic, console read): hint and flag on a card, a double and a contract choice; a claim; the review stepping over a layout pass and an early-ended deal; Copy hand; Best play; statistics coach and perfect rows; undo while Best play runs.
- [ ] **Step 4: Commit** "Trex page: coach, claim, hand review and Best play".

### Task 5: Docs and CI

**Files:** `CLAUDE.md` (Trex section: solver, coach, claim, review; tests line), `.github/workflows/deploy.yml` (`trex_review`, `trex_coach`, `trex_claim`).

- [ ] **Step 1: Update both files; run the full suite.** Expected: all pass.
- [ ] **Step 2: Commit** "Document the Trex review, coach and claim; CI runs their tests".
