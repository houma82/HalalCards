// Statistics records and summaries (web/stats.js). Exits non-zero on failure.
const Stats = require('../web/stats.js');
let fails = 0;
const ok = (cond, name) => { if (!cond) { fails++; console.log('FAIL', name); } };
const coach = (checked = 3, mistakes = 1, lost = 2) => ({ checked, mistakes, lost });
const game = id => ({ id, levels: ['normal', 'normal', 'normal'], rules: { mode: 'team' } });
const lk = (n, pts, extra = {}) => ({ n, undo: 0, coach: coach(), pts, team: pts + 1, ...extra });
global.localStorage = { getItem: () => null, setItem: () => {} };
const I18n = require('../web/i18n.js');
I18n.add(require('../web/text-common.js'));
I18n.init();
const tr = (k, p) => I18n.t(k, p);
const row = (sum, key) => sum.rows.find(r => r.key === key);

// record, replace, drop later hands, result cleared on replace
{
  const s = Stats.emptyStats();
  Stats.recordHand(s, game('a'), lk(1, 10));
  Stats.recordHand(s, game('a'), lk(2, 4));
  Stats.recordHand(s, game('a'), lk(3, 7));
  Stats.finishGame(s, 'a', 'win');
  const g = s.games[0];
  ok(g.result === 'win', 'finish sets result');
  Stats.recordHand(s, game('a'), lk(2, 0));
  ok(g.hands.length === 2 && g.hands[1].pts === 0, 'replace drops later hands');
  ok(g.hands[1].undo === 1, 'a replaced hand is marked undo');
  ok(g.result === null, 'replace clears the result');
}

// noEmptyGames: games exist only once a hand is recorded
{
  const s = Stats.emptyStats();
  ok(s.games.length === 0, 'no game before a hand');
  Stats.recordHand(s, game('x'), lk(1, 5));
  ok(s.games.length === 1, 'game recorded by its first hand');
}

// v1 data merges into one bucket: totals added, games in id order, the last 21 keep their hands
{
  const v1 = { v: 1, seq: 5, groups: {} };
  const tot = (games, finished, wins) => ({ games, finished, wins, sums: { hands: [games * 2, games * 2] } });
  const g = (id, diff) => ({ id, diff, rules: {}, result: 'win', hands: [{ n: 1, undo: 0, coach: coach(), pts: 4 }] });
  v1.groups.easy = { totals: tot(2, 2, 1), games: [g('a1', 'easy'), g('a3', 'easy')] };
  v1.groups.normal = { totals: tot(1, 1, 1), games: [g('a2', 'normal')] };
  v1.groups.hard = { totals: tot(0, 0, 0), games: Array.from({ length: 20 }, (_, i) => g('b' + String(i).padStart(2, '0'), 'hard')) };
  const s = Stats.load(JSON.stringify(v1));
  ok(s.v === 2 && s.seq === 5, 'v1 loads as v2');
  ok(s.games.length === 21 && s.games[0].id === 'a3' && s.games[20].id === 'b19', 'games in id order, last 21 kept');
  ok(s.totals.games === 3 + 2, 'totals added, oldest games folded in');
  ok(s.totals.finished === 5 && s.totals.wins === 4, 'folded results counted');
  ok(Stats.load('{"v":1,"seq":0,"groups":{}}').games.length === 0, 'broken v1 loads empty');
}
// new games record levels; one summary for all
{
  const s = Stats.emptyStats();
  Stats.recordHand(s, { id: 'x', levels: ['hard', 'easy', 'normal'], rules: {} }, lk(1, 5));
  ok(s.games[0].levels.join() === 'hard,easy,normal' && !('diff' in s.games[0]), 'levels recorded');
  const sum = Stats.summarize(s, 'leekha', tr);
  ok(sum.games === 1, 'one summary over all games');
  ok(Stats.load(Stats.dump(s)).games.length === 1, 'v2 round trip');
}

// stalePerfect: a late result for an earlier finish is dropped
{
  const s = Stats.emptyStats();
  const f1 = Stats.recordHand(s, game('a'), lk(1, 10));
  const f2 = Stats.recordHand(s, game('a'), lk(1, 8));
  ok(!Stats.setPerfect(s, 'a', 1, f1, 3), 'stale perfect refused');
  ok(s.games[0].hands[0].perfect === null, 'stale perfect not stored');
  ok(Stats.setPerfect(s, 'a', 1, f2, 2.5), 'current perfect accepted');
  ok(s.games[0].hands[0].perfect.lost === 2.5, 'perfect stored');
}

// folding keeps overall equal to the sum over every game; recent is the last 20
{
  const s = Stats.emptyStats();
  let total = 0, wins = 0;
  for (let i = 0; i < 30; i++) {
    const id = 'g' + i;
    Stats.recordHand(s, game(id), lk(1, i));
    Stats.recordHand(s, game(id), lk(2, 1));
    total += i + 1;
    Stats.finishGame(s, id, i % 3 === 0 ? 'win' : 'loss');
    if (i % 3 === 0) wins++;
  }
  ok(s.games.length === 21, 'keeps 21 games');
  const sum = Stats.summarize(s, 'leekha', tr);
  ok(!sum.oneColumn, 'two columns past 20 games');
  ok(row(sum, 'stats.gamesFinished').overall === '30', 'overall games finished');
  ok(row(sum, 'stats.gamesFinished').recent === '20', 'recent games finished');
  ok(row(sum, 'stats.ptsPerHand').overall === (total / 60).toFixed(1), 'overall points per hand');
  ok(row(sum, 'stats.winRate').overall === Math.round(wins / 30 * 100) + '%', 'overall win rate');
  let rTotal = 0, rWins = 0;
  for (let i = 10; i < 30; i++) { rTotal += i + 1; if (i % 3 === 0) rWins++; }
  ok(row(sum, 'stats.ptsPerHand').recent === (rTotal / 40).toFixed(1), 'recent points per hand');
  ok(row(sum, 'stats.winRate').recent === Math.round(rWins / 20 * 100) + '%', 'recent win rate');
}

// summaries with no data, draws count half, unfinished games left out of the win rate
{
  const s = Stats.emptyStats();
  const empty = Stats.summarize(s, 'tarneeb', tr);
  ok(empty.oneColumn && empty.games === 0, 'empty summary');
  ok(row(empty, 'stats.winRate').overall === '-', 'no win rate without games');
  ok(row(empty, 'stats.contractsMade').overall === '-', 'no contracts');
  Stats.recordHand(s, game('d'), lk(1, 3));
  Stats.finishGame(s, 'd', 'draw');
  Stats.recordHand(s, game('u'), lk(1, 3));
  ok(row(Stats.summarize(s, 'leekha', tr), 'stats.winRate').overall === '50%', 'draw counts half, unfinished left out');
}

// Tarneeb figures
{
  const s = Stats.emptyStats();
  const tb = (n, bid, made, score) => ({ n, undo: 0, coach: { checked: 4, mistakes: 0, lost: 1, bidLost: 0.02 }, score, bid, made });
  Stats.recordHand(s, game('t'), tb(1, 1, true, 8));
  Stats.recordHand(s, game('t'), tb(2, 1, false, -8));
  Stats.recordHand(s, game('t'), tb(3, 0, false, 4));
  const sum = Stats.summarize(s, 'tarneeb', tr);
  ok(row(sum, 'stats.contractsMade').overall === '1 of 2 (50%)', 'contracts made');
  ok(row(sum, 'stats.teamScorePerHand').overall === (4 / 3).toFixed(1), 'score per hand');
  ok(row(sum, 'stats.bidLost').overall === '2.0%', 'bid value per hand');
  ok(row(sum, 'stats.perfectTricks').overall === '-', 'no perfect figure yet');
}

// 400 figures: every hand has your own bid
{
  const s = Stats.emptyStats();
  const fh = (n, made, score, team) => ({ n, undo: 0, coach: { checked: 5, mistakes: 1, lost: 2, bidLost: 0.04 }, score, team, bid: 1, made });
  Stats.recordHand(s, game('f'), fh(1, true, 3, 7));
  Stats.recordHand(s, game('f'), fh(2, false, -4, -1));
  Stats.recordHand(s, game('f'), fh(3, true, 6, 2));
  const sum = Stats.summarize(s, '400', tr);
  ok(row(sum, 'stats.bidsMade').overall === '2 of 3 (67%)', '400 bids made');
  ok(row(sum, 'stats.bidsMade').label === 'Your bids made', 'English label unchanged');
  ok(sum.rows.map(r => r.label).join('|') === 'Games finished|Win rate|Your score per hand|Your team\'s score per hand|Your bids made|Coach: mistakes per hand|Coach: points given up per hand|Coach: game chance given up in bidding per hand|Perfect play: points given up per hand|Hands finished after undo or replay', 'English labels in order');
  I18n.setLang('ar');
  const sumAr = Stats.summarize(s, '400', tr);
  ok(row(sumAr, 'stats.bidsMade').overall === '\u20662\u2069 من \u20663\u2069 (\u206667%\u2069)', 'Arabic value with isolated numbers');
  ok(row(sumAr, 'stats.bidsMade').label === 'طلباتك الناجحة', 'Arabic label');
  I18n.setLang('en');
  ok(row(sum, 'stats.scorePerHand').overall === (5 / 3).toFixed(1), '400 score per hand');
  ok(row(sum, 'stats.teamScorePerHand').overall === (8 / 3).toFixed(1), '400 team score per hand');
  ok(row(sum, 'stats.bidLost').overall === '4.0%', '400 bid value per hand');
  ok(row(sum, 'stats.perfectPts').overall === '-', '400 no perfect figure yet');
  ok(row(Stats.summarize(Stats.emptyStats(), '400', tr), 'stats.bidsMade').overall === '-', '400 no bids yet');
}

// Trex figures: your score per deal, and per contract once that contract was played
{
  const s = Stats.emptyStats();
  const tx = (n, contract, score) => ({ n, undo: 0, coach: coach(0, 0, 0), score, contract });
  Stats.recordHand(s, game('x'), tx(1, 3, -60));
  Stats.recordHand(s, game('x'), tx(2, 4, 200));
  Stats.recordHand(s, game('x'), tx(3, 3, -30));
  const sum = Stats.summarize(s, 'trex', tr);
  ok(row(sum, 'stats.scorePerDeal').overall === (110 / 3).toFixed(1), 'Trex score per deal');
  ok(row(sum, 'stats.trexContract3').overall === '-45.0', 'Trex Tricks per deal');
  ok(row(sum, 'stats.trexContract4').overall === '200.0', 'Trex layout per deal');
  ok(!row(sum, 'stats.trexContract0'), 'a contract never played has no row');
  ok(row(sum, 'stats.trexContract3').label === 'Tricks: your score per deal', 'Trex contract label');
  ok(row(sum, 'stats.coachMistakes') && row(sum, 'stats.coachLost'), 'Trex coach rows');
  ok(row(sum, 'stats.perfectPts').overall === '-', 'Trex no perfect figure yet');
  const f = Stats.recordHand(s, game('x'), { ...tx(4, 2, -40), coach: coach(4, 2, 12) });
  ok(Stats.setPerfect(s, 'x', 4, f, 15), 'Trex perfect accepted');
  const sum2 = Stats.summarize(s, 'trex', tr);
  ok(row(sum2, 'stats.perfectPts').overall === '15.0', 'Trex perfect figure');
  ok(row(sum2, 'stats.coachMistakes').overall === (2 / 4).toFixed(2), 'Trex coach mistakes per deal');
  const keys = sum2.rows.map(r => r.key);
  ok(keys.indexOf('stats.perfectPts') === keys.indexOf('stats.undo') - 1, 'Trex perfect row just before undo');
}

// loadFallback: corrupt, wrong version, and round trip
{
  ok(Stats.load('not json').v === 2, 'corrupt text loads empty');
  ok(Stats.load(JSON.stringify({ v: 3 })).games.length === 0, 'wrong version loads empty');
  ok(Stats.load(null).v === 2, 'missing text loads empty');
  const s = Stats.emptyStats();
  Stats.recordHand(s, game('r'), lk(1, 9));
  ok(Stats.dump(Stats.load(Stats.dump(s))) === Stats.dump(s), 'round trip');
}

// malformedFallback: valid JSON with broken games or hands loads as empty, so recording never throws
{
  const bad = Stats.emptyStats();
  bad.games.push({ id: 'b', levels: [], rules: {}, result: null, hands: 'oops' });
  const s1 = Stats.load(JSON.stringify(bad));
  ok(s1.games.length === 0, 'games with non-array hands load as empty');
  const bad2 = Stats.emptyStats();
  bad2.games.push({ id: 'c', levels: [], rules: {}, result: null, hands: [{ n: 1 }] });
  const s2 = Stats.load(JSON.stringify(bad2));
  let threw = false;
  try { Stats.recordHand(s2, game('c'), lk(2, 1)); Stats.summarize(s2, 'leekha', tr); } catch (e) { threw = true; }
  ok(!threw, 'a hand with no coach record does not break recording or summaries');
}

// Online: which room game a hand joins
{
  const s = Stats.emptyStats();
  const info = { levels: null, rules: { mode: 'team' } };
  const on = (n, sig, extra = {}) => Stats.recordOnline(s, { code: 'BCDFG', n, sig, game: info, hand: lk(n, 5, { coach: coach(0, 0, 0) }), result: null, ...extra });
  const a = on(1, 'x1');
  ok(a && s.games.length === 1 && s.games[0].hands.length === 1, 'the first online hand starts a game');
  ok(on(1, 'x1') === null && s.games[0].hands.length === 1, 'the same hand again (a reconnect) is skipped');
  const b = on(2, 'x2');
  ok(b && b.id === a.id && s.games[0].hands.length === 2, 'the next hand joins the game');
  on(3, 'x3', { result: 'win' });
  ok(s.games[0].result === 'win', 'the last hand gives the game its result');
  ok(on(3, 'x3', { result: 'win' }) === null && s.games.length === 1, 'the last hand again is skipped');
  const c = on(1, 'y1');
  ok(c && c.id !== a.id && s.games.length === 2, 'a rematch after the end starts a new game');
  const d = on(1, 'z1');
  ok(d && d.id !== c.id && s.games.length === 3, 'a hand number going back starts a new game');
  const e = Stats.recordOnline(s, { code: 'KTBRM', n: 2, sig: 'w2', game: info, hand: lk(2, 5), result: null });
  ok(e && e.id !== d.id && s.games.length === 4, 'another room starts a new game');
  ok(typeof e.finishId === 'number', 'recordOnline gives the finish id for perfect play');
  const t = Stats.load(Stats.dump(s));
  ok(t.cur && t.cur.code === 'KTBRM' && t.cur.last === 2, 'the room game in progress is saved');
  const bad = JSON.parse(Stats.dump(s)); bad.cur = { code: 7 };
  const u = Stats.load(JSON.stringify(bad));
  ok(u.games.length === 4 && !u.cur, 'a malformed room game loads as none, keeping the games');
}

// A hand that starts from all-zero scores starts a new game, even in the same room: the final hand of the
// last game was missed (a reconnect during the rematch), so the old game is not still in progress.
{
  const s = Stats.emptyStats();
  const info = { levels: null, rules: { mode: 'team' } };
  const on = (n, sig, fresh) => Stats.recordOnline(s, { code: 'BCDFG', n, sig, fresh, game: info, hand: lk(n, 5), result: null });
  const a = on(1, 'x1', true);
  const b = on(2, 'x2', false);
  ok(a && b && b.id === a.id, 'a hand from non-zero scores joins the game');
  const c = on(3, 'y1', true);
  ok(c && c.id !== a.id && s.games.length === 2, 'a hand from zero scores starts a new game');
}

// Two tabs share the browser's storage: each change reads the stored copy first and writes only its own key,
// so neither tab writes back a stale copy over the other's hands. Blocked storage keeps the store in memory.
{
  const data = new Map();
  const storage = { getItem: k => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, v) };
  const tabA = Stats.store(() => storage, 'x-stats'), tabB = Stats.store(() => storage, 'x-stats');
  const tabAOnline = Stats.store(() => storage, 'x-stats-online');
  tabA.get(); tabB.get(); tabAOnline.get();
  tabA.change(st => Stats.recordHand(st, game('a'), lk(1, 4)));
  tabB.change(st => Stats.recordHand(st, game('b'), lk(1, 6)));
  tabAOnline.change(st => Stats.recordHand(st, game('c'), lk(1, 8)));
  const saved = Stats.load(data.get('x-stats'));
  ok(saved.games.map(g => g.id).join() === 'a,b', 'both tabs\' hands are kept');
  ok(tabA.get().games.length === 2, 'a tab reads the other tab\'s hands');
  ok(Stats.load(data.get('x-stats-online')).games.length === 1, 'the online store is written on its own');
  tabB.clear();
  ok(Stats.load(data.get('x-stats')).games.length === 0 && tabA.get().games.length === 0, 'clearing empties the stored copy');
  const blocked = Stats.store(() => { throw new Error('blocked'); }, 'x-stats');
  blocked.change(st => Stats.recordHand(st, game('d'), lk(1, 4)));
  blocked.change(st => Stats.recordHand(st, game('e'), lk(1, 4)));
  ok(blocked.get().games.length === 2, 'blocked storage keeps hands in memory');
}

// Online summaries leave out the coach, bid cost and undo rows
{
  const s = Stats.emptyStats();
  Stats.recordHand(s, game('a'), lk(1, 10));
  const keys = Stats.summarize(s, 'tarneeb', tr, { online: true }).rows.map(r => r.key);
  ok(!keys.some(k => ['stats.coachMistakes', 'stats.coachLost', 'stats.bidLost', 'stats.undo'].includes(k)), 'online rows have no coach, bid cost or undo');
  ok(keys.includes('stats.winRate') && keys.includes('stats.perfectTricks'), 'online rows keep results and perfect play');
  ok(Stats.summarize(s, 'tarneeb', tr).rows.some(r => r.key === 'stats.undo'), 'solo rows keep undo');
}

console.log(fails ? `${fails} failures` : 'stats: all passed');
process.exit(fails ? 1 : 0);
