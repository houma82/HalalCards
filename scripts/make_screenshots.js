// Regenerates the manifest screenshots in web/ by playing a few tricks in headless Chrome.
// Run: node --experimental-websocket scripts/make_screenshots.js   (Node 22+ needs no flag)
// Needs Google Chrome; set CHROME to its binary if it isn't in the default macOS location.
// Build web/leekha.wasm first. Uses only Node built-ins.
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const WEB = path.join(__dirname, '..', 'web');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = [
  { file: 'screenshot-narrow.png', width: 390, height: 844, scale: 2, mobile: true },
  { file: 'screenshot-wide.png', width: 1280, height: 800, scale: 1, mobile: false },
];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function serve() {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
    const file = path.join(WEB, rel);
    if (!file.startsWith(WEB) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = m => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  return { send, close: () => ws.close() };
}

// Runs in the page: plays until it's your turn with a few cards on the table, then asks the coach.
const SETUP = `(async () => {
  S.settings.speed = 'off';
  for (let i = 0; i < 200 && S.phase !== 'pass'; i++) await sleep(50);
  await showHint(); await confirmPass();
  const ready = () => S.phase === 'play' && !S.busy && V.turn === 0;
  for (let i = 0; i < 2000; i++) {
    if (ready() && V.tricksDone >= 3 && V.trick.length >= 2) break;
    if (ready()) await humanPlay(V.legal[0]); else await sleep(30);
  }
  await showHint();
  hideBanner();
  return V.tricksDone;
})()`;

async function main() {
  if (!fs.existsSync(path.join(WEB, 'leekha.wasm'))) throw new Error('build web/leekha.wasm first (sh scripts/build.sh)');
  const server = await serve();
  const url = `http://127.0.0.1:${server.address().port}/leekha.html`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'leekha-shots-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      chrome.stderr.on('data', d => { buf += d; const m = buf.match(/DevTools listening on (ws:\S+)/); if (m) resolve(m[1]); });
      chrome.on('exit', c => reject(new Error(`Chrome exited (${c})`)));
    });
    const port = new URL(wsUrl).port;
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = await cdp(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    for (const s of SHOTS) {
      await page.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: s.scale, mobile: s.mobile });
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
      await page.send('Page.navigate', { url });
      await sleep(1500);
      const r = await page.send('Runtime.evaluate', { expression: SETUP, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'page setup failed');
      await sleep(300);
      const shot = await page.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(WEB, s.file), Buffer.from(shot.data, 'base64'));
      console.log(`wrote web/${s.file} (${s.width * s.scale}x${s.height * s.scale}, trick ${r.result.value + 1})`);
    }
    page.close();
  } finally {
    const exited = new Promise(r => chrome.once('exit', r));
    chrome.kill();
    await Promise.race([exited, sleep(5000)]);
    server.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
