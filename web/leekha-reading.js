// The coach's card reading: picks the notes worth telling you from the card-location model's chances
// (src/leekha.cpp belief_marginals, mode 0). P[c * 4 + s] is the chance in millionths that seat s holds card c;
// cards you hold, have seen played or passed yourself are 0 everywhere.
(function (root) {
  const LEEKHAS = [36, 21]; // queen of spades, ten of diamonds
  const LEEKHA_MIN = 0.55, VOID_MIN = 0.75, MAX_NOTES = 3;
  const pct = p => Math.min(99, Math.round(p * 100));

  // Notes, most useful first: the likely holder of each leekha still out, then seats that probably have no card
  // left in a suit (when at least two cards of it are still unseen and the void is not already certain).
  function read(P) {
    const p = (c, s) => P[c * 4 + s] / 1e6;
    const lk = [], vd = [];
    for (const c of LEEKHAS) {
      let best = 0, seat = -1;
      for (let s = 1; s < 4; s++) if (p(c, s) > best) { best = p(c, s); seat = s; }
      if (seat > 0 && best >= LEEKHA_MIN) lk.push({ kind: 'leekha', card: c, seat, pct: pct(best) });
    }
    for (let suit = 0; suit < 4; suit++) {
      const unseen = [];
      for (let r = 0; r < 13; r++) {
        const c = suit * 13 + r;
        if (p(c, 1) + p(c, 2) + p(c, 3) > 0) unseen.push(c);
      }
      if (unseen.length < 2) continue;
      for (let s = 1; s < 4; s++) {
        if (unseen.every(c => p(c, s) === 0)) continue;
        const none = unseen.reduce((a, c) => a * (1 - p(c, s)), 1);
        if (none >= VOID_MIN) vd.push({ kind: 'void', seat: s, suit, pct: pct(none) });
      }
    }
    lk.sort((a, b) => b.pct - a.pct);
    vd.sort((a, b) => b.pct - a.pct);
    return [...lk, ...vd].slice(0, MAX_NOTES);
  }

  const api = { read };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LeekhaReading = api;
})(this);
