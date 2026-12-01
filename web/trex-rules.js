// The Trex rules in JavaScript (docs/rules/trex.md), independent of src/trex.cpp: the tests cross-check the
// engine against it, and the page's hand review replays a deal with it. Cards are suit*13 + rank (suits
// clubs, diamonds, spades, hearts; rank 12 the ace). Seats 0 to 3 in play order; partners 0+2 and 1+3.
(function (root) {
  const KH = 3 * 13 + 11;
  const suit = c => Math.floor(c / 13), rank = c => c % 13;
  const TOTAL = [-75, -100, -130, -195, 500, -500];

  function base(contract, c) {
    let b = 0;
    if ((contract === 0 || contract === 5) && c === KH) b += 75;
    if ((contract === 1 || contract === 5) && rank(c) === 10) b += 25;
    if ((contract === 2 || contract === 5) && suit(c) === 1) b += 10;
    return b;
  }

  // hands: four arrays of cards. Returns the state after the contract is chosen (doubling not yet applied).
  function create(hands, owner, contract, partnership) {
    return {
      hands: hands.map(h => new Set(h)), owner, contract, partnership: !!partnership,
      doubles: new Map(), trick: [], leader: owner, turn: owner, tricks: 0,
      pts: [0, 0, 0, 0], lo: [-1, -1, -1, -1], hi: [-1, -1, -1, -1], out: [], over: false,
      taken: new Set(),
    };
  }

  // The cards a seat may double: its king of hearts (King, Complex) and queens (Queens, Complex).
  function doublable(st, seat) {
    const r = [];
    for (const c of st.hands[seat]) {
      if ((st.contract === 0 || st.contract === 5) && c === KH) r.push(c);
      if ((st.contract === 1 || st.contract === 5) && rank(c) === 10) r.push(c);
    }
    return r.sort((a, b) => a - b);
  }

  function double(st, seat, card) { st.doubles.set(card, seat); }

  function layoutOk(st, c) {
    const s = suit(c), r = rank(c);
    if (st.lo[s] < 0) return r === 9;
    return r === st.lo[s] - 1 || r === st.hi[s] + 1;
  }

  function legal(st) {
    if (st.over) return [];
    const h = [...st.hands[st.turn]].sort((a, b) => a - b);
    if (st.contract === 4) return h.filter(c => layoutOk(st, c));
    if (st.trick.length === 0) return h;
    const led = suit(st.trick[0]);
    const f = h.filter(c => suit(c) === led);
    return f.length ? f : h;
  }

  function nextIn(st, s) {
    for (let i = 1; i <= 4; i++) { const n = (s + i) % 4; if (!st.out.includes(n)) return n; }
    return s;
  }

  // The taker w takes card c in a trick led by l. A doubled card taken by the doubler's side gives the
  // bonus to the opponent who led the trick, or costs single when the doubler's side led it.
  function take(st, w, c, l) {
    const b = base(st.contract, c);
    if (!b) return;
    const d = st.doubles.get(c);
    const same = (x, y) => x === y || (st.partnership && (x % 2) === (y % 2));
    const g = d === undefined ? -1 : !same(d, w) ? d : !same(d, l) ? l : -1;
    if (g < 0) { st.pts[w] -= b; return; }
    const dv = c === KH ? 75 : 25;
    st.pts[w] -= b + dv; st.pts[g] += dv;
  }

  function finished(st) {
    if (st.contract === 0) return st.taken.has(KH);
    if (st.contract === 1) return [10, 23, 36, 49].every(c => st.taken.has(c));
    if (st.contract === 2) { for (let c = 13; c < 26; c++) if (!st.taken.has(c)) return false; return true; }
    return st.tricks === 13;
  }

  // Returns -1 while a trick goes on, the winner when a trick ends, or the seat that played in the layout.
  function play(st, card) {
    if (!legal(st).includes(card)) throw new Error('illegal ' + card);
    const seat = st.turn;
    st.hands[seat].delete(card);
    if (st.contract === 4) {
      const s = suit(card), r = rank(card);
      if (st.lo[s] < 0) st.lo[s] = st.hi[s] = r; else if (r < st.lo[s]) st.lo[s] = r; else st.hi[s] = r;
      if (st.hands[seat].size === 0) {
        st.pts[seat] += [200, 150, 100][st.out.length];
        st.out.push(seat);
        if (st.out.length === 3) {
          const last = [0, 1, 2, 3].find(x => !st.out.includes(x));
          st.pts[last] += 50; st.out.push(last); st.over = true; return seat;
        }
      }
      st.turn = nextIn(st, seat);
      return seat;
    }
    st.trick.push(card);
    if (st.trick.length < 4) { st.turn = (seat + 1) % 4; return -1; }
    const led = suit(st.trick[0]);
    let wi = 0;
    for (let i = 1; i < 4; i++) if (suit(st.trick[i]) === led && rank(st.trick[i]) > rank(st.trick[wi])) wi = i;
    const w = (st.leader + wi) % 4;
    for (const c of st.trick) { take(st, w, c, st.leader); st.taken.add(c); }
    if (st.contract === 3 || st.contract === 5) st.pts[w] -= 15;
    st.tricks++;
    st.trick = []; st.leader = st.turn = w;
    if (finished(st)) st.over = true;
    return w;
  }

  function pass(st) {
    if (st.contract !== 4 || legal(st).length) throw new Error('cannot pass');
    st.turn = nextIn(st, st.turn);
  }
  const api = { KH, TOTAL, base, create, doublable, double, legal, play, pass, take };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TrexRules = api;
})(this);
