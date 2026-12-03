// Audio on this PC for the Add sound screen: decode a chosen file to one 48 kHz channel, and a small
// preview player. Nothing here talks to the Orba. The Web Audio objects are made only when a
// function runs, so the module also loads in node (tests).

export const PREVIEW_RATE = 48000;
export const MAX_DECODED_SECONDS = 600;   // 10 minutes: a longer file is refused before its channels are mixed
export const TOO_LONG = 'This file is too long (over 10 minutes). Cut it shorter first.';

/**
 * Length in seconds of a RIFF/WAVE file from its header (data bytes / byte rate), or null when the
 * bytes are not a WAV this can read. Used to refuse very long files before decoding them: the whole
 * decoded file is held in memory, and running out of memory would end the page mid-send.
 */
export function wavSeconds(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : null;
  if (!b || b.length < 12) return null;
  const tag = o => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let byteRate = 0, dataBytes = null;
  for (let o = 12; o + 8 <= b.length;) {
    const id = tag(o), size = v.getUint32(o + 4, true);
    if (id === 'fmt ' && o + 20 <= b.length) byteRate = v.getUint32(o + 16, true);
    if (id === 'data') { dataBytes = Math.min(size, b.length - o - 8); break; }
    o += 8 + size + (size & 1);
  }
  return byteRate > 0 && dataBytes != null ? dataBytes / byteRate : null;
}

/**
 * Decode an audio file (wav, mp3, flac, ogg, m4a: whatever Chromium reads) to mono at 48 kHz.
 * decodeAudioData resamples to the context's rate; channels are averaged into one.
 * -> { mono: Float32Array, channels, seconds }. Throws Error('This file could not be read as audio.'),
 * or Error(TOO_LONG) for more than MAX_DECODED_SECONDS of sound (a small compressed file can decode
 * to a long one: it is refused before the mix, which would take seconds and a lot of memory).
 */
export async function decodeToMono48k(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  let audio;
  try {
    const Offline = globalThis.OfflineAudioContext;
    const ac = new Offline(1, 1, PREVIEW_RATE);
    audio = await ac.decodeAudioData(u8.slice().buffer);   // a copy: decodeAudioData detaches its buffer, and a view may have an offset
  } catch {
    throw new Error('This file could not be read as audio.');
  }
  const channels = audio?.numberOfChannels | 0;
  const n = Math.max(0, Math.floor(Number(audio?.length) || 0));
  if (!channels || !n) throw new Error('This file could not be read as audio.');
  if (n > MAX_DECODED_SECONDS * PREVIEW_RATE) throw new Error(TOO_LONG);
  const mono = new Float32Array(n);
  for (let c = 0; c < channels; c++) {
    const d = audio.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += d[i];
  }
  if (channels > 1) for (let i = 0; i < n; i++) mono[i] /= channels;
  return { mono, channels, seconds: n / PREVIEW_RATE };
}

/**
 * One AudioContext (made on the first play). playSequence([{ buffer: Float32Array, rate, dur } |
 * { sine: hz, dur }]) plays the items one after another with a short gap and soft fades, and
 * resolves true when it ends or false when stop() (or a newer sequence) cut it short.
 */
export function createPreview({ AudioCtx = globalThis.AudioContext, gap = 0.12, gain = 0.45 } = {}) {
  let ac = null;
  let nodes = [];
  let endTimer = null;
  let finish = null;
  let token = 0;
  const ensure = () => {
    if (!ac) ac = new AudioCtx();
    if (ac.state === 'suspended') ac.resume?.().catch?.(() => {});
    return ac;
  };
  const cleanup = () => {
    for (const n of nodes) {
      try { n.stop?.(); } catch { /* already stopped */ }
      try { n.disconnect(); } catch { /* not connected */ }
    }
    nodes = [];
  };
  function stop() {
    token++;
    clearTimeout(endTimer); endTimer = null;
    cleanup();
    const f = finish; finish = null;
    f?.(false);
  }
  function playSequence(items, { sampleRate = PREVIEW_RATE } = {}) {
    stop();
    const a = ensure();
    const my = token;
    const out = a.createGain();
    out.gain.value = gain;
    out.connect(a.destination);
    nodes.push(out);
    let t = a.currentTime + 0.05;
    for (const it of items || []) {
      const dur = Math.max(0.05, Number(it.dur) || 0.5);
      let src;
      if (it.sine) {
        src = a.createOscillator();
        src.type = 'sine';
        src.frequency.value = it.sine;
      } else {
        const rate = Number(it.rate) > 0 ? Number(it.rate) : 1;
        // Only the part that is heard is copied into the AudioBuffer.
        const need = Math.min(it.buffer?.length || 0, Math.ceil(dur * sampleRate * rate) + 2);
        if (need < 2) continue;
        const buf = a.createBuffer(1, need, sampleRate);
        buf.copyToChannel(it.buffer.subarray(0, need), 0);
        src = a.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = rate;
      }
      const env = a.createGain();
      const peak = it.sine ? 0.5 : 1;   // the reference tone stays soft
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(peak, t + 0.012);
      env.gain.setValueAtTime(peak, Math.max(t + 0.012, t + dur - 0.04));
      env.gain.linearRampToValueAtTime(0, t + dur);
      env.connect(out);
      src.connect(env);
      src.start(t);
      src.stop(t + dur);
      nodes.push(src, env);
      t += dur + gap;
    }
    const ms = Math.max(0, (t - a.currentTime) * 1000);
    return new Promise(resolve => {
      finish = resolve;
      endTimer = setTimeout(() => {
        if (my !== token) return;
        endTimer = null;
        cleanup();
        finish = null;
        resolve(true);
      }, ms);
    });
  }
  return { playSequence, stop, get playing() { return !!finish; } };
}
