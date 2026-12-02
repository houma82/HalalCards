// Tarneeb's "end the hand when the bid is made" option: with Bid only scoring the hand stops at the
// trick that makes the bid, the rest is played out for the record,
// and the score is the same as playing every trick.
const fs = require('fs');
const path = require('path');
const W = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', 'tarneeb.wasm'))), {}).exports;
const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));

let failed = 0;
const ok = (cond, name) => { if (!cond) { failed++; console.log('FAIL', name); } };

// Plays the hand from slot 0 with the given options. Records the first trick at which the bidding
// team's tricks reach the bid, for the checks (only a bid of 13 wins the game, and it ends at 13 anyway).
function playHand(endMade, scoring, kaboot) {
  W.load_state(0);
  W.set_options(scoring, kaboot, 1, endMade);
  W.contract_info();
  const [bidder, bid] = out(2), bt = bidder & 1;
  let expect = 13;
  while (W.get_phase() === 2) {
    const before = W.get_tricks_done();
    W.play(W.ai_move(W.get_turn()));
    const done = W.get_tricks_done();
    if (expect === 13 && done > before) {
      const tb = W.team_tricks(bt);
      if (tb >= bid) expect = done;
    }
  }
  W.hand_result();
  const [d0, d1] = out(2);
  return { endedAt: W.ended_at(), expect, d0, d1, histLen: W.history_len(), hist: out(W.history_list()), phase: W.get_phase(), tricks: W.team_tricks(0) + W.team_tricks(1) };
}

let played = 0, early = 0;
for (let k = 0; k < 200; k++) {
  W.init(5000 + k);
  for (let s = 0; s < 4; s++) W.set_persona(s, 10, 0);
  const kaboot = k % 2;
  W.set_options(0, kaboot, 1, 0);
  W.start_hand(k % 4);
  while (W.get_phase() === 0) { const s = W.bid_turn(), x = W.ai_bid(s); W.make_bid(s, x >> 2, x & 3); }
  if (W.get_phase() === 1) { W.contract_info(); W.set_trump(W.ai_trump(out(1)[0])); }
  if (W.get_phase() !== 2) continue;
  W.save_state(0);
  played++;

  const off = playHand(0, 0, kaboot), on = playHand(1, 0, kaboot);
  ok(off.endedAt === 13, `deal ${k}: off plays every trick`);
  ok(on.endedAt === off.expect, `deal ${k}: on ends at ${off.expect}, got ${on.endedAt}`);
  ok(on.d0 === off.d0 && on.d1 === off.d1, `deal ${k}: same score ${off.d0},${off.d1} vs ${on.d0},${on.d1}`);
  ok(on.histLen === 52 && off.histLen === 52, `deal ${k}: 52 cards recorded`);
  ok(on.phase === 3, `deal ${k}: hand over`);
  ok(on.tricks === on.endedAt, `deal ${k}: team tricks count to the end point (${on.tricks})`);
  const n = on.endedAt * 4;
  ok(on.hist.slice(0, n).join() === off.hist.slice(0, n).join(), `deal ${k}: same cards until the end`);
  if (on.endedAt < 13) {
    early++;
    // Saved after the early end, loaded into a fresh game: same end point.
    W.save_state(5);
    W.init(1); W.set_options(0, kaboot, 1, 1); W.start_hand(0);
    W.load_state(5);
    ok(W.ended_at() === on.endedAt && W.get_phase() === 3, `deal ${k}: ended_at survives save and load`);
    // A slot saved before the deciding trick: still in play.
    W.load_state(0);
    ok(W.ended_at() === 13 && W.get_phase() === 2, `deal ${k}: earlier slot is still in play`);
  }

  // The cards after the end follow the claim's plain order (no random numbers), so a rebuilt room records the same hand.
  if (on.endedAt < 13) {
    W.load_state(0); W.set_options(0, kaboot, 1, 0);
    for (let i = 0; i < on.endedAt * 4; i++) W.play(on.hist[i]);
    let same = true;
    for (let i = on.endedAt * 4; i < 52; i++) { const c = W.claim_move(); if (c !== on.hist[i]) same = false; W.play(c); }
    ok(same, `deal ${k}: played-out cards follow claim_move`);
  }
  // Tricks taken scoring never ends early.
  const tt = playHand(1, 1, kaboot);
  ok(tt.endedAt === 13, `deal ${k}: tricks taken plays every trick`);
}
ok(played > 150, `enough deals played (${played})`);
ok(early > 50, `enough early ends (${early})`);
{ // a sweep on a bid of 7 ends at the bid and wins nothing more
  const o = new Int32Array(W.memory.buffer, W.out_ptr(), 52); // seat 0 holds every heart, the others share the rest
  for (let c = 0; c < 52; c++) o[c] = c >= 39 ? 0 : 1 + (c % 3);
  const counts = [0, 0, 0, 0]; for (let c = 0; c < 52; c++) counts[o[c]]++;
  ok(counts.every(n => n === 13), 'fixed deal: 13 cards each');
  W.init(5); for (let s = 0; s < 4; s++) W.set_persona(s, 10, 0); W.set_options(0, 1, 0, 1); W.load_deal(3); // no suit limit: 13 hearts may bid 7
  W.make_bid(0, 7, 3); W.make_bid(1, 0, 0); W.make_bid(2, 0, 0); W.make_bid(3, 0, 0);
  if (W.get_phase() === 1) W.set_trump(3);
  let sweep = true;
  while (W.get_phase() === 2) { W.play(W.ai_move(W.get_turn())); if (W.team_tricks(1)) sweep = false; }
  W.hand_result();
  ok(sweep && W.ended_at() === 7, `fixed deal: a sweep ends at the bid (ended at ${W.ended_at()})`);
  ok(out(3).join() === '7,0,-1', `fixed deal: scores the bid, no game win (${out(3)})`);
}
if (failed) { console.log(`tarneeb_endmade: ${failed} failed`); process.exit(1); }
console.log(`tarneeb_endmade: all passed (${played} deals, ${early} ended early)`);
