'use strict';
// WebAudio synth: every sound is oscillators or one noise buffer, no files. The context is
// created lazily on the first user gesture, as browsers require.
const Sfx = (() => {
  let ctx = null, master = null, noise = null, muted = false;

  function unlock() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.32;
    master.connect(ctx.destination);
    noise = ctx.createBuffer(1, ctx.sampleRate * 0.25, ctx.sampleRate);
    const d = noise.getChannelData(0);
    let s = 12345;
    for (let i = 0; i < d.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; d[i] = (s / 0x3fffffff - 1) * 0.8; }
  }

  function beep(freq, dur, type, vol, glideTo, delay) {
    if (!ctx) return;
    const t0 = ctx.currentTime + (delay || 0);
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t0);
    if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol || 0.3, t0 + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(master);
    o.start(t0); o.stop(t0 + dur + 0.02);
  }

  function hiss(dur, vol, freq) {
    if (!ctx) return;
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = noise; f.type = 'bandpass'; f.frequency.value = freq || 900;
    g.gain.setValueAtTime(vol || 0.3, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    src.connect(f); f.connect(g); g.connect(master);
    src.start(); src.stop(ctx.currentTime + dur);
  }

  function chord(freqs, gap, dur, type, vol) { freqs.forEach((f, i) => beep(f, dur, type, vol, 0, i * gap)); }

  const bank = {
    flipper: () => { beep(180, 0.04, 'square', 0.12); hiss(0.03, 0.12, 2400); },
    bumper: () => beep(660, 0.09, 'sine', 0.3, 330),
    sling: () => beep(300, 0.07, 'triangle', 0.3, 200),
    target: () => beep(880, 0.06, 'sine', 0.22),
    rollover: () => beep(1170, 0.05, 'sine', 0.16),
    orbit: () => beep(400, 0.35, 'sine', 0.25, 900),
    ramp: () => { beep(400, 0.4, 'sine', 0.25, 900); beep(600, 0.4, 'triangle', 0.12, 1350, 0.08); },
    saucer: () => { beep(700, 0.3, 'sine', 0.25, 250); chord([262, 330, 392], 0, 0.5, 'triangle', 0.1); },
    eject: () => hiss(0.12, 0.25, 600),
    launch: () => { hiss(0.18, 0.3, 500); beep(140, 0.15, 'triangle', 0.2, 320); },
    nudge: () => hiss(0.06, 0.4, 300),
    tilt: () => beep(110, 0.6, 'sawtooth', 0.18, 80),
    drain: () => beep(120, 0.4, 'sawtooth', 0.15, 60),
    save: () => chord([523, 659], 0.08, 0.15, 'sine', 0.2),
    lit: () => chord([440, 554, 659], 0.07, 0.2, 'sine', 0.18),
    mult: () => chord([392, 494, 587, 784], 0.06, 0.18, 'triangle', 0.18),
    skill: () => chord([1047, 1319, 1568], 0.05, 0.25, 'sine', 0.2),
    multiball: () => chord([523, 659, 784, 1047], 0.12, 0.3, 'triangle', 0.22),
    jackpot: () => { chord([523, 659, 784, 1047, 1319], 0.07, 0.35, 'triangle', 0.22); hiss(0.3, 0.2, 3000); },
    extra: () => chord([784, 988, 1175], 0.12, 0.3, 'square', 0.12),
    start: () => chord([262, 392, 523], 0.09, 0.25, 'triangle', 0.18),
    gameover: () => chord([392, 311, 262, 196], 0.22, 0.6, 'triangle', 0.16),
    highscore: () => chord([523, 659, 784, 1047, 784, 1047], 0.1, 0.3, 'triangle', 0.2),
  };

  function play(name) { if (ctx && !muted && bank[name]) bank[name](); }

  function toggleMute() {
    muted = !muted;
    if (master) master.gain.value = muted ? 0 : 0.32;
    return muted;
  }

  return { unlock, play, toggleMute, get muted() { return muted; } };
})();
