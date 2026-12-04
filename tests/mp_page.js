'use strict';
// web/mp-page.js with fake browser globals: the message queue, repeated hand records, notices and the name ask.
const assert = require('assert');
const replaced = [];
const store = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
global.localStorage = store();
global.sessionStorage = store();
global.document = { hidden: false, documentElement: {}, body: { classList: { add() {} } }, addEventListener() {} };
global.location = { hostname: 'localhost', search: '', origin: 'http://localhost:8000', pathname: '/leekha.html', replace: u => replaced.push(u) };
global.WebSocket = function () {};
global.I18n = require('../web/i18n.js');
I18n.add(require('../web/text-common.js'));
let conn = null;
class FakeConn { constructor(o) { this.o = o; this.started = false; conn = this; } start() { this.started = true; } wake() {} send() { return true; } }
global.MP = { ...require('../web/mp.js'), Connection: FakeConn };
const asked = [];
global.MPUI = { askName: async n => { asked.push(n); return 'Ali'; }, init() {}, asks() {}, timer() {}, ended() {}, show() {}, lobby() {} };
global.UI = { iconNode: n => ({ icon: n }) };
const P = require('../web/mp-page.js');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const button = () => ({ dataset: {}, textContent: '', title: '', kids: null, replaceChildren(...n) { this.kids = n; }, onclick: null, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } });
function opts(M, log) {
  return {
    M, code: 'BCDFG', game: 'leekha', file: 'leekha.html', rules: [], roomButton: button(), setMsg: e => log.push(['msg', e]),
    lobby: m => log.push(['lobby', m.hand]), error: m => log.push(['error', m.k]), handOver: m => log.push(['handOver', m.record.n]),
    view: async V => { log.push(['view start', V.n, M.behind]); await sleep(5); log.push(['view end', V.n]); },
  };
}

test('right after creating a room the name is not asked; the room button opens the room', async () => {
  localStorage.setItem('mp-name', 'Ali');
  sessionStorage.setItem('mp-made', 'BCDFG');
  const M = P.state(), o = opts(M, []);
  assert.strictEqual(await P.start(o), true);
  assert.deepStrictEqual(asked, []);
  assert.ok(M.on && M.code === 'BCDFG' && conn.started);
  assert.strictEqual(sessionStorage.getItem('mp-made'), null, 'the flag is used once');
  assert.strictEqual(o.roomButton.dataset.tTitle, 'mp.room', 'the room button keeps its label across language changes');
  assert.strictEqual(o.roomButton.attrs['aria-label'], I18n.t('mp.room'));
  assert.deepStrictEqual(o.roomButton.kids, [{ icon: 'room' }], 'the room button shows the room icon');
  assert.strictEqual(conn.o.game, 'leekha');
});

test('messages are handled one at a time and in order, queued views are counted, a repeated record is dropped', async () => {
  const M = P.state(), log = [];
  await P.start(opts(M, log));
  const send = m => conn.o.onMessage(m);
  send({ t: 'view', V: { n: 1 } });
  send({ t: 'event', seat: 1, move: { play: 3 } });
  send({ t: 'view', V: { n: 2 } });
  send({ t: 'handOver', record: { n: 7 }, scores: [], over: null });
  send({ t: 'handOver', record: { n: 7 }, scores: [], over: null });
  await M.queue;
  assert.deepStrictEqual(log, [['view start', 1, 2], ['view end', 1], ['view start', 2, 1], ['view end', 2], ['handOver', 7]]);
  assert.deepStrictEqual(M.events, [{ t: 'event', seat: 1, move: { play: 3 } }], 'events wait for the view that includes them');
  assert.strictEqual(M.behind, 0);
});

test('notices isolate names, a page can take a notice itself, and errors reach the page', async () => {
  const M = P.state(), log = [];
  await P.start({ ...opts(M, log), notice: m => m.k === 'mp.thrown' });
  conn.o.onMessage({ t: 'notice', k: 'mp.back', p: { name: 'Badr' } });
  conn.o.onMessage({ t: 'notice', k: 'mp.thrown', p: {} });
  conn.o.onMessage({ t: 'error', k: 'mp.illegal', p: {} });
  await M.queue;
  assert.deepStrictEqual(log, [['msg', { k: 'mp.back', p: { name: '⁨Badr⁩' } }], ['error', 'mp.illegal']]);
  conn.o.onState('reconnecting');
  assert.deepStrictEqual(log[log.length - 1], ['msg', { k: 'mp.reconnecting' }]);
});

test('each opened connection is counted, so a page can resend a move that may have been lost', async () => {
  const M = P.state(), log = [];
  await P.start(opts(M, log));
  assert.strictEqual(M.opens, 0);
  conn.o.onState('open');
  conn.o.onState('reconnecting');
  conn.o.onState('open');
  assert.strictEqual(M.opens, 2);
});

test('the lobby sets the seat names and the host before the page sees it', async () => {
  const M = P.state(), log = [];
  await P.start(opts(M, log));
  const seats = ['Ali', 'Badr', null, null].map((name, i) => ({ name, bot: null, connected: true, host: i === 0 }));
  conn.o.onMessage({ t: 'lobby', seats, seated: true, host: true, hand: 2 });
  await M.queue;
  assert.strictEqual(I18n.seatName(1), '⁨Badr⁩');
  assert.strictEqual(I18n.seatName(0), I18n.t('c.seat0'));
  assert.ok(M.host && M.lobby.hand === 2);
  assert.deepStrictEqual(log, [['lobby', 2]]);
  I18n.setNames(null);
});

test('a new deal is known by its opening view, or by its number after a reconnect', async () => {
  const M = P.state(), log = [];
  const o = opts(M, log);
  o.view = () => {};
  await P.start(o);
  const lobby = hand => conn.o.onMessage({ t: 'lobby', seats: [], seated: true, host: false, hand });
  lobby(3);
  await M.queue;
  assert.strictEqual(P.newDeal(M, null, false), true, 'the first view after loading the page');
  assert.strictEqual(P.newDeal(M, {}, false), false, 'the same deal');
  assert.strictEqual(P.newDeal(M, {}, true), true, 'the next deal opens before its lobby arrives');
  lobby(4);
  await M.queue;
  assert.strictEqual(P.newDeal(M, {}, false), false, 'the lobby numbers the deal just opened');
  lobby(6); // a reconnect two deals later: the lobby comes first, then a view in the middle of that deal
  await M.queue;
  assert.strictEqual(P.newDeal(M, {}, false), true, 'a deal the page never saw open');
  assert.strictEqual(P.newDeal(M, {}, false), false);
});

test('a stuck animation holds the queue for capMs at most', async () => {
  P.capMs = 20;
  const t0 = Date.now();
  await P.capped(new Promise(() => {}));
  assert.ok(Date.now() - t0 < 1000);
  assert.strictEqual(await P.capped(Promise.resolve(5)), 5);
  P.capMs = 2500;
});

test('creating a room asks the name and opens the page for the room', async () => {
  MP.createRoom = async game => ({ code: game === 'leekha' ? 'KTBRM' : 'XXXXX' });
  const log = [];
  await P.create({ game: 'leekha', file: 'leekha.html', setMsg: e => log.push(e) });
  assert.strictEqual(sessionStorage.getItem('mp-made'), 'KTBRM');
  assert.strictEqual(replaced[replaced.length - 1], 'leekha.html?room=KTBRM');
  assert.deepStrictEqual(log, [{ k: 'mp.creating' }]);
  MP.createRoom = async () => ({ err: 'mp.tooFast' });
  await P.create({ game: 'leekha', file: 'leekha.html', setMsg: e => log.push(e) });
  assert.deepStrictEqual(log[log.length - 1], { k: 'mp.tooFast' });
});

test('from the picker: cancelling the name or a failed creation calls back instead of writing a message', async () => {
  const askName = MPUI.askName, calls = [];
  MPUI.askName = async () => null;
  await P.create({ game: 'tarneeb', file: 'tarneeb.html', setMsg: e => calls.push(['msg', e]), cancel: () => calls.push(['cancel']), fail: k => calls.push(['fail', k]) });
  assert.deepStrictEqual(calls, [['cancel']]);
  MPUI.askName = async () => 'Ali';
  MP.createRoom = async () => ({ err: 'mp.tooMany' });
  calls.length = 0;
  await P.create({ game: 'tarneeb', file: 'tarneeb.html', setMsg: e => calls.push(['msg', e]), cancel: () => calls.push(['cancel']), fail: k => calls.push(['fail', k]) });
  assert.deepStrictEqual(calls, [['msg', { k: 'mp.creating' }], ['fail', 'mp.tooMany']]);
  MPUI.askName = askName;
});

test('cancelling the name goes back to solo play', async () => {
  MPUI.askName = async () => null;
  localStorage.setItem('mp-name', '');
  const M = P.state();
  assert.strictEqual(await P.start(opts(M, [])), false);
  assert.strictEqual(replaced[replaced.length - 1], 'leekha.html');
  assert.strictEqual(M.conn, null);
});

test('bot names follow the room seat, in both languages', async () => {
  I18n.setNames(null);
  P.names({ seated: true, seats: [{ name: 'Ali', abs: 1 }, { name: null, abs: 2 }, { name: 'Lina', abs: 3 }, { name: null, abs: 0 }] });
  assert.strictEqual(I18n.seatName(1), 'Nada');
  assert.strictEqual(I18n.seatName(3), 'Sami');
  assert.strictEqual(I18n.seatName(2), '\u2068Lina\u2069');
  I18n.setLang('ar');
  assert.strictEqual(I18n.seatName(1), 'ندى');
  I18n.setLang('en');
  I18n.setNames(null);
});

test('botMark: a robot for an empty seat or an away person, nothing offline or for a connected person', async () => {
  global.UI.icon = n => `<svg data-i="${n}"></svg>`;
  const M = P.state();
  assert.strictEqual(P.botMark(M, 1), '', 'offline');
  M.on = true;
  M.lobby = { seats: [{ name: 'Ali', bot: null, connected: true, abs: 0 }, { name: null, bot: { level: 'hard', style: 0 }, connected: false, abs: 1 },
    { name: 'Li<na', bot: { level: 'normal', style: 0 }, connected: false, abs: 2 }, { name: 'Omar', bot: null, connected: true, abs: 3 }] };
  const empty = P.botMark(M, 1), away = P.botMark(M, 2);
  assert.ok(empty.includes('data-i="robot"') && empty.includes('title="' + I18n.t('c.bot') + '"'), empty);
  assert.ok(away.includes('data-i="robot"') && away.includes(I18n.t('c.botFor', { name: 'Lina' })) && !away.includes('<na'), away);
  assert.strictEqual(P.botMark(M, 3), '');
  assert.strictEqual(P.botMark(M, 0), '');
});

test('botLevels: each bot seat\'s level for Copy hand, human for a person, null offline', async () => {
  const M = P.state();
  assert.strictEqual(P.botLevels(M), null, 'offline');
  M.on = true;
  assert.strictEqual(P.botLevels(M), null, 'no lobby yet');
  M.lobby = { seats: [{ name: 'Ali', bot: null, connected: true, abs: 0 }, { name: null, bot: { level: 'hard', style: 0 }, connected: false, abs: 1 },
    { name: 'Lina', bot: { level: 'normal', style: 0 }, connected: false, abs: 2 }, { name: null, bot: { level: 'expert', style: 2 }, connected: false, abs: 3 }] };
  assert.deepStrictEqual(P.botLevels(M), ['hard', 'human', 'expert']);
});

test('showWait writes the reason into #mpWait and hides it for null', async () => {
  const box = { hidden: true, textContent: '' };
  global.document.getElementById = id => (id === 'mpWait' ? box : null);
  P.showWait('pass');
  assert.strictEqual(box.hidden, false);
  assert.strictEqual(box.textContent, I18n.t('mp.wait.pass'));
  P.showWait(null);
  assert.strictEqual(box.hidden, true);
});

(async () => {
  for (const [name, fn] of tests) { await fn(); console.log('ok:', name); }
  console.log('mp_page: all passed');
})().catch(e => { console.error(e); process.exit(1); });
