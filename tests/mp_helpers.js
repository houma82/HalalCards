'use strict';
// Shared by the multiplayer tests: a Room with fake clients, a fake clock and an in-memory store.
const fs = require('fs');
const path = require('path');
const games = require('../server/games/index.js');
const P = require('../server/protocol.js');
const { Room } = require('../server/room.js');

const compiled = new Map();
async function instantiate(mod) {
  if (!compiled.has(mod.wasm)) compiled.set(mod.wasm, new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', mod.wasm))));
  return new WebAssembly.Instance(compiled.get(mod.wasm), {}).exports;
}

// Repeatable random bytes, so a failing run can be replayed.
function seededRandom(seed) {
  let x = seed >>> 0 || 1;
  return n => {
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; b[i] = x & 255; }
    return b;
  };
}

async function settle(room) { for (let q = null; q !== room.queue;) { q = room.queue; await q; } }

class FakeClock {
  constructor() { this.t = 1000000; this.n = 0; this.due = new Map(); }
  now() { return this.t; }
  setTimer(ms, fn) { const id = ++this.n; this.due.set(id, { at: this.t + ms, fn }); return id; }
  clearTimer(id) { this.due.delete(id); }
  // Runs every timer due within ms in time order, letting the room finish what each one started.
  async advance(ms, room) {
    const end = this.t + ms;
    for (;;) {
      let id = 0, next = null;
      for (const [k, x] of this.due) if (x.at <= end && (!next || x.at < next.at)) { id = k; next = x; }
      if (!next) break;
      this.due.delete(id);
      this.t = next.at;
      next.fn();
      await settle(room);
    }
    this.t = end;
  }
}

class MemStore {
  constructor() { this.m = new Map(); }
  async get(k) { return this.m.has(k) ? this.m.get(k) : null; }
  async put(k, v) { this.m.set(k, v); }
  async deleteAll() { this.m.clear(); }
}
function copyStore(store) { const s = new MemStore(); for (const [k, v] of store.m) s.m.set(k, v); return s; }
// What the store would hold once the pending write lands (saves are limited to one a second).
function snapshot(room) { const s = new MemStore(); s.m.set('room', JSON.stringify(room.st)); return s; }

class Client {
  constructor(env, id) { this.env = env; this.id = id; this.msgs = []; this.closed = false; this.nexts = 0; this.token = null; this.accepted = false; }
  send(o) { return this.env.room.receive(this.id, typeof o === 'string' ? o : JSON.stringify(o)); }
  all(t) { return this.msgs.filter(m => m.t === t); }
  last(t) { for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].t === t) return this.msgs[i]; return null; }
}

function newEnv({ seed = 1, store = new MemStore(), clock = new FakeClock() } = {}) {
  const room = new Room({ games, store, clock, random: seededRandom(seed), instantiate });
  const env = { room, clock, store, clients: new Map(), errors: [], n: 0 };
  room.onSend = (cid, text) => { const c = env.clients.get(cid); if (c) c.msgs.push(JSON.parse(text)); };
  room.onClose = cid => { const c = env.clients.get(cid); if (c) c.closed = true; };
  room.onError = e => env.errors.push(e);
  env.connect = () => {
    const c = new Client(env, 'c' + ++env.n);
    env.clients.set(c.id, c);
    c.accepted = room.connect(c.id);
    return c;
  };
  env.join = async (name, token) => {
    const c = env.connect();
    await c.send({ t: 'hello', v: P.VERSION, name, ...(token ? { token } : {}) });
    const w = c.last('welcome');
    if (w) c.token = w.token;
    return c;
  };
  env.tick = ms => clock.advance(ms, room);
  return env;
}

// A test player's move on its own turn, from its turned view: pass, pick clubs, play the first legal card.
function tarneebMove(V) {
  if (V.phase === 0 && V.bidTurn === 0) return { bid: 0 };
  if (V.phase === 1 && V.contract.bidder === 0) return { trump: 0 };
  if (V.phase === 2 && V.turn === 0 && V.legal.length) return { play: V.legal[0] };
  return null;
}
const myTurn = c => { const v = c.last('view'); return !!v && !c.closed && tarneebMove(v.V) !== null; };

// Plays the humans' moves and runs the clock for the bots until done() holds. Returns done().
async function drive(env, humans, done, limit = 20000) {
  for (let i = 0; i < limit; i++) {
    if (done()) return true;
    let acted = false;
    for (const h of humans) {
      if (h.closed) continue;
      const overs = h.all('handOver').length;
      if (overs > h.nexts) {
        h.nexts = overs;
        if (env.room.st.phase === 'handOver') { await h.send({ t: 'next' }); acted = true; }
      } else if (env.room.st.phase === 'hand' && myTurn(h)) {
        await h.send({ t: 'move', m: tarneebMove(h.last('view').V) });
        acted = true;
      }
      if (done()) return true;
    }
    if (!acted) await env.tick(1000);
  }
  return done();
}

module.exports = { games, instantiate, seededRandom, VERSION: P.VERSION, newEnv, MemStore, FakeClock, copyStore, snapshot, settle, tarneebMove, myTurn, drive };
