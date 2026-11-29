# Tarneeb: hand review and Copy hand

## Goal

Let a player look back at a finished Tarneeb hand the way Leekha allows: every hand visible, the value of every card under perfect play, the plays that cost tricks, a perfect-play comparison in the end-of-hand table, and Copy hand, so hands where a bot bid or played badly can be sent and replayed exactly.

## Decisions from Ali

- Second of the Tarneeb improvements (after smarter bidding and table dealing); teaching the bots about table dealing comes next, then the coach, then feel and polish.
- Scope: like Leekha's review, including the solver, the costly plays scan, the Best play column and Copy hand.

## Rules context

Tarneeb is a plain trick-taking game: 13 tricks, follow suit, the highest trump wins, otherwise the highest card of the suit led. A team's result is the number of tricks it takes; the contract is made when the bidding team takes at least its bid. So perfect play means each side maximises its own tricks (a zero-sum game over 13 tricks), unlike Leekha's point totals.

## Engine (`src/tarneeb.cpp`)

### Hand record

The engine records the deal as dealt (`dealt[4]` hands), the dealer, every bidding action (the existing `bid_log`, extended with each bid's hidden suit, which only the review and Copy hand read), the trump suit and every card played in order (`hist[52]`). These are part of the saved state, so undo and replay keep them consistent. Exports: `dealt_list(seat)`, `history_len()`, `history_card(i)`, `bid_suits()` (each bid's suit, written to OUT alongside `bid_log`).

### Perfect-play solver

- **Value:** the number of tricks the side to move's team takes from a position to the end of the hand with all hands visible, both teams playing to maximise their own tricks.
- **Search:** alpha-beta over single cards with a transposition table at trick boundaries (Zobrist hash kept with the state), equivalent card pruning (cards of one suit in one hand with no unplayed card of that suit between them are one move), and bounds from tricks left (a team cannot take more tricks than remain, and has the tricks it already took).
- **Node budget and estimates:** like Leekha, each candidate card gets an exact solve within a node budget. If the budget runs out, the card gets an approximate value: an exact look-ahead of a few tricks, then playouts with the bots' playout policy, solved exactly once few cards remain. Each value carries a status: 0 exact, 1 approximate, 2 unknown.
- **Exports:** `dd_analyze(k, nodeLimitK, approxDepth)` replays the recorded hand to position k (k cards played), and writes (card, tricks for the mover's team times 10, status) for every legal card, as Leekha's does. `dd_line_start(k)` and `dd_line_step(nodeLimitK, approxDepth)` compute the perfect-play line from position k one card per call (OUT gives each team's tricks so far and whether any choice was estimated), for the Best play column. `dd_done()` frees anything the line holds.
- The solver works on copies and never changes the game in progress or the random state of the bots.

## Page (`web/tarneeb.html`)

- **End-of-hand dialog:** gains a **Best play** column (tricks each team would take with perfect play from the deal), computed in the worker one card at a time after the hand ends, stopped by a new hand, undo or replay, as in Leekha. It shows "estimated" when any step was approximate. It also gains a **Review hand** button.
- **Review dialog:** a board with all four hands (your partner across, opponents on the sides), the trick in progress in the middle, and step controls (previous, next, start, end, and a slider or step count). Step 0 shows the deal and the bidding: each player's bids or pass in order, the contract and trumps. Each later step is one card: the mover's legal cards are listed with their perfect-play tricks for the mover's team and whether the contract is then made or failed, the played card marked, and estimated values marked as estimated. Values are computed on demand per step in the worker.
- **Find my costly plays:** scans your plays and lists every card that cost your team at least one trick against the best card at that moment, each linking to its step. It shows progress and can be stopped.
- **Copy hand:** copies four lines of compact text, similar to Leekha's:
  1. `tarneeb1` then rules (scoring, all 13 tricks, suit limit, target, dealing), bot level, scores before the hand, dealer.
  2. `bids` then every bidding action in order as seat and bid (0 a pass), with the hidden suit when the suit limit is on, then trumps.
  3. `hand` then each seat's 13 cards.
  4. `play` then every card in order.
  Seats are 0 to 3 (0 is you), cards are g/y/b/r plus the shown rank (2 to 10, 11 to 13, 1 for the ace).
- Layout works at phone width (the board stacks as in Leekha's review).

## Testing

- **Solver against brute force:** on many random endgames (up to 4 or 5 tricks left, all trump and no trump cases), the solver's value equals a plain minimax without pruning or the table.
- **Consistency:** at every step of recorded hands, the best card's value equals the value after playing it, and the played line's values agree with the final tricks when every play matched the solver's best (for the exact part of the hand).
- **Hand record:** dealt hands, bids and history match what was played, and survive save and restore.
- **Copy hand:** parsing the copied text and replaying it in a fresh engine reproduces the same deal, bids and tricks.
- **Speed:** a review step and the Best play line finish within a few seconds in Node at the chosen budgets.
- **Browser:** review, costly plays scan, Best play column and Copy hand checked at phone and desktop widths.

## Out of scope

Analysis of the bidding (what a perfect bid would have been), the coach during play, Leekha changes, teaching the bots about table dealing.
