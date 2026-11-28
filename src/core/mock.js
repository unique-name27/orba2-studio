// Simulated Orba 2 for UI work and automated tests (run the app with --mock).
// Implements the same surface as OrbaTransport: init/request/sendToPart/events.
import { Emitter } from './transport.js';
import { REGISTERS } from './registers.js';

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

export class MockTransport extends Emitter {
  constructor({ autoplay = false } = {}) {
    super();
    this.regs = { ...BASELINE };
    this.byAddr = new Map(REGISTERS.map(r => [`${r.domain}:${r.addr}`, r]));
    this.ports = { input: { name: 'Simulated Orba 2' }, control: { name: 'Simulated Orba 2' }, parts: { lead: {}, chord: {}, bass: {}, drum: {} } };
    this.stats = { sent: 0, replies: 0, timeouts: 0, crcErrors: 0 };
    this.autoplay = autoplay;
    this.sentToParts = [];
    this.writes = [];   // every SET payload received: { domain, addr, bytes } (tests check nothing was sent)
  }
  get connected() { return !!this.ports; }
  async init() {
    setTimeout(() => this.emit('connected', this.ports), 30);
    if (this.autoplay) this._startAutoplay();
  }
  setPartOrder() {}

  async request(payload) {
    this.stats.sent++;
    await new Promise(r => setTimeout(r, 2));
    const [op, domain, aH, aL, ...val] = payload;
    const addr = (aH << 8) | aL;
    this.stats.replies++;
    if (op === 0x02) {
      const r = this.byAddr.get(`${domain}:${addr}`);
      if (!r) return [0x02, domain, aH, aL];
      const v = this.regs[r.id];
      if (r.kind === 'ascii') return [0x02, domain, aH, aL, ...[...String(v)].map(c => c.charCodeAt(0)), 0];
      if (r.kind === 'u16be') return [0x02, domain, aH, aL, (v >> 8) & 0xff, v & 0xff];
      return [0x02, domain, aH, aL, v & 0xff];
    }
    if (op === 0x03) {
      this.writes.push({ domain, addr, bytes: [...val] });
      if (this.writes.length > 2000) this.writes.splice(0, this.writes.length - 2000);
      if (domain === 0x07 && addr === 0x0002) this._transport(val[0]);
      else if (domain === 0x03 && (addr === 0x0008 || addr === 0x0009 || addr === 0x000a)) this.padTables = { ...(this.padTables || {}), [addr]: val };
      else if (domain === 0x01 && addr === 0x000b) this.scaleCommits = (this.scaleCommits || 0) + 1;
      else if (domain === 0x03 && NAME_FOR_SELECT[addr]) {
        const end = val.indexOf(0);
        const file = String.fromCharCode(...val.slice(0, end < 0 ? val.length : end));
        this.regs[NAME_FOR_SELECT[addr]] = file.replace(/_[0-9a-f]{32}\.\w+$/i, '');
      } else {
        const r = this.byAddr.get(`${domain}:${addr}`);
        if (r) this.regs[r.id] = r.kind === 'u16be' ? (val[0] << 8) | val[1] : val[0];
      }
      return [0x01, 0x00, 0x00];   // real unit ACK
    }
    return [0x01, 0x00, 0x00];   // real unit ACK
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

  sendToPart(part, bytes) {
    this.sentToParts.push({ part, bytes: [...bytes] });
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
