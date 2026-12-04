// Online play: everything that needs no page. The server address, the strict reader for server messages,
// names and room codes, the rejoin tokens and the connection. Loaded by the pages (global MP) and the Node tests.
(function (root) {
  'use strict';
  const LIVE = 'https://halalcards-rooms.houma.workers.dev';
  const LOCAL = 'http://127.0.0.1:8787'; // wrangler dev, for pages served from this computer
  const VERSION = 8; // server/protocol.js
  const CODE_RE = /^[BCDFGHJKLMNPQRSTVWXZ]{5}$/;
  const TOKEN_RE = /^[0-9a-f]{32}$/;
  const PING_MS = 25000, SILENT_MS = 60000, BACKOFF = [1000, 2000, 4000, 8000, 15000], MAX_TEXT = 65536;
  const GAMES = { tarneeb: 'tarneeb.html', 400: 'four-hundred.html', leekha: 'leekha.html', trex: 'trex.html' };
  const ONLINE = ['tarneeb', '400', 'leekha', 'trex'];
  const LEVELS = ['easy', 'normal', 'hard', 'expert'], BASE_LEVELS = ['easy', 'normal', 'hard'], TIMERS = [0, 30, 60, 120], PHASES = ['lobby', 'hand', 'handOver', 'gameOver'];
  // Every text key the server sends; anything else is dropped.
  const WAITS = [null, 'pass', 'double', 'next', 'rematch', 'hold']; // why the table waits, as views say
  const KEYS = ['mp.admitted', 'mp.alone', 'mp.back', 'mp.badMessage', 'mp.badName', 'mp.botFor', 'mp.dropped', 'mp.ended', 'mp.endedAlone', 'mp.hostOnly',
    'mp.illegal', 'mp.kicked', 'mp.left', 'mp.needTwo', 'mp.newHost', 'mp.notNow', 'mp.notReady', 'mp.notYourTurn', 'mp.otherDevice', 'mp.redeal2', 'mp.refused', 'mp.roomFull',
    'mp.seatTaken', 'mp.sitFirst', 'mp.thrown', 'mp.tooFast', 'mp.update', 'mp.waitHost'];
  // Answers after which retrying cannot help.
  const FATAL = new Set(['mp.update', 'mp.refused', 'mp.roomFull', 'mp.otherDevice', 'mp.ended', 'mp.endedAlone', 'mp.badName', 'mp.kicked']);

  const serverFor = host => (host === 'localhost' || host === '127.0.0.1' ? LOCAL : LIVE);
  const normCode = s => {
    if (typeof s !== 'string') return null;
    const c = s.replace(/[\s-]/g, '').toUpperCase();
    return CODE_RE.test(c) ? c : null;
  };
  // The same cleaning as server/protocol.js cleanName.
  const STRIP = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿<>&"'`]/g;
  // isWellFormed is missing before iOS 16.4 and Chrome 111; the pattern finds a lone surrogate instead.
  const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const wellFormed = s => (typeof s.isWellFormed === 'function' ? s.isWellFormed() : !LONE.test(s));
  function cleanName(s) {
    if (typeof s !== 'string' || s.length > 200 || !wellFormed(s)) return null;
    const t = s.normalize('NFC').replace(/\s+/g, ' ').replace(STRIP, '').replace(/ {2,}/g, ' ').trim();
    return Array.from(t).slice(0, 16).join('').trim() || null;
  }

  // ---- the reader ----
  const isInt = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
  const plain = x => x !== null && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype;
  const shape = (o, req, opt = []) => plain(o) && req.every(k => Object.hasOwn(o, k)) && Object.keys(o).every(k => req.includes(k) || opt.includes(k));
  const ints = (a, lo, hi, min, max) => Array.isArray(a) && a.length >= min && a.length <= max && a.every(x => isInt(x, lo, hi));
  const cards = (a, max) => ints(a, 0, 51, 0, max) && new Set(a).size === a.length;
  const bool = x => typeof x === 'boolean';
  const seat = x => isInt(x, -1, 3);
  const bot = b => shape(b, ['level', 'style']) && LEVELS.includes(b.level) && isInt(b.style, 0, 4);
  const score = x => isInt(x, -100000, 100000);

  const deal = d => Array.isArray(d) && d.length === 4 && d.every(h => cards(h, 13) && h.length === 13) && new Set(d.flat()).size === 52;
  const TARNEEB = {
    view: V => shape(V, ['phase', 'turn', 'bidTurn', 'leader', 'tricksDone', 'dealer', 'contract', 'bids', 'teamTricks', 'trick', 'counts',
      'lastTrick', 'lastLeader', 'hand', 'legal', 'legalBids', 'claimer']) &&
      isInt(V.phase, 0, 4) && [V.turn, V.bidTurn, V.leader, V.dealer, V.lastLeader, V.claimer].every(seat) && isInt(V.tricksDone, 0, 13) &&
      shape(V.contract, ['bidder', 'bid', 'trump']) && seat(V.contract.bidder) && isInt(V.contract.bid, 0, 13) && isInt(V.contract.trump, -1, 3) &&
      ints(V.bids, -1, 13, 4, 4) && ints(V.teamTricks, 0, 13, 2, 2) && cards(V.trick, 4) && ints(V.counts, 0, 13, 4, 4) &&
      ints(V.lastTrick, -1, 51, 4, 4) && cards(V.hand, 13) && cards(V.legal, 13) && ints(V.legalBids, 0, 55, 0, 29),
    move: m => (shape(m, ['bid'], ['suit']) && (m.bid === 0 || isInt(m.bid, 7, 13)) && (m.suit === undefined || isInt(m.suit, 0, 3))) ||
      (shape(m, ['trump']) && isInt(m.trump, 0, 3)) || (shape(m, ['play']) && isInt(m.play, 0, 51)),
    record: r => shape(r, ['dealer', 'dealt', 'bids', 'suits', 'play', 'contract', 'delta', 'kaboot', 'endedAt', 'claimer', 'claimAt']) && isInt(r.dealer, 0, 3) &&
      deal(r.dealt) &&
      Array.isArray(r.bids) && r.bids.length <= 40 && r.bids.every(b => ints(b, -1, 14, 3, 3) && isInt(b[0], 0, 3)) &&
      ints(r.suits, -1, 3, 0, 40) && cards(r.play, 52) && shape(r.contract, ['bidder', 'bid', 'trump']) && seat(r.contract.bidder) &&
      isInt(r.contract.bid, 0, 13) && isInt(r.contract.trump, -1, 3) && ints(r.delta, -100, 100, 2, 2) && isInt(r.kaboot, -1, 1) && isInt(r.endedAt, 1, 13) &&
      seat(r.claimer) && isInt(r.claimAt, 1, 13) && (r.claimer >= 0) === (r.claimAt <= 11),
    scores: s => Array.isArray(s) && s.length === 2 && s.every(score),
    over: o => o === null || (shape(o, ['winner']) && isInt(o.winner, 0, 1)),
  };
  const FOUR = {
    view: V => shape(V, ['phase', 'turn', 'bidTurn', 'leader', 'tricksDone', 'dealer', 'bids', 'tricks', 'trick', 'counts', 'lastTrick',
      'lastLeader', 'hand', 'legal', 'legalBids']) &&
      [0, 2, 3, 4].includes(V.phase) && [V.turn, V.bidTurn, V.leader, V.dealer, V.lastLeader].every(seat) && isInt(V.tricksDone, 0, 13) &&
      ints(V.bids, 0, 13, 4, 4) && ints(V.tricks, 0, 13, 4, 4) && cards(V.trick, 4) && ints(V.counts, 0, 13, 4, 4) &&
      ints(V.lastTrick, -1, 51, 4, 4) && cards(V.hand, 13) && cards(V.legal, 13) && ints(V.legalBids, 2, 13, 0, 12),
    move: m => (shape(m, ['bid']) && isInt(m.bid, 2, 13)) || (shape(m, ['play']) && isInt(m.play, 0, 51)),
    record: r => shape(r, ['dealer', 'dealt', 'bids', 'play', 'tricks', 'delta', 'made13', 'claimer', 'claimAt']) && isInt(r.dealer, 0, 3) && deal(r.dealt) &&
      Array.isArray(r.bids) && r.bids.length === 4 && r.bids.every(b => ints(b, 0, 13, 3, 3) && isInt(b[0], 0, 3) && isInt(b[1], 2, 13)) &&
      cards(r.play, 52) && ints(r.tricks, 0, 13, 4, 4) && ints(r.delta, -100, 100, 4, 4) && isInt(r.made13, -1, 1) &&
      seat(r.claimer) && isInt(r.claimAt, 1, 13) && (r.claimer >= 0) === (r.claimAt <= 11),
    scores: s => Array.isArray(s) && s.length === 4 && s.every(score),
    over: o => o === null || (shape(o, ['winner']) && isInt(o.winner, 0, 1)),
  };
  const LK_PHASES = ['pass', 'play', 'handOver'];
  const three = a => cards(a, 3) && (a.length === 0 || a.length === 3);
  const LEEKHA = {
    view: V => shape(V, ['phase', 'turn', 'leader', 'tricksDone', 'dealer', 'trick', 'counts', 'points', 'lastTrick', 'lastLeader',
      'passDone', 'passed', 'received', 'hand', 'legal']) &&
      LK_PHASES.includes(V.phase) && [V.turn, V.leader, V.dealer, V.lastLeader].every(seat) && isInt(V.tricksDone, 0, 13) &&
      cards(V.trick, 4) && ints(V.counts, 0, 13, 4, 4) && ints(V.points, 0, 36, 4, 4) && ints(V.lastTrick, -1, 51, 4, 4) &&
      Array.isArray(V.passDone) && V.passDone.length === 4 && V.passDone.every(bool) && three(V.passed) && three(V.received) &&
      cards(V.hand, 13) && cards(V.legal, 13),
    // Another player's pass is only { pass: true }; your own comes back with its cards.
    move: m => (shape(m, ['pass']) && (m.pass === true || (cards(m.pass, 3) && m.pass.length === 3))) || (shape(m, ['play']) && isInt(m.play, 0, 51)),
    // end: null, or why the room ended the hand early ('points' or 'claim') after endedAt tricks.
    record: r => shape(r, ['dealer', 'leader', 'passes', 'dealt', 'play', 'points', 'qsTaker', 'end', 'endedAt', 'claimer']) && isInt(r.dealer, 0, 3) && isInt(r.leader, 0, 3) &&
      Array.isArray(r.passes) && r.passes.length === 4 && r.passes.every(p => cards(p, 3) && p.length === 3) && deal(r.dealt) &&
      cards(r.play, 52) && ints(r.points, 0, 36, 4, 4) && seat(r.qsTaker) &&
      [null, 'points', 'claim'].includes(r.end) && isInt(r.endedAt, 1, 13) && seat(r.claimer) && (r.end === 'claim') === (r.claimer >= 0),
    scores: s => Array.isArray(s) && s.length === 4 && s.every(score),
    // Individual games name no winner; a team draw names -1.
    over: o => o === null || (shape(o, ['losers'], ['winner']) && ints(o.losers, 0, 3, 1, 4) && new Set(o.losers).size === o.losers.length &&
      (o.winner === undefined || isInt(o.winner, -1, 1))),
  };
  const TX_PHASES = ['choose', 'double', 'play', 'handOver', 'thrown'];
  const DCARDS = [50, 10, 23, 36, 49]; // the king of hearts and the four queens
  const pts = x => isInt(x, -5000, 5000);
  const distinct = a => new Set(a).size === a.length;
  const TREX = {
    view: V => shape(V, ['phase', 'turn', 'owner', 'contract', 'leader', 'tricksDone', 'trick', 'counts', 'points', 'lastTrick', 'lastLeader',
      'layout', 'out', 'shown', 'doubled', 'dblGone', 'dblDone', 'myDouble', 'doublable', 'open', 'used', 'results', 'kingdom', 'dealsDone', 'deals', 'hand', 'legal']) &&
      TX_PHASES.includes(V.phase) && [V.turn, V.leader, V.lastLeader].every(seat) && isInt(V.owner, 0, 3) && isInt(V.contract, -1, 5) &&
      isInt(V.tricksDone, 0, 13) && cards(V.trick, 4) && ints(V.counts, 0, 13, 4, 4) && Array.isArray(V.points) && V.points.length === 4 &&
      V.points.every(pts) && ints(V.lastTrick, -1, 51, 4, 4) && ints(V.layout, -1, 12, 8, 8) && ints(V.out, 0, 3, 0, 4) && distinct(V.out) &&
      ints(V.shown, 0, 51, 0, 8) && V.shown.length % 2 === 0 && V.shown.every((x, i) => (i % 2 ? x <= 3 : x % 13 === 0)) &&
      distinct(V.shown.filter((x, i) => i % 2 === 0)) &&
      ints(V.doubled, 0, 51, 0, 10) && V.doubled.length % 2 === 0 && V.doubled.every((x, i) => (i % 2 ? x <= 3 : DCARDS.includes(x))) &&
      ints(V.dblGone, 0, 51, 0, 5) && distinct(V.dblGone) && V.dblGone.every(c => V.doubled.some((x, i) => i % 2 === 0 && x === c)) &&
      Array.isArray(V.dblDone) && V.dblDone.length === 4 && V.dblDone.every(bool) && isInt(V.myDouble, -1, 31) && isInt(V.doublable, 0, 31) &&
      isInt(V.open, 0, 63) && ints(V.used, 0, 63, 4, 4) &&
      Array.isArray(V.results) && V.results.length <= 20 && V.results.every(r => Array.isArray(r) && r.length === 6 && isInt(r[0], 0, 3) && isInt(r[1], 0, 5) && r.slice(2).every(pts)) &&
      isInt(V.kingdom, 0, 4) && isInt(V.dealsDone, 0, 20) && [8, 20].includes(V.deals) && cards(V.hand, 13) && cards(V.legal, 13),
    // Only your own double comes as an event; another player's shows at the reveal.
    move: m => (shape(m, ['contract']) && isInt(m.contract, 0, 5)) || (shape(m, ['double']) && isInt(m.double, 0, 31)) ||
      (shape(m, ['play']) && isInt(m.play, 0, 51)) || (shape(m, ['pass']) && m.pass === 0),
    record: r => shape(r, ['owner', 'contract', 'doubles', 'dealt', 'play', 'points', 'delta', 'claimer', 'claimAt']) && isInt(r.owner, 0, 3) && isInt(r.contract, 0, 5) &&
      Array.isArray(r.doubles) && r.doubles.length <= 5 && r.doubles.every(d => ints(d, 0, 51, 2, 2) && DCARDS.includes(d[0]) && d[1] <= 3) &&
      distinct(r.doubles.map(d => d[0])) && deal(r.dealt) && ints(r.play, 0, 52, 0, 256) && distinct(r.play.filter(c => c < 52)) &&
      Array.isArray(r.points) && r.points.length === 4 && r.points.every(pts) && Array.isArray(r.delta) && r.delta.length === 4 && r.delta.every(pts) &&
      seat(r.claimer) && isInt(r.claimAt, 1, 13) && (r.claimer >= 0) === (r.claimAt <= 11),
    scores: s => Array.isArray(s) && s.length === 4 && s.every(score),
    // Every seat on the top total; all four is a draw.
    over: o => o === null || (shape(o, ['winners']) && ints(o.winners, 0, 3, 1, 4) && distinct(o.winners)),
  };
  const GAME_CHECKS = { tarneeb: TARNEEB, 400: FOUR, leekha: LEEKHA, trex: TREX };

  // Returns a cleaned name, or undefined when the value is not a usable name.
  const nameOf = s => (typeof s === 'string' ? cleanName(s) || undefined : undefined);

  function read(text, game) {
    if (typeof text !== 'string' || text.length > MAX_TEXT) return null;
    let m;
    try { m = JSON.parse(text); } catch (e) { return null; }
    if (!plain(m) || typeof m.t !== 'string') return null;
    const G = Object.hasOwn(GAME_CHECKS, game) ? GAME_CHECKS[game] : null;
    switch (m.t) {
      case 'pong': return shape(m, ['t']) ? m : null;
      case 'welcome': return shape(m, ['t', 'you', 'token', 'host']) && isInt(m.you, 1, 1e9) && typeof m.token === 'string' && TOKEN_RE.test(m.token) && bool(m.host) ? m : null;
      case 'lobby': {
        if (!shape(m, ['t', 'game', 'seats', 'rules', 'bots', 'timer', 'host', 'phase', 'waiting', 'scores', 'seated', 'hand', 'people']) || m.game !== game) return null;
        if (!Array.isArray(m.seats) || m.seats.length !== 4 || !Array.isArray(m.bots) || m.bots.length !== 4 || !m.bots.every(bot)) return null;
        const seats = [];
        for (const s of m.seats) {
          if (!shape(s, ['name', 'bot', 'connected', 'host', 'ready', 'abs', 'id']) || !bool(s.connected) || !bool(s.host) || !(s.bot === null || bot(s.bot)) ||
            !bool(s.ready) || !isInt(s.abs, 0, 3) || !(s.id === null || isInt(s.id, 1, 1e9))) return null;
          const name = s.name === null ? null : nameOf(s.name);
          if (name === undefined) return null;
          seats.push({ ...s, name });
        }
        if (new Set(seats.map(s => s.abs)).size !== 4 || !Array.isArray(m.people) || m.people.length > 8) return null;
        const people = [];
        for (const q of m.people) {
          if (!shape(q, ['id', 'name', 'waiting']) || !isInt(q.id, 1, 1e9) || !bool(q.waiting)) return null;
          const name = nameOf(q.name);
          if (!name) return null;
          people.push({ id: q.id, name, waiting: q.waiting });
        }
        if (!plain(m.rules) || Object.keys(m.rules).length > 12 || !Object.values(m.rules).every(v => bool(v) || isInt(v, -1000, 1000))) return null;
        if (!TIMERS.includes(m.timer) || !bool(m.host) || !PHASES.includes(m.phase) || !bool(m.waiting) || !bool(m.seated) || !isInt(m.hand, 0, 1e6)) return null;
        if (!(m.scores === null || (G && G.scores(m.scores)))) return null;
        return { ...m, seats, people };
      }
      case 'view': {
        if (!G || !shape(m, ['t', 'V']) || !plain(m.V) || !WAITS.includes(m.V.wait) || !isInt(m.V.auto, -1, 51)) return null;
        const { wait, auto, ...rest } = m.V;
        return G.view(rest) ? m : null;
      }
      case 'event': return G && shape(m, ['t', 'seat', 'move']) && isInt(m.seat, 0, 3) && G.move(m.move) ? m : null;
      case 'handOver': return G && shape(m, ['t', 'record', 'scores', 'over']) && G.record(m.record) && G.scores(m.scores) && G.over(m.over) ? m : null;
      case 'asks': {
        if (!shape(m, ['t', 'list']) || !Array.isArray(m.list) || m.list.length > 8) return null;
        const list = [];
        for (const a of m.list) {
          if (!shape(a, ['id', 'name', 'seats']) || !isInt(a.id, 1, 1e9) || !ints(a.seats, 0, 3, 0, 4)) return null;
          const name = nameOf(a.name);
          if (!name) return null;
          list.push({ id: a.id, name, seats: a.seats.slice() });
        }
        return { t: 'asks', list };
      }
      case 'notice': case 'error': {
        if (!shape(m, ['t', 'k', 'p']) || !KEYS.includes(m.k) || !shape(m.p, [], ['name', 'seat'])) return null;
        const p = {};
        if (m.p.name !== undefined) { p.name = nameOf(m.p.name); if (!p.name) return null; }
        if (m.p.seat !== undefined) { if (!seat(m.p.seat)) return null; p.seat = m.p.seat; }
        return { t: m.t, k: m.k, p };
      }
      default: return null;
    }
  }

  // ---- storage (bad or blocked storage reads as empty) ----
  function loadName(st) { try { return cleanName(st.getItem('mp-name') || '') || ''; } catch (e) { return ''; } }
  function saveName(st, name) { try { st.setItem('mp-name', name); } catch (e) {} }
  function tokens(st) {
    try { const o = JSON.parse(st.getItem('mp-tokens') || '{}'); return plain(o) ? o : {}; } catch (e) { return {}; }
  }
  function loadToken(st, code) {
    const t = tokens(st)[code];
    return typeof t === 'string' && TOKEN_RE.test(t) ? t : null;
  }
  function saveToken(st, code, token) {
    const o = tokens(st);
    delete o[code];
    o[code] = token;
    const keys = Object.keys(o);
    for (const k of keys.slice(0, Math.max(0, keys.length - 5))) delete o[k];
    try { st.setItem('mp-tokens', JSON.stringify(o)); } catch (e) {}
  }

  // ---- rooms over HTTP: plain requests with no headers or body, so browsers send no preflight ----
  async function createRoom(game, { fetch, server }) {
    try {
      const r = await fetch(`${server}/new/${game}`, { method: 'POST' });
      if (r.status === 429) return { err: 'mp.tooMany' };
      const b = r.ok ? await r.json() : null;
      return b && normCode(b.code) === b.code ? { code: b.code } : { err: 'mp.offline' };
    } catch (e) { return { err: 'mp.offline' }; }
  }
  async function lookup(code, { fetch, server }) {
    if (!normCode(code)) return { err: 'mp.noRoom' };
    try {
      const r = await fetch(`${server}/room/${code}`);
      if (r.status === 404) return { err: 'mp.noRoom' };
      if (r.status === 429) return { err: 'mp.tooMany' };
      const b = r.ok ? await r.json() : null;
      return b && Object.hasOwn(GAMES, b.game) ? { game: b.game } : { err: 'mp.offline' };
    } catch (e) { return { err: 'mp.offline' }; }
  }

  // ---- the connection ----
  // Says hello (with the saved token when there is one), pings every 25 seconds, gives up on a socket that has
  // been silent for a minute (a sleeping phone leaves it half open), and reconnects with backoff. After every
  // third failed try in a row it asks whether the room still exists, and stops if not.
  class Connection {
    constructor(o) {
      Object.assign(this, o);
      this.ws = null; this.stopped = false; this.fails = 0; this.timer = { ping: null, silent: null, retry: null };
    }
    start() { this.open(); }
    clear(name) { if (this.timer[name] !== null) { this.timers.clear(this.timer[name]); this.timer[name] = null; } }
    open() {
      if (this.stopped) return;
      this.clear('retry');
      this.state(this.fails ? 'reconnecting' : 'connecting');
      this.drop(); // never two sockets: a late event on an old one would be taken for this one
      let ws;
      try { ws = new this.WebSocket(this.server.replace(/^http/, 'ws') + '/room/' + this.code); } catch (e) { return this.lost(); }
      this.ws = ws;
      this.heard(); // a connect that stalls (a new network that drops it) is given up like a silent socket
      ws.onopen = () => {
        if (this.ws !== ws) return;
        const token = loadToken(this.storage, this.code);
        this.raw({ t: 'hello', v: VERSION, name: this.name, ...(token ? { token } : {}) });
        this.heard();
        this.timer.ping = this.timers.set(PING_MS, () => this.ping());
      };
      ws.onmessage = e => {
        if (this.ws !== ws) return;
        this.heard();
        const m = read(e.data, this.game);
        if (!m || m.t === 'pong') return;
        if (m.t === 'welcome') { this.fails = 0; saveToken(this.storage, this.code, m.token); this.state('open'); }
        this.onMessage(m);
        if ((m.t === 'error' || m.t === 'notice') && FATAL.has(m.k)) this.stop(m.k);
      };
      ws.onclose = () => { if (this.ws === ws) this.lost(); };
      ws.onerror = () => {};
    }
    ping() { this.raw({ t: 'ping' }); this.timer.ping = this.timers.set(PING_MS, () => this.ping()); }
    heard() { this.clear('silent'); this.timer.silent = this.timers.set(SILENT_MS, () => this.abandon()); }
    drop() {
      const ws = this.ws;
      this.ws = null;
      if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; try { ws.close(); } catch (e) {} }
    }
    abandon() { this.drop(); this.lost(); }
    async lost() {
      this.ws = null;
      this.clear('ping'); this.clear('silent');
      if (this.stopped) return;
      this.fails++;
      this.state('reconnecting');
      if (this.fails % 3 === 0) {
        const r = await lookup(this.code, { fetch: this.fetch, server: this.server });
        if (r.err === 'mp.noRoom') return this.stop('mp.gone');
      }
      if (this.stopped || this.ws) return; // stopped, or woken while the room check was out
      this.timer.retry = this.timers.set(BACKOFF[Math.min(this.fails - 1, BACKOFF.length - 1)], () => this.open());
    }
    // Try at once, for example when the page becomes visible again.
    wake() { if (!this.stopped && !this.ws) this.open(); }
    raw(o) {
      const ws = this.ws;
      if (!ws || ws.readyState !== 1) return false;
      try { ws.send(JSON.stringify(o)); return true; } catch (e) { return false; }
    }
    send(o) { return !this.stopped && this.raw(o); }
    leave() { this.raw({ t: 'leave' }); this.stop(null); }
    stop(key) {
      if (this.stopped) return;
      this.stopped = true;
      for (const k of Object.keys(this.timer)) this.clear(k);
      const ws = this.ws;
      this.ws = null;
      if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; try { ws.close(1000); } catch (e) {} }
      this.state('stopped', key);
    }
    state(s, key) { if (s !== this.last || key !== undefined) { this.last = s; this.onState(s, key); } }
  }

  const api = { VERSION, LIVE, GAMES, ONLINE, KEYS, LEVELS, BASE_LEVELS, TIMERS, serverFor, normCode, cleanName, read, loadName, saveName,
    loadToken, saveToken, createRoom, lookup, Connection };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MP = api;
})(this);
