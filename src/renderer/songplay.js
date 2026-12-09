// The Songs screen's note player (no DOM, so the tests drive it with a fake clock and a fake output).
//
// createNotePlayer plays lanes of notes: a song's four loops (each loops by its own length until Stop) or the
// tracks of a MIDI file (once). It knows nothing of the Orba: `out` sends. Two kinds of output:
//  - ahead (the Orba): every event goes out up to LOOKAHEAD_MS early with its own timestamp, as the note history's
//    replay does (engines/capture.js). Stop sends a note-off for every note it started (timed after that note's
//    own start, so an off never overtakes an on still waiting in Web MIDI), then once more after the lookahead.
//  - on time (the PC pad sounds): every event is handed over at its own time (a timer per event); Stop clears them.
// It never sends anything but note-on and note-off; nothing here can reach a file, a register or a sound select.
import { readSmf, notesOf } from '../core/smf.js';

export const LOOKAHEAD_MS = 100;
export const PUMP_MS = 25;
export const START_IN_MS = 80;
export const MAX_MIDI_BYTES = 2 * 1024 * 1024;
export const MAX_MIDI_NOTES = 50000;
export const MAX_MIDI_MS = 30 * 60 * 1000;
/** The Orba's parts, as the player's targets. */
export const TARGET_PARTS = Object.freeze(['drum', 'bass', 'chord', 'lead']);
/** Wire channel (0-15) -> the Orba part it is by default (channels 10, 9, 16 and 1). */
export const CHANNEL_PART = Object.freeze({ 9: 'drum', 8: 'bass', 15: 'chord', 0: 'lead' });
const BY_ORDER = ['lead', 'chord', 'bass'];

/**
 * lanes: [{ id, target, notes: [{ start, end, note, velocity }] (ticks, sorted by start), lenTicks }]
 * opts: { msPerTick, loop (each lane repeats every lenTicks), mode: 'ahead' | 'onTime',
 *         out: { on(target, note, velocity, atMs) -> bool, off(target, note, atMs) -> bool },
 *         now, setInterval, clearInterval, setTimeout, clearTimeout, onEnd(reason), lookaheadMs, startInMs }
 * on/off return false when the output cannot take it (the Orba went away or is busy): the player stops.
 * -> { start(), stop(reason) -> bool, playing(), held() -> number of notes sounding, sent() }
 */
export function createNotePlayer({ lanes = [], msPerTick, loop = false, mode = 'ahead', out, now = () => performance.now(),
  setInterval: setIv = (f, ms) => setInterval(f, ms), clearInterval: clearIv = id => clearInterval(id),
  setTimeout: setTo = (f, ms) => setTimeout(f, ms), clearTimeout: clearTo = id => clearTimeout(id),
  onEnd = () => {}, lookaheadMs = LOOKAHEAD_MS, startInMs = START_IN_MS } = {}) {
  if (!(msPerTick > 0)) throw new Error('the player needs a tempo');
  const ahead = mode !== 'onTime';
  const horizonMs = lookaheadMs;   // on time too: the events of the next lookahead get their own timers
  const ls = lanes.filter(l => l && Array.isArray(l.notes) && l.notes.length && l.target).map(l => ({
    id: l.id, target: l.target, notes: l.notes, lenMs: Math.max(1, (l.lenTicks || 0) * msPerTick),
    pending: [], pass: 0, // events made but not sent yet: { at, on, note, velocity }
  }));
  let endMs = 0;
  for (const l of ls) for (const n of l.notes) endMs = Math.max(endMs, n.end * msPerTick);
  let t0 = 0, timer = null, running = false, sentCount = 0;
  const heldNotes = new Map();   // `${target}:${note}` -> { target, note, count, lastOnAt }
  const timers = new Set();

  const makePass = (l, k) => {
    const base = t0 + k * l.lenMs;
    for (const n of l.notes) {
      l.pending.push({ at: base + n.start * msPerTick, on: true, note: n.note, velocity: n.velocity });
      l.pending.push({ at: base + Math.max(n.start + 1, n.end) * msPerTick, on: false, note: n.note });
    }
    l.pending.sort((a, b) => a.at - b.at || Number(a.on) - Number(b.on));   // offs before ons at the same moment
  };
  const keyOf = (target, note) => `${target}:${note}`;
  function deliver(target, ev, at) {
    const ok = ev.on ? out.on(target, ev.note, ev.velocity, at) : out.off(target, ev.note, at);
    if (ok === false) return false;
    sentCount++;
    const k = keyOf(target, ev.note);
    const h = heldNotes.get(k);
    if (ev.on) heldNotes.set(k, { target, note: ev.note, count: (h?.count || 0) + 1, lastOnAt: at });
    else if (h) { if (h.count > 1) h.count -= 1; else heldNotes.delete(k); }
    return true;
  }
  function pump() {
    if (!running) return;
    const t = now(), horizon = t + horizonMs;
    for (const l of ls) {
      if (loop) { while (t0 + l.pass * l.lenMs <= horizon) makePass(l, l.pass++); }
      else if (l.pass === 0) makePass(l, l.pass++);
      while (l.pending.length && l.pending[0].at <= horizon) {
        const ev = l.pending.shift();
        if (ahead) {
          if (!deliver(l.target, ev, Math.max(t, ev.at))) { finish('The notes could not be sent, so it stopped.', true); return; }
        } else {
          const id = setTo(() => {
            timers.delete(id);
            if (!running) return;
            if (!deliver(l.target, ev, now())) finish('The notes could not be played, so it stopped.', true);
          }, Math.max(0, ev.at - t));
          timers.add(id);
        }
      }
    }
    if (!loop && t >= t0 + endMs + lookaheadMs && ls.every(l => !l.pending.length) && !timers.size) finish('It finished.', false);
  }
  function silence(at) {
    for (const h of [...heldNotes.values()]) {
      for (let i = 0; i < h.count; i++) { try { out.off(h.target, h.note, Math.max(at, (h.lastOnAt ?? at) + 1)); } catch { /* best effort */ } }
    }
  }
  function finish(reason, stopped) {
    if (!running) return false;
    running = false;
    if (timer != null) { clearIv(timer); timer = null; }
    for (const id of timers) clearTo(id);
    timers.clear();
    const t = now();
    // Every note it started gets its off, timed after its own on (an on can still wait in Web MIDI).
    const left = [...heldNotes.values()].map(h => ({ ...h }));
    silence(t);
    heldNotes.clear();
    if (ahead && left.length) {
      // Once more after the lookahead, as the note history's replay does.
      setTo(() => { for (const h of left) { try { out.off(h.target, h.note, now()); } catch { /* best effort */ } } }, lookaheadMs + 50);
    }
    try { onEnd(reason, { stopped }); } catch { /* the caller's words only */ }
    return true;
  }
  return {
    start() {
      if (running || !ls.length) return false;
      running = true;
      t0 = now() + startInMs;
      timer = setIv(pump, PUMP_MS);
      pump();
      return true;
    },
    stop(reason = 'Stopped.') { return finish(reason, true); },
    playing: () => running,
    held: () => [...heldNotes.values()].reduce((n, h) => n + h.count, 0),
    sent: () => sentCount,
    lengthMs: () => (loop ? Infinity : endMs),
  };
}

// ---- MIDI files ---------------------------------------------------------------------------------------
/**
 * Read a MIDI file for playing: -> { ok, problem } or { ok: true, ppq, tempoBpm, lanes: [{ id, track, channel,
 * name, notes, count }], notes, lengthTicks }. One lane per track and channel that holds notes. Never throws.
 * Only the file's first tempo is used (a file that changes tempo plays at its first one).
 */
export function readMidiForPlay(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : null;
  if (!b || b.length < 14) return { ok: false, problem: 'This file is too small to be a MIDI file.' };
  if (b.length > MAX_MIDI_BYTES) return { ok: false, problem: 'This MIDI file is larger than 2 MB, so it is not played here.' };
  let smf;
  try { smf = readSmf(b); } catch { return { ok: false, problem: 'This file could not be read as a MIDI file.' }; }
  if (!smf.ppq) return { ok: false, problem: 'This MIDI file has no timing, so it cannot be played.' };
  const lanes = [];
  let total = 0, lengthTicks = 0;
  smf.tracks.forEach((tr, ti) => {
    const byCh = new Map();
    for (const n of notesOf(tr)) {
      if (!byCh.has(n.channel)) byCh.set(n.channel, []);
      byCh.get(n.channel).push({ start: n.start, end: Math.max(n.end, n.start + 1), note: n.note, velocity: Math.max(1, Math.min(127, n.velocity)) });
    }
    for (const [ch, notes] of [...byCh.entries()].sort((a, b) => a[0] - b[0])) {
      notes.sort((a, b) => a.start - b.start || a.note - b.note);
      total += notes.length;
      for (const n of notes) lengthTicks = Math.max(lengthTicks, n.end);
      lanes.push({ id: `${ti}:${ch}`, track: ti, channel: ch, name: cleanName(tr.name) || `Track ${ti + 1}`, notes, count: notes.length });
    }
  });
  if (!lanes.length) return { ok: false, problem: 'This MIDI file has no notes.' };
  if (total > MAX_MIDI_NOTES) return { ok: false, problem: `This MIDI file has more than ${MAX_MIDI_NOTES} notes, so it is not played here.` };
  const tempoBpm = Number(smf.tempoBpm) > 0 ? smf.tempoBpm : 120;
  if (lengthTicks * msPerTickOf(tempoBpm, smf.ppq) > MAX_MIDI_MS) return { ok: false, problem: 'This MIDI file is longer than 30 minutes, so it is not played here.' };
  return { ok: true, ppq: smf.ppq, tempoBpm, lanes, notes: total, lengthTicks };
}
const cleanName = s => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 40);
export const msPerTickOf = (bpm, ppq) => 60000 / (Math.max(1, Number(bpm) || 120) * Math.max(1, ppq || 480));

/**
 * The part each lane plays on by default: channel 10 -> Drum, 9 -> Bass, 16 -> Chord, 1 -> Lead; every other lane
 * by its order: Lead, Chord, Bass (the parts not used yet first). -> Map(lane id -> part).
 */
export function defaultRouting(lanes) {
  const out = new Map();
  const used = new Set();
  for (const l of lanes) if (CHANNEL_PART[l.channel]) { out.set(l.id, CHANNEL_PART[l.channel]); used.add(CHANNEL_PART[l.channel]); }
  const order = [...BY_ORDER.filter(p => !used.has(p)), ...BY_ORDER];
  let k = 0;
  for (const l of lanes) if (!out.has(l.id)) out.set(l.id, order[k++ % order.length]);
  return out;
}

/** A MIDI file's lanes as player lanes: routing Map(lane id -> part | 'off'). */
export const midiPlayerLanes = (file, routing) => (file?.lanes || [])
  .filter(l => TARGET_PARTS.includes(routing.get(l.id)))
  .map(l => ({ id: l.id, target: routing.get(l.id), notes: l.notes, lenTicks: 0, channel: l.channel }));
