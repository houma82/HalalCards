# Trex design

Status: approved in conversation by Ali on 2026-12-01; this written spec awaits his review.
House rules: `docs/rules/trex.md` (confirmed by Ali on 2026-12-01). This spec does not restate them.

## Goal

Trex becomes the fourth game in the app, with every feature Leekha, Tarneeb and 400 have (the parity table below
is the checklist), and computer players tuned to the same standard as the other games' bots.

## Decisions taken with Ali

- Its own engine and page, like Tarneeb and 400. The engine starts as a copy of Leekha's (`src/leekha.cpp`):
  penalty cards in no-trump tricks, individual or partnership play, and decisions everyone makes at once and
  reveals together (Leekha's passing, here doubling).
- Settings: Partnership or Individual, Kingdoms or Complex. Default Partnership Kingdoms.
- In partnership only team scores exist, also on the page and in statistics.
- The cards are dealt first; the owner then sees their hand and chooses alone.
- Arabic names: the game and the layout contract تريكس, King of hearts ختيار, Queens بنات, Diamonds ديناري,
  Tricks لطوش. Complex keeps its English name in Arabic text until Ali gives one (open point below).
- Order of work, each step with its own plan and Ali's OK before it starts:
  1. Solo play against the computer.
  2. Hand review, coach and claim.
  3. Tuning the computer players.
  4. Online play.

## Files

- `src/trex.cpp` builds to `web/trex.wasm` (`scripts/build.sh` builds it too). Same conventions as the other
  engines: card encoding `suit*13 + rank`, rank 12 the ace, results in `OUT`, `EXPORT`, no libc, no allocation.
- `web/trex.html` (markup and CSS), `web/trex.js` (its script), `web/trex-worker.js`, `web/text-trex.js`
  (prefix `tx.`), `web/trex-handtext.js` (the Copy hand format, shared with the tests).
- Shared files gain Trex where they list the games: `index.html` and `picker.js` (a fourth game card),
  `stats.js`, `sw.js`, `mp.js` (`GAMES`), `tests/i18n.js`, `tests/csp.js`, `tests/mp_names.js`,
  `server/games/trex.js` and `server/games/index.js`, `server/worker.js`.
- Step 1 checks that GitHub Pages serves `trex.html` as it is (it answers `400.html` with its own page, hence `four-hundred.html`).

## Engine

The engine holds one deal; the page holds the game around it, as in the other games.

Phases (`get_phase`): 0 choosing the contract, 1 doubling, 2 trick play, 3 layout play, 4 deal over.

Contracts: 0 King of hearts, 1 Queens, 2 Diamonds, 3 Tricks, 4 Trex, 5 Complex.

Main exports (names follow the other engines where the job is the same):
- `init`, `set_options(partnership)`, `set_persona(seat, sims, noise)`, `set_totals(a, b, c, d)` (per player;
  in partnership each seat holds its team's total), `set_remaining(seat, mask)` (contracts the owner may
  still pick, so bots and the coach choose among them), `set_kingdoms_left(n)`.
- `start_deal(owner)` deals and enters phase 0; `ai_contract(seat)`, `choose_contract(c)`.
- Doubling: `doublable(seat)` (the seat's king of hearts and queens, by contract), `ai_double(seat)` (a mask),
  `set_doubles(seat, mask)`, `apply_doubles()` once all four are in.
- Play: `legal_list`, `play(card)`, `ai_move`, table queries as in Leekha, `layout_list` (each suit's low and
  high end), `finish_order`, `deal_result` (each player's score change, summing to the contract's fixed total).
- `save_state`, `load_state` (undo and replay), `dealt_list`, `history_len`, `history_card`, `load_deal`
  (rebuild a finished deal for statistics, the review and online records).
- Later steps add the review, coach, claim and style exports listed below.

Deal over: King, Queens and Diamonds end once all their penalty cards are taken, Tricks and Complex after 13
tricks, Trex once three players are out (the last takes 50). A test plays thousands of random deals of every
contract, with random doubles, and checks every deal sums to its fixed total.

## Computer players

- Card play: determinization, as in the other games. Each sampled world is consistent with what the seat has
  seen (voids, cards played, doubles shown, layout passes: a player who passed holds no playable card), and each
  legal card is played out to the end with a fast playout policy. The score is the seat's own score change, or
  its team's.
- Trex layout playouts get their own policy: release cards that open a suit for yourself, hold cards that block
  opponents, and play out a run you own. Measured, not guessed (step 3).
- Contract choice: for each contract left, play the deal out on sampled worlds (the owner sees only their own
  hand) and pick the best value for the owner (not weighed by the scores: the owner plays every contract anyway).
- Doubling: compare playouts with and without each double; double when it gains.
- Levels per bot (Easy, Normal, Hard), set as in the other games and measured in step 3 to the same gaps.
- Styles, as in the other games (each style plays the search's choice unless its habit is within tolerance of
  the best, and a roll is under its rate; Steady draws no extra random numbers). Proposed set, from Leekha since
  Trex is also a penalty game: Steady, Careful (sheds its dangerous cards early), Gambler (doubles more, keeps
  high cards), Team player (partnership: protects its partner), Lone wolf (ignores its partner). Dials measured
  as a team against Steady, as for the other games.
- The coach never changes the bots' play: its exports restore the random state.

## Page

- Same table, four-color cards, header icons, Back guard, confirm dialogs and phone layout as the other pages.
- Contract panel: the owner sees the contracts left, by name; bots' choices show in the log.
- Doubling panel: tap the cards to double (like choosing a pass in Leekha), then confirm; all doubles appear
  together on the table and stay marked on the cards until they fall.
- Layout: during Trex the middle of the table shows four rows, one per suit, growing from the jack. Players who
  are out show their place and points; a player with no playable card passes with a short message.
- Score panel: team or player totals and a grid of kingdoms and contracts played (owner by contract), so you can
  see what is left.
- Settings in `trex-settings`: Partnership or Individual, Kingdoms or Complex, a level and a style per bot,
  speed, `autoForced`, `flag`; rules apply to the next game, as elsewhere.
- Statistics in `trex-stats` and `trex-stats-online`.

## Feature parity

Every row ships for Trex in the step named. "Same" means the shared code (`ui.js`, `mp-ui.js`, `mp-page.js`,
`stats.js`, `i18n.js`) or the same pattern as the other pages.

| Feature | In the other games | Trex | Step |
|---|---|---|---|
| Picker card, Solo or With friends, Join a room | all | same | 1 (friends in 4) |
| Header icons, Back guard, new game and leave confirmations, Main menu from the final score | all | same | 1 |
| English and Arabic, redrawn on switch, i18n tests | all | same, `text-trex.js` | 1 |
| Content Security Policy, script in its own file, offline cache | all | same | 1 |
| Install and update banners, phone layout, two-row hand | all | same | 1 |
| Four-color numbered cards, chips in play text | all | same; doubled cards marked | 1 |
| Animations, speed setting, reduced motion | all | same, plus a card flying to the layout | 1 |
| Raise then play on touch and keyboard | all | same | 1 |
| Level per bot, `fixLevels` | all | same | 1 |
| Bot styles, info popover, moods | all | styles proposed above, tuned in 3 | 1 (Steady), 3 (others) |
| Play only legal card automatically (`autoForced`) | all | same, also in the layout | 1 |
| Undo your last card, Replay hand | all | same; undo can go back to doubling, not to the contract choice | 1 |
| End-of-hand dialog with scores and totals | all | per deal, plus the kingdom grid | 1 |
| Early end of a deal | Leekha `stopAtPoints`, Tarneeb `endMade` | in the rules (King, Queens, Diamonds, Trex) | 1 |
| Statistics, solo and online tables, Clear | all | per contract figures | 1 (online figures in 4) |
| Coach: best play, Flag my mistakes, coach panel and bulb | all | cards, doubles and contract choice | 2 |
| Best play column (perfect-play line) | all | trick contracts and the layout | 2 |
| Hand review: step through, values per card, costly plays, Copy hand | all | same, `trex-handtext.js` | 2 |
| Claim (show the hands and play out) | Tarneeb, 400 | trick contracts | 2 |
| Perfect play figure in statistics | all | same | 2 |
| Coach figures in statistics | all | same | 2 |
| Measured levels and match script | all | `scripts/trex_match.js` | 3 |
| Online rooms, lobby, room rules, move timer, reconnect, late joiners, rematch | all | same; doubles held until all four are in, as Leekha's passes | 4 |
| Online review, Best play and Copy hand from the server record | all | same (`loadRecord`) | 4 |
| Online statistics | all | same | 4 |
| Server tests: module, privacy, fuzz, contract, client | all | same | 4 |

Things only one other game has (Tarneeb's dealing setting and bid reading) are not parity items.

## Hand review, coach and claim (step 2)

- Solver for the trick contracts: alpha-beta with a transposition table at trick boundaries, equivalent-card
  pruning and a bound from the penalty left, as Leekha's; approximate search with estimates early in the deal,
  exact near the end. Checked against brute force on endgames.
- Solver for the layout: perfect play with all hands visible over the finishing points, with a table keyed by
  the hands and the layout ends; approximate early, exact late; checked against brute force on small layouts.
  If exact search is too slow in practice the review shows estimated values, marked, as the other games do.
- `dd_analyze`, `dd_line_start`, `dd_line_step`, `dd_done` as in the other engines; values are the mover's score
  change (or its team's) x10.
- Coach: `analyze(seat, sims)` for cards, `double_analyze(seat)` for doubles, `contract_analyze(seat)` for the
  contract choice. Flag thresholds: 1.5 points for a card or a double, as Leekha; the contract threshold is set
  from measured spreads in this step.
- Claim in trick contracts: when the player on lead must win, or can lose, every remaining trick whatever the
  others do, checked against every defence in a test.

## Tuning the computer players (step 3)

- `scripts/trex_match.js`: compares the engine in the working tree with `HEAD` on duplicate deals (every deal
  played again with the seats turned so each side holds each hand), reporting points per deal for each contract
  and whole-game win rates with 95% intervals, and SPRT for early stops. Both engines are checked to agree on
  the rules after every step.
- Rules for results as for Leekha: run length fixed in advance, develop on tune deals, confirm once on confirm
  deals, test at Normal and rerun at Hard, keep the `--json` record of every decision.
- Mistake mining with the solver from step 2: where bots lose the most points, by contract and by lead, follow
  and discard, to choose what to improve first.
- Targets: searching bots clearly beat rule-of-thumb play in every contract; Normal beats Easy about 75 to 85%
  of games and Hard beats Normal about 60 to 75%, as measured for the other games. Results go into CLAUDE.md.

## Online (step 4)

`server/games/trex.js` wraps the engine like the other modules: the room's rules (partnership, Kingdoms or
Complex), the owner's choice, doubles held until all four are in and then revealed together, the timer choosing
for a player who runs out of time, records turned for each seat, and the game's end. A seat's hand and its
undeclared doubles are never sent to anyone else (`tests/mp_privacy.js`). The page uses `mp-page.js` and
`mp-ui.js` like the others. If any message format changes, protocol `VERSION` goes up and the server is
deployed before the pages.

## Testing

- `tests/trex_rules.js`: the engine against a separate JavaScript implementation of the rules on hundreds of
  random deals of every contract and both modes; fixed totals on thousands of deals; doubling arithmetic for
  each case in the rules file; layout legality and passing; early ends.
- `tests/trex_ai.js`, `tests/trex_review.js`, `tests/trex_claim.js`, `tests/trex_coach.js`,
  `tests/trex_styles.js`, and Trex cases in `tests/stats.js`, `tests/stats_engine.js`, `tests/stats_online.js`,
  `tests/i18n.js`, `tests/csp.js` and the `mp_*` tests, each in the step that adds the feature.
- Browser check of every step on desktop and phone width, in English and Arabic, with the console read.

## Open point

- An Arabic name for Complex, if players use one.
