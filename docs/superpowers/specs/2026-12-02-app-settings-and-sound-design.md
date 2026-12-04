# App settings and sound effects

Date: 2026-12-02. Status: design agreed in chat with Ali, awaiting review of this written spec.

## Goal

One settings panel for the whole app, reached from the home screen and from every game, holding everything that is about the player and the device: language, sound and play options. Each game's own settings dialog keeps only what changes that game. On top of it, short sound effects built in code: nothing intrusive, no music, easy to turn off.

## What Ali asked for

- Sound effects for: a shuffle at the start of a hand, a knock when a player passes in the Trex layout, a card played, your turn, a trick won, the end of a hand and of a game.
- Sounds built in code (no recorded files).
- Sounds on by default at a low volume, with a switch and a volume slider.
- A global settings panel on the home screen with the common settings: language, sound, play options such as auto play forced move and animation speed. In a game, the only remaining settings are the rule variations.
- In a game, two separate header icons: a gear for the app settings (the same panel as on the home screen) and a rules icon for the game's own settings.
- The language button leaves the headers; language lives only in the panel.
- Shared settings start from the defaults. No migration from the old per-game values.
- The your-turn chime plays on every turn.

## 1. Shared settings

### Store: `web/app-settings.js`

Global `AppSettings`, also loaded by the Node tests. No DOM.

- Key `app-settings` in localStorage, a JSON object. Language keeps its own key `app-lang`, read and written by `I18n` as today.
- Fields and defaults:

| Field | Values | Default |
|---|---|---|
| `sound` | true, false | true |
| `volume` | 0 to 1, steps of 0.1 | 0.4 |
| `speed` | `slow`, `normal`, `fast`, `off` | `normal` |
| `autoForced` | true, false | false |
| `autoEquiv` | true, false | false |
| `claimEnd` | true, false | true |
| `flag` | true, false | true |
| `stopAtPoints` | true, false | true (Leekha only; false until 2026-12-05) |

- `AppSettings.get()` returns a copy of the current values. `AppSettings.set(patch)` checks each field against the table (anything unknown or out of range is dropped), saves, and calls every listener added with `AppSettings.onChange(fn)`.
- Reading: missing, bad JSON or blocked storage gives the defaults; each field is checked on its own, so one bad field does not reset the others. Blocked storage keeps the values in memory for the page's life.
- Another tab's change reaches open pages through the `storage` event, so two open games stay in step.
- The old per-game keys (`leekha-settings` and so on) keep only game settings from now on. Their old play fields are ignored when read and not written again. Nothing is migrated.

`claimEnd` was off by default in Tarneeb and 400 and on in Trex; the shared default is on.

### Panel: `web/settings-ui.js`

Global `SettingsUI`, shared by the picker and the four game pages. Built with createElement and textContent only, like `mp-ui.js`.

- `SettingsUI.open()` shows a dialog with these groups:
  - **Language:** English, العربية (two pressed-state buttons, as the language row today).
  - **Sound:** a Sounds switch and a Volume slider (disabled while Sounds is off). Moving the slider plays the card sound once at the new volume, so the player hears the level.
  - **Play:** Animation speed (select), Play forced moves automatically, Play equivalent cards automatically, End the hand when one player holds all winners, Flag my mistakes, Stop the hand once all points are taken (labelled as Leekha only).
  - **Install app:** the button, shown only when the browser offers installing (the existing `beforeinstallprompt` logic moves here from the game pages).
- Every change applies at once through `AppSettings.set`, including mid-hand. Online, every field applies as on solo play; `stopAtPoints` stays off online as today.
- The dialog redraws itself on a language change.

### Home screen

The picker's header gets a gear (`UI.icon('gear')`) that opens `SettingsUI`. Its language button goes.

### Game pages

- Header: home, statistics, app settings (gear, opens `SettingsUI`), rules (a new `UI.icon('rules')`, opens the game's own dialog), new game. Online the new game button stays the room button. The language button goes.
- The rules dialog (today's settings dialog, retitled) keeps only: rule variations, target, dealing, bot levels and styles. Online it is hidden (the room sets the rules), as the solo-only controls are today.
- Pages read play options from `AppSettings.get()` instead of `S.settings`, and listen with `AppSettings.onChange` (for example `maybeAutoPlay` when `autoForced` or `autoEquiv` turns on, as the checkboxes do today). Leekha's online `DEVICE_KEYS` handling and `S.solo` copy of play options go away, since play options no longer live in the game settings.
- Rule changes keep today's behaviour: they apply to the next game.

## 2. Sound effects

### Module: `web/sound.js`

Global `Sound`, also loaded by the Node tests with a fake audio engine.

- One `AudioContext`, created and resumed on the first pointer or key event (browsers, iPhone in particular, refuse sound before a user gesture). Before that, `play` does nothing.
- `Sound.play(name)` plays one sound when `sound` is on and `volume` is above 0. A master gain carries the volume. Sounds are short, built from oscillators and a shared noise buffer with envelopes, and every node is stopped and disconnected when its sound ends.
- If the browser has no Web Audio, `play` does nothing and nothing fails.

| Name | When | Sound |
|---|---|---|
| `shuffle` | A new hand is dealt (after a throw-in or Trex redeal too) | A riffle of a dozen filtered noise ticks over about 0.6 s |
| `card` | A card lands in the trick, anyone's, and a Trex layout card | A short band-passed noise snap |
| `knock` | A player passes in the Trex layout, anyone | Two low, damped thumps |
| `turn` | It becomes your turn to decide anything (bid, pass, trump, contract, double, card), except a move the page plays for you (forced or equivalent) | A quiet two-note chime |
| `trick` | The trick sweeps to its winner | A soft noise brush |
| `handEnd` | The end-of-hand dialog opens | One low tone |
| `win`, `lose`, `draw` | The final score opens, from your side's result | A short rising, falling or level three-note phrase |

### Where pages call it

- `card` from `flyIn`, `trick` from `sweepTo`, `shuffle` where a new deal is drawn, `knock` where a layout pass is shown, `handEnd` and the game-over sound where those dialogs open, `turn` where the page starts waiting on you (once per position, keyed like the coach check).
- Speed `off` (no animation) still plays the sounds.
- Online catch-up: when the page draws a view without animation because it is behind or the tab is hidden, it plays no sound, so a reconnect never brings a burst. The exception is `turn` online, which also plays in a hidden tab, since that is when a player needs it.
- Undo and replay do not replay the sounds of the plays they roll back; the bots' plays after a replay sound as normal plays.

### Security and offline

No files, so no change to the Content Security Policy (`default-src 'none'` already allows Web Audio, which needs no network). `sw.js` lists `app-settings.js`, `settings-ui.js` and `sound.js`; `tests/csp.js` checks that every page script is listed.

## 3. Texts

New keys in `web/text-common.js` (English and Arabic): the panel title and group names, Sounds, Volume, the play option labels moved from the game tables (the game-specific copies are removed), Stop the hand once all points are taken (Leekha only), Rules (the new dialog title and the header icon's label), App settings (the gear's label). The keys the game pages no longer use are removed, as `tests/i18n.js` requires.

## 4. Testing

- `tests/app_settings.js`: defaults; a saved object round-trips; each bad field falls back alone; unknown fields are dropped; blocked storage keeps values in memory; `onChange` fires on `set` and on a `storage` event; old per-game play fields are ignored.
- `tests/sound.js`: with a fake `AudioContext`, every sound builds, starts and stops its nodes and leaves none connected; nothing plays before the first gesture, with Sounds off or at volume 0; the master gain follows the volume; no Web Audio means no error.
- `tests/i18n.js` and `tests/csp.js` cover the new texts and scripts; `tests/ui.js` covers the new icon.
- Browser check by ear and eye: the panel from the home screen and from each game, in both languages and at phone width; each sound in each game, solo and online; a reconnect stays silent; the chime plays in a hidden tab online.

## Out of scope

Recorded sound files, background music, per-sound switches, vibration.
