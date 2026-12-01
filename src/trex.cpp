// Trex engine + simulation AI. Freestanding C++ compiled to wasm32 (no libc).
// Cards: c = suit*13 + rank. Suits: 0 clubs, 1 diamonds, 2 spades, 3 hearts. Rank 0 = 2 ... 9 = J, 10 = Q,
// 11 = K, 12 = A. Seats 0..3 in play order (counterclockwise). Partners: 0+2, 1+3.
// The engine holds one deal: the owner's contract, doubling, then trick play or the Trex layout.
// Contracts: 0 King of hearts, 1 Queens, 2 Diamonds, 3 Tricks, 4 Trex (layout), 5 Complex.
// Phases: 0 choosing the contract, 1 doubling, 2 trick play, 3 layout play, 4 deal over.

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
static u64 dealt[4];
static float totals[4];
static int remaining[4] = {31, 31, 31, 31};
static int kingdomsLeft = 4;
static Persona personas[4];
static int pendingDbl[4];
static int lastTrick[4];
static int lastLeader;
static int history[256], histLen;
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

// The taker w takes card c: the base penalty, or with a double, the taker loses double and the doubler
// gains single unless the doubler (or, in partnership, the doubler's partner) took it.
static inline void takeCard(State& st, int w, int c) {
  int b = cardBase(st.contract, c);
  if (!b) return;
  int di = dIndex(c);
  if (di >= 0 && (st.dbl >> di & 1)) {
    int d = st.doubler[di];
    if (sameTeam(d, w)) st.pts[w] -= b;
    else { st.pts[w] -= 2 * b; st.pts[d] += b; }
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

// Plays card c for the seat on turn (assumed legal). Returns -1 while the trick goes on, the winner when a
// trick ends, or the seat that played in the layout.
static int applyMove(State& st, int c) {
  int seat = st.turn;
  st.hand[seat] &= ~bit(c);
  st.played |= bit(c);
  if (st.phase == 3) {
    int s = suitOf(c), r = rankOf(c);
    if (st.lo[s] < 0) st.lo[s] = st.hi[s] = r; else if (r < st.lo[s]) st.lo[s] = r; else st.hi[s] = r;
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
  for (int i = 0; i < 4; i++) { takeCard(st, w, st.trick[i]); st.taken |= bit(st.trick[i]); }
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

EXPORT(init) void init(u32 seed) {
  seedRng(seed);
  for (int s = 0; s < 4; s++) { personas[s] = {60, 0.f}; totals[s] = 0; remaining[s] = 31; }
  kingdomsLeft = 4;
  for (int i = 0; i < SNAP_SLOTS; i++) snapUsed[i] = false;
}

EXPORT(set_seed) void set_seed(u32 seed) { seedRng(seed); }
EXPORT(set_options) void set_options(int p) { partnership = p ? 1 : 0; }

// Starts a deal from the dealt hands, waiting for the owner's contract.
static void beginDeal(const u64 h[4], int owner) {
  State& st = G;
  for (int s = 0; s < 4; s++) {
    st.hand[s] = dealt[s] = h[s]; st.excl[s] = 0; st.pts[s] = 0; st.lo[s] = st.hi[s] = -1; st.finish[s] = -1;
    pendingDbl[s] = 0; lastTrick[s] = -1;
  }
  for (int i = 0; i < 5; i++) st.doubler[i] = -1;
  st.taken = st.played = 0;
  st.trickLen = st.tricksDone = 0;
  st.owner = st.leader = st.turn = owner & 3;
  st.contract = -1; st.phase = 0; st.dbl = 0;
  st.outMask = 0; st.nOut = 0;
  lastLeader = -1;
  histLen = 0;
}

EXPORT(start_deal) void start_deal(int owner) {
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

EXPORT(deal_owner7) int deal_owner7() {
  for (int s = 0; s < 4; s++) if (dealt[s] & bit(H7)) return s;
  return -1;
}

EXPORT(choose_contract) int choose_contract(int c) {
  if (G.phase != 0 || c < 0 || c > 5) return 0;
  G.contract = c;
  G.phase = (c == 0 || c == 1 || c == 5) ? 1 : (c == 4 ? 3 : 2);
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
  int r = applyMove(G, card);
  if (histLen < 256) history[histLen++] = card;
  if (G.contract != 4 && G.trickLen == 0) {
    for (int i = 0; i < n; i++) lastTrick[i] = before[i];
    lastTrick[n] = card;
    lastLeader = lead;
  }
  return r;
}

EXPORT(pass_turn) int pass_turn() {
  if (G.phase != 3 || legalMask(G, G.turn)) return 0;
  applyPass(G);
  if (histLen < 256) history[histLen++] = PASS;
  return 1;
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

// ---------- Save and restore (undo, replay) ----------
struct Snapshot {
  State g;
  u64 dealt[4], rng;
  float totals[4];
  int remaining[4], kingdomsLeft, pendingDbl[4];
  int lastTrick[4], lastLeader, histLen, history[256];
};
static Snapshot snaps[SNAP_SLOTS];

EXPORT(save_state) int save_state(int slot) {
  if (slot < 0 || slot >= SNAP_SLOTS) return 0;
  Snapshot& s = snaps[slot];
  s.g = G;
  for (int i = 0; i < 4; i++) {
    s.dealt[i] = dealt[i]; s.totals[i] = totals[i]; s.remaining[i] = remaining[i];
    s.pendingDbl[i] = pendingDbl[i]; s.lastTrick[i] = lastTrick[i];
  }
  s.rng = rngS; s.kingdomsLeft = kingdomsLeft; s.lastLeader = lastLeader; s.histLen = histLen;
  for (int i = 0; i < 256; i++) s.history[i] = history[i];
  snapUsed[slot] = true;
  return 1;
}

EXPORT(load_state) int load_state(int slot) {
  if (slot < 0 || slot >= SNAP_SLOTS || !snapUsed[slot]) return 0;
  const Snapshot& s = snaps[slot];
  G = s.g;
  for (int i = 0; i < 4; i++) {
    dealt[i] = s.dealt[i]; totals[i] = s.totals[i]; remaining[i] = s.remaining[i];
    pendingDbl[i] = s.pendingDbl[i]; lastTrick[i] = s.lastTrick[i];
  }
  rngS = s.rng; kingdomsLeft = s.kingdomsLeft; lastLeader = s.lastLeader; histLen = s.histLen;
  for (int i = 0; i < 256; i++) history[i] = s.history[i];
  return 1;
}
