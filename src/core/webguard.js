// The web version's wire guard (docs/WEB.md). The web version plays and controls the Orba only: it never runs a file
// session (device.holdForFiles refuses with noFiles, the first guard). This is the second guard, on the wire: every
// SysEx request is checked against the documented registers in registers.js before it goes out, and anything else is
// refused without being sent. Allowed:
//   GET of every register in REGISTERS;
//   SET of the writable registers, the looper transport (07@0002), the pad tables and their commit, the sound select
//   (03@0026-002a) and its commit (03@0022).
// Refused: the file group (09), the bulk transfer registers, and every other address. No address here is new: all of
// them come from registers.js.
// An Orba 1 (docs/ORBA1.md) gets its own, smaller list: only its registers, no sound select (it has none), and the two
// sound messages orba1.js builds (the audio-engine values of a sound and its name), recognized by their shape.
import { REGISTERS, TRANSPORT, PAD_TABLES, SCALE_COMMIT, SELECT, SELECT_COMMIT } from './registers.js';
import { ORBA1, modelHas, orba1SoundKind } from './orba1.js';

const GET = 0x02, SET = 0x03;
const key = (domain, addr) => `${domain}:${addr}`;
const READS = new Set(REGISTERS.map(r => key(r.domain, r.addr)));
const SHARED_WRITES = [
  key(TRANSPORT.domain, TRANSPORT.addr),
  ...PAD_TABLES.addrs.map(a => key(PAD_TABLES.domain, a)),
  key(SCALE_COMMIT.domain, SCALE_COMMIT.addr),
];
const WRITES = new Set([
  ...REGISTERS.filter(r => r.writable).map(r => key(r.domain, r.addr)),
  ...SHARED_WRITES,
  ...Object.values(SELECT).map(a => key(0x03, a)),
  key(SELECT_COMMIT.domain, SELECT_COMMIT.addr),
]);
const ORBA1_REGS = REGISTERS.filter(r => modelHas(ORBA1, r.id));
const ORBA1_READS = new Set(ORBA1_REGS.map(r => key(r.domain, r.addr)));
const ORBA1_WRITES = new Set([...ORBA1_REGS.filter(r => r.writable).map(r => key(r.domain, r.addr)), ...SHARED_WRITES]);

/**
 * True when a request payload ([cmd][group][addrH][addrL][data...]) may go to the Orba from the web version.
 * model: 'orba1' for an Orba 1 (its own list); anything else is the Orba 2's.
 */
export function webAllows(payload, model) {
  const p = Array.from(payload ?? []);
  if (p.length < 4 || p.some(b => !Number.isInteger(b) || b < 0 || b > 0xff)) return false;
  const k = key(p[1], (p[2] << 8) | p[3]);
  const one = model === ORBA1;
  if (p[0] === GET) return p.length === 4 && (one ? ORBA1_READS : READS).has(k);
  if (p[0] === SET) return one ? (ORBA1_WRITES.has(k) || orba1SoundKind(p) != null) : WRITES.has(k);
  return false;
}

export const WEB_REFUSED = 'The web version only plays and controls the Orba, so this was not sent.';

/**
 * Wrap transport.request so a request webAllows refuses is never sent: it rejects at once with WEB_REFUSED (kind
 * 'refused'). The wrapper is fixed on the instance (not writable, not configurable). -> the transport.
 */
export function guardRequests(transport) {
  const inner = transport.request.bind(transport);
  const guarded = (payload, opts) => {
    if (!webAllows(payload, transport.model)) return Promise.reject(Object.assign(new Error(WEB_REFUSED), { kind: 'refused' }));
    return inner(payload, opts);
  };
  Object.defineProperty(transport, 'request', { value: guarded, writable: false, configurable: false, enumerable: false });
  return transport;
}
