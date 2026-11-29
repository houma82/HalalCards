// Runs the game engine off the main thread. Messages: { id, fn, args } calls an engine export.
// Every reply carries the result, any list the export wrote, and a snapshot of the table.
let W = null;
const ready = fetch('leekha.wasm')
  .then(res => { if (!res.ok) throw new Error(`leekha.wasm returned ${res.status}`); return res.arrayBuffer(); })
  .then(buf => WebAssembly.instantiate(buf, {}))
  .then(({ instance }) => { W = instance.exports; });

const out = n => Array.from(new Int32Array(W.memory.buffer, W.out_ptr(), 128).slice(0, n));
// How many ints each list-writing export leaves in OUT per returned item.
const WIDTH = { hand_list: 1, legal_list: 1, dealt_list: 1, analyze: 2, pass_analyze: 2, dd_analyze: 3 };
// Exports that always leave a fixed number of ints in OUT, whatever they return.
const FIXED = { dd_line_step: 5 };

function view() {
  const turn = W.get_turn(), tricksDone = W.get_tricks_done();
  const v = {
    turn, tricksDone, leader: W.get_leader(), qsTaker: W.get_qs_taker(), qsGiver: W.queen_giver ? W.queen_giver() : -1,
    trick: [], pts: [], counts: [], lastTrick: [], lastLeader: W.last_trick_leader(),
    histLen: W.history_len(),
  };
  for (let i = 0, n = W.get_trick_len(); i < n; i++) v.trick.push(W.get_trick_card(i));
  for (let s = 0; s < 4; s++) {
    v.pts.push(W.get_hand_pts(s));
    v.counts.push(W.hand_list(s));
    v.lastTrick.push(W.last_trick_card(s));
  }
  v.hand = out(W.hand_list(0));
  v.legal = tricksDone < 13 && turn === 0 ? out(W.legal_list(0)) : [];
  return v;
}

self.onmessage = async e => {
  const { id, fn, args } = e.data;
  try {
    await ready;
    if (typeof W[fn] !== 'function') throw new Error(`unknown engine call ${fn}`);
    const r = W[fn](...args);
    const list = WIDTH[fn] ? out(r * WIDTH[fn]) : FIXED[fn] ? out(FIXED[fn]) : null;
    self.postMessage({ id, r, list, view: view() });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
