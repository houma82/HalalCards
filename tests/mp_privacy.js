'use strict';
// Every message a player receives in each game, checked against what that player may see before the hand
// ends: no other hand's cards, no other player's pass or double, no hidden bid suits, no hand record, no tokens or hashes.
const assert = require('assert');
const H = require('./mp_helpers.js');

const GAMES = [['tarneeb', { suitLimit: true }], ['400', {}], ['leekha', {}], ['trex', { complex: true }], ['trex', { partnership: false }]];

async function check(game, rules) {
  const env = H.newEnv({ seed: 11 });
  const problems = [];
  const deliver = env.room.onSend;
  env.room.onSend = (cid, text) => {
    deliver(cid, text);
    const msg = JSON.parse(text), room = env.room, c = room.conns.get(cid), p = c && room.person(c.pid);
    if (msg.t !== 'welcome' && /[0-9a-f]{32}/.test(text)) problems.push('token or hash in ' + msg.t);
    if (!p || msg.t === 'handOver') return;
    if (/"(dealt|deal|record|moves|hash|suits|passes)"/.test(text)) problems.push('hand record field in ' + msg.t);
    if (msg.t === 'event' && msg.seat !== 0 && (msg.move.suit !== undefined || Array.isArray(msg.move.pass) || msg.move.double !== undefined))
      problems.push("another player's bid suit, pass or double (even that one was declared)");
    if (msg.t === 'view' && room.game.phase() === 'double' && (msg.V.doubled.length || (msg.V.myDouble !== -1 && !(p.seat >= 0 && !p.waiting))))
      problems.push('a double shown before the reveal');
    // Who has declared would show who holds the king of hearts or a queen, so only your own flag is sent.
    if (msg.t === 'view' && Array.isArray(msg.V.dblDone) && msg.V.dblDone.some((d, i) => d && i !== 0))
      problems.push("another seat's doubling progress");
    if (!room.st.hand || room.st.phase !== 'hand') return;
    const seated = !p.waiting && p.seat >= 0;
    const own = seated ? room.game.view(p.seat, false).hand : [];
    const mine = room.st.hand.moves.find(([s, m]) => seated && s === p.seat && m.pass);
    const played = room.st.hand.moves.filter(([, m]) => m.play !== undefined).map(([, m]) => m.play);
    const seen = new Set([...own, ...played, ...(mine ? mine[1].pass : []), -1]);
    const scan = (x, key) => {
      if (Array.isArray(x) && ['hand', 'legal', 'trick', 'lastTrick', 'passed', 'received'].includes(key)) {
        for (const card of x) if (!seen.has(card)) problems.push(`card ${card} in ${msg.t}.${key}`);
      } else if (x && typeof x === 'object') for (const k of Object.keys(x)) scan(x[k], k);
    };
    scan(msg, '');
  };
  await env.room.create(game);
  const a = await env.join('Ali'), b = await env.join('Badr');
  await a.send({ t: 'sit', seat: 0 });
  await b.send({ t: 'sit', seat: 1 });
  await a.send({ t: 'setup', rules, bots: [null, null, null, null], timer: 0 });
  await b.send({ t: 'ready', on: true });
  await a.send({ t: 'start' });
  const c = await env.join('Cara'); // a spectator until the host seats them, which never happens here
  assert.ok(await H.drive(env, [a, b], () => env.room.st.handNo >= 4), game);
  assert.deepStrictEqual(problems, [], game);
  assert.deepStrictEqual(env.errors, [], game);
  assert.ok(a.last('handOver').record.dealt.every(h => h.length === 13), game);
  assert.ok(c.all('view').length > 0 && c.all('view').every(m => m.V.hand.length === 0), game);
  console.log(`mp_privacy: ${game} passed`);
}

(async () => {
  for (const [game, rules] of GAMES) await check(game, rules);
  console.log('mp_privacy: all passed');
})().catch(e => { console.error(e); process.exit(1); });
