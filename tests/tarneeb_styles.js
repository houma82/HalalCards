// Tarneeb bot styles: habits after the search, Steady unchanged, the coach unaffected.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));

// Exports and defaults.
W.init(1);
for (let s = 0; s < 4; s++) { assert.strictEqual(W.get_style(s), 0); assert.strictEqual(W.habit_count(s), 0); }
W.set_style(1, 3); assert.strictEqual(W.get_style(1), 3);
W.set_style(2, 9); assert.strictEqual(W.get_style(2), 0, 'unknown styles are Steady');
W.init(2); assert.strictEqual(W.get_style(1), 0, 'init resets styles');
console.log('tarneeb styles: exports ok');
