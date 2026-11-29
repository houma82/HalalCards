// Plays duplicate deals with two engines in lockstep. Started by scripts/tournament.js.
// Each deal is played twice: candidate on seats 0 and 2, then on seats 1 and 3.
const { parentPort, workerData } = require('worker_threads');

function load(bytes) {
  const W = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
  return { W, out: n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 128).slice(0, n)) };
}
const eng = { base: load(workerData.baseBytes), cand: load(workerData.candBytes) };
const cfg = { base: workerData.baseCfg, cand: workerData.candCfg };

class SyncError extends Error {}

// Both engines get the same seed so they deal the same cards; it depends only on the deal number.
function dealSeed(k) {
  let x = (k + 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

function describe({ W, out }) {
  const hands = [0, 1, 2, 3].map(s => out(W.hand_list(s)).join(','));
  const trick = [];
  for (let i = 0, n = W.get_trick_len(); i < n; i++) trick.push(W.get_trick_card(i));
  const pts = [0, 1, 2, 3].map(s => W.get_hand_pts(s)).join(',');
  return `hands ${hands.join(' | ')}; trick ${trick.join(',') || 'empty'}; turn ${W.get_turn()}; tricks ${W.get_tricks_done()}; points ${pts}; queen ${W.get_qs_taker()}`;
}

function checkSync(k, step) {
  const a = describe(eng.cand), b = describe(eng.base);
  if (a !== b) throw new SyncError(`deal ${k}: engines out of sync after ${step}\n  candidate: ${a}\n  baseline:  ${b}`);
}

function setPersonas(side, sims) {
  const c = cfg[side];
  for (let s = 0; s < 4; s++) eng[side].W.set_persona(s, sims, c.noise, c.ws, c.wp, c.wo, c.risk);
}

// Seats s with s % 2 === candParity are played by the candidate.
function playGame(k, candParity) {
  const sideOf = s => (s % 2 === candParity ? 'cand' : 'base');
  for (const side of ['cand', 'base']) {
    const { W } = eng[side];
    W.init(dealSeed(k)); // also resets personas, so they are set after this
    W.set_options(1, 1, 1, 1);
    W.set_solver(cfg[side].solver, 200);
    if (cfg[side].policy !== undefined) W.set_policy(cfg[side].policy);
    if (cfg[side].jitter !== undefined) W.set_policy_jitter(Math.round(cfg[side].jitter * 1000));
    W.set_totals(0, 0, 0, 0);
    W.start_hand(k % 4);
  }
  checkSync(k, 'dealing');
  // By default both engines continue the dealing seed's random stream (common random numbers, which
  // makes small differences easier to detect). Independent streams are for checking the statistics.
  if (workerData.independentRng)
    for (const side of ['cand', 'base'])
      eng[side].W.set_seed(dealSeed(k) ^ (side === 'cand' ? 0x6a09e667 : 0xbb67ae85) ^ (candParity ? 0x3c6ef372 : 0));

  const packs = [];
  for (let s = 0; s < 4; s++) {
    const side = sideOf(s);
    setPersonas(side, cfg[side].passSims);
    packs.push(eng[side].W.ai_pass(s));
    setPersonas(side, cfg[side].sims);
  }
  for (const side of ['cand', 'base'])
    if (!eng[side].W.apply_passes(...packs)) throw new SyncError(`deal ${k}: ${side === 'cand' ? 'candidate' : 'baseline'} rejected the passes ${packs.join(', ')}`);
  checkSync(k, 'passing');

  while (eng.cand.W.get_tricks_done() < 13) {
    const seat = eng.cand.W.get_turn();
    const card = eng[sideOf(seat)].W.ai_move(seat);
    const rc = eng.cand.W.play(card), rb = eng.base.W.play(card);
    if (rc === -2 || rb === -2 || rc !== rb)
      throw new SyncError(`deal ${k}: card ${card} from seat ${seat} gave ${rc} on the candidate and ${rb} on the baseline`);
    checkSync(k, `seat ${seat} played card ${card}`);
  }
  const pts = [0, 1, 2, 3].map(s => eng.cand.W.get_hand_pts(s));
  return { candPts: pts[candParity] + pts[candParity + 2], basePts: pts[1 - candParity] + pts[3 - candParity] };
}

function playDeal(k) {
  const g1 = playGame(k, 0), g2 = playGame(k, 1);
  const candPts = g1.candPts + g2.candPts, basePts = g1.basePts + g2.basePts;
  return { k, candPts, basePts, gain: (basePts - candPts) / 2 };
}

parentPort.on('message', ({ deals }) => {
  try {
    parentPort.postMessage({ results: deals.map(playDeal) });
  } catch (e) {
    parentPort.postMessage({ error: e instanceof SyncError ? e.message : `engine error: ${e && e.message || e}`, sync: e instanceof SyncError });
  }
});
