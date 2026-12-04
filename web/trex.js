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
const LEVELS = { easy: { sims: 40, noise: 0.22 }, normal: { sims: 90, noise: 0.07 }, hard: { sims: 300, noise: 0 } };
// Bot styles: habits the bot plays when nearly as good as its best card (engine ids in set_style).
// i18n-keys: tx.style.steady.name tx.style.careful.name tx.style.gambler.name tx.style.loyal.name tx.style.loner.name tx.style.steady.desc tx.style.careful.desc tx.style.gambler.desc tx.style.loyal.desc tx.style.loner.desc
const STYLES = { steady: { id: 0 }, careful: { id: 1 }, gambler: { id: 2 }, loyal: { id: 3 }, loner: { id: 4 } };
const styleName = k => t('tx.style.' + k + '.name'), styleDesc = k => t('tx.style.' + k + '.desc');
const NO_STYLES = [null, 'steady', 'steady', 'steady'];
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
  if (!M.on) V = view; // online, V comes from the server and the engine only replays finished deals
  p.resolve({ r, list });
}
const call = async (fn, ...args) => (await eng(fn, ...args)).r;
const list = async (fn, ...args) => (await eng(fn, ...args)).list;

const S = {
  settings: { mode: 'team', kind: 'kingdoms', levels: [null, 'normal', 'normal', 'normal'], redeal2: true, styles: NO_STYLES.slice() },
  rules: null, restartPending: false, // rules: the settings in force for the current game
  totals: [0, 0, 0, 0], lastDelta: [0, 0, 0, 0], // in partnership both partners hold their team's figure
  firstOwner: -1, kingdom: 0, used: [0, 0, 0, 0], dealsDone: 0, results: [[], [], [], []], // results[owner]: [contract, deltas]
  phase: 'idle', busy: false, raised: null, dblSel: new Set(), undo: [], log: [], shownTrick: null, boardNew: -1, gameOver: null,
  dealNo: 0, gameId: null, gameInfo: null, coachRun: { checked: 0, mistakes: 0, lost: 0 }, undoUsed: false,
  hintCard: null, hintContract: null, alts: null, claimAt: null, claimer: -1, claimHands: null, dealTotals: [0, 0, 0, 0], dealInfo: null, bestLine: null,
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
  for (const k of AppSettings.KEYS) delete S.settings[k]; // play options live in AppSettings now
  if (S.settings.mode !== 'solo') S.settings.mode = 'team';
  if (!Object.hasOwn(KINDS, S.settings.kind)) S.settings.kind = 'kingdoms';
  const st = S.settings.styles;
  S.settings.styles = NO_STYLES.map((d, i) => (i && Array.isArray(st) && Object.hasOwn(STYLES, st[i]) ? st[i] : d));
}
function saveSettings() {
  try { localStorage.setItem('trex-settings', JSON.stringify(S.settings)); } catch (e) {}
}
const GAME = 'trex';
const STORE = Stats.store(() => localStorage, 'trex-stats');
const STORE_ONLINE = Stats.store(() => localStorage, 'trex-stats-online');

// ---------- Online play ----------
// M.on: this page plays a room on the server. V then comes from the server's view (already turned so you
// are seat 0, and reshaped by fromServer to the engine worker's snapshot), moves are sent instead of played,
// and the engine only replays finished deals for the deal dialog, Best play, the review and Copy deal.
const M = MPPage.state({ passKey: '' });
const STYLE_KEYS = Object.keys(STYLES); // in engine id order, 0 to 4
// The rules the host can set, with the settings dialog's labels; the first option is the server's default.
const TX_RULES = [
  { rule: 'partnership', label: 'tx.modeLabel', options: [[true, 'tx.modeTeam'], [false, 'tx.modeSolo']] },
  { rule: 'complex', label: 'tx.kindLabel', options: [[false, 'tx.kindKingdoms'], [true, 'tx.kindComplex']] },
  { rule: 'redeal2', label: 'tx.redeal2Label', options: [[true, 'mp.yes'], [false, 'mp.no']] },
  // Solo this is the player's app setting; online the whole table plays by the host's choice.
  { rule: 'endClaim', label: 'c.claimEnd', options: [[true, 'mp.yes'], [false, 'mp.no']] },
];
const SERVER_PHASE = { choose: 0, double: 1, play: 2, handOver: 4, thrown: 5 };
function fromServer(v) {
  const phase = v.phase === 'play' && v.contract === LAYOUT ? 3 : SERVER_PHASE[v.phase];
  return {
    phase, turn: v.turn, contract: v.contract, owner: v.owner, leader: v.leader, tricksDone: v.tricksDone,
    hist: 52 - v.counts.reduce((a, b) => a + b, 0), pts: v.points, trick: v.trick, counts: v.counts,
    lastTrick: v.lastTrick, lastLeader: v.lastLeader, layout: v.layout, finish: v.out, doubled: v.doubled, dblGone: v.dblGone, shown: v.shown,
    doublable: v.doublable, hand: v.hand, legal: v.legal, myDouble: v.myDouble, dblDone: v.dblDone,
    used: v.used, results: v.results, kingdom: v.kingdom, dealsDone: v.dealsDone, auto: v.auto, wait: v.wait,
  };
}
// No trumps: the highest card of the suit led takes the trick.
function trickWinner(cards, leader) {
  let w = 0;
  cards.forEach((c, i) => { if (suitOf(c) === suitOf(cards[0]) && rankOf(c) > rankOf(cards[w])) w = i; });
  return (leader + w) % 4;
}
const rulesFrom = r => ({ mode: r.partnership === false ? 'solo' : 'team', kind: r.complex ? 'complex' : 'kingdoms', redeal2: r.redeal2 !== false });

async function pushEngineSettings() {
  await call('set_options', team() ? 1 : 0, S.rules.redeal2 ? 1 : 0);
  for (let s = 1; s < 4; s++) {
    const L = LEVELS[S.rules.levels[s]] || LEVELS.normal;
    await call('set_persona', s, L.sims, L.noise);
    await call('set_style', s, (STYLES[S.rules.styles[s]] || STYLES.steady).id);
  }
  await call('set_persona', 0, 300, 0); // the coach reasons as a Hard bot in your seat
  await call('set_style', 0, 0);
}

async function newGame() {
  S.busy = true;
  S.restartPending = false;
  const { mode, kind: k, levels } = S.settings;
  const redeal2 = S.settings.redeal2 !== false;
  S.rules = { mode, kind: k, redeal2, levels: levels.slice(), styles: S.settings.styles.slice() };
  await pushEngineSettings();
  S.totals = [0, 0, 0, 0];
  S.lastDelta = [0, 0, 0, 0];
  S.firstOwner = -1; S.kingdom = 0; S.used = [0, 0, 0, 0]; S.dealsDone = 0; S.results = [[], [], [], []];
  S.gameOver = null;
  clearHints(); setCoach('');
  S.gameId = Stats.newId();
  S.gameInfo = { id: S.gameId, levels: S.rules.levels.slice(1), rules: { mode, kind: k, redeal2 } };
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
  await stopBestLine();
  S.dealNo++;
  S.coachRun = { checked: 0, mistakes: 0, lost: 0 }; S.undoUsed = false; S.claimAt = null;
  S.dealTotals = S.totals.slice();
  clearHints(); setCoach('');
  S.log = []; S.shownTrick = null; S.raised = null; S.dblSel = new Set(); S.boardNew = -1;
  S.undo = [];
  await call('set_totals', ...S.totals);
  await call('set_kingdoms_left', 4 - S.kingdom);
  // The first deal of a game belongs to whoever is dealt the 7 of hearts.
  await call('start_deal', S.firstOwner < 0 ? -1 : owner());
  Sound.newDeal();
  if (S.firstOwner < 0) S.firstOwner = V.owner;
  const o = V.owner, open = maskOf(kind().contracts) & ~S.used[o];
  await call('set_remaining', o, open);
  S.log.push(E('tx.kingdomOf', {}, { s: o }));
  if (S.redealNote) { S.log.push(S.redealNote); S.redealNote = null; }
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
  if (M.on) { sendMove({ contract: c }); return; }
  S.busy = true;
  await flagContract(c);
  clearHints();
  await chooseContract(c);
}

async function chooseContract(c) {
  if (!(await call('choose_contract', c))) { S.busy = false; return; }
  S.log.push(E('tx.chooses', { contract: c }, { s: V.owner }));
  if (V.phase === 5) { // a player holds too many 2s for Trex: the same owner deals again and chooses again
    S.redealNote = E('tx.redeal2', {}, { s: await call('redeal_holder') });
    render(S.redealNote);
    await sleep(1200 * pace() + 300);
    if (restartIfPending()) return;
    return startDeal();
  }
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
  let m = 0;
  DCARDS.forEach((c, i) => { if (S.dblSel.has(c)) m |= 1 << i; });
  if (M.on) { sendMove({ double: m & V.doublable }); return; }
  S.busy = true;
  await flagDouble(m & V.doublable);
  clearHints();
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
    if (AppSettings.get().claimEnd && V.phase === 2 && V.trick.length === 0 && V.tricksDone <= 11) { // a last trick plays itself anyway
      const p = await call('claim_seat');
      if (p >= 0) { showClaim(p); return; }
    }
    const t = V.turn;
    if (t === 0) {
      if (!(isLayout() && V.legal.length === 0)) break;
      render(E('tx.youPass'));
      await sleep(700 * pace() + 200);
      await call('pass_turn');
      Sound.play('knock');
      S.log.push(E('tx.passes', {}, { s: 0 }));
      continue;
    }
    render(E('c.thinking', {}, { s: t }));
    const [card] = await Promise.all([call('ai_move', t), sleep(420 * pace())]);
    if (card < 0) {
      await call('pass_turn');
      Sound.play('knock');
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

// End the deal early: the player on lead holds only winners. Show every hand, then play out at once.
async function showClaim(p) {
  S.phase = 'claim';
  S.claimer = p;
  const hands = [];
  for (let s = 0; s < 4; s++) hands.push(await list('hand_list', s));
  S.claimHands = hands;
  drawClaim();
  S.busy = false;
  render(E('c.holdsAll', {}, { s: p }));
}
function drawClaim() {
  const p = S.claimer, hands = S.claimHands;
  $('claimTitle').textContent = tSeat('tx.claimTitle', p);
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
  S.claimAt = V.hist;
  while (V.phase === 2) if ((await call('claim_move')) === -2) break;
  S.log.push(E('tx.claimTook', {}, { s: S.claimer }));
  S.phase = 'play';
  S.busy = false;
  endDeal();
}

async function maybeAutoPlay() {
  if (S.phase !== 'play' || S.busy || !playing() || V.turn !== 0 || !V.legal.length) return;
  const st = AppSettings.get();
  let card = -1;
  if (st.autoForced && V.legal.length === 1) card = V.legal[0];
  else if (st.autoEquiv && V.legal.length > 1 && !isLayout()) card = M.on ? (V.auto ?? -1) : await call('auto_card', 0);
  if (card < 0) { Sound.turn('p' + V.hist); return; }
  const deal = S.dealNo, at = V.hand.length;
  render(E(V.legal.length === 1 ? 'c.onlyCard' : 'c.sameCards', { card }));
  await sleep(M.on ? 1000 : 450 * pace() + 150); // online a fixed wait, so the timing says nothing
  if (S.dealNo !== deal || V.hand.length !== at || S.busy || S.phase !== 'play' || V.turn !== 0) return;
  humanPlay(card, true);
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

async function humanPlay(card, auto = false) {
  if (S.phase !== 'play' || S.busy || V.turn !== 0 || !V.legal.includes(card)) return;
  S.raised = null;
  if (M.on) { sendMove({ play: card }); return; }
  S.busy = true;
  const slot = 1 + S.undo.length; // slot 1 is the deal after the choice, then one per card of yours
  await call('save_state', slot);
  S.undo.push({ ...undoPoint('play', slot), forced: V.legal.length === 1 || auto });
  if (auto) setCoach(''); else await flagCard(card);
  clearHints();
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
  S.dealInfo = { owner: o, contract: c, doubles: pairsOf(V.doubled) };
  S.used[o] |= 1 << c;
  S.results[o].push([c, delta.slice()]);
  S.dealsDone++;
  if (S.used[o] === maskOf(kind().contracts)) S.kingdom++;
  S.gameOver = S.kingdom === 4 ? outcome() : null;
  try { recordStats(delta, c); } catch (e) {} // statistics must never stop the game
  S.dealResult = { contract: c, pts };
  S.bestLine = null;
  fillDealDialog();
  S.busy = false;
  render('');
  Sound.end((S.gameOver ? ({ win: 'win', loss: 'lose', draw: 'draw' })[S.gameOver.result] : null));
  $('dlgHand').showModal();
  computeBestLine();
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
  $('handResult').innerHTML = logLine(E('tx.dealOf', { contract: r.contract }, { s: S.dealInfo.owner }));
  renderDealTable();
  $('btnHandHome').hidden = !g;
  const b = $('btnNext');
  if (M.on && g) { b.textContent = t(M.host ? 'mp.rematch' : 'mp.waitRematch'); b.disabled = !M.host; }
  else { b.textContent = t(g ? 'c.newGame' : 'tx.nextDeal'); b.disabled = false; }
}

// ---------- Online play: the room ----------
function sendMove(m) {
  if (M.conn.send({ t: 'move', m })) { S.busy = true; setMsg(''); render(); } else setMsg(E('mp.reconnecting'), true);
}
async function startOnline(code) {
  V = null; // the engine's own table means nothing online
  S.rules = { ...rulesFrom({}), levels: [null, 'normal', 'normal', 'normal'], styles: NO_STYLES.slice() };
  S.phase = 'lobby';
  await MPPage.start({ M, code, game: GAME, file: 'trex.html', rules: TX_RULES, roomButton: $('btnNew'), setMsg, // i18n-ok
    styleNames: STYLE_KEYS.map(k => 'tx.style.' + k + '.name'),
    lobby: onlineLobby, view: onlineView, handOver: onlineHandOver, error: onlineError, notice: onlineNotice });
}
// The picker's With friends opens this page with ?friends=1: create a room, or go back to the picker.
function createOnline() {
  return MPPage.create({ game: GAME, file: 'trex.html', setMsg, cancel: goHome, fail: k => goHome('./?err=' + k) }); // i18n-ok
}
const leaveText = () => t(M.on ? 'c.confirmLeaveRoom' : 'c.confirmLeave');
function onlineError(m) { S.busy = false; setMsg(E(m.k), true); if (V) render(); }

function onlineLobby(m) {
  S.rules = { ...S.rules, ...rulesFrom(m.rules), styles: m.seats.map((s, i) => (i && s.name === null && s.bot ? STYLE_KEYS[s.bot.style] : 'steady')) };
  S.totals = m.scores ? m.scores.slice() : [0, 0, 0, 0];
  if (!m.scores) S.lastDelta = [0, 0, 0, 0];
  if (m.phase === 'lobby') S.phase = 'lobby';
  MPUI.lobby(m);
  if ($('dlgHand').open && S.dealResult) fillDealDialog(); // a player who just became host gets the Rematch button
  if (V) render(); else drawTexts();
}

// Your turn, as the server's view shows it (a watcher holds no cards). A layout pass is sent by the page itself.
const myTurnOnline = () => !!V && V.hand.length > 0 && ((V.phase === 0 && V.owner === 0) || (V.phase === 1 && V.myDouble < 0)
  || (playing() && V.turn === 0 && V.legal.length > 0));
function onlineTimer() {
  const key = myTurnOnline() ? `${M.lobby ? M.lobby.hand : 0}:${V.phase}:${V.counts.join(',')}:${V.turn}` : '';
  if (key === M.turnKey) return;
  M.turnKey = key;
  MPUI.timer(key && M.lobby ? M.lobby.timer : 0);
}
// The kingdoms so far come with every view: who owns which deal, the contracts used and each deal's result.
function progressFrom(v) {
  S.kingdom = v.kingdom; S.used = v.used.slice(); S.dealsDone = v.dealsDone;
  if (!v.dealsDone && v.phase !== 4) S.lastDelta = [0, 0, 0, 0]; // a rematch's lobby sends zero scores, not none
  S.firstOwner = (v.owner - v.kingdom + 4) % 4;
  S.results = [[], [], [], []];
  for (const [o, c, ...d] of v.results) S.results[o].push([c, d]);
}
function onlineStatus() {
  if (V.phase === 0) return V.owner === 0 ? E('tx.yourChoice') : E('c.thinking', {}, { s: V.owner });
  if (V.phase === 1) return S.phase === 'double' ? E('tx.dblYour') : ''; // the server's waiting line says the others are still choosing
  if (playing() && V.turn === 0 && V.hand.length) return V.legal.length ? E('c.yourTurn') : E('tx.youPass');
  return '';
}

// Too many 2s for Trex: the server deals again; the note opens the next deal's log, as in solo play.
function onlineNotice(m) {
  if (m.k !== 'mp.redeal2') return false;
  S.redealNote = E('tx.redeal2', {}, { s: m.p.seat });
  S.log.push(S.redealNote);
  render(S.redealNote);
  return true;
}
async function onlineView(nv) {
  const old = V, events = M.events;
  M.events = [];
  const fresh = nv.phase === 'choose';
  if (MPPage.newDeal(M, old, !!old && fresh && old.phase !== 0)) { // a new deal
    S.log = [E('tx.kingdomOf', {}, { s: nv.owner })]; S.shownTrick = null;
    if (S.redealNote) { S.log.push(S.redealNote); S.redealNote = null; } S.raised = null; S.gameOver = null; S.dblSel = new Set(); S.boardNew = -1;
    S.dealNo++; M.record = null; M.passKey = '';
    if ($('dlgHand').open) $('dlgHand').close();
    stopBestLine();
    Sound.newDeal(!(M.behind <= 1 && !document.hidden));
  }
  const plays = events.filter(e => e.move.play !== undefined), play = plays[plays.length - 1];
  const from = play ? sourceRect(play.seat, play.move.play) : null;
  for (const { seat, move } of events) {
    if (move.contract !== undefined) S.log.push(E('tx.chooses', { contract: move.contract }, { s: seat }));
    if (move.pass !== undefined) S.log.push(E('tx.passes', {}, { s: seat }));
  }
  V = fromServer(nv);
  progressFrom(V);
  S.dealTotals = S.totals.slice();
  S.busy = false;
  S.phase = V.phase === 0 ? (V.owner === 0 ? 'choose' : 'botChoose') : V.phase === 5 ? 'botChoose' : V.phase === 1 ? (V.hand.length && V.myDouble < 0 ? 'double' : 'botDouble')
    : V.phase === 4 ? 'dealEnd' : 'play';
  if (old && old.phase === 1 && V.phase >= 2) { // the doubles are shown together
    const by = [0, 1, 2, 3].map(s => V.doubled.filter((x, i) => i % 2 === 0 && V.doubled[i + 1] === s));
    const lines = [0, 1, 2, 3].filter(s => by[s].length).map(s => E('tx.doubles', { cards: by[s] }, { s }));
    S.log.push(lines.length ? { parts: lines } : E('tx.noDoubles'));
    S.dblSel = new Set();
  }
  if (S.phase !== 'double') S.dblSel = new Set();
  if (old && isLayout()) {
    // i18n-keys: tx.out tx.lastOut
    for (let i = old.finish.length; i < V.finish.length; i++) S.log.push(E(i === 3 ? 'tx.lastOut' : 'tx.out', { pts: [200, 150, 100, 50][i] }, { s: V.finish[i] }));
  }
  // A view with another one queued behind it is drawn without animation, so a page that fell behind catches up at once.
  const animate = M.behind <= 1 && !document.hidden;
  if (animate && events.some(e => e.move.pass !== undefined)) Sound.play('knock');
  // after a claim the view jumps to the end of the deal; the record then logs the trick that led to it
  const ended = old && V.phase >= 2 && V.contract !== LAYOUT && V.tricksDone === old.tricksDone + 1;
  if (ended) S.log.push({ parts: [E('c.led', { n: V.tricksDone, card: V.lastTrick[0] }, { s: V.lastLeader }), E('c.took', {}, { s: trickWinner(V.lastTrick, V.lastLeader) })] });
  if (play && ended && animate) {
    const cards = V.lastTrick.slice(), leader = V.lastLeader, r = trickWinner(cards, leader);
    S.shownTrick = { cards, leader, winner: r };
    render(E('c.takes', {}, { s: r }));
    await MPPage.capped(flyIn(play.seat, from));
    await sleep(1000 * pace());
    await MPPage.capped(sweepTo(r));
    S.shownTrick = null;
    render(onlineStatus());
  } else if (play && isLayout() && animate) {
    S.boardNew = play.move.play;
    render(onlineStatus());
    await MPPage.capped(flyIn(play.seat, from, play.move.play));
    S.boardNew = -1;
  } else {
    render(onlineStatus());
    if (play && animate) await MPPage.capped(flyIn(play.seat, from));
  }
  onlineTimer();
  onlinePass();
  maybeAutoPlay();
}
// A layout seat with no playable card passes; the page sends it after a short pause, once per position.
function onlinePass() {
  if (!(V.phase === 3 && V.turn === 0 && V.hand.length && !V.legal.length)) return;
  // The connection count is in the key: a pass lost to a dropped connection is sent again after the reconnect's view.
  const key = `${M.opens}:${M.lobby ? M.lobby.hand : 0}:${V.counts.join(',')}`;
  if (key === M.passKey) return;
  M.passKey = key;
  setTimeout(() => {
    if (M.passKey === key && V.phase === 3 && V.turn === 0 && !V.legal.length && !M.conn.send({ t: 'move', m: { pass: 0 } })) M.passKey = '';
  }, 700 * pace() + 200);
}

// The finished deal goes into this page's own engine, so the deal dialog, Best play, the review and Copy deal
// work as in solo play.
async function loadRecord(rec) {
  await call('set_options', team() ? 1 : 0, 0); // a recorded deal was played, so it never redeals
  const seat = new Array(52).fill(0);
  rec.dealt.forEach((h, s) => h.forEach(c => { seat[c] = s; }));
  if (!(await engOut(seat, 'load_deal', rec.owner)).r) return false;
  if (!(await call('choose_contract', rec.contract))) return false;
  if ((await call('get_phase')) === 1) {
    const masks = [0, 0, 0, 0];
    for (const [c, s] of rec.doubles) masks[s] |= 1 << DCARDS.indexOf(c);
    for (let s = 0; s < 4; s++) if (!(await call('set_doubles', s, masks[s]))) return false;
    if (!(await call('apply_doubles'))) return false;
  }
  for (const c of rec.play) {
    if (c === PASS) { if (!(await call('pass_turn'))) return false; } else if ((await call('play', c)) === -2) return false;
  }
  return true;
}

async function onlineHandOver(m) {
  const rec = m.record;
  // An open review analyses the engine's deal, which loadRecord is about to replace.
  if ($('dlgReview').open) closeReview();
  M.record = rec;
  M.turnKey = '';
  MPUI.timer(0);
  S.phase = 'dealEnd';
  S.claimAt = null;
  if (rec.claimer >= 0) {
    const k = rec.claimAt;
    let leader = rec.owner;
    for (let i = 0; i < k - 1; i++) leader = trickWinner(rec.play.slice(i * 4, i * 4 + 4), leader);
    const cards = rec.play.slice((k - 1) * 4, k * 4);
    S.log.push({ parts: [E('c.led', { n: k, card: cards[0] }, { s: leader }), E('c.took', {}, { s: trickWinner(cards, leader) })] });
    S.log.push(E('tx.claimTook', {}, { s: rec.claimer }));
    S.claimAt = k * 4;
  }
  S.lastDelta = rec.delta.slice();
  S.totals = m.scores.slice();
  S.dealTotals = S.totals.map((x, i) => x - rec.delta[i]);
  S.dealInfo = { owner: rec.owner, contract: rec.contract, doubles: rec.doubles.map(d => d.slice()) };
  S.dealResult = { contract: rec.contract, pts: rec.points.slice() };
  // The view still shows the deal in play; the dialog's grid and counts include this deal.
  S.used[rec.owner] |= 1 << rec.contract;
  S.results[rec.owner].push([rec.contract, rec.delta.slice()]);
  S.dealsDone++;
  if (S.used[rec.owner] === maskOf(kind().contracts)) S.kingdom++;
  if (m.over) {
    const w = m.over.winners, sides = team() ? [...new Set(w.map(s => s % 2))] : w;
    S.gameOver = { result: !w.includes(0) ? 'loss' : sides.length > 1 ? 'draw' : 'win', winners: sides };
  } else S.gameOver = null;
  try { recordOnlineStats(m); } catch (e) { console.error('online statistics', e); } // statistics never hold up the game
  S.bestLine = null;
  await stopBestLine();
  const loaded = await loadRecord(rec).catch(() => false);
  fillDealDialog();
  $('btnReview').disabled = !loaded;
  render('');
  if (!document.hidden) Sound.end((S.gameOver ? ({ win: 'win', loss: 'lose', draw: 'draw' })[S.gameOver.result] : null));
  if (!$('dlgHand').open) $('dlgHand').showModal();
  if (loaded) computeBestLine();
}

function gameTitle(g) {
  if (g.result === 'win') return t('c.youWinGame');
  if (team()) return t(g.result === 'draw' ? 'tx.draw' : 'c.theyWinGame');
  if (g.result === 'draw') return t('tx.draw');
  return g.winners.length > 1 ? t('tx.tieTop', { seats: g.winners.map(name).join(t('c.listSep')) }) : tSeat('tx.wins', g.winners[0]);
}
// One row per team in partnership, one per player otherwise.
const scoreRows = () => (team() ? [0, 1] : [0, 1, 2, 3]);
// The bot's style next to its name; nothing for Steady.
function styleTag(s) {
  const k = s && S.rules && S.rules.styles ? S.rules.styles[s] : 'steady';
  return STYLES[k] && k !== 'steady' ? ` <span class="style-tag">${styleName(k)}</span>` : '';
}
const rowName = s => (team() ? t('tx.pair', { a: name(s), b: name(s + 2) }) : name(s));
function renderDealTable() {
  const r = S.dealResult;
  const taken = s => (team() ? r.pts[s] + r.pts[s ^ 2] : r.pts[s]);
  const b = S.bestLine;
  const best = s => (b ? (b.approx ? '≈' : '') + signed(team() ? b.pts[s] + b.pts[s ^ 2] : b.pts[s]) : '…');
  $('handTable').innerHTML = `<tr><td></td><td>${t('c.handCol')}</td><td title="${t('tx.bestTitle')}">${t('c.bestPlay')}</td><td>${t('c.total')}</td></tr>` +
    scoreRows().map(s => `<tr${S.gameOver && S.gameOver.winners.includes(s) ? ' class="win"' : ''}><td>${rowName(s)}</td><td>${signed(taken(s))}</td><td class="best">${best(s)}</td><td>${S.totals[s]}</td></tr>`).join('');
  $('handGrid').innerHTML = kingdomGrid();
  $('handNote').textContent = [S.gameOver ? '' : tn('tx.dealsLeft', kind().deals - S.dealsDone, { n: kind().deals - S.dealsDone }),
    b ? '' : t('c.workingOut'), t(team() ? 'tx.bestNoteTeam' : 'tx.bestNoteSolo'), b && b.approx ? t('c.approxNote') : ''].filter(Boolean).join(' ');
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
  const finishId = STORE.change(st => {
    const f = Stats.recordHand(st, S.gameInfo, hand);
    if (S.gameOver) Stats.finishGame(st, S.gameId, S.gameOver.result);
    return f;
  });
  runPerfect(S.gameId, S.dealsDone, finishId);
}

// Online: the server's record of the deal goes to the online store, and its perfect-play figure is worked out
// from the same record. A watcher (not seated, or waiting for a seat) has no hand of their own.
function recordOnlineStats(m) {
  if (!M.lobby || !M.lobby.seated || M.lobby.waiting) return;
  const o = Stats.onlineHand('trex', m, S.rules), n = S.dealsDone; // onlineHandOver has counted this deal
  const r = STORE_ONLINE.change(st => Stats.recordOnline(st, { code: M.code, n, ...o }));
  if (!r || !pworker) return;
  const token = ++perfectToken;
  Stats.perfectTrex(papi, o.perfect, { stale: () => token !== perfectToken })
    .then(lost => { if (token === perfectToken && lost !== null) STORE_ONLINE.change(st => Stats.setPerfect(st, r.id, n, r.finishId, lost)); })
    .catch(e => console.error('online perfect play', e));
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
  const info = S.dealInfo, claimAt = S.claimAt, partnership = team() ? 1 : 0;
  try {
    // Queued together, so a new deal started meanwhile cannot slip between these reads.
    const [dealt, hist] = await Promise.all([Promise.all([0, 1, 2, 3].map(s => list('dealt_list', s))), list('history_list')]);
    const rec = { rules: { partnership }, owner: info.owner, contract: info.contract, doubles: info.doubles, dealt, hist, claimAt };
    const lost = await Stats.perfectTrex(papi, rec, { stale: () => token !== perfectToken });
    if (token === perfectToken && lost !== null) STORE.change(st => Stats.setPerfect(st, gameId, n, finishId, lost));
  } catch (e) {} // the figure stays missing
}

// ---------- Coach ----------
// Reasons as a Hard bot in your seat from what you can see; asking it never changes the bots' play.
// 1000 samples take a few milliseconds here. Flag thresholds are twice the coach's own run-to-run spread
// at 1000 samples (cards 1.17, doubles 1.87, contracts 2.57 points; tests/trex_coach.js), rounded up.
const COACH_SIMS = 1000, FLAG_CARD = 3, FLAG_DOUBLE = 4, FLAG_CONTRACT = 6;
const pairsOf = a => { const r = []; for (let i = 0; i < a.length; i += 2) r.push([a[i], a[i + 1]]); return r; };
function clearHints() { S.hintCard = null; S.hintContract = null; S.alts = null; $('alts').innerHTML = ''; }
const openCount = () => { const m = maskOf(kind().contracts) & ~S.used[0]; return kind().contracts.filter(c => m >> c & 1).length; };
async function coachList(kindOf) {
  const fn = { card: 'analyze', contract: 'contract_analyze', double: 'double_analyze' }[kindOf];
  const items = pairsOf(await list(fn, 0, COACH_SIMS)).map(([x, v]) => ({ x, v: v / 100 }));
  if (kindOf !== 'double') items.sort((a, b) => b.v - a.v);
  return { kind: kindOf, list: items };
}
// The coach's view of your current choice, worked out once per position and shared by the hint,
// the flag and statistics. It starts as soon as the decision is yours.
let check = null;
const checkKey = () => `${S.dealNo}:${S.phase}:${V.hist}`;
function coachKind() {
  if (S.phase === 'choose' && V.phase === 0 && V.owner === 0) return 'contract';
  if (S.phase === 'double' && V.phase === 1 && V.doublable) return 'double';
  if (S.phase === 'play' && playing() && V.turn === 0 && V.legal.length) return 'card';
  return null;
}
function wantsCheck() {
  if (M.on) return false;
  const k = coachKind();
  return k === 'contract' ? openCount() > 1 : k === 'card' ? V.legal.length > 1 : k === 'double';
}
function coachCheck() {
  const key = checkKey();
  if (check && check.key === key) return check.promise;
  const promise = coachList(coachKind()).catch(() => null);
  check = { key, promise };
  return promise;
}

const fmtPts = v => (v >= 0 ? '+' : '') + v.toFixed(1);
// The coach's list is kept as data and drawn again after a language switch.
function renderAlts() {
  const a = S.alts;
  if (!a) { $('alts').innerHTML = ''; return; }
  const rows = a.list.map(x => a.kind === 'contract' ? { label: cName(x.x), text: t('tx.altPts', { v: fmtPts(x.v) }) }
    : a.kind === 'double' ? { label: chip(DCARDS[x.x]), text: t('tx.altGain', { v: fmtPts(x.v) }) }
    : { label: chip(x.x), text: t('tx.altPts', { v: fmtPts(x.v) }) });
  const top = a.kind === 'double' ? -1 : 0;
  $('alts').innerHTML = rows.map((r, i) => `<li><span class="lbl">${r.label}</span><span>${r.text}</span><span class="tag">${i === top ? t('c.bestTag') : ''}</span></li>`).join('');
}
const dblBest = alts => alts.list.filter(x => x.v > 0).map(x => DCARDS[x.x]);
async function showHint() {
  if (M.on) return;
  if (S.busy) { setCoach(E('c.waitTurn')); return; }
  const k = coachKind();
  if (!k) { setCoach(E('c.waitTurn')); return; }
  S.busy = true; setCoach(E('c.coachThinking')); render();
  let alts;
  try { alts = await coachCheck(); if (!alts) throw new Error('no check'); } catch (e) { setCoach(E('c.coachFailed')); return; } finally { S.busy = false; } // i18n-ok
  if (restartIfPending()) return;
  if (k === 'contract') {
    S.hintContract = alts.list[0].x;
    setCoach(E('tx.suggestContract', { contract: alts.list[0].x }));
  } else if (k === 'double') {
    const best = dblBest(alts);
    S.dblSel = new Set(best);
    setCoach(best.length ? E('tx.suggestDoubles', { cards: best }) : E('tx.suggestNoDouble'));
  } else {
    S.hintCard = alts.list[0].x;
    setCoach(alts.list.length === 1 ? E('c.onlyLegal', { card: alts.list[0].x }) : E('c.bestPlayIs', { card: alts.list[0].x }));
  }
  S.alts = alts;
  renderAlts();
  render();
  maybeAutoPlay(); // a hint pressed during a forced card's pause must not stop it playing
}
// Every choice of yours with an alternative is added to the deal's coach figures; with Flag my
// mistakes on, a clearly weaker choice also shows a warning.
function noteChoice(loss, mistake, warning) {
  S.coachRun.checked++; S.coachRun.lost += Math.max(0, loss);
  if (mistake) S.coachRun.mistakes++;
  if (mistake && $('chkFlag').checked) setCoach(warning, true);
  else setCoach('');
}
async function flagCard(card) {
  if (V.legal.length < 2) { setCoach(''); return; }
  const alts = await coachCheck(), best = alts && alts.list[0], mine = alts && alts.list.find(a => a.x === card);
  if (!mine) { setCoach(''); return; }
  const d = best.v - mine.v;
  noteChoice(d, best.x !== card && d >= FLAG_CARD, E('c.strongerCard', { card: best.x, d: d.toFixed(1) }));
}
async function flagContract(c) {
  if (openCount() < 2) { setCoach(''); return; }
  const alts = await coachCheck(), best = alts && alts.list[0], mine = alts && alts.list.find(a => a.x === c);
  if (!mine) { setCoach(''); return; }
  const d = best.v - mine.v;
  noteChoice(d, best.x !== c && d >= FLAG_CONTRACT, E('tx.contractStronger', { contract: best.x, d: d.toFixed(1) }));
}
// Each doublable card is valued on its own: doubling it gains its value. The best set doubles every card
// with a gain above 0, so the loss is what the chosen set misses of that.
async function flagDouble(mask) {
  const alts = await coachCheck();
  if (!alts || alts.kind !== 'double') { setCoach(''); return; }
  const best = alts.list.reduce((a, x) => a + Math.max(0, x.v), 0);
  const got = alts.list.reduce((a, x) => a + (mask >> x.x & 1 ? x.v : 0), 0);
  const d = best - got, cards = dblBest(alts);
  noteChoice(d, d >= FLAG_DOUBLE, cards.length ? E('tx.dblStronger', { cards, d: d.toFixed(1) }) : E('tx.noDblStronger', { d: d.toFixed(1) }));
}

// ---------- Best play column ----------
// Points each side takes if all four play perfectly with every card visible, from the start of play.
// Computed one card at a time, so a new deal, undo or replay can stop it.
let lineToken = 0;
async function computeBestLine() {
  const token = ++lineToken;
  await call('dd_line_start', 0, 0);
  let step;
  do {
    step = await eng('dd_line_step', 1500, 1); // r: cards left; list: each player's points and an estimate flag
    if (token !== lineToken) return;
  } while (step.r > 0);
  S.bestLine = { pts: step.list.slice(0, 4), approx: step.list[4] === 1 };
  if ($('dlgHand').open) renderDealTable();
}
async function stopBestLine() {
  lineToken++;
  await call('dd_done');
}

// ---------- Deal review (perfect play) ----------
// The deal is replayed with TrexRules (web/trex-rules.js); each card's value comes from the engine's solver.
const R = { k: 0, hist: [], dealt: [], info: null, team: false, cache: new Map(), scanning: false, scanToken: 0, token: 0, found: null };
const PASS = 52;

async function openReview() {
  // The scores dialog stays open (and input blocked) until the record is read, so Undo, Replay or a new
  // game cannot change the deal underneath; the reads may wait behind a Best play step.
  if (S.busy || !S.dealInfo) return;
  S.busy = true;
  R.dealt = [];
  for (let s = 0; s < 4; s++) R.dealt.push(await list('dealt_list', s));
  R.hist = await list('history_list');
  R.info = S.dealInfo;
  R.team = team();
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

function replayTo(k) {
  const st = TrexRules.create(R.dealt, R.info.owner, R.info.contract, R.team);
  for (const [c, s] of R.info.doubles) TrexRules.double(st, s, c);
  for (let i = 0; i < k; i++) { if (R.hist[i] === PASS) TrexRules.pass(st); else TrexRules.play(st, R.hist[i]); }
  return st;
}

async function ddAt(k) {
  if (R.cache.has(k)) return R.cache.get(k);
  const o = await list('dd_analyze', k, 1500, 1);
  const a = [];
  for (let i = 0; i < o.length; i += 3) a.push({ c: o[i], v: o[i + 1] / 10, st: o[i + 2] });
  R.cache.set(k, a);
  return a;
}

// Values are the mover's side's points for the deal (its team's in partnership), so the mover wants the highest.
function lossOf(alts, card) {
  const known = alts.filter(a => a.st !== 2), mine = alts.find(a => a.c === card);
  if (!known.length || !mine || mine.st === 2) return null;
  const best = Math.max(...known.map(a => a.v));
  return { best, loss: best - mine.v, approx: known.some(a => a.st === 1) };
}
const fmtV = a => (a.st === 2 ? '?' : (a.st === 1 ? '≈' : '') + signed(a.v));
// A loss counts as costly when exact and above 0, or estimated and at least 10 points.
const costly = res => res && res.loss >= (res.approx ? 10 : 0.5);
const sideName = s => (R.team ? t(s % 2 ? 'c.theirTeam' : 'c.yourTeam') : s === 0 ? t('tx.youSide') : name(s));
const stepLabel = k => (R.info.contract === LAYOUT ? t('tx.rvMove', { n: k + 1 }) : t('c.trickCard', { t: Math.floor(k / 4) + 1, c: (k % 4) + 1 }));
const sidePts = (st, s) => (R.team ? st.pts[s] + st.pts[s ^ 2] : st.pts[s]);

function reviewGo(k) {
  k = Math.max(0, Math.min(R.hist.length, k));
  R.k = k;
  const token = ++R.token;
  const st = replayTo(k), done = k >= R.hist.length;
  const next = done ? -1 : R.hist[k], layout = R.info.contract === LAYOUT;
  for (let s = 0; s < 4; s++) {
    let rows = '';
    for (const su of DISPLAY_SUIT_ORDER) {
      const cs = [...st.hands[s]].filter(c => suitOf(c) === su).sort((a, b) => rankOf(b) - rankOf(a));
      rows += `<div>${dot(su)} ${cs.length ? cs.map(c => chip(c, c === next ? ' next' : '')).join('') : t('c.none')}</div>`;
    }
    const el = $('rvSeat' + s);
    el.className = 'rv-seat' + (!done && st.turn === s ? ' mover' : '');
    const i = st.out.indexOf(s);
    const tag = layout && i >= 0 ? t('tx.outTag', { pts: [200, 150, 100, 50][i] }) : t('tx.takenPts', { pts: st.pts[s] });
    el.innerHTML = `<b>${name(s)}${R.team && s === 2 ? ' ' + t('c.partnerTag') : ''}</b> <span class="rv-pts">${tag}</span>${rows}`;
  }
  if (layout) {
    $('rvMid').innerHTML = `<div class="rv-lay" style="grid-area: 1 / 1 / 4 / 4">${DISPLAY_SUIT_ORDER.map(su => {
      const lo = st.lo[su], hi = st.hi[su];
      return `<div>${dot(su)} ${lo < 0 ? '·' : chip(su * 13 + lo) + (hi > lo ? ' … ' + chip(su * 13 + hi) : '')}</div>`; // i18n-ok
    }).join('')}</div>`;
  } else {
    const areas = ['b', 'r', 't', 'l'];
    $('rvMid').innerHTML = st.trick.map((c, i) => `<span style="grid-area:${areas[(st.leader + i) % 4]}">${chip(c)}</span>`).join('');
  }
  $('rvStep').textContent = done ? t('tx.rvEnd') : stepLabel(k);
  $('rvFirst').disabled = $('rvPrev').disabled = k === 0;
  $('rvNext').disabled = $('rvLast').disabled = done;
  $('rvAlts').innerHTML = '';
  const start = k === 0 ? `<div class="rv-bids">${dealHeader()}</div>` : '';
  if (done) {
    $('rvInfo').innerHTML = t('tx.rvFinal', { list: scoreRows().map(s => `${R.team ? t(s ? 'c.them' : 'c.us') : name(s)} ${signed(sidePts(st, s))}`).join(t('c.listSep')) });
    return;
  }
  if (next === PASS) { $('rvInfo').innerHTML = tSeat('tx.passes', st.turn) + start; return; }
  if (!R.cache.has(k)) $('rvInfo').innerHTML = tSeat('c.solving', st.turn, { seat: name(st.turn) }) + start;
  setTimeout(async () => {
    if (token !== R.token) return;
    const alts = await ddAt(k);
    if (token !== R.token) return;
    const res = lossOf(alts, next), side = sideName(st.turn), about = res && res.approx ? t('c.about') : '';
    let info = tSeat('c.toPlay', st.turn, { seat: name(st.turn) });
    if (res) info += ' ' + t('tx.rvPerfect', { side, about, v: signed(res.best) });
    if (costly(res)) info += ` <span class="cost">${t('tx.rvCost', { card: chip(next), side, about, n: res.loss })}</span>`;
    if (alts.some(a => a.st === 1)) info += `<div class="note">${t('tx.estNote')}</div>`;
    if (alts.some(a => a.st === 2)) info += `<div class="note">${t('c.unknownNote')}</div>`;
    $('rvInfo').innerHTML = info + start;
    const sorted = alts.slice().sort((a, b) => (a.st === 2) - (b.st === 2) || b.v - a.v);
    $('rvAlts').innerHTML = sorted.map(a => {
      const tags = [];
      if (a.c === next) tags.push(t('c.playedTag'));
      if (res && a.st !== 2 && a.v === res.best) tags.push(t('c.bestTag'));
      return `<li class="${a.c === next ? 'played' : ''}">${chip(a.c)}<span>${t('tx.rvAlt', { side, v: fmtV(a) })}</span><span class="tag">${tags.join(t('c.listSep'))}</span></li>`;
    }).join('');
  }, 30);
}
// The contract, whose kingdom, and the doubles, shown at the start of the review.
function dealHeader() {
  const { owner, contract, doubles } = R.info;
  const by = [0, 1, 2, 3].map(s => doubles.filter(d => d[1] === s).map(d => d[0]));
  const lines = [0, 1, 2, 3].filter(s => by[s].length).map(s => tSeat('tx.doubles', s, { cards: by[s].map(c => chip(c)).join(' ') }));
  return [tSeat('tx.dealOf', owner, { contract: cName(contract) }), ...lines].join(' ');
}

async function scanMistakes() {
  if (R.scanning) return;
  R.scanning = true;
  const tok = ++R.scanToken; // a scan from before the review was closed and reopened stops itself
  $('rvScan').disabled = true;
  // Cards played out after a claim were the page's, not yours, so the scan stops there.
  const end = S.claimAt != null ? Math.min(S.claimAt, R.hist.length) : R.hist.length;
  const ks = [], st = replayTo(0);
  for (let k = 0; k < end; k++) {
    if (st.turn === 0 && R.hist[k] !== PASS && TrexRules.legal(st).length > 1) ks.push(k);
    if (R.hist[k] === PASS) TrexRules.pass(st); else TrexRules.play(st, R.hist[k]);
  }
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
    ? `<div>${t('tx.scanFound', { n: found.length })}</div>` + found.map(f =>
        `<button type="button" data-k="${f.k}">${t('tx.scanItem', { step: stepLabel(f.k), card: chip(R.hist[f.k]), about: f.approx ? t('c.about') : '', n: f.loss })}</button>`).join('')
    : `<div>${t('tx.scanNone')}</div>`;
  box.querySelectorAll('button').forEach(b => { b.onclick = () => reviewGo(+b.dataset.k); });
}

function handTextNow() {
  return TrexText.handText({
    rules: { mode: S.rules.mode, kind: S.rules.kind }, levels: MPPage.botLevels(M) || S.rules.levels.slice(1), totals: S.dealTotals,
    styles: (S.rules.styles || NO_STYLES).slice(1),
    owner: R.info.owner, contract: R.info.contract, doubles: R.info.doubles, dealt: R.dealt, hist: R.hist,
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
  setTimeout(() => { b.textContent = t('tx.copyDeal'); }, 2000);
}

function closeReview() {
  R.scanning = false;
  R.scanToken++;
  R.token++;
  $('dlgReview').close();
  call('dd_done');
  if (M.on && S.phase !== 'dealEnd') return; // online, the next deal has begun
  renderDealTable();
  $('dlgHand').showModal();
}

// ---------- Animations ----------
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
// A card flies from its seat into the trick, or onto its row of the layout.
async function flyIn(seat, from, boardCard) {
  const el = boardCard !== undefined ? document.querySelector(`#board [data-card="${boardCard}"]`) : $('slot' + seat).firstElementChild;
  if (el) Sound.play('card');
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
  Sound.play('trick');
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
    dealsDone: S.dealsDone, results: S.results.map(r => r.slice()), log: S.log.slice(), coachRun: { ...S.coachRun }, claimAt: S.claimAt,
  };
}
async function restorePoint(p) {
  await call('load_state', p.slot);
  Object.assign(S, {
    phase: p.phase, totals: p.totals.slice(), lastDelta: p.lastDelta.slice(), used: p.used.slice(), kingdom: p.kingdom,
    dealsDone: p.dealsDone, results: p.results.map(r => r.slice()), log: p.log.slice(), coachRun: { ...p.coachRun }, claimAt: p.claimAt,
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
  await stopBestLine();
  clearHints(); setCoach('');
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
  await stopBestLine();
  clearHints(); setCoach('');
  await restorePoint(S.undo[0]);
  Sound.newDeal(true);
  S.undoUsed = true;
  S.busy = false;
  setMsg(E('c.replayingDeal'));
  await afterChoice();
}

// ---------- Rendering ----------
const shown = { msg: '', err: false, status: '', coach: '', warn: false };
function setMsg(e, err) { shown.msg = e; shown.err = !!err; drawTexts(); }
function setCoach(e, warn) { shown.coach = e; shown.warn = !!warn; drawTexts(); }
function drawTexts() {
  const m = $('msg'); m.innerHTML = logLine(shown.msg); m.className = 'msg' + (shown.err ? ' err' : '');
  const c = logLine(shown.coach);
  const cm = $('coachMsg'); cm.innerHTML = c; cm.className = 'coach-msg' + (shown.warn ? ' warn' : '');
  const mm = $('coachMsgM'); mm.innerHTML = c; mm.className = 'coach-msg m-only' + (shown.warn ? ' warn' : '');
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

const CROWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 18h18v2H3zM3 7l5 4 4-6 4 6 5-4-2 9H5z"/></svg>';
// Cards the whole table knows a seat holds: its doubled cards not yet played, and the layout's shown 2s.
function seatCards(s) {
  if (V.phase < 2) return '';
  const gone = new Set(V.dblGone || []), cs = [];
  for (let i = 0; i < V.doubled.length; i += 2)
    if (V.doubled[i + 1] === s && !gone.has(V.doubled[i])) cs.push(`<span title="${t('tx.dblBy')}">${chip(V.doubled[i])}<span class="x2">${t('tx.dblBadge')}</span></span>`);
  const sh = V.shown || [];
  for (let i = 0; i < sh.length; i += 2) if (sh[i + 1] === s) cs.push(`<span title="${t('tx.shownTwo')}">${chip(sh[i])}</span>`);
  return cs.length ? `<div class="seat-cards">${cs.join('')}</div>` : '';
}

function render(status) {
  if (!V) return;
  $('claimPanel').hidden = S.phase !== 'claim';
  const play = S.phase === 'play';
  const turn = play && playing() ? V.turn : S.phase === 'choose' || S.phase === 'botChoose' ? V.owner : -1;
  for (let s = 0; s < 4; s++) {
    const el = $('seat' + s);
    el.className = `seat ${POS[s]}${turn === s ? ' turn' : ''}`;
    el.innerHTML = `
      <div class="name">${name(s)}${MPPage.botMark(M, s)}${styleTag(s)}${V.owner === s && S.firstOwner >= 0 ? ` <span class="chip king" title="${t('tx.owner')}">${CROWN}${t('tx.ownerChip')}</span>` : ''}${team() && s === 2 ? ` <span class="chip partner">${t('c.partnerChip')}</span>` : ''}</div>
      ${seatMeta(s)}${seatCards(s)}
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
      if (S.hintContract === c) b.classList.add('hint');
      b.onclick = () => humanChoose(c);
      $('chooseList').appendChild(b);
    }
  }
  const doubling = S.phase === 'double' && !S.busy;
  $('dblPanel').hidden = !doubling;
  if (doubling) {
    const n = S.dblSel.size;
    $('dblGo').textContent = n ? tn('tx.dblConfirm', n, { n }) : t('tx.dblGo');
    $('dblGo').disabled = !n;
    const box = $('dblCards');
    box.innerHTML = '';
    DCARDS.forEach((c, i) => {
      if (!(V.doublable >> i & 1)) return;
      const b = cardEl(c, 'button');
      b.type = 'button';
      b.setAttribute('aria-pressed', S.dblSel.has(c) ? 'true' : 'false');
      if (S.dblSel.has(c)) b.classList.add('sel');
      b.onclick = e => tapCard(c, e);
      box.appendChild(b);
    });
  }

  // Your hand
  const hand = V.hand.slice().sort((a, b) => sortKey(a) - sortKey(b));
  const legal = play && playing() && V.turn === 0 && !S.busy ? new Set(V.legal) : null;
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
  const inDeal = S.phase === 'play' || S.phase === 'double';
  $('btnUndo').hidden = $('btnReplay').hidden = !inDeal;
  $('btnUndo').disabled = !canUndo();
  $('btnReplay').disabled = !canReplay();

  // The deal, scores and kingdoms
  const parts = [`<div>${t('tx.dealN', { n: Math.min(S.dealsDone + (S.phase === 'dealEnd' ? 0 : 1), kind().deals), m: kind().deals })}</div>`];
  if (V.contract >= 0 && S.firstOwner >= 0) {
    parts.push(`<div class="contract-line"><b>${cName(V.contract)}</b> · ${tSeat('tx.kingdomOf', V.owner)}</div>`);
  } else if (S.firstOwner >= 0) parts.push(`<div class="contract-line">${tSeat('tx.kingdomOf', V.owner)}</div>`); // i18n-ok
  $('contract').innerHTML = parts.join('');
  const tag = $('gameTag');
  tag.hidden = S.firstOwner < 0;
  tag.dir = I18n.lang() === 'ar' ? 'rtl' : 'ltr'; // the table itself stays left to right
  if (!tag.hidden) tag.innerHTML = (V.contract >= 0 ? `<b>${cName(V.contract)}</b>` : '') + `<span>${tSeat('tx.kingdomOf', V.owner)}</span>` + `<span>${t('tx.dealN', { n: Math.min(S.dealsDone + (S.phase === 'dealEnd' ? 0 : 1), kind().deals), m: kind().deals })}</span>`;
  $('scores').innerHTML = `<tr><td style="color:var(--muted)">${t(team() ? 'tx.teams' : 'tx.players')}</td><td style="color:var(--muted)">${t('c.last')}</td><td style="color:var(--muted)">${t('c.total')}</td></tr>` +
    scoreRows().map(s => `<tr><td>${team() ? `<span class="team t${s}"></span>` : ''}${rowName(s)}</td><td>${S.lastDelta[s] ? signed(S.lastDelta[s]) : ''}</td><td>${S.totals[s]}</td></tr>`).join('');
  $('kingdoms').innerHTML = kingdomGrid();
  $('log').innerHTML = S.log.map(l => `<div>${logLine(l)}</div>`).join('');
  $('log').scrollTop = 1e6;
  const decision = coachKind();
  if (decision === 'contract' || decision === 'double') Sound.turn(decision);
  if (!S.busy && wantsCheck()) coachCheck();
}

function openSettings() {
  const f = $('formSettings'), st = S.settings;
  f.mode.value = st.mode;
  f.redeal2.checked = st.redeal2 !== false;
  f.kind.value = st.kind;
  for (let s = 1; s < 4; s++) f['level' + s].value = st.levels[s];
  for (let s = 1; s < 4; s++) f['style' + s].value = STYLES[st.styles[s]] ? st.styles[s] : 'steady';
  $('dlgSettings').showModal();
}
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

function relang() {
  if (M.on) { MPUI.relang(); MPPage.relang(); }
  SettingsUI.relang();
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
  if ($('dlgHand').open) fillDealDialog();
  if ($('dlgReview').open) { reviewGo(R.k); drawScan(); }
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

const inProgress = () => !!S.rules && !M.on && (S.dealsDone > 0 || S.phase !== 'idle') && !S.gameOver;
let guard = null;
const goHome = dest => (guard ? guard.leaveNow(dest) : location.replace(dest || './'));

function wire() {
  document.addEventListener('pointerdown', e => { lastPointer = e.pointerType || 'mouse'; }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') lastPointer = 'keyboard'; }, true);
  document.addEventListener('click', e => { if (!e.target.closest('[data-card]')) lowerCard(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') lowerCard(); });
  $('btnClaimGo').onclick = finishClaim;
  $('btnReview').onclick = openReview;
  $('btnHint').onclick = showHint;
  $('btnHintM').onclick = showHint;
  $('btnApp').onclick = () => SettingsUI.open();
  $('chkFlag').checked = AppSettings.get().flag;
  $('chkFlag').onchange = e => AppSettings.set({ flag: e.target.checked });
  AppSettings.onChange(st => { $('chkFlag').checked = st.flag; maybeAutoPlay(); });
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
  $('rvScan').onclick = scanMistakes;
  $('rvCopy').onclick = copyHand;
  $('rvClose').onclick = closeReview;
  $('dlgReview').addEventListener('cancel', e => { e.preventDefault(); closeReview(); });
  $('btnUndo').onclick = undo;
  $('btnReplay').onclick = replayDeal;
  $('btnHandUndo').onclick = undo;
  $('btnHandReplay').onclick = replayDeal;
  $('dblGo').onclick = humanDouble;
  $('dblSkip').onclick = () => { S.dblSel = new Set(); humanDouble(); };
  I18n.onChange = relang;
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
  $('btnGames').onclick = async () => { if (!(M.on || inProgress()) || await UI.confirm({ text: leaveText(), ok: t('c.leave') })) goHome(); };
  $('btnHandHome').onclick = () => goHome();
  guard = UI.backGuard({ win: window, inProgress: () => M.on || inProgress(), ask: () => UI.confirm({ text: leaveText(), ok: t('c.leave') }), leave: dest => location.replace(dest || './') });
  $('btnHandRoom').onclick = () => MPUI.show();
  $('dlgHand').addEventListener('cancel', e => e.preventDefault());
  $('btnNext').onclick = () => {
    if (M.on) { M.conn.send(S.gameOver ? { t: 'rematch' } : { t: 'next' }); return; }
    $('dlgHand').close();
    if (S.gameOver) newGame(); else startDeal();
  };
  $('dlgSettings').addEventListener('close', () => {
    if ($('dlgSettings').returnValue !== 'apply' || M.on) return;
    const f = $('formSettings');
    Object.assign(S.settings, {
      mode: f.mode.value === 'solo' ? 'solo' : 'team', kind: Object.hasOwn(KINDS, f.kind.value) ? f.kind.value : 'kingdoms', redeal2: f.redeal2.checked,
      levels: [null, f.level1.value, f.level2.value, f.level3.value],
      styles: NO_STYLES.map((d, i) => (i && Object.hasOwn(STYLES, f['style' + i].value) ? f['style' + i].value : d)),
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
    worker = new Worker('trex-worker.js');
    worker.onmessage = onEngineMessage;
    await call('init', (Math.random() * 4294967295) >>> 0);
  } catch (e) {
    $('main').hidden = true;
    S.fatal = String(e && e.message || e);
    $('fatal').innerHTML = `<p class="fatal">${t('c.engineFail', { err: S.fatal })}</p>`;
    return;
  }
  try {
    pworker = new Worker('trex-worker.js');
    pworker.onmessage = e => { const { id, error, r, list } = e.data, p = ppending.get(id); ppending.delete(id); if (p) (error ? p.reject(new Error(error)) : p.resolve({ r, list })); };
    await peng('init', [1]);
  } catch (e) { pworker = null; }
  loadSettings();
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
