// File transfer for the Orba 2: list, read and (behind explicit gates) write, mkdir and delete.
//
// This is the protocol of docs/SOUND-TRANSFER-SPEC.md §2 (group-9 file ops + group-1 bulk
// registers), sent through the existing transport's request(payload, opts). Safety model:
//  - ONE encoder (encodeCommand) builds every file/bulk payload, and it throws unless the command
//    is on the §2.13 whitelist. Group 1 also holds EnterBootload (01/02), SaveCalData (01/07),
//    RestoreDefaults (01/0F, wipes content) and RestartOrba (01/13): one wrong byte must not be
//    able to reach the wire (spec §5.1 K6). The encoder also checks the shape of every payload
//    (field slots, RX offsets, transfer type), so a bug upstream cannot smuggle a bad path out.
//  - Field rules (§2.2, §3.2, D10): 128-byte NUL-padded slots, at most 127 bytes each, full path
//    at most 108 characters (the longest proven on this unit), allowed characters only, no
//    reserved names. The firmware has no length check: a 128-byte field spills into the next
//    slot and the file would land at an unintended path (K5).
//  - Never overwrite (D1, F2), never resend anything but an RxBulkTransfer block (§2.10, K9),
//    verify every write by reading it back (§0.3), delete only files this session wrote (K7).
//  - A read-only session (readOnly: true) cannot send OpenForWrite, DeleteFile, CreateDirectory
//    or ProcessRxBulkTransfer at all: the hardware self-tests R2-R7 use only such sessions.
//  - Removing one of the user's own sounds (spec §5.1 K7b) is a second, separate delete path: only
//    deleteCheckedFile, only in a remove-only session (removeOnly: true), which can list, read and send
//    that one checked DeleteFile and nothing else that changes the Orba. K7 above is unchanged.

export const GET = 0x02;
export const SET = 0x03;
export const GROUP = Object.freeze({ SYSTEM: 0x01, APP: 0x03, FILE: 0x09 });
export const BULK = Object.freeze({ RX: 0x0004, PROCESS_RX: 0x0005, RX_STATUS: 0x000a, TX: 0x0010, PROCESS_TX: 0x0011, TX_STATUS: 0x0012 });
export const FILE_OP = Object.freeze({ OPEN_READ: 0x0000, OPEN_WRITE: 0x0001, CLOSE: 0x0002, DELETE: 0x0003, GET_CRC: 0x0006, MKDIR: 0x0008 });
export const TRANSFER_TYPE = Object.freeze({ FILE_TRANSFER: 0x000c, DIRECTORY_LS: 0x000d });   // §2.4
export const STATUS = Object.freeze({ OK: 2, FAILED: 1 });                                       // §2.4 0A / 12
export const ATTR = Object.freeze({ DIR: 0x01, READONLY: 0x02, HIDDEN: 0x04, SYSTEM: 0x08, ARCHIVE: 0x10 });   // §2.8

export const LIMITS = Object.freeze({
  FIELD: 128,            // slot size (§2.2)
  FIELD_MAX_BYTES: 127,  // keep a NUL inside every slot (§2.2: no length check on the device)
  PATH_MAX: 108,         // longest full path proven on this unit (§2.2, §3.2, J1)
  BULK_BUF: 512,         // bulkBufSize the app uses even on 1.1.17 (§2.5 "App choice")
  MESSAGE_MAX: 504,      // bytes after the cmd byte per message = bulkBufSize - 8 (§2.1, §2.5)
  CHUNK_DATA: 504,       // data bytes per write chunk; chunk = 8 + 504 = 512 (§2.5)
  READ_WINDOW: 502,      // min(bulkBufSize - 10, remaining) (§2.5, §2.7)
  HEADER: 8,             // [len LE32][off LE32] (§2.5, D4)
  READ_REQUEST_MAX: 136, // largest RX image a read ever needs: header + one path slot (§2.8)
});

/** ACK / error codes (§2.3, switch 140599010). */
export const ERROR_NAMES = Object.freeze({
  0x00: 'None', 0x01: 'InvalidGroupId', 0x02: 'InvalidParameterId', 0x03: 'ReadOnlyParameter',
  0x04: 'WriteOnlyParameter', 0x05: 'Unnamed05', 0x06: 'NotAClientCommand', 0x07: 'NotADeviceCommand',
  0x08: 'InvalidCommand', 0x09: 'LengthMismatch', 0x0a: 'CypressBootloadEnter', 0x0b: 'TooManyRequestedBytes',
  0x0c: 'BulkTransferOverflow', 0x0d: 'BulkTransferBusy',
  0x0e: 'FileCrcMismatch', 0x0f: 'FileNotFound', 0x10: 'NoOpenFile', 0x11: 'DirectoryExists', 0x12: 'FileExists',
  0x13: 'FileIsOpen', 0x14: 'UnableToDelete', 0x15: 'UnableToRename', 0x16: 'UnableToCreate',
  0x17: 'DirectoryNotFound', 0x18: 'NoWriteAccess', 0x19: 'CloseError', 0x1a: 'CommsBusy', 0x1b: 'CommsTimeout',
  0x1c: 'FeatureLocked',
});
export const ERR = Object.freeze(Object.fromEntries(Object.entries(ERROR_NAMES).map(([k, v]) => [v, Number(k)])));
export const errorName = code => ERROR_NAMES[code] ?? `Error0x${Number(code).toString(16).padStart(2, '0')}`;

/**
 * The §2.13 whitelist. Nothing else can be encoded. `data` is the payload shape after the 4-byte
 * header; `mutates` marks commands a read-only session may never send; `gate` marks commands that
 * need an explicit session option.
 *   - 09/0003 DeleteFile: only for files this session wrote (enforced in deleteFile, §2.13, K7).
 *   - 09/0006 GetFileCRC: only from rung R6 on (gate getFileCrc, §2.13, §4 R6).
 *   - Never: 09/04 RenameFile, 09/05 CopyFile, 09/09 DeleteDirectory, 09/0A RenameDirectory, and
 *     every other group-1 SET (§2.13, flag F3). They are simply not in this table.
 */
export const WHITELIST = Object.freeze([
  { cmd: SET, group: GROUP.SYSTEM, param: BULK.RX, name: 'RxBulkTransfer', data: 'rx' },
  { cmd: SET, group: GROUP.SYSTEM, param: BULK.PROCESS_RX, name: 'ProcessRxBulkTransfer', data: 'none', mutates: true },
  { cmd: GET, group: GROUP.SYSTEM, param: BULK.RX_STATUS, name: 'CheckProcessRxStatus', data: 'none' },
  { cmd: SET, group: GROUP.SYSTEM, param: BULK.PROCESS_TX, name: 'ProcessTxBulkTransfer', data: 'none' },
  { cmd: GET, group: GROUP.SYSTEM, param: BULK.TX_STATUS, name: 'CheckProcessTxStatus', data: 'none' },
  { cmd: GET, group: GROUP.SYSTEM, param: BULK.TX, name: 'TxBulkTransfer', data: 'none' },
  { cmd: SET, group: GROUP.FILE, param: FILE_OP.OPEN_READ, name: 'OpenForRead', data: 'fields2' },
  { cmd: SET, group: GROUP.FILE, param: FILE_OP.OPEN_WRITE, name: 'OpenForWrite', data: 'fields2', mutates: true },
  { cmd: SET, group: GROUP.FILE, param: FILE_OP.CLOSE, name: 'Close', data: 'none' },
  { cmd: SET, group: GROUP.FILE, param: FILE_OP.DELETE, name: 'DeleteFile', data: 'fields2', mutates: true },
  { cmd: SET, group: GROUP.FILE, param: FILE_OP.MKDIR, name: 'CreateDirectory', data: 'field1', mutates: true },
  { cmd: GET, group: GROUP.FILE, param: FILE_OP.GET_CRC, name: 'GetFileCRC', data: 'fields2', gate: 'getFileCrc' },
  { cmd: GET, group: GROUP.APP, param: 0x0017, name: 'PresetCrcs', data: 'none' },
  { cmd: GET, group: GROUP.APP, param: 0x002c, name: 'PresetDirCounter', data: 'none' },
  { cmd: GET, group: GROUP.APP, param: 0x002d, name: 'SongDirCounter', data: 'none' },
  { cmd: GET, group: GROUP.APP, param: 0x002e, name: 'SamplePoolDirCounter', data: 'none' },
  { cmd: GET, group: GROUP.APP, param: 0x0032, name: 'StemDirCounter', data: 'none' },
  { cmd: GET, group: GROUP.SYSTEM, param: 0x001e, name: 'AudioEngineVersion', data: 'none' },
  { cmd: GET, group: GROUP.APP, param: 0x000f, name: 'Battery', data: 'none' },   // the app's own battery read (registers.js); the write rungs need >= 50 % (§4)
  { cmd: GET, group: GROUP.APP, param: 0x001b, name: 'BassName', data: 'none' },  // the app's own Bass name read (registers.js bassName)
  { cmd: GET, group: GROUP.APP, param: 0x0019, name: 'LeadName', data: 'none' },  // the app's own Lead name read (registers.js leadName)
  { cmd: GET, group: GROUP.APP, param: 0x001a, name: 'ChordName', data: 'none' }, // the app's own Chord name read (registers.js chordName)
  // Loading a Bass, Lead or Chord sound (§4 R11, flag F1): the part's assign, byte for byte what the app's
  // selectPreset sends (registers.js SELECT; for Bass Connect's own sequence, D5, §2.12 step 6), then the commit
  // 03@0022. Gated (loadSound) and only through loadPartPreset, which first reads the preset back and compares it
  // byte for byte. Never any other part, slot or select: never 03@0023 or 03@0024 (Connect's Chord and Lead selects).
  { cmd: SET, group: GROUP.APP, param: 0x0027, name: 'AssignBassPreset', data: 'assign', gate: 'loadSound' },
  { cmd: SET, group: GROUP.APP, param: 0x0029, name: 'AssignLeadPreset', data: 'assign', gate: 'loadSound' },
  { cmd: SET, group: GROUP.APP, param: 0x0028, name: 'AssignChordPreset', data: 'assign', gate: 'loadSound' },
  { cmd: SET, group: GROUP.APP, param: 0x0022, name: 'SelectBassSlot', data: 'slot0', gate: 'loadSound' },   // the commit every part load sends
  // --- drumkit --- Loading one of the user's own drum kits (rungs D2/D3, flag F1): the Drum assign the app's
  // selectPreset sends (registers.js SELECT.drum), then the same commit 03@0022. Gated, only through loadDrumPreset.
  { cmd: SET, group: GROUP.APP, param: 0x0026, name: 'AssignDrumPreset', data: 'assign', gate: 'loadSound' },
].map(e => Object.freeze(e)));

const findEntry = (cmd, group, param) => WHITELIST.find(e => e.cmd === cmd && e.group === group && e.param === param) || null;
export const isWhitelisted = (cmd, group, param) => !!findEntry(cmd, group, param);
const h2 = n => Number(n).toString(16).padStart(2, '0');
const describe = (cmd, group, param) => `${cmd === GET ? 'GET' : cmd === SET ? 'SET' : `cmd ${h2(cmd)}`} ${h2(group)}/${Number(param).toString(16).padStart(4, '0')}`;
export const opName = (cmd, group, param) => findEntry(cmd, group, param)?.name ?? describe(cmd, group, param);

export class FileTransferError extends Error {
  /**
   * kind: refused (a guard; nothing sent) | device (error ACK) | timeout (no reply: stop sending) |
   * watchdog (status stayed busy for 1 s) | protocol (unexpected reply) | stopped (session already aborted)
   */
  constructor(message, { kind = 'protocol', op = null, code = null, partial = null } = {}) {
    super(message);
    this.name = 'FileTransferError';
    this.kind = kind;
    this.op = op;
    this.code = code;
    this.codeName = code == null ? null : errorName(code);
    this.partial = partial;
  }
}
const refuse = (msg) => new FileTransferError(`refused: ${msg}`, { kind: 'refused' });

// ---- CRC-16/ARC (§2.9): poly 0x8005 reflected (0xA001), init 0, no xorout ---------------------
const CRC_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = (c & 1) ? (c >>> 1) ^ 0xa001 : c >>> 1; t[i] = c; }
  return t;
})();
export function crc16arc(bytes) {
  let c = 0;
  for (let i = 0; i < bytes.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ bytes[i]) & 0xff];
  return c & 0xffff;
}

// ---- small byte helpers -----------------------------------------------------------------------
export const le32 = n => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
export const readLe32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
export const toHex = (bytes, max = Infinity) => {
  const a = Array.from(bytes.length > max ? bytes.slice(0, max) : bytes, b => b.toString(16).padStart(2, '0')).join(' ');
  return bytes.length > max ? `${a} …(+${bytes.length - max})` : a;
};
const utf8 = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const utf8dec = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
const encodeUtf8 = s => utf8 ? Array.from(utf8.encode(s)) : Array.from(String(s), c => c.charCodeAt(0) & 0xff);
const decodeUtf8 = b => utf8dec ? utf8dec.decode(b instanceof Uint8Array ? b : Uint8Array.from(b)) : String.fromCharCode(...b);

// ---- names, paths and 128-byte fields (§2.2 field rules, §3.2, D10) -----------------------------
// Connect's allowed set (D10, string at 140ADB810): anything else Connect silently skips, so the
// firmware has never been shown such a name. '/' is only a separator inside folder paths.
const NAME_RE = /^[0-9A-Za-z!@#$%^&()\-_.]+$/;
// What loadPartPreset and the assign encoder accept: <name>_<32 hex>.artipreset, as every preset on the Orba is named.
const LOADABLE_PRESET_RE = /^[A-Za-z0-9]{1,40}_[0-9a-f]{32}\.artipreset$/;
export const BASS_PRESETS = '/Presets/Bass';
export const LEAD_PRESETS = '/Presets/Lead';
export const CHORD_PRESETS = '/Presets/Chord';
export const DRUM_PRESETS = '/Presets/Drum';   // --- drumkit ---
/**
 * The parts loadPartPreset loads and getPartName reads: [preset folder, assign register, name register] (03@…).
 * This layer's own table (it imports no other module); a test checks it against ownparts.js and registers.js.
 */
export const PART_LOAD = Object.freeze({
  bass: Object.freeze([BASS_PRESETS, 0x0027, 0x001b]),
  lead: Object.freeze([LEAD_PRESETS, 0x0029, 0x0019]),
  chord: Object.freeze([CHORD_PRESETS, 0x0028, 0x001a]),
});
// Reserved prefixes (§3.2, N5): macOS '._' sidecars, the firmware's own 'tmp_' write files
// (the simulator writes to tmp_<name> and commits on Close) and the firmware's autosave song.
const RESERVED = [[/^\._/, "'._'"], [/^tmp_/i, "'tmp_'"], [/^DefaultSavedSong/i, "'DefaultSavedSong'"]];

/** A bare file or folder name: allowed characters, not '.', '..' or all dots, no reserved prefix. */
export function checkName(name, what = 'name') {
  if (typeof name !== 'string' || !name) throw refuse(`${what} must be a non-empty string`);
  if (!NAME_RE.test(name)) throw refuse(`${what} "${name}" has characters outside 0-9 A-Z a-z ! @ # $ % ^ & ( ) - _ . (spec D10)`);
  if (/^\.+$/.test(name)) throw refuse(`${what} "${name}" is only dots`);
  for (const [re, label] of RESERVED) if (re.test(name)) throw refuse(`${what} "${name}" starts with ${label} (spec §3.2)`);
  if (encodeUtf8(name).length > LIMITS.FIELD_MAX_BYTES) throw refuse(`${what} is longer than ${LIMITS.FIELD_MAX_BYTES} bytes (spec §2.2)`);
  return name;
}

/** An absolute folder: '/' or '/A/B' (leading '/', no trailing '/', no empty segments; §2.2 slot 0). */
export function checkDir(dir) {
  if (typeof dir !== 'string' || !dir) throw refuse('folder must be a non-empty string');
  if (dir === '/') return dir;
  if (!dir.startsWith('/')) throw refuse(`folder "${dir}" must start with '/' (spec §2.2)`);
  if (dir.endsWith('/')) throw refuse(`folder "${dir}" must not end with '/' (spec §2.2)`);
  for (const seg of dir.slice(1).split('/')) checkName(seg, 'folder name');
  if (dir.length > LIMITS.PATH_MAX) throw refuse(`path "${dir}" is longer than ${LIMITS.PATH_MAX} characters (spec §3.2)`);
  if (encodeUtf8(dir).length > LIMITS.FIELD_MAX_BYTES) throw refuse(`folder is longer than ${LIMITS.FIELD_MAX_BYTES} bytes (spec §2.2)`);
  return dir;
}

export const joinPath = (dir, name) => (dir === '/' ? `/${name}` : `${dir}/${name}`);

// --- songs --- The one reserved name a session may open: the Orba's autosave song, for READING only, in a plain
// read-only session (never a load or remove-only one). Write, delete, mkdir and GetFileCRC still refuse it, and every
// other reserved name ('._', 'tmp_', any other 'DefaultSavedSong…') is refused everywhere as before.
export const AUTOSAVE_SONG = Object.freeze({ dir: '/Songs', name: 'DefaultSavedSong.artisong' });
const isAutosaveSong = (dir, name) => dir === AUTOSAVE_SONG.dir && name === AUTOSAVE_SONG.name;
// --- songs ---

/** Folder + name, with the full-path limit (§3.2: full path at most 108 characters). autosaveRead: see AUTOSAVE_SONG. */
export function checkFile(dir, name, { autosaveRead = false } = {}) {
  checkDir(dir);
  if (!(autosaveRead === true && isAutosaveSong(dir, name))) checkName(name);
  const full = joinPath(dir, name);
  if (full.length > LIMITS.PATH_MAX) throw refuse(`path "${full}" is longer than ${LIMITS.PATH_MAX} characters (spec §3.2)`);
  return full;
}

/** One 128-byte slot: UTF-8 bytes, then NUL fill. Refuses more than 127 bytes (§2.2). */
export function field(text) {
  if (typeof text !== 'string') throw refuse('a field must be a string');
  const b = encodeUtf8(text);
  if (!b.length) throw refuse('a field must not be empty');
  if (b.length > LIMITS.FIELD_MAX_BYTES) throw refuse(`field is ${b.length} bytes; at most ${LIMITS.FIELD_MAX_BYTES} (spec §2.2)`);
  if (b.includes(0)) throw refuse('a field must not contain NUL');
  while (b.length < LIMITS.FIELD) b.push(0);
  return b;
}
/** [dir:128][name:128] for Open/Delete/GetFileCRC, all rules checked. */
export const fileFields = (dir, name, opts) => { checkFile(dir, name, opts); return [...field(dir), ...field(name)]; };
/** [path:128] for CreateDirectory and the listing request. */
export const pathField = (dir) => field(checkDir(dir));

// Decode a slot back to its string and re-check it: the encoder's own guard (not just the builder's).
function slotString(slot) {
  const k = slot.indexOf(0);
  if (k < 1 || k > LIMITS.FIELD_MAX_BYTES) throw refuse('a field slot must hold 1-127 bytes and a NUL');
  for (let i = k; i < slot.length; i++) if (slot[i] !== 0) throw refuse('a field slot has bytes after its NUL (spec §2.2 spill-over)');
  return decodeUtf8(slot.slice(0, k));
}

// ---- the one encoder --------------------------------------------------------------------------
function checkRx(bytes, { readOnly, maxMessage, rxType }) {
  if (bytes.length < 3) throw refuse('RxBulkTransfer needs an offset and data');
  const off = (bytes[0] << 8) | bytes[1];
  const type = off === 0 && bytes.length >= 4 ? (bytes[2] << 8) | bytes[3] : null;
  // A listing request always goes as ONE message (143 bytes after the cmd byte, as Connect sends it,
  // §2.8), whatever the session's message size: that size (the §4 R9 fallback) is for write chunks.
  const limit = type === TRANSFER_TYPE.DIRECTORY_LS ? LIMITS.MESSAGE_MAX : Math.min(maxMessage, LIMITS.MESSAGE_MAX);
  if (3 + bytes.length > limit) throw refuse(`RxBulkTransfer message is ${3 + bytes.length} bytes after the cmd byte; limit ${limit} (spec §2.1)`);
  let n;
  if (off === 0) {
    // The type word travels only with offset 0 (§2.4). Only the two file types: the other bulk
    // types (modifiers, synth patch, curves, …) would write sound-engine state on ProcessRx.
    if (bytes.length < 5) throw refuse('RxBulkTransfer at offset 0 needs a type word and data');
    if (type !== TRANSFER_TYPE.FILE_TRANSFER && type !== TRANSFER_TYPE.DIRECTORY_LS) throw refuse(`bulk transfer type 0x${type.toString(16)} is not a file type (spec §2.4)`);
    n = bytes.length - 4;
    // A listing request is exactly one of Connect's two forms, whole in this one message: the 8-byte
    // [len][off] follow-up, or [len][off][path:128], whose path slot is checked like any field. Any
    // other length would leave the device to take the path from whatever is left in its RX buffer.
    if (type === TRANSFER_TYPE.DIRECTORY_LS) {
      if (n !== LIMITS.HEADER && n !== LIMITS.READ_REQUEST_MAX) throw refuse('a listing request is [len][off] or [len][off][path:128], in one message (spec §2.8)');
      if (n === LIMITS.READ_REQUEST_MAX) checkDir(slotString(bytes.slice(4 + LIMITS.HEADER, 4 + LIMITS.READ_REQUEST_MAX)));
    }
    // A read-only session only ever asks for a file window: exactly [len][off].
    if (readOnly && type === TRANSFER_TYPE.FILE_TRANSFER && n !== LIMITS.HEADER) throw refuse('read-only session: a file RX image must be an 8-byte read request');
  } else {
    // A message at offset > 0 only ever carries the rest of a write chunk: requests (listing, read
    // windows) go in one message. rxType is the type the session last placed at offset 0.
    if (readOnly) throw refuse('read-only session: a request goes in one RxBulkTransfer message');
    if (rxType !== TRANSFER_TYPE.FILE_TRANSFER) throw refuse('an RxBulkTransfer message at offset > 0 belongs only to a file write chunk (spec §2.6)');
    n = bytes.length - 2;
  }
  if (off + n > LIMITS.BULK_BUF) throw refuse(`RxBulkTransfer writes past the ${LIMITS.BULK_BUF}-byte RX buffer`);
  // A read-only session only ever places a read/listing request (at most header + one path slot).
  if (readOnly && off + n > LIMITS.READ_REQUEST_MAX) throw refuse('read-only session: RX image larger than a read request');
}

/**
 * Build the payload [cmd][group][pH][pL][data…] for a file/bulk command, or throw.
 * Every group-1 and group-9 frame this module sends is built here and nowhere else.
 * ctx: { readOnly, gates: { getFileCrc }, maxMessage, rxType (the type of the last offset-0 RX message) }
 */
export function encodeCommand(cmd, group, param, data = [], ctx = {}) {
  const { readOnly = false, gates = {}, maxMessage = LIMITS.MESSAGE_MAX, rxType = null } = ctx;
  const entry = findEntry(cmd, group, param);
  if (!entry) throw refuse(`${describe(cmd, group, param)} is not on the file-transfer whitelist (spec §2.13)`);
  if (entry.gate && gates[entry.gate] !== true) throw refuse(`${entry.name} is gated (spec ${entry.gate === 'loadSound' ? '§4 R11, flag F1: loading a sound' : '§2.13: from rung R6 on'})`);
  if (readOnly && entry.mutates) throw refuse(`${entry.name} in a read-only session`);
  // A remove-only session (K7b): list, read and deleteCheckedFile's one DeleteFile. Every other command that
  // changes the Orba is refused here: OpenForWrite, CreateDirectory, ProcessRx, write chunks, assign and select.
  const removeOnly = ctx.removeOnly === true, checkedDelete = ctx.checkedDelete ?? null;
  if (removeOnly && (entry.gate === 'loadSound' || (entry.mutates && entry.name !== 'DeleteFile'))) throw refuse(`${entry.name} in a remove-only session (spec K7b)`);
  const bytes = Array.from(data ?? []);
  for (const b of bytes) if (!Number.isInteger(b) || b < 0 || b > 255) throw refuse(`${entry.name}: data must be bytes`);
  if (removeOnly && entry.data === 'rx') {
    // the RX buffer holds only what a read-only session may place there: a listing or a read request
    try { checkRx(bytes, { readOnly: true, maxMessage, rxType }); }
    catch (e) { throw refuse(`remove-only session: ${String(e.message).replace(/^refused: (read-only session: )?/, '')} (spec K7b)`); }
  }
  switch (entry.data) {
    case 'none':
      if (bytes.length) throw refuse(`${entry.name} takes no data`);
      break;
    case 'rx':
      checkRx(bytes, { readOnly, maxMessage, rxType });
      break;
    case 'fields2': {
      if (bytes.length !== 2 * LIMITS.FIELD) throw refuse(`${entry.name} needs exactly [dir:128][name:128]`);
      // --- songs --- only an OpenForRead in a plain read-only session may name the autosave song
      const autosaveRead = readOnly === true && !removeOnly && gates.loadSound !== true && entry.name === 'OpenForRead';
      checkFile(slotString(bytes.slice(0, LIMITS.FIELD)), slotString(bytes.slice(LIMITS.FIELD)), { autosaveRead });
      break;
    }
    case 'field1':
      if (bytes.length !== LIMITS.FIELD) throw refuse(`${entry.name} needs exactly [path:128]`);
      if (checkDir(slotString(bytes)) === '/') throw refuse(`${entry.name} of '/'`);
      break;
    case 'assign': {
      // [preset file name, NUL-padded to 128][slot 0] = 129 bytes (§2.11; the app's filenameBytes(name, 129))
      if (bytes.length !== LIMITS.FIELD + 1) throw refuse(`${entry.name} needs exactly [name:128][slot]`);
      const n = slotString(bytes.slice(0, LIMITS.FIELD));
      if (!LOADABLE_PRESET_RE.test(n)) throw refuse(`${entry.name}: ${JSON.stringify(n)} is not a preset file name`);
      checkName(n);
      if (bytes[LIMITS.FIELD] !== 0) throw refuse(`${entry.name}: slot must be 0`);
      break;
    }
    case 'slot0':
      if (bytes.length !== 1 || bytes[0] !== 0) throw refuse(`${entry.name} takes exactly [00]`);
      break;
    default: throw refuse('internal: unknown data shape');
  }
  if (removeOnly && entry.name === 'DeleteFile') {
    // Only the DeleteFile deleteCheckedFile is sending right now, for exactly its file: never K7's deleteFile
    // or a cleanup in this session (the two delete paths never mix), never any other path.
    const d = slotString(bytes.slice(0, LIMITS.FIELD)), n = slotString(bytes.slice(LIMITS.FIELD));
    if (!checkedDelete || checkedDelete.dir !== d || checkedDelete.name !== n) throw refuse('DeleteFile in a remove-only session goes only through deleteCheckedFile (spec K7b)');
    if (!removeAllowedByPolicy(d, n)) throw refuse(`DeleteFile ${joinPath(d, n)}: not a user Bass settings file or a sound file in a User pool (spec K7b)`);
  }
  return [cmd, group, (param >> 8) & 0xff, param & 0xff, ...bytes];
}

// ---- bulk message and chunk builders (pure; used by the session and the golden tests) ----------
/**
 * Split an RX image into RxBulkTransfer data parts ([oH oL (tH tL) bytes…]). The type word goes only
 * with offset 0 (§2.4); each message carries min(left, maxMessage - 7) bytes with it, or
 * min(left, maxMessage - 5) without: 497 then 15 for a full 512-byte chunk (§2.6 step 2.2).
 */
export function rxMessages(type, image, maxMessage = LIMITS.MESSAGE_MAX) {
  const out = [];
  for (let o = 0; o < image.length;) {
    const head = o === 0 ? 7 : 5;
    const n = Math.min(image.length - o, maxMessage - head);
    if (n < 1) throw refuse('message size too small');
    out.push([(o >> 8) & 0xff, o & 0xff, ...(o === 0 ? [(type >> 8) & 0xff, type & 0xff] : []), ...Array.from(image.slice(o, o + n))]);
    o += n;
  }
  return out;
}
/** Write chunks [len LE32][fileOffset LE32][data] of at most chunkData bytes; a 0-byte file is one header-only chunk (§2.6). */
export function chunkImages(bytes, chunkData = LIMITS.CHUNK_DATA) {
  const out = [];
  let off = 0;
  do {
    const n = Math.min(chunkData, bytes.length - off);
    out.push([...le32(n), ...le32(off), ...Array.from(bytes.slice(off, off + n))]);
    off += n;
  } while (off < bytes.length);
  return out;
}
export const readRequest = (len, off) => [...le32(len), ...le32(off)];

// ---- listing (§2.8) ---------------------------------------------------------------------------
const attrFlags = a => Object.entries(ATTR).filter(([, bit]) => a & bit).map(([k]) => k);
/** Parse concatenated entries name\0 + attr u16 BE + crc u16 BE. Trailing NUL padding is tolerated. */
export function parseListing(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  const out = [];
  for (let i = 0; i < b.length;) {
    const nul = b.indexOf(0, i);
    if (nul === i) {
      for (let j = i; j < b.length; j++) if (b[j] !== 0) throw new FileTransferError(`listing has an empty name at byte ${i}`, { kind: 'protocol' });
      break;
    }
    if (nul < 0 || nul + 5 > b.length) throw new FileTransferError(`listing is truncated at byte ${i}`, { kind: 'protocol' });
    const attr = (b[nul + 1] << 8) | b[nul + 2];
    const crc = (b[nul + 3] << 8) | b[nul + 4];
    out.push({ name: decodeUtf8(b.slice(i, nul)), dir: (attr & ATTR.DIR) !== 0, attr, crc, flags: attrFlags(attr) });
    i = nul + 5;
  }
  return out;
}
/** Inverse of parseListing (the mock uses it). */
export function encodeListing(entries) {
  const out = [];
  for (const e of entries) out.push(...encodeUtf8(e.name), 0, (e.attr >> 8) & 0xff, e.attr & 0xff, (e.crc >> 8) & 0xff, e.crc & 0xff);
  return out;
}

/**
 * Connect's own delete whitelist (D9, 140591130): presets, songs and stems only. WAVs are never
 * deleted by Connect (F3); the one exception is rung R8/R9's inert O2STEST test WAVs (§4 R8).
 */
export function deleteAllowedByPolicy(dir, name) {
  if (/^\/Presets(\/|$)/.test(dir) && /\.artipreset$/i.test(name)) return true;
  if (/^\/Songs(\/|$)/.test(dir) && (/\.artisong$/i.test(name) || name === 'Metadata.skeleton')) return true;
  if (/^\/Stems(\/|$)/.test(dir) && /\.artistem$/i.test(name)) return true;
  if (/^\/SamplePools\/User\/O2STEST_[0-9a-f]{32}$/.test(dir) && /^O2STEST\d*_[0-9a-f]{32}\.wav$/.test(name)) return true;
  return false;
}

/**
 * Rollback only (cleanupOwnFiles, never deleteFile): the delete whitelist plus a WAV inside a user pool
 * folder. With the K7 checks in _delete (this session created the file: its Close answered 00 and the
 * fresh listing before the Open did not show it) and the caller's keep list (files verified by
 * read-back stay), this removes only a WAV this run wrote and could not verify, e.g. a partial one
 * committed under its final name (K2) that would otherwise block a re-install. WAV DeleteFile was
 * proven on this unit by R8 (2026-11-29).
 */
export function rollbackDeleteAllowed(dir, name) {
  if (deleteAllowedByPolicy(dir, name)) return true;
  return /^\/SamplePools\/User\/[A-Za-z0-9]{1,40}_[0-9a-f]{32}$/.test(dir) && /^[A-Za-z0-9]{1,40}_[0-9a-f]{32}\.wav$/.test(name);
}

// ---- the remove path (spec §5.1 K7b): what deleteCheckedFile may ever delete --------------------------
/** The Orba's own list of its factory files and its content version, read by loadRemoveGuards (K7b). */
export const FACTORY_LIST_FILE = Object.freeze({ dir: '/', name: 'temari_factory_content_file_list.txt' });
export const FACTORY_VERSION_FILE = Object.freeze({ dir: '/', name: 'temari_factory_content_version.txt' });
/** The factory list must parse to this many entries (the real one has 1,693), or nothing is removed (A4). */
export const FACTORY_LIST_RANGE = Object.freeze({ min: 1000, max: 5000 });
const REMOVE_ID = '[A-Za-z0-9]{1,40}_[0-9a-f]{32}';
const REMOVE_PRESET_RE = new RegExp(`^${REMOVE_ID}\\.artipreset$`);
const REMOVE_POOL_RE = new RegExp(`^/SamplePools/User/${REMOVE_ID}$`);
const REMOVE_SAMPLE_RE = new RegExp(`^${REMOVE_ID}\\.wav$`);
// Every factory= / readOnly= of a settings file, with its quoted value (group 1 or 2; neither: no quoted value).
// Round 3 (R5): any value but "0" refuses, not only "1".
const FACTORY_FLAG_RE = /\bfactory\s*=\s*(?:"([^"]*)"|'([^']*)')?/gi;
const READONLY_FLAG_RE = /\breadOnly\s*=\s*(?:"([^"]*)"|'([^']*)')?/gi;
// Hardening round 4 (S2): the bytes a plain settings file may hold (install.js planUserPresetRemove, S1): printable
// ASCII, tab, LF, CR. Used only by deleteCheckedFile.
const PLAIN_PRESET_BYTE = c => (c >= 0x20 && c <= 0x7e) || c === 0x09 || c === 0x0a || c === 0x0d;

/**
 * K7b: the only two shapes deleteCheckedFile may delete: a user settings file in /Presets/Bass, /Presets/Lead or
 * /Presets/Chord, or a sound file in one User pool folder. Everything else is refused: songs, stems, other pools,
 * the Drum folder, folders and the reserved names ('._', 'tmp_', 'DefaultSavedSong'). These shapes alone also match
 * the factory Bass, Lead and Chord settings files, so deleteCheckedFile checks the factory list and the flags as
 * well (A6).
 */
export function removeAllowedByPolicy(dir, name) {
  if (typeof dir !== 'string' || typeof name !== 'string') return false;
  if (RESERVED.some(([re]) => re.test(name) || dir.split('/').some(seg => re.test(seg)))) return false;
  if ((dir === BASS_PRESETS || dir === LEAD_PRESETS || dir === CHORD_PRESETS) && REMOVE_PRESET_RE.test(name)) return true;
  if (REMOVE_POOL_RE.test(dir) && REMOVE_SAMPLE_RE.test(name)) return true;
  return false;
}

// --- drumkit ---
/**
 * K7b for the user's own drum kits: the only two shapes a kit remove may ever delete: a user kit settings file
 * in /Presets/Drum, or a pad sound in one /SamplePools/User/UserDrums_<32hex> folder. Never a factory pool,
 * never a folder, never the reserved names. As for Bass, the shape alone also matches factory kits, so the
 * factory list and the flags must refuse those too (drumkit.js kitRemoveBlock). Not wired to a delete yet:
 * deleteCheckedFile keeps refusing /Presets/Drum (removeAllowedByPolicy never allows it).
 */
export function drumRemoveAllowedByPolicy(dir, name) {
  if (typeof dir !== 'string' || typeof name !== 'string') return false;
  if (RESERVED.some(([re]) => re.test(name) || dir.split('/').some(seg => re.test(seg)))) return false;
  if (dir === DRUM_PRESETS && REMOVE_PRESET_RE.test(name)) return true;
  return /^\/SamplePools\/User\/UserDrums_[0-9a-f]{32}$/.test(dir) && REMOVE_SAMPLE_RE.test(name);
}

/**
 * The factory list's text: one `.\Root\…` path per line (CRLF). -> { paths: Set of lower-case '/…' paths, count }.
 * Any other line, or no line at all, is refused: a list that cannot be read in full protects nothing.
 * Round 3 (R6): a list whose text does not end with a line break is refused: it may have been cut short (the real
 * list ends with CRLF). An empty text has no line at all (count 0; loadRemoveGuards refuses it).
 */
export function parseFactoryList(bytes) {
  const root = '.\\Root\\';
  const text = decodeUtf8(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? [])).replace(/^\uFEFF/, '');
  if (text && !text.endsWith('\n')) throw refuse('the factory list does not end with a line break, so it may be cut short (spec K7b)');
  const paths = new Set();
  let count = 0;
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line) continue;
    if (!line.startsWith(root) || line.length === root.length || line.includes('/')) throw refuse(`the factory list has a line that is not a .\\Root\\ path (line ${count + 1}; spec K7b)`);
    // Round 2: a line counts only as a file path: printable ASCII, and no part empty, '.', '..', or with a space at
    // either end (the real list's 1,693 lines have none of these).
    const parts = line.slice(root.length).split('\\');
    if (/[^\x20-\x7e]/.test(line) || parts.some(p => !p || p === '.' || p === '..' || p !== p.trim())) throw refuse(`the factory list has a line that is not a file path (line ${count + 1}; spec K7b)`);
    paths.add(`/${line.slice(root.length).split('\\').join('/')}`.toLowerCase());
    count++;
  }
  return { paths, count };
}

/** The content version file's text: 40 hex digits (trimmed, lower case), or null for anything else. */
export function factoryVersionOf(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? []);
  if (!b.length || b.length > 64 || b.some(x => (x < 0x20 || x > 0x7e) && x !== 0x09 && x !== 0x0a && x !== 0x0d)) return null;
  const t = String.fromCharCode(...b).trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(t) ? t : null;
}

// The guards a session read with loadRemoveGuards: session -> { factory: Set, version, count }. Kept here,
// not on the session, so nothing outside this module can set or change them.
const REMOVE_GUARDS = new WeakMap();
// The one DeleteFile deleteCheckedFile is sending: session -> { dir, name }, set just before its one _set (hardening
// H12). The first encode takes it (round 2: _encCtx reads it once and deletes it), so no other frame can use it, not
// even one a transport or clock sends from inside that same _send; deleteCheckedFile's finally deletes it too.
// Module-private like the guards: no data property a caller sets on a session can arm a DeleteFile in a remove-only
// session. (Code that holds the session can still replace its methods or use its transport directly; this guards
// against mistakes in this app, not against such code.)
const ARMED_DELETE = new WeakMap();
/**
 * Why deleteCheckedFile refused (err.reason, hardening H6). These three mean the file on the Orba is not the
 * one the checks saw (it changed on the Orba: gone, another size, other bytes); every other reason is a program
 * error of the caller. factoryFlag and readOnlyFlag are not among them: the file is then byte-identical to the
 * PC copy, which a plan never holds with those flags (planUserPresetRemove refuses it), so it did not change.
 */
export const DELETE_CHANGED_REASONS = Object.freeze(['notListed', 'sizeDiffers', 'bytesDiffer']);
const refuseWhy = (reason, msg) => { const e = refuse(msg); e.reason = reason; return e; };

const ackCode = r => (r.length === 3 && r[0] === 0x01 ? (r[1] << 8) | r[2] : null);
/**
 * Does this Close answer show the file is no longer open on the Orba? 00, 0x10 NoOpenFile, and for a
 * write 0x12 FileExists (the old file was kept, D1). Any other answer (0x0D/0x1A busy, 0x13, 0x19, …)
 * proves nothing, so the file is treated as possibly still open: no DeleteFile or listing next to it,
 * and after the 10 s wait the one closeAfterAbort Close (spec §4 universal recovery).
 */
const closeReleased = (f, code) => code === 0 || code === ERR.NoOpenFile || (f?.mode === 'write' && code === ERR.FileExists);
const uintBE = v => (v.length >= 1 && v.length <= 4 ? v.reduce((a, b) => a * 256 + b, 0) : null);
const sameBytes = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
const defaultNow = () => (globalThis.performance?.now ? globalThis.performance.now() : Date.now());

/**
 * One file-transfer conversation with the Orba over an existing transport. One operation at a
 * time; after any abort the session stops (spec §4 "universal stop") and refuses further work.
 * The transport must not be shared with an OrbaDevice: its polling and resync reads would go out
 * between the bulk steps (spec K10).
 */
export class FileSession {
  /**
   * @param transport  object with request(payload, { timeout, retries }) -> reply payload
   * @param opts.readOnly          true: OpenForWrite/DeleteFile/CreateDirectory/ProcessRx cannot be encoded
   * @param opts.timeoutMs         per-command reply timeout (4000, §2.10)
   * @param opts.rxResends         resends of a timed-out RxBulkTransfer block (idempotent by offset, §2.10)
   * @param opts.statusWatchdogMs  ProcessRx/ProcessTx status polling limit (1000, §2.10)
   * @param opts.maxMessage        bytes after the cmd byte per RxBulkTransfer message of a WRITE chunk (504;
   *                               128 is the §4 R9 fallback). Listing and read requests always go as one message.
   * @param opts.enableGetFileCrc  allow GET 09/0006 (only from rung R6 on, §2.13)
   * @param opts.removeOnly        a remove-only session (K7b): list, read and deleteCheckedFile; nothing else that
   *                               changes the Orba can be encoded, K7's deleteFile included
   */
  constructor(transport, opts = {}) {
    if (!transport || typeof transport.request !== 'function') throw new Error('FileSession needs a transport with request()');
    this.t = transport;
    this.readOnly = opts.readOnly === true;
    this.timeoutMs = opts.timeoutMs ?? 4000;
    this.rxResends = Math.max(0, Math.min(5, opts.rxResends ?? 1));   // Connect's MIDI limit is likely 5 (D3)
    this.statusWatchdogMs = opts.statusWatchdogMs ?? 1000;
    this.maxMessage = opts.maxMessage ?? LIMITS.MESSAGE_MAX;
    if (!Number.isInteger(this.maxMessage) || this.maxMessage < 32 || this.maxMessage > LIMITS.MESSAGE_MAX) throw new Error(`maxMessage must be 32-${LIMITS.MESSAGE_MAX}`);
    this.enableGetFileCrc = opts.enableGetFileCrc === true;
    this.enableLoadSound = opts.enableLoadSound === true;   // §4 R11 (F1): a part's assign and SelectBassSlot, via loadPartPreset / loadDrumPreset only
    // K7b: deleteCheckedFile only, never with a write, load or read-only session. Fixed for the session's life
    // (not writable): a remove-only session cannot be switched back to a normal one (hardening H12).
    Object.defineProperty(this, 'removeOnly', { value: opts.removeOnly === true, enumerable: true, writable: false, configurable: false });
    if (this.removeOnly && (this.readOnly || this.enableLoadSound)) throw new Error('a removeOnly session cannot also be readOnly or load a sound (spec K7b)');
    this.maxFileBytes = opts.maxFileBytes ?? 64 * 1024 * 1024;   // no free-space query exists (F8); a sane cap on reads and writes
    this.maxPullsPerBuffer = opts.maxPullsPerBuffer ?? 512;
    this.maxTxBuffer = opts.maxTxBuffer ?? 16384 + 16;           // the largest bulk buffer Connect ever selects (§2.5)
    this.transcriptLimit = opts.transcriptLimit ?? 60000;
    this.transcriptBytes = opts.transcriptBytes ?? 48;           // hex bytes kept per frame (lengths are always kept)
    this.now = opts.now ?? defaultNow;
    this.stopped = null;          // reason, once the session aborted
    this.stopKind = null;         // the kind of the error that stopped it ('timeout': the Orba stopped answering)
    // { mode, dir, name, confirmed } while a file may be open on the device. Set BEFORE the Open goes
    // out (confirmed: false), because a lost Open reply may still have opened it (§4 recovery).
    this.openFile = null;
    // lower-case full path -> { dir, name, state }: opened for write by THIS session (Open answered 00).
    // state 'open' | 'closed' (a Close answered 00: this session created it, so it may delete it, K7) |
    // 'unknown' (the Close got no answer or another code: it may be an older file, never deleted).
    this._own = new Map();
    this._partial = null;         // { dir, name } of a write that did not finish
    this._rxType = null;          // type word of the last offset-0 RxBulkTransfer sent (what the RX buffer holds)
    this._busy = false;
    this._closeAfterAbortUsed = false;
    this._t0 = this.now();
    this.transcript = [];
    this.transcriptDropped = 0;
    this.counts = { framesOut: 0, framesIn: 0, bytesOut: 0, bytesIn: 0, timeouts: 0, resends: 0, byOp: {} };
  }

  // ---- transcript ----------------------------------------------------------------------------
  _log(dir, op, bytes, note) {
    const e = { t: Math.round(this.now() - this._t0), dir, op };
    if (bytes) { e.len = bytes.length; e.hex = toHex(bytes, this.transcriptBytes); }
    if (note) e.note = note;
    if (this.transcript.length >= this.transcriptLimit) {
      // Keep the start (how it began) and the end (how it stopped); drop a block from the middle.
      const keepHead = Math.floor(this.transcriptLimit / 10), cut = Math.floor(this.transcriptLimit / 5);
      this.transcript.splice(keepHead, cut, { t: e.t, dir: 'note', op: 'transcript', note: `${cut} frames dropped here` });
      this.transcriptDropped += cut;
    }
    this.transcript.push(e);
    const c = this.counts.byOp[op] || (this.counts.byOp[op] = { out: 0, in: 0, timeouts: 0 });
    if (dir === 'out') { this.counts.framesOut++; this.counts.bytesOut += bytes.length; c.out++; }
    if (dir === 'in') { this.counts.framesIn++; this.counts.bytesIn += bytes.length; c.in++; }
    if (dir === 'timeout') { this.counts.timeouts++; c.timeouts++; }
  }
  summary({ lastFrames = 12 } = {}) {
    return {
      ms: Math.round(this.now() - this._t0), readOnly: this.readOnly, maxMessage: this.maxMessage,
      framesOut: this.counts.framesOut, framesIn: this.counts.framesIn, bytesOut: this.counts.bytesOut, bytesIn: this.counts.bytesIn,
      timeouts: this.counts.timeouts, resends: this.counts.resends, byOp: this.counts.byOp,
      stopped: this.stopped, openFile: this.openFile, partial: this._partial,
      ownFiles: [...this._own.values()].map(f => joinPath(f.dir, f.name)),
      ownershipUnknown: [...this._own.values()].filter(f => f.state === 'unknown').map(f => joinPath(f.dir, f.name)),
      transcriptEntries: this.transcript.length, transcriptDropped: this.transcriptDropped,
      lastFrames: this.transcript.slice(-lastFrames),
    };
  }

  // ---- low level -------------------------------------------------------------------------------
  _stop(err) {
    if (!this.stopped) { this.stopped = `${err.kind}: ${err.message}`; this.stopKind = err.kind; this._log('note', 'stop', null, this.stopped); }
    return err;
  }
  _encCtx() {
    const checkedDelete = ARMED_DELETE.get(this) ?? null;   // read once (round 2): the next encode no longer sees it
    ARMED_DELETE.delete(this);
    return { readOnly: this.readOnly, removeOnly: this.removeOnly, checkedDelete, gates: { getFileCrc: this.enableGetFileCrc, loadSound: this.enableLoadSound }, maxMessage: this.maxMessage, rxType: this._rxType };
  }

  /** Encode (guards first: nothing is sent if they throw), send once, record. resend > 0 only for RxBulkTransfer. */
  async _send(cmd, group, param, data = [], { resend = 0, cleanup = false } = {}) {
    if (this.stopped && !cleanup) throw new FileTransferError(`session stopped (${this.stopped})`, { kind: 'stopped' });
    // Only an RxBulkTransfer block is idempotent (it carries its own RX offset). A resent ProcessRx,
    // ProcessTx, OpenForWrite, Close or DeleteFile could duplicate or append a chunk (§2.10, K9).
    const isRx = cmd === SET && group === GROUP.SYSTEM && param === BULK.RX;
    if (resend && !isRx) throw refuse(`${opName(cmd, group, param)} is never resent (spec §2.10)`);
    const payload = encodeCommand(cmd, group, param, data, this._encCtx());
    // ProcessRx makes the device consume its RX buffer: only ever a file chunk, into a file this
    // session opened for write (Connect never sends it on a listing buffer, §2.6, §2.8).
    if (cmd === SET && group === GROUP.SYSTEM && param === BULK.PROCESS_RX
      && !(this.openFile?.mode === 'write' && this.openFile.confirmed && this._rxType === TRANSFER_TYPE.FILE_TRANSFER)) {
      throw refuse('ProcessRxBulkTransfer only right after a file chunk, with a file open for write (spec §2.6)');
    }
    if (isRx && payload[4] === 0 && payload[5] === 0) this._rxType = (payload[6] << 8) | payload[7];
    const op = opName(cmd, group, param);
    for (let attempt = 0; ; attempt++) {
      this._log('out', op, payload, attempt ? `resend ${attempt}` : undefined);
      let reply;
      try {
        // retries: 0 always. The transport would otherwise resend on its own; here only an
        // RxBulkTransfer block may ever be resent, and the loop below does that visibly (§2.10, K9).
        reply = await this.t.request(payload, { timeout: this.timeoutMs, retries: 0 });
      } catch (e) {
        this._log('timeout', op, null, e?.message || String(e));
        this.lastReplyOk = false;
        if (attempt < resend) { this.counts.resends++; continue; }
        const err = this._stop(new FileTransferError(`${op}: no reply (${e?.message || e})`, { kind: 'timeout', op }));
        this.stopKind = 'timeout';   // sticky: after ANY lost reply only the one closeAfterAbort Close may follow (§4), even if an earlier error stopped the session first
        throw err;
      }
      if (!reply || typeof reply.length !== 'number') throw this._stop(new FileTransferError(`${op}: empty reply`, { kind: 'protocol', op }));
      reply = Array.from(reply);
      this._log('in', op, reply);
      this.lastReplyOk = true;
      return reply;
    }
  }
  /** SET expecting an ACK 01 eH eL; returns the code (0 = OK). Anything else stops the session. */
  async _set(group, param, data, opts) {
    const reply = await this._send(SET, group, param, data, opts);
    const code = ackCode(reply);
    if (code === null) throw this._stop(new FileTransferError(`${opName(SET, group, param)}: unexpected reply ${toHex(reply, 16)}`, { kind: 'protocol', op: opName(SET, group, param) }));
    return code;
  }
  async _setOk(group, param, data, opts) {
    const code = await this._set(group, param, data, opts);
    if (code !== 0) throw this._stop(new FileTransferError(`${opName(SET, group, param)}: device answered ${errorName(code)} (0x${h2(code)})`, { kind: 'device', op: opName(SET, group, param), code }));
  }
  /** GET; returns { value } or { error: code } (an error ACK is an answer). A malformed reply stops the session. */
  async _get(group, param, data) {
    const op = opName(GET, group, param);
    const reply = await this._send(GET, group, param, data);
    const code = ackCode(reply);
    if (code !== null && code !== 0) return { error: code };
    if (code === 0 || reply.length < 4 || reply[0] !== GET || reply[1] !== group || ((reply[2] << 8) | reply[3]) !== param) {
      throw this._stop(new FileTransferError(`${op}: unexpected reply ${toHex(reply, 16)}`, { kind: 'protocol', op }));
    }
    return { value: reply.slice(4) };
  }
  async _getValue(group, param, data) {
    const r = await this._get(group, param, data);
    if (r.error != null) throw this._stop(new FileTransferError(`${opName(GET, group, param)}: device answered ${errorName(r.error)} (0x${h2(r.error)})`, { kind: 'device', op: opName(GET, group, param), code: r.error }));
    return r.value;
  }
  _exclusive(fn) {
    if (this._busy) return Promise.reject(new FileTransferError('FileSession is busy: one file operation at a time', { kind: 'refused' }));
    if (this.stopped) return Promise.reject(new FileTransferError(`session stopped (${this.stopped})`, { kind: 'stopped' }));
    this._busy = true;
    return Promise.resolve().then(fn).finally(() => { this._busy = false; });
  }

  // ---- bulk state machines (§2.4-§2.7) ---------------------------------------------------------
  /** Poll a status register back to back: 2 = done, 1 = failed, anything else again, for at most the watchdog (§2.6 step 2.4). */
  async _pollStatus(param, label) {
    const t0 = this.now();
    for (;;) {
      const v = await this._getValue(GROUP.SYSTEM, param);
      if (v.length !== 1) throw this._stop(new FileTransferError(`${label} status: reply length ${v.length}, expected 1`, { kind: 'protocol', op: opName(GET, GROUP.SYSTEM, param) }));
      if (v[0] === STATUS.OK) return;
      if (v[0] === STATUS.FAILED) throw this._stop(new FileTransferError(`${label}_OP_FAILED`, { kind: 'device', op: opName(GET, GROUP.SYSTEM, param) }));
      // kind 'watchdog', not 'timeout': the device is still answering (busy), so a cleanup Close may follow.
      if (this.now() - t0 > this.statusWatchdogMs) throw this._stop(new FileTransferError(`${label} status watchdog (${this.statusWatchdogMs} ms) expired`, { kind: 'watchdog', op: opName(GET, GROUP.SYSTEM, param) }));
    }
  }
  /**
   * Place an image in the device RX buffer; ACK after every message. Only these blocks may be resent.
   * A request (listing, read window) always goes as ONE message, as Connect sends it (§2.7, §2.8);
   * only a write chunk (chunk: true) is split by the session's message size (the §4 R9 fallback).
   */
  async _pushRx(type, image, { chunk = false } = {}) {
    if (chunk && type !== TRANSFER_TYPE.FILE_TRANSFER) throw refuse('only a file chunk is split into messages');
    const parts = rxMessages(type, image, chunk ? this.maxMessage : LIMITS.MESSAGE_MAX);
    if (!chunk && parts.length !== 1) throw refuse('a request goes as one RxBulkTransfer message (spec §2.8)');
    for (const part of parts) await this._setOk(GROUP.SYSTEM, BULK.RX, part, { resend: this.rxResends });
  }
  /** Push one write chunk and have the device consume it (ProcessRx, then status 0A). Only _write calls this. */
  async _bulkPush(image) {
    if (this.openFile?.mode !== 'write' || !this.openFile.confirmed) throw refuse('a file chunk needs a file open for write');
    await this._pushRx(TRANSFER_TYPE.FILE_TRANSFER, image, { chunk: true });
    await this._setOk(GROUP.SYSTEM, BULK.PROCESS_RX);       // never resent: a repeat could append the chunk twice (K9)
    await this._pollStatus(BULK.RX_STATUS, 'RX');
  }
  /** Have the device build a TX response from the RX request (ProcessTx, status 12), then pull it with 01/10 until an empty reply. */
  async _bulkPull() {
    await this._setOk(GROUP.SYSTEM, BULK.PROCESS_TX);       // never resent (§2.10)
    await this._pollStatus(BULK.TX_STATUS, 'TX');
    const out = [];
    for (let i = 0; ; i++) {
      if (i >= this.maxPullsPerBuffer) throw this._stop(new FileTransferError(`TX buffer did not end after ${i} pulls`, { kind: 'protocol', op: 'TxBulkTransfer' }));
      const v = await this._getValue(GROUP.SYSTEM, BULK.TX);
      if (!v.length) break;                                 // payload length 3 after the cmd byte: end of buffer (§2.4)
      for (const b of v) out.push(b);
      if (out.length > this.maxTxBuffer) throw this._stop(new FileTransferError(`TX buffer longer than ${this.maxTxBuffer} bytes`, { kind: 'protocol', op: 'TxBulkTransfer' }));
    }
    return Uint8Array.from(out);
  }
  /**
   * The windowed pull shared by readFile and listDirectory (§2.7 steps 2-6, §2.8): the first
   * request gives [total LE32], then 502-byte windows, each answered with [len LE32][off LE32][data],
   * checked against what was asked for. Three first-reply forms are accepted, nothing else (D11):
   * [total] (Connect's reading), [total][00 00] (the simulator) and [total][len 0][off 0], which is
   * what this unit sent on 1.1.17 (2026-11-29, /Presets/Bass: 12 09 00 00 + 8 zero bytes): a len-0
   * entry, which Connect skips.
   */
  async _pullWindowed(type, firstImage) {
    await this._pushRx(type, firstImage);
    const first = await this._bulkPull();
    const zeroTail = first.subarray(4).every(b => b === 0);
    const knownForm = first.length === 4 || ((first.length === 6 || first.length === 4 + LIMITS.HEADER) && zeroTail);
    if (!knownForm) throw this._stop(new FileTransferError(`first reply is ${first.length} bytes (${toHex(first.subarray(0, 16))}), expected [total LE32], optionally followed by 2 or 8 zero bytes`, { kind: 'protocol' }));
    const total = readLe32(first, 0);
    if (total > this.maxFileBytes) throw this._stop(new FileTransferError(`device reports ${total} bytes; over the ${this.maxFileBytes}-byte cap`, { kind: 'protocol' }));
    const out = new Uint8Array(total);
    for (let off = 0; off < total;) {
      const len = Math.min(LIMITS.READ_WINDOW, total - off);
      await this._pushRx(type, readRequest(len, off));
      const r = await this._bulkPull();
      if (r.length < LIMITS.HEADER) throw this._stop(new FileTransferError(`window at ${off}: reply is ${r.length} bytes`, { kind: 'protocol' }));
      const rlen = readLe32(r, 0), roff = readLe32(r, 4);
      if (rlen !== len || roff !== off || r.length !== LIMITS.HEADER + len) {
        throw this._stop(new FileTransferError(`window at ${off}: got len ${rlen} off ${roff} (${r.length - LIMITS.HEADER} data bytes), asked len ${len} off ${off}`, { kind: 'protocol' }));
      }
      out.set(r.subarray(LIMITS.HEADER), off);
      off += len;
    }
    return out;
  }

  /** After a failure with a file open: Close once if the device is still answering (never after a timeout: stop sending, §4). */
  async _cleanupClose(err) {
    if (!this.openFile || err?.kind === 'timeout' || err?.kind === 'refused' || this.stopKind === 'timeout') return null;
    // A status watchdog on a WRITE: the Orba said it is still busy consuming a chunk. No Close into
    // that; openFile stays set, and the caller waits 10 s and sends closeAfterAbort (§4 recovery).
    if (err?.kind === 'watchdog' && this.openFile.mode === 'write') return null;
    const f = this.openFile;
    try {
      const code = await this._set(GROUP.FILE, FILE_OP.CLOSE, [], { cleanup: true });
      this._log('note', 'cleanup', null, `cleanup Close answered ${errorName(code)}`);
      if (closeReleased(f, code)) this.openFile = null;       // a busy or error answer: it may still be open
      this._closed(f, code);
      return code;
    } catch (e) {
      this._log('note', 'cleanup', null, `cleanup Close failed: ${e.message}`);
      this._closed(f, null);                                   // outcome unknown: openFile stays set and the file is never deleted
      return null;
    }
  }
  /** Close said FileExists: the name was there before this write, so the file is NOT ours (K7). */
  _disown(dir, name) {
    this._own.delete(joinPath(dir, name).toLowerCase());
    this._partial = null;
  }
  /**
   * Record what a Close answered for a file opened for write (K7, D1): 00 = this session created it
   * (it may delete it); 0x12 = the name existed before, the old file is kept and is not ours; any other
   * code, or no answer (code null), = unknown, and the file is never deleted.
   */
  _closed(f, code) {
    if (f?.mode !== 'write') return;
    if (code === ERR.FileExists) { this._disown(f.dir, f.name); return; }
    const own = this._own.get(joinPath(f.dir, f.name).toLowerCase());
    if (own) own.state = code === 0 ? 'closed' : 'unknown';
  }
  /**
   * OpenForRead / OpenForWrite. openFile is set before the Open goes out: if its reply is lost, the
   * device may have the file open, so the self-test warns and closeAfterAbort can still Close it.
   */
  async _open(mode, dir, name, fields) {
    const param = mode === 'write' ? FILE_OP.OPEN_WRITE : FILE_OP.OPEN_READ;
    const op = opName(SET, GROUP.FILE, param);
    this.openFile = { mode, dir, name, confirmed: false };
    let code;
    try { code = await this._set(GROUP.FILE, param, fields); }
    catch (e) {
      if (e.kind === 'refused' || e.kind === 'stopped') this.openFile = null;   // nothing was sent
      else if (mode === 'write') this._partial = { dir, name };                 // it may exist now; not ours (no 00 seen)
      throw e;
    }
    if (code !== 0) { this.openFile = null; throw this._stop(new FileTransferError(`${op}: device answered ${errorName(code)} (0x${h2(code)})`, { kind: 'device', op, code })); }
    this.openFile.confirmed = true;
  }

  // ---- public operations -------------------------------------------------------------------------
  /** ListDirectory (bulk type 0x0D, no Open needed, §2.8) -> [{ name, dir, attr, crc, flags }]. */
  listDirectory(path) { return this._exclusive(() => this._list(path)); }
  async _list(path) {
    const req = [...readRequest(0, 0), ...pathField(path)];   // 8 zero bytes + [path:128] = 136, ONE 143-byte message (never split)
    const bytes = await this._pullWindowed(TRANSFER_TYPE.DIRECTORY_LS, req);
    try { return parseListing(bytes); } catch (e) { throw this._stop(e); }
  }

  /** OpenForRead, windowed pull, Close (must be 00) -> Uint8Array (§2.7). */
  readFile(dir, name) { return this._exclusive(() => this._read(dir, name)); }
  async _read(dir, name) {
    // guards before anything is sent (--- songs --- a plain read-only session may read the autosave song)
    const fields = fileFields(dir, name, { autosaveRead: this.readOnly === true && !this.removeOnly && !this.enableLoadSound });
    await this._open('read', dir, name, fields);
    let data;
    try {
      data = await this._pullWindowed(TRANSFER_TYPE.FILE_TRANSFER, readRequest(0, 0));
    } catch (e) { await this._cleanupClose(e); throw e; }
    const code = await this._set(GROUP.FILE, FILE_OP.CLOSE);  // a timeout here keeps openFile set for closeAfterAbort (§4 R5)
    if (closeReleased(this.openFile, code)) this.openFile = null;   // a busy or error answer: it may still be open
    if (code !== 0) throw this._stop(new FileTransferError(`Close after reading ${joinPath(dir, name)}: device answered ${errorName(code)}`, { kind: 'device', op: 'Close', code }));
    return data;
  }

  /**
   * Write a NEW file (§2.6), then verify it: list the folder and read it back byte for byte.
   * Refuses unless allowWrite === true, in a read-only session, or when a fresh listing shows the
   * name already exists (never overwrite: D1 / F2, Close 0x12 behaviour unknown).
   */
  writeFile(dir, name, bytes, { allowWrite = false, verifyListing = true } = {}) {
    if (allowWrite !== true) return Promise.reject(refuse('writeFile needs { allowWrite: true }'));
    if (this.readOnly) return Promise.reject(refuse('writeFile in a read-only session'));
    return this._exclusive(() => this._write(dir, name, bytes, { verifyListing }));
  }
  async _write(dir, name, bytes, { verifyListing }) {
    const fields = fileFields(dir, name);
    if (!(bytes instanceof Uint8Array) && !(Array.isArray(bytes) && bytes.every(b => Number.isInteger(b) && b >= 0 && b <= 255))) throw refuse('writeFile needs a Uint8Array or an array of bytes');
    const data = Uint8Array.from(bytes);
    if (data.length > this.maxFileBytes) throw refuse(`file is larger than ${this.maxFileBytes} bytes`);
    const lower = name.toLowerCase();                           // FAT names are case-insensitive
    const listing = await this._list(dir);                      // a FRESH listing, every time (§3.2)
    if (listing.some(e => e.name.toLowerCase() === lower)) throw refuse(`${joinPath(dir, name)} already exists on the Orba; files are never overwritten (spec D1, F2)`);
    if (listing.some(e => e.name.toLowerCase() === `tmp_${lower}`)) throw refuse(`a leftover tmp_${name} exists in ${dir}; not writing next to it`);
    // Recorded BEFORE the Open goes out (the fresh listing above just showed the name absent), so
    // that a lost Open reply followed by a recovery Close answering 00 still proves this session
    // created the file (K7). Ours only once a Close answers 00 (state 'closed'); until then it may
    // never be deleted. 0x12 disowns it, any other answer leaves it 'unknown'.
    const key = joinPath(dir, name).toLowerCase();
    this._own.set(key, { dir, name, state: 'open' });
    try { await this._open('write', dir, name, fields); }
    catch (e) { if (e.kind === 'refused' || e.kind === 'stopped' || e.kind === 'device') this._own.delete(key); throw e; }   // nothing was opened
    try {
      for (const image of chunkImages(data)) await this._bulkPush(image);   // strictly in order (§2.6 step 4)
    } catch (e) {
      this._partial = { dir, name };
      await this._cleanupClose(e);                              // records the Close outcome (00 / 0x12 / unknown)
      e.partial = this._partial;
      throw e;
    }
    let code;
    try {
      code = await this._set(GROUP.FILE, FILE_OP.CLOSE);       // Close is the only end-of-file signal (§2.6 step 3)
    } catch (e) {
      this._partial = { dir, name };                            // openFile stays set for closeAfterAbort; ownership stays unproven
      e.partial = this._partial;
      throw e;
    }
    const closing = this.openFile;
    if (closeReleased(closing, code)) this.openFile = null;    // a busy or error answer: it may still be open (§4)
    this._closed(closing, code);                                // 0x12: the name existed after all (D1): never ours
    if (code !== 0) {
      if (code !== ERR.FileExists) this._partial = { dir, name };
      throw this._stop(new FileTransferError(`Close after writing ${joinPath(dir, name)}: device answered ${errorName(code)}`, { kind: 'device', op: 'Close', code, partial: this._partial }));
    }
    let listed = null, listingCrc = null;
    if (verifyListing) {
      const after = await this._list(dir);
      const hit = after.find(e => e.name.toLowerCase() === lower);
      listed = !!hit; listingCrc = hit ? hit.crc : null;          // 0x4040 means "unverified", not corrupt (§2.9)
    }
    const back = await this._read(dir, name);                    // the real check (§0.3)
    const readBackEqual = sameBytes(back, data);
    const crc = crc16arc(data);
    return { ok: readBackEqual && listed !== false, readBackEqual, listed, listingCrc, crc, size: data.length };
  }

  /** CreateDirectory (not recursive). existsOk: 0x12 FileExists means 'exists' (§2.3, D8). */
  mkdir(path, { allowWrite = false, existsOk = false } = {}) {
    if (allowWrite !== true) return Promise.reject(refuse('mkdir needs { allowWrite: true }'));
    if (this.readOnly) return Promise.reject(refuse('mkdir in a read-only session'));
    return this._exclusive(async () => {
      const code = await this._set(GROUP.FILE, FILE_OP.MKDIR, pathField(path));
      if (code === 0) return 'created';
      if (code === ERR.FileExists && existsOk) return 'exists';
      throw this._stop(new FileTransferError(`CreateDirectory ${path}: device answered ${errorName(code)}`, { kind: 'device', op: 'CreateDirectory', code }));
    });
  }

  /** DeleteFile, only for a file this session opened for write (K7) and inside Connect's delete whitelist (D9). */
  deleteFile(dir, name, { allowWrite = false } = {}) {
    if (allowWrite !== true) return Promise.reject(refuse('deleteFile needs { allowWrite: true }'));
    if (this.readOnly) return Promise.reject(refuse('deleteFile in a read-only session'));
    return this._exclusive(() => this._delete(dir, name));
  }
  async _delete(dir, name, { cleanup = false, rollback = false } = {}) {
    const key = checkFile(dir, name).toLowerCase();
    const own = this._own.get(key);
    if (!own) throw refuse(`${joinPath(dir, name)} was not written by this session; only own files may be deleted (spec K7)`);
    if (own.state !== 'closed') throw refuse(`${joinPath(dir, name)}: no Close answered 00 for it, so it may be a file this session did not create (spec K7)`);
    if (this.openFile) throw refuse('a file may still be open on the Orba: Close it first (spec §4 R8: Close, then DeleteFile)');
    if (!(rollback ? rollbackDeleteAllowed(dir, name) : deleteAllowedByPolicy(dir, name))) throw refuse(`${joinPath(dir, name)} is outside the delete whitelist (spec D9, F3)`);
    const fields = fileFields(dir, name);
    own.state = 'deleteSent';   // one DeleteFile per file, whatever it answers (§4 R8: if the delete fails, leave the file)
    const code = await this._set(GROUP.FILE, FILE_OP.DELETE, fields, { cleanup });
    if (code !== 0) throw this._stop(new FileTransferError(`DeleteFile ${joinPath(dir, name)}: device answered ${errorName(code)}`, { kind: 'device', op: 'DeleteFile', code }));
    this._own.delete(key);
    if (this._partial && joinPath(this._partial.dir, this._partial.name).toLowerCase() === key) this._partial = null;
    return { deleted: true };
  }

  /**
   * After an abort that left a file open (a Close or an Open got no reply, or a ProcessRx timed out):
   * send Close once more, accepting 00 or 0x10 NoOpenFile (§4 R5 rollback). Call it only after waiting
   * (§4 universal recovery). For a write, the answer also settles ownership (00 ours, 0x12 not ours).
   */
  async closeAfterAbort() {
    if (!this.stopped) throw refuse('closeAfterAbort is only for a stopped session');
    if (this._closeAfterAbortUsed) throw refuse('closeAfterAbort was already used once');
    if (!this.openFile) return { sent: false, reason: 'no file is open' };
    this._closeAfterAbortUsed = true;
    this.recoveryCloseCode = undefined;
    const f = this.openFile;
    try {
      const code = await this._set(GROUP.FILE, FILE_OP.CLOSE, [], { cleanup: true });
      this.recoveryCloseCode = code;                           // 00 here: the Orba answers again and the file is ours
      const released = closeReleased(f, code);
      if (released) this.openFile = null;                      // otherwise it may still be open: reported, nothing more is sent to it
      this._closed(f, code);
      return { sent: true, code, codeName: errorName(code), ok: code === 0 || code === ERR.NoOpenFile, released };
    } catch (e) { this._closed(f, null); return { sent: true, ok: false, error: e.message }; }
  }
  /**
   * Rollback of an unfinished write (§4 R8/R10): DeleteFile the partial file once, if policy allows.
   * Only after its Close (R8 order: Close, then DeleteFile), and only if that Close answered 00, so
   * the file is one this session created (K7). Otherwise it is left as it is.
   */
  async rollbackPartial() {
    if (this.readOnly || !this._partial) return { deleted: false, reason: 'nothing to roll back' };
    if (this._busy) return { deleted: false, reason: 'a file operation is still running' };
    const { dir, name } = this._partial;
    if (this.openFile) return { deleted: false, reason: 'a file may still be open on the Orba: wait, then closeAfterAbort() first (spec §4 R8)', dir, name };
    if (this._own.get(joinPath(dir, name).toLowerCase())?.state !== 'closed') return { deleted: false, reason: 'no Close answered 00 for it, so it may be a file this session did not create (spec K7); left as it is', dir, name };
    if (!deleteAllowedByPolicy(dir, name)) return { deleted: false, reason: 'outside the delete whitelist (D9/F3); an unreferenced file is inert', dir, name };
    try {
      await this._delete(dir, name, { cleanup: true });
      return { deleted: true, dir, name };
    } catch (e) { return { deleted: false, error: e.message, dir, name }; }
  }

  /**
   * Rung R8/R9 cleanup (§4 R8 rollback: Close, DeleteFile, list): DeleteFile, once each, every file
   * this session created (its Close answered 00) and has not deleted, inside the delete whitelist,
   * so test files do not stay behind. It also runs on a stopped session, but never after the Orba
   * stopped answering (stop sending, §4), never while a file may be open (closeAfterAbort first),
   * and never for a file whose ownership is unknown (K7). A file whose delete fails is left as it
   * is (an unreferenced WAV is inert, community A.6). Returns one entry per own file.
   */
  async cleanupOwnFiles({ keep = [] } = {}) {
    const keepSet = new Set(Array.from(keep, p => String(p).toLowerCase()));   // full paths verified by read-back: they stay
    const files = [...this._own.values()];
    const left = reason => files.map(f => ({ deleted: false, reason, dir: f.dir, name: f.name }));
    if (this.readOnly || !files.length) return [];
    if (this._busy) return left('a file operation is still running');
    if (this.stopKind === 'timeout') return left('the Orba stopped answering, so nothing more is sent (spec §4)');
    if (this.openFile) return left('a file may still be open on the Orba: closeAfterAbort() first (spec §4 R8)');
    this._busy = true;
    const out = [];
    try {
      for (const f of files) {
        if (keepSet.has(joinPath(f.dir, f.name).toLowerCase())) { out.push({ deleted: false, reason: 'kept: verified by read-back', dir: f.dir, name: f.name }); continue; }
        if (f.state === 'deleteSent') { out.push({ deleted: false, reason: 'a DeleteFile was already sent for it; left as it is (spec §4 R8)', dir: f.dir, name: f.name }); continue; }
        if (f.state !== 'closed') { out.push({ deleted: false, reason: 'no Close answered 00 for it, so it may not be ours (spec K7)', dir: f.dir, name: f.name }); continue; }
        if (!rollbackDeleteAllowed(f.dir, f.name)) { out.push({ deleted: false, reason: 'outside the delete whitelist (spec D9, F3)', dir: f.dir, name: f.name }); continue; }
        try {
          await this._delete(f.dir, f.name, { cleanup: true, rollback: true });
          out.push({ deleted: true, dir: f.dir, name: f.name });
        } catch (e) {
          out.push({ deleted: false, error: e.message, dir: f.dir, name: f.name });
          if (e.kind === 'timeout') break;                      // stop sending
        }
      }
    } finally { this._busy = false; }
    return out;
  }

  /**
   * K2 rollback after a lost reply: the one recovery Close (closeAfterAbort) answered 00, which shows
   * the Orba answers again AND commits the unfinished file under its final name, as this session's
   * own file. A partial preset there is the worst state there is (K1, K2), and a partial WAV would
   * block every re-install, so exactly that one file gets one DeleteFile (a preset: Connect-proven;
   * a user-pool WAV: proven by R8). Nothing else is sent; the caller may list once to confirm.
   * Refused in every other case (no recovery Close, or it did not answer 00; a file still open;
   * ownership not proven; outside the rollback whitelist; a DeleteFile already sent).
   */
  async deleteUnfinishedAfterRecovery() {
    const p = this._partial;
    if (this.readOnly || !p) return { deleted: false, reason: 'no unfinished write' };
    const out = (reason) => ({ deleted: false, reason, dir: p.dir, name: p.name });
    if (this._busy) return out('a file operation is still running');
    if (this.recoveryCloseCode !== 0) return out('the recovery Close did not answer 00, so nothing more is sent (spec §4)');
    if (this.openFile) return out('a file may still be open on the Orba');
    const own = this._own.get(joinPath(p.dir, p.name).toLowerCase());
    if (own?.state === 'deleteSent') return out('a DeleteFile was already sent for it');
    if (own?.state !== 'closed') return out('ownership not proven (spec K7)');
    if (!rollbackDeleteAllowed(p.dir, p.name)) return out('outside the delete whitelist (spec D9, F3)');
    this._busy = true;
    try {
      await this._delete(p.dir, p.name, { cleanup: true, rollback: true });
      return { deleted: true, dir: p.dir, name: p.name };
    } catch (e) { return { ...out(e.message), error: e.message }; }
    finally { this._busy = false; }
  }

  // ---- state registers (§2.11) -------------------------------------------------------------------
  /** GET 03@000F battery percent (u8), the register the app polls. */
  getBattery() {
    return this._exclusive(async () => {
      const v = await this._getValue(GROUP.APP, 0x000f);
      if (v.length !== 1) throw this._stop(new FileTransferError(`Battery: reply length ${v.length}, expected 1`, { kind: 'protocol', op: 'Battery' }));
      return v[0];
    });
  }
  /** Directory write counters GET 03@002C preset, 002D song, 002E sample pool, 0032 stem (D12). Reply format on 1.1.17 is unknown (Q7). */
  getCounters() {
    return this._exclusive(async () => {
      const out = {};
      for (const [key, param] of [['preset', 0x2c], ['song', 0x2d], ['samplePool', 0x2e], ['stem', 0x32]]) {
        const v = await this._getValue(GROUP.APP, param);
        out[key] = { raw: v, hex: toHex(v), value: uintBE(v) };
      }
      return out;
    });
  }
  /** GET 01@001E. InvalidParameterId is a valid "unsupported" answer (1.0.8 gave it, N3). */
  getEngineVersion() {
    return this._exclusive(async () => {
      const r = await this._get(GROUP.SYSTEM, 0x001e);
      if (r.error === ERR.InvalidParameterId) return { supported: false, error: 'InvalidParameterId' };
      if (r.error != null) throw this._stop(new FileTransferError(`AudioEngineVersion: device answered ${errorName(r.error)}`, { kind: 'device', op: 'AudioEngineVersion', code: r.error }));
      const v = r.value;
      const printable = v.length > 0 && v.every(b => b === 0 || (b >= 0x20 && b < 0x7f));
      return { supported: true, raw: v, hex: toHex(v), text: printable ? String.fromCharCode(...v.filter(b => b)) : null, dotted: v.join('.') };
    });
  }
  /** GET 03@0017 (CRCs of the loaded presets, N2); the layout is unknown, so raw bytes plus a u16 BE reading. */
  getPresetCrcs() {
    return this._exclusive(async () => {
      const v = await this._getValue(GROUP.APP, 0x0017);
      const u16be = [];
      for (let i = 0; i + 1 < v.length; i += 2) u16be.push((v[i] << 8) | v[i + 1]);
      return { raw: v, hex: toHex(v), u16be };
    });
  }
  /** GET 03@001B, the Bass sound's name as the Orba shows it (ASCII, NUL-padded). The same traffic as getPartName('bass'). */
  getBassName() {
    return this.getPartName('bass');
  }
  /** The part's sound name as the Orba shows it (ASCII, NUL-padded): GET 03@001B Bass, 03@0019 Lead, 03@001A Chord (PART_LOAD). */
  getPartName(part) {
    if (typeof part !== 'string' || !Object.hasOwn(PART_LOAD, part)) return Promise.reject(refuse(`no name register for the part ${JSON.stringify(part)}`));
    const reg = PART_LOAD[part][2];
    return this._exclusive(async () => {
      const v = await this._getValue(GROUP.APP, reg);
      const end = v.indexOf(0);
      return { raw: v, text: String.fromCharCode(...v.slice(0, end < 0 ? v.length : end)).trim() };
    });
  }

  /** Load a Bass sound that is on the Orba: loadPartPreset('bass', …), byte for byte the same traffic. */
  loadBassPreset(name, expectedBytes, { allowLoad = false } = {}) {
    return this.loadPartPreset('bass', name, expectedBytes, { allowLoad });
  }
  /**
   * Load a Bass, Lead or Chord sound that is on the Orba (§4 R11, flag F1). Only with enableLoadSound and
   * allowLoad === true, and only after, in this same call: a listing of the part's folder (PART_LOAD) that shows
   * the file, and a read-back byte-identical to `expectedBytes` (§0.4: never select a preset until its read-back
   * matches). Then the part's assign SET 03@<assign> [name][slot 0] (Bass 0027, Lead 0029, Chord 0028) and the
   * commit SET 03@0022 [00], each must answer 00. After a lost or other answer nothing more is sent (the session
   * stops). Returns { name, listingCrc, assign: 0, select: 0, ms }.
   */
  loadPartPreset(part, name, expectedBytes, { allowLoad = false } = {}) {
    if (!this.enableLoadSound || allowLoad !== true) return Promise.reject(refuse('loading a sound needs enableLoadSound and allowLoad (spec §4 R11, flag F1)'));
    if (typeof part !== 'string' || !Object.hasOwn(PART_LOAD, part)) return Promise.reject(refuse(`${JSON.stringify(part)} is not a part this app loads sounds for`));
    if (typeof name !== 'string' || !LOADABLE_PRESET_RE.test(name)) return Promise.reject(refuse(`${JSON.stringify(name)} is not a preset file name`));
    const want = expectedBytes instanceof Uint8Array ? expectedBytes : null;
    if (!want || !want.length) return Promise.reject(refuse('loading a sound needs the expected preset bytes'));
    const [dir, assign] = PART_LOAD[part];
    try { checkFile(dir, name); } catch (e) { return Promise.reject(e); }
    return this._exclusive(async () => {
      const entries = await this._list(dir);
      const e = entries.find(x => x.name === name && !x.dir);
      if (!e) throw refuse(`${joinPath(dir, name)} is not on the Orba; nothing loaded`);
      const back = await this._read(dir, name);
      if (back.length !== want.length || back.some((b, i) => b !== want[i])) throw refuse(`${joinPath(dir, name)} on the Orba is not byte-identical to the expected file (${back.length} of ${want.length} bytes read); nothing loaded`);
      const t0 = this.now();
      const slot = [...field(name), 0x00];
      await this._setOk(GROUP.APP, assign, slot);
      await this._setOk(GROUP.APP, 0x0022, [0x00]);
      return { name, listingCrc: e.crc ?? null, assign: 0, select: 0, ms: Math.round(this.now() - t0) };
    });
  }

  // --- drumkit ---
  /**
   * Load one of the user's own drum kits that is on the Orba (rungs D2/D3, flag F1). As loadBassPreset: only with
   * enableLoadSound and allowLoad === true, and only after, in this same call, every file of the kit was listed
   * and read back: the kit in /Presets/Drum byte-identical to `expectedBytes`, each pad sound in `files`
   * ([{ dir, name, bytes }], 1-8, each in /SamplePools/User/UserDrums_<32hex>) byte-identical to its bytes, and
   * each factory sound in `present` ([{ dir, name }], no PC copy) listed. Then SET 03@0026 [name][slot 0] (the
   * Drum assign) and SET 03@0022 [00]; never 03@0021. -> { name, listingCrc, files, present, assign: 0, select: 0, ms }.
   */
  loadDrumPreset(name, expectedBytes, { files = [], present = [], allowLoad = false } = {}) {
    if (!this.enableLoadSound || allowLoad !== true) return Promise.reject(refuse('loading a sound needs enableLoadSound and allowLoad (spec §4 R11, flag F1)'));
    if (typeof name !== 'string' || !LOADABLE_PRESET_RE.test(name)) return Promise.reject(refuse(`${JSON.stringify(name)} is not a preset file name`));
    const want = expectedBytes instanceof Uint8Array ? expectedBytes : null;
    if (!want || !want.length) return Promise.reject(refuse('loadDrumPreset needs the expected kit bytes'));
    const pads = Array.isArray(files) ? files : [], refs = Array.isArray(present) ? present : [];
    if (!pads.length || pads.length > 8) return Promise.reject(refuse('loadDrumPreset needs the 1 to 8 pad sounds of the kit'));
    for (const f of pads) {
      if (!/^\/SamplePools\/User\/UserDrums_[0-9a-f]{32}$/.test(String(f?.dir)) || !(f?.bytes instanceof Uint8Array) || !f.bytes.length) return Promise.reject(refuse('a pad sound of the kit is not a UserDrums_<32hex> file with its bytes'));
    }
    try { checkFile(DRUM_PRESETS, name); for (const f of [...pads, ...refs]) checkFile(f.dir, f.name); } catch (e) { return Promise.reject(e); }
    return this._exclusive(async () => {
      const entries = await this._list(DRUM_PRESETS);
      const e = entries.find(x => x.name === name && !x.dir);
      if (!e) throw refuse(`${joinPath(DRUM_PRESETS, name)} is not on the Orba; nothing loaded`);
      const back = await this._read(DRUM_PRESETS, name);
      if (!sameBytes(back, want)) throw refuse(`${joinPath(DRUM_PRESETS, name)} on the Orba is not byte-identical to the expected file (${back.length} of ${want.length} bytes read); nothing loaded`);
      const listed = new Map();
      for (const f of [...pads, ...refs]) {
        if (!listed.has(f.dir)) listed.set(f.dir, await this._list(f.dir));
        if (!listed.get(f.dir).some(x => x.name === f.name && !x.dir)) throw refuse(`${joinPath(f.dir, f.name)} is not on the Orba; nothing loaded`);
      }
      for (const f of pads) {
        const b = await this._read(f.dir, f.name);
        if (!sameBytes(b, f.bytes)) throw refuse(`${joinPath(f.dir, f.name)} on the Orba is not byte-identical to the PC copy; nothing loaded`);
      }
      const t0 = this.now();
      await this._setOk(GROUP.APP, 0x0026, [...field(name), 0x00]);
      await this._setOk(GROUP.APP, 0x0022, [0x00]);
      return { name, listingCrc: e.crc ?? null, files: pads.length, present: refs.length, assign: 0, select: 0, ms: Math.round(this.now() - t0) };
    });
  }
  // --- end drumkit ---

  /** GET 09/0006 GetFileCRC: gated (enableGetFileCrc) until rung R6 (§2.13). */
  getFileCrc(dir, name) {
    if (!this.enableGetFileCrc) return Promise.reject(refuse('GetFileCRC needs enableGetFileCrc (spec §2.13: from rung R6 on)'));
    return this._exclusive(async () => {
      const v = await this._getValue(GROUP.FILE, FILE_OP.GET_CRC, fileFields(dir, name));
      if (v.length !== 2) throw this._stop(new FileTransferError(`GetFileCRC: reply length ${v.length}`, { kind: 'protocol', op: 'GetFileCRC' }));
      return (v[0] << 8) | v[1];
    });
  }

  // ---- removing one of the user's own sounds (spec §5.1 K7b) ------------------------------------
  /**
   * Read the Orba's factory list and content version IN THIS SESSION and keep them for deleteCheckedFile
   * (only reads: any session may run it). Refused unless the list parses to 1,000-5,000 entries (A4) and
   * the version is 40 hex digits; until it has passed, deleteCheckedFile refuses. -> { version, count }.
   * The entries counted are the DIFFERENT paths (case-insensitive), not the lines (hardening H10): a list of
   * 1,000 copies of one line names one file and protects nothing else.
   * Round 3 (R6): the list must also name at least one Bass settings file (/Presets/Bass/*.artipreset; the real one
   * names the 41 factory ones): a list that names none protects none of them.
   */
  loadRemoveGuards() {
    return this._exclusive(async () => {
      REMOVE_GUARDS.delete(this);
      const listBytes = await this._read(FACTORY_LIST_FILE.dir, FACTORY_LIST_FILE.name);
      const versionBytes = await this._read(FACTORY_VERSION_FILE.dir, FACTORY_VERSION_FILE.name);
      const { paths } = parseFactoryList(listBytes);
      const count = paths.size;   // distinct paths (H10), not the line count
      if (count < FACTORY_LIST_RANGE.min || count > FACTORY_LIST_RANGE.max) throw refuse(`the factory list has ${count} entries; it must have ${FACTORY_LIST_RANGE.min}-${FACTORY_LIST_RANGE.max} (spec K7b, A4)`);
      if (![...paths].some(p => /^\/presets\/bass\/[^/]+\.artipreset$/.test(p))) throw refuse('the factory list names no Bass settings file (/Presets/Bass/*.artipreset), so it is not the Orba\'s list (spec K7b)');
      const version = factoryVersionOf(versionBytes);
      if (!version) throw refuse('the content version is not 40 hex digits (spec K7b)');
      REMOVE_GUARDS.set(this, { factory: paths, version, count });
      return { version, count };
    });
  }

  /** Is dir/name in the factory list this session read? Throws until loadRemoveGuards has passed. */
  isFactoryFile(dir, name) {
    const g = REMOVE_GUARDS.get(this);
    if (!g) throw refuse('the factory list was not read in this session: loadRemoveGuards() first (spec K7b)');
    return g.factory.has(joinPath(dir, name).toLowerCase());
  }

  /**
   * K7b: delete ONE file of the user's own sound, which this session did not write, after checking, in this
   * order: allowRemove, a removeOnly session, the guards of this session, the policy shape, not in the factory
   * list, no file open; then a listing shows the name, a read-back is byte-identical to `expectedBytes` (the
   * PC copy's bytes, not a hash), and a settings file's every factory= and readOnly= says "0" (round 3, R5: any
   * other value refuses, not only "1"; reasons factoryFlag, readOnlyFlag). Then ONE DeleteFile,
   * never resent (no answer: kind 'timeout' and the session stops), and a listing that must no longer show
   * the name (else kind 'device', "the delete did not take"). -> { deleted: true }.
   * Every refusal carries err.reason (H6): DELETE_CHANGED_REASONS when the file on the Orba is not the one the
   * checks saw, anything else for a program error. The listing has no size field on this firmware (spec §2.8),
   * so the size is checked on the read-back, before the byte compare (SPEC 6.8.5, hardening H15).
   */
  deleteCheckedFile(dir, name, expectedBytes, { allowRemove = false } = {}) {
    if (allowRemove !== true) return Promise.reject(refuseWhy('allowRemove', 'deleteCheckedFile needs { allowRemove: true } (spec K7b)'));
    if (!this.removeOnly) return Promise.reject(refuseWhy('notRemoveOnly', 'deleteCheckedFile only in a removeOnly session (spec K7b)'));
    const g = REMOVE_GUARDS.get(this);
    if (!g) return Promise.reject(refuseWhy('noGuards', 'the factory list and version were not read in this session: loadRemoveGuards() first (spec K7b)'));
    if (!removeAllowedByPolicy(dir, name)) return Promise.reject(refuseWhy('policy', `${joinPath(String(dir), String(name))} is not a user Bass settings file or a sound file in a User pool (spec K7b)`));
    const path = joinPath(dir, name);
    if (g.factory.has(path.toLowerCase())) return Promise.reject(refuseWhy('factoryList', `${path} is in the Orba's factory list; never deleted (spec K7b)`));
    if (this.openFile) return Promise.reject(refuseWhy('fileOpen', `a file may still be open on the Orba (${joinPath(this.openFile.dir, this.openFile.name)}); nothing deleted (spec K7b)`));
    try { checkFile(dir, name); } catch (e) { if (e?.kind === 'refused' && e.reason == null) e.reason = 'policy'; return Promise.reject(e); }
    const want = expectedBytes instanceof Uint8Array ? expectedBytes : null;
    if (!want || !want.length) return Promise.reject(refuseWhy('noPcBytes', 'deleteCheckedFile needs the bytes of the PC copy (spec K7b)'));
    return this._exclusive(async () => {
      const before = await this._list(dir);
      const e = before.find(x => x.name === name);
      if (!e || e.dir) throw refuseWhy('notListed', `${path} is not listed on the Orba as a file; nothing deleted (spec K7b)`);
      const back = await this._read(dir, name);
      if (back.length !== want.length) throw refuseWhy('sizeDiffers', `${path} on the Orba is ${back.length} bytes, the PC copy ${want.length}: the size differs; nothing deleted (spec K7b)`);
      if (!sameBytes(back, want)) throw refuseWhy('bytesDiffer', `${path} on the Orba is not byte-identical to the PC copy; nothing deleted (spec K7b)`);
      if (/\.artipreset$/i.test(name)) {
        const text = decodeUtf8(back);
        // Hardening round 4 (S2): only a plain settings file is deleted: a byte that is not printable ASCII, a tab or a
        // line break, or a '<!' (a comment, CDATA, a DOCTYPE), refuses (notPlain: a program error, the plan refuses such
        // a file first), before the flags are read and before any DeleteFile.
        if (!back.every(PLAIN_PRESET_BYTE) || text.includes('<!')) throw refuseWhy('notPlain', `${path} is not a plain settings file (a byte that is not plain text, or a <!): the app never deletes it (spec K7b)`);
        // Round 3 (R5): every factory= and readOnly= must say exactly "0", as written: "1", "true", "01", "yes",
        // "&#49;", an empty or an unquoted value all refuse (the user's own settings files say "0").
        for (const [re, key, reason] of [[FACTORY_FLAG_RE, 'factory', 'factoryFlag'], [READONLY_FLAG_RE, 'readOnly', 'readOnlyFlag']]) {
          const bad = [...text.matchAll(re)].find(m => (m[1] ?? m[2]) !== '0');
          if (bad) throw refuseWhy(reason, `${path} says ${key}=${(bad[1] ?? bad[2]) != null ? `"${bad[1] ?? bad[2]}"` : '(no quoted value)'}; only ${key}="0" is removed, so it is never deleted (spec K7b)`);
        }
      }
      const fields = fileFields(dir, name);
      // Armed for this one frame only (H12): _set -> _send encodes it before its first await, and that encode takes
      // the entry (round 2), so no other DeleteFile can be encoded, before or after the Orba answers.
      ARMED_DELETE.set(this, Object.freeze({ dir, name }));
      let sent;
      try { sent = this._set(GROUP.FILE, FILE_OP.DELETE, fields); }   // ONE DeleteFile: _send never resends it (§2.10, K9)
      finally { ARMED_DELETE.delete(this); }
      const code = await sent;
      if (code !== 0) throw this._stop(new FileTransferError(`DeleteFile ${path}: device answered ${errorName(code)} (0x${h2(code)})`, { kind: 'device', op: 'DeleteFile', code }));
      const after = await this._list(dir);
      if (after.some(x => x.name.toLowerCase() === name.toLowerCase())) throw this._stop(new FileTransferError(`DeleteFile ${path}: the delete did not take (it is still listed)`, { kind: 'device', op: 'DeleteFile' }));
      return { deleted: true };
    });
  }
}
