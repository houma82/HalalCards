# Learned rollout policy: design

Date: 2026-11-29. Status: draft for review.

## Purpose

Replace the hand-written playout policy (`policyMove`) with a scoring rule whose weights are fitted from data, so improvements come from "add a feature, retrain, test" instead of inventing one rule and guessing one weight at a time. Hand tuning found that ideas interact (short-suit leads did nothing alone and helped in combination), which a fitted model handles naturally.

## Decisions

- **Model:** for each legal card, score = sum of weight x feature; the policy plays the highest score, with a small random jitter like today. Three separate weight sets for the three situations, which behave very differently: leading, following suit, discarding (void). A linear model: tiny, fast, no allocation, fits the freestanding engine.
- **Features computed in the engine only.** One C++ function computes a card's feature vector from the playing seat's point of view (its own hand plus public information, never other hands). An export writes the vector to `OUT`, so training reads exactly what the engine will use. No second implementation in JavaScript to drift out of sync.
- **Training target: the search's own judgment** (expert iteration). Self-play hands at Normal; at each decision with two or more legal cards, the engine's `analyze` gives the search's score for every card. The model learns to rank cards the way the search does (a softmax over cards, fitted to the search's scores turned into probabilities). The double-dummy data stays a diagnostic only, because it assumes every card is visible.
- **Training code:** a Node script with no dependencies (numpy isn't installed and no packages may be added): softmax regression by gradient descent with L2 regularization, train/validation split by hand, a few minutes per run.
- **Weights in the source:** training writes `src/policy_weights.h`, a generated header with the three weight arrays, version and training metadata in a comment. The engine includes it.
- **Iteration:** v0 is today's policy. Data from search with v0 trains v1; v1 replaces v0 only after it wins in the tournament. Then data from search with v1 trains v2, and so on, while each round gains.

## Features (first version, about 30)

For every card: rank; unseen lower and higher cards of its suit; cards I hold in the suit; points still out in the suit; is it a leekha; does it beat the current winner; trick position; points already in the trick; is the partner currently winning; could a later player still overtake; known voids of each other seat in the suit (partner, next, previous); do I hold this suit's leekha; is this suit's leekha still out elsewhere; tricks left; my team's and the opponents' points so far this hand. Discards add: the card's danger (how many unseen lower cards, spade above the queen while it's out, diamond above the ten while it's out). The list is meant to grow; each feature is one line in the engine and one column in training.

## Validation

1. **Offline:** on held-out decisions, how often the learned policy picks the search's top card, against today's policy. Also the mean score the search gives the policy's choice. Cheap, run every time.
2. **Speed:** the policy runs millions of times per decision. Measure milliseconds per move at Normal against today; more than about 3x slower needs feature trimming before testing.
3. **Strength:** SPRT against the current engine, then a 10000-deal confirm run on held-out deals, the same rule as for every change so far.
4. **Determinism:** training with a fixed seed reproduces the same weights.

## Also fixed here

The harness's working-tree cache key only hashes `src/leekha.cpp` and `scripts/build.sh` (a deferred minor from the harness review). With a second source file it would reuse stale builds, so the key will hash all of `src/`.

## Out of scope

Neural networks, learning the bots' evaluation or passing, and learning from human games. Reading the other players, if it wins its current test, stays as it is: it calls the policy, so it benefits automatically.

## Files

- `src/leekha.cpp`: feature function, an export for it, policy scoring with the learned weights (the old policy kept as a fallback for comparison).
- `src/policy_weights.h`: generated weights.
- `scripts/policy_data.js`: self-play data generation on worker threads.
- `scripts/policy_train.js`: training, validation report, header generation.
- `scripts/tournament.js`: cache key covers all of `src/`.
- Tests: feature sanity (features use only public information and the seat's own hand), a tiny training run that must reproduce known weights, and the engine's existing tests.
