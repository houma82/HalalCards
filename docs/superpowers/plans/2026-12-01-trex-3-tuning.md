# Trex step 3: tuning the computer players

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Measure and improve the Trex bots, set the three levels to the same gaps as the other games, and add the four bot styles with moods.

**Architecture:** A match script plays two engine builds (or two levels or styles) against each other on the same deals with the sides swapped, in worker threads, and reports points per deal by contract and game win rates. A mining script finds where bots lose points against perfect play. Engine changes are accepted only on measured gains. Styles follow the habit pattern of the other engines: the search runs unchanged, and a style's habit card is played when it is within the style's tolerance of the best and a roll is under its rate.

**Tech Stack:** C++ engine compiled to WebAssembly (`src/trex.cpp`), Node scripts with `worker_threads`, the page `web/trex.js`.

**Spec:** `docs/superpowers/specs/2026-12-01-trex-design.md` (sections "Computer players", "Feature parity", "Tuning the computer players (step 3)"). Rules: `docs/rules/trex.md`.

## Global Constraints

- No packages; Node built-ins only. Node 26.12.1.
- Engine stays freestanding (no libc, no allocation); `sh scripts/build.sh` builds it.
- The coach never changes the bots' play: every analysis export restores the random state.
- Steady draws no extra random numbers, and rate 0 reproduces Steady card for card.
- Results rules as for Leekha: run length fixed in advance, develop on tune deals, confirm once on confirm deals, test at Normal and rerun at Hard, keep the `--json` record of every decision.
- Targets: searching bots clearly beat rule-of-thumb play in every contract; Normal beats Easy about 75 to 85% of games, Hard beats Normal about 60 to 75%.
- Plain English in all text, no em or en dashes; English and Arabic for every page string.

## Review Focus

1. The match script's two engines drifting apart (a candidate that changes dealing or a rule): the run must stop with the deal and step, not report a number.
2. Individual mode in the match script: "candidate side" is two seats out of four, so a game win is the top seat being one of them; draws count half.
3. Styles in individual mode: Team player has no partner, so its habit must never fire; Lone wolf in individual mode is the same as Steady.
4. The coach in a seat next to styled bots: analyze, contract_analyze and double_analyze still restore the random state and never apply habits.
5. Saved settings with an unknown style name, or a style saved for seat 0: load as Steady.

---

### Task 1: Match script

**Files:**
- Create: `scripts/trex_match.js` (main thread and worker in one file)
- Test: `tests/trex_match.js`

**Interfaces:**
- Produces: `node scripts/trex_match.js [options]`. Options: `--base <ref|working|file.wasm>` (default HEAD), `--cand <working|file.wasm>` (default working), `--level L` (both sides), `--cand-level L`, `--base-level L` (easy, normal, hard, policy), `--cand-style N` with `--tol`, `--dtol`, `--rate`, `--mode team|solo` (default team), `--kind kingdoms|complex` (default kingdoms), `--games N` (whole games, default 300) or `--deals N` (single deals), `--set tune|confirm`, `--threads N` (default cores less 2), `--sprt` with `--h1 P` (points per deal, default 3) and `--max N`, `--json file`.
- Levels inside the script: `easy {sims 40, noise 0.22}`, `normal {60, 0.1}`, `hard {300, 0}`, `policy` (cards by `policy_pick`, contract by `ai_contract` at 8 samples, no doubles). The page's LEVELS are changed in Task 4; the script's copy follows.
- Engines: built like `scripts/tournament.js` (`git archive <commit> src scripts` into `.tournament/<commit>/`, `working-<hash>` for the working tree), file `web/trex.wasm` in that folder.

Algorithm for one game pair (game g, deal seeds `S = base + g * 100 + i`; tune base 0, confirm base 10,000,000):
- Copy c in {0, 1}: candidate seats are those with `(s & 1) === c` (seats 0, 2 in copy 0; 1, 3 in copy 1). Each copy runs both engine instances in lockstep: `init(S)`, `set_options(mode)`, personas per seat, `set_totals`, `set_kingdoms_left`, `set_remaining` for the owner, `start_deal(first deal ? -1 : owner)`. After `start_deal`, `dealt_list` of every seat must match between the two instances, else stop with "engines disagree: game g deal i: dealing".
- Each decision is asked of the engine owning that seat (`ai_contract`, `ai_double` for every seat with a doublable card, `ai_move`); the decision is applied to both instances (`choose_contract`, `set_doubles` then `apply_doubles`, `play` or `pass_turn`), and both must return the same result value and then agree on `get_turn`, `get_phase` and the four `get_pts`; else stop with the game, deal, step and what differed.
- Owners: the first deal's owner is `get_owner()` after `start_deal(-1)`; a kingdom is 5 deals (Kingdoms: contracts 0 to 4 open, mask 31) or 2 deals (Complex: contracts 4 and 5, mask 48); then the owner moves to `(owner + 1) & 3`. Totals add `get_pts` after each deal (in team mode the scorer reads team sums).
- Per deal record: contract, candidate side points less baseline side points (sum of the two candidate seats less the other two).
- Game result: team mode, candidate team total against the other team (win 1, draw 0.5, loss 0). Solo mode: 1 when the highest seat total is a candidate seat alone, 0.5 when the top is shared between both sides, 0 otherwise.
- Pair value: mean of the two copies. Deal-pair gain: mean of the two copies' per-deal differences (deal i of copy 0 against deal i of copy 1, which have the same cards).
- Report: games won with a 95% interval (normal approximation over pairs), points per deal gained with an interval, the same by contract (from deal pairs whose contracts match in both copies; the count shown), deals per second, and for a styled candidate the habit plays per bot per deal (`habit_count`, when the engine exports it).
- SPRT on deal-pair gains (Gaussian, the variance estimated as it runs): H0 gain 0, H1 gain h1, alpha = beta = 0.05; stop at accept or reject or `--max` deals.
- `--deals N` plays N single deals per side (no game), each deal's owner `i % 4`, contract by the owner's engine, kingdoms open mask 31 and every deal a fresh game state (totals 0).

- [ ] **Step 1: Write the failing test** `tests/trex_match.js`: run `node scripts/trex_match.js --base working --games 6 --threads 2 --json <tmp>` and assert from the JSON: `gain === 0` and every by-contract gain 0 (the same engine on both sides plays identical copies), `winRate === 0.5`; then `--cand-level hard --base-level policy --deals 40 --base working --threads 2` and assert gain > 0. Then point `--base` at a file engine built from `src/trex.cpp` with `-DTREX_TEST_DRIFT` (Task 1 adds `#ifdef TREX_TEST_DRIFT` that changes the dealing seed) and assert the script exits non-zero with "engines disagree".
- [ ] **Step 2: Run it** `node tests/trex_match.js`. Expected: FAIL, script missing.
- [ ] **Step 3: Implement** `scripts/trex_match.js` as specified, and the `TREX_TEST_DRIFT` hook in `src/trex.cpp` (in `start_deal`, xor the seed with 1 when defined; not in the shipped build).
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Commit** "Trex match script: two engines on the same deals with the sides swapped".

### Task 2: Mistake mining

**Files:**
- Create: `scripts/trex_mine.js`

**Interfaces:**
- Consumes: `dd_analyze(k, nodeLimitK, approxDepth)` (Step 2), `history_len`, `analyze`.
- Produces: `node scripts/trex_mine.js [deals] [level] [cards]`: plays bot self-play deals at the level (default 1500 deals, normal), every contract equally often, both modes; at each bot decision with 2 or more legal cards and at most `cards` cards left in all hands (default 24, exact solves), records the loss of the bot's card against the best card (`dd_analyze(history_len(), 50000, 0)`, exact only) by contract and situation (lead, follow, discard, layout). Prints average points lost per deal by contract and situation, and the 5 costliest patterns as positions.

- [ ] **Step 1:** Write the script; run it for 300 deals as a check and read the output (no unit test: it is a measurement tool, and its solver calls are tested by `tests/trex_review.js`).
- [ ] **Step 2:** Run 1500 deals; save the table to the ledger.
- [ ] **Step 3: Commit** "Trex mistake mining".

### Task 3: Playout and search changes, each measured

**Files:**
- Modify: `src/trex.cpp` (playout policy, contract choice, doubling)
- Test: `tests/trex_ai.js` (legality and determinism still hold), `tests/trex_review.js`, `tests/trex_coach.js`

Candidates, in order, guided by Task 2's table (skip any the table shows is small):
1. Layout policy: the current `layoutPolicy` against a plain one (lowest legal rank distance from the jack, random ties), to show the layout rules earn their place (spec: "Measured, not guessed").
2. The largest trick-play loss from the mining table (lead, follow or discard rule).
3. Contract choice near the end of the game: in the last kingdom, the owner's contract value adds the change in its standing (spec: "weighed by the scores as the game nears its end"); measured with whole games.
Each candidate: `node scripts/trex_match.js --sprt --level normal` on tune deals; accepted only on SPRT accept, then confirmed by a fixed `--deals 4000 --set confirm` run whose interval is above 0; rerun at `--level hard` with `--deals 2000`. Keep each `--json` in `.superpowers/trex-tuning/` (git-ignored) and the figures in the ledger. A rejected candidate is reverted.

- [ ] **Step 1:** For each candidate: implement, `sh scripts/build.sh`, `node tests/trex_ai.js && node tests/trex_review.js && node tests/trex_coach.js`, measure, accept or revert.
- [ ] **Step 2: Commit** accepted changes, each as its own commit with its numbers in the message.

### Task 4: Levels

**Files:**
- Modify: `web/trex.js` (`LEVELS`), `scripts/trex_match.js` (its copy)

- [ ] **Step 1:** Measure with whole games, 300 game pairs each, fixed in advance: Normal against Easy, Hard against Normal, and Normal against policy by contract with `--deals 2000`.
- [ ] **Step 2:** If a gap is outside its target, adjust samples and random moves (Easy between 10 and 40 samples, 0.2 to 0.35 noise; Normal 30 to 100 samples, 0.05 to 0.1), remeasure with a fresh 300-pair run each, at most three rounds; then set `LEVELS` in both files.
- [ ] **Step 3: Commit** "Trex levels measured" with the figures.

### Task 5: Styles in the engine

**Files:**
- Modify: `src/trex.cpp`
- Create: `tests/trex_styles.js`

**Interfaces:**
- Produces exports: `set_style(seat, id)` (0 Steady, 1 Careful, 2 Gambler, 3 Team player, 4 Lone wolf; out of range is Steady), `set_style_dials(seat, cardTol, dblTol, rate)`, `get_style(seat)`, `habit_count(seat)` (habit plays that differed from the best choice), all part of `save_state`.
- Habits, applied in `ai_move` after the search and in `ai_double` after the gains (never in `analyze`, `contract_analyze`, `double_analyze`):
  - Careful (sheds its dangerous cards early): in a trick contract, the legal cards that cannot take the trick and carry a penalty, else the highest card that cannot take the trick; in the layout, none.
  - Gambler (doubles more, keeps high cards): cards: when following or discarding, the lowest legal card; doubles: doubles any card whose gain is above minus `dblTol`.
  - Team player (partnership only): when its partner is winning the trick, the legal cards that carry no penalty and stay under the partner's card; when an opponent is winning, the costliest legal card that does not take the trick.
  - Lone wolf (partnership only): the card best for its own points: the search's own-score average per card is kept alongside the team score; the habit set is the card with the best own score.
  - The habit card is the best-valued card in the habit set; played when the set's best is within `cardTol` points of the search's best and `rndF() < rate`; rate 0 draws nothing.
- Moods (`moodDials`, from `totals` and `kingdomsLeft`): in the last kingdom (`kingdomsLeft <= 1`) while the bot's side leads, tolerance and rate halve; behind the leader by more than 150 points (Kingdoms) or 100 (Complex) before the last kingdom, tolerance times 1.5 and rate plus 0.1 (rate 0 stays 0).
- Starting dials (cardTol, dblTol, rate), tuned in Task 6: Careful (3, 0, 0.8), Gambler (3, 5, 0.8), Team player (4, 0, 0.9), Lone wolf (4, 0, 1).

- [ ] **Step 1: Write the failing test** `tests/trex_styles.js`: (a) Steady and each style at rate 0 play every deal card for card like a fresh engine with no style, over 40 deals of each contract; (b) with each style at its dials, `habit_count` > 0 over 60 deals and every played card is legal; (c) Team player and Lone wolf in individual mode never count a habit; (d) `analyze`, `contract_analyze` and `double_analyze` give the same values with or without a style on that seat; (e) `save_state` and `load_state` keep the style; out-of-range ids read as Steady.
- [ ] **Step 2: Run it.** Expected: FAIL, `set_style` missing.
- [ ] **Step 3: Implement**, build.
- [ ] **Step 4: Run** `node tests/trex_styles.js && node tests/trex_ai.js && node tests/trex_coach.js`. Expected: PASS.
- [ ] **Step 5: Commit** "Trex bot styles: habits and moods".

### Task 6: Style dials measured

- [ ] **Step 1:** Each style as a team against Steady at Normal, 300 game pairs (`--cand-style N --base working --level normal --games 300`), reporting win rate and habits per bot per deal. Target as the other games: visible (0.3 or more habit plays per bot per deal where the situation allows) at a cost that keeps the win rate above about 40%. Adjust dials at most twice per style, each with a fresh run.
- [ ] **Step 2:** Set `STYLE_DIALS`; commit "Trex style dials measured" with the figures.

### Task 7: Styles on the page

**Files:**
- Modify: `web/trex.js`, `web/trex.html`, `web/text-trex.js`

- [ ] **Step 1:** Settings: a style per bot (select next to its level, as Tarneeb and 400), saved as `styles` in `trex-settings` (seat 0 null; unknown names load as Steady), applied with the next game (`S.rules.styles`), sent with `set_style` before each deal; the style name is shown next to the bot's name; the info button opens `UI.stylePopover` with each style's description. Texts `tx.style.*` and `tx.styleDesc.*` in both languages.
- [ ] **Step 2:** Run `node tests/i18n.js && node tests/csp.js && node tests/ui.js`. Expected: pass. Browser check at desktop and phone width, English and Arabic, console read.
- [ ] **Step 3: Commit** "Trex page: bot styles".

### Task 8: Docs and CI

- [ ] **Step 1:** CLAUDE.md Trex section: match script, mining, accepted and rejected changes with figures, levels with figures, styles with dials and figures; tests line. `.github/workflows/deploy.yml`: `tests/trex_styles.js` and `tests/trex_match.js` (if under 30 s).
- [ ] **Step 2:** Full suite. Commit "Document Trex tuning, levels and styles".
