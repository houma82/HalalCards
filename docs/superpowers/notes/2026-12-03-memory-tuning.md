# Bot memory: tuning log

Plan `docs/superpowers/plans/2026-12-03-bot-memory-levels-phase1.md`, spec `docs/superpowers/specs/2026-12-03-bot-memory-levels-design.md`. Every run's length was set before it started. Rates are per mille per trick for a small card (see the spec for the weights). Raw outputs and `--json` records are in `docs/superpowers/notes/2026-12-03-memory-runs/`.

## Expert's search (Task 7)

600 samples against 300 at Hard, perfect memory, 150 game pairs each, games from 0 (Trex tune deals):

| Game | Command | Win rate of 600 | Decision |
|---|---|---|---|
| Tarneeb | `tarneeb_levels.js hard,sims=600 hard 150` | 55.3% (50.6% to 60.1%) | Expert uses 600 |
| 400 | `400_levels.js hard,sims=600 hard 150` | 52.7% (47.9% to 57.5%) | stays at 300 |
| Trex | `trex_match.js --games 150 --cand-persona 600,0 --base-level hard` | 52.3% (47.7% to 57.0%); +3.22 (+1.22 to +5.23) points per deal | stays at 300 (the rule is games won) |

Tarneeb at 600 samples in Node: 5.1 ms per bot move on average, 31 ms at most over 312 moves, far under the 250 ms limit.

Expert's samples: Leekha 1500 (already measured as saturated), Tarneeb 600, 400 300, Trex 300.

## Ladder (Task 8)

Hard against Expert, 60 game pairs per run (Leekha `tournament.js --level hard --games 60 --base-opts forget=R`, Tarneeb `tarneeb_levels.js hard,sims=600 hard,sims=600,forget=R 60`, 400 `400_levels.js hard hard,forget=R 60`, Trex `trex_match.js --games 60 --cand-level hard --base-level hard --base-forget R`). Expert's win rate:

| R | Leekha | Tarneeb | 400 | Trex |
|---|---|---|---|---|
| 100 | 57.5% (50.6% to 64.4%) | | | |
| 250 | 58.3% (52.1% to 64.6%) | 62.5% (56.1% to 68.9%) | 57.5% (49.8% to 65.2%) | 64.6% (58.4% to 70.8%) |
| 500 | 62.5% (55.7% to 69.3%) | 62.5% (56.5% to 68.5%) | 59.2% (51.3% to 67.1%) | 69.2% (62.5% to 75.8%) |
| 750 | 62.5% (53.9% to 71.1%) | | | |
| 1000 | 70.0% (62.6% to 77.4%) | 66.7% (60.2% to 73.1%) | 64.2% (57.1% to 71.2%) | 70.8% (64.1% to 77.5%) |

1000 is the strongest forgetting the model allows, so memory gives at most one step. Normal and Easy were not tuned and the confirming runs were not made: the gate's condition that Hard and Normal reach their step through memory alone cannot hold. See the gate report.

## Revised ladder: samples first (60%), then memory (65%)

Ali revised the ladder at the gate (see the spec). Sample brackets, perfect memory everywhere, 60 game pairs each (tune games); the upper level's win rate:

| Step | Leekha | Tarneeb | 400 | Trex |
|---|---|---|---|---|
| Expert over Hard | 500: 52.5%, 200: 59.2% | 300: 55.8%, 150: 59.2% | 150: 50.0%, 75: 52.5%, 40: 60.8%, 20: 72.5% | 150: 54.2%, 100: 60.4%, 75: 64.6% |
| Hard over Normal | 100: 55.0%, 70: 58.3%, 50: 67.5%, 30: 67.5% | 40: 62.5%, 25: 58.3% | 15: 59.2%, 10: 69.2% | 60: 61.7%, 45: 58.8%, 35: 70.0% |
| Normal over Easy | 20: 60.0%, 12: 73.3% | 20: 54.2%, 16: 61.7%, 12: 70.0%, 8: 68.3% | 8: 53.3%, 6: 63.3%, 5: 65.8% | 30: 61.3%, 20: 71.3%, 12: 82.9% |

Samples chosen (Expert, Hard, Normal, Easy): Leekha 1500, 200, 60, 20 (Leekha's pass samples equal its play samples); Tarneeb 600, 150, 40, 16; 400 300, 40, 15, 6; Trex 300, 100, 50, 30.

Hard's forgetting rate with Hard's samples, Expert's win rate, 60 game pairs (tune games):

| Rate | Leekha | Tarneeb | 400 | Trex |
|---|---|---|---|---|
| 1 | 60.0% | | | 64.2% |
| 25 | 67.5% | 60.0% | 54.2% | 68.8% |
| 50 | 70.0% | 60.0% | 66.7% | 70.0% |
| 100 | 71.7% | 71.7% | 67.5% | 70.8% |
| 250 | 72.5% | 67.5% | 73.3% | 78.8% |

Rate 1 plays like rate 0, so the jump at low rates is real: at rate 25 a Leekha seat has forgotten about 5 cards by trick 12, at rate 100 about 16. Forgetting costs far more with fewer samples than with Expert's.

Confirming runs, Expert against Hard, 200 game pairs on fresh games (Leekha and Trex `--set confirm`, Tarneeb and 400 games from 5000):

| Game | Hard | Expert wins |
|---|---|---|
| Leekha | 200 samples, rate 15 | 62.3% (58.0% to 66.5%) |
| Tarneeb | 150 samples, rate 75 | 63.2% (59.3% to 67.2%) |
| 400 | 40 samples, rate 40 | 62.5% (58.6% to 66.4%) |
| Trex | 100 samples, rate 15 | 65.0% (60.8% to 69.2%) |

All four are within 62% to 68%. Normal and Easy with memory are not tuned yet: Ali is reconsidering memory (2026-12-03).
