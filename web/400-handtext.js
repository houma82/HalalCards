// A 400 hand as four lines of compact text (Copy hand), and back. Seats are 0 to 3 (0 is you);
// cards are g/y/b/r (clubs, diamonds, spades, hearts) plus the shown rank (2 to 10, 11 to 13, 1 the ace).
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
      `four1 rules=${r.rules.win13 ? 1 : 0} target=${r.rules.target} level=${r.levels.join(',')} scores=${r.scores.join(',')} dealer=${r.dealer}` +
        (r.styles ? ` styles=${r.styles.join(',')}` : ''),
      `bids ${r.bids.map(([s, b]) => `${s}:${b}`).join(' ')}`,
      `hand ${r.dealt.map(h => h.slice().sort((a, b) => a - b).map(cc).join(',')).join(' ')}`,
      `play ${tricks.join(' ')}`,
    ].join('\n');
  }
  function parseHandText(text) {
    const lines = {};
    for (const l of text.trim().split('\n')) { const i = l.indexOf(' '); lines[l.slice(0, i)] = l.slice(i + 1); }
    const kv = {};
    for (const x of lines.four1.split(' ')) { const [k, v] = x.split('='); kv[k] = v; }
    return {
      rules: { win13: kv.rules === '1', target: Number(kv.target) },
      levels: levelsOf(kv.level),
      styles: kv.styles ? kv.styles.split(',') : ['steady', 'steady', 'steady'],
      scores: kv.scores.split(',').map(Number),
      dealer: Number(kv.dealer),
      bids: lines.bids.split(' ').filter(Boolean).map(x => x.split(':').map(Number)),
      dealt: lines.hand.split(' ').map(h => h.split(',').map(card)),
      hist: (lines.play || '').split(' ').filter(Boolean).flatMap(t => t.split(',').map(card)),
    };
  }
  const api = { handText, parseHandText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FourText = api;
})(this);
