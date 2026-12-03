// Online play: the dialogs every game page shares. Built with createElement and textContent only, so no
// text from other players can ever become markup.
(function (root) {
  'use strict'; // i18n-ok
  const t = (k, p) => root.I18n.t(k, p);
  const STYLE_NAMES = ['c.style.steady.name', 'c.style.bold.name', 'c.style.cautious.name', 'c.style.backer.name', 'c.style.spoiler.name']; // engine style ids 0 to 4; a page may pass its own
  // i18n-keys: c.style.steady.name c.style.bold.name c.style.cautious.name c.style.backer.name c.style.spoiler.name c.easy c.normal c.hard mp.pos0 mp.pos1 mp.pos2 mp.pos3 mp.ready mp.notReadyBtn mp.kick
  const el = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'text') e.textContent = v;
      else if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
      else if (k in e) e[k] = v;
      else e.setAttribute(k, v);
    }
    for (const kid of kids) if (kid) e.append(kid);
    return e;
  };
  const button = (key, fn, primary, params) => el('button', { type: 'button', className: 'btn' + (primary ? ' primary' : ''), text: t(key, params), on: { click: fn } });
  const dialog = () => { const d = el('dialog', { className: 'mp-dlg' }); document.body.append(d); return d; };
  const select = (opts, value, onChange) => {
    const s = el('select', { on: { change: () => onChange(s.selectedIndex) } });
    opts.forEach(([v, label], i) => { s.append(el('option', { value: String(i), text: label })); if (v === value) s.selectedIndex = i; });
    return s;
  };

  const U = { conn: null, code: '', link: '', rules: [], styleNames: STYLE_NAMES, lobbyMsg: null, asked: [], userOpened: false, endKey: undefined, onLeave: () => {} };
  let dRoom = null, dAsks = null, dEnd = null, dName = null, tick = null;

  U.askName = initial => new Promise(resolve => {
    if (!dName) dName = dialog();
    const input = el('input', { maxLength: 16, value: initial || '', autocomplete: 'nickname', className: 'mp-name' });
    const msg = el('p', { className: 'hint' });
    const done = v => { dName.close(); resolve(v); };
    const ok = () => { const n = root.MP.cleanName(input.value); if (!n) { msg.textContent = t('mp.badName'); return; } done(n); };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    dName.replaceChildren(el('h3', { text: t('mp.yourName') }), input, el('p', { className: 'hint', text: t('mp.nameNote') }), msg,
      el('div', { className: 'dlg-actions' }, button('c.cancel', () => done(null)), button('mp.continue', ok, true)));
    dName.oncancel = e => { e.preventDefault(); done(null); };
    dName.showModal();
    input.focus();
  });

  U.init = o => { Object.assign(U, o); if (!Array.isArray(U.styleNames)) U.styleNames = STYLE_NAMES; if (!dRoom) { dRoom = dialog(); dRoom.addEventListener('close', () => { U.userOpened = false; }); } };

  function drawRoom() {
    const m = U.lobbyMsg;
    if (!m || !dRoom) return;
    const lobby = m.phase === 'lobby', host = m.host && lobby;
    const parts = [el('h3', { text: t('mp.roomTitle', { code: U.code }) })];
    if (lobby) {
      const link = el('input', { value: U.link, readOnly: true, className: 'mp-link', dir: 'ltr' });
      const copy = button('mp.copyLink', async () => {
        try { await navigator.clipboard.writeText(U.link); copy.textContent = t('c.copied'); } catch (e) { link.select(); }
      });
      const row = el('div', { className: 'row mp-share' }, link, copy); // i18n-ok: class names
      if (navigator.share) row.append(button('mp.share', () => navigator.share({ url: U.link }).catch(() => {})));
      parts.push(el('p', { className: 'hint', text: t('mp.shareNote') }), row);
    }
    if (m.waiting) parts.push(el('p', { className: 'mp-wait', text: t('mp.waitHost') }));
    // Seats, in the page's order: bottom, right, across, left.
    const list = el('div', { className: 'mp-seats' });
    const mine = i => i === 0 && m.seated;
    m.seats.forEach((s, i) => {
      const who = el('span', { className: 'mp-who' });
      if (s.name !== null) {
        who.append(el('b', { text: mine(i) ? t('mp.you') : s.name }));
        if (s.host) who.append(' ', el('span', { className: 'chip', text: t('mp.hostTag') }));
        if (lobby && s.ready) who.append(' ', el('span', { className: 'chip ready', text: t('mp.readyTag') })); // i18n-ok: class names
        if (!s.connected) who.append(' ', el('span', { className: 'chip away', text: t('mp.awayTag') })); // i18n-ok: class names
        if (s.bot) who.append(' ', robot(t('c.botFor', { name: s.name })));
      } else {
        who.append(robot(t('c.bot')), ' ', el('b', { text: t('c.bot' + s.abs) }), ' ');
        if (host) {
          const b = m.bots[i];
          const levels = U.levels || root.MP.BASE_LEVELS;
          who.append(select(levels.map(l => [l, t('c.' + l)]), b.level, k => setup({ bot: [i, { level: levels[k], style: b.style }] })),
            select(U.styleNames.map((k, id) => [id, t(k)]), b.style, k => setup({ bot: [i, { level: b.level, style: k }] })));
        } else {
          const b = s.bot || m.bots[i];
          who.append(t('mp.botDesc', { level: t('c.' + b.level), style: t(U.styleNames[b.style]) }));
        }
      }
      const row = el('div', { className: 'mp-seat' }, el('span', { className: 'mp-pos', text: t('mp.pos' + i) }), who);
      if (lobby && s.name === null && !m.waiting) row.append(button('mp.sitHere', () => U.conn.send({ t: 'sit', seat: i })));
      if (lobby && mine(i) && !s.host) {
        row.append(button(s.ready ? 'mp.notReadyBtn' : 'mp.ready', () => U.conn.send({ t: 'ready', on: !s.ready }), !s.ready));
      }
      if (m.host && s.name !== null && !mine(i) && !s.host && s.id !== null) row.append(kickButton(s.id, s.name));
      list.append(row);
    });
    parts.push(list);
    // People in the room without a seat, including those asking to come back after a kick.
    const people = m.people || [];
    if (people.length) {
      const box = el('div', { className: 'mp-people' }, el('p', { className: 'hint', text: t('mp.people') }));
      for (const p of people) {
        const row = el('div', { className: 'mp-seat' }, el('span', { className: 'mp-who' }, el('b', { text: p.name })));
        if (p.waiting) row.firstChild.append(' ', el('span', { className: 'chip away', text: t('mp.waitingTag') })); // i18n-ok: class names
        if (m.host && m.seated) row.append(kickButton(p.id, p.name)); // a host without a seat could be any of these rows
        box.append(row);
      }
      parts.push(box);
    }
    // Rules and the timer: the host changes them, everyone else reads them.
    const rules = el('fieldset', {}, el('legend', { text: t('c.rules') }));
    for (const f of U.rules) {
      const v = Object.hasOwn(m.rules, f.rule) ? m.rules[f.rule] : f.options[0][0];
      const opt = f.options.find(o => o[0] === v) || f.options[0];
      rules.append(el('div', { className: 'row' }, el('span', { text: t(f.label) }),
        host ? select(f.options.map(([val, k]) => [val, t(k)]), v, k => setup({ rule: [f.rule, f.options[k][0]] })) : el('b', { text: t(opt[1]) })));
    }
    const timers = root.MP.TIMERS.map(s => [s, s ? t('mp.seconds', { n: s }) : t('mp.timerOff')]);
    rules.append(el('div', { className: 'row' }, el('span', { text: t('mp.timer') }),
      host ? select(timers, m.timer, k => setup({ timer: root.MP.TIMERS[k] })) : el('b', { text: timers.find(x => x[0] === m.timer)[1] })));
    parts.push(rules);
    const acts = el('div', { className: 'dlg-actions' });
    acts.append(button('mp.leave', () => { U.conn.leave(); U.onLeave(); }));
    if (lobby && m.seated) acts.append(button('mp.stand', () => U.conn.send({ t: 'stand' })));
    if (host) {
      const start = button('mp.start', () => U.conn.send({ t: 'start' }), true);
      const two = m.seats.filter(x => x.name !== null).length >= 2;
      const ready = m.seats.every(x => x.name === null || x.host || !x.connected || x.ready);
      start.disabled = !m.seated || !two || !ready;
      acts.append(start);
      parts.push(el('p', { className: 'hint', text: t(!m.seated ? 'mp.sitFirst' : !two ? 'mp.needTwo' : !ready ? 'mp.waitReady' : 'mp.startNote') }));
    }
    if (!lobby) acts.append(button('c.close', () => dRoom.close(), true));
    parts.push(acts);
    dRoom.replaceChildren(...parts);
    dRoom.oncancel = e => { if (lobby) e.preventDefault(); };
  }
  function robot(title) {
    const s = el('span', { className: 'bot-mark', title, role: 'img', 'aria-label': title });
    if (root.UI) s.append(root.UI.iconNode('robot'));
    return s;
  }
  function kickButton(id, name) {
    return button('mp.kick', async () => {
      const ok = await root.UI.confirm({ text: t('mp.kickAsk', { name: root.I18n.isolate(name) }), ok: t('mp.kick') });
      if (ok) U.conn.send({ t: 'kick', id });
    });
  }
  // The host's changes go out whole: the server keeps the last setup.
  function setup(ch) {
    const m = U.lobbyMsg, rules = { ...m.rules }, bots = m.seats.map((s, i) => (s.name === null ? { ...m.bots[i] } : null));
    let timer = m.timer;
    if (ch.rule) rules[ch.rule[0]] = ch.rule[1];
    if (ch.bot) bots[ch.bot[0]] = ch.bot[1];
    if (ch.timer !== undefined) timer = ch.timer;
    U.conn.send({ t: 'setup', rules, bots, timer });
  }

  U.lobby = m => {
    U.lobbyMsg = m;
    drawRoom();
    const want = m.phase === 'lobby' || m.waiting || U.userOpened;
    if (want && !dRoom.open && !(dEnd && dEnd.open)) dRoom.showModal();
    if (!want && dRoom.open) dRoom.close();
  };
  U.show = () => { if (!U.lobbyMsg) return; U.userOpened = true; drawRoom(); if (!dRoom.open) dRoom.showModal(); };

  U.asks = list => {
    U.asked = list;
    if (!dAsks) dAsks = dialog();
    if (!list.length) { if (dAsks.open) dAsks.close(); return; }
    dAsks.replaceChildren(...list.map(a => el('div', { className: 'mp-ask' }, el('p', { text: t('mp.asks', { name: root.I18n.isolate(a.name) }) }),
      el('div', { className: 'dlg-actions' }, button('mp.decline', () => U.conn.send({ t: 'refuse', id: a.id })),
        ...a.seats.map(s => button('mp.acceptAt', () => U.conn.send({ t: 'admit', id: a.id, seat: s }), true, { pos: t('mp.pos' + s) }))))));
    dAsks.oncancel = e => e.preventDefault();
    if (!dAsks.open) dAsks.showModal();
  };

  U.timer = seconds => {
    const box = document.getElementById('mpTimer');
    if (tick) { clearInterval(tick); tick = null; }
    if (!box) return;
    if (!seconds) { box.hidden = true; return; }
    const end = Date.now() + seconds * 1000;
    const draw = () => {
      const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      box.textContent = t('mp.timeLeft', { n: left });
      box.classList.toggle('low', left <= 10);
      if (!left && tick) { clearInterval(tick); tick = null; }
    };
    box.hidden = false;
    draw();
    tick = setInterval(draw, 250);
  };

  U.ended = (key, onBack) => {
    U.endKey = key;
    U.onBack = onBack;
    for (const d of [dRoom, dAsks, dName]) if (d && d.open) d.close();
    if (!dEnd) dEnd = dialog();
    dEnd.replaceChildren(el('p', { text: t(key || 'mp.gone') }), el('div', { className: 'dlg-actions' }, button('mp.backSolo', () => onBack(), true)));
    dEnd.oncancel = e => e.preventDefault();
    if (!dEnd.open) dEnd.showModal();
  };

  U.relang = () => {
    drawRoom();
    if (U.asked.length) U.asks(U.asked);
    if (dEnd && dEnd.open) U.ended(U.endKey, U.onBack);
  };

  root.MPUI = U;
})(this);
