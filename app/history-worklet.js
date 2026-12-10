// AudioWorklet for the Note history sound recorder (history-rec.js): copies what comes in (1 or 2 channels) and
// posts it to the page in blocks of about 85 ms. It never makes a sound (its output stays silent).
// The message 'stop' posts what is left, then the processor ends.
const BLOCK = 4096;

class OrbaHistoryTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = true;
    this.buf = null;
    this.ch = 0;
    this.n = 0;
    this.port.onmessage = e => { if (e.data === 'stop') { this.flush(); this.on = false; this.port.postMessage({ done: true }); } };
  }
  flush() {
    if (!this.buf || !this.n) return;
    const out = this.buf.map(b => b.slice(0, this.n));
    this.port.postMessage({ ch: out }, out.map(a => a.buffer));
    this.n = 0;
  }
  process(inputs) {
    if (!this.on) return false;
    const inp = inputs[0];
    if (!inp || !inp.length || !inp[0]) return true;
    const ch = Math.min(2, inp.length);
    if (!this.buf || this.ch !== ch) { this.flush(); this.ch = ch; this.buf = Array.from({ length: ch }, () => new Float32Array(BLOCK)); this.n = 0; }
    const len = inp[0].length;
    if (this.n + len > BLOCK) this.flush();
    for (let c = 0; c < ch; c++) this.buf[c].set(inp[c].subarray(0, Math.min(len, BLOCK)), this.n);
    this.n += Math.min(len, BLOCK);
    if (this.n >= BLOCK) this.flush();
    return true;
  }
}
registerProcessor('orba-history-tap', OrbaHistoryTap);
