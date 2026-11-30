// The Tarneeb page (tarneeb.html): loaded after the shared scripts, as the page's inline script was.
I18n.init();
const t = I18n.t, tn = I18n.tn, tSeat = I18n.tSeat;

const RANKS = ['2','3','4','5','6','7','8','9','10','11','12','13','1']; // 1 is the ace, the highest card
const name = s => I18n.seatName(s); // online, other players' names (cleaned and isolated)
// i18n-keys: c.colorLc0 c.colorLc1 c.colorLc2 c.colorLc3
const color = s => t('c.colorLc' + s);
const POS = ['bottom', 'right', 'top', 'left'];
const DISPLAY_SUIT_ORDER = [2, 3, 0, 1];
// Measured with scripts/tarneeb_levels.js: Normal beats Easy 88.2% of games, Hard beats Normal 75.7%. bid is the engine's bidding mode.
const LEVELS = { easy: { sims: 10, noise: 0.35, bid: 0 }, normal: { sims: 30, noise: 0.1, bid: 7 }, hard: { sims: 300, noise: 0, bid: 7 } };
// Bot styles: habits the bot plays when nearly as good as its best choice (engine ids in set_style).
// Names are c.style.<key>.name, descriptions tb.style.<key>.desc.
// i18n-keys: c.style.steady.name c.style.bold.name c.style.cautious.name c.style.backer.name c.style.spoiler.name tb.style.steady.desc tb.style.bold.desc tb.style.cautious.desc tb.style.backer.desc tb.style.spoiler.desc
const STYLES = { steady: { id: 0 }, bold: { id: 1 }, cautious: { id: 2 }, backer: { id: 3 }, spoiler: { id: 4 } };
const styleName = k => t('c.style.' + k + '.name'), styleDesc = k => t('tb.style.' + k + '.desc');
const NO_STYLES = [null, 'steady', 'steady', 'steady'];

const suitOf = c => Math.floor(c / 13), rankOf = c => c % 13;
const label = c => t('c.card', { color: color(suitOf(c)), rank: RANKS[rankOf(c)] });
const cap = x => x.charAt(0).toUpperCase() + x.slice(1);
// Messages are kept as { k, p, s, n } and turned into text when drawn, so a language switch rewrites
// them. Params named card*, seat* and color* hold card codes, seat numbers and suits.
function param(k, v, plain) {
  if (k.startsWith('card')) return plain ? label(v) : chip(v);
  if (k.startsWith('seat')) return name(v);
  if (k === 'dot' || k.startsWith('color')) return plain ? color(v) : dot(v);
  return v;
}
function logLine(e, plain) {
  if (!e) return '';
  if (typeof e === 'string') return e;
  if (e.parts) return e.parts.map(x => logLine(x, plain)).join(' ');
  const p = {};
  for (const [k, v] of Object.entries(e.p || {})) p[k] = param(k, v, plain);
  if (e.n !== undefined) p.n = e.n;
  return e.s !== undefined ? tSeat(e.k, e.s, p) : e.n !== undefined ? tn(e.k, e.n, p) : t(e.k, p);
}
const E = (k, p, more) => ({ k, p, ...more });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const $ = id => document.getElementById(id);
const teamName = x => t(x === 0 ? 'c.us' : 'c.them');
const dot = s => UI.dot(s, color(s));
const chip = (c, extra = '') => `<span class="cc s${suitOf(c)}${extra}" role="img" aria-label="${label(c)}" dir="ltr">${RANKS[rankOf(c)]}</span>`;
const logText = e => logLine(e, true); // words instead of chips, for labels and copied text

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
  settings: { levels: [null, 'normal', 'normal', 'normal'], scoring: 0, kaboot: true, suitLimit: true, endMade: true, target: 41, shuffle: 0, speed: 'normal', autoForced: false, claimEnd: false, flag: true, styles: NO_STYLES.slice() },
  totals: [0, 0], lastDelta: [0, 0], dealer: 0, handNo: 0,
  rules: null, restartPending: false, // rules: the settings in force for the current game
  phase: 'idle', busy: false, raised: null, hintCard: null, bidHint: null, undo: [], log: [], shownTrick: null, gameOver: null, bidSuit: null,
  gameId: null, gameInfo: null, dealNo: 0, handDealer: 0, claimAt: null, coachRun: { checked: 0, mistakes: 0, lost: 0, bidLost: 0 }, undoUsed: false,
};

// ---------- Online play ----------
// M.on: this page plays a room on the server. V then comes from the server's view (already turned so you
// are seat 0), moves are sent instead of played, and the engine only replays finished hands for the review.
const M = MPPage.state({ tricks: null });
const STYLE_KEYS = Object.keys(STYLES); // in engine id order, 0 to 4
// The rules the host can set, with the settings dialog's labels; the first option is the server's default.
const TB_RULES = [
  { rule: 'scoring', label: 'tb.scoring', options: [[0, 'tb.scoreBid'], [1, 'tb.scoreTricks']] },
  { rule: 'kaboot', label: 'tb.kaboot', options: [[true, 'mp.yes'], [false, 'mp.no']] },
  { rule: 'endMade', label: 'tb.endMade', options: [[true, 'mp.yes'], [false, 'mp.no']] },
  { rule: 'suitLimit', label: 'tb.suitLimit', options: [[true, 'mp.yes'], [false, 'mp.no']] },
  { rule: 'target', label: 'c.gameTo', options: [[41, 'mp.n41'], [31, 'mp.n31']] },
  { rule: 'shuffle', label: 'tb.dealing', options: [[0, 'tb.shuffleFull'], [6, 'tb.shuffle6'], [2, 'tb.shuffle2']] },
];

// One level per bot. Settings saved before that hold a single difficulty, which becomes all three.
const LEVEL_NAMES = ['easy', 'normal', 'hard'];
function fixLevels(st) {
  const d = LEVEL_NAMES.includes(st.difficulty) ? st.difficulty : 'normal';
  const ok = !('difficulty' in st) && Array.isArray(st.levels) && st.levels.length === 4 && st.levels.slice(1).every(l => LEVEL_NAMES.includes(l));
  st.levels = ok ? st.levels : [null, d, d, d];
  delete st.difficulty;
}
function loadSettings() {
  try { const raw = localStorage.getItem('tarneeb-settings'); if (raw) Object.assign(S.settings, JSON.parse(raw)); } catch (e) {}
  fixLevels(S.settings);
  const st = S.settings.styles;
  S.settings.styles = NO_STYLES.map((d, i) => (i && Array.isArray(st) && Object.hasOwn(STYLES, st[i]) ? st[i] : d));
}
function saveSettings() {
  try { localStorage.setItem('tarneeb-settings', JSON.stringify(S.settings)); } catch (e) {}
}

// ---------- Statistics ----------
const GAME = 'tarneeb';
let ST = Stats.emptyStats();
// Online hands go to a store of their own (STO), grouped by room game.
let STO = Stats.emptyStats();
const loadStore = key => { try { return Stats.load(localStorage.getItem(key)); } catch (e) { return Stats.emptyStats(); } };
const saveStore = (key, st) => { try { localStorage.setItem(key, Stats.dump(st)); } catch (e) {} };
function loadStats() { ST = loadStore('tarneeb-stats'); STO = loadStore('tarneeb-stats-online'); }
function saveStats() { saveStore('tarneeb-stats', ST); saveStore('tarneeb-stats-online', STO); }

async function pushEngineSettings() {
  const st = S.rules;
  await call('set_options', st.scoring, st.kaboot ? 1 : 0, st.suitLimit ? 1 : 0, st.endMade ? 1 : 0);
  for (let s = 1; s < 4; s++) {
    const L = LEVELS[st.levels[s]] || LEVELS.normal;
    await call('set_persona', s, L.sims, L.noise);
    await call('set_bidding', s, L.bid);
  }
  for (let s = 1; s < 4; s++) await call('set_style', s, (STYLES[st.styles[s]] || STYLES.steady).id);
  await call('set_style', 0, 0); // the coach's seat is always Steady
  await call('set_target', st.target);
  await call('set_persona', 0, 300, 0); // the coach reasons as a Hard bot in your seat
  await call('set_bidding', 0, 7);
  await call('set_shuffle', st.shuffle || 0); // also makes the game's first deal a full shuffle
}

async function newGame() {
  S.busy = true;
  S.restartPending = false;
  const { levels, scoring, kaboot, suitLimit, endMade, target, shuffle } = S.settings;
  S.rules = { levels: levels.slice(), scoring, kaboot, suitLimit, endMade, target, shuffle, styles: S.settings.styles.slice() };
  await pushEngineSettings();
  S.totals = [0, 0];
  S.lastDelta = [0, 0];
  S.handNo = 0;
  S.gameOver = null;
  S.gameId = Stats.newId();
  S.gameInfo = { id: S.gameId, levels: S.rules.levels.slice(1), rules: { scoring: S.rules.scoring, kaboot: S.rules.kaboot, suitLimit: S.rules.suitLimit, endMade: !!S.rules.endMade, target: S.rules.target, shuffle: S.rules.shuffle } };
  S.dealer = Math.floor(Math.random() * 4);
  await startHand();
}

async function startHand() {
  S.busy = true;
  await stopBestLine();
  clearHints(); setCoach('');
  S.handNo++;
  // A thrown-in deal calls this again for the redeal, which resets these for the new deal.
  S.dealNo++; S.handDealer = S.dealer; S.claimAt = null; S.coachRun = { checked: 0, mistakes: 0, lost: 0, bidLost: 0 }; S.undoUsed = false;
  await call('set_totals', S.totals[0], S.totals[1]);
  await call('start_hand', S.dealer);
  S.log = [];
  S.shownTrick = null; S.raised = null; S.bidSuit = null;
  await call('save_state', 1);
  S.undo = [undoPoint('bid', 1)];
  await runBidding();
}

// Settings applied while the bots were busy start the new game at the next safe point.
function restartIfPending() {
  if (!S.restartPending) return false;
  S.busy = false;
  newGame();
  return true;
}

// Bots bid until it's your turn or the bidding ends.
async function runBidding() {
  S.busy = true;
  S.phase = 'bid';
  while (V.phase === 0 && V.bidTurn !== 0) {
    const t = V.bidTurn;
    render(E('c.thinking', {}, { s: t }));
    const [x] = await Promise.all([call('ai_bid', t), sleep(500 * pace())]);
    await call('make_bid', t, x >> 2, x & 3);
    S.log.push((x >> 2) > 0 ? E('tb.bids', { b: x >> 2 }, { s: t }) : E('tb.passes', {}, { s: t }));
    render();
    if (restartIfPending()) return;
  }
  if (restartIfPending()) return;
  if (V.phase === 0) { S.busy = false; setMsg(''); render(E('tb.yourBid')); return; }
  if (V.phase === 4) {
    S.log.push(E('tb.allPassed'));
    S.phase = 'thrown';
    S.handNo--; // a thrown-in deal is not a hand; the redeal keeps its number
    render(E('tb.allPassedNew'));
    await sleep(1400 * pace() + 300);
    S.dealer = (S.dealer + 1) % 4;
    await startHand();
    return;
  }
  if (V.phase === 1) {
    const bidder = V.contract.bidder;
    if (bidder === 0) { S.phase = 'trump'; S.busy = false; setMsg(''); render(E('tb.chooseTrumps')); return; }
    render(E('tb.choosingTrumps', {}, { s: bidder }));
    const [s] = await Promise.all([call('ai_trump', bidder), sleep(500 * pace())]);
    await call('set_trump', s);
  }
  afterContract();
}

async function humanBid(b) {
  if (S.phase !== 'bid' || S.busy || V.bidTurn !== 0) return;
  const s = S.rules.suitLimit ? S.bidSuit : 0;
  if (b && s === null) return;
  if (M.on) {
    if (!M.conn.send({ t: 'move', m: b && S.rules.suitLimit ? { bid: b, suit: s } : { bid: b } })) { setMsg(E('mp.reconnecting'), true); return; }
    S.busy = true; S.bidSuit = null; render();
    return;
  }
  S.busy = true;
  const before = { ...S.coachRun };
  await flagBid(b ? b * 4 + (S.rules.suitLimit ? s : 0) : 0);
  clearHints();
  if (!(await call('make_bid', 0, b, s ?? 0))) { S.coachRun = before; S.busy = false; setMsg(E('tb.badBid'), true); return; }
  S.log.push(!b ? E('tb.passes', {}, { s: 0 }) : S.rules.suitLimit ? E('tb.bidsSuit.you', { b, color: s }) : E('tb.bids', { b }, { s: 0 }));
  S.bidSuit = null;
  await runBidding();
}

async function chooseTrump(s) {
  if (S.phase !== 'trump' || S.busy) return;
  if (M.on) {
    if (M.conn.send({ t: 'move', m: { trump: s } })) { S.busy = true; render(); } else setMsg(E('mp.reconnecting'), true);
    return;
  }
  S.busy = true;
  await call('set_trump', s);
  afterContract();
}

function afterContract() {
  const c = V.contract;
  S.log.push(E('tb.wonBid', { b: c.bid, dot: c.trump }, { s: c.bidder }));
  S.phase = 'play';
  S.busy = false;
  setMsg('');
  render();
  runBots();
}

async function runBots() {
  if (S.busy) return;
  S.busy = true;
  while (S.phase === 'play' && V.phase === 2) {
    if (S.settings.claimEnd && V.trick.length === 0 && V.tricksDone <= 11) { // a last trick plays itself anyway
      const p = await call('claim_seat');
      if (p >= 0) { showClaim(p); return; }
    }
    const t = V.turn;
    if (t === 0) break;
    render(E('c.thinking', {}, { s: t }));
    const [card] = await Promise.all([call('ai_move', t), sleep(420 * pace())]);
    await doPlay(card);
    if (restartIfPending()) return;
  }
  if (restartIfPending()) return;
  S.busy = false;
  if (S.phase === 'play' && V.phase === 3) endHand();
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
  const p = S.claimer, hands = S.claimHands, n = 13 - V.tricksDone;
  $('claimTitle').textContent = tSeat('c.claimTitle', p, { n });
  const draw = hands[p].some(c => suitOf(c) === V.contract.trump) && hands[p].some(c => suitOf(c) !== V.contract.trump);
  $('claimWhy').textContent = tSeat(draw ? 'c.claimWhyDraw' : 'c.claimWhy', p);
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
  while (V.phase === 2) await call('play', await call('claim_move'));
  S.log.push(E('c.claimTook', {}, { s: S.claimer, n }));
  S.phase = 'play';
  S.busy = false;
  endHand();
}

// With the setting on, your only legal card plays itself after a short pause.
async function maybeAutoPlay() {
  if (!S.settings.autoForced || S.phase !== 'play' || S.busy || V.phase !== 2 || V.turn !== 0 || V.legal.length !== 1) return;
  const card = V.legal[0], hand = S.handNo, at = V.tricksDone * 4 + V.trick.length;
  render(E('c.onlyCard', { card }));
  await sleep(450 * pace() + 150);
  // Skip if anything moved on meanwhile (you played, undid, or started a new hand).
  if (S.handNo !== hand || V.tricksDone * 4 + V.trick.length !== at || S.busy || S.phase !== 'play' || V.turn !== 0) return;
  humanPlay(card);
}

async function doPlay(card) {
  const seat = V.turn;
  const from = sourceRect(seat, card);
  const r = await call('play', card);
  if (r === -2) return false;
  if (r >= 0) {
    const cards = V.lastTrick.slice(), leader = V.lastLeader;
    const endedAt = V.phase === 3 && !M.on ? await call('ended_at') : 13; // the bid was made and the rest played itself
    S.shownTrick = { cards, leader, winner: r };
    S.log.push({ parts: [E('c.led', { n: endedAt < 13 ? endedAt : V.tricksDone, card: cards[0] }, { s: leader }), E('c.took', {}, { s: r })] });
    if (endedAt < 13) { S.claimAt = endedAt * 4; S.log.push(E('tb.endedMade', { n: endedAt })); }
    render(E('c.takes', {}, { s: r }));
    await flyIn(seat, from);
    await sleep(1000 * pace());
    await sweepTo(r);
    S.shownTrick = null;
  } else {
    render();
    await flyIn(seat, from);
  }
  return true;
}

async function humanPlay(card) {
  if (S.phase !== 'play' || S.busy || V.turn !== 0 || !V.legal.includes(card)) return;
  S.raised = null;
  if (M.on) {
    if (M.conn.send({ t: 'move', m: { play: card } })) { S.busy = true; setMsg(''); render(); } else setMsg(E('mp.reconnecting'), true);
    return;
  }
  S.busy = true;
  const slot = 2 + V.tricksDone; // slot 1 is the deal before bidding, 2 to 14 your plays
  await call('save_state', slot);
  S.undo.push({ ...undoPoint('play', slot), forced: V.legal.length === 1 });
  await flagCard(card);
  clearHints();
  setMsg('');
  await doPlay(card);
  S.busy = false;
  if (V.phase === 3) endHand();
  else runBots();
}

async function endHand() {
  S.busy = true;
  S.phase = 'handEnd';
  const [d0, d1, kaboot] = await list('hand_result');
  const c = V.contract, bt = c.bidder % 2, made = V.teamTricks[bt] >= c.bid;
  S.lastDelta = [d0, d1];
  S.totals = [S.totals[0] + d0, S.totals[1] + d1];
  S.dealer = (S.dealer + 1) % 4;
  // i18n-keys: tb.kaboot0 tb.kaboot1 tb.reached0 tb.reached1
  if (kaboot >= 0) S.gameOver = { winner: kaboot, how: E('tb.kaboot' + kaboot) };
  else for (const x of [0, 1]) if (S.totals[x] >= S.rules.target) S.gameOver = { winner: x, how: E('tb.reached' + x, { n: S.rules.target }) };
  try { recordStats(d0); } catch (e) {} // statistics must never stop the game
  render('');
  S.handResult = { parts: [E(made ? 'tb.resultMade' : 'tb.resultDown', { b: c.bid, dot: c.trump }, { s: c.bidder }),
    E(bt === 0 ? 'tb.weTook' : 'tb.theyTook', {}, { n: V.teamTricks[bt] }), ...(S.gameOver ? [S.gameOver.how] : [])] };
  S.bestLine = null;
  fillHandDialog();
  S.busy = false;
  render('');
  $('dlgHand').showModal();
  computeBestLine();
}

function fillHandDialog() {
  $('handTitle').textContent = S.gameOver ? t(S.gameOver.winner === 0 ? 'c.youWinGame' : 'c.theyWinGame') : t('c.handDone', { n: S.handNo });
  $('handResult').innerHTML = logLine(S.handResult);
  renderHandTable();
  const b = $('btnNext');
  $('btnHandHome').hidden = !S.gameOver;
  if (M.on && S.gameOver) { b.textContent = t(M.host ? 'mp.rematch' : 'mp.waitRematch'); b.disabled = !M.host; }
  else { b.textContent = t(S.gameOver ? 'c.newGame' : 'c.nextHand'); b.disabled = false; }
}

// ---------- Online play ----------
async function startOnline(code) {
  V = null; // the engine's own table means nothing online
  S.rules = { levels: [null, 'normal', 'normal', 'normal'], scoring: 0, kaboot: true, suitLimit: true, endMade: true, target: 41, shuffle: 0, styles: NO_STYLES.slice() };
  S.phase = 'lobby';
  await MPPage.start({ M, code, game: GAME, file: 'tarneeb.html', rules: TB_RULES, roomButton: $('btnNew'), setMsg, // i18n-ok
    lobby: onlineLobby, view: onlineView, handOver: onlineHandOver, error: onlineError });
}
// The picker's With friends opens this page with ?friends=1: create a room, or go back to the picker.
function createOnline() {
  return MPPage.create({ game: GAME, file: 'tarneeb.html', setMsg, cancel: goHome, fail: k => goHome('./?err=' + k) }); // i18n-ok
}
// A game counts as in progress once a hand has started and until it is over; leaving or restarting it asks first.
const inProgress = () => !!S.rules && S.handNo > 0 && !S.gameOver;
const leaveText = () => t(M.on ? 'c.confirmLeaveRoom' : 'c.confirmLeave');
// Through the Back guard when it is set, so the picker replaces this page in history instead of sitting above it.
let guard = null;
const goHome = dest => (guard ? guard.leaveNow(dest) : location.replace(dest || './'));
function onlineError(m) { S.busy = false; setMsg(E(m.k), true); if (V) render(); }

function onlineLobby(m) {
  S.rules = { ...S.rules, ...m.rules, styles: m.seats.map((s, i) => (i && s.name === null && s.bot ? STYLE_KEYS[s.bot.style] : 'steady')) };
  S.totals = m.scores ? m.scores.slice() : [0, 0];
  S.handNo = m.hand;
  if (!m.scores) S.lastDelta = [0, 0];
  if (m.phase === 'lobby') S.phase = 'lobby';
  MPUI.lobby(m);
  if ($('dlgHand').open) fillHandDialog(); // a player who just became host gets the Rematch button
  if (V) render(); else drawTexts();
}

// Your turn, as the server's view shows it (a watcher holds no cards).
const myTurnOnline = () => !!V && V.hand.length > 0 &&
  ((V.phase === 0 && V.bidTurn === 0) || (V.phase === 1 && V.contract.bidder === 0) || (V.phase === 2 && V.turn === 0));
function onlinePhase() {
  S.phase = V.phase === 0 ? 'bid' : V.phase === 1 ? (V.contract.bidder === 0 && V.hand.length ? 'trump' : 'waitTrump')
    : V.phase === 2 ? 'play' : V.phase === 3 ? 'handEnd' : 'thrown';
}
function onlineTimer() {
  const key = myTurnOnline() ? `${S.handNo}:${V.phase}:${V.bids.join(',')}:${V.tricksDone * 4 + V.trick.length}` : '';
  if (key === M.turnKey) return;
  M.turnKey = key;
  MPUI.timer(key && M.lobby ? M.lobby.timer : 0);
}

async function onlineView(nv) {
  const old = V, events = M.events;
  M.events = [];
  const fresh = nv.phase === 0 && nv.bids.every(b => b === 0);
  if (fresh && (!old || old.phase !== 0 || old.bids.some(b => b !== 0))) { // a new deal
    S.log = []; S.shownTrick = null; S.raised = null; S.bidSuit = null; S.gameOver = null; M.record = null; M.tricks = null;
    if ($('dlgHand').open) $('dlgHand').close();
  }
  const plays = events.filter(e => e.move.play !== undefined), play = plays[plays.length - 1];
  const from = play ? sourceRect(play.seat, play.move.play) : null;
  for (const { seat, move } of events) {
    if (move.bid === undefined) continue;
    S.log.push(move.bid === 0 ? E('tb.passes', {}, { s: seat })
      : seat === 0 && move.suit !== undefined ? E('tb.bidsSuit.you', { b: move.bid, color: move.suit }) : E('tb.bids', { b: move.bid }, { s: seat }));
  }
  V = nv;
  S.dealer = V.dealer;
  S.busy = false;
  onlinePhase();
  if (old && old.phase < 2 && V.phase >= 2) S.log.push(E('tb.wonBid', { b: V.contract.bid, dot: V.contract.trump }, { s: V.contract.bidder }));
  // A view with another one queued behind it is drawn without animation, so a page that fell behind (a hidden tab,
  // a phone back from another app) catches up at once.
  const animate = M.behind <= 1 && !document.hidden;
  const ended = old && V.phase >= 2 && V.tricksDone > old.tricksDone;
  // the teams' tricks count to the trick that ended the hand, also when a made bid ended it early
  if (ended) S.log.push({ parts: [E('c.led', { n: V.teamTricks[0] + V.teamTricks[1], card: V.lastTrick[0] }, { s: V.lastLeader }), E('c.took', {}, { s: trickWinner(V.lastTrick, V.lastLeader, V.contract.trump) })] });
  if (play && ended && animate) {
    const cards = V.lastTrick.slice(), leader = V.lastLeader, r = trickWinner(cards, leader, V.contract.trump);
    S.shownTrick = { cards, leader, winner: r };
    render(E('c.takes', {}, { s: r }));
    await MPPage.capped(flyIn(play.seat, from));
    await sleep(1000 * pace());
    await MPPage.capped(sweepTo(r));
    S.shownTrick = null;
    render(myTurnOnline() ? E('c.yourTurn') : '');
  } else {
    render(myTurnOnline() ? E(V.phase === 0 ? 'tb.yourBid' : V.phase === 1 ? 'tb.chooseTrumps' : 'c.yourTurn') : '');
    if (play && animate) await MPPage.capped(flyIn(play.seat, from));
  }
  onlineTimer();
  maybeAutoPlay();
}

// The finished hand goes into this page's own engine, so the hand dialog, Best play, the review and Copy hand
// work as in solo play.
async function loadRecord(rec) {
  await call('set_options', S.rules.scoring, S.rules.kaboot ? 1 : 0, S.rules.suitLimit ? 1 : 0, S.rules.endMade ? 1 : 0);
  const owner = new Array(52).fill(0);
  rec.dealt.forEach((h, s) => h.forEach(c => { owner[c] = s; }));
  if (!(await engOut(owner, 'load_deal', rec.dealer)).r) return false;
  for (let i = 0; i < rec.bids.length; i++) if (!(await call('make_bid', rec.bids[i][0], rec.bids[i][1], rec.suits[i] >= 0 ? rec.suits[i] : 0))) return false;
  if ((await call('get_phase')) === 1 && !(await call('set_trump', rec.contract.trump))) return false;
  for (const c of rec.play) {
    if (V.phase === 3) break; // a made bid ended the hand; the engine played the rest the same plain way
    if ((await call('play', c)) === -2) return false;
  }
  return V.phase === 3;
}

async function onlineHandOver(m) {
  M.record = m.record;
  M.tricks = V ? V.teamTricks.slice() : [0, 0];
  M.turnKey = '';
  MPUI.timer(0);
  const rec = m.record, c = rec.contract, bt = c.bidder % 2;
  S.phase = 'handEnd';
  S.claimAt = rec.endedAt < 13 ? rec.endedAt * 4 : null;
  if (rec.endedAt < 13) S.log.push(E('tb.endedMade', { n: rec.endedAt }));
  S.lastDelta = rec.delta.slice();
  S.totals = m.scores.slice();
  // i18n-keys: tb.kaboot0 tb.kaboot1 tb.reached0 tb.reached1
  S.gameOver = m.over ? { winner: m.over.winner, how: rec.kaboot >= 0 ? E('tb.kaboot' + rec.kaboot) : E('tb.reached' + m.over.winner, { n: S.rules.target }) } : null;
  S.handResult = { parts: [E(M.tricks[bt] >= c.bid ? 'tb.resultMade' : 'tb.resultDown', { b: c.bid, dot: c.trump }, { s: c.bidder }),
    E(bt === 0 ? 'tb.weTook' : 'tb.theyTook', {}, { n: M.tricks[bt] }), ...(S.gameOver ? [S.gameOver.how] : [])] };
  try { recordOnlineStats(m); } catch (e) {} // statistics never hold up the game
  S.bestLine = null;
  await stopBestLine();
  const loaded = await loadRecord(rec).catch(() => false);
  fillHandDialog();
  $('btnReview').disabled = !loaded;
  render('');
  if (!$('dlgHand').open && !$('dlgReview').open) $('dlgHand').showModal();
  if (loaded) computeBestLine();
}

// ---------- Coach ----------
// Reasons as a Hard bot in your seat from what you can see; asking it never changes the bots' play.
const COACH_SIMS = 300;
function clearHints() { S.hintCard = null; S.bidHint = null; S.alts = null; $('alts').innerHTML = ''; }
const bidName = p => (p ? (S.rules.suitLimit ? t('tb.bidIn', { b: p >> 2, color: color(p & 3) }) : String(p >> 2)) : t('tb.pass'));
async function bidAlts() {
  const o = await list('bid_analyze', 0), a = [];
  for (let i = 0; i < o.length; i += 3) a.push({ p: o[i], v: o[i + 1] / 1000, make: o[i + 2] });
  return a.sort((x, y) => y.v - x.v);
}
async function cardAlts() {
  const o = await list('analyze', 0, COACH_SIMS), a = [];
  for (let i = 0; i < o.length; i += 3) a.push({ c: o[i], s: o[i + 1] / 100, t: o[i + 2] / 100 });
  return a.sort((x, y) => y.s - x.s);
}
// The coach's view of your current bid or card, worked out once per position and shared by the
// hint, the flag and statistics. It starts as soon as the decision is yours.
let check = null;
const checkKey = () => `${S.dealNo}:${S.phase}:${V.bids.join(',')}:${V.tricksDone * 4 + V.trick.length}`;
function wantsCheck() {
  if (M.on) return false;
  if (S.phase === 'bid') return V.phase === 0 && V.bidTurn === 0;
  return S.phase === 'play' && V.phase === 2 && V.turn === 0 && V.legal.length > 1;
}
function coachCheck() {
  const key = checkKey();
  if (check && check.key === key) return check.promise;
  const promise = (S.phase === 'bid' ? bidAlts() : cardAlts()).catch(() => null);
  check = { key, promise };
  return promise;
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
  const dealer = S.handDealer, claimAt = S.claimAt, trump = V.contract.trump;
  try {
    // Queued together, so a new hand started meanwhile cannot slip between these reads.
    const [dealt, log, suits, hist] = await Promise.all([
      Promise.all([0, 1, 2, 3].map(s => list('dealt_list', s))), list('bid_log'), list('bid_suits'), list('history_list'),
    ]);
    const bids = [];
    for (let i = 0; i < log.length; i += 3) bids.push(log.slice(i, i + 3));
    const rec = {
      rules: { scoring: S.rules.scoring, kaboot: S.rules.kaboot ? 1 : 0, suitLimit: S.rules.suitLimit ? 1 : 0 },
      dealer, dealt, bids, suits, trump, hist, claimAt,
    };
    const lost = await Stats.perfectTarneeb(papi, rec, { stale: () => token !== perfectToken });
    if (token === perfectToken && Stats.setPerfect(ST, gameId, n, finishId, lost)) saveStats();
  } catch (e) {} // the figure stays missing
}
function recordStats(d0) {
  const c = V.contract;
  const hand = {
    n: S.handNo, undo: S.undoUsed ? 1 : 0, coach: { ...S.coachRun }, score: d0,
    bid: c.bidder === 0 ? 1 : c.bidder === 2 ? 2 : 0, made: V.teamTricks[c.bidder % 2] >= c.bid,
  };
  const finishId = Stats.recordHand(ST, S.gameInfo, hand);
  if (S.gameOver) Stats.finishGame(ST, S.gameId, S.gameOver.winner === 0 ? 'win' : 'loss');
  saveStats();
  runPerfect(S.gameId, S.handNo, finishId);
}

// Online: the server's record of the hand goes to the online store, and its perfect-play figure is worked out
// from the same record. A watcher (not seated, or waiting for a seat) has no hand of their own.
const dealSig = rec => rec.dealt.map(h => h.join('.')).join('/');
function perfectOnline(run, r, n) {
  if (!r || !pworker) return;
  const token = ++perfectToken;
  run(token).then(lost => { if (token === perfectToken && Stats.setPerfect(STO, r.id, n, r.finishId, lost)) saveStats(); }).catch(() => {});
}
function recordOnlineStats(m) {
  if (!M.lobby || !M.lobby.seated || M.lobby.waiting) return;
  const rec = m.record, c = rec.contract, ru = S.rules, n = S.handNo;
  const rules = { scoring: ru.scoring, kaboot: ru.kaboot, suitLimit: ru.suitLimit, endMade: !!ru.endMade, target: ru.target };
  const hand = {
    undo: 0, coach: { checked: 0, mistakes: 0, lost: 0 }, score: rec.delta[0],
    bid: c.bidder === 0 ? 1 : c.bidder === 2 ? 2 : 0, made: M.tricks[c.bidder % 2] >= c.bid,
  };
  const r = Stats.recordOnline(STO, { code: M.code, n, sig: dealSig(rec), game: { levels: null, rules }, hand, result: m.over ? (m.over.winner === 0 ? 'win' : 'loss') : null });
  if (r) saveStats();
  const prec = {
    rules: { scoring: ru.scoring, kaboot: ru.kaboot ? 1 : 0, suitLimit: ru.suitLimit ? 1 : 0 },
    dealer: rec.dealer, dealt: rec.dealt, bids: rec.bids, suits: rec.suits, trump: c.trump, hist: rec.play,
    claimAt: rec.endedAt < 13 ? rec.endedAt * 4 : null,
  };
  perfectOnline(token => Stats.perfectTarneeb(papi, prec, { stale: () => token !== perfectToken }), r, n);
}

// The coach's list is kept as data and drawn again after a language switch.
function renderAlts() {
  const a = S.alts;
  if (!a) { $('alts').innerHTML = ''; return; }
  const rows = a.bids
    ? a.list.slice(0, 6).map(x => ({ label: cap(bidName(x.p)), text: t(x.p ? 'c.winMakeChance' : 'c.winChance', { v: Math.round(x.v * 100) + '%', make: x.make + '%' }) }))
    : a.list.map(x => ({ label: chip(x.c), text: t('tb.cardAlt', { t: x.t.toFixed(1), s: (x.s >= 0 ? '+' : '') + x.s.toFixed(1) }) }));
  $('alts').innerHTML = rows.map((r, i) => `<li><span class="lbl">${r.label}</span><span>${r.text}</span><span class="tag">${i === 0 ? t('c.bestTag') : ''}</span></li>`).join('');
}
async function showHint() {
  if (M.on) return;
  if (S.busy) { setCoach(E('c.waitTurn')); return; }
  if (S.phase === 'trump') { setCoach(E('tb.noTrumpCoach')); return; }
  if (S.phase === 'bid' && V.phase === 0 && V.bidTurn === 0) {
    S.busy = true; setCoach(E('c.coachThinking')); render();
    let alts;
    try { alts = await coachCheck(); if (!alts) throw new Error('no check'); } catch (e) { setCoach(E('c.coachFailed')); return; } finally { S.busy = false; } // i18n-ok
    if (restartIfPending()) return;
    const best = alts[0];
    S.bidHint = best.p;
    if (best.p && S.rules.suitLimit) S.bidSuit = best.p & 3;
    setCoach(best.p ? { k: 'tb.suggestBid', bid: best.p, make: best.make + '%' } : E('tb.suggestPass'));
    S.alts = { bids: true, list: alts };
    renderAlts();
    render();
    return;
  }
  if (S.phase !== 'play' || V.phase !== 2 || V.turn !== 0) { setCoach(E('c.waitTurn')); return; }
  S.busy = true; setCoach(E('c.coachThinking')); render();
  let alts;
  try { alts = await coachCheck(); if (!alts) throw new Error('no check'); } catch (e) { setCoach(E('c.coachFailed')); return; } finally { S.busy = false; } // i18n-ok
  if (restartIfPending()) return;
  S.hintCard = alts[0].c;
  setCoach(alts.length === 1 ? E('c.onlyLegal', { card: alts[0].c }) : E('c.bestPlayIs', { card: alts[0].c }));
  S.alts = { bids: false, list: alts };
  renderAlts();
  render();
  maybeAutoPlay(); // a hint pressed during a forced card's pause must not stop it playing
}
// Every bid and card you choose is added to the hand's coach figures; with Flag my mistakes on,
// a clearly weaker choice also shows a warning.
async function flagCard(card) {
  if (V.legal.length < 2) { setCoach(''); return; }
  const alts = await coachCheck(), best = alts && alts[0], mine = alts && alts.find(a => a.c === card);
  if (!mine) { setCoach(''); return; }
  const d = best.s - mine.s;
  S.coachRun.checked++; S.coachRun.lost += Math.max(0, d);
  const mistake = best.c !== card && d >= 1.5;
  if (mistake) S.coachRun.mistakes++;
  if (mistake && $('chkFlag').checked) setCoach(E('c.strongerCard', { card: best.c, d: d.toFixed(1) }), true);
  else setCoach('');
}
async function flagBid(pack) {
  const alts = await coachCheck(), best = alts && alts[0], mine = alts && alts.find(a => a.p === pack);
  if (!mine) { setCoach(''); return; }
  const d = best.v - mine.v;
  S.coachRun.checked++; S.coachRun.bidLost += Math.max(0, d);
  const mistake = best.p !== pack && d >= 0.03;
  if (mistake) S.coachRun.mistakes++;
  if (mistake && $('chkFlag').checked) setCoach(best.p ? { k: 'tb.bidStronger', bid: best.p, d: Math.round(d * 100) + '%' } : E('tb.passStronger', { d: Math.round(d * 100) + '%' }), true);
  else setCoach('');
}

// ---------- Best play column ----------
// Tricks each team takes if all four play perfectly with every card visible, from the deal.
// Computed one card at a time, so a new hand, undo or replay can stop it.
let lineToken = 0;
function renderHandTable() {
  const b = S.bestLine, tt = M.on && M.tricks ? M.tricks : V.teamTricks; // online, the next deal may have begun
  $('handTable').innerHTML = `<tr><td></td><td>${t('tb.tricksCol')}</td><td title="${t('tb.bestTitle')}">${t('c.bestPlay')}</td><td>${t('c.handCol')}</td><td>${t('c.total')}</td></tr>` +
    [0, 1].map(x => `<tr><td>${t(x === 0 ? 'tb.usFull' : 'tb.themFull', { a: name(x), b: name(x + 2) })}</td><td>${tt[x]}</td>` +
      `<td class="best">${b ? (b.approx ? '≈' : '') + b.tricks[x] : '…'}</td>` +
      `<td>${S.lastDelta[x] > 0 ? '+' : ''}${S.lastDelta[x]}</td><td>${S.totals[x]}</td></tr>`).join('');
  $('handNote').textContent = [b ? '' : t('c.workingOut'), t('tb.bestNote'), b && b.approx ? t('c.approxNote') : ''].filter(Boolean).join(' ');
}
async function computeBestLine() {
  const token = ++lineToken;
  await call('dd_line_start', 0);
  let step;
  do {
    step = await eng('dd_line_step', 1500, 1); // r: cards left; list: each team's tricks and an estimate flag
    if (token !== lineToken) return;
  } while (step.r > 0);
  S.bestLine = { tricks: step.list.slice(0, 2), approx: step.list[2] === 1 };
  if ($('dlgHand').open) renderHandTable();
}
async function stopBestLine() {
  lineToken++;
  await call('dd_done');
}

// ---------- Hand review (perfect play) ----------
const R = { scanToken: 0, k: 0, hist: [], dealt: [], bids: [], suits: [], leader: 0, trump: 0, bid: 0, bidder: 0, cache: new Map(), scanning: false, token: 0 };

async function openReview() {
  // The scores dialog stays open (and input blocked) until the record is read, so Undo, Replay or a new
  // game cannot change the hand underneath; the reads may wait behind a Best play step.
  if (S.busy) return;
  S.busy = true;
  R.dealt = [];
  for (let s = 0; s < 4; s++) R.dealt.push(await list('dealt_list', s));
  R.hist = await list('history_list');
  const log = await list('bid_log');
  R.bids = [];
  for (let i = 0; i < log.length; i += 3) R.bids.push([log[i], log[i + 1]]);
  R.suits = await list('bid_suits');
  const c = M.on && M.record ? M.record.contract : V.contract;
  R.bidder = c.bidder; R.bid = c.bid; R.trump = c.trump; R.leader = R.bidder;
  R.cache = new Map();
  R.scanning = false;
  R.found = null;
  $('rvMistakes').innerHTML = '';
  $('rvScan').disabled = false;
  $('dlgHand').close();
  $('dlgReview').showModal();
  S.busy = false;
  reviewGo(0);
}

function trickWinner(trick, leader, trump) {
  let w = 0;
  for (let i = 1; i < trick.length; i++) {
    const c = trick[i], b = trick[w];
    if ((suitOf(c) === trump && suitOf(b) !== trump) || (suitOf(c) === suitOf(b) && rankOf(c) > rankOf(b))) w = i;
  }
  return (leader + w) % 4;
}

function replay(k) {
  const hands = R.dealt.map(h => new Set(h));
  let trick = [], leader = R.leader, turn = leader;
  const tricks = [0, 0];
  for (let i = 0; i < k; i++) {
    const c = R.hist[i];
    hands[turn].delete(c);
    trick.push(c);
    if (trick.length === 4) {
      const w = trickWinner(trick, leader, R.trump);
      tricks[w % 2]++;
      trick = []; leader = w; turn = w;
    } else turn = (turn + 1) % 4;
  }
  return { hands, trick, leader, turn, tricks };
}

async function ddAt(k) {
  if (R.cache.has(k)) return R.cache.get(k);
  const o = await list('dd_analyze', k, 1500, 1);
  const a = [];
  for (let i = 0; i < o.length; i += 3) a.push({ c: o[i], v: o[i + 1] / 10, st: o[i + 2] });
  R.cache.set(k, a);
  return a;
}

// Values are the mover's team's tricks for the whole hand, so the mover always wants the highest.
function lossOf(alts, card) {
  const known = alts.filter(a => a.st !== 2), mine = alts.find(a => a.c === card);
  if (!known.length || !mine || mine.st === 2) return null;
  const best = Math.max(...known.map(a => a.v));
  return { best, loss: best - mine.v, approx: known.some(a => a.st === 1) };
}
const fmtV = a => (a.st === 2 ? '?' : (a.st === 1 ? '≈' : '') + a.v);
// Whether the contract is made when the mover's team ends with v tricks.
const contractNote = (turn, v) => {
  const bidderTricks = turn % 2 === R.bidder % 2 ? v : 13 - v;
  return bidderTricks >= R.bid ? 'tb.made' : 'tb.down';
};

function bidList() {
  return R.bids.map(([s, b], i) => name(s) + ' ' + (b ? b + (R.suits[i] >= 0 ? ' ' + dot(R.suits[i]) : '') : t('tb.pass'))).join(t('c.listSep'));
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
      rows += `<div>${dot(su)}${su === R.trump ? t('c.trumpsTag') : ''} ${cs.length ? cs.map(c => chip(c, c === next ? ' next' : '')).join('') : t('c.none')}</div>`;
    }
    const el = $('rvSeat' + s);
    el.className = 'rv-seat' + (next >= 0 && pos.turn === s ? ' mover' : '');
    el.innerHTML = `<b>${name(s)}${s === 2 ? ' ' + t('c.partnerTag') : ''}</b>${rows}`;
  }
  const areas = ['b', 'r', 't', 'l'];
  $('rvMid').innerHTML = pos.trick.map((c, i) => `<span style="grid-area:${areas[(pos.leader + i) % 4]}">${chip(c)}</span>`).join('');
  const done = k >= R.hist.length;
  $('rvStep').textContent = done ? t('c.rvEnd') : t('c.trickCard', { t: Math.floor(k / 4) + 1, c: (k % 4) + 1 });
  $('rvFirst').disabled = $('rvPrev').disabled = k === 0;
  $('rvNext').disabled = $('rvLast').disabled = done;
  $('rvAlts').innerHTML = '';
  const bidsLine = k === 0
    ? `<div class="rv-bids">${t('tb.rvBidding', { list: bidList() })} ` +
      `${tSeat('tb.rvWon', R.bidder, { b: R.bid, dot: dot(R.trump) })}</div>`
    : '';
  if (done) {
    const made = (R.bidder % 2 === 0 ? pos.tricks[0] : pos.tricks[1]) >= R.bid;
    $('rvInfo').innerHTML = `${t('tb.rvTeams', { a: pos.tricks[0], b: pos.tricks[1] })} ${tSeat(made ? 'tb.rvMade' : 'tb.rvDown', R.bidder, { b: R.bid })}`;
    return;
  }
  if (!R.cache.has(k)) $('rvInfo').innerHTML = tSeat('c.solving', pos.turn, { seat: name(pos.turn) }) + bidsLine;
  setTimeout(async () => {
    if (token !== R.token) return;
    const alts = await ddAt(k);
    if (token !== R.token) return;
    const res = lossOf(alts, next);
    const side = t(pos.turn % 2 === 0 ? 'c.yourTeam' : 'c.theirTeam');
    let info = tSeat('c.toPlay', pos.turn, { seat: name(pos.turn) });
    if (res) info += ' ' + t('tb.rvPerfect', { side, about: res.approx ? t('c.about') : '', v: res.best, note: t(contractNote(pos.turn, res.best)) });
    if (res && res.loss >= (res.approx ? 2 : 1))
      info += ` <span class="cost">${tn('tb.rvCost', res.loss, { seat: name(pos.turn), card: chip(next), side, about: res.approx ? t('c.about') : '' })}</span>`;
    if (alts.some(a => a.st === 1)) info += `<div class="note">${t('c.estNoteHabits')}</div>`;
    if (alts.some(a => a.st === 2)) info += `<div class="note">${t('c.unknownNote')}</div>`;
    $('rvInfo').innerHTML = info + bidsLine;
    const sorted = alts.slice().sort((a, b) => (a.st === 2) - (b.st === 2) || b.v - a.v);
    $('rvAlts').innerHTML = sorted.map(a => {
      const tags = [];
      if (a.c === next) tags.push(t('c.playedTag'));
      if (res && a.st !== 2 && a.v === res.best) tags.push(t('c.bestTag'));
      return `<li class="${a.c === next ? 'played' : ''}">${chip(a.c)}<span>${t('tb.rvAlt', { side, v: fmtV(a), note: a.st === 2 ? '' : t(contractNote(pos.turn, a.v)) })}</span><span class="tag">${tags.join(t('c.listSep'))}</span></li>`;
    }).join('');
  }, 30);
}

async function scanMistakes() {
  if (R.scanning) return;
  R.scanning = true;
  const tok = ++R.scanToken; // a scan from before the review was closed and reopened stops itself
  $('rvScan').disabled = true;
  const ks = [];
  // Cards played out after a claim or an early end were the page's, not yours, so the scan stops there.
  const end = S.claimAt != null ? Math.min(S.claimAt, R.hist.length) : R.hist.length;
  for (let k = 0; k < end; k++) if (replay(k).turn === 0) ks.push(k);
  ks.reverse(); // late positions solve fastest
  const found = [], box = $('rvMistakes');
  for (let i = 0; i < ks.length; i++) {
    if (!R.scanning || tok !== R.scanToken) return;
    box.innerHTML = `<div class="msg">${t('c.checking', { i: i + 1, n: ks.length })}</div>`;
    await sleep(20);
    if (!R.scanning || tok !== R.scanToken) return;
    const k = ks[i], res = lossOf(await ddAt(k), R.hist[k]);
    if (res && res.loss >= (res.approx ? 2 : 1)) found.push({ k, loss: res.loss, approx: res.approx });
  }
  if (tok !== R.scanToken) return;
  R.scanning = false;
  found.sort((a, b) => a.k - b.k);
  R.found = found;
  drawScan();
}
function drawScan() {
  const box = $('rvMistakes'), found = R.found;
  if (!found) return;
  box.innerHTML = found.length
    ? `<div>${t('tb.scanFound', { n: found.length })}</div>` + found.map(f =>
        `<button type="button" data-k="${f.k}">${tn('tb.scanItem', f.loss, { t: Math.floor(f.k / 4) + 1, card: chip(R.hist[f.k]), about: f.approx ? t('c.about') : '' })}</button>`).join('')
    : `<div>${t('tb.scanNone')}</div>`;
  box.querySelectorAll('button').forEach(b => { b.onclick = () => reviewGo(+b.dataset.k); });
}

// The bot's style next to its name; nothing for Steady.
function styleTag(s) {
  const k = s && S.rules && S.rules.styles ? S.rules.styles[s] : 'steady';
  return STYLES[k] && k !== 'steady' ? ` <span class="style-tag">${styleName(k)}</span>` : '';
}

function handTextNow() {
  const start = S.undo[0];
  return TarneebText.handText({
    rules: { scoring: S.rules.scoring, kaboot: !!S.rules.kaboot, suitLimit: !!S.rules.suitLimit, endMade: !!S.rules.endMade, target: S.rules.target, shuffle: S.rules.shuffle || 0 },
    styles: (S.rules.styles || NO_STYLES).slice(1), levels: S.rules.levels.slice(1),
    // S.dealer already names the next dealer in solo play; online the record names the hand's dealer
    scores: M.on ? S.totals.map((x, i) => x - S.lastDelta[i]) : start ? start.totals : S.totals, dealer: M.on && M.record ? M.record.dealer : (S.dealer + 3) % 4,
    bids: R.bids.map(([s, b], i) => [s, b, R.suits[i]]), trump: R.trump, dealt: R.dealt, hist: R.hist,
  });
}
async function copyHand() {
  const text = handTextNow(), b = $('rvCopy');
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
  R.scanToken++;
  R.token++;
  $('dlgReview').close();
  call('dd_done');
  if (M.on && S.phase !== 'handEnd') return; // online, the next deal has begun
  renderHandTable();
  $('dlgHand').showModal();
}

// ---------- Animations ----------
const SPEEDS = {
  slow: { move: 1.6, pace: 1.5 },
  normal: { move: 1, pace: 1 },
  fast: { move: 0.55, pace: 0.55 },
  off: { move: 0, pace: 0.45 },
};
const speed = () => SPEEDS[S.settings.speed] || SPEEDS.normal;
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
  const m = speed().move;
  if (!el || !from || !m) return;
  if (reducedMotion.matches) { await settle(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150 * m })); return; }
  const to = el.getBoundingClientRect(), a = centerOf(from), b = centerOf(to);
  const k = seat === 0 ? from.width / to.width : 0.45;
  await settle(el.animate([
    { transform: `translate(${a.x - b.x}px, ${a.y - b.y}px) scale(${k})`, opacity: seat === 0 ? 1 : 0.4 }, // i18n-ok
    { transform: 'none', opacity: 1 },
  ], { duration: 280 * m, easing: 'cubic-bezier(.2,.7,.3,1)' }));
}
async function sweepTo(winner) {
  const m = speed().move;
  if (!m) return;
  const cards = [0, 1, 2, 3].map(s => $('slot' + s).firstElementChild).filter(Boolean);
  if (reducedMotion.matches) {
    await Promise.all(cards.map(el => settle(el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150 * m, fill: 'forwards' }))));
    return;
  }
  const to = centerOf($('seat' + winner).getBoundingClientRect());
  await Promise.all(cards.map((el, i) => {
    const c = centerOf(el.getBoundingClientRect());
    return settle(el.animate([
      { transform: 'none', opacity: 1 },
      { transform: `translate(${to.x - c.x}px, ${to.y - c.y}px) scale(.35)`, opacity: 0 }, // i18n-ok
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
function undoPoint(phase, slot) {
  return { phase, slot, totals: S.totals.slice(), lastDelta: S.lastDelta.slice(), dealer: S.dealer, handNo: S.handNo, log: S.log.slice(), coachRun: { ...S.coachRun }, claimAt: S.claimAt };
}
async function restorePoint(p) {
  await call('load_state', p.slot);
  Object.assign(S, {
    phase: p.phase, totals: p.totals.slice(), lastDelta: p.lastDelta.slice(), dealer: p.dealer, handNo: p.handNo,
    log: p.log.slice(), gameOver: null, shownTrick: null, raised: null, bidSuit: null, coachRun: { ...p.coachRun }, claimAt: p.claimAt,
  });
}
const canUndo = () => !S.busy && S.undo.length > 1 && (S.phase === 'handEnd' || (S.phase === 'play' && V.turn === 0));
const canReplay = () => !S.busy && S.undo.length > 0 && (S.phase === 'play' || S.phase === 'trump' || S.phase === 'handEnd');

async function undo() {
  if (!canUndo()) return;
  let p = S.undo.pop();
  // Forced plays are skipped, so Undo takes back your last real choice (the bottom point, bidding, is never forced).
  while (p.forced) p = S.undo.length > 1 ? S.undo.pop() : S.undo[0];
  S.busy = true;
  S.undoUsed = true;
  $('dlgHand').close();
  await stopBestLine();
  await restorePoint(p);
  clearHints(); setCoach('');
  S.busy = false;
  if (p.phase === 'bid') { setMsg(E('c.forcedBack')); await runBidding(); return; }
  setMsg(E('c.tookBack'));
  render(E('c.yourTurn'));
}

async function replayHand() {
  if (!canReplay()) return;
  S.busy = true;
  S.undoUsed = true;
  $('dlgHand').close();
  await stopBestLine();
  S.undo.length = 1;
  await restorePoint(S.undo[0]);
  clearHints(); setCoach('');
  setMsg(E('c.replayingDeal'));
  await runBidding();
}

// ---------- Rendering ----------
// The message line, the coach's message and the table status are kept as entries (see logLine).
// Coach entries naming a bid hold it packed (bid), shown with bidName.
const shown = { msg: '', err: false, coach: '', warn: false, status: '' };
function setMsg(e, err) { shown.msg = e; shown.err = !!err; drawTexts(); }
function setCoach(e, warn) { shown.coach = e; shown.warn = !!warn; drawTexts(); }
function coachLine(e) {
  if (e && e.bid !== undefined) return t(e.k, { bid: bidName(e.bid), make: e.make, d: e.d });
  return logLine(e);
}
function drawTexts() {
  const m = $('msg'); m.innerHTML = logLine(shown.msg); m.className = 'msg' + (shown.err ? ' err' : '');
  const c = coachLine(shown.coach);
  const cm = $('coachMsg'); cm.innerHTML = c; cm.className = 'coach-msg' + (shown.warn ? ' warn' : '');
  const mm = $('coachMsgM'); mm.innerHTML = c; mm.className = 'coach-msg m-only' + (shown.warn ? ' warn' : '');
  $('status').innerHTML = logLine(shown.status);
}

function cardEl(c, tag = 'div') {
  const el = document.createElement(tag);
  const n = RANKS[rankOf(c)];
  el.className = `card s${suitOf(c)}`;
  el.innerHTML = `<span class="r">${n}</span><span class="big${n.length > 1 ? ' two' : ''}">${n}</span><span class="r2">${n}</span>`;
  el.setAttribute('aria-label', label(c));
  return el;
}

function sortKey(c) {
  const trump = V && V.phase >= 2 ? V.contract.trump : -1;
  return (suitOf(c) === trump ? -1 : DISPLAY_SUIT_ORDER.indexOf(suitOf(c))) * 13 + rankOf(c);
}

function bidTag(s) {
  const b = V.bids[s], c = V.contract;
  if (V.phase >= 2 && c.bidder === s) return `<div class="bidtag">${t('tb.bidTagHtml', { b: c.bid })} ${dot(c.trump)}</div>`;
  if (b > 0) return `<div class="bidtag">${t('tb.bidTagHtml', { b })}</div>`;
  if (b === -1) return `<div class="bidtag">${t('tb.pass')}</div>`;
  return '';
}

function render(status) {
  if (!V) return;
  $('claimPanel').hidden = S.phase !== 'claim';
  const playing = S.phase === 'play';
  const turn = playing ? V.turn : S.phase === 'bid' ? V.bidTurn : -1;
  for (let s = 0; s < 4; s++) {
    const el = $('seat' + s);
    el.className = `seat ${POS[s]}${turn === s ? ' turn' : ''}`;
    el.innerHTML = `
      <div class="name">${name(s)}${styleTag(s)}${S.dealer === s && S.phase !== 'handEnd' ? ` <span class="chip" title="${t('c.dealer')}">${t('c.dealerChip')}</span>` : ''}${s === 2 ? ` <span class="chip partner">${t('c.partnerChip')}</span>` : ''}</div>
      ${bidTag(s)}
      ${s === 0 ? '' : `<div class="backs">${'<i></i>'.repeat(V.counts[s])}</div>`}`;
  }

  for (let s = 0; s < 4; s++) { $('slot' + s).innerHTML = ''; $('slot' + s).className = `slot ${POS[s]}`; }
  if (S.shownTrick) {
    const { cards, leader, winner } = S.shownTrick;
    cards.forEach((c, i) => $('slot' + ((leader + i) % 4)).appendChild(cardEl(c)));
    $('slot' + winner).classList.add('win');
  } else if (playing) V.trick.forEach((c, i) => $('slot' + ((V.leader + i) % 4)).appendChild(cardEl(c)));
  if (status !== undefined) shown.status = status;
  drawTexts();

  // Tricks per team, on the table; the bidding team shows its target.
  const showTally = V.phase >= 2 && V.contract.bidder >= 0;
  $('tally').hidden = !showTally;
  if (showTally) {
    const bt = V.contract.bidder % 2;
    $('tally').innerHTML = [0, 1].map(x =>
      `<div${x === bt ? ' class="bidder"' : ''}>${teamName(x)} <b>${V.teamTricks[x]}</b>${x === bt ? ` / ${V.contract.bid}` : ''}</div>`).join('');
  }

  // Bidding panel: with the suit limit, pick a suit, then a number.
  const myBid = S.phase === 'bid' && V.phase === 0 && V.bidTurn === 0 && !S.busy && (!M.on || V.legalBids.length > 0); // a watcher has no bids
  $('bidPanel').hidden = !myBid;
  if (myBid) {
    const legal = new Set(V.legalBids), lim = S.rules.suitLimit;
    // The panel can cover the side seats on a phone, so it repeats the other players' bids.
    const bidOf = q => (V.bids[q] > 0 ? `<b>${V.bids[q]}</b>` : V.bids[q] === -1 ? t('tb.pass') : t('c.yetToBid'));
    $('bidOthers').innerHTML = [1, 2, 3].map(q => name(q) + ' ' + bidOf(q)).join(' · ');
    const suitsEl = $('bidSuits');
    suitsEl.hidden = !lim;
    suitsEl.innerHTML = '';
    if (lim) {
      $('bidTitle').textContent = S.bidSuit === null ? t('tb.bidPickSuit') : t('tb.bidInColor', { color: color(S.bidSuit) });
      for (const s of DISPLAY_SUIT_ORDER) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn suit-btn' + (S.bidSuit === s ? ' sel' : ''); // i18n-ok
        b.innerHTML = `${dot(s)} ${color(s)}`;
        b.disabled = ![7, 8, 9, 10, 11, 12, 13].some(n => legal.has(n * 4 + s));
        b.onclick = () => { S.bidSuit = s; render(); };
        suitsEl.appendChild(b);
      }
    } else $('bidTitle').textContent = t('tb.bidTitle');
    $('btnBidPass').classList.toggle('hint', S.bidHint === 0);
    const nums = $('bidNums');
    nums.innerHTML = '';
    for (let n = 7; n <= 13; n++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn';
      b.textContent = n;
      b.disabled = lim ? S.bidSuit === null || !legal.has(n * 4 + S.bidSuit) : !legal.has(n * 4);
      if (S.bidHint && (S.bidHint >> 2) === n && (!lim || (S.bidHint & 3) === S.bidSuit)) b.classList.add('hint');
      b.onclick = () => humanBid(n);
      nums.appendChild(b);
    }
  }
  const choosing = S.phase === 'trump' && !S.busy;
  $('trumpPanel').hidden = !choosing;
  if (choosing) {
    const ts = $('trumpSuits');
    ts.innerHTML = '';
    for (const s of DISPLAY_SUIT_ORDER) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn';
      b.innerHTML = `${dot(s)} ${color(s)}`;
      b.onclick = () => chooseTrump(s);
      ts.appendChild(b);
    }
  }

  // Your hand
  const hand = V.hand.slice().sort((a, b) => sortKey(a) - sortKey(b));
  const legal = playing && V.turn === 0 && !S.busy ? new Set(V.legal) : null;
  const handEl = $('hand');
  handEl.innerHTML = '';
  handEl.style.setProperty('--n', hand.length);
  for (const c of hand) {
    const b = cardEl(c, 'button');
    b.type = 'button';
    if (legal) {
      if (!legal.has(c)) b.disabled = true;
      b.onclick = e => tapCard(c, e);
      if (S.raised === c) { b.classList.add('raised'); b.setAttribute('aria-pressed', 'true'); }
      else if (S.hintCard === c) b.classList.add('hinted');
    } else { b.disabled = true; b.classList.add('idle'); }
    b.dataset.card = c;
    handEl.appendChild(b);
  }
  $('btnUndo').hidden = S.phase !== 'play';
  $('btnReplay').hidden = S.phase !== 'play' && S.phase !== 'trump';
  $('btnUndo').disabled = !canUndo();
  $('btnReplay').disabled = !canReplay();

  // Contract and scores
  const c = V.contract;
  let ch;
  if (V.phase === 2 || V.phase === 3) {
    ch = `<div class="contract-line">${tSeat('tb.contractLineHtml', c.bidder, { b: c.bid, dot: dot(c.trump), color: color(c.trump) })}</div>` +
      `<div class="contract-line">${t('tb.contractTricks', { a: V.teamTricks[0], b: V.teamTricks[1] })}</div>`;
  } else if (c.bidder >= 0) ch = `<div class="contract-line">${tSeat('tb.highest', c.bidder, { b: c.bid, who: name(c.bidder) })}</div>`;
  else ch = `<div class="contract-line">${t('tb.biddingNow')}</div>`;
  $('contract').innerHTML = ch;
  $('scores').innerHTML = `<tr><td style="color:var(--muted)">${t('c.gameToN', { n: S.rules.target })}</td><td style="color:var(--muted)">${t('c.last')}</td><td style="color:var(--muted)">${t('c.total')}</td></tr>` +
    [0, 1].map(x => `<tr><td>${t(x === 0 ? 'tb.usFull' : 'tb.themFull', { a: name(x), b: name(x + 2) })}</td><td>${S.lastDelta[x] ? (S.lastDelta[x] > 0 ? '+' : '') + S.lastDelta[x] : ''}</td><td>${S.totals[x]}</td></tr>`).join('');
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
  const solo = Stats.summarize(ST, GAME, I18n.t), on = Stats.summarize(STO, GAME, I18n.t, { online: true });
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
  f.scoring.value = String(st.scoring);
  f.kaboot.checked = !!st.kaboot;
  f.suitLimit.checked = !!st.suitLimit;
  f.endMade.checked = !!st.endMade;
  f.target.value = String(st.target);
  f.shuffle.value = String(st.shuffle || 0);
  f.autoForced.checked = !!st.autoForced;
  f.claimEnd.checked = !!st.claimEnd;
  for (let s = 1; s < 4; s++) f['level' + s].value = st.levels[s];
  f.speed.value = SPEEDS[st.speed] ? st.speed : 'normal';
  for (let s = 1; s < 4; s++) f['style' + s].value = STYLES[st.styles[s]] ? st.styles[s] : 'steady';
  $('dlgSettings').showModal();
}
// Option names and style descriptions, filled again when the language changes; selections are kept.
// i18n-keys: c.speed.slow c.speed.normal c.speed.fast c.speed.off
function fillSettingsText() {
  const f = $('formSettings');
  const keep = f.speed.value;
  f.speed.innerHTML = Object.keys(SPEEDS).map(k => `<option value="${k}">${t('c.speed.' + k)}</option>`).join('');
  if (keep) f.speed.value = keep;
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
  $('btnLang').textContent = I18n.lang() === 'ar' ? 'EN' : 'ع'; // i18n-ok: the other language's own name
  const ar = I18n.lang() === 'ar';
  [['rvFirst', '⏮', '⏭'], ['rvPrev', '◀', '▶'], ['rvNext', '▶', '◀'], ['rvLast', '⏭', '⏮']].forEach(([id, en, rtl]) => { $(id).textContent = ar ? rtl : en; });
  if (bannerArgs) showBanner(...bannerArgs);
  if ($('fatal').firstChild) $('fatal').innerHTML = `<p class="fatal">${t('c.engineFail', { err: S.fatal })}</p>`;
  fillSettingsText();
  if (stylesPop) stylesPop.update(styleItems());
  if (M.on) MPUI.relang();
  if (!V || !S.rules) return;
  render();
  renderAlts();
  if (S.phase === 'claim') drawClaim();
  if ($('dlgStats').open) renderStats();
  if ($('dlgHand').open) fillHandDialog();
  if ($('dlgReview').open) { reviewGo(R.k); if (!R.scanning) drawScan(); }
}

function wire() {
  document.addEventListener('pointerdown', e => { lastPointer = e.pointerType || 'mouse'; }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') lastPointer = 'keyboard'; }, true);
  document.addEventListener('click', e => { if (!e.target.closest('[data-card]')) lowerCard(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') lowerCard(); });
  $('selSpeed').onchange = e => { S.settings.speed = e.target.value; saveSettings(); };
  $('chkAutoForced').onchange = e => { S.settings.autoForced = e.target.checked; saveSettings(); maybeAutoPlay(); };
  $('chkClaimEnd').onchange = e => { S.settings.claimEnd = e.target.checked; saveSettings(); };
  $('btnClaimGo').onclick = finishClaim;
  $('btnBidPass').onclick = () => humanBid(0);
  $('btnUndo').onclick = undo;
  $('btnReplay').onclick = replayHand;
  $('btnHandUndo').onclick = undo;
  $('btnHandReplay').onclick = replayHand;
  $('btnReview').onclick = openReview;
  $('btnHint').onclick = showHint;
  $('btnHintM').onclick = showHint;
  $('chkFlag').checked = S.settings.flag !== false;
  $('chkFlag').onchange = e => { S.settings.flag = e.target.checked; saveSettings(); };
  $('rvFirst').onclick = () => reviewGo(0);
  $('rvPrev').onclick = () => reviewGo(R.k - 1);
  $('rvNext').onclick = () => reviewGo(R.k + 1);
  $('rvLast').onclick = () => reviewGo(R.hist.length);
  document.addEventListener('keydown', e => {
    if (!$('dlgReview').open) return;
    const fwd = I18n.lang() === 'ar' ? 'ArrowLeft' : 'ArrowRight', back = fwd === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
    if (e.key === back) reviewGo(R.k - 1);
    if (e.key === fwd) reviewGo(R.k + 1);
  });
  $('btnLang').onclick = () => I18n.setLang(I18n.lang() === 'ar' ? 'en' : 'ar');
  I18n.onChange = relang;
  $('rvScan').onclick = scanMistakes;
  $('rvCopy').onclick = copyHand;
  $('rvClose').onclick = closeReview;
  $('dlgReview').addEventListener('cancel', e => { e.preventDefault(); closeReview(); });
  $('btnInstall').onclick = () => { $('dlgSettings').close('cancel'); installApp(); };
  $('btnStats').onclick = openStats;
  $('statsClose').onclick = () => $('dlgStats').close();
  $('statsClear').onclick = () => {
    if (!clearArmed) { clearArmed = true; $('statsClear').textContent = t('c.tapClear'); return; }
    ST = Stats.emptyStats(); STO = Stats.emptyStats(); saveStats();
    clearArmed = false;
    renderStats();
  };
  $('btnSettings').onclick = openSettings;
  $('btnNew').onclick = async () => { // solo only; online MPPage.start makes it the room button
    if (S.busy) return;
    if (inProgress() && !(await UI.confirm({ text: t('c.confirmNew'), ok: t('c.startNewGame') }))) return;
    if (!S.busy) newGame();
  };
  $('btnGames').onclick = async () => { if (!(M.on || inProgress()) || await UI.confirm({ text: leaveText(), ok: t('c.leave') })) goHome(); };
  $('btnHandHome').onclick = () => goHome();
  guard = UI.backGuard({ win: window, inProgress: () => M.on || inProgress(), ask: () => UI.confirm({ text: leaveText(), ok: t('c.leave') }), leave: dest => location.replace(dest || './') });
  $('dlgHand').addEventListener('cancel', e => e.preventDefault());
  $('btnHandRoom').onclick = () => MPUI.show();
  $('btnNext').onclick = () => {
    $('dlgHand').close();
    if (M.on) { M.conn.send(S.gameOver ? { t: 'rematch' } : { t: 'next' }); return; }
    if (S.gameOver) newGame(); else startHand();
  };
  $('dlgSettings').addEventListener('close', () => {
    if ($('dlgSettings').returnValue !== 'apply' || M.on) return;
    const f = $('formSettings');
    Object.assign(S.settings, {
      scoring: Number(f.scoring.value), kaboot: f.kaboot.checked, suitLimit: f.suitLimit.checked, endMade: f.endMade.checked,
      target: Number(f.target.value), shuffle: Number(f.shuffle.value), levels: [null, f.level1.value, f.level2.value, f.level3.value],
      styles: [null, f.style1.value, f.style2.value, f.style3.value],
    });
    saveSettings();
    if (!S.busy) newGame();
    else { S.restartPending = true; setMsg(E('c.settingsSaved')); }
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
  $('btnInstall').hidden = true;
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
    $('btnInstall').hidden = false;
    let dismissed = false;
    try { dismissed = localStorage.getItem('leekha-install-dismissed') === '1'; } catch (err) {}
    if (!dismissed && $('banner').hidden)
      showBanner('c.installOfflineGame', 'c.install', installApp, 'c.notNow', () => {
        try { localStorage.setItem('leekha-install-dismissed', '1'); } catch (err) {}
      });
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    $('btnInstall').hidden = true;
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
  for (const [id, ic] of [['btnGames', 'home'], ['btnStats', 'stats'], ['btnSettings', 'gear'], ['btnNew', 'restart'], ['btnHint', 'bulb'], ['btnHintM', 'bulb'], ['btnStylesInfo', 'info']]) $(id).innerHTML = UI.icon(ic);
  stylesPop = UI.stylePopover($('btnStylesInfo'), styleItems());
  setupPwa();
  try {
    worker = new Worker('tarneeb-worker.js');
    worker.onmessage = onEngineMessage;
    await call('init', (Math.random() * 4294967295) >>> 0);
  } catch (e) {
    $('main').hidden = true;
    S.fatal = String(e && e.message || e);
    $('fatal').innerHTML = `<p class="fatal">${t('c.engineFail', { err: S.fatal })}</p>`;
    return;
  }
  try {
    pworker = new Worker('tarneeb-worker.js');
    pworker.onmessage = e => { const { id, error, r, list } = e.data, p = ppending.get(id); ppending.delete(id); if (p) (error ? p.reject(new Error(error)) : p.resolve({ r, list })); };
    await peng('init', [1]);
  } catch (e) { pworker = null; }
  loadSettings();
  loadStats();
  wire();
  relang();
  if (new URLSearchParams(location.search).get('friends') === '1') { createOnline(); return; }
  const room = new URLSearchParams(location.search).get('room');
  if (room !== null) {
    const code = MP.normCode(room);
    if (code) { startOnline(code); return; }
    setMsg(E('mp.badCode'), true);
  }
  newGame();
}
boot();
