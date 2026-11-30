'use strict';
// The Cloudflare entry and its config, read as text (Node cannot import wasm modules): every game's wasm is
// imported and mapped, both Durable Objects are bound and SQLite-backed, and nothing logs to Cloudflare.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const games = require('../server/games/index.js');

const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'worker.js'), 'utf8');
for (const m of Object.values(games)) {
  const imp = new RegExp(`^import (\\w+) from '\\.\\./web/${m.wasm.replace('.', '\\.')}';$`, 'm').exec(src);
  assert.ok(imp, `server/worker.js imports ../web/${m.wasm}`);
  assert.ok(src.includes(`'${m.wasm}': ${imp[1]}`), `server/worker.js maps ${m.wasm}`);
}
assert.ok(/^export \{ RoomObject, LimitObject \};$/m.test(src));

const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'server', 'wrangler.json'), 'utf8'));
assert.strictEqual(cfg.main, 'worker.js');
assert.deepStrictEqual(cfg.durable_objects.bindings, [{ name: 'ROOMS', class_name: 'RoomObject' }, { name: 'LIMITS', class_name: 'LimitObject' }]);
assert.deepStrictEqual(cfg.migrations, [{ tag: 'v1', new_sqlite_classes: ['RoomObject', 'LimitObject'] }]);
assert.deepStrictEqual(cfg.observability, { enabled: false });
assert.strictEqual(cfg.workers_dev, true);
assert.ok(!('vars' in cfg) && !('routes' in cfg), 'no secrets or routes in the repository config');
console.log('mp_worker: all passed');
