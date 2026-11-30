'use strict';
// Cloudflare host for the room. A Worker routes requests, one Durable Object per room code runs a Room, and one
// Durable Object per address counts room creations, wrong codes and the rooms it has open. Platform pieces come in through `platform`,
// so the Node tests run this file unchanged; server/worker.js passes the real ones.
const P = require('./protocol.js');
const { Room } = require('./room.js');
const { newCode, randomBytes, CODE_RE } = require('./ids.js');

const HOURLY = { create: 10, wrong: 20 };
const HOUR = 3600000;
const GC_MS = 35 * 60000; // past the room's 30-minute idle limit, so it only clears rooms nobody came back to
const GRACE_MS = 3 * 60000;
const OPEN_MAX = 3;
const OPEN_MS = GC_MS + 2 * GRACE_MS; // a live room renews its place at every clean-up alarm
const LOCAL = ['localhost', '127.0.0.1'];

// One IPv6 user usually holds a whole /64, so a /64 counts as one address.
function ipKey(ip) {
  if (typeof ip !== 'string') return 'none';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip;
  const halves = ip.toLowerCase().split('::');
  if (halves.length > 2) return 'none';
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return 'none';
  const parts = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (!parts.every(p => /^[0-9a-f]{1,4}$/.test(p))) return 'none';
  return parts.slice(0, 4).map(p => p.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

function reply(origin, status, body) {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (origin) Object.assign(headers, { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' });
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
}
const isUpgrade = request => (request.headers.get('Upgrade') || '').toLowerCase() === 'websocket';

function makeServer({ games, wasm, platform }) {
  const clock = platform.clock || { now: () => Date.now(), setTimer: (ms, fn) => setTimeout(fn, ms), clearTimer: id => clearTimeout(id) };
  const random = platform.random || randomBytes;
  async function instantiate(mod) {
    if (!Object.hasOwn(wasm, mod.wasm)) throw new Error('no wasm for ' + mod.wasm);
    return (await WebAssembly.instantiate(wasm[mod.wasm], {})).exports;
  }

  class LimitObject {
    constructor(ctx) { this.ctx = ctx; }
    // take/<kind>: count one and say whether it was allowed; refund/<kind>: give one back.
    // open/<code>: hold or renew a place for an open room, refused past OPEN_MAX; close/<code>: free it.
    async fetch(request) {
      const [, op, arg] = new URL(request.url).pathname.split('/');
      const s = this.ctx.storage, now = clock.now();
      if ((op === 'take' || op === 'refund') && Object.hasOwn(HOURLY, arg)) {
        const hour = Math.floor(now / HOUR);
        let c = await s.get('c');
        if (!c || c.hour !== hour) c = { hour, create: 0, wrong: 0 };
        if (op === 'take' && c[arg] >= HOURLY[arg]) return Response.json({ ok: false });
        c[arg] += op === 'take' ? 1 : c[arg] > 0 ? -1 : 0;
        await s.put('c', c);
        await this.arm((hour + 1) * HOUR);
        return Response.json({ ok: true });
      }
      if ((op === 'open' || op === 'close') && CODE_RE.test(arg)) {
        const o = await this.openRooms(now);
        if (op === 'close') delete o[arg];
        else if (Object.hasOwn(o, arg) || Object.keys(o).length < OPEN_MAX) o[arg] = now + OPEN_MS;
        else return Response.json({ ok: false });
        await s.put('o', o);
        if (op === 'open') await this.arm(now + OPEN_MS);
        return Response.json({ ok: true });
      }
      return new Response(null, { status: 404 });
    }
    async openRooms(now) {
      const o = (await this.ctx.storage.get('o')) || {};
      for (const k of Object.keys(o)) if (o[k] <= now) delete o[k];
      return o;
    }
    async arm(t) {
      const a = await this.ctx.storage.getAlarm();
      if (a === null || a < t) await this.ctx.storage.setAlarm(t);
    }
    // Everything here expires; the object forgets the address once nothing is left.
    async alarm() {
      const s = this.ctx.storage, now = clock.now();
      const o = await this.openRooms(now), times = Object.values(o);
      if (!times.length) { await s.deleteAlarm(); return s.deleteAll(); }
      await s.delete('c');
      await s.put('o', o);
      await s.setAlarm(Math.max(...times));
    }
  }

  class RoomObject {
    constructor(ctx, env) { this.ctx = ctx; this.env = env; this.room = null; this.loading = null; this.sockets = new Map(); this.n = 0; }
    newRoom() {
      const s = this.ctx.storage;
      const room = new Room({ games, clock, random, instantiate,
        store: { get: k => s.get(k), put: (k, v) => s.put(k, v), deleteAll: async () => { await this.place('close'); await s.deleteAlarm(); await s.deleteAll(); } } });
      room.onSend = (cid, text) => {
        const ws = this.sockets.get(cid);
        if (ws) try { ws.send(text); } catch (e) { this.drop(room, cid); }
      };
      room.onClose = cid => {
        const ws = this.sockets.get(cid);
        this.sockets.delete(cid);
        if (ws) try { ws.close(1000); } catch (e) { /* already closed */ }
      };
      return room;
    }
    // The room in memory, or the stored one rebuilt after a restart or an eviction; null when there is none.
    // Requests that arrive while it loads wait for the same load.
    current() {
      if (this.room && !this.room.dead) return Promise.resolve(this.room);
      if (!this.loading) this.loading = this.load().finally(() => { this.loading = null; });
      return this.loading;
    }
    async load() {
      this.room = null;
      const room = this.newRoom();
      if (!await room.restore()) return null;
      this.room = room;
      await this.ctx.storage.delete('gc');
      await this.ctx.storage.setAlarm(clock.now() + GC_MS);
      return room;
    }
    // A safety net for storage the Room could not delete itself, for example after an eviction during the hold.
    // An object without the room in memory may have restarted seconds ago (every deploy restarts them all), so
    // the first such alarm marks the room and leaves time to come back, and only a second one deletes it.
    async alarm() {
      const s = this.ctx.storage;
      if (this.loading) await this.loading;
      if (this.room && !this.room.dead) { await s.delete('gc'); await this.place('open'); return s.setAlarm(clock.now() + GC_MS); }
      if (!await s.get('gc')) { await s.put('gc', 1); return s.setAlarm(clock.now() + GRACE_MS); }
      await this.place('close');
      await s.deleteAlarm();
      await s.deleteAll();
    }
    // Renews or frees this room's place in its creator's open-room count. The room keeps only the limit object's
    // id, never the address.
    async place(op) {
      const owner = await this.ctx.storage.get('owner');
      if (!owner) return;
      const lim = this.env.LIMITS;
      await lim.get(lim.idFromString(owner.lim)).fetch(`https://limits/${op}/${owner.code}`, { method: 'POST' });
    }
    async fetch(request) {
      if (new URL(request.url).pathname === '/create' && request.method === 'POST') {
        if (await this.current()) return new Response(null, { status: 409 });
        let body = null;
        try { body = await request.json(); } catch (e) { /* refused below */ }
        const { game, owner } = body || {};
        if (typeof game !== 'string' || !Object.hasOwn(games, game)) return new Response(null, { status: 404 });
        const room = this.newRoom();
        if (!await room.create(game)) return new Response(null, { status: 404 });
        this.room = room;
        if (owner) await this.ctx.storage.put('owner', owner);
        await this.ctx.storage.setAlarm(clock.now() + GC_MS);
        return new Response(null, { status: 201 });
      }
      const room = await this.current();
      if (!room) return new Response(null, { status: 404 });
      if (!isUpgrade(request)) return Response.json({ game: room.st.game });
      return this.accept(room);
    }
    accept(room) {
      const cid = ++this.n;
      if (!room.connect(cid)) return new Response(null, { status: 503 });
      const [client, server] = Object.values(new platform.WebSocketPair());
      server.accept();
      this.sockets.set(cid, server);
      server.addEventListener('message', e => room.receive(cid, typeof e.data === 'string' ? e.data : ''));
      const gone = () => this.drop(room, cid);
      server.addEventListener('close', gone);
      server.addEventListener('error', gone);
      return platform.upgrade(client);
    }
    drop(room, cid) {
      const ws = this.sockets.get(cid);
      if (!this.sockets.delete(cid)) return;
      try { ws.close(1000); } catch (e) { /* already closed */ }
      room.disconnect(cid);
    }
  }

  async function limit(env, request, op, kind) {
    const stub = env.LIMITS.get(env.LIMITS.idFromName(ipKey(request.headers.get('CF-Connecting-IP'))));
    const r = await stub.fetch(`https://limits/${op}/${kind}`, { method: 'POST' });
    return r.ok && (await r.json()).ok === true;
  }
  const roomStub = (env, code) => env.ROOMS.get(env.ROOMS.idFromName(code));

  async function fetch(request, env) {
    const url = new URL(request.url), origin = request.headers.get('Origin');
    if (!P.allowedOrigin(origin, env.DEV === '1') || (url.protocol !== 'https:' && !LOCAL.includes(url.hostname))) return reply(null, 403);
    const parts = url.pathname.split('/');
    if (parts.length !== 3 || parts[0] !== '') return reply(origin, 404);
    const [, kind, arg] = parts, upgrade = isUpgrade(request);
    if (kind === 'new' && request.method === 'POST' && !upgrade) {
      if (!Object.hasOwn(games, arg)) return reply(origin, 404);
      if (!await limit(env, request, 'take', 'create')) return reply(origin, 429);
      const limId = env.LIMITS.idFromName(ipKey(request.headers.get('CF-Connecting-IP')));
      const place = async (op, code) => {
        const r = await env.LIMITS.get(limId).fetch(`https://limits/${op}/${code}`, { method: 'POST' });
        return r.ok && (await r.json()).ok === true;
      };
      for (let i = 0; i < 3; i++) {
        const code = newCode(random);
        if (!await place('open', code)) return reply(origin, 429);
        const body = JSON.stringify({ game: arg, owner: { lim: limId.toString(), code } });
        const r = await roomStub(env, code).fetch('https://room/create', { method: 'POST', body });
        if (r.status === 201) return reply(origin, 200, { code });
        await place('close', code);
        if (r.status !== 409) break;
      }
      return reply(origin, 503);
    }
    if (kind === 'room' && request.method === 'GET') {
      // Every lookup is counted before it runs and given back when the code is real, so guesses sent all at once
      // cannot all slip under the limit.
      if (!await limit(env, request, 'take', 'wrong')) return reply(origin, 429);
      const res = CODE_RE.test(arg) ? await roomStub(env, arg).fetch(upgrade ? request : new Request('https://room/info')) : null;
      if (!res || res.status === 404) return reply(origin, 404);
      await limit(env, request, 'refund', 'wrong');
      if (upgrade) return res;
      return reply(origin, res.status, res.status === 200 ? await res.json() : undefined);
    }
    return reply(origin, 404);
  }

  return { fetch, RoomObject, LimitObject };
}

module.exports = { makeServer, ipKey, HOURLY, GC_MS };
