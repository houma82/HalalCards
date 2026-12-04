'use strict';
// Leekha behind the game contract (see server/room.js). The engine applies the four passes together, so each
// pass waits here until the fourth arrives; bots choose their pass from the hand before any card moves.
// Mirrors how web/leekha.html drives the engine.
const T = require('../turn.js');

// passSims: samples while choosing a pass (below 32 the engine uses its rule of thumb).
// As in the page (web/leekha.js DIFF); belief is how far Expert trusts the card-location network, in thousandths.
const LEVELS = { easy: { sims: 40, noise: 0.22, passSims: 20 }, normal: { sims: 60, noise: 0.1, passSims: 1500 }, hard: { sims: 1500, noise: 0, passSims: 1500 },
  expert: { sims: 1500, noise: 0, passSims: 1500, belief: 1000 } };
const isInt = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
const isMove = m => m !== null && typeof m === 'object' && !Array.isArray(m);
const keysIn = (m, keys) => Object.keys(m).every(k => keys.includes(k));

// Once anyone has 101, the highest score loses. In partnership the losing player's team loses; when the top
// is shared by both teams, the team with more points in total loses, and equal totals are a draw.
function outcome(tot, partnership) {
  const max = Math.max(...tot);
  if (max < 101) return null;
  const top = [0, 1, 2, 3].filter(s => tot[s] === max);
  if (!partnership) return { losers: top };
  let losing = top[0] % 2;
  if (top.some(s => s % 2 !== losing)) {
    const a = tot[0] + tot[2], b = tot[1] + tot[3];
    if (a === b) return { winner: -1, losers: top };
    losing = a > b ? 0 : 1;
  }
  return { winner: 1 - losing, losers: top.filter(s => s % 2 === losing) };
}

function create(W, rules, seed) {
  const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
  W.init(seed >>> 0);
  W.set_options(rules.partnership ? 1 : 0, rules.passRestrict ? 1 : 0, rules.queenFirst ? 1 : 0, rules.avoid ? 1 : 0);
  W.set_solver(0, 200); // heuristic playouts, as in the solo page: the endgame solver showed no strength gain
  // ended: why the hand stopped before its 13th trick ('points' or 'claim'), with the trick count then.
  let dealer = 0, passes = [null, null, null, null], passed = false, ended = null;
  const begin = (d, scores, carry) => {
    dealer = d;
    passes = [null, null, null, null];
    passed = false;
    ended = null;
    W.set_totals(...scores);
    for (let s = 0; s < 4; s++) W.set_memory(s, carry[s]);
  };
  const over = () => W.get_tricks_done() === 13 || (ended !== null && ended.why === 'points');
  // The room's early ends, checked at the start of each trick. Once all 36 points are taken the rest cannot change
  // the score, so the hand stops there. When the player on lead holds only winners, the rest plays out at once in a
  // plain order, so the record keeps every card and the claimer takes the points left.
  const endEarly = () => {
    if (W.get_trick_len() !== 0 || W.get_tricks_done() >= 13) return;
    const at = W.get_tricks_done();
    if (rules.endPoints && [0, 1, 2, 3].reduce((a, s) => a + W.get_hand_pts(s), 0) === 36) { ended = { why: 'points', at, seat: -1 }; return; }
    const p = rules.endClaim ? W.claim_seat() : -1;
    if (p < 0) return;
    ended = { why: 'claim', at, seat: p };
    while (W.get_tricks_done() < 13) if (W.play(W.claim_move()) === -2) throw new Error('leekha: claim play-out refused');
  };
  const phase = () => (!passed ? 'pass' : over() ? 'handOver' : 'play');

  return {
    newGame: () => ({ scores: [0, 0, 0, 0], carry: [0, 0, 0, 0] }),
    startHand(d, scores, carry) {
      begin(d, scores, carry);
      W.start_hand(d);
    },
    deal() {
      const owner = new Array(52).fill(-1);
      for (let s = 0; s < 4; s++) for (const c of out(W.hand_list(s))) owner[c] = s;
      return owner;
    },
    load(d, deal, scores, carry) {
      if (!Array.isArray(deal) || deal.length !== 52 || !deal.every(s => isInt(s, 0, 3))) return false;
      begin(d, scores, carry);
      new Int32Array(W.memory.buffer, W.out_ptr(), 52).set(deal);
      return W.load_prepass(d) === 1;
    },
    phase,
    auto: seat => (phase() === 'play' ? W.auto_card(seat) : -1), // the highest legal card when all are interchangeable
    toAct() {
      if (!passed) return [0, 1, 2, 3].filter(s => !passes[s]);
      return over() ? [] : [W.get_turn()];
    },
    apply(seat, m) {
      if (!isInt(seat, 0, 3) || !isMove(m)) return false;
      if (!passed) {
        if (!keysIn(m, ['pass']) || passes[seat] || !Array.isArray(m.pass) || m.pass.length !== 3 || !m.pass.every(c => isInt(c, 0, 51))) return false;
        if (!W.valid_pass(seat, ...m.pass)) return false; // also refuses a card twice or a card not held
        passes[seat] = m.pass.slice();
        if (passes.every(Boolean)) {
          const pack = p => p[0] | (p[1] << 8) | (p[2] << 16);
          if (W.apply_passes(...passes.map(pack)) !== 1) throw new Error('leekha: checked passes refused');
          passed = true;
        }
        return true;
      }
      if (!keysIn(m, ['play']) || !isInt(m.play, 0, 51) || seat !== W.get_turn() || over() || W.play(m.play) === -2) return false;
      endEarly();
      return true;
    },
    bot(seat, level, style) {
      const L = LEVELS[level] || LEVELS.normal;
      W.set_persona(seat, passed ? L.sims : L.passSims, L.noise, 1, 1, 0.5, 0);
      W.set_style(seat, style);
      W.set_belief(seat, L.belief || 0);
      if (passed) return { play: W.ai_move(seat) };
      const p = W.ai_pass(seat);
      return { pass: [p & 63, (p >> 8) & 63, (p >> 16) & 63] };
    },
    view(seat, spectator) {
      const ph = phase(), turn = W.get_turn();
      const trick = [];
      for (let i = 0, n = W.get_trick_len(); i < n; i++) trick.push(W.get_trick_card(i));
      return {
        phase: ph, turn: ph === 'play' ? T.seat(turn, seat) : -1, leader: T.seat(W.get_leader(), seat), tricksDone: W.get_tricks_done(), dealer: T.seat(dealer, seat),
        trick, counts: [0, 1, 2, 3].map(i => W.hand_list((i + seat) % 4)),
        points: T.seats([0, 1, 2, 3].map(s => W.get_hand_pts(s)), seat),
        lastTrick: [0, 1, 2, 3].map(i => W.last_trick_card(i)), lastLeader: T.seat(W.last_trick_leader(), seat),
        passDone: T.seats(passes.map(Boolean), seat),
        passed: !spectator && passes[seat] ? passes[seat].slice() : [],
        received: !spectator && passed ? passes[(seat + 3) % 4].slice() : [],
        hand: spectator ? [] : out(W.hand_list(seat)),
        legal: !spectator && ph === 'play' && turn === seat ? out(W.legal_list(seat)) : [],
      };
    },
    handResult(scores, carry) {
      const points = [0, 1, 2, 3].map(s => W.get_hand_pts(s)), q = W.get_qs_taker();
      const s = scores.map((x, i) => x + points[i]);
      const dealt = [0, 1, 2, 3].map(p => out(W.dealt_list(p)));
      const play = Array.from({ length: W.history_len() }, (_, i) => W.history_card(i));
      return { thrown: false, scores: s, carry: [0, 1, 2, 3].map(i => (i === q ? 1 : 0)), nextDealer: q >= 0 ? q : (dealer + 1) % 4,
        over: outcome(s, rules.partnership),
        record: { dealer, leader: W.deal_leader(), passes: passes.map(p => p.slice()), dealt, play, points, qsTaker: q,
          end: ended ? ended.why : null, endedAt: ended ? ended.at : 13, claimer: ended ? ended.seat : -1 } };
    },
  };
}

module.exports = {
  id: 'leekha',
  wasm: 'leekha.wasm',
  levels: Object.keys(LEVELS),
  // The first four as in the solo page; the early ends are on by default (solo they are the player's app settings).
  rules: { partnership: [true, false], passRestrict: [true, false], queenFirst: [true, false], avoid: [true, false], endPoints: [true, false], endClaim: [true, false] },
  create,
  outcome,
  publicMove: (viewer, actor, m) => (m.pass && viewer !== actor ? { pass: true } : m),
  turnRecord: (r, p) => ({ ...r, dealer: T.seat(r.dealer, p), leader: T.seat(r.leader, p), passes: T.seats(r.passes, p), dealt: T.seats(r.dealt, p),
    points: T.seats(r.points, p), qsTaker: T.seat(r.qsTaker, p), claimer: T.seat(r.claimer, p) }),
  turnScores: (s, p) => T.seats(s, p),
  turnOver: (o, p) => (o ? { ...(o.winner === undefined ? {} : { winner: T.team(o.winner, p) }), losers: o.losers.map(s => T.seat(s, p)) } : null),
};
