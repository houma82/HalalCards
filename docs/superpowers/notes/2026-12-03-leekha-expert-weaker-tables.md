# Leekha Expert at tables with weaker players

2026-12-03. Does the card-location model (Expert) still help when the other players are weaker, and does training on weaker and styled play, or a different trust, help it there? Answer: Expert stays as it is.

## How it was measured

Whole games to 101, 600 game pairs per run, tune deals, `--level hard`. `node scripts/tournament.js --guest easy|normal` puts a stand-in player at seat 0 in both copies (the page's Easy or Normal settings, cards chosen by the baseline engine with no card model), so the candidate is that player's partner in one copy and its opponent in the other.

## Results

Today's Expert against Hard: 53.4% (51.4% to 55.5%) with an Easy player at the table, 57.3% (54.9% to 59.6%) with a Normal one (62.4% with four bots, confirm deals).

Retrained on mixed tables (`node scripts/belief_data.js --mix`: each seat a random page level, Easy, Normal or Hard, and half of them a style other than Steady; 20000 hands, seed 31), against today's Expert:

| Table | Mixed data only | Mixed plus the Hard data |
|---|---|---|
| Four bots | 47.1% (44.6% to 49.6%) | 48.3% (45.9% to 50.7%) |
| Easy player | 50.7% (48.7% to 52.8%) | 50.6% (48.6% to 52.5%) |
| Normal player | 47.8% (45.3% to 50.2%) | 49.3% (47.0% to 51.6%) |

Held-out loss per card on the mixed data: 1.001 (mixed only) and 0.980 (both) against 1.054 for the even guess. Better guesses about weaker players did not win more games.

Trust (`belief=`) against 1.0, today's weights:

| Trust | Easy player | Four bots |
|---|---|---|
| 0.5 | 51.9% (50.0% to 53.9%) | 47.2% (44.7% to 49.7%) |
| 0.75 | 49.0% | 49.4% |
| 1.25 | 49.1% | 49.1% |
| 1.5 | 48.5% | 46.5% (44.0% to 49.0%) |

0.5 with an Easy player is borderline, does not follow from 0.75, and loses with four bots, so 1.0 stays.

Against a full team of Easy bots: Expert 95.9% (94.8% to 97.0%, 12.61 points per hand against 23.39), Hard 94.6% (93.3% to 95.8%, 12.84), the mixed-data model 95.2% (12.56). Against weak players the card model adds little: they are beaten by the search alone.

## Training on Expert's own games (2026-12-04)

`node scripts/belief_data.js --belief` plays every seat as Expert. 20000 hands (seed 41, 10 minutes), trained 15 epochs, against today's Expert with four bots, 600 game pairs on tune deals:

| Data | Held-out loss per card (even guess) | Leekhas | Games |
|---|---|---|---|
| Expert's own games | 0.982 (1.056) | 0.782 | 49.6% (47.1% to 52.0%) |
| The Hard data plus Expert's own games (40000 hands) | 0.969 (1.055) | 0.762 | 49.3% (46.8% to 51.7%) |

Twice the data guesses better and wins no more games, as with the mixed data. The model's guesses are no longer what limits Expert, so more data or retraining is not worth more runs.
