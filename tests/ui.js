// web/ui.js on its own: the Back guard with a fake window, chip markup and icons.
const UI = require('../web/ui.js');
let fails = 0; const ok = (c, n) => { if (!c) { fails++; console.log('FAIL', n); } };
function fakeWin() {
  const w = { pushes: 0, handlers: [], history: { pushState() { w.pushes++; }, back() { w.pop(); } },
    addEventListener(t, f) { if (t === 'popstate') w.handlers.push(f); }, pop() { w.handlers.forEach(f => f({})); } };
  return w;
}
const ticks = async n => { for (let i = 0; i < n; i++) await 0; };
(async () => {
  { const w = fakeWin(); let left = 0;
    UI.backGuard({ win: w, inProgress: () => false, ask: async () => true, leave: () => left++ });
    ok(w.pushes === 1, 'one entry pushed'); w.pop(); await ticks(2); ok(left === 1, 'no game: Back leaves at once'); }
  { const w = fakeWin(); let left = 0, asked = 0, answer;
    UI.backGuard({ win: w, inProgress: () => true, ask: () => { asked++; return new Promise(r => { answer = r; }); }, leave: () => left++ });
    w.pop(); w.pop(); await ticks(2);
    ok(asked === 1, 'a second Back while asking is ignored');
    ok(w.pushes === 3, 'every Back puts the entry back at once, so a quick second Back stays on the page');
    answer(false); await ticks(4);
    ok(left === 0 && w.pushes === 3, 'cancel stays');
    w.pop(); await ticks(2); answer(true); await ticks(4);
    ok(left === 1, 'confirm leaves'); }
  { // Leaving must not leave the game page behind the picker in history (Back would reopen it).
    // A history model: entries in a stack; pushState adds, back() pops and fires popstate, replace swaps the top.
    const mk = () => { const w = { stack: ['game'], handlers: [], asks: [],
      history: { pushState() { w.stack.push('guard'); }, back() { w.stack.pop(); w.handlers.forEach(f => f({})); } },
      addEventListener(t, f) { if (t === 'popstate') w.handlers.push(f); },
      pop() { w.stack.pop(); w.handlers.forEach(f => f({})); } };
      w.replace = dest => { w.stack[w.stack.length - 1] = dest; }; return w; };
    { const w = mk();
      const g = UI.backGuard({ win: w, inProgress: () => true, ask: async () => true, leave: d => w.replace(d || 'picker') });
      g.leaveNow();
      ok(w.stack.join() === 'picker', 'the home button replaces the game page, nothing left behind: ' + w.stack.join()); }
    { const w = mk();
      const g = UI.backGuard({ win: w, inProgress: () => true, ask: async () => true, leave: d => w.replace(d || 'picker') });
      g.leaveNow('picker?err=x');
      ok(w.stack.join() === 'picker?err=x', 'leaveNow passes its target on'); }
    { const w = mk();
      UI.backGuard({ win: w, inProgress: () => true, ask: async () => true, leave: d => w.replace(d || 'picker') });
      w.pop(); await ticks(6);
      ok(w.stack.join() === 'picker', 'Back then Leave leaves nothing behind: ' + w.stack.join()); }
    { const w = mk();
      UI.backGuard({ win: w, inProgress: () => true, ask: async () => { throw new Error('showModal'); }, leave: d => w.replace(d || 'picker') });
      w.pop(); await ticks(6);
      let asked = 0;
      w.pop(); await ticks(6);
      ok(w.stack.length === 2, 'a failed ask does not leave'); }
    { let n = 0; const w = mk();
      UI.backGuard({ win: w, inProgress: () => true, ask: async () => { n++; if (n === 1) throw new Error('x'); return false; }, leave: () => {} });
      w.pop(); await ticks(6); w.pop(); await ticks(6);
      ok(n === 2, 'after a failed ask, the next Back asks again'); }
  }
  ok(UI.chip(36, 'blue 12') === '<span class="cc s2" role="img" aria-label="blue 12" dir="ltr">12</span>', 'chip markup');
  ok(UI.chip(12, 'green 1').endsWith('>1</span>'), 'ace shows 1');
  ok(UI.chip(36, '<b>"x"</b>').includes('aria-label="&lt;b&gt;&quot;x&quot;&lt;/b&gt;"'), 'labels are escaped');
  ok(UI.dot(3, 'red') === '<span class="dot s3" role="img" aria-label="red"></span>', 'dot markup');
  for (const n of ['home', 'gear', 'restart', 'stats', 'bulb', 'info', 'room', 'robot', 'rules'])
    ok(/^<svg[^>]*viewBox="0 0 24 24"[^>]*aria-hidden="true"/.test(UI.icon(n)) && UI.icon(n).includes('currentColor'), 'icon ' + n);
  ok(UI.icon('nope') === '', 'unknown icon is empty');
  { // Escape closes an open style popover only, so a dialog around it stays open.
    const el = () => ({ attrs: {}, kids: [], on: {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
      append(...k) { this.kids.push(...k); }, after(p) { this.next = p; }, contains: x => false,
      addEventListener(t, f) { this.on[t] = f; }, set textContent(v) { this.kids = []; } });
    const docOn = [];
    globalThis.document = { createElement: el, addEventListener: (t, f, capture) => docOn.push({ t, f, capture }) };
    const btn = el();
    UI.stylePopover(btn, [{ name: 'Steady', desc: 'x' }]);
    const pop = btn.next;
    btn.on.click({ preventDefault() {} });
    ok(!pop.hidden, 'a tap opens the popover');
    const key = docOn.find(h => h.t === 'keydown');
    ok(key && key.capture === true, 'Escape is caught before the dialog sees it');
    let prevented = 0, stopped = 0;
    key.f({ key: 'Escape', preventDefault: () => prevented++, stopPropagation: () => stopped++ });
    ok(pop.hidden && prevented === 1 && stopped === 1, 'Escape closes the popover and goes no further');
    key.f({ key: 'Escape', preventDefault: () => prevented++, stopPropagation: () => stopped++ });
    ok(prevented === 1 && stopped === 1, 'with the popover closed, Escape reaches the dialog');
    delete globalThis.document; }
  if (fails) { console.log(`ui: ${fails} failed`); process.exit(1); }
  console.log('ui: all passed');
})();
