// Arabic interface: the I18n module, the text tables and the page sources. Exits non-zero on failure.
const fs = require('fs');
const path = require('path');
let fails = 0;
const ok = (cond, name) => { if (!cond) { fails++; console.log('FAIL', name); } };
const WEB = path.join(__dirname, '..', 'web');

// A fake localStorage so the module can be tested in Node.
function fakeStorage(init = {}, broken = false) {
  const m = { ...init };
  return {
    getItem: k => { if (broken) throw new Error('blocked'); return k in m ? m[k] : null; },
    setItem: (k, v) => { if (broken) throw new Error('blocked'); m[k] = String(v); },
    m,
  };
}
function freshI18n(storage) {
  global.localStorage = storage;
  delete require.cache[require.resolve('../web/i18n.js')];
  return require('../web/i18n.js');
}

// Module behaviour
{
  let I = freshI18n(fakeStorage({ 'app-lang': 'fr' }));
  I.init();
  ok(I.lang() === 'en', 'unknown stored language reads as English');
  I = freshI18n(fakeStorage({}, true));
  I.init();
  ok(I.lang() === 'en', 'blocked storage reads as English');
  I.setLang('ar');
  ok(I.lang() === 'ar', 'blocked storage still switches for the session');

  const st = fakeStorage();
  I = freshI18n(st);
  I.init();
  const dups = I.add({ 'x.hello': { en: 'Hello {name}', ar: 'مرحبا {name}' }, 'x.onlyEn': { en: 'Only English', ar: '' },
    'x.score': { en: 'Score {v}', ar: 'النقاط {v}' },
    'x.tricks': { en: { one: '{n} trick', other: '{n} tricks' }, ar: { zero: '{n} أكل', one: 'أكل واحد', two: 'أكلان', few: '{n} أكلات', many: '{n} أكلًا', other: '{n} أكل' } },
    'x.took': { en: '{who} took it', ar: '{who} أخذه' }, 'x.took.f': { en: '{who} took it', ar: '{who} أخذته' },
    'x.took.you': { en: 'You took it', ar: 'أنت أخذته' },
    'x.tookN': { en: { one: '{who} took {n} trick', other: '{who} took {n} tricks' }, ar: { two: '{who} أخذ أكلين', other: '{who} أخذ {n} أكل' } },
    'x.tookN.f': { en: { one: '{who} took {n} trick', other: '{who} took {n} tricks' }, ar: { two: '{who} أخذت أكلين', other: '{who} أخذت {n} أكل' } } });
  ok(dups.length === 0, 'no duplicates on first add');
  ok(I.add({ 'x.hello': { en: 'a', ar: 'b' } }).includes('x.hello'), 'duplicate key reported');
  ok(I.t('x.hello', { name: 'A' }) === 'Hello A', 'duplicate does not replace the first text');
  I.add({ 'c.seat0': { en: 'You', ar: 'أنت' }, 'c.seat1': { en: 'Rami', ar: 'رامي' }, 'c.seat2': { en: 'Nada', ar: 'ندى' }, 'c.seat3': { en: 'Ziad', ar: 'زياد' } });
  ok(I.t('x.hello', { name: 'Ali' }) === 'Hello Ali', 'English value filled');
  ok(I.t('x.missing') === 'x.missing', 'missing key returns itself');
  ok(I.t('x.hello') === 'Hello {name}', 'missing value left visible');
  ok(I.t('x.score', { v: -4 }) === 'Score -4', 'numbers not isolated in English');
  ok(I.tn('x.tricks', 1) === '1 trick' && I.tn('x.tricks', 3) === '3 tricks', 'English plurals');
  ok(I.tSeat('x.took', 0) === 'You took it', 'seat form for you');
  ok(I.tSeat('x.took', 1) === 'Rami took it', 'seat falls back to the base key');
  ok(I.tSeat('x.tookN', 1, { n: 1 }) === 'Rami took 1 trick' && I.tSeat('x.tookN', 3, { n: 4 }) === 'Ziad took 4 tricks', 'seat form with a plural');
  I.setLang('ar');
  ok(st.m['app-lang'] === 'ar', 'choice saved');
  ok(I.t('x.onlyEn') === 'Only English', 'missing Arabic falls back to English');
  ok(I.t('x.score', { v: -4 }) === 'النقاط \u2066-4\u2069', 'numbers isolated in Arabic');
  ok(I.t('x.hello', { name: 'رامي' }) === 'مرحبا رامي', 'Arabic words not isolated');
  ok(I.t('x.score', { v: '≈-4' }) === 'النقاط \u2066≈-4\u2069' && I.t('x.score', { v: '≈+12' }) === 'النقاط \u2066≈+12\u2069', 'estimates with a sign isolated');
  ok(I.tn('x.tricks', 2) === 'أكلان' && I.tn('x.tricks', 5) === '\u20665\u2069 أكلات', 'Arabic plurals');
  ok(I.tSeat('x.took', 2) === 'ندى أخذته', 'feminine form for Nada');
  ok(I.tSeat('x.took', 3) === 'زياد أخذه', 'masculine base form for Ziad');
  ok(I.tSeat('x.tookN', 2, { n: 2 }) === 'ندى أخذت أكلين', 'feminine form with an Arabic plural');
  I.add({ 'c.bot0': { en: 'Sami', ar: 'سامي' }, 'c.bot1': { en: 'Rami', ar: 'رامي' }, 'c.bot2': { en: 'Nada', ar: 'ندى' }, 'c.bot3': { en: 'Ziad', ar: 'زياد' } });
  I.setNames([null, { bot: 2 }, 'Ali', { bot: 0 }]);
  ok(I.seatName(1) === 'ندى' && I.tSeat('x.took', 1) === 'ندى أخذته', 'a bot entry uses its room seat name and form');
  ok(I.tSeat('x.took', 3) === 'سامي أخذه', 'a bot at room seat 0 is Sami, masculine');
  ok(I.tSeat('x.took', 2) === '\u2068Ali\u2069 أخذه', 'a person uses the base form');
  I.setNames([null, { bot: 7 }, { bot: '2' }, { x: 1 }]);
  ok(I.seatName(1) === 'رامي' && I.seatName(2) === 'ندى' && I.seatName(3) === 'زياد', 'bad bot entries fall back to the page seat names');
  I.setNames(null);
  let changed = 0;
  I.onChange = () => { changed++; };
  I.setLang('en');
  ok(changed === 1 && I.lang() === 'en', 'onChange called on switch');
}

// Tables and page sources
{
  const I = freshI18n(fakeStorage());
  const tableFiles = fs.readdirSync(WEB).filter(f => /^text-.*\.js$/.test(f));
  ok(tableFiles.includes('text-common.js'), 'common table exists');
  const all = {};
  for (const f of tableFiles) {
    const tbl = require(path.join(WEB, f));
    for (const k of Object.keys(tbl)) { ok(!(k in all), `key ${k} defined once (${f})`); all[k] = tbl[k]; }
  }
  const LATIN_OK = new Set(); // keys whose Arabic may contain Latin letters; expected to stay empty
  const params = s => [...String(s).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',');
  const forms = v => (typeof v === 'string' ? [v] : Object.values(v || {}));
  for (const [k, e] of Object.entries(all)) {
    ok(e && e.en && e.ar, `${k} has English and Arabic`);
    if (!e || !e.en || !e.ar) continue;
    ok(typeof e.en === typeof e.ar, `${k} same shape in both languages`);
    const enP = new Set(forms(e.en).map(params)), arP = new Set(forms(e.ar).map(params));
    const union = [...new Set(forms(e.en).concat(forms(e.ar)).flatMap(s => params(s).split(',').filter(Boolean)))];
    for (const p of union) if (p !== 'n') ok(forms(e.en).some(s => s.includes(`{${p}}`)) && forms(e.ar).some(s => s.includes(`{${p}}`)), `${k} uses {${p}} in both languages`);
    if (!LATIN_OK.has(k)) for (const s of forms(e.ar)) ok(!/[A-Za-z]/.test(s.replace(/<[^>]*>/g, '').replace(/\{\w+\}/g, '')), `${k} Arabic has no Latin letters`);
    if (!k.replace(/\.(you|m|f)$/, '').endsWith('Html')) for (const s of forms(e.en).concat(forms(e.ar))) ok(!/<[a-z]/i.test(s), `${k} has no markup (only keys ending in Html may)`);
  }

  // The shorter play text from UX round 1 (spec docs/superpowers/specs/2026-11-30-ux-round-1-design.md): English as agreed.
  const SHORT = {
    "c.led": "Trick {n}: {who} {card}",
    "c.led.f": "Trick {n}: {who} {card}",
    "c.led.you": "Trick {n}: You {card}",
    "c.takes": "{who} takes it.",
    "c.takes.f": "{who} takes it.",
    "c.takes.you": "You take it.",
    "c.onlyLegal": "Only {card} can be played.",
    "c.tapAgain": "Tap {card} again to play.",
    "c.bestPlayIs": "Best: {card}",
    "c.strongerCard": "{card} was better by about {d}.",
    "c.claimWhy": "All of {who}'s cards are winners.",
    "c.claimWhy.you": "All your cards are winners.",
    "c.claimWhyDraw": "All of {who}'s cards win once trumps are drawn.",
    "c.claimWhyDraw.you": "All your cards win once trumps are drawn.",
    "c.claimTook": "{who} took the last {n} with winners.",
    "c.claimTook.you": "You took the last {n} with winners.",
    "c.solving": "{seat} to play. Solving…",
    "c.solving.you": "You to play. Solving…",
    "c.winChance": "win ≈{v}",
    "c.winMakeChance": "win ≈{v}, make {make}",
    "c.forcedBack": "All forced: back to the bidding.",
    "c.replayingDeal": "Replaying from the deal.",
    "c.settingsSaved": "Saved: new game after this move.",
    "c.tookBack": "Took back your card.",
    "lk.pickPass": "Pick 3 for {seat}.",
    "lk.pickMore": "{n} more for {seat}.",
    "lk.badPass": "Can't empty a color: only leekhas and higher can.",
    "lk.passedYouMsg": "{seat} passed you {cards}.",
    "lk.passWait": "Waiting for the others.",
    "lk.backToPass": "Back to passing: 3 for {seat}.",
    "lk.replaying": "Replaying: 3 for {seat}.",
    "lk.suggestedPass": "Suggested: {cards} (selected).",
    "lk.stronger": "{card} was better by about {d}.",
    "lk.takesPts": "{who} takes it: {pts}.",
    "lk.takesPts.f": "{who} takes it: {pts}.",
    "lk.takesPts.you": "You take it: {pts}.",
    "lk.allTaken": "All 36 points taken after trick {n}: hand over.",
    "lk.qsDeals": "{who} took {card}, deals next.",
    "lk.qsDeals.f": "{who} took {card}, deals next.",
    "lk.qsDeals.you": "You took {card}, you deal next.",
    "lk.teamLoses": "Your team loses: {seats} at {max}.",
    "lk.teamWins": "Your team wins! {seats} at {max}.",
    "lk.drawSeats": "Draw: {seats} at {max}.",
    "lk.drawTeams": "Draw: the teams are tied.",
    "lk.finishedYou": "You finished with {p}.",
    "lk.finishedTeam": "Your team finished with {p}.",
    "lk.perfectYou": "Perfect from here: {about}{v} for you.",
    "lk.perfectTeam": "Perfect from here: {about}{v} for your team.",
    "lk.costYou": "{seat} {card}: costs you {about}{n}.",
    "lk.costTeam": "{seat} {card}: costs your team {about}{n}.",
    "lk.costThem": "{seat} {card}: costs them {about}{n}.",
    "lk.scanFound": "{n} costly plays:",
    "lk.scanItem": "Trick {t}: {card}, −{about}{n}",
    "lk.scanNone": "No costly plays.",
    "tb.allPassedNew": "All passed: new deal.",
    "tb.wonBid": "{who} wins with {b}, trumps {dot}.",
    "tb.wonBid.f": "{who} wins with {b}, trumps {dot}.",
    "tb.wonBid.you": "You win with {b}, trumps {dot}.",
    "tb.resultMade": "{who} bid {b} {dot}, made:",
    "tb.resultMade.f": "{who} bid {b} {dot}, made:",
    "tb.resultMade.you": "You bid {b} {dot}, made:",
    "tb.resultDown": "{who} bid {b} {dot}, down:",
    "tb.resultDown.f": "{who} bid {b} {dot}, down:",
    "tb.resultDown.you": "You bid {b} {dot}, down:",
    "tb.highest": "High bid: {who} {b}",
    "tb.highest.you": "High bid: You {b}",
    "tb.suggestBid": "Suggested: {bid}, make {make}.",
    "tb.bidStronger": "{bid} was better: win +{d}.",
    "tb.passStronger": "Pass was better: win +{d}.",
    "tb.rvWon": "{who} won with {b}, trumps {dot}.",
    "tb.rvWon.f": "{who} won with {b}, trumps {dot}.",
    "tb.rvWon.you": "You won with {b}, trumps {dot}.",
    "tb.rvTeams": "Tricks: us {a}, them {b}.",
    "tb.rvPerfect": "Perfect from here: {side} {about}{v} tricks ({note}).",
    "tb.rvCost": "{seat} {card}: costs {side} {about}{n}.",
    "tb.scanFound": "{n} costly plays:",
    "tb.scanItem": "Trick {t}: {card}, −{about}{n}",
    "tb.scanNone": "No costly plays.",
    "fh.thrownIn": "Total {tot}, under 11: thrown in.",
    "fh.newDeal": "Total {tot}, under 11: new deal.",
    "fh.totalSoFar": "Total {tot}.",
    "fh.under11": "Bids must total 11 or more.",
    "fh.contractPlay": "{list} · total {tot}",
    "fh.waitBelow": "{who} is below 0: no win until back to 0.",
    "fh.waitBelow.f": "{who} is below 0: no win until back to 0.",
    "fh.waitBelow.you": "you are below 0: no win until back to 0.",
    "fh.tiedTop": "Tied at the top: one more hand.",
    "fh.suggestBid": "Suggested: {b}, make {make}.",
    "fh.bidStronger": "{b} was better: win +{d}.",
    "fh.rvBidding": "Bidding: {list}.",
    "fh.rvTook": "{who} {tk} of {b}: {res}.",
    "fh.rvPerfect": "Perfect from here: {side} {about}{v} vs them.",
    "fh.rvCost": "{seat} {card}: costs {side} {about}{n}.",
    "fh.scanFound": "{n} costly plays:",
    "fh.scanItem": "Trick {t}: {card}, −{about}{n}",
    "fh.scanNone": "No costly plays.",
  };
  for (const [k, en] of Object.entries(SHORT)) {
    const e = all[k] && all[k].en;
    ok((typeof e === 'string' ? e : e && e.other) === en, `${k} reads "${en}"`);
  }

  // Keys used in the pages and stats.js
  const sources = ['index.html', 'leekha.html', 'tarneeb.html', 'four-hundred.html', 'picker.js', 'leekha.js', 'tarneeb.js', 'four-hundred.js', 'trex.html', 'trex.js', 'stats.js', 'mp.js', 'mp-ui.js', 'mp-page.js'].map(f => [f, fs.readFileSync(path.join(WEB, f), 'utf8')]);
  const used = new Set();
  for (const [f, src] of sources) {
    for (const m of src.matchAll(/data-t(?:-html|-title|-aria|-placeholder)?="([^"]+)"/g)) used.add(m[1]);
    // A key built from a prefix ('c.seat' + s) is not a key: those are listed in an i18n-keys comment.
    for (const m of src.matchAll(/\b(?:t|tn|tSeat|I18n\.t|I18n\.tn|I18n\.tSeat)\(\s*'([\w.]+)'\s*[,)]/g)) used.add(m[1]);
    for (const m of src.matchAll(/\bkey:\s*'([\w.]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/\bk:\s*'([\w.]+)'/g)) used.add(m[1]);
    // Keys built from a prefix and a value are listed in a comment: // i18n-keys: c.seat0 c.seat1 ...
    for (const m of src.matchAll(/i18n-keys:([^\n]*)/g)) m[1].trim().split(/\s+/).forEach(k => used.add(k));
  }
  for (const k of used) ok(k in all, `used key ${k} is defined`);
  // Review findings: lines whose subject can be you take a .you form, 400's made/failed describe the bid
  // (so they agree after Nada and you), and Arabic text inside left-to-right boxes sets its own direction.
  for (const [f, src] of sources) ok(!/\bt\('c\.(toPlay|solving)'/.test(src), `${f} uses tSeat for c.toPlay and c.solving`);
  for (const k of ['c.toPlay.you', 'c.solving.you', 'tb.highest.you']) ok(k in all, `${k} is defined`);
  ok(all['fh.made'] && all['fh.made'].ar === 'ناجح' && all['fh.failed'].ar === 'فاشل', 'fh.made and fh.failed describe the bid');
  for (const [f, src] of sources) if (f.endsWith('.html') && f !== 'index.html') {
    ok(/\.rv-seat > b \{[^}]*unicode-bidi: plaintext/.test(src), `${f} review seat names set their own direction`);
    ok(/\.stats td \+ td \{[^}]*unicode-bidi: plaintext/.test(src), `${f} statistics values set their own direction`);
  }
  // Keys also travel as quoted strings (E('c.took'), t(x ? 'a' : 'b'), showBanner('c.update')), so any
  // quoted key counts as a use here.
  const mentioned = new Set(used);
  for (const [, src] of sources) for (const m of src.matchAll(/['"`]((?:c|pk|lk|tb|fh|tx|stats|mp)\.[\w.]+)['"`]/g)) mentioned.add(m[1]);
  for (const k of Object.keys(all)) ok(mentioned.has(k) || mentioned.has(k.replace(/\.(you|m|f)$/, '')), `defined key ${k} is used`);

  // English left outside t(): two or more English words in a string literal, a template literal or
  // HTML text, outside <style>, the Copy hand files, console calls and lines marked i18n-ok.
  for (const [f, src] of sources) {
    if (f === 'stats.js' || f === 'mp.js') continue; // no visible text: mp.js has only keys and addresses
    const lines = src.split('\n');
    let inStyle = false;
    lines.forEach((line, i) => {
      if (/<style>/.test(line)) inStyle = true;
      if (/<\/style>/.test(line)) { inStyle = false; return; }
      if (inStyle || /i18n-ok|console\.|^\s*\/\//.test(line)) return;
      // Text inside an element with a data-t key is the English fallback that applyStatic replaces.
      const code = line.replace(/\/\/.*$/, '').replace(/(<[^>]*\sdata-t(?:-html)?="[^"]+"[^>]*>)[^<]*/g, '$1')
        // Attributes that never hold visible text, and translated attributes whose English is the fallback.
        .replace(/\s(?:aria-label|title|placeholder)="[^"]*"(?=[^>]*\sdata-t-(?:aria|title|placeholder)=)/g, ' ')
        .replace(/\s(?:class|style|id|name|type|value|role|for|rel|href|src|dir|data-[\w-]+)="[^"]*"/g, ' ');
      const strings = [...code.matchAll(/'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*)"|`([^`]*)`|>([^<>{}]+)</g)].map(m => m[1] || m[2] || m[3] || m[4] || '');
      for (const s of strings) {
        const plain = s.replace(/\$\{[^}]*\}/g, ' ').replace(/<[^>]*>/g, ' ');
        if (/[A-Za-z]{2,}[ ,.:;!?']+[A-Za-z]{2,}/.test(plain) && !/^[\w.-]+$/.test(s)) ok(false, `${f}:${i + 1} English outside t(): ${s.trim().slice(0, 60)}`);
      }
      // A single word between tags is visible text too.
      for (const m of code.matchAll(/>\s*([A-Za-z]{3,})\s*</g)) ok(false, `${f}:${i + 1} English outside t(): ${m[1]}`);
    });
  }
}

console.log(fails ? `${fails} failures` : 'i18n: all passed');
process.exit(fails ? 1 : 0);
