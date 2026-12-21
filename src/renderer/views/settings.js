// Settings screen: appearance, feedback (app sounds + speech), input (repeat-press guard + the
// keyboard map), the Orba's own device settings (Advanced), the safety baseline and the library.
//
// installSettings(ctx) is called once at startup by the earcons engine, so every control on this
// screen is an action (keys, the Looper Remote, the named pipe and the CLI can run it) even
// before the screen is opened. The view below only draws and calls those actions.
import { REG, PART_KEYS, PART_NAMES, SCALES, NOTE_NAMES } from '../../core/registers.js';
import { rootOf, isDefaultPartNotes, DEFAULT_PART_NOTES } from '../../core/scales.js';
import { RESERVED, prettyKey } from '../input.js';
import { mountGestureSettings } from './scenes-gestures.js';   // --- scenes ---

const STYLE_ID = 'settings-view-css';
const KM_PAGE = 10;
const GROUP_ORDER = ['Screens', 'Parts', 'Looper', 'Tempo', 'Key', 'Timing', 'General'];

export const MIDI_MODES = [
  { key: 'perPart', value: 0, label: 'Channel per part', hint: 'Each part on its own channel: Lead 1, Chord 16, Bass 9, Drum 10. This app expects this mode.' },
  { key: 'mpe', value: 1, label: 'MPE', hint: 'Each note on its own channel, for MPE synths. Part lights, the Live screen and per-part capture may not tell the parts apart (not tested).' },
  { key: 'single', value: 2, label: 'Single channel', hint: 'Everything on one channel. Part lights, the Live screen and per-part capture cannot tell the parts apart.' },
];
// Raw values 0 / 12 / 24 / 48. What each one means on the Orba is not fully verified.
export const PITCH_BEND = [
  { key: 'off', value: 0x00, label: 'Off' },
  { key: 'small', value: 0x0c, label: 'Small' },
  { key: 'medium', value: 0x18, label: 'Medium' },
  { key: 'full', value: 0x30, label: 'Full' },
];
const QN = ['As played', 'Grid', 'Swing'];
const MN = ['Off', 'While recording', 'Always'];
const LABELS = { tempo: 'Tempo', key: 'Key', scale: 'Scale', midiMode: 'MIDI mode', pitchBendRange: 'Pitch-bend range' };
const NEVER_DIFF = new Set(['battery', 'transportState', 'loopPresent', 'activePart']);
const ADVANCED = new Set(['midiMode', 'pitchBendRange', 'haptics', 'usbPortLayout', 'speaker']);

/** Ids the "Restore original settings" button writes through device.applySnapshot. */
export const isSnapRestorable = id => id === 'tempo' || id === 'metronome' || id.startsWith('quantize.') || /^fx\.\w+\.(volume|reverb|delay)$/.test(id);
export const labelOf = id => LABELS[id] || REG[id]?.label || id;

/** Human text for a register (or journal) value. */
export function fmtValue(id, v) {
  if (v == null || v === '') return '—';
  if (id === 'tempo') return `${(v / 100).toFixed(v % 100 ? 2 : 0)} BPM`;
  if (id === 'key') return `${NOTE_NAMES[rootOf(v)]} (raw ${v})`;
  if (id === 'scale') return SCALES[v] ?? `Scale ${v}`;
  if (id === 'keyscale') return typeof v === 'object' ? `${NOTE_NAMES[v.root] ?? '?'} ${SCALES[v.scale] ?? ''}`.trim() : String(v);
  if (id.startsWith('quantize.')) return QN[v] ?? String(v);
  if (id === 'metronome') return MN[v] ?? String(v);
  if (id === 'midiMode') return MIDI_MODES.find(m => m.value === v)?.label ?? `Mode ${v}`;
  if (id === 'pitchBendRange') { const p = PITCH_BEND.find(x => x.value === v); return p ? `${p.label} (raw ${v})` : `Raw ${v}`; }
  if (id === 'haptics' || id === 'speaker') return v ? 'On' : 'Off';
  // The raw value is not a port count: firmware 1.1.17 still reads 0 while Windows shows one shared
  // port, so the live "Port layout" (Diagnostics) is what the app actually uses.
  if (id === 'usbPortLayout') return v === 1 ? 'Raw 1 (merged, per spec)' : `Raw ${v} (see Port layout for what Windows shows)`;
  if (id === 'activePart') return PART_NAMES[PART_KEYS[v]] ?? String(v);
  if (id.startsWith('preset.')) return String(v).replace(/_[0-9a-f]{32}\.\w+$/i, '');
  return String(v);
}

function restoreNote(id) {
  if (isSnapRestorable(id) || id === 'key' || id === 'scale') return 'Yes';
  if (/Name$/.test(id)) return 'No: pick the sound on the Sounds screen';
  if (ADVANCED.has(id)) return 'No: use Orba device settings above';
  if (id.endsWith('.pan')) return 'No: this app does not change pan';
  return 'No';
}

/** Settings that differ from the Original Baseline (volatile ones left out). */
export function baselineDiffs(device) {
  const b = device.baseline?.state;
  if (!b) return [];
  const out = [];
  for (const [id, was] of Object.entries(b)) {
    if (NEVER_DIFF.has(id) || !REG[id]) continue;
    const now = device.state[id];
    if (now === undefined) continue;
    const same = id === 'key' ? rootOf(was) === rootOf(now) : was === now;
    if (!same) out.push({ id, label: labelOf(id), was, now, restore: restoreNote(id) });
  }
  return out;
}

// ---- shared state for the keyboard map (driven by actions, drawn by the view) -------------
const km = { group: null, page: 0, capturing: null };
const kmListeners = new Set();
const kmNotify = () => { for (const fn of [...kmListeners]) { try { fn(); } catch (e) { console.error('keymap view', e); } } };

function kmGroups(actions) {
  const gs = [...new Set(actions.list().map(d => d.group || 'General'))];
  const rank = g => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? 100 : i; };
  return gs.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}
function kmView(actions) {
  const groups = kmGroups(actions);
  if (!km.group || !groups.includes(km.group)) km.group = groups[0] || 'General';
  const items = actions.list().filter(d => (d.group || 'General') === km.group);
  const pages = Math.max(1, Math.ceil(items.length / KM_PAGE));
  km.page = Math.max(0, Math.min(pages - 1, km.page));
  return { groups, items, pages };
}

/** Keys a browser keeps for itself (the page never hears them, or they close the tab, leave the page or zoom it): the web
 * version refuses them as remaps. F5 and Ctrl+R are not here: the web page stops the browser's reload on them. */
export const BROWSER_OWNED = new Set(['Ctrl+KeyW', 'Ctrl+KeyT', 'Ctrl+KeyN', 'Ctrl+Shift+KeyT', 'Ctrl+Shift+KeyN', 'Ctrl+Shift+KeyW',
  'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Ctrl+KeyL', 'Ctrl+KeyF', 'Ctrl+KeyP', 'Ctrl+KeyS', 'Ctrl+KeyO', 'Ctrl+KeyH', 'Ctrl+KeyJ', 'Ctrl+KeyD',
  'Ctrl+Equal', 'Ctrl+Minus', 'Ctrl+Digit0', 'Ctrl+NumpadAdd', 'Ctrl+NumpadSubtract', 'Ctrl+Numpad0', 'Alt+ArrowLeft', 'Alt+ArrowRight', 'Alt+KeyD', 'Alt+F4']);

export function refuseReason(chord, { web = false } = {}) {
  const parts = chord.split('+');
  const base = parts.at(-1);
  const p = prettyKey(chord);
  if (RESERVED.has(base)) return `${p} is kept free for your automation tools. Pick another key.`;
  if (parts.includes('Alt') && /^Digit[0-9]$/.test(base)) return 'Alt+number always switches screens. Pick another key.';
  if (base === 'Tab') return 'Tab moves between buttons. Pick another key.';
  if (base === 'Enter' || base === 'NumpadEnter') return 'Enter presses the button you are on. Pick another key.';
  if (/^(Meta|OS)/.test(base)) return 'The Windows key cannot be used. Pick another key.';
  if (web && BROWSER_OWNED.has(chord)) return `Your browser keeps ${p} for itself. Pick another key.`;
  return null;
}

async function restoreBaseline(ctx) {
  const { device, ui } = ctx;
  const b = device.baseline?.state;
  if (!b) throw new Error('The original baseline has not been saved yet, so there is nothing to restore.');
  const snap = {};
  for (const [id, v] of Object.entries(b)) if (v != null && isSnapRestorable(id)) snap[id] = v;
  const todo = Object.keys(snap).filter(id => device.state[id] !== snap[id]);
  // Each part's choice of notes (Play) is the app's, not the Orba's: the original pads are the Orba's own (Lead 5 notes,
  // Chord and Bass every note), so a restore with another choice sends the key and scale again with those and puts every
  // part's choice back (review 2026-12-08, for the Lead choice it grew from).
  const notesOn = !isDefaultPartNotes(device.partNotes);
  const keyDiff = b.key != null && b.scale != null && (notesOn || rootOf(device.state.key) !== rootOf(b.key) || device.state.scale !== b.scale);
  const n = todo.length + (keyDiff ? 1 : 0);
  if (!n) { ui.status('Nothing to restore: tempo, key, scale, quantize, metronome and part effects already match the original settings.'); return; }
  ui.status(`Restoring ${n} setting${n === 1 ? '' : 's'}…`);
  let last = 0;
  await device.applySnapshot(snap, { onProgress: (i, total) => {
    const now = performance.now();
    if (now - last > 500) { last = now; ui.status(`Restoring the original settings: ${i} of ${total}…`); }
  } });
  if (keyDiff) {
    if (notesOn) { ctx.settings.save({ partNotes: { ...DEFAULT_PART_NOTES }, leadAllNotes: false }); device.partNotes = { ...DEFAULT_PART_NOTES }; }
    await device.setKeyScale(rootOf(b.key), b.scale, { notes: DEFAULT_PART_NOTES });
  }
  ui.status(`Restored ${n} setting${n === 1 ? '' : 's'} to the original baseline.${notesOn ? ' Each part’s pads play the Orba’s own notes again.' : ''} Each change can be undone with U. Sounds and the Advanced settings were not touched.`);
}

/** Define every Settings action. Called once at startup (from the earcons engine). */
export function installSettings(ctx, { play } = {}) {
  const { actions, ui, device } = ctx;
  const get = () => ctx.settings.get();
  const save = patch => ctx.settings.save(patch);
  const def = d => actions.define({ group: 'Settings', ...d });
  const ready = s => s.device.status === 'ready';
  const control = s => ready(s) && s.device.mode === 'control';
  const sayNow = text => { try { if (window.speechSynthesis) { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(text)); } } catch { /* no speech */ } };

  // ---- appearance -------------------------------------------------------------------------
  const pct = () => Math.round((get().uiScale || 1) * 100);
  const setScale = p => {
    const v = Math.max(100, Math.min(250, Math.round(Number(p) / 25) * 25 || 100));
    save({ uiScale: v / 100 });
    ui.status(`Screen size ${v}%.`);
  };
  def({ id: 'settings.uiScale.set', label: 'Set the screen size', noKey: true, run: ({ percent } = {}) => setScale(percent ?? 100) });
  def({ id: 'settings.uiScale.up', label: 'Make everything bigger', run: () => setScale(pct() + 25) });
  def({ id: 'settings.uiScale.down', label: 'Make everything smaller', run: () => setScale(pct() - 25) });
  def({ id: 'settings.uiScale.reset', label: 'Screen size back to 100%', run: () => setScale(100) });
  def({ id: 'settings.contrast.high', label: 'High contrast: on', run: () => { save({ contrast: 'high' }); ui.status('High contrast on.'); } });
  def({ id: 'settings.contrast.normal', label: 'High contrast: off', run: () => { save({ contrast: 'normal' }); ui.status('High contrast off.'); } });
  def({ id: 'settings.motion.reduced', label: 'Reduce motion: on', run: () => { save({ motion: 'reduced' }); ui.status('Reduced motion on: no animations.'); } });
  def({ id: 'settings.motion.normal', label: 'Reduce motion: off', run: () => { save({ motion: 'normal' }); ui.status('Reduced motion off.'); } });
  def({ id: 'settings.showHelp.on', label: '? buttons: show', run: () => { save({ showHelp: true }); ui.status('The ? buttons are shown. Press one to learn what a thing is.'); } });
  def({ id: 'settings.showHelp.off', label: '? buttons: hide', run: () => { save({ showHelp: false }); ui.status('The ? buttons are hidden. Settings > Appearance shows them again.'); } });

  // ---- feedback ---------------------------------------------------------------------------
  def({ id: 'settings.earcons.on', label: 'App sounds: on', run: () => { save({ earcons: true }); play?.('ok', { force: true }); ui.status('App sounds on.'); } });
  def({ id: 'settings.earcons.off', label: 'App sounds: off', run: () => { save({ earcons: false }); ui.status('App sounds off.'); } });
  def({ id: 'settings.speak.on', label: 'Speak warnings and errors: on', run: () => { save({ speak: true }); ui.status('Speaking warnings and errors.'); sayNow('Speaking is on.'); } });
  def({ id: 'settings.speak.off', label: 'Speak warnings and errors: off', run: () => { save({ speak: false }); try { window.speechSynthesis?.cancel(); } catch { /* none */ } ui.status('Speaking is off.'); } });
  def({ id: 'settings.speakAll.on', label: 'Speak every message: on', run: () => {
    save({ speakAll: true });
    ui.status(get().speak ? 'Every message will be spoken.' : 'Every message will be spoken once “Speak warnings and errors” is on.', get().speak ? 'info' : 'warn');
  } });
  def({ id: 'settings.speakAll.off', label: 'Speak every message: off', run: () => { save({ speakAll: false }); ui.status('Only warnings and errors are spoken.'); } });
  def({ id: 'earcons.preview', label: 'Play one of the app sounds to hear it', burstMs: 150, run: ({ name = 'ok' } = {}) => {
    const ok = play?.(name, { force: true });
    ui.status(ok ? `Played the “${name}” sound.` : 'Could not play a sound: audio is not available.', ok ? 'info' : 'warn');
  } });

  // ---- input ------------------------------------------------------------------------------
  const setBurst = ms => {
    const v = Math.max(0, Math.min(1000, Math.round(Number(ms) / 50) * 50 || 0));
    save({ burstMs: v });
    ui.status(v ? `Repeat presses of the same control faster than ${v} ms are ignored.` : 'Repeat-press guard off: every press counts.');
  };
  // Lowering the guard removes the protection against click bursts, so only the app window may
  // do it (never the pipe, the CLI or global hotkeys). Making it longer stays open to everyone.
  def({ id: 'settings.burst.set', label: 'Set the repeat-press guard', external: false, noKey: true, run: ({ ms } = {}) => setBurst(ms ?? 350) });
  def({ id: 'settings.burst.up', label: 'Repeat-press guard: longer', run: () => setBurst((get().burstMs ?? 350) + 50) });
  def({ id: 'settings.burst.down', label: 'Repeat-press guard: shorter', external: false, run: () => setBurst((get().burstMs ?? 350) - 50) });

  // ---- keyboard map -----------------------------------------------------------------------
  const cancelCapture = quiet => {
    if (!km.capturing) return;
    km.capturing = null;
    ctx.input?.captureNext(null);
    kmNotify();
    if (!quiet) ui.status('Key change cancelled. The old key is kept.');
  };
  const onChord = async (id, chord) => {
    km.capturing = null; kmNotify();
    const label = actions.get(id)?.label || id;
    if (chord === 'Escape') { ui.status('Key change cancelled. The old key is kept.'); return; }
    const why = refuseReason(chord, { web: !!ctx.flags?.web });
    if (why) { ui.status(why, 'warn'); return; }
    const p = prettyKey(chord);
    const map = ctx.keymap();
    const mine = [].concat(map[id] ?? []).filter(Boolean);
    if (mine.length === 1 && mine[0] === chord) { ui.status(`“${label}” already uses ${p}.`); return; }
    const others = Object.keys(map).filter(k => k !== id && [].concat(map[k] ?? []).includes(chord));
    const names = others.map(o => `“${actions.get(o)?.label || o}”`).join(' and ');
    if (others.length) {
      const ok = await ui.confirm({ title: `Move the ${p} key?`,
        body: `${p} is already the key for ${names}. Move it to “${label}”? ${names} will lose this key. You can change it back at any time.`,
        confirmLabel: `Move ${p}`, cancelLabel: 'Keep it where it is' });
      if (!ok) { ui.status(`Nothing changed. ${p} stays with ${names}.`); return; }
    }
    const next = { ...(get().keymap || {}), [id]: chord };
    for (const o of others) {
      const rest = [].concat(map[o] ?? []).filter(c => c && c !== chord);
      next[o] = rest.length === 0 ? '' : rest.length === 1 ? rest[0] : rest;
    }
    save({ keymap: next });
    ctx.refreshActionKeys?.();
    ui.status(`“${label}” is now ${p}.${others.length ? ` Moved from ${names}.` : ''} Buttons on other screens show the new key when you open them again.`);
  };
  def({ id: 'settings.keys.change', label: 'Change the key for an action', external: false, noKey: true, run: ({ id } = {}) => {
    const d = id && actions.get(id);
    if (!d) { ui.status('Pick an action in the keyboard map first.', 'warn'); return; }
    if (d.danger || d.noKey) { ui.status(d.danger ? `“${d.label}” always asks before it runs, so it is click-only and cannot have a key.` : `“${d.label}” needs a choice made on screen, so it cannot have a key.`, 'warn'); return; }
    if (!ctx.input?.captureNext) throw new Error('The keyboard layer is not ready.');
    km.capturing = id; kmNotify();
    ui.status(`Press the new key for “${d.label}” now. Press Esc to cancel.`);
    ctx.input.captureNext(chord => { onChord(id, chord).catch(e => ui.status(e.message, 'error')); });
  } });
  def({ id: 'settings.keys.cancel', label: 'Stop waiting for a new key', run: () => cancelCapture(false) });
  def({ id: 'settings.keys.clear', label: 'Remove the key from an action', external: false, noKey: true, run: ({ id } = {}) => {
    const d = id && actions.get(id);
    if (!d) { ui.status('Pick an action in the keyboard map first.', 'warn'); return; }
    cancelCapture(true);
    if (![].concat(ctx.keymap()[id] ?? []).filter(Boolean).length) { ui.status(`“${d.label}” has no key.`); return; }
    save({ keymap: { ...(get().keymap || {}), [id]: '' } });
    ui.status(`Removed the key from “${d.label}”. “Reset all keys” brings the default back.`);
  } });
  def({ id: 'settings.keys.resetAll', label: 'Reset all keys to the defaults', danger: 'confirm', external: false,
    confirmTitle: 'Reset all keys?',
    confirmBody: 'Every key you changed or removed goes back to its default. Your other settings stay as they are. You can change keys again at any time.',
    confirmLabel: 'Reset all keys',
    run: () => { cancelCapture(true); save({ keymap: {} }); ctx.refreshActionKeys?.(); ui.status('All keys are back to the defaults.'); } });
  const pageStatus = () => { const v = kmView(actions); kmNotify(); ui.status(`Keyboard map: ${km.group}, page ${km.page + 1} of ${v.pages}.`); };
  def({ id: 'settings.keys.nextPage', label: 'Keyboard map: next page', burstMs: 150,
    enabled: () => km.page < kmView(actions).pages - 1, run: () => { km.page++; pageStatus(); } });
  def({ id: 'settings.keys.prevPage', label: 'Keyboard map: previous page', burstMs: 150,
    enabled: () => km.page > 0, run: () => { km.page--; pageStatus(); } });
  def({ id: 'settings.keys.showGroup', label: 'Keyboard map: show a group', burstMs: 150, noKey: true, run: ({ group } = {}) => {
    const { groups } = kmView(actions);
    if (!groups.includes(group)) { ui.status(`There is no “${group}” group.`, 'warn'); return; }
    km.group = group; km.page = 0; pageStatus();
  } });
  def({ id: 'settings.keys.nextGroup', label: 'Keyboard map: next group', burstMs: 150, run: () => {
    const { groups } = kmView(actions);
    km.group = groups[(groups.indexOf(km.group) + 1) % groups.length]; km.page = 0; pageStatus();
  } });

  // ---- Orba device settings (Advanced): saved on the Orba itself, always asked first --------
  const devSet = async (id, v, msg) => { await device.set(id, v); ui.status(`${msg} Saved on the Orba. To change it back, pick the old setting here.`); };
  for (const m of MIDI_MODES) {
    def({ id: `orba.midiMode.${m.key}`, group: 'Orba settings', label: `Orba MIDI mode: ${m.label}`, danger: 'confirm', external: false, enabled: control,
      confirmTitle: `Set the Orba’s MIDI mode to “${m.label}”?`,
      confirmBody: `This setting is saved on the Orba itself and stays after you unplug it or turn it off. ${m.hint} To change it back, pick the old setting here (U does not undo Orba device settings).`,
      confirmLabel: `Save “${m.label}” on the Orba`,
      run: () => devSet('midiMode', m.value, `MIDI mode is now ${m.label}.`) });
  }
  for (const p of PITCH_BEND) {
    def({ id: `orba.pitchBend.${p.key}`, group: 'Orba settings', label: `Orba pitch-bend range: ${p.label}`, danger: 'confirm', external: false, enabled: control,
      confirmTitle: `Set the Orba’s pitch-bend range to “${p.label}”?`,
      confirmBody: `This setting is saved on the Orba itself and stays after you turn it off. It sets how far the vibrato gesture bends the pitch (raw value ${p.value}). What each step means exactly is not fully verified. To change it back, pick the old setting here (U does not undo Orba device settings).`,
      confirmLabel: `Save “${p.label}” on the Orba`,
      run: () => devSet('pitchBendRange', p.value, `Pitch-bend range is now ${p.label}.`) });
  }
  for (const [key, v, word] of [['on', 1, 'On'], ['off', 0, 'Off']]) {
    def({ id: `orba.haptics.${key}`, group: 'Orba settings', label: `Orba haptics (vibration): ${word.toLowerCase()}`, danger: 'confirm', external: false, enabled: control,
      confirmTitle: `Turn the Orba’s vibration ${key}?`,
      confirmBody: `This is a setting on the Orba itself, not in this app. It may stay ${key} after you turn the Orba off (not verified). To change it back, pick the other setting here (U does not undo Orba device settings).`,
      confirmLabel: `Turn vibration ${key}`,
      run: () => devSet('haptics', v, `Haptics (vibration) ${key}.`) });
  }
  def({ id: 'safety.restoreBaseline', group: 'Orba settings', label: 'Restore the Orba’s original settings', danger: 'confirm', external: false,
    enabled: s => control(s) && !!device.baseline?.state,
    confirmTitle: 'Restore the Orba’s original settings?',
    confirmBody: 'This sets tempo, key, scale, quantize, metronome and each part’s volume, reverb and delay back to how they were when this app first met your Orba. Sounds, pan and the Advanced settings are not changed. Each change goes into the journal, so you can undo it step by step with U.',
    confirmLabel: 'Restore original settings',
    run: () => restoreBaseline(ctx) });

  // ---- files (the capture engine defines the same id later and takes over, which is fine) ---
  def({ id: 'capture.openFolder', group: 'Note history', label: 'Open the captures folder', run: async () => {
    await ctx.host.openFolder('Captures');
    ui.status('Opened Documents › Orba 2 Studio › Captures.');
  } });
}

const CSS = `
.set-card { display: grid; gap: 0; padding: 4px 18px; }
.set-row { display: grid; grid-template-columns: 270px minmax(0, 1fr); gap: 18px; align-items: center; padding: 14px 0; border-bottom: 1px solid var(--line); }
.set-row:last-child { border-bottom: 0; }
.set-row .lbl b { display: block; font-size: 17px; }
.set-row .lbl small { display: block; color: var(--text-2); font-size: 14px; margin-top: 2px; }
.set-row .ctl { display: flex; gap: var(--gap); align-items: center; flex-wrap: wrap; }
.set-note { color: var(--text-2); font-size: 14px; margin: 10px 0 0; }
.set-warn { border: 2px solid var(--warn); border-radius: var(--radius-sm); padding: 12px 14px; margin: 14px 0 6px; background: color-mix(in srgb, var(--warn) 10%, transparent); }
.set-warn b { color: var(--warn); }
.km-table td { vertical-align: middle; }
.km-table td.km-name b { display: block; font-size: 15px; }
.km-table td.km-name code { font: 12px var(--mono); color: var(--text-3); }
.km-table td.km-key { width: 220px; }
.km-table td.km-key .kbd { font-size: 14px; padding: 4px 8px; margin-right: 6px; }
.km-table td.km-key small { display: block; color: var(--warn); font-size: 12px; margin-top: 4px; }
.km-table td.km-act { width: 270px; } .km-table td.km-act .btn { width: 100%; }
.km-table td.km-clr { width: 130px; } .km-table td.km-clr .btn { width: 100%; }
.km-pager { display: flex; gap: var(--gap); align-items: center; margin-top: 12px; }
.km-pager .info { flex: 1; text-align: center; color: var(--text-2); }
.lib-root { display: grid; grid-template-columns: 270px minmax(0, 1fr); gap: 18px; padding: 12px 0; border-bottom: 1px solid var(--line); }
.lib-root:last-of-type { border-bottom: 0; }
.lib-root code { font: 13px var(--mono); color: var(--text-3); overflow-wrap: anywhere; }
.lib-root .ok { color: var(--ok); font-weight: 600; } .lib-root .no { color: var(--text-3); font-weight: 600; }
.set-card .chip[aria-disabled="true"], .km-table .btn[aria-disabled="true"] { opacity: .45; cursor: not-allowed; }
.oc-cmd { display: block; font: 13px/20px var(--mono); background: var(--bg); border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 10px 12px; margin-top: 8px; overflow-wrap: anywhere; user-select: text; }
`;

async function runShotHook(el, ctx, shot) {
  const { actions, device, store } = ctx;
  const log = (...a) => console.log('[shot-hook]', ...a);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const main = document.getElementById('main');
  const sections = [...el.querySelectorAll('.section')];
  const confirmYes = async () => { await wait(1000); const b = document.querySelector('.modal .btn.danger'); log('confirm:', document.querySelector('.modal h3')?.textContent); b?.click(); };
  if (/audit/.test(shot)) {
    // The ? buttons (help.js) are 44px by design: a small extra beside a heading, not a control of the screen.
    const small = [...el.querySelectorAll('button')].filter(b => b.offsetParent && !b.classList.contains('chip') && !b.classList.contains('help-q') && (b.offsetHeight < 64 || b.offsetWidth < 64));
    log('buttons under 64px:', small.length, small.slice(0, 6).map(b => `${b.textContent.trim()} ${b.offsetWidth}x${b.offsetHeight}`).join(' | '));
    log('horizontal overflow:', main.scrollWidth > main.clientWidth, main.scrollWidth, main.clientWidth);
    log('library text:', sections.at(-1)?.innerText.replace(/\s+/g, ' ').slice(0, 300));
    // restore test: change tempo, see the diff, restore through the real confirm
    await device.set('tempo', 13300); await device.set('fx.bass.reverb', 7);
    await wait(200);
    log('diffs before restore:', baselineDiffs(device).map(d => `${d.id} ${d.was}->${d.now}`).join(', '), '| table rows:', sections[4]?.querySelectorAll('tbody tr').length);
    const p = actions.run('safety.restoreBaseline', {}, { source: 'click' }); await confirmYes(); log('restore ran:', await p);
    log('after restore: tempo', device.state.tempo, 'bass reverb', device.state['fx.bass.reverb'], 'diffs', baselineDiffs(device).length, 'journal', device.journal.length);
    // key move test: give Tap tempo the Panic key (X) through the capture + confirm path
    await actions.run('settings.keys.showGroup', { group: 'Tempo' }, { source: 'click' });
    await actions.run('settings.keys.change', { id: 'tempo.tap' }, { source: 'click' });
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX', key: 'x', bubbles: true }));
    await confirmYes(); await wait(400);
    const km2 = ctx.keymap();
    log('after move: tempo.tap =', JSON.stringify(km2['tempo.tap']), 'panic =', JSON.stringify(km2.panic), 'saved =', JSON.stringify(store.get().settings.keymap));
    await actions.run('settings.keys.change', { id: 'tempo.up' }, { source: 'click' });
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F8', key: 'F8', bubbles: true }));
    await wait(100); log('F8 refused:', store.get().status.text);
  }
  if (/lower/.test(shot)) { await device.set('tempo', 13300); await device.set('haptics', 0); await wait(300); }
  if (/outside/.test(shot)) {
    const oc = sections.at(-1);
    log('outside buttons:', [...oc.querySelectorAll('button[data-action]')].map(b => `${b.dataset.action} ${b.offsetWidth}x${b.offsetHeight}`).join(' | '));
    log('outside text:', oc.innerText.replace(/\s+/g, ' ').slice(-420));
    log('external:', ['settings.burst.set', 'settings.burst.down', 'settings.burst.up'].map(id => `${id}=${actions.get(id)?.external !== false}`).join(' '));
    log('vault label:', el.querySelector('button[data-action="vault.create"]')?.textContent);
  }
  const target = /outside/.test(shot) ? sections.at(-1) : /lower/.test(shot) ? sections[3] : sections[2];
  if (target) main.scrollTop += target.getBoundingClientRect().top - main.getBoundingClientRect().top - 8;
}

let offs = [];
let mounted = null;
export default {
  id: 'settings', title: 'Settings', icon: '⚙',
  mount(el, ctx) {
    const { ui, store, device, actions } = ctx;
    const { h } = ui;
    mounted = ctx;
    if (!document.getElementById(STYLE_ID)) document.head.append(h('style', { id: STYLE_ID }, CSS));
    const S = () => store.get().settings;
    // Clicks go through the action registry; if the action refuses (burst guard), repaint so
    // the control shows the real value again.
    const run = (id, args = {}) => actions.run(id, args, { source: 'click' }).then(ok => { if (!ok) paint(store.get()); });
    const row = (title, hint, ...controls) => h('div', { class: 'set-row' },
      h('div', { class: 'lbl' }, h('b', {}, title), hint ? h('small', {}, hint) : null),
      h('div', { class: 'ctl' }, ...controls));
    const onOff = (key, label) => ui.chips({ label, value: S()[key] !== false && !!S()[key],
      options: [{ label: 'On', value: true }, { label: 'Off', value: false }],
      onChange: v => run(`settings.${key}.${v ? 'on' : 'off'}`) });

    el.append(h('h1', { class: 'h1' }, 'Settings', ui.help('settings.screen')),
      h('p', { class: 'sub' }, 'Changes save right away. Every control here is also an action you can give a key below.'));

    // ---- appearance ----
    const size = ui.stepper({ label: 'Screen size', value: Math.round((S().uiScale || 1) * 100), min: 100, max: 250, step: 25,
      format: v => ({ main: `${v}%` }), onChange: v => run('settings.uiScale.set', { percent: v }) });
    const contrast = ui.chips({ label: 'Contrast', value: S().contrast,
      options: [{ label: 'Normal', value: 'normal' }, { label: 'High contrast', value: 'high' }], onChange: v => run(`settings.contrast.${v}`) });
    const motion = ui.chips({ label: 'Motion', value: S().motion,
      options: [{ label: 'Normal', value: 'normal' }, { label: 'Reduced', value: 'reduced' }], onChange: v => run(`settings.motion.${v}`) });
    const showHelp = ui.chips({ label: '? buttons', value: S().showHelp !== false,
      options: [{ label: 'Show', value: true }, { label: 'Hide', value: false }], onChange: v => run(`settings.showHelp.${v ? 'on' : 'off'}`) });
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Appearance', ui.help('settings.appearance')), h('div', { class: 'card set-card' },
      // The web version (docs/WEB.md): a page cannot set the browser's zoom, so the browser's own keys do it.
      ctx.flags?.web ? row('Screen size', 'Hold Ctrl and press + to make everything bigger, or − to make it smaller. Ctrl and 0 puts it back.', h('span', {}, ''))
        : row('Screen size', 'Makes everything bigger, buttons too. 100% to 250%.', size.el),
      row('Contrast', 'High contrast uses pure black and white with bright highlights.', contrast.el),
      row('Motion', 'Reduced turns off animations and fades.', motion.el),
      row('? buttons', 'A ? beside a heading explains what it is. Hide them once you know your way around.', showHelp.el))));

    // ---- feedback ----
    const earcons = onOff('earcons', 'App sounds');
    earcons.set(S().earcons !== false);
    const speak = onOff('speak', 'Speak warnings and errors');
    const speakAll = onOff('speakAll', 'Speak every message');
    const names = ctx.engines.earcons?.names || [];
    const labels = ctx.engines.earcons?.labels || {};
    const hear = h('div', { class: 'row' }, ...names.map(n => ui.actionButton('earcons.preview', { label: `Hear: ${labels[n] || n}`, args: { name: n }, showKey: false, title: `Play the “${labels[n] || n}” sound` })));
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Feedback', ui.help('settings.feedback')), h('div', { class: 'card set-card' },
      row('App sounds', 'Short quiet tones: done, refused, recording starts, loop closed, battery low, count-in.', earcons.el),
      row('Hear each sound', 'These play even when app sounds are off.', hear),
      row('Speak warnings and errors', 'Reads problems out loud with the Windows voice.', speak.el),
      row('Speak every message', 'Also reads normal messages, like “Tempo 121 BPM”. Needs the setting above on.', speakAll.el))));

    // ---- input ----
    const burst = ui.stepper({ label: 'Repeat-press guard', value: S().burstMs ?? 350, min: 0, max: 1000, step: 50,
      format: v => ({ main: v, sub: v ? 'ms' : 'off' }), onChange: v => run('settings.burst.set', { ms: v }) });

    const groupsNow = kmGroups(actions);
    const groupChips = ui.chips({ label: 'Action group', value: km.group, options: groupsNow.map(g => ({ label: g, value: g })),
      onChange: g => run('settings.keys.showGroup', { group: g }) });
    const slots = [];
    const tbody = h('tbody');
    for (let i = 0; i < KM_PAGE; i++) {
      const name = h('td', { class: 'km-name' });
      const key = h('td', { class: 'km-key' });
      const change = h('button', { class: 'btn', type: 'button' }, 'Change');
      const clr = h('button', { class: 'btn', type: 'button' }, 'Clear');
      const slot = { id: null, name, key, change, clr };
      const off = b => b.getAttribute('aria-disabled') === 'true';
      change.addEventListener('click', () => {
        if (!slot.id || off(change)) return;
        if (km.capturing === slot.id) run('settings.keys.cancel');
        else run('settings.keys.change', { id: slot.id });
      });
      clr.addEventListener('click', () => { if (slot.id && !off(clr)) run('settings.keys.clear', { id: slot.id }); });
      slot.tr = h('tr', {}, name, key, h('td', { class: 'km-act' }, change), h('td', { class: 'km-clr' }, clr));
      tbody.append(slot.tr);
      slots.push(slot);
    }
    const pageInfo = h('div', { class: 'info', 'aria-live': 'polite' });
    const prevBtn = ui.actionButton('settings.keys.prevPage', { label: '◀ Previous page' });
    const nextBtn = ui.actionButton('settings.keys.nextPage', { label: 'Next page ▶' });
    const kmTable = h('table', { class: 'data km-table', 'aria-label': 'Keyboard map' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'Key'), h('th', {}, h('span', { class: 'sr-only' }, 'Change key')), h('th', {}, h('span', { class: 'sr-only' }, 'Remove key')))), tbody);
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Input', ui.help('settings.input')), h('div', { class: 'card set-card' },
      row('Repeat-press guard', 'Ignores a second press of the same control that comes faster than this. Helps with auto-clickers and shaky presses. 0 turns it off.', burst.el)),
    h('div', { class: 'card', style: { marginTop: '14px' } },
      h('h3', { style: { margin: '0 0 6px', font: '600 18px var(--font-display)' } }, 'Keyboard map', ui.help('settings.keymap')),
      h('p', { class: 'set-note', style: { margin: '0 0 12px' } }, 'Pick a group, then press Change and the new key. F6 to F12, Home, End and Page Down stay free for your automation tools. Alt+0 to Alt+9 always switch screens and Esc cancels. Actions that ask before they run (like erasing) are click-only.'),
      groupChips.el, h('div', { style: { height: '12px' } }), kmTable,
      h('div', { class: 'km-pager' }, prevBtn, pageInfo, nextBtn),
      h('div', { class: 'row', style: { marginTop: '14px' } }, ui.actionButton('settings.keys.resetAll', { label: 'Reset all keys…', cls: 'danger' })))));

    // ---- Orba device settings (Advanced) ----
    const ds = () => store.get().device.state;
    const chooseDev = (regId, v, actionId, text) => {
      if (ds()[regId] === v) { ui.status(`${text} is already set to that.`); return; }
      run(actionId);
    };
    const midi = ui.chips({ label: 'MIDI mode', value: ds().midiMode, options: MIDI_MODES.map(m => ({ label: m.label, value: m.value })),
      onChange: v => chooseDev('midiMode', v, `orba.midiMode.${MIDI_MODES.find(m => m.value === v).key}`, 'MIDI mode') });
    const bend = ui.chips({ label: 'Pitch-bend range', value: ds().pitchBendRange, options: PITCH_BEND.map(p => ({ label: p.label, value: p.value })),
      onChange: v => chooseDev('pitchBendRange', v, `orba.pitchBend.${PITCH_BEND.find(p => p.value === v).key}`, 'Pitch-bend range') });
    const haptics = ui.chips({ label: 'Haptics', value: ds().haptics, options: [{ label: 'On', value: 1 }, { label: 'Off', value: 0 }],
      onChange: v => chooseDev('haptics', v, `orba.haptics.${v ? 'on' : 'off'}`, 'Haptics') });
    const midiHint = h('small', {});
    const devNote = h('p', { class: 'set-note' });
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Orba device settings (Advanced)', ui.help('settings.device')), h('div', { class: 'card' },
      h('div', { class: 'set-warn', role: 'note' }, h('b', {}, 'These are saved on the Orba itself. '),
        'They stay changed after you unplug or turn off the Orba, and they change how it behaves with other apps too. Each change asks first. To undo one, pick the old setting here: U does not undo these.'),
      h('div', { class: 'set-card', style: { padding: 0 } },
        h('div', { class: 'set-row' }, h('div', { class: 'lbl' }, h('b', {}, 'MIDI mode'), midiHint), h('div', { class: 'ctl' }, midi.el)),
        row('Pitch-bend range', 'How far the vibrato gesture bends the pitch. Raw values 0, 12, 24, 48. What each step means exactly is not fully verified.', bend.el),
        row('Haptics', 'The Orba’s vibration when you tap.', haptics.el)),
      devNote)));

    // ---- safety ----
    const baseInfo = h('p', { class: 'set-note', style: { marginTop: 0 } });
    const diffBody = h('tbody');
    const diffTable = h('table', { class: 'data', 'aria-label': 'Settings that differ from the original' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Setting'), h('th', {}, 'Original'), h('th', {}, 'Now'), h('th', {}, 'Restored by the button?'))), diffBody);
    const diffEmpty = h('div', { class: 'empty' }, 'Everything matches the original settings.');
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Safety', ui.help('settings.safety')), h('div', { class: 'card' },
      baseInfo, diffTable, diffEmpty,
      h('div', { class: 'row', style: { marginTop: '14px' } }, ui.actionButton('safety.restoreBaseline', { label: 'Restore the Orba’s original settings…', cls: 'danger' })))));

    // ---- library ----
    const libBox = h('div', { 'aria-live': 'polite' });
    const libBtns = h('div', { class: 'row', style: { marginTop: '14px' } });
    if (actions.get('vault.create')) libBtns.append(ui.actionButton('vault.create', { label: 'Make a safe copy of the sound library (the factory sounds and your own)' }));
    if (actions.get('vault.open')) libBtns.append(ui.actionButton('vault.open', { label: 'Open the safe copies folder' }));
    libBtns.append(ui.actionButton('capture.openFolder', { label: 'Open captures folder' }));
    if (!ctx.flags?.web) el.append(h('div', { class: 'section' }, h('h2', {}, 'Library', ui.help('settings.library')), h('div', { class: 'card' },
      libBox,
      actions.get('vault.create') ? h('p', { class: 'set-note' }, 'Artiphon is gone, so the library on this PC may be the last copy. The safe copy goes to Documents › Orba 2 Studio › Library Vault and is checked file by file. The original files are only read, never changed. If some of your files are online-only in OneDrive, the app tells you how to include them.') : null,
      libBtns)));

    // ---- outside control: Looper Remote, desktop shortcuts, global hotkeys, the pipe ----
    const ocIds = ['remote.open', 'remote.close', 'remote.placeTopRight', 'remote.placeBottomRight', 'shortcuts.create', 'hotkeys.enable', 'hotkeys.disable'];
    const ocBtns = h('div', { class: 'row', style: { marginTop: '14px' } });
    for (const id of ocIds) if (actions.get(id)) ocBtns.append(ui.actionButton(id));
    const hkNote = h('p', { class: 'set-note', 'aria-live': 'polite' });
    const cmdBox = h('code', { class: 'oc-cmd' });
    if (!ctx.flags?.web) el.append(h('div', { class: 'section' }, h('h2', {}, 'Outside control', ui.help('settings.outside')), h('div', { class: 'card' },
      h('p', { class: 'set-note', style: { marginTop: 0 } }, 'Run the looper without this window in front: the Looper Remote (a small always-on-top window with big buttons), desktop shortcuts, global hotkeys, and a command for auto-run tools. Anything that could erase or change an Orba device setting only works from this window.'),
      ocBtns.childElementCount ? ocBtns : h('div', { class: 'empty' }, 'Outside control is not available in this run.'),
      h('h3', { style: { margin: '18px 0 0', font: '600 18px var(--font-display)' } }, 'Global hotkeys'),
      h('p', { class: 'set-note' }, 'Global hotkeys are off until you turn them on. When they are on, they work even while another program is in front. They only use F13 to F24 or Ctrl+Alt+letter, so they never clash with F6 to F12, Home, End or Page Down.'),
      hkNote,
      h('h3', { style: { margin: '18px 0 0', font: '600 18px var(--font-display)' } }, 'Command for auto-run tools', ui.help('settings.command')),
      h('p', { class: 'set-note' }, 'This line sends one action to the running app. Put any action name from the keyboard map (the grey name under each action) in place of looper.recordToggle. Actions that ask first, like erasing, are refused from outside.'),
      cmdBox)));

    // --- scenes --- Hands-free gestures (views/scenes-gestures.js): Bump or Shake runs one chosen action.
    offs.push(mountGestureSettings(el, ctx));
    // --- end scenes ---

    // ---- paint ----
    const paintKeys = () => {
      const { items, pages } = kmView(actions);
      groupChips.set(km.group);
      const map = ctx.keymap();
      const users = new Map();
      for (const [id, keys] of Object.entries(map)) for (const c of [].concat(keys ?? []).filter(Boolean)) users.set(c, [...(users.get(c) || []), id]);
      slots.forEach((sl, i) => {
        const d = items[km.page * KM_PAGE + i];
        sl.tr.style.visibility = d ? '' : 'hidden';
        sl.id = d?.id || null;
        if (!d) { sl.change.setAttribute('aria-disabled', 'true'); sl.clr.setAttribute('aria-disabled', 'true'); return; }
        ui.clear(sl.name).append(h('b', {}, d.label), h('code', {}, d.id));
        const clickOnly = !!(d.danger || d.noKey);
        const keys = clickOnly ? [] : [].concat(map[d.id] ?? []).filter(Boolean);
        ui.clear(sl.key);
        if (clickOnly) sl.key.append(h('span', { style: { color: 'var(--text-3)' } }, d.danger ? 'Click only (asks first)' : 'Click only'));
        else if (!keys.length) sl.key.append(h('span', { style: { color: 'var(--text-3)' } }, 'No key'));
        else {
          sl.key.append(...keys.map(k => h('span', { class: 'kbd' }, prettyKey(k))));
          const shared = [...new Set(keys.flatMap(k => (users.get(k) || []).filter(o => o !== d.id)))];
          if (shared.length) sl.key.append(h('small', {}, `Also used by ${shared.map(o => actions.get(o)?.label || o).join(', ')}`));
        }
        const capturing = km.capturing === d.id;
        sl.change.setAttribute('aria-disabled', String(clickOnly));
        sl.change.textContent = clickOnly ? 'Click only' : capturing ? 'Press a key now… (click to cancel)' : 'Change';
        sl.change.classList.toggle('on', capturing);
        sl.change.setAttribute('aria-label', capturing ? `Waiting for the new key for ${d.label}. Click to cancel.` : `Change the key for ${d.label}`);
        sl.clr.setAttribute('aria-disabled', String(!keys.length));
        sl.clr.setAttribute('aria-label', `Remove the key from ${d.label}`);
      });
      pageInfo.textContent = `${km.group}: page ${km.page + 1} of ${pages} · ${items.length} action${items.length === 1 ? '' : 's'}`;
      prevBtn.setAttribute('aria-disabled', String(km.page <= 0));
      nextBtn.setAttribute('aria-disabled', String(km.page >= pages - 1));
    };

    let diffSig = '';
    const paintSafety = () => {
      const b = device.baseline;
      if (!b?.state) {
        baseInfo.textContent = 'The Original Baseline is not saved yet. The app saves it automatically the first time the Orba connects, before it changes anything.';
      } else {
        const when = b.savedAt ? new Date(b.savedAt).toLocaleString() : 'an unknown time';
        baseInfo.textContent = `Original Baseline saved ${when}: a copy of every setting your Orba had before this app changed anything. It is never overwritten.${ctx.flags?.mock ? ' (Simulated Orba: kept in memory only.)' : ''}`;
      }
      const diffs = baselineDiffs(device);
      const sig = JSON.stringify(diffs);
      if (sig === diffSig) return;
      diffSig = sig;
      ui.clear(diffBody).append(...diffs.map(d => h('tr', {}, h('td', {}, d.label), h('td', {}, fmtValue(d.id, d.was)), h('td', {}, fmtValue(d.id, d.now)), h('td', {}, d.restore))));
      diffTable.style.display = diffs.length ? '' : 'none';
      diffEmpty.style.display = diffs.length ? 'none' : '';
      diffEmpty.textContent = b?.state ? 'Everything matches the original settings.' : 'Nothing to compare yet.';
    };

    let libSeen = null;
    const paintLibrary = lib => {
      if (lib === libSeen) return;
      libSeen = lib;
      ui.clear(libBox);
      if (!lib?.loaded) { libBox.append(h('p', { class: 'set-note', style: { marginTop: 0 } }, 'Reading the sound library…')); return; }
      const roots = lib.roots || [];
      if (!roots.length) { libBox.append(h('div', { class: 'empty' }, 'No library folders were found on this PC.')); return; }
      for (const r of roots) {
        const presets = (lib.presets || []).filter(p => p.source === r.kind);
        const songs = (lib.songs || []).filter(s => s.source === r.kind).length;
        const by = Object.fromEntries(PART_KEYS.map(k => [k, presets.filter(p => p.part === k).length]));
        const title = r.kind === 'factory' ? 'Factory library' : r.kind === 'user' ? 'Your own sounds' : r.kind;
        libBox.append(h('div', { class: 'lib-root' },
          h('div', { class: 'lbl' }, h('b', { style: { display: 'block', fontSize: '17px' } }, title), h('span', { class: r.present ? 'ok' : 'no' }, r.present ? 'Found' : 'Not found')),
          h('div', {}, h('code', {}, r.dir || ''),
            r.present ? h('div', { style: { marginTop: '6px' } }, `${presets.length} sounds (Drum ${by.drum}, Bass ${by.bass}, Chord ${by.chord}, Lead ${by.lead}) · ${songs} songs`) : null)));
      }
    };

    // The pipe command: the script folder comes from where this page was loaded (not inside a
    // packed app), and a test run's own pipe name is added so the line works as shown.
    const scriptPath = (() => {
      try {
        const u = new URL('../../scripts/orba-do.ps1', location.href);
        if (u.protocol === 'file:' && !/\.asar\//i.test(u.pathname)) return decodeURIComponent(u.pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\//g, '\\');
      } catch { /* not a file page */ }
      return '<Orba 2 Studio folder>\\scripts\\orba-do.ps1';
    })();
    let ocSig = '';
    const paintOutside = auto => {
      const hk = auto?.hotkeys;
      const map = hk?.map || {};
      const list = Object.entries(map).map(([k, id]) => `${k} ${actions.get(id)?.label || id}`).join(', ');
      const state = !hk ? 'Reading the hotkey settings…'
        : !hk.enabled ? 'Off.'
        : hk.active === false ? 'Saved as on (this test run does not register them).'
        : hk.failed?.length ? `On, but ${hk.failed.join(', ')} ${hk.failed.length === 1 ? 'is' : 'are'} taken by another program.`
        : 'On.';
      const pipe = auto?.pipeName && auto.pipeName !== 'orba2-studio' ? ` -Pipe ${auto.pipeName}` : '';
      const sig = `${state}|${list}|${pipe}`;
      if (sig === ocSig) return;
      ocSig = sig;
      hkNote.textContent = `Now: ${state}${list ? ` Keys: ${list}.` : ''}`;
      cmdBox.textContent = `powershell -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}" looper.recordToggle${pipe}`;
    };

    const paint = (s, changed = null) => {
      const st = s.settings;
      size.set(Math.round((st.uiScale || 1) * 100));
      contrast.set(st.contrast);
      motion.set(st.motion);
      showHelp.set(st.showHelp !== false);
      earcons.set(st.earcons !== false);
      speak.set(!!st.speak);
      speakAll.set(!!st.speakAll);
      burst.set(st.burstMs ?? 350);
      const d = s.device, dst = d.state || {};
      midi.set(dst.midiMode); bend.set(dst.pitchBendRange); haptics.set(dst.haptics);
      const mm = MIDI_MODES.find(m => m.value === dst.midiMode);
      midiHint.textContent = mm ? mm.hint : 'How the Orba sends MIDI to this PC and other apps.';
      const can = d.status === 'ready' && d.mode === 'control';
      // aria-disabled, not disabled, so focus never jumps; a click then gets a clear refusal.
      for (const c of [midi, bend, haptics]) for (const b of c.el.querySelectorAll('button')) b.setAttribute('aria-disabled', String(!can));
      devNote.textContent = can ? '' : d.status !== 'ready' ? 'Connect the Orba to see and change these.' : `Orba Control disabled right now: ${d.modeReason || 'control is paused'}.`;
      paintSafety();
      paintLibrary(s.library);
      if (!changed || changed.has('settings')) paintKeys();   // not on every device poll
      paintOutside(s.automation);
      for (const b of el.querySelectorAll('button[data-action]')) b.setAttribute('aria-disabled', String(!actions.isEnabled(b.dataset.action)));
    };
    offs.push(store.subscribe(paint, ['settings', 'device', 'library', 'automation']));
    kmListeners.add(paintKeys);
    offs.push(() => kmListeners.delete(paintKeys));
    paint(store.get());

    // Test hooks for --screenshot runs only (simulated Orba): settings-keys / settings-lower /
    // settings-outside
    // scroll to a part of the page; settings-audit also exercises key moving and the restore.
    const shot = ctx.flags?.mock ? (ctx.flags.screenshot || '') : '';
    if (/settings-(keys|audit|lower|outside)/.test(shot)) setTimeout(() => runShotHook(el, ctx, shot), 900);
  },
  unmount() {
    offs.forEach(f => f()); offs = [];
    // Leaving the screen while it waits for a key would swallow the next key press elsewhere.
    if (km.capturing && mounted) { km.capturing = null; mounted.input?.captureNext(null); }
    mounted = null;
  },
};
