// Leekha engine + simulation AI. Freestanding C++ compiled to wasm32 (no libc).
// Cards: c = suit*13 + rank. Suits: 0 clubs, 1 diamonds, 2 spades, 3 hearts. Rank 0 = 2 ... 12 = A.
// Seats 0..3 in play order (counterclockwise). Partners: 0+2, 1+3. Each seat passes to seat+1.

typedef unsigned long long u64;
typedef unsigned int u32;

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

static const int QS = 36;  // queen of spades
static const int TD = 21;  // ten of diamonds
static const u64 ALL = (1ull << 52) - 1;
static const u64 LEEKHAS = (1ull << QS) | (1ull << TD);

static inline u64 bit(int c) { return 1ull << c; }
static inline int suitOf(int c) { return c / 13; }
static inline int rankOf(int c) { return c % 13; }
static inline u64 suitMask(int s) { return 0x1FFFull << (13 * s); }
static inline int popc(u64 x) { return __builtin_popcountll(x); }
static inline int lowestBit(u64 x) { return __builtin_ctzll(x); }
static inline int highestBit(u64 x) { return 63 - __builtin_clzll(x); }
static inline u64 belowMask(int c) { return ((1ull << rankOf(c)) - 1) << (13 * suitOf(c)); }
static inline int cardPts(int c) { return c == QS ? 13 : c == TD ? 10 : (c >= 39 ? 1 : 0); }

struct Opts { int partnership, passRestrict, queenFirst, avoidLeekha; };
static Opts g_opts = {1, 1, 1, 1};

struct State {
  u64 hand[4];
  u64 excl[4];   // cards each seat has publicly shown it cannot hold
  u64 played;
  int trick[4];
  int trickLen, leader, turn, tricksDone, qsTaker;
  int pts[4];
  u64 hash;      // Zobrist hash of the cards still in hands
};

static u64 zob[4][52];
static void rehash(State& st) {
  st.hash = 0;
  for (int s = 0; s < 4; s++)
    for (u64 m = st.hand[s]; m; m &= m - 1) st.hash ^= zob[s][__builtin_ctzll(m)];
}

struct Persona { int sims; float noise, ws, wp, wo, risk; };

static State G;
static u64 passedMask[4];  // cards seat s passed to seat s+1 this hand
static float totals[4];
static Persona personas[4];
// Personality: habits chosen after the search, with moods from the score and a per-hand memory.
static int styleOf[4];
static float styleTol[5] = {0.f, 1.5f, 3.0f, 3.0f, 3.0f};
static float styleRate[5] = {0.f, 0.9f, 0.8f, 1.0f, 1.0f};
static int tiltedOf[4];
static int habitCount[4];
static int lastHabit;
static int lastTrick[4];
static int lastLeader;
static int OUT[128];

// ---------- RNG ----------
static u64 rngS = 0x9E3779B97F4A7C15ull;
static inline u64 rnd() { rngS ^= rngS << 13; rngS ^= rngS >> 7; rngS ^= rngS << 17; return rngS; }
static inline int rndInt(int n) { return (int)((rnd() >> 33) % (u64)n); }
static inline float rndF() { return (float)(rnd() >> 40) / 16777216.0f; }
static int nthBit(u64 m, int k) { while (k--) m &= m - 1; return lowestBit(m); }
static int randomFromMask(u64 m) { return nthBit(m, rndInt(popc(m))); }

// ---------- Rules ----------
static int trickWinIdx(const State& st) {
  int led = suitOf(st.trick[0]), best = 0;
  for (int i = 1; i < st.trickLen; i++) {
    int c = st.trick[i];
    if (suitOf(c) == led && rankOf(c) > rankOf(st.trick[best])) best = i;
  }
  return best;
}

static bool trickHasLeekha(const State& st) {
  for (int i = 0; i < st.trickLen; i++)
    if (st.trick[i] == QS || st.trick[i] == TD) return true;
  return false;
}

static u64 legalMask(const State& st, int p) {
  u64 h = st.hand[p];
  if (st.trickLen == 0) return h;
  int led = suitOf(st.trick[0]);
  int win = st.trick[trickWinIdx(st)];
  u64 follow = h & suitMask(led);
  if (follow) {
    // Forced leekha: someone else already beats it in its own suit.
    if (led == 2 && (h & bit(QS)) && rankOf(win) > rankOf(QS)) return bit(QS);
    if (led == 1 && (h & bit(TD)) && rankOf(win) > rankOf(TD)) return bit(TD);
    if (g_opts.avoidLeekha && trickHasLeekha(st)) {
      u64 lower = follow & belowMask(win);
      if (lower) return lower;
    }
    return follow;
  }
  u64 lk = h & LEEKHAS;
  if (lk) {
    if (g_opts.queenFirst && (lk & bit(QS))) return bit(QS);
    return lk;
  }
  return h;
}

// Public inference: what a play proves the player does not hold.
static void inferPlay(State& st, int p, int c) {
  if (st.trickLen == 0) return;
  int led = suitOf(st.trick[0]);
  int win = st.trick[trickWinIdx(st)];
  u64& ex = st.excl[p];
  if (suitOf(c) != led) {
    ex |= suitMask(led);
    if (!(bit(c) & LEEKHAS)) ex |= LEEKHAS;
    else if (c == TD && g_opts.queenFirst) ex |= bit(QS);
  } else {
    if (led == 2 && rankOf(win) > rankOf(QS) && c != QS) ex |= bit(QS);
    if (led == 1 && rankOf(win) > rankOf(TD) && c != TD) ex |= bit(TD);
    if (g_opts.avoidLeekha && trickHasLeekha(st) && rankOf(c) > rankOf(win)) ex |= belowMask(win);
  }
}

static int applyMove(State& st, int c) {
  int p = st.turn;
  inferPlay(st, p, c);
  st.hand[p] &= ~bit(c);
  st.hash ^= zob[p][c];
  st.played |= bit(c);
  st.trick[st.trickLen++] = c;
  if (st.trickLen < 4) { st.turn = (p + 1) & 3; return -1; }
  int w = (st.leader + trickWinIdx(st)) & 3;
  int sum = 0;
  for (int i = 0; i < 4; i++) {
    sum += cardPts(st.trick[i]);
    if (st.trick[i] == QS) st.qsTaker = w;
  }
  st.pts[w] += sum;
  st.trickLen = 0;
  st.leader = w;
  st.turn = w;
  st.tricksDone++;
  return w;
}

static bool validPass(u64 h, u64 pm) {
  if (popc(pm) != 3 || (pm & ~h)) return false;
  if (!g_opts.passRestrict) return true;
  for (int s = 0; s < 4; s++) {
    u64 inS = h & suitMask(s), pS = pm & suitMask(s);
    if (inS && pS == inS) {
      if (s == 0 || s == 3) return false;
      int th = (s == 2) ? rankOf(QS) : rankOf(TD);
      for (u64 m = pS; m; m &= m - 1)
        if (rankOf(lowestBit(m)) < th) return false;
    }
  }
  return true;
}

// ---------- Learned playout policy ----------
// Each legal card gets a score: a weighted sum of features seen from the playing seat (its own hand
// plus public information only). The weights are fitted by scripts/policy_train.js to the search's
// own choices and live in policy_weights.h. policyKind 0 keeps the hand-written rules below.
static const int NF = 32;
#include "policy_weights.h"
static_assert(sizeof(POLICY_W) == sizeof(float) * 3 * NF, "policy_weights.h has the wrong shape");
static int policyKind = 0;  // 0 hand-written, 1 learned, 2 learned for leads and discards only
static float FEAT[NF];
// Random noise added to each card's score, so imagined hands don't all follow one scripted line.
// Without it the learned policy measured -0.85 points per hand; with 0.5, about even.
static float policyJitter = 0.5f;

static int situationOf(const State& st, int p) {  // 0 lead, 1 follow suit, 2 discard
  if (st.trickLen == 0) return 0;
  return (legalMask(st, p) & suitMask(suitOf(st.trick[0]))) ? 1 : 2;
}
static inline bool voidIn(const State& st, int o, int s) { return (st.excl[o] & suitMask(s)) == suitMask(s); }

static void cardFeatures(const State& st, int p, int c, float* f) {
  int s = suitOf(c), r = rankOf(c);
  u64 mine = st.hand[p], unseen = ALL & ~st.played & ~mine;
  u64 su = unseen & suitMask(s), mySuit = mine & suitMask(s);
  int lo = popc(su & belowMask(c)), hi = popc(su) - lo;
  int partner = (p + 2) & 3, next = (p + 1) & 3, prev = (p + 3) & 3;
  int trickPts = 0;
  for (int i = 0; i < st.trickLen; i++) trickPts += cardPts(st.trick[i]);
  bool beats = false, partnerWin = false, partnerPlayed = false;
  int win = -1;
  if (st.trickLen > 0) {
    int wi = trickWinIdx(st);
    win = st.trick[wi];
    beats = s == suitOf(st.trick[0]) && r > rankOf(win);
    partnerWin = g_opts.partnership && ((st.leader + wi) & 3) == partner;
    for (int i = 0; i < st.trickLen; i++) if (((st.leader + i) & 3) == partner) partnerPlayed = true;
  }
  int led = st.trickLen ? suitOf(st.trick[0]) : s;
  int top = (st.trickLen == 0 || beats) ? c : win;
  bool overtake = st.trickLen < 3 && (unseen & suitMask(led) & ~belowMask(top) & ~bit(top)) != 0;
  bool qsOut = (unseen & bit(QS)) != 0, tdOut = (unseen & bit(TD)) != 0;
  int heartsUnseen = popc(unseen & suitMask(3));
  int pointsOut = s == 3 ? heartsUnseen : s == 2 ? 13 * qsOut : s == 1 ? 10 * tdOut : 0;
  int team = st.pts[p] + (g_opts.partnership ? st.pts[partner] : 0);
  int opp = st.pts[0] + st.pts[1] + st.pts[2] + st.pts[3] - team;
  int i = 0;
  f[i++] = 1.0f;                                   // 0 bias
  f[i++] = r / 12.0f;                              // 1 rank
  f[i++] = lo / 12.0f;                             // 2 unseen lower cards in the suit
  f[i++] = hi / 12.0f;                             // 3 unseen higher cards in the suit
  f[i++] = popc(mySuit) / 13.0f;                   // 4 cards I hold in the suit
  f[i++] = pointsOut / 13.0f;                      // 5 points of this suit still unseen
  f[i++] = (bit(c) & LEEKHAS) ? 1.0f : 0.0f;       // 6 is a leekha
  f[i++] = cardPts(c) / 13.0f;                     // 7 points on this card
  f[i++] = beats;                                  // 8 beats the current winner
  f[i++] = st.trickLen / 3.0f;                     // 9 position in the trick
  f[i++] = trickPts / 13.0f;                       // 10 points already in the trick
  f[i++] = partnerWin;                             // 11 partner is winning the trick
  f[i++] = overtake;                               // 12 a later player could still take it
  f[i++] = g_opts.partnership && voidIn(st, partner, s);  // 13 partner shown void in this suit
  f[i++] = voidIn(st, next, s);                    // 14 next seat shown void
  f[i++] = voidIn(st, prev, s);                    // 15 previous seat shown void
  f[i++] = (s == 2 && c != QS && (mine & bit(QS))) || (s == 1 && c != TD && (mine & bit(TD)));  // 16 I hold this suit's leekha
  f[i++] = (s == 2 && qsOut) || (s == 1 && tdOut); // 17 this suit's leekha is unseen
  f[i++] = (13 - st.tricksDone) / 13.0f;           // 18 tricks left
  f[i++] = team / 36.0f;                           // 19 my team's points this hand
  f[i++] = opp / 36.0f;                            // 20 the opponents' points this hand
  f[i++] = s == 2 && r > rankOf(QS) && qsOut;      // 21 spade above the unseen queen
  f[i++] = s == 1 && r > rankOf(TD) && tdOut;      // 22 diamond above the unseen ten
  f[i++] = s == 3;                                 // 23 heart
  f[i++] = st.trickLen == 0 && su && hi == 0;      // 24 a lead nobody can beat
  f[i++] = su == 0;                                // 25 nobody else has the suit
  f[i++] = (st.trickLen == 0 || beats) && trickPts > 0;  // 26 takes the points now on the table
  f[i++] = st.trickLen == 3;                       // 27 last to play
  f[i++] = (mySuit & belowMask(c)) == 0;           // 28 my lowest in the suit
  f[i++] = (mySuit & ~belowMask(c) & ~bit(c)) == 0;  // 29 my highest in the suit
  f[i++] = (13 - heartsUnseen - popc(mine & suitMask(3))) / 13.0f;  // 30 hearts already played
  f[i++] = partnerPlayed;                          // 31 partner already played to this trick
}

static int learnedPolicy(const State& st, int p) {
  u64 L = legalMask(st, p);
  if (popc(L) == 1) return lowestBit(L);
  if ((rnd() & 15) == 0) return randomFromMask(L);
  const float* w = POLICY_W[situationOf(st, p)];
  float f[NF];
  int best = -1;
  float bestScore = 0;
  for (u64 m = L; m; m &= m - 1) {
    int c = lowestBit(m);
    cardFeatures(st, p, c, f);
    float sc = policyJitter * rndF();
    for (int i = 0; i < NF; i++) sc += w[i] * f[i];
    if (best < 0 || sc > bestScore) { best = c; bestScore = sc; }
  }
  return best;
}

// ---------- Rollout policy (fast heuristic) ----------
static int policyMove(const State& st, int p) {
  if (policyKind == 1 || (policyKind == 2 && situationOf(st, p) != 1)) return learnedPolicy(st, p);
  u64 L = legalMask(st, p);
  if (popc(L) == 1) return lowestBit(L);
  if ((rnd() & 15) == 0) return randomFromMask(L);

  if (st.trickLen == 0) {
    int best = -1, bestKey = 1 << 30;
    for (u64 m = L; m; m &= m - 1) {
      int c = lowestBit(m);
      // Lower key leads first. What matters is how many unseen lower cards of the suit are out (lo):
      // the fewer there are, the likelier the lead wins the trick. Measured +0.51 points per hand.
      int s = suitOf(c);
      u64 outs = ALL & ~st.played & ~st.hand[p];
      u64 so = outs & suitMask(s);
      int lo = popc(so & belowMask(c)), hi = popc(so) - lo;
      const u64 PC = LEEKHAS | (0x1FFFull << 39);
      int key = lo * 8 + rankOf(c) + (s == 3 ? 6 : 0) + rndInt(4);
      if ((PC & ~st.played) && hi == 0) key += so ? 40 : 60;  // a sure winner while points are out
      if (bit(c) & LEEKHAS) key += (lo == 0 && hi > 0) ? -50 : 100;  // a leekha that can only lose is a fine lead
      // Found by mining the bots' costly leads with the double-dummy solver; measured +0.29 points per hand.
      key += 12 * popc(st.hand[p] & suitMask(s));  // short suits make better leads
      if ((st.excl[(p + 1) & 3] & suitMask(s)) == suitMask(s) || (st.excl[(p + 3) & 3] & suitMask(s)) == suitMask(s)) key += 20;  // an opponent can dump
      if ((s == 2 && c != QS && (st.hand[p] & bit(QS))) || (s == 1 && c != TD && (st.hand[p] & bit(TD)))) key += 40;  // don't draw out the leekha you hold
      if (key < bestKey) { bestKey = key; best = c; }
    }
    return best;
  }

  int led = suitOf(st.trick[0]);
  int winIdx = trickWinIdx(st);
  int win = st.trick[winIdx];
  u64 follow = L & suitMask(led);
  if (follow) {
    u64 under = follow & belowMask(win);
    if (under) return highestBit(under);
    u64 nonLk = follow & ~LEEKHAS;
    u64 pool = nonLk ? nonLk : follow;
    return st.trickLen == 3 ? highestBit(pool) : lowestBit(pool);
  }

  u64 lk = L & LEEKHAS;
  if (lk) return (lk & bit(QS)) ? QS : TD;
  bool partnerWinning = g_opts.partnership && ((st.leader + winIdx) & 3) == ((p + 2) & 3);
  if (!partnerWinning) {
    u64 hearts = L & suitMask(3);
    if (hearts) return highestBit(hearts);
  }
  int best = -1, bk = -(1 << 30);
  for (u64 m = L; m; m &= m - 1) {
    int c = lowestBit(m), s = suitOf(c), r = rankOf(c);
    int k = r * 2 + ((s == 2 && r > rankOf(QS)) ? 20 : 0) + ((s == 1 && r > rankOf(TD)) ? 10 : 0);
    if (partnerWinning && s == 3) k -= 100;
    if (k > bk) { bk = k; best = c; }
  }
  return best;
}

static void rollout(State& st) {
  while (st.tricksDone < 13) applyMove(st, policyMove(st, st.turn));
}

// Deal the cards `me` cannot see, consistent with everything public plus what `me` passed.
// ---------- Memory ----------
// Bots may forget played cards and what plays proved, by importance and age, as people do. recall[s] is the
// per mille chance per finished trick that seat s forgets a small card; 0 is perfect memory and draws no
// random numbers, so a perfect bot plays exactly as before.
static int recall[4];
static u64 forgot[4];          // played cards each seat has forgotten
static u64 forgotInf[4][4];    // forgotInf[me][s]: the bits of excl[s] that me has forgotten
static const int FADE_FAST = 6, FADE_MED = 3, FADE_DIV = 6000;
static void clearMemory() {
  for (int s = 0; s < 4; s++) { forgot[s] = 0; for (int t = 0; t < 4; t++) forgotInf[s][t] = 0; }
}
// The leekhas show in the table's points, and a seat knows what it passed and received.
static u64 neverFade(int me) { return LEEKHAS | passedMask[me] | passedMask[(me + 3) & 3]; }
static int fadeWeight(int c) { return rankOf(c) >= 11 ? FADE_MED : FADE_FAST; }  // kings and aces stay longer
static void fadeAfterTrick() {
  u64 last = 0;
  for (int i = 0; i < 4; i++) if (lastTrick[i] >= 0) last |= bit(lastTrick[i]);
  for (int me = 0; me < 4; me++) {
    int rate = recall[me];
    if (!rate) continue;
    for (u64 m = G.played & ~last & ~forgot[me] & ~neverFade(me); m; m &= m - 1) {
      int c = lowestBit(m);
      if (rndInt(FADE_DIV) < rate * fadeWeight(c)) forgot[me] |= bit(c);
    }
    for (int s = 0; s < 4; s++) {
      if (s == me) continue;
      for (int x = 0; x < 4; x++) {
        u64 k = G.excl[s] & suitMask(x) & ~forgotInf[me][s];
        if (k && rndInt(FADE_DIV) < rate * FADE_MED) forgotInf[me][s] |= k;
      }
    }
  }
}
static bool anyRecall() { return recall[0] | recall[1] | recall[2] | recall[3]; }

static void sampleWorld(const State& seen, int me, State& out) {
  // Imagine from what this seat remembers: forgotten cards may still be out, forgotten inferences are gone.
  State real = seen;
  real.played &= ~forgot[me];
  for (int s = 0; s < 4; s++) real.excl[s] &= ~forgotInf[me][s];
  out = real;
  u64 unknown = ALL & ~real.played & ~real.hand[me];
  int need[4];
  u64 base[4] = {0, 0, 0, 0};
  for (int s = 0; s < 4; s++) need[s] = popc(real.hand[s]);
  need[me] = 0;
  base[me] = real.hand[me];
  int right = (me + 1) & 3;
  u64 fx = passedMask[me] & unknown;
  if (fx) { base[right] |= fx; need[right] -= popc(fx); unknown &= ~fx; }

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
    u64 a[4] = {base[0], base[1], base[2], base[3]};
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
      if (spare) out.played = ALL & ~(a[0] | a[1] | a[2] | a[3]);
      rehash(out);
      return;
    }
  }
  // Every attempt failed (it does not happen in practice): keep the true hands, with played matching them.
  if (spare) { out.played = ALL & ~(out.hand[0] | out.hand[1] | out.hand[2] | out.hand[3]); rehash(out); }
}

// ---------- Perfect-information solver ----------
// Alpha-beta over single card plays with a linear objective: sum of sCoef[s] * points taken by s.
// Seats whose bit is set in sMax maximize it, the others minimize it.
// Transposition table entries are stored at trick boundaries only.

static float sCoef[4];
static int sMax;
static long long nodes, nodeLimit;
static bool aborted;
static int ddMode = -1;  // which review objective the table currently holds

struct TTE { u64 key; float val; unsigned short gen; unsigned char flag; signed char best; };
static const int TT_BITS = 19;
static TTE TT[1 << TT_BITS];
static unsigned short ttGen = 1, genCounter = 1;
static unsigned short nextGen() { if (++genCounter == 0) genCounter = 1; return genCounter; }
// Approximate search: look ahead a few tricks exactly, then estimate with a playout
// that switches to an exact solve once few cards remain.
static bool approxMode = false;
static int approxRoot = 0, approxDepth = 2, leafExact = 12;
static u64 leaderKey[4];
static const float INF = 1e30f;
enum { TT_EXACT = 1, TT_LOWER = 2, TT_UPPER = 3 };

static void initZobrist() {
  u64 x = 0x243F6A8885A308D3ull;
  for (int s = 0; s < 4; s++)
    for (int c = 0; c < 52; c++) {
      x ^= x << 13; x ^= x >> 7; x ^= x << 17;
      zob[s][c] = x * 0x2545F4914F6CDD1Dull;
    }
  for (int s = 0; s < 4; s++) { x ^= x << 13; x ^= x >> 7; x ^= x << 17; leaderKey[s] = x * 0x2545F4914F6CDD1Dull; }
}


static inline u64 hashPos(const State& st) { return st.hash ^ leaderKey[st.leader]; }

static u64 trickMaskOf(const State& st) {
  u64 m = 0;
  for (int i = 0; i < st.trickLen; i++) m |= bit(st.trick[i]);
  return m;
}

// Drop cards that are interchangeable with a lower card the player keeps:
// same suit, same point value, no leekha, and every card between them is
// already out of play (not in the current trick) or in the same hand.
static u64 reduceEquivalent(const State& st, int p, u64 L) {
  u64 transparent = (st.played & ~trickMaskOf(st)) | st.hand[p];
  u64 res = 0;
  for (int s = 0; s < 4; s++) {
    u64 m = L & suitMask(s);
    int prev = -1;
    for (; m; m &= m - 1) {
      int c = lowestBit(m);
      if (prev >= 0 && !((bit(c) | bit(prev)) & LEEKHAS) && cardPts(c) == cardPts(prev)) {
        u64 between = (bit(c) - 1) & ~((bit(prev) << 1) - 1);
        if ((between & ~transparent) == 0) continue;
      }
      res |= bit(c);
      prev = c;
    }
  }
  return res;
}

static int orderMoves(const State& st, int p, u64 L, int* mv, int ttBest) {
  int key[13], n = 0;
  int led = st.trickLen ? suitOf(st.trick[0]) : -1;
  int win = st.trickLen ? st.trick[trickWinIdx(st)] : -1;
  for (u64 m = L; m; m &= m - 1) {
    int c = lowestBit(m), r = rankOf(c), k;
    if (led < 0) k = -r * 2 - ((bit(c) & LEEKHAS) ? 40 : 0) - (suitOf(c) == 3 ? 3 : 0);
    else if (suitOf(c) == led) k = (rankOf(c) < rankOf(win)) ? 100 + r : -r;
    else k = cardPts(c) * 10 + r;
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

static const u64 POINT_CARDS = LEEKHAS | (0x1FFFull << 39);
static float coefLo, coefHi;  // smallest and largest seat coefficient of the current objective

static void setCoefRange() {
  coefLo = coefHi = sCoef[0];
  for (int s = 1; s < 4; s++) { if (sCoef[s] < coefLo) coefLo = sCoef[s]; if (sCoef[s] > coefHi) coefHi = sCoef[s]; }
}

static int pointsLeft(const State& st) {
  u64 inHands = (st.hand[0] | st.hand[1] | st.hand[2] | st.hand[3]) & POINT_CARDS;
  int r = popc(inHands & suitMask(3)) + ((inHands & bit(QS)) ? 13 : 0) + ((inHands & bit(TD)) ? 10 : 0);
  for (int i = 0; i < st.trickLen; i++) r += cardPts(st.trick[i]);
  return r;
}

static float alphaBeta(const State& st, float alpha, float beta);
static int cardsLeft(const State& st) {
  return popc(st.hand[0]) + popc(st.hand[1]) + popc(st.hand[2]) + popc(st.hand[3]);
}
static float leafValue(const State& st) {
  State sim = st;
  while (sim.tricksDone < 13 && cardsLeft(sim) > leafExact) applyMove(sim, policyMove(sim, sim.turn));
  float v = 0;
  for (int s = 0; s < 4; s++) v += sCoef[s] * (float)(sim.pts[s] - st.pts[s]);
  if (sim.tricksDone < 13) {
    approxMode = false;
    v += alphaBeta(sim, -INF, INF);
    approxMode = true;
  }
  return v;
}

static float alphaBeta(const State& st, float alpha, float beta) {
  if (st.tricksDone >= 13) return 0;
  // Every remaining point goes to some seat, which bounds the value.
  int R = pointsLeft(st);
  if (R == 0) return 0;
  float lo = coefLo * (float)R, hi = coefHi * (float)R;
  if (hi <= alpha) return hi;
  if (lo >= beta) return lo;
  if (++nodes > nodeLimit) { aborted = true; return 0; }
  if (approxMode && st.trickLen == 0 && st.tricksDone - approxRoot >= approxDepth && cardsLeft(st) > leafExact)
    return leafValue(st);
  TTE* e = 0;
  u64 key = 0;
  int ttBest = -1;
  if (st.trickLen == 0) {
    key = hashPos(st);
    e = &TT[key & ((1u << TT_BITS) - 1)];
    if (e->key == key && e->gen == ttGen) {
      ttBest = e->best;
      if (e->flag == TT_EXACT) return e->val;
      if (e->flag == TT_LOWER && e->val > alpha) alpha = e->val;
      else if (e->flag == TT_UPPER && e->val < beta) beta = e->val;
      if (alpha >= beta) return e->val;
    }
  }
  float a0 = alpha, b0 = beta;
  int p = st.turn;
  bool isMax = (sMax >> p) & 1;
  u64 L = reduceEquivalent(st, p, legalMask(st, p));
  int mv[13];
  int n = orderMoves(st, p, L, mv, ttBest);
  float best = isMax ? -INF : INF;
  int bestCard = mv[0];
  for (int i = 0; i < n; i++) {
    State ch = st;
    int w = applyMove(ch, mv[i]);
    float gain = (w >= 0) ? sCoef[w] * (float)(ch.pts[w] - st.pts[w]) : 0.0f;
    float v = gain + alphaBeta(ch, alpha - gain, beta - gain);
    if (aborted) return 0;
    if (isMax) {
      if (v > best) { best = v; bestCard = mv[i]; }
      if (best > alpha) alpha = best;
    } else {
      if (v < best) { best = v; bestCard = mv[i]; }
      if (best < beta) beta = best;
    }
    if (alpha >= beta) break;
  }
  if (e) {
    e->key = key; e->val = best; e->gen = ttGen; e->best = (signed char)bestCard;
    e->flag = best <= a0 ? TT_UPPER : (best >= b0 ? TT_LOWER : TT_EXACT);
  }
  return best;
}

static int solveCards = 20;           // exact solve once this many cards remain
static long long solveNodeLimit = 200000;

// Value of a playout from `sim` (already past the root move), measured from base points.
static float playoutValue(State& sim, const int* base, int threshold) {
  while (sim.tricksDone < 13 && cardsLeft(sim) > threshold) applyMove(sim, policyMove(sim, sim.turn));
  float v = 0;
  if (sim.tricksDone < 13) {
    nodes = 0; nodeLimit = solveNodeLimit; aborted = false;
    State keep = sim;
    float f = alphaBeta(sim, -INF, INF);
    if (!aborted) {
      for (int s = 0; s < 4; s++) v += sCoef[s] * (float)(sim.pts[s] - base[s]);
      return v + f;
    }
    sim = keep;
    rollout(sim);
  }
  for (int s = 0; s < 4; s++) v += sCoef[s] * (float)(sim.pts[s] - base[s]);
  return v;
}

// ---------- Decision making ----------
static inline float marginal(float x) { return 1.0f + (x > 72.0f ? 0.24f * (x - 72.0f) : 0.0f); }

// Linearize the game objective around the current scores, from `me`’s point of view.
static void setDecisionObjective(const State& st, int me) {
  const Persona& P = personas[me];
  int partner = (me + 2) & 3;
  for (int s = 0; s < 4; s++) {
    float d = marginal(totals[s] + (float)st.pts[s]);
    if (s == me) sCoef[s] = -P.ws * d;
    else if (g_opts.partnership && s == partner) sCoef[s] = -P.wp * d;
    else sCoef[s] = P.wo * d * (g_opts.partnership ? 1.0f : 0.67f);
  }
  sMax = (1 << me) | (g_opts.partnership ? (1 << partner) : 0);
  setCoefRange();
  ddMode = -1;
  ttGen = nextGen();
}

static float U[13][2048];
static float tmp[2048];
static int moveList[13];
static float moveScore[13];

static void qsortF(float* a, int lo, int hi) {
  while (lo < hi) {
    float p = a[(lo + hi) >> 1];
    int i = lo, j = hi;
    while (i <= j) {
      while (a[i] < p) i++;
      while (a[j] > p) j--;
      if (i <= j) { float t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; }
    }
    if (j - lo < hi - i) { qsortF(a, lo, j); lo = i; } else { qsortF(a, i, hi); hi = j; }
  }
}

static float aggregate(float* row, int sims, float risk) {
  float mean = 0;
  for (int w = 0; w < sims; w++) mean += row[w];
  mean /= (float)sims;
  float ar = risk < 0 ? -risk : risk;
  if (ar < 0.001f || sims < 4) return mean;
  int tail = sims * 3 / 10; if (tail < 1) tail = 1;
  for (int w = 0; w < sims; w++) tmp[w] = row[w];
  qsortF(tmp, 0, sims - 1);
  float t = 0;
  if (risk < 0) for (int w = 0; w < tail; w++) t += tmp[w];
  else for (int w = sims - tail; w < sims; w++) t += tmp[w];
  t /= (float)tail;
  return (1 - ar) * mean + ar * t;
}

// ---------- Hand record for review ----------
static u64 dealt[4];
static int dealLeader;
static int history[52];
static int histLen;
static void dealtState(State& st);

// ---------- Reader (Expert) ----------
// An Expert bot weights each imagined deal by how likely the other players' actual plays were in it, under a
// small network that predicts the card a player picks. Design: docs/superpowers/specs/2026-12-03-leekha-expert-reader-design.md.
// What each seat has shown this hand, all public: the network's history inputs.
struct Hist { unsigned char lead[4][4], disc[4][4], over[4][4], duck[4][4], top[4][4], won[4], discPts[4]; signed char lastLead[4]; };
static const int NH = 13, NI = NF + NH;  // 10 history inputs and the situation as three flags
static void histClear(Hist& h) {
  unsigned char* b = (unsigned char*)&h;
  for (unsigned i = 0; i < sizeof(Hist); i++) b[i] = 0;
  for (int s = 0; s < 4; s++) h.lastLead[s] = -1;
}
// Called with the state before card c is played.
static void histNote(Hist& h, const State& st, int c) {
  int p = st.turn, s = suitOf(c), r = rankOf(c);
  if (st.trickLen == 0) { h.lead[p][s]++; h.lastLead[p] = (signed char)s; }
  else if (s != suitOf(st.trick[0])) { h.disc[p][s]++; if (cardPts(c)) h.discPts[p] = 1; }
  else if (r > rankOf(st.trick[trickWinIdx(st)])) h.over[p][s]++;
  else h.duck[p][s]++;
  if (r + 1 > h.top[p][s]) h.top[p][s] = (unsigned char)(r + 1);
  if (st.trickLen == 3) {
    State t = st;
    applyMove(t, c);
    h.won[t.leader]++;
  }
}
static void readInputs(const State& st, const Hist& h, int p, int c, float* f) {
  cardFeatures(st, p, c, f);
  int s = suitOf(c), partner = (p + 2) & 3;
  float* x = f + NF;
  int others = 0;
  for (int o = 0; o < 4; o++) if (o != p && !(g_opts.partnership && o == partner)) others += h.lead[o][s];
  x[0] = h.lead[p][s] / 3.0f;                                     // times this player led the suit
  x[1] = g_opts.partnership ? h.lead[partner][s] / 3.0f : 0.0f;   // times the partner led it
  x[2] = others / 3.0f;                                           // times the opponents led it
  x[3] = h.lastLead[p] == s;                                      // the player's last lead was this suit
  x[4] = h.disc[p][s] / 3.0f;                                     // times the player threw this suit away
  x[5] = h.over[p][s] / 3.0f;                                     // times it played over the winner in this suit
  x[6] = h.duck[p][s] / 3.0f;                                     // times it played under
  x[7] = h.top[p][s] / 13.0f;                                     // highest card it played in the suit
  x[8] = h.won[p] / 13.0f;                                        // tricks it took
  x[9] = h.discPts[p];                                            // it threw away a point card
  int sit = situationOf(st, p);
  x[10] = sit == 0; x[11] = sit == 1; x[12] = sit == 2;
}
#include "read_weights.h"
static_assert(sizeof(RW1) == sizeof(float) * NI * RH1, "read_weights.h has the wrong number of inputs");
static float readNet(const float* in) {
  float a[RH1], b[RH2];
  for (int j = 0; j < RH1; j++) {
    float v = RB1[j];
    for (int i = 0; i < NI; i++) v += in[i] * RW1[i][j];
    a[j] = v > 0 ? v : 0;
  }
  for (int k = 0; k < RH2; k++) {
    float v = RB2[k];
    for (int j = 0; j < RH1; j++) v += a[j] * RW2[j][k];
    b[k] = v > 0 ? v : 0;
  }
  float v = RB3;
  for (int k = 0; k < RH2; k++) v += b[k] * RW3[k];
  return v;
}
static float fexp(float x) {
  if (x < -80.0f) return 0.0f;
  float y = x * 1.4426950f;
  int k = (int)y;
  if (y < 0 && (float)k != y) k--;
  float r = x - (float)k * 0.69314718f;
  float q = 1 + r * (1 + r * (0.5f + r * (0.16666667f + r * (0.041666668f + r * 0.0083333338f))));
  union { float f; int i; } u;
  u.i = (k + 127) << 23;
  return q * u.f;
}
// Each seat's reading temperature: 0 off. The network's scores are multiplied by it before the softmax; below 1
// it trusts the network less, which keeps more imagined deals in play (Normal's 300 needed 0.5).
static float readTemp[4];
// Experimental (off unless set_reader_opts): readMix blends each predicted probability with an even chance over
// the legal cards, so one surprising card cannot rule a deal out; readPool imagines pool times as many deals, weights
// them, and plays out `sims` of them drawn in proportion to their weights.
static float readMix[4];
static int readPool[4];
static double readEss;  // effective number of deals behind the last reading decision: (sum w)^2 / sum w^2
static int histWho[52];  // who played each recorded card, filled once per decision
static double worldW[2048];
static const int MAXCAND = 8192;
struct Cand { u64 hand[4], played; };
static Cand cand[MAXCAND];
static double candW[MAXCAND];
static inline bool reading(const State& st, int me) { return readTemp[me] > 0 && &st == &G && histLen > 0; }
// The likelihood of the other seats' recorded plays if they held this world's hands. 0 when one was illegal.
static double worldWeight(const State& world, int me) {
  State r;
  dealtState(r);
  for (int s = 0; s < 4; s++) if (s != me) r.hand[s] = world.hand[s];
  for (int i = 0; i < histLen; i++) if (histWho[i] != me) r.hand[histWho[i]] |= bit(history[i]);
  rehash(r);
  Hist h;
  histClear(h);
  double wt = 1;
  float in[NI], sc[13];
  for (int i = 0; i < histLen; i++) {
    int p = r.turn, c = history[i];
    if (p != me) {
      u64 L = legalMask(r, p);
      if (!(L & bit(c))) return 0;
      if (popc(L) > 1) {
        int k = 0, ai = 0;
        float mx = -1e30f;
        for (u64 m = L; m; m &= m - 1) {
          int x = lowestBit(m);
          readInputs(r, h, p, x, in);
          float v = readTemp[me] * readNet(in);
          if (x == c) ai = k;
          sc[k++] = v;
          if (v > mx) mx = v;
        }
        float sum = 0;
        for (int j = 0; j < k; j++) sum += fexp(sc[j] - mx);
        float pr = fexp(sc[ai] - mx) / sum;
        if (readMix[me] > 0) pr = (1 - readMix[me]) * pr + readMix[me] / k;
        wt *= pr;
      }
    }
    histNote(h, r, c);
    applyMove(r, c);
  }
  return wt;
}

// Card locations (defined further down).
static float beliefPow[4];  // 0 off; else how far the network's scores are trusted (1 fully)
struct Hist;
static void beliefScaleInit();
static void beliefReplay(Hist& h, u64 by[4]);
static void beliefProbs(const State& st, const Hist& h, const u64 by[4], int me, float alpha);
static void sampleWorldBelief(const State& real, int me, State& out);
static inline bool believing(const State& st, int me);
static int evaluate(const State& st, int me, int sims) {
  u64 L = legalMask(st, me);
  int n = 0;
  for (u64 m = L; m; m &= m - 1) moveList[n++] = lowestBit(m);
  if (sims < 1) sims = 1;
  if (sims > 2048) sims = 2048;
  setDecisionObjective(st, me);
  bool rd = reading(st, me), bel = believing(st, me);
  if (bel) {
    Hist h;
    u64 by[4];
    beliefReplay(h, by);
    beliefProbs(st, h, by, me, beliefPow[me]);
  }
  if (rd) {
    State pub;
    dealtState(pub);
    for (int i = 0; i < histLen; i++) { histWho[i] = pub.turn; applyMove(pub, history[i]); }
  }
  State world, sim;
  int pool = rd && readPool[me] > 1 ? readPool[me] : 1;
  int nc = pool > 1 ? (sims * pool < MAXCAND ? sims * pool : MAXCAND) : 0;
  if (nc) {
    // Weight nc imagined deals, then keep sims of them by systematic resampling; the kept deals count equally.
    double tot = 0, sq = 0;
    for (int k = 0; k < nc; k++) {
      if (bel) sampleWorldBelief(st, me, world); else sampleWorld(st, me, world);
      for (int s = 0; s < 4; s++) cand[k].hand[s] = world.hand[s];
      cand[k].played = world.played;
      candW[k] = worldWeight(world, me);
      tot += candW[k]; sq += candW[k] * candW[k];
    }
    readEss = sq > 0 ? tot * tot / sq : 0;
    double step = tot / sims, u = rndF() * step, acc = 0;
    int k = 0;
    for (int w = 0; w < sims; w++) {
      int pick = w % nc;
      if (tot > 0) {
        double target = u + w * step;
        while (k < nc - 1 && acc + candW[k] <= target) acc += candW[k++];
        pick = k;
      }
      for (int s = 0; s < 4; s++) world.hand[s] = cand[pick].hand[s];
      world.played = cand[pick].played;
      rehash(world);
      worldW[w] = 1.0;
      for (int i = 0; i < n; i++) {
        sim = world;
        applyMove(sim, moveList[i]);
        U[i][w] = playoutValue(sim, st.pts, solveCards);
      }
    }
    for (int i = 0; i < n; i++) moveScore[i] = aggregate(U[i], sims, personas[me].risk);
    return n;
  }
  for (int w = 0; w < sims; w++) {
    if (bel) sampleWorldBelief(st, me, world); else sampleWorld(st, me, world);
    worldW[w] = rd ? worldWeight(world, me) : 1.0;
    for (int i = 0; i < n; i++) {
      sim = world;
      applyMove(sim, moveList[i]);
      U[i][w] = playoutValue(sim, st.pts, solveCards);
    }
  }
  for (int i = 0; i < n; i++) moveScore[i] = aggregate(U[i], sims, personas[me].risk);
  if (rd) {
    // The weighted mean over worlds; risk blending is not applied to it (bots play with risk 0).
    double tot = 0, sq = 0;
    for (int w = 0; w < sims; w++) { tot += worldW[w]; sq += worldW[w] * worldW[w]; }
    readEss = sq > 0 ? tot * tot / sq : 0;
    if (tot > 0)
      for (int i = 0; i < n; i++) {
        double a = 0;
        for (int w = 0; w < sims; w++) a += worldW[w] * U[i][w];
        moveScore[i] = (float)(a / tot);
      }
  }
  return n;
}

static bool isDanger(int c) { return c == QS || c == QS + 1 || c == QS + 2 || (suitOf(c) == 1 && rankOf(c) >= rankOf(TD)); }
static int cardPoints(int c) { return c == QS ? 13 : c == TD ? 10 : suitOf(c) == 3 ? 1 : 0; }
static int highestIn(u64 m) { int b = -1; for (; m; m &= m - 1) { int c = lowestBit(m); if (b < 0 || rankOf(c) > rankOf(b)) b = c; } return b; }
static int lowestIn(u64 m) { int b = -1; for (; m; m &= m - 1) { int c = lowestBit(m); if (b < 0 || rankOf(c) < rankOf(b)) b = c; } return b; }
static bool knownVoid(const State& st, int p, int s) { return (st.excl[p] & suitMask(s)) == suitMask(s); }

// The style's first applicable habit, as a legal card, or -1. Sets lastHabit.
static int habitCard(const State& st, int me) {
  lastHabit = 0;
  int style = styleOf[me];
  if (style == 0) return -1;
  u64 L = legalMask(st, me), h = st.hand[me];
  int partner = me ^ 2;
  if (st.trickLen == 0) {
    if (style == 2 && !(st.played & bit(QS)) && !(h & bit(QS))) {
      u64 low = L & suitMask(2) & (bit(QS) - 1);
      if (low) { lastHabit = 1; return lowestIn(low); }
    }
    // Hunting the ten of diamonds it passed away.
    if (style == 2 && (passedMask[me] & bit(TD)) && !(st.played & bit(TD))) {
      u64 low = L & suitMask(1) & (bit(TD) - 1);
      if (low) { lastHabit = 10; return lowestIn(low); }
    }
    if (style == 3 && g_opts.partnership)
      for (int s = 0; s < 4; s++)
        if ((L & suitMask(s)) && knownVoid(st, partner, s)) { lastHabit = 6; return lowestIn(L & suitMask(s)); }
    return -1;
  }
  int led = suitOf(st.trick[0]), wi = 0, trickPts = 0;
  for (int i = 0; i < st.trickLen; i++) {
    if (suitOf(st.trick[i]) == led && rankOf(st.trick[i]) > rankOf(st.trick[wi])) wi = i;
    trickPts += cardPoints(st.trick[i]);
  }
  int winCard = st.trick[wi], winSeat = (st.leader + wi) & 3;
  u64 follow = L & suitMask(led);
  u64 under = 0, over = 0;
  for (u64 m = follow; m; m &= m - 1) { int c = lowestBit(m); if (rankOf(c) < rankOf(winCard)) under |= bit(c); else over |= bit(c); }
  bool partnerWins = g_opts.partnership && winSeat == partner;
  switch (style) {
    case 2:
      if (follow && st.trickLen < 3 && trickPts == 0) { lastHabit = 2; return highestIn(follow); }
      break;
    case 1:
      if (follow && under) { lastHabit = 3; return highestIn(under); }
      if (!follow) { u64 d = 0; for (u64 m = L; m; m &= m - 1) if (isDanger(lowestBit(m))) d |= bit(lowestBit(m)); lastHabit = 4; return highestIn(d ? d : L); }
      break;
    case 3:
      if (partnerWins && under) { lastHabit = 5; return highestIn(under); }
      break;
    case 4:
      if (partnerWins && !follow) {
        int best = -1; for (u64 m = L; m; m &= m - 1) { int c = lowestBit(m); if (cardPoints(c) > 0 && (best < 0 || cardPoints(c) > cardPoints(best))) best = c; }
        lastHabit = 7; return best >= 0 ? best : highestIn(L);
      }
      if (partnerWins && trickPts == 0 && over) { lastHabit = 8; return lowestIn(over); }
      break;
  }
  return -1;
}

// Tolerance and rate after moods: Nervous near 101, Reckless when far behind, Tilted after taking the queen.
static void styleDials(int me, float& tol, float& rate) {
  int st = styleOf[me];
  tol = styleTol[st]; rate = styleRate[st];
  if (st == 0) return;
  float lo = totals[0];
  for (int s = 1; s < 4; s++) if (totals[s] < lo) lo = totals[s];
  if (totals[me] >= 80.f) { tol *= 0.5f; rate *= 0.5f; }
  else if (totals[me] - lo >= 25.f) { tol *= 1.5f; rate += 0.1f; if (rate > 1.f) rate = 1.f; }
  if (tiltedOf[me] && st == 2) tol *= 1.5f;
}

// ---------- Passing ----------
static float danger(int c, u64 h) {
  int s = suitOf(c), r = rankOf(c);
  int nS = popc(h & suitMask(s));
  if (s == 2) {
    if (c == QS) return nS <= 4 ? 100.f : 10.f;
    if (r > rankOf(QS)) return (h & bit(QS)) ? (nS <= 4 ? 70.f : 25.f) : (nS <= 3 ? 60.f : 20.f);
    return (float)r;
  }
  if (s == 1) {
    if (c == TD) return nS <= 4 ? 85.f : 12.f;
    if (r > rankOf(TD)) return 30.f + 2.f * r;
    return (float)r;
  }
  if (s == 3) return r >= 8 ? 12.f + 2.f * r : 0.8f * r;
  return r >= 9 ? 8.f + r : 0.5f * r;
}

// Best `k` valid passes by the heuristic, best first. Returns how many were found.
static int topPasses(u64 h, u64* outP, float* outS, int k, bool jitter) {
  int cs[13], n = 0;
  for (u64 m = h; m; m &= m - 1) cs[n++] = lowestBit(m);
  float d[13];
  for (int i = 0; i < n; i++) d[i] = danger(cs[i], h) + (jitter ? rndF() * 2.f : 0.f);
  int found = 0;
  for (int i = 0; i < n; i++)
    for (int j = i + 1; j < n; j++)
      for (int l = j + 1; l < n; l++) {
        u64 pm = bit(cs[i]) | bit(cs[j]) | bit(cs[l]);
        if (!validPass(h, pm)) continue;
        float sc = d[i] + d[j] + d[l];
        u64 rest = h & ~pm;
        for (int s = 0; s < 3; s++)
          if ((h & suitMask(s)) && !(rest & suitMask(s))) sc += 18.f;
        int pos;
        if (found < k) pos = found++;
        else if (sc > outS[k - 1]) pos = k - 1;
        else continue;
        while (pos > 0 && outS[pos - 1] < sc) { outS[pos] = outS[pos - 1]; outP[pos] = outP[pos - 1]; pos--; }
        outS[pos] = sc; outP[pos] = pm;
      }
  return found;
}

static u64 heuristicPass(u64 h, bool jitter) {
  u64 p; float s;
  return topPasses(h, &p, &s, 1, jitter) ? p : 0;
}

static const int PASS_K = 8;
static u64 passCand[PASS_K];
static float passScore[PASS_K];
static float passU[PASS_K][512];

// Simulate candidate passes: deal the unseen cards, let the others pass by heuristic, play it out.
static int simulatePasses(int seat, int sims, u64 extra) {
  float hs[PASS_K];
  int k = topPasses(G.hand[seat], passCand, hs, PASS_K, false);
  if (extra) {
    bool have = false;
    for (int i = 0; i < k; i++) have = have || passCand[i] == extra;
    if (!have) { if (k < PASS_K) passCand[k++] = extra; else passCand[PASS_K - 1] = extra; }
  }
  if (sims > 512) sims = 512;
  if (k <= 1 || sims < 1) { for (int i = 0; i < k; i++) passScore[i] = -(float)i; return k; }
  State base = G;
  for (int s = 0; s < 4; s++) base.pts[s] = 0;
  setDecisionObjective(base, seat);
  int zero[4] = {0, 0, 0, 0};
  u64 unknown = ALL & ~G.hand[seat];
  int cards[39], n = 0;
  for (u64 m = unknown; m; m &= m - 1) cards[n++] = lowestBit(m);
  for (int w = 0; w < sims; w++) {
    for (int i = n - 1; i > 0; i--) { int j = rndInt(i + 1); int t = cards[i]; cards[i] = cards[j]; cards[j] = t; }
    u64 H[4]; H[seat] = G.hand[seat];
    int idx = 0;
    for (int s = 0; s < 4; s++) {
      if (s == seat) continue;
      H[s] = 0;
      for (int t = 0; t < 13; t++) H[s] |= bit(cards[idx++]);
    }
    u64 P[4];
    for (int s = 0; s < 4; s++) if (s != seat) P[s] = heuristicPass(H[s], true);
    for (int c = 0; c < k; c++) {
      P[seat] = passCand[c];
      State sim = base;
      for (int s = 0; s < 4; s++) sim.hand[s] = (H[s] & ~P[s]) | P[(s + 3) & 3];
      rehash(sim);
      passU[c][w] = playoutValue(sim, zero, 12);
    }
  }
  for (int c = 0; c < k; c++) passScore[c] = aggregate(passU[c], sims, personas[seat].risk);
  return k;
}

// The style's pass habit as a pass mask, or 0. Searches the 64 best heuristic passes. Sets lastHabit.
static u64 passHabit(int seat) {
  lastHabit = 0;
  int style = styleOf[seat];
  u64 h = G.hand[seat];
  if (style != 1 && style != 2) return 0;
  if (style == 2 && !(h & bit(QS))) return 0;
  static u64 P[64]; static float Sc[64];
  int k = topPasses(h, P, Sc, 64, false), best = -1, bestN = -1;
  for (int i = 0; i < k; i++) {
    if (style == 2 && !(P[i] & bit(QS))) { lastHabit = 21; return P[i]; }
    if (style == 1) { int n = 0; for (u64 m = P[i]; m; m &= m - 1) n += isDanger(lowestBit(m)); if (n > bestN) { bestN = n; best = i; } }
  }
  if (style == 1 && bestN > 0) { lastHabit = 22; return P[best]; }
  return 0;
}

// ---------- Exports ----------
EXPORT(out_ptr) int out_ptr() { return (int)(unsigned long)OUT; }

EXPORT(init) void init(u32 seed) {
  rngS = 0x9E3779B97F4A7C15ull ^ ((u64)seed * 0xD1B54A32D192ED03ull);
  if (!rngS) rngS = 1;
  for (int i = 0; i < 8; i++) rnd();
  for (int s = 0; s < 4; s++) { personas[s] = {300, 0.f, 1.f, 1.f, 0.5f, 0.f}; styleOf[s] = 0; tiltedOf[s] = 0; habitCount[s] = 0; recall[s] = 0; readTemp[s] = 0; readMix[s] = 0; readPool[s] = 1; beliefPow[s] = 0; }
  beliefScaleInit();
  clearMemory();
  initZobrist();
}

// Reseeds only the random stream: the hand in play, personas and hash keys are untouched.
// The tournament harness uses it to give each side its own random stream after dealing.
EXPORT(set_seed) void set_seed(u32 seed) {
  rngS = 0x9E3779B97F4A7C15ull ^ ((u64)seed * 0xD1B54A32D192ED03ull);
  if (!rngS) rngS = 1;
  for (int i = 0; i < 8; i++) rnd();
}

EXPORT(set_options) void set_options(int partnership, int passRestrict, int queenFirst, int avoidLeekha) {
  g_opts = {partnership, passRestrict, queenFirst, avoidLeekha};
}

EXPORT(set_persona) void set_persona(int seat, int sims, float noise, float ws, float wp, float wo, float risk) {
  personas[seat & 3] = {sims, noise, ws, wp, wo, risk};
}

EXPORT(set_style) void set_style(int seat, int style) { styleOf[seat & 3] = (style >= 0 && style <= 4) ? style : 0; }
EXPORT(set_style_dials) void set_style_dials(int style, int tolMilli, int rateMilli) {
  if (style < 1 || style > 4) return;
  styleTol[style] = tolMilli / 1000.f; styleRate[style] = rateMilli / 1000.f;
}
EXPORT(habit_card) int habit_card(int seat) { return habitCard(G, seat & 3); }
EXPORT(last_habit) int last_habit() { return lastHabit; }
EXPORT(habit_count) int habit_count(int seat) { return habitCount[seat & 3]; }

EXPORT(set_solver) void set_solver(int cards, int nodeLimitK) {
  solveCards = cards;
  solveNodeLimit = (long long)nodeLimitK * 1000;
}

EXPORT(set_policy) void set_policy(int kind) { policyKind = (kind >= 0 && kind <= 2) ? kind : 0; }
EXPORT(set_policy_jitter) void set_policy_jitter(int milli) { policyJitter = milli < 0 ? 0.0f : milli / 1000.0f; }
EXPORT(feat_count) int feat_count() { return NF; }
EXPORT(feat_ptr) int feat_ptr() { return (int)(unsigned long)FEAT; }
// Features of a card for `seat` in the game in play; returns the situation (0 lead, 1 follow, 2 discard).
EXPORT(card_features) int card_features(int seat, int card) {
  cardFeatures(G, seat & 3, card, FEAT);
  return situationOf(G, seat & 3);
}
// The same with every other hand hidden. Tests use it to prove the features don't peek.
EXPORT(card_features_blind) int card_features_blind(int seat, int card) {
  State b = G;
  for (int s = 0; s < 4; s++) if (s != (seat & 3)) b.hand[s] = 0;
  cardFeatures(b, seat & 3, card, FEAT);
  return situationOf(b, seat & 3);
}
// The card the current playout policy would choose for `seat` now.
EXPORT(policy_pick) int policy_pick(int seat) { return policyMove(G, seat & 3); }
// Expert reader for a seat: temperature in thousandths, 0 or less is off. Like the persona, init clears it and the saved state leaves it out.
EXPORT(set_reader) void set_reader(int seat, int milli) { if (seat >= 0 && seat < 4) readTemp[seat] = milli > 0 ? milli / 1000.0f : 0.0f; }
// Experimental reader options: mix in thousandths (0 to 1000), pool 1 to 16 (1 is off).
EXPORT(set_reader_opts) void set_reader_opts(int seat, int mixMilli, int pool) {
  if (seat < 0 || seat > 3) return;
  readMix[seat] = mixMilli > 0 ? (mixMilli < 1000 ? mixMilli : 1000) / 1000.0f : 0.0f;
  readPool[seat] = pool > 1 ? (pool < 16 ? pool : 16) : 1;
}
EXPORT(read_ess) int read_ess() { return (int)(readEss * 10 + 0.5); }
EXPORT(read_inputs) int read_inputs() { return NI; }
// Training data: the recorded hand replayed with the real hands. For each decision with a choice, READ_META gets
// (seat, situation, legal count, index of the card played) and READ_FEAT the legal cards' inputs in card order.
static int READ_META[52 * 4];
static float READ_FEAT[52 * 13 * NI];
EXPORT(read_meta_ptr) int read_meta_ptr() { return (int)(unsigned long)READ_META; }
EXPORT(read_feat_ptr) int read_feat_ptr() { return (int)(unsigned long)READ_FEAT; }
EXPORT(read_decisions) int read_decisions() {
  State st;
  Hist h;
  dealtState(st);
  histClear(h);
  int nd = 0, nf = 0;
  for (int i = 0; i < histLen; i++) {
    int p = st.turn, c = history[i];
    u64 L = legalMask(st, p);
    int n = popc(L);
    if (n > 1) {
      int k = 0, ai = -1;
      for (u64 m = L; m; m &= m - 1, k++) {
        int x = lowestBit(m);
        if (x == c) ai = k;
        readInputs(st, h, p, x, READ_FEAT + nf);
        nf += NI;
      }
      READ_META[4 * nd] = p; READ_META[4 * nd + 1] = situationOf(st, p); READ_META[4 * nd + 2] = n; READ_META[4 * nd + 3] = ai;
      nd++;
    }
    histNote(h, st, c);
    applyMove(st, c);
  }
  return nd;
}
// The network's score (x10000) for row r of READ_FEAT; the tests check it against the header.
EXPORT(read_score) int read_score(int r) { return (r >= 0 && r < 52 * 13) ? (int)(readNet(READ_FEAT + r * NI) * 10000) : 0; }

// ---------- Card locations (experimental, off unless set_belief) ----------
// A network guesses, from one seat's view, which other seat holds each unseen card. Imagined deals are then drawn
// from those guesses instead of evenly. Inputs are small counts (BIN bytes), each times BSCALE.
static const int BN = 636;
static float BSCALE[BN];
static void beliefScaleInit() {
  for (int i = 0; i < BN; i++) BSCALE[i] = 1.0f;
  for (int i = 524; i < 527; i++) BSCALE[i] = 1 / 13.0f;          // hand sizes
  for (int r = 0; r < 4; r++)
    for (int x = 0; x < 4; x++)
      for (int k = 0; k < 5; k++) BSCALE[527 + (r * 4 + x) * 5 + k] = k == 4 ? 1 / 13.0f : 1 / 3.0f;
  for (int i = 607; i < 611; i++) BSCALE[i] = 1 / 13.0f;          // tricks taken
  for (int i = 631; i < 635; i++) BSCALE[i] = 1 / 36.0f;          // points taken
  BSCALE[635] = 1 / 13.0f;                                         // tricks done
}
static inline unsigned char clampB(int v) { return (unsigned char)(v < 0 ? 0 : v > 255 ? 255 : v); }
// Seat me's view, with seats counted from me (r = 1 is the seat me passes to). by[s] holds the cards s played.
static void beliefRaw(const State& st, const Hist& h, const u64 by[4], int me, unsigned char* x) {
  for (int i = 0; i < BN; i++) x[i] = 0;
  for (u64 m = st.hand[me]; m; m &= m - 1) x[lowestBit(m)] = 1;
  for (int r = 0; r < 4; r++)
    for (u64 m = by[(me + r) & 3]; m; m &= m - 1) x[52 + r * 52 + lowestBit(m)] = 1;
  for (u64 m = passedMask[me]; m; m &= m - 1) x[260 + lowestBit(m)] = 1;
  for (u64 m = passedMask[(me + 3) & 3]; m; m &= m - 1) x[312 + lowestBit(m)] = 1;
  for (int r = 1; r < 4; r++)
    for (u64 m = st.excl[(me + r) & 3]; m; m &= m - 1) x[364 + (r - 1) * 52 + lowestBit(m)] = 1;
  if (st.trickLen > 0) x[520 + ((st.leader - me) & 3)] = 1;
  for (int r = 1; r < 4; r++) x[524 + r - 1] = clampB(popc(st.hand[(me + r) & 3]));
  for (int r = 0; r < 4; r++) {
    int s = (me + r) & 3;
    for (int k = 0; k < 4; k++) {
      unsigned char* y = x + 527 + (r * 4 + k) * 5;
      y[0] = h.lead[s][k]; y[1] = h.disc[s][k]; y[2] = h.over[s][k]; y[3] = h.duck[s][k]; y[4] = h.top[s][k];
    }
    x[607 + r] = h.won[s];
    x[611 + r] = h.discPts[s];
    if (h.lastLead[s] >= 0) x[615 + r * 4 + h.lastLead[s]] = 1;
    x[631 + r] = clampB(st.pts[s]);
  }
  x[635] = clampB(st.tricksDone);
}
#include "belief_weights.h"
static_assert(sizeof(BW1) == sizeof(float) * BN * BH1, "belief_weights.h has the wrong number of inputs");
// The network's 156 scores (card c, seat r = 1..3 at c * 3 + r - 1).
static void beliefNet(const unsigned char* x, float* out) {
  float a[BH1], b[BH2];
  for (int j = 0; j < BH1; j++) a[j] = BB1[j];
  for (int i = 0; i < BN; i++)
    if (x[i]) {
      float v = x[i] * BSCALE[i];
      for (int j = 0; j < BH1; j++) a[j] += v * BW1[i][j];
    }
  for (int j = 0; j < BH1; j++) if (a[j] < 0) a[j] = 0;
  for (int k = 0; k < BH2; k++) {
    float v = BB2[k];
    for (int j = 0; j < BH1; j++) v += a[j] * BW2[j][k];
    b[k] = v > 0 ? v : 0;
  }
  for (int o = 0; o < 156; o++) {
    float v = BB3[o];
    for (int k = 0; k < BH2; k++) v += b[k] * BW3[k][o];
    out[o] = v;
  }
}
static const float LOGN[14] = {0, 0, 0.6931472f, 1.0986123f, 1.3862944f, 1.6094379f, 1.7917595f, 1.9459101f,
                               2.0794415f, 2.1972246f, 2.3025851f, 2.3978953f, 2.4849066f, 2.5649494f};
static float BP[52][4];      // BP[c][s]: the chance that seat s holds unseen card c, from the last beliefProbs
// Cards seat me cannot see, and how many of them each seat holds (the cards me passed are known).
static u64 beliefUnknown(const State& st, int me, int need[4]) {
  int right = (me + 1) & 3;
  for (int s = 0; s < 4; s++) need[s] = s == me ? 0 : popc(st.hand[s]);
  need[right] -= popc(passedMask[me] & st.hand[right]);
  return ALL & ~st.played & ~st.hand[me] & ~passedMask[me];
}
// Rebuilds the public record of the hand so far: who played what, and what each seat has shown.
static void beliefReplay(Hist& h, u64 by[4]) {
  State r;
  dealtState(r);
  histClear(h);
  for (int s = 0; s < 4; s++) by[s] = 0;
  for (int i = 0; i < histLen; i++) { by[r.turn] |= bit(history[i]); histNote(h, r, history[i]); applyMove(r, history[i]); }
}
static void beliefProbs(const State& st, const Hist& h, const u64 by[4], int me, float alpha) {
  unsigned char x[BN];
  float sc[156];
  beliefRaw(st, h, by, me, x);
  beliefNet(x, sc);
  int need[4];
  u64 unk = beliefUnknown(st, me, need);
  for (int c = 0; c < 52; c++) {
    for (int s = 0; s < 4; s++) BP[c][s] = 0;
    if (!(unk & bit(c))) continue;
    float l[4], mx = -1e30f;
    for (int r = 1; r < 4; r++) {
      int s = (me + r) & 3;
      l[r] = -1e30f;
      if (need[s] <= 0 || (st.excl[s] & bit(c))) continue;
      l[r] = alpha * sc[c * 3 + r - 1] + LOGN[need[s] < 14 ? need[s] : 13];
      if (l[r] > mx) mx = l[r];
    }
    if (mx < -1e29f) continue;
    float sum = 0;
    for (int r = 1; r < 4; r++) if (l[r] > -1e29f) sum += (BP[c][(me + r) & 3] = fexp(l[r] - mx));
    for (int r = 1; r < 4; r++) BP[c][(me + r) & 3] /= sum;
  }
}
// One deal drawn from BP: each card in turn (the most constrained first) goes to seat s with a chance in proportion
// to BP[c][s] times the seat's free places over the chance it still expects to receive. Even guesses give the plain
// sampler's deal. Falls back to sampleWorld if the guesses cannot be met.
static void sampleWorldBelief(const State& real, int me, State& out) {
  out = real;
  int need[4];
  u64 unknown = beliefUnknown(real, me, need);
  u64 base[4] = {0, 0, 0, 0};
  base[me] = real.hand[me];
  int right = (me + 1) & 3;
  base[right] |= passedMask[me] & real.hand[right];
  int cards[52], n = 0, order[52], cnt[52];
  for (u64 m = unknown; m; m &= m - 1) cards[n++] = lowestBit(m);
  for (int attempt = 0; attempt < 20; attempt++) {
    for (int i = n - 1; i > 0; i--) { int j = rndInt(i + 1); int t = cards[i]; cards[i] = cards[j]; cards[j] = t; }
    float rem[4] = {0, 0, 0, 0};
    for (int i = 0; i < n; i++) {
      int k = 0;
      for (int s = 0; s < 4; s++) if (BP[cards[i]][s] > 0) { k++; rem[s] += BP[cards[i]][s]; }
      cnt[i] = k; order[i] = i;
    }
    for (int i = 1; i < n; i++) {
      int x = order[i], j = i - 1;
      while (j >= 0 && cnt[order[j]] > cnt[x]) { order[j + 1] = order[j]; j--; }
      order[j + 1] = x;
    }
    int cap[4] = {need[0], need[1], need[2], need[3]};
    u64 a[4] = {base[0], base[1], base[2], base[3]};
    bool ok = true;
    for (int i = 0; i < n && ok; i++) {
      int c = cards[order[i]];
      float w[4], tot = 0;
      for (int s = 0; s < 4; s++) {
        w[s] = 0;
        if (cap[s] <= 0 || BP[c][s] <= 0) continue;
        w[s] = BP[c][s] * cap[s] / (rem[s] > 1e-6f ? rem[s] : 1e-6f);
        tot += w[s];
      }
      for (int s = 0; s < 4; s++) rem[s] -= BP[c][s];
      if (tot <= 0) { ok = false; break; }
      float r = rndF() * tot;
      int pick = -1;
      for (int s = 0; s < 4; s++) if (w[s] > 0) { pick = s; if (r < w[s]) break; r -= w[s]; }
      a[pick] |= bit(c); cap[pick]--;
    }
    if (ok) {
      for (int s = 0; s < 4; s++) out.hand[s] = a[s];
      rehash(out);
      return;
    }
  }
  sampleWorld(real, me, out);
}
static inline bool believing(const State& st, int me) { return beliefPow[me] > 0 && &st == &G && !recall[me]; }
EXPORT(set_belief) void set_belief(int seat, int milli) { if (seat >= 0 && seat < 4) beliefPow[seat] = milli > 0 ? milli / 1000.0f : 0.0f; }
EXPORT(belief_inputs) int belief_inputs() { return BN; }
EXPORT(belief_scale_ptr) int belief_scale_ptr() { return (int)(unsigned long)BSCALE; }
// Training data: the recorded hand replayed with the real hands. For each decision with a choice, the deciding
// seat's inputs (BN bytes) and its targets: per card the seat r (1..3, counted from the decider) holding it or 0
// when the decider can see where it is, per card the seats it may be with (bit r - 1), and the three hand sizes.
static const int BREC = BN + 52 + 52 + 3;
static unsigned char BEL_DATA[52 * BREC];
EXPORT(belief_data_ptr) int belief_data_ptr() { return (int)(unsigned long)BEL_DATA; }
EXPORT(belief_record) int belief_record() { return BREC; }
EXPORT(belief_decisions) int belief_decisions() {
  State st;
  Hist h;
  u64 by[4] = {0, 0, 0, 0};
  dealtState(st);
  histClear(h);
  int nd = 0;
  for (int i = 0; i < histLen; i++) {
    int p = st.turn, c = history[i];
    if (popc(legalMask(st, p)) > 1) {
      unsigned char* y = BEL_DATA + nd * BREC;
      beliefRaw(st, h, by, p, y);
      int need[4];
      u64 unk = beliefUnknown(st, p, need);
      unsigned char *who = y + BN, *may = y + BN + 52;
      for (int x = 0; x < 52; x++) {
        who[x] = may[x] = 0;
        if (!(unk & bit(x))) continue;
        for (int r = 1; r < 4; r++) {
          int s = (p + r) & 3;
          if (st.hand[s] & bit(x)) who[x] = (unsigned char)r;
          if (need[s] > 0 && !(st.excl[s] & bit(x))) may[x] |= (unsigned char)(1 << (r - 1));
        }
      }
      for (int r = 1; r < 4; r++) y[BN + 104 + r - 1] = clampB(need[(p + r) & 3]);
      nd++;
    }
    by[p] |= bit(c);
    histNote(h, st, c);
    applyMove(st, c);
  }
  return nd;
}
// For comparing guesses: from the hand in play, seat me's chance per unseen card and seat (x 1000000, card c and
// seat s at c * 4 + s in BEL_OUT). mode 0: the network; 1: the plain sampler over n deals; 2: the plain sampler
// weighted by the reader at the given temperature (milli); 3: deals drawn from the network.
static int BEL_OUT[52 * 4];
EXPORT(belief_out_ptr) int belief_out_ptr() { return (int)(unsigned long)BEL_OUT; }
EXPORT(belief_marginals) int belief_marginals(int me, int mode, int n, int milli) {
  me &= 3;
  Hist h;
  u64 by[4];
  beliefReplay(h, by);
  float alpha = milli > 0 ? milli / 1000.0f : 1.0f;
  beliefProbs(G, h, by, me, mode == 0 || mode == 3 ? alpha : 0.0f);
  if (mode == 0) {
    for (int c = 0; c < 52; c++) for (int s = 0; s < 4; s++) BEL_OUT[c * 4 + s] = (int)(BP[c][s] * 1000000 + 0.5f);
    return 208;
  }
  if (n < 1) n = 1;
  float saveT = readTemp[me];
  if (mode == 2) {
    readTemp[me] = milli / 1000.0f;
    State pub;
    dealtState(pub);
    for (int i = 0; i < histLen; i++) { histWho[i] = pub.turn; applyMove(pub, history[i]); }
  }
  double acc[52][4], tot = 0;
  for (int c = 0; c < 52; c++) for (int s = 0; s < 4; s++) acc[c][s] = 0;
  State w;
  for (int k = 0; k < n; k++) {
    if (mode == 3) sampleWorldBelief(G, me, w); else sampleWorld(G, me, w);
    double wt = mode == 2 && histLen > 0 ? worldWeight(w, me) : 1.0;
    tot += wt;
    for (int s = 0; s < 4; s++) if (s != me) for (u64 m = w.hand[s]; m; m &= m - 1) acc[lowestBit(m)][s] += wt;
  }
  readTemp[me] = saveT;
  for (int c = 0; c < 52; c++) for (int s = 0; s < 4; s++) BEL_OUT[c * 4 + s] = tot > 0 ? (int)(acc[c][s] / tot * 1000000 + 0.5) : 0;
  return 208;
}

EXPORT(set_totals) void set_totals(float a, float b, float c, float d) {
  totals[0] = a; totals[1] = b; totals[2] = c; totals[3] = d;
}

// Starts a hand from the dealt hands h, before passing: the player to the dealer's right leads.
static void beginHand(const u64 h[4], int dealer) {
  for (int s = 0; s < 4; s++) { G.hand[s] = h[s]; G.excl[s] = 0; G.pts[s] = 0; passedMask[s] = 0; }
  clearMemory();
  G.played = 0;
  G.trickLen = 0;
  G.tricksDone = 0;
  G.qsTaker = -1;
  G.leader = G.turn = (dealer + 1) & 3;
  for (int i = 0; i < 4; i++) lastTrick[i] = -1;
  lastLeader = -1;
  rehash(G);
  histLen = 0;
}

EXPORT(start_hand) void start_hand(int dealer) {
  int deck[52];
  for (int i = 0; i < 52; i++) deck[i] = i;
  for (int i = 51; i > 0; i--) { int j = rndInt(i + 1); int t = deck[i]; deck[i] = deck[j]; deck[j] = t; }
  u64 h[4] = {0, 0, 0, 0};
  for (int i = 0; i < 52; i++) h[i % 4] |= bit(deck[i]);
  beginHand(h, dealer);
}

// Loads a deal before passing: OUT[c] is the seat holding card c. A restarted multiplayer room rebuilds the
// hand with it and replays the passes and plays. Returns 0, changing nothing, unless every seat gets 13.
EXPORT(load_prepass) int load_prepass(int dealer) {
  u64 h[4] = {0, 0, 0, 0};
  for (int c = 0; c < 52; c++) { if (OUT[c] < 0 || OUT[c] > 3) return 0; h[OUT[c]] |= bit(c); }
  for (int s = 0; s < 4; s++) if (popc(h[s]) != 13) return 0;
  beginHand(h, dealer);
  return 1;
}

EXPORT(hand_list) int hand_list(int seat) {
  int n = 0;
  for (u64 m = G.hand[seat & 3]; m; m &= m - 1) OUT[n++] = lowestBit(m);
  return n;
}

static int packPass(u64 pm) {
  int out = 0, i = 0;
  for (u64 m = pm; m; m &= m - 1, i++) out |= lowestBit(m) << (8 * i);
  return out;
}

static int unpackPass(int packed, u64* pm) {
  *pm = bit(packed & 63) | bit((packed >> 8) & 63) | bit((packed >> 16) & 63);
  return popc(*pm);
}

// Choose a pass for `seat`. Simulates when the persona has enough samples, else uses the heuristic.
EXPORT(ai_pass) int ai_pass(int seat) {
  seat &= 3;
  int sims = personas[seat].sims / 4;
  float tol0, rate0;
  styleDials(seat, tol0, rate0);
  u64 hp = (styleOf[seat] && rate0 > 0) ? passHabit(seat) : 0; // rate 0 must leave the pass search untouched
  if (sims < 8 || (personas[seat].noise > 0 && rndF() < personas[seat].noise)) {
    float tol, rate;
    if (hp) { styleDials(seat, tol, rate); if (rate > 0 && rndF() < rate) { habitCount[seat]++; return packPass(hp); } }
    return packPass(heuristicPass(G.hand[seat], true));
  }
  int k = simulatePasses(seat, sims, hp);
  int best = 0, hi = -1;
  for (int i = 1; i < k; i++) if (passScore[i] > passScore[best]) best = i;
  for (int i = 0; i < k; i++) if (passCand[i] == hp) hi = i;
  if (hp && hi >= 0 && hi != best) {
    float tol, rate;
    styleDials(seat, tol, rate);
    if (passScore[best] - passScore[hi] <= tol && rate > 0 && rndF() < rate) { habitCount[seat]++; return packPass(hp); }
  }
  return packPass(passCand[best]);
}

EXPORT(pass_habit) int pass_habit(int seat) { u64 p = passHabit(seat & 3); return p ? packPass(p) : -1; }

EXPORT(set_memory) void set_memory(int seat, int tilted) { tiltedOf[seat & 3] = tilted ? 1 : 0; }


// Writes (packed pass, score*100) pairs for the candidate passes of `seat`. Returns the count.
// Restores the random state, so asking the coach never changes the bots' play.
EXPORT(pass_analyze) int pass_analyze(int seat, int sims) {
  u64 keep = rngS;
  int k = simulatePasses(seat & 3, sims, 0);
  for (int i = 0; i < k; i++) { OUT[2 * i] = packPass(passCand[i]); OUT[2 * i + 1] = (int)(passScore[i] * 100.0f); }
  rngS = keep;
  return k;
}

EXPORT(valid_pass) int valid_pass(int seat, int a, int b, int c) {
  u64 pm = bit(a) | bit(b) | bit(c);
  return validPass(G.hand[seat & 3], pm) ? 1 : 0;
}

// Each argument packs three cards (c1 | c2<<8 | c3<<16). Returns 1 on success.
EXPORT(apply_passes) int apply_passes(int p0, int p1, int p2, int p3) {
  int packs[4] = {p0, p1, p2, p3};
  u64 pm[4];
  for (int s = 0; s < 4; s++)
    if (unpackPass(packs[s], &pm[s]) != 3 || !validPass(G.hand[s], pm[s])) return 0;
  for (int s = 0; s < 4; s++) { G.hand[s] &= ~pm[s]; passedMask[s] = pm[s]; }
  for (int s = 0; s < 4; s++) G.hand[(s + 1) & 3] |= pm[s];
  rehash(G);
  for (int s = 0; s < 4; s++) dealt[s] = G.hand[s];
  dealLeader = G.leader;
  histLen = 0;
  return 1;
}

// Loads a deal after passing: OUT[c] is the seat holding card c. Used to rebuild a finished hand
// in a second engine copy (statistics). Returns 0 unless every seat gets 13 cards.
EXPORT(load_deal) int load_deal(int leader) {
  u64 h[4] = {0, 0, 0, 0};
  for (int c = 0; c < 52; c++) { if (OUT[c] < 0 || OUT[c] > 3) return 0; h[OUT[c]] |= bit(c); }
  for (int s = 0; s < 4; s++) if (popc(h[s]) != 13) return 0;
  for (int s = 0; s < 4; s++) { G.hand[s] = h[s]; G.excl[s] = 0; G.pts[s] = 0; passedMask[s] = 0; dealt[s] = h[s]; }
  clearMemory();
  G.played = 0; G.trickLen = 0; G.tricksDone = 0; G.qsTaker = -1;
  G.leader = G.turn = leader & 3;
  rehash(G);
  dealLeader = G.leader;
  histLen = 0;
  return 1;
}

EXPORT(get_turn) int get_turn() { return G.turn; }
EXPORT(get_trick_len) int get_trick_len() { return G.trickLen; }
EXPORT(get_trick_card) int get_trick_card(int i) { return G.trick[i & 3]; }
EXPORT(get_leader) int get_leader() { return G.leader; }
EXPORT(get_tricks_done) int get_tricks_done() { return G.tricksDone; }
EXPORT(get_hand_pts) int get_hand_pts(int s) { return G.pts[s & 3]; }
EXPORT(get_qs_taker) int get_qs_taker() { return G.qsTaker; }
EXPORT(last_trick_card) int last_trick_card(int i) { return lastTrick[i & 3]; }
EXPORT(last_trick_leader) int last_trick_leader() { return lastLeader; }

EXPORT(legal_list) int legal_list(int seat) {
  int n = 0;
  for (u64 m = legalMask(G, seat & 3); m; m &= m - 1) OUT[n++] = lowestBit(m);
  return n;
}

// The highest legal card when every legal card is interchangeable (the page's "play equivalent cards"), else -1.
EXPORT(auto_card) int auto_card(int seat) {
  seat &= 3;
  if (G.tricksDone >= 13 || G.turn != seat) return -1;
  u64 L = legalMask(G, seat);
  // Only a run of consecutive ranks: a gap left by a played card would remind the player it is gone.
  if (popc(L) < 2 || ((L + (L & (0 - L))) & L) || popc(reduceEquivalent(G, seat, L)) != 1) return -1;
  return highestBit(L);
}

// End the hand early: at the start of a trick with 2 or more tricks left, the player on lead wins every
// remaining trick when each card they hold beats every card the others hold in its suit (there are no trumps).
EXPORT(claim_seat) int claim_seat() {
  if (G.trickLen || G.tricksDone > 11) return -1;
  int p = G.leader;
  u64 h = G.hand[p], others = 0;
  for (int q = 0; q < 4; q++) if (q != p) others |= G.hand[q];
  for (int s = 0; s < 4; s++) {
    u64 mine = h & suitMask(s), theirs = others & suitMask(s);
    if (mine && theirs && highestBit(theirs) > lowestBit(mine)) return -1;
  }
  return p;
}
// The play-out after a claim, with no random numbers: the leader leads its highest card, the others play their lowest legal card.
EXPORT(claim_move) int claim_move() {
  if (G.tricksDone >= 13) return -1;
  u64 L = legalMask(G, G.turn);
  return G.trickLen ? lowestBit(L) : highestBit(L);
}

// Returns -2 if illegal, -1 if the trick continues, else the seat that won the trick.
EXPORT(play) int play(int card) {
  if (card < 0 || card > 51 || G.tricksDone >= 13) return -2;
  if (!(legalMask(G, G.turn) & bit(card))) return -2;
  int ld = G.leader;
  if (anyRecall()) {
    // A play that proves something again is remembered again by everyone.
    State t = G;
    int p = G.turn;
    t.excl[p] = 0;
    inferPlay(t, p, card);
    for (int me = 0; me < 4; me++) forgotInf[me][p] &= ~t.excl[p];
  }
  int r = applyMove(G, card);
  if (histLen < 52) history[histLen++] = card;
  if (r >= 0) {
    for (int i = 0; i < 4; i++) lastTrick[i] = G.trick[i];
    lastLeader = ld;
    if (G.tricksDone < 13 && anyRecall()) fadeAfterTrick();
  }
  return r;
}

EXPORT(set_recall) void set_recall(int seat, int permille) {
  recall[seat & 3] = permille < 0 ? 0 : permille > 1000 ? 1000 : permille;
}
EXPORT(get_recall) int get_recall(int seat) { return recall[seat & 3]; }
// The played cards seat has forgotten.
EXPORT(forgotten_list) int forgotten_list(int seat) {
  int n = 0;
  for (u64 m = forgot[seat & 3]; m; m &= m - 1) OUT[n++] = lowestBit(m);
  return n;
}
// The cards seat me no longer remembers seat s cannot hold.
EXPORT(forgotten_inf) int forgotten_inf(int me, int s) {
  int n = 0;
  for (u64 m = forgotInf[me & 3][s & 3]; m; m &= m - 1) OUT[n++] = lowestBit(m);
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

EXPORT(ai_move) int ai_move(int seat) {
  seat &= 3;
  u64 L = legalMask(G, seat);
  if (popc(L) == 1) return lowestBit(L);
  const Persona& P = personas[seat];
  if (P.noise > 0 && rndF() < P.noise) return randomFromMask(L);
  int n = evaluate(G, seat, P.sims);
  int best = 0;
  for (int i = 1; i < n; i++) if (moveScore[i] > moveScore[best]) best = i;
  int hc = habitCard(G, seat);
  if (hc >= 0 && hc != moveList[best]) {
    int hi = 0;
    while (moveList[hi] != hc) hi++;
    float tol, rate;
    styleDials(seat, tol, rate);
    if (moveScore[best] - moveScore[hi] <= tol && rate > 0 && rndF() < rate) { habitCount[seat]++; return hc; }
  }
  return moveList[best];
}

// Writes (card, score*100) pairs into OUT for every legal move of `seat`. Restores the random state.
EXPORT(analyze) int analyze(int seat, int sims) {
  u64 keep = rngS;
  int n = evaluate(G, seat & 3, sims);
  for (int i = 0; i < n; i++) {
    OUT[2 * i] = moveList[i];
    OUT[2 * i + 1] = (int)(moveScore[i] * 100.0f);
  }
  rngS = keep;
  return n;
}

// ---------- Double dummy review ----------
EXPORT(dealt_list) int dealt_list(int seat) {
  int n = 0;
  for (u64 m = dealt[seat & 3]; m; m &= m - 1) OUT[n++] = lowestBit(m);
  return n;
}
EXPORT(deal_leader) int deal_leader() { return dealLeader; }
EXPORT(history_len) int history_len() { return histLen; }
EXPORT(history_card) int history_card(int i) { return history[i]; }


static unsigned short ddGenExact, ddGenApprox;

// Replays the first k cards of the hand, then evaluates every legal card for the player to move
// with all hands visible. Partnership: points your team (seats 0 and 2) ends the hand with when
// both teams play perfectly. Individual: your own points, with the other three against you.
// Each card gets an exact solve within the node budget; if that runs out and approxDepth > 0,
// an approximate value (exact look-ahead of approxDepth tricks, then playout plus endgame solve).
// Writes triples (card, value*10, status) with status 0 exact, 1 approximate, 2 unknown.
// Values every legal card of the player to move in st with all hands visible, with the objective
// described at dd_analyze. Writes the cards, values (x10) and statuses; returns how many.
static int ddScore(const State& st, int solo, int nodeLimitK, int approxDepthArg, int* cards, int* vals, int* stats) {
  int mode = solo ? 1 : 0;
  if (ddMode != mode) {
    ddMode = mode;
    if (solo) { sCoef[0] = 1; sCoef[1] = sCoef[2] = sCoef[3] = 0; sMax = 0xE; }
    else { sCoef[0] = sCoef[2] = 1; sCoef[1] = sCoef[3] = 0; sMax = 0xA; }
    setCoefRange();
    ddGenExact = nextGen();
    ddGenApprox = nextGen();
  }
  int basePts = solo ? st.pts[0] : st.pts[0] + st.pts[2];
  u64 L = legalMask(st, st.turn);
  u64 reps = reduceEquivalent(st, st.turn, L);
  int n = 0;
  int repVal[52], repStat[52];
  for (u64 m = L; m; m &= m - 1) {
    int c = lowestBit(m);
    int rep = c;
    if (!(reps & bit(c))) {
      u64 lower = reps & suitMask(suitOf(c)) & (bit(c) - 1);
      rep = highestBit(lower);
    }
    if (rep == c) {
      State ch = st;
      int w = applyMove(ch, c);
      float gain = (w >= 0) ? sCoef[w] * (float)(ch.pts[w] - st.pts[w]) : 0.0f;
      ttGen = ddGenExact;
      nodes = 0; nodeLimit = (long long)nodeLimitK * 1000; aborted = false;
      float f = alphaBeta(ch, -INF, INF);
      int status = 0;
      if (aborted && approxDepthArg > 0) {
        ttGen = ddGenApprox;
        approxMode = true; approxRoot = ch.tricksDone; approxDepth = approxDepthArg;
        nodes = 0; aborted = false;
        f = alphaBeta(ch, -INF, INF);
        approxMode = false;
        status = 1;
      }
      if (aborted) status = 2;
      float v = (float)basePts + gain + f;
      repVal[c] = (int)(v * 10.0f + (v >= 0 ? 0.5f : -0.5f));
      repStat[c] = status;
    } else {
      repVal[c] = repVal[rep];
      repStat[c] = repStat[rep];
    }
    cards[n] = c; vals[n] = repVal[c]; stats[n] = repStat[c];
    n++;
  }
  ttGen = ddGenExact;
  return n;
}

static void dealtState(State& st) {
  for (int s = 0; s < 4; s++) { st.hand[s] = dealt[s]; st.excl[s] = 0; st.pts[s] = 0; }
  st.played = 0; st.trickLen = 0; st.tricksDone = 0; st.qsTaker = -1;
  st.leader = st.turn = dealLeader;
  rehash(st);
}

EXPORT(dd_analyze) int dd_analyze(int k, int solo, int nodeLimitK, int approxDepthArg) {
  State st;
  dealtState(st);
  if (k > histLen) k = histLen;
  for (int i = 0; i < k; i++) applyMove(st, history[i]);
  if (st.tricksDone >= 13) return 0;
  int cards[13], vals[13], stats[13];
  int n = ddScore(st, solo, nodeLimitK, approxDepthArg, cards, vals, stats);
  for (int i = 0; i < n; i++) { OUT[3 * i] = cards[i]; OUT[3 * i + 1] = vals[i]; OUT[3 * i + 2] = stats[i]; }
  return n;
}

// Perfect-play line for the deal after passing: every player plays the best card with all hands
// visible, under the dd_analyze objective. Computed one card per call so a caller can stop early.
static State lineSt;
static int lineSolo;
static bool lineApprox;

// Starts after the first k cards of the recorded hand (the page uses 0: the deal after passing).
EXPORT(dd_line_start) void dd_line_start(int solo, int k) {
  dealtState(lineSt);
  if (k > histLen) k = histLen;
  for (int i = 0; i < k; i++) applyMove(lineSt, history[i]);
  lineSolo = solo ? 1 : 0;
  lineApprox = false;
}

// Plays one card of the line. Returns the cards left; OUT[0..3] holds each seat's points so far
// and OUT[4] is 1 if any card so far was chosen on estimated values.
EXPORT(dd_line_step) int dd_line_step(int nodeLimitK, int approxDepthArg) {
  if (lineSt.tricksDone < 13) {
    int cards[13], vals[13], stats[13];
    int n = ddScore(lineSt, lineSolo, nodeLimitK, approxDepthArg, cards, vals, stats);
    bool mini = lineSolo ? lineSt.turn == 0 : (lineSt.turn & 1) == 0;
    int best = -1;
    for (int i = 0; i < n; i++) {
      if (stats[i] == 2) continue;
      if (best < 0 || (mini ? vals[i] < vals[best] : vals[i] > vals[best])) best = i;
    }
    if (best < 0) best = 0;
    if (stats[best] != 0) lineApprox = true;
    applyMove(lineSt, cards[best]);
  }
  for (int s = 0; s < 4; s++) OUT[s] = lineSt.pts[s];
  OUT[4] = lineApprox ? 1 : 0;
  return cardsLeft(lineSt);
}

// Call before the AI searches again after a review, so the review table is not reused.
EXPORT(dd_done) void dd_done() { ddMode = -1; ttGen = nextGen(); }

// ---------- Save and restore (undo, replay hand) ----------
// A slot holds everything that changes during a hand, including the random state, so restoring
// a slot and making the same choices reproduces the same bot plays.
struct Snapshot {
  State g;
  u64 passed[4], dealt[4], rng;
  float totals[4];
  int lastTrick[4], lastLeader, dealLeader, histLen, history[52];
  int styleOf[4], tiltedOf[4];
  int recall[4];
  u64 forgot[4], forgotInf[4][4];
};
static const int SNAP_SLOTS = 32;
static Snapshot snaps[SNAP_SLOTS];
static bool snapUsed[SNAP_SLOTS];

EXPORT(save_state) int save_state(int slot) {
  if (slot < 0 || slot >= SNAP_SLOTS) return 0;
  Snapshot& s = snaps[slot];
  s.g = G;
  for (int i = 0; i < 4; i++) {
    s.passed[i] = passedMask[i]; s.dealt[i] = dealt[i]; s.totals[i] = totals[i]; s.lastTrick[i] = lastTrick[i];
    s.styleOf[i] = styleOf[i]; s.tiltedOf[i] = tiltedOf[i];
    s.recall[i] = recall[i]; s.forgot[i] = forgot[i];
    for (int t = 0; t < 4; t++) s.forgotInf[i][t] = forgotInf[i][t];
  }
  s.rng = rngS; s.lastLeader = lastLeader; s.dealLeader = dealLeader; s.histLen = histLen;
  for (int i = 0; i < 52; i++) s.history[i] = history[i];
  snapUsed[slot] = true;
  return 1;
}

EXPORT(load_state) int load_state(int slot) {
  if (slot < 0 || slot >= SNAP_SLOTS || !snapUsed[slot]) return 0;
  const Snapshot& s = snaps[slot];
  G = s.g;
  for (int i = 0; i < 4; i++) {
    passedMask[i] = s.passed[i]; dealt[i] = s.dealt[i]; totals[i] = s.totals[i]; lastTrick[i] = s.lastTrick[i];
    styleOf[i] = s.styleOf[i]; tiltedOf[i] = s.tiltedOf[i];
    recall[i] = s.recall[i]; forgot[i] = s.forgot[i];
    for (int t = 0; t < 4; t++) forgotInf[i][t] = s.forgotInf[i][t];
  }
  rngS = s.rng; lastLeader = s.lastLeader; dealLeader = s.dealLeader; histLen = s.histLen;
  for (int i = 0; i < 52; i++) history[i] = s.history[i];
  return 1;
}
