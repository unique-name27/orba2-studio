// The Orba 1's control link: raw ArtiComm frames over its USB serial (CDC) interface, through Web Serial
// (docs/ORBA1.md). This is the only serial code in the app, and it opens only a port whose USB ids are the Orba 1's
// (ORBA1_USB): never the Orba 2's serial port, never any other device. It sends what transport.js hands it and
// reports the frames it receives; it knows nothing about registers.
import { ORBA1_USB, isOrba1Usb, createRawParser } from './orba1.js';

const infoOf = port => { try { return port.getInfo(); } catch { return null; } };

export class Orba1Serial {
  /**
   * @param serial   navigator.serial (or a stand-in in tests); null when the browser has none
   * @param onFrame  ({ msgId, payload, crcOk }) => void
   * @param onChange () => void, after the link opened or closed
   */
  constructor(serial, { onFrame = () => {}, onChange = () => {} } = {}) {
    this.serial = serial || null;
    this.onFrame = onFrame;
    this.onChange = onChange;
    this.port = null;
    this._reader = null;
    this._writer = null;
    this._parser = createRawParser();
    this._writes = Promise.resolve();
    this._gen = 0;          // one read loop per open: a stale loop stops when it sees a newer one
    this._opening = null;
    this._wired = false;
  }
  get available() { return !!this.serial; }
  get open() { return !!this.port; }

  _wire() {
    if (this._wired || !this.serial?.addEventListener) return;
    this._wired = true;
    this.serial.addEventListener('disconnect', e => { if (this.port && (e.target === this.port || e.port === this.port)) this.close(); });
    // An Orba 1 the user already allowed, plugged in again: open it without asking.
    this.serial.addEventListener('connect', () => { if (!this.port) this.openGranted().catch(() => {}); });
  }

  /** Open an Orba 1 this page was already allowed to use (no question to the user). -> true when open. */
  async openGranted() {
    if (!this.serial) return false;
    this._wire();
    if (this.port) return true;
    let ports = [];
    try { ports = await this.serial.getPorts(); } catch { return false; }
    const port = ports.find(p => isOrba1Usb(infoOf(p)));
    if (!port) return false;
    try { await this._open(port); return true; } catch { return false; }
  }

  /** Ask the user for the Orba 1 (must run inside a click). The chooser lists only the Orba 1's USB ids. */
  async request() {
    if (!this.serial) throw new Error('This browser has no Web Serial. Use Chrome or Edge on a computer.');
    this._wire();
    if (this.port) return true;
    const port = await this.serial.requestPort({ filters: [{ ...ORBA1_USB }] });
    if (!isOrba1Usb(infoOf(port))) throw new Error('That is not an Orba 1, so it was not opened.');
    await this._open(port);
    return true;
  }

  _open(port) {
    return (this._opening ||= (async () => {
      try {
        await port.open({ baudRate: 115200 });   // 8N1 is the Web Serial default
        try { await port.setSignals({ dataTerminalReady: true, requestToSend: true }); } catch { /* not every driver has them */ }
        this._reader = port.readable.getReader();
        this._writer = port.writable.getWriter();
        this._parser.reset();
        this._writes = Promise.resolve();
        this.port = port;
        this._readLoop(port, this._reader, ++this._gen);
        this.onChange();
      } finally { this._opening = null; }
    })());
  }

  async _readLoop(port, reader, gen) {
    while (this.port === port && this._gen === gen) {
      let r;
      try { r = await reader.read(); } catch { break; }
      if (r.done) break;
      if (!r.value?.length) continue;
      for (const f of this._parser.feed(r.value)) { try { this.onFrame(f); } catch (e) { console.error('orba1 frame', e); } }
    }
    if (this.port === port && this._gen === gen) this.close();   // the read ended while open: the Orba is gone
  }

  /** Send one frame; writes go out in order. Rejects when the link is closed or the write fails (the link closes). */
  send(bytes) {
    const port = this.port, writer = this._writer;
    if (!port) return Promise.reject(new Error('Orba not connected'));
    const p = this._writes.then(async () => {
      if (this.port !== port) throw new Error('Orba not connected');
      try { await writer.write(bytes); } catch (e) { this.close(); throw e; }
    });
    this._writes = p.catch(() => {});
    return p;
  }

  close() {
    const port = this.port, reader = this._reader, writer = this._writer;
    if (!port) return;
    this.port = null; this._reader = null; this._writer = null;
    this._parser.reset();
    (async () => {   // best effort: a close can hang on an Orba that was switched off
      try { await reader.cancel(); } catch { /* gone */ }
      try { reader.releaseLock(); } catch { /* gone */ }
      try { writer.releaseLock(); } catch { /* gone */ }
      try { await port.close(); } catch { /* gone */ }
    })();
    this.onChange();
  }
}
