# UX round 2: options, rule fixes, lobby and table

Date: 2026-12-02. Status: approved in conversation, awaiting review of this written spec.

## Why

Ali played online and solo and sent a list of comments. The aim is that online play feels as comfortable as solo play (same options, saved), that the lobby shows who is there and lets the host manage it, that bots are named and marked the same way for everyone, that a stalled table says why, and that two rules work as played at a real table. Sound effects are left for a later, separate discussion.

What Ali said, in short:
- Online lacks some options, such as auto play forced cards; if that was to avoid signalling, add a short delay (about 0.5 s).
- Tarneeb, Bid only scoring with "End the hand when the bid is made": the hand went on after his team made its bid until the opponents took a trick.
- Online options should be saved.
- New option: auto play when all allowed cards are equivalent (consecutive cards), playing the highest; leekhas excluded.
- Lobby: see people who joined but did not sit; a Ready button for non-hosts; the host starts only when all are ready; a kick button.
- Bots marked clearly, including a disconnected player's seat while a bot plays it.
- Bot names fixed by seat, the same for every viewer.
- A panel explaining why the game is waiting, without naming players.
- Trex: an option to redeal when a player holds the four 2s, or three 2s and the 3 of the fourth colour.

Decisions taken in conversation:
- Tarneeb "All 13 tricks wins the game" means: a bid of 13 that is made wins the game. Nothing else about 13 tricks is special.
- Kick works at any time; the kicked person may ask to join again and the host decides.
- Trex redeal: automatic once Trex is chosen; the owner then chooses again from all open contracts; the log names the holder. On by default.
- Online bots get one name per room seat: Sami, Rami, Nada, Ziad for room seats 0 to 3.
- The waiting reason comes from the server as a code.

What exists today (checked in the code):
- Auto play forced cards is visible online in all four pages and sends the card at once (`maybeAutoPlay` calls `humanPlay`).
- Tarneeb, 400 and Trex save the device settings while online; Leekha saves only `speed` and `autoForced` into `S.solo`.
- The `lobby` message lists only the four seats; unseated people are invisible. No Ready, no kick (`HOST_ONLY` is setup, start, rematch, admit, refuse).
- Empty seats fall back to `c.seat1..3` relative to each viewer, so one bot has different names on different screens. The table has no bot marker.
- After Next hand nothing says the room waits for others (`st.ready` is never sent).
- Trex has no redeal; the Room already handles thrown deals for Tarneeb and 400 (`phase() === 'thrown'`, then `dealNext`).

The work is three parts, built in order. Part A changes no protocol, except the online half of A2. Parts B and C share protocol `VERSION` 6 and ship together: server first (with Ali's OK), then the pages.

## Part A: options

### A1. Delay for automatic plays online

Online, any automatic play (a forced card, or an equivalent card from A2) waits 500 ms before the move is sent, so its timing does not reveal that you had no choice. The wait is cancelled if the view changes before it ends (a new view for another position, a reconnect). Solo keeps today's pause, which follows the speed setting.

### A2. Play equivalent cards automatically

A new device option, `autoEquiv`, off by default, in Play and display next to "Play forced cards automatically", in all four games, solo and online.

Engine export in each of `src/leekha.cpp`, `src/tarneeb.cpp`, `src/400.cpp`, `src/trex.cpp`: `auto_card(seat)` returns a card when the seat is to play, has two or more legal cards, and all of them are interchangeable; otherwise -1. It reuses the solver's reducer (`reduceEquivalent` in Leekha, `ddReduce` elsewhere): the card is returned when the reducer leaves exactly one representative of the legal set. The reducer merges cards of one suit when every card between them is already played (not in the current trick) or in the seat's own hand, so only public information and the seat's own hand are used. The returned card is the highest of the legal cards.

Exclusions, beyond what each reducer already does:
- Leekha: leekhas are never merged (already so); cards with different points are not merged (already so).
- Trex: penalty cards and doubled cards are never merged (already so, as `cardBase` must be 0; doubled cards must be added to the check); the layout (phase 3) never auto plays.
- Tarneeb and 400: no change; a trump merges only with trumps, as suits are separate.

Pages: `maybeAutoPlay` plays the card from `auto_card` when `autoEquiv` is on and no forced card applies, with the same pause (solo) or the A1 delay (online). Undo skips these plays as it skips forced plays. The coach check is not run for them, since there was no real choice. Online the page's engine copy does not hold the live position and the views do not carry every played card, so the server computes it: each game module adds `auto` (a card or -1) to the view of the seat to play, from the same engine export. It is sent only to that seat and uses only public cards and that seat's hand, so it reveals nothing. Since this adds a view field, the online half of A2 ships with protocol `VERSION` 6 (Parts B and C); solo works as soon as Part A lands.

Tests, in each game's AI or rules test: a run of three cards with nothing outstanding between them returns the highest; a card held elsewhere between two of them returns -1; a single legal card returns -1 (that is the forced rule); a leekha (Leekha), a penalty card or a doubled card (Trex) breaks the run; the Trex layout returns -1.

### A3. Leekha saves its online options

While online, every device option changed in Leekha is saved, as in the other three pages. The room's rules stay out of what is saved (they live in `S.settings` online, so the save goes through `S.solo` for every device key, not only `speed` and `autoForced`).

## Part B: rules

### B1. Tarneeb: only a made bid of 13 wins the game

The rule keeps its internal name `kaboot` (saved settings, room rules, Copy hand text and statistics keep working); its meaning changes.

Engine (`src/tarneeb.cpp`):
- The hand's game-winning result (`scoreHand`'s third value, `hand_result` OUT[2]) is the bidding team when the contract is 13 and it is made, else -1. A sweep on a bid of 7 to 12, a defending sweep, and a failed 13 score normally.
- `handValue` and `contractValue` follow the same rule, so bots, bidding estimates, the coach and the review solver aim for it correctly.
- `madeAndDone` drops its sweep clause: once the bid is made the hand ends (a made 13 has taken every trick anyway).

Pages and texts: label "Bidding and making 13 wins the game" ("من يطلب 13 ويأخذها يربح اللعبة"), description "Off: a made 13 scores like any other bid."; the end-of-hand lines say the team made a bid of 13 and wins the game. The server module's record keeps the field `kaboot` with the new meaning.

Docs: `docs/rules/tarneeb.md` and CLAUDE.md corrected (the bot section's "taking all 13 tricks counts as a win", the endMade bullet's "not while it has taken every trick so far"); CLAUDE.md notes that the Tarneeb bot measurements were made under the old reading.

Tests: `tests/tarneeb_endmade.js`: a sweep on a 7 ends after trick 7 and scores 7 with no game win; a made 13 wins; a defending sweep scores 13 for the defenders and no win; a failed 13 scores -13. `tests/tarneeb_rules.js`, `tests/tarneeb_review.js` and `tests/tarneeb_coach.js` updated where they assumed the old meaning.

### B2. Trex: redeal on 2s

New rule `redeal2`, on by default: a solo setting (`trex-settings`) and a room rule set by the host.

Engine (`src/trex.cpp`):
- `set_options(partnership, redeal2)`.
- `choose_contract(4)` with the rule on, when one seat holds all four 2s, or three 2s and the 3 of the suit whose 2 it lacks, sets phase 5 (redeal) instead of starting the layout. `redeal_holder()` returns that seat. The contract is not marked used and the deal does not count.
- The caller then deals again with `start_deal(owner)` for the same owner, who chooses again from all open contracts, Trex included.
- Bots choose contracts as before. An owner who holds the 2s may choose Trex to get a new deal; that is accepted as part of the rule.

Solo page (`web/trex.js`): on phase 5, log "Redeal: {seat} held too many 2s." (`tx.redeal2`), pause, deal again for the same owner. Undo and Replay deal never reach back past a redeal. Statistics skip the thrown deal.

Server (`server/games/trex.js`): phase 5 maps to the Room's `thrown` phase; the hand result is `thrown: true` with the holder's seat; the next deal keeps the same owner and the same deal number, and `carry` (kingdoms) is unchanged. The record of a thrown deal holds the deal, the contract choice and `redeal: holder`, so a restart replays to the same point. A notice `mp.redeal2` carries the holder's seat, turned for each viewer. The room rule `redeal2` is added to the module's rules and to `protocol.js`.

Tests: `tests/trex_rules.js`: four 2s trigger; three 2s and the matching 3 trigger; three 2s and another 3 do not; the rule off does not; after the redeal the owner, open contracts and deal count are unchanged. `tests/mp_games.js` or `tests/mp_room.js`: a room survives a redeal followed by a restart and replays to the same view.

## Part C: lobby and table

Protocol `VERSION` 6 (with B2's room rule). The strict reader in `web/mp.js` checks every new field.

### C1. People in the room

The `lobby` message gains `people`: a list of `{ id, name, waiting }` for everyone in the room who is not seated (in the lobby: unseated people; during a game: people waiting to be admitted or admitted for the next deal). `id` is the room's own counter (`st.nextId`), never derived from a token. The room dialog (`web/mp-ui.js`) shows them under the seats.

### C2. Ready

- Client message `{ t: 'ready', on: true|false }`, accepted only in the lobby from a seated person who is not the host.
- Each lobby seat carries `ready` (boolean; false for the host's seat and for bots).
- `start` is refused with `mp.notReady` unless every seated, connected non-host person is ready. The host's Start button is disabled with a hint until then.
- Cleared for everyone when the host changes the rules, a bot's level or style, or the timer (`setup`); cleared for one person when they sit, stand or change seat.
- Rematch after a game is unchanged (no Ready).

### C3. Kick

- Host-only client message `{ t: 'kick', id }`, at any time. Refused when `id` is not a person in the room or is the host.
- In the lobby the person is removed. During a game the seat passes to a bot (`FILL`) for the rest of the game; the host may later admit someone to it through the late-joiner path.
- The kicked connection gets the error `mp.kicked` ("The host removed you from the room.") and is closed.
- The room keeps the hashes of kicked tokens (at most 16, oldest dropped, saved with the room). A connection with such a token, in any phase, joins as an asker (`waiting`), and the host admits or refuses it; admitting clears the hash. Someone who clears their storage arrives as a new person; that cannot be prevented without accounts.

### C4. Bot marker

A robot icon (inline SVG in `UI.icon`, like the header icons) is shown next to the name, on the table and in the lobby, for a computer seat and for a person who dropped while a bot plays for them. The person keeps their name; the icon's title reads "The computer is playing for {name} until they return." (`c.botFor`) or "Computer" (`c.bot`). Solo play shows no marker.

### C5. Fixed bot names

Each lobby seat carries `abs`, its room seat 0 to 3. Online, a computer seat is named by room seat: Sami, Rami, Nada, Ziad (`c.bot0..3`, with Arabic forms and the grammatical form of the name, so Nada is feminine wherever she sits). `MPPage.names` passes the names to `I18n.setNames`, which gains a per-seat form so `tSeat` picks the right form for a named seat. Solo is unchanged.

### C6. Waiting reason

Each `view` carries `wait`: null or one code from a fixed list, which the strict reader checks:
- `pass`: others are still passing (Leekha);
- `double`: others are choosing doubles (Trex);
- `next`: you pressed Next hand and others have not;
- `rematch`: the game is over and the host has not started a new one;
- `hold`: the player to act lost connection and the room waits up to a minute for them (only when no move timer would act sooner).

The server computes it per viewer and only when that viewer has nothing to do. The page shows the matching text (`mp.wait.<code>`) in a small line in the middle of the table. No code names or points to a player.

### Security

- New messages have strict shapes and are checked before any state changes; `kick` is host-only; `ready` only from seated non-hosts in the lobby.
- `people` and `wait` carry no token, hash, connection detail or hidden game information; `tests/mp_privacy.js` checks this.
- The per-room message limit covers repeated Ready toggling; the kicked-hash list is bounded.
- Names keep going through the existing stripping and are drawn as text.

### Tests

- `tests/mp_room.js`: Start refused until all are ready; Ready cleared by `setup` and by a seat change; kick in the lobby and in a game (seat goes to a bot); a kicked token returns as an asker in the lobby and in a game; the host cannot be kicked; `wait` codes for each case.
- `tests/mp_protocol.js`, `tests/mp_client.js`: the new messages and fields, with bad values refused.
- `tests/mp_privacy.js`: as above.
- `tests/i18n.js`: the new texts in both languages.
- `tests/mp_page.js`: names by `abs` and the bot marker flag.
- `tests/mp_games.js`: `auto` in the view of the seat to play only, matching `auto_card`.

## Out of scope

Sound effects (a later discussion). Bot strength work (parked).
