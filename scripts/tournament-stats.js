// Statistics for duplicate tournaments. Inputs are per-deal gains in points per hand:
// positive means the candidate took fewer points than the baseline.
const Z95 = 1.959963984540054;

function summarize(gains) {
  const n = gains.length;
  if (n === 0) return { n: 0, mean: 0, sd: 0, se: 0, lo: 0, hi: 0 };
  let sum = 0;
  for (const x of gains) sum += x;
  const mean = sum / n;
  let ss = 0;
  for (const x of gains) ss += (x - mean) * (x - mean);
  const sd = n > 1 ? Math.sqrt(ss / (n - 1)) : 0;
  const se = sd / Math.sqrt(n);
  return { n, mean, sd, se, lo: mean - Z95 * se, hi: mean + Z95 * se };
}

function fixedVerdict(s) {
  if (s.n < 2) return 'not enough deals';
  if (s.lo > 0) return 'stronger';
  if (s.hi < 0) return 'weaker';
  return 'no clear difference';
}

// Sequential probability ratio test on the mean gain, normal approximation with the
// variance estimated from the data. H0: mean = h0, H1: mean = h1.
function sprtBounds(alpha, beta) {
  return { lower: Math.log(beta / (1 - alpha)), upper: Math.log((1 - beta) / alpha) };
}

function sprtLLR(gains, h0, h1) {
  const s = summarize(gains);
  if (s.n < 2 || s.sd === 0) return 0;
  return ((h1 - h0) / (s.sd * s.sd)) * (s.mean * s.n - (s.n * (h0 + h1)) / 2);
}

function sprtDecision(llr, bounds) {
  if (llr >= bounds.upper) return 'accept';
  if (llr <= bounds.lower) return 'reject';
  return 'continue';
}

// End of a partnership game: over once anyone has 101 or more. loser is the losing team (seats 0+2 are
// team 0, 1+3 team 1) or -1 for a draw. A tie at the top between opponents goes against the team with
// the higher combined score; equal combined scores are a draw.
function gameOutcome(totals) {
  const top = Math.max(...totals);
  if (top < 101) return { over: false, loser: null };
  const teams = new Set([0, 1, 2, 3].filter(s => totals[s] === top).map(s => s % 2));
  if (teams.size === 1) return { over: true, loser: [...teams][0] };
  const t0 = totals[0] + totals[2], t1 = totals[1] + totals[3];
  return { over: true, loser: t0 > t1 ? 0 : t1 > t0 ? 1 : -1 };
}

// End of an individual game: over once anyone has 101 or more; loser is the seat with the highest
// score, or -1 for a draw when several share it.
function soloOutcome(totals) {
  const top = Math.max(...totals);
  if (top < 101) return { over: false, loser: null };
  const at = [0, 1, 2, 3].filter(s => totals[s] === top);
  return { over: true, loser: at.length === 1 ? at[0] : -1 };
}

module.exports = { Z95, summarize, gameOutcome, soloOutcome, fixedVerdict, sprtBounds, sprtLLR, sprtDecision };
