# Arabic Interface Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let players use the picker and all three games in simple standard Arabic, right to left, switched live from a remembered English / عربي setting, with English unchanged.

**Architecture:** A shared `web/i18n.js` (global `I18n`) holds the language, looks up keyed text from tables that register themselves (`text-common.js` plus one per game), fills values, and marks static HTML through `data-t` attributes. Each page routes every sentence through `t()`, stores its log as keys, and redraws in place when the language changes. CSS moves to logical properties; the card table areas are pinned left to right.

**Tech Stack:** Plain browser JavaScript and CSS, Node built-ins for tests. No packages.

**Spec:** `docs/superpowers/specs/2026-11-30-arabic-interface-design.md`

## Global Constraints

- Text is Modern Standard Arabic in simple, everyday words; the player is addressed as أنت (masculine singular). Glossary in the spec is binding: hand فت, trick أكل, passing cards الهدية, trumps الطرنيب, bid طلب, pass باص, all 13 tricks كبوت, and the rest of its table.
- Cards named colour then number, no article: أزرق 12, أصفر 10. Colours: أخضر (clubs), أصفر (diamonds), أزرق (spades), أحمر (hearts). Bot names رامي، ندى (female)، زياد.
- Western digits everywhere.
- The app always starts in English; `app-lang` in localStorage holds `en` or `ar`; anything else reads as English.
- Switching language never reloads the page and never loses the game, log, undo points or coach results.
- English wording does not change.
- Stays English: Copy hand text, console messages, `CLAUDE.md`, rules documents, the manifest name.
- The card table, the review board and your hand are not mirrored (`dir="ltr"`).
- No external requests, system fonts only. No packages installed.
- Plain English in code comments and commits; no em or en dashes. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- Nada is female: a sentence whose subject is a seat must agree in Arabic (أنت / رامي / ندى / زياد). Expect `tSeat` keys with `.f` forms wherever a verb follows a seat name; check the log, end-of-hand and score note in Arabic with Nada as subject.
- Numbers and signs inside Arabic sentences (`+3`, `-4`, `41`, `≈5`, `2 of 3 (67%)`) must read in the right order; a value wrapped twice or not at all shows up as scrambled signs.
- Switching language with a dialog open (settings, end of hand, review, statistics) must redraw that dialog, not leave it half English.
- Undo after a language switch: log entries saved in undo points are keys, so an undone log must render in the current language, never in the language it was recorded in.
- Phone width 375 px in Arabic: the bidding panels, the settings dialog and the end-of-hand table must not scroll sideways.

---

### Task 1: The i18n module and its unit tests

**Files:**
- Create: `web/i18n.js`, `web/text-common.js` (with the language switch keys only for now), `tests/i18n.js`
- Test: `tests/i18n.js`

**Interfaces:**
- Produces (global `I18n` in browsers, `module.exports` in Node):
  - `I18n.add(table)`: registers `{ key: { en, ar } }`; values are strings, or for plural keys objects of Intl plural categories (`{ one, other }` for English, `{ zero, one, two, few, many, other }` for Arabic). Returns the list of duplicate keys (also logged with `console.error`).
  - `I18n.lang()`: `'en'` or `'ar'`.
  - `I18n.t(key, params)`: string.
  - `I18n.tn(key, n, params)`: plural-aware string; `n` is also passed as `{n}`.
  - `I18n.tSeat(key, seat, params)`: looks up `key + '.' + ['you', 'm', 'f', 'm'][seat]`, then `key`; `{who}` defaults to the seat name `t('c.seat' + seat)`.
  - `I18n.applyStatic(root)`: fills `data-t`, `data-t-html`, `data-t-title`, `data-t-aria`, `data-t-placeholder`.
  - `I18n.setLang(lang)`: saves, sets `<html lang dir>`, runs `applyStatic(document)`, calls `I18n.onChange()` if set.
  - `I18n.init()`: reads the stored language and applies it without saving (called once per page after the tables load).
  - `I18n.keys()`: all registered keys (for the test).
  - `I18n._reset()`: test helper that clears tables and language.

- [ ] **Step 1: Write the failing test**

`tests/i18n.js`:

```js
// Arabic interface: the I18n module, the text tables and the page sources. Exits non-zero on failure.
const fs = require('fs');
const path = require('path');
let fails = 0;
const ok = (cond, name) => { if (!cond) { fails++; console.log('FAIL', name); } };
const WEB = path.join(__dirname, '..', 'web');

// A fake localStorage so the module can be tested in Node.
function fakeStorage(init = {}, broken = false) {
  const m = { ...init };
  return {
    getItem: k => { if (broken) throw new Error('blocked'); return k in m ? m[k] : null; },
    setItem: (k, v) => { if (broken) throw new Error('blocked'); m[k] = String(v); },
    m,
  };
}
function freshI18n(storage) {
  global.localStorage = storage;
  delete require.cache[require.resolve('../web/i18n.js')];
  return require('../web/i18n.js');
}

// Module behaviour
{
  let I = freshI18n(fakeStorage({ 'app-lang': 'fr' }));
  I.init();
  ok(I.lang() === 'en', 'unknown stored language reads as English');
  I = freshI18n(fakeStorage({}, true));
  I.init();
  ok(I.lang() === 'en', 'blocked storage reads as English');
  I.setLang('ar');
  ok(I.lang() === 'ar', 'blocked storage still switches for the session');

  const st = fakeStorage();
  I = freshI18n(st);
  I.init();
  const dups = I.add({ 'x.hello': { en: 'Hello {name}', ar: 'مرحبا {name}' }, 'x.onlyEn': { en: 'Only English', ar: '' },
    'x.score': { en: 'Score {v}', ar: 'النقاط {v}' },
    'x.tricks': { en: { one: '{n} trick', other: '{n} tricks' }, ar: { zero: '{n} أكل', one: 'أكل واحد', two: 'أكلان', few: '{n} أكلات', many: '{n} أكلًا', other: '{n} أكل' } },
    'x.took': { en: '{who} took it', ar: '{who} أخذه' }, 'x.took.f': { en: '{who} took it', ar: '{who} أخذته' },
    'x.took.you': { en: 'You took it', ar: 'أنت أخذته' } });
  ok(dups.length === 0, 'no duplicates on first add');
  ok(I.add({ 'x.hello': { en: 'a', ar: 'b' } }).includes('x.hello'), 'duplicate key reported');
  I.add({ 'c.seat0': { en: 'You', ar: 'أنت' }, 'c.seat1': { en: 'Rami', ar: 'رامي' }, 'c.seat2': { en: 'Nada', ar: 'ندى' }, 'c.seat3': { en: 'Ziad', ar: 'زياد' } });
  ok(I.t('x.hello', { name: 'Ali' }) === 'Hello Ali', 'English value filled');
  ok(I.t('x.missing') === 'x.missing', 'missing key returns itself');
  ok(I.t('x.hello') === 'Hello {name}', 'missing value left visible');
  ok(I.t('x.score', { v: -4 }) === 'Score -4', 'numbers not isolated in English');
  ok(I.tn('x.tricks', 1) === '1 trick' && I.tn('x.tricks', 3) === '3 tricks', 'English plurals');
  ok(I.tSeat('x.took', 0) === 'You took it', 'seat form for you');
  ok(I.tSeat('x.took', 1) === 'Rami took it', 'seat falls back to the base key');
  I.setLang('ar');
  ok(st.m['app-lang'] === 'ar', 'choice saved');
  ok(I.t('x.onlyEn') === 'Only English', 'missing Arabic falls back to English');
  ok(I.t('x.score', { v: -4 }) === 'النقاط \u2066-4\u2069', 'numbers isolated in Arabic');
  ok(I.t('x.hello', { name: 'رامي' }) === 'مرحبا رامي', 'Arabic words not isolated');
  ok(I.tn('x.tricks', 2) === 'أكلان' && I.tn('x.tricks', 5) === '\u20665\u2069 أكلات', 'Arabic plurals');
  ok(I.tSeat('x.took', 2) === 'ندى أخذته', 'feminine form for Nada');
  ok(I.tSeat('x.took', 3) === 'زياد أخذه', 'masculine base form for Ziad');
  let changed = 0;
  I.onChange = () => { changed++; };
  I.setLang('en');
  ok(changed === 1 && I.lang() === 'en', 'onChange called on switch');
}

console.log(fails ? `${fails} failures` : 'i18n: all passed');
process.exit(fails ? 1 : 0);
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node tests/i18n.js`
Expected: FAIL, `Cannot find module '../web/i18n.js'`.

- [ ] **Step 3: Write the module**

`web/i18n.js`:

```js
// Language for the whole app: English or Arabic text from keyed tables, the page direction, and the
// remembered choice (app-lang). Loaded by every page before its text tables, and by the Node tests.
(function (root) {
  const LS = 'app-lang';
  const FORMS = ['you', 'm', 'f', 'm'];
  const LRI = '\u2066', PDI = '\u2069';
  let tables = {};
  let lang = 'en';
  const I = {};

  function stored() {
    try { return root.localStorage && root.localStorage.getItem(LS) === 'ar' ? 'ar' : 'en'; } catch (e) { return 'en'; }
  }
  // Numbers and signs keep their left-to-right order inside an Arabic sentence.
  const numeric = v => typeof v === 'number' || (typeof v === 'string' && /^[-+−±≈]?\d[\d.,:/%]*$/.test(v));
  function fill(s, p) {
    if (!p) return s;
    return s.replace(/\{(\w+)\}/g, (m, k) => {
      if (!(k in p)) return m;
      const v = p[k];
      return lang === 'ar' && numeric(v) ? LRI + v + PDI : String(v);
    });
  }
  function pick(key) {
    const e = tables[key];
    if (!e) return null;
    return (lang === 'ar' && e.ar) ? e.ar : e.en;
  }

  I.add = function (table) {
    const dups = [];
    for (const k of Object.keys(table)) {
      if (k in tables) { dups.push(k); console.error('i18n: duplicate key', k); }
      tables[k] = table[k];
    }
    return dups;
  };
  I.keys = () => Object.keys(tables);
  I.entry = key => tables[key];
  I.lang = () => lang;
  I.t = function (key, params) {
    const s = pick(key);
    if (s === null) return key;
    return fill(typeof s === 'string' ? s : s.other, params);
  };
  I.tn = function (key, n, params) {
    const s = pick(key);
    if (s === null) return key;
    const p = { n, ...params };
    if (typeof s === 'string') return fill(s, p);
    const cat = new Intl.PluralRules(lang === 'ar' ? 'ar' : 'en').select(n);
    return fill(s[cat] !== undefined ? s[cat] : s.other, p);
  };
  I.tSeat = function (key, seat, params) {
    const k = tables[key + '.' + FORMS[seat]] ? key + '.' + FORMS[seat] : key;
    return I.t(k, { who: I.t('c.seat' + seat), ...params });
  };
  I.applyStatic = function (rootEl) {
    if (!rootEl || !rootEl.querySelectorAll) return;
    for (const el of rootEl.querySelectorAll('[data-t]')) el.textContent = I.t(el.dataset.t);
    for (const el of rootEl.querySelectorAll('[data-t-html]')) el.innerHTML = I.t(el.dataset.tHtml);
    for (const el of rootEl.querySelectorAll('[data-t-title]')) el.title = I.t(el.dataset.tTitle);
    for (const el of rootEl.querySelectorAll('[data-t-aria]')) el.setAttribute('aria-label', I.t(el.dataset.tAria));
    for (const el of rootEl.querySelectorAll('[data-t-placeholder]')) el.placeholder = I.t(el.dataset.tPlaceholder);
  };
  function applyDocument() {
    if (typeof document === 'undefined') return;
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    I.applyStatic(document);
  }
  I.init = function () { lang = stored(); applyDocument(); };
  I.setLang = function (l) {
    lang = l === 'ar' ? 'ar' : 'en';
    try { root.localStorage.setItem(LS, lang); } catch (e) {}
    applyDocument();
    if (typeof I.onChange === 'function') I.onChange();
  };
  I._reset = () => { tables = {}; lang = 'en'; I.onChange = null; };

  if (typeof module !== 'undefined' && module.exports) module.exports = I;
  else root.I18n = I;
})(typeof window !== 'undefined' ? window : globalThis);
```

`web/text-common.js` (first keys; the rest arrive in later tasks):

```js
// Text shared by every page, English and Arabic.
(function (root) {
  const T = {
    'c.lang': { en: 'Language', ar: 'اللغة' },
    'c.seat0': { en: 'You', ar: 'أنت' },
    'c.seat1': { en: 'Rami', ar: 'رامي' },
    'c.seat2': { en: 'Nada', ar: 'ندى' },
    'c.seat3': { en: 'Ziad', ar: 'زياد' },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = T;
  else root.I18n.add(T);
})(typeof window !== 'undefined' ? window : globalThis);
```

The switch buttons themselves are written literally as `English` and `عربي` in the HTML, with no key: a language switch names each language in itself, in both languages.

- [ ] **Step 4: Run it to verify it passes**

Run: `node tests/i18n.js`
Expected: `i18n: all passed`.

- [ ] **Step 5: Commit**

```bash
git add web/i18n.js web/text-common.js tests/i18n.js
git commit -m "Add the language module and its tests"
```

### Task 2: Table and source checks

**Files:**
- Modify: `tests/i18n.js`
- Create: `tests/i18n-baseline/` (English strings recorded from today's pages)

**Interfaces:**
- Consumes: `web/i18n.js`, the table file convention from Task 1 (each `web/text-*.js` exports its table under Node).
- Produces: the checks every later task must pass: table shape, matching params, no Latin letters in Arabic, every used key defined, every defined key used, no English sentence left outside `t()` in the page sources.

- [ ] **Step 1: Record the English baseline before any page changes**

Serve `web/` with the `leekha` launch configuration, clear the service worker and caches, and on each of `index.html`, `leekha.html`, `tarneeb.html`, `four-hundred.html` run this in the page after it has loaded and one hand has been dealt (Tarneeb and 400: wait until the bidding panel shows):

```js
(() => {
  const out = new Set();
  const add = s => { s = (s || '').replace(/\s+/g, ' ').trim(); if (/[A-Za-z]/.test(s)) out.add(s); };
  const walk = n => {
    if (n.nodeType === 3) add(n.nodeValue);
    else if (n.nodeType === 1 && !['SCRIPT', 'STYLE'].includes(n.tagName)) {
      for (const a of ['title', 'aria-label', 'placeholder']) if (n.hasAttribute(a)) add(n.getAttribute(a));
      n.childNodes.forEach(walk);
    }
  };
  walk(document.body); add(document.title);
  return [...out].sort();
})()
```

Save each result as `tests/i18n-baseline/<page>.json` (a JSON array). These are compared again in Task 8 with the language set to English.

- [ ] **Step 2: Write the failing checks**

Append to `tests/i18n.js` before the final `console.log`:

```js
// Tables and page sources
{
  const I = freshI18n(fakeStorage());
  const tableFiles = fs.readdirSync(WEB).filter(f => /^text-.*\.js$/.test(f));
  ok(tableFiles.includes('text-common.js'), 'common table exists');
  const all = {};
  for (const f of tableFiles) {
    const tbl = require(path.join(WEB, f));
    for (const k of Object.keys(tbl)) { ok(!(k in all), `key ${k} defined once (${f})`); all[k] = tbl[k]; }
  }
  const LATIN_OK = new Set(); // keys whose Arabic may contain Latin letters; expected to stay empty
  const params = s => [...String(s).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',');
  const forms = v => (typeof v === 'string' ? [v] : Object.values(v || {}));
  for (const [k, e] of Object.entries(all)) {
    ok(e && e.en && e.ar, `${k} has English and Arabic`);
    if (!e || !e.en || !e.ar) continue;
    ok(typeof e.en === typeof e.ar, `${k} same shape in both languages`);
    const enP = new Set(forms(e.en).map(params)), arP = new Set(forms(e.ar).map(params));
    const union = [...new Set(forms(e.en).concat(forms(e.ar)).flatMap(s => params(s).split(',').filter(Boolean)))];
    for (const p of union) if (p !== 'n') ok(forms(e.en).some(s => s.includes(`{${p}}`)) && forms(e.ar).some(s => s.includes(`{${p}}`)), `${k} uses {${p}} in both languages`);
    if (!LATIN_OK.has(k)) for (const s of forms(e.ar)) ok(!/[A-Za-z]/.test(s.replace(/<[^>]*>/g, '').replace(/\{\w+\}/g, '')), `${k} Arabic has no Latin letters`);
    if (!k.endsWith('Html')) for (const s of forms(e.en).concat(forms(e.ar))) ok(!/<[a-z]/i.test(s), `${k} has no markup (only keys ending in Html may)`);
  }

  // Keys used in the pages and stats.js
  const sources = ['index.html', 'leekha.html', 'tarneeb.html', 'four-hundred.html', 'stats.js'].map(f => [f, fs.readFileSync(path.join(WEB, f), 'utf8')]);
  const used = new Set();
  for (const [f, src] of sources) {
    for (const m of src.matchAll(/data-t(?:-html|-title|-aria|-placeholder)?="([^"]+)"/g)) used.add(m[1]);
    for (const m of src.matchAll(/\b(?:t|tn|tSeat|I18n\.t|I18n\.tn|I18n\.tSeat)\(\s*'([\w.]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/\bkey:\s*'([\w.]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/\bk:\s*'([\w.]+)'/g)) used.add(m[1]);
    // Keys built from a prefix and a value are listed in a comment: // i18n-keys: c.seat0 c.seat1 ...
    for (const m of src.matchAll(/i18n-keys:([^\n]*)/g)) m[1].trim().split(/\s+/).forEach(k => used.add(k));
  }
  for (const k of used) ok(k in all, `used key ${k} is defined`);
  // Only meaningful once every page is converted: before that, shared keys wait for their pages.
  if (!PENDING.size) for (const k of Object.keys(all)) ok(used.has(k) || used.has(k.replace(/\.(you|m|f)$/, '')), `defined key ${k} is used`);

  // English left outside t(): two or more English words in a string literal, a template literal or
  // HTML text, outside <style>, the Copy hand files, console calls and lines marked i18n-ok.
  for (const [f, src] of sources) {
    if (f === 'stats.js') continue;
    const lines = src.split('\n');
    let inStyle = false;
    lines.forEach((line, i) => {
      if (/<style>/.test(line)) inStyle = true;
      if (/<\/style>/.test(line)) { inStyle = false; return; }
      if (inStyle || /i18n-ok|console\.|^\s*\/\//.test(line)) return;
      const code = line.replace(/\/\/.*$/, '');
      const strings = [...code.matchAll(/'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*)"|`([^`]*)`|>([^<>{}]+)</g)].map(m => m[1] || m[2] || m[3] || m[4] || '');
      for (const s of strings) {
        const plain = s.replace(/\$\{[^}]*\}/g, ' ').replace(/<[^>]*>/g, ' ');
        if (/[A-Za-z]{2,}[ ,.:;!?']+[A-Za-z]{2,}/.test(plain) && !/^[\w.-]+$/.test(s)) ok(false, `${f}:${i + 1} English outside t(): ${s.trim().slice(0, 60)}`);
      }
    });
  }
}
```

- [ ] **Step 3: Run it to verify it fails**

Run: `node tests/i18n.js | tail -5`
Expected: many `FAIL ... English outside t()` lines for all four pages, then `N failures`.

These failures are the work list for Tasks 4 to 7. To keep the suite usable until then, add a list of pages still to convert at the top of the scan:

```js
const PENDING = new Set(['index.html', 'leekha.html', 'tarneeb.html', 'four-hundred.html']);
```

and skip `PENDING` pages in the scan and in the used-key collection (declare `PENDING` before the table checks, since the "defined key is used" check reads it). Each page task removes its page from `PENDING`. Attribute values that are not shown text (for example `content="width=device-width, initial-scale=1"`) end their line with `<!-- i18n-ok -->` when the scan flags them.

- [ ] **Step 4: Run it to verify it passes**

Run: `node tests/i18n.js`
Expected: `i18n: all passed` (only the common table, all pages pending).

- [ ] **Step 5: Commit**

```bash
git add tests/i18n.js tests/i18n-baseline
git commit -m "Check the text tables and page sources for the Arabic interface"
```

### Task 3: Statistics rows by key

**Files:**
- Modify: `web/stats.js`, `web/text-common.js`, `tests/stats.js`, `tests/stats_engine.js` (only if it reads labels)
- Test: `tests/stats.js`, `tests/i18n.js`

**Interfaces:**
- Consumes: `I18n.t`, `I18n.tn`.
- Produces: `Stats.summarize(stats, diff, game, tr)` where `tr(key, params)` defaults to an English-only lookup over the `stats.*` keys built into `stats.js`'s caller: pages pass `I18n.t`. Each row is `{ key, label, recent, overall }`, `label = tr(key)`, and values built with `tr('stats.nOfM', { m, b, pct })`. `TOP` rows likewise.

- [ ] **Step 1: Change the test to read rows by key and through both languages**

In `tests/stats.js`, load the module and tables:

```js
global.localStorage = { getItem: () => null, setItem: () => {} };
const I18n = require('../web/i18n.js');
I18n.add(require('../web/text-common.js'));
I18n.init();
const tr = (k, p) => I18n.t(k, p);
const row = (sum, key) => sum.rows.find(r => r.key === key);
```

Replace each `Stats.summarize(s, d, g)` call with `Stats.summarize(s, d, g, tr)` and each label lookup with its key, for example:

```js
ok(row(sum, 'stats.bidsMade').overall === '2 of 3 (67%)', '400 bids made');
ok(row(sum, 'stats.bidsMade').label === 'Your bids made', 'English label unchanged');
I18n.setLang('ar');
const sumAr = Stats.summarize(s, 'normal', '400', tr);
ok(row(sumAr, 'stats.bidsMade').overall === '\u20662\u2069 من \u20663\u2069 (\u206667%\u2069)', 'Arabic value with isolated numbers');
I18n.setLang('en');
```

Key names, one per label (English text unchanged):

| key | English |
|---|---|
| stats.gamesFinished | Games finished |
| stats.winRate | Win rate |
| stats.ptsPerHand | Your points per hand (lower is better) |
| stats.teamPtsPerHand | Your team's points per hand |
| stats.coachMistakes | Coach: mistakes per hand |
| stats.coachLost | Coach: points given up per hand |
| stats.perfectPts | Perfect play: points given up per hand |
| stats.perfectTricks | Perfect play: tricks given up per hand |
| stats.undo | Hands finished after undo or replay |
| stats.teamScorePerHand | Your team's score per hand |
| stats.contractsMade | Your contracts made |
| stats.bidLost | Coach: game chance given up in bidding per hand |
| stats.scorePerHand | Your score per hand |
| stats.bidsMade | Your bids made |
| stats.nOfM | {m} of {b} ({pct}) |

Copy every other existing `TOP` label into the same table with a `stats.` key (read `TOP` in `stats.js` lines 85 to 100 for the exact list and wording).

- [ ] **Step 2: Run it to verify it fails**

Run: `node tests/stats.js`
Expected: FAIL on every row lookup (rows have no `key` yet).

- [ ] **Step 3: Implement**

In `stats.js` change every row from `{ label: '...', fmt }` to `{ key: 'stats.xxx', fmt }`, give `fmt` a second argument `tr`, and build the "m of b" values with `tr('stats.nOfM', { m, b, pct: pct(m / b) })`. `summarize` becomes:

```js
function summarize(stats, diff, game, tr = k => k) {
  ...
  const rows = ROWS[game].filter(r => !r.when || r.when(overall))
    .map(r => ({ key: r.key, label: tr(r.key), recent: r.fmt(recent, tr), overall: r.fmt(overall, tr) }));
```

Add the `stats.*` keys with Arabic to `text-common.js`. Arabic for these rows, simple wording:

| key | Arabic |
|---|---|
| stats.gamesFinished | الألعاب المنتهية |
| stats.winRate | نسبة الفوز |
| stats.ptsPerHand | نقاطك في كل فت (الأقل أفضل) |
| stats.teamPtsPerHand | نقاط فريقك في كل فت |
| stats.coachMistakes | المدرّب: الأخطاء في كل فت |
| stats.coachLost | المدرّب: النقاط الضائعة في كل فت |
| stats.perfectPts | أفضل لعب: النقاط الضائعة في كل فت |
| stats.perfectTricks | أفضل لعب: الأكل الضائع في كل فت |
| stats.undo | فتات انتهت بعد تراجع أو إعادة |
| stats.teamScorePerHand | نتيجة فريقك في كل فت |
| stats.contractsMade | طلباتك الرابحة الناجحة |
| stats.bidLost | المدرّب: فرصة الفوز الضائعة في الطلب لكل فت |
| stats.scorePerHand | نتيجتك في كل فت |
| stats.bidsMade | طلباتك الناجحة |
| stats.nOfM | {m} من {b} ({pct}) |

Update the three pages' `renderStats` to call `Stats.summarize(st, diff, game, I18n.t)` and show `r.label`. (The pages load `i18n.js` and `text-common.js` in their own tasks; until then pass nothing and the label is the key, so do this step together with adding the two script tags to each game page: `<script src="i18n.js"></script><script src="text-common.js"></script>` before `stats.js`, and `I18n.init();` as the first line of each page script.)

- [ ] **Step 4: Run the tests**

Run: `node tests/stats.js && node tests/stats_engine.js && node tests/i18n.js`
Expected: all three pass.

- [ ] **Step 5: Commit**

```bash
git add web/stats.js web/text-common.js web/leekha.html web/tarneeb.html web/four-hundred.html tests/stats.js tests/stats_engine.js
git commit -m "Give the statistics rows keys and Arabic text"
```

### Conversion procedure (used by Tasks 4 to 7)

Each page is converted the same way. Key prefixes: `c.` common (`text-common.js`), `pk.` picker (in `text-common.js`), `lk.` Leekha (`text-leekha.js`), `tb.` Tarneeb (`text-tarneeb.js`), `fh.` 400 (`text-400.js`). A text used by two or more pages goes in `text-common.js` with a `c.` key (Undo, Replay hand, Games, Settings buttons that read the same, Statistics, Install app, update and install banners, difficulty and speed names, the review dialog's shared buttons, seat names, colours, bot style names and descriptions of Tarneeb and 400).

1. **Script tags**, in order before `stats.js` and any page script: `i18n.js`, `text-common.js`, the page's own table. First line of the page script: `I18n.init();`. Add the table file to `sw.js`'s list.
2. **Static HTML:** every element whose text is English gets `data-t="key"` and keeps its English text in the HTML (so the page reads the same before the script runs). Mixed text next to a control is wrapped first: `<div class="row">Strength <select>` becomes `<div class="row"><span data-t="lk.strength">Strength</span> <select>`; `<label><input ...> Partnership</label>` becomes `<label><input ...> <span data-t="lk.partnership">Partnership</span></label>`. `title`, `aria-label` and `placeholder` get `data-t-title`, `data-t-aria`, `data-t-placeholder`. `<option>` texts get `data-t`. `<title>` gets `data-t`.
3. **Text built in code:** every English literal goes through `t('key', params)` (`const t = I18n.t, tn = I18n.tn, tSeat = I18n.tSeat;` at the top of the script). The English table text is the literal, unchanged, with `${x}` turned into `{x}`. Where English already branches on `you` (`'have' : 'has'`, `'lead' : 'leads'`), or a seat is the subject of a verb, use `tSeat('key', seat, params)` with keys `key.you`, `key` (masculine) and `key.f` (Nada). Counted words (`trick${n === 1 ? '' : 's'}`) become `tn('key', n, params)` with plural objects.
4. **Names, colours, cards:** `NAMES[s]` becomes `t('c.seat' + s)` through a helper `name(s)`; colour words come from `c.color0` to `c.color3` (Green, Yellow, Blue, Red / أخضر, أصفر, أزرق, أحمر); `label(c)` returns `t('c.card', { color, rank })` with `c.card` = `{color} {rank}` in both languages (Arabic: no article, so `أزرق 12`). Lowercase colour names in English sentences keep their case through a separate key `c.colorLc0..3` where the English text uses lowercase.
5. **The log:** `S.log.push(...)` becomes `S.log.push({ k: 'key', p: {...}, s: seatOrUndefined })` with only plain values in `p` (numbers, strings, card codes under names starting with `card`, seat numbers under names starting with `seat`). Rendering: `S.log.map(logLine)` where

```js
function logLine(e) {
  if (typeof e === 'string') return e; // log entries saved before the change
  const p = {};
  for (const [k, v] of Object.entries(e.p || {})) p[k] = k.startsWith('card') ? label(v) : k.startsWith('seat') ? name(v) : v;
  return e.n !== undefined ? tn(e.k, e.n, p) : e.s !== undefined ? tSeat(e.k, e.s, p) : t(e.k, p);
}
```

Lists of cards (`got.map(label).join(', ')`) are stored as an array under `cards` and joined at render time with `t('c.listSep')` (`, ` and `، `).
6. **Redraw hook:** `I18n.onChange = relang;` where `relang()` re-runs every function that writes text: `render()`, the settings form's dynamic parts (style options and descriptions, speed options), any open dialog's renderer (end of hand, statistics, review, rules), the coach message, the bidding panel, the score note. Messages held as finished strings in state (`S.msg`, coach text) are stored as `{k, p}` the same way as the log, or recomputed by the redraw.
7. **Switch:** in the settings dialog's display fieldset, a row `<span data-t="c.lang">Language</span>` with two buttons `<button type="button" class="btn" data-lang="en">English</button><button type="button" class="btn" data-lang="ar">عربي</button>`; clicking calls `I18n.setLang(btn.dataset.lang)` at once, without closing the dialog or starting a game. The button for the current language has `aria-pressed="true"`.
8. **CSS:** replace physical properties with logical ones wherever the page layout should mirror: `margin-left` to `margin-inline-start`, `margin-right` to `margin-inline-end`, same for `padding` and `border`, `left:`/`right:` on positioned non-table elements to `inset-inline-start`/`inset-inline-end`, `text-align: left/right` to `start/end`, and `float`. Leave alone the table, its seats, slots, trick and card positions, the hand, the review board (`.table`, `.felt`, `.seat`, `.slot`, `.center`, `.hand`, `.rv-board` and their children); give those containers `dir="ltr"` in the HTML. Review step buttons: in Arabic swap the glyphs and the keyboard arrows (`const fwd = I18n.lang() === 'ar' ? 'ArrowLeft' : 'ArrowRight'`), and set the glyphs in `relang()`.
9. **Arabic text:** write the `ar` value for every key in simple standard Arabic using the spec's glossary. Agreement with seats: masculine for رامي and زياد, feminine for ندى, second person masculine for أنت.
10. **Checks:** remove the page from `PENDING` in `tests/i18n.js`, run `node tests/i18n.js` until it passes, then check the page in the browser in English (no visible change) and Arabic (desktop and 375 px), including switching mid-hand with the log showing.

### Task 4: The picker

**Files:**
- Modify: `web/index.html`, `web/text-common.js`, `web/sw.js`, `tests/i18n.js`

**Interfaces:**
- Consumes: `I18n`, conversion procedure.
- Produces: `pk.*` keys; the common banner keys `c.updateReady`, `c.update`, `c.install`, `c.notNow`, `c.iosHint` (exact names taken from the banner text in `index.html`), reused by the game pages.

- [ ] **Step 1: Remove `index.html` from `PENDING` and run the checks**

Run: `node tests/i18n.js | tail -3`
Expected: FAIL lines for `index.html` (title, lead, three game descriptions, Play, banners).

- [ ] **Step 2: Convert the page** following steps 1 to 4 and 6 to 9 of the procedure. The picker has no log or settings dialog, so the switch is a row under the lead: `<div class="lang-row"><span data-t="c.lang">Language</span> <button ... data-lang="en">English</button> <button ... data-lang="ar">عربي</button></div>`. `relang()` re-renders the banner if shown. Game names: `pk.leekha` ليخة, `pk.tarneeb` طرنيب, `pk.400` 400 (Arabic text `٤٠٠` is not allowed; use `400` written with Western digits). The `.minis` card previews get `dir="ltr"`. Add `i18n.js` and `text-common.js` to `sw.js`'s cached files.

- [ ] **Step 3: Run the checks**

Run: `node tests/i18n.js`
Expected: `i18n: all passed`.

- [ ] **Step 4: Browser check** at desktop and 375 px in both languages: the switch changes the text and direction at once, the choice survives a reload, and the English text matches `tests/i18n-baseline/index.json` (rerun the Task 2 snippet and compare: the English set must be equal apart from the two added words `Language` and `English`).

- [ ] **Step 5: Commit**

```bash
git add web/index.html web/text-common.js web/sw.js tests/i18n.js
git commit -m "Translate the game picker"
```

### Task 5: Leekha

**Files:**
- Create: `web/text-leekha.js`
- Modify: `web/leekha.html`, `web/text-common.js`, `web/sw.js`, `tests/i18n.js`

**Interfaces:**
- Consumes: `I18n`, `c.*` keys, `Stats.summarize(..., I18n.t)`, conversion procedure.
- Produces: `lk.*` keys; common keys first needed here and reused by Tarneeb and 400 (`c.games`, `c.newGame`, `c.undo`, `c.replayHand`, `c.hint`, `c.coach`, `c.showBest`, `c.flagMistakes`, `c.scores`, `c.settings` variants, `c.statistics`, `c.installApp`, `c.cancel`, `c.close`, `c.clearStats`, `c.easy`, `c.normal`, `c.hard`, speed names, review dialog buttons and aria labels, `c.card`, `c.color0..3`, `c.listSep`, `c.dealer`, `c.partner`).

- [ ] **Step 1: Remove `leekha.html` from `PENDING` and list the failures**

Run: `node tests/i18n.js | grep leekha.html | wc -l`
Expected: a non-zero count (the work list).

- [ ] **Step 2: Convert the page** following the whole procedure. Leekha specifics:
  - Passing is الهدية: "Pass 3 cards" button `lk.passBtn` = أعطِ الهدية (3 أوراق); the received panel title and the log line about the cards passed to you use هدية.
  - Leekha cards in text: "the blue 12" stays a card label (`c.card`); the badge text "★ 13" and "★ 10" has no words and stays.
  - Bot styles (`STYLES`): each `name` and `desc` becomes `lk.style.<id>.name` and `lk.style.<id>.desc`, rendered through `t()` when the settings dialog is filled.
  - End-of-hand table headers (Hand, Best play, Total and its title) and the note under it, the game-over messages, the received-cards panel, the "All 36 points were taken" log line.
  - The perfect-play progress and coach messages (`coachMsg`, flagged mistakes, alternatives list).
  - Review dialog: step text, info line, costly plays scan text, Copy hand button (the copied text stays English).

- [ ] **Step 3: Run the checks**

Run: `node tests/i18n.js && node tests/stats.js`
Expected: both pass.

- [ ] **Step 4: Browser check** in English (compare with `tests/i18n-baseline/leekha.json`, allowing the language row) and Arabic at desktop and 375 px: a full hand with passing, the end-of-hand dialog, the review, statistics, settings; switch language mid-hand and with the end-of-hand dialog open; undo after switching shows the log in the current language.

- [ ] **Step 5: Commit**

```bash
git add web/text-leekha.js web/leekha.html web/text-common.js web/sw.js tests/i18n.js
git commit -m "Translate Leekha"
```

### Task 6: Tarneeb

**Files:**
- Create: `web/text-tarneeb.js`
- Modify: `web/tarneeb.html`, `web/text-common.js`, `web/sw.js`, `tests/i18n.js`

**Interfaces:**
- Consumes: `I18n`, the `c.*` keys from Task 5, conversion procedure.
- Produces: `tb.*` keys; common keys for Tarneeb and 400 styles (`c.style.<id>.name`, `c.style.<id>.desc` for Steady, Bold bidder, Cautious, Partner's backer, Spoiler), claim panel text (`c.claim*`), thrown-in text if shared.

- [ ] **Step 1: Remove `tarneeb.html` from `PENDING` and list the failures**

Run: `node tests/i18n.js | grep tarneeb.html | wc -l`
Expected: non-zero.

- [ ] **Step 2: Convert the page** following the whole procedure. Tarneeb specifics:
  - Bidding panel: bid buttons stay numbers; "Pass" is باص; the suit picker uses colour names; the repeated bids of other players and the contract panel ("Rami wins the bidding with 8. Trumps: red." with seat agreement through `tSeat`).
  - Trumps are الطرنيب; all 13 tricks is كبوت; thrown in: تُلغى الفت ويعاد التوزيع.
  - Dealing setting: خلط كامل، خلط على الطاولة (6 مرات)، خلط على الطاولة (مرتين).
  - Team trick counters in the table corner, the end-of-hand dialog (contract made or down), the game-over dialog, the claim panel, the coach's bid messages, review step 0 (the bidding).

- [ ] **Step 3: Run the checks**

Run: `node tests/i18n.js && node tests/stats.js`
Expected: both pass.

- [ ] **Step 4: Browser check** as in Task 5, plus: the bidding panel with the suit limit on and off at 375 px in Arabic (no sideways scrolling), and a thrown-in deal message.

- [ ] **Step 5: Commit**

```bash
git add web/text-tarneeb.js web/tarneeb.html web/text-common.js web/sw.js tests/i18n.js
git commit -m "Translate Tarneeb"
```

### Task 7: 400

**Files:**
- Create: `web/text-400.js`
- Modify: `web/four-hundred.html`, `web/text-common.js`, `web/sw.js`, `tests/i18n.js`

**Interfaces:**
- Consumes: `I18n`, the `c.*` keys from Tasks 5 and 6, conversion procedure.
- Produces: `fh.*` keys.

- [ ] **Step 1: Remove `four-hundred.html` from `PENDING` and list the failures**

Run: `node tests/i18n.js | grep four-hundred.html | wc -l`
Expected: non-zero.

- [ ] **Step 2: Convert the page** following the whole procedure. 400 specifics:
  - Bidding panel buttons from the minimum to 13 and the running total line, the rule about totals under 11.
  - Seat tags "bid 5 · 3 taken" and "made" (طلب 5 · أكل 3، نجح).
  - Score panel groups Us and Them (نحن، هم), the partner-below-0 note with seat agreement for each waiting player and partner (`tSeat` with both seats: build the clause for each seat separately and join with `t('c.sentenceSep')`).
  - End-of-hand table (bid, tricks, best play with ≈ and made or failed, hand, total), game-over reasons including a made 13.
  - The win13 option text.

- [ ] **Step 3: Run the checks**

Run: `node tests/i18n.js && node tests/stats.js`
Expected: both pass.

- [ ] **Step 4: Browser check** as in Task 5, plus the partner-below-0 note in Arabic with Nada as the waiting player (set `S.totals` from the console as in the 400 work) and a thrown-in deal.

- [ ] **Step 5: Commit**

```bash
git add web/text-400.js web/four-hundred.html web/text-common.js web/sw.js tests/i18n.js
git commit -m "Translate 400"
```

### Task 8: Release checks, CI and docs

**Files:**
- Modify: `.github/workflows/deploy.yml`, `CLAUDE.md`, `tests/i18n.js` (remove the now empty `PENDING` set)

- [ ] **Step 1: Make the scan cover all pages**

Delete `PENDING` and its uses from `tests/i18n.js`. Run: `node tests/i18n.js`
Expected: `i18n: all passed`.

- [ ] **Step 2: CI**

In `.github/workflows/deploy.yml`, add `node tests/i18n.js` to the test step next to `node tests/stats.js`.

- [ ] **Step 3: Run every test**

Run each test file listed in `CLAUDE.md` plus `node tests/i18n.js`.
Expected: every file passes.

- [ ] **Step 4: English unchanged and Arabic screens**

For each page in English rerun the Task 2 snippet in the same situation and compare with `tests/i18n-baseline/<page>.json`: the only differences allowed are the added `Language` and `English` strings. Then take Arabic screenshots at 375 px of: the picker; for each game the table mid-hand with the log, the settings dialog, the end-of-hand dialog, the review, the statistics dialog; plus the Tarneeb and 400 bidding panels. Send them to Ali with `SendUserFile` for a wording check.

- [ ] **Step 5: Docs**

`CLAUDE.md`: add an "Arabic interface" section (i18n.js and its API, table files and key prefixes, the log as keys, `tSeat` and Nada's feminine forms, `tn` plurals, number isolation, the switch and `app-lang`, what is not mirrored and stays English, `tests/i18n.js` and the baseline files); add the new files to the layout list and `tests/i18n.js` to the tests list; remove "an Arabic right-to-left interface" from the roadmap's Later.

- [ ] **Step 6: Commit**

```bash
git add .github/workflows/deploy.yml CLAUDE.md tests/i18n.js
git commit -m "Run the language checks in CI and document the Arabic interface"
```
