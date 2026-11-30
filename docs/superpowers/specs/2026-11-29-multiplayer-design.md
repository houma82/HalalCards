# Multiplayer: design

Status: drafted 2026-11-29, open questions answered and design agreed with Ali on 2026-11-30, waiting for Ali's review of this file. Plan to follow.

## Goal

Friends play Leekha, Tarneeb and 400 together online, each on their own phone or computer, with bots in any empty seats. Any game added later must work online by adding one server module and wiring its page, with no change to the room, the adapter or the protocol.

It must cost nothing: free plans only, and going over a free limit must make requests fail, never produce a bill. Expected use is a few tens of people.

Solo play stays exactly as it is today: offline, installable, no network.

Security is a first-class requirement: nothing a player or stranger sends may run code on another player's device, harm the server, or use up the free quota.

## Decisions

- Server-authoritative play: a small server holds the deal, checks every move, runs the bots and sends each player only what that player may see.
- Host: Cloudflare Workers with Durable Objects (free plan fails closed). The room logic does not depend on Cloudflare, so it can move to another host.
- All three games, through one JavaScript module per game (approach A). Rejected: a common export set in every C++ engine (approach B), which needs much more engine code and a fixed binary view format.
- Invites: a room code and a link. No public lobby.
- Only the host sets rules, bot levels and styles, and the turn timer.
- Coach: always off in multiplayer (no hints, no mistake flags, no coach statistics).
- Turn timer: chosen by the host: off, 30 s, 60 s or 2 min per move.
- Late join: only with the host's approval; the newcomer takes a bot seat at the next hand.
- No chat or reactions.
- One device per seat at a time.

## Hosting

Cloudflare free plan, checked on 2026-11-30 ([pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [limits](https://developers.cloudflare.com/durable-objects/platform/limits/)): 100,000 requests a day (opening a WebSocket is one; incoming WebSocket messages count 20 to 1; outgoing ones are free), 13,000 GB-s of Durable Object run time a day, failing with an error until 00:00 UTC once exceeded; SQLite-backed Durable Objects only, 5 GB storage per account; 30 s of CPU per incoming request or message.

The Durable Object does not use WebSocket hibernation, so the wasm instance stays in memory while a room is active and run time is charged for the whole connection. At 128 MB per room the free run time covers about 28 hours of active rooms a day. Restarts are still possible, which is what `restore()` is for.

Fallback hosts, in order, if Cloudflare stops being free: Render free web service (sleeps after 15 minutes idle, about a minute to wake); Deno Deploy (room state shared through Deno KV); Ali's own computer or a Raspberry Pi behind Tailscale Funnel. Not free any more for new accounts: Fly.io, Koyeb. Supabase pauses idle free projects.

The static site stays on GitHub Pages. Only the multiplayer server moves between hosts; the pages need only a different server address (one constant in `web/mp.js`).

## Architecture

```
GitHub Pages: index.html, leekha.html, tarneeb.html, four-hundred.html, web/mp.js
        |  one WebSocket per player, JSON
Cloudflare Worker -> one Durable Object per room (server/cloudflare.js)
        |
     Room (server/room.js): seats, lobby, host, timers, scores, storage, limits. No game rules.
        |  game contract
     server/games/leekha.js, tarneeb.js, 400.js, listed in server/games/index.js; each wraps its wasm
```

### Room (`server/room.js`)

Plain JavaScript, no host APIs, tested in Node.
- `new Room({ games, store, clock, random, instantiate })`: `games` is the module list, `store` has async `get(key)`, `put(key, value)` and `deleteAll()`, `clock` gives `now()` and `setTimer(ms, fn)` / `clearTimer(id)`, `random(n)` gives n bytes from `crypto.getRandomValues`, `instantiate(module)` gives a fresh instance of the module's wasm.
- `room.create(game)` for a new room, `room.restore()` to rebuild everything from `store` after a restart.
- `room.connect(clientId)` (the adapter has already checked the origin and the per-IP limits), `room.receive(clientId, text)`, `room.disconnect(clientId)`.
- `room.onSend = (clientId, message) => ...`, `room.onClose = clientId => ...`, set by the adapter.

### Game contract (`server/games/<game>.js`)

Each module exports `{ id, wasm, create(exports, rules) }`, where `create` returns an object with:
- `newGame(scores)`, `startHand(dealer)`.
- `phase()`: `'pass' | 'bid' | 'trump' | 'play' | 'handOver' | 'thrown'`.
- `toAct()`: the engine seats that must act now (all four during Leekha's passing).
- `legal(seat)`, `apply(seat, move)`: moves are JSON such as `{ play: 37 }`, `{ bid: 8, suit: 2 }`, `{ trump: 1 }`, `{ pass: [3, 17, 40] }`; `apply` returns false for anything the engine refuses, and validates types and ranges first.
- `bot(seat, level, style)`: a move from the same personas, styles and bidding modes as solo play.
- `view(seat, spectator)`: the snapshot the page's `V` expects, holding only what that seat may see, already turned so `seat` is 0 (only the module knows which fields hold seats). A spectator gets no hand.
- `publicMove(viewer, actor, move)`: the move as `viewer` may see it (a Tarneeb bid without its suit under the suit limit), or `null`. Module-level, with `turnRecord`, `turnScores` and `turnOver`, which turn the hand record, the scores and the game result for a receiver.
- `handResult()`: score changes plus the full hand record (the same content Copy hand uses).
- `gameOutcome(scores)`: the winning side, a draw, or `null`.
- `load(record)`: rebuilds the current hand from its deal and recorded moves.
- `rulesSchema`: the rule settings this game accepts, with allowed values, used to validate `setup`.

Engine changes: one Leekha export that loads a deal before passing (so a restart during passing restores), alongside today's `load_deal(leader)`, which loads the deal after passing. Tarneeb and 400 restore with their existing `load_deal` plus the recorded moves. After a restart, Tarneeb's next deal is a full shuffle even with table dealing on (the engine treats a loaded deal like a new game); nobody will notice.

### Adapter (`server/cloudflare.js`)

A Worker routes `/room/<code>` to the Durable Object named by the code and `/new/<game>` to a fresh code. The Durable Object instantiates the game's wasm, creates the Room, accepts WebSockets after the origin check, forwards messages both ways, maps `store` to Durable Object storage and `clock` to timers and alarms. A small separate Durable Object keeps per-IP counters for rate limits. A later `server/node.js` or `server/deno.js` adapter does the same for a plain server.

## Seats and views

The engine keeps its seat numbers. Each player sees the table turned so they sit at the bottom: engine seat `s` appears to the player at engine seat `p` as seat `(s - p + 4) % 4`. Play order and partners (2 apart) survive the turn. Spectators waiting for a late join see the view of the seat they asked for, without its hand.

What a player may see: their own hand, the number of cards in each hand, the current and last trick, every bid (under Tarneeb's suit limit the number only, never the suit), the contract and trumps once chosen, the dealer, tricks, scores, and in Leekha the cards they passed and received. After a hand ends, the full hand record goes to everyone for the review and Copy hand.

## Protocol

JSON over one WebSocket per player. Seats in messages are always the receiver's turned seats.

Client to server:
- `hello { v, name, token? }`: join, or rejoin with the saved token. `v` is the page version.
- `sit { seat }`, `stand {}`: before the game starts.
- `setup { rules, bots, timer }`: host only, before the start. `bots` gives level and style per bot seat; `timer` is 0, 30, 60 or 120.
- `start {}`, `rematch {}`: host only.
- `move { ... }`: the game's move JSON.
- `next {}`: ready for the next hand.
- `admit { id, seat }`, `refuse { id }`: host only, answering a late-join request.
- `leave {}`.
- `ping {}`: every 25 seconds. The server answers `pong {}`. A ping is not activity, so it never keeps a room open.

Server to client:
- `welcome { you, token, host }`.
- `lobby { game, seats, rules, bots, timer, host, phase, waiting, seated, scores, hand }`: seats list names, bot or human, connected or not; `seated` says whether the receiver holds a seat, `hand` is the number of hands started. On a join or rejoin the lobby comes before the view and the hand result, so the page knows names, rules and the timer before it draws.
- `pong {}`: the answer to `ping`.
- `view { V }`: the turned snapshot after every change.
- `event { seat, move }`: one per play, bid or pass, sent before the `view` that includes it, so the page animates as in solo play.
- `handOver { record, scores, over }`.
- `asks { list }`: to the host only, every open late-join request as `{ id, name, seats }` with the bot seats on offer; an empty list clears the prompt.
- `notice { k, p }` and `error { k, p }`: a text key and its values, drawn by the page through `t()`, so every player reads them in their own language. New keys use the prefix `mp.` in `web/text-common.js`.

The server checks that the sender holds the seat it acts for, that it is that seat's turn, and that the move is legal through the game module and engine. Anything else gets an `error` and changes nothing. A connection silent for 75 seconds (no message and no ping) is closed, which starts the seat's 60-second hold, so a half-open socket cannot keep a seat looking connected. A `hello` whose version does not match the server gets an `error` asking the player to update (the service worker's update banner already handles that).

## Room lifecycle

- **Create**: "Play with friends" in each game page's settings asks for a name (remembered on the device) and creates a room. The page shows the code and a link such as `tarneeb.html?room=KTBRM`. The picker (`index.html`) has a "Join a room" field: the server says which game a code belongs to, and the picker opens that page.
- **Lobby**: players pick free seats; empty seats show as bots with their level and style. The host (the creator) sets rules, bot levels and styles, and the turn timer; others see them read-only. The host, who must be seated, starts the game once at least two people hold seats (a room is for playing with friends; one player plays against bots offline); bots fill empty seats, and anyone still unseated becomes a late joiner asking the host for a seat.
- **Host**: if the host leaves or drops, the next connected human in seat order becomes host.
- **Play**: bots move on the server with short pauses so humans can follow, one bot computation at a time per room. The end-of-hand dialog waits for every human's `next`, or 30 seconds.
- **Turn timer**: when it runs out, a bot (Normal, Steady) plays that one move; the player keeps the seat. A Leekha pass counts as one move.
- **Late join**: someone who opens the link of a started game waits with "Waiting for the host". The host gets a prompt naming them, with Accept or Decline, and on Accept picks which bot seat when there are several. The newcomer watches the rest of the hand without any hand shown, then takes the seat at the next deal with that seat's score. Decline tells them so and closes their connection. At most one pending request per person.
- **Dropped connection**: the seat is held for 60 seconds, then a bot (Normal, Steady) plays it until the player reconnects with their token. Others see "Rami's connection dropped, a bot is playing for now."
- **One device per seat**: a second connection with the same token takes the seat over; the first shows "Playing on another device" and is closed.
- **End and deletion**: the game ends by the usual rules; the host can start a rematch with the same seats. The room and its storage are deleted:
  - 30 seconds after a hand ends (a thrown-in deal included) with fewer than two people playing (seated and not replaced by a bot, or admitted for the next deal), unless someone is admitted or comes back meanwhile; the player left finishes the hand but cannot start a rematch alone;
  - at once when the last connected human taps Leave;
  - 60 seconds after the last human connection drops, if nobody reconnects;
  - after 30 minutes without any move or lobby action while someone is still connected.

## Saving and rebuilding a room

After every change the Room stores: the lobby state (seats, names, tokens' hashes, host, rules, bots, timer), the game's scores, the bots' memory between hands (Leekha's Tilted flag), and the current hand's record: dealer, deal, passes, and every bid, trump choice and play in order. To rebuild, it loads the deal into a fresh engine through the game module and applies each recorded move. Bots' past moves come from the record, so the random state does not matter. Players reconnect with their tokens and get their views.

## Security

Protecting players' devices:
- Player names are the only free text from other people. 1 to 16 characters after trimming; control characters, bidi override and isolate characters, and the markup characters `<`, `>`, `&`, `"`, `'` and the backtick are removed by the server and again by the page, and runs of spaces collapse to one. Pages insert names only as text (`textContent`, or escaped before any `innerHTML`), everywhere: lobby, seats, log, end-of-hand table, review, Copy hand.
- The page reads every server message through a strict reader in `web/mp.js` that checks the message type, field types, ranges and lengths (cards 0 to 51, seats 0 to 3, text keys that exist in the tables) and ignores anything else.
- A Content Security Policy on all four pages: `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`, `connect-src 'self'` plus the one game server address, and other sources limited to `'self'` (scripts keep `'unsafe-inline'` because the pages use inline scripts; escaping is the main defence).
- Room links carry only the code. The rejoin token lives in localStorage on the device and never appears in a URL.

Protecting the server and the free quota:
- WebSockets are accepted only with an `Origin` of `https://houma82.github.io` (plus `http://localhost` and `http://127.0.0.1` only when the Worker runs with `DEV=1`, which `wrangler dev --var DEV:1` sets; the deployed server refuses them), over TLS (`wss`) in production.
- Limits: 2 KB per message; 10 messages a second per connection, closing the connection above 30; at most 8 connections per room; room creation limited per IP (10 an hour) and wrong-code joins limited per IP (20 an hour), counted in a separate Durable Object. Added after the plan 3 review (2026-11-30): at most 3 open rooms per IP, a room where no hand starts ends after 10 minutes, and at most 120 messages a minute per room from all connections together.
- Room codes: 5 letters from 20 consonants (3.2 million codes), generated from `crypto.getRandomValues`. Joining a started game needs the host anyway.
- Tokens: 128 random bits; the Room stores only their SHA-256 hashes.
- Only clients send messages; bots move on the server's own schedule, so clients cannot trigger extra bot computation. The engines receive only validated integers and also refuse illegal moves themselves.

Data and secrets:
- Stored: names, seats, token hashes, rules, scores, the current hand. No IP addresses except in the rate-limit counters, which expire within the hour.
- Logs hold no names, tokens or cards.
- Cloudflare deploy credentials stay with Ali (`wrangler login` on Ali's Mac, which keeps the login in wrangler's own config outside the repository, or a narrowly scoped API token as a GitHub secret if deploys are automated). Nothing secret in the repository.
- The server has no runtime packages. `wrangler` is a development tool only, pinned to an exact version at least 7 days old and installed only with Ali's approval.

## The page

- `web/mp.js`, shared by the game pages and the picker: the connection with reconnect and backoff ("Reconnecting…"), the strict message reader, the lobby screen, the host's late-join prompt, the timer display, name handling. The server address is one constant here. The service worker caches `mp.js`, never the server.
- Each game page gets a multiplayer mode: `call()` sends a move instead of asking the local worker, `V` comes from `view`, `event` drives the same `flyIn` and `sweepTo` animations. The bot loop, undo, replay, coach and hint are off. Seat names come from the lobby; style tags show for bots only.
- The review and Copy hand work from each `handOver` record; the perfect-play solver runs on the player's device as today.
- Statistics: multiplayer hands are kept under a separate "Online" heading without coach figures; the perfect-play figure still runs on the device.
- All new text has English and Arabic (`mp.` keys); `tests/i18n.js` covers `mp.js`.
- Without a connection, "Play with friends" says so plainly; solo play is unaffected.

## Testing

- `tests/mp_room.js`, with the real wasm, fake clients, a fake clock and an in-memory store: a whole game of each of the three games with 2 humans and 2 bots; illegal, out-of-turn and wrong-seat moves refused; host-only messages refused from others; the late-join flow; timer moves; the 60-second hold; the deletion rules; one device per seat; `restore()` in the middle of every phase gives the same views as before.
- `tests/mp_contract.js`: the same checks against every module in `server/games/index.js`, so a new game is tested automatically.
- `tests/mp_privacy.js`: scans every outgoing message for cards (or hidden bid suits) the receiver may not see before the hand ends.
- `tests/mp_fuzz.js`: thousands of random and malformed messages (wrong types, huge values, missing fields, unknown types, oversize text): the Room never throws, never changes state, never leaks.
- `tests/mp_names.js`: names such as `<img src=x onerror=...>`, bidi overrides and control characters pass through the server and the page's drawing helpers without creating elements or attributes.
- Limits: message size, message rate, connection count and per-IP counters.
- Manual, before telling friends: two or three phones over mobile data, in English and Arabic.

## Order of work

0. Spike: measured in Node on 2026-11-30 (M-series Mac): the slowest Hard Tarneeb bid took 3 ms and move 8 ms; the slowest Hard Leekha pass 18 ms and move 36 ms; the engines use 5 and 9 MB of memory. That is about a thousand times under the 30 s CPU limit, so the remaining check (that a Durable Object loads the wasm and runs at a similar speed) moves to step 3, and the Cloudflare account is first needed there.
1. Room, protocol and security layer with the Tarneeb module, tested in Node.
2. The 400 and Leekha modules, Leekha's new export, and the contract tests.
3. Cloudflare adapter and the rate-limit object, deployed by hand with `wrangler`.
4. `web/mp.js` and multiplayer mode in the Tarneeb page, plus the picker's Join a room.
5. The same for the 400 and Leekha pages (done, plan `docs/superpowers/plans/2026-11-30-multiplayer-400-leekha-pages.md`), then the CSP and Online statistics (done, plan `docs/superpowers/plans/2026-12-01-csp-and-online-stats.md`).
6. Optional: deploy the Worker from GitHub Actions.

## Approvals needed

- A free Cloudflare account (Ali creates it), needed from step 3. Ali then runs `wrangler login` once; Claude never sees the password.
- Installing `wrangler` (exact pinned version at least 7 days old), also at step 3.
- Any GitHub Action for deploying the Worker.
- For a Node fallback adapter later: the `ws` package, under the same rules.
