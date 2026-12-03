'use strict';
// One game room: seats, host, lobby, timers, scores and storage. It knows no game rules: the game's module
// in server/games/ checks and applies moves. It uses no host APIs, so the Node tests run it unchanged.
const P = require('./protocol.js');
const T = require('./turn.js');
const { newToken, hashToken } = require('./ids.js');

const ALONE_MS = 30000; // one player left at the end of a hand: wait this long for someone to join, then end the room
const HOLD_MS = 60000, IDLE_MS = 30 * 60000, LOBBY_MS = 10 * 60000, NEXT_MS = 30000, HELLO_MS = 10000, BOT_MS = 700, DEAL_MS = 1500;
// Pages ping every 25 seconds. A connection silent for longer is a half-open socket (a phone that slept or
// changed networks) and is closed, which starts the usual hold.
const ALIVE_MS = 75000;
const FILL = { level: 'normal', style: 0 }; // the default bot, and the one that plays for a dropped or slow player
const HOST_ONLY = new Set(['setup', 'start', 'rematch', 'admit', 'refuse', 'kick']);
const KICKED_MAX = 16; // token hashes of kicked people, newest last: they come back only as a request to the host
const HANDLERS = { sit: 'onSit', stand: 'onStand', setup: 'onSetup', start: 'onStart', move: 'onMove', next: 'onNext',
  rematch: 'onRematch', admit: 'onAdmit', refuse: 'onRefuse', leave: 'onLeave', ping: 'onPing', ready: 'onReady', kick: 'onKick' };

class Room {
  constructor({ games, store, clock, random, instantiate }) {
    Object.assign(this, { games, store, clock, random, instantiate });
    this.st = null;
    this.mod = null;
    this.game = null;
    this.conns = new Map();  // clientId -> { pid, win, count }
    this.flood = { win: 0, count: 0 }; // messages from every connection together, per minute
    this.connOf = new Map(); // person id -> clientId
    this.timers = {};
    this.turnKey = null;
    this.queue = Promise.resolve();
    this.dead = false;
    this.failures = 0;
    this.lastSave = -Infinity;
    this.onSend = () => {};
    this.onClose = () => {};
    this.onError = e => console.error('room error', e && e.stack);
  }

  // Every step runs alone, in arrival order, so no step sees another half done.
  run(fn) { this.queue = this.queue.then(() => (this.dead ? null : fn())).catch(e => this.failed(e)); return this.queue; }
  // A step that throws is a bug; try to carry on, but a room that keeps failing is ended rather than left stuck.
  async failed(e) {
    this.onError(e);
    if (this.dead || !this.st) return;
    if (++this.failures >= 3) { this.noticeAll('mp.ended', null); return this.destroy(); }
    this.later('retry', BOT_MS, () => this.retry());
  }
  async retry() {
    if (this.st.phase !== 'hand') return;
    if (['handOver', 'thrown'].includes(this.game.phase()) && this.st.hand.moves.length) return this.endHand();
    this.schedule();
  }
  create(game) { return this.run(() => this.doCreate(game)); }
  restore() { return this.run(() => this.doRestore()); }
  receive(cid, text) { return this.run(() => this.handle(cid, text)); }
  disconnect(cid) { return this.run(() => this.gone(cid)); }

  later(name, ms, fn) {
    this.stop(name);
    this.timers[name] = this.clock.setTimer(ms, () => { this.timers[name] = null; this.run(fn); });
  }
  stop(name) {
    if (!this.timers[name]) return;
    this.clock.clearTimer(this.timers[name]);
    this.timers[name] = null;
  }

  async doCreate(game) {
    if (!Object.hasOwn(this.games, game)) return false;
    this.mod = this.games[game];
    this.st = { v: 1, game, people: [], host: null, nextId: 1, seats: [null, null, null, null],
      rules: P.checkRules(this.mod.rules, {}), bots: [0, 1, 2, 3].map(() => ({ ...FILL })), timer: 0,
      phase: 'lobby', scores: null, carry: null, dealer: 0, handNo: 0, hand: null, last: null, ready: [] };
    this.watchLobby();
    this.touch();
    this.watchEmpty();
    await this.save();
    return true;
  }
  // After a restart: load the deal into a fresh engine and replay the recorded moves; bots' past moves come
  // from the record, so the random state does not matter. Everyone is disconnected and gets the usual hold.
  async doRestore() {
    const text = await this.store.get('room');
    if (!text) return false;
    try { await this.rebuild(text); } catch (e) {
      this.onError(e);
      await this.destroy();
      return false;
    }
    for (const p of this.st.people) if (p.seat >= 0) this.later('hold:' + p.id, HOLD_MS, () => this.holdOver(p.id));
    if (this.st.phase === 'handOver') this.later('next', NEXT_MS, () => this.nextHand());
    this.watchLobby();
    this.touch();
    this.watchEmpty();
    this.schedule();
    return true;
  }
  async rebuild(text) {
    this.st = JSON.parse(text);
    if (!Object.hasOwn(this.games, this.st.game)) throw new Error('restore: unknown game');
    this.mod = this.games[this.st.game];
    this.st.people = this.st.people.filter(p => !p.waiting || p.wantSeat >= 0); // open requests ended with their connections
    for (const p of this.st.people) p.away = false;
    if (this.st.hand) {
      const h = this.st.hand;
      await this.newEngine();
      if (!this.game.load(h.dealer, h.deal, h.scores, h.carry)) throw new Error('restore: deal refused');
      for (const [s, m] of h.moves) if (!this.game.apply(s, m)) throw new Error('restore: move refused');
    }
  }

  connect(cid) {
    if (!this.st || this.dead || this.conns.has(cid) || this.conns.size >= P.LIMITS.connections) return false;
    this.conns.set(cid, { pid: null, win: 0, count: 0 });
    this.later('hello:' + cid, HELLO_MS, () => {
      const c = this.conns.get(cid);
      return c && c.pid === null ? this.close(cid) : null;
    });
    this.alive(cid);
    return true;
  }

  async handle(cid, text) {
    const c = this.conns.get(cid);
    if (!c || this.dead) return;
    this.alive(cid);
    const now = this.clock.now();
    if (now - c.win >= 1000) { c.win = now; c.count = 0; }
    c.count++;
    const r = this.flood;
    if (now - r.win >= 60000) { r.win = now; r.count = 0; }
    if (++r.count > P.LIMITS.roomPerMinute) return this.close(cid);
    if (c.count > P.LIMITS.closeAbove) return this.close(cid);
    if (c.count > P.LIMITS.perSecond) return this.err(cid, 'mp.tooFast');
    const o = P.parseClient(text);
    if (!o || (c.pid === null) !== (o.t === 'hello')) return this.err(cid, 'mp.badMessage');
    if (o.t === 'hello') return this.hello(cid, o);
    const me = this.person(c.pid);
    if (!me) return this.cut(cid);
    if (HOST_ONLY.has(o.t) && this.st.host !== me.id) return this.err(cid, 'mp.hostOnly');
    return this[HANDLERS[o.t]](cid, me, o);
  }

  async hello(cid, o) {
    if (o.v !== P.VERSION) { this.err(cid, 'mp.update'); return this.close(cid); }
    const name = P.cleanName(o.name);
    if (!name) return this.err(cid, 'mp.badName');
    const hash = o.token ? await hashToken(o.token) : null;
    let p = hash ? this.st.people.find(q => q.hash === hash) || null : null;
    let token = o.token;
    if (p) {
      const old = this.connOf.get(p.id);
      if (old !== undefined) { this.send(old, { t: 'notice', k: 'mp.otherDevice', p: {} }); this.cut(old); }
      p.name = name;
      this.stop('hold:' + p.id);
      if (p.away) { p.away = false; this.noticeAll('mp.back', p); }
    } else {
      if (this.st.phase !== 'lobby' && !this.freeSeats().length) { this.err(cid, 'mp.roomFull'); return this.close(cid); }
      const kicked = !!hash && this.kicked().includes(hash); // keeps their token, so admitting them clears the mark
      if (!kicked) token = newToken(this.random);
      p = { id: this.st.nextId++, name, hash: kicked ? hash : await hashToken(token), seat: -1, waiting: this.st.phase !== 'lobby' || kicked,
        wantSeat: -1, away: false, ready: false };
      this.st.people.push(p);
    }
    this.stop('hello:' + cid);
    this.bind(cid, p);
    if (this.st.phase === 'hand') for (const [c, q] of this.bound()) if (q !== p) this.sendView(c, q); // a held turn is free again
    if (!p.waiting && !this.connOf.has(this.st.host) && this.st.host !== p.id) { // after a restart the host may never return
      const had = this.st.host !== null;
      this.st.host = p.id;
      if (had) this.noticeAll('mp.newHost', p);
    }
    this.send(cid, { t: 'welcome', you: p.id, token, host: this.st.host === p.id });
    if (p.waiting && p.wantSeat < 0) this.send(cid, { t: 'notice', k: 'mp.waitHost', p: {} });
    this.touch();
    this.sendState(cid, p);
    this.schedule();
    await this.changed();
  }

  // ---- connections ----
  bind(cid, p) { this.conns.get(cid).pid = p.id; this.connOf.set(p.id, cid); }
  alive(cid) { this.later('alive:' + cid, ALIVE_MS, () => this.close(cid)); }
  onPing(cid) { this.send(cid, { t: 'pong' }); } // not activity: touch() is left alone, so pings never keep a room open
  cut(cid) { // the room ends a connection without treating it as a drop
    this.stop('hello:' + cid);
    this.stop('alive:' + cid);
    if (this.conns.delete(cid)) this.onClose(cid);
  }
  async close(cid) {
    const c = this.conns.get(cid);
    if (!c) return;
    this.cut(cid);
    await this.lost(c.pid, cid);
  }
  async gone(cid) {
    const c = this.conns.get(cid);
    if (!c) return;
    this.stop('hello:' + cid);
    this.stop('alive:' + cid);
    this.conns.delete(cid);
    await this.lost(c.pid, cid);
  }
  async lost(pid, cid) {
    if (pid === null || this.connOf.get(pid) !== cid) return;
    this.connOf.delete(pid);
    const p = this.person(pid);
    if (!p) return;
    if ((p.waiting && p.wantSeat < 0) || (this.st.phase === 'lobby' && p.seat < 0)) this.removePerson(p); // nothing to hold for them
    else if (p.seat >= 0) {
      this.later('hold:' + pid, HOLD_MS, () => this.holdOver(pid));
      if (this.st.phase !== 'lobby') this.noticeAll('mp.dropped', p);
    }
    if (this.st.host === pid) this.passHost(p.seat >= 0 ? p.seat : 0);
    if (this.st.phase === 'hand') this.sendViews(); // a held turn shows as a wait
    await this.changed();
  }
  async holdOver(pid) {
    const p = this.person(pid);
    if (!p || this.connOf.has(pid) || p.seat < 0) return;
    if (this.st.phase === 'lobby') this.removePerson(p);
    else { p.away = true; this.noticeAll('mp.botFor', p); this.schedule(); }
    if (this.st.phase === 'hand') this.sendViews();
    await this.changed();
  }
  // The next connected player after the old host's seat, then unseated players by arrival.
  passHost(from) {
    const order = p => (p.seat >= 0 ? (p.seat - from + 4) % 4 : 4 + p.id);
    const next = this.live().filter(p => p.id !== this.st.host).sort((a, b) => order(a) - order(b))[0];
    this.st.host = next ? next.id : null;
    if (next) this.noticeAll('mp.newHost', next);
    if (this.st.phase === 'gameOver') this.sendViews(); // the new host no longer waits for a rematch
  }
  freeSeats() { return [0, 1, 2, 3].filter(s => this.st.seats[s] === null && !this.st.people.some(p => p.wantSeat === s)); }
  removePerson(p) {
    this.st.people = this.st.people.filter(q => q !== p);
    if (p.seat >= 0) this.st.seats[p.seat] = null;
    this.st.ready = this.st.ready.filter(id => id !== p.id);
    this.stop('hold:' + p.id);
    const cid = this.connOf.get(p.id);
    this.connOf.delete(p.id);
    if (cid !== undefined) this.cut(cid);
  }

  // ---- people and messages ----
  kicked() { return (this.st.kicked ||= []); }
  person(id) { return id === null || id === undefined ? null : this.st.people.find(p => p.id === id) || null; }
  eye(p) { return p.seat >= 0 ? p.seat : p.wantSeat >= 0 ? p.wantSeat : 0; } // the seat a person sees the table from
  // People playing at the table: seated and not replaced by a bot, or admitted for the next deal. A room is
  // for playing with friends, so it needs two; one player can play against bots offline.
  players() { return this.st.people.filter(p => (p.seat >= 0 && !p.away) || (p.waiting && p.wantSeat >= 0)).length; }
  // Between deals with fewer than two players, the room waits ALONE_MS for someone to join, then ends.
  watchAlone() {
    if (this.dead) return;
    const between = ['handOver', 'gameOver'].includes(this.st.phase) || (this.st.phase === 'hand' && this.game && this.game.phase() === 'thrown');
    if (!between || this.players() >= 2) return this.stop('alone');
    if (this.timers.alone) return;
    this.noticeAll('mp.alone', null);
    this.later('alone', ALONE_MS, () => this.aloneOver());
  }
  async aloneOver() {
    if (this.players() < 2) { this.noticeAll('mp.endedAlone', null); return this.destroy(); }
    if (this.st.phase === 'hand' && this.game.phase() === 'thrown') return this.startHand();
    await this.nextHand();
  }
  // The next deal, unless one player is left.
  async dealNext() {
    if (this.players() >= 2) return this.startHand();
    this.watchAlone();
    await this.save();
  }
  live() { return this.st.people.filter(p => !p.waiting && this.connOf.has(p.id)); }
  staying() { return this.st.people.filter(p => (!p.waiting || p.wantSeat >= 0) && this.connOf.has(p.id)); }
  bound() { return [...this.conns].map(([cid, c]) => [cid, this.person(c.pid)]).filter(([, p]) => p); }
  send(cid, msg) { if (this.conns.has(cid)) this.onSend(cid, JSON.stringify(msg)); }
  err(cid, k) { this.send(cid, { t: 'error', k, p: {} }); }
  noticeAll(k, who) {
    for (const [cid, q] of this.bound())
      this.send(cid, { t: 'notice', k, p: who ? { name: who.name, seat: who.seat >= 0 ? T.seat(who.seat, this.eye(q)) : -1 } : {} });
  }
  noticeSeat(k, seat) { // a notice about a seat, turned for each viewer
    for (const [cid, q] of this.bound()) this.send(cid, { t: 'notice', k, p: { seat: T.seat(seat, this.eye(q)) } });
  }
  sendLobby(cid, p) {
    const e = this.eye(p);
    const seats = [0, 1, 2, 3].map(i => {
      const s = T.unseat(i, e), q = this.person(this.st.seats[s]);
      return { name: q ? q.name : null, bot: !q ? this.st.bots[s] : q.away ? FILL : null,
        connected: !!q && this.connOf.has(q.id), host: !!q && q.id === this.st.host,
        ready: !!q && q.id !== this.st.host && !!q.ready, abs: s, id: q ? q.id : null };
    });
    const people = this.st.people.filter(q => q.seat < 0).slice(0, 8).map(q => ({ id: q.id, name: q.name, waiting: q.waiting }));
    this.send(cid, { t: 'lobby', game: this.st.game, seats, rules: this.st.rules, bots: T.seats(this.st.bots, e), timer: this.st.timer,
      host: this.st.host === p.id, phase: this.st.phase, waiting: p.waiting, seated: p.seat >= 0, hand: this.st.handNo,
      scores: this.st.scores && this.mod.turnScores(this.st.scores, e), people });
  }
  // Why the table waits for this viewer, without saying who: their own passes or doubles are in and others'
  // are not, they asked for the next hand, the host has to start a rematch, or a dropped player holds the turn.
  waitFor(p) {
    const ph = this.st.phase;
    if (ph === 'handOver') return p.seat >= 0 && this.st.ready.includes(p.id) ? 'next' : null;
    if (ph === 'gameOver') return this.st.host !== p.id ? 'rematch' : null;
    if (ph !== 'hand' || !this.game) return null;
    const who = this.game.toAct(), gp = this.game.phase();
    if (!p.waiting && p.seat >= 0 && who.includes(p.seat)) return null;
    if (gp === 'pass' || gp === 'double') return gp;
    if (!this.st.timer && who.some(s => { const q = this.person(this.st.seats[s]); return q && !q.away && !this.connOf.has(q.id); })) return 'hold';
    return null;
  }
  sendView(cid, p) {
    const mine = !p.waiting && p.seat >= 0 && this.st.phase === 'hand' && this.game.toAct().includes(p.seat);
    const V = { ...this.game.view(this.eye(p), p.waiting), wait: this.waitFor(p), auto: mine ? this.game.auto(p.seat) : -1 };
    this.send(cid, { t: 'view', V });
  }
  sendViews() { for (const [cid, p] of this.bound()) this.sendView(cid, p); }
  sendHandOver(cid, p) {
    const e = this.eye(p), l = this.st.last;
    this.send(cid, { t: 'handOver', record: this.mod.turnRecord(l.record, e), scores: this.mod.turnScores(this.st.scores, e),
      over: this.mod.turnOver(l.over, e) });
  }
  sendState(cid, p) { // the lobby first, so names, rules and the timer are known before the view is drawn
    this.sendLobby(cid, p);
    if (this.st.phase === 'lobby') return;
    this.sendView(cid, p);
    if (this.st.last) this.sendHandOver(cid, p);
  }
  sendAsks() {
    const h = this.person(this.st.host);
    if (!h || !this.connOf.has(h.id)) return;
    const e = this.eye(h), seats = this.freeSeats().map(s => T.seat(s, e));
    const list = this.st.people.filter(p => p.waiting && p.wantSeat < 0).map(p => ({ id: p.id, name: p.name, seats }));
    this.send(this.connOf.get(h.id), { t: 'asks', list });
  }
  touch() { this.later('idle', IDLE_MS, () => this.destroy()); }
  // A room where no hand has started ends after LOBBY_MS whatever its players do, so an open lobby cannot be
  // kept running for free. A restart gives it a fresh LOBBY_MS.
  watchLobby() { if (this.st.handNo === 0) this.later('lobby', LOBBY_MS, () => this.destroy()); }
  watchEmpty() {
    if (this.dead) return;
    if (this.staying().length) this.stop('empty');
    else if (!this.timers.empty) this.later('empty', HOLD_MS, () => (this.staying().length ? null : this.destroy()));
  }
  async destroy() {
    if (this.dead) return;
    this.dead = true;
    for (const name of Object.keys(this.timers)) this.stop(name);
    for (const cid of [...this.conns.keys()]) this.cut(cid);
    this.connOf.clear();
    await this.store.deleteAll();
  }
  async changed() {
    for (const [cid, p] of this.bound()) this.sendLobby(cid, p);
    this.sendAsks();
    this.watchEmpty();
    this.watchAlone();
    await this.save();
  }
  // At most one write a second, so clients cannot spend the storage quota; a crash loses at most that second.
  async save() {
    if (this.dead || this.timers.save) return;
    const wait = this.lastSave + 1000 - this.clock.now();
    if (wait > 0) return this.later('save', wait, () => this.save());
    this.lastSave = this.clock.now();
    await this.store.put('room', JSON.stringify(this.st));
  }

  // ---- lobby ----
  async onSit(cid, me, o) {
    if (this.st.phase !== 'lobby' || me.waiting) return this.err(cid, 'mp.notNow'); // an asker sits only when the host admits them
    const s = T.unseat(o.seat, this.eye(me));
    if (this.st.seats[s] !== null) return this.err(cid, 'mp.seatTaken');
    if (me.seat >= 0) this.st.seats[me.seat] = null;
    this.st.seats[s] = me.id;
    me.seat = s;
    me.ready = false;
    this.touch();
    await this.changed();
  }
  async onStand(cid, me) {
    if (this.st.phase !== 'lobby') return this.err(cid, 'mp.notNow');
    if (me.seat < 0) return;
    this.st.seats[me.seat] = null;
    me.seat = -1;
    me.ready = false;
    this.touch();
    await this.changed();
  }
  async onSetup(cid, me, o) {
    if (this.st.phase !== 'lobby') return this.err(cid, 'mp.notNow');
    const rules = P.checkRules(this.mod.rules, o.rules);
    const levels = this.mod.levels || P.BASE_LEVELS;
    if (!rules || !o.bots.every(b => b === null || levels.includes(b.level))) return this.err(cid, 'mp.badMessage');
    const e = this.eye(me);
    this.st.rules = rules;
    this.st.bots = [0, 1, 2, 3].map(s => ({ ...(o.bots[T.seat(s, e)] || FILL) }));
    this.st.timer = o.timer;
    for (const p of this.st.people) p.ready = false; // a new setup needs a new yes
    this.touch();
    await this.changed();
  }
  async onStart(cid, me) {
    if (this.st.phase !== 'lobby') return this.err(cid, 'mp.notNow');
    if (me.seat < 0) return this.err(cid, 'mp.sitFirst');
    if (this.players() < 2) return this.err(cid, 'mp.needTwo');
    if (this.st.people.some(p => p.seat >= 0 && p.id !== this.st.host && this.connOf.has(p.id) && !p.ready)) return this.err(cid, 'mp.notReady');
    for (const p of this.st.people) {
      if (p.seat >= 0) continue;
      p.waiting = true; // unseated people ask the host for a seat, like late joiners
      if (this.connOf.has(p.id)) this.send(this.connOf.get(p.id), { t: 'notice', k: 'mp.waitHost', p: {} });
    }
    this.stop('lobby');
    this.touch();
    await this.newGame();
  }
  async onRematch(cid) {
    if (this.st.phase !== 'gameOver') return this.err(cid, 'mp.notNow');
    if (this.players() < 2) return this.err(cid, 'mp.needTwo');
    this.touch();
    await this.newGame();
  }
  async onAdmit(cid, me, o) {
    const a = this.st.people.find(p => p.id === o.id && p.waiting && p.wantSeat < 0);
    if (!a) return this.err(cid, 'mp.badMessage');
    const s = T.unseat(o.seat, this.eye(me));
    this.st.kicked = this.kicked().filter(h => h !== a.hash);
    if (this.st.phase === 'lobby') { // in the lobby they sit down at once if the seat is still free
      a.waiting = false;
      if (this.st.seats[s] === null) { if (a.seat >= 0) this.st.seats[a.seat] = null; this.st.seats[s] = a.id; a.seat = s; }
      this.touch();
      const lc = this.connOf.get(a.id);
      if (lc !== undefined) this.send(lc, { t: 'notice', k: 'mp.admitted', p: {} });
      return this.changed();
    }
    if (!this.freeSeats().includes(s)) return this.err(cid, 'mp.seatTaken');
    a.wantSeat = s;
    this.touch();
    const ac = this.connOf.get(a.id);
    if (ac !== undefined) {
      this.send(ac, { t: 'notice', k: 'mp.admitted', p: {} });
      this.sendView(ac, a); // from now on they watch from their future seat
    }
    await this.changed();
  }
  async onRefuse(cid, me, o) {
    const a = this.st.people.find(p => p.id === o.id && p.waiting && p.wantSeat < 0);
    if (!a) return this.err(cid, 'mp.badMessage');
    const ac = this.connOf.get(a.id);
    if (ac !== undefined) this.err(ac, 'mp.refused');
    this.removePerson(a);
    this.touch();
    await this.changed();
  }
  async onReady(cid, me, o) {
    if (this.st.phase !== 'lobby' || me.seat < 0 || me.id === this.st.host) return this.err(cid, 'mp.notNow');
    me.ready = o.on;
    this.touch();
    await this.changed();
  }
  async onKick(cid, me, o) {
    const p = this.person(o.id);
    if (!p || p.id === this.st.host) return this.err(cid, 'mp.badMessage');
    const pc = this.connOf.get(p.id);
    if (pc !== undefined) this.err(pc, 'mp.kicked');
    const k = this.kicked();
    if (!k.includes(p.hash)) k.push(p.hash);
    if (k.length > KICKED_MAX) k.splice(0, k.length - KICKED_MAX);
    const seat = p.seat;
    this.removePerson(p);
    if (seat >= 0 && this.st.phase !== 'lobby') {
      this.st.bots[seat] = { ...FILL };
      this.noticeAll('mp.left', p);
      this.schedule();
    }
    this.touch();
    await this.changed();
  }
  async onLeave(cid, me) {
    const wasHost = this.st.host === me.id, seat = me.seat;
    this.removePerson(me);
    if (!this.staying().length) return this.destroy();
    if (wasHost) this.passHost(seat >= 0 ? seat : 0);
    if (seat >= 0 && this.st.phase !== 'lobby') { this.noticeAll('mp.left', me); this.schedule(); }
    this.touch();
    await this.changed();
  }

  // ---- the game ----
  async newEngine() {
    const W = await this.instantiate(this.mod), b = this.random(4);
    this.game = this.mod.create(W, this.st.rules, (b[0] | b[1] << 8 | b[2] << 16 | b[3] << 24) >>> 0);
  }
  async newGame() {
    await this.newEngine();
    const g = this.game.newGame();
    this.st.scores = g.scores;
    this.st.carry = g.carry;
    this.st.dealer = this.random(1)[0] % 4;
    await this.startHand();
  }
  async startHand() {
    this.stop('next');
    this.stop('deal');
    this.stop('alone');
    for (const p of this.st.people) {
      if (!p.waiting || p.wantSeat < 0) continue;
      this.st.seats[p.wantSeat] = p.id;
      p.seat = p.wantSeat;
      p.wantSeat = -1;
      p.waiting = false;
      if (!this.connOf.has(p.id)) this.later('hold:' + p.id, HOLD_MS, () => this.holdOver(p.id));
    }
    if (!this.connOf.has(this.st.host)) this.passHost(0);
    this.game.startHand(this.st.dealer, this.st.scores, this.st.carry);
    this.st.hand = { dealer: this.st.dealer, deal: this.game.deal(), scores: this.st.scores, carry: this.st.carry, moves: [] };
    this.st.phase = 'hand';
    this.st.handNo++;
    this.st.ready = [];
    this.st.last = null;
    this.sendViews();
    this.schedule();
    await this.changed();
  }
  async onMove(cid, me, o) {
    if (this.st.phase !== 'hand' || me.seat < 0 || me.waiting) return this.err(cid, 'mp.notNow');
    if (!this.game.toAct().includes(me.seat)) return this.err(cid, 'mp.notYourTurn');
    if (!this.act(me.seat, o.m)) return this.err(cid, 'mp.illegal');
    this.touch();
    await this.afterMove();
  }
  act(seat, m) {
    if (!this.game.apply(seat, m)) return false;
    this.st.hand.moves.push([seat, m]);
    for (const [cid, q] of this.bound()) {
      const pm = this.mod.publicMove(q.waiting ? -1 : q.seat, seat, m);
      if (pm) this.send(cid, { t: 'event', seat: T.seat(seat, this.eye(q)), move: pm });
    }
    return true;
  }
  async afterMove() {
    const ph = this.game.phase();
    if (ph === 'handOver' || ph === 'thrown') return this.endHand();
    this.sendViews();
    this.schedule();
    await this.save();
  }
  async endHand() {
    this.stop('turn');
    this.stop('bot');
    this.turnKey = null;
    const r = this.game.handResult(this.st.scores, this.st.carry);
    this.st.scores = r.scores;
    this.st.carry = r.carry;
    this.st.dealer = r.nextDealer;
    if (r.thrown) {
      this.sendViews();
      if (r.notice) this.noticeSeat(r.notice.k, r.notice.seat); else this.noticeAll('mp.thrown', null);
      this.later('deal', DEAL_MS, () => this.dealNext());
      return this.save();
    }
    this.st.last = { record: r.record, over: r.over };
    this.st.phase = r.over ? 'gameOver' : 'handOver';
    this.sendViews();
    for (const [cid, p] of this.bound()) this.sendHandOver(cid, p);
    if (!r.over) this.later('next', NEXT_MS, () => this.nextHand());
    await this.changed();
  }
  async onNext(cid, me) {
    if (this.st.phase !== 'handOver' || me.seat < 0) return this.err(cid, 'mp.notNow');
    if (this.st.ready.includes(me.id)) return;
    this.st.ready.push(me.id);
    this.sendView(cid, me);
    this.touch();
    if (this.live().every(p => p.seat < 0 || this.st.ready.includes(p.id))) return this.nextHand();
    await this.save();
  }
  async nextHand() { if (this.st.phase === 'handOver') await this.dealNext(); }

  // Bots move one at a time on the room's own timer, so clients cannot make the server compute more.
  schedule() {
    if (this.dead || this.st.phase !== 'hand') { this.stop('bot'); this.stop('turn'); this.turnKey = null; return; }
    if (this.game.phase() === 'thrown') { if (!this.timers.deal && !this.timers.alone) this.later('deal', DEAL_MS, () => this.dealNext()); return; }
    const who = this.game.toAct();
    if (!who.some(s => this.isBot(s))) this.stop('bot');
    else if (!this.timers.bot) this.later('bot', BOT_MS, () => this.botMove());
    const key = this.turnKeyNow();
    if (!this.st.timer || who.every(s => this.isBot(s))) { this.stop('turn'); this.turnKey = null; }
    else if (this.turnKey !== key) { this.turnKey = key; this.later('turn', this.st.timer * 1000, () => this.outOfTime(key)); }
  }
  // Simultaneous passing (Leekha) and doubling (Trex) share one deadline, so each move must not restart it for the others.
  turnKeyNow() { const ph = this.game.phase(); return `${this.st.handNo}:${ph === 'pass' || ph === 'double' ? ph : this.st.hand.moves.length}`; }
  isBot(s) { const p = this.person(this.st.seats[s]); return !p || p.away; }
  async botMove() {
    if (this.st.phase !== 'hand') return;
    const s = this.game.toAct().find(x => this.isBot(x));
    if (s === undefined) return this.schedule();
    const b = this.person(this.st.seats[s]) ? FILL : this.st.bots[s];
    if (!this.act(s, this.game.bot(s, b.level, b.style))) throw new Error('bot move refused');
    await this.afterMove();
  }
  async outOfTime(key) {
    if (this.st.phase !== 'hand' || this.turnKeyNow() !== key) return;
    this.turnKey = null;
    for (const s of this.game.toAct()) {
      if (this.isBot(s) || !this.game.toAct().includes(s)) continue;
      if (!this.act(s, this.game.bot(s, FILL.level, FILL.style))) throw new Error('timer move refused');
      if (['handOver', 'thrown'].includes(this.game.phase())) break;
    }
    await this.afterMove();
  }
}

module.exports = { Room, ALONE_MS, HOLD_MS, IDLE_MS, LOBBY_MS, NEXT_MS, HELLO_MS, ALIVE_MS };
