'use strict';
// The multiplayer server's building blocks: seat turning, room codes and tokens, names, rules and the message checker.
const assert = require('assert');
const T = require('../server/turn.js');
const ids = require('../server/ids.js');
const P = require('../server/protocol.js');

// Turning: each player sees themselves at seat 0.
assert.deepStrictEqual([0, 1, 2, 3].map(s => T.seat(s, 1)), [3, 0, 1, 2]);
for (let p = 0; p < 4; p++) for (let s = 0; s < 4; s++) assert.strictEqual(T.unseat(T.seat(s, p), p), s);
assert.strictEqual(T.seat(-1, 2), -1);
assert.deepStrictEqual(T.seats(['a', 'b', 'c', 'd'], 1), ['b', 'c', 'd', 'a']);
assert.deepStrictEqual(T.teams([5, 9], 1), [9, 5]);
assert.deepStrictEqual(T.teams([5, 9], 2), [5, 9]);
assert.strictEqual(T.team(0, 1), 1);
assert.strictEqual(T.team(1, 3), 0);
assert.strictEqual(T.team(-1, 1), -1);

// Names: plain text only, invisible and direction-changing characters removed, at most 16 characters.
assert.strictEqual(P.cleanName('  Rami  '), 'Rami');
assert.strictEqual(P.cleanName('<img src=x onerror=alert(1)>'), 'img src=x onerro');
assert.strictEqual(P.cleanName('Ra‮mi\u0007'), 'Rami');
assert.strictEqual(P.cleanName('a⁦b⁩c​d﻿'), 'abcd');
assert.strictEqual(P.cleanName('a\n\tb'), 'a b');
assert.strictEqual(P.cleanName('علي'), 'علي');
assert.strictEqual(P.cleanName('😀'.repeat(20)), '😀'.repeat(16));
for (const bad of ['', '   ', '‮', '​⁠', 42, null, undefined, 'x'.repeat(201), '\ud800x'])
  assert.strictEqual(P.cleanName(bad), null, JSON.stringify(bad));

// Rules: only the game's keys, only allowed values, defaults for the rest, no prototype tricks.
const schema = { target: [41, 31], kaboot: [true, false] };
assert.deepStrictEqual(P.checkRules(schema, {}), { target: 41, kaboot: true });
assert.deepStrictEqual(P.checkRules(schema, { target: 31 }), { target: 31, kaboot: true });
assert.strictEqual(P.checkRules(schema, { target: 30 }), null);
assert.strictEqual(P.checkRules(schema, { target: '31' }), null);
assert.strictEqual(P.checkRules(schema, { other: 1 }), null);
assert.strictEqual(P.checkRules(schema, []), null);
assert.strictEqual(P.checkRules(schema, JSON.parse('{"__proto__":{"target":31}}')), null);
assert.strictEqual(({}).target, undefined);
{
  const tb = require('../server/games/tarneeb.js').rules;
  assert.strictEqual(P.checkRules(tb, {}).endMade, true, 'Tarneeb ends the hand at the made bid by default');
  assert.strictEqual(P.checkRules(tb, { endMade: false }).endMade, false);
  assert.strictEqual(P.checkRules(tb, { endMade: 1 }), null);
  assert.strictEqual(P.checkRules(tb, { endMade: 'yes' }), null);
}

// Origins: local pages only on a local server (wrangler dev --var DEV:1).
for (const o of ['https://houma82.github.io']) { assert.ok(P.allowedOrigin(o, false), o); assert.ok(P.allowedOrigin(o, true), o); }
for (const o of ['http://localhost', 'http://localhost:8000', 'http://127.0.0.1:5173']) {
  assert.ok(P.allowedOrigin(o, true), o + ' on a local server');
  assert.ok(!P.allowedOrigin(o, false), o + ' refused by the deployed server');
  assert.ok(!P.allowedOrigin(o), o + ' refused when nothing says the server is local');
}
for (const o of ['https://houma82.github.io.evil.com', 'https://evil.github.io', 'http://houma82.github.io', 'null', '',
  undefined, 'http://localhost.evil.com', 'http://localhost:8000/x', 'https://localhost'])
  assert.ok(!P.allowedOrigin(o, true), String(o));

// Version 2 added ping; names lose markup characters.
assert.strictEqual(P.VERSION, 7); // 7: Leekha's Expert bots
assert.deepStrictEqual(P.parseClient('{"t":"ping"}'), { t: 'ping' });
assert.strictEqual(P.parseClient('{"t":"ping","x":1}'), null);
assert.strictEqual(P.cleanName('<b>Ali</b> & "co"'), 'bAli/b co');
assert.strictEqual(P.cleanName("it's `x`"), 'its x');
assert.strictEqual(P.cleanName('<>&'), null);

// Messages.
const ok = o => assert.ok(P.parseClient(JSON.stringify(o)), JSON.stringify(o));
const no = x => assert.strictEqual(P.parseClient(typeof x === 'string' ? x : JSON.stringify(x)), null, typeof x === 'string' ? x.slice(0, 80) : JSON.stringify(x));
ok({ t: 'hello', v: P.VERSION, name: 'Rami' });
ok({ t: 'hello', v: 1, name: 'Rami', token: 'a'.repeat(32) });
ok({ t: 'sit', seat: 3 });
for (const t of ['stand', 'start', 'next', 'rematch', 'leave']) ok({ t });
ok({ t: 'setup', rules: { target: 31 }, bots: [null, { level: 'hard', style: 4 }, null, null], timer: 60 });
ok({ t: 'setup', rules: {}, bots: [null, { level: 'expert', style: 0 }, null, null], timer: 0 }); // the Room checks it against the game
ok({ t: 'move', m: { play: 37 } });
ok({ t: 'move', m: { bid: 8, suit: 2 } });
ok({ t: 'move', m: { pass: [1, 2, 3] } });
ok({ t: 'admit', id: 4, seat: 2 });
ok({ t: 'refuse', id: 4 });
ok({ t: 'ready', on: true });
ok({ t: 'ready', on: false });
ok({ t: 'kick', id: 1 });
ok({ t: 'kick', id: 1e9 });
for (const s of ['not json', '[]', 'null', '1', '{}', '{"t":1}']) no(s);
for (const t of ['nope', 'constructor', '__proto__', 'toString', 'hasOwnProperty']) no({ t });
no({ t: 'sit', seat: 4 });
no({ t: 'sit', seat: '1' });
no({ t: 'sit', seat: 1.5 });
no({ t: 'sit' });
no({ t: 'stand', x: 1 });
no({ t: 'hello', v: 1, name: 'R', token: 'A'.repeat(32) });
no({ t: 'hello', v: 1, name: 'R', token: 'a'.repeat(33) });
no({ t: 'hello', v: 1 });
no({ t: 'hello', v: -1, name: 'R' });
no({ t: 'setup', rules: [], bots: [null, null, null, null], timer: 0 });
no({ t: 'setup', rules: {}, bots: [null, null, null], timer: 0 });
no({ t: 'setup', rules: {}, bots: [null, null, null, { level: 'god', style: 0 }], timer: 0 });
no({ t: 'setup', rules: {}, bots: [null, null, null, { level: 'easy', style: 5 }], timer: 0 });
no({ t: 'setup', rules: {}, bots: [null, null, null, null], timer: 45 });
no({ t: 'move', m: { play: 52 } });
no({ t: 'move', m: { play: -1 } });
no({ t: 'move', m: [] });
no({ t: 'move', m: { pass: [1, 2, 3, 4] } });
no({ t: 'move', m: { a: 1, b: 2, c: 3, d: 4, e: 5 } });
no({ t: 'move', m: { play: { x: 1 } } });
no({ t: 'admit', id: 0, seat: 1 });
no({ t: 'refuse', id: 'x' });
no({ t: 'ready', on: 1 });
no({ t: 'ready' });
no({ t: 'ready', on: true, x: 1 });
no({ t: 'kick', id: 0 });
no({ t: 'kick', id: 1.5 });
no({ t: 'kick', id: '3' });
no({ t: 'kick', id: 3, seat: 1 });
no('{"t":"move","m":{"__proto__":{"x":1}}}');
no(JSON.stringify({ t: 'hello', v: 1, name: 'x'.repeat(3000) }));
no(JSON.stringify({ t: 'hello', v: 1, name: 'ع'.repeat(1100) })); // under 2048 characters, over 2048 bytes

(async () => {
  const codes = new Set();
  for (let i = 0; i < 1000; i++) {
    const c = ids.newCode(ids.randomBytes);
    assert.match(c, ids.CODE_RE);
    codes.add(c);
  }
  assert.ok(codes.size > 990);
  const t = ids.newToken(ids.randomBytes);
  assert.match(t, ids.TOKEN_RE);
  const h = await ids.hashToken(t);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.strictEqual(h, await ids.hashToken(t));
  assert.notStrictEqual(h, await ids.hashToken(ids.newToken(ids.randomBytes)));
  console.log('mp_protocol: all passed');
})().catch(e => { console.error(e); process.exit(1); });
