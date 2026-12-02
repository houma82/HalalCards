'use strict';
// Thousands of random and malformed messages from players and a stranger: the room never throws,
// never lets an object's prototype be changed, and a refused message changes nothing.
const assert = require('assert');
const H = require('./mp_helpers.js');
const P = require('../server/protocol.js');
P.LIMITS.roomPerMinute = Infinity; // this test is about what messages say, not how many

let x = 2463534242;
const rnd = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
const pick = a => a[rnd(a.length)];
const VALUES = [0, 1, 2, 3, 4, -1, 7, 13, 51, 52, 1e9, 1e10, 1.5, -0.5, '', 'x', '1', 'ع'.repeat(10), null, true, false, [], {},
  [1, 2, 3], [1, 2, 3, 4], { a: 1 }, { level: 'hard', style: 1 }, { level: 'easy', style: 9 }];
const TYPES = ['hello', 'sit', 'stand', 'setup', 'start', 'move', 'next', 'rematch', 'admit', 'refuse', 'x', '', 'constructor', '__proto__', 'toString', 'hasOwnProperty'];
const KEYS = ['seat', 'm', 'rules', 'bots', 'timer', 'id', 'name', 'token', 'v', 'extra'];
const RAW = ['', 'null', '[]', '{', '{"t":', '"hello"', '1e999', 'x'.repeat(5000), '['.repeat(1000) + ']'.repeat(1000),
  '{"t":"setup","rules":{"__proto__":{"polluted":1}},"bots":[null,null,null,null],"timer":0}',
  '{"t":"move","m":{"__proto__":{"polluted":1}}}',
  '{"t":"sit","seat":1,"__proto__":{"polluted":1}}',
  '{"t":"move","m":{"constructor":{"prototype":{"polluted":1}}}}'];

function junk() {
  const k = rnd(10);
  if (k === 0) return pick(RAW);
  if (k === 1) return JSON.stringify(pick(VALUES));
  const o = { t: pick(TYPES) };
  for (let i = rnd(4); i > 0; i--) o[pick(KEYS)] = pick(VALUES);
  if (k < 5) o.m = pick([{ play: pick(VALUES) }, { bid: pick(VALUES), suit: pick(VALUES) }, { trump: pick(VALUES) }, { pass: pick(VALUES) },
    { pass: [rnd(52), rnd(52), rnd(52)] }, { bid: rnd(16) }, { contract: pick(VALUES) }, { double: pick(VALUES) }, { contract: rnd(7) }, { double: rnd(33) },
    pick(VALUES)]);
  if (k === 5) o.bots = [pick(VALUES), pick(VALUES), pick(VALUES), pick(VALUES)];
  return JSON.stringify(o);
}

async function fuzz(game, seed) {
  const env = H.newEnv({ seed });
  await env.room.create(game);
  const a = await env.join('Ali'), b = await env.join('Badr');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 2 });
  await a.send({ t: 'setup', rules: {}, bots: [null, { level: 'easy', style: 0 }, null, { level: 'easy', style: 0 }], timer: 0 });
  await b.send({ t: 'ready', on: true });
  await a.send({ t: 'start' });
  const senders = [a, b, env.connect()];
  let refused = 0;
  for (let i = 0; i < 4000; i++) {
    const c = pick(senders);
    if (c.closed) continue;
    const before = JSON.stringify(env.room.st), n = c.msgs.length;
    await c.send(junk());
    if (c.msgs.slice(n).some(m => m.t === 'error')) {
      refused++;
      assert.strictEqual(JSON.stringify(env.room.st), before, `${game}: a refused message changed the room`);
    }
    if (i % 5 === 4) await env.tick(1000);
  }
  assert.ok(refused > 2000, `${game}: only ${refused} refused`);
  assert.strictEqual(({}).polluted, undefined);
  assert.strictEqual(Object.prototype.polluted, undefined);
  assert.deepStrictEqual(env.errors, [], game);
  assert.strictEqual(env.room.dead, false, game);
  const h = env.room.st.handNo;
  assert.ok(await H.drive(env, [a, b], () => env.room.st.handNo > h + 1), `${game}: the room still plays normally`);
  assert.deepStrictEqual(env.errors, [], game);
  console.log(`mp_fuzz: ${game} passed`);
}

(async () => {
  await fuzz('tarneeb', 21);
  await fuzz('400', 22);
  await fuzz('leekha', 23);
  await fuzz('trex', 24);
  console.log('mp_fuzz: all passed');
})().catch(e => { console.error(e); process.exit(1); });
