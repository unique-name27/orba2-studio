// Pads: the built-in drum sounds, made from formulas (no file is read). Used when the PC has no Artiphon
// library (no factory drum samples to start from) and offered in the sound list as "Built-in".
// Pure: no DOM, no Web Audio, no clock, and a fixed random seed, so every call gives the same samples.
const RATE = 48000;

/** A small seeded random generator (mulberry32): the same noise on every run. */
function noise(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}
const len = s => Math.round(s * RATE);
/** A one-pole high-pass filter, in place. */
function highpass(x, hz) {
  const rc = 1 / (2 * Math.PI * hz), dt = 1 / RATE, k = rc / (rc + dt);
  let py = 0, px = 0;
  for (let i = 0; i < x.length; i++) { const y = k * (py + x[i] - px); px = x[i]; py = y; x[i] = y; }
  return x;
}
/** A one-pole low-pass filter, in place. */
function lowpass(x, hz) {
  const k = 1 - Math.exp(-2 * Math.PI * hz / RATE);
  let y = 0;
  for (let i = 0; i < x.length; i++) { y += k * (x[i] - y); x[i] = y; }
  return x;
}
/** Scale to a peak of `peak`, with a 2 ms fade at the end (no click). */
function finish(x, peak = 0.9) {
  let p = 0;
  for (let i = 0; i < x.length; i++) p = Math.max(p, Math.abs(x[i]));
  const g = p > 0 ? peak / p : 1, fade = Math.min(x.length, len(0.002));
  for (let i = 0; i < x.length; i++) x[i] *= g * (i >= x.length - fade ? (x.length - i) / fade : 1);
  return x;
}
/** A sine whose pitch falls from f0 to f1 (time constant sweep s), decaying with time constant tau. */
function drop(seconds, f0, f1, sweep, tau) {
  const x = new Float32Array(len(seconds));
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE, f = f1 + (f0 - f1) * Math.exp(-t / sweep);
    ph += 2 * Math.PI * f / RATE;
    x[i] = Math.sin(ph) * Math.exp(-t / tau);
  }
  return x;
}
function noiseHit(seconds, tau, seed, { attack = 0 } = {}) {
  const r = noise(seed), x = new Float32Array(len(seconds)), a = len(attack);
  for (let i = 0; i < x.length; i++) x[i] = r() * Math.exp(-i / RATE / tau) * (a && i < a ? i / a : 1);
  return x;
}
const mix = (...parts) => {
  const n = Math.max(...parts.map(([x]) => x.length)), out = new Float32Array(n);
  for (const [x, g] of parts) for (let i = 0; i < x.length; i++) out[i] += x[i] * g;
  return out;
};
/** A metallic tone: square waves at inharmonic ratios. */
function metal(seconds, base, ratios, tau, hp) {
  const x = new Float32Array(len(seconds));
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    let s = 0;
    for (const r of ratios) s += Math.sign(Math.sin(2 * Math.PI * base * r * t));
    x[i] = s / ratios.length * Math.exp(-t / tau);
  }
  return highpass(x, hp);
}

const MAKERS = {
  kick: () => mix([drop(0.5, 160, 48, 0.035, 0.16), 1], [lowpass(noiseHit(0.01, 0.003, 11), 3000), 0.3]),
  snare: () => mix([drop(0.3, 230, 180, 0.02, 0.06), 0.6], [highpass(noiseHit(0.3, 0.07, 22), 1200), 0.9]),
  hat: () => highpass(noiseHit(0.12, 0.022, 33), 7000),
  openhat: () => highpass(noiseHit(0.6, 0.18, 44), 6500),
  htom: () => drop(0.45, 260, 180, 0.05, 0.14),
  ltom: () => drop(0.6, 150, 105, 0.06, 0.2),
  crash: () => mix([highpass(noiseHit(1.8, 0.6, 55), 4000), 1], [metal(1.8, 420, [1, 1.48, 1.93, 2.62], 0.5, 3000), 0.25]),
  shaker: () => highpass(lowpass(noiseHit(0.16, 0.035, 66, { attack: 0.012 }), 9000), 3500),
  clap: () => {
    const x = new Float32Array(len(0.35)), r = noise(77);
    for (let i = 0; i < x.length; i++) {
      const t = i / RATE, burst = [0, 0.011, 0.022].some(b => t >= b && t < b + 0.008) ? 1 : 0;
      x[i] = r() * (burst + (t >= 0.022 ? 0.8 * Math.exp(-(t - 0.022) / 0.08) : 0));
    }
    return highpass(lowpass(x, 5000), 800);
  },
  rim: () => mix([drop(0.08, 1700, 1600, 0.01, 0.012), 0.7], [highpass(noiseHit(0.08, 0.008, 88), 2000), 0.5]),
  cowbell: () => lowpass(metal(0.5, 540, [1, 1.48], 0.12, 400), 4000),
  ride: () => mix([metal(1.6, 380, [1, 1.34, 1.71, 2.27, 2.91], 0.7, 2500), 0.6], [highpass(noiseHit(1.6, 0.5, 99), 6000), 0.4]),
};

/** The built-in sounds, in list order: { id, name }. */
export const BUILTIN = Object.freeze([
  { id: 'kick', name: 'Kick' }, { id: 'snare', name: 'Snare' }, { id: 'hat', name: 'Closed hi-hat' },
  { id: 'openhat', name: 'Open hi-hat' }, { id: 'htom', name: 'High tom' }, { id: 'ltom', name: 'Low tom' },
  { id: 'crash', name: 'Crash cymbal' }, { id: 'shaker', name: 'Shaker' }, { id: 'clap', name: 'Clap' },
  { id: 'rim', name: 'Rim click' }, { id: 'cowbell', name: 'Cowbell' }, { id: 'ride', name: 'Ride cymbal' },
].map(Object.freeze));
export const BUILTIN_IDS = Object.freeze(BUILTIN.map(b => b.id));
/** The built-in set for pads 1-8, in the factory kit's order (kick, snare, closed hat, open hat, tom, tom, crash, shaker). */
export const BUILTIN_KIT = Object.freeze(['kick', 'snare', 'hat', 'openhat', 'htom', 'ltom', 'crash', 'shaker']);
const cache = new Map();
/** A built-in sound's samples (48 kHz mono, -1..1; the same array for every call: do not change it), or null. */
export function builtinSamples(id) {
  if (!Object.hasOwn(MAKERS, id)) return null;
  if (!cache.has(id)) cache.set(id, finish(MAKERS[id]()));
  return cache.get(id);
}
export const BUILTIN_RATE = RATE;
