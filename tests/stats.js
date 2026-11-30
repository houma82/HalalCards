// Statistics records and summaries (web/stats.js). Exits non-zero on failure.
const Stats = require('../web/stats.js');
let fails = 0;
const ok = (cond, name) => { if (!cond) { fails++; console.log('FAIL', name); } };
const coach = (checked = 3, mistakes = 1, lost = 2) => ({ checked, mistakes, lost });
const game = (id, diff = 'normal') => ({ id, diff, rules: { mode: 'team' } });
const lk = (n, pts, extra = {}) => ({ n, undo: 0, coach: coach(), pts, team: pts + 1, ...extra });
const row = (sum, label) => sum.rows.find(r => r.label === label);

// record, replace, drop later hands, result cleared on replace
{
  const s = Stats.emptyStats();
  Stats.recordHand(s, game('a'), lk(1, 10));
  Stats.recordHand(s, game('a'), lk(2, 4));
  Stats.recordHand(s, game('a'), lk(3, 7));
  Stats.finishGame(s, 'a', 'win');
  const g = s.groups.normal.games[0];
  ok(g.result === 'win', 'finish sets result');
  Stats.recordHand(s, game('a'), lk(2, 0));
  ok(g.hands.length === 2 && g.hands[1].pts === 0, 'replace drops later hands');
  ok(g.hands[1].undo === 1, 'a replaced hand is marked undo');
  ok(g.result === null, 'replace clears the result');
}

// noEmptyGames: games exist only once a hand is recorded
{
  const s = Stats.emptyStats();
  ok(s.groups.normal.games.length === 0, 'no game before a hand');
  Stats.recordHand(s, game('x', 'hard'), lk(1, 5));
  ok(s.groups.hard.games.length === 1 && s.groups.normal.games.length === 0, 'game filed under its difficulty');
}

// stalePerfect: a late result for an earlier finish is dropped
{
  const s = Stats.emptyStats();
  const f1 = Stats.recordHand(s, game('a'), lk(1, 10));
  const f2 = Stats.recordHand(s, game('a'), lk(1, 8));
  ok(!Stats.setPerfect(s, 'a', 1, f1, 3), 'stale perfect refused');
  ok(s.groups.normal.games[0].hands[0].perfect === null, 'stale perfect not stored');
  ok(Stats.setPerfect(s, 'a', 1, f2, 2.5), 'current perfect accepted');
  ok(s.groups.normal.games[0].hands[0].perfect.lost === 2.5, 'perfect stored');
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
  ok(s.groups.normal.games.length === 21, 'keeps 21 games');
  const sum = Stats.summarize(s, 'normal', 'leekha');
  ok(!sum.oneColumn, 'two columns past 20 games');
  ok(row(sum, 'Games finished').overall === '30', 'overall games finished');
  ok(row(sum, 'Games finished').recent === '20', 'recent games finished');
  ok(row(sum, 'Your points per hand (lower is better)').overall === (total / 60).toFixed(1), 'overall points per hand');
  ok(row(sum, 'Win rate').overall === Math.round(wins / 30 * 100) + '%', 'overall win rate');
  let rTotal = 0, rWins = 0;
  for (let i = 10; i < 30; i++) { rTotal += i + 1; if (i % 3 === 0) rWins++; }
  ok(row(sum, 'Your points per hand (lower is better)').recent === (rTotal / 40).toFixed(1), 'recent points per hand');
  ok(row(sum, 'Win rate').recent === Math.round(rWins / 20 * 100) + '%', 'recent win rate');
}

// summaries with no data, draws count half, unfinished games left out of the win rate
{
  const s = Stats.emptyStats();
  const empty = Stats.summarize(s, 'easy', 'tarneeb');
  ok(empty.oneColumn && empty.games === 0, 'empty summary');
  ok(row(empty, 'Win rate').overall === '-', 'no win rate without games');
  ok(row(empty, 'Your contracts made').overall === '-', 'no contracts');
  Stats.recordHand(s, game('d'), lk(1, 3));
  Stats.finishGame(s, 'd', 'draw');
  Stats.recordHand(s, game('u'), lk(1, 3));
  ok(row(Stats.summarize(s, 'normal', 'leekha'), 'Win rate').overall === '50%', 'draw counts half, unfinished left out');
}

// Tarneeb figures
{
  const s = Stats.emptyStats();
  const tb = (n, bid, made, score) => ({ n, undo: 0, coach: { checked: 4, mistakes: 0, lost: 1, bidLost: 0.02 }, score, bid, made });
  Stats.recordHand(s, game('t'), tb(1, 1, true, 8));
  Stats.recordHand(s, game('t'), tb(2, 1, false, -8));
  Stats.recordHand(s, game('t'), tb(3, 0, false, 4));
  const sum = Stats.summarize(s, 'normal', 'tarneeb');
  ok(row(sum, 'Your contracts made').overall === '1 of 2 (50%)', 'contracts made');
  ok(row(sum, "Your team's score per hand").overall === (4 / 3).toFixed(1), 'score per hand');
  ok(row(sum, 'Coach: game chance given up in bidding per hand').overall === '2.0%', 'bid value per hand');
  ok(row(sum, 'Perfect play: tricks given up per hand').overall === '-', 'no perfect figure yet');
}

// 400 figures: every hand has your own bid
{
  const s = Stats.emptyStats();
  const fh = (n, made, score, team) => ({ n, undo: 0, coach: { checked: 5, mistakes: 1, lost: 2, bidLost: 0.04 }, score, team, bid: 1, made });
  Stats.recordHand(s, game('f'), fh(1, true, 3, 7));
  Stats.recordHand(s, game('f'), fh(2, false, -4, -1));
  Stats.recordHand(s, game('f'), fh(3, true, 6, 2));
  const sum = Stats.summarize(s, 'normal', '400');
  ok(row(sum, 'Your bids made').overall === '2 of 3 (67%)', '400 bids made');
  ok(row(sum, 'Your score per hand').overall === (5 / 3).toFixed(1), '400 score per hand');
  ok(row(sum, "Your team's score per hand").overall === (8 / 3).toFixed(1), '400 team score per hand');
  ok(row(sum, 'Coach: game chance given up in bidding per hand').overall === '4.0%', '400 bid value per hand');
  ok(row(sum, 'Perfect play: points given up per hand').overall === '-', '400 no perfect figure yet');
  ok(row(Stats.summarize(Stats.emptyStats(), 'easy', '400'), 'Your bids made').overall === '-', '400 no bids yet');
}

// loadFallback: corrupt, wrong version, and round trip
{
  ok(Stats.load('not json').v === 1, 'corrupt text loads empty');
  ok(Stats.load(JSON.stringify({ v: 2 })).groups.normal.games.length === 0, 'wrong version loads empty');
  ok(Stats.load(null).v === 1, 'missing text loads empty');
  const s = Stats.emptyStats();
  Stats.recordHand(s, game('r'), lk(1, 9));
  ok(Stats.dump(Stats.load(Stats.dump(s))) === Stats.dump(s), 'round trip');
}

// malformedFallback: valid JSON with broken games or hands loads as empty, so recording never throws
{
  const bad = Stats.emptyStats();
  bad.groups.normal.games.push({ id: 'b', diff: 'normal', rules: {}, result: null, hands: 'oops' });
  const s1 = Stats.load(JSON.stringify(bad));
  ok(s1.groups.normal.games.length === 0, 'games with non-array hands load as empty');
  const bad2 = Stats.emptyStats();
  bad2.groups.normal.games.push({ id: 'c', diff: 'normal', rules: {}, result: null, hands: [{ n: 1 }] });
  const s2 = Stats.load(JSON.stringify(bad2));
  let threw = false;
  try { Stats.recordHand(s2, game('c'), lk(2, 1)); Stats.summarize(s2, 'normal', 'leekha'); } catch (e) { threw = true; }
  ok(!threw, 'a hand with no coach record does not break recording or summaries');
}

console.log(fails ? `${fails} failures` : 'stats: all passed');
process.exit(fails ? 1 : 0);
