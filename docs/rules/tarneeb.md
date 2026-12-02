# Tarneeb house rules

Recorded from Ali's answers on 2026-11-29. Implemented in `src/tarneeb.cpp` and `web/tarneeb.html`.

## Bidding

- Bids range from 7 to 13 tricks.
- Bidding goes around the table and continues until it ends. A player who passes is out of the bidding for the rest of the hand.
- Only players who have not passed may bid again, and a bid must be higher than the current highest bid. A player cannot raise their own winning bid.
- Bidding ends when the other three players have passed; the remaining bid is the contract.
- If all four players pass, the cards are thrown in and redealt.
- Variant setting, suit length limit: each bid names a number and a suit, and the number must be higher than the number of cards the bidder holds in that suit (holding 8 hearts, the lowest hearts bid is 9). The suit is entered with the bid but kept hidden from the other players; only the winning bid's suit is revealed, as the trump, once bidding ends. In this variant the winner does not choose the trump afterwards: it is the suit of the winning bid.

## Order of play

- Play is counterclockwise, as in Leekha. The player to the dealer's right bids first.
- The winning bidder leads the first trick.
- The deal passes to the next player counterclockwise after every hand, including a thrown-in hand.

## Trumps

- The winning bidder names the trump suit after the bidding ends (in the suit length limit variant, the trump is the hidden suit of the winning bid).

## Scoring

- Variant setting, when the bidding team makes its contract:
  - **Bid only:** the bidding team scores its bid.
  - **Tricks taken:** the bidding team scores the tricks it took.
- In both variants the opponents score nothing when the contract is made.
- When the bidding team fails its contract, its bid is subtracted from its score, and the opponents score the tricks they took.
- Variant setting, a bid of 13: either it scores like any other bid, or making it wins the game outright. Taking every trick on a lower bid has no special effect.

## End of game

- The target is a setting: 31 or 41 (default 41). The first team to reach it wins.
- Scores can go below zero.
- Only one team can gain points in a hand (the bidders when they make it, the opponents when it fails), so both teams cannot reach the target together.

