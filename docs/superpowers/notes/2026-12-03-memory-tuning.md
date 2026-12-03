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

