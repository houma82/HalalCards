// Plays duplicate deals with two engines in lockstep. Started by scripts/tournament.js.
// Partnership: each deal is played twice, candidate on seats 0 and 2, then on seats 1 and 3.
// Individual (workerData.individual): four times, the candidate on one seat each time.
const { parentPort, workerData } = require('worker_threads');
const { gameOutcome, soloOutcome } = require('./tournament-stats');
const SOLO = !!workerData.individual;
const COPIES = SOLO ? [0, 1, 2, 3] : [0, 1];

function load(bytes) {
  const W = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
  return { W, out: n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 128).slice(0, n)) };
}
const eng = { base: load(workerData.baseBytes), cand: load(workerData.candBytes) };
const cfg = { base: workerData.baseCfg, cand: workerData.candCfg };
// A guest (workerData.guestCfg) plays seat 0 in every copy, in both engines' settings; its cards come from the baseline
// engine. It stands in for a weaker player at the table: the candidate is its partner in one copy, its opponents in the other.
const GUEST = workerData.guestCfg || null;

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
const DEFAULT_DIALS = { 1: [1.5, 0.9], 2: [3, 0.8], 3: [3, 1], 4: [3, 1] };

function setPersonas(side, passing) {
  const c = cfg[side], { W } = eng[side];
  const sims = passing ? c.passSims : c.sims;
  for (let s = 0; s < 4; s++) W.set_persona(s, sims, c.noise, c.ws, c.wp, c.wo, c.risk);
  // forget: per mille chance per trick that a small card fades (set_recall); 0 is perfect memory.
  if (c.forget !== undefined) for (let s = 0; s < 4; s++) W.set_recall(s, c.forget);
  if (c.style !== undefined) {
    for (let s = 0; s < 4; s++) W.set_style(s, c.style);
    const d = DEFAULT_DIALS[c.style];
    if (d && (c.tol !== undefined || c.rate !== undefined))
      W.set_style_dials(c.style, Math.round((c.tol ?? d[0]) * 1000), Math.round((c.rate ?? d[1]) * 1000));
  }
  if (GUEST) {
    const g = GUEST;
    W.set_persona(0, passing ? g.passSims : g.sims, g.noise, g.ws, g.wp, g.wo, g.risk);
    if (W.set_recall) W.set_recall(0, g.forget || 0);
    if (W.set_style) W.set_style(0, g.style || 0);
    if (W.set_belief) W.set_belief(0, 0);
    if (W.set_reader) W.set_reader(0, 0);
  }
}

// Plays one hand. The candidate plays seats s with s % 2 === cand, or in individual mode seat cand.
// k labels errors; seed fixes the cards (and the shared random stream), dealer and totals come from
// the game so far.
function playHand(k, seed, dealer, totals, cand, memory = null) {
  const isCand = s => (SOLO ? s === cand : s % 2 === cand);
  const sideOf = s => (isCand(s) ? 'cand' : 'base');
  const mover = s => (GUEST && s === 0 ? eng.base.W : eng[sideOf(s)].W);
  for (const side of ['cand', 'base']) {
    const { W } = eng[side];
    W.init(seed); // also resets personas, so they are set after this
    W.set_options(SOLO ? 0 : 1, 1, 1, 1);
    W.set_solver(cfg[side].solver, 200);
    if (cfg[side].policy !== undefined) W.set_policy(cfg[side].policy);
    if (cfg[side].jitter !== undefined) W.set_policy_jitter(Math.round(cfg[side].jitter * 1000));
    if (cfg[side].belief !== undefined) for (let s = 0; s < 4; s++) W.set_belief(s, Math.round(cfg[side].belief * 1000));
    if (cfg[side].read !== undefined) for (let s = 0; s < 4; s++) W.set_reader(s, Math.round(cfg[side].read * 1000));
    if (cfg[side].rmix !== undefined || cfg[side].rpool !== undefined)
      for (let s = 0; s < 4; s++) W.set_reader_opts(s, Math.round((cfg[side].rmix || 0) * 1000), cfg[side].rpool || 1);
    W.set_totals(...totals);
    if (memory && W.set_memory) for (let s = 0; s < 4; s++) W.set_memory(s, memory[s].tilt);
    W.start_hand(dealer);
  }
  checkSync(k, 'dealing');
  // By default both engines continue the dealing seed's random stream (common random numbers, which
  // makes small differences easier to detect). Independent streams are for checking the statistics.
  if (workerData.independentRng)
    for (const side of ['cand', 'base'])
      eng[side].W.set_seed(seed ^ (side === 'cand' ? 0x6a09e667 : 0xbb67ae85) ^ Math.imul(cand, 0x3c6ef372));

  const packs = [];
  for (let s = 0; s < 4; s++) {
    for (const side of ['cand', 'base']) setPersonas(side, true);
    packs.push(mover(s).ai_pass(s));
    for (const side of ['cand', 'base']) setPersonas(side, false);
  }
  for (const side of ['cand', 'base'])
    if (!eng[side].W.apply_passes(...packs)) throw new SyncError(`deal ${k}: ${side === 'cand' ? 'candidate' : 'baseline'} rejected the passes ${packs.join(', ')}`);
  checkSync(k, 'passing');

  while (eng.cand.W.get_tricks_done() < 13) {
    const seat = eng.cand.W.get_turn();
    const card = mover(seat).ai_move(seat);
    const rc = eng.cand.W.play(card), rb = eng.base.W.play(card);
    if (rc === -2 || rb === -2 || rc !== rb)
      throw new SyncError(`deal ${k}: card ${card} from seat ${seat} gave ${rc} on the candidate and ${rb} on the baseline`);
    checkSync(k, `seat ${seat} played card ${card}`);
  }
  const pts = [0, 1, 2, 3].map(s => eng.cand.W.get_hand_pts(s));
  const C = eng.cand.W;
  const candSeats = [0, 1, 2, 3].filter(isCand), baseSeats = [0, 1, 2, 3].filter(s => !isCand(s));
  const habits = C.habit_count ? candSeats.reduce((t, s) => t + C.habit_count(s), 0) : 0;
  // Points per side are per seat in individual mode (the baseline's three seats averaged).
  const sum = seats => seats.reduce((t, s) => t + pts[s], 0) / (SOLO ? seats.length : 1);
  return { pts, habits, qsTaker: C.get_qs_taker(), candPts: sum(candSeats), basePts: sum(baseSeats) };
}

const playGame = (k, cand) => playHand(k, dealSeed(k), k % 4, [0, 0, 0, 0], cand);

// A whole game to 101. Hand i of game g gets the same cards in both copies; whoever took the queen
// of spades deals next, as on the page.
const MAX_HANDS = 200;
function playWholeGame(g, cand) {
  const totals = [0, 0, 0, 0];
  let dealer = g % 4, candPts = 0, basePts = 0, habits = 0;
  const memory = [0, 1, 2, 3].map(() => ({ tilt: 0 }));
  for (let i = 0; i < MAX_HANDS; i++) {
    const h = playHand(`${g} hand ${i}`, dealSeed((dealSeed(g) + i) >>> 0), dealer, totals, cand, memory);
    for (let s = 0; s < 4; s++) totals[s] += h.pts[s];
    candPts += h.candPts;
    habits += h.habits;
    // Tilt, as the page keeps it: a Gambler that took the queen is bolder next hand.
    memory.forEach((m, s) => { m.tilt = h.qsTaker === s ? 1 : 0; });
    basePts += h.basePts;
    dealer = h.qsTaker;
    const end = SOLO ? soloOutcome(totals) : gameOutcome(totals);
    if (end.over) {
      const score = end.loser === -1 ? 0.5 : end.loser === cand ? 0 : 1;
      // Individual mode: candLoss 1 when the candidate lost, baseLoss the share of a loss per baseline seat.
      const candLoss = SOLO && end.loser === cand ? 1 : 0, baseLoss = SOLO && end.loser >= 0 && end.loser !== cand ? 1 / 3 : 0;
      return { hands: i + 1, totals, score, candLoss, baseLoss, candPts, basePts, habits };
    }
  }
  throw new Error(`game ${g} did not end after ${MAX_HANDS} hands`);
}

// Score is the candidate's share of the pair: 1 for a win, 0.5 for a draw, averaged over the seatings.
// Individual mode adds lossGap: a baseline seat's losses less the candidate's, averaged over the four.
function playGamePair(k) {
  const copies = COPIES.map(c => playWholeGame(k, c));
  const total = f => copies.reduce((t, c) => t + c[f], 0);
  return {
    k, score: total('score') / copies.length, hands: total('hands'), habits: total('habits'),
    candPts: total('candPts'), basePts: total('basePts'),
    ...(SOLO ? { candLoss: total('candLoss'), baseLoss: total('baseLoss'), lossGap: (total('baseLoss') - total('candLoss')) / copies.length } : {}),
    copies: copies.map(c => ({ hands: c.hands, totals: c.totals, score: c.score })),
  };
}

function playDeal(k) {
  const hs = COPIES.map(c => playGame(k, c));
  const total = f => hs.reduce((t, h) => t + h[f], 0);
  return { k, candPts: total('candPts'), basePts: total('basePts'), gain: (total('basePts') - total('candPts')) / hs.length, habits: total('habits') };
}

parentPort.on('message', ({ deals }) => {
  try {
    parentPort.postMessage({ results: deals.map(workerData.games ? playGamePair : playDeal) });
  } catch (e) {
    parentPort.postMessage({ error: e instanceof SyncError ? e.message : `engine error: ${e && e.message || e}`, sync: e instanceof SyncError });
  }
});
