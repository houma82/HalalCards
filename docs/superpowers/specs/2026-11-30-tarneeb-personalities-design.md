# Tarneeb: bot personalities

## Goal

Give Tarneeb's bots styles you can recognise at the table, in their bidding and their play, as Leekha's bots have. Strength is secondary: Steady (today's bot) stays the default and the strongest, and the other styles may cost a little in exchange for character.

## Decisions from Ali

- Fourth of the Tarneeb improvements (feel and polish), after the small fixes.
- Four styles plus Steady: Bold bidder, Cautious, Partner's backer, Spoiler.
- Same mechanism as Leekha: habits on top of the search, within a tolerance and at a rate.

## How a habit works

Each bot still runs its full search. A habit then offers its favourite choice, and the bot takes it when both hold:
- its value is within the style's **tolerance** of the best choice's value;
- a random roll is below the style's **habit rate**.

Otherwise the bot plays the search's best choice, as today.

To keep habits simple and never silly, a card habit names a **set of cards**, and its proposal is the best-valued card in that set by the search's own scores. A bid habit picks from the values `evBidAll` already computes.

Steady has no habits and draws no extra random numbers, so it plays exactly as today. The roll is drawn only when a habit applies and its proposal differs from the best choice.

Easy's random moves (`noise`) still come first, before the search and the habits.

### Card habits

The search scores each legal card with `handValue` averaged over the imagined worlds (score points, higher is better). The first habit of the style that applies makes the proposal.

| Style | Habit | Applies when | Card set |
|---|---|---|---|
| Bold bidder | Run the long suit | leading | cards of its longest non-trump suit (ties: the one with more high cards, then the higher suit number) |
| Cautious | Save trumps | it holds a legal non-trump card and the best card is a trump | its legal non-trump cards |
| Partner's backer | Never overtake | following, the partner is winning the trick, and it has a legal card that does not beat the partner | legal cards that do not beat the partner |
| Partner's backer | Lead the partner's suit | leading, and the partner has led a non-trump suit this hand | its cards in the suit the partner last led (bid suits are hidden, so the bots only learn suits from play) |
| Spoiler | Draw trumps | leading, the opponents won the bidding, trumps are not drawn yet (an opponent may still hold one), and it holds a trump | its trumps |

### Bid habits

With expected value bidding (Normal and Hard, mode bit 2), `evBidAll` gives every legal action (pass and each bid) its expected game value. The habit picks among the actions within the bid tolerance of the best:

| Style | Applies when | Proposal |
|---|---|---|
| Bold bidder | always | the highest bid within tolerance (pass only if no bid is) |
| Cautious | always | pass if within tolerance, else the lowest bid within tolerance |
| Partner's backer | the partner has bid in this hand | the best bid (not pass) |
| Spoiler | an opponent holds the high bid | the best bid (not pass) |

At Easy (mode 0, no values), bid habits shift the trick margin instead, when the rate roll says yes:
- Bold bidder bids when its estimate is at least the bid minus half a trick (Easy's own rule needs the estimate to reach the bid).
- Cautious needs half a trick to spare.
- Partner's backer raises its partner without the extra trick Easy normally needs.
- Spoiler outbids an opponent with its estimate at least the bid minus one trick.

The trump choice has no habits.

### Starting dials

Tuned once from measurement (below).

| Style | Card tolerance (points) | Bid tolerance (game value) | Habit rate |
|---|---|---|---|
| Bold bidder | 1.0 | 0.03 | 0.8 |
| Cautious | 1.0 | 0.03 | 0.8 |
| Partner's backer | 1.0 | 0.03 | 0.9 |
| Spoiler | 1.0 | 0.03 | 0.8 |

A trick is worth roughly 1 to 2 score points, so 1 point of card tolerance is about half a trick on average.

### Mood

One mood for every style except Steady, from the totals the engine already gets (`set_totals`) and the target (`set_target`):
- **Behind:** the bot's team is at least a quarter of the target below the opponents (10 points with a target of 41, 8 with 31): tolerances ×1.5, rate +0.1 (capped at 1).
- **Near the end:** the bot's team needs 7 points or fewer to reach the target: tolerances and rate halved.

Near the end wins over Behind. No memory between hands is needed, so undo and replay need nothing new.

## Engine (`src/tarneeb.cpp`)

- `set_style(seat, style)`: 0 Steady, 1 Bold bidder, 2 Cautious, 3 Partner's backer, 4 Spoiler. Sets that style's starting dials. `init` resets every seat to Steady.
- `set_style_dials(seat, cardTol, bidTol, rate)`: for tuning.
- `habit_count(seat)`: habit plays and bids that differed from the search's best choice since `init`.
- `ai_move` and `ai_bid` apply the habits after the search. `analyze` and `bid_analyze` (the coach) do not, and seat 0 is always Steady.
- The habits only choose among legal cards and legal bids; one legal card is played without a search, as today.

## Page (`web/tarneeb.html`)

- Settings: a style picker for each bot (Rami, Nada, Ziad), default Steady, with a one-line description under it, as in Leekha. Saved in `tarneeb-settings`.
- The styles apply to the next game, like the other rules (`S.rules`).
- Descriptions:
  - Steady: plays the best card and bid it finds.
  - Bold bidder: bids high when it's close, and runs its long suit.
  - Cautious: passes or bids low when it's close, and saves its trumps.
  - Partner's backer: supports its partner's bids, never overtakes its partner, and leads its partner's suit.
  - Spoiler: pushes the opponents' bids up, and draws trumps against their contracts.
- The style names show next to each bot's seat name, as in Leekha.
- Copy hand adds `styles=<s1>,<s2>,<s3>` to its first line; the reader accepts lines without it (Steady).

## Measurement

`scripts/tarneeb_match.js` gains a style option for the candidate's seats (both copies of each game pair swap teams, as now). For each style, as a team against Steady at Normal:
- **Visibility:** habit plays and bids per bot per hand. Target: at least 0.5, so a player sees each style most hands.
- **Cost:** games won against Steady over 300 game pairs to 41. No strength target, but each style should win at least 35% (Leekha's weakest style won 35.6%). A style under that gets a lower tolerance.

Dials are tuned once from these numbers and the results recorded in CLAUDE.md. A habit that almost never shows gets higher dials or is dropped, as Leekha's Avenger was.

## Testing (`tests/tarneeb_styles.js`)

- Steady, and any style at rate 0, plays and bids exactly like today's bot with the same random state, over many deals.
- Each habit, with a huge tolerance and rate 1, in positions found by searching seeds where it applies: the chosen card is in the habit's set, or the bid has the habit's property (Bold the highest legal bid, Cautious a pass, Backer and Spoiler a bid).
- Cautious with its habit forced never plays a trump while a non-trump card was legal; Partner's backer never beats a winning partner while it could play under.
- One legal card is always played, whatever the style.
- Mood: Near the end lowers the habit count against the same positions at 0 to 0.
- The coach's `analyze` and `bid_analyze` give the same results whatever the bots' styles.
- Browser: style pickers, descriptions, names at the seats, and a full game with mixed styles at phone and desktop widths.

## Out of scope

Trump choice habits, memory between hands (tilt, grudges), speech lines, Leekha changes.
