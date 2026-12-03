// Pools game-pair results written by 400_match.js runs (PAIRS=<file>) and prints the win rate with a 95% interval.
// Usage: node scripts/400_pool.js <file>...
const fs = require('fs');
const runs = process.argv.slice(2).map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
const pairs = runs.flatMap(r => r.pairs), n = pairs.length;
const sum = k => runs.reduce((t, r) => t + r[k], 0);
const mean = pairs.reduce((a, b) => a + b, 0) / n;
const sd = Math.sqrt(pairs.reduce((t, x) => t + (x - mean) ** 2, 0) / (n - 1));
const half = 1.96 * sd / Math.sqrt(n);
console.log(`wins ${(100 * mean).toFixed(1)}% of games (95% interval ${(100 * (mean - half)).toFixed(1)}% to ${(100 * (mean + half)).toFixed(1)}%), ${n} game pairs` + (sum('hands') ? `, ${(100 * sum('thrown') / sum('hands')).toFixed(1)}% of deals thrown in` : '') + (sum('botHands') && sum('habits') ? `, ${(sum('habits') / sum('botHands')).toFixed(2)} habits per bot per hand` : ''));
