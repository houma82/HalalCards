# Bot personalities: habits and moods

> Update 2026-11-29: the Avenger style and its grudge memory were dropped after measurement (its habit showed only 0.10 times per hand). Tilt now applies to the Gambler only.

## Goal

Make the bot styles feel like different people at the table, with visible habits and risk taking. Strength is secondary: Steady stays the strong, plain option, and the other styles may be weaker in exchange for character.

## Why the current styles don't work

Today a style only changes the search's objective (weights on own, partner and opponent points, and risk). Measured on 2026-11-29 at Normal, from the same position and random state, the styles change 11 to 19% of plays and 16 to 23% of passes, while Steady with a different random state changes 36% and 34%. The search's own noise hides the styles. They also cost 0.6 to 1.6 points per hand. A style that is costly but invisible gives the player nothing.

## Design

Every style uses Steady's objective. Personality comes from two layers on top of the search:

1. **Habits:** signature moves a style plays whenever one applies and costs no more than the style's tolerance.
2. **Moods:** the score and recent events change how bold a style is.

### Habits

After `evaluate` scores every legal card (`moveScore`, in expected points, higher is better), the habit layer checks the style's habits in a fixed order. The first habit that applies proposes a card. The bot plays it if both hold:
- its score is within the style's **tolerance** of the best card's score;
- a random roll is below the style's **habit rate**.

Otherwise the bot plays the best card as today. Passing works the same way on the simulated pass candidates; a pass habit adds its preferred pass to the candidates before they are simulated, so it always has a score.

The habits are defined in engine terms. "Danger cards" means the queen, king and ace of spades and the ten through ace of diamonds.

| Style | Habit | Applies when | Proposes |
|---|---|---|---|
| Gambler | Keep the queen | passing while holding the queen of spades | the best pass without the queen |
| Gambler | Queen hunt | leading, the queen is still out and not in its own hand, and it holds a spade below the queen | its lowest spade |
| Gambler | Play high on a clean trick | following suit, not last to play, no points in the trick yet | its highest card in the suit |
| Careful | Pass danger | passing | the pass with the most danger cards (ties broken by the search) |
| Careful | Duck | following suit, and some card of the suit is below the current winner | the highest card below the winner |
| Careful | Shed high | void in the suit led, no leekha forced | its highest danger card, else its highest card |
| Team player | Never overtake | partner is winning the trick, and it can follow under the partner's card | the highest card under the partner's card |
| Team player | Lead to partner's void | leading, and the partner is known to be void in a suit it holds | its lowest card in that suit |
| Lone wolf | Dump on partner | void in the suit led and the partner is winning | its highest point card, else its highest card |
| Lone wolf | Take over | partner is winning, no points in the trick, and it can beat the partner | its lowest card that beats the partner |
| Avenger | Target the giver | void in the suit led and its grudge target is winning | its highest point card |
| Avenger | Pass to the giver | passing, the grudge target is the seat it passes to, and it holds a leekha | the best pass that includes the leekha |

Steady has no habits. Avenger is a new style. Without a grudge it plays like Steady.

Starting dials, to be adjusted from measurements:

| Style | Tolerance (points) | Habit rate |
|---|---|---|
| Gambler | 3.0 | 0.8 |
| Careful | 1.5 | 0.9 |
| Team player | 2.0 | 0.9 |
| Lone wolf | 2.0 | 0.8 |
| Avenger | 3.0 | 0.9 |

Forced plays always win: a habit only chooses among legal cards, and a card forced by the rules is the only legal one.

### Moods

Moods scale the tolerance and the habit rate for every style except Steady. They are worked out per seat at the start of each decision from the running totals the engine already holds (`set_totals`), plus a small memory the page sets before each hand.

| Mood | Condition | Effect |
|---|---|---|
| Nervous | own total is 80 or more | tolerance and habit rate halved |
| Reckless | own total is at least 25 above the lowest total at the table, and below 80 | tolerance ×1.5, habit rate +0.1 (capped at 1) |
| Tilted | Gambler or Avenger that took the queen of spades last hand | tolerance ×1.5 for this hand |

Nervous wins over Reckless. Tilted stacks with either.

### Memory between hands

The engine does not remember earlier hands; the page keeps a memory and sends it before each hand.

- New export `queen_giver()`, called after a hand ends: the seat that played the queen of spades onto the taker's trick if that was someone else; otherwise the seat that passed the queen to the taker; otherwise -1 (the taker had it from the deal and played it themselves).
- New export `set_memory(seat, grudgeTarget, tilted)`, called before each hand for every bot seat.
- **Grudge:** when an Avenger takes the queen and `queen_giver()` is not its partner, the giver becomes its grudge target for the next 3 hands. A newer grudge replaces an older one.
- **Tilt:** set for the hand after a bot took the queen of spades.

Undo and Replay restore the memory from the start of the hand, along with the rest of the page state.

### Engine interface

- `set_style(seat, style)` with ids 0 Steady, 1 Careful, 2 Gambler, 3 Team player, 4 Lone wolf, 5 Avenger. `init` resets every seat to Steady. `set_persona` keeps its meaning (samples, noise and objective weights); the page sends Steady's weights for every style.
- `queen_giver()` and `set_memory(seat, grudgeTarget, tilted)` as above.
- `habit_count(seat)` returns how many habit plays and passes the seat has made since `init`, for measuring.
- Easy's random moves (`noise`) still come first, before the search and the habits.

### Page

- The style menus gain Avenger. Each style's short description in settings says what its habits are.
- `setBots` sends `set_style` for each bot.
- At the end of each hand the page updates grudges and tilt as above, and before each hand it calls `set_memory`. The memory is part of the undo point.
- The coach is unaffected: it evaluates your seat, which is always Steady.

### Harness

- New option key `style` for `--cand-opts` and `--base-opts`, applied to that side's seats.
- Deal mode has no memory between hands. Game mode (`--games`) keeps grudges and tilt exactly as the page does, using `queen_giver()`.
- The report adds the candidate's habit plays per hand, from `habit_count`.

## Measurement

For each style, playing as a team against Steady at Normal:
- **Visibility:** habit plays and passes per hand, per seat. Target: at least one per hand on average, so a player sees each bot's habit most hands.
- **Cost:** points per hand against Steady over 4000 deals, and win rate over 1000 game pairs. There is no strength target, but no style should be worse than Easy (Normal beats Easy by about 7 points per hand), so the cap is 3 points per hand. A style over the cap gets a lower tolerance.
- **Moods and Avenger:** measured in game mode, where totals and grudges exist.

The dials (tolerance and rate) are tuned from these numbers once, and the results are recorded in CLAUDE.md.

## Testing

- **Engine (Node, against `web/leekha.wasm`):**
  - With tolerance 0, every style plays exactly like Steady.
  - For each habit, a position found by searching seeds where the habit applies: with tolerance very large and rate 1, the bot plays the proposed card.
  - Forced plays are never overridden.
  - Moods: Nervous halves the habit rate. Checked by counting habits at totals of 85 against 0 over the same positions.
  - `queen_giver()` covers all three cases: played onto the trick, passed, and kept from the deal.
- **Harness:** the `style` option reaches the engine and is recorded in the result; in game mode an Avenger's grudge is set after it takes the queen.
- **Page:** check in the browser that the style menus, undo with a grudge active, and a full game with all five styles work.

## Out of scope

Speech or reaction lines; per-player persistent rivalries beyond 3 hands; changes to Steady or to the coach.
