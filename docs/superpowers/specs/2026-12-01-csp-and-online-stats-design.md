# Content Security Policy and Online statistics

Approved by Ali on 2026-12-01 ("spec and plan and implement in one go"). Two independent parts, both from the multiplayer design's last step.

## Part 1: Content Security Policy

Goal: even if markup reaches a page through some future bug, the browser refuses to run it or to send data anywhere but the site and the rooms server.

GitHub Pages cannot send headers, so each of the four pages (`index.html`, `leekha.html`, `tarneeb.html`, `four-hundred.html`) carries the same policy in a `<meta http-equiv="Content-Security-Policy">` tag, placed before any script or style:

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self' https://halalcards-rooms.houma.workers.dev wss://halalcards-rooms.houma.workers.dev http://127.0.0.1:8787 ws://127.0.0.1:8787; worker-src 'self'; child-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'
```

- Scripts: only the site's own files. Inline script, inline handlers and `eval` are refused. `'wasm-unsafe-eval'` lets WebAssembly compile; the engines compile in workers, but some browsers apply the page's policy to its workers.
- Each page's inline script moves, unchanged, into its own file: `picker.js`, `leekha.js`, `tarneeb.js`, `four-hundred.js`. They are classic scripts loaded last, as the inline ones were.
- Styles stay allowed inline (the `<style>` blocks and a few `style=` attributes). Injected CSS can only leak data by loading something from elsewhere, and `img-src`, `connect-src` and `default-src` (fonts) refuse that.
- `connect-src` lists the live rooms server and the local `wrangler dev` address, since one fixed policy serves both. A page on the live site can reach `127.0.0.1:8787` only if code of ours asks it to, which `MP.serverFor` does only on localhost.
- Not possible in a meta tag: `frame-ancestors` (framing) and reporting. Accepted.
- The service worker's file list gains the four new files.

Tests (`tests/csp.js`): every page has exactly this policy as its first `<meta http-equiv>`, before any `<script>` or `<style>`; no page has an inline `<script>` or an `on...=` attribute; no web source builds an `on...=` attribute or a `javascript:` URL in a markup string; every `<script src>` of every page is in `sw.js`'s list and exists. `tests/i18n.js` and `tests/mp_names.js` read the page code from the new files. A browser check runs each game solo and one online room under `wrangler dev`, with no policy errors in the console.

## Part 2: Online statistics

From the multiplayer design: "multiplayer hands are kept under a separate Online heading without coach figures; the perfect-play figure still runs on the device."

- Storage: a second store per game, `leekha-stats-online`, `tarneeb-stats-online`, `400-stats-online`, in the same v2 format, plus an optional `cur` entry that follows the room game in progress: `{ code, id, last, sig, over }`.
- Recording: when a hand ends online (`onlineHandOver`) and you are seated (the lobby's `seated` and not `waiting`), the page records the hand from the server's record: Leekha your points and your team's, Tarneeb your team's score change, your contract and whether it was made, 400 your score change, your team's and whether you made your bid. No coach figures (all zero) and no undo. Hands the server played for you on the timer count.
- Which game a hand belongs to (`Stats.recordOnline`): the same hand again (same room and same deal, as after a reconnect) is skipped; a hand of the same room whose number is above the last one recorded, while that game is not over, joins it; anything else starts a new game (a rematch, another room). When the server says the game is over, the game gets your result (Leekha by the losers as in solo, Tarneeb and 400 by the winning team).
- Perfect play: built from the server's record (the deal, bids, trumps and plays) and worked out by the second engine copy as in solo play; written to the online store.
- Dialog: the statistics button is shown online too. The solo table keeps its place under a heading "Against the computer"; an "Online" table follows when the online store has games, with the same rows minus the coach, bid-cost and undo rows. Clear statistics clears both stores.
- Bad or blocked storage gives empty statistics, as today.

Tests: `tests/stats.js` covers `recordOnline` (duplicate skipped, next hand joins, rematch after the end starts a new game, a hand number going back starts a new game, another room starts a new game, a bad `cur` loads as none) and `summarize` with the online option dropping the coach, bid-cost and undo rows. A browser check plays an online room to the end of a hand and opens the dialog.
