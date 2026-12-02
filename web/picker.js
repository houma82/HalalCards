// The game picker (index.html): loaded after the shared scripts, as the page's inline script was.
const t = I18n.t;
const $ = id => document.getElementById(id);
// A game asks solo or with friends, then opens in place, so Back from a game does not return here and bounce again.
let modeHref = '';
for (const a of document.querySelectorAll('a.game'))
  a.addEventListener('click', e => {
    e.preventDefault();
    modeHref = a.getAttribute('href');
    $('modeTitle').textContent = a.querySelector('h2').textContent;
    $('dlgMode').returnValue = '';
    $('dlgMode').showModal();
  });
$('dlgMode').addEventListener('close', () => {
  const v = $('dlgMode').returnValue;
  if (v === 'solo') location.replace(modeHref);
  else if (v === 'friends') location.replace(modeHref + '?friends=1'); // i18n-ok
});
function bannerSpace() {}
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
    SettingsUI.setInstall(installApp);
    let dismissed = false;
    try { dismissed = localStorage.getItem('leekha-install-dismissed') === '1'; } catch (err) {}
    if (!dismissed && $('banner').hidden)
      showBanner('pk.installOffline', 'c.install', installApp, 'c.notNow', () => {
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

// Join a room: the server says which game a code belongs to, and that game's page opens in online mode.
let joinKey = '';
const joinSay = k => { joinKey = k; $('joinMsg').textContent = k ? t(k) : ''; };
// A game page that could not create a room sends you back here with the reason.
{
  const err = new URLSearchParams(location.search).get('err');
  if (err) {
    if (['mp.offline', 'mp.tooMany', 'mp.update'].includes(err)) joinKey = err;
    history.replaceState(null, '', location.pathname);
  }
}
$('joinForm').addEventListener('submit', async e => {
  e.preventDefault();
  const code = MP.normCode($('joinCode').value);
  if (!code) return joinSay('mp.badCode');
  joinSay('');
  $('joinBtn').disabled = true;
  const r = await MP.lookup(code, { fetch: (...a) => fetch(...a), server: MP.serverFor(location.hostname) });
  $('joinBtn').disabled = false;
  if (r.err) return joinSay(r.err);
  if (!MP.ONLINE.includes(r.game)) return joinSay('mp.soon');
  location.replace(MP.GAMES[r.game] + '?room=' + code);
});

function relang() {
  if (joinKey) joinSay(joinKey);
  SettingsUI.relang();
  if (bannerArgs) showBanner(...bannerArgs);
}
$('btnApp').innerHTML = UI.icon('gear');
$('btnApp').addEventListener('click', () => SettingsUI.open());
I18n.onChange = relang;
I18n.init();
relang();
setupPwa();
