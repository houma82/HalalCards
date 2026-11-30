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
  ok(I.t('x.hello', { name: 'A' }) === 'Hello A', 'duplicate does not replace the first text');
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
