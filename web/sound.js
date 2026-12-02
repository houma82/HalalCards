// Short sound effects built in code with Web Audio: no files, nothing fetched. The sound and volume come from
// AppSettings. Browsers allow sound only after a user gesture, so the context starts on the first tap or key.
// Also loaded by the Node tests with a fake AudioContext.
(function (root) {
  const NAMES = ['shuffle', 'card', 'knock', 'turn', 'trick', 'handEnd', 'win', 'lose', 'draw'];
  function create({ AudioCtx, settings, random }) {
    const rand = random || Math.random;
    let ctx = null, master = null, bus = null, noise = null, deals = 0, lastTurn = '';
    // Fills a buffer with seeded noise; shape(i) scales each sample.
    const fill = (d, seed, shape) => {
      let x = seed;
      for (let i = 0; i < d.length; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; d[i] = (x / 2147483648 - 1) * shape(i); }
    };
    // A small room: sounds go to bus, which feeds the speakers dry and through a short reverb.
    const room = () => {
      bus = ctx.createGain(); bus.connect(master);
      if (!ctx.createConvolver) return;
      const conv = ctx.createConvolver(), wet = ctx.createGain(), n = Math.floor(ctx.sampleRate * 0.45);
      const ir = ctx.createBuffer(2, n, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) fill(ir.getChannelData(ch), 777 + ch, i => Math.pow(1 - i / n, 3.2));
      conv.buffer = ir; wet.gain.value = 0.4;
      bus.connect(conv); conv.connect(wet); wet.connect(master);
    };
    const unlock = () => {
      if (!AudioCtx) return;
      try {
        if (!ctx) { ctx = new AudioCtx(); master = ctx.createGain(); master.connect(ctx.destination); room(); }
        if (ctx.state !== 'running' && ctx.resume) ctx.resume().catch(() => {});
      } catch (e) { ctx = null; master = null; }
    };
    // Two seconds of white noise, made once; each sound starts at a random place in it.
    const noiseBuf = () => {
      if (noise) return noise;
      noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      fill(noise.getChannelData(0), 12345, () => 1);
      return noise;
    };
    // Small random changes on every play, so repeated sounds do not grate.
    const vary = pct => 1 + (rand() * 2 - 1) * pct;
    const env = (g, t, peak, attack, decay) => {
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    };
    // Starts the sources and disconnects every node once they have all ended.
    const run = (srcs, nodes, t, end) => {
      let left = srcs.length;
      for (const s of srcs) {
        s.onended = () => { if (--left <= 0) nodes.forEach(n => n.disconnect()); };
        s.start(t); s.stop(end);
      }
    };
    const osc = (t, f, peak, attack, decay, fEnd) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.setValueAtTime(f, t);
      if (fEnd) o.frequency.exponentialRampToValueAtTime(fEnd, t + attack + decay);
      env(g, t, peak, attack, decay);
      o.connect(g); g.connect(bus);
      run([o], [o, g], t, t + attack + decay + 0.05);
    };
    // Filtered noise; f may be [from, to] for a sweep. A second filter type makes a band.
    const nz = (t, peak, attack, decay, type, f, q, type2, f2) => {
      const s = ctx.createBufferSource(), fl = ctx.createBiquadFilter(), g = ctx.createGain(), nodes = [s, fl, g];
      s.buffer = noiseBuf();
      fl.type = type; fl.Q.setValueAtTime(q, t);
      const [f0, f1] = Array.isArray(f) ? f : [f, f];
      fl.frequency.setValueAtTime(f0, t);
      if (f1 !== f0) fl.frequency.exponentialRampToValueAtTime(f1, t + attack + decay);
      let last = fl;
      if (type2) {
        const fl2 = ctx.createBiquadFilter();
        fl2.type = type2; fl2.frequency.setValueAtTime(f2, t); fl2.Q.setValueAtTime(0.7, t);
        fl.connect(fl2); last = fl2; nodes.push(fl2);
      }
      env(g, t, peak, attack, decay);
      s.connect(fl); last.connect(g); g.connect(bus);
      s.onended = () => nodes.forEach(n => n.disconnect());
      s.start(t, rand() * 1.5); s.stop(t + attack + decay + 0.05);
    };
    // Papery noise between lo and hi.
    const band = (t, peak, attack, decay, lo, hi) => nz(t, peak, attack, decay, 'highpass', lo, 0.7, 'lowpass', hi);
    const thud = (t, v) => { osc(t, 150 * vary(0.08), 0.35 * v, 0.002, 0.06, 80); nz(t, 0.25 * v, 0.002, 0.04, 'lowpass', 500, 0.7); };
    const slide = (t, v, len) => nz(t, 0.18 * v, len * 0.6, len * 0.4, 'bandpass', [1200, 3200], 0.8);
    // A soft bell: one oscillator bending another's pitch, the bend fading for a bright start and a soft tail.
    const bell = (t, f, v, len) => {
      const c = ctx.createOscillator(), m = ctx.createOscillator(), mg = ctx.createGain(), g = ctx.createGain();
      c.frequency.setValueAtTime(f, t); m.frequency.setValueAtTime(f * 1.4, t);
      mg.gain.setValueAtTime(f * 1.6, t); mg.gain.exponentialRampToValueAtTime(f * 0.05, t + len * 0.6);
      env(g, t, 0.2 * v, 0.003, len);
      m.connect(mg); mg.connect(c.frequency); c.connect(g); g.connect(bus);
      run([c, m], [c, m, mg, g], t, t + len + 0.05);
    };
    const phrase = (t, notes, gap, len) => notes.forEach((f, k) => bell(t + k * gap, f, k === notes.length - 1 ? 1 : 0.85, len));
    const CARDS = [
      t => { nz(t, 0.14 * vary(0.2), 0.06, 0.05, 'bandpass', [700, 1800], 0.7); band(t + 0.1, 0.4 * vary(0.15), 0.001, 0.035, 1200, 5000); thud(t + 0.1, 0.7); },
      t => { nz(t, 0.07 * vary(0.2), 0.05, 0.02, 'highpass', 3500, 0.7); band(t + 0.065, 0.45 * vary(0.15), 0.001, 0.03, 1000, 5000); thud(t + 0.065, 0.75); },
      t => { slide(t, 0.8, 0.045); band(t + 0.04, 0.5 * vary(0.15), 0.001, 0.06 * vary(0.15), 500, 2600); osc(t + 0.04, 120 * vary(0.08), 0.45, 0.002, 0.08, 70); },
      t => { slide(t, 0.7, 0.03); band(t + 0.025, 0.75 * vary(0.15), 0.0005, 0.028, 1500, 9000); thud(t + 0.025, 0.9); },
    ];
    // A riffle speeding up, the deck squared, then packets dealt off the top.
    const shuffle = t => {
      let at = t;
      for (let i = 0; i < 44; i++) {
        const p = i / 44;
        at += 0.026 - 0.014 * p + (rand() * 2 - 1) * 0.002;
        band(at, (0.18 + 0.2 * Math.sin(Math.PI * p)) * vary(0.3), 0.001, 0.012, 2500 * vary(0.2), 9000);
      }
      nz(t, 0.12, 0.35, 0.4, 'bandpass', [1500, 3500], 0.6);
      thud(at + 0.12, 0.8); thud(at + 0.22, 0.6);
      at += 0.52;
      for (let i = 0; i < 5; i++) { const p = at + i * 0.17 + rand() * 0.02; slide(p, 1.3, 0.09); thud(p + 0.08, 0.5); }
    };
    const RECIPES = {
      shuffle,
      card: t => CARDS[Math.min(CARDS.length - 1, Math.floor(rand() * CARDS.length))](t),
      // Two knocks on a wooden table: a few damped wood tones and a click.
      knock: t => [[t, 1], [t + 0.13 * vary(0.08), 0.75]].forEach(([at, v]) => {
        const p = vary(0.04);
        [[210, 1, 0.09], [470, 0.5, 0.05], [980, 0.28, 0.03], [1650, 0.14, 0.018]].forEach(([f, g, d]) => osc(at, f * p, 0.6 * g * v, 0.001, d));
        nz(at, 0.3 * v, 0.001, 0.006, 'highpass', 2000, 0.7);
      }),
      trick: t => nz(t, 0.25 * vary(0.15), 0.07, 0.11, 'bandpass', [1400, 4000], 0.9),
      // A quiet chord that fades in and out.
      turn: t => { osc(t, 523, 0.1, 0.08, 0.6); osc(t, 659, 0.06, 0.1, 0.55); osc(t, 784, 0.05, 0.12, 0.5); },
      handEnd: t => bell(t, 392, 1, 0.5),
      win: t => phrase(t, [523, 659, 784, 1047], 0.11, 0.9),
      lose: t => phrase(t, [494, 415, 330], 0.16, 0.45),
      draw: t => phrase(t, [523, 587, 523], 0.14, 0.9),
    };
    const play = name => {
      // A suspended context keeps its clock still, so anything scheduled now would all play at once on resume.
      if (!ctx || !master || ctx.state !== 'running' || !Object.hasOwn(RECIPES, name)) return false;
      const st = settings() || {};
      if (!st.sound || !(st.volume > 0)) return false;
      try {
        master.gain.setValueAtTime(st.volume, ctx.currentTime);
        RECIPES[name](ctx.currentTime + 0.01 + rand() * 0.006);
        return true;
      } catch (e) { return false; }
    };
    return {
      unlock, play,
      newDeal(quiet) { deals++; lastTurn = ''; if (!quiet) play('shuffle'); },
      turn(pos) { const k = deals + ':' + pos; if (k === lastTurn) return false; lastTurn = k; return play('turn'); },
      end(result) { return play(result === null || result === undefined ? 'handEnd' : ['win', 'lose', 'draw'].includes(result) ? result : ''); },
    };
  }
  // Phones count only some events as a gesture that may start audio (a touch pointerdown is not one).
  const GESTURES = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'];
  if (typeof module !== 'undefined' && module.exports) module.exports = { create, NAMES, GESTURES };
  else {
    const s = create({ AudioCtx: root.AudioContext || root.webkitAudioContext, settings: () => (root.AppSettings ? root.AppSettings.get() : null) });
    for (const ev of GESTURES) root.document.addEventListener(ev, s.unlock, true);
    root.Sound = Object.assign(s, { create, NAMES });
  }
})(typeof window !== 'undefined' ? window : globalThis);
