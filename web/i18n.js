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
  const numeric = v => typeof v === 'number' || (typeof v === 'string' && /^≈?[-+−±]?\d[\d.,:/%]*$/.test(v));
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
      if (k in tables) { dups.push(k); console.error('i18n: duplicate key', k); continue; }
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
  // Online play: other players' names by seat as the page shows them (seat 0 is always you). Markup characters
  // are dropped again here, whoever calls it. A named seat uses the base form, since the player's gender is unknown.
  let names = [null, null, null, null];
  const clean = v => (typeof v === 'string' ? v.replace(/[<>&"'`]/g, '').trim() : '');
  // A seat played by the computer is { bot: n }, n its room seat, so every player sees the same bot name for it.
  const entry = v => (v && typeof v === 'object' && Number.isInteger(v.bot) && v.bot >= 0 && v.bot <= 3 ? { bot: v.bot } : clean(v) || null);
  I.setNames = function (list) {
    names = [0, 1, 2, 3].map(s => (s > 0 && Array.isArray(list) ? entry(list[s]) : null));
  };
  // A player's name inside a sentence, isolated so a name in the other script does not reorder it.
  I.isolate = s => '\u2068' + s + '\u2069';
  I.seatName = s => (!names[s] ? I.t('c.seat' + s) : typeof names[s] === 'object' ? I.t('c.bot' + names[s].bot) : I.isolate(names[s]));
  I.tSeat = function (key, seat, params) {
    const n = names[seat], form = !n ? FORMS[seat] : typeof n === 'object' && n.bot === 2 ? 'f' : 'm';
    const k = tables[key + '.' + form] ? key + '.' + form : key;
    const p = { who: I.seatName(seat), ...params };
    return params && 'n' in params ? I.tn(k, params.n, p) : I.t(k, p);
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
  I._reset = () => { tables = {}; lang = 'en'; I.onChange = null; names = [null, null, null, null]; };

  if (typeof module !== 'undefined' && module.exports) module.exports = I;
  else root.I18n = I;
})(typeof window !== 'undefined' ? window : globalThis);
