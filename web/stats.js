// Statistics for Leekha, Tarneeb and 400: game and hand records kept on the device, the figures the
// Statistics dialog shows, and the perfect-play figure worked out in a second engine copy.
// Used by leekha.html, tarneeb.html and four-hundred.html (as the global Stats) and by the Node tests.
(function (root) {
  const DIFFS = ['easy', 'normal', 'hard'];
  const KEEP = 21; // the current game plus the 20 before it keep their hand records
  const RECENT = 20;

  const emptyTotals = () => ({ games: 0, finished: 0, wins: 0, sums: {} });
  const emptyStats = () => ({ v: 2, seq: 0, totals: emptyTotals(), games: [] });
  // Anything that does not have the shape recording and summaries rely on loads as empty.
  const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const validHand = h => isObj(h) && typeof h.n === 'number' && isObj(h.coach) &&
    ['checked', 'mistakes', 'lost'].every(k => typeof h.coach[k] === 'number');
  const validGame = g => isObj(g) && typeof g.id === 'string' && Array.isArray(g.hands) && g.hands.every(validHand);
  const validTotals = t => isObj(t) && ['games', 'finished', 'wins'].every(k => typeof t[k] === 'number') && isObj(t.sums) &&
    Object.values(t.sums).every(v => Array.isArray(v) && v.length === 2 && v.every(x => typeof x === 'number'));
  // Online stores follow the room game in progress: { code, id, last hand number, sig of its deal, over }.
  const validCur = c => isObj(c) && typeof c.code === 'string' && typeof c.id === 'string' && typeof c.last === 'number' &&
    typeof c.sig === 'string' && typeof c.over === 'boolean';
  function addTotals(a, b) {
    a.games += b.games; a.finished += b.finished; a.wins += b.wins;
    for (const [k, [x, n]] of Object.entries(b.sums)) { const s = a.sums[k] || (a.sums[k] = [0, 0]); s[0] += x; s[1] += n; }
  }
  // Version 1 kept a group per difficulty; version 2 keeps one, so the old groups merge in time order
  // (game ids start with the time).
  function fromV1(s) {
    if (!(isObj(s.groups) && DIFFS.every(d => isObj(s.groups[d]) && validTotals(s.groups[d].totals) &&
        Array.isArray(s.groups[d].games) && s.groups[d].games.every(validGame)))) return null;
    const out = { v: 2, seq: s.seq, totals: emptyTotals(), games: [] };
    for (const d of DIFFS) { addTotals(out.totals, s.groups[d].totals); out.games.push(...s.groups[d].games); }
    out.games.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    while (out.games.length > KEEP) addGame(out.totals, out.games.shift());
    return out;
  }
  function load(text) {
    try {
      const s = JSON.parse(text);
      if (isObj(s) && typeof s.seq === 'number') {
        if (s.v === 1) return fromV1(s) || emptyStats();
        if (s.v === 2 && validTotals(s.totals) && Array.isArray(s.games) && s.games.every(validGame)) {
          if ('cur' in s && !validCur(s.cur)) delete s.cur;
          return s;
        }
      }
    } catch (e) {}
    return emptyStats();
  }
  const dump = s => JSON.stringify(s);
  // A store kept in the browser's storage under key (storage is a function, since reading localStorage itself
  // can throw). Every change reads the stored copy first and writes only this key, so two tabs never write a
  // stale copy over each other's hands. Blocked or failing storage keeps the store in memory.
  function store(storage, key) {
    let mem = emptyStats();
    const read = () => { try { return load(storage().getItem(key)); } catch (e) { return null; } };
    const write = () => { try { storage().setItem(key, dump(mem)); } catch (e) {} };
    return {
      get: () => (mem = read() || mem),
      change(fn) { mem = read() || mem; const r = fn(mem); write(); return r; },
      clear() { mem = emptyStats(); write(); },
    };
  }
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  // Per-hand figures: each gives a number, or null when the hand has no value for it.
  const val = x => (x === undefined || x === null ? null : x);
  const METRICS = {
    hands: () => 1,
    mistakes: h => h.coach.mistakes,
    coachLost: h => h.coach.lost,
    bidLost: h => val(h.coach.bidLost),
    perfect: h => (h.perfect ? h.perfect.lost : null),
    undo: h => (h.undo ? 1 : 0),
    pts: h => val(h.pts),
    team: h => val(h.team),
    score: h => val(h.score),
    myBids: h => (val(h.bid) === null ? null : h.bid === 1 ? 1 : 0),
    myMade: h => (val(h.bid) === null ? null : h.bid === 1 && h.made ? 1 : 0),
  };
  // Trex: your score in each contract (c0 King of hearts to c5 Complex).
  for (let i = 0; i < 6; i++) METRICS['c' + i] = h => (h.contract === i ? val(h.score) : null);
  function addGame(t, g) {
    t.games++;
    if (g.result) { t.finished++; t.wins += g.result === 'win' ? 1 : g.result === 'draw' ? 0.5 : 0; }
    for (const h of g.hands) for (const k of Object.keys(METRICS)) {
      const v = METRICS[k](h);
      if (v === null) continue;
      const s = t.sums[k] || (t.sums[k] = [0, 0]);
      s[0] += v; s[1]++;
    }
  }
  const findGame = (stats, id) => stats.games.find(x => x.id === id) || null;

  // Games are created by their first hand, so opening the page never makes an empty game.
  function recordHand(stats, game, hand) {
    let g = findGame(stats, game.id);
    if (!g) {
      g = { id: game.id, levels: game.levels, rules: game.rules, result: null, hands: [] };
      stats.games.push(g);
      while (stats.games.length > KEEP) addGame(stats.totals, stats.games.shift());
    }
    const existed = g.hands.some(h => h.n === hand.n);
    g.hands = g.hands.filter(h => h.n < hand.n);
    const rec = { ...hand, coach: { ...hand.coach }, undo: hand.undo || existed ? 1 : 0, perfect: null, finishId: ++stats.seq };
    g.hands.push(rec);
    g.result = null;
    return rec.finishId;
  }
  function setPerfect(stats, gameId, n, finishId, lost) {
    const g = findGame(stats, gameId);
    const h = g && g.hands.find(x => x.n === n);
    if (!h || h.finishId !== finishId) return false;
    h.perfect = lost === null ? null : { lost };
    return true;
  }
  function finishGame(stats, gameId, result) {
    const g = findGame(stats, gameId);
    if (g) g.result = result;
  }

  // An online hand, from the server's record. The same deal again (a reconnect) is skipped; a later hand of
  // the same room joins its game until that game is over; anything else (a rematch, another room) starts a
  // new game. o: { code, n, sig, game: { levels, rules }, hand, result }. Returns { id, finishId } or null.
  function recordOnline(stats, o) {
    const c = validCur(stats.cur) ? stats.cur : null;
    if (c && c.code === o.code && c.sig === o.sig) return null;
    const id = c && c.code === o.code && !c.over && o.n > c.last && !o.fresh ? c.id : newId();
    const finishId = recordHand(stats, { ...o.game, id }, { ...o.hand, n: o.n });
    if (o.result) finishGame(stats, id, o.result);
    stats.cur = { code: o.code, id, last: o.n, sig: o.sig, over: !!o.result };
    return { id, finishId };
  }

  // An online hand from the server's handOver message (seats turned so you are 0) and the room's rules, in the
  // page's settings shape: the deal's sig, whether the game started at this hand (scores before it all 0, so a
  // missed final hand cannot merge a rematch into the old game), the game and hand records, the result and the
  // record perfect play replays.
  const sigOf = rec => rec.dealt.map(h => h.join('.')).join('/');
  const zeroBefore = (after, change) => after.every((x, i) => x - change[i] === 0);
  const NO_COACH = () => ({ checked: 0, mistakes: 0, lost: 0 });
  function onlineResult(kind, m, isTeam) {
    const o = m.over;
    if (!o) return null;
    if (kind === 'trex') { // every seat on the top total wins; a top shared with the other side is a draw
      const mine = s => (isTeam ? s % 2 === 0 : s === 0);
      return !o.winners.includes(0) ? 'loss' : o.winners.every(mine) ? 'win' : 'draw';
    }
    if (kind !== 'leekha') return o.winner === 0 ? 'win' : 'loss';
    if (!isTeam) return o.losers.length > 1 ? 'draw' : o.losers[0] === 0 ? 'loss' : 'win';
    const teams = new Set(o.losers.map(s => s % 2));
    return teams.size > 1 ? 'draw' : teams.has(0) ? 'loss' : 'win';
  }
  const ONLINE = {
    leekha(m, ru) {
      const rec = m.record, isTeam = ru.mode === 'team';
      return {
        fresh: zeroBefore(m.scores, rec.points),
        rules: { mode: ru.mode, passRestrict: ru.passRestrict, queenFirst: ru.queenFirst, avoid: ru.avoid },
        hand: { pts: rec.points[0], team: isTeam ? rec.points[0] + rec.points[2] : null },
        result: onlineResult('leekha', m, isTeam),
        perfect: {
          rules: { partnership: isTeam ? 1 : 0, passRestrict: ru.passRestrict ? 1 : 0, queenFirst: ru.queenFirst ? 1 : 0, avoid: ru.avoid ? 1 : 0 },
          solo: !isTeam, dealt: rec.dealt, leader: rec.leader, hist: rec.play,
          claimAt: rec.end === 'claim' ? rec.endedAt * 4 : null, // the cards after a claim played themselves
        },
      };
    },
    tarneeb(m, ru) {
      const rec = m.record, c = rec.contract;
      return {
        fresh: zeroBefore(m.scores, rec.delta),
        rules: { scoring: ru.scoring, kaboot: ru.kaboot, suitLimit: ru.suitLimit, endMade: !!ru.endMade, target: ru.target },
        // Made or failed, the bidding team's score moves up only when it made its bid.
        hand: { score: rec.delta[0], bid: c.bidder === 0 ? 1 : c.bidder === 2 ? 2 : 0, made: rec.delta[c.bidder % 2] > 0 },
        result: onlineResult('tarneeb', m),
        perfect: {
          rules: { scoring: ru.scoring, kaboot: ru.kaboot ? 1 : 0, suitLimit: ru.suitLimit ? 1 : 0 },
          dealer: rec.dealer, dealt: rec.dealt, bids: rec.bids, suits: rec.suits, trump: c.trump, hist: rec.play,
          claimAt: rec.claimer >= 0 ? rec.claimAt * 4 : rec.endedAt < 13 ? rec.endedAt * 4 : null, // cards after a claim or a made bid played themselves
        },
      };
    },
    400(m, ru) {
      const rec = m.record, bid = (rec.bids.find(b => b[0] === 0) || [0, 0])[1];
      return {
        fresh: zeroBefore(m.scores, rec.delta),
        rules: { win13: !!ru.win13, target: ru.target },
        hand: { score: rec.delta[0], team: rec.delta[0] + rec.delta[2], bid: 1, made: rec.tricks[0] >= bid },
        result: onlineResult('400', m),
        perfect: {
          rules: { win13: 0 }, dealer: rec.dealer, totals: m.scores.map((x, i) => x - rec.delta[i]),
          dealt: rec.dealt, bids: rec.bids, hist: rec.play, claimAt: rec.claimer >= 0 ? rec.claimAt * 4 : null,
        },
      };
    },
    trex(m, ru) {
      const rec = m.record, isTeam = ru.mode === 'team';
      return {
        fresh: zeroBefore(m.scores, rec.delta),
        rules: { mode: ru.mode, kind: ru.kind },
        hand: { score: rec.delta[0], contract: rec.contract },
        result: onlineResult('trex', m, isTeam),
        perfect: { rules: { partnership: isTeam ? 1 : 0 }, owner: rec.owner, contract: rec.contract, doubles: rec.doubles, dealt: rec.dealt,
          hist: rec.play, claimAt: rec.claimer >= 0 ? rec.claimAt * 4 : null },
      };
    },
  };
  function onlineHand(kind, m, rules) {
    const x = ONLINE[kind](m, rules);
    return {
      sig: sigOf(m.record), fresh: x.fresh, game: { levels: null, rules: x.rules },
      hand: { undo: 0, coach: NO_COACH(), ...x.hand }, result: x.result, perfect: x.perfect,
    };
  }

  const avg = (t, k) => { const s = t.sums[k]; return s && s[1] ? s[0] / s[1] : null; };
  const perHand = (t, k) => { const s = t.sums[k], h = t.sums.hands; return s && h && h[0] ? s[0] / h[0] : null; };
  const num = (x, d = 1) => (x === null ? '-' : x.toFixed(d));
  const pct = x => (x === null ? '-' : Math.round(x * 100) + '%');
  const count = (t, k) => (t.sums[k] ? t.sums[k][0] : 0);
  const TOP = [
    { key: 'stats.gamesFinished', fmt: t => String(t.finished) },
    { key: 'stats.winRate', fmt: t => pct(t.finished ? t.wins / t.finished : null) },
  ];
  const COACH = [
    { key: 'stats.coachMistakes', fmt: t => num(perHand(t, 'mistakes'), 2) },
    { key: 'stats.coachLost', fmt: t => num(perHand(t, 'coachLost')) },
  ];
  const UNDO = { key: 'stats.undo', fmt: t => String(count(t, 'undo')) };
  const ROWS = {
    leekha: [...TOP,
      { key: 'stats.ptsPerHand', fmt: t => num(avg(t, 'pts')) },
      { key: 'stats.teamPtsPerHand', when: t => !!t.sums.team, fmt: t => num(avg(t, 'team')) },
      ...COACH,
      { key: 'stats.perfectPts', fmt: t => num(avg(t, 'perfect')) },
      UNDO],
    tarneeb: [...TOP,
      { key: 'stats.teamScorePerHand', fmt: t => num(avg(t, 'score')) },
      { key: 'stats.contractsMade', fmt: (t, tr) => { const b = count(t, 'myBids'), m = count(t, 'myMade'); return b ? tr('stats.nOfM', { m, b, pct: pct(m / b) }) : '-'; } },
      ...COACH,
      { key: 'stats.bidLost', fmt: t => { const x = perHand(t, 'bidLost'); return x === null ? '-' : (x * 100).toFixed(1) + '%'; } },
      { key: 'stats.perfectTricks', fmt: t => num(avg(t, 'perfect')) },
      UNDO],
    400: [...TOP,
      { key: 'stats.scorePerHand', fmt: t => num(avg(t, 'score')) },
      { key: 'stats.teamScorePerHand', fmt: t => num(avg(t, 'team')) },
      { key: 'stats.bidsMade', fmt: (t, tr) => { const b = count(t, 'myBids'), m = count(t, 'myMade'); return b ? tr('stats.nOfM', { m, b, pct: pct(m / b) }) : '-'; } },
      ...COACH,
      { key: 'stats.bidLost', fmt: t => { const x = perHand(t, 'bidLost'); return x === null ? '-' : (x * 100).toFixed(1) + '%'; } },
      { key: 'stats.perfectPts', fmt: t => num(avg(t, 'perfect')) },
      UNDO],
    // i18n-keys: stats.trexContract0 stats.trexContract1 stats.trexContract2 stats.trexContract3 stats.trexContract4 stats.trexContract5
    trex: [...TOP,
      { key: 'stats.scorePerDeal', fmt: t => num(avg(t, 'score')) },
      ...[0, 1, 2, 3, 4, 5].map(i => ({ key: `stats.trexContract${i}`, when: t => !!t.sums['c' + i], fmt: t => num(avg(t, 'c' + i)) })),
      ...COACH,
      { key: 'stats.perfectPts', fmt: t => num(avg(t, 'perfect')) },
      UNDO],
  };
  // Online play has no coach and no undo, so those rows are left out.
  const SOLO_ONLY = new Set(['stats.coachMistakes', 'stats.coachLost', 'stats.bidLost', 'stats.undo']);
  function summarize(stats, game, tr = k => k, { online = false } = {}) {
    const grp = stats;
    const recent = emptyTotals();
    grp.games.slice(-RECENT).forEach(g => addGame(recent, g));
    const overall = JSON.parse(JSON.stringify(grp.totals));
    grp.games.forEach(g => addGame(overall, g));
    const rows = ROWS[game].filter(r => (!r.when || r.when(overall)) && !(online && SOLO_ONLY.has(r.key))).map(r => ({ key: r.key, label: tr(r.key), recent: r.fmt(recent, tr), overall: r.fmt(overall, tr) }));
    return { oneColumn: grp.totals.games === 0 && grp.games.length <= RECENT, games: overall.games, rows };
  }

  // Perfect play: the sum over your cards (seat 0) of what each cost with every card visible.
  // api: { call, list, setOut }, all async, on a second engine copy. Null when the hand cannot be
  // rebuilt, one of your positions has no value, or the run went stale (a newer hand finished).
  const seatsOf = dealt => { const a = Array(52).fill(-1); dealt.forEach((cs, s) => cs.forEach(c => { a[c] = s; })); return a; };
  async function yourPositions(api, hist, end) {
    const mine = [];
    for (let k = 0; k < hist.length; k++) {
      if (k < end && (await api.call('get_turn')) === 0 && (await api.list('legal_list', 0)).length > 1) mine.push(k);
      if ((await api.call('play', hist[k])) === -2) return null;
    }
    return mine;
  }
  async function sumCosts(api, mine, analyzeArgs, cost, stale) {
    let lost = 0;
    for (const k of mine) {
      if (stale()) return null;
      const o = await api.list('dd_analyze', k, ...analyzeArgs);
      const alts = [];
      for (let i = 0; i < o.length; i += 3) alts.push({ c: o[i], v: o[i + 1] / 10, st: o[i + 2] });
      const known = alts.filter(a => a.st !== 2);
      const card = alts.find(a => a.c === mine.cards[k]);
      if (!known.length || !card || card.st === 2) return null;
      lost += cost(known.map(a => a.v), card.v);
    }
    return stale() ? null : lost;
  }
  async function perfectLeekha(api, rec, { nodeLimitK = 1500, approxDepth = 1, stale = () => false } = {}) {
    const o = rec.rules;
    await api.call('set_options', o.partnership, o.passRestrict, o.queenFirst, o.avoid);
    await api.setOut(seatsOf(rec.dealt));
    if (!(await api.call('load_deal', rec.leader))) return null;
    const mine = await yourPositions(api, rec.hist, rec.claimAt === null || rec.claimAt === undefined ? rec.hist.length : rec.claimAt);
    if (!mine) return null;
    mine.cards = rec.hist;
    const lost = await sumCosts(api, mine, [rec.solo ? 1 : 0, nodeLimitK, approxDepth], (vals, v) => v - Math.min(...vals), stale);
    await api.call('dd_done');
    return lost;
  }
  async function perfectTarneeb(api, rec, { nodeLimitK = 1500, approxDepth = 1, stale = () => false } = {}) {
    const o = rec.rules;
    await api.call('set_options', o.scoring, o.kaboot, o.suitLimit);
    await api.setOut(seatsOf(rec.dealt));
    if (!(await api.call('load_deal', rec.dealer))) return null;
    for (let i = 0; i < rec.bids.length; i++) {
      const [seat, bid] = rec.bids[i];
      if (!(await api.call('make_bid', seat, bid, rec.suits[i] >= 0 ? rec.suits[i] : 0))) return null;
    }
    if ((await api.call('get_phase')) === 1 && !(await api.call('set_trump', rec.trump))) return null;
    const mine = await yourPositions(api, rec.hist, rec.claimAt === null ? rec.hist.length : rec.claimAt);
    if (!mine) return null;
    mine.cards = rec.hist;
    const lost = await sumCosts(api, mine, [nodeLimitK, approxDepth], (vals, v) => Math.max(...vals) - v, stale);
    await api.call('dd_done');
    return lost;
  }

  // The scores before the hand set each player's minimum bid, so they are restored before the bids.
  async function perfect400(api, rec, { nodeLimitK = 1500, approxDepth = 1, stale = () => false } = {}) {
    // A made 13 is valued at 100 when it wins the game; one such hand would swamp a points-per-hand figure.
    await api.call('set_options', 0);
    await api.call('set_totals', ...rec.totals);
    await api.setOut(seatsOf(rec.dealt));
    if (!(await api.call('load_deal', rec.dealer))) return null;
    for (const [seat, bid] of rec.bids) if (!(await api.call('make_bid', seat, bid))) return null;
    const mine = await yourPositions(api, rec.hist, rec.claimAt === null ? rec.hist.length : rec.claimAt);
    if (!mine) return null;
    mine.cards = rec.hist;
    const lost = await sumCosts(api, mine, [nodeLimitK, approxDepth], (vals, v) => Math.max(...vals) - v, stale);
    await api.call('dd_done');
    return lost;
  }

  // Trex: the contract and the doubles are restored before the play; a layout pass (52) is replayed with
  // pass_turn. Your side's points, as the review values them.
  const TREX_DBIT = c => (c === 50 ? 0 : 1 + Math.floor(c / 13));
  async function perfectTrex(api, rec, { nodeLimitK = 1500, approxDepth = 1, stale = () => false } = {}) {
    await api.call('set_options', rec.rules.partnership);
    await api.setOut(seatsOf(rec.dealt));
    if (!(await api.call('load_deal', rec.owner))) return null;
    if (!(await api.call('choose_contract', rec.contract))) return null;
    if ((await api.call('get_phase')) === 1) {
      const masks = [0, 0, 0, 0];
      for (const [c, seat] of rec.doubles) masks[seat] |= 1 << TREX_DBIT(c);
      for (let s = 0; s < 4; s++) if (!(await api.call('set_doubles', s, masks[s]))) return null;
      await api.call('apply_doubles');
    }
    const end = rec.claimAt === null || rec.claimAt === undefined ? rec.hist.length : rec.claimAt;
    const mine = [];
    for (let k = 0; k < rec.hist.length; k++) {
      if (rec.hist[k] === 52) { if (!(await api.call('pass_turn'))) return null; continue; }
      if (k < end && (await api.call('get_turn')) === 0 && (await api.list('legal_list', 0)).length > 1) mine.push(k);
      if ((await api.call('play', rec.hist[k])) === -2) return null;
    }
    mine.cards = rec.hist;
    const lost = await sumCosts(api, mine, [nodeLimitK, approxDepth], (vals, v) => Math.max(...vals) - v, stale);
    await api.call('dd_done');
    return lost;
  }

  const api = { emptyStats, load, dump, store, newId, recordHand, recordOnline, onlineHand, onlineResult, setPerfect, finishGame, summarize, perfectLeekha, perfectTarneeb, perfect400, perfectTrex };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Stats = api;
})(this);
