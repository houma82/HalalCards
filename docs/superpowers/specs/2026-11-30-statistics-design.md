# Statistics: design

Approved in conversation with Ali on 2026-11-30 (approach A, parts 1 to 3).

## Goal

Show the player how they are doing over time and how well they play, in both Leekha and Tarneeb, kept on the device with no network.

Decisions:
- Purpose: results over time, and quality of play.
- Quality of play is judged two ways, shown separately: against the coach (fair, knows only what you could see) and against perfect play (all hands visible).
- The coach check runs on every decision, always, whatever the flag setting.
- Undo and replay: the last finish counts. Finishing a hand again replaces its record; replaying a finished game replaces its result.
- Improvement is shown as recent (last 20 games) against overall.
- Split by difficulty only (Easy, Normal, Hard). Other rules are recorded but do not split the numbers.

## What is measured

### Per hand

Common:
- `n`: the hand number in the game (Tarneeb thrown-in deals are not hands, as today).
- `undo`: 1 if this record replaced an earlier finish of the same hand, or the hand was finished after an undo, else 0.
- `coach`: `{ checked, mistakes, lost }`.
  - `checked`: your decisions that had more than one choice.
  - `mistakes`: those where your choice was at least the flag threshold worse than the coach's best: 1.5 points for a card or a Leekha pass, 0.03 game value for a Tarneeb bid or pass.
  - `lost`: the sum of (best minus yours) over all checked decisions, mistakes or not, in points for cards and passes. Tarneeb bids keep their own sum, `bidLost`, in game value, since the units differ.
  - Tarneeb trump choice is not checked (the coach does not cover it).
- `perfect`: `{ lost }` or `null`. The sum over your cards of (your card's perfect-play cost), from the same per-card values as the review's "Find my costly plays". `null` until the analysis finishes, and stays `null` if it never does, or if any of your positions came back with status 2 (unknown).

Leekha:
- `pts`: your points this hand; `team`: your team's points (partnership mode only, else `null`).
- Perfect-play cost of a card: its `dd_analyze` value minus the lowest value among the legal cards (points taken, lower is better), divided by 10. `dd_analyze` is called with `solo` 1 in individual mode, as the review does.

Tarneeb:
- `score`: your team's score change this hand.
- `bid`: 1 if your team won the auction with you as bidder, 2 if with your partner as bidder, 0 if the opponents won it.
- `made`: whether the contract was made (when `bid` is 1 or 2).
- Perfect-play cost of a card: the highest `dd_analyze` value among the legal cards minus your card's value (team tricks, higher is better), divided by 10.

### Per game

- `id`: random, made at `newGame`.
- `diff`: the difficulty at the start of the game. The whole game is filed under it.
- `rules`: a copy of the rule settings at the start (recorded, not used to split).
- `result`: `'win'`, `'loss'`, `'draw'` or `null` while unfinished. A game abandoned for a new one stays `null`: its hands count, it does not count in the win rate.
- `hands`: the hand records, in order.

## Figures shown

For the chosen game and difficulty, each as "recent" (the last 20 games, including the current one for per-hand figures) and "overall":
- Games finished, and win rate (draws count half). Unfinished games are left out of the win rate.
- Leekha: your points per hand, and your team's points per hand in partnership mode. Lower is better; the dialog says so.
- Tarneeb: your team's score per hand; contracts bid by you, and the share made.
- Coach: mistakes per hand, and points given up per hand (Tarneeb also bid value given up per hand, as a percentage of game chance).
- Perfect play: points (Leekha) or tricks (Tarneeb) given up per hand, averaged over the hands that have the figure.
- Hands finished after an undo or replay.

A figure with no data shows a dash. Recent and overall are equal until there are more than 20 games, and the dialog then shows one column.

## Storage

One localStorage key per game, `leekha-stats` and `tarneeb-stats`, holding:

```
{ v: 1,
  groups: { easy: G, normal: G, hard: G } }
G = { totals: T, games: [game, ...] }   // newest last, at most 21: the current game plus the 20 before it
T = sums over folded games: games finished, wins (draws as 0.5), hands, and the sum and count of every per-hand figure
```

When a game starts or finishes and a group holds more than 21 games, the oldest is folded into `totals` (finished or abandoned) and its hand records dropped. Overall figures are `totals` plus the stored games; recent figures are the stored games. Storage stays at a few tens of kilobytes.

Unreadable or wrong-version data is replaced by empty statistics (no error shown), as the settings loader does with bad settings. Every read and write is in try/catch: if storage is blocked, play goes on and statistics stay empty.

## Units

1. **`web/stats.js`** (shared by both pages, also loaded by Node tests, like `web/tarneeb-handtext.js`). Pure functions, no DOM, no storage:
   - `emptyStats()`
   - `startGame(stats, { id, diff, rules })`
   - `recordHand(stats, gameId, hand)`: replaces hand `hand.n` and drops any record with a higher `n`, and clears the game's `result` (an undo from the game-over dialog makes the game unfinished again until it finishes).
   - `setPerfect(stats, gameId, n, finishId, lost)`: fills in `perfect` only if the hand's stored `finishId` still matches, so an analysis that finishes after the hand was replayed is dropped.
   - `finishGame(stats, gameId, result)`: sets the result. `startGame` and `finishGame` both fold the oldest games past 21.
   - `summarize(stats, diff, game)`: returns the figures for the dialog, recent and overall.
   - `load(text)` and `dump(stats)`: parse and serialize with the fallback above.
   Each hand record carries a `finishId` (a counter kept in the stats object), new on every finish.
2. **Coach check** (in each page). When it becomes your turn to bid, pass or play and you have more than one choice, the page starts the coach's analysis at once (`analyze`, `bid_analyze`, or `pass_analyze`), so it thinks while you do. The result is kept for that position: "Show best play" and "Flag my mistakes" reuse it instead of running it again. When you choose, the page waits for the analysis if it is still running, adds the decision to the hand's running coach figures, and plays. The running figures are part of each undo point, so undoing a card also undoes its coach figures.
3. **Perfect-play worker** (in each page). A second engine copy in its own Web Worker (the existing worker file, a second instance). When a hand finishes, the page sends it the rules, the deal and every move; it rebuilds the hand and runs `dd_analyze` at each of your positions with the review's settings, then returns the summed cost. A new hand's analysis replaces an unfinished older one (that hand keeps `null`). Leaving the page drops it.
4. **Statistics dialog** (in each page). A "Statistics" button in the settings dialog opens it. A segmented control picks Easy, Normal or Hard, starting at the current difficulty. Rows show each figure with recent and overall columns. "Clear statistics" asks for confirmation and then clears this game's statistics only.

## Engine changes

- Leekha `analyze` and `pass_analyze` restore the random state when they return, as Tarneeb's coach exports do. The always-on coach check must not change the bots' play. This also fixes "Bots replay the same cards if you do, unless the coach ran in between", which no longer needs saying.
- Leekha gets `load_deal(leader)`: OUT[c] is the seat holding card c after passing (as Tarneeb's `load_deal`); it sets the hands, `dealt`, the leader and an empty history, so `play` and `dd_analyze` work from it. Returns 0 on a bad deal.
- Tarneeb: the perfect-play worker sets the same options, rebuilds with the existing `load_deal(dealer)`, replays the auction with `make_bid` from the hand's `bid_log` (suits from `bid_suits`, which the page may read once the hand is over), `set_trump` when the suit limit is off, then `play` for every card. No Tarneeb engine change is needed.

## Testing

- `tests/stats.js` (Node): record and replace hands, drop later hands on replace, game result cleared on replace and set on finish, folding past 20 games keeps overall figures equal to the sum over every game, stale `setPerfect` ignored, recent against overall split, summaries with no data, corrupted and wrong-version text loads as empty.
- `tests/coach_rng.js` (Node, Leekha): calling `analyze` and `pass_analyze` between bot moves leaves the bots' next moves unchanged.
- Leekha `load_deal`: a hand rebuilt from `dealt_list` and `history_card` gives the same `dd_analyze` values as the original engine at several positions.
- Tarneeb rebuild: the same check through `load_deal`, the bid log and `set_trump`.
- Browser checks: play a few hands in each game, undo and replay from the end-of-hand dialog, open the statistics, check the numbers by hand; corrupt the stored text and reload.
- Add the new Node tests to the deploy workflow and to the test list in CLAUDE.md.

## Out of scope

Charts, lists of past games, export or sync between devices, splitting by rules, achievements and records.
