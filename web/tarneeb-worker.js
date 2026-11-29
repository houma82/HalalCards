// Runs the Tarneeb engine off the main thread. Messages: { id, fn, args, out? } calls an engine export, after writing out (if given) to OUT.
// Every reply carries the result, any list the export wrote, and a snapshot of the table.
let W = null;
const ready = fetch('tarneeb.wasm')
  .then(res => { if (!res.ok) throw new Error(`tarneeb.wasm returned ${res.status}`); return res.arrayBuffer(); })
  .then(buf => WebAssembly.instantiate(buf, {}))
  .then(({ instance }) => { W = instance.exports; });

const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
// How many ints each list-writing export leaves in OUT per returned item.
const WIDTH = { hand_list: 1, legal_list: 1, legal_bids: 1, contract_info: 1, hand_result: 1, dealt_list: 1, history_list: 1, bid_log: 3, bid_suits: 1, dd_analyze: 3, analyze: 3, bid_analyze: 3 };
// Exports that write a fixed number of ints to OUT whatever they return.
const FIXED = { dd_line_step: 3 };

function view() {
  const phase = W.get_phase(), turn = W.get_turn();
  W.contract_info();
  const contract = out(3);
  const v = {
    phase, turn, bidTurn: W.bid_turn(), leader: W.get_leader(), tricksDone: W.get_tricks_done(),
    contract: { bidder: contract[0], bid: contract[1], trump: contract[2] },
    bids: [0, 1, 2, 3].map(s => W.get_bid(s)), teamTricks: [W.team_tricks(0), W.team_tricks(1)],
    trick: [], counts: [], lastTrick: [0, 1, 2, 3].map(i => W.last_trick_card(i)), lastLeader: W.last_trick_leader(),
  };
  for (let i = 0, n = W.get_trick_len(); i < n; i++) v.trick.push(W.get_trick_card(i));
  for (let s = 0; s < 4; s++) v.counts.push(W.hand_list(s));
  v.hand = out(W.hand_list(0));
  v.legal = phase === 2 && turn === 0 ? out(W.legal_list(0)) : [];
  v.legalBids = phase === 0 && W.bid_turn() === 0 ? out(W.legal_bids(0)) : [];
  return v;
}

self.onmessage = async e => {
  const { id, fn, args, out: values } = e.data;
  try {
    await ready;
    if (typeof W[fn] !== 'function') throw new Error(`unknown engine call ${fn}`);
    if (values) new Int32Array(W.memory.buffer, W.out_ptr(), values.length).set(values); // load_deal reads its deal from OUT
    const r = W[fn](...args);
    const list = WIDTH[fn] ? out(r * WIDTH[fn]) : FIXED[fn] ? out(FIXED[fn]) : null;
    self.postMessage({ id, r, list, view: view() });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
