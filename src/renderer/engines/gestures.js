// Gestures as hands-free buttons: a Bump (note 39) or a Shake (note 69, or CC2, on the Drum part) can run one
// chosen action. Off by default (settings.gestures). Only four actions can be chosen, all of them safe from
// outside the app window: Next in set list, Next scene, Start timed record and Play / Pause.
//
// Guards, in this order: one press per gesture (a gesture must be quiet for 1.5 s before it counts again, so a
// long shake is one press), at least 1.5 s between any two gesture presses, never an action that asks first or
// is app-window-only (the registry refuses those for source 'midi' too), never while a confirm dialog is open.
// This file only listens to the Orba's MIDI; it never sends anything to the device.
import { hasModal } from '../escape.js';
import { DEFAULT_TABLES, DRUM_ALT, BUMP_NOTE, SHAKE_NOTE, CH_TO_PART } from './notes.js';

export const GESTURE_GAP_MS = 1500;
export const SHAKE_CC = 2;
export const SHAKE_CC_MIN = 64;     // a CC2 value from here up counts as a shake
export const GESTURE_OFF = 'off';
export const GESTURE_KINDS = Object.freeze([
  { id: 'bump', label: 'Bump', how: 'Give the Orba a firm knock. It sends note 39 (and plays its clap).' },
  { id: 'shake', label: 'Shake', how: 'On the Drum part, hold pad 8 and shake the Orba. It sends note 69 and CC2.' },
]);
export const GESTURE_ACTIONS = Object.freeze([
  { id: 'scenes.setlistNext', label: 'Next in set list' },
  { id: 'scene.next', label: 'Next scene' },
  { id: 'looper.timedRecord', label: 'Start timed record' },
  { id: 'transport.playPause', label: 'Play / Pause' },
]);
const ALLOWED = new Set(GESTURE_ACTIONS.map(a => a.id));
const KIND_IDS = new Set(GESTURE_KINDS.map(g => g.id));
export const gestureLabel = id => GESTURE_KINDS.find(g => g.id === id)?.label || id;
export const gestureActionLabel = id => (id === GESTURE_OFF ? 'Off' : GESTURE_ACTIONS.find(a => a.id === id)?.label || id);

/** settings.gestures as { bump, shake }: each one of the four allowed action ids or 'off'. Anything else is off. */
export function cleanGestureMap(raw) {
  const out = {};
  for (const g of GESTURE_KINDS) { const v = raw?.[g.id]; out[g.id] = typeof v === 'string' && ALLOWED.has(v) ? v : GESTURE_OFF; }
  return out;
}

/** Drum pad notes (factory kits and the app's own table) and, for the other parts, the notes their pads play. */
const DRUM_PADS = [...new Set([...DEFAULT_TABLES.drum, 36, 38, 42, 49, 43, 45, 51, 70, ...Object.keys(DRUM_ALT).map(Number)])];

/**
 * Which gesture a MIDI message is: 'bump', 'shake' or null. partFor(ch) -> 'lead' | 'chord' | 'bass' | 'drum';
 * padNotes(part) -> the notes that part's pads play (a pad note is a pad, never a gesture).
 */
export function gestureOf(d, { partFor = ch => CH_TO_PART[ch] || 'lead', padNotes = p => (p === 'drum' ? DRUM_PADS : DEFAULT_TABLES[p] || []) } = {}) {
  if (!d || d.length < 3 || d[0] >= 0xf0) return null;
  const type = d[0] & 0xf0, ch = d[0] & 0x0f;
  if (type === 0x90 && d[2] > 0) {
    const part = partFor(ch);
    if (d[1] === BUMP_NOTE && !padNotes(part).includes(BUMP_NOTE)) return 'bump';
    if (d[1] === SHAKE_NOTE && part === 'drum' && !padNotes('drum').includes(SHAKE_NOTE)) return 'shake';
    return null;
  }
  if (type === 0xb0 && d[1] === SHAKE_CC && d[2] >= SHAKE_CC_MIN && partFor(ch) === 'drum') return 'shake';
  return null;
}

/**
 * The guard between a gesture and its action. feed(kind, actionId, { now, modal, def }) ->
 * { run: actionId } or { ignore: 'off' | 'repeat' | 'gap' | 'not-allowed' | 'danger' | 'modal' }.
 * repeat: the same gesture came again within the gap (it must be quiet for the gap first). gap: another gesture
 * ran less than the gap ago. Every press that gets past those two starts the gap, refused or not.
 */
export function createGestureGate({ gapMs = GESTURE_GAP_MS } = {}) {
  const gap = Math.max(GESTURE_GAP_MS, Number(gapMs) || 0);
  const lastEvent = {};
  let lastPress = -Infinity;
  return {
    gapMs: gap,
    feed(kind, action, { now, modal = false, def = null } = {}) {
      if (!KIND_IDS.has(kind)) return { ignore: 'off' };
      const quiet = now - (lastEvent[kind] ?? -Infinity) >= gap;
      lastEvent[kind] = now;
      if (!action || action === GESTURE_OFF) return { ignore: 'off' };
      if (!quiet) return { ignore: 'repeat' };
      if (now - lastPress < gap) return { ignore: 'gap' };
      lastPress = now;
      if (!ALLOWED.has(action) || !def) return { ignore: 'not-allowed' };
      if (def.danger || def.external === false) return { ignore: 'danger' };
      if (modal) return { ignore: 'modal' };
      return { run: action };
    },
  };
}

export default {
  id: 'gestures',
  async install(ctx) {
    const { device, actions, ui } = ctx;
    const gate = createGestureGate();
    const map = () => cleanGestureMap(ctx.settings?.get?.().gestures);
    const notes = () => ctx.engines?.notes || null;
    const partFor = ch => notes()?.partFor?.(ch) ?? (CH_TO_PART[ch] || 'lead');
    const padNotes = part => (part === 'drum' ? DRUM_PADS : (notes()?.tables?.()?.[part] || DEFAULT_TABLES[part] || []));
    const modalOpen = () => hasModal() || !!ui?.confirmOpen?.();

    /** A gesture arrived: run its action through the registry (source 'midi'), or say why not. */
    function onGesture(kind, now = performance.now()) {
      const action = map()[kind];
      const r = gate.feed(kind, action, { now, modal: modalOpen(), def: action && action !== GESTURE_OFF ? actions.get(action) : null });
      const g = gestureLabel(kind);
      if (r.run) {
        ui.status(`${g}: ${gestureActionLabel(r.run)}…`);
        actions.run(r.run, {}, { source: 'midi' });
      } else if (r.ignore === 'modal') ui.status(`${g} was ignored: a question is open on the screen. Answer it first.`, 'warn');
      else if (r.ignore === 'danger' || r.ignore === 'not-allowed') ui.status(`${g} was ignored: “${gestureActionLabel(action)}” cannot be run by a gesture.`, 'warn');
      return r;
    }
    device?.on?.('midi', d => {
      const m = map();
      if (m.bump === GESTURE_OFF && m.shake === GESTURE_OFF) return;
      const kind = gestureOf(d, { partFor, padNotes });
      if (kind) onGesture(kind);
    });

    function set(gesture, action) {
      if (!KIND_IDS.has(gesture)) throw new Error('Say which gesture: Bump or Shake.');
      const a = action === GESTURE_OFF ? GESTURE_OFF : ALLOWED.has(action) ? action : null;
      if (!a) throw new Error('A gesture can only run Next in set list, Next scene, Start timed record or Play / Pause.');
      ctx.settings.save({ gestures: { ...map(), [gesture]: a } });
      const g = gestureLabel(gesture);
      ui.status(a === GESTURE_OFF ? `${g} does nothing now.` : `${g} now runs “${gestureActionLabel(a)}”, at most once every ${GESTURE_GAP_MS / 1000} seconds. Not tried on a real Orba yet.`);
      return true;
    }
    // Turning a gesture on makes the Orba press a button by itself: only from the app window (like global
    // hotkeys). Turning them off stays open to every source.
    actions.define({ id: 'gestures.set', group: 'Gestures', label: 'Choose what a gesture does', noKey: true, external: false,
      run: ({ gesture, action } = {}) => set(gesture, action) });
    actions.define({ id: 'gestures.off', group: 'Gestures', label: 'Turn gesture buttons off', run: () => {
      ctx.settings.save({ gestures: { bump: GESTURE_OFF, shake: GESTURE_OFF } });
      ui.status('Bump and Shake do nothing now.');
      return true;
    } });

    return { map, onGesture, gapMs: gate.gapMs };
  },
};
