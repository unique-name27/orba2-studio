// Building a Bass, Lead or Chord user-sample sound from an audio file the way Artiphon Connect 1.0.670
// does it (docs/SOUND-TRANSFER-SPEC.md §3.4, corrected by Connect's code and the two Connect-made Bass
// sets on this PC): N octave WAVs in one User pool folder plus one .artipreset, ready for
// planUserPresetInstall. The part only chooses the template (TEMPLATES) and the sample counts allowed.
// Pure functions: no DOM, no Node APIs (crypto.getRandomValues exists in the renderer and in node).
//
// The pipeline, in Connect's order. CE = seen in Connect's code; OWN = this app's own choice.
//  1. Mono float32 at 48 kHz. The renderer decodes, downmixes and resamples (spec §3.4 on purpose;
//     Connect reads the left channel only and never resamples).
//  2. One-pole DC blocker at x = 10/48000 (CE).
//  3. Trim to the first and last |v| >= 1 % of the peak, keeping 5 ms before the first (OWN: Connect's
//     segment detector is not fully decoded); then cap at 20 s, the official limit (after trimming).
//  4. Peak-normalise to 1.0 and zero-fill to 16384 frames (CE), so sample 0 is never shorter.
//  5. Connect's pitch detector (CE), BEFORE the second filter: on filtered data INCEPTION reads 105.961 Hz.
//  6. A second DC blocker at x = 0.35*f0/48000 (CE), on a copy.
//  7. For each octave k: int16 = clamp(trunc(v*32768 + 0.5)) (CE, small dead zone and all), a canonical
//     44-byte WAV, then Connect's 31-tap halfband halving for the next octave (CE).
//  8. The preset: the part's template (INCEPTION, or INCEPTION made into a Lead or Chord preset) parsed,
//     its placeholder fields set, and written back with the JUCE writer. Never text substitution: the
//     line wrapping depends on the value lengths.
// The number of samples follows the note (CE): trunc((149 - T0)/12) with T0 the rounded MIDI note.
// Each part allows its own window of counts (ownparts.js): Bass 8 to 10 (Connect makes them, and factory
// presets use these counts in the same '[]'/'[k]' forms), Lead and Chord 5 to 10 (5, 6 and 7 are
// Connect's shape too, but no factory set has them). Every sound buildSound returns has passed
// planUserPresetInstall and checkPresetAgainstTemplate (the K1 gate) on its own output.
import { parseXml, writeXml, presetTextToBytes, presetBytesToText } from './artipreset.js';
import { BASS_TEMPLATE } from './vendor/bass-template.js';
import { LEAD_TEMPLATE } from './vendor/lead-template.js';
import { CHORD_TEMPLATE } from './vendor/chord-template.js';
import { planUserPresetInstall, checkWavCanonical } from './install.js';
import { OWN_PARTS, countFits, partsForCount } from './ownparts.js';

export const SAMPLE_RATE = 48000;
export const MAX_SECONDS = 20;              // official limit; capped AFTER trimming
export const PAD_FRAMES = 16384;            // Connect zero-fills the normalised buffer to this (sample 0 is never shorter)
export const MIN_SIGNAL_FRAMES = 4800;      // 0.1 s of real signal
export const MIN_COUNT = 8, MAX_COUNT = 10; // Bass's sample counts: f0 about 22.5..179.7 Hz (T0 18..53); countWindow(part) for any part
export const STEM_MAX = 9;                  // spec §3.2: full path 90 + 2*len(stem) <= 108 (k is one digit since count <= 10)
export const STEM_RE = /^[A-Za-z0-9]{1,9}$/;
/** The template each part's sounds are built from and checked against (the K1 gate). */
export const TEMPLATES = Object.freeze({ bass: BASS_TEMPLATE, lead: LEAD_TEMPLATE, chord: CHORD_TEMPLATE });

const f = Math.fround;
const CONNECT_STEM_RE = /^[A-Za-z0-9]{1,40}$/;   // a Connect-made preset's name (INCEPTION); the plan checks the path limits
const HEX32 = /^[0-9a-f]{32}$/;
const PRE_ROLL = 240;                       // 5 ms kept before the first loud sample (OWN)
const TRIM_LEVEL = 0.01;                    // trim at 1 % of the peak (OWN)
const SILENT_PEAK = 1 / 16384;              // a peak under 2 LSB of 16-bit audio (about -84 dBFS) counts as silent (OWN)
const fail = msg => { const e = new Error(`refused: ${msg}`); e.kind = 'refused'; return e; };

// ---- names, ids, numbers --------------------------------------------------------------------------

/** What the user typed -> a stem: letters and digits only, the first 9; '' when nothing is left or it is 'tmp' (reserved). */
export function cleanStem(text) {
  const s = String(text ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, STEM_MAX);
  return s.toLowerCase() === 'tmp' ? '' : s;
}

/** Throws Error('refused: ...') unless the stem is 1-9 letters or digits and not 'tmp' (the Orba reserves names starting 'tmp_'). */
export function checkStem(stem) {
  if (typeof stem !== 'string' || !STEM_RE.test(stem)) throw fail(`the name "${stem}" must be 1 to ${STEM_MAX} letters or digits (A-Z, a-z, 0-9)`);
  if (stem.toLowerCase() === 'tmp') throw fail('the name "tmp" is reserved on the Orba');
  return stem;
}

/** A new id as Connect writes them: 32 lowercase hex digits with the version 4 bits (13th digit '4', 17th 8-b). */
export function newUuid(randomBytes = n => globalThis.crypto.getRandomValues(new Uint8Array(n))) {
  const b = Uint8Array.from(typeof randomBytes === 'function' ? randomBytes(16) : randomBytes);
  if (b.length !== 16) throw new Error(`newUuid needs 16 random bytes, got ${b.length}`);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

/** Connect's root note: (int)(logf(f0) * 17.31234f - 35.87632f), all in float32. That is round(69 + 12*log2(f0/440)), not floor. */
export function connectT0(f0f) {
  return Math.trunc(f(f(f(Math.log(f0f)) * f(17.312339782714844)) - f(35.876319885253906)));
}
/** Connect's number of samples for a root note. */
export const sampleCount = T0 => Math.trunc((149 - T0) / 12);
export const countForF0 = f0 => sampleCount(connectT0(f(f0)));

/**
 * The sample counts a part allows: { min, max } from OWN_PARTS (Bass 8..10, Lead and Chord 5..10).
 * part null = any part (the union, used before the part is chosen); the windows overlap, so it is one window.
 */
export function countWindow(part = 'bass') {
  if (part === null) {
    const all = Object.values(OWN_PARTS).map(p => p.counts);
    const min = Math.min(...all.map(w => w[0])), max = Math.max(...all.map(w => w[1]));
    for (let c = min; c <= max; c++) if (!partsForCount(c).length) throw new Error(`no part allows ${c} samples, so the parts' counts are not one window`);
    return { min, max };
  }
  if (typeof part !== 'string' || !Object.hasOwn(OWN_PARTS, part)) throw new Error(`no own sounds are made for the part "${part}"`);
  const [min, max] = OWN_PARTS[part].counts;
  return { min, max };
}

const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** 'F2', 'F#2' (C-1 = 0, A4 = 69). */
export function noteName(midi) {
  const m = Math.round(midi);
  return NOTES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
}

const F32 = new Float32Array(1), U32 = new Uint32Array(F32.buffer);
const bitsOf = v => { F32[0] = v; return U32[0]; };
const fromBits = u => { U32[0] = u; return F32[0]; };
const RANGES = new Map();                     // part (or '*' for any part) -> its range
/**
 * The float32 f0 range (Hz) whose sample count is within the part's window (countWindow), with its root
 * notes: Bass F#0 to F3 (about 22.47 to 179.73 Hz), Lead and Chord F#0 to F6 (to about 1437 Hz).
 * part null = any part (F#0 to F6). T0 never falls as f0 rises, so the allowed values form one interval;
 * its ends are found by bisection over the float32 bit patterns (positive floats sort like their bits).
 */
export function f0Range(part = 'bass') {
  const key = part === null ? '*' : part;
  let range = RANGES.get(key);
  if (!range) {
    const { min: lo, max: hi } = countWindow(part);
    const ok = u => { const c = countForF0(fromBits(u)); return c >= lo && c <= hi; };
    const inside = bitsOf(440 * 2 ** ((149 - 12 * lo - 6 - 69) / 12));   // the middle note of the fewest samples
    if (!ok(inside)) throw new Error(`f0Range: no note found for ${lo} to ${hi} samples`);
    let a = bitsOf(1), b = inside;                       // ok(a) false, ok(b) true
    while (b - a > 1) { const m = Math.floor((a + b) / 2); if (ok(m)) b = m; else a = m; }
    const min = fromBits(b);
    a = inside; b = bitsOf(20000);                       // ok(a) true, ok(b) false
    while (b - a > 1) { const m = Math.floor((a + b) / 2); if (ok(m)) a = m; else b = m; }
    const max = fromBits(a);
    const minNote = connectT0(min), maxNote = connectT0(max);
    range = Object.freeze({ min, max, minNote, maxNote, minName: noteName(minNote), maxName: noteName(maxNote) });
    RANGES.set(key, range);
  }
  return { ...range };
}

/** juce::String(double): 6 significant digits, trailing zeros stripped (C++ ostream %g): 1436.3, 22980.8, 1e+06. */
export function g6(v) {
  const x = Number(v);
  if (!Number.isFinite(x)) throw new Error(`g6: ${v} is not a finite number`);
  if (x === 0) return '0';
  const [mant, ex] = x.toExponential(5).split('e');
  const X = Number(ex);
  if (X < -4 || X >= 6) return mant.replace(/\.?0+$/, '') + 'e' + (X < 0 ? '-' : '+') + String(Math.abs(X)).padStart(2, '0');
  const s = x.toFixed(5 - X);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = n => String(n).padStart(2, '0');
/** Connect's description: "User sound created on " + strftime("%a %d %b %Y %H-%M"), local time, English names. */
export function connectDescription(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) throw new Error('connectDescription needs a valid date');
  return `User sound created on ${WD[d.getDay()]} ${p2(d.getDate())} ${MO[d.getMonth()]} ${d.getFullYear()} ${p2(d.getHours())}-${p2(d.getMinutes())}`;
}
const DESCRIPTION_RE = /^User sound created on (Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d\d (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d\d-\d\d$/;

// ---- DSP (float32, as Connect) --------------------------------------------------------------------

/** Connect's one-pole DC blocker, in place: y = v - s; s += c*y with c = 5.6*(x + 1.74*(x^4 - x^2)), x = min(0.5, fc/fs). */
function dcBlock(buf, xNorm) {
  const x = f(Math.min(0.5, xNorm)), x2 = f(x * x);
  const c = f(f(f(f(f(x2 * x2) - x2) * f(1.74)) + x) * f(5.6));
  let s = 0;
  for (let i = 0; i < buf.length; i++) {
    const y = f(buf[i] - s);
    s = f(s + f(y * c));
    buf[i] = y;
  }
}

// Connect's halfband: a rectangular-window sinc, 0.5101094 * {1 at the centre, 2/(d*pi) with alternating
// sign at odd d <= 15}, centred at 2m and zero-padded at the edges. Only the 16 non-zero taps are kept,
// in the order of the 31-tap loop (adding a zero tap does not change a float sum).
const HB_OFF = Int32Array.from([-15, -13, -11, -9, -7, -5, -3, -1, 0, 1, 3, 5, 7, 9, 11, 13, 15]);
const HB_TAP = (() => {
  const s = f(0.5101094245910645);
  const b = { 1: 0.6366197466850281, 3: -0.21220658719539642, 5: 0.1273239552974701, 7: -0.09094567596912384, 9: 0.07073552906513214, 11: -0.057874519377946854, 13: 0.04897075146436691, 15: -0.042441319674253464 };
  return Float32Array.from(HB_OFF, d => (d === 0 ? s : f(f(b[Math.abs(d)]) * s)));
})();
/**
 * Half the frames (floor(n/2)), low-passed first: Connect's octave step (internal; exported for the
 * golden test). Connect writes nothing for n < 32, so buildSound refuses that.
 */
export function halve(src) {
  const n = src.length, half = n >> 1, out = new Float32Array(half), T = HB_TAP.length;
  for (let m = 0; m < half; m++) {
    const c = 2 * m;
    let a = 0;
    if (c >= 15 && c + 15 < n) {
      for (let j = 0; j < T; j++) a = f(a + f(src[c + HB_OFF[j]] * HB_TAP[j]));
    } else {
      for (let j = 0; j < T; j++) { const k = c + HB_OFF[j]; if (k >= 0 && k < n) a = f(a + f(src[k] * HB_TAP[j])); }
    }
    out[m] = a;
  }
  return out;
}

/** A canonical 44-byte mono 16-bit 48 kHz WAV of a float buffer, with Connect's conversion clamp(trunc(v*32768 + 0.5)). */
function toWav(buf) {
  const n = buf.length, out = new Uint8Array(44 + 2 * n), v = new DataView(out.buffer);
  const tag = (o, s) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + 2 * n, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, SAMPLE_RATE, true); v.setUint32(28, SAMPLE_RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, 2 * n, true);
  for (let i = 0; i < n; i++) {
    let s = Math.trunc(f(f(buf[i] * 32768) + 0.5));
    if (s > 32767) s = 32767; else if (s < -32768) s = -32768;
    v.setInt16(44 + 2 * i, s, true);
  }
  return out;
}

/** A canonical WAV (checkWavCanonical) -> float samples in -1..1, for listening on the PC. Throws on anything else. */
export function wavBytesToFloat(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? []);
  checkWavCanonical(b);
  const n = (b.length - 44) >> 1, v = new DataView(b.buffer, b.byteOffset, b.byteLength), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = v.getInt16(44 + 2 * i, true) / 32768;
  return out;
}

// ---- Connect's pitch detector (from the disassembly; verified on both Connect-made sets) ----------
// Frames of 16384 with hop 8192; a sin^2 window built in float32; |FFT|; peaks between 20 Hz and 10 kHz
// above 1 % of the largest, each weighted by a loudness curve; the best harmonic series wins per frame,
// with a confidence; frames whose answers are within a ratio of 1.0296 pool their confidence, and the
// pool with the most confidence gives the pitch.
const N = PAD_FRAMES, HOP = N / 2, BIN_HZ = SAMPLE_RATE * 0.5 / (N / 2);
const LO = Math.max(1, Math.trunc(20 / BIN_HZ)), HI = Math.min(N / 2 - 1, Math.trunc(10000 / BIN_HZ));
let TABLES = null;
function tables() {
  if (TABLES) return TABLES;
  const w = new Float64Array(N), step = f(f(Math.PI) / f(N));
  let x = 0;
  for (let i = 0; i < N; i++) { const s = f(Math.sin(x)); w[i] = f(s * s); x = f(x + step); }
  const bits = Math.log2(N), rev = new Uint32Array(N);
  for (let i = 0; i < N; i++) { let r = 0; for (let b = 0, y = i; b < bits; b++, y >>= 1) r = (r << 1) | (y & 1); rev[i] = r; }
  const cos = new Float64Array(N / 2), sin = new Float64Array(N / 2);
  for (let k = 0; k < N / 2; k++) { cos[k] = Math.cos(2 * Math.PI * k / N); sin[k] = -Math.sin(2 * Math.PI * k / N); }
  return (TABLES = { w, rev, cos, sin, re: new Float64Array(N), im: new Float64Array(N), mag: new Float64Array(HI + 2) });
}

// Radix-2 FFT of one windowed frame; fills mag[0..HI+1] with |X[k]|.
function frameMagnitude(data, r, T) {
  const { w, rev, cos, sin, re, im, mag } = T;
  for (let i = 0; i < N; i++) { const j = rev[i]; re[j] = data[r + i] * w[i]; im[j] = 0; }
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let start = 0; start < N; start += size) {
      for (let j = 0, t = 0; j < half; j++, t += step) {
        const a = start + j, b = a + half, wr = cos[t], wi = sin[t];
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
  for (let k = 0; k <= HI + 1; k++) mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
  return mag;
}

const inTol = (target, x) => { const tol = target * 0.0029; return !(target - tol > x) && !(x > target + tol); };

// One frame: { hz, conf } (hz <= 0 when there are no peaks).
function estimate(mag) {
  let top = 0;
  for (let k = LO - 1; k <= HI; k++) if (Math.abs(mag[k]) > top) top = Math.abs(mag[k]);
  const thr = 0.01 * top, P = [], A = [];
  for (let i = LO; i < HI;) {
    const m = mag[i], l = mag[i - 1], r = mag[i + 1];
    if (m > thr && m > l && m >= r) { P.push((m - r) / (l + r - m - m) + (i + 0.5)); A.push(l + m + r); i += 2; } else i++;
  }
  for (let e = 0; e < P.length; e++) {
    const hz = BIN_HZ * P[e], f2 = hz < 5000 ? hz : hz + hz - 5000, L = Math.log(f2) - 7.6, t = hz > 15000 ? 0 : 1 - hz / 15000;
    A[e] *= Math.max(0, t * 26 * t + (24 - L * L));
  }
  let bestW = 0, pitch = -1;
  for (let c = 0; c < P.length; c++) {
    const pc = P[c];
    let wsum = A[c], fsum = A[c] * pc;
    for (let q = c + 1; q < P.length; q++) {
      const pq = P[q], h = Math.trunc(pq / pc + 0.5);
      if (!inTol(h * pc, pq)) continue;
      if (h > 16) break;
      if (h <= 0) continue;
      const wq = (1 - h * 0.04) * A[q];
      fsum += pq * wq / h; wsum += wq;
    }
    if (wsum > bestW) { pitch = fsum / wsum; bestW = wsum; }
  }
  let other = 1e-4;
  if (P.length) {
    const lim = pitch * 8;
    for (let e = 0; e < P.length; e++) {
      const p = P[e];
      if (p > lim) break;
      const h1 = Math.trunc(pitch / p + 0.5);
      if (inTol(h1 * p, pitch) && h1 >= 0) continue;           // p is a subharmonic of the pitch
      const h2 = Math.trunc(p / pitch + 0.5);
      if (inTol(h2 * pitch, p) && h2 >= 0) continue;           // p is a harmonic of the pitch
      other += A[e];
    }
  }
  return { hz: pitch * BIN_HZ, conf: bestW / other };
}

// All frames -> the confidence pools. A frame without peaks (confidence 0) adds nothing, as in Connect.
function pitchPools(padded) {
  let data = padded;
  if (!data || data.length < N) { const d = new Float32Array(N); if (data) d.set(data); data = d; }
  const T = tables(), pools = [];
  let frames = 0;
  for (let r = 0; r <= data.length - N; r += HOP) {
    frames++;
    const { hz, conf } = estimate(frameMagnitude(data, r, T));
    if (!(hz > 0) || !(conf > 0) || !Number.isFinite(hz) || !Number.isFinite(conf)) continue;
    let matched = false;
    for (const p of pools) {
      if (hz > p.hz * 1.0296 || p.hz > hz * 1.0296) continue;
      p.sumPW += conf * hz; p.sumW += conf; p.hz = p.sumPW / p.sumW; p.frames++;
      matched = true;
    }
    if (!matched) pools.push({ hz, sumPW: conf * hz, sumW: conf, frames: 1 });
  }
  let best = null;
  for (const p of pools) if (p.sumW > (best?.sumW ?? 0)) best = p;
  return { best, pools, frames };
}

/** Connect's pitch detector on a 48 kHz buffer of at least PAD_FRAMES (shorter ones are zero-filled) -> float32 Hz, or null. */
export function detectPitch(padded) {
  const { best } = pitchPools(padded);
  return best && best.hz > 0 && Number.isFinite(best.hz) ? f(best.hz) : null;
}

// ---- the source -------------------------------------------------------------------------------------

const rangeProblem = (part, name, hz) => {
  const r = f0Range(part), what = part === null ? 'sounds' : `${OWN_PARTS[part].word} sounds`;
  return `This note (${name}, ${hz.toFixed(1)} Hz) is outside the notes this app can make ${what} from (${r.minName} to ${r.maxName}).`;
};

/**
 * Analyse decoded audio (mono Float32Array at 48 kHz) for a sound. See the pipeline above (steps 2-5).
 * part: the part it is for, or null while the part is not chosen yet (then any part's notes are taken).
 * -> { frames (real signal), seconds, cappedFrom (seconds before the cap, or null), f0 (float32 Hz or null),
 *      rootNote, noteName, count, parts (the OWN_PARTS keys whose window holds the count, in table order;
 *      [] when none or no note), samples (normalised, trimmed, padded, NOT second-filtered), problems,
 *      detected (what the detector said, for the log: { hz, share, periodicity, frames, of } or null; when
 *      the sound repeats only at 2 or 3 times the detected period, hz is the corrected note and
 *      correctedFrom the detector's own answer) }.
 * problems non-empty = cannot build. The texts are plain and shown to the user as they are.
 */
export function analyzeSource(mono, { maxSeconds = MAX_SECONDS, part = null } = {}) {
  if (part !== null && !Object.hasOwn(OWN_PARTS, part)) throw new Error(`no own sounds are made for the part "${part}"`);
  const out = { frames: 0, seconds: 0, cappedFrom: null, f0: null, rootNote: null, noteName: null, count: null, parts: [], samples: null, problems: [], detected: null };
  const buf = Float32Array.from(mono ?? []);                   // a copy: the caller's buffer is never changed
  for (let i = 0; i < buf.length; i++) if (!Number.isFinite(buf[i])) buf[i] = 0;
  dcBlock(buf, 10 / SAMPLE_RATE);
  let peak = 0;
  for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > peak) peak = a; }
  if (!(peak >= SILENT_PEAK)) { out.problems.push('This file is silent.'); return out; }
  const level = peak * TRIM_LEVEL;
  let first = 0, last = buf.length - 1;
  while (Math.abs(buf[first]) < level) first++;
  while (Math.abs(buf[last]) < level) last--;
  const start = Math.max(0, first - PRE_ROLL);
  let frames = last + 1 - start;
  const cap = Math.round(maxSeconds * SAMPLE_RATE);
  if (frames > cap) { out.cappedFrom = frames / SAMPLE_RATE; frames = cap; }
  out.frames = frames;
  out.seconds = frames / SAMPLE_RATE;
  if (frames < MIN_SIGNAL_FRAMES) { out.problems.push('The sound is too short (at least 0.1 s).'); return out; }
  let p = 0;
  for (let i = start; i < start + frames; i++) { const a = Math.abs(buf[i]); if (a > p) p = a; }
  const g = f(1 / p), samples = new Float32Array(Math.max(frames, PAD_FRAMES));
  for (let i = 0; i < frames; i++) samples[i] = f(buf[start + i] * g);
  out.samples = samples;
  const { best, pools, frames: nFrames } = pitchPools(samples);
  const det = best && best.hz > 0 && Number.isFinite(best.hz) ? f(best.hz) : null;
  if (!det) { out.problems.push('No clear note was found in this sound.'); return out; }
  let hz = det, per = periodicity(samples, frames, det);
  out.detected = { hz, share: best.sumW / pools.reduce((s, q) => s + q.sumW, 0), periodicity: per.r, frames: best.frames, of: nFrames };
  // OWN: on some clean low notes (a sawtooth at G0, A0, D#1 or G1) Connect's detector answers an octave
  // or a twelfth high, and the sound does not repeat at that period. When it does repeat at 2 or 3 times
  // it, the note is hz/2 (the same as an octave lower) or hz/3; correctedFrom keeps the detector's answer.
  for (let m = 2; m <= 3 && !isClear(per); m++) {
    const sub = f(det / m), p = periodicity(samples, frames, sub);
    if (isClear(p)) { hz = sub; per = p; out.detected = { ...out.detected, hz, periodicity: p.r, correctedFrom: det }; }
  }
  if (!isClear(per)) { out.problems.push('No clear note was found in this sound.'); return out; }
  out.f0 = hz;
  out.rootNote = connectT0(hz);
  out.noteName = noteName(out.rootNote);
  out.count = sampleCount(out.rootNote);
  out.parts = partsForCount(out.count);
  if (part === null ? !out.parts.length : !out.parts.includes(part)) out.problems.push(rangeProblem(part, out.noteName, hz));
  return out;
}

// OWN rule on top of Connect's detector (Connect always answers, even for noise): the sound must repeat
// at the detected period (or at 2 or 3 times it, see analyzeSource). The normalised autocorrelation at
// the best lag within 3 % of one period, over
// the first 2 s of real signal, must reach CLEAR_PERIODICITY and stand clear of the chance level for that
// many samples (6/sqrt(n)). Measured: white noise about 0.005, Connect's INCEPTION 0.1, the 2026-04-10
// recording 0.55, a sawtooth 0.99.
const CLEAR_PERIODICITY = 0.05, CLEAR_SECONDS = 2;
const isClear = per => per.r >= Math.max(CLEAR_PERIODICITY, 6 / Math.sqrt(per.n));
function periodicity(samples, frames, hz) {
  const n = Math.min(frames, CLEAR_SECONDS * SAMPLE_RATE), T = SAMPLE_RATE / hz;
  let r = -1, used = 1;
  for (let L = Math.max(1, Math.floor(T * 0.97)); L <= Math.ceil(T * 1.03) && L < n; L++) {
    let xy = 0, xx = 0, yy = 0;
    for (let i = 0; i + L < n; i++) { const a = samples[i], b = samples[i + L]; xy += a * b; xx += a * a; yy += b * b; }
    const v = xx > 0 && yy > 0 ? xy / Math.sqrt(xx * yy) : 0;
    if (v > r) { r = v; used = n - L; }
  }
  return { r, n: used };
}

// ---- the preset -------------------------------------------------------------------------------------

const attrOf = (el, n) => el.attrs.find(a => a[0] === n)?.[1];
const setAttr = (el, n, v) => { const a = el.attrs.find(x => x[0] === n); if (!a) throw new Error(`the template has no ${n} on <${el.tag}>`); a[1] = v; };
const only = (el, tag) => { const c = el.children.filter(x => x.tag === tag); if (c.length !== 1) throw new Error(`the template has ${c.length} <${tag}> in <${el.tag}>`); return c[0]; };
const SOUND_ATTRS = ['sampleIndex', 'pitch', 'loopStart', 'loopEnd', 'name', 'fileName', 'pool', 'subdirectory'];
const thresholds = (T0, count) => Array.from({ length: count - 1 }, (_, k) => T0 + 12 * k).join(',');
const sampleMap = count => Array.from({ length: count }, (_, k) => `[${k}]`).join('');

/**
 * The preset text for a sound (internal; exported for the golden tests). No stem or range checks.
 * params: { name, stem = name, presetUuid, poolUuid, sampleUuids (one per sample), date | description, f0, template = BASS_TEMPLATE }
 */
export function buildPresetText({ name, stem = name, presetUuid, poolUuid, sampleUuids, date, description = connectDescription(date), f0, template = BASS_TEMPLATE }) {
  const root = parseXml(template);
  if (root.tag !== 'PresetEntry') throw new Error(`the template root is <${root.tag}>`);
  const f0f = f(f0), T0 = connectT0(f0f), count = sampleCount(T0);
  if (!Array.isArray(sampleUuids) || sampleUuids.length !== count) throw new Error(`f0 ${f0f} Hz needs ${count} sample ids, got ${sampleUuids?.length}`);
  setAttr(root, 'name', name);
  setAttr(root, 'description', description);
  setAttr(root, 'uuid', presetUuid);
  const sp = only(root, 'SoundPreset');
  setAttr(sp, 'name', name);
  const ss = only(sp, 'SampleSet');
  setAttr(ss, 'name', name);
  setAttr(ss, 'noteThresholds', thresholds(T0, count));
  setAttr(ss, 'velocityThresholds', '[]'.repeat(count));
  setAttr(ss, 'sampleMap', sampleMap(count));
  ss.children = Array.from({ length: count }, (_, k) => ({
    tag: 'SampledSound', children: [],
    attrs: [['sampleIndex', String(k)], ['pitch', g6(f0f * 2 ** k)], ['loopStart', '0'], ['loopEnd', '0'], ['name', `${stem}${k}`],
      ['fileName', `${stem}${k}_${sampleUuids[k]}.wav`], ['pool', 'User'], ['subdirectory', `${stem}_${poolUuid}`]],
  }));
  return writeXml(root);
}

// Each part's template tree, parsed once. The gate below relies on one SoundPreset in the root and one SampleSet in it.
const TEMPLATE_TREES = new Map();
function templateTree(part) {
  let root = TEMPLATE_TREES.get(part);
  if (!root) {
    root = parseXml(TEMPLATES[part]);
    only(only(root, 'SoundPreset'), 'SampleSet');
    TEMPLATE_TREES.set(part, root);
  }
  return root;
}
// The fields a sound may change, by role: the root, the SoundPreset in it, the SampleSet in that.
const ALLOWED = { entry: ['name', 'description', 'uuid'], sound: ['name'], set: ['name', 'noteThresholds', 'velocityThresholds', 'sampleMap'] };

// The float32 values whose g6 is exactly s (none when s is not in g6's own form), ascending.
function float32sWithG6(s) {
  const v = Number(s);
  if (!(v > 0) || !Number.isFinite(v) || !Number.isFinite(f(v))) return [];
  const start = bitsOf(v), out = [];
  if (g6(fromBits(start)) !== s) return [];
  for (let b = start - 1, n = 0; b > 0 && n < 500 && g6(fromBits(b)) === s; b--, n++) out.unshift(fromBits(b));
  out.push(fromBits(start));
  for (let b = start + 1, n = 0; n < 500 && g6(fromBits(b)) === s; b++, n++) out.push(fromBits(b));
  return out;
}

/**
 * The K1 gate (spec §3.4 "a structural diff against INCEPTION must show changes only in those fields"),
 * against the template of the part the sound is for (part: 'bass', 'lead' or 'chord'; TEMPLATES). The
 * root mode and the part's own elements are outside the allowed fields, so rule 2 alone proves the part.
 * Throws Error('refused: ...') with e.rule = 1..7 unless ALL hold (a part without a template: rule 2):
 *  1 the text is exactly what the JUCE writer gives for its own tree: plain ASCII, canonical spacing and
 *    wrapping, nothing after the root, the final CRLF;
 *  2 the tree equals the template's except PresetEntry name/description/uuid, SoundPreset name, SampleSet
 *    name/noteThresholds/velocityThresholds/sampleMap, and the SampleSet's SampledSound children;
 *  3 the three names are one stem of letters and digits (1-40, so Connect's INCEPTION passes; the plan
 *    enforces the path limits); with presetName, it must be `${stem}_${uuid}.artipreset`;
 *  4 the description is Connect's 'User sound created on ...' form;
 *  5 the preset, pool and sample ids are 32 lowercase hex digits, all different;
 *  6 each SampledSound has exactly Connect's 8 attributes in order, sampleIndex k, loopStart = loopEnd = 0,
 *    name `${stem}${k}`, fileName `${stem}${k}_<id>.wav`, pool User, one subdirectory `${stem}_<id>`;
 *  7 one float32 f0 gives every pitch string (g6(f0 * 2^k)), T0 = connectT0(f0), count = sampleCount(T0)
 *    = the number of samples, within the part's window (countWindow), and noteThresholds,
 *    velocityThresholds and sampleMap are the ones for that T0 and count (when several f0 give the pitch
 *    strings, the one whose T0 matches noteThresholds).
 * Returns { stem, count, T0, f0 }.
 */
export function checkPresetAgainstTemplate(presetBytes, { presetName = null, part = 'bass' } = {}) {
  const known = typeof part === 'string' && Object.hasOwn(TEMPLATES, part);
  // The prefix names no app: a log reader must not take a gate refusal for "Artiphon Connect is open".
  const no = (rule, msg) => { const e = fail(`this preset does not match the ${known ? OWN_PARTS[part].word : `"${part}"`} template: ${msg}`); e.rule = rule; return e; };
  if (!known) throw no(2, 'there is no template for that part');
  if (!(presetBytes instanceof Uint8Array) && !Array.isArray(presetBytes)) throw no(1, 'it is not bytes');
  const text = presetBytesToText(presetBytes);
  // 1: canonical JUCE form
  try { presetTextToBytes(text); } catch { throw no(1, 'it is not plain ASCII text'); }
  let root;
  try { root = parseXml(text); } catch (e) { throw no(1, e.message); }
  if (writeXml(root) !== text) throw no(1, 'it is not in the exact form Connect writes (spacing, line breaks, quotes, the final line break, or bytes after the end)');
  // 2: the same tree as the template outside the allowed fields
  let set = null;
  const walk = (t, c, role, where) => {
    if (c.tag !== t.tag) throw no(2, `<${c.tag}> where the template has <${t.tag}> (in ${where})`);
    const tn = t.attrs.map(a => a[0]).join(' '), cn = c.attrs.map(a => a[0]).join(' ');
    if (tn !== cn) throw no(2, `<${c.tag}> has the attributes "${cn}", the template has "${tn}" (in ${where})`);
    const allowed = ALLOWED[role] ?? [];
    for (let i = 0; i < t.attrs.length; i++) {
      const [n, tv] = t.attrs[i], cv = c.attrs[i][1];
      if (!allowed.includes(n) && cv !== tv) throw no(2, `${c.tag} ${n} is "${cv}", the template has "${tv}" (in ${where})`);
    }
    if (role === 'set') { set = c; return; }                   // its SampledSound children: rules 6 and 7
    if (c.children.length !== t.children.length) throw no(2, `<${c.tag}> has ${c.children.length} elements, the template has ${t.children.length} (in ${where})`);
    for (let i = 0; i < t.children.length; i++) {
      const tc = t.children[i];
      const sub = role === 'entry' && tc.tag === 'SoundPreset' ? 'sound' : role === 'sound' && tc.tag === 'SampleSet' ? 'set' : 'other';
      walk(tc, c.children[i], sub, `${where} > ${tc.tag}`);
    }
  };
  const tpl = templateTree(part);
  walk(tpl, root, 'entry', tpl.tag);
  if (!set) throw no(2, 'there is no SampleSet');
  const sound = only(root, 'SoundPreset');
  // 3: one stem
  const stem = attrOf(root, 'name');
  if (!CONNECT_STEM_RE.test(stem ?? '')) throw no(3, `the name "${stem}" is not 1 to 40 letters or digits`);
  if (attrOf(sound, 'name') !== stem || attrOf(set, 'name') !== stem) throw no(3, `the names "${stem}", "${attrOf(sound, 'name')}" and "${attrOf(set, 'name')}" differ`);
  const uuid = attrOf(root, 'uuid');
  if (presetName != null && presetName !== `${stem}_${uuid}.artipreset`) throw no(3, `the file name "${presetName}" does not match the name and id inside it`);
  // 4: Connect's description
  if (!DESCRIPTION_RE.test(attrOf(root, 'description') ?? '')) throw no(4, `the description "${attrOf(root, 'description')}" is not Connect's "User sound created on ..." form`);
  // 6: the samples (shape first; their ids are rule 5)
  const sounds = set.children;
  if (!sounds.length) throw no(6, 'there are no samples');
  const sampleIds = [];
  let poolId = null;
  sounds.forEach((s, k) => {
    if (s.tag !== 'SampledSound') throw no(6, `<${s.tag}> inside the SampleSet`);
    if (s.children.length) throw no(6, `sample ${k} has elements inside it`);
    if (s.attrs.map(a => a[0]).join(' ') !== SOUND_ATTRS.join(' ')) throw no(6, `sample ${k} has the attributes "${s.attrs.map(a => a[0]).join(' ')}"`);
    if (attrOf(s, 'sampleIndex') !== String(k)) throw no(6, `sample ${k} has sampleIndex "${attrOf(s, 'sampleIndex')}"`);
    if (attrOf(s, 'loopStart') !== '0' || attrOf(s, 'loopEnd') !== '0') throw no(6, `sample ${k} loops`);
    if (attrOf(s, 'name') !== `${stem}${k}`) throw no(6, `sample ${k} is named "${attrOf(s, 'name')}"`);
    if (attrOf(s, 'pool') !== 'User') throw no(6, `sample ${k} is in the pool "${attrOf(s, 'pool')}", not User`);
    const file = attrOf(s, 'fileName'), head = `${stem}${k}_`;
    if (!file.startsWith(head) || !file.endsWith('.wav')) throw no(6, `sample ${k} has the file name "${file}"`);
    sampleIds.push(file.slice(head.length, -'.wav'.length));
    const sub = attrOf(s, 'subdirectory');
    if (!sub.startsWith(`${stem}_`)) throw no(6, `sample ${k} is in the folder "${sub}"`);
    const id = sub.slice(stem.length + 1);
    if (poolId != null && id !== poolId) throw no(6, 'the samples are in more than one folder');
    poolId = id;
  });
  // 5: ids
  const ids = [uuid, poolId, ...sampleIds];
  const badId = ids.find(x => !HEX32.test(x ?? ''));
  if (badId != null) throw no(5, `the id "${badId}" is not 32 lowercase hex digits`);
  if (new Set(ids).size !== ids.length) throw no(5, 'two of its ids are the same');
  // 7: the pitch chain, the note and the sample count
  const pitches = sounds.map(s => attrOf(s, 'pitch'));
  const chain = float32sWithG6(pitches[0]).filter(v => pitches.every((p, k) => g6(v * 2 ** k) === p));
  if (!chain.length) throw no(7, `the pitches ${pitches.join(' ')} are not one note doubled per octave`);
  const fits = chain.filter(v => sampleCount(connectT0(v)) === sounds.length);
  if (!fits.length) throw no(7, `it has ${sounds.length} samples, but its note needs ${sampleCount(connectT0(chain[0]))}`);
  const count = sounds.length;
  if (!countFits(part, count)) { const w = countWindow(part); throw no(7, `it has ${count} samples; only ${w.min} to ${w.max} are allowed`); }
  // A few float32 values print the same pitches. Just above a semitone boundary they fall on two notes
  // with the same count, so take the one whose noteThresholds the file has: every value in the chain
  // writes this same text, so that value describes the file exactly.
  const want = attrOf(set, 'noteThresholds');
  const f0 = fits.find(v => thresholds(connectT0(v), count) === want);
  if (f0 === undefined) throw no(7, `noteThresholds "${want}" are not the ones for note ${connectT0(fits[0])}`);
  const T0 = connectT0(f0);
  if (attrOf(set, 'velocityThresholds') !== '[]'.repeat(count)) throw no(7, `velocityThresholds "${attrOf(set, 'velocityThresholds')}" are not '[]' for each sample`);
  if (attrOf(set, 'sampleMap') !== sampleMap(count)) throw no(7, `sampleMap "${attrOf(set, 'sampleMap')}" is not [0] to [${count - 1}]`);
  return { stem, count, T0, f0 };
}

// ---- the sound ---------------------------------------------------------------------------------------

/**
 * Build a sound for a part ('bass', 'lead' or 'chord') from analyzeSource's result (steps 6-8 above).
 * name: the stem (checkStem); it is also the display name. f0: float32 Hz (detected, or shifted by whole
 * semitones). now: the creation time (the description, local time). uuid: () => 32 hex (fresh ids).
 * -> { part, title, stem, f0, T0, count, rootNote, noteName, presetName, presetBytes, poolFolder,
 *      samples: Map(fileName -> Uint8Array), sampleNames, pitches (Hz, by k), totalBytes, seconds, createdAt }
 * Throws Error('refused: ...') when the part, the name, the note, the ids or any check refuses.
 */
export function buildSound(analysis, { part = 'bass', name, f0 = analysis?.f0, now = new Date(), uuid = newUuid } = {}) {
  if (typeof part !== 'string' || !Object.hasOwn(OWN_PARTS, part)) throw fail(`no own sounds are made for the part "${part}"`);
  const stem = checkStem(name);
  const src = analysis?.samples;
  if (!(src instanceof Float32Array) || src.length < PAD_FRAMES) throw fail('there is no analysed sound to build from');
  if (!(typeof f0 === 'number' && Number.isFinite(f0) && f0 > 0)) throw fail('the sound has no note to build from');
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw fail('the creation time is not a valid date');
  const f0f = f(f0), T0 = connectT0(f0f), count = sampleCount(T0);
  if (!countFits(part, count)) {
    const r = f0Range(part), w = countWindow(part);
    throw fail(`the note ${noteName(T0)} (${f0f.toFixed(1)} Hz) would need ${count} samples; only ${w.min} to ${w.max} are allowed for ${OWN_PARTS[part].word} sounds (${r.minName} to ${r.maxName})`);
  }
  // Fresh ids: the preset R, the pool P, then one per sample.
  const presetUuid = uuid(), poolUuid = uuid(), sampleUuids = Array.from({ length: count }, () => uuid());
  const ids = [presetUuid, poolUuid, ...sampleUuids];
  if (!ids.every(x => typeof x === 'string' && HEX32.test(x)) || new Set(ids).size !== ids.length) throw fail('the new ids are not 32 lowercase hex digits, all different');
  // The WAVs: the second DC blocker on a copy, then one octave per sample.
  let buf = Float32Array.from(src);
  dcBlock(buf, f(f(f0f * f(0.35)) / f(SAMPLE_RATE)));
  const samples = new Map(), sampleNames = [], pitches = [];
  for (let k = 0; k < count; k++) {
    if (k > 0) {
      if (buf.length < 32) throw fail(`octave ${k} would be made from only ${buf.length} frames`);
      buf = halve(buf);
    }
    const fileName = `${stem}${k}_${sampleUuids[k]}.wav`;
    samples.set(fileName, toWav(buf));
    sampleNames.push(fileName);
    pitches.push(f0f * 2 ** k);
  }
  const presetBytes = presetTextToBytes(buildPresetText({ name: stem, stem, presetUuid, poolUuid, sampleUuids, date: now, f0: f0f, template: TEMPLATES[part] }));
  const presetName = `${stem}_${presetUuid}.artipreset`, poolFolder = `${stem}_${poolUuid}`;
  // Its own output must pass both checks the transfer runs again before anything is sent.
  const plan = planUserPresetInstall({ part, presetName, presetBytes, samples });
  const gate = checkPresetAgainstTemplate(presetBytes, { presetName, part });
  if (gate.stem !== stem || gate.count !== count || gate.T0 !== T0) throw fail('the template check read back a different name, note or sample count');
  let totalBytes = presetBytes.length;
  for (const b of samples.values()) totalBytes += b.length;
  if (plan.totalBytes !== totalBytes || plan.poolFolder !== poolFolder || plan.wavs.length !== count) throw fail('the install plan does not match the built files');
  return {
    part, title: stem, stem, f0: f0f, T0, count, rootNote: T0, noteName: noteName(T0), presetName, presetBytes, poolFolder,
    samples, sampleNames, pitches, totalBytes, seconds: analysis.seconds ?? 0, createdAt: now.toISOString(),
  };
}

/** buildSound for the Bass: the same files, byte for byte, as before Lead and Chord sounds existed. */
export const buildBassSound = (analysis, opts = {}) => buildSound(analysis, { ...opts, part: 'bass' });
