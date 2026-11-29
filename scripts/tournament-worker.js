// Plays duplicate deals with two engines in lockstep. Started by scripts/tournament.js.
// Each deal is played twice: candidate on seats 0 and 2, then on seats 1 and 3.
const { parentPort, workerData } = require('worker_threads');
const { gameOutcome } = require('./tournament-stats');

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

// Must match styleTol and styleRate in src/leekha.cpp, so a missing tol= or rate= keeps the default.
const DEFAULT_DIALS = { 1: [1.5, 0.9], 2: [3, 0.8], 3: [2, 0.9], 4: [2, 0.8], 5: [3, 0.9] };

function setPersonas(side, sims) {
  const c = cfg[side], { W } = eng[side];
  for (let s = 0; s < 4; s++) W.set_persona(s, sims, c.noise, c.ws, c.wp, c.wo, c.risk);
  if (c.style === undefined) return;
  for (let s = 0; s < 4; s++) W.set_style(s, c.style);
  const d = DEFAULT_DIALS[c.style];
  if (d && (c.tol !== undefined || c.rate !== undefined))
    W.set_style_dials(c.style, Math.round((c.tol ?? d[0]) * 1000), Math.round((c.rate ?? d[1]) * 1000));
}

// Plays one hand. Seats s with s % 2 === candParity are played by the candidate. k labels errors;
// seed fixes the cards (and the shared random stream), dealer and totals come from the game so far.
function playHand(k, seed, dealer, totals, candParity, memory = null) {
  const sideOf = s => (s % 2 === candParity ? 'cand' : 'base');
  for (const side of ['cand', 'base']) {
    const { W } = eng[side];
    W.init(seed); // also resets personas, so they are set after this
    W.set_options(1, 1, 1, 1);
    W.set_solver(cfg[side].solver, 200);
    if (cfg[side].policy !== undefined) W.set_policy(cfg[side].policy);
    if (cfg[side].jitter !== undefined) W.set_policy_jitter(Math.round(cfg[side].jitter * 1000));
    W.set_totals(...totals);
    if (memory && W.set_memory) for (let s = 0; s < 4; s++) W.set_memory(s, memory[s].grudge, memory[s].tilt);
    W.start_hand(dealer);
  }
  checkSync(k, 'dealing');
  // By default both engines continue the dealing seed's random stream (common random numbers, which
  // makes small differences easier to detect). Independent streams are for checking the statistics.
  if (workerData.independentRng)
    for (const side of ['cand', 'base'])
      eng[side].W.set_seed(seed ^ (side === 'cand' ? 0x6a09e667 : 0xbb67ae85) ^ (candParity ? 0x3c6ef372 : 0));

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
  const C = eng.cand.W;
  const habits = C.habit_count ? C.habit_count(candParity) + C.habit_count(candParity + 2) : 0;
  return { pts, habits, giver: C.queen_giver ? C.queen_giver() : -1, qsTaker: C.get_qs_taker(), candPts: pts[candParity] + pts[candParity + 2], basePts: pts[1 - candParity] + pts[3 - candParity] };
}

const playGame = (k, candParity) => playHand(k, dealSeed(k), k % 4, [0, 0, 0, 0], candParity);

// A whole game to 101. Hand i of game g gets the same cards in both copies; whoever took the queen
// of spades deals next, as on the page.
const MAX_HANDS = 200;
function playWholeGame(g, candParity) {
  const totals = [0, 0, 0, 0];
  let dealer = g % 4, candPts = 0, basePts = 0, habits = 0;
  const memory = [0, 1, 2, 3].map(() => ({ grudge: -1, left: 0, tilt: 0 }));
  for (let i = 0; i < MAX_HANDS; i++) {
    const h = playHand(`${g} hand ${i}`, dealSeed((dealSeed(g) + i) >>> 0), dealer, totals, candParity, memory);
    for (let s = 0; s < 4; s++) totals[s] += h.pts[s];
    candPts += h.candPts;
    habits += h.habits;
    // Grudges and tilt, as the page keeps them: an Avenger that took the queen from someone other
    // than its partner targets the giver for 3 hands.
    const taker = h.qsTaker;
    memory.forEach((m, s) => { m.tilt = taker === s ? 1 : 0; if (m.left > 0 && --m.left === 0) m.grudge = -1; });
    if (taker >= 0 && cfg[taker % 2 === candParity ? 'cand' : 'base'].style === 5 && h.giver >= 0 && h.giver !== (taker ^ 2))
      Object.assign(memory[taker], { grudge: h.giver, left: 3 });
    basePts += h.basePts;
    dealer = h.qsTaker;
    const end = gameOutcome(totals);
    if (end.over) {
      const score = end.loser === -1 ? 0.5 : end.loser === candParity ? 0 : 1;
      return { hands: i + 1, totals, score, candPts, basePts, habits };
    }
  }
  throw new Error(`game ${g} did not end after ${MAX_HANDS} hands`);
}

// Score is the candidate's share of the pair: 1 for a win, 0.5 for a draw, averaged over both seatings.
function playGamePair(k) {
  const copies = [playWholeGame(k, 0), playWholeGame(k, 1)];
  return {
    k, score: (copies[0].score + copies[1].score) / 2, hands: copies[0].hands + copies[1].hands, habits: copies[0].habits + copies[1].habits,
    candPts: copies[0].candPts + copies[1].candPts, basePts: copies[0].basePts + copies[1].basePts,
    copies: copies.map(c => ({ hands: c.hands, totals: c.totals, score: c.score })),
  };
}

function playDeal(k) {
  const g1 = playGame(k, 0), g2 = playGame(k, 1);
  const candPts = g1.candPts + g2.candPts, basePts = g1.basePts + g2.basePts;
  return { k, candPts, basePts, gain: (basePts - candPts) / 2, habits: g1.habits + g2.habits };
}

parentPort.on('message', ({ deals }) => {
  try {
    parentPort.postMessage({ results: deals.map(workerData.games ? playGamePair : playDeal) });
  } catch (e) {
    parentPort.postMessage({ error: e instanceof SyncError ? e.message : `engine error: ${e && e.message || e}`, sync: e instanceof SyncError });
  }
});
