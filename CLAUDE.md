# Leekha

Offline card game app for Leekha, the Lebanese Hearts variant, with computer players, a coach, and a double dummy hand review. Solo project by Ali (backend developer; C++, Java, TypeScript). Installable PWA served from GitHub Pages.

- Repository: https://github.com/houma82/Leekha
- Live site: https://houma82.github.io/Leekha/ (served under the `/Leekha/` path, so all URLs in the app are relative)

## Repository layout

- `src/leekha.cpp`: rules engine, AI, solver, review. Freestanding C++ (no libc, no allocation), compiled to WebAssembly.
- `web/`: the deployable site. `index.html` (all UI, CSS and JS in one file), `engine-worker.js`, `leekha.wasm` (built from `src/`, not committed), `sw.js`, `manifest.webmanifest`, icons.
- `scripts/build.sh`: builds `web/leekha.wasm`. `scripts/make_icons.py`: regenerates the icons. `scripts/make_screenshots.js`: regenerates the manifest screenshots. `scripts/tournament.js` (with `tournament-worker.js` and `tournament-stats.js`): compares two engine builds on duplicate deals.
- `tests/`: Node tests that load `web/leekha.wasm` directly, plus a Playwright PWA test. They were written during prototyping, so expect to tidy them.

`.github/workflows/deploy.yml` runs on every push to `main`: it builds the engine with clang 17, runs the engine tests, stamps `VERSION` in `sw.js`, and deploys `web/` to GitHub Pages.

## Game rules (as implemented)

52 cards, 4 players, 13 each. Points: queen of spades 13, ten of diamonds 10 (these two are the "leekhas"), each heart 1. Total 36 per hand.

Core rules:
1. Play is counterclockwise. In code, seats 0 to 3 are in play order and seat s passes to seat s+1.
2. Every hand, each player passes 3 cards to the player on their right. No hold hand.
3. First dealer is random; afterwards whoever took the queen of spades deals. The player to the dealer's right leads, so the dealer plays last on the first trick. Any card may be led, including hearts on trick 1, and points may be played on trick 1.
4. Forced leekha: a player holding a leekha must play it at the first opportunity where someone else would take it: (a) when they cannot follow the suit led, or (b) when following in the leekha's own suit and a higher card of that suit is already in the trick. Applies from trick 1.
5. Scores are kept per player. When anyone reaches 101 or more, the hand is played out and the highest score loses. In partnership mode partners keep separate scores and the losing player's team loses.
6. Ties at the top between opponents: the team with the higher combined score loses, otherwise a draw. Individual mode: a draw.
7. Taking all 36 points has no special effect. No doubling.

Optional rules (toggles in settings, all on by default):
- Partnership (partners sit across, seats 0+2 vs 1+3) or individual.
- Pass restriction: you may not pass the last of your cards in a suit unless every card passed from it is a leekha or higher (Q, K, A of spades; 10 to A of diamonds). So nobody can void hearts or clubs by passing.
- Queen first: void in the suit led and holding both leekhas, you must play the queen of spades.
- Avoid taking a leekha: if the trick already holds a leekha and you can follow suit under the currently winning card, you must play under it, even if your partner then takes it. Leekhas only, not hearts.

## Card design (UI)

An original numbered four-color deck. Keep it original: do not imitate the look of commercial card games.
- Colors: clubs green, diamonds yellow, spades blue, hearts red (CSS classes `.s0` to `.s3`).
- Ranks shown as numbers: 2 to 10, then 11, 12, 13 for J, Q, K, and 1 for the ace, which is the highest card.
- Leekhas (blue 12, yellow 10): dashed inner border, a star under the corner number, and a black badge with the penalty ("★ 13", "★ 10").
- Text refers to cards as "blue 12"; compact lists use colored number chips (`chip()` in index.html).

## Engine (`src/leekha.cpp`)

Card encoding: `c = suit*13 + rank`, suits 0 clubs, 1 diamonds, 2 spades, 3 hearts; rank 0 is the 2, rank 12 the ace. `QS = 36`, `TD = 21`. Hands are 52-bit masks in `u64`.

Key parts:
- `legalMask`, `applyMove`, `validPass`: the rules. `inferPlay` records public inferences per seat in `excl[]` (voids, and cards a forced rule proves a player does not hold).
- AI decisions (`evaluate`): determinization. For each sampled world (`sampleWorld`, consistent with `excl` and the cards this seat passed) and each legal card, play out the rest and score it. The objective is linear in each seat's points, with weights from the persona and a marginal cost that rises past 72 points (`setDecisionObjective`). Personas: `sims`, `noise`, `ws` (own points), `wp` (partner), `wo` (opponents), `risk` (blends the mean with the worst or best 30% of samples).
- Learned playout policy (`learnedPolicy`, off unless `policyKind` is 1): each legal card scores the weighted sum of `cardFeatures` (32 features from the playing seat's view: its own hand plus public information, never other hands), with one weight set each for leading, following and discarding, from the generated `src/policy_weights.h`. `scripts/policy_data.js` records the search's score for every card at every decision in self-play; `scripts/policy_train.js` fits softmax regression to them and writes the header. Design: `docs/superpowers/specs/2026-11-29-learned-rollout-policy-design.md`.
- Playouts: `policyMove` heuristic until `solveCards` cards remain, then the exact solver. The page calls `set_solver(0, 200)`, meaning pure heuristic playouts. The engine's own default is 20, which makes tests slow; set it to 0 in tests too, or change the default.
- Exact solver (`alphaBeta`): alpha-beta over single plays, transposition table at trick boundaries (Zobrist hash kept incrementally in `State.hash`), equivalent-card pruning (`reduceEquivalent`), and a bound from remaining points. An approximate mode looks `approxDepth` tricks ahead, then estimates with a playout that switches to an exact solve at 12 cards.
- Passing: heuristic danger scores (`topPasses`), or simulation of the 8 best candidates (`simulatePasses`) when the persona has enough `sims`. The page lets Normal and Hard bots simulate (1500 samples, as `passSims`); Easy uses the rule of thumb.
- Review: the deal after passing and every play are recorded. `dd_analyze(k, solo, nodeLimitK, approxDepth)` replays to position k and returns (card, value*10, status) triples, status 0 exact, 1 approximate, 2 unknown. The value is your team's final points (partnership) or your own (individual) with all hands visible.
- Exports (all `extern "C"`, results in the static `OUT` buffer at `out_ptr()`): init, set_options, set_persona, set_solver, set_totals, start_hand, hand_list, ai_pass, pass_analyze, valid_pass, apply_passes, get_turn, get_trick_len, get_trick_card, get_leader, get_tricks_done, get_hand_pts, get_qs_taker, last_trick_card, last_trick_leader, legal_list, play, ai_move, analyze, dealt_list, deal_leader, history_len, history_card, dd_analyze, dd_done, save_state, load_state (32 slots holding the full hand state including the random state; used for undo and replay), set_seed (reseeds only the random stream; used by the tournament harness), dd_line_start(solo, k) and dd_line_step(nodeLimitK, approxDepth) (the perfect-play line from position k, one card per call; OUT[0..3] each seat's points, OUT[4] 1 if any choice was estimated), set_policy(0 hand-written, 1 learned), feat_count, feat_ptr, card_features(seat, card) and card_features_blind (the learned policy's 32 features of a card in the game in play, in a float buffer; returns the situation 0 lead, 1 follow, 2 discard), policy_pick(seat).

Build: `sh scripts/build.sh` (any clang with the wasm32 target plus lld works; on macOS, Apple clang with Homebrew's `lld`). Run it after cloning: the tests and local preview need `web/leekha.wasm`. The module has no imports. CI uses clang 17; other versions produce different bytes with the same behavior.

Tests: `node tests/rules_crosscheck.js`, `node tests/solver_vs_bruteforce.js` and `node tests/save_restore.js`, `node tests/dd_line.js`, `node tests/policy_features.js`, `node tests/policy_train.js`, `node tests/tournament_stats.js` and `node tests/tournament_runs.js` (seconds each, non-zero exit on failure; the last needs clang with lld).

## Page (`web/index.html`)

Single file, plus `engine-worker.js`, which loads the engine in a Web Worker. The page calls exports with `call(fn, ...args)` or `list(fn, ...args)` (for exports that write OUT); every reply updates `V`, a snapshot of the table (turn, trick, hand, legal cards, points, last trick), and `render()` reads only `V`. `S.busy` blocks input while a call that changes the game is running.
- Seats: 0 You (bottom), 1 Rami (right), 2 Nada (across, partner), 3 Ziad (left).
- Difficulty: Easy 40 samples with 22% random moves and rule-of-thumb passing, Normal 300 and 3% with simulated passing, Hard 1500 and 0 with simulated passing. Styles: Steady, Careful, Gambler, Team player, Lone wolf (`STYLES`).
- Coach: "Show best play" ranks your legal cards (or simulates passes during passing and preselects the best); "Flag my mistakes" warns when your card was at least 1.5 points worse than the best.
- End-of-hand table: Hand, Best play, Total. Best play is each player's points on the perfect-play line from the deal after passing (all hands visible; individual mode uses the review's objective, you against the other three), computed in the worker one card at a time (`computeBestLine`, about 5 seconds) and stopped by a new hand, undo or replay (`stopBestLine`, which also calls `dd_done`).
- Hand review dialog: step through the hand with all hands visible, double dummy values per card, a "Find my costly plays" scan, and "Copy hand" (`handText`), which copies the hand as four compact lines for replaying it exactly: rules, bots, scores before the hand, dealer and leader; each seat's pass; the hands after passing; every trick. Seats are 0 to 3, cards are g/y/b/r plus the shown rank (for example b12 is the queen of spades).
- Playing a card: a mouse click plays it; touch, pen and keyboard raise it first (`S.raised`) and play on a second tap. Tapping elsewhere or Escape lowers it.
- Animations (`flyIn`, `sweepTo`) use the Web Animations API: a played card flies from your hand or the bot's seat into the trick, and a finished trick sweeps to the winner. The animation speed setting (`SPEEDS`: slow, normal, fast, off) scales the movement and the pauses between plays and applies without a new game. With reduced motion, cards fade instead of moving.
- Undo and replay (`S.undo`): engine slot 1 is saved when passing starts and slot 2 + trick number before each of your plays, each paired with the page state (`undoPoint`). Undo takes back your last card with the bot cards after it, back to passing at most; Replay hand restores slot 1 with the scores from the start of the hand. Both work from the end-of-hand dialog too. Bots replay the same cards if you do, unless the coach ran in between (it uses the same random state).
- After passing, play waits on a panel showing the three cards you received (phase `received`, `startPlay`); they stay highlighted in your hand until your first play. Illegal cards are strongly dimmed.
- Optional (Play and display settings, off by default, apply at once): `autoForced` plays your card when only one is legal (`maybeAutoPlay`; undo skips such forced plays), `stopAtPoints` ends the hand once all 36 points are taken (`handOver`).
- Phone held upright: the hand wraps into two rows of up to 7 cards (`--cw`), and the table gives up one row's height.
- Layout: desktop two columns; phone portrait fits the table and hand on one screen (media query at 600px).
- Settings persist in localStorage under `leekha-settings`.

## PWA

- `sw.js` is cache-first over a fixed file list. The repository copy says `leekha-dev`; the deploy workflow replaces it with `leekha-<commit>-<run>` so every deploy reaches installed copies. A waiting worker triggers the "A new version of Leekha is ready" banner; tapping Update activates it and reloads.
- iPhone shows a one-time "Add to Home Screen" hint. Chrome and Android catch `beforeinstallprompt` and show an Install banner ("Not now" is remembered under `leekha-install-dismissed`) plus an Install app button in the settings dialog. On phones the table shrinks by the banner's height (`--banner-h`).
- The manifest has two screenshots for the install dialog. Regenerate them with `node --experimental-websocket scripts/make_screenshots.js` (headless Chrome, Node built-ins only). They are not in the offline cache.
- No external requests: system fonts only.

## Findings from prototyping

- The rules engine matched an independent JavaScript implementation across 300 hands and all rule combinations. The solver matched brute-force minimax on 340 endgame positions.
- Strength: Normal bots take about 10 points per hand against 26 for a heuristic-only player; Hard beat Easy 13 to 23 points per hand.
- Prototyping (120 deals) found no gain from the exact solver in playouts or from simulated passing. Remeasured with the tournament harness on 2026-11-29 at Normal, 10000 deals each: the solver from 16 cards gave +0.03 (-0.16 to +0.23) points per hand, so it stays off (and it makes thinking about 5 times slower); simulated passing with 1500 samples gave +1.22 (+1.00 to +1.44) on tune deals and +1.27 (+1.05 to +1.49) on confirm deals, so Normal bots now simulate their passes (about 50 ms for three bots). The prototype's 120 deals were simply too few. Playout policy round 1 (SPRT, H1 +0.25, all rejected): no random moves in playouts (-0.07 after 7600 deals), 1 in 32 random (+0.01, 12000), playing highest when you can't duck and the trick holds points (-0.44, 2400), discarding spade K/A first while the queen is out (-0.27, 3200), the same plus high diamonds (-0.28, 4000). Shedding high cards early hurts in playouts. Round 2: leads ranked by how many unseen lower cards of the suit are out, avoiding sure winners while points are out and allowing a leekha lead that can only lose, was accepted (+0.47 after 4000 tune deals) and confirmed (+0.51, +0.30 to +0.72, 10000 confirm deals), so it is now in policyMove. Rejected in round 2: the same random numbers for every candidate card in evaluate (+0.02) and also in pass simulation (-0.01), last player shedding the top card on a clean trick (-0.15), void-aware leads (-0.07), counting a partner as winning only when nobody can overtake (-0.07). Round 3, from common Lebanese guidelines, all rejected: leading a low last club or heart (-0.07), reading low club or heart leads as probable voids in sampleWorld (-1.23 after 600 deals: these bots lead low from length, so the signal is false), both together (-0.98), leading low in the leekha's suit while holding it (-0.61) or after passing it to the next seat (-0.05). Estimates after a sequential stop are rough. Mistake mining (`scripts/mine_mistakes.js`, 3000 bot hands, 78000 positions solved exactly from trick 5): bots lose 18.4 points per hand to double-dummy play across both teams, 10.1 of it on leads (mostly the suit), about 5.7 following too low, and only about 1.1 on partner errors (overtaking, dumping on, or catching the partner's leekha). Lead features screened offline against the true costs gave a combined rule: +12 per card held in the suit (prefer short suits), +20 when an opponent is known void, +40 for leading the suit of a leekha you hold. Accepted at +0.63 on tune deals and confirmed at +0.29 (+0.08 to +0.50) on 10000 confirm deals; now in policyMove. Short suits alone (+0.07) were rejected and leekha-suit alone (+0.28) accepted, so the parts interact. Reading other players (redrawing sampled worlds whose earlier plays the playout policy would not have made), partner only or all three, at two strengths: all rejected, -0.07 to +0.06. The hand-written policy agrees with the search only about half the time, so it is a poor model of real play; retry reading once a learned policy predicts the search well. Learned playout policy round 1 (3000 self-play hands, 109000 training decisions, temperature 1): on held-out decisions it gave up 0.544 points per decision against 0.621 for the hand-written policy (better on leads and discards, equal on following), but in the tournament it was rejected at -0.91 per hand, and learned leads and discards with hand-written following (policy=2) at -0.25. An independent review found the cause: the learned policy had no random jitter (the spec asked for one), so every imagined hand followed one scripted line. With jitter 0.5 the same weights measured -0.02 (-0.49 to +0.46) over 2000 deals, and used directly as a player without search the learned policy beats the hand-written one by about +1.4 points per hand. Jitter (`policyJitter`, default 0.5, `set_policy_jitter`, harness `jitter=`) is now in; the policy stays off (policyKind 0) until a jittered version wins. Charged for its own random moves, the offline comparison is 0.605 against 0.621 (following is worse, 0.617 against 0.565). It is 3.5 times slower per move (4.3 ms at Normal). Round 2 of the learned policy (SPRT, all rejected): sampling the playout card from the learned probabilities instead of jitter, at temperature 0.5 (-0.37), 1 (-0.13) and 2 (-0.45); jitter 0.5 (-0.18), 1 (-0.42) and 2 (+0.02 after 13800 deals); learned leads and discards with jitter 0.5 (+0.05 after 19400); retrained without near-tied decisions (score spread under 0.25 points, a fifth of the data), hybrid at jitter 0.5 (-0.07) and fully learned at jitter 2 (-0.15). The learned policy predicts the search better but does not make the search stronger, so it stays off. Overall, today's engine against the engine from before the strength work (commit 1e87932, rule-of-thumb passing), 10000 confirm deals at Normal: +2.10 points per hand (+1.88 to +2.32), 16.95 against 19.05 points per hand. Over whole games to 101 (`--games 2000`, confirm deals, 9.0 hands per game): today's engine wins 63.5% of games (62.2% to 64.9%), 2542 of 4000. Of the 2000 pairs, 1076 were split (each engine won with the same cards), 733 won by today's engine both times and 191 by the old one, so the deal's luck still decides about half the pairs. For scale, Hard against Normal (same engine, 1500 samples and no random moves against 300 and 3%), 2000 game pairs: Hard wins 59.1% (57.8% to 60.5%) and takes 1.66 fewer points per hand.
- Tournament harness validation (2026-11-29, Normal, 12 threads on an M-series Mac, about 100 deals a second): self-play with independent random streams gave intervals of -0.37 to +0.26 (tune) and -0.17 to +0.47 (confirm) points per hand over 4000 deals each; the per-deal standard deviation is about 10.3 points per hand. Normal against Easy settings: +7.2 points per hand (6.7 to 7.7) over 2000 deals. SPRT accepted that gap after 200 deals and rejected self-play after 5600. Results are identical on 1 and 8 threads. Shared-stream mode, checked with an engine that plays the same strategy but draws one extra random number per move: +0.04 (-0.15 to +0.24) over 10000 tune deals and -0.23 (-0.45 to -0.01) over 8000 confirm deals, pooled about -0.08 plus or minus 0.15, so no bias; the second interval is the expected occasional 1-in-20 miss.
- Exact double dummy solves are feasible for roughly the last 8 to 10 tricks; earlier positions use the approximate mode (1 to 3 seconds per position).

## Bot strength experiments

`node scripts/tournament.js` compares the engine in the working tree (candidate) with `HEAD` (baseline) on duplicate deals: every deal is played twice with the teams swapped, and both engines get every pass and play and are checked to agree after each step, so a candidate that changes a rule or the dealing stops the run. It reports the gain in points per hand saved by the candidate (positive is better) with a 95% interval. `--games N` instead plays N pairs of whole games to 101 under the real rules (running totals passed to the bots, whoever took the queen of spades deals next, the end-of-game rules in `gameOutcome`), each pair with the teams swapped and hand i of a game dealt the same cards in both copies; it reports the candidate's win rate (draws count as half) with a 95% interval. The two copies drift apart once the scores differ, so pairing helps less than for single deals. `--help` lists the options. Design: `docs/superpowers/specs/2026-11-28-tournament-harness-design.md`.

Rules for trustworthy results:
- Decide the run length before starting. A fixed run (`--deals`, default 10000, about plus or minus 0.2 points per hand) shows no estimate until it ends; don't stop it early because a number looked good. To stop as soon as the answer is clear, use `--sprt`, which tests for a gain of at least `--h1` (default 0.25) with 5% error rates.
- Develop against the default `tune` deals. Before committing a change, confirm it once with `--set confirm`, which uses deals the change was never tuned on.
- Test at Normal; rerun promising changes with `--level hard`.
- Keep the `--json` record of any result a decision is based on.

Both engines continue the deal's random stream by default, so an engine against itself scores exactly 0 on every deal. This only lowers the noise for changes that leave the bots' use of random numbers almost untouched (a small persona tweak); once the two sides draw differently, the noise is the same as with independent streams, and no bias was found either way. `--independent-rng` gives each side its own stream, for checking the statistics with self-play. Engine builds are cached in `.tournament/` (git-ignored) by commit and by source hash.

## Roadmap

Now: nothing scheduled. Pick the next item from Later with Ali.

Later: a proper tournament harness and better playout heuristics for bot strength, an Arabic right-to-left interface, the games 400 and Tarneeb, statistics, multiplayer.
