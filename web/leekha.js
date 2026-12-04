// The Leekha page (leekha.html): loaded after the shared scripts, as the page's inline script was.
I18n.init();
const t = I18n.t, tn = I18n.tn, tSeat = I18n.tSeat;

const RANKS = ['2','3','4','5','6','7','8','9','10','11','12','13','1']; // 1 is the ace, the highest card
const QS = 36, TD = 21;
const name = s => I18n.seatName(s); // online, other players' names (cleaned and isolated)
const POS = ['bottom', 'right', 'top', 'left'];
const DISPLAY_SUIT_ORDER = [2, 3, 0, 1]; // spades, hearts, clubs, diamonds: colours alternate
// Every style plays to Steady's objective; character comes from the engine's habits (set_style).
// Names and descriptions are lk.style.<key>.name and .desc.
// i18n-keys: lk.style.steady.name lk.style.steady.desc lk.style.careful.name lk.style.careful.desc lk.style.gambler.name lk.style.gambler.desc lk.style.loyal.name lk.style.loyal.desc lk.style.loner.name lk.style.loner.desc
const STYLES = { steady: { id: 0 }, careful: { id: 1 }, gambler: { id: 2 }, loyal: { id: 3 }, loner: { id: 4 } };
const styleName = k => t('lk.style.' + k + '.name'), styleDesc = k => t('lk.style.' + k + '.desc');
// passSims: samples while choosing a pass. Below 32 the engine uses the passing rule of thumb instead
// of simulating; simulated passing measured +1.27 points per hand at Normal (2026-11-29).
const DIFF = {
  easy: { sims: 40, noise: 0.22, passSims: 20 },
  normal: { sims: 60, noise: 0.10, passSims: 1500 }, // set so each level beats the one below about 75% of games
  hard: { sims: 1500, noise: 0, passSims: 1500 },
  // Hard with imagined deals drawn from the card-location network (set_belief): 62.4% of whole games against Hard
  // and 53.2% against the reader that was Expert before (2026-12-03), at Hard's speed.
  expert: { sims: 1500, noise: 0, passSims: 1500, belief: 1000 },
};

const suitOf = c => Math.floor(c / 13), rankOf = c => c % 13;
const isLeekha = c => c === QS || c === TD;
// i18n-keys: c.colorLc0 c.colorLc1 c.colorLc2 c.colorLc3
const label = c => t('c.card', { color: t('c.colorLc' + suitOf(c)), rank: RANKS[rankOf(c)] });
const longName = label;
// Messages are kept as { k, p, s, n } and turned into text when drawn, so a language switch rewrites
// them. Params named card*, cards*, seat* and seats* hold card codes and seat numbers.
function param(k, v, plain) {
  if (k.startsWith('cards')) return plain ? v.map(label).join(t('c.listSep')) : v.map(c => chip(c)).join('');
  if (k.startsWith('card')) return plain ? label(v) : chip(v);
  if (k.startsWith('seats')) return v.map(name).join(t('c.and'));
  if (k.startsWith('seat')) return name(v);
  if (k === 'suit') return plain ? t('c.colorLc' + v) : UI.dot(v, t('c.colorLc' + v)) + ' ' + t('c.colorLc' + v);
  return v;
}
function logLine(e, plain) {
  if (!e) return '';
  if (typeof e === 'string') return e;
  if (e.parts) return e.parts.map(x => logLine(x, plain)).join(' ');
  const p = {};
  for (const [k, v] of Object.entries(e.p || {})) p[k] = param(k, v, plain);
  return e.n !== undefined ? tn(e.k, e.n, p) : e.s !== undefined ? tSeat(e.k, e.s, p) : t(e.k, p);
}
const E = (k, p, more) => ({ k, p, ...more });
const signed = n => '+' + n;
const chip = (c, extra = '') => `<span class="cc s${suitOf(c)}${isLeekha(c) ? ' lk' : ''}${extra}" role="img" aria-label="${label(c)}" title="${label(c)}" dir="ltr">${RANKS[rankOf(c)]}</span>`;
const logText = e => logLine(e, true); // words instead of chips, for labels and copied text
const sleep = ms => new Promise(r => setTimeout(r, ms));
const $ = id => document.getElementById(id);

// The engine runs in a Web Worker. eng() calls one export; V is the latest table snapshot.
let worker = null, V = null, seq = 0;
const pending = new Map();
function eng(fn, ...args) { return engOut(null, fn, ...args); }
// out: values the worker writes to OUT before the call (load_deal reads its deal from there).
function engOut(out, fn, ...args) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage(out ? { id, fn, args, out } : { id, fn, args });
  });
}
function onEngineMessage(e) {
  const { id, error, r, list, view } = e.data;
  const p = pending.get(id);
  pending.delete(id);
  if (!p) return;
  if (error) { p.reject(new Error(error)); return; }
  if (!M.on) V = view; // online, V comes from the server and the engine only replays finished hands
  p.resolve({ r, list });
}
const call = async (fn, ...args) => (await eng(fn, ...args)).r;
const list = async (fn, ...args) => (await eng(fn, ...args)).list;

const S = {
  settings: { mode: 'team', passRestrict: true, queenFirst: true, avoid: true, levels: [null, 'normal', 'normal', 'normal'],
              styles: [null, 'steady', 'loyal', 'gambler'] },
  totals: [0, 0, 0, 0], lastHand: [0, 0, 0, 0], dealer: 0, handNo: 0,
  phase: 'idle', selected: new Set(), received: new Set(), passed: [], botPasses: [],
  busy: false, raised: null, undo: [], played: new Set(), log: [], hintCard: null, alts: [], shownTrick: null, gameOver: null,
  gameId: null, gameInfo: null, dealNo: 0, claimAt: null, claimer: -1, claimHands: null, coachRun: { checked: 0, mistakes: 0, lost: 0 }, undoUsed: false,
};

// One level per bot. Settings saved before that hold a single difficulty, which becomes all three.
const LEVEL_NAMES = ['easy', 'normal', 'hard', 'expert'];
function fixLevels(st) {
  const d = LEVEL_NAMES.includes(st.difficulty) ? st.difficulty : 'normal';
  const ok = !('difficulty' in st) && Array.isArray(st.levels) && st.levels.length === 4 && st.levels.slice(1).every(l => LEVEL_NAMES.includes(l));
  st.levels = ok ? st.levels : [null, d, d, d];
  delete st.difficulty;
}
function loadSettings() {
  try {
    const raw = localStorage.getItem('leekha-settings');
    if (raw) Object.assign(S.settings, JSON.parse(raw));
  } catch (e) {}
  fixLevels(S.settings);
  for (const k of AppSettings.KEYS) delete S.settings[k]; // play options live in AppSettings now
}
// Only solo play saves: online, S.settings holds the room's rules.
function saveSettings() {
  if (M.on) return;
  try { localStorage.setItem('leekha-settings', JSON.stringify(S.settings)); } catch (e) {}
}

// ---------- Statistics ----------
const GAME = 'leekha';

// ---------- Online play ----------
// M.on: this page plays a room on the server. V then comes from the server's view (turned so you are seat 0)
// in the engine worker's shape, moves are sent, and the engine only replays finished hands for the review.
// Online, S.settings holds the room's rules.
const M = MPPage.state();
const STYLE_KEYS = Object.keys(STYLES); // in engine id order, 0 to 4
// The rules the host can set, with the settings dialog's labels; the first option is the server's default.
const LK_RULES = [
  { rule: 'partnership', label: 'lk.legendGame', options: [[true, 'lk.partnership'], [false, 'lk.individual']] },
  { rule: 'passRestrict', label: 'lk.passRestrict', options: [[true, 'mp.yes'], [false, 'mp.no']] },
  { rule: 'queenFirst', label: 'lk.queenFirst', options: [[true, 'mp.yes'], [false, 'mp.no']] },
  { rule: 'avoid', label: 'lk.avoid', options: [[true, 'mp.yes'], [false, 'mp.no']] },
  // Solo these are the player's app settings; online the whole table plays by the host's choice.
  { rule: 'endPoints', label: 'c.stopAtPoints', options: [[true, 'mp.yes'], [false, 'mp.no']] },
  { rule: 'endClaim', label: 'c.claimEnd', options: [[true, 'mp.yes'], [false, 'mp.no']] },
];
// Solo and online hands are kept apart; each change rereads its store, so two open tabs keep each other's hands.
const STORE = Stats.store(() => localStorage, 'leekha-stats');
const STORE_ONLINE = Stats.store(() => localStorage, 'leekha-stats-online');

function team() { return S.settings.mode === 'team'; }

// passing: each bot simulates its pass with its own level's passSims instead of its card-play sims.
async function setBots(passing) {
  const st = S.settings;
  for (let s = 1; s < 4; s++) {
    const p = STYLES[st.styles[s]] || STYLES.steady, d = DIFF[st.levels[s]] || DIFF.normal;
    await call('set_persona', s, passing ? d.passSims : d.sims, d.noise, 1, 1, 0.5, 0);
    await call('set_style', s, p.id);
    await call('set_belief', s, d.belief || 0);
  }
}

async function pushEngineSettings() {
  const st = S.settings;
  await call('set_options', team() ? 1 : 0, st.passRestrict ? 1 : 0, st.queenFirst ? 1 : 0, st.avoid ? 1 : 0);
  await call('set_solver', 0, 200); // card play uses heuristic playouts: the endgame solver showed no strength gain
  await setBots();
  await call('set_persona', 0, 1200, 0, 1, 1, 0.5, 0); // coach evaluates your seat with a neutral style
}

async function newGame() {
  S.busy = true;
  await pushEngineSettings();
  S.totals = [0, 0, 0, 0];
  S.memory = [0, 1, 2, 3].map(() => ({ tilt: 0 }));
  S.lastHand = [0, 0, 0, 0];
  S.handNo = 0;
  S.gameOver = null;
  S.gameId = Stats.newId();
  S.gameInfo = { id: S.gameId, levels: S.settings.levels.slice(1), rules: { mode: S.settings.mode, passRestrict: S.settings.passRestrict, queenFirst: S.settings.queenFirst, avoid: S.settings.avoid } };
  S.dealer = Math.floor(Math.random() * 4);
  await startHand();
}

async function startHand() {
  S.busy = true;
  await stopBestLine();
  S.handNo++;
  S.dealNo++; S.claimAt = null; S.coachRun = { checked: 0, mistakes: 0, lost: 0 }; S.undoUsed = false;
  await call('set_totals', ...S.totals);
  await call('start_hand', S.dealer);
  Sound.newDeal();
  S.played.clear(); S.log = []; S.selected.clear(); S.received.clear(); S.passed = [];
  S.hintCard = null; S.alts = []; S.shownTrick = null; S.raised = null;
  S.phase = 'dealing';
  render(E('c.dealing'));
  await setBots(true);
  for (let s = 1; s < 4; s++) await call('set_memory', s, S.memory[s].tilt);
  S.botPasses = [0];
  S.myPass = undefined;
  for (let s = 1; s < 4; s++) S.botPasses.push(await call('ai_pass', s));
  await setBots();
  await call('save_state', 1);
  S.undo = [undoPoint('pass', 1)];
  S.busy = false;
  S.phase = 'pass';
  setCoach('');
  setMsg(E('lk.pickPass', { seat: 1 }));
  render('');
}

function unpack(p) { return [p & 63, (p >> 8) & 63, (p >> 16) & 63]; }

async function confirmPass() {
  if (S.phase !== 'pass' || S.busy || S.selected.size !== 3) return;
  const cs = [...S.selected];
  if (M.on) { // the server checks the pass; a refused one comes back as an error and the selection stays
    if (M.conn.send({ t: 'move', m: { pass: cs } })) { S.busy = true; setMsg(''); render(); } else setMsg(E('mp.reconnecting'), true);
    return;
  }
  S.busy = true;
  if (!(await call('valid_pass', 0, ...cs))) {
    S.busy = false;
    setMsg(E('lk.badPass'), true);
    return;
  }
  const sorted = cs.slice().sort((a, b) => a - b); // pass_analyze packs cards lowest first
  tallyCheck(await coachCheck(), sorted[0] | (sorted[1] << 8) | (sorted[2] << 16));
  const mine = cs[0] | (cs[1] << 8) | (cs[2] << 16);
  S.myPass = mine;
  await call('apply_passes', mine, S.botPasses[1], S.botPasses[2], S.botPasses[3]);
  S.busy = false;
  const got = unpack(S.botPasses[3]);
  S.received = new Set(got);
  S.passed = cs;
  S.selected.clear();
  S.alts = [];
  setCoach('');
  // Play waits until you've seen what you were passed.
  S.phase = 'received';
  S.log.push(E('lk.passedYou', { seat: 3, cards: got }));
  setMsg(E('lk.passedYouMsg', { seat: 3, cards: got }));
  render('');
  $('btnStartPlay').focus();
}

function startPlay() {
  if (S.phase !== 'received') return;
  S.phase = 'play';
  setMsg('');
  if (M.on) { render(myTurnOnline() ? E('c.yourTurn') : ''); maybeAutoPlay(); return; } // the server runs the bots
  render();
  runBots();
}

async function runBots() {
  if (S.busy) return;
  S.busy = true;
  while (S.phase === 'play' && !handOver()) {
    if (!M.on && AppSettings.get().claimEnd && V.trick.length === 0 && V.tricksDone <= 11) { // a last trick plays itself anyway
      const p = await call('claim_seat');
      if (p >= 0) { showClaim(p); return; }
    }
    const turn = V.turn;
    if (turn === 0) break;
    render(E('c.thinking', {}, { s: turn }));
    const [card] = await Promise.all([call('ai_move', turn), sleep(420 * pace())]);
    await doPlay(card);
  }
  S.busy = false;
  if (S.phase === 'play' && handOver()) endHand();
  else {
    render(V.turn === 0 ? E('c.yourTurn') : '');
    maybeAutoPlay();
  }
}

// End the hand early: the player on lead holds only winners. Show every hand, then play out at once.
async function showClaim(p) {
  S.phase = 'claim';
  S.claimer = p;
  const hands = [];
  for (let s = 0; s < 4; s++) hands.push(await list('hand_list', s));
  S.claimHands = hands;
  drawClaim();
  $('claimPanel').hidden = false;
  S.busy = false;
  render(E('c.holdsAll', {}, { s: p }));
}
function drawClaim() {
  const p = S.claimer, hands = S.claimHands;
  $('claimTitle').textContent = tSeat('c.claimTitle', p, { n: 13 - V.tricksDone });
  $('claimWhy').textContent = tSeat('c.claimWhy', p);
  const order = [p, 0, 1, 2, 3].filter((s, i, a) => a.indexOf(s) === i);
  $('claimHands').innerHTML = order.map(s => {
    const cs = hands[s].slice().sort((a, b) => sortKey(a) - sortKey(b));
    return `<div class="${s === p ? 'claimer' : ''}"><span class="who">${name(s)}</span>${cs.length ? cs.map(c => chip(c)).join('') : t('c.noCards')}</div>`;
  }).join('');
}
async function finishClaim() {
  if (S.phase !== 'claim' || S.busy) return;
  S.busy = true;
  $('claimPanel').hidden = true;
  S.claimAt = V.tricksDone * 4;
  const n = 13 - V.tricksDone;
  while (V.tricksDone < 13) await call('play', await call('claim_move'));
  S.log.push(E('c.claimTook', { n }, { s: S.claimer }));
  S.phase = 'play';
  S.busy = false;
  endHand();
}

// The hand is over after 13 tricks, or, with the setting on, once all 36 points are taken.
function handOver() {
  if (V.tricksDone >= 13) return true;
  return !M.on && AppSettings.get().stopAtPoints && V.trick.length === 0 && V.pts.reduce((a, b) => a + b, 0) === 36;
}

async function maybeAutoPlay() {
  if (S.phase !== 'play' || S.busy || V.turn !== 0 || !V.legal.length) return;
  let card = -1;
  const st = AppSettings.get();
  if (st.autoForced && V.legal.length === 1) card = V.legal[0];
  else if (st.autoEquiv && V.legal.length > 1) card = M.on ? (V.auto ?? -1) : await call('auto_card', 0);
  if (card < 0) { Sound.turn('p' + V.histLen); return; }
  const hand = S.handNo, at = V.histLen;
  render(E(V.legal.length === 1 ? 'c.onlyCard' : 'c.sameCards', { card }));
  await sleep(M.on ? 1000 : 450 * pace() + 150); // online a fixed wait, so the timing says nothing
  // Skip if anything moved on meanwhile (you played, undid, or started a new hand).
  if (S.handNo !== hand || V.histLen !== at || S.busy || S.phase !== 'play' || V.turn !== 0) return;
  humanPlay(card, true);
}

async function doPlay(card) {
  const seat = V.turn;
  const from = sourceRect(seat, card);
  const r = await call('play', card);
  if (r === -2) return false;
  S.played.add(card);
  if (r >= 0) {
    const cards = V.lastTrick.slice();
    const leader = V.lastLeader;
    const pts = cards.reduce((a, c) => a + (c === QS ? 13 : c === TD ? 10 : suitOf(c) === 3 ? 1 : 0), 0);
    S.shownTrick = { cards, leader, winner: r };
    const n = V.tricksDone;
    S.log.push({ parts: [E('c.led', { n, card: cards[0] }, { s: leader }), pts ? E('lk.tookPts', { pts: signed(pts) }, { s: r }) : E('c.took', {}, { s: r })] });
    render(pts ? E('lk.takesPts', { pts: signed(pts) }, { s: r }) : E('c.takes', {}, { s: r }));
    await flyIn(seat, from);
    await sleep(1150 * pace());
    await sweepTo(r);
    S.shownTrick = null;
  } else {
    render();
    await flyIn(seat, from);
  }
  return true;
}

// ---------- Animations ----------
// Speed scales card movement and the pauses between plays. Off keeps short pauses but no movement.
// Names are c.speed.<key>. i18n-keys: c.speed.slow c.speed.normal c.speed.fast c.speed.off
const SPEEDS = {
  slow: { move: 1.6, pace: 1.5 },
  normal: { move: 1, pace: 1 },
  fast: { move: 0.55, pace: 0.55 },
  off: { move: 0, pace: 0.45 },
};
const speed = () => SPEEDS[AppSettings.get().speed] || SPEEDS.normal;
const pace = () => speed().pace;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)'); // i18n-ok

function sourceRect(seat, card) {
  const el = seat === 0 ? document.querySelector(`#hand [data-card="${card}"]`) : $('seat' + seat);
  return el ? el.getBoundingClientRect() : null;
}
function centerOf(r) { return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
function settle(anim) { return anim.finished.catch(() => {}); }

async function flyIn(seat, from) {
  const el = $('slot' + seat).firstElementChild;
  if (el) Sound.play('card');
  const m = speed().move;
  if (!el || !from || !m) return;
  if (reducedMotion.matches) {
    await settle(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150 * m }));
    return;
  }
  const to = el.getBoundingClientRect(), a = centerOf(from), b = centerOf(to);
  // Your card keeps its size from the hand; bot cards start small at the seat.
  const k = seat === 0 ? from.width / to.width : 0.45;
  await settle(el.animate([
    { transform: `translate(${a.x - b.x}px, ${a.y - b.y}px) scale(${k})`, opacity: seat === 0 ? 1 : 0.4 }, // i18n-ok
    { transform: 'none', opacity: 1 },
  ], { duration: 280 * m, easing: 'cubic-bezier(.2,.7,.3,1)' }));
}

async function sweepTo(winner) {
  Sound.play('trick');
  const m = speed().move;
  if (!m) return;
  const cards = [0, 1, 2, 3].map(s => $('slot' + s).firstElementChild).filter(Boolean);
  if (reducedMotion.matches) {
    await Promise.all(cards.map(el => settle(el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150 * m, fill: 'forwards' }))));
    return;
  }
  const t = centerOf($('seat' + winner).getBoundingClientRect());
  await Promise.all(cards.map((el, i) => {
    const c = centerOf(el.getBoundingClientRect());
    return settle(el.animate([
      { transform: 'none', opacity: 1 },
      { transform: `translate(${t.x - c.x}px, ${t.y - c.y}px) scale(.35)`, opacity: 0 }, // i18n-ok
    ], { duration: 380 * m, delay: i * 25 * m, easing: 'cubic-bezier(.5,0,.75,.4)', fill: 'forwards' }));
  }));
}

// Mouse: one click plays. Touch, pen and keyboard: the first tap raises the card, a second plays it.
let lastPointer = 'mouse';
function tapCard(card, e) {
  const direct = lastPointer === 'mouse' && e.detail > 0;
  if (direct || S.raised === card) { humanPlay(card); return; }
  S.raised = card;
  setMsg(E('c.tapAgain', { card }));
  render();
}
function lowerCard() {
  if (S.raised === null) return;
  S.raised = null;
  setMsg('');
  render();
}

// ---------- Undo and replay ----------
// Each undo point pairs an engine save slot with the page state at that moment.
function undoPoint(phase, slot) {
  return {
    phase, slot, totals: S.totals.slice(), lastHand: S.lastHand.slice(), dealer: S.dealer, handNo: S.handNo,
    played: [...S.played], log: S.log.slice(), received: [...S.received], passed: S.passed.slice(), botPasses: S.botPasses.slice(),
    memory: S.memory.map(m => ({ ...m })), coachRun: { ...S.coachRun }, claimAt: S.claimAt,
  };
}
async function restorePoint(p) {
  await stopBestLine();
  await call('load_state', p.slot);
  Object.assign(S, {
    phase: p.phase, totals: p.totals.slice(), lastHand: p.lastHand.slice(), dealer: p.dealer, handNo: p.handNo,
    played: new Set(p.played), log: p.log.slice(), received: new Set(p.received), passed: (p.passed || []).slice(), botPasses: p.botPasses.slice(),
    memory: p.memory.map(m => ({ ...m })), coachRun: { ...p.coachRun }, claimAt: p.claimAt ?? null,
    gameOver: null, selected: new Set(), hintCard: null, alts: [], shownTrick: null, raised: null,
  });
  setCoach('');
}
const canUndo = () => !S.busy && S.undo.length > 0 && (S.phase === 'handEnd' || (S.phase === 'play' && V.turn === 0));
const canReplay = () => !S.busy && S.undo.length > 0 && (S.phase === 'play' || S.phase === 'handEnd');

async function undo() {
  if (!canUndo()) return;
  // The bottom point is the start of passing: undoing your first card goes back there.
  // Forced cards are skipped: going back to a turn with one legal card would just replay it.
  let p = S.undo.length > 1 ? S.undo.pop() : S.undo[0];
  while (p.forced) p = S.undo.length > 1 ? S.undo.pop() : S.undo[0]; // the bottom point (passing) is never forced
  S.busy = true;
  S.undoUsed = true;
  $('dlgHand').close();
  await restorePoint(p);
  S.busy = false;
  setMsg(p.phase === 'pass' ? E('lk.backToPass', { seat: 1 }) : E('c.tookBack'));
  render(p.phase === 'pass' ? '' : E('c.yourTurn'));
}

async function replayHand() {
  if (!canReplay()) return;
  S.busy = true;
  S.undoUsed = true;
  $('dlgHand').close();
  S.undo.length = 1;
  await restorePoint(S.undo[0]);
  Sound.newDeal(true);
  S.busy = false;
  setMsg(E('lk.replaying', { seat: 1 }));
  render('');
}

async function humanPlay(card, auto = false) {
  if (S.phase !== 'play' || S.busy || V.turn !== 0) return;
  S.raised = null;
  const legal = V.legal;
  if (!legal.includes(card)) return;
  if (M.on) {
    if (M.conn.send({ t: 'move', m: { play: card } })) { S.busy = true; S.received.clear(); setMsg(''); render(); } else setMsg(E('mp.reconnecting'), true);
    return;
  }
  S.busy = true;
  const slot = 2 + V.tricksDone; // slot 1 is the start of passing, 2 to 14 your plays
  await call('save_state', slot);
  S.undo.push({ ...undoPoint('play', slot), forced: legal.length === 1 || auto });
  if (legal.length > 1 && !auto) {
    const r = tallyCheck(await coachCheck(), card);
    if ($('chkFlag').checked && r && r.best !== card && r.d >= 1.5) setCoach(E('lk.stronger', { card: r.best, d: r.d.toFixed(1) }), true);
    else setCoach('');
  } else setCoach('');
  S.received.clear();
  S.hintCard = null; S.alts = [];
  setMsg('');
  await doPlay(card);
  S.busy = false;
  if (handOver()) endHand();
  else runBots();
}

async function showHint() {
  if (M.on) return;
  if (S.busy) { setCoach(E('c.waitTurn')); return; }
  if (S.phase === 'pass') {
    S.busy = true;
    setCoach(E('c.coachThinking'));
    const got = await coachCheck();
    S.busy = false;
    if (!got || !got.length) { setCoach(E('c.coachFailed')); return; }
    const alts = got.map(a => ({ p: a.x, s: a.s }));
    S.alts = alts.map(a => ({ cards: unpack(a.p), s: a.s }));
    const best = unpack(alts[0].p);
    S.selected = new Set(best);
    setCoach(E('lk.suggestedPass', { cards: best }));
    setMsg(E('lk.passQ', { cards: best, seat: 1 }));
    render();
    return;
  }
  if (S.phase !== 'play' || V.turn !== 0) { setCoach(E('c.waitTurn')); return; }
  S.busy = true;
  setCoach(E('c.coachThinking'));
  render();
  const pairs = await list('analyze', 0, 1500);
  S.busy = false;
  const n = pairs.length / 2;
  const alts = [];
  for (let i = 0; i < n; i++) alts.push({ c: pairs[2 * i], s: pairs[2 * i + 1] / 100 });
  alts.sort((a, b) => b.s - a.s);
  S.alts = alts;
  S.hintCard = alts[0].c;
  const best = n === 1 ? E('c.onlyLegal', { card: alts[0].c }) : E('c.bestPlayIs', { card: alts[0].c });
  const notes = await readingNotes();
  setCoach(notes.length ? { parts: [best, '<br>', ...notes] } : best);
  render();
}

// What the card-location model guesses about the hidden cards, as at most three coach notes (web/leekha-reading.js).
// i18n-keys: lk.readLeekha lk.readVoid
async function readingNotes() {
  try {
    const P = await list('belief_marginals', 0, 0, 1, 1000);
    return LeekhaReading.read(P).map(x => x.kind === 'leekha'
      ? E('lk.readLeekha', { card: x.card, seat: x.seat, pct: x.pct })
      : E('lk.readVoid', { seat: x.seat, suit: x.suit, pct: x.pct }, { s: x.seat }));
  } catch (e) { return []; } // the reading is extra: a failure leaves the best card on its own
}

// The coach's view of your current decision, worked out once per position and shared by the
// flag, the passing hint and statistics. It starts as soon as the decision is yours.
let check = null;
const checkKey = () => `${S.dealNo}:${S.phase}:${V.histLen}`;
function wantsCheck() {
  if (M.on) return false;
  return S.phase === 'pass' || (S.phase === 'play' && V.turn === 0 && V.legal.length > 1 && !handOver());
}
function coachCheck() {
  const key = checkKey();
  if (check && check.key === key) return check.promise;
  const pass = S.phase === 'pass';
  const promise = list(pass ? 'pass_analyze' : 'analyze', 0, pass ? 200 : 700).then(o => {
    const a = [];
    for (let i = 0; i < o.length; i += 2) a.push({ x: o[i], s: o[i + 1] / 100 });
    return a.sort((p, q) => q.s - p.s);
  }).catch(() => null); // a failed check must never block your play
  check = { key, promise };
  return promise;
}
// Adds one decision to the hand's coach figures; returns the coach's best and how much better it was.
function tallyCheck(alts, choice) {
  const mine = alts && alts.find(a => a.x === choice);
  if (!mine) return null;
  const best = alts[0], d = best.s - mine.s;
  S.coachRun.checked++;
  S.coachRun.lost += Math.max(0, d);
  if (best.x !== choice && d >= 1.5) S.coachRun.mistakes++;
  return { best: best.x, d };
}

// A second engine copy works out the perfect-play figure for statistics, so play never waits for it.
let pworker = null, pseq = 0, perfectToken = 0;
const ppending = new Map();
function peng(fn, args, out) {
  return new Promise((resolve, reject) => {
    const id = ++pseq;
    ppending.set(id, { resolve, reject });
    pworker.postMessage({ id, fn, args, out });
  });
}
// setOut's values ride with the next call: the worker writes OUT after each call (its table
// snapshot), so values sent ahead in a call of their own would be overwritten.
let nextOut = null;
const papi = {
  call: async (fn, ...a) => { const o = nextOut; nextOut = null; return (await peng(fn, a, o)).r; },
  list: async (fn, ...a) => (await peng(fn, a)).list,
  setOut: async v => { nextOut = v; },
};
async function runPerfect(gameId, n, finishId) {
  if (!pworker) return;
  const token = ++perfectToken;
  try {
    // Queued together, so a new hand started meanwhile cannot slip between these reads.
    const [dealt, hist, leader] = await Promise.all([
      Promise.all([0, 1, 2, 3].map(s => list('dealt_list', s))),
      Promise.all([...Array(V.histLen)].map((_, i) => call('history_card', i))),
      call('deal_leader'),
    ]);
    const r = S.gameInfo.rules, solo = r.mode !== 'team';
    const rec = {
      rules: { partnership: solo ? 0 : 1, passRestrict: r.passRestrict ? 1 : 0, queenFirst: r.queenFirst ? 1 : 0, avoid: r.avoid ? 1 : 0 },
      solo, dealt, leader, hist, claimAt: S.claimAt,
    };
    const lost = await Stats.perfectLeekha(papi, rec, { stale: () => token !== perfectToken });
    if (token === perfectToken) STORE.change(st => Stats.setPerfect(st, gameId, n, finishId, lost));
  } catch (e) {} // the figure stays missing
}

// Statistics use the rules the game started with: settings applied while a bot is thinking are
// saved at once but reach the engine only with the next game.
const gameTeam = () => S.gameInfo.rules.mode === 'team';
// Your result: the highest score loses; in partnership the losing player's team loses.
function resultForYou(go) { return Stats.onlineResult('leekha', { over: go }, gameTeam()); }
function recordStats() {
  const hand = { n: S.handNo, undo: S.undoUsed ? 1 : 0, coach: { ...S.coachRun }, pts: S.lastHand[0], team: gameTeam() ? S.lastHand[0] + S.lastHand[2] : null };
  const finishId = STORE.change(st => {
    const f = Stats.recordHand(st, S.gameInfo, hand);
    if (S.gameOver) Stats.finishGame(st, S.gameId, resultForYou(S.gameOver));
    return f;
  });
  runPerfect(S.gameId, S.handNo, finishId);
}

// Online: the server's record of the hand goes to the online store, and its perfect-play figure is worked out
// from the same record. A watcher (not seated, or waiting for a seat) has no hand of their own.
function recordOnlineStats(m) {
  if (!M.lobby || !M.lobby.seated || M.lobby.waiting) return;
  const o = Stats.onlineHand('leekha', m, S.settings), n = S.handNo;
  const r = STORE_ONLINE.change(st => Stats.recordOnline(st, { code: M.code, n, ...o }));
  if (!r || !pworker) return;
  const token = ++perfectToken;
  Stats.perfectLeekha(papi, o.perfect, { stale: () => token !== perfectToken })
    .then(lost => { if (token === perfectToken) STORE_ONLINE.change(st => Stats.setPerfect(st, r.id, n, r.finishId, lost)); })
    .catch(e => console.error('online perfect play', e));
}

function gameOutcome() {
  const tot = S.totals, max = Math.max(...tot);
  if (max < 101) return null;
  const top = [0, 1, 2, 3].filter(s => tot[s] === max);
  if (team()) {
    const teams = new Set(top.map(s => s % 2));
    let losing;
    if (teams.size === 1) losing = [...teams][0];
    else {
      const a = tot[0] + tot[2], b = tot[1] + tot[3];
      if (a === b) return { text: E('lk.drawTeams'), losers: top };
      losing = a > b ? 0 : 1;
    }
    const losers = top.filter(s => s % 2 === losing);
    return { text: E(losing === 0 ? 'lk.teamLoses' : 'lk.teamWins', { seats: losers, max }), losers };
  }
  if (top.length > 1) return { text: E('lk.drawSeats', { seats: top, max }), losers: top };
  return { text: top[0] === 0 ? E('lk.youLose', { max }) : E('lk.loses', { max }, { s: top[0] }), losers: top };
}

function endHand() {
  S.phase = 'handEnd';
  if (V.tricksDone < 13) S.log.push(E('lk.allTaken', { n: V.tricksDone }));
  const pts = V.pts.slice();
  S.lastHand = pts;
  for (let s = 0; s < 4; s++) S.totals[s] += pts[s];
  const q = V.qsTaker;
  S.dealer = q >= 0 ? q : (S.dealer + 1) % 4;
  // Memory for the bots' moods: a Gambler that took the queen is bolder next hand.
  S.memory.forEach((m, s) => { m.tilt = q === s ? 1 : 0; });
  S.gameOver = gameOutcome();
  try { recordStats(); } catch (e) {} // statistics must never stop the game
  render('');
  S.bestLine = null;
  fillHandDialog();
  Sound.end(S.gameOver ? lkResult(S.gameOver) : null);
  $('dlgHand').showModal();
  computeBestLine();
}

// ---------- Best play column ----------
// Each player's points if all four had played perfectly with every card visible, from the deal
// after passing. Computed one card at a time, so a new hand, undo or replay can stop it.
let lineToken = 0;
function fillHandDialog() {
  $('handTitle').textContent = S.gameOver ? t('c.gameOver') : t('c.handDone', { n: S.handNo });
  $('handResult').innerHTML = S.gameOver ? logLine(S.gameOver.text) : tSeat('lk.qsDeals', S.dealer, { card: chip(QS) });
  renderHandTable();
  const b = $('btnNext');
  $('btnHandHome').hidden = !S.gameOver;
  if (M.on && S.gameOver) { b.textContent = t(M.host ? 'mp.rematch' : 'mp.waitRematch'); b.disabled = !M.host; }
  else { b.textContent = t(S.gameOver ? 'c.newGame' : 'c.nextHand'); b.disabled = false; }
}

async function startOnline(code) {
  V = null; // the engine's own table means nothing online
  Object.assign(S.settings, { levels: [null, 'normal', 'normal', 'normal'] });
  S.phase = 'lobby';
  await MPPage.start({ M, code, game: GAME, file: 'leekha.html', rules: LK_RULES, roomButton: $('btnNew'), setMsg, // i18n-ok
    styleNames: STYLE_KEYS.map(k => 'lk.style.' + k + '.name'), levels: LEVEL_NAMES,
    lobby: onlineLobby, view: onlineView, handOver: onlineHandOver, error: onlineError });
}
// The picker's With friends opens this page with ?friends=1: create a room, or go back to the picker.
function createOnline() {
  return MPPage.create({ game: GAME, file: 'leekha.html', setMsg, cancel: goHome, fail: k => goHome('./?err=' + k) }); // i18n-ok
}
// A game counts as in progress once a hand has started and until it is over; leaving or restarting it asks first.
const inProgress = () => S.handNo > 0 && !S.gameOver;
const leaveText = () => t(M.on ? 'c.confirmLeaveRoom' : 'c.confirmLeave');
// Through the Back guard when it is set, so the picker replaces this page in history instead of sitting above it.
let guard = null;
const goHome = dest => (guard ? guard.leaveNow(dest) : location.replace(dest || './'));
function onlineError(m) { S.busy = false; setMsg(E(m.k), true); if (V) render(); }

function onlineLobby(m) {
  const r = m.rules;
  // Human seats have no style (null), so render() shows none for them.
  Object.assign(S.settings, { mode: r.partnership === false ? 'solo' : 'team', passRestrict: r.passRestrict !== false,
    queenFirst: r.queenFirst !== false, avoid: r.avoid !== false,
    styles: m.seats.map((s, i) => (i && s.name === null && s.bot ? STYLE_KEYS[s.bot.style] : null)) });
  S.totals = m.scores ? m.scores.slice() : [0, 0, 0, 0];
  if (!m.scores) S.lastHand = [0, 0, 0, 0];
  S.handNo = m.hand;
  if (m.phase === 'lobby') S.phase = 'lobby';
  MPUI.lobby(m);
  if ($('dlgHand').open) fillHandDialog();
  if (V) render(); else drawTexts();
}

// The server's view in the engine worker's shape, which render() and maybeAutoPlay() read.
const fromServer = nv => ({ ...nv, pts: nv.points, histLen: nv.tricksDone * 4 + nv.trick.length, qsTaker: -1 });
const myTurnOnline = () => !!V && V.hand.length > 0 && V.phase === 'play' && V.turn === 0;
function onlineTimer() {
  const key = S.phase === 'pass' ? `${S.handNo}:pass` : myTurnOnline() ? `${S.handNo}:${V.tricksDone * 4 + V.trick.length}` : '';
  if (key === M.turnKey) return;
  M.turnKey = key;
  MPUI.timer(key && M.lobby ? M.lobby.timer : 0);
}
function onlinePhase(old) {
  if (V.phase === 'pass') { S.phase = V.hand.length === 13 && !V.passDone[0] ? 'pass' : 'passWait'; return; }
  if (V.phase === 'handOver') { S.phase = 'handEnd'; return; }
  // Before any card of the hand, a player who received cards sees them on the panel, as in solo play.
  const before = V.tricksDone === 0 && V.trick.length === 0;
  if (before && V.received.length === 3 && (S.phase === 'received' || !old || old.phase === 'pass')) {
    if (S.phase !== 'received') {
      S.received = new Set(V.received);
      S.passed = V.passed.slice();
      S.log.push(E('lk.passedYou', { seat: 3, cards: V.received }));
      setMsg(E('lk.passedYouMsg', { seat: 3, cards: V.received }));
    }
    S.phase = 'received';
    return;
  }
  if (S.phase === 'received') setMsg('');
  if (!S.received.size && before && V.received.length === 3) S.received = new Set(V.received);
  S.phase = 'play';
}

async function onlineView(nv) {
  const old = V, events = M.events;
  M.events = [];
  const deal = MPPage.newDeal(M, old, !!old && nv.phase === 'pass' && old.phase !== 'pass');
  if (deal) Sound.newDeal(!(M.behind <= 1 && !document.hidden));
  if (deal) {
    S.log = []; S.played.clear(); S.selected.clear(); S.received.clear(); S.passed = []; S.shownTrick = null; S.raised = null;
    S.gameOver = null; M.record = null;
    // A page that joins a deal after its first card never saw the earlier plays, so its played-cards grid would be wrong.
    M.partial = nv.phase !== 'pass' && (nv.tricksDone > 0 || nv.trick.length > 0);
    for (const c of [...nv.lastTrick, ...nv.trick]) if (c >= 0) S.played.add(c);
    if ($('dlgHand').open) $('dlgHand').close();
    if (nv.hand.length === 13 && !nv.passDone[0]) setMsg(E('lk.pickPass', { seat: 1 }));
  }
  const plays = events.filter(e => e.move.play !== undefined), play = plays[plays.length - 1];
  const from = play ? sourceRect(play.seat, play.move.play) : null;
  for (const e of plays) S.played.add(e.move.play);
  // Your own pass comes back with its cards, also when the timer passed for you; others' passes show only as done.
  for (const { seat, move } of events) if (seat === 0 && Array.isArray(move.pass)) S.log.push(E('lk.youPassed', { cards: move.pass, seat: 1 }));
  if (deal && !events.some(e => e.seat === 0 && Array.isArray(e.move.pass))) { // passes made before this page joined the deal
    if (nv.passed.length === 3) S.log.push(E('lk.youPassed', { cards: nv.passed, seat: 1 }));
    if (nv.received.length === 3 && M.partial) S.log.push(E('lk.passedYou', { seat: 3, cards: nv.received }));
  }
  V = fromServer(nv);
  S.dealer = V.dealer;
  S.busy = false;
  onlinePhase(deal ? null : old);
  if (S.phase === 'passWait') { S.selected.clear(); if (old && old.phase === 'pass' && old.hand.length === 13 && V.hand.length === 10) setMsg(''); }
  const animate = M.behind <= 1 && !document.hidden;
  // A claim plays the rest out on the server, so the view jumps to the end; the hand's record tells the rest.
  const ended = old && V.phase !== 'pass' && V.tricksDone === old.tricksDone + 1;
  let shown = false;
  if (ended) {
    const cards = V.lastTrick.slice(), leader = V.lastLeader, r = trickWinner(cards, leader), pts = cards.reduce((a, c) => a + cardPts(c), 0);
    S.log.push({ parts: [E('c.led', { n: V.tricksDone, card: cards[0] }, { s: leader }), pts ? E('lk.tookPts', { pts: signed(pts) }, { s: r }) : E('c.took', {}, { s: r })] });
    if (play && animate) {
      S.shownTrick = { cards, leader, winner: r };
      render(pts ? E('lk.takesPts', { pts: signed(pts) }, { s: r }) : E('c.takes', {}, { s: r }));
      await MPPage.capped(flyIn(play.seat, from));
      await sleep(1150 * pace());
      await MPPage.capped(sweepTo(r));
      S.shownTrick = null;
      shown = true;
    }
  }
  render(myTurnOnline() ? E('c.yourTurn') : ''); // waiting for the others' passes is the server's waiting line
  if (S.phase === 'received' && (!old || old.phase === 'pass')) $('btnStartPlay').focus();
  if (play && animate && !shown) await MPPage.capped(flyIn(play.seat, from));
  onlineTimer();
  maybeAutoPlay();
}

// The finished hand goes into this page's own engine, with the room's rules, so the hand dialog, Best play,
// the review and Copy hand work as in solo play.
async function loadRecord(rec) {
  await call('set_options', team() ? 1 : 0, S.settings.passRestrict ? 1 : 0, S.settings.queenFirst ? 1 : 0, S.settings.avoid ? 1 : 0);
  const owner = new Array(52).fill(0);
  rec.dealt.forEach((h, s) => h.forEach(c => { owner[c] = s; }));
  if (!(await engOut(owner, 'load_deal', rec.leader)).r) return false;
  for (const c of rec.play) if ((await call('play', c)) === -2) return false;
  return true;
}

// The server decides the end of the game; this writes it with the texts gameOutcome() uses in solo play.
// Your result in a finished game, for its sound: a draw, or whether your side holds a loser.
function lkResult(go) {
  if (go.text.k === 'lk.drawTeams' || go.text.k === 'lk.drawSeats') return 'draw';
  return go.losers.some(s => s === 0 || (team() && s === 2)) ? 'lose' : 'win';
}
function outcomeText(over) {
  const max = Math.max(...S.totals), losers = over.losers;
  if (team()) {
    if (over.winner === -1) return { text: E('lk.drawTeams'), losers };
    return { text: E(over.winner === 1 ? 'lk.teamLoses' : 'lk.teamWins', { seats: losers, max }), losers };
  }
  if (losers.length > 1) return { text: E('lk.drawSeats', { seats: losers, max }), losers };
  return { text: losers[0] === 0 ? E('lk.youLose', { max }) : E('lk.loses', { max }, { s: losers[0] }), losers };
}

async function onlineHandOver(m) {
  const rec = m.record;
  // An open review analyses the engine's hand, which loadRecord is about to replace.
  if ($('dlgReview').open) closeReview();
  M.record = rec;
  M.turnKey = '';
  MPUI.timer(0);
  S.phase = 'handEnd';
  S.lastHand = rec.points.slice();
  logEarlyEnd(rec);
  for (const c of rec.play) S.played.add(c);
  M.partial = false;
  S.totals = m.scores.slice();
  S.dealer = rec.qsTaker >= 0 ? rec.qsTaker : (rec.dealer + 1) % 4; // who deals next, as fillHandDialog says
  S.gameOver = m.over ? outcomeText(m.over) : null;
  try { recordOnlineStats(m); } catch (e) { console.error('online statistics', e); } // statistics never hold up the game
  S.bestLine = null;
  await stopBestLine();
  const loaded = await loadRecord(rec).catch(() => false);
  fillHandDialog();
  $('btnReview').disabled = !loaded;
  render('');
  if (!document.hidden) Sound.end(S.gameOver ? lkResult(S.gameOver) : null);
  if (!$('dlgHand').open && !$('dlgReview').open) $('dlgHand').showModal();
  if (loaded) computeBestLine();
}
// The room ended the hand early: all points were out, or the claimer held only winners and the rest played itself.
// The trick that came before a claim was never in a view, so it is logged here from the record.
function logEarlyEnd(rec) {
  if (rec.end === 'points') S.log.push(E('lk.allTaken', { n: rec.endedAt }));
  if (rec.end !== 'claim') return;
  const k = rec.endedAt;
  let leader = rec.leader;
  for (let i = 0; i < k - 1; i++) leader = trickWinner(rec.play.slice(i * 4, i * 4 + 4), leader);
  const cards = rec.play.slice((k - 1) * 4, k * 4);
  if (k >= 1 && cards.length === 4 && !M.partial) {
    const r = trickWinner(cards, leader), pts = cards.reduce((a, c) => a + cardPts(c), 0);
    S.log.push({ parts: [E('c.led', { n: k, card: cards[0] }, { s: leader }), pts ? E('lk.tookPts', { pts: signed(pts) }, { s: r }) : E('c.took', {}, { s: r })] });
  }
  S.log.push(E('c.claimTook', { n: 13 - k }, { s: rec.claimer }));
}
function renderHandTable() {
  const b = S.bestLine;
  const best = s => (b ? `${b.approx ? '≈' : ''}+${b.pts[s]}` : '…');
  $('handTable').innerHTML = `<tr><td></td><td>${t('c.handCol')}</td><td title="${t('lk.bestTitle')}">${t('c.bestPlay')}</td><td>${t('c.total')}</td></tr>` + [0, 1, 2, 3].map(s =>
    `<tr class="${S.gameOver && S.gameOver.losers.includes(s) ? 'lose' : ''}"><td>${name(s)}${team() ? (s % 2 ? '' : ' ' + t('lk.yourTeamTag')) : ''}</td><td>+${S.lastHand[s]}</td><td class="best">${best(s)}</td><td>${S.totals[s]}</td></tr>`).join('');
  $('handNote').textContent = [b ? '' : t('c.workingOut'), t(team() ? 'lk.bestNoteTeam' : 'lk.bestNoteSolo'), b && b.approx ? t('c.approxNote') : '']
    .filter(Boolean).join(' ');
}
async function computeBestLine() {
  const token = ++lineToken;
  await call('dd_line_start', team() ? 0 : 1, 0);
  let step;
  do {
    step = await eng('dd_line_step', 1500, 1); // r: cards left, list: four seats' points and an estimate flag
    if (token !== lineToken) return;
  } while (step.r > 0);
  S.bestLine = { pts: step.list.slice(0, 4), approx: step.list[4] === 1 };
  if ($('dlgHand').open) renderHandTable();
}
async function stopBestLine() {
  lineToken++;
  await call('dd_done'); // the line used the solver's table; clear it before the bots search again
}

// ---------- Hand review (double dummy) ----------
const R = { k: 0, hist: [], dealt: [], leader: 0, solo: false, cache: new Map(), scanning: false, token: 0 };
const cardPts = c => (c === QS ? 13 : c === TD ? 10 : suitOf(c) === 3 ? 1 : 0);

async function openReview() {
  $('dlgHand').close();
  R.solo = !team();
  R.dealt = [];
  for (let s = 0; s < 4; s++) R.dealt.push(await list('dealt_list', s));
  R.hist = [];
  for (let i = 0, n = M.on ? await call('history_len') : V.histLen; i < n; i++) R.hist.push(await call('history_card', i));
  R.leader = await call('deal_leader');
  R.cache = new Map();
  R.scanning = false;
  R.found = null;
  R.k = 0;
  $('rvMistakes').innerHTML = '';
  $('rvScan').disabled = false;
  $('dlgReview').showModal();
  reviewGo(0);
}

// The whole hand as compact text to paste into a report, for replaying it exactly. Seats are numbers
// (0 you, 1 Rami, 2 Nada, 3 Ziad); cards are g/y/b/r (clubs, diamonds, spades, hearts) plus the shown
// rank (2 to 13, 1 the ace). Plays are grouped by trick in play order; the first trick starts with lead.
function handText() {
  const st = S.settings, cc = c => 'gybr'[suitOf(c)] + RANKS[rankOf(c)], cards = cs => [...cs].map(cc).join(',');
  const start = S.undo.find(p => p.phase === 'pass');
  const passes = M.on && M.record ? M.record.passes : [S.myPass, S.botPasses[1], S.botPasses[2], S.botPasses[3]].map(p => (p === undefined ? [] : unpack(p)));
  const scores = M.on ? S.totals.map((x, i) => x - S.lastHand[i]).join(',') : start ? start.totals.join(',') : '?';
  const tricks = [];
  for (let i = 0; i < R.hist.length; i += 4) tricks.push(cards(R.hist.slice(i, i + 4)));
  return [
    `leekha1 team=${team() ? 1 : 0} opts=${[st.passRestrict, st.queenFirst, st.avoid].map(x => (x ? 1 : 0)).join('')}` +
      ` level=${(MPPage.botLevels(M) || st.levels.slice(1)).join(',')} styles=${st.styles.slice(1).map(x => x || 'steady').join(',')} scores=${scores}` +
      ` dealer=${(R.leader + 3) % 4} lead=${R.leader}`, // S.dealer already names the next hand's dealer
    `pass ${passes.map(cards).join(' ')}`,
    `hand ${R.dealt.map(h => cards([...h].sort((a, b) => a - b))).join(' ')}`,
    `play ${tricks.join(' ')}`,
  ].join('\n');
}

async function copyHand() {
  const text = handText(), b = $('rvCopy');
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text;
    $('dlgReview').appendChild(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch (e2) {}
    ta.remove();
  }
  b.textContent = t(ok ? 'c.copied' : 'c.copyFailed');
  setTimeout(() => { b.textContent = t('c.copyHand'); }, 2000);
}

function closeReview() {
  R.scanning = false;
  R.token++;
  $('dlgReview').close();
  call('dd_done');
  if (M.on && S.phase !== 'handEnd') return; // online, the next deal has begun
  renderHandTable();
  $('dlgHand').showModal();
}

function trickWinner(trick, leader) {
  const led = suitOf(trick[0]);
  let wi = 0;
  trick.forEach((c, i) => { if (suitOf(c) === led && rankOf(c) > rankOf(trick[wi])) wi = i; });
  return (leader + wi) % 4;
}

function replay(k) {
  const hands = R.dealt.map(h => new Set(h));
  let trick = [], leader = R.leader, turn = leader;
  const pts = [0, 0, 0, 0];
  for (let i = 0; i < k; i++) {
    const c = R.hist[i];
    hands[turn].delete(c);
    trick.push(c);
    if (trick.length === 4) {
      const w = trickWinner(trick, leader);
      pts[w] += trick.reduce((a, x) => a + cardPts(x), 0);
      trick = []; leader = w; turn = w;
    } else turn = (turn + 1) % 4;
  }
  return { hands, trick, leader, turn, pts };
}

async function ddAt(k) {
  if (R.cache.has(k)) return R.cache.get(k);
  const o = await list('dd_analyze', k, R.solo ? 1 : 0, 1500, 1);
  const n = o.length / 3;
  const a = [];
  for (let i = 0; i < n; i++) a.push({ c: o[3 * i], v: o[3 * i + 1] / 10, st: o[3 * i + 2] });
  R.cache.set(k, a);
  return a;
}

// Partnership: your team wants fewer points, so seats 0 and 2 minimize. Individual: you minimize.
const minimizes = turn => (R.solo ? turn === 0 : turn % 2 === 0);
const fmtV = a => (a.st === 2 ? '?' : a.st === 1 ? '≈' + Math.round(a.v) : String(a.v));
const cardSpan = c => chip(c);

function lossOf(alts, card, turn) {
  const known = alts.filter(a => a.st !== 2);
  const mine = alts.find(a => a.c === card);
  if (!known.length || !mine || mine.st === 2) return null;
  const vals = known.map(a => a.v);
  const best = minimizes(turn) ? Math.min(...vals) : Math.max(...vals);
  return { best, loss: minimizes(turn) ? mine.v - best : best - mine.v, approx: known.some(a => a.st === 1) };
}

function reviewGo(k) {
  k = Math.max(0, Math.min(R.hist.length, k));
  R.k = k;
  const token = ++R.token;
  const pos = replay(k);
  const next = k < R.hist.length ? R.hist[k] : -1;

  for (let s = 0; s < 4; s++) {
    let rows = '';
    for (const su of DISPLAY_SUIT_ORDER) {
      const cs = [...pos.hands[s]].filter(c => suitOf(c) === su).sort((a, b) => rankOf(b) - rankOf(a));
      rows += `<div><span class="dot s${su}"></span> ${cs.length ? cs.map(c => chip(c, c === next ? ' next' : '')).join('') : '–'}</div>`;
    }
    const el = $('rvSeat' + s);
    el.className = 'rv-seat' + (next >= 0 && pos.turn === s ? ' mover' : '');
    el.innerHTML = `<b>${name(s)}${team() && s === 2 ? ' ' + t('c.partnerTag') : ''}</b>${rows}`;
  }
  const areas = ['b', 'r', 't', 'l'];
  $('rvMid').innerHTML = pos.trick.map((c, i) => `<span style="grid-area:${areas[(pos.leader + i) % 4]}">${cardSpan(c)}</span>`).join('');

  const done = k >= R.hist.length;
  $('rvStep').textContent = done ? t('c.rvEnd') : t('c.trickCard', { t: Math.floor(k / 4) + 1, c: (k % 4) + 1 });
  $('rvFirst').disabled = $('rvPrev').disabled = k === 0;
  $('rvNext').disabled = $('rvLast').disabled = done;
  $('rvAlts').innerHTML = '';

  if (done) {
    const p = R.solo ? pos.pts[0] : pos.pts[0] + pos.pts[2];
    $('rvInfo').innerHTML = t(R.solo ? 'lk.finishedYou' : 'lk.finishedTeam', { p });
    return;
  }
  if (!R.cache.has(k)) $('rvInfo').innerHTML = tSeat('c.solving', pos.turn, { seat: name(pos.turn) });
  setTimeout(async () => {
    if (token !== R.token) return;
    const alts = await ddAt(k);
    if (token !== R.token) return;
    const res = lossOf(alts, next, pos.turn);
    let info = tSeat('c.toPlay', pos.turn, { seat: name(pos.turn) });
    const about = res && res.approx ? t('c.about') : '';
    if (res) info += ' ' + t(R.solo ? 'lk.perfectYou' : 'lk.perfectTeam', { about, v: res.approx ? Math.round(res.best) : res.best });
    if (res && res.loss >= (res.approx ? 3 : 0.5)) {
      const side = R.solo ? 'lk.costYou' : (pos.turn % 2 === 0 ? 'lk.costTeam' : 'lk.costThem');
      if (!R.solo || pos.turn === 0)
        info += ` <span class="cost">${tn(side, Math.round(res.loss), { seat: name(pos.turn), card: chip(next), about })}</span>`;
    }
    if (alts.some(a => a.st === 1)) info += `<div class="note">${t('c.estNote')}</div>`;
    if (alts.some(a => a.st === 2)) info += `<div class="note">${t('c.unknownNote')}</div>`;
    $('rvInfo').innerHTML = info;
    const sorted = alts.slice().sort((a, b) => (a.st === 2) - (b.st === 2) || (minimizes(pos.turn) ? a.v - b.v : b.v - a.v));
    $('rvAlts').innerHTML = sorted.map(a => {
      const tags = [];
      if (a.c === next) tags.push(t('c.playedTag'));
      if (res && a.st !== 2 && Math.abs(a.v - res.best) < 0.05) tags.push(t('c.bestTag'));
      return `<li class="${a.c === next ? 'played' : ''}">${cardSpan(a.c)}<span>${t(R.solo ? 'lk.altYou' : 'lk.altTeam', { v: fmtV(a) })}</span><span class="tag">${tags.join(t('c.listSep'))}</span></li>`;
    }).join('');
  }, 30);
}

async function scanMistakes() {
  if (R.scanning) return;
  R.scanning = true;
  $('rvScan').disabled = true;
  const ks = [];
  const end = S.claimAt != null ? Math.min(S.claimAt, R.hist.length) : R.hist.length; // cards played by a claim were never chosen
  for (let k = 0; k < end; k++) {
    const p = replay(k);
    if (p.turn === 0) ks.push({ k, turn: p.turn });
  }
  ks.reverse(); // late positions solve fastest
  const found = [];
  const box = $('rvMistakes');
  for (let i = 0; i < ks.length; i++) {
    if (!R.scanning) return;
    box.innerHTML = `<div class="msg">${t('c.checking', { i: i + 1, n: ks.length })}</div>`;
    await sleep(20);
    if (!R.scanning) return;
    const { k, turn } = ks[i];
    const res = lossOf(await ddAt(k), R.hist[k], turn);
    if (res && res.loss >= (res.approx ? 3 : 0.5)) found.push({ k, loss: res.loss, approx: res.approx });
  }
  R.scanning = false;
  found.sort((a, b) => a.k - b.k);
  R.found = found;
  drawScan();
}
function drawScan() {
  const box = $('rvMistakes'), found = R.found;
  if (!found) return;
  box.innerHTML = found.length
    ? `<div>${t('lk.scanFound', { n: found.length })}</div>` + found.map(f =>
        `<button type="button" data-k="${f.k}">${t('lk.scanItem', { t: Math.floor(f.k / 4) + 1, card: chip(R.hist[f.k]), about: f.approx ? t('c.about') : '', n: Math.round(f.loss) })}</button>`).join('')
    : `<div>${t('lk.scanNone')}</div>`;
  box.querySelectorAll('button').forEach(b => { b.onclick = () => reviewGo(+b.dataset.k); });
}

// The message line, the coach's message and the table status are kept as entries (see logLine).
const shown = { msg: '', err: false, coach: '', warn: false, status: '' };
function setMsg(e, err) { shown.msg = e; shown.err = !!err; drawTexts(); }
function setCoach(e, warn) { shown.coach = e; shown.warn = !!warn; drawTexts(); }
function drawTexts() {
  const m = $('msg'); m.innerHTML = logLine(shown.msg); m.className = 'msg' + (shown.err ? ' err' : '');
  const c = logLine(shown.coach);
  const cm = $('coachMsg'); cm.innerHTML = c; cm.className = 'coach-msg' + (shown.warn ? ' warn' : '');
  const mm = $('coachMsgM'); mm.innerHTML = c; mm.className = 'coach-msg m-only' + (shown.warn ? ' warn' : '');
  $('status').innerHTML = logLine(shown.status);
}

function cardEl(c, tag = 'div') {
  const el = document.createElement(tag);
  const n = RANKS[rankOf(c)];
  el.className = `card s${suitOf(c)}` + (isLeekha(c) ? ' leekha' : '');
  el.innerHTML = `<span class="r">${n}</span>${isLeekha(c) ? '<span class="lks">★</span>' : ''}<span class="big${n.length > 1 ? ' two' : ''}">${n}</span><span class="r2">${n}</span>` +
    (isLeekha(c) ? `<span class="lkb">★ ${c === QS ? 13 : 10}</span>` : '');
  el.setAttribute('aria-label', longName(c));
  return el;
}

function sortKey(c) { return DISPLAY_SUIT_ORDER.indexOf(suitOf(c)) * 13 + rankOf(c); }

function render(status) {
  if (!V) return;
  if (S.phase === 'pass') Sound.turn('pass');
  const playing = S.phase === 'play';
  const turn = playing ? V.turn : -1;

  for (let s = 0; s < 4; s++) {
    const el = $('seat' + s);
    const count = V.counts[s];
    const style = s === 0 || !S.settings.styles[s] ? '' : styleName(STYLES[S.settings.styles[s]] ? S.settings.styles[s] : 'steady');
    const partner = team() && s === 2;
    el.className = `seat ${POS[s]}${turn === s ? ' turn' : ''}`;
    el.innerHTML = `
      <div class="name">${name(s)}${MPPage.botMark(M, s)}${S.dealer === s ? ` <span class="chip" title="${t('c.dealer')}">${t('c.dealerChip')}</span>` : ''}${partner ? ` <span class="chip partner">${t('c.partnerChip')}</span>` : ''}</div>
      ${s === 0 ? '' : `<div class="meta">${style}</div>`}
      <div class="score">${t('c.totalHtml', { n: S.totals[s] })}</div>
      ${M.on && V.phase === 'pass' && V.passDone[s] ? `<div class="meta">${t('lk.passDoneTag')}</div>` : ''}
      ${S.phase === 'play' || S.phase === 'claim' || S.phase === 'handEnd' ? `<div class="meta">${t('c.thisHandPts', { pts: signed(V.pts[s]) })}</div>` : ''}
      ${s === 0 ? '' : `<div class="backs">${'<i></i>'.repeat(count)}</div>`}`;
  }

  // Trick in the middle
  for (let s = 0; s < 4; s++) { $('slot' + s).innerHTML = ''; $('slot' + s).className = `slot ${POS[s]}`; }
  if (S.shownTrick) {
    const { cards, leader, winner } = S.shownTrick;
    cards.forEach((c, i) => { const seat = (leader + i) % 4; $('slot' + seat).appendChild(cardEl(c)); });
    $('slot' + winner).classList.add('win');
  } else if (playing) {
    V.trick.forEach((c, i) => $('slot' + ((V.leader + i) % 4)).appendChild(cardEl(c)));
  }
  if (status !== undefined) shown.status = status;
  drawTexts();
  $('claimPanel').hidden = S.phase !== 'claim';
  const rp = $('recvPanel');
  rp.hidden = S.phase !== 'received';
  if (!rp.hidden) {
    // Both sides of the pass: what you gave (when known) and what you got.
    const row = (title, box, text, cards) => { // cards: an array or a Set
      const list = [...cards].sort((a, b) => sortKey(a) - sortKey(b));
      $(title).textContent = text;
      $(title).hidden = $(box).hidden = !list.length;
      $(box).replaceChildren(...list.map(c => cardEl(c)));
    };
    row('sentTitle', 'sentCards', t('lk.youPassedTo', { seat: name(1) }), S.passed);
    row('recvTitle', 'recvCards', t('lk.recvFrom', { seat: name(3) }), S.received);
  }

  // Your hand
  const hand = V.hand.slice().sort((a, b) => sortKey(a) - sortKey(b));
  const legal = playing && turn === 0 && !S.busy ? new Set(V.legal) : null;
  const handEl = $('hand');
  handEl.innerHTML = '';
  handEl.style.setProperty('--n', hand.length);
  for (const c of hand) {
    const b = cardEl(c, 'button');
    b.type = 'button';
    if (S.phase === 'pass' && !S.busy) {
      if (S.selected.has(c)) b.classList.add('sel');
      b.onclick = () => {
        if (S.selected.has(c)) S.selected.delete(c);
        else if (S.selected.size < 3) S.selected.add(c);
        setMsg(S.selected.size === 3 ? E('lk.passQ', { cards: [...S.selected], seat: 1 }) : E('lk.pickMore', { seat: 1 }, { n: 3 - S.selected.size }));
        render();
      };
    } else if (legal) {
      if (!legal.has(c)) b.disabled = true;
      b.onclick = e => tapCard(c, e);
      if (S.raised === c) { b.classList.add('raised'); b.setAttribute('aria-pressed', 'true'); }
    } else {
      b.disabled = true; b.classList.add('idle');
    }
    if (S.received.has(c)) b.classList.add('recv');
    if (S.hintCard === c) b.classList.add('hinted');
    b.dataset.card = c;
    handEl.appendChild(b);
  }
  if (S.raised !== null && document.activeElement === document.body && lastPointer === 'keyboard') {
    const rb = handEl.querySelector(`[data-card="${S.raised}"]`);
    if (rb) rb.focus();
  }
  $('btnUndo').hidden = $('btnReplay').hidden = S.phase !== 'play';
  $('btnUndo').disabled = !canUndo();
  $('btnReplay').disabled = !canReplay();
  const pb = $('btnPass');
  pb.hidden = S.phase !== 'pass';
  pb.disabled = S.selected.size !== 3 || S.busy;
  pb.textContent = t('lk.passTo', { seat: name(1) });

  // Coach alternatives
  const alts = $('alts');
  alts.innerHTML = '';
  if (S.alts.length > 1) {
    const best = S.alts[0].s, worst = S.alts[S.alts.length - 1].s, span = Math.max(0.01, best - worst);
    for (const a of S.alts.slice(0, 7)) {
      const li = document.createElement('li');
      const d = best - a.s;
      li.innerHTML = `<span class="lbl">${a.cards ? a.cards.map(x => chip(x)).join('') : chip(a.c)}</span><span class="bar"><span style="width:${Math.max(4, 100 - (d / span) * 96)}%"></span></span><span class="num">${d < 0.05 ? t('c.bestTag') : '−' + d.toFixed(1)}</span>`;
      alts.appendChild(li);
    }
  }

  // Scores
  const rows = [0, 1, 2, 3].map(s => `<tr><td>${name(s)}</td><td>${S.lastHand[s] ? '+' + S.lastHand[s] : ''}</td><td>${S.totals[s]}</td></tr>`).join('');
  const teamRow = team() ? `<tr><td colspan="2" style="text-align:start;color:var(--muted)">${t('lk.teamRow')}</td><td>${S.totals[0] + S.totals[2]} / ${S.totals[1] + S.totals[3]}</td></tr>` : '';
  $('scores').innerHTML = `<tr><td style="color:var(--muted)">${t('lk.gameTo101')}</td><td style="color:var(--muted)">${t('c.last')}</td><td style="color:var(--muted)">${t('c.total')}</td></tr>${rows}${teamRow}`;

  // Cards played grid
  const g = $('grid');
  g.parentElement.style.display = M.on && M.partial ? 'none' : '';
  let html = '';
  for (const s of DISPLAY_SUIT_ORDER) {
    html += `<div class="h"><span class="dot s${s}"></span></div>`;
    for (let r = 12; r >= 0; r--) {
      const c = s * 13 + r;
      html += `<div class="c${S.played.has(c) ? ' gone' : ''}${c === QS || c === TD ? ' lk' : ''}">${RANKS[r]}</div>`;
    }
  }
  g.innerHTML = html;

  $('log').innerHTML = S.log.map(l => `<div>${logLine(l)}</div>`).join('');
  $('log').scrollTop = 1e6;
  if (!S.busy && wantsCheck()) coachCheck();
}

// ---------- Statistics dialog ----------
let clearArmed = false;
function openStats() {
  $('dlgSettings').close('cancel');
  clearArmed = false;
  renderStats();
  $('dlgStats').showModal();
}
function statsRows(sum) {
  const head = sum.oneColumn ? `<tr><td></td><td>${t('c.allGames')}</td></tr>` : `<tr><td></td><td>${t('c.last20')}</td><td>${t('c.allGames')}</td></tr>`;
  return head + sum.rows.map(r => `<tr><td>${r.label}</td>${sum.oneColumn ? '' : `<td>${r.recent}</td>`}<td>${r.overall}</td></tr>`).join('');
}
function renderStats() {
  const solo = Stats.summarize(STORE.get(), GAME, I18n.t), on = Stats.summarize(STORE_ONLINE.get(), GAME, I18n.t, { online: true });
  const sum = { games: solo.games + on.games };
  $('statsClear').textContent = t(clearArmed ? 'c.tapClear' : 'c.clearStats');
  $('statsTable').innerHTML = statsRows(solo);
  // The headings and the online table show once you have played online.
  $('statsSoloHead').hidden = $('statsOnlineHead').hidden = $('statsOnline').hidden = !on.games;
  $('statsOnline').innerHTML = on.games ? statsRows(on) : '';
  $('statsNote').textContent = t(sum.games ? 'c.statsNote' : 'c.statsEmpty');
}

function openSettings() {
  const f = $('formSettings'), st = S.settings;
  f.mode.value = st.mode;
  f.passRestrict.checked = st.passRestrict;
  f.queenFirst.checked = st.queenFirst;
  f.avoid.checked = st.avoid;
  for (let s = 1; s < 4; s++) f['level' + s].value = st.levels[s];
  fillSettingsText();
  for (let s = 1; s < 4; s++) f['style' + s].value = STYLES[st.styles[s]] ? st.styles[s] : 'steady';
  $('dlgSettings').showModal();
}
// Option names and style descriptions, filled again when the language changes; selections are kept.
function fillSettingsText() {
  const f = $('formSettings');
  for (let s = 1; s < 4; s++) {
    const sel = f['style' + s], v = sel.value;
    sel.innerHTML = Object.keys(STYLES).map(k => `<option value="${k}">${styleName(k)}</option>`).join('');
    if (v) sel.value = v;
  }
}
// The styles' descriptions, in a popover by the Computer players heading.
let stylesPop = null;
const styleItems = () => Object.keys(STYLES).map(k => ({ name: styleName(k), desc: styleDesc(k) }));

// Redraws every text written by code after a language switch; the game itself is untouched.
function relang() {
  if (M.on) { MPUI.relang(); MPPage.relang(); }
  SettingsUI.relang();
  const ar = I18n.lang() === 'ar';
  [['rvFirst', '⏮', '⏭'], ['rvPrev', '◀', '▶'], ['rvNext', '▶', '◀'], ['rvLast', '⏭', '⏮']].forEach(([id, en, rtl]) => { $(id).textContent = ar ? rtl : en; });
  if (bannerArgs) showBanner(...bannerArgs);
  if (S.phase === 'claim') drawClaim();
  if ($('fatal').firstChild) $('fatal').innerHTML = `<p class="fatal">${t('c.engineFail', { err: S.fatal })}</p>`;
  fillSettingsText();
  if (stylesPop) stylesPop.update(styleItems());
  if (!V) return;
  render();
  if ($('dlgStats').open) renderStats();
  if ($('dlgHand').open) fillHandDialog();
  if ($('dlgReview').open) { reviewGo(R.k); if (!R.scanning) drawScan(); }
}

function wire() {
  document.addEventListener('pointerdown', e => { lastPointer = e.pointerType || 'mouse'; }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') lastPointer = 'keyboard'; }, true);
  // A tap re-renders the hand, so the clicked button may already be detached: match it by its data.
  document.addEventListener('click', e => { if (!e.target.closest('[data-card]')) lowerCard(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') lowerCard(); });
  $('btnApp').onclick = () => SettingsUI.open();
  $('chkFlag').checked = AppSettings.get().flag;
  $('chkFlag').onchange = e => AppSettings.set({ flag: e.target.checked });
  AppSettings.onChange(st => { $('chkFlag').checked = st.flag; maybeAutoPlay(); });
  I18n.onChange = relang;
  $('btnStartPlay').onclick = startPlay;
  $('btnClaimGo').onclick = finishClaim;
  $('btnPass').onclick = confirmPass;
  $('btnHint').onclick = showHint;
  $('btnHintM').onclick = showHint;
  $('btnUndo').onclick = undo;
  $('btnStats').onclick = openStats;
  $('statsClose').onclick = () => $('dlgStats').close();
  $('statsClear').onclick = () => {
    if (!clearArmed) { clearArmed = true; $('statsClear').textContent = t('c.tapClear'); return; }
    STORE.clear(); STORE_ONLINE.clear();
    clearArmed = false;
    renderStats();
  };
  $('btnReplay').onclick = replayHand;
  $('btnHandUndo').onclick = undo;
  $('btnHandReplay').onclick = replayHand;
  $('btnSettings').onclick = openSettings;
  $('btnGames').onclick = async () => { if (!(M.on || inProgress()) || await UI.confirm({ text: leaveText(), ok: t('c.leave') })) goHome(); };
  $('btnHandHome').onclick = () => goHome();
  guard = UI.backGuard({ win: window, inProgress: () => M.on || inProgress(), ask: () => UI.confirm({ text: leaveText(), ok: t('c.leave') }), leave: dest => location.replace(dest || './') });
  $('btnNew').onclick = async () => { // solo only; online MPPage.start makes it the room button
    if (S.busy) return;
    if (inProgress() && !(await UI.confirm({ text: t('c.confirmNew'), ok: t('c.startNewGame') }))) return;
    if (!S.busy) newGame();
  };
  $('btnReview').onclick = openReview;
  $('rvClose').onclick = closeReview;
  $('rvCopy').onclick = copyHand;
  $('dlgReview').addEventListener('cancel', e => { e.preventDefault(); closeReview(); });
  $('dlgHand').addEventListener('cancel', e => e.preventDefault()); // the hand needs a choice to go on
  $('rvFirst').onclick = () => reviewGo(0);
  $('rvPrev').onclick = () => reviewGo(R.k - 1);
  $('rvNext').onclick = () => reviewGo(R.k + 1);
  $('rvLast').onclick = () => reviewGo(R.hist.length);
  $('rvScan').onclick = scanMistakes;
  document.addEventListener('keydown', e => {
    if (!$('dlgReview').open) return;
    const fwd = I18n.lang() === 'ar' ? 'ArrowLeft' : 'ArrowRight', back = fwd === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
    if (e.key === back) reviewGo(R.k - 1);
    if (e.key === fwd) reviewGo(R.k + 1);
  });
  $('btnHandRoom').onclick = () => MPUI.show();
  $('btnNext').onclick = () => {
    $('dlgHand').close();
    if (M.on) { M.conn.send(S.gameOver ? { t: 'rematch' } : { t: 'next' }); return; }
    if (S.gameOver) newGame(); else startHand();
  };
  $('dlgSettings').addEventListener('close', () => {
    if ($('dlgSettings').returnValue !== 'apply') return;
    if (M.on) return;
    const f = $('formSettings');
    Object.assign(S.settings, {
      mode: f.mode.value, passRestrict: f.passRestrict.checked, queenFirst: f.queenFirst.checked,
      avoid: f.avoid.checked, levels: [null, f.level1.value, f.level2.value, f.level3.value],
      styles: [null, f.style1.value, f.style2.value, f.style3.value],
    });
    saveSettings();
    if (!S.busy) newGame();
  });
}

// The banner keeps its keys so a language switch can redraw it.
let bannerArgs = null;
function showBanner(text, action, fn, dismiss, onDismiss) {
  bannerArgs = [text, action, fn, dismiss, onDismiss];
  const b = $('banner');
  b.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = t(text);
  const btns = document.createElement('span');
  btns.className = 'banner-btns';
  const add = (label, cb, primary) => {
    const btn = document.createElement('button');
    btn.className = 'btn' + (primary ? ' primary' : '');
    btn.textContent = t(label);
    btn.onclick = () => { hideBanner(); cb(); };
    btns.append(btn);
  };
  if (dismiss) add(dismiss, onDismiss || (() => {}));
  add(action, fn, !!dismiss);
  b.append(span, btns);
  b.hidden = false;
  bannerSpace();
}
function hideBanner() { bannerArgs = null; $('banner').hidden = true; bannerSpace(); }
// On phones the table shrinks by the banner's height so your hand stays on screen.
function bannerSpace() {
  const b = $('banner');
  const h = b.hidden ? 0 : b.offsetHeight + parseFloat(getComputedStyle(b).marginBottom);
  document.documentElement.style.setProperty('--banner-h', h + 'px');
}

// Android and desktop Chrome: offer our own install button instead of waiting for the browser's.
let installPrompt = null;
async function installApp() {
  if (!installPrompt) return;
  const p = installPrompt;
  installPrompt = null;
  SettingsUI.setInstall(null);
  p.prompt();
  await p.userChoice.catch(() => {});
}

function setupPwa() {
  window.addEventListener('resize', bannerSpace);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').then(reg => {
      const offer = w => showBanner('c.updateReady', 'c.update', () => w.postMessage('skipWaiting'));
      if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w);
        });
      });
    }).catch(() => {});
    // Reload when an update replaces the worker, but not when the first install takes control.
    let controlled = !!navigator.serviceWorker.controller, reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!controlled) { controlled = true; return; }
      if (!reloading) { reloading = true; location.reload(); }
    });
  }
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    installPrompt = e;
    SettingsUI.setInstall(installApp);
    let dismissed = false;
    try { dismissed = localStorage.getItem('leekha-install-dismissed') === '1'; } catch (err) {}
    if (!dismissed && $('banner').hidden)
      showBanner('c.installOfflineGame', 'c.install', installApp, 'c.notNow', () => {
        try { localStorage.setItem('leekha-install-dismissed', '1'); } catch (err) {}
      });
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    SettingsUI.setInstall(null);
    hideBanner();
  });
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone; // i18n-ok
  let dismissed = false;
  try { dismissed = localStorage.getItem('leekha-ios-hint') === '1'; } catch (e) {}
  if (ios && !standalone && !dismissed)
    showBanner('c.iosHint', 'c.gotIt', () => {
      try { localStorage.setItem('leekha-ios-hint', '1'); } catch (e) {}
    });
}

async function boot() {
  for (const [id, ic] of [['btnGames', 'home'], ['btnStats', 'stats'], ['btnApp', 'gear'], ['btnSettings', 'rules'], ['btnNew', 'restart'], ['btnHint', 'bulb'], ['btnHintM', 'bulb'], ['btnStylesInfo', 'info']]) $(id).innerHTML = UI.icon(ic);
  stylesPop = UI.stylePopover($('btnStylesInfo'), styleItems());
  setupPwa();
  try {
    worker = new Worker('engine-worker.js');
    worker.onmessage = onEngineMessage;
    await call('init', (Math.random() * 4294967295) >>> 0);
  } catch (e) {
    $('main').hidden = true;
    S.fatal = String(e && e.message || e);
    $('fatal').innerHTML = `<p class="fatal">${t('c.engineFail', { err: S.fatal })}</p>`;
    return;
  }
  try {
    pworker = new Worker('engine-worker.js');
    pworker.onmessage = e => { const { id, error, r, list } = e.data, p = ppending.get(id); ppending.delete(id); if (p) (error ? p.reject(new Error(error)) : p.resolve({ r, list })); };
    await peng('init', [1]);
  } catch (e) { pworker = null; }
  loadSettings();
  wire();
  relang();
  if (new URLSearchParams(location.search).get('friends') === '1') { createOnline(); return; }
  const room = new URLSearchParams(location.search).get('room');
  if (room !== null) { const code = MP.normCode(room); if (code) { startOnline(code); return; } setMsg(E('mp.badCode'), true); }
  newGame();
}
boot();
