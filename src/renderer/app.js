// Orba 2 Studio — renderer bootstrap: device, store, actions, input, shell, views, engines.
import { OrbaDevice } from '../core/device.js';
import { OrbaTransport } from '../core/transport.js';
import { MockTransport, applyMockFault, MOCK_FAULTS, REMOVE_MOCK_FAULTS } from '../core/mock.js';
import { mockConnectSound, mockStoreSounds } from '../core/mockconnect.js';
import { PART_KEYS, PART_NAMES, SCALES, TRANSPORT_STATE_NAMES, isRecordingState } from '../core/registers.js';
import { keyName, rootOf } from '../core/scales.js';
import { applyLeadAll } from './leadwords.js';
import stock from '../core/vendor/stock-library.json' with { type: 'json' };
import orba1Data from '../core/vendor/orba1-sounds.json' with { type: 'json' };
import { createOrba1Sounds } from '../core/orba1.js';
import { createStore } from './store.js';
import { createActions } from './actions.js';
import { createInput, DEFAULT_KEYS, prettyKey } from './input.js';
import { createUI, h, clear, PARTS_UI, setActionDisabled } from './ui.js';
import { VIEWS as ALL_VIEWS } from './views/index.js';
import { ENGINES as ALL_ENGINES } from './engines/index.js';
import { guardRequests } from '../core/webguard.js';
import { startUi, withSoundsMode } from './soundsmode.js';
import { migrateUi } from '../core/mysounds-migrate.js';
import { listFromSounds } from './views/mysounds.js';
import { LIST_ORBA_LABEL, listedSounds, mineKeyOf } from './engines/addsound.js';
import { isUserKitFile } from '../core/drumkit.js';   // --- drumkit ---
import { CONTROL_ON_WHY, controlOffReason, controlRefusal } from './controlwords.js';

const $ = sel => document.querySelector(sel);
const host = window.host;
const flags = await host.flags();
// The web version (docs/WEB.md, web/web-host.js): it plays and controls the Orba, and never runs a file session (the
// device's noFiles and the wire guard below). My sounds and the My drum kit screen change the Orba's files, so their
// screens and engines are left out, and their keys say they are in the desktop app.
const web = flags.web === true;
const WEB_LEFT_OUT = new Set(['drumkit', 'addsound']);
const VIEWS = web ? ALL_VIEWS.filter(v => !WEB_LEFT_OUT.has(v.id)) : ALL_VIEWS;
const ENGINES = web ? ALL_ENGINES.filter(e => !WEB_LEFT_OUT.has(e.id)) : ALL_ENGINES;
if (web) document.documentElement.dataset.web = flags.mock ? 'demo' : 'real';
// SPEC 7 item 1: the old Add sound screen is My sounds on the Sounds page now (lastView, its key), before
// anything reads lastView. Written back once on a real run (below, migratedMySounds: 1).
const uiMigration = migrateUi(await host.getSettings());
const savedSettings = uiMigration.settings;
// --theme=<name>: an extra stylesheet from ./themes/ on top of styles.css (design trials).
if (flags.theme) document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: `./themes/${flags.theme}.css` }));

// ---- stock list: the only presets we will select on the device -----------------------------
// stockFiles: every stock filename. stockByPart: the same, per part (+ 'song'), so a drum kit can
// never be selected into a melodic part. allowedFiles / allowedByPart add the user's confirmed
// files and are kept in sync with settings.confirmedFiles (same Set objects, refilled in place).
const ALLOW_TARGETS = ['drum', 'bass', 'chord', 'lead', 'song'];
const stockFiles = new Set();
const stockByPart = Object.fromEntries(ALLOW_TARGETS.map(t => [t, new Set()]));
for (const [part, list] of Object.entries(stock.presets)) for (const p of list) { stockFiles.add(p.filename); stockByPart[part]?.add(p.filename); }
for (const s of stock.songs) { stockFiles.add(s.filename); stockByPart.song.add(s.filename); }

const settings = {
  uiScale: 1, contrast: 'normal', motion: 'normal', speak: false, speakAll: false, earcons: true,
  burstMs: 350, keymap: {}, favorites: [], recents: [], confirmedFiles: [], leadAllNotes: false, showHelp: true,
  ...savedSettings,
};
const allowedFiles = new Set();
const allowedByPart = Object.fromEntries(ALLOW_TARGETS.map(t => [t, new Set()]));

const store = createStore({
  device: { status: 'searching', mode: 'observe', modeReason: '', state: {}, journal: 0 },
  // SPEC 3.1: the Sounds page's mode ('all' | 'mine', memory only); --view=mysounds opens My sounds.
  ui: startUi(flags.view, savedSettings.lastView, uiMigration.startMode),
  settings,
  library: { presets: [], songs: [], roots: [], loaded: false },
  status: { text: '', level: 'info' },
});
// The web version has no My sounds: the Sounds page always opens on the grid of every sound.
if (web) store.set({ ui: withSoundsMode(store.get().ui, 'all') });

// Confirmed files: a filename string, or { file | fileName | filename, part }. A plain filename
// gets its part from its extension (.artisong = song) or from the scanned library folder; until
// the library says which part it belongs to, it is allowed for no part.
// Once a listing read the Orba's part folders (addSound.orbaFiles), the sounds it found replace the stock
// list: a stock sound that is not on this Orba loads silence, and the user's own sounds are not on the stock
// list (feedback 2026-12-08). Each name takes the stock or library spelling when it differs only in case.
// Songs keep the stock list. orbaListed: file -> part of the listed sounds (null without a list).
// A listed sound that is one of My sounds is left out (listedSounds): it loads only from My sounds.
let orbaListed = null, allowVersion = 0;
function syncAllowed(s = store.get()) {
  const listed = s.addSound?.orbaFiles || null;
  allowedFiles.clear();
  for (const t of ALLOW_TARGETS) allowedByPart[t].clear();
  orbaListed = null;
  if (listed) {
    orbaListed = listedSounds(listed, { stock: stockFiles, library: s.library?.presets || [], rows: s.addSound?.mySounds || [] });
    for (const [f, part] of orbaListed) { allowedFiles.add(f); allowedByPart[part].add(f); }
    for (const f of stockByPart.song) { allowedFiles.add(f); allowedByPart.song.add(f); }
  } else {
    for (const f of stockFiles) allowedFiles.add(f);
    for (const t of ALLOW_TARGETS) for (const f of stockByPart[t]) allowedByPart[t].add(f);
  }
  const libPart = new Map((s.library?.presets || []).map(p => [p.fileName, p.part]));
  for (const c of s.settings?.confirmedFiles || []) {
    const file = typeof c === 'string' ? c : (c?.file || c?.fileName || c?.filename);
    if (!file || typeof file !== 'string') continue;
    allowedFiles.add(file);
    const part = (typeof c === 'object' && c?.part) || (/\.artisong$/i.test(file) ? 'song' : libPart.get(file));
    if (allowedByPart[part]) allowedByPart[part].add(file);
  }
  // --- drumkit --- The generic Load never loads one of the user's own drum kits: those load only through the
  // drum kit screen's gate (files.js loadDrumPreset). A drum file not on the stock list and not a factory kit of
  // this PC's library is taken out of the allowed sets and the listed sounds.
  for (const f of [...allowedByPart.drum]) {
    if (!isUserKitFile(f, { stockDrum: stockByPart.drum, library: s.library?.presets || [] })) continue;
    allowedByPart.drum.delete(f);
    if (!ALLOW_TARGETS.some(t => t !== 'drum' && allowedByPart[t].has(f))) allowedFiles.delete(f);
    if (orbaListed?.get(f) === 'drum') orbaListed.delete(f);
  }
  allowVersion++;
}
syncAllowed();
let lastAllowSrc = [store.get().settings.confirmedFiles, store.get().library, null, ''];
store.subscribe(s => {
  const listed = s.addSound?.orbaFiles || null;
  const mine = listed ? mineKeyOf(s.addSound?.mySounds) : '';
  if (s.settings.confirmedFiles === lastAllowSrc[0] && s.library === lastAllowSrc[1] && listed === lastAllowSrc[2] && mine === lastAllowSrc[3]) return;
  lastAllowSrc = [s.settings.confirmedFiles, s.library, listed, mine];
  syncAllowed(s);
}, ['settings', 'library', 'addSound']);

// P4b1 (SPEC 6.6): the simulated Orba also holds the remove seeds (the factory list, the songs, the saved state and the
// user sound MockUsed1). Only the --mock transport: the real Orba is never seeded.
const orba1Sounds = createOrba1Sounds(orba1Data);
// --mock --mock-model=orba1 (the web version: ?demo=orba1): a simulated first Orba (docs/ORBA1.md).
const transport = flags.mock ? new MockTransport({ autoplay: true, layout: flags.mockLayout, model: flags.mockModel || 'orba2', files: { latencyMs: flags.mockLatency ?? 2, removeSeeds: true } }) : new OrbaTransport();
// --mock --mock-fault=<name> (SPEC 5.1, 6.6): a load fault (core/mock.js MOCK_FAULTS) or a remove fault
// (REMOVE_MOCK_FAULTS: song-unreadable, delete-noanswer[:k]) on the simulated Orba; a name in neither list is refused.
const mockFaultKnown = n => MOCK_FAULTS.includes(n) || REMOVE_MOCK_FAULTS.includes(String(n).split(':')[0]);
if (flags.mock && flags.mockFault && !(mockFaultKnown(flags.mockFault) && applyMockFault(transport, flags.mockFault))) console.error('mock fault: unknown name', flags.mockFault);
// The web version: only the documented registers go out (core/webguard.js), the simulated Orba too.
if (web) guardRequests(transport);
const device = new OrbaDevice(transport, {
  host: flags.mock ? null : { getBaseline: host.getBaseline, saveBaseline: host.saveBaseline, appendJournal: host.appendJournal },
  allowedFiles,
  allowedByPart,
  noFiles: web,
  orba1Sounds,
});
// The Play screen's Lead choice: every key or scale change (keys, Play, scenes, undo) writes Lead's pads with it.
device.leadAllNotes = settings.leadAllNotes === true;
store.subscribe(s => { device.leadAllNotes = s.settings.leadAllNotes === true; }, ['settings']);

// ---- settings persistence -----------------------------------------------------------------
let saveTimer = null;
function saveSettings(patch) {
  store.set({ settings: { ...store.get().settings, ...patch } });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; host.setSettings(store.get().settings); }, 300);
}
if (uiMigration.patch && !flags.mock) saveSettings(uiMigration.patch);
// Keys: action-declared defaults (def.keys) < app defaults < the user's remaps.
let actionKeys = {};
const keymap = () => ({ ...actionKeys, ...DEFAULT_KEYS, ...store.get().settings.keymap });
const refreshActionKeys = () => { actionKeys = Object.fromEntries(actions.list().filter(d => d.keys?.length).map(d => [d.id, d.keys])); };

// ---- speech + status ------------------------------------------------------------------------
const speak = text => {
  if (!store.get().settings.speak || !window.speechSynthesis) return;
  speechSynthesis.cancel();
  speechSynthesis.speak(new SpeechSynthesisUtterance(text));
};
let ui;
const actions = createActions({
  onStatus: (t, l) => ui?.status(t, l),
  onError: t => ui?.status(t, 'error'),
  burstMs: () => store.get().settings.burstMs,
  // An action that is off only because Control is off says so in plain words (controlwords.js), not "not available".
  controlWhy: (d, s) => controlRefusal(d.label, { ...s.device, held: device.held }),
});
ui = createUI({ actions, store, statusEl: $('#statusLine'), liveEl: $('#live'), getKeymap: keymap, speak, web });

// P4b2a (plan 2.14): flush() writes the settings now, past the 300 ms wait, and resolves once main has written the
// file (main's settings handler answers after writeSettings); the remove's start records are flushed before any delete.
const flushSettings = async () => { clearTimeout(saveTimer); saveTimer = null; await host.setSettings(store.get().settings); };
const ctx = { orba1Sounds, store, device, actions, host, ui, flags, settings: { get: () => store.get().settings, save: saveSettings, flush: flushSettings }, engines: {}, stockFiles, stockByPart, allowedFiles, allowedByPart, keymap,
  // allowVersion: counts every change of the allowed sets (a cache key). orbaListed: the listed sounds (syncAllowed).
  get allowVersion() { return allowVersion; }, get orbaListed() { return orbaListed; } };
actions.setContext(ctx);
ctx.input = createInput({ actions, getKeymap: keymap, isTyping: e => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) && !e.target.dataset.keys });
ctx.refreshActionKeys = () => refreshActionKeys();

// ---- device → store -------------------------------------------------------------------------
// model: 'orba2' | 'orba1' (docs/ORBA1.md). orba1Waiting: an Orba 1 is plugged in but its control link is not open yet.
const pushDevice = () => store.set({ device: { status: device.status, mode: device.mode, modeReason: device.modeReason, state: { ...device.state }, journal: device.journal.length, error: device.lastError, model: device.model, orba1Waiting: transport.orba1Waiting === true } });
const ORBA1_FOUND = 'An Orba 1 is plugged in. Press Connect an Orba 1 (bottom of the window) and pick it in the list the browser shows.';
// Feedback 2026-12-08: an older Windows tablet never found the Orba. After a while of looking, the status says what
// to try; Diagnostics lists every MIDI port Windows shows.
const NOT_FOUND_HINT = web
  ? 'Your Orba 2 is not found yet. Turn it on, and plug its USB cable straight into this computer (no hub) with a cable that carries data. Close the Orba 2 Studio desktop app, Artiphon Connect and other music apps. Diagnostics (Alt+9) lists every MIDI port this browser sees.'
  : 'Your Orba 2 is not found yet. Turn it on, and plug its USB cable straight into this PC (no hub) with a cable that carries data. Close other music apps. Diagnostics (Alt+9) lists every MIDI port Windows sees.';
const NOT_FOUND_MS = 8000;
let notFoundTimer = null;
device.on('status', (s, err) => {
  pushDevice();
  if (s !== 'searching') { clearTimeout(notFoundTimer); notFoundTimer = null; }
  else if (!notFoundTimer && !flags.mock) notFoundTimer = setTimeout(() => { notFoundTimer = null; if (device.status === 'searching') ui.status(NOT_FOUND_HINT, 'warn'); }, NOT_FOUND_MS);
  if (s === 'ready') ui.status(device.model === 'orba1' ? 'Orba 1 connected. Sounds, key, tempo and the looper work; the mix and your own sounds are for the Orba 2.' : 'Orba 2 connected.');
  else if (s === 'searching' && transport.orba1Waiting) ui.status(ORBA1_FOUND, 'warn');
  else if (s === 'searching') ui.status('Looking for your Orba 2. Plug it in with USB and turn it on.', 'warn');
  else if (s === 'error') ui.status(`Could not talk to the Orba: ${err}. If ${web ? 'the Orba 2 Studio desktop app or ' : ''}Artiphon Connect is open, close it.`, 'error');
});
// A sound transfer's hold reason is not a warning: the Add sound screen says what it is doing itself.
device.on('mode', (m, why) => { pushDevice(); if (m === 'observe' && why && why !== device.held) ui.status(why, 'warn'); });
let pushTimer = null;
const pushSoon = () => { if (!pushTimer) pushTimer = setTimeout(() => { pushTimer = null; pushDevice(); }, 30); };
device.on('change', pushSoon);
device.on('synced', pushSoon);
device.on('journal', pushSoon);
device.on('log', m => ui.status(m));
device.on('model', pushDevice);
device.on('orba1', waiting => { pushDevice(); if (waiting && device.status !== 'ready') ui.status(ORBA1_FOUND, 'warn'); });

// ---- core actions -------------------------------------------------------------------------
const st = () => store.get().device.state;
const ready = s => s.device.status === 'ready';
const control = s => ready(s) && s.device.mode === 'control';
const def = d => actions.define(d);

// The first Orba (docs/ORBA1.md): its control link is a serial port, which a browser opens only after a click and its
// own chooser. Offered while no Orba is connected; never from a key, the Remote or outside control.
def({ id: 'device.connectOrba1', label: 'Connect an Orba 1', group: 'Orba', noKey: true, external: false,
  enabled: s => !flags.mock && s.device.status !== 'ready' && transport.orba1Possible === true,
  run: async () => {
    try { await transport.connectOrba1(); }
    catch (e) {
      if (e?.name === 'NotFoundError') { ui.status('No Orba 1 was picked. Plug it in with USB, turn it on, and press Connect an Orba 1 again.', 'warn'); return; }
      throw new Error(`The Orba 1 could not be opened: ${e?.message || e}. Close other programs that use it, then try again.`);
    }
  } });

// Control off after several failed replies: Try again reads the Orba once and turns Control back on when it answers.
def({ id: 'device.resumeControl', label: 'Try again', group: 'Orba', noKey: true, enabled: () => device.canResume,
  run: async () => {
    const ok = await device.resumeControl();
    pushDevice();
    ui.status(ok ? 'Orba Control Enabled: the app can change your Orba again.' : 'Your Orba still did not answer every time. Check the cable, or unplug the Orba and plug it in again.', ok ? 'info' : 'warn');
  } });

for (const p of PARTS_UI) {
  def({ id: `part.${p.key}`, label: `${p.name} part`, group: 'Parts', enabled: control,
    run: async () => { await device.set('activePart', p.idx, { journal: false }); ui.status(`${p.name} part.`); } });
}
def({ id: 'transport.play', label: 'Play loop', group: 'Looper', enabled: control, run: () => device.transport('play') });
def({ id: 'transport.pause', label: 'Pause loop', group: 'Looper', enabled: control, run: () => device.transport('pause') });
def({ id: 'transport.playPause', label: 'Play / pause', group: 'Looper', enabled: control,
  run: () => device.transport(st().transportState === 0 ? 'play' : 'pause') });
def({ id: 'looper.recordToggle', label: 'Record / overdub', group: 'Looper', enabled: control,
  run: async () => { await device.transport('recordOverdub'); ui.status('Looper: record / overdub.'); } });
def({ id: 'looper.eraseActive', label: 'Erase this part’s loop', group: 'Looper', enabled: control, danger: 'confirm', external: false,
  confirmTitle: 'Erase this part’s loop?', confirmBody: 'This deletes the loop for the active part on the Orba. Other parts keep their loops. This cannot be undone.', confirmLabel: 'Erase this part',
  run: () => device.transport('eraseActiveLoop', { confirmed: true }) });   // only reached after ui.confirm (danger)
def({ id: 'looper.eraseSong', label: 'Erase the whole song', group: 'Looper', enabled: control, danger: 'confirm', external: false,
  confirmTitle: 'Erase the whole song?', confirmBody: 'This deletes the loops for all four parts on the Orba. This cannot be undone.', confirmLabel: 'Erase all 4 parts',
  run: () => device.transport('eraseSong', { confirmed: true }) });

const bpm = () => (st().tempo ?? 12000) / 100;
const setBpm = async v => { const c = Math.max(50, Math.min(200, Math.round(v))); await device.set('tempo', c * 100); ui.status(`Tempo ${c} BPM.`); };
def({ id: 'tempo.up', label: 'Tempo up', group: 'Tempo', enabled: control, burstMs: 120, run: () => setBpm(bpm() + 1) });
def({ id: 'tempo.down', label: 'Tempo down', group: 'Tempo', enabled: control, burstMs: 120, run: () => setBpm(bpm() - 1) });
def({ id: 'tempo.set', label: 'Set tempo', group: 'Tempo', enabled: control, noKey: true, run: ({ bpm: v } = {}) => {
  if (!Number.isFinite(Number(v)) || v === null || v === '') throw new Error('Say which tempo (50–200 BPM).');
  return setBpm(Number(v));
} });
const taps = [];
def({ id: 'tempo.tap', label: 'Tap tempo', group: 'Tempo', enabled: control, burstMs: 80, run: async () => {
  const now = performance.now();
  if (taps.length && now - taps.at(-1) > 2000) taps.length = 0;
  taps.push(now);
  if (taps.length < 3) { ui.status(`Tap ${4 - taps.length} more time${taps.length === 2 ? '' : 's'}…`); return; }
  const iv = taps.slice(1).map((t, i) => t - taps[i]).slice(-4);
  await setBpm(60000 / (iv.reduce((a, b) => a + b, 0) / iv.length));
} });

// Key and scale writes from the keys, Play and the Lead choice run one after another (review 2026-12-08: a Lead press
// right after a key change must not write the old key back while the new one is still being sent).
let keyChain = Promise.resolve();
const inKeyOrder = fn => { const run = keyChain.then(fn, fn); keyChain = run.catch(() => {}); return run; };
const keyScale = (root, scale) => inKeyOrder(async () => { await device.setKeyScale(root, scale); ui.status(`${keyName(root)} ${SCALES[scale]}.`); });
// The Play screen's Lead choice: saved even with the Orba away; sent now only with Control on (it reads the key and scale
// the device holds when its turn comes).
def({ id: 'key.leadAll', label: 'Lead: all 7 notes or 5', group: 'Key', noKey: true,
  run: ({ all } = {}) => inKeyOrder(() => applyLeadAll({ all, device, control: control(store.get()), save: saveSettings, status: t => ui.status(t) })) });
def({ id: 'key.up', label: 'Key up', group: 'Key', enabled: control, run: () => keyScale((rootOf(st().key) + 1) % 12, st().scale ?? 0) });
def({ id: 'key.down', label: 'Key down', group: 'Key', enabled: control, run: () => keyScale((rootOf(st().key) + 11) % 12, st().scale ?? 0) });
def({ id: 'key.set', label: 'Set key and scale', group: 'Key', enabled: control, noKey: true, run: ({ root, scale } = {}) => keyScale(root ?? rootOf(st().key), scale ?? st().scale ?? 0) });
def({ id: 'scale.next', label: 'Next scale', group: 'Key', enabled: control, run: () => keyScale(rootOf(st().key), ((st().scale ?? 0) + 1) % 11) });
def({ id: 'scale.prev', label: 'Previous scale', group: 'Key', enabled: control, run: () => keyScale(rootOf(st().key), ((st().scale ?? 0) + 10) % 11) });

const activeKey = () => PART_KEYS[st().activePart ?? 0];
const QNAMES = ['As played', 'Snap to grid', 'Swing groove'];
def({ id: 'quantize.cycle', label: 'Quantize (active part)', group: 'Timing', enabled: control, run: async () => {
  const p = activeKey(); const v = ((st()[`quantize.${p}`] ?? 0) + 1) % 3;
  await device.set(`quantize.${p}`, v); ui.status(`${PART_NAMES[p]} quantize: ${QNAMES[v]}.`);
} });
const MNAMES = ['off', 'on while recording', 'always on'];
def({ id: 'metronome.cycle', label: 'Metronome', group: 'Timing', enabled: control, run: async () => {
  const v = ((st().metronome ?? 0) + 1) % 3; await device.set('metronome', v); ui.status(`Metronome ${MNAMES[v]}.`);
} });
// Undo never rewrites a persistent Orba device setting (safety rule 6): those go back only through
// the Advanced confirm on the Settings screen, whatever the source (U, pipe, CLI, hotkey).
// It is also off while a My sounds job runs (send, load, check or listing), even between its steps when
// the Orba is in control for a moment: an undo could select a sound in the middle of the job.
const ADVANCED_IDS = new Set(['midiMode', 'pitchBendRange', 'haptics', 'usbPortLayout', 'speaker']);
// loadNext: a new sound's load is next after its send (the send's job is idle for a moment meanwhile).
const addSoundIdle = s => { const p = s.addSound?.job?.phase; return (!p || p === 'idle') && !s.addSound?.loadNext; };
def({ id: 'undo', label: 'Undo last change', group: 'General', enabled: s => control(s) && s.device.journal > 0 && addSoundIdle(s), run: async () => {
  const top = device.journal.at(-1);
  if (top && ADVANCED_IDS.has(top.id)) {
    throw new Error(`The last change was an Orba device setting (${top.label || top.id}). Change it back on the Settings screen, under the Orba settings.`);
  }
  const e = await device.undo();
  // skipped: the sound before that change is not known, so nothing was put back (device.undo).
  if (e?.skipped) ui.status(`Could not undo ${e.label}: the sound before it is not known, so it was left as it is. Pick it on the Sounds screen.`, 'warn');
  else ui.status(e ? `Undid: ${e.label}.` : 'Nothing to undo.');
} });
// Panic is always available: the part ports can still be open while the status is 'connecting'
// or 'error', and that is exactly when notes get stuck. It also ends a running replay or sound
// preview first, or their next notes would follow within a few milliseconds. Then one all-off path.
const panicNow = () => {
  try { const cap = ctx.engines.capture; if (cap?.isReplaying?.()) cap.stopReplay(); } catch (e) { console.error('panic replay', e); }
  try { ctx.engines.library?.stopAudition?.(); } catch (e) { console.error('panic audition', e); }
  try { ctx.engines.addsound?.stopPreview?.(); } catch (e) { console.error('panic add-sound preview', e); }
  // --- feature packages (merged 2026-12-08): each stops what it plays and sends the note-offs for notes it started ---
  try { ctx.engines.practice?.stopAll?.(); } catch (e) { console.error('panic practice', e); }   // --- practice --- PC-to-Orba pads, arpeggiator, beats, ear tone
  try { ctx.engines.songs?.stop?.('Stopped (Stop all sound).'); } catch (e) { console.error('panic songs', e); }   // --- songs --- a song or a MIDI file
  try { ctx.engines.pads?.stopAll?.(); } catch (e) { console.error('panic pads', e); }   // --- pads --- the PC pads and the music program
  try { ctx.engines.drumkit?.stopNotes?.(); } catch (e) { console.error('panic drum kit pads', e); }   // --- drumkit --- Play pad
  // --- end feature packages ---
  if (ctx.engines.notes?.allOff) ctx.engines.notes.allOff(); else device.panic();
};
// While a sound transfer holds the Orba, the device keeps the all-notes-off and sends it when the hold ends.
def({ id: 'panic', label: 'Stop all sound', group: 'General', enabled: () => true, burstMs: 0, run: () => {
  const held = device.held;
  panicNow();
  ui.status(held ? 'The Orba is busy with a sound transfer. All notes off will be sent to it when the transfer ends.' : 'Stopped all sound.');
} });
// Closing or reloading the window must not leave notes sounding (audition, replay, port check),
// and a settings save still waiting on its debounce (a mute's saved level, a key remap) goes out now.
// While a sound is being sent, loaded or checked on the Orba (a check reads files, so one can be
// open), or the Orba is listed, closing or reloading asks first (the main process shows the question).
// P4b2b: a remove too ('removing'), also while it writes its start records before its job starts (removeStarting), so
// a reload then asks the remove question in main and waits for the run to stop.
const UNLOAD_GUARDED = new Set(['sending', 'loading', 'checking', 'listing', 'removing']);
const unloadPhase = as => (as?.removeStarting === true ? 'removing' : as?.job?.phase);
window.addEventListener('beforeunload', e => {
  const jp = unloadPhase(store.get().addSound);
  if (UNLOAD_GUARDED.has(jp)) { e.preventDefault(); e.returnValue = ''; }
  else if (['checking', 'sending', 'loading'].includes(store.get().drumKit?.phase)) { e.preventDefault(); e.returnValue = ''; }   // --- drumkit ---
  // The web version: a tab closed while Note history records loses the recording (a download cannot start now).
  else if (web && ['starting', 'recording', 'saving'].includes(store.get().history?.rec?.phase)) { e.preventDefault(); e.returnValue = ''; }
  try { device.panic(); } catch { /* no ports */ }
  if (saveTimer) {
    clearTimeout(saveTimer); saveTimer = null;
    try { host.setSettings(store.get().settings)?.catch?.(() => {}); } catch { /* best effort */ }
  }
});

// ---- shell ----------------------------------------------------------------------------------
const nav = $('#nav');
const main = $('#main');
let current = null;
// The first Orba (docs/ORBA1.md): what a screen cannot do with it, said above the screen while one is connected.
const ORBA1_NOTES = Object.freeze({
  mix: 'The mix (volume, reverb and delay for each part) is for the Orba 2. The Orba 1 is not mixed from this app.',
  looper: 'On an Orba 1 the app can press Record, Play and Pause, but it cannot read the looper\'s state: watch the Orba itself.',
  scenes: 'Factory scenes use Orba 2 sounds, so they do not load on an Orba 1. Your own scenes keep tempo and quantize.',
  songs: 'Songs made for the Orba 2 use its sounds: on an Orba 1 the notes play with the sounds loaded now.',
  drumkit: 'Making your own drum kit is for the Orba 2. The Orba 1 has no sound files.',
});
const modelNote = h('p', { class: 'model-note', role: 'note', hidden: true });
function paintModelNote() {
  const words = store.get().device.model === 'orba1' && store.get().device.status === 'ready' ? ORBA1_NOTES[current?.id] : null;
  modelNote.hidden = !words;
  modelNote.textContent = words || '';
  if (words && modelNote.parentNode !== main) main.prepend(modelNote);
}
function showView(id) {
  const v = VIEWS.find(x => x.id === id) || VIEWS[0];
  if (current?.unmount) { try { current.unmount(); } catch (e) { console.error(e); } }
  clear(main);
  current = v;
  store.set({ ui: { ...store.get().ui, view: v.id } });
  for (const b of nav.querySelectorAll('button[data-view]')) {
    if (b.dataset.view === v.id) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  const el = h('section', { class: 'view', 'aria-label': v.title });
  main.append(el);
  try { v.mount(el, ctx); } catch (e) { console.error(e); el.append(h('div', { class: 'empty' }, `This screen failed to load: ${e.message}`)); }
  main.prepend(modelNote);
  paintModelNote();
  main.scrollTop = 0;
  if (!flags.screenshot) saveSettings({ lastView: v.id });
}
ctx.showView = showView;
/**
 * SPEC 3.1: My sounds ('mine') or the grid of every sound ('all') on the Sounds page. Shown on the Sounds page
 * already, only the mode changes (the view swaps its one child; the page is not mounted again).
 */
function showSounds(mode) {
  store.set({ ui: withSoundsMode(store.get().ui, mode) });
  if (store.get().ui.view !== 'sounds' || current?.id !== 'sounds') showView('sounds');
}
ctx.showSounds = showSounds;
def({ id: 'sounds.mine', label: 'My sounds', group: 'Screens', burstMs: 150, run: () => showSounds('mine') });
def({ id: 'sounds.all', label: 'All sounds', group: 'Screens', burstMs: 150, noKey: true, run: () => showSounds('all') });
// The Sounds screen's listing (feedback 2026-12-08): read-only, with its own confirm, run in My sounds.
def({ id: 'sounds.listOrba', label: LIST_ORBA_LABEL, group: 'Sounds', burstMs: 500, noKey: true, external: false, run: () => listFromSounds(ctx) });
// The screen buttons live in their own scroll box, so Panic and the mode box below them stay in
// view at every window size and UI scale.
const navList = h('div', { class: 'nav-list' });
nav.querySelector('.spacer').before(navList);
const viewKeys = id => [].concat(keymap()[`view.${id}`] ?? []).filter(Boolean);
// Alt+1..9 reach the first nine screens and Alt+0 the tenth (input.js), so later ones show no Alt hint.
const altHint = i => (i < 10 ? `Alt+${(i + 1) % 10}` : '');
const navTitle = (v, i) => { const k = viewKeys(v.id); return `${v.title}${k.length ? ` (${prettyKey(k)})` : ''}${i < 10 ? ` — ${altHint(i)}` : ''}`; };
VIEWS.forEach((v, i) => {
  def({ id: `view.${v.id}`, label: `Show ${v.title}`, group: 'Screens', burstMs: 150, run: () => showView(v.id) });
  const k = viewKeys(v.id);
  const b = h('button', { type: 'button', 'data-view': v.id, title: navTitle(v, i) },
    h('span', { class: 'ic', 'aria-hidden': 'true' }, v.icon), h('span', { class: 'nm' }, v.title), h('span', { class: 'kb' }, k.length ? prettyKey(k) : altHint(i)));
  b.addEventListener('click', () => showView(v.id));
  navList.append(b);
});
document.addEventListener('orba:view-index', e => VIEWS[e.detail] && showView(VIEWS[e.detail].id));

// Header slots + nav mode box + dock are painted from the store.
const dock = $('#dock');
const partBtns = PARTS_UI.map(p => {
  const b = ui.actionButton(`part.${p.key}`, { label: p.name, cls: `part-${p.key}` });
  b.style.borderColor = `var(--${p.key})`;
  return [p, b];
});
// Record / Play keep their symbol at every size; the word hides in the narrowest layout, so the
// accessible name is set explicitly.
const symLabel = (sym, word) => [h('span', { class: 'sym', 'aria-hidden': 'true' }, sym), h('span', { class: 'lbl' }, ` ${word}`)];
// The mode box's parts are made once (paintChrome only changes their text), so a press on Try again is never lost.
const modeLabel = h('b', {}, '');
const modeWhy = h('span', { class: 'why' }, '');
const resumeBtn = ui.actionButton('device.resumeControl', { label: 'Try again (enable Orba Control)', cls: 'resume', showKey: false });
resumeBtn.hidden = true;
const orba1Btn = ui.actionButton('device.connectOrba1', { label: 'Connect an Orba 1', cls: 'resume', showKey: false });
orba1Btn.hidden = true;
const recBtn = ui.actionButton('looper.recordToggle', { label: symLabel('●', 'Record'), cls: 'rec' });
recBtn.setAttribute('aria-label', 'Record / overdub');
const playBtn = ui.actionButton('transport.playPause', { label: symLabel('▶', 'Play') });
let playShown = null;
const paintPlay = paused => {
  if (playShown === paused) return;
  playShown = paused;
  clear(playBtn.querySelector('span')).append(...symLabel(paused ? '▶' : '❚❚', paused ? 'Play' : 'Pause'));
  playBtn.setAttribute('aria-label', paused ? 'Play loop' : 'Pause loop');
};
paintPlay(true);
const panicBtn = ui.actionButton('panic', { label: 'Stop all sound', cls: 'stop-all' });
dock.append(...partBtns.map(([, b]) => b), h('div', { id: 'dockInfo', class: 'slot', 'aria-live': 'polite' }), recBtn, playBtn);
$('#dockExtra')?.append(orba1Btn, resumeBtn, panicBtn);
// The window's own "?" (top left): what the top bar, the screen list, the Control box and the bottom bar are.
$('#brand')?.append(ui.help('app.window', { cls: 'help-brand' }));

// Looper state names come from core/registers.js (seen on this unit: 0 stopped, 2 recording).
// Every other value is shown as "State N" until it has been seen on hardware.
const transportName = ts => TRANSPORT_STATE_NAMES[ts] ?? `State ${ts}`;
function paintChrome(s) {
  const d = s.device, ds = d.state;
  const conn = $('#slotConn');
  const ok = d.status === 'ready';
  const one = d.model === 'orba1';
  // look.css hides the Orba 2-only buttons (My sounds, List what is on my Orba) while an Orba 1 is connected.
  if (one && ok) document.documentElement.dataset.model = 'orba1'; else delete document.documentElement.dataset.model;
  paintModelNote();
  const connText = ok ? (flags.mock ? (one ? 'Simulated Orba 1' : 'Simulated Orba') : one ? 'Orba 1 · USB' : 'Orba 2 · USB') : d.status === 'connecting' ? 'Connecting…' : d.status === 'error' ? 'Connection problem' : 'Not connected';
  conn.title = connText;   // the narrowest layout shows only the dot
  clear(conn).append(h('span', { class: `dot ${ok ? (d.mode === 'control' ? 'ok' : 'warn') : d.status === 'error' ? 'bad' : ''}` }),
    h('span', { class: 'v' }, connText));
  clear($('#slotBattery')).append(h('span', { class: 'k' }, 'Battery'), h('span', { class: 'v' }, ds.battery != null ? `${ds.battery}%` : '—'));
  clear($('#slotTempo')).append(h('span', { class: 'k' }, 'Tempo'), h('span', { class: 'v' }, ds.tempo ? `${(ds.tempo / 100).toFixed(0)} BPM` : '—'));
  clear($('#slotKey')).append(h('span', { class: 'k' }, 'Key'), h('span', { class: 'v' }, ds.key != null ? `${keyName(ds.key)} ${SCALES[ds.scale] ?? ''}` : '—'));
  const mode = $('#modeBox');
  // While a sound transfer holds the Orba the box says Busy (with the hold's reason), not Read-only.
  const held = d.mode !== 'control' ? device.held : null;
  // Plain words (feedback 2026-12-16): Control on = the app can change the Orba; Control off = it only watches.
  const why = d.mode === 'control' ? CONTROL_ON_WHY : held ? held : controlOffReason({ ...d, held });
  // The full text: short windows show the box on one line and cut it (look.css).
  mode.title = d.mode === 'control' ? `Orba Control Enabled. ${why}` : held ? `Busy: ${why}` : `Orba Control Disabled: the app can only watch your Orba. ${why}`;
  mode.classList.toggle('ctl', d.mode === 'control');
  // Try again is made once and only shown or hidden: a button made again on every paint can lose a click.
  resumeBtn.hidden = !device.canResume;
  orba1Btn.hidden = !actions.isEnabled('device.connectOrba1');
  if (!modeLabel.isConnected) clear(mode).append(modeLabel, modeWhy);
  modeLabel.textContent = d.mode === 'control' ? 'Orba Control Enabled' : held ? 'Busy:' : 'Orba Control Disabled';
  modeWhy.textContent = why;
  for (const [p, b] of partBtns) b.classList.toggle('on', ok && PART_KEYS[ds.activePart] === p.key);
  const ts = ds.transportState ?? 0;
  recBtn.classList.toggle('on', ok && isRecordingState(ts));
  paintPlay(ts === 0);
  clear($('#dockInfo')).append(h('span', { class: 'k' }, 'Looper'), h('span', { class: 'v' }, !ok ? '—' : ds.transportState == null ? 'not shown by this Orba' : `${transportName(ts)}${ds.loopPresent ? ' · loop saved' : ''}`));
  // aria-disabled, never the native disabled property: a focused button must keep the focus. C1 (SPEC 3.3): never
  // in the My sounds frame (.wz) or the Sounds grid (.snd): they hide a press they cannot run and say why, and
  // are never dimmed.
  syncActionButtons();
}
function syncActionButtons() {
  for (const b of document.querySelectorAll('button[data-action]')) if (!b.closest('.wz, .snd')) setActionDisabled(b, !actions.isEnabled(b.dataset.action));
}
store.subscribe(paintChrome, ['device', 'settings']);
// Undo and Load on the Sounds screen are off while an Add sound job runs: when a job starts or ends,
// every action button shows its availability again (the device may not change at that moment).
let lastJobPhase = store.get().addSound?.job?.phase;
store.subscribe(s => {
  const p = s.addSound?.job?.phase;
  if (p === lastJobPhase) return;
  lastJobPhase = p;
  syncActionButtons();
}, ['addSound']);

// Key hints follow remaps at once (nav buttons, and every action button made by ui.actionButton).
let lastKeymap = store.get().settings.keymap;
store.subscribe(s => {
  if (s.settings.keymap === lastKeymap) return;
  lastKeymap = s.settings.keymap;
  refreshActionKeys();
  const km = keymap();
  VIEWS.forEach((v, i) => {
    const b = nav.querySelector(`button[data-view="${v.id}"]`);
    if (!b) return;
    const k = viewKeys(v.id);
    const kb = b.querySelector('.kb');
    if (kb) kb.textContent = k.length ? prettyKey(k) : altHint(i);
    b.title = navTitle(v, i);
  });
  for (const kb of document.querySelectorAll('button[data-action] .kb[data-keyhint]')) {
    kb.textContent = prettyKey([].concat(km[kb.closest('button').dataset.action] ?? []).filter(Boolean));
  }
}, ['settings']);

// Appearance settings
function applyAppearance(s) {
  document.documentElement.dataset.contrast = s.settings.contrast;
  document.documentElement.dataset.motion = s.settings.motion;
  // The "?" buttons (help.js): shown unless Settings > Appearance hides them.
  const helpOn = s.settings.showHelp !== false;
  if (document.documentElement.dataset.help !== (helpOn ? 'on' : 'off')) { document.documentElement.dataset.help = helpOn ? 'on' : 'off'; if (!helpOn) ui.closeHelp(); }
  host.setZoom(s.settings.uiScale || 1);
}
store.subscribe(applyAppearance, ['settings']);
applyAppearance(store.get());

// ---- the web version (docs/WEB.md) -------------------------------------------------------------
// Desktop-only actions keep their keys and names, but say where they are instead of running: their buttons are hidden
// (web/web.css), and a key or a remap reaches only these words. Defined after the engines, so these win.
const WEB_DESKTOP_ONLY = Object.freeze({
  'sounds.mine': 'My sounds adds and removes sounds on your Orba, so it is in the desktop app only.',
  'sounds.listOrba': 'Listing the sounds on your Orba reads its files, so it is in the desktop app only.',
  'view.drumkit': 'Making your own drum kit for your Orba is in the desktop app.',
  'songs.saveFromOrba': 'Saving the song on your Orba reads its files, so it is in the desktop app only.',
  'capture.openFolder': 'This page saves files as downloads: they are in your Downloads folder.',
  'capture.revealLast': 'This page saves files as downloads: they are in your Downloads folder.',
  'history.showSaved': 'This page saves files as downloads: they are in your Downloads folder.',
  'looper.revealObservations': 'The looper notes stay in this browser; the desktop app keeps them as a file.',
  // A page cannot set the browser's zoom: the browser's own keys do it (Settings says so).
  'settings.uiScale.set': 'Hold Ctrl and press + or − to change the size of this page. Ctrl and 0 puts it back.',
  'settings.uiScale.up': 'Hold Ctrl and press + to make this page bigger.',
  'settings.uiScale.down': 'Hold Ctrl and press − to make this page smaller.',
  'settings.uiScale.reset': 'Hold Ctrl and press 0 to put this page back to its usual size.',
});
// While an Orba 1 is connected, the actions that need the Orba 2's sound files say so instead of running.
const ORBA1_ONLY_ORBA2 = Object.freeze({
  'sounds.mine': 'My sounds puts sound files on an Orba 2. The Orba 1 has no sound files.',
  'sounds.listOrba': 'Listing reads the files on an Orba 2. The Orba 1 has none: its stock sounds are all in the list.',
  'view.drumkit': 'Making your own drum kit is for the Orba 2.',
  'songs.saveFromOrba': 'Saving the Orba\'s song reads a file on an Orba 2. The Orba 1 has no such file.',
});
function installOrba1Words() {
  const one = () => device.model === 'orba1' && device.status === 'ready';
  for (const [id, words] of Object.entries(ORBA1_ONLY_ORBA2)) {
    const had = actions.get(id);
    if (!had) continue;
    def({ ...had, enabled: s => one() || (had.enabled ? had.enabled(s) : true), run: (args, c) => (one() ? ui.status(words, 'warn') : had.run(args, c)) });
  }
}
function installWebOnly() {
  for (const [id, words] of Object.entries(WEB_DESKTOP_ONLY)) {
    const had = actions.get(id);
    def({ id, label: had?.label || (id === 'view.drumkit' ? 'Show My drum kit' : id), group: had?.group || 'Screens', burstMs: 150, noKey: had?.noKey, external: had?.external, run: () => ui.status(words, 'warn') });
  }
  // Files dropped on the page (web-host.js): MIDI files for Songs, sound files for Pads. An open list of them shows them at once.
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  document.addEventListener('orba:dropped', async e => {
    const { audio = 0, midi = 0, skipped = [] } = e.detail || {};
    const got = [midi ? `${plural(midi, 'MIDI file')} for Songs (Play a MIDI file)` : '', audio ? `${plural(audio, 'sound file')} for Pads` : ''].filter(Boolean);
    const left = skipped.length ? ` Not used: ${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? '…' : ''} (only MIDI files up to 2 MB and sound files up to 50 MB).` : '';
    // The open list first (its own count line), then what was added, so that line is the one left showing.
    const sg = store.get().songs;
    const ps = ctx.engines.pads?.screen;
    try {
      if (midi && sg?.step === 'midi' && sg.midi?.folder === 'dropped') await actions.run('songs.midiFolder', { key: 'dropped' }, { source: 'click' });
      if (audio && ps?.step === 'list' && ps.src === 'dropped') await actions.run('pads.source', { key: 'dropped' }, { source: 'click' });
    } catch (err) { console.error('dropped files', err); }
    ui.status(got.length ? `Added ${got.join(' and ')}.${left}` : `Nothing was added.${left}`, got.length ? 'info' : 'warn');
  });
}

// ---- engines, library, device ------------------------------------------------------------
// SPEC 5.1, simulated runs only: MockConn1 (--mock-connect) goes to main before the first library scan,
// and the engine copies it onto the simulated Orba (=orba|checked); --mock-sounds seeds the sound store.
if (flags.mock && flags.mockConnect) {
  try {
    const mc = mockConnectSound();
    await host.mockConnect({ presetName: mc.presetName, presetBytes: mc.presetBytes, samples: Object.fromEntries(mc.samples) });
    ctx.mockConnectSound = mc;
  } catch (e) { console.error('mock connect', e); }
}
if (flags.mock && flags.mockSounds > 0) {
  // --mock-sound-parts: Lead and Chord sounds among them (each sound's part in turn; Bass when left out).
  try { for (const s of mockStoreSounds(flags.mockSounds, { parts: flags.mockSoundParts || [] })) await host.sounds.save(s); } catch (e) { console.error('mock sounds', e); }
}
// --mock --mock-readonly: once the simulated Orba is ready, it stays out of control (core/device.js observe).
if (flags.mock && flags.mockReadonly) {
  let readonlyDone = false;
  store.subscribe(s => {
    if (readonlyDone || s.device?.status !== 'ready') return;
    readonlyDone = true;
    device.observe('Simulated: read-only');
  }, ['device']);
}
for (const eng of ENGINES) {
  try { ctx.engines[eng.id] = await eng.install(ctx); } catch (e) { console.error('engine', eng.id, e); }
}
if (web) installWebOnly();
installOrba1Words();
refreshActionKeys();
showView(store.get().ui.view);
paintChrome(store.get());
host.scanLibrary().then(lib => store.set({ library: { ...lib, loaded: true } })).catch(e => ui.status(`Could not read the sound library: ${e.message}`, 'warn'));
device.init().catch(e => ui.status(`MIDI is not available: ${e.message}`, 'error'));
if (flags.mock) window.__orba = ctx;   // for debugging and UI tests: simulated runs only (P5), never with a real Orba
