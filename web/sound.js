// Short sound effects built in code with Web Audio: no files, nothing fetched. The sound and volume come from
// AppSettings. Browsers allow sound only after a user gesture, so the context starts on the first tap or key.
// Also loaded by the Node tests with a fake AudioContext.
(function (root) {
  const NAMES = ['shuffle', 'card', 'knock', 'turn', 'trick', 'handEnd', 'win', 'lose', 'draw'];
  function create({ AudioCtx, settings }) {
    let ctx = null, master = null, noise = null, deals = 0, lastTurn = '';
    const unlock = () => {
      if (!AudioCtx) return;
      try {
        if (!ctx) { ctx = new AudioCtx(); master = ctx.createGain(); master.connect(ctx.destination); }
        if (ctx.state !== 'running' && ctx.resume) ctx.resume().catch(() => {});
      } catch (e) { ctx = null; master = null; }
    };
    // Half a second of white noise, made once from a fixed seed.
    const noiseBuf = () => {
      if (noise) return noise;
      const n = Math.floor(ctx.sampleRate / 2);
      noise = ctx.createBuffer(1, n, ctx.sampleRate);
      const d = noise.getChannelData(0);
      let x = 12345;
      for (let i = 0; i < n; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; d[i] = x / 2147483648 - 1; }
      return noise;
    };
    const envelope = (g, t0, peak, dur, attack) => {
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    };
    // One oscillator note, optionally gliding to freqEnd.
    const tone = (t0, freq, dur, peak, type, freqEnd) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t0);
      if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, t0 + dur);
      envelope(g, t0, peak, dur, 0.01);
      o.connect(g); g.connect(master);
      o.onended = () => { o.disconnect(); g.disconnect(); };
      o.start(t0); o.stop(t0 + dur + 0.02);
    };
    // A filtered burst of noise: card snaps, riffles and brushes.
    const burst = (t0, dur, peak, type, freq, q) => {
      const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
      s.buffer = noiseBuf();
      f.type = type; f.frequency.setValueAtTime(freq, t0); f.Q.setValueAtTime(q, t0);
      envelope(g, t0, peak, dur, 0.004);
      s.connect(f); f.connect(g); g.connect(master);
      s.onended = () => { s.disconnect(); f.disconnect(); g.disconnect(); };
      s.start(t0); s.stop(t0 + dur + 0.02);
    };
    const RECIPES = {
      shuffle: t => { for (let i = 0; i < 12; i++) burst(t + i * 0.048 + (i % 3) * 0.006, 0.035, 0.45, 'bandpass', 2400 + (i % 4) * 350, 1.2); },
      card: t => burst(t, 0.07, 0.8, 'bandpass', 1800, 0.9),
      knock: t => { tone(t, 150, 0.09, 0.9, 'sine', 90); tone(t + 0.15, 150, 0.09, 0.9, 'sine', 90); },
      turn: t => { tone(t, 784, 0.2, 0.22, 'sine'); tone(t + 0.13, 1047, 0.3, 0.22, 'sine'); },
      trick: t => burst(t, 0.22, 0.35, 'lowpass', 1300, 0.7),
      handEnd: t => tone(t, 392, 0.5, 0.3, 'triangle'),
      win: t => [523, 659, 784].forEach((f, i) => tone(t + i * 0.13, f, 0.32, 0.28, 'triangle')),
      lose: t => [494, 415, 330].forEach((f, i) => tone(t + i * 0.15, f, 0.36, 0.28, 'triangle')),
      draw: t => [523, 523, 523].forEach((f, i) => tone(t + i * 0.14, f, 0.25, 0.24, 'triangle')),
    };
    const play = name => {
      // A suspended context keeps its clock still, so anything scheduled now would all play at once on resume.
      if (!ctx || !master || ctx.state !== 'running' || !Object.hasOwn(RECIPES, name)) return false;
      const st = settings() || {};
      if (!st.sound || !(st.volume > 0)) return false;
      try {
        master.gain.setValueAtTime(st.volume, ctx.currentTime);
        RECIPES[name](ctx.currentTime + 0.01);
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
