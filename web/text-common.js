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
