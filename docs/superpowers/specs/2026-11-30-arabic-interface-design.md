# Arabic interface: design

Approved in conversation with Ali on 2026-11-30 (approach 1, sections 1 to 4).

## Goal

Let Lebanese players use the whole app in Arabic: the game picker and all three games, including settings, the coach, the hand review, statistics and banners. The page reads right to left in Arabic, the card table keeps its layout, and English players see no change.

## Decisions from Ali

- Audience: Lebanese players. The text is Modern Standard Arabic in simple, everyday words, with the card game terms Lebanese players use (glossary below). No dialect option.
- Everything is translated in this first version.
- Western digits everywhere, on the cards and in text.
- The app always starts in English. A switch (English / عربي) on the picker and in each game's settings changes the language, and the choice is remembered for all four pages.
- Approach 1: text tables with keys, and a switch that redraws the page in place. A game in progress does not survive a reload, so switching must not reload.

## Files

- `web/i18n.js` (new, global `I18n`, also loadable by Node): the language setting, `t`, `applyStatic`, `setLang`.
- `web/text-common.js` (new): text shared by the pages: suits and colours, seat names, buttons shared by the games, banners, difficulty, speed, bot style names and descriptions, statistics row labels, the language switch.
- `web/text-leekha.js`, `web/text-tarneeb.js`, `web/text-400.js` (new): each game's own text.
- Changed: `web/index.html`, `web/leekha.html`, `web/tarneeb.html`, `web/four-hundred.html`, `web/stats.js`, `web/sw.js` (cache the new files), `.github/workflows/deploy.yml` (run the new test), `tests/stats.js`, `tests/stats_engine.js`, `CLAUDE.md`.
- New test: `tests/i18n.js`.

## i18n.js

- Language: `app-lang` in localStorage, `en` or `ar`. Missing, unreadable or any other value reads as `en`. Blocked storage works for the session and is not remembered.
- Text tables register themselves with `I18n.add(table)`. A table is an object of `key: { en: '...', ar: '...' }`. A key added twice is an error in the console and in the test.
- `t(key, params)`: the text for the current language with `{name}` replaced by `params.name`. A missing Arabic text falls back to English; a key missing from every table returns the key itself, so the gap is visible.
- Numbers in Arabic text: values that hold numbers or signs (`+3`, `-4`, `41`) are wrapped in a left-to-right isolate (U+2066 ... U+2069) when the language is Arabic, so they keep their order inside a right-to-left sentence.
- `applyStatic(root)`: for every element under `root` with `data-t` sets its text, and `data-t-title`, `data-t-aria` and `data-t-placeholder` set `title`, `aria-label` and `placeholder`. Elements with `data-t-html` set their HTML from a table entry that holds trusted markup (links, bold), for the few rules texts that need it.
- `setLang(lang)`: saves the choice, sets `<html lang dir>` (`dir="rtl"` for Arabic), runs `applyStatic(document)`, then calls the page's redraw hook (`I18n.onChange`).

## Pages

- Every English sentence in the HTML gets a `data-t` key, and every sentence built in code goes through `t()`. Plurals and number agreement are handled by separate keys where Arabic needs them (one, two, 3 to 10, 11 and more), picked by a small helper `tn(key, n, params)`.
- The game log (`S.log`) stores entries as `{ k, p }` and renders them when drawn, so switching language rewrites the log too. Messages already on screen (warnings, the end-of-hand dialog, an open review) are redrawn by the page's redraw hook.
- Switching language mid-game keeps the game, its log, undo points and the coach's results; nothing is recomputed.
- `stats.js` returns row keys instead of English labels; the pages show `t(key)`. Its summary values (percentages, "2 of 3") are built by the pages through `t()`.
- Stays English: the Copy hand text (a replay format), console messages, code, `CLAUDE.md` and the rules documents. The manifest keeps its English name, since an installed app's name cannot change with a setting.
- English wording does not change: every English text in the tables is the text the pages show today.

## Wording

Simple standard Arabic, short sentences, the player addressed as أنت (masculine singular, the usual app default). Bot names: رامي، ندى، زياد. Cards are named by colour then number without the article: أزرق 12، أصفر 10. Colours: أخضر (clubs), أصفر (diamonds), أزرق (spades), أحمر (hearts).

Glossary (used everywhere):

| English | Arabic |
|---|---|
| Leekha, Tarneeb, 400 | ليخة، طرنيب، 400 |
| a leekha card, leekhas | ليخة، ليخات |
| hand (one round) | فت |
| trick | أكل |
| trumps | الطرنيب |
| bid / pass | طلب / باص |
| all 13 tricks | كبوت |
| deal (verb and noun) | توزيع |
| dealer | الموزّع |
| partner | الشريك |
| team, us, them | فريق، نحن، هم |
| passing cards (Leekha) | الهدية |
| suit | لون |
| void in a suit | لا يملك من هذا اللون |
| lead | يبدأ |
| thrown in | تُلغى الفت ويعاد التوزيع |
| contract (Tarneeb) | الطلب الرابح |
| made / failed | نجح الطلب / فشل الطلب |
| claim (end the hand) | إنهاء الفت |
| points, total, target | نقاط، المجموع، الهدف |
| win, loss, draw | فوز، خسارة، تعادل |
| game, new game | لعبة، لعبة جديدة |
| undo | تراجع |
| replay hand | إعادة الفت |
| hand review | مراجعة الفت |
| copy hand | نسخ الفت |
| games (back to the picker) | الألعاب |
| settings | الإعدادات |
| statistics | الإحصاءات |
| install app, update | تثبيت التطبيق، تحديث |
| coach | المدرّب |
| show best play | أظهر أفضل لعبة |
| flag my mistakes | نبّهني لأخطائي |
| best play, perfect play | أفضل لعب |
| costly plays | الأخطاء المكلفة |
| difficulty: easy, normal, hard | المستوى: سهل، عادي، صعب |
| animation speed: slow, normal, fast, off | سرعة الحركة: بطيء، عادي، سريع، بلا حركة |
| Leekha styles: Steady, Careful, Gambler, Team player, Lone wolf | ثابت، حذر، مغامر، لاعب فريق، منفرد |
| Tarneeb and 400 styles: Bold bidder, Cautious, Partner's backer, Spoiler | جريء في الطلب، متحفّظ، داعم الشريك، المخرّب |
| partnership, individual | شراكة، فردي |
| full shuffle, table shuffles (6, 2) | خلط كامل، خلط على الطاولة (6 مرات، مرتين) |

Words outside the glossary are chosen for plainness; Ali reviews the Arabic screens before release.

## Layout

- In Arabic the page has `dir="rtl"`. Panels, dialogs, settings rows, tables, the log and banners mirror. The stylesheets use logical properties (`margin-inline-start`, `padding-inline-end`, `inset-inline-start`, `text-align: start`) instead of left and right wherever the layout should mirror.
- The card table does not mirror: it is marked `dir="ltr"`. You at the bottom, the next player on your right, play counterclockwise, the same animations, and your hand in the same suit order from left to right. Seat labels inside the table are Arabic text in the same places.
- Desktop: the two columns swap, so the side panel is on the left in Arabic.
- Score tables read right to left (name, last, total).
- Hand review: in Arabic the Next button points left and Back points right, and the keyboard's left arrow steps forward.
- Fonts: system fonts only, which include Arabic on iPhone, Android, Mac and Windows. No external requests.
- Phones: the 600 px layout and the two-row hand work as now. Every dialog and the bidding panels fit at 375 px width in both languages without horizontal scrolling.

## Testing

- `tests/i18n.js` (Node, non-zero exit on failure):
  - every key in every table has `en` and `ar`, no key appears in two tables;
  - both languages use the same `{params}` names;
  - Arabic texts contain no Latin letters (digits and signs are fine), apart from an explicit list of exceptions, expected to be empty;
  - every `data-t*` key and every `t('...')`, `tn('...')` key in the four pages and `stats.js` exists in a table, and every table key is used;
  - `I18n` behaviour: a bad or missing stored language reads as English, a missing Arabic text falls back to English, a missing key returns itself, values are filled in, numbers are isolated in Arabic only.
- English unchanged: before the move, a recorded list of the visible English strings on each screen of each page (picker, table, bidding, settings, statistics, review, end-of-hand and end-of-game dialogs, banners); after the move, the same screens in English show the same strings. A scan of the page sources flags English sentences left outside `t()` and the tables (Copy hand format and console messages allowed).
- `tests/stats.js` and `tests/stats_engine.js` read the statistics rows through their keys and the English table.
- Browser, in English and Arabic, at desktop size and at 375 px: the picker, a full hand of each game, settings, statistics, the review, coach warnings, banners, and switching language mid-game (the game, log and undo carry on). Screenshots of the Arabic screens go to Ali to check the wording.
- CI runs `tests/i18n.js` with the other tests.

## Out of scope

- A Lebanese dialect text set, other languages, Arabic-Indic digits.
- Following the device language on first open.
- Translating the rules documents, `CLAUDE.md` or the Copy hand format.
- An Arabic app name in the manifest.
