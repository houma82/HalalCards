// Self-play data for the card-location network: at every decision with a choice, the deciding seat's inputs and
// where each card it cannot see really is (src/leekha.cpp belief_decisions).
// Usage: node scripts/belief_data.js --hands N --out prefix [--sims 1500] [--noise 0] [--seed 21] [--threads N] [--mix] [--belief]
// --belief: every seat plays as Expert, with the card-location model in src/belief_weights.h.
// --mix: each seat of each hand gets its own page level (Easy, Normal, Hard) and style, so the network also sees
// how weaker and styled players play.
// Writes prefix.bel (belief_record() bytes per decision) and prefix.hand (Int32 hand number per decision), in hand order.
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (!isMainThread) {
  const W = new WebAssembly.Instance(new WebAssembly.Module(workerData.wasm), {}).exports;
  const REC = W.belief_record();
  // Page levels (web/leekha.js DIFF): play samples, random moves, pass samples.
  const MIX_LEVELS = [[40, 0.22, 20], [60, 0.1, 1500], [1500, 0, 1500]];
  const pick = (h, s, k, n) => {
    let x = (workerData.seed * 0x9e3779b1 + h * 0x85ebca6b + s * 0xc2b2ae35 + k * 0x27d4eb2f) >>> 0;
    x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15; x = Math.imul(x, 0x846ca68b); x ^= x >>> 16;
    return (x >>> 0) % n;
  };
  parentPort.on('message', ({ hands }) => {
    const ids = [], parts = [];
    for (const h of hands) {
      W.init((workerData.seed * 7919 + h * 104729 + 1) >>> 0);
      W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_totals(0, 0, 0, 0);
      W.start_hand(h % 4);
      const lv = [0, 1, 2, 3].map(s => (workerData.mix ? MIX_LEVELS[pick(h, s, 0, 3)] : [workerData.sims, workerData.noise, 1500]));
      // Half the mixed seats are Steady (0), the rest one of the four other styles.
      if (workerData.mix) for (let s = 0; s < 4; s++) { const r = pick(h, s, 1, 8); W.set_style(s, r < 4 ? 0 : r - 3); }
      for (let s = 0; s < 4; s++) W.set_persona(s, lv[s][2], workerData.mix ? lv[s][1] : 0, 1, 1, 0.5, 0);
      const packs = [0, 1, 2, 3].map(s => W.ai_pass(s));
      for (let s = 0; s < 4; s++) W.set_persona(s, lv[s][0], lv[s][1], 1, 1, 0.5, 0);
      if (workerData.belief) for (let s = 0; s < 4; s++) W.set_belief(s, 1000);
      W.apply_passes(...packs);
      while (W.get_tricks_done() < 13) W.play(W.ai_move(W.get_turn()));
      const nd = W.belief_decisions();
      for (let d = 0; d < nd; d++) ids.push(h);
      parts.push(new Uint8Array(W.memory.buffer, W.belief_data_ptr(), nd * REC).slice());
    }
    const all = new Uint8Array(parts.reduce((a, f) => a + f.length, 0));
    let o = 0;
    for (const f of parts) { all.set(f, o); o += f.length; }
    parentPort.postMessage({ hands, ids: new Int32Array(ids), data: all });
  });
} else {
  const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const nHands = Number(opt('--hands', 100)), out = opt('--out', null), seed = Number(opt('--seed', 21));
  const sims = Number(opt('--sims', 1500)), noise = Number(opt('--noise', 0));
  const mix = args.includes('--mix'), belief = args.includes('--belief');
  const threads = Number(opt('--threads', Math.max(1, os.cpus().length - 2)));
  if (!out || !(nHands > 0)) { console.error('usage: node scripts/belief_data.js --hands N --out prefix [--sims 1500] [--noise 0] [--seed 21] [--threads N]'); process.exit(2); }
  const wasm = fs.readFileSync(path.join(__dirname, '..', 'web', 'leekha.wasm'));
  const done = new Map();
  let next = 0, written = 0, active = 0;
  const idParts = [], dataParts = [];
  const t0 = Date.now();
  const flush = () => {
    while (done.has(written)) {
      const r = done.get(written);
      done.delete(written);
      idParts.push(Buffer.from(r.ids.buffer)); dataParts.push(Buffer.from(r.data.buffer));
      written += r.hands.length;
    }
  };
  for (let t = 0; t < threads; t++) {
    const w = new Worker(__filename, { workerData: { wasm, seed, sims, noise, mix, belief } });
    active++;
    const give = () => {
      if (next >= nHands) {
        w.terminate();
        if (--active === 0) {
          fs.writeFileSync(out + '.hand', Buffer.concat(idParts)); fs.writeFileSync(out + '.bel', Buffer.concat(dataParts));
          console.log(`${written} hands in ${((Date.now() - t0) / 1000).toFixed(0)} s: ${out}.bel, ${out}.hand`);
        }
        return;
      }
      const hands = [];
      for (let i = 0; i < 5 && next < nHands; i++) hands.push(next++);
      w.postMessage({ hands });
    };
    w.on('message', r => { done.set(r.hands[0], r); flush(); give(); });
    give();
  }
}
