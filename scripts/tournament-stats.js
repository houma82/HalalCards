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

module.exports = { Z95, summarize, fixedVerdict, sprtBounds, sprtLLR, sprtDecision };
