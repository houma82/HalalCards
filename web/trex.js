// The Trex page (trex.html): loaded after the shared scripts.
I18n.init();
const t = I18n.t, tn = I18n.tn, tSeat = I18n.tSeat;

const RANKS = ['2','3','4','5','6','7','8','9','10','11','12','13','1']; // 1 is the ace, the highest card
// i18n-keys: c.seat0 c.seat1 c.seat2 c.seat3
const name = s => I18n.seatName(s);
// i18n-keys: c.colorLc0 c.colorLc1 c.colorLc2 c.colorLc3
const color = s => t('c.colorLc' + s);
const POS = ['bottom', 'right', 'top', 'left'];
const DISPLAY_SUIT_ORDER = [3, 2, 0, 1];
// Contracts in engine order. i18n-keys: tx.c0 tx.c1 tx.c2 tx.c3 tx.c4 tx.c5 tx.short0 tx.short1 tx.short2 tx.short3 tx.short4 tx.short5 tx.cDesc0 tx.cDesc1 tx.cDesc2 tx.cDesc3 tx.cDesc4 tx.cDesc5
const KING = 0, QUEENS = 1, DIAMONDS = 2, TRICKS = 3, LAYOUT = 4, COMPLEX = 5;
const cName = c => t('tx.c' + c), cShort = c => t('tx.short' + c);
const KINDS = { kingdoms: { contracts: [KING, QUEENS, DIAMONDS, TRICKS, LAYOUT], deals: 20 }, complex: { contracts: [LAYOUT, COMPLEX], deals: 8 } };
const maskOf = cs => cs.reduce((m, c) => m | 1 << c, 0);
// First values, measured in step 3 of the plan (see CLAUDE.md).
const LEVELS = { easy: { sims: 40, noise: 0.22 }, normal: { sims: 60, noise: 0.1 }, hard: { sims: 300, noise: 0 } };
const KH = 50, QUEEN_OF = s => s * 13 + 10;
// The doubling mask: bit 0 the king of hearts, bit 1 + s the queen of suit s.
const DCARDS = [KH, QUEEN_OF(0), QUEEN_OF(1), QUEEN_OF(2), QUEEN_OF(3)];

const suitOf = c => Math.floor(c / 13), rankOf = c => c % 13;
const label = c => t('c.card', { color: color(suitOf(c)), rank: RANKS[rankOf(c)] });
// Messages are kept as { k, p, s, n } and turned into text when drawn, so a language switch rewrites them.
// Params named card* hold card codes, cards* lists of cards, seat* seat numbers, color* suits, contract* contracts.
function param(k, v, plain) {
  if (k.startsWith('cards')) return v.map(c => (plain ? label(c) : chip(c))).join(plain ? t('c.listSep') : ' ');
  if (k.startsWith('card')) return plain ? label(v) : chip(v);
  if (k.startsWith('seats')) return v.map(s => name(s)).join(t('c.listSep'));
  if (k.startsWith('seat')) return name(v);
  if (k.startsWith('contract')) return cName(v);
  if (k === 'dot' || k.startsWith('color')) return plain ? color(v) : dot(v);
  if (k.startsWith('team')) return t(v ? 'c.them' : 'c.us');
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
const signed = v => (v > 0 ? '+' : '') + v;

// The engine runs in a Web Worker. eng() calls one export; V is the latest table snapshot.
let worker = null, V = null, seq = 0;
const pending = new Map();
function eng(fn, ...args) { return engOut(null, fn, ...args); }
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
  V = view;
  p.resolve({ r, list });
}
const call = async (fn, ...args) => (await eng(fn, ...args)).r;
const list = async (fn, ...args) => (await eng(fn, ...args)).list;

const S = {
  settings: { mode: 'team', kind: 'kingdoms', levels: [null, 'normal', 'normal', 'normal'], speed: 'normal', autoForced: false },
  rules: null, restartPending: false, // rules: the settings in force for the current game
  totals: [0, 0, 0, 0], lastDelta: [0, 0, 0, 0], // in partnership both partners hold their team's figure
  firstOwner: -1, kingdom: 0, used: [0, 0, 0, 0], dealsDone: 0, results: [[], [], [], []], // results[owner]: [contract, deltas]
  phase: 'idle', busy: false, raised: null, dblSel: new Set(), undo: [], log: [], shownTrick: null, boardNew: -1, gameOver: null,
  dealNo: 0, gameId: null, gameInfo: null, coachRun: { checked: 0, mistakes: 0, lost: 0 }, undoUsed: false,
};
const team = () => S.rules && S.rules.mode === 'team';
const kind = () => KINDS[S.rules ? S.rules.kind : 'kingdoms'];
const owner = () => (S.firstOwner + S.kingdom) % 4;

const LEVEL_NAMES = ['easy', 'normal', 'hard'];
function fixLevels(st) {
  const d = LEVEL_NAMES.includes(st.difficulty) ? st.difficulty : 'normal';
  const ok = !('difficulty' in st) && Array.isArray(st.levels) && st.levels.length === 4 && st.levels.slice(1).every(l => LEVEL_NAMES.includes(l));
  st.levels = ok ? st.levels : [null, d, d, d];
  delete st.difficulty;
}
function loadSettings() {
  try { const raw = localStorage.getItem('trex-settings'); if (raw) Object.assign(S.settings, JSON.parse(raw)); } catch (e) {}
  fixLevels(S.settings);
  if (S.settings.mode !== 'solo') S.settings.mode = 'team';
  if (!Object.hasOwn(KINDS, S.settings.kind)) S.settings.kind = 'kingdoms';
}
function saveSettings() {
  try { localStorage.setItem('trex-settings', JSON.stringify(S.settings)); } catch (e) {}
}
const GAME = 'trex';
const STORE = Stats.store(() => localStorage, 'trex-stats');
const STORE_ONLINE = Stats.store(() => localStorage, 'trex-stats-online');

async function pushEngineSettings() {
  await call('set_options', team() ? 1 : 0);
  for (let s = 1; s < 4; s++) {
    const L = LEVELS[S.rules.levels[s]] || LEVELS.normal;
    await call('set_persona', s, L.sims, L.noise);
  }
  await call('set_persona', 0, 300, 0); // the coach reasons as a Hard bot in your seat
}

async function newGame() {
  S.busy = true;
  S.restartPending = false;
  const { mode, kind: k, levels } = S.settings;
  S.rules = { mode, kind: k, levels: levels.slice() };
  await pushEngineSettings();
  S.totals = [0, 0, 0, 0];
  S.lastDelta = [0, 0, 0, 0];
  S.firstOwner = -1; S.kingdom = 0; S.used = [0, 0, 0, 0]; S.dealsDone = 0; S.results = [[], [], [], []];
  S.gameOver = null;
  S.gameId = Stats.newId();
  S.gameInfo = { id: S.gameId, levels: S.rules.levels.slice(1), rules: { mode, kind: k } };
  await startDeal();
}

function restartIfPending() {
  if (!S.restartPending) return false;
  S.busy = false;
  newGame();
  return true;
}

async function startDeal() {
  S.busy = true;
  S.dealNo++;
  S.coachRun = { checked: 0, mistakes: 0, lost: 0 }; S.undoUsed = false;
  S.log = []; S.shownTrick = null; S.raised = null; S.dblSel = new Set(); S.boardNew = -1;
  S.undo = [];
  await call('set_totals', ...S.totals);
  await call('set_kingdoms_left', 4 - S.kingdom);
  // The first deal of a game belongs to whoever is dealt the 7 of hearts.
  await call('start_deal', S.firstOwner < 0 ? -1 : owner());
  if (S.firstOwner < 0) S.firstOwner = V.owner;
  const o = V.owner, open = maskOf(kind().contracts) & ~S.used[o];
  await call('set_remaining', o, open);
  S.log.push(E('tx.kingdomOf', {}, { s: o }));
  if (o === 0) {
    S.phase = 'choose';
    S.busy = false;
    render(E('tx.yourChoice'));
    return;
  }
  S.phase = 'botChoose';
  render(E('c.thinking', {}, { s: o }));
  const [c] = await Promise.all([call('ai_contract', o), sleep(600 * pace())]);
  if (restartIfPending()) return;
  await chooseContract(c);
}

async function humanChoose(c) {
  if (S.phase !== 'choose' || S.busy || V.owner !== 0) return;
  if (!((maskOf(kind().contracts) & ~S.used[0]) >> c & 1)) return;
  S.busy = true;
  await chooseContract(c);
}

async function chooseContract(c) {
  if (!(await call('choose_contract', c))) { S.busy = false; return; }
  S.log.push(E('tx.chooses', { contract: c }, { s: V.owner }));
  await call('save_state', 1);
  S.undo = [undoPoint(V.phase === 1 ? 'double' : 'play', 1)];
  await afterChoice();
}

// Doubling or play, from the point just after the contract was chosen (also after undo and replay).
async function afterChoice() {
  if (V.phase === 1) return runDoubling();
  S.phase = 'play';
  S.busy = false;
  runBots();
}

async function runDoubling() {
  S.dblSel = new Set();
  if (V.doublable) {
    S.phase = 'double';
    S.busy = false;
    render(E('tx.dblYour'));
    return;
  }
  await finishDoubling(0);
}

async function humanDouble() {
  if (S.phase !== 'double' || S.busy) return;
  S.busy = true;
  let m = 0;
  DCARDS.forEach((c, i) => { if (S.dblSel.has(c)) m |= 1 << i; });
  await finishDoubling(m & V.doublable);
}

// Everyone decides at once; the bots never see your choice. The doubles are then shown together.
async function finishDoubling(mine) {
  S.busy = true;
  S.phase = 'botDouble';
  render(E('tx.dblWait'));
  await call('set_doubles', 0, mine);
  for (let s = 1; s < 4; s++) await call('set_doubles', s, await call('ai_double', s));
  await sleep(300 * pace());
  await call('apply_doubles');
  const by = [0, 1, 2, 3].map(s => V.doubled.filter((x, i) => i % 2 === 0 && V.doubled[i + 1] === s));
  const lines = [0, 1, 2, 3].filter(s => by[s].length).map(s => E('tx.doubles', { cards: by[s] }, { s }));
  S.log.push(lines.length ? { parts: lines } : E('tx.noDoubles'));
  S.dblSel = new Set();
  if (restartIfPending()) return;
  S.phase = 'play';
  S.busy = false;
  runBots();
}

const isLayout = () => V.contract === LAYOUT;
const playing = () => V.phase === 2 || V.phase === 3;

async function runBots() {
  if (S.busy) return;
  S.busy = true;
  while (S.phase === 'play' && playing()) {
    const t = V.turn;
    if (t === 0) {
      if (!(isLayout() && V.legal.length === 0)) break;
      render(E('tx.youPass'));
      await sleep(700 * pace() + 200);
      await call('pass_turn');
      S.log.push(E('tx.passes', {}, { s: 0 }));
      continue;
    }
    render(E('c.thinking', {}, { s: t }));
    const [card] = await Promise.all([call('ai_move', t), sleep(420 * pace())]);
    if (card < 0) {
      await call('pass_turn');
      S.log.push(E('tx.passes', {}, { s: t }));
      render(E('tx.passes', {}, { s: t }));
      await sleep(450 * pace());
    } else await doPlay(card);
    if (restartIfPending()) return;
  }
  if (restartIfPending()) return;
  S.busy = false;
  if (S.phase === 'play' && V.phase === 4) endDeal();
  else {
    render(V.turn === 0 ? E('c.yourTurn') : '');
    maybeAutoPlay();
  }
}

async function maybeAutoPlay() {
  if (!S.settings.autoForced || S.phase !== 'play' || S.busy || !playing() || V.turn !== 0 || V.legal.length !== 1) return;
  const card = V.legal[0], deal = S.dealNo, at = V.hand.length;
  render(E('c.onlyCard', { card }));
  await sleep(450 * pace() + 150);
  if (S.dealNo !== deal || V.hand.length !== at || S.busy || S.phase !== 'play' || V.turn !== 0) return;
  humanPlay(card);
}

async function doPlay(card) {
  const seat = V.turn, layout = isLayout(), outBefore = V.finish.length;
  const from = sourceRect(seat, card);
  const r = await call('play', card);
  if (r === -2) return false;
  if (layout) {
    S.boardNew = card;
    render();
    await flyIn(seat, from, card);
    // i18n-keys: tx.out tx.lastOut
    for (let i = outBefore; i < V.finish.length; i++) S.log.push(E(i === 3 ? 'tx.lastOut' : 'tx.out', { pts: [200, 150, 100, 50][i] }, { s: V.finish[i] }));
    S.boardNew = -1;
    return true;
  }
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
  S.raised = null;
  S.busy = true;
  const slot = 1 + S.undo.length; // slot 1 is the deal after the choice, then one per card of yours
  await call('save_state', slot);
  S.undo.push({ ...undoPoint('play', slot), forced: V.legal.length === 1 });
  setMsg('');
  await doPlay(card);
  S.busy = false;
  if (V.phase === 4) endDeal();
  else runBots();
}

async function endDeal() {
  S.busy = true;
  S.phase = 'dealEnd';
  const pts = await list('deal_result');
  const delta = team() ? pts.map((x, s) => x + pts[s ^ 2]) : pts.slice();
  S.lastDelta = delta;
  S.totals = S.totals.map((x, s) => x + delta[s]);
  const o = V.owner, c = V.contract;
  S.used[o] |= 1 << c;
  S.results[o].push([c, delta.slice()]);
  S.dealsDone++;
  if (S.used[o] === maskOf(kind().contracts)) S.kingdom++;
  S.gameOver = S.kingdom === 4 ? outcome() : null;
  try { recordStats(delta, c); } catch (e) {} // statistics must never stop the game
  S.dealResult = { contract: c, pts };
  fillDealDialog();
  S.busy = false;
  render('');
  $('dlgHand').showModal();
}

// The highest total wins (the highest team total in partnership); a tie at the top is a draw.
function outcome() {
  const seats = team() ? [0, 1] : [0, 1, 2, 3];
  const top = Math.max(...seats.map(s => S.totals[s]));
  const best = seats.filter(s => S.totals[s] === top);
  if (best.length > 1) return { result: best.includes(0) ? 'draw' : 'loss', winners: best };
  return { result: best[0] === 0 ? 'win' : 'loss', winners: best };
}

function fillDealDialog() {
  const g = S.gameOver;
  $('handTitle').textContent = g ? gameTitle(g) : t('tx.dealDone', { n: S.dealsDone, m: kind().deals });
  const r = S.dealResult;
  $('handResult').innerHTML = logLine(E('tx.dealOf', { contract: r.contract }, { s: V.owner }));
  renderDealTable();
  $('btnHandHome').hidden = !g;
  $('btnNext').textContent = t(g ? 'c.newGame' : 'tx.nextDeal');
}
function gameTitle(g) {
  if (g.result === 'win') return t('c.youWinGame');
  if (team()) return t(g.result === 'draw' ? 'tx.draw' : 'c.theyWinGame');
  if (g.result === 'draw') return t('tx.draw');
  return g.winners.length > 1 ? t('tx.tieTop', { seats: g.winners.map(name).join(t('c.listSep')) }) : tSeat('tx.wins', g.winners[0]);
}
// One row per team in partnership, one per player otherwise.
const scoreRows = () => (team() ? [0, 1] : [0, 1, 2, 3]);
const rowName = s => (team() ? t(s ? 'c.them' : 'c.us') : name(s));
function renderDealTable() {
  const r = S.dealResult;
  const taken = s => (team() ? r.pts[s] + r.pts[s ^ 2] : r.pts[s]);
  $('handTable').innerHTML = `<tr><td></td><td>${t('c.handCol')}</td><td>${t('c.total')}</td></tr>` +
    scoreRows().map(s => `<tr${S.gameOver && S.gameOver.winners.includes(s) ? ' class="win"' : ''}><td>${rowName(s)}</td><td>${signed(taken(s))}</td><td>${S.totals[s]}</td></tr>`).join('');
  $('handGrid').innerHTML = kingdomGrid();
  $('handNote').textContent = S.gameOver ? '' : tn('tx.dealsLeft', kind().deals - S.dealsDone, { n: kind().deals - S.dealsDone });
}

// The kingdoms so far: a row per owner, a column per contract, each played cell with your (team's) result.
function kingdomGrid() {
  const cs = kind().contracts, first = S.firstOwner < 0 ? 0 : S.firstOwner;
  const order = [0, 1, 2, 3].map(i => (first + i) % 4);
  const cur = S.phase !== 'dealEnd' && V && V.contract >= 0 && S.firstOwner >= 0 ? [V.owner, V.contract] : null;
  const cell = (o, c) => {
    const done = S.results[o].find(x => x[0] === c);
    if (done) return `<td class="done">${signed(done[1][0])}</td>`;
    if (cur && cur[0] === o && cur[1] === c) return `<td class="now">•</td>`;
    return '<td></td>';
  };
  return `<table class="kgrid"><tr><td></td>${cs.map(c => `<th>${cShort(c)}</th>`).join('')}</tr>` + // i18n-ok
    order.map(o => `<tr${S.kingdom < 4 && o === owner() ? ' class="cur"' : ''}><td>${name(o)}</td>${cs.map(c => cell(o, c)).join('')}</tr>`).join('') + '</table>';
}

// ---------- Statistics ----------
function recordStats(delta, contract) {
  const hand = { n: S.dealsDone, undo: S.undoUsed ? 1 : 0, coach: { ...S.coachRun }, score: delta[0], contract };
  STORE.change(st => {
    const f = Stats.recordHand(st, S.gameInfo, hand);
    if (S.gameOver) Stats.finishGame(st, S.gameId, S.gameOver.result);
    return f;
  });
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
// A card flies from its seat into the trick, or onto its row of the layout.
async function flyIn(seat, from, boardCard) {
  const el = boardCard !== undefined ? document.querySelector(`#board [data-card="${boardCard}"]`) : $('slot' + seat).firstElementChild;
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
// While doubling, a tap marks or unmarks a card to double.
let lastPointer = 'mouse';
function tapCard(card, e) {
  if (S.phase === 'double') {
    if (S.dblSel.has(card)) S.dblSel.delete(card); else S.dblSel.add(card);
    render();
    return;
  }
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
  return {
    phase, slot, totals: S.totals.slice(), lastDelta: S.lastDelta.slice(), used: S.used.slice(), kingdom: S.kingdom,
    dealsDone: S.dealsDone, results: S.results.map(r => r.slice()), log: S.log.slice(), coachRun: { ...S.coachRun },
  };
}
async function restorePoint(p) {
  await call('load_state', p.slot);
  Object.assign(S, {
    phase: p.phase, totals: p.totals.slice(), lastDelta: p.lastDelta.slice(), used: p.used.slice(), kingdom: p.kingdom,
    dealsDone: p.dealsDone, results: p.results.map(r => r.slice()), log: p.log.slice(), coachRun: { ...p.coachRun },
    gameOver: null, shownTrick: null, raised: null, boardNew: -1, dblSel: new Set(),
  });
}
const canUndo = () => !S.busy && S.undo.length > 1 && (S.phase === 'dealEnd' || (S.phase === 'play' && V.turn === 0));
const canReplay = () => !S.busy && S.undo.length > 0 && (S.phase === 'play' || S.phase === 'dealEnd' || S.phase === 'double');

async function undo() {
  if (!canUndo()) return;
  let p = S.undo.pop();
  // Forced plays are skipped, so Undo takes back your last real choice.
  while (p.forced) p = S.undo.length > 1 ? S.undo.pop() : S.undo[0];
  S.busy = true;
  $('dlgHand').close();
  await restorePoint(p);
  S.undoUsed = true;
  S.busy = false;
  if (p.slot === 1) { setMsg(E('c.replayingDeal')); await afterChoice(); return; }
  setMsg(E('c.tookBack'));
  render(E('c.yourTurn'));
}

async function replayDeal() {
  if (!canReplay()) return;
  S.busy = true;
  $('dlgHand').close();
  S.undo.length = 1;
  await restorePoint(S.undo[0]);
  S.undoUsed = true;
  S.busy = false;
  setMsg(E('c.replayingDeal'));
  await afterChoice();
}

// ---------- Rendering ----------
const shown = { msg: '', err: false, status: '' };
function setMsg(e, err) { shown.msg = e; shown.err = !!err; drawTexts(); }
function drawTexts() {
  const m = $('msg'); m.innerHTML = logLine(shown.msg); m.className = 'msg' + (shown.err ? ' err' : '');
  $('status').innerHTML = logLine(shown.status);
}

const isDoubled = c => V.doubled.some((x, i) => i % 2 === 0 && x === c);
function cardEl(c, tag = 'div') {
  const el = document.createElement(tag);
  const n = RANKS[rankOf(c)];
  el.className = `card s${suitOf(c)}`;
  el.innerHTML = `<span class="r">${n}</span><span class="big${n.length > 1 ? ' two' : ''}">${n}</span><span class="r2">${n}</span>` +
    (isDoubled(c) ? `<span class="dbl-b">${t('tx.dblBadge')}</span>` : '');
  el.setAttribute('aria-label', isDoubled(c) ? t('tx.dblLabel', { card: label(c) }) : label(c));
  return el;
}
function sortKey(c) { return DISPLAY_SUIT_ORDER.indexOf(suitOf(c)) * 13 + rankOf(c); }

// The layout: a row per suit, showing the lowest card, the jack and the highest card laid so far.
function renderBoard() {
  const b = $('board');
  b.hidden = !(V.contract === LAYOUT && V.phase >= 2) || S.phase === 'dealEnd' && false;
  if (b.hidden) return;
  b.innerHTML = '';
  for (const su of DISPLAY_SUIT_ORDER) {
    const row = document.createElement('div');
    row.className = 'brow';
    const lo = V.layout[2 * su], hi = V.layout[2 * su + 1];
    if (lo < 0) {
      const ph = document.createElement('div');
      ph.className = `card mini s${su} empty`; // i18n-ok
      ph.innerHTML = `<span class="big two">11</span>`;
      ph.setAttribute('aria-label', t('tx.rowEmpty', { color: color(su) }));
      row.appendChild(ph);
    } else {
      const ranks = [...new Set([lo, 9, hi])].sort((a, z) => a - z);
      ranks.forEach((r, i) => {
        if (i && r - ranks[i - 1] > 1) { const gap = document.createElement('span'); gap.className = 'gap'; gap.textContent = '…'; row.appendChild(gap); }
        const el = cardEl(su * 13 + r);
        el.classList.add('mini');
        el.dataset.card = su * 13 + r;
        row.appendChild(el);
      });
    }
    b.appendChild(row);
  }
}

function seatMeta(s) {
  if (V.contract < 0 || V.phase < 2) return '';
  if (V.contract === LAYOUT) {
    const i = V.finish.indexOf(s);
    if (i >= 0) return `<div class="meta"><span class="out">${t('tx.outTag', { pts: [200, 150, 100, 50][i] })}</span></div>`;
    return `<div class="meta">${tn('tx.cardsLeft', V.counts[s], { n: V.counts[s] })}</div>`;
  }
  return `<div class="meta">${t('tx.takenPts', { pts: team() ? V.pts[s] + V.pts[s ^ 2] : V.pts[s] })}</div>`;
}

function render(status) {
  if (!V) return;
  const play = S.phase === 'play';
  const turn = play && playing() ? V.turn : S.phase === 'choose' || S.phase === 'botChoose' ? V.owner : -1;
  for (let s = 0; s < 4; s++) {
    const el = $('seat' + s);
    el.className = `seat ${POS[s]}${turn === s ? ' turn' : ''}`;
    el.innerHTML = `
      <div class="name">${name(s)}${V.owner === s && S.firstOwner >= 0 ? ` <span class="chip" title="${t('tx.owner')}">${t('tx.ownerChip')}</span>` : ''}${team() && s === 2 ? ` <span class="chip partner">${t('c.partnerChip')}</span>` : ''}</div>
      ${seatMeta(s)}
      ${s === 0 ? '' : `<div class="backs">${'<i></i>'.repeat(V.counts[s])}</div>`}`;
  }

  for (let s = 0; s < 4; s++) { $('slot' + s).innerHTML = ''; $('slot' + s).className = `slot ${POS[s]}`; }
  if (S.shownTrick) {
    const { cards, leader, winner } = S.shownTrick;
    cards.forEach((c, i) => $('slot' + ((leader + i) % 4)).appendChild(cardEl(c)));
    $('slot' + winner).classList.add('win');
  } else if (play && V.contract !== LAYOUT) V.trick.forEach((c, i) => $('slot' + ((V.leader + i) % 4)).appendChild(cardEl(c)));
  renderBoard();
  if (status !== undefined) shown.status = status;
  drawTexts();

  // Choosing a contract: the open contracts of your kingdom.
  const choosing = S.phase === 'choose' && !S.busy;
  $('choosePanel').hidden = !choosing;
  if (choosing) {
    const open = maskOf(kind().contracts) & ~S.used[0];
    $('chooseList').innerHTML = '';
    for (const c of kind().contracts) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn contract-btn'; // i18n-ok
      b.innerHTML = `<b>${cName(c)}</b><small>${t('tx.cDesc' + c)}</small>`;
      b.disabled = !(open >> c & 1);
      b.onclick = () => humanChoose(c);
      $('chooseList').appendChild(b);
    }
  }
  const doubling = S.phase === 'double' && !S.busy;
  $('dblPanel').hidden = !doubling;
  if (doubling) {
    const n = S.dblSel.size;
    $('dblGo').textContent = n ? tn('tx.dblConfirm', n, { n }) : t('tx.dblNone');
  }

  // Your hand
  const hand = V.hand.slice().sort((a, b) => sortKey(a) - sortKey(b));
  const legal = play && playing() && V.turn === 0 && !S.busy ? new Set(V.legal) : null;
  const dbl = doubling ? new Set(DCARDS.filter((c, i) => V.doublable >> i & 1)) : null;
  const handEl = $('hand');
  handEl.innerHTML = '';
  handEl.style.setProperty('--n', hand.length);
  for (const c of hand) {
    const b = cardEl(c, 'button');
    b.type = 'button';
    if (dbl) {
      if (dbl.has(c)) {
        b.onclick = e => tapCard(c, e);
        b.setAttribute('aria-pressed', S.dblSel.has(c) ? 'true' : 'false');
        if (S.dblSel.has(c)) b.classList.add('sel');
      } else { b.disabled = true; b.classList.add('idle'); }
    } else if (legal) {
      if (!legal.has(c)) b.disabled = true;
      b.onclick = e => tapCard(c, e);
      if (S.raised === c) { b.classList.add('raised'); b.setAttribute('aria-pressed', 'true'); }
    } else { b.disabled = true; b.classList.add('idle'); }
    b.dataset.card = c;
    handEl.appendChild(b);
  }
  const inDeal = S.phase === 'play' || S.phase === 'double';
  $('btnUndo').hidden = $('btnReplay').hidden = !inDeal;
  $('btnUndo').disabled = !canUndo();
  $('btnReplay').disabled = !canReplay();

  // The deal, scores and kingdoms
  const parts = [`<div>${t('tx.dealN', { n: Math.min(S.dealsDone + (S.phase === 'dealEnd' ? 0 : 1), kind().deals), m: kind().deals })}</div>`];
  if (V.contract >= 0 && S.firstOwner >= 0) {
    parts.push(`<div class="contract-line"><b>${cName(V.contract)}</b> · ${tSeat('tx.kingdomOf', V.owner)}</div>`);
    const d = [0, 1, 2, 3].map(s => V.doubled.filter((x, i) => i % 2 === 0 && V.doubled[i + 1] === s)).map((cs, s) => (cs.length ? tSeat('tx.doubles', s, { cards: cs.map(c => chip(c)).join(' ') }) : '')).filter(Boolean);
    if (d.length) parts.push(`<div class="contract-line">${d.join(' ')}</div>`);
  } else if (S.firstOwner >= 0) parts.push(`<div class="contract-line">${tSeat('tx.kingdomOf', V.owner)}</div>`); // i18n-ok
  $('contract').innerHTML = parts.join('');
  $('scores').innerHTML = `<tr><td style="color:var(--muted)">${t(team() ? 'tx.teams' : 'tx.players')}</td><td style="color:var(--muted)">${t('c.last')}</td><td style="color:var(--muted)">${t('c.total')}</td></tr>` +
    scoreRows().map(s => `<tr><td>${team() ? `<span class="team t${s}"></span>` : ''}${rowName(s)}</td><td>${S.lastDelta[s] ? signed(S.lastDelta[s]) : ''}</td><td>${S.totals[s]}</td></tr>`).join('');
  $('kingdoms').innerHTML = kingdomGrid();
  $('log').innerHTML = S.log.map(l => `<div>${logLine(l)}</div>`).join('');
  $('log').scrollTop = 1e6;
}

function openSettings() {
  const f = $('formSettings'), st = S.settings;
  f.mode.value = st.mode;
  f.kind.value = st.kind;
  f.autoForced.checked = !!st.autoForced;
  for (let s = 1; s < 4; s++) f['level' + s].value = st.levels[s];
  f.speed.value = SPEEDS[st.speed] ? st.speed : 'normal';
  $('dlgSettings').showModal();
}
// i18n-keys: c.speed.slow c.speed.normal c.speed.fast c.speed.off
function fillSettingsText() {
  const f = $('formSettings');
  const keep = f.speed.value;
  f.speed.innerHTML = Object.keys(SPEEDS).map(k => `<option value="${k}">${t('c.speed.' + k)}</option>`).join('');
  if (keep) f.speed.value = keep;
}

function relang() {
  $('btnLang').textContent = I18n.lang() === 'ar' ? 'EN' : 'ع'; // i18n-ok: the other language's own name
  if (bannerArgs) showBanner(...bannerArgs);
  if ($('fatal').firstChild) $('fatal').innerHTML = `<p class="fatal">${t('c.engineFail', { err: S.fatal })}</p>`;
  fillSettingsText();
  if (!V || !S.rules) return;
  render();
  if ($('dlgStats').open) renderStats();
  if ($('dlgHand').open) fillDealDialog();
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
  $('statsClear').textContent = t(clearArmed ? 'c.tapClear' : 'c.clearStats');
  $('statsTable').innerHTML = statsRows(solo);
  $('statsSoloHead').hidden = $('statsOnlineHead').hidden = $('statsOnline').hidden = !on.games;
  $('statsOnline').innerHTML = on.games ? statsRows(on) : '';
  $('statsNote').textContent = solo.games + on.games ? t('tx.statsNote') : t('c.statsEmpty');
}

const inProgress = () => !!S.rules && (S.dealsDone > 0 || S.phase !== 'idle') && !S.gameOver;
let guard = null;
const goHome = dest => (guard ? guard.leaveNow(dest) : location.replace(dest || './'));

function wire() {
  document.addEventListener('pointerdown', e => { lastPointer = e.pointerType || 'mouse'; }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') lastPointer = 'keyboard'; }, true);
  document.addEventListener('click', e => { if (!e.target.closest('[data-card]')) lowerCard(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') lowerCard(); });
  $('selSpeed').onchange = e => { S.settings.speed = e.target.value; saveSettings(); };
  $('chkAutoForced').onchange = e => { S.settings.autoForced = e.target.checked; saveSettings(); maybeAutoPlay(); };
  $('btnUndo').onclick = undo;
  $('btnReplay').onclick = replayDeal;
  $('btnHandUndo').onclick = undo;
  $('btnHandReplay').onclick = replayDeal;
  $('dblGo').onclick = humanDouble;
  $('btnLang').onclick = () => I18n.setLang(I18n.lang() === 'ar' ? 'en' : 'ar');
  I18n.onChange = relang;
  $('btnInstall').onclick = () => { $('dlgSettings').close('cancel'); installApp(); };
  $('btnStats').onclick = openStats;
  $('statsClose').onclick = () => $('dlgStats').close();
  $('statsClear').onclick = () => {
    if (!clearArmed) { clearArmed = true; $('statsClear').textContent = t('c.tapClear'); return; }
    STORE.clear(); STORE_ONLINE.clear();
    clearArmed = false;
    renderStats();
  };
  $('btnSettings').onclick = openSettings;
  $('btnNew').onclick = async () => {
    if (S.busy) return;
    if (inProgress() && !(await UI.confirm({ text: t('c.confirmNew'), ok: t('c.startNewGame') }))) return;
    if (!S.busy) newGame();
  };
  $('btnGames').onclick = async () => { if (!inProgress() || await UI.confirm({ text: t('c.confirmLeave'), ok: t('c.leave') })) goHome(); };
  $('btnHandHome').onclick = () => goHome();
  guard = UI.backGuard({ win: window, inProgress, ask: () => UI.confirm({ text: t('c.confirmLeave'), ok: t('c.leave') }), leave: dest => location.replace(dest || './') });
  $('dlgHand').addEventListener('cancel', e => e.preventDefault());
  $('btnNext').onclick = () => {
    $('dlgHand').close();
    if (S.gameOver) newGame(); else startDeal();
  };
  $('dlgSettings').addEventListener('close', () => {
    if ($('dlgSettings').returnValue !== 'apply') return;
    const f = $('formSettings');
    Object.assign(S.settings, {
      mode: f.mode.value === 'solo' ? 'solo' : 'team', kind: Object.hasOwn(KINDS, f.kind.value) ? f.kind.value : 'kingdoms',
      levels: [null, f.level1.value, f.level2.value, f.level3.value],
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
function bannerSpace() {
  const b = $('banner');
  const h = b.hidden ? 0 : b.offsetHeight + parseFloat(getComputedStyle(b).marginBottom);
  document.documentElement.style.setProperty('--banner-h', h + 'px');
}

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
  for (const [id, ic] of [['btnGames', 'home'], ['btnStats', 'stats'], ['btnSettings', 'gear'], ['btnNew', 'restart']]) $(id).innerHTML = UI.icon(ic);
  setupPwa();
  try {
    worker = new Worker('trex-worker.js');
    worker.onmessage = onEngineMessage;
    await call('init', (Math.random() * 4294967295) >>> 0);
  } catch (e) {
    $('main').hidden = true;
    S.fatal = String(e && e.message || e);
    $('fatal').innerHTML = `<p class="fatal">${t('c.engineFail', { err: S.fatal })}</p>`;
    return;
  }
  loadSettings();
  wire();
  relang();
  newGame();
}
boot();
