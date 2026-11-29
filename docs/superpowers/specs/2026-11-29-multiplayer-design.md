# Multiplayer: design (draft)

Status: draft, recorded on 2026-11-29 for later. Not reviewed or approved by Ali yet. When work resumes, go through "Open questions" first, update this file, get it approved, then write the plan.

## Goal

Friends play Tarneeb and Leekha together online, each on their own phone or computer, with bots in any empty seats. It must cost nothing: free plans only, and going over a free limit must make requests fail, never produce a bill. Expected use is a few tens of people, so load is not a concern.

Solo play stays exactly as it is today: offline, installable, no network.

## What Ali decided

- Server-authoritative play (option 1 of the exploration): a small server holds the deal, checks every move, runs the bots, and sends each player only what that player may see. Nobody can peek at other hands, and the game survives a phone going to sleep.
- Cloudflare Workers with Durable Objects as the first host, because its free plan fits and fails closed.
- Portability: the game logic must not depend on Cloudflare, so the server can move to another free host if Cloudflare's free plan changes.

## Hosting

Cloudflare free plan facts, checked on 2026-11-29 (recheck before starting): 100,000 requests a day, incoming WebSocket messages count 20 to 1 and outgoing ones are free, 13,000 GB-s of Durable Object run time a day, 5 GB of storage, SQLite-backed Durable Objects only.

Fallback hosts, in order, if Cloudflare stops being free:
1. Render free web service: one plain server, sleeps after 15 minutes without traffic, about a minute to wake, may restart at any time.
2. Deno Deploy free plan: needs room state shared through Deno KV, since two players may reach different copies.
3. Ali's own computer or a Raspberry Pi behind Tailscale Funnel (free HTTPS address).

Not free any more for new accounts: Fly.io, Koyeb. Supabase pauses idle free projects.

The static site stays on GitHub Pages. Only the multiplayer server moves between hosts; the page needs only a different server address (one constant).

## Architecture

```
GitHub Pages (static)                 Host (Cloudflare first)
leekha.html / tarneeb.html  <-- WebSocket -->  adapter  -->  Room (plain JS)  -->  engine .wasm
        |                                         |
   solo mode: local worker, unchanged        storage (deal + moves per hand)
```

Three server units, each usable and testable on its own:

1. **Room** (`server/room.js`, plain JavaScript, no host APIs). Holds one table: game, rules, seats, players, scores, the engine instance, and the current hand's record. Its whole interface:
   - `new Room({ engine, store, clock, random })`: `engine` is an instantiated wasm module's exports, `store` has `get(key)` and `put(key, value)` (async), `clock` gives `now()` and `setTimer(ms, fn)`, `random` gives tokens and room codes.
   - `room.restore()`: rebuilds the state from `store` after a restart.
   - `room.receive(clientId, message)`: handles one message from a client and returns nothing.
   - `room.onSend = (clientId, message) => ...` and `room.onClose = clientId => ...`: set by the adapter.
   - `room.connect(clientId)` and `room.disconnect(clientId)`.
   The Room never touches sockets, HTTP or Cloudflare. It is tested in Node with fake clients, a fake clock and an in-memory store.
2. **Adapter** (`server/cloudflare.js`, about 100 lines). A Worker that routes `/room/<code>` to a Durable Object named by the code; the Durable Object instantiates the wasm, creates a Room, accepts WebSockets and forwards messages both ways, and maps `store` to Durable Object storage and `clock` to its alarms or timers. A later `server/node.js` or `server/deno.js` adapter does the same for a plain server.
3. **Engines**: the existing `web/tarneeb.wasm` and `web/leekha.wasm`, unchanged in behavior. They have no imports, so they load anywhere.

Simplicity choice: the Durable Object does not use WebSocket hibernation, so the wasm instance stays in memory while a room is active. At 128 MB per room the free run time covers roughly 28 hours of active rooms a day. Restarts are still possible, which is what `restore()` is for.

## Seats and views

The engine keeps its seat numbers. Each player sees the table turned so that they sit at the bottom: engine seat `s` appears to the player at engine seat `p` as seat `(s - p + 4) % 4`. Play order and partners survive this turn (partners are always 2 apart).

The page today reads only `V`, a snapshot built by the worker's `view()`, and calls engine exports through `call()`. Multiplayer keeps that shape: the Room builds the same snapshot for each player, already turned, and contains only that player's hand. Each client's `V` therefore means the same thing in both modes, and `render()` does not change.

What a player may see: their own hand, the number of cards in each hand, the current trick, the last trick, every bid (under Tarneeb's suit limit, the bid number only, never the suit), the contract once trumps are chosen, team tricks and scores. After a hand ends, the whole hand record (deal and every play) goes to everyone for the review and Copy hand.

## Protocol

JSON messages over one WebSocket per player. Seats in messages are always the receiver's turned seats.

Client to server:
- `hello { name, token? }`: join the room, or rejoin with the token saved from before.
- `sit { seat }`, `stand {}`: take or leave a seat before the game starts.
- `setup { rules, bots }`: host only, before the start: rules as in the solo settings, and level and style for each bot seat.
- `start {}`: host only.
- Tarneeb: `bid { bid, suit }`, `trump { suit }`, `play { card }`.
- Leekha: `pass { cards }`, `play { card }`.
- `next {}`: ready for the next hand after the end-of-hand dialog.

Server to client:
- `welcome { you, token, host, players }`: `you` is the turned seat (always 0 once seated), `token` is saved in localStorage per room to rejoin.
- `players { list }`: names, seats, connected or not, bot or human.
- `view { V }`: the turned snapshot, after every change.
- `event { kind, seat, card?, bid? }`: one per play or bid, sent before the `view` that includes it, so the page can run the same animations as in solo play.
- `handOver { record, scores }`: the full hand for the review.
- `error { text }`: a refused move or message, shown like today's "That bid is not allowed."

The server checks everything: turn, legality (through the engine's own `legal_list` and `legal_bids`), and that a message comes from the seat it claims.

## Room lifecycle

- **Create**: a "Play with friends" button on each game page asks for a name and creates a room with a 4 letter code (no vowels, to avoid words). The page shows the code and a link (`tarneeb.html?room=KTBR`) to send to friends.
- **Lobby**: players join with the code or link, pick seats; empty seats show as bots. The host (the creator) sets the rules and bot levels and starts the game.
- **Play**: bots move on the server with short pauses between plays so humans can follow. The end-of-hand dialog waits for every human's `next`, or 30 seconds.
- **Disconnect**: the seat is held for 60 seconds, then a bot (Normal level, Steady) plays it until the player rejoins with their token. The other players see "Rami's connection dropped, a bot is playing for now."
- **Host leaves**: the next human in seat order becomes host.
- **End**: the game ends by the usual rules; the room stays open for a rematch for 30 minutes, then its storage is deleted.

## Saving and rebuilding a room

The Room stores, per hand: the deal (which seat holds each card, after passing for Leekha, plus the passes), the dealer, and every bid and play in order, plus the game's scores before the hand. To rebuild, it loads the deal into a fresh engine and applies each recorded move with the engine's normal calls. Bots' choices are replayed from the record, not recomputed, so the random state does not matter.

Engine work this needs:
- Tarneeb has `load_deal(dealer)` already (a test helper today).
- Leekha needs a matching `load_deal` export that sets the deal before passing, so the recorded passes can be applied.
- Table dealing (Tarneeb's Dealing setting) builds the next deal from the tricks of the hand before. Replaying the last hand rebuilds that, so it keeps working after a restart.

## The page

- A multiplayer mode beside the solo mode in each game page. In multiplayer, `call()` is replaced by sending a message, and `V` arrives from the server; the bot loop (`runBots`) does not run.
- Names from the server replace the fixed bot names; the style tag shows for bots only.
- Undo and replay are off in multiplayer.
- The review and Copy hand work after each hand from the `handOver` record. The perfect-play solver runs on the player's own device, as today.
- Coach: off in multiplayer by default (see Open questions).
- Offline: multiplayer needs a connection; the page says so plainly when there is none and solo play stays available.

## Testing

- `tests/mp_room.js`: drives a Room in Node with fake clients and a fake clock, using the real wasm. Checks: a whole Tarneeb game with 2 humans and 2 bots; no message ever contains another player's cards before the hand ends (scan every outgoing message); illegal and out-of-turn moves are refused; a disconnect hands the seat to a bot after 60 seconds and a rejoin takes it back; `restore()` in the middle of a hand gives the same views as before the restart.
- Same for Leekha once it follows.
- A manual check on phones over mobile data with two or three real people before telling friends.

## Order of work

0. Spike (throwaway): deploy a Durable Object that loads `tarneeb.wasm` and plays one Hard bot move; measure CPU time per move and check that the free plan allows it. If it does not, stop and revisit the host choice.
1. Room and protocol for Tarneeb, tested in Node.
2. Cloudflare adapter, deployed manually with `wrangler`.
3. Tarneeb page multiplayer mode: lobby, turned views, events, reconnecting.
4. Leekha: `load_deal`, Room support for passing, page mode.
5. Optional: deploy the Worker from GitHub Actions.

## Approvals needed before or during the work

- A free Cloudflare account (Ali creates it).
- `wrangler`, Cloudflare's deploy tool (an npm package): exact version older than 7 days, pinned, installed only with approval.
- Any GitHub Action for deploying the Worker.
- For a Node fallback adapter later: the `ws` package, with the same rules. Deno has WebSockets built in.

## Open questions (answer when resuming)

1. Tarneeb first, or both games together?
2. Invites: room code and link as above, or something else?
3. Who sets the rules: only the host (proposed), or anyone in the lobby?
4. Coach in multiplayer: off (proposed), on for everyone, or a room setting? If on, it runs on the server, which knows all hands but the coach samples only what the player may know, as the bots do; it costs server time.
5. Turn timer: none (proposed for friends), or a limit after which a bot plays the move?
6. Can someone join a game already in progress by taking over a bot seat?
7. Chat or quick reactions (emoji): none (proposed), or a few fixed ones?
8. Should the same person be able to play from two devices (phone and laptop), or one seat per device?
