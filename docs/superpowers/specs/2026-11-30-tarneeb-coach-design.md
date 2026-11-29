# Tarneeb: coach

## Goal

A coach for Tarneeb like Leekha's: it suggests your card and your bid, and flags clearly worse choices, using only what you can see.

## Decisions from Ali

- Third of the Tarneeb improvements, after smarter bidding (plus table dealing and its bot knowledge) and the hand review; feel and polish come next.
- Scope: card play and bidding. Not the trump choice.

## What the coach knows

It reasons as a Hard bot in your seat: 300 samples, no random moves, reading everyone's bids and, with table dealing, the hand shapes (bidding mode 7). It sees your hand, the cards played and the bidding; never another hand. Asking it never changes what the bots play next: every coach export restores the bots' random state.

## Engine (`src/tarneeb.cpp`)

- `analyze(seat, sims)`: the same search as `ai_move` from that seat (bid-consistent imagined worlds, every legal card played out), writing for each legal card (card, average score value x100, average team tricks x100) and returning the count. The score value is `handValue`: the hand's score change for the seat's team minus the opponents', with all 13 tricks counted as a win when that rule is on.
- `bid_analyze(seat)`: the same calculation as `evBid`, writing for pass and every legal bid (packed as in `ai_bid`) the expected game value x1000 and the chance of making it x100 (pass gives -1), returning the count. The best entry is the one `ai_bid` would choose for a mode 2 or 7 seat.
- Both save and restore `rngS`.

## Page (`web/tarneeb.html`)

- The page sets seat 0's persona to the coach's (300 samples, no random moves, mode 7) when a game starts.
- **Coach panel** (side column on desktop): a Show best play button, a Flag my mistakes toggle (on by default, saved in `tarneeb-settings`), the coach's message and a list of alternatives. On phones, a Hint button and the message sit under the hand, as in Leekha.
- **Show best play during play:** ranks your legal cards; the best card is raised in your hand (as Leekha's `hinted` style); the list shows each card's expected team tricks and expected score value.
- **Show best play during your bid:** suggests a bid or pass; with the suit limit on it preselects the suit and highlights the number; the message gives the chance of making it, for example "Suggested: 8 in blue, about 64% to make it", or "Suggested: pass".
- **Flag my mistakes:**
  - After a card, if the best card's score value is at least 1.5 points higher than yours: "Blue 13 was stronger here: about 1.8 points better on average."
  - After a bid or pass, if the best choice's game value is at least 0.03 higher (3 points of winning chance): "Passing was stronger here" or "8 in blue was stronger here", with the difference in chance to win the game.
  - Forced cards (one legal card) and auto-played cards are not checked.

## Testing

- `analyze` lists every legal card, its best card equals `ai_move`'s choice with the same random state at no random moves, and a following `ai_move` is the same with or without the coach in between.
- `bid_analyze` lists pass and every legal bid (suit limit on and off), its best entry equals `ai_bid` for a mode 7 seat with the same random state, chances are 0 to 100, and the bots' next bid is unchanged after it.
- Browser: hints and flags for bids and cards, at phone and desktop widths, with the suit limit on and off.

## Out of scope

Trump choice advice, coaching from the review dialog, Leekha changes.
