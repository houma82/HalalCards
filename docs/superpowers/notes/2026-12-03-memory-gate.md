# Bot memory: gate report

Spec `docs/superpowers/specs/2026-12-03-bot-memory-levels-design.md`, tuning log `docs/superpowers/notes/2026-12-03-memory-tuning.md`, raw runs in `docs/superpowers/notes/2026-12-03-memory-runs/`.

## Result: missed in all four games

Forgetting works as designed, but it is too weak to build a ladder. At the strongest setting (rate 1000: a small card is forgotten after the next trick, kings and aces with even odds, the slow class one time in six), Expert beats Hard by 64% to 71% of games. That is one step at most. Normal and Easy would need weaker memory still, and there is none left, so the gate condition "Hard and Normal reach their step through memory alone" cannot hold in any game. Normal and Easy were therefore not tuned.

## Expert against Hard (60 game pairs per run, tune games)

| Hard's rate | Leekha | Tarneeb | 400 | Trex |
|---|---|---|---|---|
| 100 | 57.5% | | | |
| 250 | 58.3% | 62.5% | 57.5% | 64.6% |
| 500 | 62.5% | 62.5% | 59.2% | 69.2% |
| 750 | 62.5% | | | |
| 1000 | 70.0% (62.6% to 77.4%) | 66.7% (60.2% to 73.1%) | 64.2% (57.1% to 71.2%) | 70.8% (64.1% to 77.5%) |

Intervals are about plus or minus 7 points at this length. For scale, today's levels give Normal over Easy 75% to 88% and Hard over Normal 60% to 77%, using random moves and fewer samples.

## Expert's search

Tarneeb gains from 600 samples (55.3%, 50.6% to 60.1%, 5 ms per move); 400 (52.7%) and Trex (52.3% of games, though +3.2 points per deal) do not; Leekha stays at 1500.

## What forgetting looks like

`node scripts/memory_show.js <game> <rate> [seed]`. At rate 1000, by trick 5 seat 1 has forgotten, for example:
- Leekha: small cards g3 g6 y2 y3 y5 y11 b2 b8 b10 r2 r9, high g13 b13 r1, and that seat 0 is void in hearts; never the leekhas or passed cards.
- 400: small g2 g3 g7 y3 y9 y12 b7, high g1, and five hearts (trumps) r2 r5 r8 r12 r13.
At rate 300 the same seat forgets a handful of small cards by trick 8 and rarely a trump, which looks human.

## Why so little

The search imagines the hidden hands; a forgotten card is only one more card that might still be out. Most decisions depend on the cards in the seat's own hand, the current trick, the bids and the trumps, which never fade. Even a bot that remembers almost nothing beyond the last trick still searches well.

## Options

1. Stop here: revert the engine memory, or keep it unused (perfect memory everywhere plays exactly as before).
2. Use memory for one step only: Expert (perfect memory, best search) over Hard (rate around 1000), with Normal and Easy below made weaker as today (random moves and fewer samples). This breaks the decision of no random moves.
3. Make forgetting stronger and try again: let bids or trumps blur, forget the last trick, or let forgotten cards make the seat imagine wrong voids. Each is a new design question.
