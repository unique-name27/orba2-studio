// Starter sounds for the Add sound screen (redesign spec §5.4) and the simulated file list used with
// --mock (§5.6). Pure: no imports, no DOM, no Node APIs, no logging, no clock and no Math.random, so
// every call gives the same bytes on every run and the module loads in the renderer and in node tests.
// Each sound is a canonical 44-byte mono 16-bit 48 kHz WAV (what checkWavCanonical accepts), made from
// a formula: nothing is read from disk.

const RATE = 48000;

/** A canonical 44-byte mono 16-bit WAV of a decaying sawtooth (the screenshot hook's test sound). */
export function sawWav(hz = 55, seconds = 2, rate = 48000) {
  const n = Math.round(seconds * rate);
  const out = new Uint8Array(44 + 2 * n);
  const v = new DataView(out.buffer);
  const tag = (o, s) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + 2 * n, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, 2 * n, true);
  for (let i = 0; i < n; i++) {
    const phase = (i * hz / rate) % 1;
    v.setInt16(44 + 2 * i, Math.round((2 * phase - 1) * Math.exp(-1.5 * i / rate) * 0.8 * 32767), true);
  }
  return out;
}

// ---- making the sounds ----------------------------------------------------------------------------

/** A 44-byte PCM WAV header for dataBytes of data (the data itself is left as zeros). */
function wavShell(dataBytes, { rate = RATE, bits = 16 } = {}) {
  const out = new Uint8Array(44 + dataBytes), v = new DataView(out.buffer), block = bits >> 3;
  const tag = (o, s) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * block, true); v.setUint16(32, block, true); v.setUint16(34, bits, true);
  tag(36, 'data'); v.setUint32(40, dataBytes, true);
  return out;
}

/** Float samples (-1..1) -> a canonical mono 16-bit 48 kHz WAV. */
function wav(x) {
  const out = wavShell(2 * x.length), v = new DataView(out.buffer);
  for (let i = 0; i < x.length; i++) v.setInt16(44 + 2 * i, Math.round(Math.max(-1, Math.min(1, x[i])) * 32767), true);
  return out;
}

/** A soft start and end (in seconds) so no sound begins or ends with a click. */
function fades(x, inS = 0.005, outS = 0.03) {
  const a = Math.round(inS * RATE), b = Math.round(outS * RATE), n = x.length;
  for (let i = 0; i < a && i < n; i++) x[i] *= i / a;
  for (let i = 0; i < b && i < n; i++) x[n - 1 - i] *= i / b;
  return x;
}

/** A sine sub bass with a weak 2nd harmonic and a slow decay. */
function sineSub(hz, { seconds = 2, h2 = 0.15, tau = 1.6, amp = 0.8 } = {}) {
  const n = Math.round(seconds * RATE), x = new Float32Array(n), w = 2 * Math.PI * hz / RATE;
  for (let i = 0; i < n; i++) x[i] = amp * (Math.sin(w * i) + h2 * Math.sin(2 * w * i)) / (1 + h2) * Math.exp(-i / RATE / tau);
  return fades(x, 0.01);
}

/** A pulse wave (duty = the share of each period that is high), centred on zero, with a decay. */
function pulse(hz, duty, { seconds = 1.5, tau = 0.9, amp = 0.5 } = {}) {
  const n = Math.round(seconds * RATE), x = new Float32Array(n), mean = 2 * duty - 1;
  for (let i = 0; i < n; i++) x[i] = amp * (((i * hz / RATE) % 1 < duty ? 1 : -1) - mean) * Math.exp(-i / RATE / tau);
  return fades(x);
}

/** A plucked string: the ideal string's partials (plucked at a fifth of its length), higher ones dying sooner. */
function pluck(hz, { seconds = 2, amp = 0.8 } = {}) {
  const n = Math.round(seconds * RATE), x = new Float32Array(n), w = 2 * Math.PI * hz / RATE;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    let s = 0;
    for (let k = 1; k <= 16; k++) s += Math.sin(k * Math.PI * 0.2) / (k * k) * Math.sin(k * w * i) * Math.exp(-t * (1.2 + 0.9 * k));
    x[i] = s;
    if (Math.abs(s) > peak) peak = Math.abs(s);
  }
  for (let i = 0; i < n; i++) x[i] *= amp / peak;
  return fades(x, 0.002);
}

/** A steady hum: a low note with its 2nd and 3rd harmonics. */
function hum(hz, { seconds = 3, amp = 0.6 } = {}) {
  const n = Math.round(seconds * RATE), x = new Float32Array(n), w = 2 * Math.PI * hz / RATE;
  for (let i = 0; i < n; i++) x[i] = amp * (Math.sin(w * i) + 0.4 * Math.sin(2 * w * i) + 0.2 * Math.sin(3 * w * i)) / 1.6;
  return fades(x, 0.05, 0.05);
}

/** Bursts of noise with no note in them (a fixed seed, so the same bytes every time). */
function noiseBursts({ seconds = 4, every = 0.5, tau = 0.05, amp = 0.9, seed = 20261129 } = {}) {
  const n = Math.round(seconds * RATE), x = new Float32Array(n), gap = Math.round(every * RATE);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    x[i] = amp * (s / 2 ** 32 * 2 - 1) * Math.exp(-(i % gap) / RATE / tau);
  }
  return fades(x, 0.001);
}

// ---- the starter sounds ---------------------------------------------------------------------------

/**
 * The four starter sounds. id: the row's key; name: what the row shows; stem: the sound's name on the
 * Orba (1-9 letters and digits); midi: the note the sound builder finds in it (test/starters.test.mjs);
 * seconds: its length. The first row is the one Enter on the file list uses: Saw bass A1 is made of 9
 * sound files, the layout a 55 Hz test sound proved on the Orba. Deep sub E1 has 10 (proved on the Orba
 * on 2026-12-02: test/fixtures/hw-2026-12-02).
 */
export const STARTERS = Object.freeze([
  Object.freeze({ id: 'saw', name: 'Saw bass A1', stem: 'SawBassA1', midi: 33, seconds: 2, make: () => sawWav(55, 2) }),
  Object.freeze({ id: 'deep', name: 'Deep sub E1', stem: 'DeepSubE1', midi: 28, seconds: 2, make: () => wav(sineSub(41.2034)) }),
  Object.freeze({ id: 'square', name: 'Square bass C2', stem: 'SquareC2', midi: 36, seconds: 1.5, make: () => wav(pulse(65.4064, 0.3)) }),
  Object.freeze({ id: 'pluck', name: 'Plucked bass E2', stem: 'PluckE2', midi: 40, seconds: 2, make: () => wav(pluck(82.4069)) }),
]);

/** A starter sound's WAV bytes (a new Uint8Array each call; mono 16-bit 48 kHz). */
export function starterWav(id) {
  const s = STARTERS.find(x => x.id === id);
  if (!s) throw new Error('This starter sound is not offered here.');
  return s.make();
}

// ---- the simulated file list (--mock only) --------------------------------------------------------

const wavBytes = seconds => 44 + 2 * Math.round(seconds * RATE);
const LONG_RATE = 8000;                          // "Long recording": 8 kHz 8-bit, so 720 s is 5.76 MB
const LONG_SECONDS = 720;
const MEMO_BYTES = 300000;
const day = (m, d) => new Date(2026, m - 1, d, 12).getTime();   // local noon: the same day in every time zone

// What each mock row gives when it is pressed: its bytes and its listed facts.
const MOCK = {
  'mock-subbass': { key: 'toadd', name: 'Sub bass E1', ext: 'wav', where: 'Sounds to add', seconds: 2, size: wavBytes(2), mtimeMs: day(11, 28),
    make: () => wav(sineSub(41.2034, { h2: 0.3, tau: 1.2 })) },
  'mock-pluck': { key: 'downloads', name: 'Bass pluck A1', ext: 'wav', where: 'Downloads', seconds: 1.5, size: wavBytes(1.5), mtimeMs: day(11, 30),
    make: () => wav(pluck(55, { seconds: 1.5 })) },
  'mock-kick': { key: 'downloads', name: 'Kick loop', ext: 'wav', where: 'Downloads', seconds: 4, size: wavBytes(4), mtimeMs: day(11, 29),
    make: () => wav(noiseBursts()) },
  // Not audio at all (plain text): decoding it fails, as a broken voice memo does.
  'mock-memo': { key: 'documents', name: 'Voice memo', ext: 'm4a', where: 'Documents › Sound Recordings', seconds: null, size: MEMO_BYTES, mtimeMs: day(11, 2),
    make: () => { const t = 'This stands in for a voice memo. It is text, not sound.\n', out = new Uint8Array(MEMO_BYTES); for (let i = 0; i < MEMO_BYTES; i++) out[i] = t.charCodeAt(i % t.length); return out; } },
  // A 12-minute recording whose length the list cannot know (J3): the real list reads only a WAV's header
  // (and leaves out a WAV over 10 minutes), so a compressed file shows no length until it is read. Its bytes
  // are a WAV inside (8 kHz 8-bit silence), so the engine refuses it from the header (too long) before
  // anything decodes it.
  'mock-long': { key: 'documents', name: 'Long recording', ext: 'mp3', where: 'Documents › Audacity', seconds: null, size: 44 + LONG_SECONDS * LONG_RATE, mtimeMs: day(11, 1),
    make: () => { const out = wavShell(LONG_SECONDS * LONG_RATE, { rate: LONG_RATE, bits: 8 }); out.fill(128, 44); return out; } },
  'mock-hum': { key: 'music', name: 'Low hum G1', ext: 'wav', where: 'Music', seconds: 3, size: wavBytes(3), mtimeMs: day(10, 15),
    make: () => wav(hum(48.9994)) },
};

const listing = key => Object.freeze({
  key,
  files: Object.freeze(Object.entries(MOCK).filter(([, m]) => m.key === key)
    .map(([token, m]) => Object.freeze({ token, name: m.name, where: m.where, size: m.size, mtimeMs: m.mtimeMs, ext: m.ext, seconds: m.seconds }))),
  skippedBig: 0,
  truncated: false,
});

/**
 * With --mock the file list never reads a folder: each folder filter shows this instead. Each value has
 * the shape host.listAudio(key) returns ({ key, files: [{ token, name, where, size, mtimeMs, ext,
 * seconds }], skippedBig, truncated }). Desktop has no files (the empty list).
 */
export const MOCK_LISTING = Object.freeze({
  toadd: listing('toadd'), downloads: listing('downloads'), documents: listing('documents'), music: listing('music'), desktop: listing('desktop'),
});

/** A mock row's file bytes, by its token (a new Uint8Array each call). An unknown token throws, as the real list does. */
export function mockBytes(token) {
  const m = Object.hasOwn(MOCK, token) ? MOCK[token] : null;
  if (!m) throw new Error('This file is no longer in the list. Press its folder again.');
  return m.make();
}
