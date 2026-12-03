// Trex engine + simulation AI. Freestanding C++ compiled to wasm32 (no libc).
// Cards: c = suit*13 + rank. Suits: 0 clubs, 1 diamonds, 2 spades, 3 hearts. Rank 0 = 2 ... 9 = J, 10 = Q,
// 11 = K, 12 = A. Seats 0..3 in play order (counterclockwise). Partners: 0+2, 1+3.
// The engine holds one deal: the owner's contract, doubling, then trick play or the Trex layout.
// Contracts: 0 King of hearts, 1 Queens, 2 Diamonds, 3 Tricks, 4 Trex (layout), 5 Complex.
// Phases: 0 choosing the contract, 1 doubling, 2 trick play, 3 layout play, 4 deal over, 5 thrown in (too many 2s for Trex).

typedef unsigned long long u64;
typedef unsigned int u32;

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

static const int KH = 3 * 13 + 11;  // king of hearts
static const int H7 = 3 * 13 + 5;   // seven of hearts: its holder owns the first kingdom
static const int PASS = 52;         // a pass in the layout, as recorded in the history
static const u64 ALL = (1ull << 52) - 1;
static const u64 QUEENS = (1ull << 10) | (1ull << 23) | (1ull << 36) | (1ull << 49);
static const u64 DIAMONDS = 0x1FFFull << 13;
static const int TOTAL[6] = {-75, -100, -130, -195, 500, -500};
// The doublable cards, by bit in a doubling mask: bit 0 the king of hearts, bit 1+s the queen of suit s.
static const int DCARD[5] = {KH, 10, 23, 36, 49};

static inline u64 bit(int c) { return 1ull << c; }
static inline int suitOf(int c) { return c / 13; }
static inline int rankOf(int c) { return c % 13; }
static inline u64 suitMask(int s) { return 0x1FFFull << (13 * s); }
static inline int popc(u64 x) { return __builtin_popcountll(x); }
static inline int lowestBit(u64 x) { return __builtin_ctzll(x); }
static inline int highestBit(u64 x) { return 63 - __builtin_clzll(x); }
static inline int dIndex(int c) { return c == KH ? 0 : (rankOf(c) == 10 ? 1 + suitOf(c) : -1); }

static int partnership = 1;

struct State {
  u64 hand[4];
  u64 excl[4];     // cards each seat has publicly shown it cannot hold
  u64 taken;       // cards taken in finished tricks
  u64 played;      // cards out of the hands (tricks, the trick in play, the layout)
  int trick[4];
  int trickLen, leader, turn, tricksDone;
  int contract, owner, phase;
  int pts[4];
  int dbl;         // doubled cards, as a doubling mask
  int doubler[5];  // who doubled each of them
  int lo[4], hi[4];  // layout: each suit's low and high rank, -1 before its jack
  int outMask, nOut, finish[4];
  int layoutTurns;  // layout turns taken (plays and passes), for showing the 2s
  u64 shown;        // 2s shown to the table, still in their holders' hands
};

// Penalty a card carries in a contract (as a positive number).
static inline int cardBase(int contract, int c) {
  int b = 0;
  if ((contract == 0 || contract == 5) && c == KH) b += 75;
  if ((contract == 1 || contract == 5) && rankOf(c) == 10) b += 25;
  if ((contract == 2 || contract == 5) && suitOf(c) == 1) b += 10;
  return b;
}
// Cards that carry a penalty in a trick contract.
static inline u64 penaltyCards(int contract) {
  switch (contract) {
    case 0: return bit(KH);
    case 1: return QUEENS;
    case 2: return DIAMONDS;
    case 5: return bit(KH) | QUEENS | DIAMONDS;
  }
  return 0;
}
static inline bool sameTeam(int a, int b) { return a == b || (partnership && ((a ^ b) & 1) == 0); }

struct Persona { int sims; float noise; };

static State G;
static State startSt;  // the deal when play began (contract chosen, doubles applied), for the review
static u64 dealt[4];
static float totals[4];
static int remaining[4] = {31, 31, 31, 31};
static int kingdomsLeft = 4;
static Persona personas[4];
struct Style { int id; float cardTol, dblTol, rate; };
static const Style STYLE_DIALS[5] = {
  {0, 0, 0, 0}, {1, 3, 0, 0.8f}, {2, 2, 3, 0.8f}, {3, 6, 0, 1.0f}, {4, 4, 0, 1.0f},
};
static Style styles[4];
static int habitN[4];
static int pendingDbl[4];
static int lastTrick[4];
static int lastLeader;
static int history[256], histLen;
static int claimer = -1;  // the seat whose claim is being played out, or -1
static int OUT[256];

// ---------- RNG ----------
static u64 rngS = 0x9E3779B97F4A7C15ull;
static inline u64 rnd() { rngS ^= rngS << 13; rngS ^= rngS >> 7; rngS ^= rngS << 17; return rngS; }
static inline int rndInt(int n) { return (int)((rnd() >> 33) % (u64)n); }
static inline float rndF() { return (float)(rnd() >> 40) / 16777216.0f; }
static int nthBit(u64 m, int k) { while (k--) m &= m - 1; return lowestBit(m); }
static int randomFromMask(u64 m) { return nthBit(m, rndInt(popc(m))); }

// ---------- Rules ----------
static u64 layoutPlayable(const State& st) {
  u64 m = 0;
  for (int s = 0; s < 4; s++) {
    if (st.lo[s] < 0) m |= bit(s * 13 + 9);
    else {
      if (st.lo[s] > 0) m |= bit(s * 13 + st.lo[s] - 1);
      if (st.hi[s] < 12) m |= bit(s * 13 + st.hi[s] + 1);
    }
  }
  return m;
}

static u64 legalMask(const State& st, int seat) {
  u64 h = st.hand[seat];
  if (st.phase == 3) return h & layoutPlayable(st);
  if (st.phase != 2) return 0;
  if (st.trickLen == 0) return h;
  u64 f = h & suitMask(suitOf(st.trick[0]));
  return f ? f : h;
}

static int trickWinIdx(const State& st) {
  int led = suitOf(st.trick[0]), best = 0;
  for (int i = 1; i < st.trickLen; i++) {
    int c = st.trick[i];
    if (suitOf(c) == led && rankOf(c) > rankOf(st.trick[best])) best = i;
  }
  return best;
}

// The taker w takes card c in a trick led by seat l: the base penalty, or with a double, the taker loses
// double and the doubler gains single. When the doubler's side takes it, the opponent who led the trick
// gains instead; in a trick the doubler's side led, the taker loses single.
static inline void takeCard(State& st, int w, int c, int l) {
  int b = cardBase(st.contract, c);
  if (!b) return;
  int di = dIndex(c);
  if (di >= 0 && (st.dbl >> di & 1)) {
    int d = st.doubler[di], dv = di == 0 ? 75 : 25;  // only the doubled card's own penalty doubles
    int g = !sameTeam(d, w) ? d : !sameTeam(d, l) ? l : -1;
    if (g < 0) st.pts[w] -= b;
    else { st.pts[w] -= b + dv; st.pts[g] += dv; }
  } else st.pts[w] -= b;
}

static inline bool dealDone(const State& st) {
  if (st.tricksDone == 13) return true;
  u64 p = penaltyCards(st.contract);
  if (st.contract == 0 || st.contract == 1 || st.contract == 2) return (st.taken & p) == p;
  return false;
}

static inline int nextIn(const State& st, int s) {
  for (int i = 1; i <= 4; i++) { int n = (s + i) & 3; if (!(st.outMask >> n & 1)) return n; }
  return s;
}

static const u64 TWOS = bit(0) | bit(13) | bit(26) | bit(39);

// In partnership, once all four players have had their first layout turn, every 2 still in a hand is shown
// to the table (unless one team holds all four), so everyone knows who holds it.
static void layoutTurnDone(State& st) {
  if (++st.layoutTurns != 4 || !partnership) return;
  u64 left = TWOS & ~st.played;
  if (((st.hand[0] | st.hand[2]) & TWOS) == TWOS || ((st.hand[1] | st.hand[3]) & TWOS) == TWOS) return;
  st.shown = left;
  for (u64 m = left; m; m &= m - 1) {
    int c = lowestBit(m);
    for (int s = 0; s < 4; s++) if (!(st.hand[s] & bit(c))) st.excl[s] |= bit(c);
  }
}

// Plays card c for the seat on turn (assumed legal). Returns -1 while the trick goes on, the winner when a
// trick ends, or the seat that played in the layout.
static int applyMove(State& st, int c) {
  int seat = st.turn;
  st.hand[seat] &= ~bit(c);
  st.played |= bit(c);
  if (st.phase == 3) {
    int s = suitOf(c), r = rankOf(c);
    if (st.lo[s] < 0) st.lo[s] = st.hi[s] = r; else if (r < st.lo[s]) st.lo[s] = r; else st.hi[s] = r;
    st.shown &= ~bit(c);
    layoutTurnDone(st);
    if (!st.hand[seat]) {
      static const int FIN[3] = {200, 150, 100};
      st.pts[seat] += FIN[st.nOut];
      st.finish[st.nOut++] = seat;
      st.outMask |= 1 << seat;
      if (st.nOut == 3) {
        int last = lowestBit((u64)(~st.outMask & 15));
        st.pts[last] += 50;
        st.finish[st.nOut++] = last;
        st.outMask = 15;
        st.phase = 4;
        return seat;
      }
    }
    st.turn = nextIn(st, seat);
    return seat;
  }
  if (st.trickLen > 0 && suitOf(c) != suitOf(st.trick[0])) st.excl[seat] |= suitMask(suitOf(st.trick[0]));
  st.trick[st.trickLen++] = c;
  if (st.trickLen < 4) { st.turn = (seat + 1) & 3; return -1; }
  int w = (st.leader + trickWinIdx(st)) & 3;
  for (int i = 0; i < 4; i++) { takeCard(st, w, st.trick[i], st.leader); st.taken |= bit(st.trick[i]); }
  if (st.contract == 3 || st.contract == 5) st.pts[w] -= 15;
  st.tricksDone++;
  st.trickLen = 0;
  st.leader = st.turn = w;
  if (dealDone(st)) st.phase = 4;
  return w;
}

// A layout pass: the seat on turn has no playable card. What was playable then is out of its hand.
static void applyPass(State& st) {
  st.excl[st.turn] |= layoutPlayable(st);
  st.turn = nextIn(st, st.turn);
  layoutTurnDone(st);
}

// ---------- Exports: setup ----------
EXPORT(out_ptr) int out_ptr() { return (int)(unsigned long)OUT; }

static void seedRng(u32 seed) {
  rngS = 0x9E3779B97F4A7C15ull ^ ((u64)seed * 0xD1B54A32D192ED03ull);
  if (!rngS) rngS = 1;
  for (int i = 0; i < 8; i++) rnd();
}

static const int SNAP_SLOTS = 32;
static bool snapUsed[SNAP_SLOTS];

// ---------- Memory ----------
// Bots may forget played cards and voids in trick contracts, by importance and age, as people do.
// mem.recall[s] is the per mille chance per finished trick that seat s forgets a small card; 0 is perfect
// memory and draws no random numbers, so a perfect bot plays exactly as before. Nothing fades in the layout.
struct Memory { int recall[4]; u64 forgot[4], inf[4][4]; };  // inf[me][s]: the bits of excl[s] that me forgot
static Memory mem, memSnaps[SNAP_SLOTS];
static const int FADE_FAST = 6, FADE_MED = 3, FADE_SLOW = 1, FADE_DIV = 6000;
static void clearMemory() { for (int s = 0; s < 4; s++) { mem.forgot[s] = 0; for (int t = 0; t < 4; t++) mem.inf[s][t] = 0; } }
static bool anyRecall() { return mem.recall[0] | mem.recall[1] | mem.recall[2] | mem.recall[3]; }
// The contract's penalty cards stay longest, kings and aces longer than small cards.
static int fadeWeight(int c) { return (penaltyCards(G.contract) & bit(c)) ? FADE_SLOW : rankOf(c) >= 11 ? FADE_MED : FADE_FAST; }
static void fadeAfterTrick() {
  u64 last = 0, doubled = 0;
  for (int i = 0; i < 4; i++) if (lastTrick[i] >= 0) last |= bit(lastTrick[i]);
  for (int i = 0; i < 5; i++) if (G.dbl >> i & 1) doubled |= bit(DCARD[i]);  // on screen, never forgotten
  for (int me = 0; me < 4; me++) {
    int rate = mem.recall[me];
    if (!rate) continue;
    for (u64 m = G.played & ~last & ~mem.forgot[me]; m; m &= m - 1) {
      int c = lowestBit(m);
      if (rndInt(FADE_DIV) < rate * fadeWeight(c)) mem.forgot[me] |= bit(c);
    }
    for (int s = 0; s < 4; s++) {
      if (s == me) continue;
      for (int x = 0; x < 4; x++) {
        u64 k = G.excl[s] & suitMask(x) & ~doubled & ~mem.inf[me][s];
        if (k && rndInt(FADE_DIV) < rate * FADE_MED) mem.inf[me][s] |= k;
      }
    }
  }
}

static void sampleWorld(const State& seen, int me, State& out);

EXPORT(init) void init(u32 seed) {
  seedRng(seed);
  for (int s = 0; s < 4; s++) { personas[s] = {60, 0.f}; totals[s] = 0; remaining[s] = 31; styles[s] = STYLE_DIALS[0]; habitN[s] = 0; }
  kingdomsLeft = 4;
  for (int i = 0; i < SNAP_SLOTS; i++) snapUsed[i] = false;
  for (int s = 0; s < 4; s++) mem.recall[s] = 0;
  clearMemory();
}

EXPORT(set_seed) void set_seed(u32 seed) { seedRng(seed); }
static int optRedeal2 = 0, redealSeat = -1;
// partnership: teams 0+2 and 1+3. redeal2: Trex is not played when one player holds too many 2s (see twosHolder).
EXPORT(set_options) void set_options(int p, int redeal2) { partnership = p ? 1 : 0; optRedeal2 = redeal2 ? 1 : 0; }

// Starts a deal from the dealt hands, waiting for the owner's contract.
static void beginDeal(const u64 h[4], int owner) {
  State& st = G;
  for (int s = 0; s < 4; s++) {
    st.hand[s] = dealt[s] = h[s]; st.excl[s] = 0; st.pts[s] = 0; st.lo[s] = st.hi[s] = -1; st.finish[s] = -1;
    pendingDbl[s] = 0; lastTrick[s] = -1;
  }
  clearMemory();
  for (int i = 0; i < 5; i++) st.doubler[i] = -1;
  st.taken = st.played = 0;
  st.trickLen = st.tricksDone = 0;
  if (owner < 0) for (int i = 0; i < 4; i++) if (h[i] & bit(H7)) owner = i;  // the first deal of a game
  st.owner = st.leader = st.turn = owner & 3;
  st.contract = -1; st.phase = 0; st.dbl = 0;
  st.outMask = 0; st.nOut = 0;
  st.layoutTurns = 0; st.shown = 0;
  lastLeader = -1;
  histLen = 0;
  claimer = -1;
  redealSeat = -1;
}

EXPORT(start_deal) void start_deal(int owner) {
#ifdef TREX_TEST_DRIFT
  rnd(); // tests/trex_match.js builds an engine that deals differently, to check the match script stops
#endif
  int deck[52];
  for (int i = 0; i < 52; i++) deck[i] = i;
  for (int i = 51; i > 0; i--) { int j = rndInt(i + 1); int t = deck[i]; deck[i] = deck[j]; deck[j] = t; }
  u64 h[4] = {0, 0, 0, 0};
  for (int i = 0; i < 52; i++) h[i % 4] |= bit(deck[i]);
  beginDeal(h, owner);
}

// Loads a deal: OUT[c] is the seat holding card c. Returns 0, changing nothing, unless every seat gets 13.
EXPORT(load_deal) int load_deal(int owner) {
  u64 h[4] = {0, 0, 0, 0};
  for (int c = 0; c < 52; c++) { if (OUT[c] < 0 || OUT[c] > 3) return 0; h[OUT[c]] |= bit(c); }
  for (int s = 0; s < 4; s++) if (popc(h[s]) != 13) return 0;
  beginDeal(h, owner);
  return 1;
}

EXPORT(redeal_holder) int redeal_holder() { return G.phase == 5 ? redealSeat : -1; }

EXPORT(deal_owner7) int deal_owner7() {
  for (int s = 0; s < 4; s++) if (dealt[s] & bit(H7)) return s;
  return -1;
}

// The seat holding all four 2s, or three 2s and the 3 of the suit whose 2 it lacks; else -1.
static int twosHolder() {
  for (int s = 0; s < 4; s++) {
    int n = 0, missing = -1;
    for (int su = 0; su < 4; su++) { if (dealt[s] & bit(su * 13)) n++; else missing = su; }
    if (n == 4 || (n == 3 && (dealt[s] & bit(missing * 13 + 1)))) return s;
  }
  return -1;
}

// Phase 5: Trex was chosen with the redeal rule on and a player holds too many 2s; the owner deals again.
EXPORT(choose_contract) int choose_contract(int c) {
  if (G.phase != 0 || c < 0 || c > 5) return 0;
  if (c == 4 && optRedeal2 && (redealSeat = twosHolder()) >= 0) { G.contract = c; G.phase = 5; return 1; }
  G.contract = c;
  G.phase = (c == 0 || c == 1 || c == 5) ? 1 : (c == 4 ? 3 : 2);
  if (G.phase >= 2) startSt = G;
  return 1;
}

static int doublableMask(const State& st, int seat) {
  if (st.phase != 1) return 0;
  int m = 0;
  for (int i = 0; i < 5; i++) {
    int c = DCARD[i];
    if (!(st.hand[seat] & bit(c))) continue;
    if (i == 0 ? (st.contract == 0 || st.contract == 5) : (st.contract == 1 || st.contract == 5)) m |= 1 << i;
  }
  return m;
}

EXPORT(doublable) int doublable(int seat) { return doublableMask(G, seat & 3); }

EXPORT(set_doubles) int set_doubles(int seat, int mask) {
  seat &= 3;
  if (G.phase != 1 || (mask & ~doublableMask(G, seat))) return 0;
  pendingDbl[seat] = mask;
  return 1;
}

EXPORT(apply_doubles) int apply_doubles() {
  if (G.phase != 1) return 0;
  for (int s = 0; s < 4; s++) {
    int m = pendingDbl[s] & doublableMask(G, s);
    for (int i = 0; i < 5; i++) if (m >> i & 1) { G.dbl |= 1 << i; G.doubler[i] = s; }
    pendingDbl[s] = 0;
  }
  // A doubled card is public: everyone else knows they do not hold it.
  for (int i = 0; i < 5; i++) if (G.dbl >> i & 1) for (int s = 0; s < 4; s++) if (s != G.doubler[i]) G.excl[s] |= bit(DCARD[i]);
  G.phase = 2;
  startSt = G;
  return 1;
}

EXPORT(doubled_list) int doubled_list() {
  int n = 0;
  for (int i = 0; i < 5; i++) if (G.dbl >> i & 1) { OUT[n++] = DCARD[i]; OUT[n++] = G.doubler[i]; }
  return n;
}

// ---------- Exports: play ----------
EXPORT(get_phase) int get_phase() { return G.phase; }
EXPORT(get_contract) int get_contract() { return G.contract; }
EXPORT(get_owner) int get_owner() { return G.owner; }
EXPORT(get_turn) int get_turn() { return G.turn; }
EXPORT(get_trick_len) int get_trick_len() { return G.trickLen; }
EXPORT(get_trick_card) int get_trick_card(int i) { return G.trick[i & 3]; }
EXPORT(get_leader) int get_leader() { return G.leader; }
EXPORT(get_tricks_done) int get_tricks_done() { return G.tricksDone; }
EXPORT(get_pts) int get_pts(int s) { return G.pts[s & 3]; }
EXPORT(last_trick_card) int last_trick_card(int i) { return lastTrick[i & 3]; }
EXPORT(last_trick_leader) int last_trick_leader() { return lastLeader; }

static int listMask(u64 m) {
  int n = 0;
  for (; m; m &= m - 1) OUT[n++] = lowestBit(m);
  return n;
}

EXPORT(hand_list) int hand_list(int seat) { return listMask(G.hand[seat & 3]); }
EXPORT(dealt_list) int dealt_list(int seat) { return listMask(dealt[seat & 3]); }
EXPORT(legal_list) int legal_list(int seat) {
  seat &= 3;
  if (seat != G.turn) return 0;
  return listMask(legalMask(G, seat));
}

EXPORT(play) int play(int card) {
  if (card < 0 || card > 51 || (G.phase != 2 && G.phase != 3)) return -2;
  if (!(legalMask(G, G.turn) & bit(card))) return -2;
  int lead = G.leader, before[4];
  for (int i = 0; i < G.trickLen; i++) before[i] = G.trick[i];
  int n = G.trickLen;
  if (anyRecall() && G.contract != 4 && n && suitOf(card) != suitOf(G.trick[0]))  // shown void again
    for (int me = 0; me < 4; me++) mem.inf[me][G.turn] &= ~suitMask(suitOf(G.trick[0]));
  int r = applyMove(G, card);
  if (histLen < 256) history[histLen++] = card;
  if (G.contract != 4 && G.trickLen == 0) {
    for (int i = 0; i < n; i++) lastTrick[i] = before[i];
    lastTrick[n] = card;
    lastLeader = lead;
    if (G.phase == 2 && anyRecall()) fadeAfterTrick();
  }
  return r;
}

EXPORT(set_recall) void set_recall(int seat, int permille) {
  mem.recall[seat & 3] = permille < 0 ? 0 : permille > 1000 ? 1000 : permille;
}
EXPORT(get_recall) int get_recall(int seat) { return mem.recall[seat & 3]; }
// The played cards seat has forgotten.
EXPORT(forgotten_list) int forgotten_list(int seat) {
  int n = 0;
  for (u64 m = mem.forgot[seat & 3]; m; m &= m - 1) OUT[n++] = lowestBit(m);
  return n;
}
// The cards seat me no longer remembers seat s cannot hold.
EXPORT(forgotten_inf) int forgotten_inf(int me, int s) {
  int n = 0;
  for (u64 m = mem.inf[me & 3][s & 3]; m; m &= m - 1) OUT[n++] = lowestBit(m);
  return n;
}
// Test helper: one deal as seat imagines it now. OUT[c] is the seat holding card c, or -1 if played.
EXPORT(sample_world) int sample_world(int seat) {
  State w;
  sampleWorld(G, seat & 3, w);
  for (int c = 0; c < 52; c++) {
    OUT[c] = -1;
    for (int s = 0; s < 4; s++) if (w.hand[s] & bit(c)) OUT[c] = s;
  }
  return 52;
}

EXPORT(pass_turn) int pass_turn() {
  if (G.phase != 3 || legalMask(G, G.turn)) return 0;
  applyPass(G);
  if (histLen < 256) history[histLen++] = PASS;
  return 1;
}

// The shown 2s as (card, holder) pairs.
EXPORT(shown_list) int shown_list() {
  int n = 0;
  for (u64 m = G.shown; m; m &= m - 1) {
    int c = lowestBit(m);
    for (int s = 0; s < 4; s++) if (G.hand[s] & bit(c)) { OUT[n++] = c; OUT[n++] = s; }
  }
  return n;
}

EXPORT(layout_list) int layout_list() {
  for (int s = 0; s < 4; s++) { OUT[2 * s] = G.lo[s]; OUT[2 * s + 1] = G.hi[s]; }
  return 8;
}

EXPORT(finish_order) int finish_order() {
  for (int i = 0; i < G.nOut; i++) OUT[i] = G.finish[i];
  return G.nOut;
}

EXPORT(deal_result) int deal_result() {
  for (int s = 0; s < 4; s++) OUT[s] = G.pts[s];
  return G.contract >= 0 ? TOTAL[G.contract] : 0;
}

EXPORT(history_len) int history_len() { return histLen; }
EXPORT(history_card) int history_card(int i) { return i >= 0 && i < histLen ? history[i] : -1; }
EXPORT(history_list) int history_list() { for (int i = 0; i < histLen; i++) OUT[i] = history[i]; return histLen; }

// ---------- Playout policy ----------
// A fast rule-of-thumb player used inside the search's imagined deals. In a playout every hand is known
// (the sampled world), so the rules may look at the other hands.

static int highestIn(u64 m) { int b = -1; for (; m; m &= m - 1) { int c = lowestBit(m); if (b < 0 || rankOf(c) > rankOf(b)) b = c; } return b; }
static int lowestIn(u64 m) { int b = -1; for (; m; m &= m - 1) { int c = lowestBit(m); if (b < 0 || rankOf(c) < rankOf(b)) b = c; } return b; }
static inline u64 below(int c) { return ((1ull << rankOf(c)) - 1) << (13 * suitOf(c)); }
static inline u64 above(int c) { return suitMask(suitOf(c)) & ~below(c) & ~bit(c); }
static inline u64 others(const State& st, int me) { return (st.hand[0] | st.hand[1] | st.hand[2] | st.hand[3]) & ~st.hand[me]; }

// The card with the largest penalty in m (ties to the higher rank), or -1.
static int costliest(int contract, u64 m) {
  int b = -1, bv = 0;
  for (; m; m &= m - 1) {
    int c = lowestBit(m), v = cardBase(contract, c) * 16 + rankOf(c);
    if (cardBase(contract, c) > 0 && v > bv) { bv = v; b = c; }
  }
  return b;
}

static int layoutPolicy(const State& st, int me, u64 L) {
  u64 oth = others(st, me), mine = st.hand[me];
  int best = -1, bestV = -1000000;
  for (u64 m = L; m; m &= m - 1) {
    int c = lowestBit(m), s = suitOf(c), r = rankOf(c);
    u64 beyond;
    if (st.lo[s] < 0) beyond = suitMask(s) & ~bit(c);
    else if (r < st.lo[s]) beyond = below(c);
    else beyond = above(c);
    int v = 3 * popc(mine & beyond) - popc(oth & beyond);
    if (st.lo[s] < 0 ? (mine & (bit(c - 1) | bit(c + 1))) : (r < st.lo[s] ? (r > 0 && (mine & bit(c - 1))) : (r < 12 && (mine & bit(c + 1))))) v += 2;
    v = v * 8 + rndInt(8);
    if (v > bestV) { bestV = v; best = c; }
  }
  return best;
}

#ifndef HUNT_W
#define HUNT_W 20
#endif
static int trickPolicy(const State& st, int me, u64 L) {
  int k = st.contract;
  u64 P = penaltyCards(k), oth = others(st, me);
  if (st.trickLen == 0) {
    // Doubled cards an opponent still holds: leading under one may force it out (the hunt).
    u64 hunt = 0;
    for (int i = 0; i < 5; i++)
      if ((st.dbl >> i & 1) && !sameTeam(st.doubler[i], me) && (oth & bit(DCARD[i]))) hunt |= bit(DCARD[i]);
    int best = -1, bestV = 1 << 30;
    for (u64 m = L; m; m &= m - 1) {
      int c = lowestBit(m);
      u64 hi = oth & above(c), lo = oth & below(c);
      int v;
      if (!hi) v = 1000 + cardBase(k, c);
      else {
        v = popc(lo) * 10;
        if (!lo) v -= cardBase(k, c);
        if (hunt & above(c)) v -= HUNT_W;
      }
      v = v * 4 + rndInt(4);
      if (v < bestV) { bestV = v; best = c; }
    }
    return best;
  }
  int led = suitOf(st.trick[0]), wi = trickWinIdx(st);
  int winCard = st.trick[wi], winSeat = (st.leader + wi) & 3;
  bool partnerWins = partnership && winSeat == (me ^ 2);
  if (L & suitMask(led)) {
    u64 under = L & below(winCard), safe;
    if (under) {
      safe = under & ~P;
      if (partnerWins) return highestIn(safe ? safe : under);
      int d = costliest(k, under);
      return d >= 0 ? d : highestIn(under);
    }
    if (st.trickLen == 3) { safe = L & ~P; return highestIn(safe ? safe : L); }
    return lowestIn(L);
  }
  if (partnerWins) {
    u64 safe = L & ~P;
    if (safe) return highestIn(safe);
    return lowestIn(L);
  }
  int d = costliest(k, L);
  return d >= 0 ? d : highestIn(L);
}

static int policyMove(const State& st, int me) {
  u64 L = legalMask(st, me);
  if (!L) return -1;
  if ((rnd() & 15) == 0) return randomFromMask(L);
  return st.phase == 3 ? layoutPolicy(st, me, L) : trickPolicy(st, me, L);
}

static void playout(State& st) {
  int guard = 0;
  while ((st.phase == 2 || st.phase == 3) && guard++ < 300) {
    int c = policyMove(st, st.turn);
    if (c < 0) applyPass(st); else applyMove(st, c);
  }
}

// The objective: the seat's own score change, or its team's in partnership.
static inline float valueFor(const State& st, int me) {
  return partnership ? (float)(st.pts[me] + st.pts[me ^ 2]) : (float)st.pts[me];
}

// ---------- Sampling worlds ----------
// Deals the cards `me` cannot see to the other seats, respecting what each seat has shown it does not hold
// (voids, layout passes, cards doubled by someone else). Falls back to ignoring that after 30 failed tries.
static void sampleWorld(const State& seen, int me, State& out) {
  // Imagine from what this seat remembers: forgotten cards may still be out, forgotten voids are gone.
  State real = seen;
  real.played &= ~mem.forgot[me];
  for (int s = 0; s < 4; s++) real.excl[s] &= ~mem.inf[me][s];
  out = real;
  u64 unknown = ALL & ~real.played & ~real.hand[me];
  int need[4];
  for (int s = 0; s < 4; s++) need[s] = popc(real.hand[s]);
  need[me] = 0;
  int cards[52], n = 0;
  for (u64 m = unknown; m; m &= m - 1) cards[n++] = lowestBit(m);
  int order[52], cnt[52];
  // Cards beyond the hands' known sizes were played: a sink takes them (none with perfect memory).
  int spare = n;
  for (int s = 0; s < 4; s++) spare -= need[s];
  for (int attempt = 0; attempt < 40; attempt++) {
    bool useExcl = attempt < 30;
    for (int i = n - 1; i > 0; i--) { int j = rndInt(i + 1); int t = cards[i]; cards[i] = cards[j]; cards[j] = t; }
    for (int i = 0; i < n; i++) {
      int k = 0;
      for (int s = 0; s < 4; s++)
        if (s != me && need[s] > 0 && !(useExcl && (real.excl[s] & bit(cards[i])))) k++;
      if (spare > 0) k++;
      cnt[i] = k; order[i] = i;
    }
    for (int i = 1; i < n; i++) {  // most constrained cards first
      int x = order[i], j = i - 1;
      while (j >= 0 && cnt[order[j]] > cnt[x]) { order[j + 1] = order[j]; j--; }
      order[j + 1] = x;
    }
    int cap[4] = {need[0], need[1], need[2], need[3]}, sink = spare;
    u64 a[4] = {0, 0, 0, 0};
    a[me] = real.hand[me];
    bool ok = true;
    for (int i = 0; i < n && ok; i++) {
      int c = cards[order[i]];
      int tot = sink > 0 ? sink : 0;
      for (int s = 0; s < 4; s++)
        if (s != me && cap[s] > 0 && !(useExcl && (real.excl[s] & bit(c)))) tot += cap[s];
      if (tot == 0) { ok = false; break; }
      int r = rndInt(tot);
      if (sink > 0) { if (r < sink) { sink--; continue; } r -= sink; }
      for (int s = 0; s < 4; s++) {
        if (s == me || cap[s] <= 0 || (useExcl && (real.excl[s] & bit(c)))) continue;
        if (r < cap[s]) { a[s] |= bit(c); cap[s]--; break; }
        r -= cap[s];
      }
    }
    if (ok) {
      for (int s = 0; s < 4; s++) out.hand[s] = a[s];
      if (spare) { out.played = ALL & ~(a[0] | a[1] | a[2] | a[3]); out.taken &= out.played; }
      return;
    }
  }
  // Every attempt failed (it does not happen in practice): keep the true hands, with played matching them.
  if (spare) { out.played = ALL & ~(out.hand[0] | out.hand[1] | out.hand[2] | out.hand[3]); out.taken &= out.played; }
}

// ---------- Search ----------
static int moveList[16];
static float moveScore[16];
static float moveOwn[16];  // the seat's own points per card, for the Lone wolf style

static int evaluate(const State& st, int me, int sims) {
  u64 L = legalMask(st, me);
  int n = 0;
  for (u64 m = L; m; m &= m - 1) moveList[n++] = lowestBit(m);
  for (int i = 0; i < n; i++) moveScore[i] = moveOwn[i] = 0;
  if (sims < 1) sims = 1;
  if (sims > 4000) sims = 4000;
  State world, sim;
  for (int w = 0; w < sims; w++) {
    sampleWorld(st, me, world);
    for (int i = 0; i < n; i++) {
      sim = world;
      applyMove(sim, moveList[i]);
      playout(sim);
      moveScore[i] += valueFor(sim, me);
      moveOwn[i] += (float)sim.pts[me];
    }
  }
  for (int i = 0; i < n; i++) { moveScore[i] /= sims; moveOwn[i] /= sims; }
  return n;
}

// A share of a contract's total that an average hand takes: a quarter for a player, half for a team.
static inline float fairShare(int contract) { return TOTAL[contract] / (partnership ? 2.0f : 4.0f); }

// Puts a world in play for contract k: no doubles unless dmask (seat me's), owner leads.
static void startContract(State& w, int k, int me, int dmask) {
  w.contract = k;
  w.phase = k == 4 ? 3 : 2;
  w.dbl = 0;
  for (int i = 0; i < 5; i++) w.doubler[i] = -1;
  for (int i = 0; i < 5; i++) if (dmask >> i & 1) { w.dbl |= 1 << i; w.doubler[i] = me; }
}

static float contractValue[6];

// Values each open contract for the owner: the playout result less the fair share, averaged over worlds.
static void contractValues(int me, int sims) {
  for (int k = 0; k < 6; k++) contractValue[k] = -1e9f;
  int open = remaining[me] & 63;
  if (!open) return;
  if (sims < 8) sims = 8;
  if (sims > 2000) sims = 2000;
  float sum[6] = {0, 0, 0, 0, 0, 0};
  State world, sim;
  for (int w = 0; w < sims; w++) {
    sampleWorld(G, me, world);
    for (int k = 0; k < 6; k++) {
      if (!(open >> k & 1)) continue;
      sim = world;
      startContract(sim, k, me, 0);
      playout(sim);
      sum[k] += valueFor(sim, me) - fairShare(k);
    }
  }
  for (int k = 0; k < 6; k++) if (open >> k & 1) contractValue[k] = sum[k] / sims;
}

static float doubleGain[5];

// Values each doublable card of seat me: playouts with that card doubled less playouts with no doubles.
static void doubleValues(int me, int sims) {
  int m = doublableMask(G, me);
  for (int i = 0; i < 5; i++) doubleGain[i] = 0;
  if (!m) return;
  if (sims < 8) sims = 8;
  if (sims > 2000) sims = 2000;
  State world, sim;
  for (int w = 0; w < sims; w++) {
    sampleWorld(G, me, world);
    sim = world;
    startContract(sim, G.contract, me, 0);
    playout(sim);
    float base = valueFor(sim, me);
    for (int i = 0; i < 5; i++) {
      if (!(m >> i & 1)) continue;
      sim = world;
      startContract(sim, G.contract, me, 1 << i);
      playout(sim);
      doubleGain[i] += valueFor(sim, me) - base;
    }
  }
  for (int i = 0; i < 5; i++) doubleGain[i] /= sims;
}

// ---------- Styles ----------
// Every style plays to Steady's objective; a style's habit is played instead of the search's best when it is
// within the style's tolerance of the best and a roll is below its rate (design: the Trex design spec).
// Ids: 0 Steady, 1 Careful, 2 Gambler, 3 Team player, 4 Lone wolf.

// Moods: in the last kingdom with the bot's side ahead, half the tolerance and rate; far behind before it,
// more of both.
static Style moodDials(int me) {
  Style d = styles[me];
  if (d.id == 0 || d.rate <= 0) return d;
  // In partnership both partners' seats hold the team's total.
  float mine = totals[me], lead = -1e9f;
  for (int s = 0; s < 4; s++) if (!sameTeam(s, me) && totals[s] > lead) lead = totals[s];
  if (kingdomsLeft <= 1 && mine > lead) { d.cardTol *= 0.5f; d.dblTol *= 0.5f; d.rate *= 0.5f; }
  else if (kingdomsLeft > 1 && lead - mine > 150) { d.cardTol *= 1.5f; d.dblTol *= 1.5f; d.rate += 0.1f; if (d.rate > 1) d.rate = 1; }
  return d;
}

// The cards of L that cannot take the trick in play: off-suit cards and those under the winning card.
static u64 cannotTake(const State& st, u64 L) {
  int win = st.trick[trickWinIdx(st)];
  return (L & ~suitMask(suitOf(win))) | (L & below(win));
}

// The set of legal cards the style's habit proposes now (0 for none).
static u64 habitCards(const State& st, int me, int id) {
  u64 L = legalMask(st, me);
  if (st.phase != 2 || id == 0) return 0;
  if ((id == 3 || id == 4) && !partnership) return 0;
  if (id == 4) return 0;  // Lone wolf's card is the best for its own points, chosen in cardHabit
  if (st.trickLen == 0) return 0;
  u64 P = penaltyCards(st.contract), safe = cannotTake(st, L);
  if (id == 1) {
    if (safe & P) return safe & P;
    int h = highestIn(safe);
    return h >= 0 ? bit(h) : 0;
  }
  if (id == 2) return bit(lowestIn(L));
  int wi = trickWinIdx(st), winSeat = (st.leader + wi) & 3;
  if (winSeat == (me ^ 2)) return safe & ~P;
  int d = costliest(st.contract, safe);
  return d >= 0 ? bit(d) : 0;
}

// After evaluate (n cards, best at index bi): the index of the style's habit card when it is played, else bi.
static int cardHabit(int me, int n, int bi) {
  Style d = moodDials(me);
  if (d.id == 0 || d.rate <= 0) return bi;
  u64 H = habitCards(G, me, d.id);
  int hi = -1;
  for (int i = 0; i < n; i++) {
    if (!(H >> moveList[i] & 1)) continue;
    if (d.id == 4) { if (hi < 0 || moveOwn[i] > moveOwn[hi]) hi = i; }
    else if (hi < 0 || moveScore[i] > moveScore[hi]) hi = i;
  }
  if (d.id == 4 && partnership) for (int i = 0; i < n; i++) if (hi < 0 || moveOwn[i] > moveOwn[hi]) hi = i;
  if (hi < 0 || hi == bi || moveScore[bi] - moveScore[hi] > d.cardTol) return bi;
  if (rndF() >= d.rate) return bi;
  habitN[me]++;
  return hi;
}

EXPORT(set_style) void set_style(int seat, int id) {
  if (id < 0 || id > 4) id = 0;
  styles[seat & 3] = STYLE_DIALS[id];
}
EXPORT(set_style_dials) void set_style_dials(int seat, float cardTol, float dblTol, float rate) {
  Style& d = styles[seat & 3];
  d.cardTol = cardTol; d.dblTol = dblTol; d.rate = rate;
}
EXPORT(get_style) int get_style(int seat) { return styles[seat & 3].id; }
EXPORT(habit_count) int habit_count(int seat) { return habitN[seat & 3]; }

// ---------- Exports: computer players ----------
EXPORT(set_persona) void set_persona(int seat, int sims, float noise) { personas[seat & 3] = {sims, noise}; }
EXPORT(set_totals) void set_totals(float a, float b, float c, float d) { totals[0] = a; totals[1] = b; totals[2] = c; totals[3] = d; }
EXPORT(set_remaining) void set_remaining(int seat, int mask) { remaining[seat & 3] = mask & 63; }
EXPORT(set_kingdoms_left) void set_kingdoms_left(int n) { kingdomsLeft = n; }

EXPORT(ai_contract) int ai_contract(int seat) {
  seat &= 3;
  int open = remaining[seat] & 63;
  if (!open) return -1;
#ifdef TREX_TEST_REPEAT
  return 0; // tests/trex_match.js builds an engine that repeats a played contract, to check the script stops
#endif
  if (popc((u64)open) == 1) return lowestBit((u64)open);
  const Persona& P = personas[seat];
  if (P.noise > 0 && rndF() < P.noise) return randomFromMask((u64)open);
  contractValues(seat, P.sims);
  int best = -1;
  for (int k = 0; k < 6; k++) if ((open >> k & 1) && (best < 0 || contractValue[k] > contractValue[best])) best = k;
  return best;
}

EXPORT(ai_double) int ai_double(int seat) {
  seat &= 3;
  int m = doublableMask(G, seat);
  if (!m) return 0;
  const Persona& P = personas[seat];
  doubleValues(seat, P.sims);
  int r = 0;
  for (int i = 0; i < 5; i++) if ((m >> i & 1) && doubleGain[i] > 0) r |= 1 << i;
  // Gambler: doubles a card that loses a little too.
  Style d = moodDials(seat);
  if (d.id == 2 && d.rate > 0)
    for (int i = 0; i < 5; i++)
      if ((m >> i & 1) && !(r >> i & 1) && doubleGain[i] > -d.dblTol && rndF() < d.rate) { r |= 1 << i; habitN[seat]++; }
  return r;
}

EXPORT(ai_move) int ai_move(int seat) {
  seat &= 3;
  u64 L = legalMask(G, seat);
  if (!L) return -1;
  if (popc(L) == 1) return lowestBit(L);
  const Persona& P = personas[seat];
  if (P.noise > 0 && rndF() < P.noise) return randomFromMask(L);
  int n = evaluate(G, seat, P.sims);
  int best = 0;
  for (int i = 1; i < n; i++) if (moveScore[i] > moveScore[best]) best = i;
  return moveList[cardHabit(seat, n, best)];
}

// Writes (card, value*100) pairs for every legal card of `seat`. Restores the random state.
EXPORT(analyze) int analyze(int seat, int sims) {
  u64 keep = rngS;
  int n = evaluate(G, seat & 3, sims);
  for (int i = 0; i < n; i++) { OUT[2 * i] = moveList[i]; OUT[2 * i + 1] = (int)(moveScore[i] * 100.0f); }
  rngS = keep;
  return n;
}

// The rule-of-thumb player's card, for tests and the tuning scripts.
EXPORT(policy_pick) int policy_pick(int seat) { return seat == G.turn ? policyMove(G, seat & 3) : -1; }

// ---------- Coach ----------
// (doubling bit, gain x100) for each card the seat may double. Restores the random state.
EXPORT(double_analyze) int double_analyze(int seat, int sims) {
  seat &= 3;
  int m = doublableMask(G, seat), n = 0;
  if (!m) return 0;
  u64 keep = rngS;
  doubleValues(seat, sims);
  rngS = keep;
  for (int i = 0; i < 5; i++) if (m >> i & 1) { OUT[n++] = i; OUT[n++] = (int)(doubleGain[i] * 100.0f); }
  return n;
}

// (contract, value x100) for each open contract of the seat, each value less the contract's fair share so
// contracts compare. Restores the random state.
EXPORT(contract_analyze) int contract_analyze(int seat, int sims) {
  seat &= 3;
  int open = remaining[seat] & 63, n = 0;
  if (!open || G.phase != 0) return 0;
  u64 keep = rngS;
  contractValues(seat, sims);
  rngS = keep;
  for (int k = 0; k < 6; k++) if (open >> k & 1) { OUT[n++] = k; OUT[n++] = (int)(contractValue[k] * 100.0f); }
  return n;
}

// ---------- Claim ----------
// At a trick boundary of a trick contract with 2 or more tricks left: the leader, when each of its cards is
// higher than every card of that suit in the other hands (no trumps, so it takes every trick); else -1.
EXPORT(claim_seat) int claim_seat() {
  claimer = -1;
  if (G.phase != 2 || G.trickLen != 0 || 13 - G.tricksDone < 2) return -1;
  int s = G.leader;
  u64 oth = others(G, s);
  for (u64 m = G.hand[s]; m; m &= m - 1) if (oth & above(lowestBit(m))) return -1;
  claimer = s;
  return s;
}

// Plays the next card of the claim: the claimer its highest card, the others their lowest card of the
// suit led, else their lowest card. Returns play's result, -2 without a claim in progress.
EXPORT(claim_move) int claim_move() {
  if (G.phase != 2 || claimer < 0) return -2;
  int t = G.turn;
  u64 h = G.hand[t];
  int c;
  if (t == claimer) c = highestIn(h);
  else {
    u64 f = h & suitMask(suitOf(G.trick[0]));
    c = lowestIn(f ? f : h);
  }
  return play(c);
}

// ---------- Perfect-play solver (hand review) ----------
// Values are the score change of seat ddMe's side (its team in partnership, the seat alone otherwise)
// with all hands visible; that side maximises and everyone else minimises. Whole points, as ints.
struct DDE { u64 key; short val; signed char flag, best; unsigned short gen; };
static const int DD_BITS = 18;
static DDE DT[1 << DD_BITS];
static unsigned short ddGen = 1, ddGenCounter = 1;
static long long ddNodes, ddLimit;
static bool ddAborted, ddApprox;
static int ddApproxRoot, ddApproxDepth, ddMe;
static const int DD_LEAF_EXACT = 16;  // estimates play out to this many cards, then solve exactly
static const int DD_INF = 100000;
enum { DD_EXACT = 1, DD_LOWER = 2, DD_UPPER = 3 };
static unsigned short ddNextGen() { if (++ddGenCounter == 0) ddGenCounter = 1; return ddGenCounter; }

static inline bool ddSide(int p) { return sameTeam(p, ddMe); }
static inline int ddVal(const State& st) { int v = 0; for (int p = 0; p < 4; p++) if (ddSide(p)) v += st.pts[p]; return v; }
static int ddCardsLeft(const State& st) { return popc(st.hand[0] | st.hand[1] | st.hand[2] | st.hand[3]); }

// Bounds on the side's final value from what is still to be given out.
static void ddBounds(const State& st, int& lo, int& hi) {
  lo = hi = ddVal(st);
  if (st.phase == 4) return;
  if (st.phase == 3) {
    static const int FIN[4] = {200, 150, 100, 50};
    int k = 0;
    for (int p = 0; p < 4; p++) if (!(st.outMask >> p & 1) && ddSide(p)) k++;
    for (int i = 0; i < k; i++) { lo += FIN[3 - i]; hi += FIN[st.nOut + i]; }
    return;
  }
  u64 open = penaltyCards(st.contract) & ~st.taken;
  for (; open; open &= open - 1) {
    int c = lowestBit(open), b = cardBase(st.contract, c), di = dIndex(c), mn = 0, mx = 0;
    bool first = true;
    for (int w = 0; w < 4; w++) for (int l = 0; l < 4; l++) {  // every taker and leader of the trick
      int d = 0;
      if (di >= 0 && (st.dbl >> di & 1)) {
        int dd = st.doubler[di], dv = di == 0 ? 75 : 25;
        int g = !sameTeam(dd, w) ? dd : !sameTeam(dd, l) ? l : -1;
        if (g < 0) d = ddSide(w) ? -b : 0;
        else d = (ddSide(w) ? -(b + dv) : 0) + (ddSide(g) ? dv : 0);
      } else d = ddSide(w) ? -b : 0;
      if (first || d < mn) mn = d;
      if (first || d > mx) mx = d;
      first = false;
    }
    lo += mn; hi += mx;
  }
  if (st.contract == 3 || st.contract == 5) lo -= 15 * (13 - st.tricksDone);
}

static u64 mix64(u64 x) { x ^= x >> 33; x *= 0xff51afd7ed558ccdull; x ^= x >> 33; x *= 0xc4ceb9fe1a85ec53ull; x ^= x >> 33; return x; }
// The hands decide what was taken (at a trick boundary) and who is out (in the layout); add the leader or
// the seat on turn, the layout's ends and whose side is valued.
static u64 ddKey(const State& st) {
  u64 k = mix64(st.hand[0]) ^ mix64(st.hand[1] ^ 0x9E3779B97F4A7C15ull) ^ mix64(st.hand[2] ^ 0xC2B2AE3D27D4EB4Full) ^
          mix64(st.hand[3] ^ 0x165667B19E3779F9ull);
  u64 x = (u64)st.turn * 4 + (u64)(partnership ? (ddMe & 1) : ddMe);
  if (st.phase == 3) for (int s = 0; s < 4; s++) x = x * 256 + (u64)((st.lo[s] + 1) * 14 + st.hi[s] + 1);
  return k ^ mix64(x * 0x27D4EB2F165667C5ull + 0x51ED27);
}

// Cards of one suit in one hand with no card between them still out elsewhere win and lose the same
// tricks; keep the lowest of each run, joining only cards with the same penalty and doubled state.
static u64 ddReduce(const State& st, int p, u64 L) {
  if (st.phase == 3) return L;
  u64 trickCards = 0;
  for (int i = 0; i < st.trickLen; i++) trickCards |= bit(st.trick[i]);
  u64 transparent = (st.played & ~trickCards) | st.hand[p];
  u64 res = 0;
  for (int s = 0; s < 4; s++) {
    int prev = -1;
    for (u64 m = L & suitMask(s); m; m &= m - 1) {
      int c = lowestBit(m);
      if (prev >= 0 && cardBase(st.contract, c) == 0 && cardBase(st.contract, prev) == 0) {
        u64 between = (bit(c) - 1) & ~((bit(prev) << 1) - 1);
        if ((between & ~transparent) == 0) continue;
      }
      res |= bit(c);
      prev = c;
    }
  }
  return res;
}

// The highest legal card when every legal card is interchangeable (the page's "play equivalent cards"), else -1.
EXPORT(auto_card) int auto_card(int seat) {
  seat &= 3;
  if (G.phase != 2 || G.turn != seat) return -1;
  u64 L = legalMask(G, seat);
  // Only a run of consecutive ranks: a gap left by a played card would remind the player it is gone.
  if (popc(L) < 2 || ((L + (L & (0 - L))) & L) || popc(ddReduce(G, seat, L)) != 1) return -1;
  return highestBit(L);
}

// Moves most likely to be best first: the table's best move, ducking under the winner, dropping penalties.
static int ddOrder(const State& st, int p, u64 L, int* mv, int ttBest) {
  int key[13], n = 0;
  int win = st.phase == 2 && st.trickLen ? st.trick[trickWinIdx(st)] : -1;
  for (u64 m = L; m; m &= m - 1) {
    int c = lowestBit(m), r = rankOf(c), k;
    if (st.phase == 3) k = r;
    else if (win < 0) k = -r;
    else if (suitOf(c) == suitOf(win)) k = rankOf(c) < rankOf(win) ? 50 + r : -r;
    else k = cardBase(st.contract, c) * 16 + r;
    if (c == ttBest) k = 100000;
    mv[n] = c; key[n] = k; n++;
  }
  for (int i = 1; i < n; i++) {
    int c = mv[i], k = key[i], j = i - 1;
    while (j >= 0 && key[j] < k) { mv[j + 1] = mv[j]; key[j + 1] = key[j]; j--; }
    mv[j + 1] = c; key[j + 1] = k;
  }
  return n;
}

static int ddSearch(const State& st, int alpha, int beta);
// Estimate: play on with the bots' playout policy, then solve the last cards exactly.
static int ddLeaf(const State& st) {
  State sim = st;
  int guard = 0;
  while ((sim.phase == 2 || sim.phase == 3) && ddCardsLeft(sim) > DD_LEAF_EXACT && guard++ < 300) {
    int c = policyMove(sim, sim.turn);
    if (c < 0) applyPass(sim); else applyMove(sim, c);
  }
  if (sim.phase == 4) return ddVal(sim);
  ddApprox = false;
  int v = ddSearch(sim, -DD_INF, DD_INF);
  ddApprox = true;
  return v;
}

static int ddSearch(const State& st, int alpha, int beta) {
  int lo, hi;
  ddBounds(st, lo, hi);
  if (lo == hi) return lo;
  if (hi <= alpha) return hi;
  if (lo >= beta) return lo;
  if (++ddNodes > ddLimit) { ddAborted = true; return 0; }
  if (ddApprox && ddCardsLeft(st) > DD_LEAF_EXACT &&
      (st.phase == 3 ? 52 - ddCardsLeft(st) - ddApproxRoot >= 4 * ddApproxDepth
                     : st.trickLen == 0 && st.tricksDone - ddApproxRoot >= ddApproxDepth))
    return ddLeaf(st);
  int p = st.turn;
  u64 L = legalMask(st, p);
  if (!L) { State ch = st; applyPass(ch); return ddSearch(ch, alpha, beta); }
  int cur = ddVal(st);
  DDE* e = 0;
  u64 key = 0;
  int ttBest = -1;
  if (st.trickLen == 0) {
    key = ddKey(st);
    e = &DT[key & ((1u << DD_BITS) - 1)];
    if (e->key == key && e->gen == ddGen) {
      int v = e->val + cur;
      ttBest = e->best;
      if (e->flag == DD_EXACT) return v;
      if (e->flag == DD_LOWER && v > alpha) alpha = v;
      else if (e->flag == DD_UPPER && v < beta) beta = v;
      if (alpha >= beta) return v;
    }
  }
  int a0 = alpha, b0 = beta;
  bool isMax = ddSide(p);
  int mv[13];
  int n = ddOrder(st, p, ddReduce(st, p, L), mv, ttBest);
  int best = isMax ? -DD_INF - 1 : DD_INF + 1, bestCard = mv[0];
  for (int i = 0; i < n; i++) {
    State ch = st;
    applyMove(ch, mv[i]);
    int v = ddSearch(ch, alpha, beta);
    if (ddAborted) return 0;
    if (isMax) { if (v > best) { best = v; bestCard = mv[i]; } if (best > alpha) alpha = best; }
    else { if (v < best) { best = v; bestCard = mv[i]; } if (best < beta) beta = best; }
    if (alpha >= beta) break;
  }
  if (e) {
    e->key = key; e->val = (short)(best - cur); e->gen = ddGen; e->best = (signed char)bestCard;
    e->flag = best <= a0 ? DD_UPPER : (best >= b0 ? DD_LOWER : DD_EXACT);
  }
  return best;
}

// Test helper: the exact value for the side of the seat on turn, from the live position, or -100000 over budget.
EXPORT(dd_solve_current) int dd_solve_current(int nodeLimitK) {
  if (G.phase != 2 && G.phase != 3) return -100000;
  u64 keepRng = rngS;
  ddMe = G.turn;
  ddGen = ddNextGen(); ddNodes = 0; ddLimit = (long long)nodeLimitK * 1000; ddAborted = false; ddApprox = false;
  int v = ddSearch(G, -DD_INF, DD_INF);
  rngS = keepRng;
  return ddAborted ? -100000 : v;
}

static unsigned short ddGenExact, ddGenApprox;
static bool ddFresh = false;  // false after dd_done: the next analysis starts with fresh tables

// Values every legal card of the seat on turn: seat me's side's score change with perfect play (x10), and
// a status (0 exact, 1 estimated, 2 unknown).
static int ddScore(const State& st, int me, int nodeLimitK, int approxDepth, int* cards, int* vals, int* stats) {
  if (!ddFresh) { ddGenExact = ddNextGen(); ddGenApprox = ddNextGen(); ddFresh = true; }
  u64 keepRng = rngS;
  ddMe = me;
  int n = 0, repVal[52], repStat[52];
  u64 L = legalMask(st, st.turn), reps = ddReduce(st, st.turn, L);
  for (u64 m = L; m; m &= m - 1) {
    int c = lowestBit(m), rep = c;
    if (!(reps & bit(c))) rep = highestBit(reps & suitMask(suitOf(c)) & (bit(c) - 1));
    if (rep == c) {
      State ch = st;
      applyMove(ch, c);
      ddGen = ddGenExact; ddNodes = 0; ddLimit = (long long)nodeLimitK * 1000; ddAborted = false; ddApprox = false;
      // On the first trick of a trick contract the exact search almost never finishes inside the budget,
      // so go straight to the estimate.
      bool skipExact = approxDepth > 0 && ch.phase == 2 && ch.tricksDone == 0;
      int f = skipExact ? 0 : ddSearch(ch, -DD_INF, DD_INF), status = 0;
      if (skipExact) ddAborted = true;
      if (ddAborted && approxDepth > 0) {
        ddGen = ddGenApprox; ddApprox = true; ddApproxDepth = approxDepth;
        ddApproxRoot = ch.phase == 3 ? 52 - ddCardsLeft(ch) : ch.tricksDone;
        ddNodes = 0; ddAborted = false;
        f = ddSearch(ch, -DD_INF, DD_INF);
        ddApprox = false; status = 1;
      }
      if (ddAborted) status = 2;
      repVal[c] = 10 * f;
      repStat[c] = status;
    } else { repVal[c] = repVal[rep]; repStat[c] = repStat[rep]; }
    cards[n] = c; vals[n] = repVal[c]; stats[n] = repStat[c]; n++;
  }
  rngS = keepRng;
  return n;
}

// The recorded deal after its first k history entries (passes included), with every hand visible.
static void ddStart(State& st, int k) {
  st = startSt;
  if (k > histLen) k = histLen;
  for (int i = 0; i < k && (st.phase == 2 || st.phase == 3); i++) {
    if (history[i] == PASS) applyPass(st); else applyMove(st, history[i]);
  }
}

EXPORT(dd_analyze) int dd_analyze(int k, int nodeLimitK, int approxDepth) {
  if (G.phase < 2) return 0;
  State st;
  ddStart(st, k);
  if (st.phase != 2 && st.phase != 3) return 0;
  int cards[13], vals[13], stats[13];
  int n = ddScore(st, st.turn, nodeLimitK, approxDepth, cards, vals, stats);
  for (int i = 0; i < n; i++) { OUT[3 * i] = cards[i]; OUT[3 * i + 1] = vals[i]; OUT[3 * i + 2] = stats[i]; }
  return n;
}

// Perfect-play line from position k for seat me's side against the rest, one card per call so the page
// can stop it; passes happen inside. In partnership every side plays its best; in individual mode the
// other three play against seat me, as in the review's values.
static State lineSt;
static bool lineApprox;
static int lineMe;
EXPORT(dd_line_start) void dd_line_start(int k, int me) {
  lineMe = me & 3;
  if (G.phase < 2) { lineSt = G; lineSt.phase = 4; } else ddStart(lineSt, k);
  lineApprox = false;
}
EXPORT(dd_line_step) int dd_line_step(int nodeLimitK, int approxDepth) {
  while (lineSt.phase == 3 && !legalMask(lineSt, lineSt.turn)) applyPass(lineSt);
  if (lineSt.phase == 2 || lineSt.phase == 3) {
    int cards[13], vals[13], stats[13];
    int n = ddScore(lineSt, lineMe, nodeLimitK, approxDepth, cards, vals, stats), best = -1;
    bool mx = sameTeam(lineSt.turn, lineMe);
    for (int i = 0; i < n; i++)
      if (stats[i] != 2 && (best < 0 || (mx ? vals[i] > vals[best] : vals[i] < vals[best]))) best = i;
    if (best < 0) best = 0;
    if (stats[best] != 0) lineApprox = true;
    applyMove(lineSt, cards[best]);
  }
  for (int s = 0; s < 4; s++) OUT[s] = lineSt.pts[s];
  OUT[4] = lineApprox ? 1 : 0;
  return lineSt.phase == 2 || lineSt.phase == 3 ? ddCardsLeft(lineSt) : 0;
}
EXPORT(dd_done) void dd_done() { ddFresh = false; }

// ---------- Save and restore (undo, replay) ----------
struct Snapshot {
  State g, start;
  u64 dealt[4], rng;
  float totals[4];
  int remaining[4], kingdomsLeft, pendingDbl[4];
  int lastTrick[4], lastLeader, histLen, history[256], redealSeat;
  Style styles[4];
  int habitN[4];
};
static Snapshot snaps[SNAP_SLOTS];

EXPORT(save_state) int save_state(int slot) {
  if (slot < 0 || slot >= SNAP_SLOTS) return 0;
  Snapshot& s = snaps[slot];
  s.g = G; s.start = startSt;
  for (int i = 0; i < 4; i++) {
    s.dealt[i] = dealt[i]; s.totals[i] = totals[i]; s.remaining[i] = remaining[i];
    s.pendingDbl[i] = pendingDbl[i]; s.lastTrick[i] = lastTrick[i];
    s.styles[i] = styles[i]; s.habitN[i] = habitN[i];
  }
  s.rng = rngS; s.kingdomsLeft = kingdomsLeft; s.lastLeader = lastLeader; s.histLen = histLen; s.redealSeat = redealSeat;
  for (int i = 0; i < 256; i++) s.history[i] = history[i];
  memSnaps[slot] = mem;
  snapUsed[slot] = true;
  return 1;
}

EXPORT(load_state) int load_state(int slot) {
  if (slot < 0 || slot >= SNAP_SLOTS || !snapUsed[slot]) return 0;
  const Snapshot& s = snaps[slot];
  mem = memSnaps[slot];
  G = s.g; startSt = s.start;
  for (int i = 0; i < 4; i++) {
    dealt[i] = s.dealt[i]; totals[i] = s.totals[i]; remaining[i] = s.remaining[i];
    pendingDbl[i] = s.pendingDbl[i]; lastTrick[i] = s.lastTrick[i];
    styles[i] = s.styles[i]; habitN[i] = s.habitN[i];
  }
  rngS = s.rng; kingdomsLeft = s.kingdomsLeft; lastLeader = s.lastLeader; histLen = s.histLen; redealSeat = s.redealSeat;
  for (int i = 0; i < 256; i++) history[i] = s.history[i];
  return 1;
}
