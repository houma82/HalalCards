# Tarneeb: core game

## Goal

Add Tarneeb to the app as a second game: bidding, trumps and play against bots at Easy, Normal and Hard, with the house rules in `docs/rules/tarneeb.md`. Leekha keeps working exactly as before.

## Decisions from Ali

- Same installable app, with a way to switch games. Tarneeb gets its own engine and its own page; Leekha's engine and page are not restructured.
- First version is the core game: bidding, trumps, play, scoring, undo, settings for the variants, three bot levels. Coach, hand review, the best play column, personalities and Copy hand come later.
- Defaults: scoring is **bid only**; taking all 13 tricks **wins the game**; the **suit length limit** on bids is on; target 41 (the other choice is 31).

## Rules

The binding rules are `docs/rules/tarneeb.md`. In short: 4 players in fixed partnerships across the table, 13 cards each, play counterclockwise (seat s is followed by s+1, as in Leekha). The deal moves to the next seat every hand. The player to the dealer's right bids first. Bids run from 7 to 13; a player who passes is out for the hand; a bid must beat the highest bid; the highest bidder is skipped while others are still in; bidding ends when the other three have passed; four passes mean a redeal. With the suit length limit on, each bid carries a hidden suit and must be higher than the number of cards the bidder holds in that suit, and the winning bid's suit becomes trumps; with it off, the winner names trumps after bidding. The winning bidder leads. Players must follow suit; otherwise any card. The highest trump wins a trick, otherwise the highest card of the suit led. Scoring per hand: made contract, bidding team scores its bid (or its tricks, by setting) and the opponents nothing; failed contract, the bidding team loses its bid and the opponents score their tricks. Taking all 13 tricks wins the game outright (or scores normally, by setting). The first team to the target (31 or 41) wins. Scores may go negative.

## Architecture

- `src/tarneeb.cpp`: a new freestanding engine (no libc, no allocation), built to `web/tarneeb.wasm` by `scripts/build.sh` alongside `leekha.wasm`. It follows Leekha's engine patterns (card encoding `suit*13 + rank`, 52-bit hand masks, the static `OUT` buffer, `EXPORT`) but shares no source file, so Leekha's engine is untouched. Small helpers (random numbers, bit operations) are copied.
- `web/tarneeb.html`: the Tarneeb page, self-contained like `index.html` (its own CSS and JS, with the card look copied from Leekha's page). `web/tarneeb-worker.js` loads `tarneeb.wasm` in a Web Worker, as `engine-worker.js` does.
- Switching games: a "Tarneeb" button in Leekha's header and a "Leekha" button in Tarneeb's. The app remembers the last game played (`localStorage` key `leekha-last-game`), and `index.html` forwards to `tarneeb.html` on start when the last game was Tarneeb.
- `sw.js` caches the new files; the manifest is unchanged.

## Engine

**State:** hands, cards played, current trick, leader, turn, tricks per team, trump suit, the contract (bidder, bid, suit), each seat's known voids, and the bidding record.

**Bidding exports:** `start_hand(dealer)`, `bid_turn()` (seat to bid, or -1 when bidding is over), `legal_bids(seat)` (the bids that seat may make, written to `OUT`; with the suit limit, per suit), `make_bid(seat, bid, suit)` (bid 0 is a pass; suit is ignored unless the suit limit is on), `ai_bid(seat)` (returns bid and suit packed), `bidding_result()` (bidder, bid, suit, or a redeal flag), `set_trump(suit)` and `ai_trump(seat)` when the suit limit is off.

**Play exports:** `legal_list(seat)`, `play(card)`, `ai_move(seat)`, plus table queries matching Leekha's (`get_turn`, `get_trick_len`, `get_trick_card`, `get_leader`, `get_tricks_done`, `hand_list`, `last_trick_card`, `last_trick_leader`, `team_tricks(team)`), `hand_result()` (each team's score change and whether the game was won by all 13 tricks), `save_state(slot)` and `load_state(slot)` for undo.

**Settings exports:** `init(seed)`, `set_options(scoring, kabootWins, suitLimit)`, `set_persona(seat, sims, noise)`, `set_totals(team0, team1)`, `set_target(points)`.

**Play decisions:** determinization, as in Leekha. For each sampled world consistent with the cards played and known voids, every legal card is played out with a fast playout policy, and the card with the best average result is chosen. The result of a playout is the hand's score change for the bot's team minus the opponents' (with all 13 tricks counted as a large value when that wins the game), so the bots play for the contract, not for raw tricks.

**Playout policy (first version):** when following, win as cheaply as possible if the partner is not already winning, otherwise play low; when void, trump low if an opponent is winning, otherwise discard the lowest card of the shortest side suit; when leading, lead the highest card of the longest non-trump suit if it is the highest still out, otherwise a low card of the shortest suit. It is deliberately simple, to be improved later with measurements.

**Bidding decisions:** for each trump suit the bot may bid in, it samples worlds for the unseen cards and plays each out with the playout policy and that trump, giving the expected tricks for its team. It bids the lowest legal bid not above that estimate minus a safety margin (1 trick at Normal and Hard, none at Easy, which overbids), in the suit with the highest estimate, or passes. With the suit limit off, the same estimate picks trumps after winning. Bids by other players are not read in the first version.

**Levels:** Easy, Normal and Hard differ in samples and random moves, as in Leekha, set so that each level clearly beats the one below.

## Page

- Same table layout as Leekha: your hand at the bottom, bots Rami (right, opponent), Nada (across, partner), Ziad (left, opponent).
- Bidding panel: shows each player's bid or pass so far (bots' hidden suits are not shown) and offers the legal bids 7 to 13 and Pass; with the suit limit, you pick a suit with your bid, and suits where the bid is too low are disabled.
- After bidding: the contract (who, how many, trumps) stays visible during play, with each team's tricks so far.
- End of hand: tricks per team, whether the contract was made, the score change and totals; game over when a team reaches the target or takes all 13 with that variant on.
- Undo takes back your last card (as in Leekha); Replay hand restarts the hand from the deal, before bidding.
- Settings: difficulty, scoring (bid only or tricks taken), all 13 tricks wins (on or off), suit length limit (on or off), target (31 or 41), animation speed. Stored under `tarneeb-settings`.

## Testing

- **Rules cross-check** (`tests/tarneeb_rules.js`): an independent JavaScript implementation of bidding, legal plays, trick winners and scoring is run against the engine over many random hands, including every variant combination.
- **Bidding:** the bidding sequence rules (passers out, the highest bidder skipped, three passes end it, four passes redeal) and the suit limit (a bid not above the suit length is refused).
- **Save and restore:** restoring a slot and replaying the same choices gives the same bot plays.
- **Levels:** a small script plays the levels against each other on duplicate deals (each deal twice with teams swapped) and reports the win rate over games; Normal over Easy and Hard over Normal should each be clearly above 50%.
- **Page:** checked in the browser: bidding with and without the suit limit, a full game to the target, undo, the switch between games.

## Out of scope

Coach, hand review, best play column, personalities, Copy hand, reading other players' bids, the tournament harness for Tarneeb strength work, statistics.
