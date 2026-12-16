// Pads engine: the Orba's 8 Drum pads play 8 sounds the user picked, ON THIS PC (Web Audio). Nothing is
// sent to the Orba, and nothing is written to its storage: the sounds stay on the PC.
//
// It listens to the Orba's MIDI itself (device.on('midi')), maps a note to a pad (padsmodel.padForNote),
// and plays that pad's decoded sound: one buffer source per hit, a gentle velocity curve, at most 32 voices
// (the oldest is faded out and stopped to make room). With "gestures" on (a setting, on by default), press
// (channel pressure) swells the ringing hits, radiate (CC74) closes a low-pass filter, and vibrato (pitch
// bend) bends the next hits.
// A music program (DAW) can get the hits too: pads as fixed notes 36-43 on channel 10, every other channel
// message as it is; never SysEx, never Program Change, never an Orba port.
// "Save the last 2 minutes as a WAV" renders the Drum hits of the capture engine's buffer with the pad
// sounds (OfflineAudioContext) into a 48 kHz 16-bit mono WAV in Documents\Orba 2 Studio\Pad recordings.
//
// Public API (other screens and the panic button use it): hit(pad, velocity), noteToPad(note, channel),
// stopAll(), isReady(); and the rest for the Pads screen (views/pads.js).
// Stored: the pad sets and the pad map in userData/pads/sets.json; sounds copied from a folder in
// userData/pads/copy-<id>.txt (a 48 kHz mono WAV as base64, at most 20 seconds). Settings: padsOn,
// padsGestures, padsVolume, padsDaw.
import { decodeToMono48k } from '../audio.js';
import * as M from '../padsmodel.js';
import { BUILTIN, BUILTIN_IDS, BUILTIN_KIT, builtinSamples } from '../padsounds.js';
import { fileStamp } from './capture.js';
import { MOCK_LISTING, mockBytes } from '../../core/starters.js';
import { drumPadNotes } from '../../core/drumkit.js';

export const AREA = 'pads';
export const SETS_FILE = 'sets.json';
export const copyFile = id => `copy-${id}.txt`;
const COPY_RE = /^copy-([a-z0-9]{6,32})\.txt$/;
export const DAW_AUTO_OFF_MS = 1000;      // a drum note the Orba never ends (drum hits are one-shots) ends here; other parts' notes do not
export const WAV_SECONDS = 120;
export const WAV_SUBDIR = 'Pad recordings';
export const DEFAULT_VOLUME = 80;
export const FILE_NOT_FOUND = 'File not found';
export const SIM_PORT = 'loopMIDI Port (simulated)';
// What the screen says about the Drum part (hits only come while it is the active part).
export const DRUM_ONLY = 'The Orba sends drum hits only while the Drum part is the active part.';
export const MUTE_TITLE = 'Mute the Orba’s own drums?';
export const MUTE_BODY = 'The Orba’s Drum part volume goes to 0, so you hear only the PC pads. Unmute puts the old level back. '
  + 'This has not been tried on a real Orba yet. If the PC pads stop reacting while the Orba drums are muted, unmute them and turn the Orba’s own volume down instead.';
export const SOURCES = Object.freeze([
  { key: 'factory', label: 'Factory drums' }, { key: 'mine', label: 'My sounds' }, { key: 'builtin', label: 'Built-in' },
  { key: 'toadd', label: 'Sounds to add' }, { key: 'downloads', label: 'Downloads' }, { key: 'documents', label: 'Documents' },
  { key: 'music', label: 'Music' }, { key: 'desktop', label: 'Desktop' },
]);
/** The web version (docs/WEB.md): no factory library, My sounds or folders of this computer; files dropped on the page instead. */
export const WEB_SOURCES = Object.freeze([{ key: 'builtin', label: 'Built-in' }, { key: 'dropped', label: 'Dropped on this page' }]);
export const sourcesFor = flags => (flags?.web ? WEB_SOURCES : SOURCES);
const FOLDER_KEYS = new Set(['toadd', 'downloads', 'documents', 'music', 'desktop', 'dropped']);
const STEPS = new Set(['home', 'choose', 'list', 'sets', 'more', 'daw', 'learn']);
const BACK = { choose: 'home', list: 'choose', sets: 'home', more: 'home', daw: 'more', learn: 'more', home: 'home' };

const noteWords = n => `${['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][n % 12]}${Math.floor(n / 12) - 1}`;
export const tapWords = (note, ch) => `note ${note} (${noteWords(note)}) on channel ${ch + 1}`;

/**
 * The engine itself, with everything it talks to passed in (the tests pass fakes).
 * device: on('midi'), state.{midiMode, activePart}, t.ports (the Orba's own ports, never used for sending).
 * host: data.{read,write,list,remove}, readPreset, pads.{listFactory,readFactory}, sounds.{list,read},
 * listAudio, openListedAudio, saveAuto. settings: { get, save }. capture: () => the capture engine.
 * midiAccess: async () => a MIDIAccess for the music program list (null: none). quiet: never make a sound
 * (screenshot runs).
 */
export function createPads({
  device, host = {}, settings = { get: () => ({}), save() {} }, say = () => {}, mock = false, quiet = false,
  AudioCtx = globalThis.AudioContext, OfflineCtx = globalThis.OfflineAudioContext, decode = decodeToMono48k,
  midiAccess = null, capture = () => null, now = () => Date.now(), timers = true, simPorts = 1,
} = {}) {
  const S = () => settings.get() || {};
  const later = (fn, ms) => (timers ? setTimeout(fn, ms) : null);
  const listeners = new Set();
  const emit = ev => { for (const fn of [...listeners]) { try { fn(ev); } catch (e) { console.error('pads listener', e); } } };

  // ---- the pad sets and the map ---------------------------------------------------------------
  let data = null;                      // padsmodel.cleanStore shape
  let ready = false;
  const pads = Array.from({ length: M.PAD_COUNT }, () => ({ status: 'none', samples: null, buf: null, why: '' }));
  let loadSeq = 0, saveTimer = null;
  const currentSet = () => data?.sets.find(s => s.id === data.current) || data?.sets[0] || null;
  const map = () => data?.map || M.defaultMap();
  const writeNow = async () => {
    clearTimeout(saveTimer); saveTimer = null;
    if (!data || !host.data?.write) return;
    try { await host.data.write(AREA, SETS_FILE, JSON.stringify(data, null, 1)); } catch (e) { say(`The pad sets could not be saved: ${e?.message || e}`, 'warn'); }
  };
  const saveSoon = () => { if (!timers) return writeNow(); clearTimeout(saveTimer); saveTimer = setTimeout(writeNow, 200); return null; };

  async function starterSets() {
    const out = [];
    let text = null;
    try { text = await host.readPreset?.('drum', M.ORBA2DRUMS_FILE); } catch { text = null; }
    const kit = text ? M.kitPadSamples(text) : [];
    if (kit.some(Boolean)) {
      out.push({ id: M.newId(), name: 'Orba drums', pads: kit.map((s, i) => (s ? { kind: 'factory', ...s, name: M.sampleLabel(s.file) }
        : { kind: 'builtin', id: BUILTIN_KIT[i], name: BUILTIN.find(b => b.id === BUILTIN_KIT[i]).name })) });
    }
    out.push({ id: M.newId(), name: 'Built-in drums', pads: BUILTIN_KIT.map(id => ({ kind: 'builtin', id, name: BUILTIN.find(b => b.id === id).name })) });
    return out;
  }
  async function loadData() {
    let text = null;
    try { text = await host.data?.read?.(AREA, SETS_FILE); } catch { text = null; }
    let o = null;
    try { o = text ? JSON.parse(text) : null; } catch { o = null; }
    const clean = M.cleanStore(o, BUILTIN_IDS);
    if (clean) { data = clean; return; }
    const sets = await starterSets();
    data = { v: 1, map: M.defaultMap(), current: sets[0].id, sets };
    if (text) say('The saved pad sets could not be read, so the pads start again from the factory drums.', 'warn');
    await writeNow();
  }

  // ---- reading a pad's sound -------------------------------------------------------------------
  const MAX_FRAMES = M.MAX_PAD_SECONDS * M.RATE;
  const trim = x => (x.length > MAX_FRAMES ? x.slice(0, MAX_FRAMES) : x);
  const decoded = async bytes => trim((await decode(bytes)).mono);
  const missing = { status: 'missing', why: FILE_NOT_FOUND };
  /** One saved slot -> { status: ok|missing|bad|none, samples, why }. */
  async function samplesOf(slot) {
    if (!slot) return { status: 'none', why: 'No sound' };
    try {
      if (slot.kind === 'builtin') { const x = builtinSamples(slot.id); return x ? { status: 'ok', samples: x } : missing; }
      let bytes = null;
      if (slot.kind === 'factory') bytes = await host.pads?.readFactory?.(slot.pool, slot.sub, slot.file);
      else if (slot.kind === 'mine') {
        let r = null;
        try { r = await host.sounds?.read?.(slot.id); } catch { r = null; }
        bytes = mineSample(slot.id, r?.samples);
      } else if (slot.kind === 'copy') {
        const t = await host.data?.read?.(AREA, copyFile(slot.id));
        bytes = t ? M.fromBase64(t) : null;
      }
      if (!bytes?.length) return missing;
      try { return { status: 'ok', samples: await decoded(bytes) }; } catch { return { status: 'bad', why: 'Not a sound this PC can play' }; }
    } catch { return missing; }
  }
  /** A made sound's sample at its own pitch (<stem>0_<hex>.wav; else the lowest number it has). */
  function mineSample(id, samples) {
    if (!samples || typeof samples !== 'object') return null;
    const stem = String(id).split('_')[0];
    let best = null, bestK = Infinity;
    for (const [name, b] of Object.entries(samples)) {
      if (!name.startsWith(stem)) continue;
      const k = Number(name.slice(stem.length).split('_')[0]);
      if (Number.isInteger(k) && k < bestK) { best = b; bestK = k; }
    }
    return best ? new Uint8Array(best) : null;
  }
  async function loadPad(i) {
    const slot = currentSet()?.pads[i] ?? null;
    const my = (pads[i].seq = (pads[i].seq || 0) + 1);
    pads[i] = { ...pads[i], status: 'loading', why: '', samples: null, buf: null };
    const r = await samplesOf(slot);
    if (pads[i].seq !== my) return;
    pads[i] = { ...pads[i], status: r.status, samples: r.samples || null, buf: null, why: r.why || '' };
  }
  async function loadAll() {
    const my = ++loadSeq;
    await Promise.all(pads.map((_, i) => loadPad(i)));
    if (my === loadSeq) emit({ type: 'change' });
  }

  // ---- sound -----------------------------------------------------------------------------------
  let ac = null, master = null, swell = null, lp = null;
  const voices = [];
  let bend = 0, press = 0, radiate = 0;
  const gesturesOn = () => S().padsGestures !== false;
  const volume = () => { const v = Number(S().padsVolume); return Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : DEFAULT_VOLUME; };
  function audio() {
    if (quiet || !AudioCtx) return null;
    if (!ac) {
      try { ac = new AudioCtx({ latencyHint: 'interactive' }); } catch (e) { console.error('pads audio', e); return null; }
      master = ac.createGain(); lp = ac.createBiquadFilter(); swell = ac.createGain();
      lp.type = 'lowpass'; lp.frequency.value = 20000; lp.Q.value = 0.7;
      swell.connect(lp); lp.connect(master); master.connect(ac.destination);
      applyVolume(); applyGestures(true);
    }
    if (ac.state === 'suspended') ac.resume?.()?.catch?.(() => {});
    return ac;
  }
  function applyVolume() { if (master) master.gain.value = volume() / 100; }
  function applyGestures(jump = false) {
    if (!ac) return;
    const on = gesturesOn(), t = ac.currentTime;
    const sw = on ? M.pressSwell(press) : 1, f = on ? M.radiateCutoff(radiate) : 20000;
    if (jump) { swell.gain.value = sw; lp.frequency.value = f; return; }
    swell.gain.setTargetAtTime(sw, t, 0.03);
    lp.frequency.setTargetAtTime(f, t, 0.02);
  }
  function makeBuffer(a, x) {
    const b = a.createBuffer(1, Math.max(1, x.length), M.RATE);
    if (b.copyToChannel) b.copyToChannel(x, 0); else b.getChannelData(0).set(x);
    return b;
  }
  function steal(v) {
    try {
      const t = ac.currentTime;
      v.g.gain.cancelScheduledValues?.(t);
      v.g.gain.setTargetAtTime(0, t, 0.002);
      v.src.stop(t + 0.012);
    } catch { /* already stopped */ }
  }
  /** Play samples (or a pad's buffer) once. -> true when a voice started. */
  function voice(buf, vel, pad) {
    const a = ac;
    while (voices.length >= M.MAX_VOICES) steal(voices.shift());
    const src = a.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = gesturesOn() ? M.bendRate(bend) : 1;
    const g = a.createGain();
    g.gain.value = M.velocityGain(vel);
    src.connect(g); g.connect(swell);
    const v = { src, g, pad, at: a.currentTime };
    src.onended = () => { const k = voices.indexOf(v); if (k >= 0) voices.splice(k, 1); try { g.disconnect(); } catch { /* gone */ } };
    src.start(a.currentTime);
    voices.push(v);
    return true;
  }
  function play(i, vel) {
    const p = pads[i];
    if (!p || p.status !== 'ok' || !p.samples?.length) return false;
    const a = audio();
    if (!a) return false;
    if (!p.buf) p.buf = makeBuffer(a, p.samples);
    return voice(p.buf, vel, i);
  }
  function stopSound() {
    for (const v of voices.splice(0)) { try { v.g.gain.value = 0; v.src.stop(); } catch { /* stopped */ } }
  }

  // ---- music program (DAW) -----------------------------------------------------------------------
  const daw = { out: null, held: new Map(), log: [], access: null };
  const dawSetting = () => { const d = S().padsDaw; return { on: d?.on === true, port: typeof d?.port === 'string' ? d.port : null }; };
  const orbaIds = () => new Set([device?.t?.ports?.input?.id, device?.t?.ports?.control?.id, ...(device?.t?.ports?.outputs || []).map(o => o?.id)].filter(Boolean));
  /** The outputs a music program can listen on: never an Orba port. -> [{ id, name }]. */
  async function dawPorts() {
    if (mock) return Array.from({ length: simPorts }, (_, i) => ({ id: `sim-${i}`, name: i ? `${SIM_PORT} ${i + 1}` : SIM_PORT }));
    let access = daw.access;
    if (!access) {
      try { access = device?.t?.access || (midiAccess ? await midiAccess() : null); } catch { access = null; }
      daw.access = access;
    }
    if (!access?.outputs) return [];
    const skip = orbaIds(), out = [];
    for (const o of access.outputs.values()) {
      if (!o || skip.has(o.id) || M.isOrbaPortName(o.name) || M.isOrbaPortName(o.manufacturer)) continue;
      out.push({ id: o.id, name: String(o.name || 'MIDI output') });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  async function openDaw() {
    const want = dawSetting();
    closeDaw();
    if (!want.on || !want.port) return null;
    if (mock) {
      const p = (await dawPorts()).find(x => x.name === want.port);
      if (p) daw.out = { name: p.name, send: b => daw.log.push(Array.from(b)) };
    } else {
      await dawPorts();
      for (const o of daw.access?.outputs?.values?.() || []) {
        if (o?.name === want.port && !orbaIds().has(o.id) && !M.isOrbaPortName(o.name) && !M.isOrbaPortName(o.manufacturer)) { daw.out = { name: o.name, send: b => o.send(b) }; break; }
      }
    }
    return daw.out;
  }
  function dawSend(b) {
    if (!daw.out || !b || !(b[0] >= 0x80 && b[0] < 0xf0)) return;   // channel messages only: never SysEx
    try { daw.out.send(b); } catch (e) { console.error('pads daw send', e); }
  }
  function dawOffHeld() {
    for (const [, h] of daw.held) { clearTimeout(h.timer); dawSend([0x80 | h.ch, h.note, 0]); }
    daw.held.clear();
  }
  function closeDaw() {
    if (daw.out) { dawOffHeld(); for (const b of M.dawAllOff()) dawSend(b); }
    daw.out = null;
  }
  // autoOff: drum hits are one-shots the Orba may never end, so they end after DAW_AUTO_OFF_MS. A Lead, Bass or
  // Chord note is held as long as the Orba holds it, and ends with the Orba's own note off.
  function dawNoteOn(key, m, autoOff = true) {
    const old = daw.held.get(key);
    if (old) { clearTimeout(old.timer); dawSend([0x80 | old.ch, old.note, 0]); }   // a hit again: the old one ends first
    const h = { ch: m[0] & 0x0f, note: m[1], timer: null };
    if (autoOff) h.timer = later(() => { if (daw.held.get(key) === h) { daw.held.delete(key); dawSend([0x80 | h.ch, h.note, 0]); } }, DAW_AUTO_OFF_MS);
    daw.held.set(key, h);
    dawSend(m);
  }
  // In the single-channel MIDI modes a note is a drum hit only while the Drum part is active. Right after a part
  // change (the Orba's Program Change, before the app has read the new part) and during a transfer hold (no part is
  // read then) the part is not known, so such a note keeps the drum hits' auto note-off; the Orba's own note-off
  // still ends it sooner.
  const PART_UNSURE_MS = 1000;
  let partChangedAt = -Infinity;
  const partUnsure = () => modeNow().midiMode !== 0 && (now() - partChangedAt < PART_UNSURE_MS || !!device?.held);
  function forward(d, pad) {
    if (!daw.out) return;
    const hi = d[0] & 0xf0, key = `${d[0] & 0x0f}:${d[1]}`;
    if (hi === 0x90 && d[2] > 0) { const m = M.dawMessage(d, pad); if (m) dawNoteOn(key, m, pad >= 0 || M.tapIsDrum(d[0] & 0x0f, modeNow()) || partUnsure()); return; }
    if (hi === 0x80 || hi === 0x90) {
      const h = daw.held.get(key);
      if (h) { clearTimeout(h.timer); daw.held.delete(key); dawSend([0x80 | h.ch, h.note, d[2] & 0x7f]); return; }
      dawSend(M.dawMessage(d, pad));
      return;
    }
    dawSend(M.dawMessage(d, -1));
  }

  // ---- incoming MIDI ------------------------------------------------------------------------------
  let learn = null;                 // { pad, all } while a pad is being learned
  const modeNow = () => ({ midiMode: device?.state?.midiMode ?? 0, drumActive: device?.state?.activePart === 3 });
  // A kit made on My drum kit sends notes 48-60 for pads 1-8 (the stock kits 36-70): the pads that were not
  // learned follow the Orba's Drum sound, so its taps still play the PC pads.
  const kitNotes = () => drumPadNotes(device?.state?.drumName, S().drumKit?.kitNames);
  const noteToPad = (note, channel = null) => M.padForNote(M.withPadNotes(map(), kitNotes()), note, channel, modeNow());
  const isOn = () => S().padsOn === true;
  function onMidi(d) {
    if (!d || d.length < 2) return;
    const st = d[0], hi = st & 0xf0, ch = st & 0x0f;
    if (!(st >= 0x80 && st < 0xf0)) return;
    if (hi === 0x90 && d[2] > 0) {
      const note = d[1], vel = d[2];
      if (learn) { learnTap(note, ch, vel); forward(d, noteToPad(note, ch)); return; }
      const pad = noteToPad(note, ch);
      if (pad >= 0 && isOn()) play(pad, vel);
      forward(d, pad);
      emit({ type: 'tap', note, ch, vel, pad });
      return;
    }
    if (hi === 0x80 || hi === 0x90) { forward(d, noteToPad(d[1], ch)); return; }
    if (hi === 0xc0) partChangedAt = now();
    forward(d, -1);
    if (!M.tapIsDrum(ch, modeNow())) return;
    if (hi === 0xd0) { press = d[1]; applyGestures(); }
    else if (hi === 0xb0 && d[1] === 74) { radiate = d[2]; applyGestures(); }
    else if (hi === 0xe0 && d.length >= 3) bend = ((d[2] << 7) | d[1]) - 8192;
  }
  const offMidi = device?.on?.('midi', d => { try { onMidi(d); } catch (e) { console.error('pads midi', e); } });
  // The Orba went away or its port is changing (any status but ready): its note-offs will not come, so the notes
  // held in the music program end now and the port stays open (as notes.js clears its own held notes).
  const offStatus = device?.on?.('status', st => { try { if (st !== 'ready' && daw.out && daw.held.size) dawOffHeld(); } catch (e) { console.error('pads status', e); } });

  // ---- learning ----------------------------------------------------------------------------------
  function learnInto(pad, note, ch) {
    // Learned on the notes the pads answer to now (a kit's notes swap too); the pads not learned are kept as stock.
    data.map = M.learnInto(M.withPadNotes(map(), kitNotes()), pad, note, ch).map((e, i) => (e.learned ? e : { ...e, note: M.FACTORY_PAD_NOTES[i] }));
    saveSoon();
  }
  function learnTap(note, ch, vel) {
    const drumCh = M.tapIsDrum(ch, modeNow());
    if (drumCh && (note === M.BUMP_NOTE || note === M.SHAKE_NOTE)) {
      say(note === M.BUMP_NOTE ? 'That was the bump. Tap one of the 8 pads.' : 'That was the shake. Tap one of the 8 pads.', 'warn');
      return;
    }
    const pad = learn.pad;
    learnInto(pad, note, ch);
    if (isOn()) play(pad, vel);
    say(`Pad ${pad + 1} now plays from ${tapWords(note, ch)}.`);
    emit({ type: 'learned', pad, note, ch });
  }

  // ---- the WAV of the last 2 minutes --------------------------------------------------------------
  async function renderWav(seconds = WAV_SECONDS) {
    const cap = capture();
    if (!cap?.buildLast) return { error: 'The note history is not running, so there is nothing to save.' };
    const built = cap.buildLast(seconds);
    if (built?.empty || !built?.bytes) return { empty: true };
    const hits = M.hitsFromSmf(built.bytes, (n, c) => noteToPad(n, c)).filter(h => pads[h.pad]?.status === 'ok');
    if (!hits.length) return { empty: true };
    const lens = pads.map(p => p.samples?.length || 0);
    const frames = M.renderFrames(hits, lens);
    if (!OfflineCtx) return { error: 'This PC cannot render sound here.' };
    const off = new OfflineCtx(1, frames, M.RATE);
    const bufs = pads.map(p => (p.status === 'ok' && p.samples?.length ? makeBuffer(off, p.samples) : null));
    const out = off.destination;   // the WAV is at full level (the PC pads volume is for listening here only)
    const t0 = hits[0].t;
    for (const h of hits) {
      const src = off.createBufferSource();
      src.buffer = bufs[h.pad];
      const g = off.createGain();
      g.gain.value = M.velocityGain(h.vel);
      src.connect(g); g.connect(out);
      src.start(h.t - t0);
    }
    const rendered = await off.startRendering();
    const x = Float32Array.from(rendered.getChannelData(0));
    const k = M.limitGain(x);
    if (k !== 1) for (let i = 0; i < x.length; i++) x[i] *= k;
    return { bytes: M.wavBytes(x, M.RATE), hits: hits.length, seconds: frames / M.RATE };
  }
  async function saveWav() {
    const r = await renderWav(WAV_SECONDS);
    if (r.error) { say(r.error, 'warn'); return null; }
    if (r.empty) { say('No PC pad hits in the last 2 minutes. Play the Orba’s Drum pads first.', 'warn'); return null; }
    const name = `Orba pads ${fileStamp(now())} (last 2 min).wav`;
    const path = await host.saveAuto({ subdir: WAV_SUBDIR, name, data: M.toBase64(r.bytes), encoding: 'base64' });
    say(`Saved ${r.hits} pad hit${r.hits === 1 ? '' : 's'} as ${name} in ${String(path || '').replace(/[\\/][^\\/]*$/, '')}`);
    return { path, name, bytes: r.bytes, hits: r.hits };
  }

  // ---- changing sounds and sets -------------------------------------------------------------------
  async function removeUnusedCopies() {
    if (!host.data?.list) return;
    let names = [];
    try { names = await host.data.list(AREA); } catch { return; }
    const ids = names.map(n => COPY_RE.exec(n)?.[1]).filter(Boolean);
    for (const id of M.unusedCopies(data, ids)) { try { await host.data.remove(AREA, copyFile(id)); } catch { /* next time */ } }
  }
  /** Give pad i of the current set a sound (a cleaned slot). */
  async function setPad(i, slot) {
    const s = currentSet();
    const c = M.cleanSlot(slot, BUILTIN_IDS);
    if (!s || !(i >= 0 && i < M.PAD_COUNT) || !c) return false;
    s.pads[i] = c;
    await writeNow();
    await loadPad(i);
    emit({ type: 'change' });
    removeUnusedCopies();
    return true;
  }
  /** A sound file's bytes -> a copied slot (kept in userData/pads; its first 20 seconds, mono 48 kHz). */
  async function copySlot(bytes, name) {
    const x = await decoded(bytes);
    if (!x.length) throw new Error('This file has no sound in it.');
    const id = M.newId();
    await host.data.write(AREA, copyFile(id), M.toBase64(M.wavBytes(x, M.RATE)));
    return { kind: 'copy', id, name: M.cleanName(name) || 'Sound' };
  }
  async function useSet(id) {
    if (!data?.sets.some(s => s.id === id)) return false;
    data.current = id;
    await writeNow();
    await loadAll();
    return true;
  }
  async function nextSet() {
    if (!data?.sets.length) return null;
    const i = data.sets.findIndex(s => s.id === data.current);
    const n = data.sets[(i + 1) % data.sets.length];
    await useSet(n.id);
    return n;
  }
  async function newSet(name) {
    if (!data) return null;
    if (data.sets.length >= M.MAX_SETS) throw new Error(`There are ${M.MAX_SETS} pad sets already. Remove one first.`);
    const cur = currentSet();
    const s = { id: M.newId(), name: M.cleanName(name) || M.freshSetName(data.sets), pads: cur ? cur.pads.map(p => (p ? { ...p } : null)) : Array(M.PAD_COUNT).fill(null) };
    data.sets.push(s);
    data.current = s.id;
    await writeNow();
    await loadAll();
    return s;
  }
  async function renameSet(id, name) {
    const s = data?.sets.find(x => x.id === id);
    const n = M.cleanName(name);
    if (!s || !n) return false;
    s.name = n;
    await writeNow();
    emit({ type: 'change' });
    return true;
  }
  async function removeSet(id) {
    if (!data || data.sets.length <= 1) return false;
    const at = data.sets.findIndex(x => x.id === id);
    if (at < 0) return false;
    data.sets.splice(at, 1);
    if (data.current === id) data.current = data.sets[Math.min(at, data.sets.length - 1)].id;
    await writeNow();
    await loadAll();
    removeUnusedCopies();
    return true;
  }
  async function resetMap() { data.map = M.defaultMap(); await writeNow(); emit({ type: 'change' }); }

  // ---- the sound list ------------------------------------------------------------------------------
  /** The rows of one source: [{ kind, name, where, ... }] and a note when it is empty or missing. */
  async function listSource(key) {
    if (key === 'builtin') return { rows: BUILTIN.map(b => ({ kind: 'builtin', id: b.id, name: b.name, where: 'Made by this app' })) };
    if (key === 'factory') {
      let r = null;
      try { r = await host.pads?.listFactory?.(); } catch { r = null; }
      if (!r || r.missing) return { rows: [], note: 'The Artiphon sound library is not on this PC, so there are no factory drums to pick. Built-in has drum sounds made by this app.' };
      const rows = r.files.map(f => ({ kind: 'factory', pool: f.pool, sub: f.sub, file: f.file, name: M.sampleLabel(f.file), where: 'Artiphon factory library' }));
      rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      return { rows, note: rows.length ? '' : 'The factory library has no drum samples.' };
    }
    if (key === 'mine') {
      let list = [];
      try { list = (await host.sounds?.list?.()) || []; } catch { list = []; }
      const rows = list.map(s => ({ kind: 'mine', id: s.id, name: M.cleanName(s.manifest?.title) || s.id.split('_')[0], where: 'My sounds' }));
      return { rows, note: rows.length ? '' : 'No sounds made in My sounds yet.' };
    }
    if (FOLDER_KEYS.has(key)) {
      let res = null;
      if (mock && key !== 'dropped') res = MOCK_LISTING[key];   // a dropped file is real, in the demo too
      else { try { res = await host.listAudio?.(key); } catch (e) { return { rows: [], note: e?.message || 'This folder could not be read.' }; } }
      const rows = (res?.files || []).map(f => ({ kind: 'file', token: f.token, name: f.name, ext: f.ext, where: f.where, seconds: f.seconds ?? null, dropped: key === 'dropped' }));
      return { rows, note: rows.length ? '' : key === 'dropped' ? 'No sound files dropped yet. Drag a sound file (WAV, MP3 and the like) from your computer onto this page.' : 'No sound files in this folder.' };
    }
    return { rows: [], note: '' };
  }
  /** A file row's bytes (from the in-app file list's token). */
  async function fileBytes(row) {
    if (mock && !row.dropped) return mockBytes(row.token);
    const r = await host.openListedAudio(row.token);
    if (r?.refused) throw new Error(r.refused.text || 'This file could not be opened.');
    if (!r?.bytes) throw new Error('This file could not be opened.');
    return r.bytes;
  }
  /** A row -> its slot (a file is copied first). */
  async function slotFor(row) {
    if (row.kind === 'builtin') return { kind: 'builtin', id: row.id, name: row.name };
    if (row.kind === 'factory') return { kind: 'factory', pool: row.pool, sub: row.sub, file: row.file, name: row.name };
    if (row.kind === 'mine') return { kind: 'mine', id: row.id, name: row.name };
    if (row.kind === 'file') return copySlot(await fileBytes(row), row.name);
    return null;
  }
  /** Hear a row once, on the PC. */
  async function hearRow(row) {
    let x = null;
    if (row.kind === 'file') x = await decoded(await fileBytes(row));
    else { const r = await samplesOf(await slotFor(row)); if (r.status !== 'ok') throw new Error(r.why || FILE_NOT_FOUND); x = r.samples; }
    const a = audio();
    if (!a || !x?.length) return false;
    return voice(makeBuffer(a, x), 100, -1);
  }

  // ---- start ------------------------------------------------------------------------------------
  const started = (async () => {
    try { await loadData(); await loadAll(); } catch (e) { console.error('pads start', e); }
    ready = true;
    try { await openDaw(); } catch (e) { console.error('pads daw', e); }
    emit({ type: 'change' });
  })();

  return {
    started,
    // the public API
    hit(pad, velocity = 100) {
      const i = Number(pad), v = Math.max(1, Math.min(127, Math.round(Number(velocity) || 100)));
      if (!(Number.isInteger(i) && i >= 0 && i < M.PAD_COUNT)) return false;
      const ok = play(i, v);
      if (daw.out) {
        const key = `pc:${i}`;
        dawNoteOn(key, [0x90 | M.DAW_CH, M.DAW_FIRST_NOTE + i, v]);
      }
      emit({ type: 'hit', pad: i, vel: v });
      return ok;
    },
    noteToPad,
    stopAll() {
      stopSound();
      if (daw.out) { dawOffHeld(); for (const b of M.dawAllOff()) dawSend(b); }
    },
    isReady: () => ready,
    // the screen's
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    pads: () => { const m = M.withPadNotes(map(), kitNotes()); return pads.map((p, i) => ({ status: p.status, why: p.why, slot: currentSet()?.pads[i] ?? null, map: m[i] })); },
    /** Pad i's sound as it plays here (48 kHz mono floats, at most 20 s; do not change it), or null. My drum kit uses it. */
    padSamples: i => (pads[i]?.status === 'ok' && pads[i].samples?.length ? pads[i].samples : null),
    sets: () => (data?.sets || []).map(s => ({ id: s.id, name: s.name, current: s.id === data.current })),
    currentSet: () => { const s = currentSet(); return s ? { id: s.id, name: s.name } : null; },
    map: () => map().map(e => ({ ...e })),
    isOn, gesturesOn, volume,
    setVolume(v) { settings.save({ padsVolume: Math.max(0, Math.min(100, Math.round(Number(v) || 0))) }); applyVolume(); },
    setGestures(on) { settings.save({ padsGestures: !!on }); applyGestures(); },
    setOn(on) { settings.save({ padsOn: !!on }); if (!on) stopSound(); emit({ type: 'change' }); },
    learn(pad, all = false) { learn = pad >= 0 && pad < M.PAD_COUNT ? { pad, all } : null; },
    learning: () => (learn ? { ...learn } : null),
    learnInto(pad, note, ch) { learnInto(pad, note, ch); emit({ type: 'change' }); },
    resetMap, setPad, slotFor, hearRow, listSource, useSet, nextSet, newSet, renameSet, removeSet,
    saveWav, renderWav,
    daw: {
      ports: dawPorts,
      setting: dawSetting,
      isOpen: () => !!daw.out,
      portName: () => daw.out?.name || null,
      async set(patch) { settings.save({ padsDaw: { ...dawSetting(), ...patch } }); await openDaw(); emit({ type: 'change' }); return !!daw.out; },
      log: () => daw.log.map(b => [...b]),
      held: () => daw.held.size,
    },
    gestureState: () => ({ bend, press, radiate }),
    voices: () => voices.length,
    flush: writeNow,
    dispose() { offMidi?.(); offStatus?.(); stopSound(); closeDaw(); clearTimeout(saveTimer); listeners.clear(); },
    _onMidi: onMidi,
  };
}

// ---- the actions and the screen state ----------------------------------------------------------------
/** The Pads screen's state (one step at a time): home, choose, list, sets, more, daw, learn. */
export function createScreen() {
  return { step: 'home', pad: 0, src: 'factory', rows: [], note: '', sel: -1, loading: false, pending: null, learnAt: 0, dawPorts: null, busy: '' };
}

export default {
  id: 'pads',
  async install(ctx) {
    const { device, actions, host, flags, store } = ctx;
    const say = (t, l) => ctx.ui?.status(t, l);
    const api = createPads({
      device, host, settings: ctx.settings, say, mock: !!flags?.mock, quiet: !!flags?.screenshot,
      capture: () => ctx.engines.capture, simPorts: flags?.mock && /-none$/.test(String(store.get().ui?.view || '')) ? 0 : 1,
      midiAccess: typeof navigator !== 'undefined' && navigator.requestMIDIAccess && !flags?.mock ? () => navigator.requestMIDIAccess({ sysex: false }) : null,
    });
    const scr = createScreen();
    api.screen = scr;
    const screenListeners = new Set();
    const paint = () => { for (const fn of [...screenListeners]) { try { fn(); } catch (e) { console.error('pads screen', e); } } };
    api.onScreen = fn => { screenListeners.add(fn); return () => screenListeners.delete(fn); };
    const go = (step, extra = {}) => { Object.assign(scr, extra, { step: STEPS.has(step) ? step : 'home' }); paint(); };
    api.go = go;

    // --mock screenshots only: --view=pads-choose, pads-list, pads-sets, pads-more, pads-daw, pads-daw-none, pads-learn,
    // and two that run a flow first: pads-use (a Downloads file onto pad 3) and pads-wav (save the last 2 minutes).
    const shot = flags?.mock ? /^pads-(choose|list|sets|more|daw|learn|use|wav)(?:-none)?$/.exec(String(store.get().ui?.view || '')) : null;
    if (shot) store.set({ ui: { ...store.get().ui, view: 'pads' } });

    const onView = () => store.get().ui?.view === 'pads';
    const at = step => s => s.ui?.view === 'pads' && scr.step === step;
    const ctl = s => s.device.status === 'ready' && s.device.mode === 'control';
    const def = d => actions.define({ group: 'Pads', external: true, ...d });

    // Taps on the choose step pick the pad; on the learn step learning is done by the engine itself.
    api.subscribe(ev => {
      if (ev.type === 'learned' && scr.step === 'learn') {
        if (scr.learnAt + 1 < M.PAD_COUNT) { scr.learnAt++; api.learn(scr.learnAt, true); paint(); }
        else { api.learn(-1); say('All 8 pads are learned.'); go('more'); }
        return;
      }
      // A screenshot run leaves the steps as they are (the simulated Orba plays by itself).
      if (ev.type === 'tap' && onView() && scr.step === 'choose' && !flags?.screenshot) {
        if (ev.pad >= 0) { openList(ev.pad); return; }
        // Only a tap from the Drum part (a Lead note is no pad tap); bump and shake are not pads.
        if (!M.tapIsDrum(ev.ch, { midiMode: device.state?.midiMode ?? 0, drumActive: device.state?.activePart === 3 }) || ev.note === M.BUMP_NOTE || ev.note === M.SHAKE_NOTE) return;
        scr.pending = { note: ev.note, ch: ev.ch };
        say(`That was ${tapWords(ev.note, ev.ch)}, which no pad has yet. Click the drawn pad it should play.`, 'warn');
        paint();
      }
    });

    async function openList(pad) {
      if (!sourcesFor(flags).some(s => s.key === scr.src)) scr.src = sourcesFor(flags)[0].key;
      go('list', { pad, sel: -1, rows: [], note: '', loading: true });
      await loadRows(scr.src);
    }
    let listSeq = 0;
    async function loadRows(key) {
      const my = ++listSeq;
      Object.assign(scr, { src: key, rows: [], note: '', sel: -1, loading: true });
      paint();
      const r = await api.listSource(key);
      if (my !== listSeq) return;
      const cur = api.pads()[scr.pad]?.slot;
      const sel = r.rows.findIndex(x => cur && x.kind === cur.kind && (x.id ?? x.file) === (cur.id ?? cur.file));
      Object.assign(scr, { rows: r.rows, note: r.note || '', sel: sel >= 0 ? sel : (r.rows.length ? 0 : -1), loading: false });
      paint();
    }
    api.loadRows = loadRows;

    // ---- the public actions (keys work on every screen) ----
    for (let i = 0; i < M.PAD_COUNT; i++) {
      def({ id: `pads.hit${i + 1}`, label: `Play PC pad ${i + 1}`, keys: [`Numpad${i + 1}`], burstMs: 25, run: () => { api.hit(i, 100); } });
    }
    def({ id: 'pads.onOff', label: 'PC pads on / off', run: () => {
      const on = !api.isOn();
      api.setOn(on);
      say(on ? 'PC pads are on: the Orba’s Drum pads play the sounds on this PC too.' : 'PC pads are off.');
      paint();
    } });
    def({ id: 'pads.stopAll', label: 'Stop the PC pads', noKey: true, run: () => { api.stopAll(); say('PC pads stopped.'); } });
    def({ id: 'pads.saveWav', label: 'Save the last 2 minutes of PC pads as a WAV', run: async () => { scr.busy = 'wav'; paint(); try { await api.saveWav(); } finally { scr.busy = ''; paint(); } } });
    def({ id: 'pads.nextSet', label: 'Next pad set', run: async () => { const n = await api.nextSet(); if (n) say(`Pad set: ${n.name}.`); paint(); } });
    def({ id: 'pads.muteOrba', label: 'Mute the Orba’s own drums', external: false, enabled: s => ctl(s) && !!ctx.engines.mix && !ctx.engines.mix.isMuted?.('drum'),
      whyNot: s => (!ctl(s) ? 'Muting the Orba’s drums needs the Orba connected with Orba Control enabled.' : ctx.engines.mix?.isMuted?.('drum') ? 'The Orba’s drums are muted already.' : null),
      run: async () => {
        const ok = await ctx.ui.confirm({ title: MUTE_TITLE, body: MUTE_BODY, confirmLabel: 'Mute Orba drums', danger: false });
        if (!ok) { say('The Orba’s drums are not muted.'); return; }
        await actions.run('mix.mute.drum', {}, { source: 'click' });
        paint();
      } });
    def({ id: 'pads.unmuteOrba', label: 'Unmute the Orba’s own drums', enabled: s => ctl(s) && !!ctx.engines.mix?.isMuted?.('drum'),
      whyNot: s => (!ctl(s) ? 'Unmuting the Orba’s drums needs the Orba connected with Orba Control enabled.' : 'The Orba’s drums are not muted.'),
      run: async () => { await actions.run('mix.unmute.drum', {}, { source: 'click' }); paint(); } });
    def({ id: 'pads.gesturesOnOff', label: 'PC pads: pad feel from the Orba on / off', run: () => {
      const on = !api.gesturesOn(); api.setGestures(on);
      say(on ? 'Pad feel from the Orba on: pressing harder swells the ringing hits, sliding out darkens them, vibrato bends the next hits.' : 'Pad feel from the Orba off: the pads play their sounds as they are.');
      paint();
    } });
    def({ id: 'pads.volumeUp', label: 'PC pads louder', burstMs: 80, run: () => { api.setVolume(api.volume() + 10); say(`PC pads volume ${api.volume()}%.`); paint(); } });
    def({ id: 'pads.volumeDown', label: 'PC pads quieter', burstMs: 80, run: () => { api.setVolume(api.volume() - 10); say(`PC pads volume ${api.volume()}%.`); paint(); } });
    def({ id: 'pads.dawOnOff', label: 'Send to a music program on / off', run: async () => {
      const cur = api.daw.setting();
      if (cur.on) { await api.daw.set({ on: false }); say('Nothing goes to a music program now.'); paint(); return; }
      const ports = await api.daw.ports();
      const port = ports.find(p => p.name === cur.port)?.name || ports[0]?.name || null;
      if (!port) { say('There is no MIDI port for a music program on this PC. On Windows, install loopMIDI and add a port first.', 'warn'); return; }
      const ok = await api.daw.set({ on: true, port });
      say(ok ? `Sending to ${port}: pads as notes 36 to 43 on channel 10, everything else as the Orba sends it.` : `${port} could not be opened.`, ok ? 'info' : 'warn');
      paint();
    } });

    // ---- the screen's actions (no keys; Esc goes back) ----
    const sdef = d => def({ noKey: true, burstMs: 150, ...d });
    sdef({ id: 'pads.change', label: 'Change a pad’s sound', enabled: at('home'), run: () => { scr.pending = null; go('choose'); say('Tap the pad you want to change, on the Orba or on the screen.'); } });
    sdef({ id: 'pads.back', label: 'Back', enabled: s => onView() && scr.step !== 'home', run: () => {
      if (scr.step === 'learn' || scr.step === 'choose') api.learn(-1);
      scr.pending = null;
      go(BACK[scr.step] || 'home');
    } });
    sdef({ id: 'pads.done', label: 'Done', enabled: s => onView() && scr.step === 'choose', run: () => { api.learn(-1); scr.pending = null; go('home'); } });
    sdef({ id: 'pads.pick', label: 'Pick a pad', burstMs: 0, enabled: s => onView(), run: ({ pad } = {}) => {
      const i = Number(pad);
      if (!(i >= 0 && i < M.PAD_COUNT)) return;
      if (scr.step === 'choose') {
        if (scr.pending) { const p = scr.pending; scr.pending = null; api.learnInto(i, p.note, p.ch); say(`Pad ${i + 1} now plays from ${tapWords(p.note, p.ch)}.`); }
        openList(i);
        return;
      }
      api.hit(i, 100);
    } });
    sdef({ id: 'pads.source', label: 'Show a list of sounds', burstMs: 0, enabled: at('list'), run: ({ key } = {}) => { if (sourcesFor(flags).some(s => s.key === key)) loadRows(key); } });
    sdef({ id: 'pads.select', label: 'Select a sound', burstMs: 0, enabled: at('list'), run: ({ index } = {}) => { const i = Number(index); if (i >= 0 && i < scr.rows.length) { scr.sel = i; paint(); } } });
    sdef({ id: 'pads.hear', label: 'Hear the selected sound', burstMs: 200, enabled: s => at('list')(s) && scr.sel >= 0, run: async () => {
      const row = scr.rows[scr.sel];
      if (!row) return;
      try { const ok = await api.hearRow(row); if (!ok && !flags?.screenshot) say('This PC cannot play sound right now.', 'warn'); } catch (e) { say(e?.message || 'This sound could not be played.', 'warn'); }
    } });
    sdef({ id: 'pads.use', label: 'Use this sound', burstMs: 400, enabled: s => at('list')(s) && scr.sel >= 0 && !scr.busy, run: async () => {
      const row = scr.rows[scr.sel], pad = scr.pad;
      if (!row) return;
      scr.busy = 'use'; paint();
      try {
        const slot = await api.slotFor(row);
        await api.setPad(pad, slot);
        say(`Pad ${pad + 1}: ${slot.name}. Tap another pad to change it, or press Done.`);
        go('choose');
      } catch (e) { say(e?.message || 'This sound could not be used.', 'warn'); } finally { scr.busy = ''; paint(); }
    } });
    sdef({ id: 'pads.sets', label: 'Pad sets', enabled: at('home'), run: () => go('sets') });
    sdef({ id: 'pads.useSet', label: 'Use a pad set', burstMs: 0, enabled: at('sets'), run: async ({ id } = {}) => { if (await api.useSet(id)) say(`Pad set: ${api.currentSet()?.name}.`); paint(); } });
    sdef({ id: 'pads.newSet', label: 'New pad set (a copy of this one)', enabled: at('sets'), run: async ({ name } = {}) => {
      try { const s = await api.newSet(name); if (s) say(`New pad set: ${s.name}. It starts as a copy of the set you had.`); } catch (e) { say(e.message, 'warn'); }
      paint();
    } });
    sdef({ id: 'pads.renameSet', label: 'Rename a pad set', enabled: at('sets'), run: async ({ id, name } = {}) => {
      if (!M.cleanName(name)) { say('Type a name first.', 'warn'); return; }
      if (await api.renameSet(id, name)) say(`Renamed to ${M.cleanName(name)}.`);
      paint();
    } });
    sdef({ id: 'pads.removeSet', label: 'Remove a pad set', external: false, enabled: s => at('sets')(s) && api.sets().length > 1, run: async ({ id } = {}) => {
      const s = api.sets().find(x => x.id === id);
      if (!s) return;
      const ok = await ctx.ui.confirm({ title: `Remove the pad set “${s.name}”?`, body: 'Its pad choices go. The sounds themselves stay where they are (sounds copied from a folder for it are deleted from the app’s own folder).', confirmLabel: 'Remove set' });
      if (!ok) { say('Kept.'); return; }
      if (await api.removeSet(id)) say(`Removed ${s.name}.`);
      paint();
    } });
    sdef({ id: 'pads.more', label: 'More PC pad settings', enabled: at('home'), run: () => go('more') });
    sdef({ id: 'pads.daw', label: 'Send to a music program', enabled: at('more'), run: async () => { scr.dawPorts = null; go('daw'); scr.dawPorts = await api.daw.ports(); paint(); } });
    sdef({ id: 'pads.dawLook', label: 'Look for music program ports again', enabled: at('daw'), run: async () => { scr.dawPorts = null; paint(); scr.dawPorts = await api.daw.ports(); paint(); } });
    sdef({ id: 'pads.dawPort', label: 'Send to this port', burstMs: 0, enabled: at('daw'), run: async ({ name } = {}) => {
      const ports = scr.dawPorts || await api.daw.ports();
      if (!ports.some(p => p.name === name)) { say('That port is not there any more. Look again.', 'warn'); return; }
      const ok = await api.daw.set({ on: true, port: name });
      say(ok ? `Sending to ${name}.` : `${name} could not be opened.`, ok ? 'info' : 'warn');
      paint();
    } });
    sdef({ id: 'pads.learnAll', label: 'Learn all 8 pads', enabled: at('more'), run: () => { scr.learnAt = 0; api.learn(0, true); go('learn'); say('Tap pad 1 on your Orba.'); } });
    sdef({ id: 'pads.learnSkip', label: 'Skip this pad', enabled: at('learn'), run: () => {
      if (scr.learnAt + 1 < M.PAD_COUNT) { scr.learnAt++; api.learn(scr.learnAt, true); say(`Tap pad ${scr.learnAt + 1} on your Orba.`); paint(); } else { api.learn(-1); go('more'); }
    } });
    sdef({ id: 'pads.resetMap', label: 'Pads back to the factory notes', enabled: at('more'), run: async () => { await api.resetMap(); say('The pads use the factory notes again (36, 38, 42, 49, 43, 45, 51, 70 on channel 10).'); paint(); } });

    // The screenshot steps (--mock only).
    if (shot) {
      api.started.then(async () => {
        if (shot[1] === 'choose') go('choose');
        else if (shot[1] === 'list') { scr.src = 'factory'; await openList(1); }
        else if (shot[1] === 'daw') { if (!/-none$/.test(shot[0])) await api.daw.set({ on: true, port: SIM_PORT }); go('daw'); scr.dawPorts = await api.daw.ports(); paint(); }
        else if (shot[1] === 'learn') { scr.learnAt = 2; go('learn'); }   // shown only: the simulated Orba's own notes are not learned
        else if (shot[1] === 'use') { await openList(2); await loadRows('downloads'); scr.sel = 1; await actions.run('pads.use', {}, { source: 'click' }); }
        else if (shot[1] === 'wav') { await new Promise(r => setTimeout(r, 3500)); await actions.run('pads.saveWav', {}, { source: 'click' }); }
        else go(shot[1]);
      });
    }
    store.subscribe?.(s => { if (s.ui?.view !== 'pads' && scr.step !== 'home') { api.learn(-1); scr.pending = null; scr.step = 'home'; } }, ['ui']);
    return api;
  },
};
