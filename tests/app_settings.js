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
