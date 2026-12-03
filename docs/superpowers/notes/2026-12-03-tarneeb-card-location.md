# Tarneeb: the card-location model, tried and dropped

2026-12-03. Leekha's card-location model (`docs/superpowers/specs/2026-12-03-leekha-card-location-design.md`) carried over to Tarneeb, to see whether it transfers. It does not win games, so the code was not kept (Ali, 2026-12-03).

## What was built

- Inputs (492, from the deciding seat's view): its hand, the cards each seat played, known voids, the trumps, the declarer and the contract (in play only), per seat its highest bid, its pass and the minimum it passed at, its number of bids, its own bid suit, the phase, the trick's leader, hand sizes, per seat and suit the leads, discards, ruffs (by the suit led), plays over and under the winner and the highest card, tricks taken, the last suit led, tricks done, the dealing (full, 6 or 2 shuffles), the suit limit and scoring rules, and both teams' scores before the hand.
- The same network (128 and 64 relu, 156 outputs), the same deal drawing and the same training script as Leekha, with the guesses worked out once per position.
- Data: 2500 whole games between Hard bots (600 samples, bidding mode 7) with the rules varied by game, 1.05 million decisions (bids, trump choices and cards), 11 minutes. Training: 15 epochs, 6 minutes.
- Inputs and targets were checked against the rules written out in JavaScript under six rule sets.

## Results

Held-out loss per card 1.027 against 1.062 for the plain guess (Leekha: 0.973 against 1.055).

On 40 fresh hands with a full shuffle (loss per card, lower is better; 2 shuffles gave the same picture):

| | Bidding | Play | Aces in play |
|---|---|---|---|
| Plain sampler | 1.100 | 1.069 | 1.078 |
| Bid reading (today's Normal and Hard) | 1.095 | 1.056 | 1.067 |
| The network | 1.096 | 1.036 | 0.988 |
| Deals drawn from the network | 1.096 | 1.032 | 0.988 |

In the bidding the network guessed no better than the bid reading, so the bots used it in play only.

Whole games to 41 at Hard (600 samples, end when the bid is made, full shuffle), against today's Hard on fresh deals, length set in advance: 50.8% (49.9% to 51.8%) over 3000 pairs. A first run of 500 pairs gave 51.4% (49.0% to 53.8%).

## Why it did not carry over

Better guesses change few decisions. A Leekha hand often turns on where one card is (the queen of spades is 13 of 36 points); a Tarneeb hand is decided mostly by the deal and the contract, and the bid reading already gives the bots most of what the bids reveal. Trex's King, Queens and Complex contracts are closer to Leekha, so Trex is the next game to try; 400 is close to Tarneeb and comes last.

## Rebuilding it

The code followed Leekha's card-location block in `src/leekha.cpp` (`beliefRaw`, `beliefNet`, `beliefProbs`, `sampleWorldBelief`, `belief_decisions`, `belief_marginals`), called from Tarneeb's `sampleFor` during play, with `scripts/belief_data.js` and `scripts/belief_train.js` adapted to whole Tarneeb games.
