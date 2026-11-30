# CSP and Online statistics Implementation Plan

**Goal:** a Content Security Policy on every page, and online hands recorded under their own Online heading.

**Spec:** `docs/superpowers/specs/2026-12-01-csp-and-online-stats-design.md`

**Execution:** native, in one go (Ali, 2026-12-01).

## Global Constraints

- No packages. Plain English text, no em or en dashes. Every new text has English and Arabic.
- Work on main; no push or deploy without Ali's OK. Commit as houma82.
- Tests: the full list in `CLAUDE.md` plus the new `tests/csp.js`.

## Review Focus

1. A page whose script moved still finds everything it used (globals from earlier scripts, element ids): every game starts solo and online.
2. A `<form method="dialog">` still closes its dialog under `form-action 'none'`, and the picker's join form still submits through script.
3. A reconnect that delivers the same hand end twice records it once.
4. A watcher (not seated) records nothing.
5. Clearing statistics clears the online store and its `cur`, so the next online hand starts a new game.

## Task 1: Scripts out of the pages, and the policy

- Write `tests/csp.js` (policy string, its position, no inline script, no `on...=` attributes in pages or markup strings, `sw.js` lists every page script and each exists). Run: fails on the policy.
- Move each page's inline script body into `web/picker.js`, `web/leekha.js`, `web/tarneeb.js`, `web/four-hundred.js` with a short header comment; the page loads it with `<script src>` in the same place.
- Add the meta tag right after `<meta charset>` in all four pages. Add the four files to `sw.js`.
- Point `tests/i18n.js` (key use, English outside `t()`) and `tests/mp_names.js` at the new files; the CSS checks stay on the pages.
- Run `tests/csp.js`, `tests/i18n.js`, `tests/mp_names.js`, `tests/ui.js`, `tests/mp_page.js`; then a browser check of all four pages solo with the console read for policy errors. Commit.

## Task 2: Online records in stats.js

- Tests first in `tests/stats.js`: `recordOnline` cases from the spec and `summarize(stats, game, tr, { online: true })` rows. Run: fail.
- `Stats.recordOnline(stats, { code, n, sig, game, hand, result })` returns `{ id, finishId }` or null when skipped; `load` drops a malformed `cur`; `summarize` takes `{ online }` and drops `stats.coachMistakes`, `stats.coachLost`, `stats.bidLost`, `stats.undo`.
- Run `tests/stats.js`, `tests/stats_engine.js`. Commit.

## Task 3: Pages record and show online statistics

- Each game file: an online store (`STO`, key `<game>-stats-online`) loaded with the solo one; `recordOnlineStats(m)` called from `onlineHandOver` when seated, building the hand and the perfect-play record from `m.record`; `runPerfect` split so the solo and online paths share the worker call and write to the right store.
- Dialog: headings `c.statsSolo` and `c.statsOnline`, a second table `statsOnline` shown when it has games; statistics button no longer `solo-only`; Clear clears both.
- Run `tests/i18n.js` and the full suite; browser check online under `wrangler dev` with two tabs: finish a hand, open statistics, see the Online table with one hand and a perfect-play figure; reload and check the hand is not counted twice. Commit.

## Task 4: Docs

- `CLAUDE.md`: layout (the four new files, `tests/csp.js`), Statistics (online store), Online play (statistics button online), PWA (the policy), Roadmap. Commit.
