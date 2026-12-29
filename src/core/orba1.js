// The first Orba ("Orba 1"): what differs from the Orba 2 (docs/ORBA1.md). Pure data and pure functions; the serial
// link itself is serial.js. Facts come from holofermes/orba-console, which drives an Orba 1 over USB:
// - Control does not go over USB MIDI (the Orba 1's MIDI port carries notes only). It goes as raw ArtiComm frames
//   over the Orba 1's USB serial (CDC) interface: [82 01 msgId lenHi lenLo payload… crcHi crcLo], no SysEx, no
//   7-bit packing.
// - It has no sound files to select (it refuses the Orba 2's file select). A sound is applied by writing its values
//   to the audio engine (SET group 02, many [address, value] pairs in one message), then its name to the part's name
//   register so it reads back.
// - Only the registers orba-console reads from an Orba 1 are read here (ORBA1_REGISTER_IDS). registers.js: never read
//   an address that was not seen answered.
import { buildCommandRaw, crc16 } from './vendor/orba-protocol.js';
import { REGISTERS, REG, PART_KEYS } from './registers.js';

export const ORBA1 = 'orba1';
export const ORBA2 = 'orba2';
export const MODEL_NAMES = Object.freeze({ orba1: 'Orba 1', orba2: 'Orba 2' });
export const modelName = model => MODEL_NAMES[model] || MODEL_NAMES.orba2;

/** The Orba 1's USB serial interface (Web Serial filter). The Orba 2 is 34B0:0202 and is never opened. */
export const ORBA1_USB = Object.freeze({ usbVendorId: 0x0000, usbProductId: 0x5740 });
export const isOrba1Usb = info => !!info && Number(info.usbVendorId ?? info.vendorId ?? -1) === ORBA1_USB.usbVendorId && Number(info.usbProductId ?? info.productId ?? -1) === ORBA1_USB.usbProductId;
/** An Orba MIDI port that is not an Orba 2's: "Orba", not "Orba 2". */
export const isOrba1PortName = name => /orba/i.test(String(name || '')) && !/orba\s*2/i.test(String(name || ''));

// ---- registers -------------------------------------------------------------------------------------------------
// What orba-console reads from an Orba 1: the active part, USB port layout, MIDI mode, pitch-bend range, battery, key,
// scale, the names, tempo and quantize. Not here: master volume, speaker, haptics, metronome and the looper state (not
// seen read on an Orba 1), and the mix (fx.*: the Orba 1's mixer sits at other addresses and is not audible).
export const ORBA1_REGISTER_IDS = Object.freeze([
  'activePart', 'usbPortLayout', 'midiMode', 'pitchBendRange', 'battery', 'key', 'scale',
  'songName', 'leadName', 'chordName', 'bassName', 'drumName', 'tempo',
  ...PART_KEYS.map(p => `quantize.${p}`),
]);
const ORBA1_IDS = new Set(ORBA1_REGISTER_IDS);
const ORBA1_REGS = Object.freeze(REGISTERS.filter(r => ORBA1_IDS.has(r.id)));
/** The registers of a model, in read order. */
export const modelRegisters = model => (model === ORBA1 ? ORBA1_REGS : REGISTERS);
export const modelHas = (model, id) => (model === ORBA1 ? ORBA1_IDS.has(id) : Object.hasOwn(REG, id));
export const notOnModel = (model, what) => `${what} is not on the ${modelName(model)}.`;
/** Until a sound is applied, an Orba 1 answers its name registers with the part's own word. */
export const ORBA1_MODE_LABELS = Object.freeze(['Drums', 'Bass', 'Chords', 'Lead']);

// ---- raw frames --------------------------------------------------------------------------------------------------
/** A request as the bytes for the serial port. Ids stay in 00..7E (orba-console sends 7-bit ids). */
export const rawFrame = (payload, msgId) => Uint8Array.from(buildCommandRaw(payload, msgId & 0x7f));
export const ORBA1_MAX_ID = 0x7e;
const MAX_PAYLOAD = 2048;   // far above any reply (a name is 4 + 64 bytes); a longer length is noise

/**
 * Split the serial stream into frames. feed(bytes) -> [{ msgId, payload, crcOk }]. Bytes before a frame start are
 * dropped; a frame whose CRC is wrong is reported (crcOk false) and only its two start bytes are skipped, so a real
 * frame inside it is still found.
 */
export function createRawParser() {
  let buf = [];
  return {
    reset() { buf = []; },
    get pending() { return buf.length; },
    feed(bytes) {
      for (const b of bytes) buf.push(b & 0xff);
      const out = [];
      for (;;) {
        let i = 0;
        while (i < buf.length && !(buf[i] === 0x82 && (i + 1 >= buf.length || buf[i + 1] === 0x01))) i++;
        if (i) buf.splice(0, i);
        if (buf.length < 5) break;
        const len = (buf[3] << 8) | buf[4];
        if (len > MAX_PAYLOAD) { buf.splice(0, 2); continue; }
        const total = 5 + len + 2;
        if (buf.length < total) break;
        const crc = (buf[total - 2] << 8) | buf[total - 1];
        const crcOk = crc === crc16(buf.slice(0, total - 2));
        out.push({ msgId: buf[2], payload: buf.slice(5, 5 + len), crcOk });
        buf.splice(0, crcOk ? total : 2);
      }
      return out;
    },
  };
}

/**
 * Does this frame answer that request? Used only when the frame's id matches no waiting request (an Orba 1 that
 * does not echo ids): a GET is answered by [02, group, address…] of the same register; a SET by anything that is not
 * a register value.
 */
export function answers(request, reply) {
  if (!Array.isArray(request) || !Array.isArray(reply) || !reply.length) return false;
  if (request[0] === 0x02) return reply.length >= 4 && reply[0] === 0x02 && reply[1] === request[1] && reply[2] === request[2] && reply[3] === request[3];
  return reply[0] !== 0x02;
}

// ---- sounds ------------------------------------------------------------------------------------------------------
const GET = 0x02, SET = 0x03;
export const SYNTH_BASE = Object.freeze({ drum: 0x1000, bass: 0x2000, chord: 0x3000, lead: 0x4000 });
const NAME_ADDR = Object.freeze({ lead: 0x0019, chord: 0x001a, bass: 0x001b, drum: 0x001c });
export const ORBA1_NAME_BYTES = 63;
const KEY_RE = /^[\w .()'&!,+-]{1,62}$/;
/** The app's own id of an Orba 1 sound, "<name>.<part>.orba1": the same name exists in several parts. */
export const ORBA1_SOUND_RE = /^([\w .()'&!,+-]{1,62})\.(drum|bass|chord|lead)\.orba1$/;
export const orba1SoundId = (part, key) => `${key}.${part}.orba1`;
export const isOrba1SoundId = id => typeof id === 'string' && ORBA1_SOUND_RE.test(id);

/**
 * The sound table (vendor/orba1-sounds.json) as lookups. Every value is checked once here, so a damaged table can
 * never reach the Orba. -> { list(part), get(id), ids, writes(id), source }
 */
export function createOrba1Sounds(data) {
  const offsets = data?.melodicOffsets, drumAddrs = data?.drumAddrs;
  const isByte = v => Number.isInteger(v) && v >= 0 && v <= 255;
  if (!Array.isArray(offsets) || !offsets.length || offsets.some(o => !Number.isInteger(o) || o < 0 || o > 0x7f)) throw new Error('Orba 1 sounds: bad offsets');
  if (!Array.isArray(drumAddrs) || !drumAddrs.length || drumAddrs.some(a => !Number.isInteger(a) || a < 0x1000 || a > 0x1fff)) throw new Error('Orba 1 sounds: bad drum addresses');
  const byId = new Map(), byPart = { drum: [], bass: [], chord: [], lead: [] };
  for (const part of Object.keys(byPart)) {
    for (const p of data.presets?.[part] || []) {
      const want = part === 'drum' ? drumAddrs.length : offsets.length;
      if (!KEY_RE.test(p?.key || '') || !Array.isArray(p.values) || p.values.length !== want || !p.values.every(isByte)) throw new Error(`Orba 1 sounds: bad entry ${part}/${p?.key}`);
      const e = Object.freeze({ id: orba1SoundId(part, p.key), key: p.key, name: String(p.name || p.key), part, values: Object.freeze([...p.values]) });
      if (byId.has(e.id)) throw new Error(`Orba 1 sounds: ${e.id} twice`);
      byId.set(e.id, e); byPart[part].push(e);
    }
  }
  return {
    source: String(data.source || ''),
    list: part => byPart[part] || [],
    get: id => byId.get(id) || null,
    ids: new Set(byId.keys()),
    /** [[address, value]…] that make this sound. */
    writes(id) {
      const e = byId.get(id);
      if (!e) throw new Error('That sound is not in the Orba 1 list.');
      return e.part === 'drum' ? e.values.map((v, i) => [drumAddrs[i], v]) : e.values.map((v, i) => [SYNTH_BASE[e.part] + offsets[i], v]);
    },
  };
}

/** One SET of the audio engine carrying every [address, value] pair (orba-console: one message, never one per value). */
export function orba1SoundPayload(writes) {
  const out = [SET, 0x02];
  for (const [addr, val] of writes) out.push((addr >> 8) & 0xff, addr & 0xff, val & 0xff);
  return out;
}
/** The sound's name into the part's name register (63 bytes, NUL-padded), so the Orba 1 reports it afterwards. */
export function orba1NamePayload(part, key) {
  const addr = NAME_ADDR[part];
  if (addr == null) throw new Error(`no name register for ${part}`);
  if (!KEY_RE.test(key)) throw new Error(`refusing odd sound name ${key}`);
  const b = new Array(ORBA1_NAME_BYTES).fill(0);
  for (let i = 0; i < key.length; i++) b[i] = key.charCodeAt(i) & 0x7f;
  return [SET, 0x03, (addr >> 8) & 0xff, addr & 0xff, ...b];
}

/**
 * The two Orba 1 sound messages, recognized by shape (the wire guard and the simulated Orba 1 use this):
 * 'sound' = SET 02 with whole [address, value] triples, every address inside one part's sound area (Drum 1000-10FF,
 * Bass 2000-207F, Chord 3000-307F, Lead 4000-407F); 'name' = SET 03 of a part's name register with exactly 63 bytes
 * of plain text. Anything else -> null.
 */
export function orba1SoundKind(payload) {
  const p = Array.from(payload ?? []);
  if (p[0] !== SET) return null;
  if (p[1] === 0x02) {
    const n = (p.length - 2) / 3;
    if (!Number.isInteger(n) || n < 1 || n > 256) return null;
    let area = null;
    for (let i = 2; i < p.length; i += 3) {
      const addr = (p[i] << 8) | p[i + 1], hi = addr & 0xf000, lo = addr & 0x0fff;
      if (hi < 0x1000 || hi > 0x4000 || lo > (hi === 0x1000 ? 0xff : 0x7f)) return null;
      if (area != null && area !== hi) return null;
      area = hi;
    }
    return 'sound';
  }
  if (p[1] === 0x03 && p[2] === 0x00 && p[3] >= 0x19 && p[3] <= 0x1c && p.length === 4 + ORBA1_NAME_BYTES && p.slice(4).every(b => b === 0 || (b >= 0x20 && b < 0x7f))) return 'name';
  return null;
}

export { GET as ORBA1_GET, SET as ORBA1_SET };
