// Runs the Trex engine off the main thread. Messages: { id, fn, args, out } calls an engine export,
// first writing out (if given) to OUT.
// Every reply carries the result, any list the export wrote, and a snapshot of the table.
let W = null;
const ready = fetch('trex.wasm')
  .then(res => { if (!res.ok) throw new Error(`trex.wasm returned ${res.status}`); return res.arrayBuffer(); })
  .then(buf => WebAssembly.instantiate(buf, {}))
  .then(({ instance }) => { W = instance.exports; });

const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 256).slice(0, n));
// How many ints each list-writing export leaves in OUT per returned item.
const WIDTH = { hand_list: 1, legal_list: 1, dealt_list: 1, layout_list: 1, finish_order: 1, doubled_list: 1, history_list: 1, analyze: 2, contract_analyze: 1, double_analyze: 1, dd_analyze: 3 };
// Exports that write a fixed number of ints to OUT whatever they return.
const FIXED = { deal_result: 4, dd_line_step: 5 };

function view() {
  const phase = W.get_phase(), turn = W.get_turn();
  const v = {
    phase, turn, contract: W.get_contract(), owner: W.get_owner(), leader: W.get_leader(), tricksDone: W.get_tricks_done(), hist: W.history_len(),
    pts: [0, 1, 2, 3].map(s => W.get_pts(s)), trick: [], counts: [],
    lastTrick: [0, 1, 2, 3].map(i => W.last_trick_card(i)), lastLeader: W.last_trick_leader(),
  };
  for (let i = 0, n = W.get_trick_len(); i < n; i++) v.trick.push(W.get_trick_card(i));
  for (let s = 0; s < 4; s++) v.counts.push(W.hand_list(s));
  v.layout = out(W.layout_list());
  v.finish = out(W.finish_order());
  v.doubled = out(W.doubled_list()); // card, doubler pairs
  v.doublable = phase === 1 ? W.doublable(0) : 0;
  v.hand = out(W.hand_list(0));
  v.legal = (phase === 2 || phase === 3) && turn === 0 ? out(W.legal_list(0)) : [];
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
