# Tarneeb: smarter bidding

## Goal

Make the Tarneeb bots bid like good players at Ali's table: count on a partner's bid, read the opponents' bids, play the score, and sometimes push the opponents into a contract they may fail. The bots must win clearly more games than with today's bidding. The page does not change.

## Decisions from Ali

- First of four Tarneeb improvements, in this order: smarter bidding, then review and Copy hand, then the coach, then feel and polish. 400 waits until Tarneeb is done.
- Wanted behaviours: count on partner, read opponents, play the score, push opponents up.
- Approach: read bids through the imagined hands (A) and choose each bid by its expected effect on the game (C), proven by measurement.

## Today

`ai_bid` estimates its team's tricks per trump suit by playing out imagined hands in which the other three hold random cards (`estimateTricks`, `sampleWorld`), then bids the minimum legal bid if it is at most the estimate minus half a trick, raising a partner only with a trick to spare. It reads no other bid, and card play (`ai_move`) also ignores the bidding. The engine keeps only each seat's latest bid (`bidOf`).

## Design

### 1. Bidding record

The engine records every bidding action of the hand in order: the seat, the bid (0 for a pass), and the high bid at that moment. It is part of the hand state, so `save_state` and `load_state` keep it, and undo and replay restore it.

### 2. Reading bids

- **Hand strength proxy.** `bidStrength(hand)` estimates, from one hand alone, the tricks its team can expect with that hand's best trump suit: a linear score over simple per-suit counts (length, aces, kings, queens, and so on) for the best suit plus side-suit honours. Its weights are fitted offline by a script against `estimateTricks` on many random hands and written to a generated header, as Leekha's learned policy does. A test checks that the proxy's average error against `estimateTricks` stays under a set bound.
- **Bid-consistent worlds.** When a bot (Normal or Hard) imagines the hidden hands, each candidate world is weighted by how well each other seat's imagined hand fits that seat's bidding actions: a bid of N fits a hand whose proxy is near N or above; a pass when the minimum bid was M fits a hand whose proxy is below M. The fit is soft (a smooth weight, not a hard cut), and worlds are drawn by weighted resampling from a batch of candidates, so sampling never fails. Voids and played cards are respected as today.
- **Trumps known.** Once the contract is set, the weight also favours the bidder holding length in the trump suit.
- **The human's bids** are read the same way as the bots'.
- **Card play** uses the same bid-consistent worlds.

### 3. Choosing a bid by expected game value

For each legal action (pass, or each legal bid and suit) the bot plays out bid-consistent worlds with each candidate trump and estimates its team's trick distribution. It then values each action on the game score:

- **Bid b in suit s:** with probability P(make), the bidding team scores per the scoring setting (or wins outright with all 13 tricks when that rule is on); otherwise it loses b and the opponents score their tricks. The bid is treated as if it became the contract.
- **Pass:** if the high bid is the partner's, the partner's contract is valued the same way (trump unknown, so the team's best suit in each world). If it is an opponent's, their contract is valued from the opponents' trick distribution with their likely trump (their longest suit in each world). With no bid yet, passing is valued at 0.
- **Score value.** Each outcome is valued by a function of both teams' totals after the hand and the target, not by raw points: a result that reaches the target is worth a win, one that lets the opponents reach it a loss, and other scores are valued between by distance to the target. The exact function is a small, tested helper.
- The bot takes the action with the highest expected value.

Counting on the partner and reading the opponents come from the worlds; playing the score comes from the score value; pushing the opponents up happens when taking a risky contract is worth more than leaving them theirs.

`ai_trump` (suit limit off) uses the same bid-consistent worlds to pick trumps.

### 4. Levels and settings

- A per-seat bidding mode in the engine: 0 is today's bidding and sampling, 1 the new bidding and bid-consistent worlds. The page sets Easy to 0 and Normal and Hard to 1.
- Easy, Normal and Hard keep their samples and random moves; levels are re-measured after the change and recorded in `CLAUDE.md`.

## Measurement

- **Comparison script** (`scripts/tarneeb_match.js`): plays new bidding against old at the same level on the same deals, each game pair with the teams swapped, whole games to 41 under the default rules, and reports the new side's win rate with a 95% interval. Run length is decided before starting.
- **Ship rule:** the new bidding is kept only if its win rate's interval is above 50% at Normal and at Hard. Otherwise the parts are measured separately (reading bids only, expected value only) and only the parts that win are kept.
- `scripts/tarneeb_levels.js` is rerun afterwards for the three levels.

## Testing

- **Bidding record:** sequence and save and restore.
- **Proxy:** error bound against `estimateTricks`.
- **Bid-consistent worlds:** a seat that bid high gets stronger imagined hands on average than one that passed; voids and played cards are still respected.
- **Score value:** reaching the target scores as a win, the opponents reaching it as a loss, and the value rises with our score.
- **Behaviour deals** (set-up hands, Normal level, enough samples to be stable): with a partner's bid, the bot raises with a hand it would pass alone; with an opponent's bid, it passes a hand it would bid alone; with the opponents a few points from the target, it outbids them with a hand it would pass at 0 to 0; and in one prepared deal it pushes the opponents up.
- Existing tests (`tarneeb_rules.js`, `tarneeb_ai.js`) keep passing: bids and plays stay legal, and the throw-in rate stays under its bound.

## Out of scope

Deliberate signalling through bids, any page change, review, Copy hand, coach, personalities for Tarneeb.
