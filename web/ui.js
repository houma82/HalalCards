// Small UI helpers shared by the picker and the game pages: header icons, a confirm dialog, the Back
// guard, card chips and the bot style popover. No game rules. Also loaded by the Node tests.
// i18n-keys: c.cancel
(function (root) {
  const UI = {};
  const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '1'];
  const t = (k, p) => (root.I18n ? root.I18n.t(k, p) : k);

  const PATHS = {
    home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
    gear: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="7"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
    restart: '<path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/>',
    stats: '<path d="M5 20v-8M12 20V5M19 20v-11"/>',
    bulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
    robot: '<rect x="5" y="8" width="14" height="11" rx="2"/><path d="M12 8V5M9 13v1M15 13v1M10 17h4M3 12v3M21 12v3"/><circle cx="12" cy="4" r="1"/>',
    rules: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 12h7M9 16h5"/>',
    room: '<circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M15 14.5c3 0 6 2 6 5.5"/>',
  };
  UI.icon = name => (Object.hasOwn(PATHS, name)
    ? `<svg class="icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`
    : '');
  // The same icon as a node, for code that never builds HTML from strings (mp-page.js).
  UI.iconNode = name => {
    const doc = root.document, svg = UI.icon(name).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
    return svg ? doc.importNode(new root.DOMParser().parseFromString(svg, 'image/svg+xml').documentElement, true) : doc.createTextNode('');
  };

  UI.chip = (c, label) => `<span class="cc s${Math.floor(c / 13)}" role="img" aria-label="${esc(label)}" dir="ltr">${RANKS[c % 13]}</span>`;
  UI.dot = (s, label) => `<span class="dot s${s}" role="img" aria-label="${esc(label)}"></span>`;

  // One shared dialog; callers pass plain text, never markup.
  let dlg = null;
  UI.confirm = ({ title, text, ok }) => new Promise(resolve => {
    const doc = root.document;
    if (!dlg) {
      dlg = doc.createElement('dialog');
      dlg.id = 'dlgConfirm';
      const form = doc.createElement('form');
      form.method = 'dialog';
      const h = doc.createElement('h3'), p = doc.createElement('p'), row = doc.createElement('div');
      row.className = 'btns';
      const no = doc.createElement('button'), yes = doc.createElement('button');
      no.value = 'cancel'; yes.value = 'ok'; yes.className = 'primary';
      row.append(no, yes);
      form.append(h, p, row);
      dlg.append(form);
      doc.body.append(dlg);
    }
    const [h, p] = dlg.querySelectorAll('h3, p'), [no, yes] = dlg.querySelectorAll('button');
    h.textContent = title || ''; h.hidden = !title;
    p.textContent = text || '';
    no.textContent = t('c.cancel');
    yes.textContent = ok || 'OK'; // i18n-ok
    dlg.returnValue = '';
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    dlg.showModal();
    yes.focus();
  });

  // Back from a game page: one extra history entry catches it, then ask before leaving a game in progress.
  // Leaving goes through leaveNow, which first steps back off the guard entry, so the picker replaces the
  // game page itself; replacing the guard entry would leave the game page behind it, and Back would reopen it.
  UI.backGuard = ({ win, inProgress, ask, leave }) => {
    let asking = false, leaving = null;
    const leaveNow = dest => { leaving = { dest }; win.history.back(); };
    win.history.pushState({ guard: 1 }, '');
    win.addEventListener('popstate', async () => {
      if (leaving) { leave(leaving.dest); return; }
      if (!inProgress()) { leave(); return; }
      win.history.pushState({ guard: 1 }, ''); // at once, so a second quick Back lands here again
      if (asking) return;
      asking = true;
      let yes = false;
      try { yes = await ask(); } catch (e) { yes = false; } finally { asking = false; }
      if (yes) leaveNow();
    });
    return { leaveNow };
  };

  // The bot styles, explained on hover (mouse) or a tap on the info button.
  UI.stylePopover = (button, items) => {
    const doc = root.document;
    const pop = doc.createElement('div');
    pop.className = 'style-pop';
    pop.hidden = true;
    pop.setAttribute('role', 'tooltip');
    const fill = list => {
      pop.textContent = '';
      for (const it of list) {
        const b = doc.createElement('b'), d = doc.createElement('div');
        b.textContent = it.name; d.textContent = it.desc;
        pop.append(b, d);
      }
    };
    fill(items);
    button.after(pop);
    button.setAttribute('aria-expanded', 'false');
    const show = on => { pop.hidden = !on; button.setAttribute('aria-expanded', on ? 'true' : 'false'); };
    let sticky = false;
    button.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') show(true); });
    button.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && !sticky) show(false); });
    button.addEventListener('click', e => { e.preventDefault(); sticky = pop.hidden || !sticky; show(sticky); });
    // Caught first and stopped, so Escape inside a dialog closes the popover and leaves the dialog open.
    doc.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || pop.hidden) return;
      e.preventDefault(); e.stopPropagation();
      sticky = false; show(false);
    }, true);
    doc.addEventListener('click', e => { if (!pop.hidden && e.target !== button && !button.contains(e.target) && !pop.contains(e.target)) { sticky = false; show(false); } });
    return { update: fill, close: () => { sticky = false; show(false); } };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = UI;
  else root.UI = UI;
})(typeof window !== 'undefined' ? window : globalThis);
