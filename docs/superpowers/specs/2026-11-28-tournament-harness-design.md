# Tournament harness: design

Date: 2026-11-28. Status: draft for review.

## Purpose

Tell reliably whether a change to the bots makes them stronger, so work on playout heuristics, passing and persona weights is guided by measurements instead of impressions. Prototyping showed the effects worth chasing are small (under 1 point per hand) and that 120 deals cannot separate them from noise, so the harness must play thousands of deals, cancel as much luck as possible, and report honest uncertainty.

## Decisions already made

- Metric: points taken per hand by a team. Lower is better.
- Rules: partnership with every optional rule on (pass restriction, queen first, avoid taking a leekha). Nothing else for now.
- Strength: Normal by default (300 samples, 3% random moves, rule-of-thumb passing), Hard on request (1500 samples, no random moves, simulated passing), matching the page.
- Approach: two engine builds in lockstep, a baseline and a candidate, on duplicate deals.

## Usage

```
node scripts/tournament.js [options]
```

| Option | Default | Meaning |
|---|---|---|
| `--base <git ref>` | `HEAD` | Baseline engine, built from that commit's `src/` and `scripts/build.sh`. |
| `--base-wasm <file>`, `--cand-wasm <file>` | | Use a prebuilt engine instead. |
| (candidate) | working tree | `src/` as it is now, built into the cache. |
| `--level normal\|hard` | `normal` | Bot strength for both sides. |
| `--base-opts`, `--cand-opts` | | Per-side overrides, e.g. `sims=600,noise=0,solver=16,passSims=300`. |
| `--deals N` | 10000 | Fixed-length run: number of duplicate deals. |
| `--sprt` | off | Sequential test instead of a fixed length (see Statistics), with `--h1`, `--alpha`, `--beta`. |
| `--set tune\|confirm` | `tune` | Which deal set to draw from (see Deal sets). |
| `--threads N` | cores minus 2 | Worker threads. |
| `--json <file>` | | Write the full result record. |

Exit code: 0 when the run completes (whatever the verdict), 1 on a sync error or a failed build, 2 on bad options.

## Architecture

Three files, each with one job:

- `scripts/tournament.js`: command line, building and caching engines, starting workers, collecting results, statistics, report.
- `scripts/tournament-worker.js`: loads both engines and plays the deals it is given. Knows nothing about statistics.
- `scripts/tournament-stats.js`: pure functions (mean and variance of paired differences, confidence interval, SPRT log-likelihood ratio and bounds). Unit tested on its own.

### Engine builds

The baseline is built from `git archive <ref> src scripts`, unpacked into `.tournament/<commit hash>/` and compiled with that commit's `build.sh`. Builds are cached by commit hash. The candidate is built from the working tree into `.tournament/working-<hash of src/leekha.cpp>/`. `.tournament/` is git-ignored. When both resolve to the same file contents the harness says so, so a self-test is never mistaken for a comparison.

### Duplicate play

Every deal k is played twice:

1. Candidate on seats 0 and 2, baseline on seats 1 and 3.
2. Baseline on seats 0 and 2, candidate on seats 1 and 3.

Both games use the same cards and the same dealer, so the luck of the deal falls on both versions equally. The deal's result is the candidate team's points minus the baseline team's points, summed over both games. Both engines are initialized with the same seed, derived only from k, so they deal the same cards; after that each engine's random stream runs on its own. A deal therefore replays identically on any machine and with any thread count.

### Lockstep

Each worker holds one instance of each engine. For a game:

1. `init(seed)` and `start_hand(dealer)` on both. Dealing depends only on the seed, so both hold the same cards. The harness checks this.
2. Each seat asks its own team's engine for a pass (`ai_pass`), then `apply_passes` runs on both engines with all four passes.
3. For each play, the seat to move asks its own team's engine (`ai_move`), and `play` runs on both.
4. After every pass and every play the harness compares both engines' hands, trick and turn. On any difference it stops the run with the deal number, the step and the first difference. This catches a candidate that changed a rule, the shuffle or move legality, which would otherwise make the comparison meaningless.

Bot settings (`set_persona`, `set_solver`, `set_options`) are set on each engine for the seats it plays, with the same values the page uses for the chosen level, then any per-side overrides.

### Parallelism

`worker_threads`, one per core minus two (12 on the current Mac). Deals are handed out in batches of 20 from a shared counter, and results come back keyed by deal number, so the statistics never depend on which thread finished first.

## Statistics

The unit of analysis is the deal: x_k = candidate points minus baseline points over the deal's two games. Lower is better for the candidate. The reported effect is mean(x) / 2 points per hand, because each deal holds two hands per team.

**Fixed-length runs (default).** Play exactly `--deals` deals and only then compute the mean, the sample standard deviation and a 95% confidence interval (normal approximation, valid at these sizes). The progress line shows the deal count and elapsed time only, not the running estimate, so nobody is tempted to stop a run early when it looks good. Stopping early on a good-looking number inflates the false-positive rate well past 5%.

**Sequential runs (`--sprt`).** Used to accept or reject a change as cheaply as possible. A sequential probability ratio test on the paired differences, with:

- H0: the candidate is no better (effect = 0 points per hand).
- H1: the candidate is better by at least 0.25 points per hand.
- alpha = beta = 0.05.

The log-likelihood ratio uses the normal approximation with the variance estimated from the data so far. It is checked after every batch of 200 deals, and the run stops when it crosses ln(beta / (1 - alpha)) (reject: not better) or ln((1 - beta) / alpha) (accept: better), or at 40000 deals (inconclusive). The threshold and error rates are options: `--h1 0.25`, `--alpha 0.05`, `--beta 0.05`.

**Verdict.** Fixed runs: "stronger" if the whole interval is below zero, "weaker" if it is above zero, otherwise "no clear difference" with the interval width, so it is clear whether more deals would help. SPRT runs: the test's outcome.

**Expected cost.** Prototyping (plus or minus 1.0 points per hand over 120 deals) implies a per-deal standard deviation of about 22 points, or 11 in points per hand. 10000 deals then give a 95% interval of about plus or minus 0.21 points per hand, in about 2 minutes at Normal on 12 threads. SPRT runs for a change near 0.25 points per hand typically stop well before that.

## Deal sets

Repeatedly tuning against the same deals risks fitting the heuristics to those deals rather than to the game. Deals therefore come from two disjoint sets:

- `tune` (default): deal numbers from 0. Used while developing a change.
- `confirm`: deal numbers from 1,000,000,000. Used once, to confirm a change that already looks good on `tune`, before it is committed.

## Reproducibility

Every result record (`--json`, and a short header in the printed report) holds: both engines' commit hashes or file hashes, whether the working tree had uncommitted changes, the level and per-side overrides, rule options, deal set and range, thread count, Node version, start time and duration, the per-deal differences, and the statistics. Rerunning with the same record's settings gives the same per-deal results.

## Validation of the harness

These run before the harness is used for any decision, and are kept as tests:

1. Unit tests for `tournament-stats.js`: mean, variance, interval and SPRT bounds against hand-computed values, and the SPRT accepting and rejecting on synthetic data with known means.
2. Self-play: the current engine against itself on 4000 deals. The interval must contain zero. Repeated over a few deal ranges, about 95% of intervals should.
3. Known gap: Normal against Easy settings on the same build. Normal must come out clearly stronger, by roughly the 10 points per hand seen in prototyping.
4. Sync check: a candidate built with one rule deliberately changed must stop with a sync error naming the deal and step.
5. Determinism: the same 200 deals with 1 thread and with 8 threads must give identical per-deal results.

CI runs the stats unit tests and a 40-deal self-play smoke run on every push. Longer validation runs are manual.

## Out of scope

- Changing the heuristics themselves. The first experiments after this lands: measure again, with 10000 deals, whether the endgame solver in playouts and simulated passing help, since 120 deals could not tell.
- Individual mode and other rule combinations.
- Game-level win rates.
- A results dashboard. JSON records are enough for now.

## Files touched

- New: `scripts/tournament.js`, `scripts/tournament-worker.js`, `scripts/tournament-stats.js`, `tests/tournament_stats.js`.
- Removed: `tests/duplicate_match.js`.
- Changed: `.gitignore` (`.tournament/`), `.github/workflows/deploy.yml` (stats tests and smoke run), `CLAUDE.md` (how to run experiments, and the tune/confirm rule).
- No engine changes.
