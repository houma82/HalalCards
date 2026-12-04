'use strict';
// Tarneeb behind the game contract (see server/room.js): checks and applies moves, runs bots, and builds
// each player's view and the hand record. Mirrors how web/tarneeb.html drives the same engine.
const T = require('../turn.js');

const LEVELS = { easy: { sims: 10, noise: 0.35, bid: 0 }, normal: { sims: 30, noise: 0.1, bid: 7 }, hard: { sims: 600, noise: 0, bid: 7 } };
const PHASES = ['bid', 'trump', 'play', 'handOver', 'thrown'];
const isInt = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
const isMove = m => m !== null && typeof m === 'object' && !Array.isArray(m);
const keysIn = (m, keys) => Object.keys(m).every(k => keys.includes(k));

function create(W, rules, seed) {
  const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
  W.init(seed >>> 0);
  W.set_options(rules.scoring, rules.kaboot ? 1 : 0, rules.suitLimit ? 1 : 0, rules.endMade ? 1 : 0);
  W.set_target(rules.target);
  W.set_shuffle(rules.shuffle);
  let dealer = 0;
  const bidder = () => { W.contract_info(); return out(1)[0]; };
  // The room's early end: at the start of a trick with 2 or more left, when the player on lead holds only winners,
  // the rest plays out at once in the plain claim order, so the record keeps every card.
  let claim = null;
  const endEarly = () => {
    if (rules.endClaim !== true || W.get_phase() !== 2 || W.get_trick_len() !== 0 || W.get_tricks_done() > 11) return; // rooms saved before the rule: off, as played
    const p = W.claim_seat();
    if (p < 0) return;
    claim = { seat: p, at: W.get_tricks_done() };
    while (W.get_phase() === 2) if (W.play(W.claim_move()) === -2) throw new Error('tarneeb: claim play-out refused');
  };

  return {
    newGame: () => ({ scores: [0, 0], carry: null }),
    startHand(d, scores) {
      dealer = d; claim = null;
      W.set_totals(scores[0], scores[1]);
      W.start_hand(d);
    },
    deal() {
      const owner = new Array(52).fill(-1);
      for (let s = 0; s < 4; s++) for (const c of out(W.dealt_list(s))) owner[c] = s;
      return owner;
    },
    load(d, deal, scores) {
      if (!Array.isArray(deal) || deal.length !== 52 || !deal.every(s => isInt(s, 0, 3))) return false;
      dealer = d; claim = null;
      W.set_totals(scores[0], scores[1]);
      new Int32Array(W.memory.buffer, W.out_ptr(), 52).set(deal);
      return W.load_deal(d) === 1;
    },
    phase: () => PHASES[W.get_phase()],
    auto: seat => (W.get_phase() === 2 ? W.auto_card(seat) : -1), // the highest legal card when all are interchangeable
    toAct() {
      const p = W.get_phase();
      return p === 0 ? [W.bid_turn()] : p === 1 ? [bidder()] : p === 2 ? [W.get_turn()] : [];
    },
    apply(seat, m) {
      if (!isInt(seat, 0, 3) || !isMove(m)) return false;
      const p = W.get_phase();
      if (p === 0) {
        if (!keysIn(m, ['bid', 'suit']) || seat !== W.bid_turn() || !(m.bid === 0 || isInt(m.bid, 7, 13))) return false;
        const needSuit = rules.suitLimit && m.bid > 0;
        if (needSuit ? !isInt(m.suit, 0, 3) : m.suit !== undefined) return false;
        return W.make_bid(seat, m.bid, needSuit ? m.suit : 0) === 1;
      }
      if (p === 1) return keysIn(m, ['trump']) && isInt(m.trump, 0, 3) && seat === bidder() && W.set_trump(m.trump) === 1;
      if (p !== 2 || !keysIn(m, ['play']) || !isInt(m.play, 0, 51) || seat !== W.get_turn() || W.play(m.play) === -2) return false;
      endEarly();
      return true;
    },
    bot(seat, level, style) {
      const L = LEVELS[level] || LEVELS.normal;
      W.set_persona(seat, L.sims, L.noise);
      W.set_bidding(seat, L.bid);
      W.set_style(seat, style);
      const p = W.get_phase();
      if (p === 0) {
        const x = W.ai_bid(seat), b = x >> 2;
        return b === 0 ? { bid: 0 } : rules.suitLimit ? { bid: b, suit: x & 3 } : { bid: b };
      }
      if (p === 1) return { trump: W.ai_trump(seat) };
      return { play: W.ai_move(seat) };
    },
    view(seat, spectator) {
      const ph = W.get_phase(), turn = W.get_turn(), bt = W.bid_turn();
      W.contract_info();
      const c = out(3);
      const trick = [];
      for (let i = 0, n = W.get_trick_len(); i < n; i++) trick.push(W.get_trick_card(i));
      const counts = [0, 1, 2, 3].map(i => W.hand_list((i + seat) % 4));
      return {
        phase: ph, turn: T.seat(turn, seat), bidTurn: T.seat(bt, seat), leader: T.seat(W.get_leader(), seat), tricksDone: W.get_tricks_done(), dealer: T.seat(dealer, seat),
        contract: { bidder: T.seat(c[0], seat), bid: c[1], trump: c[2] },
        bids: T.seats([0, 1, 2, 3].map(s => W.get_bid(s)), seat),
        teamTricks: T.teams([W.team_tricks(0), W.team_tricks(1)], seat),
        trick, counts,
        lastTrick: [0, 1, 2, 3].map(i => W.last_trick_card(i)), lastLeader: T.seat(W.last_trick_leader(), seat),
        hand: spectator ? [] : out(W.hand_list(seat)),
        legal: !spectator && ph === 2 && turn === seat ? out(W.legal_list(seat)) : [],
        legalBids: !spectator && ph === 0 && bt === seat ? out(W.legal_bids(seat)) : [],
        claimer: claim ? T.seat(claim.seat, seat) : -1, // the view after a claim jumps to the end of the hand
      };
    },
    handResult(scores, carry) {
      if (W.get_phase() === 4) return { thrown: true, scores, carry, nextDealer: (dealer + 1) % 4, over: null, record: null };
      W.hand_result();
      const [d0, d1, kaboot] = out(3);
      const s = [scores[0] + d0, scores[1] + d1];
      let over = null;
      if (kaboot >= 0) over = { winner: kaboot };
      else for (const x of [0, 1]) if (s[x] >= rules.target) over = { winner: x }; // same order as the solo page
      const dealt = [0, 1, 2, 3].map(q => out(W.dealt_list(q)));
      const n = W.bid_log(), log = out(n * 3), bids = [];
      for (let i = 0; i < n; i++) bids.push([log[3 * i], log[3 * i + 1], log[3 * i + 2]]);
      const suits = out(W.bid_suits()), play = out(W.history_list());
      W.contract_info();
      const c = out(3);
      return { thrown: false, scores: s, carry, nextDealer: (dealer + 1) % 4, over,
        record: { dealer, dealt, bids, suits, play, contract: { bidder: c[0], bid: c[1], trump: c[2] }, delta: [d0, d1], kaboot, endedAt: W.ended_at(),
          claimer: claim ? claim.seat : -1, claimAt: claim ? claim.at : 13 } };
    },
  };
}

module.exports = {
  id: 'tarneeb',
  wasm: 'tarneeb.wasm',
  rules: { scoring: [0, 1], kaboot: [true, false], suitLimit: [true, false], endMade: [true, false], endClaim: [true, false], target: [41, 31], shuffle: [0, 6, 2] }, // defaults as in the solo page
  create,
  publicMove: (viewer, actor, m) => (viewer !== actor && m.suit !== undefined ? { bid: m.bid } : m),
  turnRecord: (r, p) => ({ ...r, dealer: T.seat(r.dealer, p), dealt: T.seats(r.dealt, p), bids: r.bids.map(([s, b, min]) => [T.seat(s, p), b, min]),
    contract: { ...r.contract, bidder: T.seat(r.contract.bidder, p) }, delta: T.teams(r.delta, p), kaboot: T.team(r.kaboot, p), claimer: T.seat(r.claimer, p) }),
  turnScores: (s, p) => T.teams(s, p),
  turnOver: (o, p) => (o ? { winner: T.team(o.winner, p) } : null),
};
