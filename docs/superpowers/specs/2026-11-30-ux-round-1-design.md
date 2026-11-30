# UX round 1: navigation, looks, shorter text, per-game changes

Approved in conversation with Ali on 2026-11-30, from his first round of UX comments after playing online.

## Goal

Make the app quicker to get around and easier to read on a phone: choose solo or online from the picker, icon buttons in a compact header, confirmations before losing a game, cards that read at a glance, shorter play text, and a few per-game fixes. Solo and online play keep working as today.

## Decisions made with Ali

- Tarneeb ending a hand once the bid is made: a setting, on by default.
- Cards in play text: colored chips in both languages (not letters).
- Bot levels: one per bot, and statistics in a single bucket for all games.
- Leaving a solo game: a warning, and the game is lost (no save and resume in this round).
- Join a room stays on the picker's main screen.

## A. Navigation and header (all four pages)

### Picker (`web/index.html`)
- Tapping a game card opens a small dialog with two buttons, **Solo** and **With friends**, plus Cancel. Escape or a tap outside closes it.
- Solo opens the game page as today (`location.replace`).
- With friends asks for a name on a first visit (the same name rules and `mp-name` storage as today), creates a room with `MP.createRoom(game)`, sets the `mp-made` flag and opens the page with `?room=<code>`, which shows the lobby. Errors (offline, too many rooms) show in the dialog, using the existing `mp.*` texts.
- Join a room stays under the cards, unchanged.
- The Language row is replaced by a small button in the picker's header: it shows "ع" while in English and "EN" while in Arabic, and switches at once. It has a label for screen readers in both languages.

### Game header (Leekha, Tarneeb, 400)
- One row: home icon, the game's name, then icon buttons for statistics, language, settings and new game. All icons are inline SVG (no outside requests), at least 40 px tap targets, each with a tooltip (`title`) and an `aria-label` in the current language.
- The language button works as on the picker.
- Statistics opens the existing statistics dialog.
- Settings opens the settings dialog (Leekha's "Rules and players" becomes the same gear).
- Online, statistics and new game are hidden (the `online` class), as they are off online today.

### Settings dialogs
- Remove the Language row, the Statistics button and the Play with friends section from all three settings dialogs.

### Confirmations
One small shared confirm dialog per page (title, one line, Cancel and a confirm button).
- **New game**: while a game is in progress, "Start a new game? This one will be lost." Once the game is over, or before any card or bid, it starts at once.
- **Home icon** and **Back**: while a solo game is in progress, "Leave this game? It won't be saved." Online: "Leave the room? You can come back with the code." Online, confirming leaves the page only; the seat is kept as today (reconnect from the picker with the code).
- **Back**: on load each game page adds one history entry (`history.pushState`). A `popstate` shows the confirm dialog; confirming goes to the picker with `location.replace`, cancelling pushes the entry again. When no game is in progress Back goes straight to the picker.
- "In progress" means at least one hand has been dealt and the game is not over.

### End of game
- The final score dialog gets a **Main menu** button next to New game (solo) or Play again (online). It goes to the picker without a confirmation.

## B. Looks and wording (all three games)

### Card faces
- Remove the corner numbers. The centre number is about twice its current size and bold, in the card's color scheme.
- Leekhas keep the dashed inner border and the black badge ("★ 13", "★ 10"); the small star moves under the centre number.
- The same face is used in the hand, the trick, seat displays and the review.

### Review dialog
- Fixed width and height per screen size (desktop and the phone media query). The text area (step, values, notes, costly plays) has a fixed height and scrolls inside. Stepping through a hand never changes the dialog's size or moves its buttons.

### Coach panel
- Moves below Scores in the right column. Order: Contract (Tarneeb only), Scores, Coach, This hand. 400 and Leekha: Scores, Coach, This hand.
- One compact row: a bulb icon button (show best play, with tooltip and `aria-label`) and the Flag mistakes toggle; the coach's line and the card list below it, in a smaller font.
- The phone's Hint button becomes the same bulb icon.

### Cards as chips in text
- Any text param named `card` or `cards` is drawn as colored chips (the color as background, the number on it), the same look as Leekha's `chip()`. Each chip has `aria-label` from `c.card` ("blue 12"). Chips are built as DOM nodes; all other params stay text, so names are never parsed as markup.
- Plain-text places keep words: Copy hand, `aria` labels, console messages.
- The `{color}` param for a suit (trumps, bid suits) becomes a color dot without a name in play text; settings and help text keep names.

### Shorter play text
Every log, message, coach and result line gets shorter, in both languages. Arabic follows the same cuts and the existing glossary. Settings descriptions and help notes are not play text and keep their sentences. `▢` below stands for a chip, `●` for a color dot. Plurals keep their one/other (and Arabic) forms.

Shared (`c.`):
| Key | Today | New |
|---|---|---|
| c.led | Trick {n}: {who} led {card}. | Trick {n}: {who} {card} |
| c.takes | {who} takes the trick. | {who} takes it. |
| c.onlyLegal | {cardCap} is your only legal card. | Only {card} can be played. |
| c.tapAgain | Tap {card} again to play it. | Tap {card} again to play. |
| c.bestPlayIs | Best play: {card}. | Best: {card} |
| c.strongerCard | {cardCap} was stronger here: about {d} points better on average. | {card} was better by about {d}. |
| c.claimWhy | Every card {who} holds beats everything left in its suit, and nobody can trump them. | All of {who}'s cards are winners. |
| c.claimWhyDraw | … once the trumps are drawn. | All of {who}'s cards win once trumps are drawn. |
| c.claimTook | {who} took the last {n} tricks with all winners. | {who} took the last {n} with winners. |
| c.solving | {seat} to play. Solving with all hands visible… | {seat} to play. Solving… |
| c.winChance | about {v} to win the game | win ≈{v} |
| c.winMakeChance | about {v} to win the game, {make} to make it | win ≈{v}, make {make} |
| c.forcedBack | All your cards were forced, so this goes back to the bidding. | All forced: back to the bidding. |
| c.replayingDeal | Replaying this hand from the deal. | Replaying from the deal. |
| c.settingsSaved | Settings saved: a new game starts after this move. | Saved: new game after this move. |
| c.tookBack | Took back your last card. | Took back your card. |

Leekha (`lk.`):
| Key | Today | New |
|---|---|---|
| lk.pickPass | Pick 3 cards to pass to {seat}. | Pick 3 for {seat}. |
| lk.pickMore | Pick {n} more to pass to {seat}. | {n} more for {seat}. |
| lk.badPass | That pass would empty a color. Only leekhas and higher … can empty a color. | Can't empty a color: only leekhas and higher can. |
| lk.passedYouMsg | {seat} passed you {cards}. They're highlighted in your hand. | {seat} passed you {cards}. |
| lk.passWait | Waiting for the others to pass. | Waiting for the others. |
| lk.backToPass | Back to passing. Pick 3 cards to pass to {seat}. | Back to passing: 3 for {seat}. |
| lk.replaying | Replaying this hand. Pick 3 cards to pass to {seat}. | Replaying: 3 for {seat}. |
| lk.suggestedPass | Suggested pass: {cards}. It's selected for you. | Suggested: {cards} (selected). |
| lk.stronger | {cardCap} was stronger here, about {d} points better on average. | {card} was better by about {d}. |
| lk.takesPts | {who} takes the trick, {pts}. | {who} takes it: {pts}. |
| lk.allTaken | All 36 points were taken after trick {n}, so the hand ends there. | All 36 points taken after trick {n}: hand over. |
| lk.qsDeals | {who} took the queen of spades and deals next. | {who} took {card}, deals next. (and `.you`: "You took {card}, you deal next.") |
| lk.teamLoses | Your team loses. {seats} reached {max}. | Your team loses: {seats} at {max}. |
| lk.teamWins | Your team wins! {seats} reached {max}. | Your team wins! {seats} at {max}. |
| lk.drawSeats | Draw between {seats} at {max}. | Draw: {seats} at {max}. |
| lk.drawTeams | Draw. Both teams tied at the top with equal combined scores. | Draw: the teams are tied. |
| lk.finishedYou / Team | You (Your team) finished the hand with {p} points. | You (Your team) finished with {p}. |
| lk.perfectYou / Team | With perfect play from here, you (your team) end with {about}{v} points. | Perfect from here: {about}{v} for you (your team). |
| lk.costYou / Team / Them | {seat} played {card}, which costs you (your team, their team) {about}{n} points. | {seat} {card}: costs you (your team, them) {about}{n}. |
| lk.scanFound | {n} of your plays cost points with perfect play: | {n} costly plays: |
| lk.scanItem | Trick {t}: you played {card}, costing {about}{n} | Trick {t}: {card}, −{about}{n} |
| lk.scanNone | None of your plays lost points against perfect play. | No costly plays. |

Tarneeb (`tb.`):
| Key | Today | New |
|---|---|---|
| tb.allPassedNew | Everyone passed: new deal. | All passed: new deal. |
| tb.wonBid | {who} wins the bidding with {b}. Trumps: {color}. | {who} wins with {b}, trumps ●. |
| tb.resultMade | {who} bid {b} with {color} trumps and made it: | {who} bid {b} ●, made: |
| tb.resultDown | {who} bid {b} with {color} trumps and went down: | {who} bid {b} ●, down: |
| tb.highest | Highest bid so far: {b} by {who} | High bid: {who} {b} |
| tb.suggestBid | Suggested: {bid}, about {make} to make it. | Suggested: {bid}, make {make}. |
| tb.bidStronger | {bidCap} was stronger here: about {d} more chance to win the game. | {bid} was better: win +{d}. |
| tb.passStronger | Passing was stronger here: about {d} more chance to win the game. | Pass was better: win +{d}. |
| tb.rvWon | {who} won with {b}, trumps {dot} {color}. | {who} won with {b}, trumps ●. |
| tb.rvTeams | Your team took {a} tricks, they took {b}. | Tricks: us {a}, them {b}. |
| tb.rvPerfect | With perfect play from here, {side} ends with {about}{v} tricks (contract {note}). | Perfect from here: {side} {about}{v} tricks ({note}). |
| tb.rvCost | {seat} played {card}, which costs {side} {about}{n} tricks. | {seat} {card}: costs {side} {about}{n}. |
| tb.scanFound / Item / None | as Leekha | as Leekha ("−{about}{n}" in tricks) |
| tb.endedMade (new) | | Bid made: hand over after trick {n}. |

The bidding panel's line repeating the other players' bids becomes one compact row: "Rami 7 · Nada pass · Ziad 8" (Tarneeb with a dot for a known suit once shown; 400 with the bid's tricks).

400 (`fh.`):
| Key | Today | New |
|---|---|---|
| fh.thrownIn | Bids total {tot}, under 11: the cards are thrown in. | Total {tot}, under 11: thrown in. |
| fh.newDeal | Bids total {tot}, under 11: new deal. | Total {tot}, under 11: new deal. |
| fh.totalSoFar | Total so far {tot}. | Total {tot}. |
| fh.under11 | The four bids must total at least 11 or the cards are thrown in. | Bids must total 11 or more. |
| fh.contractPlay | {list} (total {tot}). Hearts are trumps. | {list} · total {tot} |
| fh.waitBelow | {who} is below 0: that team cannot win until {who} is back to 0. | {who} is below 0: no win until back to 0. |
| fh.tiedTop | Tied at the top: another hand is played. | Tied at the top: one more hand. |
| fh.suggestBid | Suggested: bid {b}, about {make} to make it. | Suggested: {b}, make {make}. |
| fh.bidStronger | Bidding {b} was stronger here: about {d} more chance to win the game. | {b} was better: win +{d}. |
| fh.rvBidding | Bidding: {list}. Hearts are trumps. | Bidding: {list}. |
| fh.rvTook | {who} took {tk} of {b}: {res}. | {who} {tk} of {b}: {res}. |
| fh.rvPerfect | With perfect play from here, {side} ends the hand {about}{v} points against the other team. | Perfect from here: {side} {about}{v} vs them. |
| fh.rvCost | {seat} played {card}, which costs {side} {about}{n} points. | {seat} {card}: costs {side} {about}{n}. |
| fh.scanFound / Item / None | as Leekha | as Leekha |

Keys not listed keep their text. The implementation may shorten a listed line further if it reads the same, and records any such change in the commit message.

## C. Per-game changes

### Leekha: both sides of the pass
- The received-cards panel shows two chip rows: "You passed to {seat}: ▢ ▢ ▢" and "From {seat}: ▢ ▢ ▢". Online the first row uses your own pass (from the pass you sent, or the timer's pass from the view).
- The received cards stay highlighted until your first play, as today.

### Tarneeb: end the hand when the bid is made
- New setting `endMade`, label "End the hand when the bid is made", on by default, in the Rules section (applies with the next game, as the other rules do).
- Engine (`src/tarneeb.cpp`): `set_options(scoring, kabootWins, suitLimit, endMade)`. After each trick, when `endMade` is on, scoring is Bid only, and the bidding team's tricks have reached its bid, and not (all-13 wins is on and the bidding team has won every trick so far), the engine plays the remaining cards at once with `policyMove` and the hand is over (phase 3). Scores are the same as if the hand had been played out, since nothing after that point changes them. New export `ended_at()` returns the number of tricks played before the early end, or 13 if the hand was played out.
- The whole hand stays recorded (`history_*`), so review, Copy hand and Best play see 52 cards. Statistics do not count cards played after the early end (as with a claim).
- The page logs `tb.endedMade` and shows the hand-over dialog; it does not animate the played-out cards.
- Copy hand: the rules field gets a fourth digit for `endMade` (`rules=<scoring><all13><suitlimit><endmade>`); a three-digit field reads as off, so old texts replay as before.
- Online: `endMade` is a room rule in Tarneeb's lobby (on/off, default on), checked by the server's rules schema, applied by the Tarneeb game module through `set_options`. Protocol `VERSION` goes to 4. The server is deployed before the pages are pushed (each with Ali's OK).

### 400: seat order and bid points
- The score table lists You, Rami, Nada, Ziad in seat order, each row with a small team mark (us or them color), then the two team totals and the partner-below-0 note.
- Bid buttons show the bid's point value (2, 3, 4, 10, 12, 14, 16, 27, 30, 33, 36, 39) with "{n} tricks" in small text under it. The minimum and the running total work as today. Seat labels, logs and the end-of-hand table keep tricks.

### Bots: a level each, styles in a tooltip
- Settings: the Difficulty choice is removed. Each bot row has its name, a level select (Easy, Normal, Hard) and a style select. Saved as `levels` (seats 1 to 3) in each game's settings; a saved `difficulty` without `levels` becomes that level for all three bots. Applied with the next game, like styles.
- Each bot gets its own persona from `LEVELS[level]`: samples, noise and bidding mode (Tarneeb, 400), and pass simulation (Leekha).
- An ⓘ button next to the bots heading opens a small popover listing every style with its description: on hover with a mouse, on tap otherwise; Escape or a tap outside closes it. The description lines under each bot are removed.
- The coach stays a Hard bot.
- Online rooms keep their single bot level (no change to the lobby).

### Statistics: one bucket
- `web/stats.js` keeps a single group of games. Stored data in the current format (v1, three groups) loads as v2 by merging: totals added, games joined in id order (ids start with the time), the last 21 keeping hand records and older ones folded into the totals.
- New games record `levels` (the three bot levels) instead of `diff`. The dialog drops the Easy, Normal, Hard tabs and shows one summary (last 20 games against all games, as today). `c.statsEmpty` becomes "No hands played yet."

## Testing

- `tests/stats.js`: v1 to v2 merge (order, folding, totals), single-group recording and summaries.
- `tests/tarneeb_rules.js` (or a new `tests/tarneeb_endmade.js`): with `endMade` the hand ends exactly when the bid is made under Bid only scoring; never under Tricks taken; not while all 13 is still possible with the all-13 rule; scores equal those of the same hand played out; `ended_at` values; save and load keep it.
- `tests/mp_protocol.js`, `tests/mp_games.js`: the `endMade` rule (default, refused values), and an online hand that ends early.
- `tests/i18n.js` keeps passing: every new key in both languages, no unused keys.
- Handtext tests: four-digit and three-digit rules fields.
- Browser checks: picker flows (solo, friends, join), header icons in both languages and at phone width, confirmations (new game, home, Back on desktop and a phone-sized window), card faces, review dialog size stays fixed while stepping, coach panel position, chips in the log in Arabic and English, per-bot levels, the style popover by mouse and by tap, 400 bid buttons and score table, Leekha pass panel solo and online, Tarneeb early end solo and online.

## Out of scope

Saving a solo game to resume, per-bot levels online, the deferred minors from plans 4 and 5.
