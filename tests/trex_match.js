// The Trex match script: the same engine on both sides plays identical copies (gain exactly 0, half the
// games), a Hard bot beats rule-of-thumb play, and an engine that deals differently stops the run.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'trex_match.js');
const WASM = path.join(ROOT, 'web', 'trex.wasm');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trex-match-'));
const run = args => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

try {
  // Self-play: both copies of every game are identical.
  const j1 = path.join(tmp, 'self.json');
  let r = run(['--cand', WASM, '--base', WASM, '--games', '4', '--threads', '2', '--json', j1]);
  assert.strictEqual(r.status, 0, r.stderr);
  const a = JSON.parse(fs.readFileSync(j1, 'utf8'));
  assert.strictEqual(a.pairs, 4);
  assert.strictEqual(a.deals, 80, 'Kingdoms games are 20 deals');
  assert.strictEqual(a.gain, 0, 'self-play gains nothing');
  for (const k of Object.keys(a.byContract)) assert.strictEqual(a.byContract[k].gain, 0, 'contract ' + k);
  assert.strictEqual(a.winRate, 0.5);

  // Individual mode and Complex games run too, and self-play is still even.
  r = run(['--cand', WASM, '--base', WASM, '--games', '3', '--threads', '2', '--mode', 'solo', '--kind', 'complex', '--json', j1]);
  assert.strictEqual(r.status, 0, r.stderr);
  const b = JSON.parse(fs.readFileSync(j1, 'utf8'));
  assert.strictEqual(b.deals, 24, 'Complex games are 8 deals');
  assert.strictEqual(b.gain, 0);
  assert.strictEqual(b.winRate, 0.5);

  // Search against rule-of-thumb play.
  r = run(['--cand', WASM, '--base', WASM, '--cand-level', 'hard', '--base-level', 'policy', '--deals', '60', '--threads', '2', '--json', j1]);
  assert.strictEqual(r.status, 0, r.stderr);
  const c = JSON.parse(fs.readFileSync(j1, 'utf8'));
  assert.strictEqual(c.deals, 60);
  assert(c.gain > 0, 'Hard gains over rule-of-thumb play: ' + c.gain);

  // An engine whose dealing differs stops the run.
  const drift = path.join(tmp, 'drift.wasm');
  execFileSync(process.env.CLANG || 'clang', ['--target=wasm32', '-O3', '-std=c++17', '-nostdlib', '-fno-exceptions', '-fno-rtti',
    '-mbulk-memory', '-Wl,--no-entry', '-Wl,-z,stack-size=1048576', '-fuse-ld=lld', '-DTREX_TEST_DRIFT', '-o', drift,
    path.join(ROOT, 'src', 'trex.cpp')]);
  r = run(['--cand', WASM, '--base', drift, '--games', '1', '--threads', '1']);
  assert.notStrictEqual(r.status, 0, 'a drifting engine must stop the run');
  assert(/engines disagree/.test(r.stderr), r.stderr);

  // An engine that chooses a contract its owner has already played stops the run.
  const repeat = path.join(tmp, 'repeat.wasm');
  execFileSync(process.env.CLANG || 'clang', ['--target=wasm32', '-O3', '-std=c++17', '-nostdlib', '-fno-exceptions', '-fno-rtti',
    '-mbulk-memory', '-Wl,--no-entry', '-Wl,-z,stack-size=1048576', '-fuse-ld=lld', '-DTREX_TEST_REPEAT', '-o', repeat,
    path.join(ROOT, 'src', 'trex.cpp')]);
  r = run(['--cand', repeat, '--base', WASM, '--games', '1', '--threads', '1']);
  assert.notStrictEqual(r.status, 0, 'a repeated contract must stop the run');
  assert(/contract \d+ not open/.test(r.stderr), r.stderr);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('trex_match: all passed');
