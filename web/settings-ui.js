// The app settings panel, shared by the picker and the four game pages: language, sound and play options,
// and Install app when the browser offers it. Built with createElement and textContent only.
// i18n-keys: c.speed.slow c.speed.normal c.speed.fast c.speed.off
(function (root) {
  const doc = root.document, t = k => root.I18n.t(k);
  let dlg = null, install = null;
  const el = (tag, props, ...kids) => { const e = doc.createElement(tag); Object.assign(e, props || {}); e.append(...kids); return e; };
  const check = (key, label, desc) => {
    const box = el('input', { type: 'checkbox', checked: !!root.AppSettings.get()[key] });
    box.addEventListener('change', () => root.AppSettings.set({ [key]: box.checked }));
    const lab = el('label', { className: 'opt' }, box, el('span', { textContent: t(label) }));
    if (desc) lab.append(el('small', { textContent: t(desc) }));
    return lab;
  };
  function build() {
    if (!dlg) { dlg = el('dialog', { id: 'dlgApp' }); doc.body.append(dlg); }
    const st = root.AppSettings.get();
    const form = el('form', { method: 'dialog' }, el('h3', { textContent: t('c.appSettings') }));
    // Each language is named in its own script, so either can be found whatever the page shows.
    const langs = el('div', { className: 'row lang-row' }); // i18n-ok: class names
    for (const [code, name] of [['en', 'English'], ['ar', 'العربية']]) { // i18n-ok: each language's own name
      const b = el('button', { type: 'button', className: 'btn', textContent: name, lang: code });
      b.setAttribute('aria-pressed', root.I18n.lang() === code ? 'true' : 'false');
      b.addEventListener('click', () => { if (root.I18n.lang() !== code) { root.I18n.setLang(code); build(); } });
      langs.append(b);
    }
    form.append(el('fieldset', {}, el('legend', { textContent: t('c.language') }), langs));
    const vol = el('input', { type: 'range', min: '0', max: '10', step: '1', value: String(Math.round(st.volume * 10)), disabled: !st.sound });
    vol.setAttribute('aria-label', t('c.volume'));
    vol.addEventListener('change', () => { root.AppSettings.set({ volume: Number(vol.value) / 10 }); if (root.Sound) root.Sound.play('card'); });
    const sound = check('sound', 'c.sounds');
    sound.querySelector('input').addEventListener('change', e => { vol.disabled = !e.target.checked; });
    form.append(el('fieldset', {}, el('legend', { textContent: t('c.soundGroup') }), sound,
      el('div', { className: 'row' }, el('span', { textContent: t('c.volume') }), vol)));
    const speed = el('select', {});
    for (const k of root.AppSettings.SPEEDS) speed.append(el('option', { value: k, textContent: t('c.speed.' + k) }));
    speed.value = st.speed;
    speed.setAttribute('aria-label', t('c.animSpeed'));
    speed.addEventListener('change', () => root.AppSettings.set({ speed: speed.value }));
    form.append(el('fieldset', {}, el('legend', { textContent: t('c.playGroup') }),
      el('div', { className: 'row' }, el('span', { textContent: t('c.animSpeed') }), speed),
      check('autoForced', 'c.autoForced', 'c.autoForcedDesc'),
      check('autoEquiv', 'c.autoEquiv', 'c.autoEquivDesc'),
      check('claimEnd', 'c.claimEnd', 'c.claimEndDesc'),
      check('flag', 'c.flagMistakes'),
      check('stopAtPoints', 'c.stopAtPoints', 'c.stopAtPointsDesc')));
    const actions = el('div', { className: 'dlg-actions' });
    if (install) {
      const b = el('button', { type: 'button', className: 'btn', textContent: t('c.installApp') });
      b.addEventListener('click', () => { const fn = install; dlg.close(); fn(); });
      actions.append(b);
    }
    actions.append(el('button', { className: 'btn primary', value: 'close', textContent: t('c.close') })); // i18n-ok: class names
    form.append(actions);
    dlg.replaceChildren(form);
  }
  root.SettingsUI = {
    open() { build(); if (!dlg.open) dlg.showModal(); },
    relang() { if (dlg && dlg.open) build(); },
    setInstall(fn) { install = typeof fn === 'function' ? fn : null; if (dlg && dlg.open) build(); },
  };
})(window);
