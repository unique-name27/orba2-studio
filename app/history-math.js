// Pure maths for the Note history additions (package history): a take's notes as a piano roll, the beat cuts,
// one loop pass from the looper's bars and tempo, a 16-bit PCM store, a WAV writer and a sample-rate converter.
// No DOM and no device: test/history.test.mjs runs all of it in node.

export const BEATS_PER_BAR = 4;
/** Top to bottom in the roll: the high parts above the low ones. */
export const ROLL_ORDER = ['lead', 'chord', 'bass', 'drum'];
export const PART_WORDS = { lead: 'Lead', chord: 'Chord', bass: 'Bass', drum: 'Drum' };
/** Without a loop length from the looper, one "pass" is this many bars at today's tempo. */
export const FALLBACK_BARS = 4;
export const WAV_RATE = 48000;
/** A sound recording stops (and is saved) by itself after this long. */
export const MAX_REC_MS = 10 * 60 * 1000;

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** MIDI note -> "C4" (middle C = 60). */
export const noteName = n => `${NOTE_NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;
/** A tempo the files can use: 20-300 BPM, 120 when unknown. */
export const bpmOf = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.max(20, Math.min(300, n)) : 120; };
const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));
const EPS = 1e-9;

// ---- piano roll -------------------------------------------------------------------------------------

/**
 * Notes from a time-ordered list of { t, b } events (the capture engine's collect() output): each note-on paired
 * with its note-off. partOf(ch) names the lane (a part key, or any other string for other MIDI modes).
 * A note struck again before its release ends there; one still sounding at the end ends at the last event.
 * Channels in `oneShot` (drum hits) are drawn at most ONE_SHOT_MS long, like the files give them.
 */
export const ONE_SHOT_MS = 250;
export function rollNotes(events, partOf = ch => `ch${ch + 1}`, oneShot = null) {
  const open = new Map(), out = [];
  let lastT = 0;
  const close = (k, t) => { const n = open.get(k); open.delete(k); n.off = Math.max(n.on, oneShot?.has(n.ch) ? Math.min(t, n.on + ONE_SHOT_MS) : t); out.push(n); };
  for (const e of events || []) {
    const b = e.b, hi = b[0] & 0xf0, ch = b[0] & 0x0f, k = (ch << 7) | (b[1] & 0x7f);
    lastT = e.t;
    if (hi === 0x90 && b[2] > 0) {
      if (open.has(k)) close(k, e.t);
      open.set(k, { ch, part: partOf(ch), note: b[1], vel: b[2], on: e.t, off: e.t });
    } else if ((hi === 0x80 || (hi === 0x90 && b[2] === 0)) && open.has(k)) close(k, e.t);
  }
  for (const k of [...open.keys()]) close(k, lastT);
  return out.sort((a, b) => a.on - b.on || a.note - b.note);
}

/** The lanes' order: parts in ROLL_ORDER first, then any other lane (channels) by name. */
export function laneOrder(keys) {
  const rank = k => { const i = ROLL_ORDER.indexOf(k); return i >= 0 ? i : 10; };
  return [...new Set(keys)].sort((a, b) => rank(a) - rank(b) || String(a).localeCompare(String(b), 'en', { numeric: true }));
}
/** A lane's name in words: Lead, Chord, Bass, Drum, or "Channel 5". */
export const laneName = key => PART_WORDS[key] || (/^ch(\d+)$/.test(key) ? `Channel ${key.slice(2)}` : String(key));

/**
 * Where everything goes in a roll of `width` x `height` CSS px: a label column (the part names), a top axis
 * (bar numbers) and one lane per part, each with its own pitch range (at least `minRows` semitones tall).
 * Time runs from t0 to t1 (ms) across the plot. Returns { plot, lanes, rects, beats, xOf }.
 */
export function rollLayout(notes, { width, height, t0, t1, beatMs, labelW = 76, axisH = 22, laneGap = 6, minRows = 7 } = {}) {
  const W = Math.max(1, Number(width) || 1), H = Math.max(1, Number(height) || 1);
  const span = Math.max(1, (t1 ?? 0) - (t0 ?? 0));
  const lw = Math.min(labelW, Math.floor(W / 3));
  const plot = { x: lw, y: axisH, w: Math.max(1, W - lw), h: Math.max(1, H - axisH) };
  const xOf = t => plot.x + ((t - t0) / span) * plot.w;
  const keys = laneOrder((notes || []).map(n => n.part));
  const n = keys.length;
  const laneH = n ? Math.max(1, (plot.h - laneGap * (n - 1)) / n) : plot.h;
  const lanes = keys.map((key, i) => {
    const own = notes.filter(x => x.part === key);
    let lo = Math.min(...own.map(x => x.note)), hi = Math.max(...own.map(x => x.note));
    const rows = hi - lo + 1;
    if (rows < minRows) { const extra = minRows - rows; lo -= Math.floor(extra / 2); hi += Math.ceil(extra / 2); }
    const top = plot.y + i * (laneH + laneGap);
    return { key, name: laneName(key), top, height: laneH, lo, hi, rowH: laneH / (hi - lo + 1), count: own.length,
      low: Math.min(...own.map(x => x.note)), high: Math.max(...own.map(x => x.note)) };
  });
  const byKey = new Map(lanes.map(l => [l.key, l]));
  const rects = (notes || []).map(x => {
    const l = byKey.get(x.part);
    const left = xOf(x.on), right = xOf(x.off);
    return { x: left, y: l.top + (l.hi - x.note) * l.rowH, w: Math.max(3, right - left), h: Math.max(2, l.rowH - 1), part: x.part, note: x.note, vel: x.vel, on: x.on };
  });
  const beats = [];
  const bm = Number(beatMs) > 0 ? Number(beatMs) : span;
  // A very long take: every 2nd, 4th, 8th… beat (always on the bars), never more than 2000 lines.
  let stride = 1;
  while (span / bm / stride > 2000) stride *= 2;
  for (let k = 0; k * bm <= span + EPS; k += stride) {
    const bar = k % BEATS_PER_BAR === 0;
    beats.push({ n: k, x: xOf(t0 + k * bm), bar, label: bar ? String(k / BEATS_PER_BAR + 1) : '' });
  }
  return { plot, lanes, rects, beats, xOf };
}

// ---- beat cuts ---------------------------------------------------------------------------------------

/**
 * The part of a take that is kept after cutting `startCut` beats from its start and `endCut` from its end
 * (one beat per press, on the beat grid that starts at the take's first note, t0). With no end cut the take
 * keeps its own end (t1); the first end cut stops on the last whole beat at least a quarter beat before t1,
 * so every press is seen. At least one beat is always kept (a take shorter than 1.25 beats cannot be cut).
 * The cut counts are clamped. Returns the kept range in ms (from, to) and beats, and which presses can go on.
 */
export function cutRange({ t0 = 0, t1 = 0, bpm = 120, startCut = 0, endCut = 0 } = {}) {
  const beatMs = 60000 / bpmOf(bpm);
  const total = Math.max(0, (t1 - t0) / beatMs);
  const last = Math.max(0, Math.floor(total - 0.25 + EPS));        // the last whole beat an end cut can stop on
  const startMax0 = Math.max(0, Math.floor(total - 1 + EPS));      // with no end cut
  const s = clampInt(startCut, 0, startMax0);
  const e = clampInt(endCut, 0, Math.max(0, last - s));
  const endBeat = e === 0 ? total : last - e + 1;
  const startMax = e === 0 ? startMax0 : last - e;
  return {
    beatMs, total, startCut: s, endCut: e, startBeat: s, endBeat,
    from: t0 + s * beatMs, to: e === 0 ? t1 : t0 + endBeat * beatMs,
    keptBeats: endBeat - s, cut: s > 0 || e > 0,
    canStartEarlier: s > 0, canStartLater: s + 1 <= startMax,
    canEndEarlier: e + 1 <= last - s, canEndLater: e > 0,
  };
}
/** How many of these notes start inside [from, to). */
export const keptNotes = (notes, from, to) => (notes || []).filter(n => n.on >= from - EPS && n.on < to - EPS).length;
/** "2 beats" / "1 beat" / "1.5 beats". */
export const beatsWords = b => { const v = Math.round(b * 10) / 10; return `${v} beat${v === 1 ? '' : 's'}`; };

// ---- one loop pass -----------------------------------------------------------------------------------

/**
 * One pass of the loop the Orba is playing, ending at `now` (performance.now() ms). The length is the looper's
 * loop (loop.beats, from Timed record) at today's tempo, or FALLBACK_BARS bars when the looper does not know it
 * (known: false). With an anchor (the moment the looper started that loop, at the same tempo) the pass is the
 * last whole one since then (aligned: true); otherwise it simply ends now.
 */
export function loopPass({ now, bpm, loop = null, anchor = null, fallbackBars = FALLBACK_BARS } = {}) {
  const b = bpmOf(bpm);
  const beatMs = 60000 / b;
  const known = !!(loop && Number(loop.beats) > 0);
  const beats = known ? Number(loop.beats) : fallbackBars * BEATS_PER_BAR;
  const ms = beats * beatMs;
  let to = now, aligned = false;
  if (known && anchor && Number.isFinite(anchor.at) && Math.abs(bpmOf(anchor.bpm ?? b) - b) < 0.01 && now - anchor.at >= ms) {
    to = anchor.at + Math.floor((now - anchor.at) / ms + EPS) * ms;
    aligned = true;
  }
  return { known, aligned, beats, bars: beats / BEATS_PER_BAR, bpm: b, beatMs, ms, from: to - ms, to };
}

// ---- PCM, WAV and sample rates -------------------------------------------------------------------------

/** Float samples (-1..1) to 16-bit integers, clipped and rounded. */
export function floatToInt16(f32, out = new Int16Array(f32.length)) {
  for (let i = 0; i < f32.length; i++) {
    const s = f32[i] > 1 ? 1 : f32[i] < -1 ? -1 : (f32[i] || 0);
    out[i] = Math.round(s < 0 ? s * 32768 : s * 32767);
  }
  return out;
}

/**
 * Where a recording keeps its sound while it runs: chunks of 16-bit samples, one Int16Array per channel.
 * push(floatChannels) takes one block from the audio thread (1 or 2 Float32Arrays of the same length); a mono
 * block in a stereo store is used for both sides. Keeps the peak of the newest block (0..1), whether any sample
 * hit full scale (clipped), and stops taking blocks at maxFrames (full: true).
 */
export function createPcmStore({ channels = 1, maxFrames = Infinity } = {}) {
  const store = {
    channels: Math.max(1, Math.min(2, channels | 0)), chunks: [], frames: 0, peak: 0, clipped: false, full: false,
    push(block) {
      if (store.full || !block?.length || !block[0]?.length) return 0;
      const room = maxFrames - store.frames;
      const n = Math.min(block[0].length, room);
      if (n <= 0) { store.full = true; return 0; }
      const chunk = [];
      let peak = 0;
      for (let c = 0; c < store.channels; c++) {
        const src = (block[c] || block[0]).subarray(0, n);
        for (let i = 0; i < n; i++) { const a = Math.abs(src[i]); if (a > peak) peak = a; }
        chunk.push(floatToInt16(src));
      }
      store.chunks.push(chunk);
      store.frames += n;
      store.peak = Math.min(1, peak);
      if (peak >= 0.999) store.clipped = true;
      if (store.frames >= maxFrames) store.full = true;
      return n;
    },
  };
  return store;
}

/**
 * A 16-bit PCM WAV file (RIFF, 44-byte header) from chunks of samples: chunks = [[ch0, ch1?], ...], each an
 * Int16Array per channel, all of one chunk the same length. Channels are interleaved.
 */
export function wavBytes(chunks, { channels = 1, sampleRate = WAV_RATE } = {}) {
  const ch = Math.max(1, Math.min(2, channels | 0));
  let frames = 0;
  for (const c of chunks || []) frames += c?.[0]?.length || 0;
  const dataLen = frames * ch * 2;
  const out = new Uint8Array(44 + dataLen);
  const v = new DataView(out.buffer);
  const ascii = (at, s) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
  ascii(0, 'RIFF'); v.setUint32(4, 36 + dataLen, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
  ascii(36, 'data'); v.setUint32(40, dataLen, true);
  let o = 44;
  for (const c of chunks || []) {
    const n = c?.[0]?.length || 0;
    for (let i = 0; i < n; i++) for (let k = 0; k < ch; k++) { v.setInt16(o, (c[k] || c[0])[i], true); o += 2; }
  }
  return out;
}

/**
 * A streaming sample-rate converter (windowed sinc, Blackman window, each phase normalised to a gain of 1).
 * push(samples) returns the converted samples it can give so far; flush() returns the rest, so the output is
 * round(input length x toRate / fromRate) samples in all. Equal rates copy the input.
 */
export function createResampler(fromRate, toRate, { taps = 16, phases = 512 } = {}) {
  const f = Number(fromRate), t = Number(toRate);
  if (!(f > 0 && t > 0)) throw new Error('bad sample rates');
  if (f === t) return { push: x => Float32Array.from(x), flush: () => new Float32Array(0) };
  const step = f / t;                     // input samples per output sample
  const fc = Math.min(1, t / f);          // low-pass for a lower output rate
  const half = Math.ceil(taps / fc);      // kernel half width, in input samples
  const width = 2 * half;
  const table = [];
  for (let p = 0; p <= phases; p++) {
    const frac = p / phases, row = new Float32Array(width);
    let sum = 0;
    for (let k = 0; k < width; k++) {
      const x = frac + half - 1 - k;      // distance from the output point to input tap k
      const sx = fc * x;
      const sinc = Math.abs(sx) < 1e-12 ? 1 : Math.sin(Math.PI * sx) / (Math.PI * sx);
      const r = x / half;
      const win = Math.abs(r) >= 1 ? 0 : 0.42 + 0.5 * Math.cos(Math.PI * r) + 0.08 * Math.cos(2 * Math.PI * r);
      row[k] = fc * sinc * win;
      sum += row[k];
    }
    if (sum) for (let k = 0; k < width; k++) row[k] /= sum;
    table.push(row);
  }
  let buf = new Float32Array(half);       // leading silence, so the first outputs have their left taps
  let bufStart = -half;                   // input index of buf[0]
  let produced = 0, total = 0;
  const append = x => { const nb = new Float32Array(buf.length + x.length); nb.set(buf); nb.set(x, buf.length); buf = nb; };
  const run = limit => {
    const out = [];
    const end = bufStart + buf.length;
    while (produced < limit) {
      const pos = produced * step;
      const i0 = Math.floor(pos + EPS);
      if (i0 + half >= end) break;
      const row = table[Math.round((pos - i0) * phases)] || table[phases];
      const base = i0 - half + 1 - bufStart;
      let acc = 0;
      for (let k = 0; k < width; k++) acc += buf[base + k] * row[k];
      out.push(acc);
      produced++;
    }
    const keepFrom = Math.floor(produced * step + EPS) - half + 1;
    if (keepFrom > bufStart) { buf = buf.slice(keepFrom - bufStart); bufStart = keepFrom; }
    return Float32Array.from(out);
  };
  return {
    push(x) { if (!x?.length) return new Float32Array(0); total += x.length; append(x); return run(Infinity); },
    flush() { append(new Float32Array(half + 1)); return run(Math.round(total * t / f)); },
  };
}

/** Int16 chunks at one rate to Int16 chunks at another (each channel through its own converter). */
export function resampleChunks(chunks, channels, fromRate, toRate) {
  if (fromRate === toRate) return chunks;
  const rs = Array.from({ length: channels }, () => createResampler(fromRate, toRate));
  const toF = a => { const f = new Float32Array(a.length); for (let i = 0; i < a.length; i++) f[i] = a[i] / 32768; return f; };
  const out = [];
  const add = parts => { const n = Math.min(...parts.map(p => p.length)); if (n > 0) out.push(parts.map(p => floatToInt16(p.subarray(0, n)))); };
  for (const c of chunks) add(rs.map((r, k) => r.push(toF(c[k] || c[0]))));
  add(rs.map(r => r.flush()));
  return out;
}

/** "0:07", "1:23", "10:00". */
export const clockOf = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
