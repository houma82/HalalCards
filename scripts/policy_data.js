// Training data for the learned playout policy. Self-play at Normal (play 300 samples, no random
// moves; passing 1500 samples). At every decision with two or more legal cards, the search scores
// every card (analyze), and each card's features are recorded with its score; the bot then plays
// the search's best card. Writes one JSON object per line.
// Usage: node scripts/policy_data.js --hands N --out file [--policy 0|1] [--seed S] [--threads N] [--wasm file]
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (!isMainThread) {
  const W = new WebAssembly.Instance(new WebAssembly.Module(workerData.wasm), {}).exports;
  const OUT = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 128).slice(0, n));
  const NF = W.feat_count();
  const feats = () => Array.from(new Float32Array(W.memory.buffer, W.feat_ptr(), NF), x => Math.round(x * 1000) / 1000);
  parentPort.on('message', ({ hands }) => {
    const lines = [];
    for (const h of hands) {
      W.init((workerData.seed * 7919 + h * 104729 + 1) >>> 0);
      W.set_options(1, 1, 1, 1); W.set_solver(0, 200); W.set_policy(workerData.policy); W.set_totals(0, 0, 0, 0);
      W.start_hand(h % 4);
      for (let s = 0; s < 4; s++) W.set_persona(s, 1500, 0, 1, 1, 0.5, 0);
      const packs = [0, 1, 2, 3].map(s => W.ai_pass(s));
      for (let s = 0; s < 4; s++) W.set_persona(s, 300, 0, 1, 1, 0.5, 0);
      W.apply_passes(...packs);
      while (W.get_tricks_done() < 13) {
        const p = W.get_turn();
        const legal = OUT(W.legal_list(p));
        let card = legal[0];
        if (legal.length > 1) {
          W.set_policy(0); const pick = W.policy_pick(p); W.set_policy(workerData.policy);
          const pairs = OUT(2 * W.analyze(p, 300));
          const cards = [];
          let best = -Infinity;
          for (let i = 0; i < pairs.length; i += 2) {
            const c = pairs[i], s = pairs[i + 1] / 100;
            const sit = W.card_features(p, c);
            cards.push({ c, s, f: feats(), sit });
            if (s > best || (s === best && c < card)) { best = s; card = c; }
          }
          lines.push(JSON.stringify({ h, sit: cards[0].sit, pick, cards: cards.map(({ c, s, f }) => ({ c, s, f })) }));
        }
        W.play(card);
      }
    }
    parentPort.postMessage({ lines, n: hands.length });
  });
} else {
  const args = process.argv.slice(2);
  const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
  const nHands = Number(opt('--hands', 3000)), out = opt('--out', null);
  if (!out) { console.error('--out <file> is required'); process.exit(2); }
  const threads = Number(opt('--threads', Math.max(1, os.cpus().length - 2)));
  const wasm = fs.readFileSync(opt('--wasm', path.join(__dirname, '..', 'web', 'leekha.wasm')));
  const policy = Number(opt('--policy', 0)), seed = Number(opt('--seed', 1));
  const fd = fs.openSync(out, 'w');
  let next = 0, done = 0, active = threads, decisions = 0;
  const t0 = Date.now();
  for (let i = 0; i < threads; i++) {
    const w = new Worker(__filename, { workerData: { wasm, policy, seed } });
    const send = () => {
      if (next >= nHands) { w.terminate(); if (--active === 0) { fs.closeSync(fd); console.log(`\n${done} hands, ${decisions} decisions written to ${out}`); } return; }
      const hands = [];
      while (hands.length < 10 && next < nHands) hands.push(next++);
      w.postMessage({ hands });
    };
    w.on('message', m => {
      if (m.lines.length) fs.writeSync(fd, m.lines.join('\n') + '\n');
      done += m.n; decisions += m.lines.length;
      process.stderr.write(`\r  ${done} of ${nHands} hands, ${Math.round((Date.now() - t0) / 1000)} s   `);
      send();
    });
    w.on('error', e => { console.error(e); process.exit(1); });
    send();
  }
}
