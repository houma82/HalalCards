// Text shared by every page, English and Arabic.
(function (root) {
  const T = {
    'c.lang': { en: 'Language', ar: 'اللغة' },
    'c.seat0': { en: 'You', ar: 'أنت' },
    'c.seat1': { en: 'Rami', ar: 'رامي' },
    'c.seat2': { en: 'Nada', ar: 'ندى' },
    'c.seat3': { en: 'Ziad', ar: 'زياد' },
    "stats.gamesFinished": { en: "Games finished", ar: "الألعاب المنتهية" },
    "stats.winRate": { en: "Win rate", ar: "نسبة الفوز" },
    "stats.ptsPerHand": { en: "Your points per hand (lower is better)", ar: "نقاطك في كل فت (الأقل أفضل)" },
    "stats.teamPtsPerHand": { en: "Your team's points per hand", ar: "نقاط فريقك في كل فت" },
    "stats.coachMistakes": { en: "Coach: mistakes per hand", ar: "المدرّب: الأخطاء في كل فت" },
    "stats.coachLost": { en: "Coach: points given up per hand", ar: "المدرّب: النقاط الضائعة في كل فت" },
    "stats.perfectPts": { en: "Perfect play: points given up per hand", ar: "أفضل لعب: النقاط الضائعة في كل فت" },
    "stats.perfectTricks": { en: "Perfect play: tricks given up per hand", ar: "أفضل لعب: الأكل الضائع في كل فت" },
    "stats.undo": { en: "Hands finished after undo or replay", ar: "فتات انتهت بعد تراجع أو إعادة" },
    "stats.teamScorePerHand": { en: "Your team's score per hand", ar: "نتيجة فريقك في كل فت" },
    "stats.contractsMade": { en: "Your contracts made", ar: "طلباتك الرابحة الناجحة" },
    "stats.bidLost": { en: "Coach: game chance given up in bidding per hand", ar: "المدرّب: فرصة الفوز الضائعة في الطلب لكل فت" },
    "stats.scorePerHand": { en: "Your score per hand", ar: "نتيجتك في كل فت" },
    "stats.bidsMade": { en: "Your bids made", ar: "طلباتك الناجحة" },
    "stats.nOfM": { en: "{m} of {b} ({pct})", ar: "{m} من {b} ({pct})" },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = T;
  else root.I18n.add(T);
})(typeof window !== 'undefined' ? window : globalThis);
