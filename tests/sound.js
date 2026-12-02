// web/sound.js with a fake AudioContext: every sound builds, starts, stops and disconnects its nodes,
// nothing plays before a gesture, with sound off or at volume 0, and the chime comes once per position.
const { create, NAMES, GESTURES } = require('../web/sound.js');
let fails = 0; const ok = (c, n) => { if (!c) { fails++; console.log('FAIL', n); } };

function fakeCtx() {
  const nodes = [];
  const param = v => ({ value: v, setValueAtTime(x) { this.value = x; }, exponentialRampToValueAtTime(x) { if (!(x > 0)) throw new Error('ramp to ' + x); }, linearRampToValueAtTime() {} });
  const node = extra => { const n = { connected: 0, disconnected: false, connect(d) { n.connected++; return d; }, disconnect() { n.disconnected = true; }, ...extra }; nodes.push(n); return n; };
  const src = () => node({ started: false, stopped: false, onended: null, start(t) { this.started = true; this.at = t; }, stop(t) { this.stopped = true; this.end = t; } });
  class Ctx {
    constructor() { Ctx.made++; this.state = 'suspended'; this.currentTime = 1; this.sampleRate = 8000; this.destination = {}; this.nodes = nodes; }
    resume() { this.state = 'running'; return Promise.resolve(); }
    createGain() { return node({ gain: param(1) }); }
    createOscillator() { const o = src(); o.type = 'sine'; o.frequency = param(440); return o; }
    createBufferSource() { const s = src(); s.buffer = null; return s; }
    createBiquadFilter() { return node({ type: 'lowpass', frequency: param(350), Q: param(1) }); }
    createBuffer(ch, n) { const d = new Float32Array(n); return { numberOfChannels: ch, getChannelData: () => d }; }
    createConvolver() { return node({ convolver: true, buffer: null }); }
  }
  Ctx.made = 0; Ctx.nodes = nodes;
  return Ctx;
}
const on = { sound: true, volume: 0.4 };

{ const Ctx = fakeCtx(), s = create({ AudioCtx: Ctx, settings: () => on });
  ok(s.play('card') === false && Ctx.made === 0, 'nothing before the first gesture');
  s.unlock(); s.unlock();
  ok(Ctx.made === 1, 'one context for every gesture');
  for (const name of NAMES) {
    const before = Ctx.nodes.length;
    ok(s.play(name) === true, 'plays ' + name);
    const made = Ctx.nodes.slice(before), srcs = made.filter(n => 'started' in n);
    ok(srcs.length > 0 && srcs.every(n => n.started && n.stopped), name + ': every source starts and stops');
    ok(made.every(n => n.connected > 0), name + ': every node is connected');
    srcs.forEach(n => n.onended && n.onended());
    ok(made.every(n => n.disconnected), name + ': every node is disconnected when its sound ends');
  }
  ok(s.play('nope') === false && s.play('constructor') === false && s.play('__proto__') === false, 'unknown names play nothing'); }
{ const Ctx = fakeCtx(); let st = { sound: false, volume: 0.4 };
  const s = create({ AudioCtx: Ctx, settings: () => st }); s.unlock();
  ok(s.play('card') === false, 'silent with sound off');
  st = { sound: true, volume: 0 }; ok(s.play('card') === false, 'silent at volume 0');
  st = { sound: true, volume: 0.7 }; const before = Ctx.nodes.length; s.play('card');
  ok(Ctx.nodes[0].gain.value === 0.7, 'the master gain follows the volume'); ok(Ctx.nodes.length > before, 'and plays'); }
{ const s = create({ AudioCtx: undefined, settings: () => on });
  s.unlock(); ok(s.play('card') === false, 'no Web Audio: no sound and no error'); }
{ class Broken { constructor() { throw new Error('no audio'); } }
  const s = create({ AudioCtx: Broken, settings: () => on });
  s.unlock(); ok(s.play('card') === false, 'a context that fails to start: no sound and no error'); }
{ const Ctx = fakeCtx(), s = create({ AudioCtx: Ctx, settings: () => on }); s.unlock();
  ok(s.turn('5') === true, 'the chime plays for a new position');
  ok(s.turn('5') === false, 'not twice for the same position');
  ok(s.turn('6') === true, 'again for the next position');
  s.newDeal(true);
  ok(s.turn('5') === true, 'a new deal starts the positions again');
  const before = Ctx.nodes.length; s.newDeal(true); ok(Ctx.nodes.length === before, 'a quiet new deal plays nothing');
  s.newDeal(false); ok(Ctx.nodes.length > before, 'a new deal shuffles');
  const b2 = Ctx.nodes.length; s.end('nope'); ok(Ctx.nodes.length === b2, 'an unknown result plays nothing');
  s.end(null); ok(Ctx.nodes.length > b2, 'the end of a hand plays'); }
{ const Ctx = fakeCtx(); Ctx.prototype.resume = function () { return Promise.reject(new Error('no gesture')); };
  const s = create({ AudioCtx: Ctx, settings: () => on }); s.unlock();
  const before = Ctx.nodes.length;
  ok(s.play('card') === false && s.turn('1') === false && Ctx.nodes.length === before, 'a suspended context queues nothing, so no burst when it resumes'); }
{ const Ctx = fakeCtx(), s = create({ AudioCtx: Ctx, settings: () => on }); s.unlock();
  const conv = Ctx.nodes.find(n => n.convolver);
  ok(conv && conv.buffer && conv.connected > 0, 'a small room is built once with the context');
  const before = Ctx.nodes.length; s.play('card');
  ok(!Ctx.nodes.slice(before).some(n => n.convolver), 'and not again for each sound'); }
{ const Ctx = fakeCtx(); delete Ctx.prototype.createConvolver;
  const s = create({ AudioCtx: Ctx, settings: () => on }); s.unlock();
  ok(s.play('card') === true, 'sounds still play without a convolver'); }
{ const shape = r => { const Ctx = fakeCtx(), s = create({ AudioCtx: Ctx, settings: () => on, random: () => r }); s.unlock();
    const before = Ctx.nodes.length; s.play('card'); return Ctx.nodes.slice(before).map(n => n.type || '').join(','); };
  ok(new Set([0, 0.3, 0.6, 0.9].map(shape)).size >= 3, 'a played card picks one of several sounds at random'); }
{ const Ctx = fakeCtx(), s = create({ AudioCtx: Ctx, settings: () => on }); s.unlock();
  const before = Ctx.nodes.length; s.play('shuffle');
  const last = Math.max(...Ctx.nodes.slice(before).filter(n => 'end' in n).map(n => n.end));
  ok(last - 1 > 2, 'the new deal sound is a riffle followed by the deal'); }
ok(Array.isArray(GESTURES) && ['pointerup', 'touchend', 'click', 'keydown'].every(e => GESTURES.includes(e)), 'unlocks on the events phones count as a gesture');
console.log(fails ? `${fails} failed` : 'sound: all passed');
process.exit(fails ? 1 : 0);
