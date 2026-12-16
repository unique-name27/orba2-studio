// Practice engine: the speed trainer, the ear game, playing the Orba from the PC (8 pads), the PC arpeggiator
// and the simple beats, plus the chord names the Play screen shows (from the loaded Chord sound when the PC
// library has it). The pure parts are in ../practice-core.js.
// Notes go to the Orba only through device.sendToPart; tempo only through device.set('tempo'). Nothing else is
// written. Sending notes to the Orba over its one USB port (firmware 1.1.17) has not been checked by ear yet.
// stopAll() (called by the panic action in app.js) stops every note this engine started; the speed trainer is no
// sound, so it keeps running until its own Stop, which puts the tempo from before Start back.
import { PART_KEYS, PART_NAMES } from '../../core/registers.js';
import { drumPadNotes } from '../../core/drumkit.js';
import { rootOf } from '../../core/scales.js';
import {
  KIT_NOTES, MELODIC, pcName, padNotes, padNames, chordPads, chordSymbol, parseChordShapes, shapeKindFor,
  speedConfig, speedProblem, createSpeedTrainer, createEarGame, arpOrder, ARP_ORDERS, ARP_DIVISIONS, BEATS, beatNotes,
  createStepClock, SPEED_DEFAULTS,
} from '../practice-core.js';

export const STEPS = Object.freeze(['menu', 'speed', 'ear', 'pads', 'arp', 'beats']);
export const STEP_NAMES = Object.freeze({ menu: 'Practice', speed: 'Speed trainer', ear: 'Ear game', pads: 'Play from the PC', arp: 'Arpeggiator', beats: 'Simple beats' });
// Shift+1..8 (merged 2026-12-08): the letters S D F G Z C V B the builder chose are taken by other screens (S set list,
// D Drum kit, G Songs, V a take's notes), and the Pads screen's PC pads use Num 1-8.
export const PAD_KEYS = Object.freeze(['Shift+Digit1', 'Shift+Digit2', 'Shift+Digit3', 'Shift+Digit4', 'Shift+Digit5', 'Shift+Digit6', 'Shift+Digit7', 'Shift+Digit8']);
/** Said on every screen that sends notes (item 6 of the brief). */
export const NOT_CHECKED = 'Sending notes to the Orba has not been checked by ear on firmware 1.1.17 yet.';
const CH_TO_PART = { 0: 'lead', 15: 'chord', 8: 'bass', 9: 'drum' };   // per-part MIDI mode channels (0-based)
// How hard the PC "taps" the Orba. Its sounds follow tap strength closely (a stock Lead's loudness follows velocity at
// 206 of 255), and at 100 of 127 the PC pads sounded very quiet on the real Orba (2026-12-11), so the PC plays at full
// strength. The beats keep a softer off-beat for their swing.
export const PC_VELOCITY = 127;
export const BEAT_SOFT = 96;
const PAD_MS = { drum: 150, other: 450 };
const DEMO_GAP_MS = 300;
const TICK_MS = 250;
const PUMP_MS = 20;
const CLUSTER_MS = 90;      // one chord pad's notes arrive together
const ECHO_MS = 150;        // a note the app sent, heard back this soon, is not the user's
const ARP_START_MS = 30;    // wait for the whole chord before the first step
const TONE_MS = 1100;

/** Web Audio tones for the ear game (the PC plays them, not the Orba). */
function createTonePlayer() {
  let ac = null, master = null;
  const live = new Set();
  const audio = () => {
    if (!ac) {
      try {
        const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!AC) return null;
        ac = new AC({ latencyHint: 'interactive' });
        master = ac.createGain();
        master.gain.value = 0.35;
        master.connect(ac.destination);
      } catch { ac = null; return null; }
    }
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    return ac;
  };
  return {
    play(notes, ms = TONE_MS) {
      const a = audio();
      if (!a || !notes?.length) return false;
      const t0 = a.currentTime + 0.02, end = t0 + ms / 1000, peak = 0.6 / Math.max(1, notes.length);
      for (const n of notes) {
        const o = a.createOscillator(), g = a.createGain();
        o.type = 'triangle';
        o.frequency.value = 440 * 2 ** ((n - 69) / 12);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(peak, t0 + 0.015);
        g.gain.exponentialRampToValueAtTime(peak * 0.5, t0 + 0.3);
        g.gain.exponentialRampToValueAtTime(0.0001, end);
        o.connect(g).connect(master);
        o.start(t0);
        o.stop(end + 0.05);
        live.add(o);
        o.onended = () => live.delete(o);
      }
      return true;
    },
    stop() { for (const o of live) { try { o.stop(); } catch { /* ended */ } } live.clear(); },
  };
}

/**
 * The engine with its clock and tone player passed in, so the tests run it with a fake clock.
 * deps: { now, setInterval, clearInterval, setTimeout, clearTimeout, rng, tone: { play(notes, ms), stop() } }.
 */
export function createPractice(ctx, deps = {}) {
  const { device, store, actions, ui, host } = ctx;
  const now = deps.now || (() => performance.now());
  const every = deps.setInterval || ((fn, ms) => setInterval(fn, ms));
  const stopEvery = deps.clearInterval || (id => clearInterval(id));
  const later = deps.setTimeout || ((fn, ms) => setTimeout(fn, ms));
  const cancel = deps.clearTimeout || (id => clearTimeout(id));
  const tone = deps.tone || createTonePlayer();
  const status = (t, l = 'info', o) => ui?.status?.(t, l, o);
  const settings = () => ctx.settings?.get?.() || store.get().settings || {};
  const def = d => actions.define({ group: 'Practice', ...d });

  // ---- options (settings.practice) ------------------------------------------------------------
  const config = () => {
    const p = settings().practice || {};
    const arp = p.arp || {}, beat = p.beat || {}, ear = p.ear || {};
    return {
      speed: speedConfig(p.speed || SPEED_DEFAULTS),
      arp: { order: ARP_ORDERS.some(o => o.id === arp.order) ? arp.order : 'up', division: arp.division === 16 ? 16 : 8 },
      beat: { pattern: Number.isInteger(beat.pattern) && BEATS[beat.pattern] ? beat.pattern : 0 },
      ear: { mode: ear.mode === 'chord' ? 'chord' : 'note', part: ear.part === 'bass' ? 'bass' : 'lead' },
    };
  };
  const saveConfig = (key, patch) => {
    const p = settings().practice || {};
    const next = { ...p, [key]: { ...(p[key] || {}), ...patch } };
    if (ctx.settings?.save) ctx.settings.save({ practice: next });
    else store.set({ settings: { ...settings(), practice: next } });
  };

  // ---- the Orba: what it plays and how to reach it --------------------------------------------
  const ds = () => device.state || {};
  const ready = () => device.status === 'ready' && !device.held;
  const control = () => device.status === 'ready' && device.mode === 'control';
  const activePart = () => PART_KEYS[ds().activePart ?? 0] || 'lead';
  const orbaBpm = () => (ds().tempo || 12000) / 100;
  // A kit made on My drum kit plays its pads on notes 48-60 (the stock kits 36-70): the Drum notes follow the Orba's Drum sound.
  const drumNotes = () => drumPadNotes(ds().drumName, settings().drumKit?.kitNames);
  const music = () => ({ root: rootOf(ds().key ?? 24), scale: ds().scale ?? 0, leadAll: settings().leadAllNotes === true, tables: device.padTables || null, drumNotes: drumNotes() });
  const partFor = ch => {
    try { const p = ctx.engines?.notes?.partFor?.(ch); if (p) return p; } catch { /* the notes engine is not there */ }
    return CH_TO_PART[ch] || activePart();
  };
  const sentAt = new Map();   // "part:note" -> when this engine last sent it (echo filter)
  const send = (part, bytes, at) => {
    let ok = false;
    try { ok = device.sendToPart(part, bytes, at) !== false; } catch { ok = false; }
    if (ok && (bytes[0] & 0xf0) === 0x90) sentAt.set(`${part}:${bytes[1]}`, at ?? now());
    return ok;
  };
  const isEcho = (part, note) => { const t = sentAt.get(`${part}:${note}`); return t != null && Math.abs(now() - t) < ECHO_MS; };
  const notReadyWhy = () => (device.held ? `The Orba is busy: ${device.held}.` : 'Connect your Orba 2 first.');
  const askPanic = () => { try { device.panic?.(); } catch { /* no ports */ } };

  // ---- state for the view ---------------------------------------------------------------------
  const st = {
    step: 'menu',
    ear: { result: null, listening: false },
    arp: { running: false },
    beat: { running: false, step: -1 },
    demo: false,
    lastPad: null,
    shapes: { name: '', file: null, own: null },
  };
  let pushTimer = null;
  const snapshot = () => ({
    step: st.step,
    speed: trainer.info(),
    ear: { round: ear.round, score: ear.score(), result: st.ear.result, listening: st.ear.listening },
    arp: { running: st.arp.running, held: [...held].sort((a, b) => a - b), playing: st.arp.running && !arpClock.waiting },
    beat: { running: st.beat.running, step: st.beat.step },
    demo: st.demo,
    lastPad: st.lastPad,
    shapes: { name: st.shapes.name, own: !!st.shapes.own },
  });
  const push = () => { pushTimer = null; store.set({ practice: snapshot() }); };
  const pushSoon = () => { if (!pushTimer) pushTimer = later(push, 30); };

  // ---- chord shapes of the loaded Chord sound ---------------------------------------------------
  // The Orba reports the Chord sound's name; the PC library may have that sound (factory or Artiphon Connect's),
  // with its own chord lists. Read once per name; otherwise the lists most factory Chord sounds share are used.
  const shapeCache = new Map();   // name -> { file, own } | 'loading'
  function syncShapes() {
    const name = String(ds().chordName || '');
    const lib = store.get().library?.presets || [];
    const hit = name ? lib.find(p => p.part === 'chord' && String(p.name).toLowerCase() === name.toLowerCase()) : null;
    const cached = shapeCache.get(name);
    if (cached && cached !== 'loading') {
      if (st.shapes.name !== name || st.shapes.own !== cached.own) { st.shapes = { name, file: cached.file, own: cached.own }; pushSoon(); }
      return;
    }
    if (st.shapes.name !== name) { st.shapes = { name, file: null, own: null }; pushSoon(); }
    if (!hit || cached === 'loading' || typeof host?.readPreset !== 'function') return;
    shapeCache.set(name, 'loading');
    Promise.resolve(host.readPreset('chord', hit.fileName)).then(xml => {
      const own = parseChordShapes(xml);
      shapeCache.set(name, { file: hit.fileName, own });
      if (String(ds().chordName || '') === name) { st.shapes = { name, file: hit.fileName, own }; pushSoon(); }
    }).catch(() => shapeCache.set(name, { file: hit.fileName, own: null }));
  }
  const ownShapes = () => st.shapes.own;

  // ---- 1. Play from the PC: 8 pads ----------------------------------------------------------------
  const padTimers = new Map();   // "part:note" -> timer
  const padLabel = (part, i) => {
    if (part === 'drum') return `Drum pad ${i + 1}`;
    const m = music();
    if (part === 'chord') { const c = chordPads({ ...m, shapes: ownShapes() }); return c ? c[i].symbol : pcName(padNotes('chord', m)[i]); }
    return pcName(padNotes(part, m)[i]);
  };
  function playPad(i, part = activePart()) {
    if (!ready()) throw new Error(`${notReadyWhy()} Then the pads play its ${PART_NAMES[part] || 'active'} part.`);
    const note = padNotes(part, music())[i];
    const k = `${part}:${note}`;
    if (padTimers.has(k)) { cancel(padTimers.get(k)); send(part, [0x80, note, 0]); }
    if (!send(part, [0x90, note, PC_VELOCITY])) { padTimers.delete(k); throw new Error(notReadyWhy()); }
    // A note-off the Orba cannot take now (a file transfer holds it): ask for all notes off, which a hold keeps for its end.
    padTimers.set(k, later(() => { padTimers.delete(k); if (!send(part, [0x80, note, 0])) askPanic(); }, part === 'drum' ? PAD_MS.drum : PAD_MS.other));
    st.lastPad = { pad: i, part, at: now() };
    pushSoon();
    return note;
  }
  function stopPads() {
    for (const [k, t] of padTimers) { cancel(t); const [part, note] = k.split(':'); send(part, [0x80, Number(note), 0]); }
    padTimers.clear();
  }
  let demoTimers = [];
  function stopDemo() { for (const t of demoTimers) cancel(t); demoTimers = []; if (st.demo) { st.demo = false; pushSoon(); } }
  function padsDemo() {
    if (!ready()) throw new Error(notReadyWhy());
    stopDemo();
    const part = activePart();
    st.demo = true;
    for (let i = 0; i < 8; i++) demoTimers.push(later(() => { try { playPad(i, part); } catch { stopDemo(); } }, i * DEMO_GAP_MS));
    demoTimers.push(later(() => { demoTimers = []; st.demo = false; pushSoon(); }, 8 * DEMO_GAP_MS));
    pushSoon();
    status(`Playing the 8 ${PART_NAMES[part]} pads, one after another.`);
  }

  // ---- 2. speed trainer ---------------------------------------------------------------------------
  const trainer = createSpeedTrainer({ now, setTempo: bpm => device.set('tempo', Math.round(bpm) * 100, { journal: false }) });
  let tickTimer = null;
  const loopBars = () => {
    const lp = ctx.engines?.looper;
    const b = lp?.state?.loop?.bars ?? lp?.options?.()?.bars;
    return Number.isInteger(b) && b > 0 ? b : 4;
  };
  function endTrainer() { if (tickTimer != null) { stopEvery(tickTimer); tickTimer = null; } }
  async function speedStart() {
    if (!control()) throw new Error('The speed trainer changes your Orba’s tempo, so it needs Control on (the app able to change your Orba).');
    if (trainer.running) { status('The speed trainer is already running.'); return; }
    const cfg = config().speed;
    const p = speedProblem(cfg);
    if (p) throw new Error(p);
    const before = Math.round(orbaBpm());
    try { await trainer.start(cfg, { beforeBpm: before, loopBars: loopBars() }); }
    catch (e) { trainer.stop(); pushSoon(); throw e; }
    endTrainer();
    tickTimer = every(() => { speedTick().catch(() => {}); }, TICK_MS);
    pushSoon();
    const when = cfg.unit === 'minutes' ? `${cfg.every} minute${cfg.every === 1 ? '' : 's'}` : `${cfg.every} loop${cfg.every === 1 ? '' : 's'}`;
    status(`Speed trainer: ${cfg.start} BPM. It goes up ${cfg.step} BPM every ${when}, up to ${cfg.target}.`);
  }
  async function speedTick() {
    if (!trainer.running) return;
    let next;
    try { next = await trainer.tick(); }
    catch (e) { trainer.stop(); endTrainer(); pushSoon(); status(`The speed trainer stopped: ${e.message}`, 'error'); return; }
    if (next != null) {
      const info = trainer.info();
      status(info?.atTarget ? `Target reached: ${next} BPM. Keep playing, or press Stop.` : `Speed trainer: ${next} BPM.`);
    }
    pushSoon();
  }
  async function speedStop() {
    if (!trainer.running) { status('The speed trainer is not running.'); return false; }
    const before = trainer.stop();
    endTrainer();
    pushSoon();
    if (before == null) { status('Speed trainer stopped.'); return true; }
    if (!control()) { status(`Speed trainer stopped. The tempo could not be put back to ${before} BPM: the Orba is not in control.`, 'warn'); return true; }
    await device.set('tempo', before * 100, { journal: false });
    status(`Speed trainer stopped. Tempo back to ${before} BPM.`);
    return true;
  }

  // ---- 3. ear game --------------------------------------------------------------------------------
  const ear = createEarGame({ rng: deps.rng || Math.random });
  let cluster = null;   // { notes: [], timer }
  const earTarget = round => (round.kind === 'note' ? [round.note] : round.notes);
  function earNext() {
    stopArp({ quiet: true }); stopBeats({ quiet: true }); stopDemo(); stopPads();
    const c = config().ear;
    let round;
    if (c.mode === 'chord') {
      const pads = chordPads({ ...music(), shapes: ownShapes() });
      if (!pads) throw new Error('Find the chord works in Major and Natural Minor for now. Change the scale on the Play screen.');
      round = ear.newChord(pads);
    } else {
      round = ear.newNote(c.part, padNotes(c.part, music()));
    }
    st.ear = { result: null, listening: true };
    tone.stop();
    tone.play(earTarget(round));
    pushSoon();
    status(round.kind === 'note' ? `Listen, then find that note on the Orba’s ${PART_NAMES[round.part]} pads.` : 'Listen, then find that chord on the Orba’s Chord pads.');
    return round;
  }
  function earAgain() {
    const r = ear.round;
    if (!r) throw new Error('Press Play a note first.');
    tone.stop();
    tone.play(earTarget(r));
  }
  function earAnswer(played) {
    const res = ear.answer(played);
    if (!res) return null;
    const r = res.round;
    const want = r.kind === 'note' ? pcName(r.note) : r.symbol;
    const got = r.kind === 'note' ? pcName(played[0]) : (chordSymbol(played) || played.map(pcName).join(' '));
    const text = res.right ? `Right! It was ${want}, pad ${r.pad + 1}.` : `Not quite: you played ${got}. It was ${want}, pad ${r.pad + 1}.`;
    st.ear = { result: { right: res.right, text }, listening: false };
    try { ctx.engines?.earcons?.play?.(res.right ? 'ok' : 'refused'); } catch { /* no earcons */ }
    pushSoon();
    status(text);
    return res;
  }
  function earReset() { ear.reset(); st.ear = { result: null, listening: false }; tone.stop(); pushSoon(); status('Ear game score back to 0.'); }

  // ---- 4. arpeggiator -----------------------------------------------------------------------------
  const held = new Set();   // Chord pad notes the Orba reports as held
  let seq = [];
  const rebuildSeq = () => { seq = arpOrder([...held], config().arp.order); };
  const arpClock = createStepClock({
    now, send, bpm: orbaBpm, part: 'lead', later,
    division: () => config().arp.division,
    next: i => (st.arp.running && seq.length ? [{ note: Math.min(127, seq[i % seq.length] + 12), vel: PC_VELOCITY }] : null),
  });
  function arpStart() {
    if (!ready()) throw new Error(`${notReadyWhy()} Then hold a chord on its Chord pads.`);
    st.arp.running = true;
    arpClock.reset();
    rebuildSeq();
    if (held.size) arpClock.kick(0);
    ensurePump();
    pushSoon();
    status('Arpeggiator on: hold a chord on the Orba’s Chord pads, and the app plays it on Lead.');
  }
  function stopArp({ quiet = false } = {}) {
    const was = st.arp.running;
    st.arp.running = false;
    arpClock.stop();
    if (was) { pushSoon(); if (!quiet) status('Arpeggiator off.'); }
    return was;
  }

  // ---- 5. simple beats ----------------------------------------------------------------------------
  const beatClock = createStepClock({
    now, send, bpm: orbaBpm, part: 'drum', later,
    division: () => 8, gate: () => 60,
    next: i => (st.beat.running ? beatNotes(BEATS[config().beat.pattern], i, drumNotes()).map(note => ({ note, vel: i % 2 === 0 ? PC_VELOCITY : BEAT_SOFT })) : null),
  });
  function beatStart() {
    if (!ready()) throw new Error(notReadyWhy());
    st.beat.running = true;
    st.beat.step = -1;
    beatClock.reset();
    beatClock.kick(0);
    ensurePump();
    pushSoon();
    status(`Beat on: ${BEATS[config().beat.pattern].label} at ${Math.round(orbaBpm())} BPM on the Drum part.`);
  }
  function stopBeats({ quiet = false } = {}) {
    const was = st.beat.running;
    st.beat.running = false; st.beat.step = -1;
    beatClock.stop();
    if (was) { pushSoon(); if (!quiet) status('Beat off.'); }
    return was;
  }

  // One pump for both clocks, only while one of them runs.
  let pumpTimer = null;
  function pump() {
    if (st.arp.running) {
      arpClock.pump();
      if (arpClock.failed) { st.arp.running = false; status(`The arpeggiator stopped. ${notReadyWhy()}`, 'warn'); pushSoon(); }
    }
    if (st.beat.running) {
      const before = beatClock.step;
      beatClock.pump();
      if (beatClock.failed) { st.beat.running = false; status(`The beat stopped. ${notReadyWhy()}`, 'warn'); }
      if (beatClock.step !== before) st.beat.step = (beatClock.step - 1) % 8;
      pushSoon();
    }
    if (!st.arp.running && !st.beat.running && pumpTimer != null) { stopEvery(pumpTimer); pumpTimer = null; }
  }
  function ensurePump() { if (pumpTimer == null) pumpTimer = every(pump, PUMP_MS); pump(); }

  // ---- what the Orba plays: chord held (arpeggiator), answers (ear game) ----------------------------
  device.on('midi', d => {
    if (!d || !d.length || d[0] >= 0xf0) return;
    const type = d[0] & 0xf0, ch = d[0] & 0x0f;
    const part = partFor(ch);
    const on = type === 0x90 && d[2] > 0, off = type === 0x80 || (type === 0x90 && d[2] === 0);
    if (type === 0xb0 && (d[1] === 123 || d[1] === 120) && part === 'chord') { held.clear(); rebuildSeq(); pushSoon(); return; }
    if (!on && !off) return;
    const note = d[1];
    if (part === 'chord') {
      if (on) held.add(note); else held.delete(note);
      rebuildSeq();
      if (on && st.arp.running && arpClock.waiting) { arpClock.kick(ARP_START_MS); ensurePump(); }
      pushSoon();
    }
    if (!on || !st.ear.listening || isEcho(part, note)) return;
    const r = ear.round;
    if (!r || r.answered) return;
    if (r.kind === 'note' && part === r.part) earAnswer([note]);
    else if (r.kind === 'chord' && part === 'chord') {
      if (!cluster) cluster = { notes: [], timer: later(() => { const c = cluster; cluster = null; if (c) earAnswer(c.notes); }, CLUSTER_MS) };
      cluster.notes.push(note);
    }
  });
  device.on('status', s => {
    if (s === 'ready') { syncShapes(); return; }
    held.clear(); rebuildSeq();
    const hadArp = stopArp({ quiet: true });
    const hadBeat = stopBeats({ quiet: true });
    const had = hadArp || hadBeat;
    stopDemo(); stopPads();
    if (trainer.running) {
      trainer.stop(); endTrainer();
      status('The speed trainer stopped: the Orba is not connected, so the tempo was not put back.', 'warn');
    } else if (had) status('Practice stopped: the Orba is not connected.', 'warn');
    pushSoon();
  });
  device.on('change', id => { if (id === 'chordName') syncShapes(); });
  device.on('synced', () => syncShapes());
  store.subscribe?.(() => syncShapes(), ['library']);

  // ---- panic --------------------------------------------------------------------------------------
  /** Stop every note this engine started (pads, demo, arpeggiator, beats) and the ear game's tone. Not the speed trainer. */
  function stopAll() {
    stopDemo(); stopPads();
    stopArp({ quiet: true }); stopBeats({ quiet: true });
    tone.stop();
    if (cluster) { cancel(cluster.timer); cluster = null; }
    pushSoon();
  }

  // ---- steps (the screen's one step at a time) -----------------------------------------------------
  function go(step) {
    if (!STEPS.includes(step)) throw new Error(`No such practice step: ${step}.`);
    st.step = step;
    if (step !== 'ear' && st.ear.listening) st.ear = { ...st.ear, listening: false };
    push();
    if (ctx.showView && store.get().ui?.view !== 'practice') ctx.showView('practice');
  }

  // ---- actions --------------------------------------------------------------------------------------
  const readyS = s => s.device?.status === 'ready' && !device.held;
  const controlS = s => s.device?.status === 'ready' && s.device?.mode === 'control';
  for (const step of STEPS) {
    def({ id: `practice.go.${step}`, label: step === 'menu' ? 'Practice: all choices' : `Practice: ${STEP_NAMES[step]}`, burstMs: 150, run: () => go(step) });
  }
  PAD_KEYS.forEach((key, i) => def({
    id: `practice.pad${i + 1}`, label: `Play pad ${i + 1} on the Orba`, keys: [key], external: true, burstMs: 60,
    enabled: readyS, whyNot: () => `${notReadyWhy()} Then pad ${i + 1} plays its active part.`,
    run: () => { playPad(i); },
  }));
  def({ id: 'practice.padsDemo', label: 'Play all 8 pads', external: true, burstMs: 500, enabled: readyS, whyNot: notReadyWhy, run: () => padsDemo() });
  def({ id: 'practice.speedStart', label: 'Start the speed trainer', external: true, burstMs: 500, enabled: s => controlS(s) && !trainer.running,
    whyNot: () => (trainer.running ? 'The speed trainer is already running.' : 'The speed trainer changes your Orba’s tempo, so it needs Control on (the app able to change your Orba).'), run: () => speedStart() });
  def({ id: 'practice.speedStop', label: 'Stop the speed trainer (tempo back)', external: true, burstMs: 300, run: () => speedStop() });
  def({ id: 'practice.speedSet', label: 'Speed trainer setting', noKey: true, burstMs: 0, run: (args = {}) => {
    const cur = config().speed;
    const patch = {};
    for (const k of ['start', 'target', 'step', 'every']) if (args[k] != null) patch[k] = args[k];
    if (args.unit != null) { patch.unit = args.unit === 'minutes' ? 'minutes' : 'loops'; if (patch.unit !== cur.unit && args.every == null) patch.every = patch.unit === 'minutes' ? 1 : 2; }
    saveConfig('speed', speedConfig({ ...cur, ...patch }));
    pushSoon();
  } });
  def({ id: 'practice.earNext', label: 'Ear game: play a new note or chord', external: true, burstMs: 400, run: () => { earNext(); } });
  def({ id: 'practice.earAgain', label: 'Ear game: hear it again', external: true, burstMs: 400, run: () => earAgain() });
  def({ id: 'practice.earReset', label: 'Ear game: score back to 0', burstMs: 300, run: () => earReset() });
  def({ id: 'practice.earSet', label: 'Ear game setting', noKey: true, burstMs: 0, run: ({ mode, part } = {}) => {
    const patch = {};
    if (mode != null) patch.mode = mode === 'chord' ? 'chord' : 'note';
    if (part != null) patch.part = part === 'bass' ? 'bass' : 'lead';
    saveConfig('ear', patch);
    st.ear = { result: null, listening: false };
    pushSoon();
  } });
  def({ id: 'practice.arpStart', label: 'Start the arpeggiator', external: true, burstMs: 300, enabled: readyS, whyNot: notReadyWhy, run: () => arpStart() });
  def({ id: 'practice.arpStop', label: 'Stop the arpeggiator', external: true, burstMs: 0, run: () => { if (!stopArp()) status('The arpeggiator is not running.'); } });
  def({ id: 'practice.arpSet', label: 'Arpeggiator setting', noKey: true, burstMs: 0, run: ({ order, division } = {}) => {
    const patch = {};
    if (order != null && ARP_ORDERS.some(o => o.id === order)) patch.order = order;
    if (division != null && ARP_DIVISIONS.some(o => o.id === Number(division))) patch.division = Number(division);
    saveConfig('arp', patch);
    rebuildSeq();
    pushSoon();
  } });
  def({ id: 'practice.beatStart', label: 'Start the beat', external: true, burstMs: 300, enabled: readyS, whyNot: notReadyWhy, run: () => beatStart() });
  def({ id: 'practice.beatStop', label: 'Stop the beat', external: true, burstMs: 0, run: () => { if (!stopBeats()) status('No beat is playing.'); } });
  def({ id: 'practice.beatSet', label: 'Beat pattern', noKey: true, burstMs: 0, run: ({ pattern } = {}) => {
    const i = Number(pattern);
    if (!Number.isInteger(i) || !BEATS[i]) throw new Error('No such beat.');
    saveConfig('beat', { pattern: i });
    pushSoon();
  } });
  def({ id: 'practice.stopAll', label: 'Stop everything in Practice', external: true, burstMs: 300, run: async () => {
    stopAll();
    if (trainer.running) await speedStop(); else status('Practice: everything stopped.');
  } });

  // ---- simulated runs only: open a step (and start it) for screenshots (--practice=<step>[-run]) -----
  const shot = ctx.flags?.mock ? String(ctx.flags.practice || '') : '';
  if (shot) {
    const [step, mode] = shot.split('-');
    if (STEPS.includes(step)) st.step = step;
    if (mode === 'run') {
      const startSoon = () => {
        if (device.status !== 'ready' || device.mode !== 'control') return false;
        try {
          if (step === 'speed') speedStart().catch(() => {});
          if (step === 'arp') { for (const n of [48, 55, 60, 64]) held.add(n); rebuildSeq(); arpStart(); }
          if (step === 'beats') beatStart();
          if (step === 'ear') { earNext(); earAnswer([ear.round.note + 12]); }
          if (step === 'pads') { st.lastPad = { pad: 2, part: activePart(), at: now() }; }
        } catch (e) { console.error('practice shot', e); }
        return true;
      };
      const off = store.subscribe(() => { if (startSoon()) off(); }, ['device']);
    }
  }
  push();
  syncShapes();

  /** Why a file transfer must wait now (plain words), or null: this engine is sending notes to the Orba. */
  function busyWhy() {
    if (st.beat.running) return 'Practice is playing a beat on the Orba. Stop the beat first.';
    if (st.arp.running) return 'The Practice arpeggiator is on. Turn it off first.';
    if (st.demo || padTimers.size) return 'Practice pads are still sounding on the Orba. Wait a moment.';
    return null;
  }

  return {
    go, stopAll, config, snapshot, busyWhy,
    playPad, padsDemo, padLabel,
    speedStart, speedStop, speedTick,
    earNext, earAgain, earReset, earAnswer,
    arpStart, stopArp, beatStart, stopBeats,
    pump, syncShapes,
    /** What the Play screen shows: padNames() for the key and scale the Orba reports, plus where the chords come from. */
    padNames() {
      const m = music();
      return { ...padNames({ ...m, shapes: ownShapes() }), scale: m.scale, root: m.root, shapesFrom: ownShapes() ? 'sound' : 'common', soundName: st.shapes.name, knownKind: shapeKindFor(m.scale) };
    },
    activePart, ready, control, loopBars, orbaBpm,
    get held() { return [...held].sort((a, b) => a - b); },
    KIT_NOTES, MELODIC,
  };
}

export default {
  id: 'practice',
  // host.timers (the web version): a worker's timers, which a browser does not slow while the tab is hidden.
  async install(ctx) { const t = ctx.host?.timers; return createPractice(ctx, t ? { setInterval: t.setInterval, clearInterval: t.clearInterval, setTimeout: t.setTimeout, clearTimeout: t.clearTimeout } : {}); },
};
