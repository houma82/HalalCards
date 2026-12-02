// Tarneeb engine: rules, bidding, scoring and computer players. Freestanding C++ (no libc,
// no allocation) compiled to WebAssembly. Seats 0 to 3 play in order; partners are s and s+2.
typedef unsigned long long u64;
typedef unsigned int u32;
#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

static inline int popc(u64 x) { return __builtin_popcountll(x); }
static inline int lowestBit(u64 x) { return __builtin_ctzll(x); }
static inline int highestBit(u64 x) { return 63 - __builtin_clzll(x); }
static inline u64 bit(int c) { return 1ull << c; }
static inline int suitOf(int c) { return c / 13; }
static inline int rankOf(int c) { return c % 13; }
static inline u64 suitMask(int s) { return 0x1FFFull << (13 * s); }
static inline u64 above(int c) { return ~((bit(c) << 1) - 1); } // cards with a higher index
static const u64 ALL = (1ull << 52) - 1;

static u64 rngS = 1;
static u64 rnd() { rngS ^= rngS << 13; rngS ^= rngS >> 7; rngS ^= rngS << 17; return rngS; }
static float rndF() { return (float)(rnd() >> 40) / 16777216.0f; }
static int rndInt(int n) { return (int)((rnd() >> 33) % (u64)n); }
static int nthBit(u64 m, int k) { while (k--) m &= m - 1; return lowestBit(m); }

static int OUT[256];

struct State {
  u64 hand[4], voids[4], played, playedBy[4];
  int trick[4], trickLen, leader, turn, tricksDone, tricks[2], trump;
};

static u64 legalMask(const State& st, int p) {
  u64 h = st.hand[p];
  if (st.trickLen == 0) return h;
  u64 f = h & suitMask(suitOf(st.trick[0]));
  return f ? f : h;
}

static int trickWinIdx(const State& st) {
  int w = 0;
  for (int i = 1; i < st.trickLen; i++) {
    int c = st.trick[i], b = st.trick[w];
    if ((suitOf(c) == st.trump && suitOf(b) != st.trump) || (suitOf(c) == suitOf(b) && rankOf(c) > rankOf(b))) w = i;
  }
  return w;
}

// Returns the trick winner when the card completes a trick, else -1.
static int applyMove(State& st, int c) {
  int p = st.turn;
  if (st.trickLen && suitOf(c) != suitOf(st.trick[0])) st.voids[p] |= suitMask(suitOf(st.trick[0]));
  st.hand[p] &= ~bit(c);
  st.played |= bit(c);
  st.playedBy[p] |= bit(c);
  st.trick[st.trickLen++] = c;
  if (st.trickLen < 4) { st.turn = (p + 1) & 3; return -1; }
  int w = (st.leader + trickWinIdx(st)) & 3;
  st.tricks[w & 1]++;
  st.tricksDone++;
  st.trickLen = 0;
  st.leader = st.turn = w;
  return w;
}

// ---------- Game state ----------
static State G;
static int phase; // 0 bidding, 1 choosing trumps, 2 playing, 3 hand over, 4 thrown in
static int optScoring = 0, optKaboot = 1, optSuitLimit = 1;
static int bidTurn, highBid, highBidder, highSuit, bidOf[4], bidSuit[4];
static int lastTrick[4], lastLeader;
static int bidLog[40][3], bidLogN; // seat, bid (0 a pass), lowest legal bid at that moment
static int totals[2], target = 41;  // game scores before this hand, for score-aware bidding
// Table dealing: each team's tricks in the order won, for building the next deal like a real table.
static int optShuffle = 0, tableReady = 0; // 0 a full shuffle, else that many overhand shuffles
static int pile[2][52], pileN[2];
// Hand record for the review and Copy hand.
static u64 dealt[4];
static int hist[52], histLen, bidLogSuit[40];

static bool legalBid(int seat, int b, int s) {
  if (b < 7 || b > 13 || b <= highBid) return false;
  if (!optSuitLimit) return true;
  if (s < 0 || s > 3) return false;
  return b > popc(G.hand[seat] & suitMask(s));
}

static void startPlay() {
  phase = 2;
  G.leader = G.turn = highBidder;
}

// Writes the hand's score change per team into d; returns the team that took all 13 tricks, or -1.
static int scoreHand(const int tricks[2], int bidder, int bid, int d[2]) {
  int bt = bidder & 1;
  d[0] = d[1] = 0;
  if (tricks[bt] >= bid) d[bt] = optScoring ? tricks[bt] : bid;
  else { d[bt] = -bid; d[1 - bt] = tricks[1 - bt]; }
  return bid == 13 && tricks[bt] == 13 ? bt : -1; // only a made bid of 13 wins the game
}

// ---------- Computer players ----------
struct Persona { int sims; float noise; int mode; }; // mode: bit 1 reads bids, bit 2 bids by expected game value, bit 4 knows table dealing's hand shapes
static Persona personas[4];
static void initPersonas() { for (int s = 0; s < 4; s++) personas[s] = {60, 0.05f, 0}; }
static void clearMemory();

// ---------- Styles: habits played after the search when nearly as good (see the personalities spec) ----------
struct Style { int id; float cardTol, bidTol, rate; }; // id 0 Steady, 1 Bold bidder, 2 Cautious, 3 Partner's backer, 4 Spoiler
static Style styles[4];
static int habitN[4];
// Card tolerance (points), bid tolerance (game value), habit rate; tuned against Steady (see CLAUDE.md).
static const float STYLE_DIALS[5][3] = { {0, 0, 0}, {0.5f, 0.015f, 0.8f}, {1.0f, 0.03f, 0.8f}, {1.0f, 0.03f, 0.9f}, {1.5f, 0.045f, 1.0f} };
static void initStyles() { for (int s = 0; s < 4; s++) { styles[s] = {0, 0, 0, 0}; habitN[s] = 0; } }

// Near the end (7 points or fewer to go) a team is careful; far behind, bolder.
static void moodDials(int seat, float& tol, float& rate) {
  int t = seat & 1;
  if (target - totals[t] <= 7) { tol *= 0.5f; rate *= 0.5f; }
  else if (rate > 0 && totals[1 - t] - totals[t] >= (target + 2) / 4) { tol *= 1.5f; rate = rate + 0.1f > 1 ? 1 : rate + 0.1f; } // rate 0 stays off
}

// Cards in m ordered by rank: lowest and highest.
static int lowestRank(u64 m) { int b = -1; for (; m; m &= m - 1) { int c = lowestBit(m); if (b < 0 || rankOf(c) < rankOf(b)) b = c; } return b; }

// Fast playout policy: simple trick-taking habits, deliberately plain (see the spec).
static int policyMove(const State& st, int p) {
  u64 L = legalMask(st, p);
  if (popc(L) == 1) return lowestBit(L);
  if ((rnd() & 15) == 0) return nthBit(L, rndInt(popc(L)));
  u64 trumps = st.trump >= 0 ? suitMask(st.trump) : 0;
  if (st.trickLen == 0) {
    u64 outs = ALL & ~st.played & ~st.hand[p];
    int bestS = -1, bestLen = 0, shortS = -1, shortLen = 99;
    for (int s = 0; s < 4; s++) {
      if (s == st.trump) continue;
      u64 m = L & suitMask(s);
      if (!m) continue;
      int len = popc(m), top = highestBit(m);
      if (!(outs & suitMask(s) & above(top)) && len > bestLen) { bestLen = len; bestS = s; }
      if (len < shortLen) { shortLen = len; shortS = s; }
    }
    if (bestS >= 0) return highestBit(L & suitMask(bestS));
    if (shortS >= 0) return lowestBit(L & suitMask(shortS));
    return lowestBit(L);
  }
  int wi = trickWinIdx(st), win = st.trick[wi];
  bool partnerWins = ((st.leader + wi) & 3) == ((p + 2) & 3);
  int led = suitOf(st.trick[0]);
  u64 follow = L & suitMask(led);
  if (follow) {
    if (partnerWins || suitOf(win) != led) return lowestBit(follow);
    u64 over = follow & above(win);
    return over ? lowestBit(over) : lowestBit(follow);
  }
  u64 tr = L & trumps;
  if (!partnerWins && tr) {
    if (suitOf(win) != st.trump) return lowestBit(tr);
    u64 over = tr & above(win);
    if (over) return lowestBit(over);
  }
  int best = -1, bestLen = 99;
  for (int s = 0; s < 4; s++) {
    if (s == st.trump) continue;
    u64 m = L & suitMask(s);
    if (m && popc(m) < bestLen) { bestLen = popc(m); best = lowestBit(m); }
  }
  return best >= 0 ? best : lowestRank(L);
}

static void rollout(State& st) { while (st.tricksDone < 13) applyMove(st, policyMove(st, st.turn)); }

// ---------- Perfect-play solver (hand review) ----------
// Values are the tricks team 0 (seats 0 and 2) takes from a position to the end of the hand with
// all hands visible, team 0 maximising and team 1 minimising.
struct DDE { u64 key; signed char val, flag, best; unsigned short gen; };
static const int DD_BITS = 18;
static DDE DT[1 << DD_BITS];
static unsigned short ddGen = 1, ddGenCounter = 1;
static long long ddNodes, ddLimit;
static bool ddAborted, ddApprox;
static int ddApproxRoot, ddApproxDepth;
static const int DD_LEAF_EXACT = 16; // estimates play out to this many cards, then solve exactly
enum { DD_EXACT = 1, DD_LOWER = 2, DD_UPPER = 3 };
static unsigned short ddNextGen() { if (++ddGenCounter == 0) ddGenCounter = 1; return ddGenCounter; }

static u64 mix64(u64 x) { x ^= x >> 33; x *= 0xff51afd7ed558ccdull; x ^= x >> 33; x *= 0xc4ceb9fe1a85ec53ull; x ^= x >> 33; return x; }
// At a trick boundary the hands, the leader and the trumps decide everything that follows.
static u64 ddKey(const State& st) {
  return mix64(st.hand[0]) ^ mix64(st.hand[1] ^ 0x9E3779B97F4A7C15ull) ^ mix64(st.hand[2] ^ 0xC2B2AE3D27D4EB4Full) ^
         mix64(st.hand[3] ^ 0x165667B19E3779F9ull) ^ mix64((u64)(st.leader * 8 + st.trump + 1) * 0x27D4EB2F165667C5ull);
}
static int ddCardsLeft(const State& st) { return popc(st.hand[0] | st.hand[1] | st.hand[2] | st.hand[3]); }

// Cards of one suit in one hand with no card between them still out elsewhere (in another hand or
// the current trick) win and lose the same tricks; keep the lowest of each run.
static u64 ddReduce(const State& st, int p, u64 L) {
  u64 trickCards = 0;
  for (int i = 0; i < st.trickLen; i++) trickCards |= bit(st.trick[i]);
  u64 transparent = (st.played & ~trickCards) | st.hand[p];
  u64 res = 0;
  for (int s = 0; s < 4; s++) {
    int prev = -1;
    for (u64 m = L & suitMask(s); m; m &= m - 1) {
      int c = lowestBit(m);
      if (prev >= 0) {
        u64 between = (bit(c) - 1) & ~((bit(prev) << 1) - 1);
        if ((between & ~transparent) == 0) continue;
      }
      res |= bit(c);
      prev = c;
    }
  }
  return res;
}

// Moves most likely to be best first: the table's best move, then winning cheaply, else low cards.
static int ddOrder(const State& st, int p, u64 L, int* mv, int ttBest) {
  int key[13], n = 0;
  int wi = st.trickLen ? trickWinIdx(st) : -1, win = wi >= 0 ? st.trick[wi] : -1;
  bool partnerWins = wi >= 0 && ((st.leader + wi) & 3) == ((p + 2) & 3);
  for (u64 m = L; m; m &= m - 1) {
    int c = lowestBit(m), r = rankOf(c), k;
    if (wi < 0) k = r;
    else {
      bool beats = (suitOf(c) == suitOf(win) && rankOf(c) > rankOf(win)) || (suitOf(c) == st.trump && suitOf(win) != st.trump);
      k = (!partnerWins && beats) ? 50 - r : -r;
    }
    if (c == ttBest) k = 1000;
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
// Estimate: play out with the bots' playout policy, then solve the last cards exactly.
static int ddLeaf(const State& st) {
  State sim = st;
  while (sim.tricksDone < 13 && ddCardsLeft(sim) > DD_LEAF_EXACT) applyMove(sim, policyMove(sim, sim.turn));
  int v = sim.tricks[0] - st.tricks[0];
  if (sim.tricksDone < 13) { ddApprox = false; v += ddSearch(sim, -1, 14); ddApprox = true; }
  return v;
}

static int ddSearch(const State& st, int alpha, int beta) {
  int rem = 13 - st.tricksDone;
  if (rem == 0) return 0;
  if (rem <= alpha) return rem; // the value is between 0 and the tricks left
  if (beta <= 0) return 0;
  if (++ddNodes > ddLimit) { ddAborted = true; return 0; }
  if (ddApprox && st.trickLen == 0 && st.tricksDone - ddApproxRoot >= ddApproxDepth && ddCardsLeft(st) > DD_LEAF_EXACT) return ddLeaf(st);
  DDE* e = 0;
  u64 key = 0;
  int ttBest = -1;
  if (st.trickLen == 0) {
    key = ddKey(st);
    e = &DT[key & ((1u << DD_BITS) - 1)];
    if (e->key == key && e->gen == ddGen) {
      ttBest = e->best;
      if (e->flag == DD_EXACT) return e->val;
      if (e->flag == DD_LOWER && e->val > alpha) alpha = e->val;
      else if (e->flag == DD_UPPER && e->val < beta) beta = e->val;
      if (alpha >= beta) return e->val;
    }
  }
  int a0 = alpha, b0 = beta, p = st.turn;
  bool isMax = (p & 1) == 0;
  int mv[13];
  int n = ddOrder(st, p, ddReduce(st, p, legalMask(st, p)), mv, ttBest);
  int best = isMax ? -1 : 14, bestCard = mv[0];
  for (int i = 0; i < n; i++) {
    State ch = st;
    int w = applyMove(ch, mv[i]);
    int gain = (w >= 0 && (w & 1) == 0) ? 1 : 0;
    int v = gain + ddSearch(ch, alpha - gain, beta - gain);
    if (ddAborted) return 0;
    if (isMax) { if (v > best) { best = v; bestCard = mv[i]; } if (best > alpha) alpha = best; }
    else { if (v < best) { best = v; bestCard = mv[i]; } if (best < beta) beta = best; }
    if (alpha >= beta) break;
  }
  if (e) {
    e->key = key; e->val = (signed char)best; e->gen = ddGen; e->best = (signed char)bestCard;
    e->flag = best <= a0 ? DD_UPPER : (best >= b0 ? DD_LOWER : DD_EXACT);
  }
  return best;
}

// Test helper: team 0's exact tricks from the live position to the end, or -1 over budget.
EXPORT(dd_solve_current) int dd_solve_current(int nodeLimitK) {
  u64 keepRng = rngS;
  ddGen = ddNextGen(); ddNodes = 0; ddLimit = (long long)nodeLimitK * 1000; ddAborted = false; ddApprox = false;
  int v = ddSearch(G, -1, 14);
  rngS = keepRng;
  return ddAborted ? -1 : v;
}

static unsigned short ddGenExact, ddGenApprox;
static bool ddFresh = false; // false after dd_done: the next analysis starts with fresh tables

// Values every legal card of the player to move: the mover's team's tricks for the whole hand with
// perfect play from here (x10), and a status (0 exact, 1 estimated, 2 unknown).
static int ddScore(const State& st, int nodeLimitK, int approxDepth, int* cards, int* vals, int* stats) {
  if (!ddFresh) { ddGenExact = ddNextGen(); ddGenApprox = ddNextGen(); ddFresh = true; }
  u64 keepRng = rngS;
  int team = st.turn & 1, n = 0, repVal[52], repStat[52];
  u64 L = legalMask(st, st.turn), reps = ddReduce(st, st.turn, L);
  for (u64 m = L; m; m &= m - 1) {
    int c = lowestBit(m), rep = c;
    if (!(reps & bit(c))) rep = highestBit(reps & suitMask(suitOf(c)) & (bit(c) - 1));
    if (rep == c) {
      State ch = st;
      applyMove(ch, c);
      ddGen = ddGenExact; ddNodes = 0; ddLimit = (long long)nodeLimitK * 1000; ddAborted = false; ddApprox = false;
      int f = ddSearch(ch, -1, 14), status = 0;
      if (ddAborted && approxDepth > 0) {
        ddGen = ddGenApprox; ddApprox = true; ddApproxRoot = ch.tricksDone; ddApproxDepth = approxDepth;
        ddNodes = 0; ddAborted = false;
        f = ddSearch(ch, -1, 14);
        ddApprox = false; status = 1;
      }
      if (ddAborted) status = 2;
      int t0 = ch.tricks[0] + f;
      repVal[c] = 10 * (team == 0 ? t0 : 13 - t0);
      repStat[c] = status;
    } else { repVal[c] = repVal[rep]; repStat[c] = repStat[rep]; }
    cards[n] = c; vals[n] = repVal[c]; stats[n] = repStat[c]; n++;
  }
  rngS = keepRng;
  return n;
}

// The recorded hand after its first k cards, with every hand visible.
static void ddStart(State& st, int k) {
  for (int s = 0; s < 4; s++) { st.hand[s] = dealt[s]; st.voids[s] = 0; st.playedBy[s] = 0; }
  st.played = 0; st.trickLen = 0; st.tricksDone = 0; st.tricks[0] = st.tricks[1] = 0;
  st.trump = G.trump; st.leader = st.turn = highBidder < 0 ? 0 : highBidder;
  if (k > histLen) k = histLen;
  for (int i = 0; i < k; i++) applyMove(st, hist[i]);
}

EXPORT(dd_analyze) int dd_analyze(int k, int nodeLimitK, int approxDepth) {
  if (phase != 2 && phase != 3) return 0;
  State st;
  ddStart(st, k);
  if (st.tricksDone >= 13) return 0;
  int cards[13], vals[13], stats[13];
  int n = ddScore(st, nodeLimitK, approxDepth, cards, vals, stats);
  for (int i = 0; i < n; i++) { OUT[3 * i] = cards[i]; OUT[3 * i + 1] = vals[i]; OUT[3 * i + 2] = stats[i]; }
  return n;
}

// Perfect-play line from position k, one card per call so the page can stop it.
static State lineSt;
static bool lineApprox;
EXPORT(dd_line_start) void dd_line_start(int k) { ddStart(lineSt, k); lineApprox = false; }
EXPORT(dd_line_step) int dd_line_step(int nodeLimitK, int approxDepth) {
  if ((phase == 2 || phase == 3) && lineSt.tricksDone < 13) {
    int cards[13], vals[13], stats[13];
    int n = ddScore(lineSt, nodeLimitK, approxDepth, cards, vals, stats), best = -1;
    for (int i = 0; i < n; i++) if (stats[i] != 2 && (best < 0 || vals[i] > vals[best])) best = i;
    if (best < 0) best = 0;
    if (stats[best] != 0) lineApprox = true;
    applyMove(lineSt, cards[best]);
  }
  OUT[0] = lineSt.tricks[0]; OUT[1] = lineSt.tricks[1]; OUT[2] = lineApprox ? 1 : 0;
  return ddCardsLeft(lineSt);
}
EXPORT(dd_done) void dd_done() { ddFresh = false; }

// The hand's value for team t: its score change minus the opponents', with a made 13 worth a win.
static float handValue(const State& st, int t, int bidder, int bid) {
  int d[2];
  int k = scoreHand(st.tricks, bidder, bid, d);
  if (optKaboot && k >= 0) return k == t ? 100.f : -100.f;
  return (float)(d[t] - d[1 - t]);
}

// Deals the cards `me` cannot see, consistent with the known voids; the most constrained seats first.
static bool dealRespectingVoids(const State& real, int me, State& out);
// ---------- Memory ----------
// Bots may forget played cards and voids, by importance and age, as people do. mem.recall[s] is the per mille
// chance per finished trick that seat s forgets a small card; 0 is perfect memory and draws no random
// numbers, so a perfect bot plays exactly as before.
struct Memory { int recall[4]; u64 forgot[4], inf[4][4]; };  // inf[me][s]: the voids of s that me forgot
static Memory mem;
static const int FADE_FAST = 6, FADE_MED = 3, FADE_SLOW = 1, FADE_DIV = 6000;
static void clearMemory() { for (int s = 0; s < 4; s++) { mem.forgot[s] = 0; for (int t = 0; t < 4; t++) mem.inf[s][t] = 0; } }
static bool anyRecall() { return mem.recall[0] | mem.recall[1] | mem.recall[2] | mem.recall[3]; }
static int fadeWeight(int c) { return (G.trump >= 0 && suitOf(c) == G.trump) ? FADE_SLOW : rankOf(c) >= 11 ? FADE_MED : FADE_FAST; }  // trumps stay longest
static void fadeAfterTrick() {
  u64 last = 0;
  for (int i = 0; i < 4; i++) if (lastTrick[i] >= 0) last |= bit(lastTrick[i]);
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
        u64 k = G.voids[s] & suitMask(x) & ~mem.inf[me][s];
        if (k && rndInt(FADE_DIV) < rate * FADE_MED) mem.inf[me][s] |= k;
      }
    }
  }
}
// What seat me remembers of the table: forgotten cards may still be out, forgotten voids are gone.
static void viewOf(const State& real, int me, State& v) {
  v = real;
  v.played &= ~mem.forgot[me];
  for (int s = 0; s < 4; s++) { v.playedBy[s] &= ~mem.forgot[me]; v.voids[s] &= ~mem.inf[me][s]; }
}

static void sampleWorld(const State& real, int me, State& out) {
  out = real;
  u64 unknown = ALL & ~real.played & ~real.hand[me];
  int order[3], n = 0;
  for (int s = 0; s < 4; s++) if (s != me) order[n++] = s;
  for (int i = 0; i < 3; i++)
    for (int j = i + 1; j < 3; j++)
      if (popc(unknown & ~real.voids[order[j]]) < popc(unknown & ~real.voids[order[i]])) { int t = order[i]; order[i] = order[j]; order[j] = t; }
  for (int attempt = 0; attempt < 19; attempt++) {
    u64 rest = unknown;
    bool ok = true;
    for (int i = 0; i < 3 && ok; i++) {
      int s = order[i], need = popc(real.hand[s]);
      u64 pool = rest & ~real.voids[s];
      if (popc(pool) < need) { ok = false; break; }
      u64 got = 0;
      for (int k = 0; k < need; k++) { int c = nthBit(pool, rndInt(popc(pool))); got |= bit(c); pool &= ~bit(c); }
      out.hand[s] = got;
      rest &= ~got;
    }
    if (ok) { out.played = real.played | rest; return; }  // cards left over were played (none with perfect memory)
  }
  if (dealRespectingVoids(real, me, out)) { out.played = ALL & ~(out.hand[0] | out.hand[1] | out.hand[2] | out.hand[3]); return; }
  // Unreachable while voids come from real plays; if they ever conflict, still deal every hand in full.
  u64 rest = ALL & ~real.played & ~real.hand[me];
  for (int s = 0; s < 4; s++) {
    if (s == me) continue;
    u64 got = 0;
    for (int k = popc(real.hand[s]); k > 0; k--) { int c = nthBit(rest, rndInt(popc(rest))); got |= bit(c); rest &= ~bit(c); }
    out.hand[s] = got;
  }
  out.played = ALL & ~(out.hand[0] | out.hand[1] | out.hand[2] | out.hand[3]);
}

// Whether cards still to deal (per suit) fit the seats' room given the voids: for every set of seats,
// the cards only those seats may hold must fit in their room (Hall's condition, which is enough here).
// A sink with room `sink` stands for forgotten cards that were in fact played: it takes any card.
static bool canDeal(const int left[4], const int room[4], const u64 voids[4], int me, int sink) {
  for (int set = 1; set < (sink ? 32 : 16); set++) {
    if (set & (1 << me)) continue;
    int cap = (set & 16) ? sink : 0, need = 0;
    for (int s = 0; s < 4; s++) if (set & (1 << s)) cap += room[s];
    for (int x = 0; x < 4; x++) {
      bool onlyHere = sink == 0 || (set & 16);
      for (int s = 0; s < 4; s++) if (s != me && !(set & (1 << s)) && !(voids[s] & suitMask(x))) onlyHere = false;
      if (onlyHere) need += left[x];
    }
    if (need > cap) return false;
  }
  return true;
}

// Fallback when whole-hand draws keep failing: deal card by card, each to a seat that may hold it and
// leaves the rest dealable, chosen in proportion to the room it has left.
static bool dealRespectingVoids(const State& real, int me, State& out) {
  u64 unknown = ALL & ~real.played & ~real.hand[me];
  int room[4] = {0, 0, 0, 0}, left[4], sink = popc(unknown);
  for (int s = 0; s < 4; s++) if (s != me) { room[s] = popc(real.hand[s]); out.hand[s] = 0; sink -= room[s]; }
  for (int x = 0; x < 4; x++) left[x] = popc(unknown & suitMask(x));
  if (!canDeal(left, room, real.voids, me, sink)) return false;
  for (u64 m = unknown; m; m &= m - 1) {
    int c = lowestBit(m), x = suitOf(c), w[5] = {0, 0, 0, 0, 0}, total = 0;
    left[x]--;
    for (int s = 0; s < 4; s++) {
      if (s == me || room[s] == 0 || (real.voids[s] & suitMask(x))) continue;
      room[s]--;
      if (canDeal(left, room, real.voids, me, sink)) { w[s] = room[s] + 1; total += w[s]; }
      room[s]++;
    }
    if (sink > 0) { sink--; if (canDeal(left, room, real.voids, me, sink)) { w[4] = sink + 1; total += w[4]; } sink++; }
    if (total == 0) return false;
    int r = rndInt(total);
    for (int s = 0; s < 5; s++) {
      if (r < w[s]) { if (s < 4) { out.hand[s] |= bit(c); room[s]--; } else sink--; break; }
      r -= w[s];
    }
  }
  return true;
}

// Bid strength proxy: the team tricks one hand promises with trumps s, from simple counts, so a bid
// can be read against an imagined hand without playouts. Weights are fitted by scripts/tarneeb_bid_fit.js.
#include "tarneeb_bid_weights.h"
static const int NFEAT = 11;
static void strengthFeatures(u64 h, int s, float* f) {
  u64 t = h & suitMask(s);
  int base = 13 * s;
  f[0] = 1; f[1] = (float)popc(t);
  f[2] = (float)((t >> (base + 12)) & 1); f[3] = (float)((t >> (base + 11)) & 1);
  f[4] = (float)((t >> (base + 10)) & 1); f[5] = (float)((t >> (base + 9)) & 1);
  float sa = 0, sk = 0, sq = 0, shortS = 0, voidS = 0;
  for (int x = 0; x < 4; x++) {
    if (x == s) continue;
    u64 m = h & suitMask(x);
    int n = popc(m), b = 13 * x;
    sa += (float)((m >> (b + 12)) & 1); sk += (float)((m >> (b + 11)) & 1); sq += (float)((m >> (b + 10)) & 1);
    if (n <= 1) shortS += 1;
    if (n == 0) voidS += 1;
  }
  f[6] = sa; f[7] = sk; f[8] = sq; f[9] = shortS; f[10] = voidS;
}
static float strengthIn(u64 h, int s) { float f[NFEAT]; strengthFeatures(h, s, f); float v = 0; for (int i = 0; i < NFEAT; i++) v += BIDW[i] * f[i]; return v; }
static float bidStrength(u64 h) { float b = -99; for (int s = 0; s < 4; s++) { float v = strengthIn(h, s); if (v > b) b = v; } return b; }

// ---------- Reading bids ----------
static const float BID_TAU = 0.75f; // how softly a hand's strength must match its bids, in tricks
static float smoothStep(float x) { float y = 0.5f + 0.5f * x; return y < 0.02f ? 0.02f : y > 1.f ? 1.f : y; } // a ramp, floored above 0
// How well seat q's whole hand fits its bidding: a bid of b fits strength near b or above, a pass at
// minimum m fits strength below m. Once trumps are known, the bidder is read in the trump suit.
static float bidFit(int q, u64 h) {
  float all = bidStrength(h);
  float asBidder = (phase >= 2 && q == highBidder && G.trump >= 0) ? strengthIn(h, G.trump) : all;
  float w = 1;
  for (int i = 0; i < bidLogN; i++) {
    if (bidLog[i][0] != q) continue;
    int b = bidLog[i][1], m = bidLog[i][2];
    w *= b ? smoothStep((asBidder - ((float)b - 0.5f)) / BID_TAU) : smoothStep((((float)m - 0.5f) - all) / BID_TAU);
  }
  return w;
}
// Hand shapes under table dealing, from scripts/tarneeb_shape_fit.js: how much likelier each shape is
// than with a full shuffle. Bots that know table dealing weight imagined hands by it.
#include "tarneeb_shape_weights.h"
static float shapeWeight(u64 h) {
  int l[4];
  for (int s = 0; s < 4; s++) l[s] = popc(h & suitMask(s));
  for (int i = 1; i < 4; i++) { int x = l[i], j = i - 1; while (j >= 0 && l[j] < x) { l[j + 1] = l[j]; j--; } l[j + 1] = x; }
  for (int i = 0; i < (int)(sizeof(SHAPES) / sizeof(SHAPES[0])); i++)
    if (SHAPES[i][0] == l[0] && SHAPES[i][1] == l[1] && SHAPES[i][2] == l[2]) return SHAPEW[optShuffle <= 3 ? 1 : 0][i];
  return 1;
}
static const int CANDIDATES = 24;
static State cand[CANDIDATES];
// Like sampleWorld, then picks one of several candidates in proportion to how well its hands fit the bids.
static void sampleWorldBids(const State& real, int me, State& out) {
  float wt[CANDIDATES], sum = 0;
  for (int k = 0; k < CANDIDATES; k++) {
    sampleWorld(real, me, cand[k]);
    float w = 1;
    bool shapes = optShuffle && (personas[me].mode & 4);
    for (int q = 0; q < 4; q++) if (q != me) {
      u64 whole = cand[k].hand[q] | real.playedBy[q];
      w *= bidFit(q, whole);
      if (shapes) w *= shapeWeight(whole);
    }
    wt[k] = w; sum += w;
  }
  float r = rndF() * sum;
  for (int k = 0; k < CANDIDATES - 1; k++) { r -= wt[k]; if (r <= 0) { out = cand[k]; return; } }
  out = cand[CANDIDATES - 1];
}
static void sampleFor(int seat, State& out) {
  static State v;
  viewOf(G, seat & 3, v);
  if (personas[seat & 3].mode & 1) sampleWorldBids(v, seat & 3, out);
  else sampleWorld(v, seat & 3, out);
}

EXPORT(sample_strength) float sample_strength(int seat, int q, int n) {
  State w; float t = 0;
  for (int i = 0; i < n; i++) { sampleFor(seat, w); t += bidStrength(w.hand[q & 3] | G.playedBy[q & 3]); }
  return n > 0 ? t / (float)n : 0.f;
}
EXPORT(sample_hand) int sample_hand(int seat, int q) {
  State w; sampleFor(seat, w);
  int n = 0;
  for (u64 m = w.hand[q & 3]; m; m &= m - 1) OUT[n++] = lowestBit(m);
  return n;
}

static float U[13];
static int moveList[13];

EXPORT(set_persona) void set_persona(int seat, int sims, float noise) { personas[seat & 3].sims = sims < 1 ? 1 : sims; personas[seat & 3].noise = noise; }
EXPORT(set_bidding) void set_bidding(int seat, int mode) { personas[seat & 3].mode = mode & 7; }
EXPORT(set_style) void set_style(int seat, int style) {
  int id = style < 0 || style > 4 ? 0 : style;
  styles[seat & 3] = {id, STYLE_DIALS[id][0], STYLE_DIALS[id][1], STYLE_DIALS[id][2]};
}
EXPORT(set_style_dials) void set_style_dials(int seat, float cardTol, float bidTol, float rate) {
  Style& st = styles[seat & 3]; st.cardTol = cardTol; st.bidTol = bidTol; st.rate = rate;
}
EXPORT(get_style) int get_style(int seat) { return styles[seat & 3].id; }
EXPORT(habit_count) int habit_count(int seat) { return habitN[seat & 3]; }
EXPORT(set_totals) void set_totals(int a, int b) { totals[0] = a; totals[1] = b; }
EXPORT(set_target) void set_target(int p) { target = p > 0 ? p : 41; }

// Whether card c would win the trick in progress so far.
static bool beatsTrick(const State& st, int c) {
  if (st.trickLen == 0) return true;
  int w = st.trick[trickWinIdx(st)];
  return (suitOf(c) == st.trump && suitOf(w) != st.trump) || (suitOf(c) == suitOf(w) && rankOf(c) > rankOf(w));
}

// The suit the partner of seat last led this hand, from the play record, or -1.
static int partnerLastLed(int seat) {
  int p = (seat + 2) & 3, lead = highBidder, last = -1;
  State t; t.trump = G.trump; t.trickLen = 4;
  for (int i = 0; i < histLen; i += 4) {
    if (lead == p) last = suitOf(hist[i]);
    if (i + 4 > histLen) break;
    for (int k = 0; k < 4; k++) t.trick[k] = hist[i + k];
    lead = (lead + trickWinIdx(t)) & 3;
  }
  return last;
}

// The style's habit as a set of legal cards to choose from, or 0 when no habit applies.
static u64 habitCards(int seat, u64 L) {
  int id = styles[seat].id, tr = G.trump;
  u64 trumps = tr >= 0 ? suitMask(tr) : 0, h = G.hand[seat];
  bool leading = G.trickLen == 0;
  if (id == 1 && leading) { // Bold bidder: run the long suit
    int bs = -1, bl = 0, bh = 0;
    for (int s = 3; s >= 0; s--) {
      if (s == tr) continue;
      u64 m = h & suitMask(s);
      int len = popc(m), hi = 0;
      for (u64 x = m; x; x &= x - 1) if (rankOf(lowestBit(x)) >= 9) hi++;
      if (len > bl || (len == bl && len && hi > bh)) { bs = s; bl = len; bh = hi; }
    }
    return bs >= 0 ? L & suitMask(bs) : 0;
  }
  if (id == 2) return L & trumps ? L & ~trumps : 0; // Cautious: save trumps
  if (id == 3) { // Partner's backer
    int p = (seat + 2) & 3;
    if (!leading) {
      if (((G.leader + trickWinIdx(G)) & 3) != p) return 0;
      u64 under = 0;
      for (u64 m = L; m; m &= m - 1) if (!beatsTrick(G, lowestBit(m))) under |= bit(lowestBit(m));
      return under; // never overtake a winning partner
    }
    int s = partnerLastLed(seat);
    return s >= 0 && s != tr ? L & suitMask(s) : 0; // lead the partner's suit
  }
  if (id == 4 && leading && tr >= 0 && highBidder >= 0 && (highBidder & 1) != (seat & 1) && (h & trumps)) { // Spoiler: draw trumps
    u64 outside = trumps & ~G.played & ~h;
    int o1 = (seat + 1) & 3, o2 = (seat + 3) & 3;
    bool oppsVoid = (G.voids[o1] & trumps) && (G.voids[o2] & trumps);
    return outside && !oppsVoid ? L & trumps : 0;
  }
  return 0;
}

// After the search (U[i] summed over sims), the style may play its habit card instead of the best one.
static int cardHabit(int seat, int n, int best, int sims) {
  if (!styles[seat].id) return best;
  u64 set = habitCards(seat, legalMask(G, seat));
  int prop = -1;
  for (int i = 0; i < n; i++) if ((set & bit(moveList[i])) && (prop < 0 || U[i] > U[prop])) prop = i;
  if (prop < 0 || prop == best) return best;
  float tol = styles[seat].cardTol, rate = styles[seat].rate;
  moodDials(seat, tol, rate);
  if (rate <= 0 || (U[best] - U[prop]) / (float)sims > tol || rndF() >= rate) return best; // rate 0 draws nothing, as Steady
  habitN[seat]++;
  return prop;
}

EXPORT(ai_move) int ai_move(int seat) {
  seat &= 3;
  if (phase != 2 || seat != G.turn) return -1;
  u64 L = legalMask(G, seat);
  if (popc(L) == 1) return lowestBit(L);
  const Persona& P = personas[seat];
  if (P.noise > 0 && rndF() < P.noise) return nthBit(L, rndInt(popc(L)));
  int n = 0;
  for (u64 m = L; m; m &= m - 1) { moveList[n] = lowestBit(m); U[n++] = 0; }
  State world, sim;
  for (int w = 0; w < P.sims; w++) {
    sampleFor(seat, world);
    for (int i = 0; i < n; i++) {
      sim = world;
      applyMove(sim, moveList[i]);
      rollout(sim);
      U[i] += handValue(sim, seat & 1, highBidder, highBid);
    }
  }
  int best = 0;
  for (int i = 1; i < n; i++) if (U[i] > U[best]) best = i;
  return moveList[cardHabit(seat, n, best, P.sims)];
}

// Coach: the card search for a seat, as ai_move runs it, with each card's average score value and tricks.
EXPORT(analyze) int analyze(int seat, int sims) {
  seat &= 3;
  if (phase != 2 || seat != G.turn) return 0;
  if (sims < 1) sims = 1;
  u64 keep = rngS;
  u64 L = legalMask(G, seat);
  int n = 0;
  float T[13];
  for (u64 m = L; m; m &= m - 1) { moveList[n] = lowestBit(m); U[n] = 0; T[n] = 0; n++; }
  State world, sim;
  for (int w = 0; w < sims; w++) {
    sampleFor(seat, world);
    for (int i = 0; i < n; i++) {
      sim = world;
      applyMove(sim, moveList[i]);
      rollout(sim);
      U[i] += handValue(sim, seat & 1, highBidder, highBid);
      T[i] += (float)sim.tricks[seat & 1];
    }
  }
  for (int i = 0; i < n; i++) {
    float u = U[i] / (float)sims * 100.f;
    OUT[3 * i] = moveList[i]; OUT[3 * i + 1] = (int)(u + (u >= 0 ? 0.5f : -0.5f)); OUT[3 * i + 2] = (int)(T[i] / (float)sims * 100.f + 0.5f);
  }
  rngS = keep;
  return n;
}

// Average tricks the team of `seat` takes with trumps s when `seat` leads, over sampled deals.
static float estimateTricks(int seat, int s, int sims) {
  float sum = 0;
  State world;
  for (int w = 0; w < sims; w++) {
    sampleFor(seat, world);
    world.trump = s; world.leader = world.turn = seat;
    world.trickLen = 0; world.tricksDone = 0; world.tricks[0] = world.tricks[1] = 0;
    rollout(world);
    sum += (float)world.tricks[seat & 1];
  }
  return sum / (float)sims;
}

EXPORT(strength_features) int strength_features(int seat, int s) {
  float f[NFEAT]; strengthFeatures(G.hand[seat & 3], s & 3, f);
  for (int i = 0; i < NFEAT; i++) OUT[i] = (int)f[i];
  return NFEAT;
}
EXPORT(est_tricks) float est_tricks(int seat, int s, int sims) { return estimateTricks(seat & 3, s & 3, sims < 1 ? 1 : sims); }
EXPORT(strength_in) float strength_in(int seat, int s) { return strengthIn(G.hand[seat & 3], s & 3); }
EXPORT(bid_strength) float bid_strength(int seat) { return bidStrength(G.hand[seat & 3]); }

// ---------- Bidding by expected game value ----------
// Chance of winning from these totals: settled once a team reaches the target, otherwise the opponents'
// distance to the target over both distances (0.5 when level).
static float scoreValue(int us, int them) {
  if (us >= target) return them >= target ? 0.5f : 1.f;
  if (them >= target) return 0.f;
  float du = (float)(target - us), dt = (float)(target - them);
  return dt / (du + dt);
}
// Game value for team t after a hand where team bt held a contract of `bid` and took `tb` tricks.
static float contractValue(int t, int bt, int bid, int tb) {
  if (optKaboot && bid == 13 && tb == 13) return bt == t ? 1.f : 0.f;
  int d[2] = {0, 0};
  if (tb >= bid) d[bt] = optScoring ? tb : bid;
  else { d[bt] = -bid; d[1 - bt] = 13 - tb; }
  return scoreValue(totals[t] + d[t], totals[1 - t] + d[1 - t]);
}
// The legal action with the highest expected game value. Each bid is valued as if it became the
// contract; a pass leaves the current high bid (valued with its bidder leading and its likely trumps).
// Every legal action's expected game value and chance of making it (pass first, then each suit's bids).
// Without the suit limit every suit packs as suit 0, so a bid appears once per suit.
// avg 0 keeps the sums, so evBid compares exactly the totals it always compared.
static int bidSims(const Persona& P) { return P.sims / 4 < 60 ? 60 : P.sims / 4; }
static int evBidAll(int seat, int* packs, float* vals, float* makes, int avg) {
  const Persona& P = personas[seat];
  // Few worlds make the best of many noisy bid values an overestimate, so every level bids from at least 60.
  int sims = bidSims(P);
  int t = seat & 1, minBid = highBid + 1 < 7 ? 7 : highBid + 1;
  float val[4][14], mk[4][14], pass = 0;
  for (int s = 0; s < 4; s++) for (int b = 0; b < 14; b++) val[s][b] = mk[s][b] = 0;
  State world, sim;
  for (int w = 0; w < sims; w++) {
    sampleFor(seat, world);
    for (int s = 0; s < 4; s++) {
      sim = world; sim.trump = s; sim.leader = sim.turn = seat; rollout(sim);
      for (int b = minBid; b <= 13; b++) { val[s][b] += contractValue(t, t, b, sim.tricks[t]); if (sim.tricks[t] >= b) mk[s][b] += 1; }
    }
    if (highBidder < 0) { pass += scoreValue(totals[t], totals[1 - t]); continue; }
    int q = highBidder, qs = 0;
    float bs = -99;
    for (int s = 0; s < 4; s++) { float v = strengthIn(world.hand[q], s); if (v > bs) { bs = v; qs = s; } }
    sim = world; sim.trump = qs; sim.leader = sim.turn = q; rollout(sim);
    pass += contractValue(t, q & 1, highBid, sim.tricks[q & 1]);
  }
  int n = 0;
  float div = avg ? (float)sims : 1.f;
  packs[n] = 0; vals[n] = pass / div; makes[n] = -1; n++;
  for (int s = 0; s < 4; s++)
    for (int b = minBid; b <= 13; b++)
      if (legalBid(seat, b, optSuitLimit ? s : 0)) { packs[n] = b * 4 + (optSuitLimit ? s : 0); vals[n] = val[s][b] / div; makes[n] = mk[s][b] / (float)sims; n++; }
  return n;
}
// Whether the partner of seat has bid this hand (bidOf turns to -1 once a player passes).
static bool partnerHasBid(int seat) {
  for (int i = 0; i < bidLogN; i++) if (bidLog[i][0] == ((seat + 2) & 3) && bidLog[i][1] > 0) return true;
  return false;
}

// After the bid search: the style may take its favourite action when within the bid tolerance of the best.
// vals are sums over div worlds; index 0 is pass.
static int bidHabit(int seat, const int* packs, const float* vals, int n, int best, float div) {
  int id = styles[seat].id;
  if (!id) return best;
  float tol = styles[seat].bidTol, rate = styles[seat].rate;
  moodDials(seat, tol, rate);
  float lim = vals[best] - tol * div;
  int prop = -1;
  if (id == 1) { // Bold bidder: the highest bid within tolerance
    for (int i = 0; i < n; i++)
      if (vals[i] >= lim && (prop < 0 || (packs[i] >> 2) > (packs[prop] >> 2) || ((packs[i] >> 2) == (packs[prop] >> 2) && vals[i] > vals[prop]))) prop = i;
  } else if (id == 2) { // Cautious: pass, else the lowest bid within tolerance
    if (vals[0] >= lim) prop = 0;
    else for (int i = 1; i < n; i++)
      if (vals[i] >= lim && (prop < 0 || (packs[i] >> 2) < (packs[prop] >> 2) || ((packs[i] >> 2) == (packs[prop] >> 2) && vals[i] > vals[prop]))) prop = i;
  } else if ((id == 3 && partnerHasBid(seat)) || (id == 4 && highBidder >= 0 && (highBidder & 1) != (seat & 1))) {
    for (int i = 1; i < n; i++) if (prop < 0 || vals[i] > vals[prop]) prop = i; // the best bid, not a pass
  }
  if (prop < 0 || prop == best || vals[prop] < lim || rate <= 0 || rndF() >= rate) return best;
  habitN[seat]++;
  return prop;
}
static int evBid(int seat) {
  int packs[60], n; float vals[60], makes[60];
  n = evBidAll(seat, packs, vals, makes, 0);
  int best = 0;
  for (int i = 1; i < n; i++) if (vals[i] > vals[best]) best = i;
  return packs[bidHabit(seat, packs, vals, n, best, (float)bidSims(personas[seat]))];
}

// Coach: the bid evaluation for a seat, each action once (without the suit limit, a bid's best suit).
EXPORT(bid_analyze) int bid_analyze(int seat) {
  seat &= 3;
  if (phase != 0 || seat != bidTurn) return 0;
  u64 keep = rngS;
  int packs[60], n; float vals[60], makes[60];
  n = evBidAll(seat, packs, vals, makes, 1);
  int m = 0;
  for (int i = 0; i < n; i++) {
    int j = 0;
    while (j < m && OUT[3 * j] != packs[i]) j++;
    int v = (int)(vals[i] * 1000.f + 0.5f), mk = packs[i] ? (int)(makes[i] * 100.f + 0.5f) : -1;
    if (j == m) { OUT[3 * m] = packs[i]; OUT[3 * m + 1] = v; OUT[3 * m + 2] = mk; m++; }
    else if (v > OUT[3 * j + 1]) { OUT[3 * j + 1] = v; OUT[3 * j + 2] = mk; }
  }
  rngS = keep;
  return m;
}

EXPORT(score_value) float score_value(int us, int them) { return scoreValue(us, them); }

// Easy bidding: the minimum bid in the suit with the best estimate, when the estimate less the margin reaches it.
static int easyPick(int seat, const float* est, const int* minB, float margin, bool needSpare) {
  int bestPack = 0;
  float bestEst = -1;
  for (int s = 0; s < 4; s++) {
    if (minB[s] > 13) continue;
    int need = (int)(est[s] - margin);
    if (needSpare && highBidder == ((seat + 2) & 3)) need -= 1; // raise a partner's bid only with a trick to spare
    if (minB[s] <= need && est[s] > bestEst) { bestEst = est[s]; bestPack = minB[s] * 4 + (optSuitLimit ? s : 0); }
  }
  return bestPack;
}
EXPORT(ai_bid) int ai_bid(int seat) {
  seat &= 3;
  if (phase != 0 || seat != bidTurn) return 0;
  const Persona& P = personas[seat];
  if (P.mode & 2) return evBid(seat);
  int sims = P.sims / 4 < 8 ? 8 : P.sims / 4;
  float margin = P.noise >= 0.15f ? 0.f : 0.5f; // Easy bids its estimate and so overbids; 1 trick threw in a quarter of deals
  float est[4]; int minB[4];
  for (int s = 0; s < 4; s++) {
    int len = popc(G.hand[seat] & suitMask(s));
    minB[s] = highBid + 1 < 7 ? 7 : highBid + 1;
    if (optSuitLimit && minB[s] <= len) minB[s] = len + 1;
    est[s] = minB[s] > 13 ? -1 : estimateTricks(seat, s, sims);
  }
  int pick = easyPick(seat, est, minB, margin, true);
  int id = styles[seat].id;
  bool oppHigh = highBidder >= 0 && (highBidder & 1) != (seat & 1);
  if (!id || (id == 4 && !oppHigh)) return pick;
  int alt = id == 1 ? easyPick(seat, est, minB, margin - 0.5f, true)   // Bold bidder: half a trick short is enough
          : id == 2 ? easyPick(seat, est, minB, margin + 0.5f, true)   // Cautious: half a trick to spare
          : id == 3 ? easyPick(seat, est, minB, margin, false)         // Partner's backer: raises without the spare trick
          : easyPick(seat, est, minB, margin - 1.f, true);             // Spoiler: outbids an opponent a trick short
  if (alt == pick) return pick;
  float tol = 0, rate = styles[seat].rate;
  moodDials(seat, tol, rate);
  if (rate <= 0 || rndF() >= rate) return pick;
  habitN[seat]++;
  return alt;
}

EXPORT(ai_trump) int ai_trump(int seat) {
  if (phase != 1) return -1;
  int sims = personas[seat & 3].sims / 4 < 8 ? 8 : personas[seat & 3].sims / 4;
  int best = 0;
  float bestEst = -1;
  for (int s = 0; s < 4; s++) { float e = estimateTricks(seat & 3, s, sims); if (e > bestEst) { bestEst = e; best = s; } }
  return best;
}

EXPORT(out_ptr) int out_ptr() { return (int)(unsigned long)OUT; }

EXPORT(init) void init(u32 seed) {
  rngS = 0x9E3779B97F4A7C15ull ^ ((u64)seed * 0xD1B54A32D192ED03ull);
  if (!rngS) rngS = 1;
  for (int i = 0; i < 8; i++) rnd();
  initPersonas();
  for (int s = 0; s < 4; s++) mem.recall[s] = 0;
  clearMemory();
  initStyles();
}

// Reseeds only the random stream (tests and the match scripts).
EXPORT(set_seed) void set_seed(u32 seed) {
  rngS = 0x9E3779B97F4A7C15ull ^ ((u64)seed * 0xD1B54A32D192ED03ull);
  if (!rngS) rngS = 1;
  for (int i = 0; i < 8; i++) rnd();
}

static int optEndMade = 0, endAt = 13;
EXPORT(set_options) void set_options(int scoring, int kabootWins, int suitLimit, int endMade) {
  optScoring = scoring ? 1 : 0; optKaboot = kabootWins ? 1 : 0; optSuitLimit = suitLimit ? 1 : 0; optEndMade = endMade ? 1 : 0;
}
// With Bid only scoring, nothing after the bid is made changes the score (a made 13 has taken every trick).
static bool madeAndDone() {
  if (!optEndMade || optScoring || highBidder < 0) return false;
  return G.tricks[highBidder & 1] >= highBid;
}

static void resetHand(int dealer) {
  for (int s = 0; s < 4; s++) { G.voids[s] = 0; G.playedBy[s] = 0; bidOf[s] = 0; bidSuit[s] = -1; }
  G.played = 0; G.trickLen = 0; G.tricksDone = 0; G.tricks[0] = G.tricks[1] = 0; G.trump = -1;
  G.leader = G.turn = (dealer + 1) & 3;
  phase = 0;
  bidTurn = (dealer + 1) & 3;
  highBid = 0; highBidder = -1; highSuit = -1;
  bidLogN = 0;
  pileN[0] = pileN[1] = 0;
  for (int s = 0; s < 4; s++) dealt[s] = G.hand[s];
  histLen = 0;
  lastLeader = -1;
  endAt = 13;
  for (int i = 0; i < 4; i++) lastTrick[i] = -1;
  clearMemory();
}

// One overhand shuffle: small packets peeled off the top land on each other, so the packets' order
// reverses while each packet stays together.
static void overhand(int* d) {
  int out[52], n = 52, i = 0;
  while (i < 52) {
    int k = 2 + rndInt(9);
    if (k > 52 - i) k = 52 - i;
    n -= k;
    for (int j = 0; j < k; j++) out[n + j] = d[i + j];
    i += k;
  }
  for (int j = 0; j < 52; j++) d[j] = out[j];
}

EXPORT(set_shuffle) void set_shuffle(int n) { optShuffle = n < 0 ? 0 : n > 9 ? 9 : n; tableReady = 0; }

EXPORT(start_hand) void start_hand(int dealer) {
  int deck[52];
  if (optShuffle && tableReady && (phase == 3 || phase == 4)) {
    int n = 0;
    if (phase == 3) { int first = rndInt(2); for (int t = 0; t < 2; t++) for (int i = 0; i < pileN[first ^ t]; i++) deck[n++] = pile[first ^ t][i]; }
    else for (int s = 0; s < 4; s++) for (u64 m = G.hand[s]; m; m &= m - 1) deck[n++] = lowestBit(m); // thrown in: hands as held, by suit
    for (int k = 0; k < optShuffle; k++) overhand(deck);
    int c = 18 + rndInt(17), cut[52];
    for (int i = 0; i < 52; i++) cut[i] = deck[(c + i) % 52];
    for (int s = 0; s < 4; s++) G.hand[s] = 0;
    for (int j = 0; j < 4; j++) for (int i = 0; i < 13; i++) G.hand[(dealer + 1 + j) & 3] |= bit(cut[13 * j + i]);
  } else {
    for (int i = 0; i < 52; i++) deck[i] = i;
    for (int i = 51; i > 0; i--) { int j = rndInt(i + 1); int t = deck[i]; deck[i] = deck[j]; deck[j] = t; }
    for (int s = 0; s < 4; s++) G.hand[s] = 0;
    for (int i = 0; i < 52; i++) G.hand[i % 4] |= bit(deck[i]);
  }
  tableReady = 1;
  resetHand(dealer);
}

// Test helper: OUT[c] is the seat that holds card c.
EXPORT(load_deal) int load_deal(int dealer) {
  u64 h[4] = {0, 0, 0, 0};
  for (int c = 0; c < 52; c++) { if (OUT[c] < 0 || OUT[c] > 3) return 0; h[OUT[c]] |= bit(c); }
  for (int s = 0; s < 4; s++) if (popc(h[s]) != 13) return 0;
  for (int s = 0; s < 4; s++) G.hand[s] = h[s];
  resetHand(dealer);
  return 1;
}

EXPORT(get_phase) int get_phase() { return phase; }
EXPORT(bid_turn) int bid_turn() { return phase == 0 ? bidTurn : -1; }
EXPORT(get_bid) int get_bid(int seat) { return bidOf[seat & 3]; }

EXPORT(legal_bids) int legal_bids(int seat) {
  int n = 0;
  for (int b = 7; b <= 13; b++)
    for (int s = 0; s < (optSuitLimit ? 4 : 1); s++)
      if (legalBid(seat & 3, b, optSuitLimit ? s : 0)) OUT[n++] = b * 4 + s;
  return n;
}

EXPORT(make_bid) int make_bid(int seat, int b, int s) {
  if (phase != 0 || seat != bidTurn) return 0;
  int minAt = highBid + 1 < 7 ? 7 : highBid + 1;
  if (b == 0) bidOf[seat] = -1;
  else {
    if (!legalBid(seat, b, optSuitLimit ? s : 0)) return 0;
    highBid = b; highBidder = seat; highSuit = optSuitLimit ? s : -1;
    bidOf[seat] = b; bidSuit[seat] = highSuit;
  }
  if (bidLogN < 40) { bidLog[bidLogN][0] = seat; bidLog[bidLogN][1] = b; bidLog[bidLogN][2] = minAt; bidLogSuit[bidLogN] = (b && optSuitLimit) ? s : -1; bidLogN++; }
  int next = -1;
  for (int i = 1; i <= 4 && next < 0; i++) {
    int q = (seat + i) & 3;
    if (bidOf[q] != -1 && q != highBidder) next = q;
  }
  if (next >= 0) { bidTurn = next; return 1; }
  if (highBidder < 0) { phase = 4; return 1; }
  if (optSuitLimit) { G.trump = highSuit; startPlay(); }
  else phase = 1;
  return 1;
}

EXPORT(set_trump) int set_trump(int s) {
  if (phase != 1 || s < 0 || s > 3) return 0;
  G.trump = s;
  startPlay();
  return 1;
}

// End the hand early: at the start of a trick the player on lead wins every remaining trick when each
// card they hold beats every card left in its suit, and nobody can ruff. Leading trumps first strips any
// player with no more trumps than the leader; anyone with more must hold enough of each side suit to
// follow every time it is led.
static int claimSeat(const State& st) {
  if (st.trickLen || st.tricksDone >= 13 || st.trump < 0) return -1;
  int p = st.leader;
  u64 h = st.hand[p], others = 0;
  for (int q = 0; q < 4; q++) if (q != p) others |= st.hand[q];
  for (int s = 0; s < 4; s++) {
    u64 mine = h & suitMask(s), theirs = others & suitMask(s);
    if (mine && theirs && highestBit(theirs) > lowestBit(mine)) return -1;
  }
  int t = popc(h & suitMask(st.trump));
  for (int q = 0; q < 4; q++) {
    if (q == p || popc(st.hand[q] & suitMask(st.trump)) <= t) continue;
    for (int s = 0; s < 4; s++) if (s != st.trump && popc(st.hand[q] & suitMask(s)) < popc(h & suitMask(s))) return -1;
  }
  return p;
}
EXPORT(claim_seat) int claim_seat() { return phase == 2 ? claimSeat(G) : -1; }
// The play-out after a claim: the claimer leads trumps first, the others follow with their lowest card.
// Plain play with no random numbers: the leader leads trumps first, highest first; the others follow low.
static int plainMove(const State& st) {
  u64 L = legalMask(st, st.turn);
  if (st.trickLen == 0) { u64 t = L & suitMask(st.trump); return highestBit(t ? t : L); }
  return lowestRank(L);
}
EXPORT(claim_move) int claim_move() { return phase == 2 ? plainMove(G) : -1; }

EXPORT(dealt_list) int dealt_list(int seat) { int n = 0; for (u64 m = dealt[seat & 3]; m; m &= m - 1) OUT[n++] = lowestBit(m); return n; }
EXPORT(history_len) int history_len() { return histLen; }
EXPORT(history_card) int history_card(int i) { return i >= 0 && i < histLen ? hist[i] : -1; }
EXPORT(history_list) int history_list() { for (int i = 0; i < histLen; i++) OUT[i] = hist[i]; return histLen; }
EXPORT(bid_suits) int bid_suits() { for (int i = 0; i < bidLogN; i++) OUT[i] = bidLogSuit[i]; return bidLogN; }

EXPORT(bid_log) int bid_log() {
  for (int i = 0; i < bidLogN; i++) for (int k = 0; k < 3; k++) OUT[3 * i + k] = bidLog[i][k];
  return bidLogN;
}

EXPORT(contract_info) int contract_info() {
  OUT[0] = highBidder; OUT[1] = highBid; OUT[2] = phase >= 2 ? G.trump : -1;
  return 3;
}

EXPORT(legal_list) int legal_list(int seat) {
  if (phase != 2 || (seat & 3) != G.turn) return 0;
  int n = 0;
  for (u64 m = legalMask(G, seat & 3); m; m &= m - 1) OUT[n++] = lowestBit(m);
  return n;
}

// The highest legal card when every legal card is interchangeable (the page's "play equivalent cards"), else -1.
EXPORT(auto_card) int auto_card(int seat) {
  seat &= 3;
  if (phase != 2 || G.turn != seat) return -1;
  u64 L = legalMask(G, seat);
  // Only a run of consecutive ranks: a gap left by a played card would remind the player it is gone.
  if (popc(L) < 2 || ((L + (L & (0 - L))) & L) || popc(ddReduce(G, seat, L)) != 1) return -1;
  return highestBit(L);
}

EXPORT(play) int play(int card) {
  if (phase != 2 || card < 0 || card > 51 || !(legalMask(G, G.turn) & bit(card))) return -2;
  hist[histLen++] = card;
  int ld = G.leader;
  if (anyRecall() && G.trickLen && suitOf(card) != suitOf(G.trick[0]))  // shown void again: everyone remembers it
    for (int me = 0; me < 4; me++) mem.inf[me][G.turn] &= ~suitMask(suitOf(G.trick[0]));
  int r = applyMove(G, card);
  if (r >= 0) {
    for (int i = 0; i < 4; i++) { lastTrick[i] = G.trick[i]; pile[r & 1][pileN[r & 1]++] = G.trick[i]; }
    lastLeader = ld;
    if (G.tricksDone < 13 && madeAndDone()) { // the rest is played out plainly so the record holds all 52 cards
      endAt = G.tricksDone;
      int keep[2] = { G.tricks[0], G.tricks[1] }; // shown and scored as at the end; a made bid scores the same
      while (G.tricksDone < 13) {
        int c = plainMove(G);
        hist[histLen++] = c;
        int w = applyMove(G, c);
        if (w >= 0) for (int i = 0; i < 4; i++) pile[w & 1][pileN[w & 1]++] = G.trick[i];
      }
      G.tricks[0] = keep[0]; G.tricks[1] = keep[1];
    }
    if (G.tricksDone == 13) phase = 3;
    else if (anyRecall()) fadeAfterTrick();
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
// The cards seat me no longer remembers seat s cannot hold (whole suits).
EXPORT(forgotten_inf) int forgotten_inf(int me, int s) {
  int n = 0;
  for (u64 m = mem.inf[me & 3][s & 3]; m; m &= m - 1) OUT[n++] = lowestBit(m);
  return n;
}
// Test helper: one deal as seat imagines it now. OUT[c] is the seat holding card c, or -1 if played.
EXPORT(sample_world) int sample_world(int seat) {
  State w;
  sampleFor(seat & 3, w);
  for (int c = 0; c < 52; c++) {
    OUT[c] = -1;
    for (int s = 0; s < 4; s++) if (w.hand[s] & bit(c)) OUT[c] = s;
  }
  return 52;
}

EXPORT(ended_at) int ended_at() { return endAt; }

EXPORT(hand_result) int hand_result() {
  int d[2];
  int k = scoreHand(G.tricks, highBidder, highBid, d);
  OUT[0] = d[0]; OUT[1] = d[1]; OUT[2] = optKaboot ? k : -1;
  return 3;
}

EXPORT(get_turn) int get_turn() { return G.turn; }
EXPORT(get_leader) int get_leader() { return G.leader; }
EXPORT(get_trick_len) int get_trick_len() { return G.trickLen; }
EXPORT(get_trick_card) int get_trick_card(int i) { return G.trick[i & 3]; }
EXPORT(get_tricks_done) int get_tricks_done() { return G.tricksDone; }
EXPORT(team_tricks) int team_tricks(int t) { return G.tricks[t & 1]; }
EXPORT(last_trick_card) int last_trick_card(int i) { return lastTrick[i & 3]; }
EXPORT(last_trick_leader) int last_trick_leader() { return lastLeader; }
EXPORT(hand_list) int hand_list(int seat) {
  int n = 0;
  for (u64 m = G.hand[seat & 3]; m; m &= m - 1) OUT[n++] = lowestBit(m);
  return n;
}

// ---------- Save and restore (undo, replay hand) ----------
struct Snapshot {
  State g; u64 rng;
  int phase, bidTurn, highBid, highBidder, highSuit, bidOf[4], bidSuit[4], lastTrick[4], lastLeader, endAt;
  int bidLog[40][3], bidLogN;
  int pile[2][52], pileN[2];
  u64 dealt[4];
  int hist[52], histLen, bidLogSuit[40];
};
static Snapshot snaps[32];
static bool snapUsed[32];
static Memory memSnaps[32];

EXPORT(save_state) int save_state(int slot) {
  if (slot < 0 || slot >= 32) return 0;
  Snapshot& s = snaps[slot];
  s.g = G; s.rng = rngS; s.phase = phase; s.bidTurn = bidTurn; s.highBid = highBid; s.highBidder = highBidder; s.highSuit = highSuit;
  for (int i = 0; i < 4; i++) { s.bidOf[i] = bidOf[i]; s.bidSuit[i] = bidSuit[i]; s.lastTrick[i] = lastTrick[i]; }
  s.lastLeader = lastLeader; s.endAt = endAt;
  for (int i = 0; i < 40; i++) for (int k = 0; k < 3; k++) s.bidLog[i][k] = bidLog[i][k];
  s.bidLogN = bidLogN;
  for (int i = 0; i < 4; i++) s.dealt[i] = dealt[i];
  for (int i = 0; i < 52; i++) s.hist[i] = hist[i];
  for (int i = 0; i < 40; i++) s.bidLogSuit[i] = bidLogSuit[i];
  s.histLen = histLen;
  for (int t = 0; t < 2; t++) { s.pileN[t] = pileN[t]; for (int i = 0; i < 52; i++) s.pile[t][i] = pile[t][i]; }
  memSnaps[slot] = mem;
  snapUsed[slot] = true;
  return 1;
}

EXPORT(load_state) int load_state(int slot) {
  if (slot < 0 || slot >= 32 || !snapUsed[slot]) return 0;
  const Snapshot& s = snaps[slot];
  mem = memSnaps[slot];
  G = s.g; rngS = s.rng; phase = s.phase; bidTurn = s.bidTurn; highBid = s.highBid; highBidder = s.highBidder; highSuit = s.highSuit;
  for (int i = 0; i < 4; i++) { bidOf[i] = s.bidOf[i]; bidSuit[i] = s.bidSuit[i]; lastTrick[i] = s.lastTrick[i]; }
  lastLeader = s.lastLeader; endAt = s.endAt;
  for (int i = 0; i < 40; i++) for (int k = 0; k < 3; k++) bidLog[i][k] = s.bidLog[i][k];
  bidLogN = s.bidLogN;
  for (int i = 0; i < 4; i++) dealt[i] = s.dealt[i];
  for (int i = 0; i < 52; i++) hist[i] = s.hist[i];
  for (int i = 0; i < 40; i++) bidLogSuit[i] = s.bidLogSuit[i];
  histLen = s.histLen;
  for (int t = 0; t < 2; t++) { pileN[t] = s.pileN[t]; for (int i = 0; i < 52; i++) pile[t][i] = s.pile[t][i]; }
  return 1;
}
