'use strict';
// Shared by the multiplayer tests.
const fs = require('fs');
const path = require('path');
const games = require('../server/games/index.js');
const P = require('../server/protocol.js');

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

module.exports = { games, instantiate, seededRandom, VERSION: P.VERSION };
