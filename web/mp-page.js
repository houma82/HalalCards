// Online play glue shared by the game pages: creating a room, joining it, the queue of server messages,
// capped animations and seat names. Browser only; tests/mp_page.js runs it with fake globals.
(function (root) {
  'use strict'; // i18n-ok
  const P = { capMs: 2500 };
  const store = () => root.localStorage;

  // M: the page's online state. Pages add their own fields through extra.
  P.state = extra => ({ on: false, code: null, conn: null, lobby: null, host: false, events: [], queue: Promise.resolve(),
    record: null, recordKey: '', turnKey: '', behind: 0, deal: null, opens: 0, ...extra });

  P.serverOpts = () => ({ fetch: (...a) => root.fetch(...a), server: root.MP.serverFor(root.location.hostname) });

  // An animation in a tab the browser stops drawing may never finish; the next server message must not wait on it.
  P.capped = p => Promise.race([p, new Promise(r => root.setTimeout(r, P.capMs))]);

  // Whether a view belongs to a deal the page has not drawn yet. The server sends a new deal's opening view before the
  // lobby that numbers it, but after a (re)connect the lobby comes first, so a page that missed a whole deal is caught by
  // the number. M.deal is null between an opening view and its lobby.
  P.newDeal = (M, old, opening) => {
    const hand = M.lobby ? M.lobby.hand : 0;
    if (!old) { M.deal = hand; return true; }
    if (opening) { M.deal = null; return true; }
    if (M.deal !== null && M.deal !== hand) { M.deal = hand; return true; }
    return false;
  };

  // Seat 0 is you only when you hold a seat; until then it is the seat you would take.
  // A computer seat is named by its room seat (abs), so all players see the same bot name.
  // i18n-keys: c.bot0 c.bot1 c.bot2 c.bot3 mp.wait.pass mp.wait.double mp.wait.next mp.wait.rematch mp.wait.hold
  P.names = m => root.I18n.setNames(m.seats.map((s, i) => (i === 0 && m.seated ? null : s.name !== null ? s.name : { bot: s.abs })));

  // A robot after a seat's name when the computer plays it: an empty seat, or a person who is away.
  // The level of each bot seat (seats 1 to 3, as Copy hand writes them); a person's seat reads human.
  P.botLevels = M => (M.on && M.lobby ? M.lobby.seats.slice(1).map(s => (s.name === null && s.bot ? s.bot.level : 'human')) : null);
  P.botMark = (M, s) => {
    const seat = M.on && M.lobby && M.lobby.seats[s];
    if (!seat || (seat.name !== null && (seat.connected || seat.bot === null))) return '';
    const I = root.I18n, title = seat.name === null ? I.t('c.bot') : I.t('c.botFor', { name: seat.name.replace(/[<>&"'`]/g, '') });
    return `<span class="bot-mark" title="${title.replace(/"/g, '')}" role="img" aria-label="${title.replace(/"/g, '')}">${root.UI.icon('robot')}</span>`;
  };

  // Why the game seems to stand still (a code from the server's view), on a line above the table's centre.
  let waitCode = null;
  P.showWait = code => {
    waitCode = code || null;
    const box = root.document.getElementById && root.document.getElementById('mpWait');
    if (!box) return;
    box.hidden = !waitCode;
    box.textContent = waitCode ? root.I18n.t('mp.wait.' + waitCode) : '';
  };
  P.relang = () => P.showWait(waitCode);

  // The picker's With friends: the page opens with ?friends=1 and creates the room. cancel and fail lead back to the picker.
  P.create = async o => {
    const nm = await root.MPUI.askName(root.MP.loadName(store()));
    if (!nm) { if (o.cancel) o.cancel(); return; }
    root.MP.saveName(store(), nm);
    o.setMsg({ k: 'mp.creating' });
    const r = await root.MP.createRoom(o.game, P.serverOpts());
    if (r.err) { if (o.fail) o.fail(r.err); else o.setMsg({ k: r.err }, true); return; }
    try { root.sessionStorage.setItem('mp-made', r.code); } catch (e) {} // i18n-ok
    root.location.replace(o.file + '?room=' + r.code); // i18n-ok
  };

  P.start = async o => {
    const { M, code } = o, MP = root.MP, MPUI = root.MPUI, back = () => root.location.replace(o.file);
    M.on = true;
    M.code = code;
    root.document.body.classList.add('online');
    if (root.UI) o.roomButton.replaceChildren(root.UI.iconNode('room'));
    o.roomButton.dataset.tTitle = 'mp.room'; o.roomButton.dataset.tAria = 'mp.room';
    o.roomButton.title = root.I18n.t('mp.room'); o.roomButton.setAttribute('aria-label', root.I18n.t('mp.room'));
    o.roomButton.onclick = () => MPUI.show();
    // Ask for the name only on a first visit to this room: not after creating it here, nor when this device holds a seat.
    const saved = MP.loadName(store());
    let made = false;
    try { made = root.sessionStorage.getItem('mp-made') === code; root.sessionStorage.removeItem('mp-made'); } catch (e) {} // i18n-ok
    const nm = saved && (made || MP.loadToken(store(), code)) ? saved : await MPUI.askName(saved);
    if (!nm) { back(); return false; }
    MP.saveName(store(), nm);
    const handle = async m => {
      if (m.t === 'lobby') { M.lobby = m; M.host = m.host; if (M.deal === null) M.deal = m.hand; P.names(m); return o.lobby(m); }
      if (m.t === 'event') { M.events.push(m); return; }
      if (m.t === 'view') { P.showWait(m.V.wait); return o.view(m.V); }
      if (m.t === 'handOver') {
        const key = JSON.stringify(m.record);
        if (key === M.recordKey) return; // sent again after a reconnect
        M.recordKey = key;
        return o.handOver(m);
      }
      if (m.t === 'asks') return MPUI.asks(m.list);
      if (m.t === 'notice') {
        if (!(o.notice && o.notice(m))) o.setMsg({ k: m.k, p: m.p.name !== undefined ? { name: root.I18n.isolate(m.p.name) } : {} });
        return;
      }
      if (m.t === 'error') return o.error(m);
    };
    M.conn = new MP.Connection({
      code, game: o.game, name: nm, ...P.serverOpts(), WebSocket: root.WebSocket, storage: store(),
      timers: { set: (ms, fn) => root.setTimeout(fn, ms), clear: id => root.clearTimeout(id), now: () => Date.now() },
      // Server messages are handled one at a time, so animations finish before the next view is drawn.
      onMessage: m => {
        if (m.t === 'view') M.behind++;
        M.queue = M.queue.then(() => handle(m)).catch(e => console.error('online', e)).finally(() => { if (m.t === 'view') M.behind--; });
      },
      onState: (st, k) => {
        if (st === 'reconnecting') o.setMsg({ k: 'mp.reconnecting' });
        if (st === 'open') { M.opens++; o.setMsg(''); } // a move sent just before a drop may be lost; pages resend by this count
        if (st === 'stopped' && k !== null) { MPUI.timer(0); MPUI.ended(k, back); }
      },
    });
    MPUI.init({ conn: M.conn, code, game: o.game, rules: o.rules, styleNames: o.styleNames, levels: o.levels, link: root.location.origin + root.location.pathname + '?room=' + code });
    MPUI.onLeave = back;
    root.document.addEventListener('visibilitychange', () => { if (!root.document.hidden) M.conn.wake(); });
    M.conn.start();
    return true;
  };

  root.MPPage = P;
  if (typeof module === 'object' && module.exports) module.exports = P;
})(typeof window !== 'undefined' ? window : globalThis);
