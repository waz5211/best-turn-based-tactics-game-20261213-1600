// Bannerfall Tactics — synthesized sound effects (WebAudio, no audio files).
// Every effect is a few oscillators / filtered noise bursts shaped by envelopes.

'use strict';

const Sfx = (() => {
  let ctx = null;
  let muted = false;
  let unlocked = false; // no AudioContext before a user gesture

  function ensure() {
    if (!unlocked) return null;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function tone(freq, dur, type, vol, slideTo, delay) {
    if (muted) return;
    const ac = ensure(); if (!ac) return;
    const t0 = ac.currentTime + (delay || 0);
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), t0 + dur);
    gain.gain.setValueAtTime(vol || 0.12, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(ac.destination);
    osc.start(t0); osc.stop(t0 + dur + 0.02);
  }

  function noise(dur, vol, filterFreq, delay) {
    if (muted) return;
    const ac = ensure(); if (!ac) return;
    const t0 = ac.currentTime + (delay || 0);
    const len = Math.max(1, Math.floor(ac.sampleRate * dur));
    const buffer = ac.createBuffer(1, len, ac.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ac.createBufferSource(); src.buffer = buffer;
    const filter = ac.createBiquadFilter();
    filter.type = 'bandpass'; filter.frequency.value = filterFreq || 1200; filter.Q.value = 0.8;
    const gain = ac.createGain();
    gain.gain.setValueAtTime(vol || 0.15, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter).connect(gain).connect(ac.destination);
    src.start(t0);
  }

  return {
    get muted() { return muted; },
    toggle() { unlocked = true; muted = !muted; if (!muted) tone(660, 0.08, 'sine', 0.08); return muted; },
    unlock() { unlocked = true; ensure(); },
    select() { tone(740, 0.06, 'triangle', 0.07); },
    cursor() { tone(520, 0.03, 'triangle', 0.03); },
    step() { noise(0.05, 0.05, 500); },
    sword() { noise(0.14, 0.16, 2600); tone(190, 0.12, 'square', 0.05, 90); },
    bow() { noise(0.1, 0.1, 3400); tone(880, 0.09, 'sine', 0.05, 420); },
    magic() { tone(320, 0.28, 'sawtooth', 0.06, 980); noise(0.22, 0.08, 900); },
    heal() { tone(523, 0.16, 'sine', 0.09); tone(659, 0.16, 'sine', 0.09, null, 0.09); tone(784, 0.24, 'sine', 0.09, null, 0.18); },
    hit() { noise(0.12, 0.2, 800); tone(140, 0.14, 'square', 0.08, 70); },
    crit() { noise(0.2, 0.24, 1800); tone(1100, 0.18, 'square', 0.07, 300); },
    miss() { noise(0.12, 0.07, 3000); },
    death() { tone(220, 0.4, 'triangle', 0.12, 55); noise(0.3, 0.1, 400); },
    level() { [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.16, 'triangle', 0.1, null, i * 0.09)); },
    turn() { tone(440, 0.09, 'triangle', 0.07); tone(587, 0.12, 'triangle', 0.07, null, 0.08); },
    victory() { [392, 523, 659, 784, 659, 784, 1046].forEach((f, i) => tone(f, 0.24, 'triangle', 0.11, null, i * 0.14)); },
    defeat() { [392, 370, 349, 311].forEach((f, i) => tone(f, 0.34, 'triangle', 0.11, null, i * 0.2)); },
  };
})();
