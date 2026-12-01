// Engine support for statistics: Leekha's coach leaves the random state alone, Leekha's load_deal
// rebuilds a hand, and the perfect-play drivers in web/stats.js run on a rebuilt engine.
const fs = require('fs'), path = require('path');
const Stats = require('../web/stats.js');
const wasm = name => new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'web', name))), {}).exports;
const outOf = (W, size) => n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), size).slice(0, n));
let fails = 0;
const ok = (cond, name) => { if (!cond) { fails++; console.log('FAIL', name); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function apiFor(W, size, widths) {
  const OUT = outOf(W, size);
  return {
    call: async (fn, ...a) => W[fn](...a),
    list: async (fn, ...a) => OUT(W[fn](...a) * (widths[fn] || 1)),
    setOut: async v => { new Int32Array(W.memory.buffer, W.out_ptr(), v.length).set(v); },
  };
}

(async () => {
  // Leekha: analyze and pass_analyze must not change the bots' next choices.
  {
    const W = wasm('leekha.wasm'), OUT = outOf(W, 128);
    W.init(77); W.set_solver(0, 200); W.set_options(1, 1, 1, 1);
    for (let s = 0; s < 4; s++) W.set_persona(s, 60, 0.1, 1, 1, 0.5, 0);
    for (let g = 0; g < 6; g++) {
      W.start_hand(g % 4);
      W.save_state(3);
      const plain = [1, 2, 3].map(s => W.ai_pass(s));
      W.load_state(3);
      W.pass_analyze(0, 40);
      ok(same([1, 2, 3].map(s => W.ai_pass(s)), plain), `pass_analyze keeps bots' passes, game ${g}`);
      W.load_state(3);
      W.apply_passes(W.ai_pass(0), ...[1, 2, 3].map(s => W.ai_pass(s)));
      while (W.get_turn() !== 0) W.play(W.ai_move(W.get_turn()));
      W.save_state(4);
      const card = OUT(W.legal_list(0))[0];
      W.play(card);
      const a = []; for (let i = 0; i < 6 && W.get_tricks_done() < 13; i++) { const c = W.ai_move(W.get_turn()); a.push(c); W.play(c); }
      W.load_state(4);
      W.analyze(0, 60);
      W.play(card);
      const b = []; for (let i = 0; i < 6 && W.get_tricks_done() < 13; i++) { const c = W.ai_move(W.get_turn()); b.push(c); W.play(c); }
      ok(same(a, b), `analyze keeps bots' cards, game ${g}`);
    }
  }

  // Leekha: load_deal rebuilds a hand; the perfect-play driver runs on the copy.
  {
    const A = wasm('leekha.wasm'), OUTA = outOf(A, 128);
    A.init(91); A.set_solver(0, 200); A.set_options(1, 1, 1, 1);
    for (let s = 0; s < 4; s++) A.set_persona(s, 40, 0.1, 1, 1, 0.5, 0);
    for (let g = 0; g < 3; g++) {
      A.start_hand(g);
      A.apply_passes(...[0, 1, 2, 3].map(s => A.ai_pass(s)));
      while (A.get_tricks_done() < 13) A.play(A.ai_move(A.get_turn()));
      const rec = {
        rules: { partnership: 1, passRestrict: 1, queenFirst: 1, avoid: 1 }, solo: false,
        dealt: [0, 1, 2, 3].map(s => OUTA(A.dealt_list(s))), leader: A.deal_leader(),
        hist: [...Array(A.history_len())].map((_, i) => A.history_card(i)),
      };
      const B = wasm('leekha.wasm'), OUTB = outOf(B, 128);
      B.init(5); B.set_options(1, 1, 1, 1);
      const seatOf = Array(52).fill(-1);
      rec.dealt.forEach((cs, s) => cs.forEach(c => { seatOf[c] = s; }));
      new Int32Array(B.memory.buffer, B.out_ptr(), 52).set(seatOf);
      ok(B.load_deal(rec.leader) === 1, 'load_deal accepts a deal');
      for (const c of rec.hist) B.play(c);
      ok(same([0, 1, 2, 3].map(s => OUTB(B.dealt_list(s))), rec.dealt), 'rebuilt deal matches');
      ok(same([0, 1, 2, 3].map(B.get_hand_pts), [0, 1, 2, 3].map(A.get_hand_pts)), 'rebuilt points match');
      const k = rec.hist.length - 6;
      ok(same(OUTB(B.dd_analyze(k, 0, 1500, 1) * 3), OUTA(A.dd_analyze(k, 0, 1500, 1) * 3)), 'dd values match near the end');
      const C = wasm('leekha.wasm'); C.init(6);
      const lost = await Stats.perfectLeekha(apiFor(C, 128, { dd_analyze: 3 }), rec, { nodeLimitK: 60 });
      ok(lost === null || (typeof lost === 'number' && lost >= 0), 'perfectLeekha gives a cost');
      const stale = await Stats.perfectLeekha(apiFor(C, 128, { dd_analyze: 3 }), rec, { nodeLimitK: 60, stale: () => true });
      ok(stale === null, 'a stale run gives null');
    }
    const B = wasm('leekha.wasm');
    B.init(1);
    new Int32Array(B.memory.buffer, B.out_ptr(), 52).set(Array(52).fill(0));
    ok(B.load_deal(0) === 0, 'load_deal refuses a bad deal');
  }

  // Tarneeb: the perfect-play driver rebuilds the auction and the play.
  {
    const A = wasm('tarneeb.wasm'), OUTA = outOf(A, 256);
    A.init(33);
    for (let g = 0; g < 4; g++) {
      const suitLimit = g % 2;
      A.set_options(0, 1, suitLimit);
      A.start_hand(g);
      while (A.get_phase() === 0) { const t = A.bid_turn(), x = A.ai_bid(t); A.make_bid(t, x >> 2, x & 3); }
      if (A.get_phase() === 4) continue;
      if (A.get_phase() === 1) { A.contract_info(); A.set_trump(A.ai_trump(OUTA(1)[0])); }
      while (A.get_phase() === 2) A.play(A.ai_move(A.get_turn()));
      const log = OUTA(A.bid_log() * 3), bids = [];
      for (let i = 0; i < log.length; i += 3) bids.push(log.slice(i, i + 3));
      A.contract_info();
      const trump = OUTA(3)[2]; // read before other calls overwrite OUT
      const rec = {
        rules: { scoring: 0, kaboot: 1, suitLimit }, dealer: g,
        dealt: [0, 1, 2, 3].map(s => OUTA(A.dealt_list(s))), bids, suits: OUTA(A.bid_suits()),
        trump, hist: OUTA(A.history_list()), claimAt: null,
      };
      const C = wasm('tarneeb.wasm'); C.init(9);
      const api = apiFor(C, 256, { dd_analyze: 3, bid_log: 3 });
      const lost = await Stats.perfectTarneeb(api, rec, { nodeLimitK: 200 });
      ok(lost === null || (typeof lost === 'number' && lost >= 0), `perfectTarneeb gives a cost, deal ${g}`);
      ok(same(OUTA(A.history_list()), outOf(C, 256)(C.history_list())), `rebuilt play matches, deal ${g}`);
    }
  }

  // 400: the perfect-play driver rebuilds the bids (with the scores that set the minimum bid) and the play.
  {
    const A = wasm('400.wasm'), OUTA = outOf(A, 256);
    A.init(44); A.set_options(1);
    let done = 0;
    for (let g = 0; done < 4 && g < 12; g++) {
      const totals = g % 2 ? [31, 12, 40, -6] : [0, 0, 0, 0];
      A.set_totals(...totals);
      A.start_hand(g % 4);
      while (A.get_phase() === 0) { const t = A.bid_turn(); A.make_bid(t, A.ai_bid(t)); }
      if (A.get_phase() === 4) continue;
      while (A.get_phase() === 2) A.play(A.ai_move(A.get_turn()));
      const log = OUTA(A.bid_log() * 3), bids = [];
      for (let i = 0; i < log.length; i += 3) bids.push(log.slice(i, i + 3));
      const rec = {
        rules: { win13: 1 }, dealer: g % 4, totals,
        dealt: [0, 1, 2, 3].map(s => OUTA(A.dealt_list(s))), bids, hist: OUTA(A.history_list()), claimAt: null,
      };
      const C = wasm('400.wasm'); C.init(9);
      const lost = await Stats.perfect400(apiFor(C, 256, { dd_analyze: 3, bid_log: 3 }), rec, { nodeLimitK: 200 });
      ok(typeof lost === 'number' && lost >= 0, `perfect400 gives a cost, deal ${g}`);
      ok(same(OUTA(A.history_list()), outOf(C, 256)(C.history_list())), `400 rebuilt play matches, deal ${g}`);
      ok(same([0, 1, 2, 3].map(s => C.get_bid(s)), [0, 1, 2, 3].map(s => A.get_bid(s))), `400 rebuilt bids match, deal ${g}`);
      if (g === 0) {
        const E = wasm('400.wasm'); E.init(9);
        const inner = apiFor(E, 256, { dd_analyze: 3, bid_log: 3 }), seen = [];
        const spy = { ...inner, call: (fn, ...a) => { if (fn === 'set_options') seen.push(a[0]); return inner.call(fn, ...a); } };
        await Stats.perfect400(spy, rec, { nodeLimitK: 200 });
        ok(seen.length > 0 && seen.every(x => x === 0), 'perfect400 counts points, never the 13 rule');
      }
      const half = { ...rec, claimAt: 20 };
      const D = wasm('400.wasm'); D.init(9);
      const part = await Stats.perfect400(apiFor(D, 256, { dd_analyze: 3, bid_log: 3 }), half, { nodeLimitK: 200 });
      ok(typeof part === 'number' && part <= lost + 1e-9, `400 cards after a claim are not counted, deal ${g}`);
      done++;
    }
    ok(done === 4, '400 played four deals');
  }

  // Trex: the perfect-play driver rebuilds the contract, the doubles and the play (layout passes too).
  {
    const TrexText = require('../web/trex-handtext.js');
    const A = wasm('trex.wasm'), OUTA = outOf(A, 256);
    let n = 0, zero = 0;
    for (let g = 0; g < 60; g++) {
      const contract = g % 6, part = (g >> 1) & 1;
      A.init(300 + g); A.set_options(part);
      for (let s = 0; s < 4; s++) A.set_persona(s, 20, 0);
      A.start_deal(g % 4); A.choose_contract(contract);
      const owner = A.get_owner();
      if (A.get_phase() === 1) { for (let s = 0; s < 4; s++) A.set_doubles(s, A.ai_double(s)); A.apply_doubles(); }
      const best = g % 3 === 0;  // seat 0 plays the solver's own best card at every position
      while (A.get_phase() === 2 || A.get_phase() === 3) {
        const t = A.get_turn(), L = OUTA(A.legal_list(t));
        if (!L.length) { A.pass_turn(); continue; }
        if (t === 0 && best && L.length > 1) {
          A.set_seed(9);  // the driver's engine below starts from init(9): same estimates
          const o = OUTA(3 * A.dd_analyze(A.history_len(), 200, 1));
          let b = 0;
          for (let i = 3; i < o.length; i += 3) if (o[i + 1] > o[b + 1]) b = i;
          A.play(o[b]);
        } else A.play(A.ai_move(t));
      }
      A.dd_done();
      const dl = OUTA(A.doubled_list()), doubles = [];
      for (let i = 0; i < dl.length; i += 2) doubles.push([dl[i], dl[i + 1]]);
      const rec = {
        rules: { partnership: part }, owner, contract, doubles,
        dealt: [0, 1, 2, 3].map(s => OUTA(A.dealt_list(s))), hist: OUTA(A.history_list()), claimAt: null,
      };
      const C = wasm('trex.wasm'); C.init(9);
      const lost = await Stats.perfectTrex(apiFor(C, 256, { dd_analyze: 3, doubled_list: 1 }), rec, { nodeLimitK: 200 });
      ok(typeof lost === 'number' && lost >= 0, `perfectTrex gives a cost, deal ${g}`);
      ok(same(OUTA(A.history_list()), outOf(C, 256)(C.history_list())), `Trex rebuilt play matches, deal ${g}`);
      ok(same([0, 1, 2, 3].map(s => C.get_pts(s)), [0, 1, 2, 3].map(s => A.get_pts(s))), `Trex rebuilt points match, deal ${g}`);
      if (best) { ok(lost === 0, `Trex best line costs nothing, deal ${g} (${lost})`); zero++; }
      if (g < 6) {
        const bad = { ...rec, hist: [...rec.hist.slice(0, 5), 99, ...rec.hist.slice(6)] };
        const D = wasm('trex.wasm'); D.init(9);
        ok(await Stats.perfectTrex(apiFor(D, 256, { dd_analyze: 3 }), bad, { nodeLimitK: 200 }) === null, `Trex illegal card gives null, deal ${g}`);
        const r = { rules: { mode: part ? 'team' : 'solo', kind: contract === 5 ? 'complex' : 'kingdoms' }, levels: ['hard', 'normal', 'easy'],
          totals: [10, -20, 30, -40], owner, contract, doubles, dealt: rec.dealt, hist: rec.hist };
        const back = TrexText.parseHandText(TrexText.handText(r));
        const { styles, ...rest } = back;
        ok(same(rest, { ...r, dealt: r.dealt.map(h => h.slice().sort((a, b) => a - b)) }), `Trex hand text round trip, deal ${g}`);
        ok(same(styles, ['steady', 'steady', 'steady']), `Trex hand text without styles reads Steady, deal ${g}`);
        const rs = { ...r, styles: ['careful', 'steady', 'loner'] };
        ok(same(TrexText.parseHandText(TrexText.handText(rs)).styles, rs.styles), `Trex hand text keeps styles, deal ${g}`);
      }
      n++;
    }
    ok(n === 60 && zero === 20, 'Trex played 60 deals');
  }

  console.log(fails ? `${fails} failures` : 'stats_engine: all passed');
  process.exit(fails ? 1 : 0);
})();
