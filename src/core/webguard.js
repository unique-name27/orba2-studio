// The web version's wire guard (docs/WEB.md). The web version plays and controls the Orba only: it never runs a file
// session (device.holdForFiles refuses with noFiles, the first guard). This is the second guard, on the wire: every
// SysEx request is checked against the documented registers in registers.js before it goes out, and anything else is
// refused without being sent. Allowed:
//   GET of every register in REGISTERS, and the firmware version (SYSTEM_INFO, 01@0001);
//   SET of the writable registers, the looper transport (07@0002), the pad tables and their commit, the sound select
//   (03@0026-002a) and its commit (03@0022).
// Refused: the file group (09), the bulk transfer registers, and every other address. No address here is new: all of
// them come from registers.js.
import { REGISTERS, TRANSPORT, PAD_TABLES, SCALE_COMMIT, SELECT, SELECT_COMMIT, SYSTEM_INFO } from './registers.js';

const GET = 0x02, SET = 0x03;
const key = (domain, addr) => `${domain}:${addr}`;
const READS = new Set([...REGISTERS.map(r => key(r.domain, r.addr)), key(SYSTEM_INFO.domain, SYSTEM_INFO.addr)]);
const WRITES = new Set([
  ...REGISTERS.filter(r => r.writable).map(r => key(r.domain, r.addr)),
  key(TRANSPORT.domain, TRANSPORT.addr),
  ...PAD_TABLES.addrs.map(a => key(PAD_TABLES.domain, a)),
  key(SCALE_COMMIT.domain, SCALE_COMMIT.addr),
  ...Object.values(SELECT).map(a => key(0x03, a)),
  key(SELECT_COMMIT.domain, SELECT_COMMIT.addr),
]);

/** True when a request payload ([cmd][group][addrH][addrL][data...]) may go to the Orba from the web version. */
export function webAllows(payload) {
  const p = Array.from(payload ?? []);
  if (p.length < 4 || p.slice(0, 4).some(b => !Number.isInteger(b) || b < 0 || b > 0xff)) return false;
  const k = key(p[1], (p[2] << 8) | p[3]);
  if (p[0] === GET) return p.length === 4 && READS.has(k);
  if (p[0] === SET) return WRITES.has(k);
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
    if (!webAllows(payload)) return Promise.reject(Object.assign(new Error(WEB_REFUSED), { kind: 'refused' }));
    return inner(payload, opts);
  };
  Object.defineProperty(transport, 'request', { value: guarded, writable: false, configurable: false, enumerable: false });
  return transport;
}
