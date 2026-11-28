// Orba 2 Studio — renderer bootstrap: device, store, actions, input, shell, views, engines.
import { OrbaDevice } from '../core/device.js';
import { OrbaTransport } from '../core/transport.js';
import { MockTransport } from '../core/mock.js';
import { PART_KEYS, PART_NAMES, SCALES } from '../core/registers.js';
import { keyName, rootOf } from '../core/scales.js';
import stock from '../core/vendor/stock-library.json' with { type: 'json' };
import { createStore } from './store.js';
import { createActions } from './actions.js';
import { createInput, DEFAULT_KEYS, prettyKey } from './input.js';
import { createUI, h, clear, PARTS_UI } from './ui.js';
import { VIEWS } from './views/index.js';
import { ENGINES } from './engines/index.js';

const $ = sel => document.querySelector(sel);
const host = window.host;
const flags = await host.flags();
const savedSettings = await host.getSettings();

// ---- stock list: the only presets we will select on the device -----------------------------
const stockFiles = new Set();
for (const list of Object.values(stock.presets)) for (const p of list) stockFiles.add(p.filename);
for (const s of stock.songs) stockFiles.add(s.filename);

const settings = {
  uiScale: 1, contrast: 'normal', motion: 'normal', speak: false, speakAll: false, earcons: true,
  burstMs: 350, keymap: {}, favorites: [], recents: [], confirmedFiles: [],
  ...savedSettings,
};
const allowedFiles = new Set([...stockFiles, ...(settings.confirmedFiles || [])]);

const store = createStore({
  device: { status: 'searching', mode: 'observe', modeReason: '', state: {}, journal: 0 },
  ui: { view: flags.view || savedSettings.lastView || 'now' },
  settings,
  library: { presets: [], songs: [], roots: [], loaded: false },
  status: { text: '', level: 'info' },
});

const transport = flags.mock ? new MockTransport({ autoplay: true }) : new OrbaTransport();
const device = new OrbaDevice(transport, {
  host: flags.mock ? null : { getBaseline: host.getBaseline, saveBaseline: host.saveBaseline, appendJournal: host.appendJournal },
  allowedFiles,
});

// ---- settings persistence -----------------------------------------------------------------
let saveTimer = null;
function saveSettings(patch) {
  store.set({ settings: { ...store.get().settings, ...patch } });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => host.setSettings(store.get().settings), 300);
}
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
});
ui = createUI({ actions, store, statusEl: $('#statusLine'), liveEl: $('#live'), getKeymap: keymap, speak });

const ctx = { store, device, actions, host, ui, flags, settings: { get: () => store.get().settings, save: saveSettings }, engines: {}, stockFiles, allowedFiles, keymap };
actions.setContext(ctx);
ctx.input = createInput({ actions, getKeymap: keymap, isTyping: e => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) && !e.target.dataset.keys });
ctx.refreshActionKeys = () => refreshActionKeys();

// ---- device → store -------------------------------------------------------------------------
const pushDevice = () => store.set({ device: { status: device.status, mode: device.mode, modeReason: device.modeReason, state: { ...device.state }, journal: device.journal.length, error: device.lastError } });
device.on('status', (s, err) => {
  pushDevice();
  if (s === 'ready') ui.status('Orba 2 connected.');
  else if (s === 'searching') ui.status('Looking for your Orba 2. Plug it in with USB and turn it on.', 'warn');
  else if (s === 'error') ui.status(`Could not talk to the Orba: ${err}. If Artiphon Connect is open, close it.`, 'error');
});
device.on('mode', (m, why) => { pushDevice(); if (m === 'observe' && why) ui.status(why, 'warn'); });
let pushTimer = null;
const pushSoon = () => { if (!pushTimer) pushTimer = setTimeout(() => { pushTimer = null; pushDevice(); }, 30); };
device.on('change', pushSoon);
device.on('synced', pushSoon);
device.on('journal', pushSoon);
device.on('log', m => ui.status(m));

// ---- core actions -------------------------------------------------------------------------
const st = () => store.get().device.state;
const ready = s => s.device.status === 'ready';
const control = s => ready(s) && s.device.mode === 'control';
const def = d => actions.define(d);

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
  run: () => device.transport('eraseActiveLoop') });
def({ id: 'looper.eraseSong', label: 'Erase the whole song', group: 'Looper', enabled: control, danger: 'confirm', external: false,
  confirmTitle: 'Erase the whole song?', confirmBody: 'This deletes the loops for all four parts on the Orba. This cannot be undone.', confirmLabel: 'Erase all 4 parts',
  run: () => device.transport('eraseSong') });

const bpm = () => (st().tempo ?? 12000) / 100;
const setBpm = async v => { const c = Math.max(50, Math.min(200, Math.round(v))); await device.set('tempo', c * 100); ui.status(`Tempo ${c} BPM.`); };
def({ id: 'tempo.up', label: 'Tempo up', group: 'Tempo', enabled: control, burstMs: 120, run: () => setBpm(bpm() + 1) });
def({ id: 'tempo.down', label: 'Tempo down', group: 'Tempo', enabled: control, burstMs: 120, run: () => setBpm(bpm() - 1) });
def({ id: 'tempo.set', label: 'Set tempo', group: 'Tempo', enabled: control, run: ({ bpm: v }) => setBpm(v) });
const taps = [];
def({ id: 'tempo.tap', label: 'Tap tempo', group: 'Tempo', enabled: control, burstMs: 80, run: async () => {
  const now = performance.now();
  if (taps.length && now - taps.at(-1) > 2000) taps.length = 0;
  taps.push(now);
  if (taps.length < 3) { ui.status(`Tap ${4 - taps.length} more time${taps.length === 2 ? '' : 's'}…`); return; }
  const iv = taps.slice(1).map((t, i) => t - taps[i]).slice(-4);
  await setBpm(60000 / (iv.reduce((a, b) => a + b, 0) / iv.length));
} });

const keyScale = async (root, scale) => { await device.setKeyScale(root, scale); ui.status(`${keyName(root)} ${SCALES[scale]}.`); };
def({ id: 'key.up', label: 'Key up', group: 'Key', enabled: control, run: () => keyScale((rootOf(st().key) + 1) % 12, st().scale ?? 0) });
def({ id: 'key.down', label: 'Key down', group: 'Key', enabled: control, run: () => keyScale((rootOf(st().key) + 11) % 12, st().scale ?? 0) });
def({ id: 'key.set', label: 'Set key and scale', group: 'Key', enabled: control, run: ({ root, scale }) => keyScale(root ?? rootOf(st().key), scale ?? st().scale ?? 0) });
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
def({ id: 'undo', label: 'Undo last change', group: 'General', enabled: s => control(s) && s.device.journal > 0, run: async () => {
  const e = await device.undo(); ui.status(e ? `Undid: ${e.label}.` : 'Nothing to undo.');
} });
def({ id: 'panic', label: 'Panic: all notes off', group: 'General', enabled: ready, burstMs: 0, run: () => { device.panic(); ctx.engines.notes?.allOff?.(); ui.status('All notes off.'); } });

// ---- shell ----------------------------------------------------------------------------------
const nav = $('#nav');
const main = $('#main');
let current = null;
function showView(id) {
  const v = VIEWS.find(x => x.id === id) || VIEWS[0];
  if (current?.unmount) { try { current.unmount(); } catch (e) { console.error(e); } }
  clear(main);
  current = v;
  store.set({ ui: { ...store.get().ui, view: v.id } });
  for (const b of nav.querySelectorAll('button[data-view]')) b.toggleAttribute('aria-current', false) || b.removeAttribute('aria-current');
  nav.querySelector(`button[data-view="${v.id}"]`)?.setAttribute('aria-current', 'page');
  const el = h('section', { class: 'view', 'aria-label': v.title });
  main.append(el);
  try { v.mount(el, ctx); } catch (e) { console.error(e); el.append(h('div', { class: 'empty' }, `This screen failed to load: ${e.message}`)); }
  main.scrollTop = 0;
  if (!flags.screenshot) saveSettings({ lastView: v.id });
}
ctx.showView = showView;
VIEWS.forEach((v, i) => {
  def({ id: `view.${v.id}`, label: `Show ${v.title}`, group: 'Screens', burstMs: 150, run: () => showView(v.id) });
  const key = keymap()[`view.${v.id}`];
  const b = h('button', { type: 'button', 'data-view': v.id, title: `${v.title}${key ? ` (${prettyKey(key)})` : ''} — Alt+${i + 1}` },
    h('span', { class: 'ic', 'aria-hidden': 'true' }, v.icon), h('span', {}, v.title), h('span', { class: 'kb' }, key ? prettyKey(key) : `Alt+${i + 1}`));
  b.addEventListener('click', () => showView(v.id));
  nav.querySelector('.spacer').before(b);
});
document.addEventListener('orba:view-index', e => VIEWS[e.detail] && showView(VIEWS[e.detail].id));

// Header slots + nav mode box + dock are painted from the store.
const dock = $('#dock');
const partBtns = PARTS_UI.map(p => {
  const b = ui.actionButton(`part.${p.key}`, { label: p.name, cls: `part-${p.key}` });
  b.style.borderColor = `var(--${p.key})`;
  return [p, b];
});
const recBtn = ui.actionButton('looper.recordToggle', { label: '● Record', cls: 'rec' });
const playBtn = ui.actionButton('transport.playPause', { label: '▶ Play' });
const panicBtn = ui.actionButton('panic', { label: 'Panic' });
dock.append(...partBtns.map(([, b]) => b), h('div', { id: 'dockInfo', class: 'slot', 'aria-live': 'polite' }), recBtn, playBtn);
$('#dockExtra')?.append(panicBtn);

const TSTATE = { 0: 'Stopped', 1: 'Recording', 2: 'Playing', 3: 'Overdubbing' };
function paintChrome(s) {
  const d = s.device, ds = d.state;
  const conn = $('#slotConn');
  const ok = d.status === 'ready';
  clear(conn).append(h('span', { class: `dot ${ok ? (d.mode === 'control' ? 'ok' : 'warn') : d.status === 'error' ? 'bad' : ''}` }),
    h('span', { class: 'v' }, ok ? (flags.mock ? 'Simulated Orba' : 'Orba 2 · USB') : d.status === 'connecting' ? 'Connecting…' : d.status === 'error' ? 'Connection problem' : 'Not connected'));
  clear($('#slotBattery')).append(h('span', { class: 'k' }, 'Battery'), h('span', { class: 'v' }, ds.battery != null ? `${ds.battery}%` : '—'));
  clear($('#slotTempo')).append(h('span', { class: 'k' }, 'Tempo'), h('span', { class: 'v' }, ds.tempo ? `${(ds.tempo / 100).toFixed(0)} BPM` : '—'));
  clear($('#slotKey')).append(h('span', { class: 'k' }, 'Key'), h('span', { class: 'v' }, ds.key != null ? `${keyName(ds.key)} ${SCALES[ds.scale] ?? ''}` : '—'));
  const mode = $('#modeBox');
  clear(mode).append(h('b', {}, d.mode === 'control' ? 'Control on' : 'Read-only'), d.mode === 'control' ? 'Changes are checked and can be undone (U).' : (d.modeReason || 'Waiting for the Orba.'));
  for (const [p, b] of partBtns) b.classList.toggle('on', ok && PART_KEYS[ds.activePart] === p.key);
  const ts = ds.transportState ?? 0;
  recBtn.classList.toggle('on', ts === 1 || ts === 3);
  playBtn.querySelector('span').textContent = ts === 0 ? '▶ Play' : '❚❚ Pause';
  clear($('#dockInfo')).append(h('span', { class: 'k' }, 'Looper'), h('span', { class: 'v' }, ok ? `${TSTATE[ts] ?? `State ${ts}`}${ds.loopPresent ? ' · loop saved' : ''}` : '—'));
  for (const b of document.querySelectorAll('button[data-action]')) b.disabled = !actions.isEnabled(b.dataset.action);
}
store.subscribe(paintChrome, ['device', 'settings']);

// Appearance settings
function applyAppearance(s) {
  document.documentElement.dataset.contrast = s.settings.contrast;
  document.documentElement.dataset.motion = s.settings.motion;
  host.setZoom(s.settings.uiScale || 1);
}
store.subscribe(applyAppearance, ['settings']);
applyAppearance(store.get());

// ---- engines, library, device ------------------------------------------------------------
for (const eng of ENGINES) {
  try { ctx.engines[eng.id] = await eng.install(ctx); } catch (e) { console.error('engine', eng.id, e); }
}
refreshActionKeys();
showView(store.get().ui.view);
paintChrome(store.get());
host.scanLibrary().then(lib => store.set({ library: { ...lib, loaded: true } })).catch(e => ui.status(`Could not read the sound library: ${e.message}`, 'warn'));
device.init().catch(e => ui.status(`MIDI is not available: ${e.message}`, 'error'));
window.__orba = ctx;   // for debugging and UI tests
