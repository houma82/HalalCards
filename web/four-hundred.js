// The 400 page (four-hundred.html): loaded after the shared scripts, as the page's inline script was.
I18n.init();
const t = I18n.t, tn = I18n.tn, tSeat = I18n.tSeat;

const RANKS = ['2','3','4','5','6','7','8','9','10','11','12','13','1']; // 1 is the ace, the highest card
// i18n-keys: c.seat0 c.seat1 c.seat2 c.seat3
const name = s => I18n.seatName(s); // online, other players' names (cleaned and isolated)
// i18n-keys: c.colorLc0 c.colorLc1 c.colorLc2 c.colorLc3
const color = s => t('c.colorLc' + s);
const POS = ['bottom', 'right', 'top', 'left'];
const DISPLAY_SUIT_ORDER = [3, 2, 0, 1]; // hearts, always trumps, first
const TRUMP = 3;
// Measured with scripts/400_levels.js (see CLAUDE.md). bid is the engine's bidding mode.
const LEVELS = { easy: { sims: 10, noise: 0.35, bid: 0 }, normal: { sims: 30, noise: 0.1, bid: 3 }, hard: { sims: 300, noise: 0, bid: 3 } };
// Bot styles: habits the bot plays when nearly as good as its best choice (engine ids in set_style).
// i18n-keys: c.style.steady.name c.style.bold.name c.style.cautious.name c.style.backer.name c.style.spoiler.name fh.style.steady.desc fh.style.bold.desc fh.style.cautious.desc fh.style.backer.desc fh.style.spoiler.desc
const STYLES = { steady: { id: 0 }, bold: { id: 1 }, cautious: { id: 2 }, backer: { id: 3 }, spoiler: { id: 4 } };
const styleName = k => t('c.style.' + k + '.name'), styleDesc = k => t('fh.style.' + k + '.desc');
const NO_STYLES = [null, 'steady', 'steady', 'steady'];

const suitOf = c => Math.floor(c / 13), rankOf = c => c % 13;
const label = c => t('c.card', { color: color(suitOf(c)), rank: RANKS[rankOf(c)] });
// Messages are kept as { k, p, s, n } and turned into text when drawn, so a language switch rewrites
// them. Params named card*, seat* and color* hold card codes, seat numbers and suits; seats* a list
// of seats and bids* the four bids.
function param(k, v, plain) {
  if (k.startsWith('card')) return plain ? label(v) : chip(v);
  if (k.startsWith('seats')) return v.map(s => name(s)).join(t('c.listSep'));
  if (k.startsWith('seat')) return name(v);
  if (k === 'dot' || k.startsWith('color')) return plain ? color(v) : dot(v);
  if (k.startsWith('bids')) return v.map((b, s) => `${name(s)} ${b}`).join(t('c.listSep'));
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
  settings: { levels: [null, 'normal', 'normal', 'normal'], target: 41, win13: false, speed: 'normal', autoForced: false, claimEnd: false, flag: true, styles: NO_STYLES.slice() },
  totals: [0, 0, 0, 0], lastDelta: [0, 0, 0, 0], dealer: 0, handNo: 0,
  rules: null, restartPending: false, // rules: the settings in force for the current game
  phase: 'idle', busy: false, raised: null, hintCard: null, bidHint: null, undo: [], log: [], shownTrick: null, gameOver: null,
  dealNo: 0, handDealer: 0, claimAt: null, gameId: null, gameInfo: null,
  coachRun: { checked: 0, mistakes: 0, lost: 0, bidLost: 0 }, undoUsed: false, handTotals: [0, 0, 0, 0],
};

// ---------- Online play ----------
// M.on: this page plays a room on the server. V then comes from the server's view (already turned so you
// are seat 0), moves are sent instead of played, and the engine only replays finished hands for the review.
const GAME = '400';
const M = MPPage.state({ hand: null }); // hand: the finished hand's bids and tricks per seat, for the hand dialog
const STYLE_KEYS = Object.keys(STYLES); // in engine id order, 0 to 4
// The rules the host can set, with the settings dialog's labels; the first option is the server's default.
const FH_RULES = [
  { rule: 'target', label: 'c.gameTo', options: [[41, 'mp.n41'], [31, 'mp.n31']] },
  { rule: 'win13', label: 'fh.win13', options: [[false, 'mp.no'], [true, 'mp.yes']] },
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
  try { const raw = localStorage.getItem('400-settings'); if (raw) Object.assign(S.settings, JSON.parse(raw)); } catch (e) {}
  fixLevels(S.settings);
  const st = S.settings.styles;
  S.settings.styles = NO_STYLES.map((d, i) => (i && Array.isArray(st) && Object.hasOwn(STYLES, st[i]) ? st[i] : d));
}
let ST = Stats.emptyStats();
// Online hands go to a store of their own (STO), grouped by room game.
let STO = Stats.emptyStats();
const loadStore = key => { try { return Stats.load(localStorage.getItem(key)); } catch (e) { return Stats.emptyStats(); } };
const saveStore = (key, st) => { try { localStorage.setItem(key, Stats.dump(st)); } catch (e) {} };
function loadStats() { ST = loadStore('400-stats'); STO = loadStore('400-stats-online'); }
function saveStats() { saveStore('400-stats', ST); saveStore('400-stats-online', STO); }
function saveSettings() {
  try { localStorage.setItem('400-settings', JSON.stringify(S.settings)); } catch (e) {}
}

async function pushEngineSettings() {
  const st = S.rules;
  await call('set_options', st.win13 ? 1 : 0);
  for (let s = 1; s < 4; s++) {
    const L = LEVELS[st.levels[s]] || LEVELS.normal;
    await call('set_persona', s, L.sims, L.noise);
    await call('set_bidding', s, L.bid);
  }
  for (let s = 1; s < 4; s++) await call('set_style', s, (STYLES[st.styles[s]] || STYLES.steady).id);
  await call('set_style', 0, 0); // the coach's seat is always Steady
  await call('set_target', st.target);
  await call('set_persona', 0, 300, 0); // the coach reasons as a Hard bot in your seat
  await call('set_bidding', 0, 3);
}

async function newGame() {
  S.busy = true;
  S.restartPending = false;
  const { levels, target, win13 } = S.settings;
  S.rules = { levels: levels.slice(), target, win13: !!win13, styles: S.settings.styles.slice() };
  await pushEngineSettings();
  S.totals = [0, 0, 0, 0];
  S.lastDelta = [0, 0, 0, 0];
  S.handNo = 0;
  S.gameOver = null;
  S.gameId = Stats.newId();
  S.gameInfo = { id: S.gameId, levels: S.rules.levels.slice(1), rules: { target: S.rules.target, win13: S.rules.win13 } };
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
  S.handTotals = S.totals.slice();
  await call('set_totals', ...S.totals);
  await call('start_hand', S.dealer);
  S.log = [];
  S.shownTrick = null; S.raised = null;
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

const bidTotal = () => V.bids.reduce((a, b) => a + b, 0);

// Bots bid until it's your turn or the bidding ends.
async function runBidding() {
  S.busy = true;
  S.phase = 'bid';
  while (V.phase === 0 && V.bidTurn !== 0) {
    const t = V.bidTurn;
    render(E('c.thinking', {}, { s: t }));
    const [x] = await Promise.all([call('ai_bid', t), sleep(500 * pace())]);
    await call('make_bid', t, x);
    S.log.push(E('fh.bids', { b: x }, { s: t }));
    render();
    if (restartIfPending()) return;
  }
  if (restartIfPending()) return;
  if (V.phase === 0) { S.busy = false; setMsg(''); render(E('fh.yourBid')); return; }
  if (V.phase === 4) {
    const n = bidTotal();
    S.log.push(E('fh.thrownIn', { tot: n }));
    S.phase = 'thrown';
    S.handNo--; // a thrown-in deal is not a hand; the redeal keeps its number
    render(E('fh.newDeal', { tot: n }));
    await sleep(1400 * pace() + 300);
    S.dealer = (S.dealer + 1) % 4;
    await startHand();
    return;
  }
  S.log.push(E('fh.bidsDone', { bids: V.bids.slice() }, { s: V.turn }));
  S.phase = 'play';
  S.busy = false;
  setMsg('');
  render();
  runBots();
}

// What a bid is worth: 1x for 2 to 4 tricks, 2x for 5 to 8, 3x for 9 to 13.
const bidPoints = b => (b <= 4 ? b : b <= 8 ? 2 * b : 3 * b);

async function humanBid(b) {
  if (S.phase !== 'bid' || S.busy || V.bidTurn !== 0) return;
  if (M.on) {
    if (M.conn.send({ t: 'move', m: { bid: b } })) { S.busy = true; render(); } else setMsg(E('mp.reconnecting'), true);
    return;
  }
  S.busy = true;
  const before = { ...S.coachRun };
  await flagBid(b);
  clearHints();
  if (!(await call('make_bid', 0, b))) { S.coachRun = before; S.busy = false; setMsg(E('fh.badBid'), true); return; }
  S.log.push(E('fh.bids', { b }, { s: 0 }));
  await runBidding();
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
  const draw = hands[p].some(c => suitOf(c) === TRUMP) && hands[p].some(c => suitOf(c) !== TRUMP);
  $('claimWhy').textContent = tSeat(draw ? 'fh.claimWhyDraw' : 'c.claimWhy', p);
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
    S.shownTrick = { cards, leader, winner: r };
    S.log.push({ parts: [E('c.led', { n: V.tricksDone, card: cards[0] }, { s: leader }), E('c.took', {}, { s: r })] });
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
  if (M.on) {
    S.raised = null;
    if (M.conn.send({ t: 'move', m: { play: card } })) { S.busy = true; setMsg(''); render(); } else setMsg(E('mp.reconnecting'), true);
    return;
  }
  S.raised = null;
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
  const r = await list('hand_result'); // tricks, score changes, the team that made a 13 (or -1)
  const delta = r.slice(4, 8), made13 = r[8];
  S.lastDelta = delta;
  S.totals = S.totals.map((t, p) => t + delta[p]);
  S.dealer = (S.dealer + 1) % 4;
  S.tiedTop = false;
  // i18n-keys: fh.made13_0 fh.made13_1 fh.reached0 fh.reached1
  if (S.rules.win13 && made13 >= 0) S.gameOver = { winner: made13, how: E('fh.made13_' + made13) };
  else {
    const o = await call('game_outcome', ...S.totals);
    if (o >= 0) S.gameOver = { winner: o, how: E('fh.reached' + o, { n: S.rules.target }) };
    else S.tiedTop = [0, 1].every(t => [t, t + 2].some(p => S.totals[p] >= S.rules.target && S.totals[p ^ 2] >= 0));
  }
  try { recordStats(delta); } catch (e) {} // statistics must never stop the game
  render('');
  const made = [0, 1, 2, 3].filter(p => V.tricks[p] >= V.bids[p]);
  S.handResult = { parts: [made.length === 4 ? E('fh.allMade') : made.length === 0 ? E('fh.noneMade')
    : E('fh.madeFailed', { seatsMade: made, seatsFailed: [0, 1, 2, 3].filter(p => !made.includes(p)) }),
  ...(S.gameOver ? [S.gameOver.how] : S.tiedTop ? [E('fh.tiedTop')] : [])] };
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

async function startOnline(code) {
  V = null; // the engine's own table means nothing online
  S.rules = { levels: [null, 'normal', 'normal', 'normal'], target: 41, win13: false, styles: NO_STYLES.slice() };
  S.phase = 'lobby';
  await MPPage.start({ M, code, game: GAME, file: 'four-hundred.html', rules: FH_RULES, roomButton: $('btnNew'), setMsg, // i18n-ok
    lobby: onlineLobby, view: onlineView, handOver: onlineHandOver, error: onlineError,
    notice: m => m.k === 'mp.thrown' }); // the page says why the deal was thrown in (fh.newDeal)
}
// The picker's With friends opens this page with ?friends=1: create a room, or go back to the picker.
function createOnline() {
  return MPPage.create({ game: GAME, file: 'four-hundred.html', setMsg, cancel: goHome, fail: k => goHome('./?err=' + k) }); // i18n-ok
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
  S.totals = m.scores ? m.scores.slice() : [0, 0, 0, 0];
  S.handNo = m.hand;
  if (!m.scores) S.lastDelta = [0, 0, 0, 0];
  if (m.phase === 'lobby') S.phase = 'lobby';
  MPUI.lobby(m);
  if ($('dlgHand').open) fillHandDialog(); // a player who just became host gets the Rematch button
  if (V) render(); else drawTexts();
}

// Your turn, as the server's view shows it (a watcher holds no cards).
const myTurnOnline = () => !!V && V.hand.length > 0 && ((V.phase === 0 && V.bidTurn === 0) || (V.phase === 2 && V.turn === 0));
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
  if (MPPage.newDeal(M, old, !!old && fresh && (old.phase !== 0 || old.bids.some(b => b !== 0)))) { // a new deal
    S.log = []; S.shownTrick = null; S.raised = null; S.gameOver = null; S.tiedTop = false; M.record = null; M.hand = null;
    if ($('dlgHand').open) $('dlgHand').close();
  }
  const plays = events.filter(e => e.move.play !== undefined), play = plays[plays.length - 1];
  const from = play ? sourceRect(play.seat, play.move.play) : null;
  for (const { seat, move } of events) if (move.bid !== undefined) S.log.push(E('fh.bids', { b: move.bid }, { s: seat }));
  V = nv;
  S.dealer = V.dealer;
  S.busy = false;
  S.phase = V.phase === 0 ? 'bid' : V.phase === 2 ? 'play' : V.phase === 3 ? 'handEnd' : 'thrown';
  if (old && old.phase === 0 && V.phase === 2) S.log.push(E('fh.bidsDone', { bids: V.bids.slice() }, { s: V.turn }));
  const tot = V.bids.reduce((a, b) => a + b, 0);
  if (V.phase === 4 && (!old || old.phase !== 4)) S.log.push(E('fh.thrownIn', { tot }));
  // A view with another one queued behind it is drawn without animation, so a page that fell behind catches up at once.
  const animate = M.behind <= 1 && !document.hidden;
  const ended = old && V.phase >= 2 && V.tricksDone > old.tricksDone;
  if (ended) S.log.push({ parts: [E('c.led', { n: V.tricksDone, card: V.lastTrick[0] }, { s: V.lastLeader }), E('c.took', {}, { s: trickWinner(V.lastTrick, V.lastLeader) })] });
  if (play && ended && animate) {
    const cards = V.lastTrick.slice(), leader = V.lastLeader, r = trickWinner(cards, leader);
    S.shownTrick = { cards, leader, winner: r };
    render(E('c.takes', {}, { s: r }));
    await MPPage.capped(flyIn(play.seat, from));
    await sleep(1000 * pace());
    await MPPage.capped(sweepTo(r));
    S.shownTrick = null;
    render(myTurnOnline() ? E('c.yourTurn') : '');
  } else {
    render(myTurnOnline() ? E(V.phase === 0 ? 'fh.yourBid' : 'c.yourTurn') : V.phase === 4 ? E('fh.newDeal', { tot }) : '');
    if (play && animate) await MPPage.capped(flyIn(play.seat, from));
  }
  onlineTimer();
  maybeAutoPlay();
}

// The finished hand goes into this page's own engine, so the hand dialog, Best play, the review and Copy hand
// work as in solo play. The scores before the hand set each player's minimum bid.
async function loadRecord(rec) {
  await call('set_options', S.rules.win13 ? 1 : 0);
  await call('set_target', S.rules.target);
  await call('set_totals', ...S.totals.map((x, i) => x - rec.delta[i]));
  const owner = new Array(52).fill(0);
  rec.dealt.forEach((h, s) => h.forEach(c => { owner[c] = s; }));
  if (!(await engOut(owner, 'load_deal', rec.dealer)).r) return false;
  for (const [s, b] of rec.bids) if (!(await call('make_bid', s, b))) return false;
  for (const c of rec.play) if ((await call('play', c)) === -2) return false;
  return true;
}

async function onlineHandOver(m) {
  const rec = m.record;
  // An open review analyses the engine's hand, which loadRecord is about to replace.
  if ($('dlgReview').open) closeReview();
  M.record = rec;
  const bids = [0, 0, 0, 0];
  rec.bids.forEach(([s, b]) => { bids[s] = b; });
  M.hand = { bids, tricks: rec.tricks.slice() };
  M.turnKey = '';
  MPUI.timer(0);
  S.phase = 'handEnd';
  S.handDealer = rec.dealer;
  S.lastDelta = rec.delta.slice();
  S.totals = m.scores.slice();
  S.tiedTop = false;
  // i18n-keys: fh.made13_0 fh.made13_1 fh.reached0 fh.reached1
  S.gameOver = m.over ? { winner: m.over.winner, how: S.rules.win13 && rec.made13 >= 0 ? E('fh.made13_' + rec.made13) : E('fh.reached' + m.over.winner, { n: S.rules.target }) } : null;
  if (!S.gameOver) S.tiedTop = [0, 1].every(t => [t, t + 2].some(p => S.totals[p] >= S.rules.target && S.totals[p ^ 2] >= 0));
  const made = [0, 1, 2, 3].filter(p => M.hand.tricks[p] >= bids[p]);
  S.handResult = { parts: [made.length === 4 ? E('fh.allMade') : made.length === 0 ? E('fh.noneMade')
    : E('fh.madeFailed', { seatsMade: made, seatsFailed: [0, 1, 2, 3].filter(p => !made.includes(p)) }),
  ...(S.gameOver ? [S.gameOver.how] : S.tiedTop ? [E('fh.tiedTop')] : [])] };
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
async function bidAlts() {
  const o = await list('bid_analyze', 0), a = [];
  for (let i = 0; i < o.length; i += 3) a.push({ b: o[i], v: o[i + 1] / 1000, make: o[i + 2] });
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

// The coach's list is kept as data and drawn again after a language switch.
function renderAlts() {
  const a = S.alts;
  if (!a) { $('alts').innerHTML = ''; return; }
  const rows = a.bids
    ? a.list.slice(0, 6).map(x => ({ label: t('fh.bidLabel', { b: x.b }), text: t('c.winMakeChance', { v: Math.round(x.v * 100) + '%', make: x.make + '%' }) }))
    : a.list.map(x => ({ label: chip(x.c), text: t('fh.cardAlt', { t: x.t.toFixed(1), s: (x.s >= 0 ? '+' : '') + x.s.toFixed(1) }) }));
  $('alts').innerHTML = rows.map((r, i) => `<li><span class="lbl">${r.label}</span><span>${r.text}</span><span class="tag">${i === 0 ? t('c.bestTag') : ''}</span></li>`).join('');
}
async function showHint() {
  if (M.on) return;
  if (S.busy) { setCoach(E('c.waitTurn')); return; }
  if (S.phase === 'bid' && V.phase === 0 && V.bidTurn === 0) {
    S.busy = true; setCoach(E('c.coachThinking')); render();
    let alts;
    try { alts = await coachCheck(); if (!alts) throw new Error('no check'); } catch (e) { setCoach(E('c.coachFailed')); return; } finally { S.busy = false; } // i18n-ok
    if (restartIfPending()) return;
    const best = alts[0];
    S.bidHint = best.b;
    setCoach(E('fh.suggestBid', { b: best.b, make: best.make + '%' }));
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
async function flagBid(b) {
  const alts = await coachCheck(), best = alts && alts[0], mine = alts && alts.find(a => a.b === b);
  if (!mine) { setCoach(''); return; }
  const d = best.v - mine.v;
  S.coachRun.checked++; S.coachRun.bidLost += Math.max(0, d);
  const mistake = best.b !== b && d >= 0.03;
  if (mistake) S.coachRun.mistakes++;
  if (mistake && $('chkFlag').checked) setCoach(E('fh.bidStronger', { b: best.b, d: Math.round(d * 100) + '%' }), true);
  else setCoach('');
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
  const dealer = S.handDealer, claimAt = S.claimAt, totals = S.handTotals.slice(), win13 = S.rules.win13 ? 1 : 0;
  try {
    // Queued together, so a new hand started meanwhile cannot slip between these reads.
    const [dealt, log, hist] = await Promise.all([
      Promise.all([0, 1, 2, 3].map(s => list('dealt_list', s))), list('bid_log'), list('history_list'),
    ]);
    const bids = [];
    for (let i = 0; i < log.length; i += 3) bids.push(log.slice(i, i + 3));
    const rec = { rules: { win13 }, dealer, totals, dealt, bids, hist, claimAt };
    const lost = await Stats.perfect400(papi, rec, { stale: () => token !== perfectToken });
    if (token === perfectToken && Stats.setPerfect(ST, gameId, n, finishId, lost)) saveStats();
  } catch (e) {} // the figure stays missing
}
function recordStats(delta) {
  const hand = {
    n: S.handNo, undo: S.undoUsed ? 1 : 0, coach: { ...S.coachRun }, score: delta[0], team: delta[0] + delta[2],
    bid: 1, made: V.tricks[0] >= V.bids[0],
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
  const rec = m.record, n = S.handNo, bids = [0, 0, 0, 0];
  rec.bids.forEach(([p, b]) => { bids[p] = b; });
  const rules = { win13: !!S.rules.win13, target: S.rules.target };
  const hand = {
    undo: 0, coach: { checked: 0, mistakes: 0, lost: 0 }, score: rec.delta[0], team: rec.delta[0] + rec.delta[2],
    bid: 1, made: rec.tricks[0] >= bids[0],
  };
  const r = Stats.recordOnline(STO, { code: M.code, n, sig: dealSig(rec), game: { levels: null, rules }, hand, result: m.over ? (m.over.winner === 0 ? 'win' : 'loss') : null });
  if (r) saveStats();
  const prec = {
    rules: { win13: 0 }, dealer: rec.dealer, totals: m.scores.map((x, i) => x - rec.delta[i]),
    dealt: rec.dealt, bids: rec.bids, hist: rec.play, claimAt: null,
  };
  perfectOnline(token => Stats.perfect400(papi, prec, { stale: () => token !== perfectToken }), r, n);
}

// ---------- Best play column ----------
// Tricks each player takes if all four play perfectly with every card visible, from the deal.
// Computed one card at a time, so a new hand, undo or replay can stop it.
let lineToken = 0;
function renderHandTable() {
  const b = S.bestLine;
  const hb = M.on && M.hand ? M.hand : V;
  const res = (tk, p) => t(tk >= hb.bids[p] ? 'fh.made' : 'fh.failed');
  $('handTable').innerHTML = `<tr><td></td><td>${t('fh.bidCol')}</td><td>${t('fh.tricksCol')}</td><td title="${t('fh.bestTitle')}">${t('c.bestPlay')}</td><td></td><td>${t('c.handCol')}</td><td>${t('c.total')}</td></tr>` +
    [0, 2, 1, 3].map(p => `<tr><td>${name(p)}</td><td>${hb.bids[p]}</td><td>${hb.tricks[p]}</td>` +
      `<td class="best">${b ? (b.approx ? '≈' : '') + b.tricks[p] + ' ' + res(b.tricks[p], p) : '…'}</td>` +
      `<td>${res(hb.tricks[p], p)}</td>` +
      `<td>${S.lastDelta[p] > 0 ? '+' : ''}${S.lastDelta[p]}</td><td>${S.totals[p]}</td></tr>`).join('');
  $('handNote').textContent = [b ? '' : t('c.workingOut'), t('fh.bestNote'), b && b.approx ? t('c.approxNote') : ''].filter(Boolean).join(' ');
}
async function computeBestLine() {
  const token = ++lineToken;
  await call('dd_line_start', 0);
  let step;
  do {
    step = await eng('dd_line_step', 1500, 1); // r: cards left; list: each player's tricks and an estimate flag
    if (token !== lineToken) return;
  } while (step.r > 0);
  S.bestLine = { tricks: step.list.slice(0, 4), approx: step.list[4] === 1 };
  if ($('dlgHand').open) renderHandTable();
}
async function stopBestLine() {
  lineToken++;
  await call('dd_done');
}

// ---------- Hand review (perfect play) ----------
const R = { scanToken: 0, k: 0, hist: [], dealt: [], bids: [], bidOf: [], leader: 0, dealer: 0, cache: new Map(), scanning: false, token: 0 };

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
  R.bidOf = [0, 0, 0, 0];
  for (const [s, b] of R.bids) R.bidOf[s] = b;
  R.dealer = S.handDealer; R.leader = (R.dealer + 1) % 4;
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

function trickWinner(trick, leader) {
  let w = 0;
  for (let i = 1; i < trick.length; i++) {
    const c = trick[i], b = trick[w];
    if ((suitOf(c) === TRUMP && suitOf(b) !== TRUMP) || (suitOf(c) === suitOf(b) && rankOf(c) > rankOf(b))) w = i;
  }
  return (leader + w) % 4;
}

function replay(k) {
  const hands = R.dealt.map(h => new Set(h));
  let trick = [], leader = R.leader, turn = leader;
  const tricks = [0, 0, 0, 0];
  for (let i = 0; i < k; i++) {
    const c = R.hist[i];
    hands[turn].delete(c);
    trick.push(c);
    if (trick.length === 4) {
      const w = trickWinner(trick, leader);
      tricks[w]++;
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

// Values are the mover's team's points for the hand less the other team's, so the mover always wants the highest.
function lossOf(alts, card) {
  const known = alts.filter(a => a.st !== 2), mine = alts.find(a => a.c === card);
  if (!known.length || !mine || mine.st === 2) return null;
  const best = Math.max(...known.map(a => a.v));
  return { best, loss: best - mine.v, approx: known.some(a => a.st === 1) };
}
const sgn = v => (v > 0 ? '+' : '') + v;
const fmtV = a => (a.st === 2 ? '?' : (a.st === 1 ? '≈' : '') + sgn(a.v));
// A loss counts as costly when exact and above 0, or estimated and at least 4 points.
const costly = res => res && res.loss >= (res.approx ? 4 : 0.5);

const rvBidList = () => R.bids.map(([s, b]) => `${name(s)} ${b}`).join(t('c.listSep'));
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
      rows += `<div>${dot(su)}${su === TRUMP ? t('c.trumpsTag') : ''} ${cs.length ? cs.map(c => chip(c, c === next ? ' next' : '')).join('') : t('c.none')}</div>`;
    }
    const el = $('rvSeat' + s);
    el.className = 'rv-seat' + (next >= 0 && pos.turn === s ? ' mover' : '');
    el.innerHTML = `<b>${name(s)}${s === 2 ? ' ' + t('c.partnerTag') : ''}</b> ${t('fh.rvSeat', { b: R.bidOf[s], tk: pos.tricks[s] })}${rows}`;
  }
  const areas = ['b', 'r', 't', 'l'];
  $('rvMid').innerHTML = pos.trick.map((c, i) => `<span style="grid-area:${areas[(pos.leader + i) % 4]}">${chip(c)}</span>`).join('');
  const done = k >= R.hist.length;
  $('rvStep').textContent = done ? t('c.rvEnd') : t('c.trickCard', { t: Math.floor(k / 4) + 1, c: (k % 4) + 1 });
  $('rvFirst').disabled = $('rvPrev').disabled = k === 0;
  $('rvNext').disabled = $('rvLast').disabled = done;
  $('rvAlts').innerHTML = '';
  const bidsLine = k === 0
    ? `<div class="rv-bids">${t('fh.rvBidding', { list: rvBidList() })}</div>`
    : '';
  if (done) {
    $('rvInfo').innerHTML = [0, 1, 2, 3].map(p => t('fh.rvTook', { who: name(p), tk: pos.tricks[p], b: R.bidOf[p], res: t(pos.tricks[p] >= R.bidOf[p] ? 'fh.made' : 'fh.failed') })).join(' ');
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
    if (res) info += ' ' + t('fh.rvPerfect', { side, about: res.approx ? t('c.about') : '', v: sgn(res.best) });
    if (costly(res))
      info += ` <span class="cost">${tn('fh.rvCost', res.loss, { seat: name(pos.turn), card: chip(next), side, about: res.approx ? t('c.about') : '' })}</span>`;
    if (alts.some(a => a.st === 1)) info += `<div class="note">${t('c.estNoteHabits')}</div>`;
    if (alts.some(a => a.st === 2)) info += `<div class="note">${t('c.unknownNote')}</div>`;
    $('rvInfo').innerHTML = info + bidsLine;
    const sorted = alts.slice().sort((a, b) => (a.st === 2) - (b.st === 2) || b.v - a.v);
    $('rvAlts').innerHTML = sorted.map(a => {
      const tags = [];
      if (a.c === next) tags.push(t('c.playedTag'));
      if (res && a.st !== 2 && a.v === res.best) tags.push(t('c.bestTag'));
      return `<li class="${a.c === next ? 'played' : ''}">${chip(a.c)}<span>${t('fh.rvAlt', { side, v: fmtV(a) })}</span><span class="tag">${tags.join(t('c.listSep'))}</span></li>`;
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
    if (costly(res)) found.push({ k, loss: res.loss, approx: res.approx });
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
    ? `<div>${t('fh.scanFound', { n: found.length })}</div>` + found.map(f =>
        `<button type="button" data-k="${f.k}">${tn('fh.scanItem', f.loss, { t: Math.floor(f.k / 4) + 1, card: chip(R.hist[f.k]), about: f.approx ? t('c.about') : '' })}</button>`).join('')
    : `<div>${t('fh.scanNone')}</div>`;
  box.querySelectorAll('button').forEach(b => { b.onclick = () => reviewGo(+b.dataset.k); });
}

// The bot's style next to its name; nothing for Steady.
function styleTag(s) {
  const k = s && S.rules && S.rules.styles ? S.rules.styles[s] : 'steady';
  return STYLES[k] && k !== 'steady' ? ` <span class="style-tag">${styleName(k)}</span>` : '';
}

function handTextNow() {
  const start = S.undo[0];
  return FourText.handText({
    rules: { win13: !!S.rules.win13, target: S.rules.target },
    styles: (S.rules.styles || NO_STYLES).slice(1), levels: M.on ? ['normal', 'normal', 'normal'] : S.rules.levels.slice(1),
    scores: M.on ? S.totals.map((x, i) => x - S.lastDelta[i]) : start ? start.totals : S.totals, dealer: R.dealer,
    bids: R.bids, dealt: R.dealt, hist: R.hist,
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
    log: p.log.slice(), gameOver: null, shownTrick: null, raised: null, coachRun: { ...p.coachRun }, claimAt: p.claimAt,
  });
}
const canUndo = () => !S.busy && S.undo.length > 1 && (S.phase === 'handEnd' || (S.phase === 'play' && V.turn === 0));
const canReplay = () => !S.busy && S.undo.length > 0 && (S.phase === 'play' || S.phase === 'handEnd');

async function undo() {
  if (!canUndo()) return;
  let p = S.undo.pop();
  // Forced plays are skipped, so Undo takes back your last real choice (the bottom point, bidding, is never forced).
  while (p.forced) p = S.undo.length > 1 ? S.undo.pop() : S.undo[0];
  S.busy = true;
  $('dlgHand').close();
  await stopBestLine();
  await restorePoint(p);
  S.undoUsed = true;
  clearHints(); setCoach('');
  S.busy = false;
  if (p.phase === 'bid') { setMsg(E('c.forcedBack')); await runBidding(); return; }
  setMsg(E('c.tookBack'));
  render(E('c.yourTurn'));
}

async function replayHand() {
  if (!canReplay()) return;
  S.busy = true;
  $('dlgHand').close();
  await stopBestLine();
  S.undo.length = 1;
  await restorePoint(S.undo[0]);
  S.undoUsed = true;
  clearHints(); setCoach('');
  setMsg(E('c.replayingDeal'));
  await runBidding();
}

// ---------- Rendering ----------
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
  el.className = `card s${suitOf(c)}`;
  el.innerHTML = `<span class="r">${n}</span><span class="big${n.length > 1 ? ' two' : ''}">${n}</span><span class="r2">${n}</span>`;
  el.setAttribute('aria-label', label(c));
  return el;
}

function sortKey(c) { return DISPLAY_SUIT_ORDER.indexOf(suitOf(c)) * 13 + rankOf(c); }

function bidTag(s) {
  const b = V.bids[s];
  if (!b) return '';
  if (V.phase < 2 || V.phase === 4) return `<div class="bidtag">${t('fh.bidTagHtml', { b })}</div>`;
  const tk = V.tricks[s];
  return `<div class="bidtag">${t('fh.bidTakenHtml', { b, tk })}${tk >= b ? ` <span class="made">${t('fh.made')}</span>` : ''}</div>`;
}

function biddingLine() {
  const bid = [0, 1, 2, 3].filter(s => V.bids[s]);
  return bid.length ? t('fh.biddingList', { list: bid.map(s => `${name(s)} ${V.bids[s]}`).join(t('c.listSep')) }) : t('fh.biddingNow');
}
const bidOf = q => (V.bids[q] ? `<b>${V.bids[q]}</b>` : t('c.yetToBid'));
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

  // Bidding panel: numbers 2 to 13, those below your minimum disabled.
  const myBid = S.phase === 'bid' && V.phase === 0 && V.bidTurn === 0 && !S.busy;
  $('bidPanel').hidden = !myBid;
  if (myBid) {
    const legal = new Set(V.legalBids), total = bidTotal();
    // The panel can cover the side seats on a phone, so it repeats the other players' bids.
    $('bidOthers').innerHTML = [1, 2, 3].map(q => `${name(q)} ${bidOf(q)}`).join(' · ');
    $('bidTotal').textContent = [t('fh.totalSoFar', { tot: total }), total < 11 ? t('fh.under11') : ''].filter(Boolean).join(' ');
    const nums = $('bidNums');
    nums.innerHTML = '';
    for (let n = 2; n <= 13; n++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn bid-pts'; // i18n-ok
      const tricks = tn('fh.tricksN', n, { n });
      b.innerHTML = `<b>${bidPoints(n)}</b><small>${tricks}</small>`;
      b.setAttribute('aria-label', `${bidPoints(n)} · ${tricks}`);
      b.disabled = !legal.has(n);
      if (S.bidHint === n) b.classList.add('hint');
      b.onclick = () => humanBid(n);
      nums.appendChild(b);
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
  $('btnReplay').hidden = S.phase !== 'play';
  $('btnUndo').disabled = !canUndo();
  $('btnReplay').disabled = !canReplay();

  // Bids and scores
  let ch;
  if (V.phase === 2 || V.phase === 3) {
    ch = `<div class="contract-line">${t('fh.contractPlay', { list: param('bids', V.bids), tot: bidTotal() })}</div>`;
  } else ch = `<div class="contract-line">${biddingLine()}</div>`;
  $('contract').innerHTML = ch;
  // Players in seat order with a team mark. No team sums: a team wins through one player at the target, not its total.
  const teamName = x => t(x ? 'c.them' : 'c.us');
  const signedOrBlank = d => (d ? (d > 0 ? '+' : '') + d : '');
  const mark = x => `<span class="team t${x}" role="img" aria-label="${teamName(x)}"></span>`;
  const row = p => `<tr><td>${mark(p & 1)}${name(p)}</td><td>${signedOrBlank(S.lastDelta[p])}</td><td>${S.totals[p]}</td></tr>`;
  $('scores').innerHTML = `<tr><td style="color:var(--muted)">${t('c.gameToN', { n: S.rules.target })}</td><td style="color:var(--muted)">${t('c.last')}</td><td style="color:var(--muted)">${t('c.total')}</td></tr>` +
    [0, 1, 2, 3].map(row).join('');
  // A player at the target whose partner is below 0 does not win yet.
  const waiting = [0, 1, 2, 3].filter(p => S.totals[p] >= S.rules.target && S.totals[p ^ 2] < 0); // i18n-ok
  const note = S.gameOver ? '' : waiting.map(w => t('fh.waitNote', { has: tSeat('fh.waitHas', w, { v: S.totals[w] }), below: tSeat('fh.waitBelow', w ^ 2) })).join(' ');
  $('scoreNote').hidden = !note;
  $('scoreNote').textContent = note;
  $('log').innerHTML = S.log.map(l => `<div>${logLine(l)}</div>`).join('');
  $('log').scrollTop = 1e6;
  if (!S.busy && wantsCheck()) coachCheck();
}

function openSettings() {
  const f = $('formSettings'), st = S.settings;
  f.target.value = String(st.target);
  f.win13.checked = !!st.win13;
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
  if (M.on) MPUI.relang();
  $('btnLang').textContent = I18n.lang() === 'ar' ? 'EN' : 'ع'; // i18n-ok: the other language's own name
  const ar = I18n.lang() === 'ar';
  [['rvFirst', '⏮', '⏭'], ['rvPrev', '◀', '▶'], ['rvNext', '▶', '◀'], ['rvLast', '⏭', '⏮']].forEach(([id, en, rtl]) => { $(id).textContent = ar ? rtl : en; });
  if (bannerArgs) showBanner(...bannerArgs);
  if ($('fatal').firstChild) $('fatal').innerHTML = `<p class="fatal">${t('c.engineFail', { err: S.fatal })}</p>`;
  fillSettingsText();
  if (stylesPop) stylesPop.update(styleItems());
  if (!V || !S.rules) return;
  render();
  renderAlts();
  if (S.phase === 'claim') drawClaim();
  if ($('dlgStats').open) renderStats();
  if ($('dlgHand').open) fillHandDialog();
  if ($('dlgReview').open) { reviewGo(R.k); if (!R.scanning) drawScan(); }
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
  $('statsNote').textContent = sum.games ? t('c.statsNote') + ' ' + t('fh.statsPoints') : t('c.statsEmpty');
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
      target: Number(f.target.value), win13: f.win13.checked, levels: [null, f.level1.value, f.level2.value, f.level3.value],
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
    worker = new Worker('400-worker.js');
    worker.onmessage = onEngineMessage;
    await call('init', (Math.random() * 4294967295) >>> 0);
  } catch (e) {
    $('main').hidden = true;
    S.fatal = String(e && e.message || e);
    $('fatal').innerHTML = `<p class="fatal">${t('c.engineFail', { err: S.fatal })}</p>`;
    return;
  }
  try {
    pworker = new Worker('400-worker.js');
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
