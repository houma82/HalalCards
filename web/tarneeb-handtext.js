// A Tarneeb hand as four lines of compact text (Copy hand), and back. Seats are 0 to 3 (0 is you);
// cards are g/y/b/r (clubs, diamonds, spades, hearts) plus the shown rank (2 to 10, 11 to 13, 1 the ace).
// Used by tarneeb.html (as the global TarneebText) and by the Node tests.
(function (root) {
  const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '1'];
  const SUITS = 'gybr';
  const cc = c => SUITS[Math.floor(c / 13)] + RANKS[c % 13];
  const card = t => SUITS.indexOf(t[0]) * 13 + RANKS.indexOf(t.slice(1));
  // One level per bot (seats 1 to 3); older text has a single level for all three.
  const levelsOf = v => { const l = (v || 'normal').split(','); return l.length === 3 ? l : [l[0], l[0], l[0]]; };

  function handText(r) {
    const tricks = [];
    for (let i = 0; i < r.hist.length; i += 4) tricks.push(r.hist.slice(i, i + 4).map(cc).join(','));
    return [
      `tarneeb1 rules=${r.rules.scoring}${r.rules.kaboot ? 1 : 0}${r.rules.suitLimit ? 1 : 0}${r.rules.endMade ? 1 : 0} target=${r.rules.target}` +
        ` shuffle=${r.rules.shuffle} level=${r.levels.join(',')} scores=${r.scores.join(',')} dealer=${r.dealer}` +
        (r.styles ? ` styles=${r.styles.join(',')}` : ''),
      `bids ${r.bids.map(([s, b, su]) => `${s}:${b}${b && su >= 0 ? SUITS[su] : ''}`).join(' ')} trump=${SUITS[r.trump]}`,
      `hand ${r.dealt.map(h => h.slice().sort((a, b) => a - b).map(cc).join(',')).join(' ')}`,
      `play ${tricks.join(' ')}`,
    ].join('\n');
  }

  function parseHandText(text) {
    const lines = {};
    for (const l of text.trim().split('\n')) { const i = l.indexOf(' '); lines[l.slice(0, i)] = l.slice(i + 1); }
    const kv = {};
    for (const x of lines.tarneeb1.split(' ')) { const [k, v] = x.split('='); kv[k] = v; }
    const parts = lines.bids.split(' ').filter(Boolean);
    const trump = SUITS.indexOf(parts.pop().split('=')[1]);
    const bids = parts.map(x => {
      const [s, rest] = x.split(':');
      const m = rest.match(/^(\d+)([gybr]?)$/);
      return [Number(s), Number(m[1]), m[2] ? SUITS.indexOf(m[2]) : -1];
    });
    return {
      rules: { scoring: Number(kv.rules[0]), kaboot: kv.rules[1] === '1', suitLimit: kv.rules[2] === '1', endMade: kv.rules[3] === '1', target: Number(kv.target), shuffle: Number(kv.shuffle) },
      levels: levelsOf(kv.level),
      styles: kv.styles ? kv.styles.split(',') : ['steady', 'steady', 'steady'],
      scores: kv.scores.split(',').map(Number),
      dealer: Number(kv.dealer),
      bids,
      trump,
      dealt: lines.hand.split(' ').map(h => h.split(',').map(card)),
      hist: (lines.play || '').split(' ').filter(Boolean).flatMap(t => t.split(',').map(card)),
    };
  }

  const api = { handText, parseHandText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TarneebText = api;
})(this);
