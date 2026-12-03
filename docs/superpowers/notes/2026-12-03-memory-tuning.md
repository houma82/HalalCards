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
