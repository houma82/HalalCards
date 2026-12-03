// Self-play data for the Expert reader's network: every decision with a choice, each legal card's inputs
// (src/leekha.cpp read_decisions) and the card actually played.
// Usage: node scripts/read_data.js --hands N --out prefix [--sims 1500] [--noise 0] [--seed 11] [--threads N]
// Writes prefix.meta (Int32 per decision: hand, seat, situation, legal count, index played) and prefix.feat
// (Float32, one row of inputs per legal card). The shipped weights came from --hands 6000 --seed 11 at Hard.
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (!isMainThread) {
  const W = new WebAssembly.Instance(new WebAssembly.Module(workerData.wasm), {}).exports;
  const NI = W.read_inputs();
  parentPort.on('message', ({ hands }) => {
    const metas = [], feats = [];
    for (const h of hands) {
      W.init((workerData.seed * 7919 + h * 104729 + 1) >>> 0);
      W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_totals(0, 0, 0, 0);
      W.start_hand(h % 4);
      for (let s = 0; s < 4; s++) W.set_persona(s, 1500, 0, 1, 1, 0.5, 0);
      const packs = [0, 1, 2, 3].map(s => W.ai_pass(s));
      for (let s = 0; s < 4; s++) W.set_persona(s, workerData.sims, workerData.noise, 1, 1, 0.5, 0);
      W.apply_passes(...packs);
      while (W.get_tricks_done() < 13) W.play(W.ai_move(W.get_turn()));
      const nd = W.read_decisions();
      const meta = new Int32Array(W.memory.buffer, W.read_meta_ptr(), 4 * nd);
      let rows = 0;
      for (let d = 0; d < nd; d++) { metas.push(h, meta[4 * d], meta[4 * d + 1], meta[4 * d + 2], meta[4 * d + 3]); rows += meta[4 * d + 2]; }
      feats.push(new Float32Array(W.memory.buffer, W.read_feat_ptr(), rows * NI).slice());
    }
    const all = new Float32Array(feats.reduce((a, f) => a + f.length, 0));
    let o = 0;
    for (const f of feats) { all.set(f, o); o += f.length; }
    parentPort.postMessage({ hands, meta: new Int32Array(metas), feat: all });
  });
} else {
  const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const nHands = Number(opt('--hands', 100)), out = opt('--out', null), seed = Number(opt('--seed', 11));
  const sims = Number(opt('--sims', 1500)), noise = Number(opt('--noise', 0));
  const threads = Number(opt('--threads', Math.max(1, os.cpus().length - 2)));
  if (!out || !(nHands > 0)) { console.error('usage: node scripts/read_data.js --hands N --out prefix [--sims 1500] [--noise 0] [--seed 11] [--threads N]'); process.exit(2); }
  const wasm = fs.readFileSync(path.join(__dirname, '..', 'web', 'leekha.wasm'));
  // Batches finish in any order; they are written in hand order so the files do not depend on the thread count.
  const done = new Map();
  let next = 0, written = 0, active = 0;
  const metaParts = [], featParts = [];
  const t0 = Date.now();
  const flush = () => {
    while (done.has(written)) {
      const r = done.get(written);
      done.delete(written);
      metaParts.push(Buffer.from(r.meta.buffer)); featParts.push(Buffer.from(r.feat.buffer));
      written += r.hands.length;
    }
  };
  for (let t = 0; t < threads; t++) {
    const w = new Worker(__filename, { workerData: { wasm, seed, sims, noise } });
    active++;
    const give = () => {
      if (next >= nHands) {
        w.terminate();
        if (--active === 0) {
          fs.writeFileSync(out + '.meta', Buffer.concat(metaParts)); fs.writeFileSync(out + '.feat', Buffer.concat(featParts));
          console.log(`${written} hands in ${((Date.now() - t0) / 1000).toFixed(0)} s: ${out}.meta, ${out}.feat`);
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
