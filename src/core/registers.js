// Register map for the Orba 2 control protocol.
//
// SAFETY: this table is the ONLY set of addresses the app will ever read or write.
// Every address here is documented in holofermes/orba-protocol SPEC.md and was read
// back successfully from the user's unit (docs/device-baseline-2026-11-28.txt).
// Writes are validated against `values`/`min`/`max` before anything is sent.
// Never add an address you have not seen documented: blind reads have rebooted units.
// The one exception: the firmware version read (SYSTEM_INFO) and partScale.* below, taken from what Artiphon Connect
// itself sends (docs/RESEARCH.md "Firmware 1.3 scale"); partScale.* is only ever sent to an Orba on firmware 1.3.0+.

export const PART_KEYS = ['lead', 'chord', 'bass', 'drum'];          // wire index order
export const PART_NAMES = { lead: 'Lead', chord: 'Chord', bass: 'Bass', drum: 'Drum' };
export const PART_CHANNELS = { lead: 1, chord: 16, bass: 9, drum: 10 };  // per-part MIDI mode
export const PART_FOLDERS = { lead: 'Lead', chord: 'Chord', bass: 'Bass', drum: 'Drum' };

export const SCALES = [
  'Major', 'Natural Minor', 'Harmonic Minor', 'Melodic Minor', 'Major Pentatonic',
  'Minor Pentatonic', 'Dorian', 'Phrygian', 'Lydian', 'Mixolydian', 'Locrian',
];
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const FX_BASE = { lead: 0x00, chord: 0x08, bass: 0x10, drum: 0x18 };
const FX_OFF = { volume: 0, pan: 1, reverb: 2, delay: 3 };

// kind: u8 | s8 | u16be | ascii | fx
const R = [];
const add = (id, domain, addr, kind, opts = {}) => R.push({ id, domain, addr, kind, ...opts });

add('activePart', 0x01, 0x0003, 'u8', { writable: true, min: 0, max: 3, label: 'Active part' });
// usbPortLayout persists across power cycles and needs an Advanced confirm that does not exist yet;
// speaker SET and pan SET have an unverified encoding (ARCHITECTURE rule 6). All three are read-only.
add('usbPortLayout', 0x01, 0x0015, 'u8', { writable: false, values: [0, 1], label: 'USB MIDI port layout' });
add('masterVolume', 0x03, 0x0001, 'u8', { label: 'Master volume' });
add('speaker', 0x03, 0x000c, 'u8', { writable: false, values: [0, 1], label: 'Speaker' });
add('midiMode', 0x03, 0x000d, 'u8', { writable: true, values: [0, 1, 2], label: 'MIDI mode' });
add('pitchBendRange', 0x03, 0x000e, 'u8', { writable: true, values: [0x00, 0x0c, 0x18, 0x30], label: 'Pitch-bend range' });
add('battery', 0x03, 0x000f, 'u8', { label: 'Battery', poll: true });
add('key', 0x03, 0x0012, 'u8', { writable: true, min: 0, max: 127, label: 'Key' });
add('scale', 0x03, 0x0013, 'u8', { writable: true, min: 0, max: 10, label: 'Scale' });
add('haptics', 0x03, 0x001d, 'u8', { writable: true, values: [0, 1], label: 'Haptics' });
add('metronome', 0x03, 0x0020, 'u8', { writable: true, values: [0, 1, 2], label: 'Metronome' });
add('songName', 0x03, 0x0015, 'ascii', { label: 'Song name' });
add('leadName', 0x03, 0x0019, 'ascii', { label: 'Lead sound' });
add('chordName', 0x03, 0x001a, 'ascii', { label: 'Chord sound' });
add('bassName', 0x03, 0x001b, 'ascii', { label: 'Bass sound' });
add('drumName', 0x03, 0x001c, 'ascii', { label: 'Drum sound' });
add('transportState', 0x07, 0x0001, 'u8', { label: 'Transport state', poll: true });
add('tempo', 0x07, 0x0007, 'u16be', { writable: true, min: 4000, max: 24000, label: 'Tempo (BPM x100)' });
add('loopPresent', 0x07, 0x0008, 'u8', { label: 'Loop present', poll: true });
for (const [i, p] of PART_KEYS.entries()) {
  add(`quantize.${p}`, 0x07, 0x0003 + i, 'u8', { writable: true, values: [0, 1, 2], label: `${PART_NAMES[p]} quantize` });
}
for (const p of PART_KEYS) {
  for (const [k, off] of Object.entries(FX_OFF)) {
    add(`fx.${p}.${k}`, 0x02, 0x5000 | (FX_BASE[p] + off), 'fx', { writable: k !== 'pan', min: 0, max: 255, label: `${PART_NAMES[p]} ${k}` });
  }
}

// Each part's own scale on firmware 1.3.0 and later ("Select Your Scale"). Not in holofermes/orba-protocol: taken from
// Artiphon Connect 1.0.670 (static study 2026-12-19, docs/RESEARCH.md "Firmware 1.3 scale"), which sends exactly these:
// one register per part, one value byte, no commit; reads and writes only when the Orba reports firmware 1.3.0 or later
// (Connect's feature 8). minFirmware: device.js never reads or writes such a register on older firmware, where the
// address is unknown. Drum has none. Values: PART_SCALE_NAMES; Connect's buttons send 1/3/5, or 2/4/5 when the key's
// scale is Natural Minor. 0 (the Orba's own default) can be read back but is never written: Connect never sends it.
// Not in the snapshot set (device.js isSnapshotId), so scenes and Restore original settings never write it.
export const PART_SCALE_MIN_FIRMWARE = Object.freeze([1, 3, 0]);
export const PART_SCALE_PARTS = Object.freeze(['lead', 'chord', 'bass']);
export const PART_SCALE_NAMES = Object.freeze({ 0: 'Default', 1: 'Major diatonic', 2: 'Minor diatonic', 3: 'Major pentatonic', 4: 'Minor pentatonic', 5: 'Chromatic' });
for (const [p, addr] of [['lead', 0x0038], ['chord', 0x0039], ['bass', 0x003a]]) {
  add(`partScale.${p}`, 0x03, addr, 'u8', { writable: true, values: [1, 2, 3, 4, 5], minFirmware: PART_SCALE_MIN_FIRMWARE, label: `${PART_NAMES[p]} scale on the Orba` });
}

export const REGISTERS = R;
export const REG = Object.fromEntries(R.map(r => [r.id, r]));

// Write-only command registers (never read).
export const TRANSPORT = { domain: 0x07, addr: 0x0002 };
export const TRANSPORT_ACTIONS = {
  recordOverdub: 0x01, eraseActiveLoop: 0x02, eraseSong: 0x03, play: 0x05, pause: 0x06,
  // 0x04 "record fresh" wipes the loop without asking; deliberately not exposed.
};
// Looper state (07@0001) as seen on the user's unit (RESEARCH.md): 0 = stopped, 2 = recording
// (armed). Other values are not confirmed yet; show them as "State N".
export const TRANSPORT_STATE_NAMES = Object.freeze({ 0: 'Stopped', 2: 'Recording' });
export const isRecordingState = ts => ts === 2;
export const SELECT = { drum: 0x0026, bass: 0x0027, chord: 0x0028, lead: 0x0029, song: 0x002a };
// Pad note tables (write-only, 8 bytes each) + commit. See core/scales.js.
export const PAD_TABLES = { domain: 0x03, addrs: [0x0008, 0x0009, 0x000a] };
export const SCALE_COMMIT = { domain: 0x01, addr: 0x000b, value: 0x01 };
export const SELECT_COMMIT = { domain: 0x03, addr: 0x0022 };

// The main firmware version: GET 01@0001 ("SystemInfo"). Connect 1.0.670 sends this read to every Orba while it
// detects it, before anything else; the reply has exactly 5 value bytes and the first three are major, minor, patch
// (the last two are unknown). Read once per connect (device.js _readFirmware), never written.
export const SYSTEM_INFO = Object.freeze({ domain: 0x01, addr: 0x0001 });
/** The 5 value bytes of a SystemInfo reply -> { major, minor, patch, text }, or null for any other shape. */
export function decodeFirmware(bytes) {
  const b = Array.from(bytes ?? []);
  // The payload is already 7-bit decoded, so each byte may be 0-255. Only the version bytes are checked (as Connect
  // does: it reads the first three and ignores the last two); the last two may hold anything, such as a build number.
  if (b.length !== 5 || b.some(x => !Number.isInteger(x) || x < 0 || x > 0xff) || b.slice(0, 3).some(x => x > 0x7f)) return null;
  return { major: b[0], minor: b[1], patch: b[2], text: `${b[0]}.${b[1]}.${b[2]}` };
}
/** True when fw ({ major, minor, patch }) is at least [major, minor, patch]; false for an unknown version. */
export function firmwareAtLeast(fw, min) {
  if (!fw || !Array.isArray(min)) return false;
  const have = [fw.major, fw.minor, fw.patch];
  if (have.some(n => !Number.isInteger(n))) return false;
  for (let i = 0; i < 3; i++) if (have[i] !== min[i]) return have[i] > min[i];
  return true;
}

export function decodeValue(reg, bytes) {
  switch (reg.kind) {
    case 'u8': case 'fx': return bytes[0] ?? null;
    case 's8': return bytes.length ? ((bytes[0] << 24) >> 24) : null;
    case 'u16be': return bytes.length >= 2 ? (bytes[0] << 8) | bytes[1] : null;
    case 'ascii': {
      // Names come back NUL-terminated (stale bytes may follow the NUL).
      const end = bytes.indexOf(0);
      const slice = bytes.slice(0, end >= 0 ? end : bytes.length);
      return String.fromCharCode(...slice).replace(/[^\x20-\x7e]/g, '').trim();
    }
    default: return null;
  }
}

export function encodeValue(reg, value) {
  if (!reg.writable) throw new Error(`${reg.id} is read-only`);
  const v = Math.round(Number(value));
  if (!Number.isFinite(v)) throw new Error(`${reg.id}: not a number`);
  if (reg.values && !reg.values.includes(v)) throw new Error(`${reg.id}: ${v} not in ${reg.values}`);
  if (reg.min != null && v < reg.min) throw new Error(`${reg.id}: ${v} < ${reg.min}`);
  if (reg.max != null && v > reg.max) throw new Error(`${reg.id}: ${v} > ${reg.max}`);
  switch (reg.kind) {
    case 'u8': return [v & 0xff];
    case 's8': return [v & 0xff];
    case 'u16be': return [(v >> 8) & 0xff, v & 0xff];
    case 'fx': return [v & 0xff, 0x00, 0x01, 0x04];   // terminator required (SPEC 4.3)
    default: throw new Error(`${reg.id}: cannot encode ${reg.kind}`);
  }
}
