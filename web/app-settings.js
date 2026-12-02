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
