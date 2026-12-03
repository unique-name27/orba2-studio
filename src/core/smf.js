// Standard MIDI File (SMF) writer + a small reader. Pure functions: no DOM, no Node APIs.
//
// Writer output is always format 1 (type 1): track 0 is a conductor track (name, time
// signature, tempo, key signature), then one track per part. Every channel event is written
// with its own status byte (no running status) so the files are easy to check by eye.
// The reader understands running status and is good enough for tests and quick inspection.

export const DEFAULT_PPQ = 480;

// Data bytes per channel message, by status high nibble.
const DATA_LEN = { 0x8: 2, 0x9: 2, 0xa: 2, 0xb: 2, 0xc: 1, 0xd: 1, 0xe: 2 };

export const META = { text: 0x01, trackName: 0x03, marker: 0x06, endOfTrack: 0x2f, tempo: 0x51, timeSignature: 0x58, keySignature: 0x59 };

/** Variable-length quantity (0 … 0x0FFFFFFF) as an array of bytes, most significant first. */
export function vlq(value) {
  if (!Number.isInteger(value) || value < 0 || value > 0x0fffffff) throw new RangeError(`VLQ out of range: ${value}`);
  const out = [value & 0x7f];
  let v = value >>> 7;
  while (v > 0) { out.unshift((v & 0x7f) | 0x80); v >>>= 7; }
  return out;
}

/** Read a VLQ at `pos`. Returns { value, length }. */
export function readVlq(bytes, pos = 0) {
  let value = 0;
  for (let n = 0; n < 4; n++) {
    if (pos + n >= bytes.length) throw new RangeError('VLQ runs past the end of the data');
    const b = bytes[pos + n];
    value = (value << 7) | (b & 0x7f);
    if (!(b & 0x80)) return { value, length: n + 1 };
  }
  throw new RangeError('VLQ longer than 4 bytes');
}

/** Milliseconds → ticks at a fixed tempo. */
export function msToTicks(ms, bpm, ppq = DEFAULT_PPQ) {
  return Math.max(0, Math.round((ms * bpm * ppq) / 60000));
}
export function ticksToMs(ticks, bpm, ppq = DEFAULT_PPQ) {
  return (ticks * 60000) / (bpm * ppq);
}

// Scale indices as in core/registers.js SCALES. "Minor-ish" = a minor third above the root.
// 0 Major 1 NatMin 2 HarmMin 3 MelMin 4 MajPent 5 MinPent 6 Dorian 7 Phrygian 8 Lydian 9 Mixolydian 10 Locrian
const MINOR_SCALES = new Set([1, 2, 3, 5, 6, 7, 10]);
// Sharps (+) / flats (−) for a major key on each pitch class, fewest accidentals; F#/Gb → F# (6).
const MAJOR_SF = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];

/**
 * Key signature meta values for a root (0-11, C = 0) and a scale index.
 * Major-ish scales give mi 0; minor-ish give mi 1 with the relative major's accidentals.
 * Modes are written as their plain major/minor key on the same root (D Dorian → D minor).
 */
export function keySignature(root, scale = 0) {
  const r = ((Math.round(Number(root) || 0) % 12) + 12) % 12;
  const mi = MINOR_SCALES.has(scale) ? 1 : 0;
  const sf = mi ? MAJOR_SF[(r + 3) % 12] : MAJOR_SF[r];
  return { sf, mi };
}

const ascii = s => String(s ?? '').replace(/[^\x20-\x7e]/g, '?');
const textBytes = s => Array.from(ascii(s), c => c.charCodeAt(0));
const u32 = n => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const u16 = n => [(n >> 8) & 0xff, n & 0xff];

function metaBytes(type, data) {
  if (!Number.isInteger(type) || type < 0 || type > 0x7f) throw new RangeError(`bad meta type ${type}`);
  return [0xff, type, ...vlq(data.length), ...data];
}

/** One event (without delta time) as bytes. */
function eventBytes(ev, channel) {
  if (ev.meta != null) return metaBytes(ev.meta, Array.from(ev.data || []));
  const b = Array.from(ev.bytes || []);
  if (!b.length) throw new Error('empty MIDI event');
  const st = b[0];
  if (st === 0xf0) {   // SysEx: F0 <len> <data … F7>
    if (b.at(-1) !== 0xf7) throw new Error('SysEx must end with F7');
    return [0xf0, ...vlq(b.length - 1), ...b.slice(1)];
  }
  if (st < 0x80 || st >= 0xf0) throw new Error(`not a channel message: 0x${st.toString(16)}`);
  const need = DATA_LEN[st >> 4];
  if (b.length !== need + 1) throw new Error(`status 0x${st.toString(16)} needs ${need} data bytes, got ${b.length - 1}`);
  for (let i = 1; i < b.length; i++) if (!Number.isInteger(b[i]) || b[i] < 0 || b[i] > 0x7f) throw new Error(`bad data byte ${b[i]}`);
  const status = channel == null ? st : (st & 0xf0) | (channel & 0x0f);
  return [status, ...b.slice(1)];
}

function chunk(id, data) {
  return [...Array.from(id, c => c.charCodeAt(0)), ...u32(data.length), ...data];
}

function trackChunk(events, { name, channel, endTick } = {}) {
  const rows = events.map((e, i) => ({ e, i, tick: Math.max(0, Math.round(Number(e.tick) || 0)) }));
  rows.sort((a, b) => a.tick - b.tick || a.i - b.i);   // stable: equal ticks keep their order
  const data = [];
  let prev = 0;
  if (name != null && name !== '') data.push(0x00, ...metaBytes(META.trackName, textBytes(name)));
  for (const r of rows) {
    data.push(...vlq(r.tick - prev), ...eventBytes(r.e, channel));
    prev = r.tick;
  }
  const end = Math.max(prev, Math.round(Number(endTick) || 0));
  data.push(...vlq(end - prev), 0xff, META.endOfTrack, 0x00);
  return chunk('MTrk', data);
}

/**
 * Build a format-1 SMF.
 * @param o.ppq       ticks per quarter note (default 480)
 * @param o.tempoBpm  tempo for the whole file (default 120)
 * @param o.keySig    {sf: -7…7, mi: 0|1} or null
 * @param o.timeSig   {num, den} (default 4/4)
 * @param o.name      conductor track name (song title)
 * @param o.endTick   optional minimum end-of-track tick for every track
 * @param o.tracks    [{ name, channel?, events: [{ tick, bytes } | { tick, meta, data }] }]
 *                    `channel` (0-15) forces that channel onto every channel message in the track.
 * @returns Uint8Array
 */
export function writeSmf({ ppq = DEFAULT_PPQ, tempoBpm = 120, keySig = null, timeSig = { num: 4, den: 4 }, name = '', endTick = 0, tracks = [] } = {}) {
  if (!Number.isInteger(ppq) || ppq < 1 || ppq > 0x7fff) throw new RangeError(`bad PPQ ${ppq}`);
  const usPerQuarter = Math.round(60000000 / Number(tempoBpm));
  if (!Number.isFinite(usPerQuarter) || usPerQuarter < 1 || usPerQuarter > 0xffffff) throw new RangeError(`bad tempo ${tempoBpm}`);
  if (tracks.length + 1 > 0xffff) throw new RangeError('too many tracks');

  const conductor = [];
  if (timeSig) {
    const dd = Math.log2(timeSig.den);
    if (!Number.isInteger(dd) || dd < 0 || timeSig.num < 1 || timeSig.num > 255) throw new RangeError('bad time signature');
    conductor.push({ tick: 0, meta: META.timeSignature, data: [timeSig.num, dd, 24, 8] });
  }
  conductor.push({ tick: 0, meta: META.tempo, data: [(usPerQuarter >> 16) & 0xff, (usPerQuarter >> 8) & 0xff, usPerQuarter & 0xff] });
  if (keySig) {
    const { sf, mi } = keySig;
    if (!Number.isInteger(sf) || sf < -7 || sf > 7 || (mi !== 0 && mi !== 1)) throw new RangeError('bad key signature');
    conductor.push({ tick: 0, meta: META.keySignature, data: [sf & 0xff, mi] });
  }

  // Chunks are copied in with set(): spreading a whole track into push() passes every byte as an
  // argument and overflows the call stack for long takes (about 120 KB of track data).
  const parts = [chunk('MThd', [...u16(1), ...u16(tracks.length + 1), ...u16(ppq)]), trackChunk(conductor, { name: name || 'Orba 2 Studio', endTick })];
  for (const t of tracks) parts.push(trackChunk(t.events || [], { name: t.name, channel: t.channel, endTick }));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/**
 * Parse an SMF. Returns { format, ntrks, ppq, tempoBpm, keySig, timeSig, tracks:[{ name, length,
 * endTick, runningStatusCount, events:[{ tick, kind:'midi'|'meta'|'sysex', bytes?|type+data? }] }] }.
 */
export function readSmf(input) {
  const b = input instanceof Uint8Array ? input : Uint8Array.from(input);
  let p = 0;
  const need = n => { if (p + n > b.length) throw new RangeError('file ends early'); };
  const id4 = () => { need(4); const s = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]); p += 4; return s; };
  const r32 = () => { need(4); const v = ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3]; p += 4; return v; };
  const r16 = () => { need(2); const v = (b[p] << 8) | b[p + 1]; p += 2; return v; };

  if (id4() !== 'MThd') throw new Error('not a MIDI file (no MThd)');
  const hlen = r32();
  const hStart = p;
  const format = r16(), ntrks = r16(), division = r16();
  if (division & 0x8000) throw new Error('SMPTE time division is not supported');
  p = hStart + hlen;

  const out = { format, ntrks, ppq: division, tempoBpm: null, keySig: null, timeSig: null, tracks: [] };
  while (p < b.length && out.tracks.length < ntrks) {
    const id = id4();
    const len = r32();
    const end = p + len;
    if (end > b.length) throw new RangeError(`chunk ${id} is longer than the file`);
    if (id !== 'MTrk') { p = end; continue; }
    const tr = { name: null, length: len, endTick: 0, runningStatusCount: 0, events: [] };
    let tick = 0, running = null, ended = false;
    while (p < end) {
      const d = readVlq(b, p); p += d.length; tick += d.value;
      need(1);
      let st = b[p];
      if (st === 0xff) {
        need(2);
        const type = b[p + 1]; p += 2;
        const l = readVlq(b, p); p += l.length;
        need(l.value);
        const data = Array.from(b.subarray(p, p + l.value)); p += l.value;
        tr.events.push({ tick, kind: 'meta', type, data });
        if (type === META.trackName && tr.name == null) tr.name = String.fromCharCode(...data);
        if (type === META.tempo && out.tempoBpm == null && data.length === 3) out.tempoBpm = 60000000 / ((data[0] << 16) | (data[1] << 8) | data[2]);
        if (type === META.keySignature && !out.keySig && data.length === 2) out.keySig = { sf: (data[0] << 24) >> 24, mi: data[1] };
        if (type === META.timeSignature && !out.timeSig && data.length >= 2) out.timeSig = { num: data[0], den: 2 ** data[1] };
        running = null;
        if (type === META.endOfTrack) { ended = true; tr.endTick = tick; p = end; }
      } else if (st === 0xf0 || st === 0xf7) {
        p++;
        const l = readVlq(b, p); p += l.length;
        need(l.value);
        tr.events.push({ tick, kind: 'sysex', bytes: [st, ...b.subarray(p, p + l.value)] });
        p += l.value;
        running = null;
      } else {
        if (st < 0x80) {
          if (running == null) throw new Error(`data byte without status at offset ${p}`);
          st = running; tr.runningStatusCount++;
        } else {
          p++; running = st;
        }
        const n = DATA_LEN[st >> 4];
        if (n == null) throw new Error(`unexpected status 0x${st.toString(16)} at offset ${p - 1}`);
        need(n);
        tr.events.push({ tick, kind: 'midi', bytes: [st, ...b.subarray(p, p + n)] });
        p += n;
      }
    }
    if (!ended) tr.endTick = tick;
    p = end;
    out.tracks.push(tr);
  }
  return out;
}

/** Pair note on/off events of a parsed track into notes: [{ channel, note, velocity, start, end }]. */
export function notesOf(track) {
  const open = new Map();
  const notes = [];
  for (const e of track.events) {
    if (e.kind !== 'midi') continue;
    const [st, note, vel] = e.bytes;
    const hi = st & 0xf0, ch = st & 0x0f, k = (ch << 7) | note;
    if (hi === 0x90 && vel > 0) {
      if (!open.has(k)) open.set(k, []);
      open.get(k).push({ channel: ch, note, velocity: vel, start: e.tick });
    } else if (hi === 0x80 || (hi === 0x90 && vel === 0)) {
      const q = open.get(k);
      const n = q?.shift();
      if (n) notes.push({ ...n, end: e.tick });
    }
  }
  return notes.sort((a, b) => a.start - b.start || a.note - b.note);
}
