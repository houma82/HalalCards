'use strict';
// 400 behind the game contract (see server/room.js). Mirrors how web/four-hundred.html drives the engine:
// per-player scores, the deal moving on every hand and after a throw-in, hearts always trumps.
const T = require('../turn.js');

const LEVELS = { easy: { sims: 10, noise: 0.35, bid: 0 }, normal: { sims: 30, noise: 0.1, bid: 3 }, hard: { sims: 300, noise: 0, bid: 3 } };
const PHASES = ['bid', 'bid', 'play', 'handOver', 'thrown']; // the engine has no phase 1
const isInt = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
const isMove = m => m !== null && typeof m === 'object' && !Array.isArray(m);
const keysIn = (m, keys) => Object.keys(m).every(k => keys.includes(k));

function create(W, rules, seed) {
  const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
  W.init(seed >>> 0);
  W.set_options(rules.win13 ? 1 : 0);
  W.set_target(rules.target);
  let dealer = 0;
  // The room's early end: at the start of a trick with 2 or more left, when the player on lead holds only winners,
  // the rest plays out at once in the plain claim order, so the record keeps every card.
  let claim = null;
  const endEarly = () => {
    if (rules.endClaim !== true || W.get_phase() !== 2 || W.get_trick_len() !== 0 || W.get_tricks_done() > 11) return; // rooms saved before the rule: off, as played
    const p = W.claim_seat();
    if (p < 0) return;
    claim = { seat: p, at: W.get_tricks_done() };
    while (W.get_phase() === 2) if (W.play(W.claim_move()) === -2) throw new Error('400: claim play-out refused');
  };

  return {
    newGame: () => ({ scores: [0, 0, 0, 0], carry: null }),
    startHand(d, scores) {
      dealer = d; claim = null;
      W.set_totals(...scores);
      W.start_hand(d);
    },
    deal() {
      const owner = new Array(52).fill(-1);
      for (let s = 0; s < 4; s++) for (const c of out(W.hand_list(s))) owner[c] = s;
      return owner;
    },
    load(d, deal, scores) {
      if (!Array.isArray(deal) || deal.length !== 52 || !deal.every(s => isInt(s, 0, 3))) return false;
      dealer = d; claim = null;
      W.set_totals(...scores);
      new Int32Array(W.memory.buffer, W.out_ptr(), 52).set(deal);
      return W.load_deal(d) === 1;
    },
    phase: () => PHASES[W.get_phase()],
    auto: seat => (W.get_phase() === 2 ? W.auto_card(seat) : -1), // the highest legal card when all are interchangeable
    toAct() {
      const p = W.get_phase();
      return p === 0 ? [W.bid_turn()] : p === 2 ? [W.get_turn()] : [];
    },
    apply(seat, m) {
      if (!isInt(seat, 0, 3) || !isMove(m)) return false;
      const p = W.get_phase();
      if (p === 0) return keysIn(m, ['bid']) && isInt(m.bid, 2, 13) && seat === W.bid_turn() && W.make_bid(seat, m.bid) === 1;
      if (p !== 2 || !keysIn(m, ['play']) || !isInt(m.play, 0, 51) || seat !== W.get_turn() || W.play(m.play) === -2) return false;
      endEarly();
      return true;
    },
    bot(seat, level, style) {
      const L = LEVELS[level] || LEVELS.normal;
      W.set_persona(seat, L.sims, L.noise);
      W.set_bidding(seat, L.bid);
      W.set_style(seat, style);
      return W.get_phase() === 0 ? { bid: W.ai_bid(seat) } : { play: W.ai_move(seat) };
    },
    view(seat, spectator) {
      const ph = W.get_phase(), turn = W.get_turn(), bt = W.bid_turn();
      const trick = [];
      for (let i = 0, n = W.get_trick_len(); i < n; i++) trick.push(W.get_trick_card(i));
      return {
        phase: ph, turn: T.seat(turn, seat), bidTurn: T.seat(bt, seat), leader: T.seat(W.get_leader(), seat), tricksDone: W.get_tricks_done(), dealer: T.seat(dealer, seat),
        bids: T.seats([0, 1, 2, 3].map(s => W.get_bid(s)), seat),
        tricks: T.seats([0, 1, 2, 3].map(s => W.player_tricks(s)), seat),
        trick, counts: [0, 1, 2, 3].map(i => W.hand_list((i + seat) % 4)),
        lastTrick: [0, 1, 2, 3].map(i => W.last_trick_card(i)), lastLeader: T.seat(W.last_trick_leader(), seat),
        hand: spectator ? [] : out(W.hand_list(seat)),
        legal: !spectator && ph === 2 && turn === seat ? out(W.legal_list(seat)) : [],
        legalBids: !spectator && ph === 0 && bt === seat ? out(W.legal_bids(seat)) : [],
      };
    },
    handResult(scores, carry) {
      if (W.get_phase() === 4) return { thrown: true, scores, carry, nextDealer: (dealer + 1) % 4, over: null, record: null };
      W.hand_result();
      const r = out(9), tricks = r.slice(0, 4), delta = r.slice(4, 8), made13 = r[8];
      const s = scores.map((x, i) => x + delta[i]);
      let over = null;
      if (rules.win13 && made13 >= 0) over = { winner: made13 };
      else {
        const o = W.game_outcome(...s);
        if (o >= 0) over = { winner: o };
      }
      const dealt = [0, 1, 2, 3].map(q => out(W.dealt_list(q)));
      const n = W.bid_log(), log = out(n * 3), bids = [];
      for (let i = 0; i < n; i++) bids.push([log[3 * i], log[3 * i + 1], log[3 * i + 2]]);
      const play = out(W.history_list());
      return { thrown: false, scores: s, carry, nextDealer: (dealer + 1) % 4, over,
        record: { dealer, dealt, bids, play, tricks, delta, made13, claimer: claim ? claim.seat : -1, claimAt: claim ? claim.at : 13 } };
    },
  };
}

module.exports = {
  id: '400',
  wasm: '400.wasm',
  rules: { target: [41, 31], win13: [false, true], endClaim: [true, false] }, // defaults as in the solo page
  create,
  publicMove: (viewer, actor, m) => m, // every 400 bid is public
  turnRecord: (r, p) => ({ ...r, dealer: T.seat(r.dealer, p), dealt: T.seats(r.dealt, p), bids: r.bids.map(([s, b, min]) => [T.seat(s, p), b, min]),
    tricks: T.seats(r.tricks, p), delta: T.seats(r.delta, p), made13: T.team(r.made13, p), claimer: T.seat(r.claimer, p) }),
  turnScores: (s, p) => T.seats(s, p),
  turnOver: (o, p) => (o ? { winner: T.team(o.winner, p) } : null),
};
