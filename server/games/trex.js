'use strict';
// Trex behind the game contract (see server/room.js). A game is a run of deals: the kingdom's owner chooses
// one of their open contracts, then (for King, Queens and Complex) every holder of a doublable card declares
// their doubles at once; each declaration waits here until the last one is in. The game's progress between
// deals (first owner, kingdom, used contracts, results) is the Room's carry. Mirrors how web/trex.js drives
// the engine.
const T = require('../turn.js');

const LEVELS = { easy: { sims: 40, noise: 0.22 }, normal: { sims: 90, noise: 0.07 }, hard: { sims: 300, noise: 0 } };
const KINDS = { kingdoms: { full: 31, deals: 20 }, complex: { full: 48, deals: 8 } }; // contracts 0-4, or 4 and 5
const PHASES = ['choose', 'double', 'play', 'play', 'handOver', 'thrown'];
const isInt = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
const isMove = m => m !== null && typeof m === 'object' && !Array.isArray(m);
const keysIn = (m, keys) => Object.keys(m).length === 1 && keys.includes(Object.keys(m)[0]);

// Highest total wins; every seat on the top total is a winner (in partnership both partners hold their
// team's total, so a shared top is all four seats: a draw).
const outcome = tot => { const max = Math.max(...tot); return { winners: [0, 1, 2, 3].filter(s => tot[s] === max) }; };

function create(W, rules, seed) {
  const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
  const kind = rules.complex ? KINDS.complex : KINDS.kingdoms;
  W.init(seed >>> 0);
  W.set_options(rules.partnership ? 1 : 0, rules.redeal2 === true ? 1 : 0); // rooms saved before the rule have no key: off, as they were played
  let carry = null, declared = [null, null, null, null], claim = null;
  // The room's early end in a trick contract: at the start of a trick with 2 or more left, when the player on lead
  // holds only winners, the rest plays out at once in the plain claim order, so the record keeps every card.
  const endEarly = () => {
    if (rules.endClaim !== true || W.get_phase() !== 2 || W.get_trick_len() !== 0 || W.get_tricks_done() > 11) return; // rooms saved before the rule: off, as played
    const p = W.claim_seat();
    if (p < 0) return;
    claim = { seat: p, at: W.get_tricks_done() };
    while (W.get_phase() === 2) if (W.claim_move() === -2) throw new Error('trex: claim play-out refused');
  };
  const ownerOf = c => (c.first < 0 ? -1 : (c.first + c.kingdom) % 4);
  const begin = (scores, c) => {
    carry = c;
    declared = [null, null, null, null];
    claim = null;
    W.set_totals(...scores);
    W.set_kingdoms_left(4 - c.kingdom);
  };
  const afterDeal = () => { const o = W.get_owner(); W.set_remaining(o, kind.full & ~carry.used[o]); };
  const phase = () => PHASES[W.get_phase()];
  const open = () => kind.full & ~carry.used[W.get_owner()];

  return {
    newGame: () => ({ scores: [0, 0, 0, 0], carry: { first: -1, kingdom: 0, used: [0, 0, 0, 0], dealsDone: 0, results: [] } }),
    startHand(d, scores, c) {
      begin(scores, c);
      W.start_deal(ownerOf(c));
      afterDeal();
    },
    deal() {
      const owner = new Array(52).fill(-1);
      for (let s = 0; s < 4; s++) for (const x of out(W.dealt_list(s))) owner[x] = s;
      return owner;
    },
    load(d, deal, scores, c) {
      if (!Array.isArray(deal) || deal.length !== 52 || !deal.every(s => isInt(s, 0, 3))) return false;
      begin(scores, c);
      new Int32Array(W.memory.buffer, W.out_ptr(), 52).set(deal);
      if (W.load_deal(ownerOf(c)) !== 1) return false;
      afterDeal();
      return true;
    },
    phase,
    auto: seat => W.auto_card(seat), // tricks only: the export refuses the layout and every other phase
    toAct() {
      const ph = phase();
      if (ph === 'choose') return [W.get_owner()];
      if (ph === 'double') return [0, 1, 2, 3].filter(s => declared[s] === null);
      return ph === 'play' ? [W.get_turn()] : [];
    },
    apply(seat, m) {
      if (!isInt(seat, 0, 3) || !isMove(m)) return false;
      const ph = phase();
      if (ph === 'choose') {
        if (!keysIn(m, ['contract']) || seat !== W.get_owner() || !isInt(m.contract, 0, 5) || !(open() >> m.contract & 1)) return false;
        if (W.choose_contract(m.contract) !== 1) return false;
        if (phase() === 'double') declared = [0, 1, 2, 3].map(s => (W.doublable(s) ? null : 0));
        return true;
      }
      if (ph === 'double') {
        if (!keysIn(m, ['double']) || declared[seat] !== null || !isInt(m.double, 0, 31) || W.set_doubles(seat, m.double) !== 1) return false;
        declared[seat] = m.double;
        if (declared.every(x => x !== null) && W.apply_doubles() !== 1) throw new Error('trex: checked doubles refused');
        return true;
      }
      if (ph !== 'play' || seat !== W.get_turn()) return false;
      if (keysIn(m, ['play'])) {
        if (!isInt(m.play, 0, 51) || W.play(m.play) === -2) return false;
        endEarly();
        return true;
      }
      return keysIn(m, ['pass']) && m.pass === 0 && W.pass_turn() === 1;
    },
    bot(seat, level, style) {
      const L = LEVELS[level] || LEVELS.normal;
      W.set_persona(seat, L.sims, L.noise);
      W.set_style(seat, style);
      const ph = phase();
      if (ph === 'choose') return { contract: W.ai_contract(seat) };
      if (ph === 'double') return { double: W.ai_double(seat) };
      const c = W.ai_move(seat);
      return c < 0 ? { pass: 0 } : { play: c };
    },
    view(seat, spectator) {
      const ph = phase(), eng = W.get_phase();
      const trick = [];
      for (let i = 0, n = W.get_trick_len(); i < n; i++) trick.push(W.get_trick_card(i));
      const turn = ph === 'choose' ? W.get_owner() : ph === 'play' ? W.get_turn() : -1;
      const dbl = out(W.doubled_list());
      const doubled = [];
      for (let i = 0; i < dbl.length; i += 2) doubled.push(dbl[i], T.seat(dbl[i + 1], seat));
      const held = new Set([0, 1, 2, 3].flatMap(s => out(W.hand_list(s)))); // a played doubled card is public
      const dblGone = doubled.filter((c, i) => i % 2 === 0 && !held.has(c));
      const lastLeader = W.last_trick_leader();
      const sh = out(W.shown_list()), shown = []; // the layout's shown 2s, public to everyone
      for (let i = 0; i < sh.length; i += 2) shown.push(sh[i], T.seat(sh[i + 1], seat));
      return {
        phase: ph, turn: turn < 0 ? -1 : T.seat(turn, seat), owner: T.seat(W.get_owner(), seat), contract: W.get_contract(),
        leader: T.seat(W.get_leader(), seat), tricksDone: W.get_tricks_done(),
        trick, counts: [0, 1, 2, 3].map(i => W.hand_list((i + seat) % 4)),
        points: T.seats([0, 1, 2, 3].map(s => W.get_pts(s)), seat),
        lastTrick: [0, 1, 2, 3].map(i => W.last_trick_card(i)), lastLeader: lastLeader < 0 ? -1 : T.seat(lastLeader, seat),
        layout: out(W.layout_list()), out: out(W.finish_order()).map(s => T.seat(s, seat)), shown,
        doubled, dblGone, dblDone: [0, 1, 2, 3].map(i => i === 0 && !spectator && declared[seat] !== null), // only your own: the rest would show who holds the cards
        myDouble: !spectator && ph === 'double' && declared[seat] !== null ? declared[seat] : -1,
        doublable: !spectator && ph === 'double' ? W.doublable(seat) : 0,
        open: open(), used: T.seats(carry.used, seat),
        results: carry.results.map(r => [T.seat(r[0], seat), r[1], ...T.seats(r.slice(2), seat)]),
        kingdom: carry.kingdom, dealsDone: carry.dealsDone, deals: kind.deals,
        hand: spectator ? [] : out(W.hand_list(seat)),
        legal: !spectator && ph === 'play' && eng >= 2 && W.get_turn() === seat ? out(W.legal_list(seat)) : [],
      };
    },
    handResult(scores, c) {
      if (W.get_phase() === 5) { // too many 2s for Trex: the same owner deals again and nothing counts
        const next = { ...c, first: c.first < 0 ? W.get_owner() : c.first };
        return { thrown: true, scores, carry: next, nextDealer: (next.first + next.kingdom) % 4, over: null, record: null,
          notice: { k: 'mp.redeal2', seat: W.redeal_holder() } };
      }
      W.deal_result();
      const points = out(4), o = W.get_owner(), k = W.get_contract();
      const delta = rules.partnership ? points.map((x, s) => x + points[s ^ 2]) : points.slice();
      const s = scores.map((x, i) => x + delta[i]);
      const used = c.used.slice();
      used[o] |= 1 << k;
      const next = { first: c.first < 0 ? o : c.first, kingdom: c.kingdom + (used[o] === kind.full ? 1 : 0), used,
        dealsDone: c.dealsDone + 1, results: [...c.results, [o, k, ...delta]] };
      const dbl = out(W.doubled_list()), doubles = [];
      for (let i = 0; i < dbl.length; i += 2) doubles.push([dbl[i], dbl[i + 1]]);
      const dealt = [0, 1, 2, 3].map(p => out(W.dealt_list(p)));
      const play = Array.from({ length: W.history_len() }, (_, i) => W.history_card(i));
      return { thrown: false, scores: s, carry: next, nextDealer: (next.first + next.kingdom) % 4,
        over: next.kingdom >= 4 ? outcome(s) : null,
        record: { owner: o, contract: k, doubles, dealt, play, points, delta, claimer: claim ? claim.seat : -1, claimAt: claim ? claim.at : 13 } };
    },
  };
}

module.exports = {
  id: 'trex',
  wasm: 'trex.wasm',
  rules: { partnership: [true, false], complex: [false, true], redeal2: [true, false], endClaim: [true, false] }, // partnership Kingdoms, as in the solo page
  create,
  outcome,
  // Another seat's declaration is not sent at all: only holders declare, so even its existence would show who holds the cards.
  publicMove: (viewer, actor, m) => (m.double !== undefined && viewer !== actor ? null : m),
  turnRecord: (r, p) => ({ ...r, owner: T.seat(r.owner, p), doubles: r.doubles.map(([c, s]) => [c, T.seat(s, p)]), dealt: T.seats(r.dealt, p),
    points: T.seats(r.points, p), delta: T.seats(r.delta, p), claimer: T.seat(r.claimer, p) }),
  turnScores: (s, p) => T.seats(s, p),
  turnOver: (o, p) => (o ? { winners: o.winners.map(s => T.seat(s, p)) } : null),
};
