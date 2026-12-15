// Orba 2 songs (.artisong files): a read-only parse, the loop decode, and a MIDI file of a song.
// Pure functions: no DOM, no Node APIs. Nothing here writes a song or talks to the Orba.
//
// A song is XML: <SongEntry name tempo uuid factory readOnly artist description tagList>, a <TuningEntry key name>
// (the key letter and the scale name), then four <Mode name="Drums|Bass|Chords|Lead">, each with one <LoopData>
// and one <PresetRef name fileName fileHash>. Attribute values may sit on the next line (`name=\n "…"`).
//
// LoopData (what the Orba recorded in that part): writeIndex (bytes used), nBars, eventData (base64) and
// eventDataCrc ('ffffffff' when empty). What this module decodes, checked on the 10 loops of the factory songs
// Beach Day, Chillhop Dream and Nova Chill (each walk ends exactly at writeIndex, no unknown event type):
//  - The data is a list of events. Byte 0 of an event: its type in the low 4 bits (the high 4 bits count up
//    from event to event and are ignored). Bytes 1-2: the time since the event before, in ticks, low byte
//    first. A tick is 1/480 of a beat; a loop is nBars x 4 x 480 ticks long.
//  - Type 0 (8 bytes) is a note: [type, dt lo, dt hi, note, velocity, release velocity, length lo, length hi].
//    The note number is the MIDI note (drum loops hold General MIDI drum notes: 36, 38, 42, 49 …). DECODED.
//  - Type 4 (4 bytes, [type, dt lo, dt hi, value]), type 7 (4 bytes, same) and type 6 (4 bytes, small values
//    0-26): controller-like lanes that come with the chord and lead notes. NOT decoded: counted only.
//  - Type 5 (6 bytes, [type, dt lo, dt hi, a, b lo, b hi]): b reads 8187-8192 (8192 is the middle of a pitch
//    bend), so it looks like pitch bend, but that is not checked. NOT decoded: counted only.
//  - lastEventTime and recordStopTime do not match the sum of the times, so they are not used.
//  - Note times often sit one tick before the 16th grid (119, 239 …) and the last note can sit at the very end of
//    the loop (7679 of 7680); they are kept as they are. A note may last past the end of its loop.
// So a MIDI file of a song and the app's playback hold the NOTES only: no controllers, no bends.
// An unknown event type stops the decode at that byte (the notes before it are kept, the rest is reported).

export const LOOP_PPQ = 480;
export const BEATS_PER_BAR = 4;
export const MAX_SONG_CHARS = 512 * 1024;        // a factory song is about 2-10 KB
export const MAX_EVENT_BYTES = 256 * 1024;       // decoded LoopData of one part
/** Event lengths by type (the low 4 bits of byte 0). */
export const EVENT_LEN = Object.freeze({ 0: 8, 4: 4, 5: 6, 6: 4, 7: 4 });
export const NOTE_TYPE = 0;

/** The four parts of a song, in the song's own order, with their MIDI channel (1-16) and wire channel (0-15). */
export const SONG_PARTS = Object.freeze([
  Object.freeze({ mode: 'Drums', part: 'drum', name: 'Drums', channel: 10, wire: 9 }),
  Object.freeze({ mode: 'Bass', part: 'bass', name: 'Bass', channel: 9, wire: 8 }),
  Object.freeze({ mode: 'Chords', part: 'chord', name: 'Chords', channel: 16, wire: 15 }),
  Object.freeze({ mode: 'Lead', part: 'lead', name: 'Lead', channel: 1, wire: 0 }),
]);

const SCALE_NAMES = ['Major', 'Natural Minor', 'Harmonic Minor', 'Melodic Minor', 'Major Pentatonic',
  'Minor Pentatonic', 'Dorian', 'Phrygian', 'Lydian', 'Mixolydian', 'Locrian'];   // as core/registers.js SCALES
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const LETTERS = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const SCALE_ALIASES = { minor: 1, aeolian: 1, ionian: 0, harmonicminor: 2, melodicminor: 3, pentatonic: 4 };

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = s => String(s).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') {
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  }
  return ENT[e] ?? m;
});
/** The attributes of one tag. A value may follow `=` after spaces or a line break. */
export function tagAttrs(tag) {
  const out = {};
  for (const m of String(tag).matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = unescapeXml(m[2]);
  return out;
}
const firstTag = (xml, name) => { const m = new RegExp(`<${name}\\b[^>]*>`, 's').exec(xml); return m ? tagAttrs(m[0]) : null; };
const allTags = (xml, name) => [...xml.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gs'))].map(m => tagAttrs(m[0]));

/** "D" -> 2, "Bb" -> 10, "F#" -> 6. Unknown -> null. */
export function rootOfKey(text) {
  const m = /^\s*([A-Ga-g])\s*([#b]*)\s*$/.exec(String(text ?? ''));
  if (!m) return null;
  let n = LETTERS[m[1].toLowerCase()];
  for (const ch of m[2]) n += ch === '#' ? 1 : -1;
  return ((n % 12) + 12) % 12;
}
/** "Natural Minor" -> 1 (core/registers.js SCALES). Unknown -> null. */
export function scaleOfName(text) {
  const n = String(text ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (!n) return null;
  const i = SCALE_NAMES.findIndex(x => x.toLowerCase().replace(/[^a-z]/g, '') === n);
  return i >= 0 ? i : SCALE_ALIASES[n] ?? null;
}

// ---- base64 (no atob: the tests run in node, the page in Electron) --------------------------------
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));
/** Base64 -> Uint8Array, or null when it is not base64. Spaces and line breaks are skipped. */
export function fromBase64(text) {
  const s = String(text ?? '').replace(/\s+/g, '');
  if (!s) return new Uint8Array(0);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length % 4 === 1) return null;
  const body = s.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((body.length * 3) / 4));
  let o = 0, acc = 0, bits = 0;
  for (const c of body) {
    acc = (acc << 6) | B64_INDEX.get(c);
    bits += 6;
    if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 0xff; }
  }
  return out.subarray(0, o);
}
export function toBase64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 3) {
    const a = u8[i], b = u8[i + 1], c = u8[i + 2];
    s += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)] + (b == null ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]) + (c == null ? '=' : B64[c & 63]);
  }
  return s;
}

/**
 * Decode one part's LoopData events. bytes: Uint8Array (only the first writeIndex bytes are read when given).
 * -> { ok, notes: [{ tick, note, velocity, release, length }], other: { 4: n, 5: n, 6: n, 7: n }, events,
 *      bytesRead, endTick, stoppedAt (byte offset of an unknown or cut event, or null), problem (plain, or null) }
 */
export function decodeLoopEvents(bytes, { writeIndex = null } = {}) {
  const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  const n = Number.isInteger(writeIndex) && writeIndex >= 0 ? Math.min(writeIndex, b.length) : b.length;
  const out = { ok: true, notes: [], other: {}, events: 0, bytesRead: 0, endTick: 0, stoppedAt: null, problem: null };
  if (n > MAX_EVENT_BYTES) return { ...out, ok: false, stoppedAt: 0, problem: `the loop data is larger than ${MAX_EVENT_BYTES} bytes` };
  let i = 0, tick = 0;
  while (i < n) {
    const type = b[i] & 0x0f;
    const len = EVENT_LEN[type];
    if (!len) { out.ok = false; out.stoppedAt = i; out.problem = `an event of unknown type ${type} at byte ${i}`; break; }
    if (i + len > n) { out.ok = false; out.stoppedAt = i; out.problem = `the last event is cut short at byte ${i}`; break; }
    tick += b[i + 1] | (b[i + 2] << 8);
    if (type === NOTE_TYPE) {
      out.notes.push({ tick, note: b[i + 3], velocity: b[i + 4], release: b[i + 5], length: b[i + 6] | (b[i + 7] << 8) });
    } else {
      out.other[type] = (out.other[type] || 0) + 1;
    }
    out.events++;
    i += len;
  }
  out.bytesRead = i;
  out.endTick = tick;
  return out;
}

/** The loop of one Mode: { bars, writeIndex, size, hasLoop, lenTicks, decode, crc, problem }. */
function loopOf(attrs) {
  const bars = Math.max(0, Math.floor(Number(attrs?.nBars) || 0));
  const writeIndex = Math.max(0, Math.floor(Number(attrs?.writeIndex) || 0));
  const raw = fromBase64(attrs?.eventData ?? '');
  const loop = { bars, writeIndex, size: raw ? raw.length : 0, hasLoop: false, lenTicks: bars * BEATS_PER_BAR * LOOP_PPQ, decode: null, crc: attrs?.eventDataCrc ?? null, problem: null };
  if (raw == null) { loop.problem = 'its loop data is not readable (not base64)'; return loop; }
  if (!raw.length || !writeIndex) return loop;                     // an empty part (Nova Chill's Lead says 8 bars but has no data)
  if (!bars) { loop.problem = 'its loop has data but no length in bars'; return loop; }
  loop.decode = decodeLoopEvents(raw, { writeIndex });
  if (raw.length < writeIndex) loop.problem = `its loop data is ${raw.length} bytes, but the song says ${writeIndex}`;
  else if (raw.length > writeIndex) loop.problem = `only the first ${writeIndex} of ${raw.length} loop bytes are used`;
  if (loop.decode.problem) loop.problem = loop.decode.problem;
  loop.hasLoop = loop.decode.notes.length > 0;
  return loop;
}

/**
 * Parse a song's text. Never throws for a bad song: -> { ok, problem } when it is not one.
 * -> { ok: true, name, tempo (BPM or null), key ('D'), root (0-11 or null), scaleName, scale (index or null),
 *      uuid, factory, readOnly, artist, description, tags, parts: [{ part, mode, name, channel, wire,
 *      preset: { name, fileName, fileHash } | null, loop }], problems: [plain text] }
 */
export function parseArtisong(text) {
  if (typeof text !== 'string') return { ok: false, problem: 'it is not text' };
  if (text.length > MAX_SONG_CHARS) return { ok: false, problem: 'it is too large to be a song' };
  const head = firstTag(text, 'SongEntry');
  if (!head) return { ok: false, problem: 'it has no SongEntry, so it is not an Orba song' };
  const tuning = firstTag(text, 'TuningEntry') || {};
  const tempo = Number(head.tempo);
  const problems = [];
  const modes = [...text.matchAll(/<Mode\b([^>]*?)(\/>|>([\s\S]*?)<\/Mode>)/g)].map(m => ({ attrs: tagAttrs(m[1]), body: m[3] || '' }));
  const parts = SONG_PARTS.map(p => {
    const m = modes.find(x => String(x.attrs.name).toLowerCase() === p.mode.toLowerCase());
    const loopAttrs = m ? firstTag(m.body, 'LoopData') : null;
    const ref = m ? firstTag(m.body, 'PresetRef') : null;
    const loop = loopOf(loopAttrs || {});
    if (loop.problem) problems.push(`${p.name}: ${loop.problem}.`);
    return { part: p.part, mode: p.mode, name: p.name, channel: p.channel, wire: p.wire,
      preset: ref && ref.fileName ? { name: ref.name || '', fileName: ref.fileName, fileHash: ref.fileHash ?? null } : null, loop };
  });
  // A song with no Mode parts (the simulated Orba's stand-in songs): its sounds in file order, said so.
  if (!modes.length) {
    const refs = allTags(text, 'PresetRef').filter(r => r.fileName);
    refs.slice(0, 4).forEach((r, i) => { parts[i].preset = { name: r.name || '', fileName: r.fileName, fileHash: r.fileHash ?? null }; });
    if (refs.length) problems.push('The song does not say which part each sound is for. They are shown in file order.');
  }
  const key = String(tuning.key ?? '').trim();
  return {
    ok: true,
    name: String(head.name ?? '').trim() || 'Untitled song',
    tempo: Number.isFinite(tempo) && tempo > 0 ? tempo : null,
    key, root: rootOfKey(key), scaleName: String(tuning.name ?? '').trim(), scale: scaleOfName(tuning.name),
    uuid: head.uuid ?? null, factory: head.factory === '1', readOnly: head.readOnly === '1',
    artist: head.artist ?? '', description: head.description ?? '',
    tags: String(head.tagList ?? '').split(/\s+/).map(t => t.replace(/^#/, '')).filter(Boolean),
    parts, problems,
  };
}

/** "D Natural Minor", or the parts that are known. */
export const keyText = song => [song?.root != null ? NOTE_NAMES[song.root] : song?.key || '', song?.scale != null ? SCALE_NAMES[song.scale] : song?.scaleName || ''].filter(Boolean).join(' ');
/** The parts that hold notes. */
export const loopParts = song => (song?.parts || []).filter(p => p.loop?.hasLoop);

/**
 * The notes of one part's loop as they sound: [{ start, end, note, velocity }] in ticks within one pass, sorted.
 * Notes outside 0-127 are left out; velocity is kept in 1-127. A note lasts at least 1 tick, and ends before the
 * same note starts again in this part (also across the loop's end, so a repeat never overlaps itself).
 */
export function loopNotes(part) {
  const loop = part?.loop;
  if (!loop?.hasLoop || !loop.decode) return [];
  const len = loop.lenTicks;
  const notes = loop.decode.notes
    .filter(x => x.note >= 0 && x.note <= 127)
    .map(x => ({ start: x.tick, end: x.tick + Math.max(1, x.length), note: x.note, velocity: Math.max(1, Math.min(127, x.velocity)) }))
    .sort((a, b) => a.start - b.start || a.note - b.note);
  const byNote = new Map();
  for (const n of notes) { if (!byNote.has(n.note)) byNote.set(n.note, []); byNote.get(n.note).push(n); }
  for (const list of byNote.values()) {
    list.forEach((n, i) => {
      const next = i + 1 < list.length ? list[i + 1].start : list[0].start + len;   // the same note again (next pass)
      if (next > n.start) n.end = Math.min(n.end, next);
    });
  }
  return notes;
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
/** The length of one full turn of every loop together, in bars (their common multiple, at most 64 bars). */
export function songBars(song) {
  const bars = loopParts(song).map(p => p.loop.bars).filter(n => n > 0);
  if (!bars.length) return 0;
  let l = bars[0];
  for (const b of bars.slice(1)) { l = (l * b) / gcd(l, b); if (l > 64) return Math.max(...bars); }
  return l;
}

/**
 * A type-1 MIDI file of a song's loops (notes only), for core/smf.js writeSmf: tracks Drums, Bass, Chords, Lead on
 * channels 10, 9, 16 and 1, the song's tempo, its key, 4/4. Each loop is repeated to fill songBars(song).
 * -> { smf (writeSmf's options), bars, notes } (notes: how many notes the file holds).
 */
export function songSmfPlan(song, { keySignature = null } = {}) {
  const bars = songBars(song);
  const total = bars * BEATS_PER_BAR * LOOP_PPQ;
  let count = 0;
  const tracks = SONG_PARTS.map(sp => {
    const p = (song?.parts || []).find(x => x.part === sp.part);
    const events = [];
    const notes = loopNotes(p);
    const len = p?.loop?.lenTicks || 0;
    if (notes.length && len > 0) {
      for (let pass = 0; pass * len < total; pass++) {
        for (const n of notes) {
          const at = pass * len + n.start;
          if (at >= total) continue;
          events.push({ tick: at + (n.end - n.start), bytes: [0x80, n.note, 0] });
          events.push({ tick: at, bytes: [0x90, n.note, n.velocity] });
          count++;
        }
      }
      // Offs first at a shared tick (a note that ends where the same note starts again), then ons.
      events.sort((a, b) => a.tick - b.tick || (a.bytes[0] & 0xf0) - (b.bytes[0] & 0xf0));
    }
    return { name: sp.name, channel: sp.wire, events };
  });
  const tempo = Math.max(20, Math.min(300, Number(song?.tempo) || 120));
  const keySig = typeof keySignature === 'function' && song?.root != null ? keySignature(song.root, song.scale ?? 0) : null;
  return { smf: { ppq: LOOP_PPQ, tempoBpm: tempo, keySig, timeSig: { num: 4, den: 4 }, name: song?.name || 'Orba song', endTick: total, tracks }, bars, notes: count };
}

/** A file name for a song's MIDI file: letters, digits, spaces and - only. */
export const songFileStem = name => (String(name ?? '').replace(/[^A-Za-z0-9 -]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Orba song');
