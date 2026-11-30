'use strict';
// Every message a player receives, checked against what that player may see before the hand ends:
// no other hand's cards, no hidden bid suits, no hand record, no tokens or token hashes.
const assert = require('assert');
const H = require('./mp_helpers.js');

(async () => {
  const env = H.newEnv({ seed: 11 });
  const problems = [];
  const deliver = env.room.onSend;
  env.room.onSend = (cid, text) => {
    deliver(cid, text);
    const msg = JSON.parse(text), room = env.room, c = room.conns.get(cid), p = c && room.person(c.pid);
    if (msg.t !== 'welcome' && /[0-9a-f]{32}/.test(text)) problems.push('token or hash in ' + msg.t);
    if (!p || msg.t === 'handOver') return;
    if (/"(dealt|deal|record|moves|hash|suits)"/.test(text)) problems.push('hand record field in ' + msg.t);
    if (!room.st.hand || room.st.phase !== 'hand') return;
    const own = p.waiting || p.seat < 0 ? [] : room.game.view(p.seat, false).hand;
    const played = room.st.hand.moves.filter(([, m]) => m.play !== undefined).map(([, m]) => m.play);
    const seen = new Set([...own, ...played, -1]);
    const scan = (x, key) => {
      if (Array.isArray(x) && ['hand', 'legal', 'trick', 'lastTrick'].includes(key)) {
        for (const card of x) if (!seen.has(card)) problems.push(`card ${card} in ${msg.t}.${key}`);
      } else if (x && typeof x === 'object') for (const k of Object.keys(x)) scan(x[k], k);
    };
    scan(msg, '');
    if (msg.t === 'event' && msg.move.suit !== undefined && msg.seat !== 0) problems.push("another player's bid suit");
  };
  await env.room.create('tarneeb');
  const a = await env.join('Ali'), b = await env.join('Badr');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 1 });
  await a.send({ t: 'setup', rules: { suitLimit: true }, bots: [null, null, null, null], timer: 0 });
  await a.send({ t: 'start' });
  const c = await env.join('Cara'); // a spectator until the host seats them, which never happens here
  assert.ok(await H.drive(env, [a, b], () => env.room.st.handNo >= 4));
  assert.deepStrictEqual(problems, []);
  assert.deepStrictEqual(env.errors, []);
  assert.ok(a.last('handOver').record.dealt.every(h => h.length === 13));
  assert.ok(c.all('view').length > 0 && c.all('view').every(m => m.V.hand.length === 0));
  console.log('mp_privacy: all passed');
})().catch(e => { console.error(e); process.exit(1); });
