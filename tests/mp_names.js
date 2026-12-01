'use strict';
// Hostile player names: cleaned by the server and by the page, and drawn by I18n without markup.
const assert = require('assert');
const P = require('../server/protocol.js');
const MP = require('../web/mp.js');
global.localStorage = { getItem: () => null, setItem: () => {} };
const I18n = require('../web/i18n.js');
I18n.add(require('../web/text-common.js'));
I18n.init();

const HOSTILE = ['<img src=x onerror=alert(1)>', '"><script>alert(1)</script>', "a' onmouseover='x", '`${x}`', '&lt;b&gt;',
  '‮evil‬', '⁦x⁩', 'a\u0000b\u001b[31m', '​zero‍', 'x'.repeat(300), '<<<>>>', 'Ali'];
const BAD = /[<>&"'`\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿]/;

for (const h of HOSTILE) {
  const s = P.cleanName(h), c = MP.cleanName(h);
  assert.strictEqual(s, c, 'server and page clean alike: ' + h);
  if (s !== null) { assert.ok(!BAD.test(s), h); assert.ok(Array.from(s).length <= 16, h); }
}
// What the server sends, read by the page, then drawn.
const names = HOSTILE.map(h => P.cleanName(h)).filter(Boolean).map(n => MP.read(JSON.stringify({ t: 'notice', k: 'mp.back', p: { name: n } }), 'tarneeb').p.name);
for (const lang of ['en', 'ar']) {
  I18n.setLang(lang);
  for (const n of names) {
    I18n.setNames([null, n, n, n]);
    for (const s of [1, 2, 3]) {
      const shown = I18n.seatName(s);
      assert.ok(!/[<>&"'`]/.test(shown), shown);
      assert.ok(shown.startsWith('⁨') && shown.endsWith('⁩'), 'isolated: ' + shown);
      const line = I18n.tSeat('c.took', s);
      assert.ok(!/[<>&"'`]/.test(line.replace(/<\/?b>/g, '')), line);
      assert.ok(line.includes(n), 'the name is in the line');
    }
    assert.strictEqual(I18n.seatName(0), I18n.t('c.seat0'), 'seat 0 is always you');
  }
}
// setNames cleans markup again, whoever calls it.
I18n.setNames([null, '<b>x</b>', null, 3]);
assert.ok(!/[<>]/.test(I18n.seatName(1)));
assert.strictEqual(I18n.seatName(2), I18n.t('c.seat2'), 'null keeps the default name');
assert.strictEqual(I18n.seatName(3), I18n.t('c.seat3'), 'a non-string keeps the default name');
I18n.setNames(null);
assert.strictEqual(I18n.seatName(1), I18n.t('c.seat1'));
// mp-ui.js builds its dialogs with textContent only.
const ui = require('fs').readFileSync(require('path').join(__dirname, '..', 'web', 'mp-ui.js'), 'utf8');
assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(ui), 'mp-ui.js never builds HTML from strings');
assert.ok(/U\.styleNames\.map\(\(k, id\) => \[id, t\(k\)\]\)/.test(ui), 'mp-ui.js names bot styles with the page\'s keys');
// mp-page.js isolates names in notices and builds no HTML; every game page draws seat names through I18n.seatName.
const web = f => require('fs').readFileSync(require('path').join(__dirname, '..', 'web', f), 'utf8');
const pg = web('mp-page.js');
assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(pg), 'mp-page.js never builds HTML from strings');
assert.ok(/I18n\.isolate\(m\.p\.name\)/.test(pg), 'mp-page.js isolates names in notices');
for (const f of ['tarneeb.html', 'four-hundred.html', 'leekha.html', 'trex.html']) {
  const src = web(f), code = web(f.replace('.html', '.js'));
  assert.ok(/const name = s => I18n\.seatName\(s\);/.test(code), f + ' draws seat names through I18n.seatName');
  assert.ok(src.includes('<script src="mp-page.js"></script>'), f + ' loads mp-page.js');
}
console.log('mp_names: all passed');
