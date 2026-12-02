// Sound lab: candidate recipes for web/sound.js, side by side. Not shipped.
let ctx, master, bus, wetGain, noise;
const $ = id => document.getElementById(id);
const opt = { jitter: true };

function setup() {
  if (ctx) { if (ctx.state !== 'running') ctx.resume(); return; }
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  master = ctx.createGain(); master.connect(ctx.destination);
  bus = ctx.createGain(); bus.connect(master);
  // A small room: decaying noise as the impulse response.
  const conv = ctx.createConvolver(), len = Math.floor(ctx.sampleRate * 0.45);
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
  }
  conv.buffer = ir;
  wetGain = ctx.createGain();
  bus.connect(conv); conv.connect(wetGain); wetGain.connect(master);
  const n = ctx.sampleRate * 2;
  noise = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = noise.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  applyGlobals();
}
function applyGlobals() {
  if (!ctx) return;
  master.gain.value = +$('vol').value;
  wetGain.gain.value = +$('wet').value;
  opt.jitter = $('jit').checked;
}

// Random spread around 1 (or 0 for time), only when "Vary each play" is on.
const vary = pct => opt.jitter ? 1 + (Math.random() * 2 - 1) * pct : 1;
const rnd = (a, b) => a + Math.random() * (b - a);

function env(g, t, peak, attack, decay) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
}
// Sine or other oscillator partial with an exponential decay.
function osc(t, f, peak, attack, decay, type, fEnd) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type || 'sine';
  o.frequency.setValueAtTime(f, t);
  if (fEnd) o.frequency.exponentialRampToValueAtTime(fEnd, t + attack + decay);
  env(g, t, peak, attack, decay);
  o.connect(g); g.connect(bus);
  o.start(t); o.stop(t + attack + decay + 0.05);
}
// Filtered noise. f may be [from, to] for a sweep.
function nz(t, peak, attack, decay, type, f, q) {
  const s = ctx.createBufferSource(), fl = ctx.createBiquadFilter(), g = ctx.createGain();
  s.buffer = noise;
  fl.type = type; fl.Q.value = q;
  const [f0, f1] = Array.isArray(f) ? f : [f, f];
  fl.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) fl.frequency.exponentialRampToValueAtTime(f1, t + attack + decay);
  env(g, t, peak, attack, decay);
  s.connect(fl); fl.connect(g); g.connect(bus);
  s.start(t, Math.random() * 1.5); s.stop(t + attack + decay + 0.05);
}
// Two filters in a row: highpass then lowpass, for papery bands.
function band(t, peak, attack, decay, lo, hi) {
  const s = ctx.createBufferSource(), a = ctx.createBiquadFilter(), b = ctx.createBiquadFilter(), g = ctx.createGain();
  s.buffer = noise;
  a.type = 'highpass'; a.frequency.value = lo; a.Q.value = 0.7;
  b.type = 'lowpass'; b.frequency.value = hi; b.Q.value = 0.7;
  env(g, t, peak, attack, decay);
  s.connect(a); a.connect(b); b.connect(g); g.connect(bus);
  s.start(t, Math.random() * 1.5); s.stop(t + attack + decay + 0.05);
}

// Instruments for notes, used by the turn chime and the end phrases.
const INST = {
  triangle: (t, f, v, len) => osc(t, f, 0.28 * v, 0.01, len || 0.32, 'triangle'),
  marimba: (t, f, v, len) => {
    osc(t, f, 0.32 * v, 0.004, len || 0.45);
    osc(t, f * 3.93, 0.08 * v, 0.002, 0.07);
    osc(t, f * 9.2, 0.02 * v, 0.001, 0.025);
    nz(t, 0.05 * v, 0.001, 0.012, 'bandpass', f * 4, 1);
  },
  bell: (t, f, v, len) => {
    // Two-operator FM with a decaying index: bright attack, soft tail.
    const c = ctx.createOscillator(), m = ctx.createOscillator(), mg = ctx.createGain(), g = ctx.createGain();
    const d = len || 0.9;
    c.frequency.value = f; m.frequency.value = f * 1.4;
    mg.gain.setValueAtTime(f * 1.6, t); mg.gain.exponentialRampToValueAtTime(f * 0.05, t + d * 0.6);
    m.connect(mg); mg.connect(c.frequency);
    env(g, t, 0.2 * v, 0.003, d);
    c.connect(g); g.connect(bus);
    c.start(t); m.start(t); c.stop(t + d + 0.05); m.stop(t + d + 0.05);
  },
  kalimba: (t, f, v, len) => {
    osc(t, f, 0.3 * v, 0.002, len || 0.6);
    osc(t, f * 5.4, 0.05 * v, 0.001, 0.05);
    nz(t, 0.04 * v, 0.001, 0.008, 'highpass', 3000, 0.7);
  },
};

// Card noises shared by several recipes.
const snap = (t, v) => { band(t, 0.55 * v * vary(0.15), 0.001, 0.035 * vary(0.2), 1800 * vary(0.1), 7000); };
const thud = (t, v) => { osc(t, 150 * vary(0.08), 0.35 * v, 0.002, 0.06, 'sine', 80); nz(t, 0.25 * v, 0.002, 0.04, 'lowpass', 500, 0.7); };
const slide = (t, v, len) => { nz(t, 0.18 * v, len * 0.6, len * 0.4, 'bandpass', [1200, 3200], 0.8); };

// Returns when the riffle's last tap ends, so the deal can follow it.
function riffle(t) {
  const n = 44; let at = t;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    at += 0.026 - 0.014 * p + rnd(-0.002, 0.002);
    band(at, (0.18 + 0.2 * Math.sin(Math.PI * p)) * vary(0.3), 0.001, 0.012, 2500 * vary(0.2), 9000);
  }
  nz(t, 0.12, 0.35, 0.4, 'bandpass', [1500, 3500], 0.6);
  thud(at + 0.12, 0.8); thud(at + 0.22, 0.6);
  return at + 0.22;
}
function overhand(t) {
  for (let i = 0; i < 5; i++) { const at = t + i * 0.17 + rnd(0, 0.02); slide(at, 1.3, 0.09); thud(at + 0.08, 0.5); }
}
const CARD_MIX = ['F', 'G', 'I', 'J'];

const SOUNDS = {
  card: [
    { id: 'R', name: 'Random mix', desc: 'your pick: F, G, I or J at random', play: t => { const id = CARD_MIX[Math.floor(Math.random() * 4)]; SOUNDS.card.find(v => v.id === id).play(t); } },
    { id: 'B', name: 'Card on felt', desc: 'the one you liked: slide, snap, thud', play: t => { slide(t, 1, 0.05); snap(t + 0.045, 1); thud(t + 0.045, 0.8); } },
    { id: 'E', name: 'Felt, softer', desc: 'no slide, duller snap, deeper thud', play: t => {
      band(t, 0.4 * vary(0.15), 0.001, 0.04 * vary(0.2), 800 * vary(0.1), 4000); thud(t, 0.9);
    } },
    { id: 'F', name: 'Felt, longer slide', desc: 'card pushed across, then laid down', play: t => {
      nz(t, 0.14 * vary(0.2), 0.06, 0.05, 'bandpass', [700, 1800], 0.7);
      band(t + 0.1, 0.4 * vary(0.15), 0.001, 0.035, 1200, 5000); thud(t + 0.1, 0.7);
    } },
    { id: 'G', name: 'Dropped from the hand', desc: 'a breath of air, then it lands', play: t => {
      nz(t, 0.07 * vary(0.2), 0.05, 0.02, 'highpass', 3500, 0.7);
      band(t + 0.065, 0.45 * vary(0.15), 0.001, 0.03, 1000, 5000); thud(t + 0.065, 0.75);
    } },
    { id: 'H', name: 'Felt with settle', desc: 'lands, then the edge settles', play: t => {
      slide(t, 0.8, 0.04); snap(t + 0.035, 0.9); thud(t + 0.035, 0.8);
      band(t + 0.075 * vary(0.15), 0.12, 0.001, 0.012, 2000, 7000);
      band(t + 0.1 * vary(0.15), 0.06, 0.001, 0.01, 2500, 7000);
    } },
    { id: 'I', name: 'Thick card stock', desc: 'heavier card, fuller body', play: t => {
      slide(t, 0.8, 0.045); band(t + 0.04, 0.5 * vary(0.15), 0.001, 0.06 * vary(0.15), 500, 2600);
      osc(t + 0.04, 120 * vary(0.08), 0.45, 0.002, 0.08, 'sine', 70);
    } },
    { id: 'J', name: 'Firm slap', desc: 'played with intent, brighter', play: t => {
      slide(t, 0.7, 0.03); band(t + 0.025, 0.75 * vary(0.15), 0.0005, 0.028, 1500, 9000); thud(t + 0.025, 0.9);
    } },
    { id: 'K', name: 'Felt, quiet', desc: 'the liked one at half strength, for many plays', play: t => { slide(t, 0.6, 0.05); snap(t + 0.045, 0.55); thud(t + 0.045, 0.5); } },
  ],
  shuffle: [
    { id: 'A', name: 'Now', desc: '12 bandpass bursts', play: t => { for (let i = 0; i < 12; i++) nz(t + i * 0.048 + (i % 3) * 0.006, 0.45, 0.004, 0.031, 'bandpass', 2400 + (i % 4) * 350, 1.2); } },
    { id: 'D', name: 'Riffle, then deal', desc: 'your pick: B followed by C', play: t => overhand(riffle(t) + 0.3) },
    { id: 'B', name: 'Riffle', desc: 'many fast flicks speeding up, then the deck squared', play: t => { riffle(t); } },
    { id: 'C', name: 'Overhand', desc: 'five packets slid off the top', play: t => { overhand(t); } },
  ],
  knock: [
    { id: 'A', name: 'Now', desc: 'two sine drops', play: t => { osc(t, 150, 0.9, 0.01, 0.08, 'sine', 90); osc(t + 0.15, 150, 0.9, 0.01, 0.08, 'sine', 90); } },
    { id: 'B', name: 'Knuckle on wood', desc: 'two knocks on a table', play: t => {
      const hit = (at, v) => {
        const p = vary(0.04);
        [[210, 1, 0.09], [470, 0.5, 0.05], [980, 0.28, 0.03], [1650, 0.14, 0.018]].forEach(([f, g, d]) => osc(at, f * p, 0.6 * g * v, 0.001, d));
        nz(at, 0.3 * v, 0.001, 0.006, 'highpass', 2000, 0.7);
      };
      hit(t, 1); hit(t + 0.13 * vary(0.08), 0.75);
    } },
    { id: 'C', name: 'Tap on felt', desc: 'two muffled taps', play: t => { thud(t, 1.2); thud(t + 0.14, 0.9); } },
  ],
  trick: [
    { id: 'A', name: 'Now', desc: 'one lowpass brush', play: t => nz(t, 0.35, 0.004, 0.216, 'lowpass', 1300, 0.7) },
    { id: 'B', name: 'Gather', desc: 'cards swept together, then stacked', play: t => {
      nz(t, 0.22 * vary(0.15), 0.1, 0.12, 'bandpass', [900, 2600], 0.7);
      for (let i = 0; i < 3; i++) { const at = t + 0.18 + i * 0.035 * vary(0.2); band(at, 0.2, 0.001, 0.02, 1500, 5000); thud(at, 0.35); }
    } },
    { id: 'C', name: 'Swipe', desc: 'one quick slide off the table', play: t => nz(t, 0.25 * vary(0.15), 0.07, 0.11, 'bandpass', [1400, 4000], 0.9) },
  ],
  turn: [
    // Gentle ones: slow attacks, low volume, rounder tones.
    { id: 'F', name: 'Soft swell', desc: 'a quiet chord that fades in and out', play: t => {
      osc(t, 523, 0.1, 0.08, 0.6); osc(t, 659, 0.06, 0.1, 0.55); osc(t, 784, 0.05, 0.12, 0.5);
    } },
    { id: 'G', name: 'Two soft notes', desc: 'rising, rounded, slow start', play: t => {
      osc(t, 587, 0.11, 0.03, 0.45); osc(t + 0.16, 784, 0.11, 0.03, 0.6);
    } },
    { id: 'H', name: 'Low bell', desc: 'one deep, quiet bell', play: t => INST.bell(t, 523, 0.45, 1.1) },
    { id: 'I', name: 'Low marimba', desc: 'one warm wooden note', play: t => INST.marimba(t, 392, 0.55, 0.6) },
    { id: 'J', name: 'Water drop', desc: 'a soft rising blip', play: t => osc(t, 520, 0.12, 0.02, 0.18, 'sine', 900) },
    { id: 'K', name: 'Breath', desc: 'no note at all, a soft airy hush', play: t => nz(t, 0.08, 0.12, 0.25, 'bandpass', [600, 1200], 0.8) },
  ],
};
// The end phrases: same notes, the instrument is the variant.
const PHRASES = {
  handEnd: { notes: [392], gap: 0, len: 0.5 },
  win: { notes: [523, 659, 784, 1047], gap: 0.11 },
  lose: { notes: [494, 415, 330], gap: 0.16, len: 0.45 },
  draw: { notes: [523, 587, 523], gap: 0.14 },
};
for (const [name, p] of Object.entries(PHRASES)) {
  SOUNDS[name] = Object.keys(INST).map((inst, i) => ({
    id: 'ABCD'[i], name: inst[0].toUpperCase() + inst.slice(1), desc: i === 0 ? 'now (new notes for win and draw)' : '',
    play: t => p.notes.forEach((f, k) => INST[inst](t + k * p.gap, f, k === p.notes.length - 1 ? 1 : 0.85, p.len)),
  }));
}

const picked = {};
for (const k of Object.keys(SOUNDS)) picked[k] = SOUNDS[k][0].id;
Object.assign(picked, { card: 'R', shuffle: 'D', knock: 'B', trick: 'C', handEnd: 'C', win: 'C', lose: 'C', draw: 'C' });
const LABEL = { card: 'Card played', shuffle: 'New deal', knock: 'Pass (Trex layout)', trick: 'Trick taken', turn: 'Your turn', handEnd: 'Hand over', win: 'Game won', lose: 'Game lost', draw: 'Game drawn' };

function play(name, id, at) {
  setup();
  const v = SOUNDS[name].find(x => x.id === (id || picked[name]));
  v.play((at || ctx.currentTime) + 0.02 + (opt.jitter ? rnd(0, 0.006) : 0));
}

function render() {
  const rows = $('rows'); rows.textContent = '';
  for (const [name, vars] of Object.entries(SOUNDS)) {
    const row = document.createElement('div'); row.className = 'row';
    const h = document.createElement('h2'); h.textContent = LABEL[name];
    const rep = document.createElement('button'); rep.textContent = '×5';
    rep.addEventListener('click', () => { setup(); const gap = name === 'shuffle' ? 3 : name === 'card' ? 0.45 : 1; for (let i = 0; i < 5; i++) play(name, null, ctx.currentTime + i * gap); });
    h.append(rep); row.append(h);
    const box = document.createElement('div'); box.className = 'vars';
    for (const v of vars) {
      const b = document.createElement('button'); b.className = 'v' + (picked[name] === v.id ? ' on' : '');
      b.textContent = v.id + ' · ' + v.name;
      if (v.desc) { const s = document.createElement('small'); s.textContent = v.desc; b.append(s); }
      b.addEventListener('click', () => { picked[name] = v.id; play(name, v.id); render(); });
      box.append(b);
    }
    row.append(box); rows.append(row);
  }
  $('picked').textContent = Object.entries(picked).map(([k, v]) => k + ': ' + v).join('\n') +
    '\nroom: ' + $('wet').value + ', vary: ' + ($('jit').checked ? 'on' : 'off');
}

$('demo').addEventListener('click', () => {
  setup();
  let t = ctx.currentTime + 0.05;
  const at = (name, dt) => { play(name, null, t); t += dt; };
  at('shuffle', 2.9); at('turn', 0.9);
  for (let trick = 0; trick < 2; trick++) { for (let i = 0; i < 4; i++) at('card', 0.55); t += 0.3; at('trick', 0.9); }
  at('knock', 0.8); at('handEnd', 1.2); at('win', 0);
});
for (const id of ['vol', 'wet', 'jit']) $(id).addEventListener('input', () => { applyGlobals(); render(); });
render();
