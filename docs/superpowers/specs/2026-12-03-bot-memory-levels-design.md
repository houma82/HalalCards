# Bot levels with memory

Status: approved 2026-12-03; ladder revised at the gate on 2026-12-03 (see "Revision at the gate").

## Goal

Add a fourth bot level, Expert, that forgets nothing and searches as well as the engine can, and rebuild Hard, Normal and Easy below it so that each level beats the one below it in about 70% of whole games. The lower levels get weaker by forgetting what has been played, the way people do, not by random moves. All four games, solo and online.

The work is split by a gate: the engine and the measurements come first, and the pages and the server change only if the measurements show that forgetting works (see "Gate").

## Decisions taken with Ali

- Step size: each level beats the one below about 70% of whole games (accepted range 67% to 73%). Expert should then beat Easy around 90%.
- No random moves at any level. Weakness comes from forgetting. If forgetting alone cannot make Easy weak enough, Easy also imagines fewer deals; random moves are not brought back.
- Saved levels keep their names: a bot saved as Hard stays Hard and becomes a little weaker. New games start every bot at Normal, as today.
- Forgetting model: cards and inferences fade by importance and age (model 1 of the three discussed; a window of recent tricks and a fixed memory size were rejected).
- Tuning comes before any page work, and the change goes ahead only if it proves effective.

## Revision at the gate (2026-12-03)

Forgetting alone gave Expert at most 64% to 71% against Hard at the strongest rate, one step at most (`docs/superpowers/notes/2026-12-03-memory-gate.md`). Ali's decisions (revised twice the same day; this is the final form):
- Expert: the most samples and perfect memory.
- Samples first: with perfect memory everywhere, each level's samples are set so it loses about 60% of games to the level above (accepted 57% to 63%). Hard has fewer samples than Expert.
- Then memory: each level below Expert gets a forgetting rate that widens its step to about 65% (accepted 62% to 68% on the confirming run), with the levels at their tuned samples. Each level's rate is at least the rate of the level above. Still no random moves.
- So Expert beats Easy about 85% (three 65% steps).

This replaces the 70% step, the 67% to 73% range and the condition that Hard and Normal reach their step through memory alone. The gate now holds for a game when every step is in range on its confirming run and the visible check looks human.

## Levels

| Level | Memory | Search |
|---|---|---|
| Expert | perfect | today's Hard: 1500 samples in Leekha, 300 in the others (more if step 1 of the tuning shows a gain), no random moves |
| Hard | strong | as Expert |
| Normal | medium | as Expert unless tuning needs fewer samples |
| Easy | weak | as Expert, or fewer samples if forgetting alone is not enough |

Memory strength is one number per level per game, found by tuning.

## What a bot remembers

After each trick, every bot seat may forget some of what it knew.

Can fade:
- Played cards. Each card the seat still remembers is rolled once per finished trick. The chance to forget it is the level's base rate times the card's importance factor:
  - Never: the leekhas in Leekha (the table's points give them away).
  - Slow: trumps in Tarneeb, hearts in 400, the contract's penalty cards in Trex (the king of hearts in King and Complex, queens in Queens and Complex, diamonds in Diamonds and Complex).
  - Medium: aces and kings.
  - Fast: every other card.
- Inferences from play: voids and the cards a forced rule proves a player does not hold (`excl` in each engine). Medium rate.

Never fades:
- The seat's own hand, the current trick and the last finished trick (the page shows it).
- Bids, trumps and the contract (on screen). Later bids in a hand still read every bid.
- The cards the seat passed in Leekha, and what it received.
- Trex's shown 2s and doubled cards (on screen until played).

Once forgotten, a card or inference stays forgotten for that seat until the end of the hand. Memory starts full each hand.

Only card play is affected. Bidding, trump choice, Trex's contract choice and doubling, and Leekha's passing happen before any trick, so nothing has faded yet. Styles and moods work unchanged on top of any level.

## Engine

Each engine (`src/leekha.cpp`, `src/tarneeb.cpp`, `src/400.cpp`, `src/trex.cpp`) gets its own copy; they share no code.

- State per seat: a 52-bit mask of forgotten played cards and the forgotten part of its inferences, plus the seat's memory strength. Both are part of the saved state, so undo, replay and `load_state` restore them.
- Fading runs when a trick finishes, for seats 1 to 3 with a strength below perfect. Seat 0 (the human) never fades, and neither do the coach exports (`analyze`, `bid_analyze`, `pass_analyze`, `contract_analyze`, `double_analyze`) or the review and claim, which see everything as today.
- Rolls come from the engine's own random stream. A seat with perfect memory draws no extra random numbers, so Expert plays exactly like today's Hard, card for card.
- Imagining hidden hands (`sampleWorld`, `sampleWorldBids` and the Trex equivalent): the pool is the unseen cards plus the seat's forgotten cards. Each other player's hand size is known exactly, so each imagined deal first picks at random which pool cards are still held (as many as there are empty slots) and treats the rest as played; then it deals them as today. Forgotten inferences are dropped from the constraints that deal must respect. Playouts, scoring and the choice run unchanged.
- New exports in all four engines: `set_recall(seat, strength)` (the name avoids Leekha's existing `set_memory`, which is the Tilted mood), and `forgotten_list(seat)` (the forgotten cards, for tests and the visible check).

## Tuning (phase 1)

Per game, with the existing match scripts given a memory option per side (`scripts/tournament.js --games`, `scripts/tarneeb_levels.js`, `scripts/400_levels.js`, `scripts/trex_match.js --games`):

1. Expert's search, Tarneeb, 400 and Trex only: 300 against 600 samples over whole games. More samples are kept only if they win with the interval above 50% and a bot move on a mid-range phone stays under about a second. Leekha keeps 1500 (more already measured as no gain).
2. Hard: short runs to bracket the memory strength where Expert wins 70%, then one confirming run on fresh deals with its length fixed in advance (150 to 300 game pairs).
3. Normal against Hard, then Easy against Normal, the same way. If Easy still wins more than 33% against Normal at the weakest memory, lower its samples.
4. Ladder check: Expert against Easy, expected around 90%.
5. Visible check: a few hands per game at Easy and Normal, listing what each bot forgot, to confirm the mistakes look human (small cards first, trumps rarely).

Keep the `--json` record of every run a decision is based on, and note the results in CLAUDE.md's level notes per game.

## Gate

After phase 1, report to Ali per game: the strengths found, every step's win rate with its interval, the ladder check, how much of the weakening came from memory and how much from fewer samples, and examples from the visible check. Ali decides per game whether to continue.

The change counts as effective for a game when all of these hold:
- Each of the three steps is within 67% to 73% on its confirming run.
- Hard and Normal reach their step through memory alone, with Expert's samples.
- The visible check shows human-looking mistakes.

A game that misses keeps today's levels, and its engine changes stay unused (perfect memory everywhere) or are reverted, as Ali chooses.

## Pages and server (phase 2, only after the gate)

- Levels: each game's `LEVELS` gains Expert, with each level's memory strength and samples; the level menus and the online room dialog list four levels, each with a one-line description (for example "Hard: forgets some small cards", "Expert: remembers every card"). English and Arabic text (Expert: خبير); `tests/i18n.js` covers the new keys.
- Saved settings: level names unchanged; unknown names load as Normal (`fixLevels`).
- Online: room rules accept `expert` as a bot level, a protocol change, so `VERSION` goes to 7 and the server is deployed before the pages are pushed. The game modules in `server/games/` send each bot's memory strength with its level.
- Coach: unchanged. It stays a perfect-memory bot (now Expert strength); its thresholds do not change.
- Statistics: games already record their bot levels; Expert games show under their own name.
- Copy hand texts (`web/*-handtext.js`): `level=` accepts `expert`; older texts read as before.

## Tests

Per engine:
- Expert (perfect memory) matches the engine before this change card for card on fixed seeds.
- A seat never forgets its own hand, the current or last trick, the leekhas (Leekha), bids, passed cards or shown cards.
- Over many hands, fast cards fade more often than medium ones, and medium more often than slow ones.
- Undo, replay and `load_state` restore each seat's memory exactly.
- Imagined deals keep every hand at its true size and never deal a card the seat holds or can see.
- The coach exports give the same results whatever the bots' memory.

Phase 2 adds the existing page, protocol and i18n tests for the new level.

## Out of scope

- Forgetting for the human player or a "memory aid" for them.
- Forgetting bids or the contract.
- Random moves at any level.
- Changing styles, moods or the coach.
