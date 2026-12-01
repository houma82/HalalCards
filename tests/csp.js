// The Content Security Policy: every page carries the same policy before any script or style, runs no
// inline script, and every script it loads is in the service worker's offline list.
const fs = require('fs');
const path = require('path');
const WEB = path.join(__dirname, '..', 'web');
const read = f => fs.readFileSync(path.join(WEB, f), 'utf8');

const POLICY = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self'; " +
  'connect-src \'self\' https://halalcards-rooms.houma.workers.dev wss://halalcards-rooms.houma.workers.dev http://127.0.0.1:8787 ws://127.0.0.1:8787; ' +
  "worker-src 'self'; child-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'";
const PAGES = ['index.html', 'leekha.html', 'tarneeb.html', 'four-hundred.html', 'trex.html'];

let fails = 0;
const ok = (c, msg) => { if (!c) { fails++; console.log('FAIL ' + msg); } };

const sw = read('sw.js');
const listed = new Set([...sw.matchAll(/'\.\/([^']*)'/g)].map(m => m[1]));
const scripts = new Set();
for (const f of PAGES) {
  const src = read(f);
  const metas = [...src.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g)];
  ok(metas.length === 1, `${f} has one policy`);
  if (metas.length) {
    ok(metas[0][1] === POLICY, `${f} has the policy`);
    const at = metas[0].index;
    ok(at < src.indexOf('<script') && at < src.indexOf('<style') && at < src.indexOf('<link'), `${f} sets the policy before any script, style or link`);
  }
  ok(!/<script(?![^>]*\ssrc=)[^>]*>/.test(src), `${f} has no inline script`);
  ok(!/<[a-z][^>]*\son[a-z]+\s*=/i.test(src), `${f} has no inline event handler`);
  for (const m of src.matchAll(/<script src="([^"]+)"><\/script>/g)) scripts.add(m[1]);
}
for (const s of scripts) {
  ok(fs.existsSync(path.join(WEB, s)), `${s} exists`);
  ok(listed.has(s), `sw.js lists ${s}`);
}
for (const f of PAGES) ok(listed.has(f), `sw.js lists ${f}`);
// Markup built in script: an inline handler or a javascript: URL would be refused at run time.
for (const f of fs.readdirSync(WEB).filter(x => x.endsWith('.js'))) {
  const src = read(f);
  ok(!/['"`][^'"`\n]*<[a-z][^>]*\son[a-z]+=/i.test(src), `${f} builds no inline event handler`);
  ok(!/javascript:/i.test(src), `${f} has no javascript: URL`);
  ok(!/\beval\(|new Function\(/.test(src), `${f} uses no eval`);
}

console.log(fails ? `${fails} failures` : 'csp: all passed');
process.exit(fails ? 1 : 0);
