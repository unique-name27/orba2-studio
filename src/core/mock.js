// Simulated Orba 2 for UI work and automated tests (run the app with --mock).
// Implements the same surface as OrbaTransport: init/request/sendToPart/events, plus a simulated
// device filesystem with the group-9 file ops and the group-1 bulk registers
// (docs/SOUND-TRANSFER-SPEC.md §2), so src/core/files.js runs end to end in unit tests.
import { Emitter, onPartChannel } from './transport.js';
import { REGISTERS, PART_KEYS, SCALE_COMMIT } from './registers.js';
import { crc16arc, le32, readLe32, ATTR, joinPath } from './files.js';
import { OWN_PARTS } from './ownparts.js';
import { ORBA1, modelHas, orba1SoundKind, ORBA1_MODE_LABELS } from './orba1.js';

/**
 * The device's listing entries, written out here on purpose instead of using files.js's
 * encodeListing, so the client's parser is checked against an encoder it does not share (spec §2.8,
 * parser 1404E23A0): name (UTF-8), 0x00, attr u16 big-endian, crc u16 big-endian.
 */
function deviceListingBytes(entries) {
  const enc = new TextEncoder();
  const out = [];
  for (const e of entries) {
    out.push(...enc.encode(e.name), 0x00);
    out.push((e.attr >> 8) & 0xff, e.attr & 0xff);   // attr high byte first
    out.push((e.crc >> 8) & 0xff, e.crc & 0xff);     // crc high byte first: 64520 = FC 08
  }
  return Uint8Array.from(out);
}

const BASELINE = {
  activePart: 0, usbPortLayout: 0, masterVolume: 100, speaker: 1, midiMode: 0, pitchBendRange: 48,
  battery: 87, key: 24, scale: 0, haptics: 1, metronome: 1,
  songName: 'Orba 2 Song', leadName: 'Orba 2 Lead', chordName: 'Orba 2 Chord', bassName: 'Orba 2 Bass', drumName: 'Orba 2 Drum',
  transportState: 0, tempo: 12000, loopPresent: 0,
  'quantize.lead': 1, 'quantize.chord': 1, 'quantize.bass': 1, 'quantize.drum': 1,
};
for (const p of ['lead', 'chord', 'bass', 'drum']) {
  Object.assign(BASELINE, { [`fx.${p}.volume`]: 200, [`fx.${p}.pan`]: 0, [`fx.${p}.reverb`]: 100, [`fx.${p}.delay`]: 50 });
}
const NAME_FOR_SELECT = { 0x0026: 'drumName', 0x0027: 'bassName', 0x0028: 'chordName', 0x0029: 'leadName', 0x002a: 'songName' };

// ---- simulated device filesystem ------------------------------------------------------------------
const E = { InvalidParameterId: 0x02, LengthMismatch: 0x09, BulkTransferOverflow: 0x0c, FileNotFound: 0x0f, NoOpenFile: 0x10, FileExists: 0x12, FileIsOpen: 0x13, UnableToDelete: 0x14, UnableToCreate: 0x16, DirectoryNotFound: 0x17 };
const ACK = (code = 0) => [0x01, (code >> 8) & 0xff, code & 0xff];
// Group-1 SETs the simulated Orba accepts: the bulk registers plus the app's own verified writes
// (writable group-1 registers and the scale commit). Anything else, e.g. EnterBootload 01/02 or
// RestoreDefaults 01/0F, is answered InvalidParameterId and logged in `rejected`, so a bug that
// builds one cannot pass a test silently (spec §2.13).
const BULK_SET = new Set([0x0004, 0x0005, 0x0011]);
const BULK_GET = new Set([0x000a, 0x0010, 0x0012]);
const GROUP1_SET_OK = new Set([...REGISTERS.filter(r => r.domain === 0x01 && r.writable).map(r => r.addr), SCALE_COMMIT.addr, ...BULK_SET]);
const COUNTER_AREA = { 0x002c: '/Presets', 0x002d: '/Songs', 0x002e: '/SamplePools', 0x0032: '/Stems' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Deterministic text of an exact size (CRLF lines, like the real presets). attrs: more PresetEntry attributes. */
export function mockText(title, size, attrs = '') {
  let s = `<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<PresetEntry name="${title}" mock="1"${attrs}/>\r\n`;
  for (let i = 0; s.length < size; i++) s += `<!-- ${title} line ${String(i).padStart(4, '0')} -->\r\n`;
  return Uint8Array.from(s.slice(0, size), c => c.charCodeAt(0));
}
/**
 * Set the last two bytes so the CRC-16/ARC of the whole buffer is `target`. The CRC is linear, so two
 * free bytes reach any value: the mock's stock presets then list the CRCs the real unit listed
 * (spec J2), and a dry run of rungs R2/R3 checks the same numbers it will check on hardware.
 */
export function withCrc(bytes, target) {
  const out = Uint8Array.from(bytes), n = out.length;
  const step = (c, b) => { c ^= b; for (let k = 0; k < 8; k++) c = (c & 1) ? (c >>> 1) ^ 0xa001 : c >>> 1; return c; };
  let c0 = 0;
  for (let i = 0; i < n - 2; i++) c0 = step(c0, out[i]);
  for (let a = 0; a < 256; a++) {
    const c1 = step(c0, a);
    for (let b = 0; b < 256; b++) if (step(c1, b) === target) { out[n - 2] = a; out[n - 1] = b; return out; }
  }
  throw new Error('no CRC solution');
}
/** A canonical 44-byte-header mono 16-bit 48 kHz WAV with n silent samples (spec §3.4 step 5). */
export function mockWav(samples = 10) {
  const data = samples * 2, b = new Uint8Array(44 + data), v = new DataView(b.buffer);
  const tag = (o, s) => { for (let i = 0; i < 4; i++) b[o + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + data, true); tag(8, 'WAVE'); tag(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 48000, true); v.setUint32(28, 96000, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); tag(36, 'data'); v.setUint32(40, data, true);
  return b;
}

/**
 * The simulated Orba's factory content version (/temari_factory_content_version.txt): 40 hex digits like the
 * real file, but not the real Orba's value, so a test can never pass by matching the user's Orba by chance.
 */
export const MOCK_CONTENT_VERSION = 'f00dfeedf00dfeedf00dfeedf00dfeedf00dfeed';
export const MOCK_VERSION_FILE = Object.freeze({ dir: '/', name: 'temari_factory_content_version.txt' });

// ---- the remove seeds (build SPEC 6.6; MockFs { removeSeeds: true }, MockTransport files.removeSeeds) -------------
// What removing a sound reads on the Orba (spec K7b): the factory list, the saved state, songs (one names a
// user sound), the reserved autosave song, and that user sound itself. Stand-ins written here, not copies of
// any real Orba's files. Off by default, so the seeded Orba every other test knows stays as it was.
export const MOCK_FACTORY_LIST_FILE = Object.freeze({ dir: '/', name: 'temari_factory_content_file_list.txt' });
export const MOCK_FACTORY_LIST_LINES = 1693;   // as many lines as the real list (1,693)
export const MOCK_STATE_FILE = Object.freeze({ dir: '/', name: 'PersistentState.xml' });
const hexId = (head, k) => `${head}${String(k).padStart(32 - head.length, '0')}`;
const USED_HEAD = '4d6f636b55736564';                    // "MockUsed" in hex
const SONG_HEAD = '4d6f636b536f6e67';                    // "MockSong" in hex
/** The three songs of the remove seeds: a plain one, one that names MockUsed1, and the one --mock-fault=song-unreadable spoils. */
export const MOCK_SONGS = Object.freeze({
  plain: `MockSong1_${hexId(SONG_HEAD, 1)}.artisong`,
  uses: `MockSong2_${hexId(SONG_HEAD, 2)}.artisong`,
  unreadable: `MockSong3_${hexId(SONG_HEAD, 3)}.artisong`,
});
export const MOCK_AUTOSAVE_SONG = 'DefaultSavedSong.artisong';
/** The user sound MOCK_SONGS.uses names: a small Bass user sound on the simulated Orba (2 sound files). */
export const MOCK_USED_NAME = 'MockUsed1';
/**
 * The used sound of each part (mockUsedSound(part)): the Bass one is MockUsed1. The Lead and Chord ones are on the
 * simulated Orba only when asked for (MockFs usedParts), each with its own song (MOCK_PART_SONGS) that names it.
 */
export const MOCK_USED_NAMES = Object.freeze({ bass: MOCK_USED_NAME, lead: 'MockLead1', chord: 'MockChrd1' });
const USED_ID_FROM = Object.freeze({ bass: 0, lead: 10, chord: 20 });   // each part's ids: USED_HEAD + 1..4 after this
/** The songs that name the Lead and the Chord used sound (seeded with them). */
export const MOCK_PART_SONGS = Object.freeze({
  lead: `MockSong4_${hexId(SONG_HEAD, 4)}.artisong`,
  chord: `MockSong5_${hexId(SONG_HEAD, 5)}.artisong`,
});
const ascii = s => Uint8Array.from(s, c => c.charCodeAt(0));
/**
 * -> { part, presetDir, presetName, presetBytes, samples: Map(fileName -> bytes), poolFolder, title }: the same bytes
 * every run. part 'bass' (MockUsed1, in /Presets/Bass), 'lead' (mode "Lead", /Presets/Lead) or 'chord' (mode
 * "Chords", /Presets/Chord).
 */
export function mockUsedSound(part = 'bass') {
  if (typeof part !== 'string' || !Object.hasOwn(OWN_PARTS, part)) throw new Error(`mockUsedSound: no used sound for the part "${part}"`);
  const t = MOCK_USED_NAMES[part], k = USED_ID_FROM[part], { mode, dir } = OWN_PARTS[part];
  const presetName = `${t}_${hexId(USED_HEAD, k + 1)}.artipreset`, poolFolder = `${t}_${hexId(USED_HEAD, k + 2)}`;
  const files = [[`${t}0_${hexId(USED_HEAD, k + 3)}.wav`, mockWav(300)], [`${t}1_${hexId(USED_HEAD, k + 4)}.wav`, mockWav(150)]];
  const ss = files.map(([n], i) => `      <SampledSound sampleIndex="${i}" pitch="${55 * 2 ** i}" loopStart="0" loopEnd="0" name="${t}${i}"\r\n                    fileName="${n}" pool="User"\r\n                    subdirectory="${poolFolder}"/>`).join('\r\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<PresetEntry name="${t}" description="" tagList="#custom" uuid="${hexId(USED_HEAD, k + 1)}" readOnly="0"\r\n             mode="${mode}" artist="" factory="0">\r\n  <SoundPreset name="${t}">\r\n    <Samples>\r\n${ss}\r\n    </Samples>\r\n  </SoundPreset>\r\n  <Compatibility audioEngineMajor="1" audioEngineMinor="4" samplePlayback="1"/>\r\n</PresetEntry>\r\n`;
  return { part, presetDir: dir, presetName, presetBytes: Uint8Array.from(ascii(xml)), samples: new Map(files), poolFolder, title: t };
}
const songXml = (title, refs) => ascii(`<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<SongEntry name="${title}" tempo="100.0" tagList="#mock" uuid="0">\r\n${refs.map(([file, name]) => `  <PresetRef fileName="${file}" name="${name}" fileHash="0"/>\r\n`).join('')}</SongEntry>\r\n`);
// The seeded factory settings files: [dir, name, title, size, listing CRC or null]. CRCs as the real unit listed
// them (spec J2, §4 R2/R3/R5): Orba2Drums 0xF6EB, Orba2Bass 64520, StringSection 0xDBAE (April device copy),
// LeadPiano 0xBD2C, 1981 Bass 5631, 1981 Drum 436. 1981 Bass is 1,500 bytes: three read windows (502 + 502 + 496).
const FACTORY_PRESETS = Object.freeze([
  ['/Presets/Drum', 'Orba2Drums_2baa8a91a56d4b97aba80e3167b21e2f.artipreset', 'Orba 2 Drum', 900, 0xf6eb],
  ['/Presets/Drum', '1981_2cb39746ce774deaa35e855b007cc884.artipreset', '1981 Drum', 640, 436],
  ['/Presets/Bass', 'Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset', 'Orba 2 Bass', 700, 64520],
  ['/Presets/Bass', '1981_2e7c0249d3f44ff5b098ddb16506e3ec.artipreset', '1981 Bass', 1500, 5631],
  ['/Presets/Chord', 'StringSection_2c6abf623de54582aac34e5b7c032989.artipreset', 'String Section', 820, 0xdbae],
  ['/Presets/Lead', 'LeadPiano_b4fd5439e6104b59986e8d00f8295113.artipreset', 'Orba 2 Lead', 760, 0xbd2c],
  ['/Presets/Lead', '1981_7f571b780e7a4ff582d92f457d15ff0c.artipreset', '1981 Lead', 610, null],
].map(Object.freeze));
const presetSeed = ([, , title, size, crc], attrs = '') => (crc == null ? mockText(title, size, attrs) : withCrc(mockText(title, size, attrs), crc));
/**
 * The simulated factory list (/temari_factory_content_file_list.txt): `.\Root\…` lines with CRLF, as the real
 * one, MOCK_FACTORY_LIST_LINES of them: every factory file of the simulated Orba, then filler paths.
 * own: the full paths of the seeded factory files.
 */
export function mockFactoryList(own, lines = MOCK_FACTORY_LIST_LINES) {
  const out = ['/.factorySamplesLoaded', ...own].map(p => `.\\Root${p.replace(/\//g, '\\')}`);
  for (let i = 0; out.length < lines; i++) out.push(`.\\Root\\SamplePools\\MockFactory\\Fill\\Fill${String(i).padStart(4, '0')}_${hexId('', i)}.wav`);
  return ascii(out.slice(0, lines).map(l => `${l}\r\n`).join(''));
}

/**
 * Folder tree: { dir: true, name, children: Map(lower-case name -> node) } / { dir: false, name, data, attr, listCrc, factory }.
 * usedParts: with removeSeeds, also the Lead and/or Chord used sound and its song (['lead'], ['chord'] or both);
 * left out, the remove seeds are as they were before Lead and Chord sounds existed.
 */
export class MockFs {
  constructor({ seed = true, removeSeeds = false, usedParts = [] } = {}) {
    if (!Array.isArray(usedParts) || !usedParts.every(p => p === 'lead' || p === 'chord')) throw new Error('MockFs: usedParts takes only lead and chord');
    this.root = { dir: true, name: '', children: new Map() };
    if (seed) this._seed();
    if (seed && removeSeeds) this._seedRemove([...new Set(usedParts)]);
  }
  _segs(path) {
    if (typeof path !== 'string' || !path.startsWith('/')) return null;
    return path === '/' ? [] : path.slice(1).split('/');
  }
  getDir(path) {
    const segs = this._segs(path);
    if (!segs) return null;
    let n = this.root;
    for (const s of segs) { n = n.children.get(s.toLowerCase()); if (!n || !n.dir) return null; }
    return n;
  }
  get(dir, name) { return this.getDir(dir)?.children.get(String(name).toLowerCase()) || null; }
  mkdirp(path) {
    let n = this.root;
    for (const s of this._segs(path)) {
      let c = n.children.get(s.toLowerCase());
      if (!c) { c = { dir: true, name: s, children: new Map() }; n.children.set(s.toLowerCase(), c); }
      n = c;
    }
    return n;
  }
  /** listCrc: the CRC the listing shows (default: the real CRC-16/ARC). factory: a file the seeds call factory content. */
  addFile(dir, name, bytes, { listCrc, attr = 0, factory = false } = {}) {
    const data = Uint8Array.from(bytes);
    this.mkdirp(dir).children.set(name.toLowerCase(), { dir: false, name, data, attr, listCrc: listCrc ?? crc16arc(data), factory: factory === true });
    return data;
  }
  remove(dir, name) { return this.getDir(dir)?.children.delete(String(name).toLowerCase()) || false; }
  list(path) {
    const d = this.getDir(path);
    if (!d) return null;
    return [...d.children.values()].map(n => ({ name: n.name, dir: n.dir, attr: n.dir ? ATTR.DIR : n.attr, crc: n.dir ? 0 : n.listCrc }));
  }
  encodeListing(path) { const l = this.list(path); return l ? deviceListingBytes(l) : null; }
  _seed() {
    for (const p of ['/Presets/Drum', '/Presets/Bass', '/Presets/Chord', '/Presets/Lead', '/SamplePools/User', '/Songs', '/Stems']) this.mkdirp(p);
    // The factory settings files (FACTORY_PRESETS): the CRCs the real unit listed; 1981 Bass is a multi-window file.
    for (const p of FACTORY_PRESETS) this.addFile(p[0], p[1], presetSeed(p));
    this.addFile('/Songs', '1981_c97ef3cee4104a5795dd2f54f939da82.artisong', mockText('1981 Song', 1100), { attr: ATTR.ARCHIVE });
    this.addFile('/SamplePools/ArtiphonBasic/Keys', 'Keys0_fedcba9876543210fedcba9876543210.wav', mockWav(120));
    this.addFile('/', 'Orba2_factory_content_version.txt', Uint8Array.from('1.0.5\r\n', c => c.charCodeAt(0)));
    // The real Orba (firmware 1.1.17) holds the 40-character version text with no line end.
    this.addFile(MOCK_VERSION_FILE.dir, MOCK_VERSION_FILE.name, Uint8Array.from(MOCK_CONTENT_VERSION, c => c.charCodeAt(0)));
  }
  /**
   * The remove seeds (SPEC 6.6): the factory settings files say factory="1" readOnly="1" as the real ones do
   * (same names, sizes and listing CRCs) and every seeded factory file carries the factory flag; the factory
   * list names them all; PersistentState.xml; three songs (one names MockUsed1) and the reserved autosave
   * song; and MockUsed1 itself (a user sound: no factory flag). usedParts: the Lead and Chord used sounds to add, each
   * in its part's folder, and each one's song (MOCK_PART_SONGS: the stock sounds with that part's used sound).
   */
  _seedRemove(usedParts = []) {
    for (const p of FACTORY_PRESETS) this.addFile(p[0], p[1], presetSeed(p, ' factory="1" readOnly="1"'), { factory: true });
    const keep = (dir, name) => { const n = this.get(dir, name); if (n) n.factory = true; return joinPath(dir, name); };
    const own = [
      keep(MOCK_FACTORY_LIST_FILE.dir, MOCK_FACTORY_LIST_FILE.name), keep(MOCK_VERSION_FILE.dir, MOCK_VERSION_FILE.name),
      keep('/', 'Orba2_factory_content_version.txt'), ...FACTORY_PRESETS.map(p => joinPath(p[0], p[1])),
      keep('/Songs', '1981_c97ef3cee4104a5795dd2f54f939da82.artisong'), keep('/SamplePools/ArtiphonBasic/Keys', 'Keys0_fedcba9876543210fedcba9876543210.wav'),
    ];
    this.addFile(MOCK_FACTORY_LIST_FILE.dir, MOCK_FACTORY_LIST_FILE.name, mockFactoryList(own), { factory: true });
    this.addFile(MOCK_STATE_FILE.dir, MOCK_STATE_FILE.name, ascii('<?xml version="1.0" encoding="UTF-8"?>\r\n<TemariState saveVersion="21" curVolume="100" songName="Orba 2 Song"\r\n             songFileName="DefaultSavedSong.artisong" usbMode="0"/>\r\n'));
    const stock = [[FACTORY_PRESETS[0][1], 'Orba2Drums'], [FACTORY_PRESETS[2][1], 'Orba2Bass'], [FACTORY_PRESETS[4][1], 'StringSection'], [FACTORY_PRESETS[5][1], 'LeadPiano']];
    const used = mockUsedSound();
    this.addFile('/Songs', MOCK_SONGS.plain, songXml('Mock Song 1', stock), { attr: ATTR.ARCHIVE });
    this.addFile('/Songs', MOCK_SONGS.uses, songXml('Mock Song 2', [stock[0], [used.presetName, MOCK_USED_NAME], stock[2], stock[3]]), { attr: ATTR.ARCHIVE });
    this.addFile('/Songs', MOCK_SONGS.unreadable, songXml('Mock Song 3', stock), { attr: ATTR.ARCHIVE });
    this.addFile('/Songs', MOCK_AUTOSAVE_SONG, songXml('Orba 2 Song', stock), { attr: ATTR.ARCHIVE });
    this.addFile('/Presets/Bass', used.presetName, used.presetBytes);
    for (const [name, bytes] of used.samples) this.addFile(`/SamplePools/User/${used.poolFolder}`, name, bytes);
    for (const part of usedParts) {
      const u = mockUsedSound(part), at = { chord: 2, lead: 3 }[part];   // its place in `stock`: drum, bass, chord, lead
      const refs = stock.map((r, i) => (i === at ? [u.presetName, u.title] : r));
      this.addFile('/Songs', MOCK_PART_SONGS[part], songXml(`Mock Song ${part === 'lead' ? 4 : 5}`, refs), { attr: ATTR.ARCHIVE });
      this.addFile(u.presetDir, u.presetName, u.presetBytes);
      for (const [name, bytes] of u.samples) this.addFile(`/SamplePools/User/${u.poolFolder}`, name, bytes);
    }
  }
}

export class MockTransport extends Emitter {
  /**
   * layout 'multi' = firmware 1.0.x (one output per part); 'single' = 1.1.17+ (one shared output).
   * files: options of the simulated filesystem and bulk engine:
   *   { seed, bulkBufSize 512, maxMessage 504 (bytes after the cmd byte), txSlice 200 (bytes per
   *     01/10 reply), rxBusyPolls 1 / txBusyPolls 1 (status polls answered "busy" first),
   *     firstReplyPad 8 (bytes after [size] in the first reply: 8 zeros = [len 0][off 0], what this
   *     unit sent on 1.1.17; 2 = the simulator's [size][0][0]; 0 = Connect's reading; an array = those
   *     exact bytes, D11), writtenListCrc 0x4040 (what 1.0.8
   *     listed for files Connect wrote; null = the real CRC), engineVersion null (InvalidParameterId,
   *     as 1.0.8 answered), latencyMs 2, removeSeeds false, usedParts [] (MockFs) }
   * lagReads: { <register id>: n }: after a SET of that register the next n GETs still answer the old value, as the
   *   real Orba 2 does for the active part (device.js LAGGING_READBACK). None by default.
   * model 'orba1': a simulated first Orba (docs/ORBA1.md). It answers only its own registers (any other request gets
   *   no answer, as a real serial link gives none), refuses nothing by code, takes the two Orba 1 sound messages
   *   (engine: address -> value) and has no files. silent: register ids it does not answer either.
   */
  constructor({ autoplay = false, layout = 'multi', files = {}, lagReads = {}, model = 'orba2', silent = [] } = {}) {
    super();
    this.model = model === ORBA1 ? ORBA1 : 'orba2';
    this.silent = new Set(silent);
    this.engine = new Map();   // Orba 1: audio-engine address -> value, as the sound messages wrote them
    this.regs = { ...BASELINE };
    if (this.model === ORBA1) Object.assign(this.regs, { usbPortLayout: 1, drumName: ORBA1_MODE_LABELS[0], bassName: ORBA1_MODE_LABELS[1], chordName: ORBA1_MODE_LABELS[2], leadName: ORBA1_MODE_LABELS[3], songName: '' });
    this.lagReads = { ...lagReads };
    this._lagging = {};   // { <register id>: { old, left } } while a lagReads register still answers its old value
    this.byAddr = new Map(REGISTERS.map(r => [`${r.domain}:${r.addr}`, r]));
    const label = this.model === ORBA1 ? 'Simulated Orba' : 'Simulated Orba 2';
    const control = { name: label };
    const parts = layout === 'single'
      ? Object.fromEntries(PART_KEYS.map(k => [k, control]))
      : { lead: control, chord: {}, bass: {}, drum: {} };
    this.ports = { input: { name: label }, control, parts, layout, model: this.model, ...(this.model === ORBA1 ? { serial: true } : {}) };
    this.stats = { sent: 0, replies: 0, timeouts: 0, crcErrors: 0 };
    this.autoplay = autoplay;
    this.sentToParts = [];
    this.writes = [];   // every SET payload received: { domain, addr, bytes } (tests check nothing was sent)
    this.requests = []; // every payload received (each attempt), for golden-frame and no-resend tests
    this.rejected = []; // commands the simulated Orba refused as not allowed: { op, domain, addr }
    this.fileLog = [];  // group-9 operations: { op, addr, args, code }
    this.faults = [];   // injected faults, see fault()
    this.fopts = { bulkBufSize: 512, maxMessage: 504, txSlice: 200, rxBusyPolls: 1, txBusyPolls: 1, firstReplyPad: 8, writtenListCrc: 0x4040, engineVersion: null, latencyMs: 2, ...files };
    this.fs = new MockFs({ seed: files.seed !== false, removeSeeds: files.removeSeeds === true, usedParts: files.usedParts ?? [] });
    this.deletes = [];  // every DeleteFile the simulated Orba acted on: { dir, name, factory } (factory: the seeds' flag)
    this.bulk = { rx: new Uint8Array(this.fopts.bulkBufSize), rxType: null, rxLen: 0, rxResult: 0, rxBusy: 0, tx: new Uint8Array(0), txPos: 0, txResult: 0, txBusy: 0, lsSource: null, processRx: 0, processTx: 0 };
    this.openFile = null;   // { mode: 'read'|'write', dir, name, node | chunks, size, existed }
    this.counters = { 0x002c: 8, 0x002d: 3, 0x002e: 40, 0x0032: 0 };
  }
  get connected() { return !!this.ports; }
  async init() {
    setTimeout(() => this.emit('connected', this.ports), 30);
    if (this.autoplay) this._startAutoplay();
  }
  setPartOrder() {}

  /** Match a command: MockTransport.match(0x03, 0x01, 0x0005). */
  static match(cmd, group, param) { return p => p[0] === cmd && p[1] === group && ((p[2] << 8) | p[3]) === param; }
  /**
   * Inject a fault for the next `times` matching requests. mode:
   *   'drop-request' the Orba never sees it (no reply, the sender times out)
   *   'drop-reply'   the Orba acts on it but the reply is lost (the sender times out)
   *   'reply'        the Orba answers `reply` instead (without acting)
   */
  fault(match, { mode = 'drop-reply', times = 1, reply = null } = {}) { this.faults.push({ match, mode, times, reply }); }
  _takeFault(p) {
    const f = this.faults.find(x => x.times > 0 && x.match(p));
    if (!f) return null;
    f.times--;
    return f;
  }

  /** Same contract as OrbaTransport.request: resolves with the reply payload, rejects on timeout after `retries` resends. */
  async request(payload, { timeout = 600, retries = 1 } = {}) {
    const p = Array.from(payload);
    let lastErr = null;
    for (let attempt = 0; attempt <= Math.max(0, retries | 0); attempt++) {
      this.stats.sent++;
      this.requests.push(p);
      if (this.requests.length > 200000) this.requests.splice(0, 100000);
      if (this.fopts.latencyMs > 0) await sleep(this.fopts.latencyMs); else await Promise.resolve();
      const f = this._takeFault(p);
      const lost = () => { this.stats.timeouts++; lastErr = new Error(`timeout for ${p.slice(0, 4).map(b => b.toString(16).padStart(2, '0')).join(' ')}`); return sleep(timeout); };
      if (f?.mode === 'drop-request') { await lost(); continue; }
      const reply = f?.mode === 'reply' ? Array.from(f.reply) : this._handle(p);
      if (f?.mode === 'drop-reply' || reply == null) { await lost(); continue; }
      this.stats.replies++;
      return reply;
    }
    throw lastErr;
  }

  _handle(payload) {
    const [op, domain, aH, aL, ...val] = payload;
    const addr = (aH << 8) | aL;
    if (op === 0x03) {
      this.writes.push({ domain, addr, bytes: [...val] });
      if (this.writes.length > 2000) this.writes.splice(0, this.writes.length - 2000);
    }
    if (this.model === ORBA1) {
      // No files, no bulk transfer, no sound select, and only its own registers: anything else gets no answer.
      const kind = op === 0x03 ? orba1SoundKind(payload) : null;
      if (kind === 'sound') { for (let i = 0; i < val.length + 2; i += 3) this.engine.set((payload[2 + i] << 8) | payload[3 + i], payload[4 + i]); return [0x01, 0x00, 0x00]; }
      if (kind === 'name') { const end = val.indexOf(0); this.regs[{ 0x19: 'leadName', 0x1a: 'chordName', 0x1b: 'bassName', 0x1c: 'drumName' }[addr]] = String.fromCharCode(...val.slice(0, end < 0 ? val.length : end)); return [0x01, 0x00, 0x00]; }
      const reg = this.byAddr.get(`${domain}:${addr}`);
      const shared = op === 0x03 && ((domain === 0x07 && addr === 0x0002) || (domain === 0x03 && addr >= 0x0008 && addr <= 0x000a) || (domain === 0x01 && addr === 0x000b));
      if (!shared && (!reg || !modelHas(ORBA1, reg.id) || this.silent.has(reg.id) || (op === 0x03 && !reg.writable))) { this.rejected.push({ op, domain, addr }); return null; }
    }
    if (domain === 0x09) return this._fileOp(op, addr, val);
    if (domain === 0x01 && (op === 0x03 ? BULK_SET : BULK_GET).has(addr)) return this._bulkOp(op, addr, val);
    if (op === 0x02) {
      if (domain === 0x01 && addr === 0x001e) return this.fopts.engineVersion ? [0x02, 0x01, 0x00, 0x1e, ...this.fopts.engineVersion] : ACK(E.InvalidParameterId);
      if (domain === 0x03 && addr === 0x0017) return [0x02, 0x03, 0x00, 0x17, ...this._presetCrcs()];
      if (domain === 0x03 && Object.hasOwn(COUNTER_AREA, addr)) { const v = this.counters[addr]; return [0x02, 0x03, aH, aL, (v >> 8) & 0xff, v & 0xff]; }
      const r = this.byAddr.get(`${domain}:${addr}`);
      if (!r && domain === 0x01) { this.rejected.push({ op, domain, addr }); return ACK(E.InvalidParameterId); }
      if (!r) return [0x02, domain, aH, aL];
      const lag = this._lagging[r.id];
      const v = lag && lag.left > 0 ? (lag.left--, lag.old) : this.regs[r.id];
      if (r.kind === 'ascii') return [0x02, domain, aH, aL, ...[...String(v)].map(c => c.charCodeAt(0)), 0];
      if (r.kind === 'u16be') return [0x02, domain, aH, aL, (v >> 8) & 0xff, v & 0xff];
      return [0x02, domain, aH, aL, v & 0xff];
    }
    if (op === 0x03) {
      if (domain === 0x01 && !GROUP1_SET_OK.has(addr)) { this.rejected.push({ op, domain, addr }); return ACK(E.InvalidParameterId); }
      if (domain === 0x07 && addr === 0x0002) this._transport(val[0]);
      else if (domain === 0x03 && (addr === 0x0008 || addr === 0x0009 || addr === 0x000a)) this.padTables = { ...(this.padTables || {}), [addr]: val };
      else if (domain === 0x01 && addr === 0x000b) this.scaleCommits = (this.scaleCommits || 0) + 1;
      else if (domain === 0x03 && NAME_FOR_SELECT[addr]) {
        const end = val.indexOf(0);
        const file = String.fromCharCode(...val.slice(0, end < 0 ? val.length : end));
        this.regs[NAME_FOR_SELECT[addr]] = file.replace(/_[0-9a-f]{32}\.\w+$/i, '');
      } else {
        const r = this.byAddr.get(`${domain}:${addr}`);
        if (r) {
          const old = this.regs[r.id];
          this.regs[r.id] = r.kind === 'u16be' ? (val[0] << 8) | val[1] : val[0];
          const n = Math.max(0, this.lagReads[r.id] | 0);
          if (n) this._lagging[r.id] = { old, left: n };
        }
      }
      return [0x01, 0x00, 0x00];   // real unit ACK
    }
    return [0x01, 0x00, 0x00];   // real unit ACK
  }

  // ---- simulated file engine (spec §2.2-§2.8) -----------------------------------------------------
  _presetCrcs() {
    const files = [['/Presets/Drum', 'Orba2Drums_2baa8a91a56d4b97aba80e3167b21e2f.artipreset'], ['/Presets/Bass', 'Orba2Bass_1cc6a7f4a4534af3821dd8d240b9e2d5.artipreset'],
      ['/Presets/Chord', 'StringSection_2c6abf623de54582aac34e5b7c032989.artipreset'], ['/Presets/Lead', 'LeadPiano_b4fd5439e6104b59986e8d00f8295113.artipreset']];
    return files.flatMap(([d, n]) => { const f = this.fs.get(d, n); const c = f ? crc16arc(f.data) : 0; return [(c >> 8) & 0xff, c & 0xff]; });
  }
  _bump(path) {
    for (const [reg, area] of Object.entries(COUNTER_AREA)) if (path === area || path.startsWith(area + '/')) this.counters[reg] = (this.counters[reg] + 1) & 0xffff;
  }
  _slot(bytes) { const k = bytes.indexOf(0); return String.fromCharCode(...bytes.slice(0, k < 0 ? bytes.length : k)); }

  _bulkOp(op, addr, val) {
    const B = this.bulk, o = this.fopts;
    if (op === 0x03 && addr === 0x0004) {                          // RxBulkTransfer: write into the RX buffer at an offset
      if (val.length + 3 > o.maxMessage) return ACK(E.BulkTransferOverflow);
      if (val.length < 3) return ACK(E.LengthMismatch);
      const off = (val[0] << 8) | val[1];
      let data;
      if (off === 0) { B.rxType = (val[2] << 8) | val[3]; data = val.slice(4); B.rxLen = 0; B.rx.fill(0); }
      else { if (B.rxType == null) return ACK(E.LengthMismatch); data = val.slice(2); }
      if (off + data.length > o.bulkBufSize) return ACK(E.BulkTransferOverflow);
      B.rx.set(data, off);
      B.rxLen = Math.max(B.rxLen, off + data.length);              // a resent block lands on the same bytes
      return ACK();
    }
    if (op === 0x03 && addr === 0x0005) { B.processRx++; B.rxResult = this._consumeRx() ? 2 : 1; B.rxBusy = o.rxBusyPolls; return ACK(); }
    if (op === 0x03 && addr === 0x0011) { B.processTx++; B.txResult = this._produceTx() ? 2 : 1; B.txBusy = o.txBusyPolls; return ACK(); }
    if (op === 0x02 && addr === 0x000a) { if (B.rxBusy > 0) { B.rxBusy--; return [0x02, 0x01, 0x00, 0x0a, 0]; } return [0x02, 0x01, 0x00, 0x0a, B.rxResult]; }
    if (op === 0x02 && addr === 0x0012) { if (B.txBusy > 0) { B.txBusy--; return [0x02, 0x01, 0x00, 0x12, 0]; } return [0x02, 0x01, 0x00, 0x12, B.txResult]; }
    if (op === 0x02 && addr === 0x0010) {                          // TxBulkTransfer: the next slice; empty at the end
      const n = Math.min(o.txSlice, B.tx.length - B.txPos);
      const out = Array.from(B.tx.subarray(B.txPos, B.txPos + n));
      B.txPos += n;
      return [0x02, 0x01, 0x00, 0x10, ...out];
    }
    return ACK(E.InvalidParameterId);
  }
  /** ProcessRx: a FILE_TRANSFER chunk [len][off][data] appended to the open write file, strictly in order. */
  _consumeRx() {
    const B = this.bulk, f = this.openFile;
    if (B.rxType !== 0x000c || !f || f.mode !== 'write' || B.rxLen < 8) return false;
    const len = readLe32(B.rx, 0), off = readLe32(B.rx, 4);
    if (len !== B.rxLen - 8 || len > this.fopts.bulkBufSize - 8 || off !== f.size) return false;
    f.chunks.push(B.rx.slice(8, 8 + len));
    f.size += len;
    return true;
  }
  /** ProcessTx: build the TX response for a listing (0x0D) or a file read (0x0C) request in the RX buffer. */
  _produceTx() {
    const B = this.bulk, o = this.fopts;
    B.tx = new Uint8Array(0); B.txPos = 0;
    if (B.rxLen < 8) return false;
    const len = readLe32(B.rx, 0), off = readLe32(B.rx, 4);
    let src;
    if (B.rxType === 0x000d) {
      if (B.rxLen === 136) { src = this.fs.encodeListing(this._slot(B.rx.subarray(8, 136))); if (!src) return false; B.lsSource = src; }
      else if (B.rxLen === 8) src = B.lsSource;
      else return false;
      if (!src) return false;
    } else if (B.rxType === 0x000c) {
      const f = this.openFile;
      if (!f || f.mode !== 'read' || B.rxLen !== 8) return false;
      src = f.node.data;
    } else return false;
    if (len === 0 && off === 0) { const pad = Array.isArray(o.firstReplyPad) ? o.firstReplyPad : new Array(o.firstReplyPad).fill(0); B.tx = Uint8Array.from([...le32(src.length), ...pad]); return true; }
    if (len > o.bulkBufSize - 10 || off + len > src.length) return false;
    B.tx = Uint8Array.from([...le32(len), ...le32(off), ...src.subarray(off, off + len)]);
    return true;
  }

  _fileOp(op, addr, val) {
    const fsys = this.fs;
    const two = () => (val.length === 256 ? [this._slot(val.slice(0, 128)), this._slot(val.slice(128))] : null);
    const done = (code, args) => { this.fileLog.push({ op, addr, args, code }); return ACK(code); };
    if (op === 0x03 && addr === 0x0000) {                          // OpenForRead
      const a = two(); if (!a) return done(E.LengthMismatch);
      if (this.openFile) return done(E.FileIsOpen, a);
      if (!fsys.getDir(a[0])) return done(E.DirectoryNotFound, a);
      const node = fsys.get(a[0], a[1]);
      if (!node || node.dir) return done(E.FileNotFound, a);
      this.openFile = { mode: 'read', dir: a[0], name: a[1], node };
      return done(0, a);
    }
    if (op === 0x03 && addr === 0x0001) {                          // OpenForWrite: into tmp_<name> until Close (simulator model, §2.3)
      const a = two(); if (!a) return done(E.LengthMismatch);
      const dir = fsys.getDir(a[0]);
      if (!dir) return done(E.DirectoryNotFound, a);
      if (this.openFile?.mode === 'write') fsys.remove(this.openFile.dir, `tmp_${this.openFile.name}`);   // "discards that file"
      const existing = fsys.get(a[0], a[1]);
      if (existing?.dir) return done(E.UnableToCreate, a);
      fsys.addFile(a[0], `tmp_${a[1]}`, [], { listCrc: 0 });
      this.openFile = { mode: 'write', dir: a[0], name: a[1], chunks: [], size: 0, existed: !!existing };
      return done(0, a);                                           // no error even when the name exists (§2.3)
    }
    if (op === 0x03 && addr === 0x0002) {                          // Close
      const f = this.openFile;
      if (!f) return done(E.NoOpenFile);
      this.openFile = null;
      if (f.mode === 'read') return done(0, [f.dir, f.name]);
      fsys.remove(f.dir, `tmp_${f.name}`);
      if (f.existed) { this._bump(f.dir); return done(E.FileExists, [f.dir, f.name]); }   // old file kept (D1, likely)
      const data = new Uint8Array(f.size);
      let p = 0; for (const c of f.chunks) { data.set(c, p); p += c.length; }
      fsys.addFile(f.dir, f.name, data, { listCrc: this.fopts.writtenListCrc ?? crc16arc(data) });
      this._bump(f.dir);
      return done(0, [f.dir, f.name]);
    }
    if (op === 0x03 && addr === 0x0003) {                          // DeleteFile
      const a = two(); if (!a) return done(E.LengthMismatch);
      if (!fsys.getDir(a[0])) return done(E.DirectoryNotFound, a);
      const node = fsys.get(a[0], a[1]);
      if (!node) return done(E.FileNotFound, a);
      if (node.dir) return done(E.UnableToDelete, a);
      if (this.openFile && this.openFile.dir.toLowerCase() === a[0].toLowerCase() && this.openFile.name.toLowerCase() === a[1].toLowerCase()) return done(E.FileIsOpen, a);
      this.deletes.push({ dir: a[0], name: a[1], factory: node.factory === true });   // any file, from any session (SPEC 6.6)
      fsys.remove(a[0], a[1]);
      this._bump(a[0]);
      return done(0, a);
    }
    if (op === 0x03 && addr === 0x0008) {                          // CreateDirectory (not recursive); existing -> 0x12 (D8)
      if (val.length !== 128) return done(E.LengthMismatch);
      const path = this._slot(val);
      const cut = path.lastIndexOf('/');
      const parent = cut <= 0 ? '/' : path.slice(0, cut), name = path.slice(cut + 1);
      if (!fsys.getDir(parent)) return done(E.DirectoryNotFound, [path]);
      if (fsys.get(parent, name)) return done(E.FileExists, [path]);
      fsys.mkdirp(path);
      // A new pool folder moved 002C (presets), not 002E, on the real Orba: R8 and R9 each made one and the
      // preset counter went up by 1 while the sample pool counter moved only with each WAV write and delete.
      if (path.startsWith('/SamplePools/')) this.counters[0x002c] = (this.counters[0x002c] + 1) & 0xffff;
      else this._bump(path);
      return done(0, [path]);
    }
    if (op === 0x02 && addr === 0x0006) {                          // GetFileCRC
      const a = two(); if (!a) return done(E.LengthMismatch);
      const node = fsys.get(a[0], a[1]);
      if (!node || node.dir) return done(E.FileNotFound, a);
      const c = crc16arc(node.data);
      this.fileLog.push({ op, addr, args: a, code: 0 });
      return [0x02, 0x09, 0x00, 0x06, (c >> 8) & 0xff, c & 0xff];
    }
    // RenameFile, CopyFile, DeleteDirectory, RenameDirectory and anything else: never allowed (§2.13).
    this.rejected.push({ op, domain: 0x09, addr });
    return done(E.InvalidParameterId);
  }

  // Looper states follow RESEARCH.md (0 = stopped, 2 = recording). The record toggle goes 0 <-> 2.
  // Closing a take keeps a loop only if notes were played: with autoplay on they always are; without
  // it the take is thrown away (loopPresent stays as it was), as seen on the real unit. Play with no
  // loop stays at 0 (also seen on the unit); with a loop the mock uses 1, a placeholder for the
  // not-yet-known "playing" value, so the app shows it as "State 1".
  _transport(v) {
    const r = this.regs;
    if (v === 0x01) {
      if (r.transportState === 2) { r.transportState = 0; if (this.autoplay) r.loopPresent = 1; }
      else r.transportState = 2;
    }
    if (v === 0x05 && r.loopPresent) r.transportState = 1;
    if (v === 0x06) r.transportState = 0;
    if (v === 0x02 || v === 0x03) { r.loopPresent = 0; r.transportState = 0; }
  }

  /** Records what the app asked for (part + channel-1 bytes) and what would go on the wire. */
  sendToPart(part, bytes) {
    if (!this.ports?.parts?.[part]) return;
    this.sentToParts.push({ part, bytes: [...bytes], wire: this.ports.layout === 'single' ? onPartChannel(part, bytes) : [...bytes] });
    if (this.sentToParts.length > 5000) this.sentToParts.splice(0, this.sentToParts.length - 5000);
  }

  /** Generate plausible performance MIDI (notes + gestures) so visualizers have data. */
  _startAutoplay() {
    const lead = [60, 62, 64, 67, 69, 72, 74, 76];
    let step = 0;
    setInterval(() => {
      const n = lead[(step * 3 + (step >> 2)) % 8];
      const vel = 70 + ((step * 37) % 50);
      this.emit('midi', new Uint8Array([0x90, n, vel]), performance.now());
      setTimeout(() => this.emit('midi', new Uint8Array([0x80, n, 0]), performance.now()), 220);
      if (step % 4 === 0) this.emit('midi', new Uint8Array([0x99, 36, 100]), performance.now());
      step++;
    }, 300);
    let t = 0;
    setInterval(() => {
      t += 0.05;
      this.emit('midi', new Uint8Array([0xb0, 1, Math.round(64 + 50 * Math.sin(t))]), performance.now());
      this.emit('midi', new Uint8Array([0xb0, 74, Math.round(64 + 40 * Math.sin(t * 1.7))]), performance.now());
      this.emit('midi', new Uint8Array([0xd0, Math.round(40 + 30 * Math.sin(t * 2.3))]), performance.now());
      const pb = Math.round(8192 + 600 * Math.sin(t * 5));
      this.emit('midi', new Uint8Array([0xe0, pb & 0x7f, pb >> 7]), performance.now());
    }, 50);
  }
}

/**
 * Named faults for simulated runs (--mock-fault=<name>, app.js): what the next load's assign gets, the first SET
 * 03/0027 (AssignBassPreset), 03/0028 (AssignChordPreset) or 03/0029 (AssignLeadPreset): one assign per load, so
 * a Bass load gets it as before. 'load-noanswer': the Orba acts on it, but its answer is lost. 'load-error': the
 * Orba answers with an error and does nothing. One load each; never the Drum assign; never on a real Orba.
 */
export const MOCK_FAULTS = Object.freeze(['load-noanswer', 'load-error']);
/**
 * The remove faults (SPEC 6.6), for the remove seeds: 'song-unreadable' (MOCK_SONGS.unreadable cannot be opened:
 * every OpenForRead of it answers FileNotFound) and 'delete-noanswer[:k]' (the Orba acts on the k-th DeleteFile,
 * default the first, but its answer is lost). Kept apart from MOCK_FAULTS: main.js passes only those two names
 * on, so nothing on a command line reaches these yet.
 */
export const REMOVE_MOCK_FAULTS = Object.freeze(['song-unreadable', 'delete-noanswer']);
const slotIs = (p, at, text) => { const b = p.slice(at, at + 128); const k = b.indexOf(0); return String.fromCharCode(...b.slice(0, k < 0 ? b.length : k)) === text; };
const OWN_ASSIGNS = [0x0027, 0x0028, 0x0029].map(a => MockTransport.match(0x03, 0x03, a));   // Bass, Chord, Lead
export function applyMockFault(t, name) {
  const assign = p => OWN_ASSIGNS.some(m => m(p));
  if (name === 'load-noanswer') { t.fault(assign, { mode: 'drop-reply', times: 1 }); return true; }
  if (name === 'load-error') { t.fault(assign, { mode: 'reply', reply: [0x01, 0x00, E.UnableToCreate], times: 1 }); return true; }
  if (name === 'song-unreadable') {
    const open = MockTransport.match(0x03, 0x09, 0x0000);
    t.fault(p => open(p) && p.length === 260 && slotIs(p, 4, '/Songs') && slotIs(p, 132, MOCK_SONGS.unreadable), { mode: 'reply', reply: ACK(E.FileNotFound), times: Infinity });
    return true;
  }
  const m = /^delete-noanswer(?::([1-9]\d?))?$/.exec(typeof name === 'string' ? name : '');
  if (m) {
    const k = m[1] ? Number(m[1]) : 1, del = MockTransport.match(0x03, 0x09, 0x0003);
    let n = 0;
    t.fault(p => del(p) && ++n === k, { mode: 'drop-reply', times: 1 });
    return true;
  }
  return false;
}
