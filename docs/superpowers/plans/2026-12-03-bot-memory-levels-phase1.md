# Bot memory levels, phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every engine a per-seat memory that fades by importance and age, let the match scripts set it per side, and measure whether memory alone can space four levels (Expert, Hard, Normal, Easy) at about 70% per step.

**Architecture:** Each engine keeps, per seat, the played cards it has forgotten and the inference bits it has forgotten. Fading rolls run in the `play` export after a finished trick, only for seats with a forgetting rate above 0, so perfect memory draws no random numbers and plays exactly as today. When a seat imagines hidden hands it starts from its own view (forgotten cards back in the pool, forgotten inferences dropped), and the pool cards beyond the hands' known sizes go to a "spare" sink that counts as played in that imagined world.

**Tech Stack:** Freestanding C++ compiled to wasm32 (`sh scripts/build.sh`), Node 26.12.1 tests and match scripts.

**Spec:** `docs/superpowers/specs/2026-12-03-bot-memory-levels-design.md`

## Global Constraints

- No random moves at any level; weakness comes from forgetting, plus fewer samples for Easy only if forgetting alone is not enough.
- Step target: each level beats the one below in 67% to 73% of whole games on its confirming run; Expert against Easy around 90%.
- A seat with perfect memory (rate 0) draws no extra random numbers and plays card for card as today.
- Never fades: own hand, the current trick, the last finished trick, bids, trumps, the contract, Leekha's leekhas and passed and received cards, Trex's shown 2s and doubled cards.
- Coach exports, review and claim are unchanged and see everything.
- Fading weights: fast 6, medium 3, slow 1, never 0. A card fades on a roll `rndInt(6000) < rate * weight`, rate in per mille (0 to 1000). Inferences fade per (seat, suit) chunk with the medium weight.
- Tuning before any page work; pages, server and texts are phase 2 and need Ali's decision at the gate.
- No package installs. Commit as houma82 with the Co-Authored-By line. Plain English, no em or en dashes.
- Decide each run's length before starting it and keep the `--json` record (or the printed summary saved to a file) of every run a decision rests on.

## Review Focus

1. A seat forgetting a card that is still visible on the table (current trick, last trick): the bot would imagine a card in two places. Expected: never. Tested in Task 2 to 5 (`never fades` checks).
2. Imagined deals when forgotten inferences and remembered inferences conflict with the spare count (a forgotten card that no other seat may hold): expected, the card goes to the spare sink, never an infinite loop or a short hand. Tested by the sample_world size checks over many positions with high forgetting.
3. Undo and replay: `load_state` must restore forgotten masks and rates so a replayed hand fades the same way. Tested in each engine task.
4. Leekha's `load_prepass` and `load_deal`, Tarneeb's and 400's `load_deal`, Trex's `start_deal` and `load_deal` must clear memory, or a statistics rebuild after a bot hand would inherit forgetting. Tested by checking `forgotten_list` is empty after each.
5. Tarneeb's end-when-made loop and Trex's early end of a trick contract finish the hand inside `play`: no fading after the hand is over. Tested by playing to the end with rate 1000 and checking no crash and that the final state matches a rate 0 run's table (points).

---

### Task 1: Expert fingerprints from today's engines

**Files:**
- Create: `tests/memory.js`
- Create: `tests/memory-fingerprints.json`

**Interfaces:**
- Produces: `tests/memory.js` with per-game hand loops `playLeekha(W, seed, opts)`, `playTarneeb`, `play400`, `playTrex`, each returning the list of every bot decision; `fingerprint(list)` (FNV-1a over the numbers). `tests/memory-fingerprints.json`: `{ leekha: [h...], tarneeb: [...], four: [...], trex: [...] }`, 8 hands each, seeds 1 to 8.

- [ ] **Step 1:** Write `tests/memory.js` with the four hand loops, modelled on `tests/personalities.js`, `tests/tarneeb_styles.js`, `tests/400_styles.js` and `tests/trex_styles.js`: every seat a bot (sims 30, noise 0; Leekha `set_solver(0, 200)` and passing by `ai_pass`; Tarneeb and 400 bidding mode 7 and 3; Trex owner chooses with `ai_contract`, doubles with `ai_double`, layout passes with `pass_turn` when `legal_list` is empty). With `RECORD=1` it writes the fingerprints file; otherwise it compares and fails on any difference.
- [ ] **Step 2:** Run `RECORD=1 node tests/memory.js` on the unchanged wasm, then `node tests/memory.js`. Expected: `memory: expert fingerprints ok` for all four games.
- [ ] **Step 3:** Commit `tests/memory.js` and the json: "Tests: record each engine's play on fixed seeds before bot memory".

### Task 2: Leekha memory

**Files:**
- Modify: `src/leekha.cpp` (state near `passedMask`, `sampleWorld` at about line 325, `play` export, `start_hand`, `load_prepass`, `load_deal`, the snapshot used by `save_state` and `load_state`)
- Test: `tests/memory.js`

**Interfaces:**
- Produces exports: `set_recall(seat, permille)`, `get_recall(seat)`, `forgotten_list(seat)` (count, cards in OUT), `forgot_inf(seat, other, half)` (the forgotten inference bits, low or high 26 bits, for tests), `sample_world(seat)` (OUT[c] = holder seat 0 to 3, or -1 for a card played or sent to the spare sink; returns 52).

- [ ] **Step 1: failing tests** in `tests/memory.js`, Leekha section:
  - `set_recall(1, 1000)`, play hands; after every finished trick: `forgotten_list(1)` contains no card of seat 1's hand, of the current or last trick, no leekha (21, 36), none of `passedMask[1]` or of what seat 1 received (read from `dealt_list` before and after `apply_passes`), and only played cards.
  - Over 200 hands with `set_recall(1, 300)`, count how often each class was forgotten by the end of trick 8, per card still remembered: fast > medium > slow? (Leekha has no slow class beyond never; check fast > medium.)
  - `save_state(3)` mid-hand, play on, `load_state(3)`: `forgotten_list` and `forgot_inf` equal the saved values, and playing the same cards gives the same forgotten lists.
  - `start_hand`, `load_prepass`, `load_deal` leave every `forgotten_list` empty.
  - `sample_world(1)` 500 times at random positions with rate 1000: every seat other than 1 gets exactly its hand size, seat 1 gets its own hand, no card of the current or last trick is dealt, cards seat 1 still remembers as played are never dealt.
  - `set_seed(k); analyze(0, 200)` gives the same values with seats 1 to 3 at rate 0 and at rate 1000 (same table position, reached by replaying the same cards; seed set just before `analyze`).
  - Fingerprints still match with every rate 0.
- [ ] **Step 2:** Build and run `node tests/memory.js`. Expected: fails with `W.set_recall is not a function`.
- [ ] **Step 3: implement.**

```cpp
// ---------- Memory ----------
// Bots may forget played cards and inferences, by importance and age. rate 0 is perfect memory and
// draws no random numbers.
static int recall[4];              // per mille chance per trick that a fast card fades
static u64 forgot[4];              // played cards each seat has forgotten
static u64 forgotInf[4][4];        // forgotInf[me][s]: bits of excl[s] that me has forgotten
static const int W_FAST = 6, W_MED = 3;
static void clearMemory() { for (int s = 0; s < 4; s++) { forgot[s] = 0; for (int t = 0; t < 4; t++) forgotInf[s][t] = 0; } }
static u64 neverFade(int me) { return bit(QS) | bit(TD) | passedMask[me] | passedMask[(me + 3) & 3]; }
static int fadeWeight(int c) { int r = c % 13; return r >= 11 ? W_MED : W_FAST; }  // aces and kings medium
static void fadeAfterTrick() {
  u64 last = 0;
  for (int i = 0; i < 4; i++) last |= bit(lastTrick[i]);
  for (int me = 0; me < 4; me++) {
    int rate = recall[me];
    if (!rate) continue;
    for (u64 m = G.played & ~last & ~forgot[me] & ~neverFade(me); m; m &= m - 1) {
      int c = lowestBit(m);
      if (rndInt(6000) < rate * fadeWeight(c)) forgot[me] |= bit(c);
    }
    for (int s = 0; s < 4; s++) {
      if (s == me) continue;
      for (int x = 0; x < 4; x++) {
        u64 k = G.excl[s] & suitMask(x) & ~forgotInf[me][s];
        if (k && rndInt(6000) < rate * W_MED) forgotInf[me][s] |= k;
      }
    }
  }
}
```

  In `play`: before `applyMove`, if any `recall` is set, copy `G` to `t`, zero `t.excl`, `applyMove(t, card)`; afterwards, for every s, `learned = t.excl[s]` and `forgotInf[*][s] &= ~learned` (a seat shown void again relearns it). After the trick's `lastTrick` copy, call `fadeAfterTrick()` when `G.tricksDone < 13`.

  In `sampleWorld(real, me, out)`: start from the view, `State v = real; v.played &= ~forgot[me]; for s: v.excl[s] &= ~forgotInf[me][s];` and use `v` in place of `real`. Compute `spare = popc(unknown) - sum(need) - popc(fx)` (0 at perfect memory). Add a sink slot with `cap = spare` that takes any card: counted in `cnt[i]` and in `tot` when `capSink > 0`, and a card drawn for it goes nowhere. After the deal, `out.played = ALL & ~(a[0] | a[1] | a[2] | a[3])` and `out.excl[s] = v.excl[s]`, then `rehash(out)`. With `spare == 0` no draw changes, so the random stream is the same as today.

  `set_recall` clamps to 0 to 1000. `start_hand`, `load_prepass`, `load_deal` call `clearMemory()`. `init` zeroes `recall`. The save snapshot gains `recall`, `forgot`, `forgotInf`.

- [ ] **Step 4:** Build, run `node tests/memory.js` and the Leekha suite (`rules_crosscheck`, `save_restore`, `personalities`, `dd_line`, `leekha_prepass`, `auto_card`). Expected: all pass.
- [ ] **Step 5:** Commit "Leekha: bots can forget played cards and inferences".

### Task 3: Tarneeb memory

**Files:**
- Modify: `src/tarneeb.cpp` (`sampleWorld` at about line 381, `canDeal`, `dealRespectingVoids`, `sampleWorldBids`, `sampleFor` at about line 526, `play` at about line 1055 with its end-when-made loop, `start_hand`, `load_deal`, the save snapshot)
- Test: `tests/memory.js`

**Interfaces:**
- Produces the same exports as Task 2: `set_recall`, `get_recall`, `forgotten_list`, `forgot_inf`, `sample_world`.

- [ ] **Step 1: failing tests**, Tarneeb section: the same checks as Task 2 without leekhas and passes, plus fast > medium > slow where slow is the trump suit, and the end-when-made rule on (`set_options(0, 1, 1, 1)`): a hand that ends early with rate 1000 finishes without errors and with the same `hand_result` as with rate 0 when the same cards are played.
- [ ] **Step 2:** Run. Expected: fails on the missing export.
- [ ] **Step 3: implement.** The same memory block as Task 2 with `voids` in place of `excl`, `neverFade(me) = 0`, and `fadeWeight(c) = G.trump >= 0 && suitOf(c) == G.trump ? 1 : rank >= 11 ? 3 : 6`. The view is built in `sampleFor`: `State v = G; v.played &= ~forgot[s]; v.playedBy[q] &= ~forgot[s]; v.voids[q] &= ~voidsForgot[s][q]`, then `sampleWorldBids(v, s, out)` or `sampleWorld(v, s, out)`. Inference chunks are whole suits (`voids` holds suit masks), at the medium weight. In `sampleWorld` the whole-hand draws already leave the spare cards undealt; the fallback `dealRespectingVoids` and `canDeal` get a fifth slot, the sink, with room `spare` and no voids, so Hall's condition counts it. After the deal `out.played = ALL & ~union(out.hand)`. Fading is called after a finished trick only while `get_phase() == 2`, so the end-when-made loop's plays never fade.
- [ ] **Step 4:** Build, run `node tests/memory.js` and the Tarneeb suite (`tarneeb_rules`, `tarneeb_ai`, `tarneeb_bidding`, `tarneeb_review`, `tarneeb_claim`, `tarneeb_endmade`, `tarneeb_coach`, `tarneeb_styles`, `tarneeb_shuffle`). Expected: all pass.
- [ ] **Step 5:** Commit "Tarneeb: bots can forget played cards and voids".

### Task 4: 400 memory

**Files:**
- Modify: `src/400.cpp` (`sampleWorld` at about line 414, its fallback, `sampleWorldBids`, `sampleFor` at about line 541, `play`, `start_hand`, `load_deal`, the save snapshot)
- Test: `tests/memory.js`

**Interfaces:**
- Produces the same five exports.

- [ ] **Step 1: failing tests**, 400 section: as Task 3, with hearts as the slow class.
- [ ] **Step 2:** Run. Expected: fails on the missing export.
- [ ] **Step 3: implement** as in Task 3, with `fadeWeight(c) = suitOf(c) == 3 ? 1 : rank >= 11 ? 3 : 6`.
- [ ] **Step 4:** Build, run `node tests/memory.js` and the 400 suite (`400_rules`, `400_ai`, `400_bidding`, `400_review`, `400_claim`, `400_coach`, `400_styles`). Expected: all pass.
- [ ] **Step 5:** Commit "400: bots can forget played cards and voids".

### Task 5: Trex memory

**Files:**
- Modify: `src/trex.cpp` (`sampleWorld` at about line 544, `play` at about line 382, `start_deal`, `load_deal`, the save snapshot)
- Test: `tests/memory.js`

**Interfaces:**
- Produces the same five exports.

- [ ] **Step 1: failing tests**, Trex section: as Task 2, with the contract's penalty cards slow (`penaltyCards(contract)`), no fading in the layout (contract 4: `forgotten_list` stays empty), excl bits of doubled cards never forgotten, and a trick contract that ends early with rate 1000 ends cleanly.
- [ ] **Step 2:** Run. Expected: fails on the missing export.
- [ ] **Step 3: implement** as in Task 2 (the view inside `sampleWorld`), with `neverFade(me) = 0`, `fadeWeight(c) = (penaltyCards(G.contract) & bit(c)) ? 1 : rank >= 11 ? 3 : 6`, inference chunks per (seat, suit) skipping the bits of doubled cards (`DCARD[i]` for `G.dbl >> i & 1`), and after the deal `out.played = ALL & ~union(out.hand)` and `out.taken &= out.played`. Fading only when `G.contract != 4` and the deal is still in tricks.
- [ ] **Step 4:** Build, run `node tests/memory.js` and the Trex suite (`trex_rules`, `trex_ai`, `trex_review`, `trex_coach`, `trex_claim`, `trex_styles`, `trex_twos`, `trex_match`). Expected: all pass.
- [ ] **Step 5:** Commit "Trex: bots can forget played cards and inferences".

### Task 6: Memory options in the match scripts

**Files:**
- Modify: `scripts/tournament.js`, `scripts/tournament-worker.js` (Leekha: `forget` in `OPT_KEYS`, the worker calls `set_recall(s, forget)` for its seats in `setPersonas`)
- Modify: `scripts/tarneeb_levels.js`, `scripts/400_levels.js` (a level argument may carry overrides: `hard,forget=250,sims=100,noise=0`)
- Modify: `scripts/trex_match.js` (`--cand-forget N`, `--base-forget N`)
- Test: `tests/tournament_runs.js` gains a short run with `--cand-opts forget=500` that finishes; a direct check that the level parser reads overrides.

**Interfaces:**
- Consumes: `set_recall(seat, permille)` from Tasks 2 to 5.

- [ ] **Step 1:** Write the failing checks (a 4-deal Leekha run with `forget=500`, a 2-game Tarneeb and 400 run with `normal,forget=500`, a 2-deal Trex run with `--cand-forget 500`; each must print a result and exit 0, and a self-check that a forget of 0 gives the exact baseline numbers).
- [ ] **Step 2:** Run. Expected: unknown option errors.
- [ ] **Step 3:** Implement the options. Each script prints the memory setting in its header line, so saved outputs say what was run.
- [ ] **Step 4:** Run the checks and `node tests/tournament_runs.js`. Expected: pass.
- [ ] **Step 5:** Commit "Match scripts: a forgetting rate per side".

### Task 7: Expert's search

**Files:**
- Create: `docs/superpowers/notes/2026-12-03-memory-tuning.md` (the run log: every command, its length decided in advance, its result and interval)

- [ ] **Step 1:** Tarneeb, 400 and Trex: 600 samples against 300 at Hard memory perfect, 150 game pairs each (`tarneeb_levels.js hard,sims=600 hard 150`, `400_levels.js hard,sims=600 hard 150`, `trex_match.js --games 150 --cand-persona 600,0 --base-level hard`). Keep 600 only if the interval is above 50%.
- [ ] **Step 2:** If any game keeps 600, time one bot move at 600 samples in Node and note it; a phone is about 4 times slower, so the limit is about 250 ms in Node.
- [ ] **Step 3:** Commit the note.

### Task 8: Tuning the ladder per game

**Files:**
- Modify: `docs/superpowers/notes/2026-12-03-memory-tuning.md`

For each game (Leekha, Tarneeb, 400, Trex):
- [ ] **Step 1: Hard.** Expert (perfect memory, Expert samples) against Hard (Expert samples, rate r). Bracket r with short runs of 60 game pairs at r = 100, 250, 500; then narrow once. Then one confirming run of 200 game pairs on fresh games (Leekha `--set confirm`; Tarneeb and 400 `[firstGame]` 5000; Trex `--set confirm`). Pass: 67% to 73%.
- [ ] **Step 2: Normal** against Hard the same way.
- [ ] **Step 3: Easy** against Normal the same way. If Easy at rate 1000 still wins over 33% against Normal, lower Easy's samples (Leekha 40, others 30) and bracket again.
- [ ] **Step 4: Ladder check:** Expert against Easy, 150 game pairs. Expected around 90%.
- [ ] **Step 5:** Commit the note after each game.

### Task 9: Visible check and gate report

**Files:**
- Create: `scripts/memory_show.js` (plays a hand per game with a seat at a given rate and prints, after each trick, the cards that seat has forgotten, by class)
- Create: `docs/superpowers/notes/2026-12-03-memory-gate.md` (the report for Ali)
- Modify: `CLAUDE.md` (the memory exports and the measured rates in each game's level notes)

- [ ] **Step 1:** Write and run `node scripts/memory_show.js <game> <rate> [seed]` for Easy and Normal rates in each game; paste two short examples per game into the report.
- [ ] **Step 2:** Write the gate report: per game the rates found, each step's win rate with its interval, the ladder check, memory against samples, the examples, and the pass or miss against the gate.
- [ ] **Step 3:** Update CLAUDE.md, run the whole Node suite, commit "Bot memory: tuning results and gate report".
- [ ] **Step 4:** Final whole-branch review by a fresh reviewer, fix pass, then stop and report to Ali at the gate.
