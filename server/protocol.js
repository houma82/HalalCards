'use strict';
// Every message a client sends is checked here, strictly, before the Room looks at it.
const { TOKEN_RE } = require('./ids.js');

const VERSION = 8; // raise when pages and server stop understanding each other (2: ping, 3: two players to play, 4: Tarneeb's early end, 5: Trex's shown 2s and played doubles, 6: Ready, Kick, people, wait and auto, 7: Leekha's Expert bots, 8: Leekha's early ends)
// roomPerMinute counts every connection's messages together: a whole game played by instant test players peaks
// near 72 a minute, people play slower, and each 20 incoming messages cost one of the free plan's 100,000 daily requests.
const LIMITS = { bytes: 2048, perSecond: 10, closeAbove: 30, connections: 8, name: 16, roomPerMinute: 120 };
const TIMERS = [0, 30, 60, 120];
// Every level any game knows; a game module's `levels` lists its own (BASE_LEVELS when it has none), and the Room checks it.
const LEVELS = ['easy', 'normal', 'hard', 'expert'];
const BASE_LEVELS = ['easy', 'normal', 'hard'];
const ORIGINS = ['https://houma82.github.io'];
const DEV_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

// Pages served from this computer are allowed only by a local server (wrangler dev --var DEV:1).
const allowedOrigin = (o, dev) => typeof o === 'string' && (ORIGINS.includes(o) || (dev === true && DEV_ORIGIN.test(o)));
const isInt = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
const plain = x => x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype;
const only = (o, keys) => Object.keys(o).every(k => keys.includes(k));
const bot = b => b === null || (plain(b) && only(b, ['level', 'style']) && LEVELS.includes(b.level) && isInt(b.style, 0, 4));
const moveValue = v => isInt(v, 0, 51) || (Array.isArray(v) && v.length <= 3 && v.every(x => isInt(x, 0, 51)));

const SHAPES = {
  hello: o => only(o, ['t', 'v', 'name', 'token']) && isInt(o.v, 0, 1e9) && typeof o.name === 'string' &&
    (o.token === undefined || (typeof o.token === 'string' && TOKEN_RE.test(o.token))),
  sit: o => only(o, ['t', 'seat']) && isInt(o.seat, 0, 3),
  stand: o => only(o, ['t']),
  setup: o => only(o, ['t', 'rules', 'bots', 'timer']) && plain(o.rules) && Array.isArray(o.bots) && o.bots.length === 4 &&
    o.bots.every(bot) && TIMERS.includes(o.timer),
  start: o => only(o, ['t']),
  move: o => only(o, ['t', 'm']) && plain(o.m) && Object.keys(o.m).length <= 4 && Object.values(o.m).every(moveValue),
  next: o => only(o, ['t']),
  rematch: o => only(o, ['t']),
  admit: o => only(o, ['t', 'id', 'seat']) && isInt(o.id, 1, 1e9) && isInt(o.seat, 0, 3),
  refuse: o => only(o, ['t', 'id']) && isInt(o.id, 1, 1e9),
  ready: o => only(o, ['t', 'on']) && typeof o.on === 'boolean',
  kick: o => only(o, ['t', 'id']) && isInt(o.id, 1, 1e9),
  leave: o => only(o, ['t']),
  ping: o => only(o, ['t']),
};

function parseClient(text) {
  if (typeof text !== 'string' || text.length > LIMITS.bytes || new TextEncoder().encode(text).length > LIMITS.bytes) return null;
  let o;
  try { o = JSON.parse(text); } catch (e) { return null; }
  if (!plain(o) || typeof o.t !== 'string' || !Object.hasOwn(SHAPES, o.t)) return null;
  return SHAPES[o.t](o) ? o : null;
}

// The first value in each of the game's lists is its default.
function checkRules(schema, rules) {
  if (!plain(rules) || !Object.keys(rules).every(k => Object.hasOwn(schema, k))) return null;
  const r = {};
  for (const k of Object.keys(schema)) {
    if (!Object.hasOwn(rules, k)) r[k] = schema[k][0];
    else if (schema[k].includes(rules[k])) r[k] = rules[k];
    else return null;
  }
  return r;
}

// Control characters, zero-width marks and bidi embeddings, overrides and isolates could hide or reorder the text
// around a name; markup characters are dropped too, so a name is safe even where a page builds HTML.
const STRIP = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff<>&"'`]/g;
function cleanName(s) {
  if (typeof s !== 'string' || s.length > 200 || !s.isWellFormed()) return null;
  const t = s.normalize('NFC').replace(/\s+/g, ' ').replace(STRIP, '').replace(/ {2,}/g, ' ').trim();
  return Array.from(t).slice(0, LIMITS.name).join('').trim() || null;
}

module.exports = { VERSION, LIMITS, TIMERS, LEVELS, BASE_LEVELS, allowedOrigin, parseClient, checkRules, cleanName };
