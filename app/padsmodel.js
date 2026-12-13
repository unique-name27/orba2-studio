// Pads (PC pad player): the pure parts, with no DOM, no Web Audio and no Node APIs, so node tests run them.
// The pad map (which Orba note plays which PC pad), learning a pad, the velocity curve, the factory kit's
// pad samples, sample names in plain words, the saved pad sets, the music-program (DAW) message map, the
// WAV writer and the hits of a saved MIDI take. Nothing here talks to the Orba.
import { readSmf, ticksToMs } from '../core/smf.js';

export const PAD_COUNT = 8;
export const DRUM_CH = 9;                                      // wire channel of the Drum part (MIDI channel 10)
// Every factory kit's TuningEntry (all 48 on the PC, all 32 on the Orba): pads 1-8.
export const FACTORY_PAD_NOTES = Object.freeze([36, 38, 42, 49, 43, 45, 51, 70]);
export const BUMP_NOTE = 39;
export const SHAKE_NOTE = 69;
export const DAW_FIRST_NOTE = 36;                              // pads 1-8 go out as 36-43 (drum-rack style)
export const DAW_BUMP_NOTE = 44;                               // bump goes out as the 9th rack pad, not as pad 4 (39)
export const DAW_CH = 9;                                       // channel 10
export const MAX_VOICES = 32;
export const MAX_PAD_SECONDS = 20;                             // a copied file keeps its first 20 seconds
export const RATE = 48000;
export const ORBA2DRUMS_FILE = 'Orba2Drums_2baa8a91a56d4b97aba80e3167b21e2f.artipreset';
export const SET_NAME_MAX = 40;
export const MAX_SETS = 40;

/** The factory map: the kit notes on the Drum channel, not learned. */
export const defaultMap = () => FACTORY_PAD_NOTES.map(note => ({ note, ch: DRUM_CH, learned: false }));
const isByte7 = v => Number.isInteger(v) && v >= 0 && v <= 127;
const isCh = v => Number.isInteger(v) && v >= 0 && v <= 15;
/** A saved map, checked entry by entry; a bad entry gets its factory note back. */
export function cleanMap(m) {
  const d = defaultMap();
  if (!Array.isArray(m)) return d;
  return d.map((def, i) => {
    const e = m[i];
    if (!e || typeof e !== 'object' || !isByte7(e.note) || !isCh(e.ch)) return def;
    return { note: e.note, ch: e.ch, learned: e.learned === true };
  });
}
export const isDefaultMap = m => cleanMap(m).every((e, i) => e.note === FACTORY_PAD_NOTES[i] && e.ch === DRUM_CH && !e.learned);
/** The map with the Drum sound's own pad notes (8 notes) on every pad that was not learned (a learned pad keeps its note). */
export function withPadNotes(m, notes) {
  const c = cleanMap(m);
  if (!Array.isArray(notes) || notes.length !== PAD_COUNT || !notes.every(isByte7)) return c;
  return c.map((e, i) => (e.learned ? e : { ...e, note: notes[i] }));
}

/**
 * The pad (0-7) a note plays, or -1. channel: the wire channel 0-15 (the status byte's low nibble), or
 * null for any channel. A factory entry also matches on any channel while the Orba is in MPE or single
 * MIDI mode (midiMode 1 or 2) and the Drum part is active: those modes move every part off its own channel.
 * A learned entry matches only its own note and channel.
 */
export function padForNote(map, note, channel, { midiMode = 0, drumActive = false } = {}) {
  for (let i = 0; i < PAD_COUNT; i++) {
    const e = map?.[i];
    if (!e || e.note !== note) continue;
    if (channel == null || e.ch === channel) return i;
    if (!e.learned && (midiMode === 1 || midiMode === 2) && drumActive) return i;
  }
  return -1;
}

/** Is a tap from the Drum part? Per-part mode: its channel (10). Other modes: only while the Drum part is active. */
export function tapIsDrum(ch, { midiMode = 0, drumActive = false } = {}) {
  if ((midiMode ?? 0) === 0) return ch === DRUM_CH;
  return !!drumActive;
}

/**
 * The map after learning: pad gets note + channel. A pad that had that note and channel already gets this
 * pad's old note (the two swap), so one tap never plays two pads.
 */
export function learnInto(map, pad, note, ch) {
  const m = cleanMap(map);
  if (!(pad >= 0 && pad < PAD_COUNT) || !isByte7(note) || !isCh(ch)) return m;
  const old = m[pad];
  const other = m.findIndex((e, i) => i !== pad && e.note === note && e.ch === ch);
  if (other >= 0) m[other] = { note: old.note, ch: old.ch, learned: true };
  m[pad] = { note, ch, learned: true };
  return m;
}

/**
 * A gentle loudness curve: the Orba's real hits are soft (velocities 15-92, half under 40), so a soft hit
 * must still be heard. 1 -> about 0.15, 35 -> 0.56, 64 -> 0.73, 127 -> 1.
 */
export const velocityGain = v => {
  const x = Math.max(1, Math.min(127, Number(v) || 0)) / 127;
  return 0.1 + 0.9 * Math.pow(x, 0.6);
};
/**
 * Radiate (CC74 0-127) -> a low-pass cutoff in Hz: 0 leaves the sound open (20 kHz), 127 makes it dark
 * (about 310 Hz). 0 is open on purpose: what the Orba sends for radiate at rest is not known, and a rest
 * value must never muffle the pads.
 */
export const radiateCutoff = v => 20000 * Math.pow(2, -6 * Math.max(0, Math.min(127, Number(v) || 0)) / 127);
/** Press (channel pressure 0-127) -> the swell gain of ringing hits: 1 (no press) to 1.8. */
export const pressSwell = v => 1 + 0.8 * Math.max(0, Math.min(127, Number(v) || 0)) / 127;
/** Vibrato (pitch bend -8192..8191) -> the playback rate of the next hits, up to 2 semitones each way. */
export const bendRate = v => Math.pow(2, (2 * Math.max(-8192, Math.min(8191, Number(v) || 0)) / 8192) / 12);

// ---- music program (DAW) messages ------------------------------------------------------------------
/**
 * What goes to the music program for one Orba message, or null. Pad notes (pad 0-7) go out as fixed notes
 * 36-43 on channel 10; bump (note 39 on the Drum channel, not a pad) as note 44; every other channel
 * message as it is. Never SysEx or other system messages, and never Program Change (the Orba sends a burst
 * of them on all 16 channels when the part changes, which would switch the music program's sounds).
 */
export function dawMessage(bytes, pad = -1) {
  const b = Array.from(bytes || []);
  if (!b.length) return null;
  const st = b[0];
  if (!(st >= 0x80 && st < 0xf0)) return null;
  const hi = st & 0xf0, ch = st & 0x0f;
  const need = hi === 0xc0 || hi === 0xd0 ? 2 : 3;
  if (b.length < need || b.slice(1, need).some(x => !isByte7(x))) return null;
  if (hi === 0xc0) return null;
  if ((hi === 0x90 || hi === 0x80) && pad >= 0 && pad < PAD_COUNT) return [hi | DAW_CH, DAW_FIRST_NOTE + pad, b[2]];
  if ((hi === 0x90 || hi === 0x80) && ch === DRUM_CH && b[1] === BUMP_NOTE) return [hi | DAW_CH, DAW_BUMP_NOTE, b[2]];
  return b.slice(0, need);
}
/** All notes off for a music program: CC123 and CC120 on all 16 channels. */
export function dawAllOff() {
  const out = [];
  for (let ch = 0; ch < 16; ch++) out.push([0xb0 | ch, 123, 0], [0xb0 | ch, 120, 0]);
  return out;
}
/** A port this app must never send pad notes to: the Orba's own ports (by name or by id). */
export const isOrbaPortName = name => /orba|artiphon/i.test(String(name ?? ''));

// ---- the factory kit's pad samples -----------------------------------------------------------------
const attrsOf = tag => { const o = {}; for (const m of tag.matchAll(/([\w:.-]+)="([^"]*)"/g)) o[m[1]] = m[2]; return o; };
const SAMPLE_FILE_RE = /^[A-Za-z0-9][\w .()-]{0,120}\.wav$/i;
const POOL_RE = /^[A-Za-z0-9][\w -]{0,60}$/;
/**
 * The 8 pad samples of a kit preset (Orba2Drums), read from its text: pad k's note (TuningEntry tuning),
 * the SampleDrumPatch with that midiNote, and the SampledSound with that patch's index (SampleDrumPatch k
 * plays sampleIndex k). -> [{ pool, sub, file } | null] x 8 (null: that pad has no sample).
 */
export function kitPadSamples(xml) {
  const text = String(xml ?? '');
  const tune = /<TuningEntry\b[^>]*>/s.exec(text);
  const notes = tune ? String(attrsOf(tune[0]).tuning || '').split(',').map(s => Number(s.trim())) : [];
  const pads = notes.length === PAD_COUNT && notes.every(isByte7) ? notes : [...FACTORY_PAD_NOTES];
  const sdp = [...text.matchAll(/<SampleDrumPatch\b[^>]*>/gs)].map(m => attrsOf(m[0]));
  const sounds = new Map([...text.matchAll(/<SampledSound\b[^>]*>/gs)].map(m => attrsOf(m[0])).map(a => [Number(a.sampleIndex), a]));
  return pads.map(note => {
    const p = sdp.find(a => Number(a.midiNote) === note);
    const s = p ? sounds.get(Number(p.index)) : null;
    if (!s || !SAMPLE_FILE_RE.test(s.fileName || '') || !POOL_RE.test(s.pool || '') || !POOL_RE.test(s.subdirectory || '')) return null;
    return { pool: s.pool, sub: s.subdirectory, file: s.fileName };
  });
}

// Plain names for the factory drum samples on the PC (their file names are cut short and carry an id).
const SAMPLE_WORDS = [
  [/^orba2_factory_drums_1_kick/i, 'Kick'], [/^orba2_factory_drums_10_kic/i, 'Kick 2'],
  [/^orba2_factory_drums_2_snar/i, 'Snare'], [/^orba2_factory_drums_11_sna/i, 'Snare 2'], [/^orba_snare_withlinn/i, 'Snare 3'],
  [/^orba2_factory_drums_3_hat/i, 'Closed hi-hat'], [/^orba2_factory_drums_12_hat/i, 'Closed hi-hat 2'], [/^drums_factory_hat_mon/i, 'Closed hi-hat 3'],
  [/^orba2_factory_drums_4_hato/i, 'Open hi-hat'], [/^orba2_factory_drums_13_hat/i, 'Open hi-hat 2'], [/^drums_factory_hatopen_mon/i, 'Open hi-hat 3'],
  [/^orba2_factory_drums_5_toml/i, 'Low tom'], [/^orba_tom_low/i, 'Low tom 2'], [/^orba2_factory_drums_6_tomh/i, 'High tom'],
  [/^orba2_factory_drums_14_tom/i, 'Tom'], [/^orba2_factory_drums_15_tom/i, 'Tom 2'],
  [/^orba2_factory_drums_7_cong/i, 'Conga'], [/^orba2_factory_drums_8_shak/i, 'Shaker'], [/^orba2_factory_drums_9_snap/i, 'Finger snap'],
  [/^orba2_factory_drums_16_dje/i, 'Djembe'], [/^orba2_factory_drums_17_woo/i, 'Wood block'],
  [/^BROTHERSK_cymbal_crash/i, 'Crash cymbal'], [/^clap_14/i, 'Clap'], [/^yea_3/i, 'Voice: yeah'],
];
/** A factory sample's name in plain words: a known one by its start, any other from its file name. */
export function sampleLabel(file) {
  const f = String(file ?? '');
  for (const [re, w] of SAMPLE_WORDS) if (re.test(f)) return w;
  const stem = f.replace(/\.wav$/i, '').replace(/_[0-9a-f]{32}$/i, '').replace(/_[0-9a-f]{4,}$/i, '').replace(/[_-]+/g, ' ').trim();
  return stem ? stem[0].toUpperCase() + stem.slice(1) : 'Sound';
}

// ---- pad sets ---------------------------------------------------------------------------------------
const CTRL_RE = /[\u0000-\u001f\u007f]/g;
/** A set name: one line, at most 40 letters; empty -> null. */
export const cleanName = s => { const t = String(s ?? '').replace(CTRL_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, SET_NAME_MAX); return t || null; };
const ID_RE = /^[a-z0-9]{6,32}$/;
const SOUND_ID_RE = /^[A-Za-z0-9]{1,9}_[0-9a-f]{32}$/;
/**
 * One pad's sound as saved, checked; null = no sound.
 * { kind: 'builtin', id } | { kind: 'factory', pool, sub, file } | { kind: 'mine', id } | { kind: 'copy', id }, each with a name.
 */
export function cleanSlot(s, builtinIds = null) {
  if (!s || typeof s !== 'object') return null;
  const name = cleanName(s.name) || 'Sound';
  if (s.kind === 'builtin' && typeof s.id === 'string' && /^[a-z]{2,12}$/.test(s.id) && (!builtinIds || builtinIds.includes(s.id))) return { kind: 'builtin', id: s.id, name };
  if (s.kind === 'factory' && POOL_RE.test(s.pool || '') && POOL_RE.test(s.sub || '') && SAMPLE_FILE_RE.test(s.file || '')) return { kind: 'factory', pool: s.pool, sub: s.sub, file: s.file, name };
  if (s.kind === 'mine' && SOUND_ID_RE.test(s.id || '')) return { kind: 'mine', id: s.id, name };
  if (s.kind === 'copy' && ID_RE.test(s.id || '')) return { kind: 'copy', id: s.id, name };
  return null;
}
export function cleanSet(s, builtinIds = null) {
  if (!s || typeof s !== 'object' || !ID_RE.test(s.id || '')) return null;
  const pads = Array.from({ length: PAD_COUNT }, (_, i) => cleanSlot(Array.isArray(s.pads) ? s.pads[i] : null, builtinIds));
  return { id: s.id, name: cleanName(s.name) || 'Pad set', pads };
}
/** The saved pads file, checked: { v: 1, map, current, sets }. A file that does not check out gives null. */
export function cleanStore(o, builtinIds = null) {
  if (!o || typeof o !== 'object' || o.v !== 1 || !Array.isArray(o.sets)) return null;
  const sets = [];
  for (const s of o.sets.slice(0, MAX_SETS)) { const c = cleanSet(s, builtinIds); if (c && !sets.some(x => x.id === c.id)) sets.push(c); }
  if (!sets.length) return null;
  const current = sets.some(x => x.id === o.current) ? o.current : sets[0].id;
  return { v: 1, map: cleanMap(o.map), current, sets };
}
/** The copied sounds no set uses any more (their files can go). */
export function unusedCopies(store, ids) {
  const used = new Set();
  for (const s of store?.sets || []) for (const p of s.pads) if (p?.kind === 'copy') used.add(p.id);
  return [...ids].filter(id => !used.has(id));
}
/** A name for a new set that no set has yet: "My set 2", "My set 3"… */
export function freshSetName(sets, base = 'My set') {
  const names = new Set((sets || []).map(s => s.name.toLowerCase()));
  for (let n = 2; n < 1000; n++) { const t = `${base} ${n}`; if (!names.has(t.toLowerCase())) return t; }
  return base;
}

// ---- WAV -------------------------------------------------------------------------------------------
/** Float samples (-1..1) -> a canonical 44-byte header mono 16-bit PCM WAV at `rate`. */
export function wavBytes(x, rate = RATE) {
  const n = x?.length || 0;
  const out = new Uint8Array(44 + 2 * n), v = new DataView(out.buffer);
  const tag = (o, s) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + 2 * n, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, 2 * n, true);
  for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, x[i] || 0)); v.setInt16(44 + 2 * i, Math.round(s * 32767), true); }
  return out;
}
/** The peak of a signal and the gain that keeps it under 0.99 (never louder than it was). */
export const limitGain = x => { let p = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; } return p > 0.99 ? 0.99 / p : 1; };

/**
 * The PC pad hits in a saved take (the capture engine's MIDI bytes): [{ t (seconds from the file start),
 * pad, vel }], time order. toPad(note, channel) gives the pad or -1, as the pads engine maps live hits.
 */
export function hitsFromSmf(bytes, toPad) {
  const smf = readSmf(bytes);
  const bpm = smf.tempoBpm || 120, ppq = smf.ppq || 480;
  const hits = [];
  for (const tr of smf.tracks) {
    for (const e of tr.events) {
      if (e.kind !== 'midi') continue;
      const [st, note, vel] = e.bytes;
      if ((st & 0xf0) !== 0x90 || !(vel > 0)) continue;
      const pad = toPad(note, st & 0x0f);
      if (pad >= 0 && pad < PAD_COUNT) hits.push({ t: ticksToMs(e.tick, bpm, ppq) / 1000, pad, vel });
    }
  }
  return hits.sort((a, b) => a.t - b.t || a.pad - b.pad);
}
/**
 * How many frames a WAV of these hits needs: from the first hit to the end of the last sound to ring out,
 * plus a short tail, at most maxSeconds. lens[pad] = the pad sound's length in frames.
 */
export function renderFrames(hits, lens, { rate = RATE, tail = 0.25, maxSeconds = 130 } = {}) {
  if (!hits.length) return 0;
  const t0 = hits[0].t;
  let end = 0;
  for (const h of hits) end = Math.max(end, (h.t - t0) + (lens[h.pad] || 0) / rate);
  return Math.ceil(Math.min(maxSeconds, end + tail) * rate);
}

// ---- base64 (the pads' copied sounds are kept as text in userData/pads) ------------------------------
export function toBase64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  if (typeof btoa === 'function') return btoa(s);
  return globalThis.Buffer.from(u8).toString('base64');
}
export function fromBase64(text) {
  const t = String(text ?? '');
  if (typeof atob === 'function') { const s = atob(t); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; }
  return new Uint8Array(globalThis.Buffer.from(t, 'base64'));
}
/** A random id for a set or a copied sound (lower-case letters and digits). */
export const newId = (rand = Math.random) => Array.from({ length: 16 }, () => '0123456789abcdefghijklmnopqrstuvwxyz'[Math.floor(rand() * 36)]).join('');
