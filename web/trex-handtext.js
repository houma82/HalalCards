// A Trex deal as four lines of compact text (Copy hand), and back. Seats are 0 to 3 (0 is you);
// cards are g/y/b/r (clubs, diamonds, spades, hearts) plus the shown rank (2 to 10, 11 to 13, 1 the ace);
// a pass in the layout is '-'.
(function (root) {
  const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '1'];
  const SUITS = 'gybr';
  const PASS = 52;
  const cc = c => (c === PASS ? '-' : SUITS[Math.floor(c / 13)] + RANKS[c % 13]);
  const card = t => (t === '-' ? PASS : SUITS.indexOf(t[0]) * 13 + RANKS.indexOf(t.slice(1)));
  function handText(r) {
    return [
      `trex1 rules=${r.rules.mode === 'solo' ? 's' : 't'}${r.rules.kind === 'complex' ? 'c' : 'k'} level=${r.levels.join(',')} totals=${r.totals.join(',')} owner=${r.owner} contract=${r.contract}` +
        (r.styles ? ` styles=${r.styles.join(',')}` : ''),
      `doubles ${r.doubles.map(([c, s]) => `${cc(c)}:${s}`).join(' ')}`,
      `hand ${r.dealt.map(h => h.slice().sort((a, b) => a - b).map(cc).join(',')).join(' ')}`,
      `play ${r.hist.map(cc).join(',')}`,
    ].join('\n');
  }
  function parseHandText(text) {
    const lines = {};
    for (const l of text.trim().split('\n')) {
      const i = l.indexOf(' ');
      if (i < 0) lines[l] = ''; else lines[l.slice(0, i)] = l.slice(i + 1);
    }
    const kv = {};
    for (const x of lines.trex1.split(' ')) { const [k, v] = x.split('='); kv[k] = v; }
    return {
      rules: { mode: kv.rules[0] === 's' ? 'solo' : 'team', kind: kv.rules[1] === 'c' ? 'complex' : 'kingdoms' },
      levels: kv.level.split(','),
      totals: kv.totals.split(',').map(Number),
      owner: Number(kv.owner),
      contract: Number(kv.contract),
      styles: kv.styles ? kv.styles.split(',') : ['steady', 'steady', 'steady'],
      doubles: (lines.doubles || '').split(' ').filter(Boolean).map(x => { const [c, s] = x.split(':'); return [card(c), Number(s)]; }),
      dealt: lines.hand.split(' ').map(h => h.split(',').map(card)),
      hist: (lines.play || '').split(',').filter(Boolean).map(card),
    };
  }
  const api = { handText, parseHandText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TrexText = api;
})(this);
