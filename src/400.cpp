// 400 engine: rules, bidding, scoring and computer players. Freestanding C++ (no libc, no
// allocation) compiled to WebAssembly. Seats 0 to 3 play in order; partners are s and s^2; hearts
// are always trumps.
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
static const int TRUMP = 3;

static u64 rngS = 1;
static u64 rnd() { rngS ^= rngS << 13; rngS ^= rngS >> 7; rngS ^= rngS << 17; return rngS; }
static float rndF() { return (float)(rnd() >> 40) / 16777216.0f; }
static int rndInt(int n) { return (int)((rnd() >> 33) % (u64)n); }
static int nthBit(u64 m, int k) { while (k--) m &= m - 1; return lowestBit(m); }

static int OUT[256];

struct State {
  u64 hand[4], voids[4], played, playedBy[4];
  int trick[4], trickLen, leader, turn, tricksDone, tricks[4], bid[4]; // bid 0: not yet bid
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
    if ((suitOf(c) == TRUMP && suitOf(b) != TRUMP) || (suitOf(c) == suitOf(b) && rankOf(c) > rankOf(b))) w = i;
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
  st.tricks[w]++;
  st.tricksDone++;
  st.trickLen = 0;
  st.leader = st.turn = w;
  return w;
}

// ---------- Game state ----------
static State G;
static int phase; // 0 bidding, 2 playing, 3 hand over, 4 thrown in
static int optWin13 = 0;
static int bidTurn, nBids, handDealer;
static int lastTrick[4], lastLeader;
static int bidLog[4][3];           // seat, bid, that player's minimum at the time
static int totals[4], target = 41; // each player's score before this hand
// Hand record for the review and Copy hand.
static u64 dealt[4];
static int hist[52], histLen;

static int minBidFor(int score) { return score >= 40 ? 4 : score >= 30 ? 3 : 2; }
static int bidMult(int b) { return b >= 9 ? 3 : b >= 5 ? 2 : 1; }
static int bidDelta(int b, int t) { int v = b * bidMult(b); return t >= b ? v : -v; }
// The team (0 or 1) of a player who bid 13 and took all 13 tricks, or -1.
static int made13(const State& st) { for (int p = 0; p < 4; p++) if (st.bid[p] == 13 && st.tricks[p] == 13) return p & 1; return -1; }
// The winning team, or -1 to play on: a player at the target whose partner is at 0 or more qualifies;
// between two teams' best qualifiers the higher score wins, then the higher partner's score.
static int gameOutcome(const int* s) {
  int best[2] = {-1, -1};
  for (int p = 0; p < 4; p++)
    if (s[p] >= target && s[p ^ 2] >= 0 && (best[p & 1] < 0 || s[p] > s[best[p & 1]])) best[p & 1] = p;
  if (best[0] < 0 && best[1] < 0) return -1;
  if (best[1] < 0) return 0;
  if (best[0] < 0) return 1;
  int a = best[0], b = best[1];
  if (s[a] != s[b]) return s[a] > s[b] ? 0 : 1;
  if (s[a ^ 2] != s[b ^ 2]) return s[a ^ 2] > s[b ^ 2] ? 0 : 1;
  return -1;
}
static int clampBid(int seat, int b) { int m = minBidFor(totals[seat]); return b < m ? m : b > 13 ? 13 : b; }

// ---------- Computer players ----------
struct Persona { int sims; float noise; int mode; }; // mode: bit 1 reads bids, bit 2 bids by expected game value
static Persona personas[4];
static void initPersonas() { for (int s = 0; s < 4; s++) personas[s] = {60, 0.05f, 0}; }
static void clearMemory();

// ---------- Styles: habits played after the search when nearly as good (see the 400 spec) ----------
struct Style { int id; float cardTol, bidTol, rate; }; // id 0 Steady, 1 Bold bidder, 2 Cautious, 3 Partner's backer, 4 Spoiler
static Style styles[4];
static int habitN[4];
// Card tolerance (points), bid tolerance (game value), habit rate.
static const float STYLE_DIALS[5][3] = { {0, 0, 0}, {0.5f, 0.0075f, 0.8f}, {1.0f, 0.01f, 0.8f}, {1.0f, 0.02f, 0.8f}, {1.0f, 0.02f, 0.7f} };
static void initStyles() { for (int s = 0; s < 4; s++) { styles[s] = {0, 0, 0, 0}; habitN[s] = 0; } }

// A team's score for the mood is its better player's. Near the end (7 points or fewer to go) a team is
// careful; far behind, bolder.
static void moodDials(int seat, float& tol, float& rate) {
  int t = seat & 1;
  int us = totals[t] > totals[t + 2] ? totals[t] : totals[t + 2];
  int them = totals[1 - t] > totals[3 - t] ? totals[1 - t] : totals[3 - t];
  if (target - us <= 7) { tol *= 0.5f; rate *= 0.5f; }
  else if (rate > 0 && them - us >= (target + 2) / 4) { tol *= 1.5f; rate = rate + 0.1f > 1 ? 1 : rate + 0.1f; } // rate 0 stays off
}

// The hand's value for team t: its players' score changes minus the opponents'; with the 13 option,
// a made 13 is a win (100) or a loss.
static float handValue(const State& st, int t) {
  if (optWin13) { int k = made13(st); if (k >= 0) return k == t ? 100.f : -100.f; }
  int v = 0;
  for (int p = 0; p < 4; p++) { int d = bidDelta(st.bid[p], st.tricks[p]); v += (p & 1) == t ? d : -d; }
  return (float)v;
}

// Cards in m ordered by rank: lowest.
static int lowestRank(u64 m) { int b = -1; for (; m; m &= m - 1) { int c = lowestBit(m); if (b < 0 || rankOf(c) < rankOf(b)) b = c; } return b; }

// Fast playout policy: simple trick-taking habits, deliberately plain.
static int policyMove(const State& st, int p) {
  u64 L = legalMask(st, p);
  if (popc(L) == 1) return lowestBit(L);
  if ((rnd() & 15) == 0) return nthBit(L, rndInt(popc(L)));
  u64 trumps = suitMask(TRUMP);
  if (st.trickLen == 0) {
    u64 outs = ALL & ~st.played & ~st.hand[p];
    int bestS = -1, bestLen = 0, shortS = -1, shortLen = 99;
    for (int s = 0; s < 4; s++) {
      if (s == TRUMP) continue;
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
  int partner = (p + 2) & 3;
  bool partnerWins = ((st.leader + wi) & 3) == partner;
  // A partner who already has enough is overtaken by a player who still needs tricks.
  if (partnerWins && st.tricks[partner] >= st.bid[partner] && st.tricks[p] < st.bid[p]) partnerWins = false;
  int led = suitOf(st.trick[0]);
  u64 follow = L & suitMask(led);
  if (follow) {
    if (partnerWins || suitOf(win) != led) return lowestBit(follow);
    u64 over = follow & above(win);
    return over ? lowestBit(over) : lowestBit(follow);
  }
  u64 tr = L & trumps;
  if (!partnerWins && tr) {
    if (suitOf(win) != TRUMP) return lowestBit(tr);
    u64 over = tr & above(win);
    if (over) return lowestBit(over);
  }
  int best = -1, bestLen = 99;
  for (int s = 0; s < 4; s++) {
    if (s == TRUMP) continue;
    u64 m = L & suitMask(s);
    if (m && popc(m) < bestLen) { bestLen = popc(m); best = lowestBit(m); }
  }
  return best >= 0 ? best : lowestRank(L);
}

static void rollout(State& st) { while (st.tricksDone < 13) applyMove(st, policyMove(st, st.turn)); }

// ---------- Perfect-play solver (hand review) ----------
// Values are team 0's hand value (handValue) with all hands visible, team 0 maximising and team 1
// minimising. Values are whole points, so the search works in ints.
struct DDE { u64 key; short val; signed char flag, best; unsigned short gen; };
static const int DD_BITS = 18;
static DDE DT[1 << DD_BITS];
static unsigned short ddGen = 1, ddGenCounter = 1;
static long long ddNodes, ddLimit;
static bool ddAborted, ddApprox;
static int ddApproxRoot, ddApproxDepth;
static const int DD_LEAF_EXACT = 16; // estimates play out to this many cards, then solve exactly
static const int DD_INF = 1000;
enum { DD_EXACT = 1, DD_LOWER = 2, DD_UPPER = 3 };
static unsigned short ddNextGen() { if (++ddGenCounter == 0) ddGenCounter = 1; return ddGenCounter; }

static int hv0(const State& st) { return (int)handValue(st, 0); }
// Bounds on team 0's final value from who has already made or can no longer make their bid.
static void ddBounds(const State& st, int& lo, int& hi) {
  int rem = 13 - st.tricksDone, k = made13(st);
  if (optWin13 && k >= 0) { lo = hi = k == 0 ? 100 : -100; return; }
  lo = hi = 0;
  bool open13 = false;
  for (int p = 0; p < 4; p++) {
    int v = st.bid[p] * bidMult(st.bid[p]), sg = (p & 1) ? -1 : 1;
    if (st.tricks[p] >= st.bid[p]) { lo += sg * v; hi += sg * v; }
    else if (st.tricks[p] + rem < st.bid[p]) { lo -= sg * v; hi -= sg * v; }
    else { lo -= v; hi += v; if (st.bid[p] == 13) open13 = true; }
  }
  if (optWin13 && open13) { if (lo > -100) lo = -100; if (hi < 100) hi = 100; }
}

static u64 mix64(u64 x) { x ^= x >> 33; x *= 0xff51afd7ed558ccdull; x ^= x >> 33; x *= 0xc4ceb9fe1a85ec53ull; x ^= x >> 33; return x; }
// At a trick boundary the hands, the leader and each player's tricks still needed (capped at the
// tricks left plus one, which means out of reach) decide everything that follows.
static u64 ddKey(const State& st) {
  int rem = 13 - st.tricksDone, needs = 0;
  for (int p = 0; p < 4; p++) { int n = st.bid[p] - st.tricks[p]; n = n < 0 ? 0 : n > rem + 1 ? rem + 1 : n; needs = needs * 16 + n; }
  int bids = ((st.bid[0] * 14 + st.bid[1]) * 14 + st.bid[2]) * 14 + st.bid[3];
  return mix64(st.hand[0]) ^ mix64(st.hand[1] ^ 0x9E3779B97F4A7C15ull) ^ mix64(st.hand[2] ^ 0xC2B2AE3D27D4EB4Full) ^
         mix64(st.hand[3] ^ 0x165667B19E3779F9ull) ^
         mix64(((u64)st.leader * 65536 + (u64)needs) * 0x27D4EB2F165667C5ull + (u64)bids * 0x9E3779B1ull + (u64)optWin13);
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
      bool beats = (suitOf(c) == suitOf(win) && rankOf(c) > rankOf(win)) || (suitOf(c) == TRUMP && suitOf(win) != TRUMP);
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
  if (sim.tricksDone >= 13) return hv0(sim);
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
    e->key = key; e->val = (short)best; e->gen = ddGen; e->best = (signed char)bestCard;
    e->flag = best <= a0 ? DD_UPPER : (best >= b0 ? DD_LOWER : DD_EXACT);
  }
  return best;
}

// Test helper: team 0's exact hand value from the live position, or -10000 over budget.
EXPORT(dd_solve_current) int dd_solve_current(int nodeLimitK) {
  u64 keepRng = rngS;
  ddGen = ddNextGen(); ddNodes = 0; ddLimit = (long long)nodeLimitK * 1000; ddAborted = false; ddApprox = false;
  int v = ddSearch(G, -DD_INF, DD_INF);
  rngS = keepRng;
  return ddAborted ? -10000 : v;
}

static unsigned short ddGenExact, ddGenApprox;
static bool ddFresh = false; // false after dd_done: the next analysis starts with fresh tables

// Values every legal card of the player to move: the mover's team's hand value with perfect play
// from here (x10), and a status (0 exact, 1 estimated, 2 unknown).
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
      // On the first trick the exact search almost never finishes inside the budget, so go straight to the estimate.
      bool skipExact = approxDepth > 0 && ch.tricksDone == 0;
      int f = skipExact ? 0 : ddSearch(ch, -DD_INF, DD_INF), status = 0;
      if (skipExact) ddAborted = true;
      if (ddAborted && approxDepth > 0) {
        ddGen = ddGenApprox; ddApprox = true; ddApproxRoot = ch.tricksDone; ddApproxDepth = approxDepth;
        ddNodes = 0; ddAborted = false;
        f = ddSearch(ch, -DD_INF, DD_INF);
        ddApprox = false; status = 1;
      }
      if (ddAborted) status = 2;
      repVal[c] = 10 * (team == 0 ? f : -f);
      repStat[c] = status;
    } else { repVal[c] = repVal[rep]; repStat[c] = repStat[rep]; }
    cards[n] = c; vals[n] = repVal[c]; stats[n] = repStat[c]; n++;
  }
  rngS = keepRng;
  return n;
}

// The recorded hand after its first k cards, with every hand visible.
static void ddStart(State& st, int k) {
  for (int s = 0; s < 4; s++) { st.hand[s] = dealt[s]; st.voids[s] = 0; st.playedBy[s] = 0; st.tricks[s] = 0; st.bid[s] = G.bid[s]; }
  st.played = 0; st.trickLen = 0; st.tricksDone = 0;
  st.leader = st.turn = (handDealer + 1) & 3;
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
  for (int s = 0; s < 4; s++) OUT[s] = lineSt.tricks[s];
  OUT[4] = lineApprox ? 1 : 0;
  return ddCardsLeft(lineSt);
}
EXPORT(dd_done) void dd_done() { ddFresh = false; }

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
static int fadeWeight(int c) { return (suitOf(c) == 3) ? FADE_SLOW : rankOf(c) >= 11 ? FADE_MED : FADE_FAST; }  // hearts stay longest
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

// Bid strength proxy: the tricks one hand takes for itself with hearts as trumps, from simple counts, so
// a bid can be read against an imagined hand without playouts. Weights are fitted by scripts/400_bid_fit.js.
#include "400_bid_weights.h"
static const int NFEAT = 11;
static void strengthFeatures(u64 h, float* f) {
  u64 t = h & suitMask(TRUMP);
  int base = 13 * TRUMP;
  f[0] = 1; f[1] = (float)popc(t);
  f[2] = (float)((t >> (base + 12)) & 1); f[3] = (float)((t >> (base + 11)) & 1);
  f[4] = (float)((t >> (base + 10)) & 1); f[5] = (float)((t >> (base + 9)) & 1);
  float sa = 0, sk = 0, sq = 0, shortS = 0, voidS = 0;
  for (int x = 0; x < 4; x++) {
    if (x == TRUMP) continue;
    u64 m = h & suitMask(x);
    int n = popc(m), b = 13 * x;
    sa += (float)((m >> (b + 12)) & 1); sk += (float)((m >> (b + 11)) & 1); sq += (float)((m >> (b + 10)) & 1);
    if (n <= 1) shortS += 1;
    if (n == 0) voidS += 1;
  }
  f[6] = sa; f[7] = sk; f[8] = sq; f[9] = shortS; f[10] = voidS;
}
static float bidStrength(u64 h) { float f[NFEAT]; strengthFeatures(h, f); float v = 0; for (int i = 0; i < NFEAT; i++) v += BIDW[i] * f[i]; return v; }

// ---------- Reading bids ----------
static const float BID_TAU = 0.75f; // how softly a hand's strength must match its bid, in tricks
static float smoothStep(float x) { float y = 0.5f + 0.5f * x; return y < 0.02f ? 0.02f : y > 1.f ? 1.f : y; } // a ramp, floored above 0
// How well seat q's whole hand fits its bid: strong enough for it (unless it was the minimum, which any
// weak hand bids) and not much stronger.
static float bidFit(int q, u64 h) {
  float s = bidStrength(h), w = 1;
  for (int i = 0; i < nBids; i++) {
    if (bidLog[i][0] != q) continue;
    float b = (float)bidLog[i][1];
    if (bidLog[i][1] > bidLog[i][2]) w *= smoothStep((s - (b - 0.5f)) / BID_TAU);
    if (bidLog[i][1] < 13) w *= smoothStep(((b + 0.5f) - s) / BID_TAU);
  }
  return w;
}
static const int CANDIDATES = 24;
static State cand[CANDIDATES];
// Like sampleWorld, then picks one of several candidates in proportion to how well its hands fit the bids.
static void sampleWorldBids(const State& real, int me, State& out) {
  float wt[CANDIDATES], sum = 0;
  for (int k = 0; k < CANDIDATES; k++) {
    sampleWorld(real, me, cand[k]);
    float w = 1;
    for (int q = 0; q < 4; q++) if (q != me) w *= bidFit(q, cand[k].hand[q] | real.playedBy[q]);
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
EXPORT(set_bidding) void set_bidding(int seat, int mode) { personas[seat & 3].mode = mode & 3; }
EXPORT(set_style) void set_style(int seat, int style) {
  int id = style < 0 || style > 4 ? 0 : style;
  styles[seat & 3] = {id, STYLE_DIALS[id][0], STYLE_DIALS[id][1], STYLE_DIALS[id][2]};
}
EXPORT(set_style_dials) void set_style_dials(int seat, float cardTol, float bidTol, float rate) {
  Style& st = styles[seat & 3]; st.cardTol = cardTol; st.bidTol = bidTol; st.rate = rate;
}
EXPORT(get_style) int get_style(int seat) { return styles[seat & 3].id; }
EXPORT(habit_count) int habit_count(int seat) { return habitN[seat & 3]; }
EXPORT(set_totals) void set_totals(int a, int b, int c, int d) { totals[0] = a; totals[1] = b; totals[2] = c; totals[3] = d; }
EXPORT(set_target) void set_target(int p) { target = p > 0 ? p : 41; }

// Whether card c would win the trick in progress so far.
static bool beatsTrick(const State& st, int c) {
  if (st.trickLen == 0) return true;
  int w = st.trick[trickWinIdx(st)];
  return (suitOf(c) == TRUMP && suitOf(w) != TRUMP) || (suitOf(c) == suitOf(w) && rankOf(c) > rankOf(w));
}
static int needOf(const State& st, int p) { return st.bid[p] > st.tricks[p] ? st.bid[p] - st.tricks[p] : 0; }

// The suit the partner of seat last led this hand, from the play record, or -1.
static int partnerLastLed(int seat) {
  int p = (seat + 2) & 3, lead = (handDealer + 1) & 3, last = -1;
  State t; t.trickLen = 4;
  for (int i = 0; i < histLen; i += 4) {
    if (lead == p) last = suitOf(hist[i]);
    if (i + 4 > histLen) break;
    for (int k = 0; k < 4; k++) t.trick[k] = hist[i + k];
    lead = (lead + trickWinIdx(t)) & 3;
  }
  return last;
}

// The style's habit as a set of legal cards to choose from, or 0 when no habit applies.
static u64 habitCards(int seat, u64 L, int bestCard) {
  int id = styles[seat].id;
  u64 hearts = suitMask(TRUMP), h = G.hand[seat];
  bool leading = G.trickLen == 0;
  if (id == 1 && leading) { // Bold bidder: run the long side suit
    int bs = -1, bl = 0, bh = 0;
    for (int s = 3; s >= 0; s--) {
      if (s == TRUMP) continue;
      u64 m = h & suitMask(s);
      int len = popc(m), hi = 0;
      for (u64 x = m; x; x &= x - 1) if (rankOf(lowestBit(x)) >= 9) hi++;
      if (len > bl || (len == bl && len && hi > bh)) { bs = s; bl = len; bh = hi; }
    }
    return bs >= 0 ? L & suitMask(bs) : 0;
  }
  if (id == 2) return suitOf(bestCard) == TRUMP && (L & ~hearts) ? L & ~hearts : 0; // Cautious: save hearts
  if (id == 3) { // Partner's backer
    int p = (seat + 2) & 3;
    if (!leading) {
      if (((G.leader + trickWinIdx(G)) & 3) != p || !needOf(G, p)) return 0;
      u64 under = 0;
      for (u64 m = L; m; m &= m - 1) if (!beatsTrick(G, lowestBit(m))) under |= bit(lowestBit(m));
      return under; // never overtake a partner who needs the trick
    }
    int s = partnerLastLed(seat);
    return s >= 0 ? L & suitMask(s) : 0; // lead the partner's suit
  }
  if (id == 4 && leading && (h & hearts)) { // Spoiler: draw hearts from an opponent who needs tricks
    u64 outside = hearts & ~G.played & ~h;
    bool target = false;
    for (int o = (seat + 1) & 3, k = 0; k < 2; k++, o = (o + 2) & 3)
      if (needOf(G, o) && !(G.voids[o] & hearts)) target = true;
    return outside && target ? L & hearts : 0;
  }
  return 0;
}

// After the search (U[i] summed over sims), the style may play its habit card instead of the best one.
static int cardHabit(int seat, int n, int best, int sims) {
  if (!styles[seat].id) return best;
  u64 set = habitCards(seat, legalMask(G, seat), moveList[best]);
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
      U[i] += handValue(sim, seat & 1);
    }
  }
  int best = 0;
  for (int i = 1; i < n; i++) if (U[i] > U[best]) best = i;
  return moveList[cardHabit(seat, n, best, P.sims)];
}

// Coach: the card search for a seat, as ai_move runs it, with each card's average hand value and the
// seat's own tricks.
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
      U[i] += handValue(sim, seat & 1);
      T[i] += (float)sim.tricks[seat];
    }
  }
  for (int i = 0; i < n; i++) {
    float u = U[i] / (float)sims * 100.f;
    OUT[3 * i] = moveList[i]; OUT[3 * i + 1] = (int)(u + (u >= 0 ? 0.5f : -0.5f)); OUT[3 * i + 2] = (int)(T[i] / (float)sims * 100.f + 0.5f);
  }
  rngS = keep;
  return n;
}

// Average tricks `seat` takes for itself from here to the end of the hand, over sampled deals.
static float estimateTricks(int seat, int sims) {
  float sum = 0;
  State world;
  for (int w = 0; w < sims; w++) {
    sampleFor(seat, world);
    rollout(world);
    sum += (float)world.tricks[seat];
  }
  return sum / (float)sims;
}

EXPORT(strength_features) int strength_features(int seat) {
  float f[NFEAT]; strengthFeatures(G.hand[seat & 3], f);
  for (int i = 0; i < NFEAT; i++) OUT[i] = (int)f[i];
  return NFEAT;
}
EXPORT(est_tricks) float est_tricks(int seat, int sims) { return estimateTricks(seat & 3, sims < 1 ? 1 : sims); }
EXPORT(bid_strength) float bid_strength(int seat) { return bidStrength(G.hand[seat & 3]); }

// The style's favourite among the candidate bids (bit b set for bid b), or 0 when its habit does not apply.
static int habitBid(int seat, u32 cand) {
  int id = styles[seat].id, others = 0, pb = G.bid[(seat + 2) & 3];
  for (int q = 0; q < 4; q++) if (q != seat) others += G.bid[q];
  for (int b = 13; b >= 2; b--) {
    if (!(cand & (1u << b))) continue;
    if (id == 1) return b;                                // Bold bidder: the highest
    if (id == 3 && pb && b + pb <= 13) return b;          // Partner's backer: the team's total closest to 13
    if (id == 4 && nBids == 3 && others + b >= 11) return b; // Spoiler bidding last: high, keeping the deal alive
  }
  if (id == 2) for (int b = 2; b <= 13; b++) if (cand & (1u << b)) return b; // Cautious: the lowest
  return 0;
}
static u32 bidRange(int lo, int hi) { u32 m = 0; for (int b = lo; b <= hi; b++) m |= 1u << b; return m; }

// Easy bidding: the estimate rounded down, within the player's legal range. A style shifts it: Bold half a
// trick up, Cautious half a trick down, the others apply their habit within a trick of the estimate.
static int easyBid(int seat, float est) {
  int pick = clampBid(seat, (int)est), id = styles[seat].id;
  if (!id) return pick;
  int alt = id == 1 ? clampBid(seat, (int)(est + 0.5f)) : id == 2 ? clampBid(seat, (int)(est - 0.5f))
          : habitBid(seat, bidRange(clampBid(seat, (int)(est - 1.f)), clampBid(seat, (int)(est + 1.f))));
  if (!alt || alt == pick) return pick;
  float tol = 0, rate = styles[seat].rate;
  moodDials(seat, tol, rate);
  if (rate <= 0 || rndF() >= rate) return pick;
  habitN[seat]++;
  return alt;
}

// ---------- Bidding by expected game value ----------
// A team's distance from winning: its closer player's gap to the target plus the partner's deficit below 0.
static float teamDist(const int* s, int t) {
  float best = 1e9f;
  for (int k = 0; k < 2; k++) {
    int a = t + 2 * k, b = a ^ 2;
    float d = (float)(s[a] < target ? target - s[a] : 0) + (float)(s[b] < 0 ? -s[b] : 0);
    if (d < best) best = d;
  }
  return best;
}
// Team t's chance of winning from these scores: settled once the game is decided, else the opponents'
// distance over both distances (0.5 when both are 0, a tie at the top that plays on).
static float scoreValue(int t, const int* s) {
  int o = gameOutcome(s);
  if (o >= 0) return o == t ? 1.f : 0.f;
  float du = teamDist(s, t), dt = teamDist(s, 1 - t);
  return du + dt > 0 ? dt / (du + dt) : 0.5f;
}
// Few worlds make the best of many noisy bid values an overestimate, so every level bids from at least 60.
static int bidSims(const Persona& P) { return P.sims / 4 < 60 ? 60 : P.sims / 4; }
// Every legal bid's expected game value (summed over the imagined deals) and chance of making it.
// Players still to bid get the proxy's bid; a total under 11 is valued as a throw-in.
static int evBidAll(int seat, int* bids, float* vals, float* makes) {
  int sims = bidSims(personas[seat]), t = seat & 1, mn = minBidFor(totals[seat]);
  float val[14], mk[14];
  for (int b = 0; b < 14; b++) val[b] = mk[b] = 0;
  float stay = scoreValue(t, totals);
  State world, sim;
  for (int w = 0; w < sims; w++) {
    sampleFor(seat, world);
    int others = 0;
    for (int q = 0; q < 4; q++) {
      if (q == seat) continue;
      if (!world.bid[q]) world.bid[q] = clampBid(q, (int)bidStrength(world.hand[q]));
      others += world.bid[q];
    }
    for (int b = mn; b <= 13; b++) {
      if (others + b < 11) { val[b] += stay; continue; }
      sim = world; sim.bid[seat] = b; rollout(sim);
      int s2[4];
      for (int p = 0; p < 4; p++) s2[p] = totals[p] + bidDelta(sim.bid[p], sim.tricks[p]);
      int k = optWin13 ? made13(sim) : -1;
      val[b] += k >= 0 ? (k == t ? 1.f : 0.f) : scoreValue(t, s2);
      if (sim.tricks[seat] >= b) mk[b] += 1;
    }
  }
  int n = 0;
  for (int b = mn; b <= 13; b++) { bids[n] = b; vals[n] = val[b]; makes[n] = mk[b] / (float)sims; n++; }
  return n;
}
// After the bid search (bids ascending, vals summed over div worlds): the style may take its favourite
// among the bids within the bid tolerance of the best.
static int bidHabit(int seat, const int* bids, const float* vals, int n, int best, float div) {
  if (!styles[seat].id) return best;
  float tol = styles[seat].bidTol, rate = styles[seat].rate;
  moodDials(seat, tol, rate);
  float lim = vals[best] - tol * div;
  u32 cand = 0;
  for (int i = 0; i < n; i++) if (vals[i] >= lim) cand |= 1u << bids[i];
  int want = habitBid(seat, cand), prop = -1;
  for (int i = 0; i < n; i++) if (bids[i] == want) prop = i;
  if (prop < 0 || prop == best || rate <= 0 || rndF() >= rate) return best;
  habitN[seat]++;
  return prop;
}
static int evBid(int seat) {
  int bids[14], n; float vals[14], makes[14];
  n = evBidAll(seat, bids, vals, makes);
  int best = 0;
  for (int i = 1; i < n; i++) if (vals[i] > vals[best]) best = i;
  return bids[bidHabit(seat, bids, vals, n, best, (float)bidSims(personas[seat]))];
}
// Coach: the bid evaluation for a seat, each legal bid once (value x1000, chance to make it x100).
EXPORT(bid_analyze) int bid_analyze(int seat) {
  seat &= 3;
  if (phase != 0 || seat != bidTurn) return 0;
  u64 keep = rngS;
  int bids[14], n; float vals[14], makes[14];
  n = evBidAll(seat, bids, vals, makes);
  float sims = (float)bidSims(personas[seat]);
  for (int i = 0; i < n; i++) { OUT[3 * i] = bids[i]; OUT[3 * i + 1] = (int)(vals[i] / sims * 1000.f + 0.5f); OUT[3 * i + 2] = (int)(makes[i] * 100.f + 0.5f); }
  rngS = keep;
  return n;
}
EXPORT(score_value) float score_value(int t, int a, int b, int c, int d) { int s[4] = {a, b, c, d}; return scoreValue(t & 1, s); }

EXPORT(ai_bid) int ai_bid(int seat) {
  seat &= 3;
  if (phase != 0 || seat != bidTurn) return 0;
  const Persona& P = personas[seat];
  if (P.mode & 2) return evBid(seat);
  int sims = P.sims / 4 < 8 ? 8 : P.sims / 4;
  return easyBid(seat, estimateTricks(seat, sims));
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

EXPORT(set_options) void set_options(int win13) { optWin13 = win13 ? 1 : 0; }

static void resetHand(int dealer) {
  for (int s = 0; s < 4; s++) { G.voids[s] = 0; G.playedBy[s] = 0; G.tricks[s] = 0; G.bid[s] = 0; }
  G.played = 0; G.trickLen = 0; G.tricksDone = 0;
  G.leader = G.turn = bidTurn = (dealer + 1) & 3;
  phase = 0; nBids = 0; handDealer = dealer & 3;
  for (int s = 0; s < 4; s++) dealt[s] = G.hand[s];
  histLen = 0;
  lastLeader = -1;
  for (int i = 0; i < 4; i++) lastTrick[i] = -1;
  clearMemory();
}

EXPORT(start_hand) void start_hand(int dealer) {
  int deck[52];
  for (int i = 0; i < 52; i++) deck[i] = i;
  for (int i = 51; i > 0; i--) { int j = rndInt(i + 1); int t = deck[i]; deck[i] = deck[j]; deck[j] = t; }
  for (int s = 0; s < 4; s++) G.hand[s] = 0;
  for (int i = 0; i < 52; i++) G.hand[i % 4] |= bit(deck[i]);
  resetHand(dealer);
}

// OUT[c] is the seat that holds card c; rebuilds a deal for tests and replays.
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
EXPORT(get_bid) int get_bid(int seat) { return G.bid[seat & 3]; }

EXPORT(legal_bids) int legal_bids(int seat) {
  int n = 0;
  for (int b = minBidFor(totals[seat & 3]); b <= 13; b++) OUT[n++] = b;
  return n;
}

EXPORT(make_bid) int make_bid(int seat, int b) {
  if (phase != 0 || seat != bidTurn || b < minBidFor(totals[seat]) || b > 13) return 0;
  G.bid[seat] = b;
  bidLog[nBids][0] = seat; bidLog[nBids][1] = b; bidLog[nBids][2] = minBidFor(totals[seat]);
  if (++nBids < 4) { bidTurn = (seat + 1) & 3; return 1; }
  phase = G.bid[0] + G.bid[1] + G.bid[2] + G.bid[3] < 11 ? 4 : 2;
  return 1;
}

EXPORT(bid_log) int bid_log() {
  for (int i = 0; i < nBids; i++) for (int k = 0; k < 3; k++) OUT[3 * i + k] = bidLog[i][k];
  return nBids;
}

// End the hand early: at the start of a trick the player on lead wins every remaining trick when each
// card they hold beats every card left in its suit, and nobody can ruff. Leading hearts first strips any
// player with no more hearts than the leader; anyone with more must hold enough of each side suit to
// follow every time it is led.
static int claimSeat(const State& st) {
  if (st.trickLen || st.tricksDone >= 13) return -1;
  int p = st.leader;
  u64 h = st.hand[p], others = 0;
  for (int q = 0; q < 4; q++) if (q != p) others |= st.hand[q];
  for (int s = 0; s < 4; s++) {
    u64 mine = h & suitMask(s), theirs = others & suitMask(s);
    if (mine && theirs && highestBit(theirs) > lowestBit(mine)) return -1;
  }
  int t = popc(h & suitMask(TRUMP));
  for (int q = 0; q < 4; q++) {
    if (q == p || popc(st.hand[q] & suitMask(TRUMP)) <= t) continue;
    for (int s = 0; s < 4; s++) if (s != TRUMP && popc(st.hand[q] & suitMask(s)) < popc(h & suitMask(s))) return -1;
  }
  return p;
}
EXPORT(claim_seat) int claim_seat() { return phase == 2 ? claimSeat(G) : -1; }
// The play-out after a claim: the claimer leads hearts first, the others follow with their lowest card.
EXPORT(claim_move) int claim_move() {
  if (phase != 2) return -1;
  u64 L = legalMask(G, G.turn);
  if (G.trickLen == 0) { u64 t = L & suitMask(TRUMP); return highestBit(t ? t : L); }
  return lowestRank(L);
}

EXPORT(dealt_list) int dealt_list(int seat) { int n = 0; for (u64 m = dealt[seat & 3]; m; m &= m - 1) OUT[n++] = lowestBit(m); return n; }
EXPORT(history_len) int history_len() { return histLen; }
EXPORT(history_card) int history_card(int i) { return i >= 0 && i < histLen ? hist[i] : -1; }
EXPORT(history_list) int history_list() { for (int i = 0; i < histLen; i++) OUT[i] = hist[i]; return histLen; }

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
    for (int i = 0; i < 4; i++) lastTrick[i] = G.trick[i];
    lastLeader = ld;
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

EXPORT(hand_result) int hand_result() {
  for (int p = 0; p < 4; p++) { OUT[p] = G.tricks[p]; OUT[4 + p] = bidDelta(G.bid[p], G.tricks[p]); }
  OUT[8] = made13(G);
  return 9;
}
EXPORT(game_outcome) int game_outcome(int a, int b, int c, int d) { int s[4] = {a, b, c, d}; return gameOutcome(s); }

EXPORT(get_turn) int get_turn() { return G.turn; }
EXPORT(get_leader) int get_leader() { return G.leader; }
EXPORT(get_trick_len) int get_trick_len() { return G.trickLen; }
EXPORT(get_trick_card) int get_trick_card(int i) { return G.trick[i & 3]; }
EXPORT(get_tricks_done) int get_tricks_done() { return G.tricksDone; }
EXPORT(player_tricks) int player_tricks(int seat) { return G.tricks[seat & 3]; }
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
  int phase, bidTurn, nBids, handDealer, bidLog[4][3], lastTrick[4], lastLeader;
  u64 dealt[4];
  int hist[52], histLen;
};
static Snapshot snaps[32];
static bool snapUsed[32];
static Memory memSnaps[32];

EXPORT(save_state) int save_state(int slot) {
  if (slot < 0 || slot >= 32) return 0;
  Snapshot& s = snaps[slot];
  s.g = G; s.rng = rngS; s.phase = phase; s.bidTurn = bidTurn; s.nBids = nBids; s.handDealer = handDealer;
  for (int i = 0; i < 4; i++) { s.lastTrick[i] = lastTrick[i]; s.dealt[i] = dealt[i]; for (int k = 0; k < 3; k++) s.bidLog[i][k] = bidLog[i][k]; }
  s.lastLeader = lastLeader;
  for (int i = 0; i < 52; i++) s.hist[i] = hist[i];
  s.histLen = histLen;
  memSnaps[slot] = mem;
  snapUsed[slot] = true;
  return 1;
}

EXPORT(load_state) int load_state(int slot) {
  if (slot < 0 || slot >= 32 || !snapUsed[slot]) return 0;
  const Snapshot& s = snaps[slot];
  mem = memSnaps[slot];
  G = s.g; rngS = s.rng; phase = s.phase; bidTurn = s.bidTurn; nBids = s.nBids; handDealer = s.handDealer;
  for (int i = 0; i < 4; i++) { lastTrick[i] = s.lastTrick[i]; dealt[i] = s.dealt[i]; for (int k = 0; k < 3; k++) bidLog[i][k] = s.bidLog[i][k]; }
  lastLeader = s.lastLeader;
  for (int i = 0; i < 52; i++) hist[i] = s.hist[i];
  histLen = s.histLen;
  return 1;
}
