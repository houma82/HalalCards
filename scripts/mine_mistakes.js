// Finds the bots' costliest plays with the double-dummy solver and groups them into patterns.
// Usage: node scripts/mine_mistakes.js [--hands N] [--from K] [--threads N] [--json file] [--wasm file]
// Four bots (Normal strength, no random moves) play partnership hands. For every position from
// card K on (default 16, the start of trick 5), the solver values each legal card for the mover's
// team with all hands visible; positions it can't solve exactly are skipped. A play that costs the
// team at least 1 point is a mistake. The solver sees everything and the bots don't, so a single
// mistake may be bad luck; patterns that repeat are what this is for.
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const os = require('os');
const path = require('path');

const QS = 36, TD = 21;
const suit = c => Math.floor(c / 13), rank = c => c % 13;
const pts = c => (c === QS ? 13 : c === TD ? 10 : c >= 39 ? 1 : 0);
const SUITS = ['club', 'diamond', 'spade', 'heart'];

function cardClass(c) {
  if (c === QS) return 'queen of spades';
  if (c === TD) return 'ten of diamonds';
  if (suit(c) === 3) return 'heart';
  if (suit(c) === 2 && rank(c) > rank(QS)) return 'spade K/A';
  if (suit(c) === 1 && rank(c) > rank(TD)) return 'diamond J-A';
  return `${SUITS[suit(c)]} other`;
}

function trickWinnerIdx(t) {
  let wi = 0;
  t.forEach((x, i) => { if (suit(x) === suit(t[0]) && rank(x) > rank(t[wi])) wi = i; });
  return wi;
}

if (!isMainThread) {
  const W = new WebAssembly.Instance(new WebAssembly.Module(workerData.wasm), {}).exports;
  const OUT = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 128).slice(0, n));
  // Public features of every possible lead, from the leader's point of view, with its true cost.
  function leadFeatures(k, p, alts, hist, dealt, info) {
    const played = new Set(hist.slice(0, k));
    const me = p.mover, partner = (me + 2) % 4;
    const hand = dealt[me].filter(c => !played.has(c));
    const voids = [0, 1, 2, 3].map(() => [false, false, false, false]);
    for (let i = 0; i < k; i++) {
      const t = info[i]; if (!t.trick.length) continue;
      if (suit(hist[i]) !== suit(t.trick[0])) voids[t.mover][suit(t.trick[0])] = true;
    }
    const teamA = me % 2 === 0;
    const bestV = alts.reduce((b, a) => (teamA ? Math.min(b, a.v) : Math.max(b, a.v)), teamA ? 1e9 : -1e9);
    return {
      k, played: hist[k],
      cards: alts.map(a => {
        const c = a.c, s = suit(c);
        const unseen = [...Array(13)].map((_, r) => s * 13 + r).filter(x => !played.has(x) && !hand.includes(x));
        const pointsOut = s === 3 ? unseen.length : s === 2 ? (unseen.includes(QS) ? 13 : 0) : s === 1 ? (unseen.includes(TD) ? 10 : 0) : 0;
        return {
          c, cost: teamA ? a.v - bestV : bestV - a.v, s, r: rank(c),
          lo: unseen.filter(x => rank(x) < rank(c)).length, hi: unseen.filter(x => rank(x) > rank(c)).length,
          len: hand.filter(x => suit(x) === s).length, pointsOut,
          oppVoid: voids[(me + 1) % 4][s] || voids[(me + 3) % 4][s], partVoid: voids[partner][s],
          holdLeekhaSuit: (s === 2 && hand.includes(QS)) || (s === 1 && hand.includes(TD)),
          leekha: c === QS || c === TD, heartsOut: hand.length && [...Array(13)].map((_, r) => 39 + r).filter(x => !played.has(x) && !hand.includes(x)).length,
          bigOut: [QS, TD].filter(x => !played.has(x) && !hand.includes(x)).length,
          trickNo: Math.floor(k / 4) + 1,
        };
      }),
    };
  }
  // Following positions (holding the suit led), for screening follow rules offline against exact costs.
  function followFeatures(k, p, alts, hist, dealt, info) {
    const played = new Set(hist.slice(0, k));
    const me = p.mover, partner = (me + 2) % 4, led = suit(p.trick[0]);
    const hand = dealt[me].filter(c => !played.has(c));
    const voids = [0, 1, 2, 3].map(() => [false, false, false, false]);
    for (let i = 0; i < k; i++) { const t = info[i]; if (t.trick.length && suit(hist[i]) !== suit(t.trick[0])) voids[t.mover][suit(t.trick[0])] = true; }
    const wi = trickWinnerIdx(p.trick), win = p.trick[wi], winSeat = (p.leader + wi) % 4;
    const teamA = me % 2 === 0;
    const bestV = alts.reduce((b, a) => (teamA ? Math.min(b, a.v) : Math.max(b, a.v)), teamA ? 1e9 : -1e9);
    const later = [1, 2, 3].slice(0, 3 - p.trick.length).map(d => (me + d) % 4);
    const unseen = [...Array(52).keys()].filter(x => !played.has(x) && !hand.includes(x) && !p.trick.includes(x));
    return {
      k, pos: p.trick.length, trickPts: p.trick.reduce((a, c) => a + pts(c), 0), led, winRank: rank(win),
      partnerWinning: winSeat === partner, laterVoid: later.some(s => voids[s][led]), laterPartner: later.includes(partner),
      leekhaOut: [QS, TD].filter(x => unseen.includes(x)).length, heartsOut: unseen.filter(x => suit(x) === 3).length,
      ledLeekhaOut: (led === 2 && unseen.includes(QS)) || (led === 1 && unseen.includes(TD)),
      unseenInSuit: unseen.filter(x => suit(x) === led).length, len: hand.filter(x => suit(x) === led).length,
      trickNo: Math.floor(k / 4) + 1, played: hist[k],
      cards: alts.filter(a => suit(a.c) === led).map(a => ({ c: a.c, r: rank(a.c), cost: teamA ? a.v - bestV : bestV - a.v })),
    };
  }
  const followRows = [];
  const leadRows = [];
  parentPort.on('message', ({ hands }) => {
    const found = [];
    leadRows.length = 0;
    followRows.length = 0;
    let positions = 0, solved = 0;
    for (const h of hands) {
      W.init(1000003 * (h + 1));
      W.set_options(1, 1, 1, 1);
      W.set_solver(0, 200);
      W.set_totals(0, 0, 0, 0);
      W.start_hand(h % 4);
      for (let s = 0; s < 4; s++) W.set_persona(s, 1500, 0, 1, 1, 0.5, 0);
      const packs = [0, 1, 2, 3].map(s => W.ai_pass(s));
      for (let s = 0; s < 4; s++) W.set_persona(s, 300, 0, 1, 1, 0.5, 0);
      W.apply_passes(...packs);
      while (W.get_tricks_done() < 13) W.play(W.ai_move(W.get_turn()));
      const hist = [...Array(52)].map((_, i) => W.history_card(i));
      const dealt = [0, 1, 2, 3].map(s => OUT(W.dealt_list(s)));
      // Replay to know, for each position, who moves and the trick so far.
      let leader = W.deal_leader(), turn = leader, trick = [], trickStart = 0;
      const info = [];
      for (let i = 0; i < 52; i++) {
        info.push({ k: i, mover: turn, trick: trick.slice(), leader, trickStart });
        trick.push(hist[i]);
        if (trick.length === 4) {
          const w = (leader + trickWinnerIdx(trick)) % 4;
          for (let j = trickStart; j <= i; j++) { info[j].winner = w; info[j].fullTrick = trick.slice(); }
          trick = []; leader = w; turn = w; trickStart = i + 1;
        } else turn = (turn + 1) % 4;
      }
      for (let k = workerData.from; k < 52; k++) {
        positions++;
        const n = W.dd_analyze(k, 0, workerData.nodeK, 0);
        const o = OUT(3 * n);
        const alts = [];
        let exact = true;
        for (let i = 0; i < n; i++) { alts.push({ c: o[3 * i], v: o[3 * i + 1] / 10 }); if (o[3 * i + 2] !== 0) exact = false; }
        if (!exact || n < 2) continue;
        solved++;
        const p = info[k], mine = hist[k];
        if (workerData.leads && p.trick.length === 0) leadRows.push(leadFeatures(k, p, alts, hist, dealt, info));
        if (workerData.follows && p.trick.length && alts.filter(a => suit(a.c) === suit(p.trick[0])).length > 1) followRows.push(followFeatures(k, p, alts, hist, dealt, info));
        // Values are team A's (seats 0 and 2) final points: team A minimizes, team B maximizes.
        const teamA = p.mover % 2 === 0;
        const better = (a, b) => (teamA ? a < b : a > b);
        let best = alts[0];
        for (const a of alts) if (better(a.v, best.v)) best = a;
        const played = alts.find(a => a.c === mine);
        const loss = teamA ? played.v - best.v : best.v - played.v;
        if (loss < 1) continue;
        // Describe the situation.
        const role = ['lead', 'second', 'third', 'fourth'][p.trick.length];
        const led = p.trick.length ? suit(p.trick[0]) : -1;
        const kind = role === 'lead' ? 'lead' : suit(mine) === led ? 'follow' : 'discard';
        const partner = (p.mover + 2) % 4;
        let partnerWinning = false;
        if (p.trick.length) partnerWinning = (p.leader + trickWinnerIdx(p.trick)) % 4 === partner;
        const trickPts = p.fullTrick.reduce((a, c) => a + pts(c), 0);
        const winnerRel = p.winner === p.mover ? 'me' : p.winner === partner ? 'partner' : 'opponent';
        // Did the partner have to drop a leekha into this trick after my card?
        const order = p.fullTrick.map((c, i) => ({ c, seat: (p.leader + i) % 4 }));
        const myIdx = p.trick.length;
        const partnerLeekhaAfter = order.some((x, i) => i > myIdx && x.seat === partner && (x.c === QS || x.c === TD));
        const tags = [];
        if (partnerWinning && winnerRel === 'me') tags.push('overtook partner');
        if (kind === 'discard' && pts(mine) > 0 && winnerRel === 'partner') tags.push('dumped points on partner');
        if (partnerLeekhaAfter && winnerRel !== 'opponent') tags.push('partner dropped a leekha that our team took');
        if (winnerRel === 'me' && trickPts > 0) tags.push('took points');
        let vsBest;
        if (suit(best.c) !== suit(mine)) vsBest = `best was a ${SUITS[suit(best.c)]}`;
        else vsBest = rank(best.c) < rank(mine) ? 'best was lower in the suit' : 'best was higher in the suit';
        found.push({
          hand: h, k, trickNo: Math.floor(k / 4) + 1, mover: p.mover, role, kind, partnerWinning,
          played: cardClass(mine), best: cardClass(best.c), vsBest, winner: winnerRel, trickPts, loss, tags,
          card: mine, bestCard: best.c, trickBefore: p.trick,
        });
      }
      W.dd_done();
    }
    parentPort.postMessage({ found, positions, solved, hands: hands.length, leads: leadRows.slice(), follows: followRows.slice() });
  });
} else {
  const args = process.argv.slice(2);
  const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
  const nHands = Number(opt('--hands', 2000)), from = Number(opt('--from', 16));
  const threads = Number(opt('--threads', Math.max(1, os.cpus().length - 2)));
  const wasmFile = opt('--wasm', path.join(__dirname, '..', 'web', 'leekha.wasm'));
  const jsonOut = opt('--json', null);
  const leadsOut = opt('--leads', null), followsOut = opt('--follows', null);
  const leadRowsAll = [], followRowsAll = [];
  const wasm = fs.readFileSync(wasmFile);
  const all = [];
  let positions = 0, solved = 0, handsDone = 0, next = 0;
  const t0 = Date.now();
  const report = () => {
    const totalLoss = all.reduce((a, m) => a + m.loss, 0);
    console.log(`\n${handsDone} hands, ${positions} positions from card ${from}, ${solved} solved exactly, ${all.length} mistakes of 1 point or more, ${totalLoss.toFixed(0)} points lost (${(totalLoss / handsDone).toFixed(2)} per hand, both teams).`);
    const group = (keyFn, title, top = 12) => {
      const m = new Map();
      for (const x of all) for (const key of [].concat(keyFn(x))) {
        const g = m.get(key) || { n: 0, loss: 0 };
        g.n++; g.loss += x.loss; m.set(key, g);
      }
      const rows = [...m.entries()].sort((a, b) => b[1].loss - a[1].loss).slice(0, top);
      console.log(`\n${title}`);
      for (const [key, g] of rows) console.log(`  ${(g.loss / handsDone).toFixed(3).padStart(6)} pts/hand  ${String(g.n).padStart(5)} plays  avg ${(g.loss / g.n).toFixed(1)}  ${key}`);
    };
    group(x => `${x.kind}, ${x.role}${x.partnerWinning ? ', partner winning' : ''}`, 'By situation (points lost per hand):');
    group(x => `${x.kind}: played ${x.played}, ${x.vsBest}`, 'By card played and the better choice:', 15);
    group(x => (x.tags.length ? x.tags : ['(no partner or points tag)']), 'By tag:');
    group(x => `trick ${x.trickNo}`, 'By trick:', 13);
    if (leadsOut) fs.writeFileSync(leadsOut, JSON.stringify(leadRowsAll));
    if (followsOut) fs.writeFileSync(followsOut, JSON.stringify(followRowsAll));
    if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ hands: handsDone, from, positions, solved, mistakes: all }, null, 1));
  };
  const BATCH = 5;
  let active = 0;
  for (let i = 0; i < threads; i++) {
    const w = new Worker(__filename, { workerData: { wasm, from, nodeK: 1500, leads: !!leadsOut, follows: !!followsOut } });
    active++;
    const send = () => {
      if (next >= nHands) { w.terminate(); if (--active === 0) report(); return; }
      const hands = [];
      while (hands.length < BATCH && next < nHands) hands.push(next++);
      w.postMessage({ hands });
    };
    w.on('message', r => {
      all.push(...r.found); leadRowsAll.push(...r.leads); followRowsAll.push(...r.follows); positions += r.positions; solved += r.solved; handsDone += r.hands;
      process.stderr.write(`\r  ${handsDone} of ${nHands} hands, ${Math.round((Date.now() - t0) / 1000)} s   `);
      send();
    });
    w.on('error', e => { console.error(e); process.exit(1); });
    send();
  }
}
