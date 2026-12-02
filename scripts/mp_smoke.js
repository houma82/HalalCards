'use strict';
// Plays one Tarneeb hand with two humans and two Hard bots against a running server, after checking that other
// origins and wrong codes are refused. Prints the server time per bot move (the gap before it, less the bots' pause).
// Run: node scripts/mp_smoke.js <server-url> [origin]
//   local:    node scripts/mp_smoke.js http://127.0.0.1:8787 http://localhost
//             (the server started with wrangler dev ... --var DEV:1, which alone accepts local origins)
//   deployed: node scripts/mp_smoke.js https://halalcards-rooms.<subdomain>.workers.dev
// Each run counts 2 wrong codes for your address (20 an hour are allowed).
const { VERSION } = require('../server/protocol.js');
const { humanMove } = require('../tests/mp_helpers.js');

const base = process.argv[2], origin = process.argv[3] || 'https://houma82.github.io';
if (!base) { console.error('usage: node scripts/mp_smoke.js <server-url> [origin]'); process.exit(2); }
const wsBase = base.replace(/^http/, 'ws');
const BOT_PAUSE = 700; // BOT_MS in server/room.js
const HARD = { level: 'hard', style: 0 };
const fail = m => { console.error('mp_smoke: FAILED:', m); process.exit(1); };

async function status(p, method, want, o = origin) {
  const r = await fetch(base + p, { method, headers: { Origin: o } });
  if (r.status !== want) fail(`${method} ${p} gave ${r.status}, expected ${want}`);
  return r;
}
function until(cond, ms, what) {
  return new Promise(resolve => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (cond()) { clearInterval(iv); resolve(); } else if (Date.now() - t0 > ms) { clearInterval(iv); fail('timed out waiting for ' + what); }
    }, 20);
  });
}
function player(code, name) {
  const ws = new WebSocket(`${wsBase}/room/${code}`, { headers: { Origin: origin } });
  const p = { name, msgs: [], times: [] };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    p.msgs.push(m);
    p.times.push(Date.now());
    if (m.t === 'view' && p.playing) { const mv = humanMove('tarneeb', m.V); if (mv) p.send({ t: 'move', m: mv }); }
  };
  p.send = o => ws.send(JSON.stringify(o));
  p.count = t => p.msgs.filter(m => m.t === t).length;
  p.lobby = () => p.msgs.filter(m => m.t === 'lobby').pop();
  p.open = new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('socket error')); });
  return p;
}

(async () => {
  await status('/new/tarneeb', 'POST', 403, 'https://evil.example');
  const { code } = await (await status('/new/tarneeb', 'POST', 200)).json();
  const info = await (await status('/room/' + code, 'GET', 200)).json();
  if (info.game !== 'tarneeb') fail('the code says ' + JSON.stringify(info));
  await status('/room/BBBBB', 'GET', 404);
  const bad = new WebSocket(`${wsBase}/room/${code}`, { headers: { Origin: 'https://evil.example' } });
  if (await new Promise(resolve => { bad.onopen = () => resolve(true); bad.onerror = () => resolve(false); })) fail('a socket from another origin opened');

  const a = player(code, 'Smoke A'), b = player(code, 'Smoke B');
  await Promise.all([a.open, b.open]);
  a.send({ t: 'hello', v: VERSION, name: a.name });
  await until(() => a.count('welcome'), 5000, 'the first welcome'); // the first person in is the host
  b.send({ t: 'hello', v: VERSION, name: b.name });
  await until(() => b.count('welcome'), 5000, 'the second welcome');
  a.send({ t: 'sit', seat: 0 });
  b.send({ t: 'sit', seat: 2 });
  await until(() => { const l = a.lobby(); return l && l.seats[0].name === a.name && l.seats[2].name === b.name; }, 5000, 'both players seated');
  a.send({ t: 'setup', rules: {}, bots: [null, HARD, null, HARD], timer: 0 });
  await until(() => { const l = a.lobby(); return l && l.bots[1] && l.bots[1].level === 'hard'; }, 5000, 'the setup');
  b.send({ t: 'ready', on: true });
  await until(() => { const l = a.lobby(); return l && l.seats[2].ready; }, 5000, 'the second player ready');
  a.playing = b.playing = true;
  const t0 = Date.now();
  a.send({ t: 'start' });
  await until(() => a.count('handOver') && b.count('handOver'), 300000, 'the end of the hand');
  const secs = ((Date.now() - t0) / 1000).toFixed(1);

  const gaps = [];
  let prev = null;
  a.msgs.forEach((m, i) => {
    if (m.t !== 'event') return;
    if (prev !== null && (m.seat === 1 || m.seat === 3)) gaps.push(a.times[i] - prev - BOT_PAUSE);
    prev = a.times[i];
  });
  gaps.sort((x, y) => x - y);
  const errors = [...a.msgs, ...b.msgs].filter(m => m.t === 'error').map(m => m.k);
  console.log(`hand played in ${secs} s; bot moves: ${gaps.length}, server time median ${gaps[gaps.length >> 1]} ms, max ${gaps[gaps.length - 1]} ms`);
  console.log(`errors refused by the room (moves sent from a stale view are expected): ${JSON.stringify(errors)}`);
  if (errors.some(k => k !== 'mp.notYourTurn' && k !== 'mp.notNow')) fail('unexpected errors');

  a.send({ t: 'leave' });
  b.send({ t: 'leave' });
  await new Promise(r => setTimeout(r, 1500));
  await status('/room/' + code, 'GET', 404);
  console.log('mp_smoke: passed');
  process.exit(0);
})().catch(e => fail(e.stack || e));
