// The sound recorder of the Note history screen (package history): records a PC sound input (a microphone, or a
// cable from the Orba's headphone socket into the line in) as 48 kHz 16-bit samples for a WAV file.
// - The input list comes from navigator.mediaDevices.enumerateDevices(), sound inputs only. Main allows audio
//   capture (never video) for the app's own pages only (src/main/permissions.js), and never for a --mock run.
// - A simulated run (--mock) never opens a real input: it lists two simulated inputs and records a quiet test tone
//   through the same chain (AudioContext -> AudioWorklet tap -> 16-bit store), so only getUserMedia is left out.
// - Echo cancelling, noise suppression and automatic gain are turned off: this is music, not a call.
// - It never plays what it records (the tap's output goes to a silent gain), so nothing can feed back.
import { WAV_RATE, MAX_REC_MS, createPcmStore, resampleChunks } from './history-math.js';

export const SIMULATED_INPUTS = Object.freeze([
  Object.freeze({ id: 'sim-line', label: 'Line in (simulated)' }),
  Object.freeze({ id: 'sim-mic', label: 'Microphone (simulated)' }),
]);

/** A plain sentence for what went wrong when an input could not be opened or listed. */
export function plainAudioError(e) {
  const name = e?.name || '';
  if (name === 'NotSupportedError' && e?.message) return e.message;
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return 'Windows did not let the app use the sound input. In Windows Settings, open Privacy and security, then Microphone, turn on "Let desktop apps access your microphone", then press Look again.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'That sound input is not there any more. Press Look again, then pick an input.';
  if (name === 'NotReadableError' || name === 'AbortError') return 'That sound input is busy or could not be opened. Close other apps that use it, or pick another input.';
  return `The sound input could not be opened (${e?.message || name || 'no reason given'}).`;
}

/**
 * @param opts.simulated  a --mock run: simulated inputs and a test tone
 * @param opts.maxMs      the longest recording (it stops by itself there)
 * @param opts.now        performance.now()
 */
export function createRecorder({ simulated = false, maxMs = MAX_REC_MS, now = () => performance.now() } = {}) {
  let run = null;   // { ac, stream, src, tap, sink, store, rate, startedAt, stopping, onLimit, extra }

  async function listInputs() {
    if (simulated) return SIMULATED_INPUTS.map(x => ({ ...x }));
    if (!navigator.mediaDevices?.enumerateDevices) throw Object.assign(new Error('This PC gives no list of sound inputs.'), { name: 'NotSupportedError' });
    const all = await navigator.mediaDevices.enumerateDevices();
    // 'communications' is Windows' second name for one of the real inputs: left out, so nothing is listed twice.
    const ins = all.filter(d => d.kind === 'audioinput' && d.deviceId !== 'communications');
    let n = 0;
    return ins.map(d => ({ id: d.deviceId, label: (d.label || '').trim() || (d.deviceId === 'default' ? 'Default sound input' : `Sound input ${++n}`) }));
  }

  async function makeTap(ac, channels) {
    try {
      await ac.audioWorklet.addModule(new URL('./history-worklet.js', import.meta.url).href);
      const node = new AudioWorkletNode(ac, 'orba-history-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: channels, channelCountMode: 'explicit' });
      return { node, kind: 'worklet' };
    } catch (e) {
      // An older engine without AudioWorklet: the old script processor does the same job on the page's thread.
      console.warn('recorder: AudioWorklet failed, using a script processor', e);
      const node = ac.createScriptProcessor(4096, channels, 1);
      return { node, kind: 'script' };
    }
  }

  /**
   * Start recording. onBlock(info) is called for every block ({ frames, peak, clipped, elapsedMs }); onLimit()
   * once when maxMs is reached (the caller then stops and saves). Throws a plain Error when the input cannot be opened.
   */
  async function start(inputId, { onBlock = () => {}, onLimit = () => {} } = {}) {
    if (run) throw new Error('A recording is already running.');
    let stream = null, ac = null, src = null, extra = [];
    try {
      if (simulated) {
        ac = new AudioContext({ sampleRate: WAV_RATE, latencyHint: 'interactive' });
        const osc = ac.createOscillator(), osc2 = ac.createOscillator(), g = ac.createGain();
        osc.frequency.value = inputId === 'sim-mic' ? 330 : 220; osc2.frequency.value = 440; g.gain.value = 0.12;
        osc.connect(g); osc2.connect(g); osc.start(); osc2.start();
        src = g; extra = [osc, osc2];
      } else {
        if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('This PC gives the app no sound inputs.'), { name: 'NotSupportedError' });
        const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } };
        if (inputId) audio.deviceId = { exact: inputId };
        stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
        // 48 kHz straight away when the engine converts the input; otherwise the input's own rate, converted at the end.
        try { ac = new AudioContext({ sampleRate: WAV_RATE, latencyHint: 'interactive' }); src = ac.createMediaStreamSource(stream); }
        catch { try { await ac?.close(); } catch { /* ignore */ } ac = new AudioContext({ latencyHint: 'interactive' }); src = ac.createMediaStreamSource(stream); }
      }
      if (ac.state === 'suspended') await ac.resume().catch(() => {});
      const settings = stream?.getAudioTracks?.()[0]?.getSettings?.() || {};
      const channels = Math.max(1, Math.min(2, Number(settings.channelCount) || (simulated ? 1 : 2)));
      const rate = ac.sampleRate;
      const store = createPcmStore({ channels, maxFrames: Math.ceil((maxMs / 1000) * rate) });
      const { node, kind } = await makeTap(ac, channels);
      const sink = ac.createGain();
      sink.gain.value = 0;   // the tap is pulled by the destination, but nothing is heard
      const r = { ac, stream, src, tap: node, kind, sink, store, rate, channels, startedAt: null, stopping: null, limitSent: false, extra, doneWait: null };
      const take = block => {
        if (r.startedAt == null) r.startedAt = now() - (block[0].length / rate) * 1000;
        store.push(block);
        onBlock({ frames: store.frames, peak: store.peak, clipped: store.clipped, elapsedMs: (store.frames / rate) * 1000 });
        if (store.full && !r.limitSent) { r.limitSent = true; onLimit(); }
      };
      if (kind === 'worklet') {
        node.port.onmessage = e => {
          if (e.data?.ch) take(e.data.ch);
          if (e.data?.done && r.doneWait) r.doneWait();
        };
      } else {
        node.onaudioprocess = e => { const b = []; for (let c = 0; c < Math.min(channels, e.inputBuffer.numberOfChannels); c++) b.push(new Float32Array(e.inputBuffer.getChannelData(c))); if (b.length) take(b); };
      }
      src.connect(node);
      node.connect(sink).connect(ac.destination);
      run = r;
      return { rate, channels, kind };
    } catch (e) {
      for (const n of extra) { try { n.stop(); } catch { /* ignore */ } }
      try { stream?.getTracks?.().forEach(t => t.stop()); } catch { /* ignore */ }
      try { await ac?.close(); } catch { /* ignore */ }
      throw Object.assign(new Error(plainAudioError(e)), { name: e?.name || 'Error' });
    }
  }

  async function release(r) {
    try { r.src.disconnect(); } catch { /* ignore */ }
    try { r.tap.disconnect(); } catch { /* ignore */ }
    for (const n of r.extra) { try { n.stop(); } catch { /* ignore */ } }
    try { r.stream?.getTracks?.().forEach(t => t.stop()); } catch { /* ignore */ }
    try { await r.ac.close(); } catch { /* ignore */ }
  }

  /**
   * Stop and hand over the sound: { chunks, channels, frames, sampleRate: 48000, startedAt, stoppedAt } (performance
   * ms on the same timeline as the MIDI). A recording at another rate is converted to 48 kHz here.
   */
  async function stop() {
    const r = run;
    if (!r) return null;
    if (r.stopping) return r.stopping;
    r.stopping = (async () => {
      const stoppedAt = now();
      if (r.kind === 'worklet') {
        await new Promise(res => { r.doneWait = res; try { r.tap.port.postMessage('stop'); } catch { res(); } setTimeout(res, 400); });
      }
      await release(r);
      run = null;
      return handOver(r, stoppedAt);
    })();
    return r.stopping;
  }
  // The MIDI span is the sound's own length from its first block, so the two files are as long as each other.
  function handOver(r, stoppedAt) {
    const chunks = r.rate === WAV_RATE ? r.store.chunks : resampleChunks(r.store.chunks, r.store.channels, r.rate, WAV_RATE);
    let frames = 0;
    for (const c of chunks) frames += c[0].length;
    const startedAt = r.startedAt ?? stoppedAt;
    return { chunks, channels: r.store.channels, frames, sampleRate: WAV_RATE, inputRate: r.rate, startedAt, stoppedAt: startedAt + (frames / WAV_RATE) * 1000, clipped: r.store.clipped };
  }
  /** The window is closing: hand over what is there now, at once (no wait for the last block), and let the input go. */
  function takeNow() {
    const r = run;
    if (!r || r.stopping) return null;
    run = null;
    release(r).catch(() => {});
    return handOver(r, now());
  }

  /** Stop without keeping anything. */
  async function cancel() { const r = run; if (!r) return; run = null; await release(r); }

  return { listInputs, start, stop, takeNow, cancel, get running() { return !!run; }, simulated };
}
