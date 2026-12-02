# App Settings and Sound Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One app settings panel (language, sound, play options, install) shared by the home screen and the four games, plus short sound effects built with Web Audio.

**Architecture:** Three new browser globals, each also loadable by Node tests: `AppSettings` (`web/app-settings.js`, the shared store under `app-settings`), `Sound` (`web/sound.js`, Web Audio recipes driven by the store) and `SettingsUI` (`web/settings-ui.js`, the panel, built with createElement). Each game page drops its play options and language button, reads play options from `AppSettings`, and calls `Sound` at its existing animation, deal, turn and hand-end points.

**Tech Stack:** Plain browser JavaScript (no packages), Web Audio API, Node 26.12.1 tests run as `node tests/<file>.js`.

**Spec:** `docs/superpowers/specs/2026-12-02-app-settings-and-sound-design.md`

## Global Constraints

- No packages, no external requests, no recorded sound files; the Content Security Policy stays as it is.
- Store key `app-settings`; language stays under `app-lang` through `I18n`.
- Defaults: sound true, volume 0.4, speed `normal`, autoForced false, autoEquiv false, claimEnd true, flag true, stopAtPoints false. No migration from the per-game keys.
- Game headers: home, statistics, app settings (gear), rules (new `rules` icon), new game. No language button anywhere.
- The rules dialog keeps only rule variations, target, dealing, bot levels and styles; it is solo only.
- Every visible text through `I18n.t` with English and Arabic (no Latin letters in Arabic); `tests/i18n.js` must stay green.
- Panel markup built with createElement and textContent only, no innerHTML.
- Plain English in comments and commits, no em or en dashes. Commit as houma82: `git -c user.name=houma82 -c user.email=362426530+houma82@users.noreply.github.com commit`, message ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Never touch the untracked file whose name starts with `orker = new Worker`.
- Shell: `export PATH=$HOME/.nvm/versions/node/v26.12.1/bin:$PATH` before running tests.

## Review Focus

1. A sound while the page catches up online (a reconnect or a hidden tab replaying many views): expected silence, except the turn chime online. Pinned by the `animate` guard in each page task and checked in Task 8's browser pass.
2. The turn chime when the page plays your card for you (one legal card, or equivalent cards with the option on): expected no chime. Pinned in each page's `maybeAutoPlay` edit and by `tests/sound.js` (`turn` dedupes by deal and position).
3. Storage that is blocked or holds junk (private mode, an old or hand-edited value): expected defaults per field and a page that still works. Pinned in `tests/app_settings.js`.
4. Two tabs open, one changes a setting: expected the other follows without a reload. Pinned in `tests/app_settings.js` (storage event).
5. Old per-game play fields left in `leekha-settings` and the others: expected ignored and not written back. Pinned in each page task (keys deleted after `loadSettings`) and in Task 8's check.

---

### Task 1: Shared settings store

**Files:**
- Create: `web/app-settings.js`
- Test: `tests/app_settings.js`

**Interfaces:**
- Produces: `AppSettings.get() -> {sound, volume, speed, autoForced, autoEquiv, claimEnd, flag, stopAtPoints}` (a copy); `AppSettings.set(patch)` (checks each field, saves, calls listeners when anything changed); `AppSettings.onChange(fn)` (fn receives a copy); `AppSettings.DEFAULTS`, `AppSettings.KEYS`, `AppSettings.SPEEDS` (`['slow','normal','fast','off']`); `AppSettings.create({ storage, win })` for tests. In Node, `require('../web/app-settings.js')` returns `{ create, DEFAULTS, KEYS, SPEEDS }`.

- [ ] **Step 1: Write the failing test** `tests/app_settings.js`:

```js
// web/app-settings.js: defaults, checking each field, blocked storage, live changes between tabs.
const A = require('../web/app-settings.js');
let fails = 0; const ok = (c, n) => { if (!c) { fails++; console.log('FAIL', n); } };
const mem = init => { const m = new Map(Object.entries(init || {})); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
const win = () => { const w = { h: [], addEventListener(t, f) { if (t === 'storage') w.h.push(f); }, fire(e) { w.h.forEach(f => f(e)); } }; return w; };

{ const s = A.create({ storage: mem() });
  ok(JSON.stringify(s.get()) === JSON.stringify(A.DEFAULTS), 'empty storage gives the defaults');
  ok(s.get().sound === true && s.get().volume === 0.4 && s.get().claimEnd === true && s.get().flag === true, 'default values'); }
{ const st = mem(); const s = A.create({ storage: st });
  s.set({ volume: 0.7, speed: 'fast', autoForced: true });
  const s2 = A.create({ storage: st });
  ok(s2.get().volume === 0.7 && s2.get().speed === 'fast' && s2.get().autoForced === true, 'a saved object round-trips'); }
{ const st = mem({ 'app-settings': JSON.stringify({ volume: 7, speed: 'warp', sound: 'yes', flag: false, extra: 1, autoEquiv: true }) });
  const g = A.create({ storage: st }).get();
  ok(g.volume === 0.4 && g.speed === 'normal' && g.sound === true, 'each bad field falls back alone');
  ok(g.flag === false && g.autoEquiv === true, 'good fields next to bad ones are kept');
  ok(!('extra' in g), 'unknown fields are dropped'); }
{ for (const raw of ['{', '[1,2]', 'null', '"x"', '42']) {
    const g = A.create({ storage: mem({ 'app-settings': raw }) }).get();
    ok(JSON.stringify(g) === JSON.stringify(A.DEFAULTS), 'junk gives the defaults: ' + raw); } }
{ const s = A.create({ storage: mem() });
  s.set({ volume: -1 }); s.set({ volume: NaN }); s.set({ speed: 3 }); s.set({ toString: 'x' }); s.set(null);
  ok(JSON.stringify(s.get()) === JSON.stringify(A.DEFAULTS), 'set ignores bad values');
  s.set({ volume: 0.33 }); ok(s.get().volume === 0.3, 'volume rounds to a tenth'); }
{ const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const s = A.create({ storage: blocked });
  ok(s.get().sound === true, 'blocked storage reads as the defaults');
  s.set({ sound: false }); ok(s.get().sound === false, 'blocked storage keeps values in memory'); }
{ const s = A.create({}); ok(s.get().volume === 0.4, 'no storage at all works'); s.set({ volume: 0.1 }); ok(s.get().volume === 0.1, 'and keeps values'); }
{ const st = mem(), w = win(), s = A.create({ storage: st, win: w }); const seen = [];
  s.onChange(v => seen.push(v));
  s.set({ autoForced: true }); ok(seen.length === 1 && seen[0].autoForced === true, 'onChange fires on set');
  s.set({ autoForced: true }); ok(seen.length === 1, 'no event when nothing changed');
  st.setItem('app-settings', JSON.stringify({ speed: 'slow' }));
  w.fire({ key: 'other' }); ok(seen.length === 1, 'other keys are ignored');
  w.fire({ key: 'app-settings' });
  ok(seen.length === 2 && s.get().speed === 'slow' && s.get().autoForced === false, 'another tab\'s change is read in full');
  s.onChange(() => { throw new Error('bad listener'); }); s.set({ flag: false });
  ok(seen.length === 3, 'a throwing listener does not stop the others'); }
{ const st = mem({ 'leekha-settings': JSON.stringify({ speed: 'slow', autoForced: true }) });
  ok(A.create({ storage: st }).get().speed === 'normal', 'old per-game play fields are not read'); }
ok(A.KEYS.join() === 'sound,volume,speed,autoForced,autoEquiv,claimEnd,flag,stopAtPoints', 'keys');
console.log(fails ? `${fails} failed` : 'app_settings: all passed');
process.exit(fails ? 1 : 0);
```

- [ ] **Step 2: Run it to see it fail**

Run: `node tests/app_settings.js`
Expected: error `Cannot find module '../web/app-settings.js'`.

- [ ] **Step 3: Write `web/app-settings.js`**

```js
// The settings that belong to the player and the device, shared by the picker and the four games:
// sound, volume and play options. Language stays with I18n (app-lang). No DOM. Also loaded by the Node tests.
(function (root) {
  const KEY = 'app-settings';
  const SPEEDS = ['slow', 'normal', 'fast', 'off'];
  const DEFAULTS = { sound: true, volume: 0.4, speed: 'normal', autoForced: false, autoEquiv: false, claimEnd: true, flag: true, stopAtPoints: false };
  const KEYS = Object.keys(DEFAULTS);
  const BOOLS = ['sound', 'autoForced', 'autoEquiv', 'claimEnd', 'flag', 'stopAtPoints'];
  // A checked value, or undefined when the field is unknown or the value is not allowed.
  function clean(k, v) {
    if (!Object.hasOwn(DEFAULTS, k)) return undefined;
    if (BOOLS.includes(k)) return typeof v === 'boolean' ? v : undefined;
    if (k === 'volume') return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? Math.round(v * 10) / 10 : undefined;
    if (k === 'speed') return SPEEDS.includes(v) ? v : undefined;
    return undefined;
  }
  function create({ storage, win } = {}) {
    const read = () => {
      const next = { ...DEFAULTS };
      try {
        const raw = storage ? storage.getItem(KEY) : null;
        const o = raw ? JSON.parse(raw) : null;
        if (o && typeof o === 'object' && !Array.isArray(o))
          for (const k of KEYS) if (Object.hasOwn(o, k)) { const v = clean(k, o[k]); if (v !== undefined) next[k] = v; }
      } catch (e) { /* bad or blocked storage reads as the defaults */ }
      return next;
    };
    let cur = read();
    const fns = [];
    const emit = () => { for (const f of fns) { try { f({ ...cur }); } catch (e) { /* one listener must not stop the rest */ } } };
    const A = {
      DEFAULTS: { ...DEFAULTS }, KEYS, SPEEDS,
      get: () => ({ ...cur }),
      set(patch) {
        if (!patch || typeof patch !== 'object') return;
        let changed = false;
        for (const k of Object.keys(patch)) {
          const v = clean(k, patch[k]);
          if (v !== undefined && cur[k] !== v) { cur[k] = v; changed = true; }
        }
        if (!changed) return;
        try { if (storage) storage.setItem(KEY, JSON.stringify(cur)); } catch (e) { /* blocked: kept in memory */ }
        emit();
      },
      onChange(fn) { fns.push(fn); },
    };
    // Another tab changed the settings (or cleared storage): read them again.
    if (win && win.addEventListener) win.addEventListener('storage', e => { if (e.key === KEY || e.key === null) { cur = read(); emit(); } });
    return A;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { create, DEFAULTS, KEYS, SPEEDS };
  else {
    let storage = null;
    try { storage = root.localStorage; } catch (e) { storage = null; }
    root.AppSettings = Object.assign(create({ storage, win: root }), { create });
  }
})(typeof window !== 'undefined' ? window : globalThis);
```

- [ ] **Step 4: Run it to see it pass**

Run: `node tests/app_settings.js`
Expected: `app_settings: all passed`.

- [ ] **Step 5: Commit**

```bash
git add web/app-settings.js tests/app_settings.js
git commit -m "App settings: one shared store for sound and play options"
```

### Task 2: Sound effects module

**Files:**
- Create: `web/sound.js`
- Test: `tests/sound.js`

**Interfaces:**
- Consumes: `AppSettings.get()` from Task 1 (in the browser; tests pass their own `settings` function).
- Produces: `Sound.play(name) -> boolean` for `shuffle`, `card`, `knock`, `turn`, `trick`, `handEnd`, `win`, `lose`, `draw`; `Sound.newDeal(quiet)` (a new deal: counts it, plays `shuffle` unless `quiet`); `Sound.turn(pos) -> boolean` (chimes once per deal and position string); `Sound.end(result)` (`null` plays `handEnd`, `'win' | 'lose' | 'draw'` the game-over phrase); `Sound.unlock()` (creates or resumes the AudioContext; the browser instance calls it on every pointerdown and keydown); `Sound.create({ AudioCtx, settings })` for tests. In Node, `require('../web/sound.js')` returns `{ create, NAMES }`.

- [ ] **Step 1: Write the failing test** `tests/sound.js`:

```js
// web/sound.js with a fake AudioContext: every sound builds, starts, stops and disconnects its nodes,
// nothing plays before a gesture, with sound off or at volume 0, and the chime comes once per position.
const { create, NAMES } = require('../web/sound.js');
let fails = 0; const ok = (c, n) => { if (!c) { fails++; console.log('FAIL', n); } };

function fakeCtx() {
  const nodes = [];
  const param = v => ({ value: v, setValueAtTime(x) { this.value = x; }, exponentialRampToValueAtTime(x) { if (!(x > 0)) throw new Error('ramp to ' + x); }, linearRampToValueAtTime() {} });
  const node = extra => { const n = { connected: 0, disconnected: false, connect(d) { n.connected++; return d; }, disconnect() { n.disconnected = true; }, ...extra }; nodes.push(n); return n; };
  const src = () => node({ started: false, stopped: false, onended: null, start() { this.started = true; }, stop() { this.stopped = true; } });
  class Ctx {
    constructor() { Ctx.made++; this.state = 'suspended'; this.currentTime = 1; this.sampleRate = 8000; this.destination = {}; this.nodes = nodes; }
    resume() { this.state = 'running'; return Promise.resolve(); }
    createGain() { return node({ gain: param(1) }); }
    createOscillator() { const o = src(); o.type = 'sine'; o.frequency = param(440); return o; }
    createBufferSource() { const s = src(); s.buffer = null; return s; }
    createBiquadFilter() { return node({ type: 'lowpass', frequency: param(350), Q: param(1) }); }
    createBuffer(ch, n) { const d = new Float32Array(n); return { getChannelData: () => d }; }
  }
  Ctx.made = 0; Ctx.nodes = nodes;
  return Ctx;
}
const on = { sound: true, volume: 0.4 };

{ const Ctx = fakeCtx(), s = create({ AudioCtx: Ctx, settings: () => on });
  ok(s.play('card') === false && Ctx.made === 0, 'nothing before the first gesture');
  s.unlock(); s.unlock();
  ok(Ctx.made === 1, 'one context for every gesture');
  for (const name of NAMES) {
    const before = Ctx.nodes.length;
    ok(s.play(name) === true, 'plays ' + name);
    const made = Ctx.nodes.slice(before), srcs = made.filter(n => 'started' in n);
    ok(srcs.length > 0 && srcs.every(n => n.started && n.stopped), name + ': every source starts and stops');
    ok(made.every(n => n.connected > 0), name + ': every node is connected');
    srcs.forEach(n => n.onended && n.onended());
    ok(made.every(n => n.disconnected), name + ': every node is disconnected when its sound ends');
  }
  ok(s.play('nope') === false && s.play('constructor') === false && s.play('__proto__') === false, 'unknown names play nothing'); }
{ const Ctx = fakeCtx(); let st = { sound: false, volume: 0.4 };
  const s = create({ AudioCtx: Ctx, settings: () => st }); s.unlock();
  ok(s.play('card') === false, 'silent with sound off');
  st = { sound: true, volume: 0 }; ok(s.play('card') === false, 'silent at volume 0');
  st = { sound: true, volume: 0.7 }; const before = Ctx.nodes.length; s.play('card');
  ok(Ctx.nodes[0].gain.value === 0.7, 'the master gain follows the volume'); ok(Ctx.nodes.length > before, 'and plays'); }
{ const s = create({ AudioCtx: undefined, settings: () => on });
  s.unlock(); ok(s.play('card') === false, 'no Web Audio: no sound and no error'); }
{ class Broken { constructor() { throw new Error('no audio'); } }
  const s = create({ AudioCtx: Broken, settings: () => on });
  s.unlock(); ok(s.play('card') === false, 'a context that fails to start: no sound and no error'); }
{ const Ctx = fakeCtx(), s = create({ AudioCtx: Ctx, settings: () => on }); s.unlock();
  ok(s.turn('5') === true, 'the chime plays for a new position');
  ok(s.turn('5') === false, 'not twice for the same position');
  ok(s.turn('6') === true, 'again for the next position');
  s.newDeal(true);
  ok(s.turn('5') === true, 'a new deal starts the positions again');
  const before = Ctx.nodes.length; s.newDeal(true); ok(Ctx.nodes.length === before, 'a quiet new deal plays nothing');
  s.newDeal(false); ok(Ctx.nodes.length > before, 'a new deal shuffles');
  const b2 = Ctx.nodes.length; s.end('nope'); ok(Ctx.nodes.length === b2, 'an unknown result plays nothing');
  s.end(null); ok(Ctx.nodes.length > b2, 'the end of a hand plays'); }
console.log(fails ? `${fails} failed` : 'sound: all passed');
process.exit(fails ? 1 : 0);
```

- [ ] **Step 2: Run it to see it fail**

Run: `node tests/sound.js`
Expected: error `Cannot find module '../web/sound.js'`.

- [ ] **Step 3: Write `web/sound.js`**

```js
// Short sound effects built in code with Web Audio: no files, nothing fetched. The sound and volume come from
// AppSettings. Browsers allow sound only after a user gesture, so the context starts on the first tap or key.
// Also loaded by the Node tests with a fake AudioContext.
(function (root) {
  const NAMES = ['shuffle', 'card', 'knock', 'turn', 'trick', 'handEnd', 'win', 'lose', 'draw'];
  function create({ AudioCtx, settings }) {
    let ctx = null, master = null, noise = null, deals = 0, lastTurn = '';
    const unlock = () => {
      if (!AudioCtx) return;
      try {
        if (!ctx) { ctx = new AudioCtx(); master = ctx.createGain(); master.connect(ctx.destination); }
        if (ctx.state !== 'running' && ctx.resume) ctx.resume().catch(() => {});
      } catch (e) { ctx = null; master = null; }
    };
    // Half a second of white noise, made once from a fixed seed.
    const noiseBuf = () => {
      if (noise) return noise;
      const n = Math.floor(ctx.sampleRate / 2);
      noise = ctx.createBuffer(1, n, ctx.sampleRate);
      const d = noise.getChannelData(0);
      let x = 12345;
      for (let i = 0; i < n; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; d[i] = x / 2147483648 - 1; }
      return noise;
    };
    const envelope = (g, t0, peak, dur, attack) => {
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    };
    // One oscillator note, optionally gliding to freqEnd.
    const tone = (t0, freq, dur, peak, type, freqEnd) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t0);
      if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, t0 + dur);
      envelope(g, t0, peak, dur, 0.01);
      o.connect(g); g.connect(master);
      o.onended = () => { o.disconnect(); g.disconnect(); };
      o.start(t0); o.stop(t0 + dur + 0.02);
    };
    // A filtered burst of noise: card snaps, riffles and brushes.
    const burst = (t0, dur, peak, type, freq, q) => {
      const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
      s.buffer = noiseBuf();
      f.type = type; f.frequency.setValueAtTime(freq, t0); f.Q.setValueAtTime(q, t0);
      envelope(g, t0, peak, dur, 0.004);
      s.connect(f); f.connect(g); g.connect(master);
      s.onended = () => { s.disconnect(); f.disconnect(); g.disconnect(); };
      s.start(t0); s.stop(t0 + dur + 0.02);
    };
    const RECIPES = {
      shuffle: t => { for (let i = 0; i < 12; i++) burst(t + i * 0.048 + (i % 3) * 0.006, 0.035, 0.45, 'bandpass', 2400 + (i % 4) * 350, 1.2); },
      card: t => burst(t, 0.07, 0.8, 'bandpass', 1800, 0.9),
      knock: t => { tone(t, 150, 0.09, 0.9, 'sine', 90); tone(t + 0.15, 150, 0.09, 0.9, 'sine', 90); },
      turn: t => { tone(t, 784, 0.2, 0.22, 'sine'); tone(t + 0.13, 1047, 0.3, 0.22, 'sine'); },
      trick: t => burst(t, 0.22, 0.35, 'lowpass', 1300, 0.7),
      handEnd: t => tone(t, 392, 0.5, 0.3, 'triangle'),
      win: t => [523, 659, 784].forEach((f, i) => tone(t + i * 0.13, f, 0.32, 0.28, 'triangle')),
      lose: t => [494, 415, 330].forEach((f, i) => tone(t + i * 0.15, f, 0.36, 0.28, 'triangle')),
      draw: t => [523, 523, 523].forEach((f, i) => tone(t + i * 0.14, f, 0.25, 0.24, 'triangle')),
    };
    const play = name => {
      if (!ctx || !master || !Object.hasOwn(RECIPES, name)) return false;
      const st = settings() || {};
      if (!st.sound || !(st.volume > 0)) return false;
      try {
        master.gain.setValueAtTime(st.volume, ctx.currentTime);
        RECIPES[name](ctx.currentTime + 0.01);
        return true;
      } catch (e) { return false; }
    };
    return {
      unlock, play,
      newDeal(quiet) { deals++; lastTurn = ''; if (!quiet) play('shuffle'); },
      turn(pos) { const k = deals + ':' + pos; if (k === lastTurn) return false; lastTurn = k; return play('turn'); },
      end(result) { return play(result === null || result === undefined ? 'handEnd' : ['win', 'lose', 'draw'].includes(result) ? result : ''); },
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { create, NAMES };
  else {
    const s = create({ AudioCtx: root.AudioContext || root.webkitAudioContext, settings: () => (root.AppSettings ? root.AppSettings.get() : null) });
    for (const ev of ['pointerdown', 'keydown']) root.document.addEventListener(ev, s.unlock, true);
    root.Sound = Object.assign(s, { create, NAMES });
  }
})(typeof window !== 'undefined' ? window : globalThis);
```

- [ ] **Step 4: Run it to see it pass**

Run: `node tests/sound.js`
Expected: `sound: all passed`.

- [ ] **Step 5: Commit**

```bash
git add web/sound.js tests/sound.js
git commit -m "Sound: short effects built with Web Audio, driven by the app settings"
```

### Task 3: The panel, its texts and the home screen

**Files:**
- Create: `web/settings-ui.js`
- Modify: `web/ui.js` (PATHS gains `rules`), `web/text-common.js`, `web/index.html`, `web/picker.js`, `web/sw.js`, `tests/i18n.js` (sources list), `tests/ui.js` (icon check)

**Interfaces:**
- Consumes: `AppSettings` (Task 1), `Sound.play('card')` (Task 2), `I18n.t`, `I18n.setLang`, `I18n.lang`.
- Produces: `SettingsUI.open()`, `SettingsUI.relang()` (rebuilds the panel if open; pages call it from their `relang`), `SettingsUI.setInstall(fn | null)` (shows the Install app button while `fn` is set; the button closes the panel and calls `fn`). `UI.icon('rules')`. Text keys: `c.appSettings`, `c.language`, `c.soundGroup`, `c.sounds`, `c.volume`, `c.playGroup`, `c.rules`, `c.stopAtPoints`, `c.stopAtPointsDesc`, `c.claimEndDesc` (kept). Removed: `c.langSwitch`.

- [ ] **Step 1: Write the failing checks**
  - In `tests/ui.js`, next to the other icon checks, add: `ok(UI.icon('rules').includes('<path'), 'rules icon');`
  - In `tests/i18n.js` line 208, add `'settings-ui.js'` to `sources` (so its text is checked like the pages').

- [ ] **Step 2: Run them to see them fail**

Run: `node tests/ui.js; node tests/i18n.js`
Expected: `FAIL rules icon`; i18n fails reading the missing `web/settings-ui.js`.

- [ ] **Step 3: Add the icon** to `PATHS` in `web/ui.js`:

```js
    rules: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 12h7M9 16h5"/>',
```

- [ ] **Step 4: Add the texts** to `web/text-common.js` (remove `c.langSwitch`):

```js
    'c.appSettings': { en: 'App settings', ar: 'إعدادات التطبيق' },
    'c.language': { en: 'Language', ar: 'اللغة' },
    'c.soundGroup': { en: 'Sound', ar: 'الصوت' },
    'c.sounds': { en: 'Sound effects', ar: 'المؤثرات الصوتية' },
    'c.volume': { en: 'Volume', ar: 'مستوى الصوت' },
    'c.playGroup': { en: 'Play', ar: 'اللعب' },
    'c.rules': { en: 'Rules and players', ar: 'القواعد واللاعبون' },
    'c.stopAtPoints': { en: 'End the hand when all points are taken', ar: 'أنهِ الفت عندما تؤخذ كل النقاط' },
    'c.stopAtPointsDesc': { en: 'Leekha only: once all 36 points are taken, the rest of the hand can\'t change the score.', ar: 'في الليخة فقط: بعد أخذ النقاط الـ36 كلها، لا يغيّر باقي الفت النتيجة.' },
```

- [ ] **Step 5: Write `web/settings-ui.js`**

```js
// The app settings panel, shared by the picker and the four game pages: language, sound and play options,
// and Install app when the browser offers it. Built with createElement and textContent only.
(function (root) {
  const doc = root.document, t = k => root.I18n.t(k);
  let dlg = null, install = null;
  const el = (tag, props, ...kids) => { const e = doc.createElement(tag); Object.assign(e, props || {}); e.append(...kids); return e; };
  const check = (key, label, desc) => {
    const box = el('input', { type: 'checkbox', checked: !!root.AppSettings.get()[key] });
    box.addEventListener('change', () => root.AppSettings.set({ [key]: box.checked }));
    const lab = el('label', { className: 'opt' }, box, el('span', { textContent: t(label) }));
    if (desc) lab.append(el('small', { textContent: t(desc) }));
    return lab;
  };
  function build() {
    if (!dlg) { dlg = el('dialog', { id: 'dlgApp' }); doc.body.append(dlg); }
    const st = root.AppSettings.get();
    const form = el('form', { method: 'dialog' }, el('h3', { textContent: t('c.appSettings') }));
    // Each language is named in its own script, so either can be found whatever the page shows.
    const langs = el('div', { className: 'row lang-row' });
    for (const [code, name] of [['en', 'English'], ['ar', 'العربية']]) { // i18n-ok: each language's own name
      const b = el('button', { type: 'button', className: 'btn', textContent: name, lang: code });
      b.setAttribute('aria-pressed', root.I18n.lang() === code ? 'true' : 'false');
      b.addEventListener('click', () => { if (root.I18n.lang() !== code) { root.I18n.setLang(code); build(); } });
      langs.append(b);
    }
    form.append(el('fieldset', {}, el('legend', { textContent: t('c.language') }), langs));
    const vol = el('input', { type: 'range', min: '0', max: '10', step: '1', value: String(Math.round(st.volume * 10)), disabled: !st.sound });
    vol.setAttribute('aria-label', t('c.volume'));
    vol.addEventListener('change', () => { root.AppSettings.set({ volume: Number(vol.value) / 10 }); if (root.Sound) root.Sound.play('card'); });
    const sound = check('sound', 'c.sounds');
    sound.querySelector('input').addEventListener('change', e => { vol.disabled = !e.target.checked; });
    form.append(el('fieldset', {}, el('legend', { textContent: t('c.soundGroup') }), sound,
      el('div', { className: 'row' }, el('span', { textContent: t('c.volume') }), vol)));
    const speed = el('select', {});
    for (const k of root.AppSettings.SPEEDS) speed.append(el('option', { value: k, textContent: t('c.speed.' + k) }));
    speed.value = st.speed;
    speed.setAttribute('aria-label', t('c.animSpeed'));
    speed.addEventListener('change', () => root.AppSettings.set({ speed: speed.value }));
    form.append(el('fieldset', {}, el('legend', { textContent: t('c.playGroup') }),
      el('div', { className: 'row' }, el('span', { textContent: t('c.animSpeed') }), speed),
      check('autoForced', 'c.autoForced', 'c.autoForcedDesc'),
      check('autoEquiv', 'c.autoEquiv', 'c.autoEquivDesc'),
      check('claimEnd', 'c.claimEnd', 'c.claimEndDesc'),
      check('flag', 'c.flagMistakes'),
      check('stopAtPoints', 'c.stopAtPoints', 'c.stopAtPointsDesc')));
    const actions = el('div', { className: 'dlg-actions' });
    if (install) {
      const b = el('button', { type: 'button', className: 'btn', textContent: t('c.installApp') });
      b.addEventListener('click', () => { const fn = install; dlg.close(); fn(); });
      actions.append(b);
    }
    actions.append(el('button', { className: 'btn primary', value: 'close', textContent: t('c.close') }));
    form.append(actions);
    dlg.replaceChildren(form);
  }
  root.SettingsUI = {
    open() { build(); if (!dlg.open) dlg.showModal(); },
    relang() { if (dlg && dlg.open) build(); },
    setInstall(fn) { install = typeof fn === 'function' ? fn : null; if (dlg && dlg.open) build(); },
  };
})(window);
```

- [ ] **Step 6: The home screen** (`web/index.html`, `web/picker.js`):
  - Replace the `btnLang` button in `.pk-head` with `<button type="button" class="icon-btn" id="btnApp" data-t-title="c.appSettings" data-t-aria="c.appSettings"></button>` (drop the `i18n-ok` comment that went with the language button).
  - Scripts: add `<script src="app-settings.js"></script>`, `<script src="sound.js"></script>` and `<script src="settings-ui.js"></script>` after `text-common.js`.
  - CSS, after the shared ui.js block, the form rules the panel needs (the game pages have them already) and the panel's own block, which also goes into the four game pages in Tasks 4 to 7:

```css
fieldset { border: 1px solid var(--line); border-radius: 10px; margin: 0 0 12px; padding: 8px 12px 10px; }
legend { font-weight: 600; padding: 0 4px; }
.opt { display: grid; grid-template-columns: 20px 1fr; gap: 4px 8px; margin: 6px 0; font-size: 14px; }
.opt small { grid-column: 2; color: var(--muted); font-size: 12.5px; }
.row { display: flex; gap: 10px; align-items: center; margin: 6px 0; font-size: 14px; flex-wrap: wrap; }
.dlg-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
/* Shared with settings-ui.js (same block in the five pages). */
#dlgApp .lang-row .btn[aria-pressed="true"] { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
#dlgApp input[type="range"] { flex: 1; min-width: 120px; accent-color: var(--accent); }
```

  - `web/picker.js`: remove the `btnLang` text line from `relang` and its click handler; add `$('btnApp').innerHTML = UI.icon('gear'); $('btnApp').addEventListener('click', () => SettingsUI.open());`; `relang` calls `SettingsUI.relang()`; in `setupPwa`, `beforeinstallprompt` calls `SettingsUI.setInstall(installApp)`, `appinstalled` and `installApp` call `SettingsUI.setInstall(null)` (and fix the odd indent of `hideBanner()` there).
  - `web/sw.js`: add `'./app-settings.js', './sound.js', './settings-ui.js'` to the file list.

- [ ] **Step 7: Run the checks**

Run: `node tests/ui.js && node tests/i18n.js && node tests/csp.js`
Expected: all pass. (i18n may report `c.langSwitch` still used by the game pages until Tasks 4 to 7; if so, keep `c.langSwitch` in the table until Task 7 removes the last use and ledger that.)

- [ ] **Step 8: Commit**

```bash
git add web/settings-ui.js web/ui.js web/text-common.js web/index.html web/picker.js web/sw.js tests/ui.js tests/i18n.js
git commit -m "Home screen: an app settings panel for language, sound and play options"
```

### Task 4: Leekha page

**Files:**
- Modify: `web/leekha.html`, `web/leekha.js`, `web/text-leekha.js`

**Interfaces:**
- Consumes: `AppSettings`, `Sound`, `SettingsUI` (Tasks 1 to 3), `UI.icon('rules')`.

- [ ] **Step 1: Header and dialog (`leekha.html`)**
  - Remove the `btnLang` button. Change `btnSettings` to the rules button: `<button type="button" class="icon-btn solo-only" id="btnSettings" data-t-title="c.rules" data-t-aria="c.rules"></button>` and add before it `<button type="button" class="icon-btn" id="btnApp" data-t-title="c.appSettings" data-t-aria="c.appSettings"></button>`.
  - In `#dlgSettings`: the title becomes `data-t="c.rules"`; delete the whole "Play and display" fieldset (speed, autoForced, autoEquiv, stopAtPoints, the change-now hint and the Install button).
  - Scripts: add `app-settings.js`, `sound.js`, `settings-ui.js` after `text-common.js`. CSS: add the two `#dlgApp` lines from Task 3.
- [ ] **Step 2: Texts** (`text-leekha.js`): remove `lk.rulesPlayers`, `lk.playDisplay`, `lk.stopAtPoints`, `lk.stopAtPointsDesc`, `lk.changeNow`.
- [ ] **Step 3: Settings in `leekha.js`**
  - Drop `speed`, `autoForced`, `autoEquiv`, `stopAtPoints` from `S.settings`'s defaults; at the end of `loadSettings` add `for (const k of AppSettings.KEYS) delete S.settings[k]; // play options live in AppSettings now`.
  - Delete `DEVICE_KEYS`; `saveSettings` becomes `try { localStorage.setItem('leekha-settings', JSON.stringify(M.on ? S.solo : S.settings)); } catch (e) {}`; update the comment above it. `startOnline` keeps `S.solo = ...` (the solo rules) and sets only `levels` in the `Object.assign`.
  - `handOver`: `return !M.on && AppSettings.get().stopAtPoints && V.trick.length === 0 && ...`.
  - `maybeAutoPlay`: read `const st = AppSettings.get();` and use `st.autoForced` and `st.autoEquiv`.
  - `speed`: `const speed = () => SPEEDS[AppSettings.get().speed] || SPEEDS.normal;`.
  - `openSettings`: drop the four play option lines; `fillSettingsText` drops the speed select; `wire` drops the `selSpeed`, `chkAutoForced`, `chkAutoEquiv`, `chkStopAtPoints`, `btnLang` and `btnInstall` handlers and adds:

```js
  $('btnApp').onclick = () => SettingsUI.open();
  $('chkFlag').checked = AppSettings.get().flag;
  $('chkFlag').onchange = e => AppSettings.set({ flag: e.target.checked });
  AppSettings.onChange(st => { $('chkFlag').checked = st.flag; maybeAutoPlay(); });
```

  - `relang`: remove the `btnLang` line; add `SettingsUI.relang();`.
  - `boot`: icons add `['btnApp', 'gear']` and `btnSettings` becomes `'rules'`.
  - Install: `installApp` and `appinstalled` call `SettingsUI.setInstall(null)` instead of hiding `btnInstall`; `beforeinstallprompt` calls `SettingsUI.setInstall(installApp)`.
  - `openStats` no longer needs to close `dlgSettings` for the install button; leave the close as is.
- [ ] **Step 4: Sounds in `leekha.js`**
  - `startHand`, right after `await call('start_hand', S.dealer);`: `Sound.newDeal();`. `replayHand` (solo, after restoring the slot): `Sound.newDeal(true);`.
  - `onlineView`: right after `const deal = MPPage.newDeal(...)`, `if (deal) Sound.newDeal(!(M.behind <= 1 && !document.hidden));`.
  - `flyIn`: after `const el = ...`, `if (el) Sound.play('card');`. `sweepTo`: first line `Sound.play('trick');`. (Online both are only called when the view animates, so catching up stays silent.)
  - Turn chime for cards, in `maybeAutoPlay`: replace `if (card < 0) return;` with `if (card < 0) { Sound.turn('p' + V.histLen); return; }`.
  - Turn chime for passing, at the end of `render`: `if (S.phase === 'pass' && (!M.on || !V.passDone || !V.passDone[0])) Sound.turn('pass');`. (Check the online pass phase field when implementing; the chime must not sound once your pass is in.)
  - End of a hand: before each `$('dlgHand').showModal()` that ends a hand (in the solo end-of-hand function and in `onlineHandOver`; not the one that reopens the dialog later): `Sound.end(S.gameOver ? lkResult(S.gameOver) : null);`, online only when `!document.hidden`. Add:

```js
// Your result in a finished game, for its sound: a draw, or whether your side holds a loser.
function lkResult(go) {
  if (go.text.k === 'lk.drawTeams' || go.text.k === 'lk.drawSeats') return 'draw';
  return go.losers.some(s => s === 0 || (team() && s === 2)) ? 'lose' : 'win';
}
```

- [ ] **Step 5: Run the tests**

Run: `node tests/i18n.js && node tests/csp.js && node tests/mp_page.js && node tests/ui.js`
Expected: all pass.
- [ ] **Step 6: Commit**

```bash
git add web/leekha.html web/leekha.js web/text-leekha.js
git commit -m "Leekha: app settings from the shared panel, rules behind their own icon, sounds"
```

### Task 5: Tarneeb page

**Files:**
- Modify: `web/tarneeb.html`, `web/tarneeb.js`, `web/text-tarneeb.js` (only if a key becomes unused)

- [ ] **Step 1: Header and dialog (`tarneeb.html`)**: remove `btnLang`; add `btnApp` (gear, `c.appSettings`) before `btnSettings`; `btnSettings` gets class `solo-only` and `data-t-title`/`data-t-aria` `c.rules`; the dialog title becomes `c.rules`; delete the speed row, `chkAutoForced`, `chkAutoEquiv`, `chkClaimEnd` options and the Install row (and the fieldset or legend that only held them). Add the three scripts after `text-common.js` and the two `#dlgApp` CSS lines.
- [ ] **Step 2: `tarneeb.js` settings**: drop `speed`, `autoForced`, `autoEquiv`, `claimEnd`, `flag` from `S.settings` defaults; end of `loadSettings`: `for (const k of AppSettings.KEYS) delete S.settings[k];`. `S.settings.claimEnd` becomes `AppSettings.get().claimEnd`; `maybeAutoPlay` reads `AppSettings.get()`; `speed()` reads `AppSettings.get().speed`. `openSettings`, `fillSettingsText` and `wire` lose the play option controls and `btnLang`/`btnInstall` handlers; the `chkFlag` lines become the four lines from Task 4 Step 3 (`btnApp`, `chkFlag` from and to `AppSettings`, `onChange`). `relang` drops the `btnLang` line and calls `SettingsUI.relang()`. Icons: `btnApp` gear, `btnSettings` rules. Install through `SettingsUI.setInstall`.
- [ ] **Step 3: `tarneeb.js` sounds**: `Sound.newDeal()` after the deal in `startHand` (so a thrown-in deal's redeal shuffles too); `Sound.newDeal(true)` in replay; online `if (<new deal>) Sound.newDeal(!(M.behind <= 1 && !document.hidden));` where `onlineView` resets the log for a new deal; `Sound.play('card')` in `flyIn` once the slot element exists; `Sound.play('trick')` first in `sweepTo`; in `maybeAutoPlay` `if (card < 0) { Sound.turn('p' + (V.tricksDone * 4 + V.trick.length)); return; }`; at the end of `render`: `if (V && V.phase === 0 && V.bidTurn === 0) Sound.turn('b' + V.bids.join(','));` and `if (V && V.phase === 1 && <you choose trumps>) Sound.turn('trump');` (use the same condition the page uses to show the trump panel); before the hand dialog opens at a hand's end (solo and online, online only when `!document.hidden`): `Sound.end(S.gameOver ? (S.gameOver.winner === 0 ? 'win' : 'lose') : null);`.
- [ ] **Step 4: Run the tests**: `node tests/i18n.js && node tests/csp.js && node tests/mp_page.js` — all pass.
- [ ] **Step 5: Commit**: `git commit -m "Tarneeb: app settings from the shared panel, rules behind their own icon, sounds"`.

### Task 6: 400 page

**Files:**
- Modify: `web/four-hundred.html`, `web/four-hundred.js`

- [ ] **Step 1: Header and dialog (`four-hundred.html`)**: remove `btnLang`; add `btnApp` (gear, `c.appSettings`) before `btnSettings`; `btnSettings` gets class `solo-only` and `c.rules` title and label; dialog title `c.rules`; delete the speed row, `chkAutoForced`, `chkAutoEquiv`, `chkClaimEnd` and the Install row. Add the three scripts after `text-common.js` and the two `#dlgApp` CSS lines.
- [ ] **Step 2: `four-hundred.js` settings**: drop `speed`, `autoForced`, `autoEquiv`, `claimEnd`, `flag` from `S.settings` defaults; end of `loadSettings`: `for (const k of AppSettings.KEYS) delete S.settings[k];`. `S.settings.claimEnd` becomes `AppSettings.get().claimEnd`; `maybeAutoPlay` reads `AppSettings.get()`; `speed()` reads `AppSettings.get().speed`. `openSettings`, `fillSettingsText` and `wire` lose the play option controls and the `btnLang`/`btnInstall` handlers; `chkFlag` and `btnApp` wiring as in Task 4 Step 3. `relang` drops `btnLang` and calls `SettingsUI.relang()`. Icons: `btnApp` gear, `btnSettings` rules. Install through `SettingsUI.setInstall`.
- [ ] **Step 3: `four-hundred.js` sounds**: `Sound.newDeal()` after the deal in `startHand` (a thrown-in deal redeals through it); `Sound.newDeal(true)` in replay; online, inside the `if (MPPage.newDeal(...))` block, `Sound.newDeal(!(M.behind <= 1 && !document.hidden));`; `Sound.play('card')` in `flyIn` once the slot element exists; `Sound.play('trick')` first in `sweepTo`; in `maybeAutoPlay` `if (card < 0) { Sound.turn('p' + (V.tricksDone * 4 + V.trick.length)); return; }`; at the end of `render`: `if (V && V.phase === 0 && V.bidTurn === 0) Sound.turn('b' + V.bids.join(','));`; before the hand dialog opens at a hand's end (solo, and online when `!document.hidden`): `Sound.end(S.gameOver ? (S.gameOver.winner === 0 ? 'win' : 'lose') : null);`.
- [ ] **Step 4: Run the tests**: `node tests/i18n.js && node tests/csp.js && node tests/mp_page.js` — all pass.
- [ ] **Step 5: Commit**: `git commit -m "400: app settings from the shared panel, rules behind their own icon, sounds"`.

### Task 7: Trex page

**Files:**
- Modify: `web/trex.html`, `web/trex.js`, `web/text-trex.js`, `web/text-common.js` (drop `c.langSwitch` if Task 3 kept it)

- [ ] **Step 1: Header and dialog (`trex.html`)**: remove `btnLang`; add `btnApp` (gear) before `btnSettings`; `btnSettings` gets class `solo-only` and `c.rules`; dialog title `c.rules`; delete the speed row, `chkAutoForced`, `chkAutoEquiv`, `chkClaimEnd` and the Install row (keep `chkRedeal2`, a rule). Add the three scripts after `text-common.js` and the two `#dlgApp` CSS lines.
- [ ] **Step 2: Texts**: remove `tx.claimEnd` and `tx.claimEndDesc` from `text-trex.js` (the panel uses `c.claimEnd`).
- [ ] **Step 3: `trex.js` settings**: drop `speed`, `autoForced`, `autoEquiv`, `claimEnd`, `flag` from `S.settings` defaults (keep `redeal2`); end of `loadSettings`: `for (const k of AppSettings.KEYS) delete S.settings[k];`. `S.settings.claimEnd` becomes `AppSettings.get().claimEnd`; `maybeAutoPlay` reads `AppSettings.get()`; `speed()` reads `AppSettings.get().speed`. `openSettings`, `fillSettingsText` and `wire` lose the play option controls and the `btnLang`/`btnInstall` handlers; `chkFlag` and `btnApp` wiring as in Task 4 Step 3. `relang` drops `btnLang` and calls `SettingsUI.relang()`. Icons: `btnApp` gear, `btnSettings` rules. Install through `SettingsUI.setInstall`.
- [ ] **Step 4: `trex.js` sounds**:
  - `Sound.newDeal()` where a deal is dealt (after `start_deal`, including the redeal of phase 5); `Sound.newDeal(true)` in replay; online, inside `if (MPPage.newDeal(...))`, `Sound.newDeal(!(M.behind <= 1 && !document.hidden));`.
  - `flyIn(seat, from, boardCard)`: `if (el) Sound.play('card');` after `el` is found (covers layout cards); `sweepTo`: `Sound.play('trick');` first.
  - Knock: in `runBots` after each `await call('pass_turn');` (yours and the bots'): `Sound.play('knock');`. Online, in `onlineView`, for each event whose `move.pass !== undefined`, when the view animates: `Sound.play('knock');` (once per view is enough).
  - Turn: in `maybeAutoPlay` `if (card < 0) { Sound.turn('p' + V.histLen); return; }` (use the history length field the page has; with no playable layout card `maybeAutoPlay` returns before this, so a forced pass never chimes); at the end of `render`: `const k = coachKind(); if (k === 'contract' || k === 'double') Sound.turn(k);` and online the same with the page's online test for your contract or double decision.
  - End of a deal: before the deal dialog opens at a deal's end (solo, and online when `!document.hidden`): `Sound.end(S.gameOver ? ({ win: 'win', loss: 'lose', draw: 'draw' })[S.gameOver.result] : null);`.
- [ ] **Step 5: Run the tests**: `node tests/i18n.js && node tests/csp.js && node tests/mp_page.js && node tests/trex_rules.js` — all pass.
- [ ] **Step 6: Commit**: `git commit -m "Trex: app settings from the shared panel, rules behind their own icon, sounds and the layout knock"`.

### Task 8: Docs, full check, browser pass, deploy

**Files:**
- Modify: `CLAUDE.md`

- [ ] **Step 1: CLAUDE.md**: in Repository layout add `app-settings.js`, `sound.js`, `settings-ui.js`; replace the per-game play option and language button descriptions (header icons, `autoForced`, speed, `claimEnd`, `flag`, `stopAtPoints`, the settings keys, the language button) with the app settings panel; add a short Sound section; add the two new tests to the Tests list.
- [ ] **Step 2: Build and run every test**

Run: `sh scripts/build.sh && for f in tests/*.js; do case $f in *trex_match.js|*tournament*) continue;; esac; node $f > /tmp/out.txt 2>&1 || { echo "FAILED $f"; tail -5 /tmp/out.txt; }; done` (the test list in CLAUDE.md, skipping only the slow match scripts)
Expected: no `FAILED` line.
- [ ] **Step 3: Browser pass** (local server `python3 -m http.server 8000 --bind 127.0.0.1 --directory web`, unregister old service workers first): the panel from the home screen and from each game, in English and Arabic and at phone width; a setting changed in one tab reaches another; each game plays solo with the shuffle, card, trick, turn and hand-end sounds called (check with a console wrapper around `Sound.play`), Trex knocks on a layout pass; a forced card with Play forced cards on gives no chime; the rules icon opens the trimmed dialog; old `leekha-settings` play fields are not written back.
- [ ] **Step 4: Commit and deploy**: commit CLAUDE.md; the server is unchanged (no protocol change), so push `main` and watch the Pages workflow; then check the live site serves `sound.js` and the new `sw.js` version.
