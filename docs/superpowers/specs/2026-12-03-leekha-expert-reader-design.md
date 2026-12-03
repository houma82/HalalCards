# Leekha Expert: the reader

Replaced as Expert on the same day by the card-location model (`docs/superpowers/specs/2026-12-03-leekha-card-location-design.md`), which beat it in 53.2% of whole games at a tenth of the cost. The reader stays in the engine for experiments; no level uses it.

A fourth level for Leekha bots, above Hard, in solo play. Asked for by Ali on 2026-12-03 after the spike results.

## Idea

Hard imagines 1500 deals that respect what is public (voids, forced plays, the cards it passed) and treats them all as equally likely. Expert also asks how likely each imagined deal makes the other players' actual plays, and weights the deal by that. This is Policy Inference as in the Skat literature.

- A small network predicts which card a player picks: 45 inputs per legal card, then 32 relu, then 16 relu, then one score, shared across the legal cards. Softmax over the legal cards gives a probability per card.
- Inputs: the 32 `cardFeatures` of the learned playout policy (the player's own hand plus public information), 10 history inputs about what the player has shown this hand (leads per suit by the player, its partner and the opponents, whether its last lead was this suit, discards, plays over and under the winner, its highest card in the suit, tricks taken, whether it threw a point card), and the situation (lead, follow, discard) as three flags.
- For each imagined deal, the engine rebuilds the hands at the start of play, replays the recorded cards, and multiplies the probabilities of every card the other three seats played when they had a choice. An illegal play gives the deal weight 0.
- Card values are the weighted mean over deals instead of the plain mean. Passing is unchanged (nothing has been played yet).
- Temperature: the network's scores are multiplied by 0.5 before the softmax. At 1 the weights were too sharp: a few deals carried the decision, which hurt with Normal's 300 deals (44.8%) and helped less at Hard. At 0.5 both gained.

## Training

- `node scripts/read_data.js --hands 6000 --seed 11 --out <prefix>`: Hard self-play (1500 samples, no random moves), every decision with a choice, each legal card's inputs (`read_decisions` in the engine, so training and play use the same code) and the card played. The files are written in hand order, so they do not depend on the thread count.
- `node scripts/read_train.js --data <prefix>`: plain JavaScript, Adam, 30 epochs, 15% of hands held out by a hash of the hand number, deterministic. Writes `src/read_weights.h`.
- Offline, on held-out hands: the network's loss is 0.93 and it names the played card 60% of the time, against 1.19 and 47% for the learned playout policy's linear weights. Adding the history inputs to a linear model helped little (1.13); the gain is from the hidden layers. More data (30000 hands) and a wider network (64 and 32) gained about 0.02 in loss and were not kept.

## Results

Whole games to 101, 500 game pairs on confirm deals, teams swapped, against today's engine at the same level (spike numbers, from weights trained the same way):

| | Hard | Normal |
|---|---|---|
| Temperature 1 | 58.1% (55.4% to 60.8%) | 44.8% (42.0% to 47.6%) |
| Temperature 0.5 | 60.0% (57.4% to 62.6%), 1.50 fewer points per hand | 55.6% (52.9% to 58.3%) |
| Linear reader (no network) | 54.6% | 51.6% |

Individual mode with the linear reader showed no clear difference (loss rate 24.3% against 25.1%), so Expert is measured in partnership only.

The shipped weights were regenerated with the scripts above (held-out loss 0.920, 60.0% top card) and measured again the same way at Hard: Expert won 61.7% of games (59.0% to 64.3%) and took 1.88 fewer points per hand (17.06 against 18.94), record in `docs/superpowers/notes/2026-12-03-expert-runs/`.

## Cost

Expert takes 18 ms per move on the first trick and up to about 110 ms near the end (Node, Mac), against about 6 ms for Hard, most of it replaying the history in each of 1500 deals. The page's worker hides it behind the play animation.

Online was tried and dropped: on the live server (free Cloudflare plan) a Leekha hand with two Expert bots did not finish in two runs (the second stalled at trick 8), while the same hand with Hard bots finished in 23 s. Rather than tune it for the server's CPU limits, Ali chose to keep Expert solo only (2026-12-03). Online rooms keep Easy, Normal and Hard, and the protocol is unchanged.

## Interface

- Engine: `set_reader(seat, milli)` (temperature in thousandths, 0 or less is off, other seats ignored), `read_inputs`, `read_meta_ptr`, `read_feat_ptr`, `read_decisions`, `read_score`. With every reader off the engine plays exactly as before.
- Page: `DIFF.expert = { sims: 1500, noise: 0, passSims: 1500, read: 500 }`, a fourth option in each bot's level.
- Harness: `--cand-opts read=0.5`.

## Tests

`tests/leekha_reader.js` (inputs against a JavaScript recomputation, the network against the header, readers off play as before and only change their own seats, bad arguments ignored), `tests/read_train.js` (data independent of threads, training beats guessing, header shape).
