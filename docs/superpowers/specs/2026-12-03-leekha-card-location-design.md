# Leekha Expert: the card-location model

Expert's second form, replacing the reader on the day it shipped. Asked for by Ali on 2026-12-03: strong players guess where cards are before it is proven (who is void, who holds a leekha, who has the higher cards), so can a model answer those questions and the bots play from them?

## Idea

Hard imagines 1500 deals that respect what is proven (voids, forced plays, the cards it passed) and treats them all as equally likely. The reader (`docs/superpowers/specs/2026-12-03-leekha-expert-reader-design.md`) kept those deals and weighted each one by how likely the other players' plays were in it, replaying the whole hand in every deal: about 90% of its time, and many deals carried almost no weight.

The card-location model asks the question directly. Once per decision, a network gives, for each card the bot cannot see, the chance that each other seat holds it. The imagined deals are then drawn from those chances, so every deal is a likely one and nothing is replayed.

- Inputs (636, from the deciding seat's view, seats counted from it, each a small count times a fixed scale, `BSCALE`): its hand; the cards each seat has played; the cards it passed and received; what each other seat is known not to hold (`excl`); who led the trick in progress; the hand sizes; per seat and suit the leads, discards, plays over and under the winner and the highest card played; tricks taken, a point card thrown, the last suit led, points taken; tricks done. All public or the seat's own.
- Network: 128 relu, then 64 relu, then 156 scores (one per card and other seat). The log of each seat's hand size is added to its score, then a softmax over the seats that may hold the card. A network of zeros gives the plain guess in proportion to hand sizes, so the network learns only what the play reveals.
- Drawing a deal (`sampleWorldBelief`): the cards in random order, the most constrained first; card c goes to seat s with weight `p(c, s) * free places of s / chance s still expects`. With even chances this is exactly the plain sampler. If the chances cannot be met in 20 tries it falls back to the plain sampler.
- `set_belief(seat, milli)`: how far the network is trusted (its scores times milli / 1000 before the hand sizes are added); 0 is off and plays exactly as before. Forgetting (`set_recall`) turns it off for that seat.

## Training

- `node scripts/belief_data.js --hands 20000 --seed 21 --out <prefix>`: Hard self-play, every decision with a choice, the decider's inputs and where each unseen card really was (`belief_decisions` in the engine, so training and play build the inputs with the same code). About 10 minutes, 810,000 decisions, 600 MB.
- `node scripts/belief_train.js --data <prefix> --epochs 15`: plain JavaScript, Adam, minibatches of 32 decisions, cross-entropy per card with a real choice of holder, 15% of hands held out. About 6 minutes. Writes `src/belief_weights.h` (about 1 MB of text, 400 KB in the wasm).
- Held-out loss per card: 0.973 against 1.055 for the plain guess; on the leekhas 0.780 against 0.950.

## Results

On 60 fresh Hard self-play hands (46,749 guesses, loss per card, lower is better):

| | All cards | Leekhas |
|---|---|---|
| Hard's deals | 1.043 | 0.959 |
| Reader's weighted deals | 0.992 | 0.853 |
| The network | 0.970 | 0.790 |
| Deals drawn from the network | 0.963 | 0.790 |

Time per move (1500 samples, Node, Mac): Hard 5.1 ms, card-location 5.0 ms, reader 50 ms (up to 116 ms).

Strength at Hard, all records in `docs/superpowers/notes/2026-12-03-expert-runs/`:
- Single deals against Hard (SPRT, H1 0.25): accepted after 600 deals, +2.02 points per hand.
- Whole games to 101, 500 pairs on confirm deals, against Hard: 62.4% (59.8% to 65.0%), 16.91 against 19.09 points per hand. The reader scored 61.7% on the same deals.
- Against the reader: 53.2% (50.3% to 56.1%), 17.77 against 18.23 points per hand.

## Shipping

Expert in solo and online (Ali, 2026-12-03): its cost is Hard's, so the free Cloudflare plan carries it. `DIFF.expert` and the server's Leekha `LEVELS.expert` are `{ sims: 1500, noise: 0, passSims: 1500, belief: 1000 }`. Protocol version 7 lets a game module list its own levels, so only Leekha offers Expert online.

## Known limits and next steps

- The network learned what Hard bots' plays mean. Humans signal differently; train on a mix of levels and styles and measure against Normal and Easy too, lowering the trust if it reads too much into plays.
- Retrain on the new bots' own games, a few rounds, while each round wins. The loss was still falling at 20,000 hands.
- Tune the trust (0.5 to 1.5) and try the reader on top of the drawn deals.
- The same recipe for Tarneeb, 400 (with the bids as inputs) and Trex (contracts and doubles).
- The coach could show the chances ("Rami is probably out of clubs").

## Tests

`tests/leekha_belief.js`: every decision's inputs and targets against the rules written out in JavaScript, the engine's chances against a JavaScript run of `src/belief_weights.h`, drawn deals keeping hand sizes, voids and passed cards and following the chances, bad arguments ignored and believing bots playing legal cards.
