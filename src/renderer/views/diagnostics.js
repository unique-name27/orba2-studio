// Diagnostics screen: connection and port names, protocol counters, a live MIDI monitor, the
// change journal (with undo), a Port Map Check that asks which part each output plays, and a
// plain-text report for help requests.
//
// installDiagnostics(ctx) is called once at startup by the earcons engine: the MIDI monitor keeps
// history from the moment the app starts, a saved port map is applied before the Orba connects,
// and every control here is an action (keys, the Looper Remote, the pipe and the CLI).
import { PART_KEYS, PART_NAMES, PART_CHANNELS, REGISTERS } from '../../core/registers.js';
import { fmtValue, baselineDiffs, labelOf } from './settings.js';

const STYLE_ID = 'diagnostics-view-css';
const RING = 200;          // messages kept per list
const LINES = 20;          // monitor lines per page
const J_PAGE = 8;          // journal entries per page
const CH_PART = { 1: 'lead', 16: 'chord', 9: 'bass', 10: 'drum' };   // per-part MIDI mode
const STREAM_CC = new Set([1, 2, 74, 112, 113]);                    // gestures that stream
const ANSWERS = [['drum', 'Drum'], ['bass', 'Bass'], ['chord', 'Chord'], ['lead', 'Lead'], ['nothing', 'Nothing']];
const NOTE = 60, VEL = 80, NOTE_MS = 400;

// ---- shared state (driven by actions, drawn by the view) -----------------------------------
const mon = { all: [], notes: [], paused: false, filter: 'all', page: 0, total: 0, missed: 0, dirty: true };
// step -1 idle, 0..3 asking, 4 done. sounding: the part whose test note is still held (or null).
const pc = { step: -1, heard: [], parts: [], result: null, sounding: null, noteTimer: null };
const jv = { page: 0 };
const listeners = new Set();
const notify = () => { for (const fn of [...listeners]) { try { fn(); } catch (e) { console.error('diagnostics view', e); } } };

const isStream = d => { const t = d[0] & 0xf0; return t === 0xd0 || t === 0xe0 || t === 0xa0 || (t === 0xb0 && STREAM_CC.has(d[1])) || d[0] === 0xf8 || d[0] === 0xfe; };
const push = (arr, e) => { arr.push(e); if (arr.length > RING) arr.shift(); };
const two = n => String(n).padStart(2, '0');
const clock = t => { const d = new Date(t); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`; };

/** "ch10 NoteOn 36 vel 100", "ch1 CC74 64", ... */
export function decodeMidi(d) {
  const s = d[0];
  if (s >= 0xf0) return ({ 0xf8: 'Clock', 0xfa: 'Start', 0xfb: 'Continue', 0xfc: 'Stop', 0xfe: 'Active sensing', 0xff: 'Reset' })[s] || `System 0x${s.toString(16)}`;
  const c = `ch${(s & 0x0f) + 1}`;
  switch (s & 0xf0) {
    case 0x80: return `${c} NoteOff ${d[1]} vel ${d[2]}`;
    case 0x90: return d[2] === 0 ? `${c} NoteOff ${d[1]} vel 0` : `${c} NoteOn ${d[1]} vel ${d[2]}`;
    case 0xa0: return `${c} PolyPressure ${d[1]} ${d[2]}`;
    case 0xb0: return `${c} CC${d[1]} ${d[2]}`;
    case 0xc0: return `${c} Program ${d[1]}`;
    case 0xd0: return `${c} Pressure ${d[1]}`;
    case 0xe0: { const v = ((d[2] << 7) | d[1]) - 8192; return `${c} PitchBend ${v > 0 ? '+' : ''}${v}`; }
    default: return Array.from(d, b => b.toString(16).padStart(2, '0')).join(' ');
  }
}
/**
 * The Orba's firmware version, read at connect (device.js _readFirmware): "not reported" when the Orba gave no
 * version. A firmware 1.3 setting that did not answer (device.js _readGated) is named, since its box is then hidden.
 */
export const firmwareWords = device => {
  const v = device.firmware?.text || (device.status === 'ready' ? 'not reported' : '—');
  return device.gatedUnreadable?.().length ? `${v} (the Orba’s own scale for each part did not answer, so it is hidden)` : v;
};
const partOfMsg = (d, midiMode) => (d[0] < 0xf0 && (midiMode == null || midiMode === 0)) ? CH_PART[(d[0] & 0x0f) + 1] || null : null;
const monList = () => (mon.filter === 'notes' ? mon.notes : mon.all);
const monPages = () => Math.max(1, Math.ceil(monList().length / LINES));

/** One shared output (firmware 1.1.17+): parts are picked by channel, so there is no order to fix. */
const isSingle = device => device.t?.ports?.layout === 'single';
const slotName = (device, i, part) => (isSingle(device) ? `Channel ${PART_CHANNELS[part]} (${PART_NAMES[part]})` : `Output ${i + 1}`);

/** Which part key the app currently sends to on physical output i (0-3), or null. On a shared
 *  port, step i tests part i's channel instead. */
function outputPart(device, i) {
  const ports = device.t?.ports;
  if (ports?.layout === 'single') return PART_KEYS[i] ?? null;
  if (ports?.outputs && ports.parts) {
    const out = ports.outputs[i];
    return out ? (PART_KEYS.find(k => ports.parts[k] === out) || null) : null;
  }
  return (device.t?._partOrder || PART_KEYS)[i] ?? null;   // simulated Orba: no output list
}
const currentOrder = device => [0, 1, 2, 3].map(i => outputPart(device, i));
const sameOrder = (a, b) => a.length === b.length && a.every((k, i) => k === b[i]);
const validOrder = o => Array.isArray(o) && o.length === 4 && new Set(o).size === 4 && o.every(k => PART_KEYS.includes(k));
const partList = order => order.map((k, i) => `output ${i + 1} plays ${PART_NAMES[k]}`).join(', ');
/** A saved port map record made on the other port layout than the connected Orba's (null when
 *  nothing is connected). Records without a layout field were made on four outputs. */
const otherLayout = (pm, device) => (pm && device.t?.ports ? (pm.layout === 'single') !== isSingle(device) : null);

/** The web version's browser, from its user agent: 'Edge 131', 'Chrome 131', or the agent's last word. */
export function browserName(ua = '') {
  const edge = /Edg\/([\d]+)/.exec(ua)?.[1];
  if (edge) return `Edge ${edge}`;
  const chrome = /Chrome\/([\d]+)/.exec(ua)?.[1];
  if (chrome) return `Chrome ${chrome}`;
  return String(ua).trim().split(/\s+/).pop() || '?';
}

/** Plain-text report. No personal data: no file paths, no user names, no sound or song names. */
export async function buildReport(ctx) {
  const { device, store } = ctx;
  const s = store.get(), st = s.settings, ds = device.state || {};
  const t = device.t || {}, ports = t.ports, stats = t.stats || {};
  let version = '?';
  try { version = (await ctx.host?.version?.()) || '?'; } catch { /* unknown */ }
  const ua = navigator.userAgent;
  const electron = /Electron\/([\d.]+)/.exec(ua)?.[1] || '?';
  const chrome = /Chrome\/([\d.]+)/.exec(ua)?.[1] || '?';
  const L = [];
  L.push('Orba 2 Studio diagnostics', `Made: ${new Date().toISOString()}`);
  const sim = ctx.flags?.mock ? ' · SIMULATED ORBA (--mock)' : '';
  if (ctx.flags?.web) L.push(`App ${version} · web page in ${browserName(ua)} · ${navigator.platform}${ctx.flags?.mock ? ' · SIMULATED ORBA (demo)' : ''}`);
  else L.push(`App ${version} · Electron ${electron} · Chrome ${chrome} · ${navigator.platform}${sim}`);
  // Which Windows (feedback 2026-12-08: an older tablet did not find the Orba). Windows 11 reports platform 13 or more.
  let os = /\(([^)]*)\)/.exec(ua)?.[1] || '?';
  try {
    const hi = await navigator.userAgentData?.getHighEntropyValues?.(['platformVersion', 'architecture', 'bitness']);
    if (hi) os += ` · platform ${hi.platformVersion || '?'} · ${hi.architecture || '?'} ${hi.bitness || '?'}-bit`;
  } catch { /* not told */ }
  L.push(`System: ${os}`);
  L.push('', '[Connection]');
  L.push(`Status: ${device.status}${device.lastError ? ` (last error: ${device.lastError})` : ''}`);
  L.push(`Mode: ${device.mode}${device.modeReason ? ` (${device.modeReason})` : ''}`);
  L.push(`Orba firmware: ${firmwareWords(device)}`);
  L.push(`Input port: ${ports?.input?.name || '—'}`, `Control port: ${ports?.control?.name || '—'}`);
  L.push(`Port layout: ${ports?.layout === 'single' ? 'one shared output (parts by channel)' : ports ? 'one output per part' : '—'}`);
  L.push(`Part outputs: ${PART_KEYS.map(k => `${PART_NAMES[k]} = ${ports?.parts?.[k]?.name || (ports?.parts?.[k] ? 'simulated' : 'missing')}${ports?.layout === 'single' ? ` ch${PART_CHANNELS[k]}` : ''}`).join(', ')}`);
  if (ports?.outputs) L.push(`All Orba outputs in order: ${ports.outputs.map(o => o.name).join(' | ')}`);
  // Every port Windows shows, the Orba's or not (only names with "orba" in them are used).
  const all = typeof t.allPorts === 'function' ? t.allPorts() : null;
  if (all) {
    const show = l => (l.length ? l.map(p => `${p.name} (${p.state}${p.connection === 'open' ? ', open' : ''})`).join(' | ') : 'none');
    const who = ctx.flags?.web ? 'this browser' : 'Windows';
    L.push(`Every MIDI input ${who} shows: ${show(all.inputs)}`, `Every MIDI output ${who} shows: ${show(all.outputs)}`);
  }
  L.push(`Current part order: ${currentOrder(device).map(k => k || '—').join(', ')}`);
  L.push(`Counters: sent ${stats.sent ?? 0}, replies ${stats.replies ?? 0}, timeouts ${stats.timeouts ?? 0}, CRC errors ${stats.crcErrors ?? 0}`);
  L.push('', '[Orba settings now] (sound and song names left out)');
  for (const r of REGISTERS) if (r.kind !== 'ascii') L.push(`${r.id}: ${ds[r.id] ?? '—'}${ds[r.id] != null ? ` (${fmtValue(r.id, ds[r.id])})` : ''}${r.id === 'usbPortLayout' ? ` · live port layout: ${ports?.layout || '—'}` : ''}`);
  L.push('', '[Original Baseline]');
  if (device.baseline?.state) {
    L.push(`Saved: ${device.baseline.savedAt || '?'}`);
    const diffs = baselineDiffs(device).filter(d => !/Name$/.test(d.id));
    L.push(diffs.length ? diffs.map(d => `${d.id}: ${d.was} -> ${d.now}`).join('\n') : 'No differences (names not compared).');
  } else L.push('Not saved yet.');
  L.push('', '[Port Map Check]');
  const pm = st.portMap;
  L.push(!pm ? 'Never run.'
    : pm.layout === 'single' ? `${pm.checkedAt}: shared port, heard ${pm.heard?.join(', ')} -> ${pm.routing === 'channel' ? 'each channel plays its part' : pm.routing === 'active' ? 'every channel plays the same part' : 'unclear'}`
    : `${pm.checkedAt}: heard ${pm.heard?.join(', ')} -> ${pm.ok && Array.isArray(pm.order) ? `order ${pm.order.join(', ')}${pm.inferred != null ? ` (output ${pm.inferred + 1} inferred)` : ''}` : 'not applied'}`);
  if (otherLayout(pm, device)) L[L.length - 1] += ' [made on the other port layout, not used now]';
  L.push('', '[App settings]');
  L.push(`UI size ${Math.round((st.uiScale || 1) * 100)}%, contrast ${st.contrast}, motion ${st.motion}, app sounds ${st.earcons !== false ? 'on' : 'off'}, speak ${st.speak ? 'on' : 'off'}, speak all ${st.speakAll ? 'on' : 'off'}, repeat-press guard ${st.burstMs ?? 350} ms, changed keys ${Object.keys(st.keymap || {}).length}`);
  L.push('', '[Library] (paths left out)');
  const lib = s.library || {};
  if (!lib.loaded) L.push('Not read yet.');
  for (const r of lib.roots || []) {
    const n = (lib.presets || []).filter(p => p.source === r.kind).length;
    const m = (lib.songs || []).filter(x => x.source === r.kind).length;
    L.push(`${r.kind}: ${r.present ? `found, ${n} sounds, ${m} songs` : 'not found'}`);
  }
  L.push('', `[Change journal] ${device.journal.length} entries, newest first (max 15)`);
  for (const e of device.journal.slice(-15).reverse()) {
    const show = v => (e.id.startsWith('preset.') ? (v ? 'file' : '—') : fmtValue(e.id, v));
    L.push(`${new Date(e.t).toISOString()} ${e.id}: ${show(e.before)} -> ${show(e.after)}`);
  }
  L.push('', `[MIDI] ${mon.total} messages seen since start; last 30, newest first`);
  for (const e of mon.all.slice(-30).reverse()) L.push(`${clock(e.t)} ${decodeMidi(e.d)}`);
  return L.join('\n');
}

/** Define every Diagnostics action, start the MIDI monitor, apply a saved port map. */
export function installDiagnostics(ctx) {
  const { device, actions, ui, store } = ctx;
  const def = d => actions.define({ group: 'Diagnostics', ...d });
  const ready = s => s.device.status === 'ready';
  // While a sound transfer holds the port no note goes out (device.sendToPart), so no check runs.
  const free = s => ready(s) && !device.held;

  // MIDI monitor: always listening (cheap: raw bytes + time), so history is there when opened.
  device.on('midi', d => {
    mon.total++;
    if (mon.paused) { mon.missed++; return; }
    const e = { d: Array.from(d), t: Date.now() };
    push(mon.all, e);
    if (!isStream(d)) push(mon.notes, e);
    mon.dirty = true;
  });

  // A port map saved by an earlier check is applied before the Orba connects.
  const saved = ctx.settings.get().portMap;
  if (saved?.ok && validOrder(saved.order) && !sameOrder(saved.order, PART_KEYS)) {
    try { device.t?.setPartOrder?.(saved.order); } catch (e) { console.warn('port map', e); }
  }

  const monStatus = () => ui.status(mon.paused ? `MIDI monitor paused. Page ${mon.page + 1} of ${monPages()}.` : 'MIDI monitor running.');
  def({ id: 'diag.monitor.pause', label: 'MIDI monitor: pause', run: () => { mon.paused = true; mon.dirty = true; notify(); monStatus(); } });
  def({ id: 'diag.monitor.resume', label: 'MIDI monitor: resume', run: () => { mon.paused = false; mon.page = 0; mon.missed = 0; mon.dirty = true; notify(); monStatus(); } });
  def({ id: 'diag.monitor.clear', label: 'MIDI monitor: clear the list', run: () => { mon.all = []; mon.notes = []; mon.page = 0; mon.missed = 0; mon.dirty = true; notify(); ui.status('MIDI monitor cleared.'); } });
  def({ id: 'diag.monitor.notesOnly', label: 'MIDI monitor: notes only', run: () => { mon.filter = 'notes'; mon.page = 0; mon.dirty = true; notify(); ui.status('MIDI monitor: notes and program changes only. Pressure, bend and gesture controllers are hidden.'); } });
  def({ id: 'diag.monitor.everything', label: 'MIDI monitor: show everything', run: () => { mon.filter = 'all'; mon.page = 0; mon.dirty = true; notify(); ui.status('MIDI monitor: showing every message.'); } });
  def({ id: 'diag.monitor.older', label: 'MIDI monitor: older messages', burstMs: 120, enabled: () => mon.page < monPages() - 1,
    run: () => { mon.paused = true; mon.page = Math.min(monPages() - 1, mon.page + 1); mon.dirty = true; notify(); monStatus(); } });
  def({ id: 'diag.monitor.newer', label: 'MIDI monitor: newer messages', burstMs: 120, enabled: () => mon.page > 0,
    run: () => { mon.page = Math.max(0, mon.page - 1); mon.dirty = true; notify(); monStatus(); } });

  def({ id: 'diag.journal.older', label: 'Change journal: older entries', burstMs: 120,
    enabled: () => (jv.page + 1) * J_PAGE < device.journal.length, run: () => { jv.page++; notify(); } });
  def({ id: 'diag.journal.newer', label: 'Change journal: newer entries', burstMs: 120,
    enabled: () => jv.page > 0, run: () => { jv.page = Math.max(0, jv.page - 1); notify(); } });

  // ---- Port Map Check ----------------------------------------------------------------------
  // The test note is released by the same part key it was played on, and always before the
  // part order changes, so a fast answer can never leave a note held on another output.
  const release = () => {
    clearTimeout(pc.noteTimer);
    pc.noteTimer = null;
    const part = pc.sounding;
    pc.sounding = null;
    if (part) { try { device.sendToPart(part, [0x80, NOTE, 0]); } catch { /* disconnected */ } }
  };
  // Esc stops the check, but only while it is asking (the newest Esc handler wins).
  let escOff = null;
  const holdEscape = on => {
    if (on && !escOff) escOff = ui.pushEscape(() => stopCheck());
    else if (!on && escOff) { const off = escOff; escOff = null; off(); }
  };
  const stopCheck = () => {
    release();
    holdEscape(false);
    if (!asking()) return;
    pc.step = -1; pc.result = null; notify();
    ui.status('Port map check stopped. Nothing was changed.');
  };
  const playStep = () => {
    release();
    if (device.held) { pc.step = -1; holdEscape(false); notify(); throw new Error(`The Orba is busy: ${device.held}. Run the check when it finishes.`); }
    const i = pc.step;
    const part = outputPart(device, i);
    pc.parts[i] = part;
    if (!part) {
      pc.heard[i] = 'missing';
      ui.status(`Output ${i + 1} is not there (the Orba may be in merged-port mode). Skipping it.`, 'warn');
      next();
      return;
    }
    if (!device.sendToPart(part, [0x90, NOTE, VEL])) { pc.step = -1; holdEscape(false); notify(); throw new Error('The Orba is not connected, so no note was sent.'); }
    pc.sounding = part;
    pc.noteTimer = setTimeout(() => { if (pc.sounding === part) release(); }, NOTE_MS);
    ui.status(`${slotName(device, i, part)}, step ${i + 1} of 4, played one quiet middle C. Which part did you hear?`);
    notify();
  };
  const next = () => { release(); pc.step++; if (pc.step < 4) playStep(); else finish(); };
  // Shared port: nothing to remap. Report whether each part's channel reached that part, so the
  // user knows replay and sound previews will play on the right parts.
  const finishSingle = heard => {
    const named = heard.filter(k => PART_KEYS.includes(k));
    const nothing = heard.filter(k => k === 'nothing').length;
    const matches = heard.filter((k, i) => k === PART_KEYS[i]).length;
    const routing = matches + nothing === 4 && nothing <= 1 ? 'channel'
      : named.length >= 3 && new Set(named).size === 1 ? 'active' : 'unclear';
    ctx.settings.save({ portMap: { checkedAt: new Date().toISOString(), heard, layout: 'single', ok: routing === 'channel', routing } });
    pc.step = 4;
    const msg = routing === 'channel'
      ? `Each part played on its own channel (Lead 1, Chord 16, Bass 9, Drum 10). The app’s previews and replays reach the right parts. Nothing on the Orba was changed.${nothing ? ' One channel played nothing, which is normal for a drum on middle C.' : ''}`
      : routing === 'active'
        ? `Every channel played the ${PART_NAMES[named[0]]} part. This firmware seems to play all incoming notes on the active part, so replays and previews use that part’s sound.`
        : 'The answers did not match the parts. Turn the Orba’s volume up, check that MIDI mode is “Channel per part”, then run the check again.';
    pc.result = { ok: routing === 'channel', text: msg };
    ui.status(msg, routing === 'channel' ? 'info' : 'warn');
    notify();
  };
  const finish = () => {
    release();
    holdEscape(false);
    const heard = pc.heard.slice(0, 4);
    if (isSingle(device)) { finishSingle(heard); return; }
    const parts = heard.filter(k => PART_KEYS.includes(k));
    const distinct = new Set(parts);
    let order = null, inferred = null;
    if (parts.length === 4 && distinct.size === 4) order = [...heard];
    else if (parts.length === 3 && distinct.size === 3) {
      inferred = heard.findIndex(k => !PART_KEYS.includes(k));
      const left = PART_KEYS.find(k => !distinct.has(k));
      order = heard.map((k, i) => (i === inferred ? left : k));
    }
    const before = currentOrder(device);
    const result = { checkedAt: new Date().toISOString(), heard, ok: !!order, order, inferred };
    ctx.settings.save({ portMap: result });
    pc.step = 4;
    let msg;
    if (!order) {
      const why = distinct.size < parts.length ? 'two outputs played the same part' : 'more than one output played nothing';
      msg = `The port map was not changed: ${why}. Turn the Orba’s volume up, check that MIDI mode is “Channel per part”, then run the check again.`;
      pc.result = { ok: false, text: msg };
      ui.status(msg, 'warn');
    } else {
      const guess = inferred != null ? ` Output ${inferred + 1} played nothing, so it was taken to be ${PART_NAMES[order[inferred]]}, the only part left.` : '';
      if (!sameOrder(order, before)) {
        // All notes off on the old mapping, remap, then once more on the new mapping.
        try { device.panic(); } catch { /* disconnected */ }
        device.t?.setPartOrder?.(order);
        setTimeout(() => { try { device.panic(); } catch { /* disconnected */ } }, 300);
        msg = `Fixed: ${partList(order)}. The app now sends each part’s notes to the right output and remembers this.${guess} Nothing on the Orba was changed.`;
      } else if (sameOrder(order, PART_KEYS)) {
        msg = `All four outputs play the part they should (Lead, Chord, Bass, Drum). Nothing needed fixing.${guess}`;
      } else {
        msg = `The outputs match the order the app already uses: ${partList(order)}.${guess}`;
      }
      pc.result = { ok: true, text: msg };
      ui.status(msg);
    }
    notify();
  };
  const asking = () => pc.step >= 0 && pc.step < 4;
  def({ id: 'diag.portCheck.start', label: 'Port map check: start', enabled: free, run: () => {
    release();
    pc.step = 0; pc.heard = []; pc.parts = []; pc.result = null;
    holdEscape(true);
    playStep();
  } });
  def({ id: 'diag.portCheck.replay', label: 'Port map check: play the note again', burstMs: 500, enabled: s => free(s) && asking(), run: () => playStep() });
  def({ id: 'diag.portCheck.cancel', label: 'Port map check: stop', enabled: () => asking(), run: () => stopCheck() });
  for (const [k, word] of ANSWERS) {
    def({ id: `diag.portCheck.answer.${k}`, label: `Port map check: I heard ${word === 'Nothing' ? 'nothing' : `the ${word} part`}`, burstMs: 400,
      enabled: () => asking(), run: () => { pc.heard[pc.step] = k; next(); } });
  }

  def({ id: 'diag.copyReport', label: 'Copy the diagnostics report', run: async () => {
    const text = await buildReport(ctx);
    try { await navigator.clipboard.writeText(text); }
    catch { throw new Error(`Could not copy: ${ctx.flags?.web ? 'the browser' : 'Windows'} did not allow the clipboard. Click the Orba 2 Studio window first, then try again.`); }
    ui.status(`Copied the diagnostics report (${text.split('\n').length} lines). Paste it into an email or message. It has no file paths, names or sound names in it.`);
  } });
}

const CSS = `
.dg-kv { display: grid; grid-template-columns: 210px minmax(0, 1fr); gap: 8px 18px; margin: 0; }
.dg-kv dt { color: var(--text-3); }
.dg-kv dd { margin: 0; font-weight: 600; overflow-wrap: anywhere; }
.dg-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--gap); margin-top: 14px; }
.dg-stat { background: var(--panel-2); border-radius: var(--radius-sm); padding: 12px 16px; }
.dg-stat b { display: block; font: 600 28px var(--font-display); }
.dg-stat span { color: var(--text-3); font-size: 13px; text-transform: uppercase; letter-spacing: .6px; }
.dg-stat.bad b { color: var(--danger); }
.dg-mon { font: 14px/24px var(--mono); height: calc(24px * ${LINES} + 18px); overflow: hidden; background: var(--bg); border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 8px 14px; margin-top: 12px; user-select: text; }
.dg-mon div { height: 24px; white-space: pre; overflow: hidden; text-overflow: ellipsis; }
.dg-mon .t { color: var(--text-3); }
.dg-mon .p { color: var(--part, var(--text-3)); }
.dg-bar { display: flex; gap: var(--gap); align-items: center; flex-wrap: wrap; }
.dg-bar .info { flex: 1; min-width: 200px; color: var(--text-2); }
.dg-answers { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: var(--gap); margin-top: 14px; }
.dg-answers .btn { border-color: var(--part, var(--line)); border-width: 3px; }
.dg-step { font: 600 20px var(--font-display); margin: 0 0 4px; }
.dg-result { border: 2px solid var(--line); border-radius: var(--radius-sm); padding: 12px 14px; margin-top: 14px; }
.dg-result.ok { border-color: var(--ok); } .dg-result.warn { border-color: var(--warn); }
.dg-journal td { vertical-align: middle; }
.dg-journal td.t { font: 13px var(--mono); color: var(--text-3); width: 120px; }
`;

let offs = [];
export default {
  id: 'diagnostics', title: 'Diagnostics', icon: '⌁',
  mount(el, ctx) {
    const { ui, store, device, actions } = ctx;
    const { h } = ui;
    if (!document.getElementById(STYLE_ID)) document.head.append(h('style', { id: STYLE_ID }, CSS));

    el.append(h('h1', { class: 'h1' }, 'Diagnostics', ui.help('checks.screen')),
      h('p', { class: 'sub' }, 'What the app sees. Nothing on this screen changes the Orba’s settings. The port map check only plays notes.'));

    // ---- connection ----
    const kv = h('dl', { class: 'dg-kv' });
    const stat = (name) => { const b = h('b', {}, '0'); const box = h('div', { class: 'dg-stat' }, b, h('span', {}, name)); return { box, b }; };
    const stats = { sent: stat('Sent'), replies: stat('Replies'), timeouts: stat('Timeouts'), crcErrors: stat('CRC errors') };
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Connection', ui.help('checks.connection')), h('div', { class: 'card' },
      kv, h('div', { class: 'dg-stats', 'aria-label': 'Message counters' }, ...Object.values(stats).map(s => s.box)),
      h('div', { class: 'row', style: { marginTop: '14px' } },
        ui.actionButton('diag.copyReport', { label: 'Copy diagnostics' }),
        h('span', { class: 'sub', style: { margin: 0 } }, 'Copies a plain-text report for a help request. No file paths, names or sound names.')))));

    // ---- port map check ----
    const pcBox = h('div', { 'aria-live': 'polite' });
    const startBtn = ui.actionButton('diag.portCheck.start', { label: 'Start the port map check', cls: 'primary big' });
    const replayBtn = ui.actionButton('diag.portCheck.replay', { label: 'Play the note again', cls: 'big' });
    const stopBtn = ui.actionButton('diag.portCheck.cancel', { label: 'Stop the check', cls: 'big' });
    const answers = h('div', { class: 'dg-answers', role: 'group', 'aria-label': 'Which part did you hear?' },
      ...ANSWERS.map(([k, word]) => ui.actionButton(`diag.portCheck.answer.${k}`, { label: word, cls: `big ${k === 'nothing' ? '' : `part-${k}`}`, title: `I heard ${word === 'Nothing' ? 'nothing' : `the ${word} part`}` })));
    const pcResult = h('div', { class: 'dg-result' });
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Port map check', ui.help('checks.portMap')), h('div', { class: 'card' },
      h('p', { style: { margin: '0 0 12px', color: 'var(--text-2)' } },
        'The app plays the Orba’s sounds one part at a time: through four outputs on firmware 1.0, or on four channels of one shared output on firmware 1.1.17 and later. This check plays one quiet middle C for each part in turn and asks what you heard. It is safe: it only sends a note, and nothing on the Orba is changed. Turn the Orba’s volume up a little first. Drum sounds may be silent on this note; if one part plays nothing, the app works it out from the other three.'),
      pcBox, answers,
      h('div', { class: 'row', style: { marginTop: '14px' } }, startBtn, replayBtn, stopBtn),
      pcResult)));

    // ---- MIDI monitor ----
    const monInfo = h('div', { class: 'info', 'aria-live': 'polite' });
    const monBox = h('div', { class: 'dg-mon', role: 'log', 'aria-label': 'Incoming MIDI messages, newest first' });
    const lines = [];
    for (let i = 0; i < LINES; i++) { const t = h('span', { class: 't' }), m = h('span', {}), p = h('span', { class: 'p' }); const row = h('div', {}, t, m, p); lines.push({ row, t, m, p }); monBox.append(row); }
    const filterChips = ui.chips({ label: 'Show', value: mon.filter, options: [{ label: 'Everything', value: 'all' }, { label: 'Notes only', value: 'notes' }],
      onChange: v => actions.run(v === 'notes' ? 'diag.monitor.notesOnly' : 'diag.monitor.everything', {}, { source: 'click' }) });
    const pauseBtn = ui.actionButton('diag.monitor.pause', { label: '❚❚ Pause' });
    const resumeBtn = ui.actionButton('diag.monitor.resume', { label: '▶ Resume' });
    el.append(h('div', { class: 'section' }, h('h2', {}, 'MIDI monitor (what the Orba sends)', ui.help('checks.monitor')), h('div', { class: 'card' },
      h('div', { class: 'dg-bar' }, pauseBtn, resumeBtn, ui.actionButton('diag.monitor.clear', { label: 'Clear' }), filterChips.el),
      monBox,
      h('div', { class: 'dg-bar', style: { marginTop: '12px' } },
        ui.actionButton('diag.monitor.newer', { label: '◀ Newer' }), monInfo, ui.actionButton('diag.monitor.older', { label: 'Older ▶' })))));

    // ---- change journal ----
    const jBody = h('tbody');
    const jRows = [];
    for (let i = 0; i < J_PAGE; i++) { const t = h('td', { class: 't' }), w = h('td', {}), b = h('td', {}), a = h('td', {}); const tr = h('tr', {}, t, w, b, a); jRows.push({ tr, t, w, b, a }); jBody.append(tr); }
    const jInfo = h('div', { class: 'info' });
    const jEmpty = h('div', { class: 'empty' }, 'No changes yet. Every change the app makes on the Orba is listed here with its old value.');
    const jTable = h('table', { class: 'data dg-journal', 'aria-label': 'Change journal, newest first' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Time'), h('th', {}, 'What'), h('th', {}, 'Before'), h('th', {}, 'After'))), jBody);
    el.append(h('div', { class: 'section' }, h('h2', {}, 'Change journal (newest first)', ui.help('checks.journal')), h('div', { class: 'card' },
      h('div', { class: 'dg-bar', style: { marginBottom: '12px' } }, ui.actionButton('undo', { label: 'Undo the newest change' }),
        h('span', { class: 'sub', style: { margin: 0 } }, 'Only the newest change can be undone, one at a time.')),
      jTable, jEmpty,
      h('div', { class: 'dg-bar', style: { marginTop: '12px' } },
        ui.actionButton('diag.journal.newer', { label: '◀ Newer' }), jInfo, ui.actionButton('diag.journal.older', { label: 'Older ▶' })))));

    // ---- paint ----
    const STATUS = { ready: 'Connected', connecting: 'Connecting…', searching: 'Looking for the Orba', error: 'Connection problem' };
    let kvSig = '';
    const paintConn = () => {
      const t = device.t || {}, ports = t.ports;
      const rows = [
        ['Status', `${STATUS[device.status] || device.status}${ctx.flags?.mock ? ' (simulated Orba)' : ''}`],
        ['Control', device.mode === 'control' ? 'On: changes are checked and journaled' : `Read-only${device.modeReason ? `: ${device.modeReason}` : ''}`],
        ['Orba firmware', firmwareWords(device)],
        ['Input port (from the Orba)', ports?.input?.name || '—'],
        ['Control port (SysEx)', ports?.control?.name || '—'],
        ...PART_KEYS.map(k => [`${PART_NAMES[k]} output`, ports?.parts?.[k] ? `${ports.parts[k].name || 'Simulated output'}${ports.layout === 'single' ? `, channel ${PART_CHANNELS[k]}` : ''}` : 'Missing']),
        ['Original Baseline', device.baseline?.savedAt ? `Saved ${new Date(device.baseline.savedAt).toLocaleString()}` : 'Not saved yet'],
        ['Last error', device.lastError || 'None'],
      ];
      const sig = JSON.stringify(rows);
      if (sig !== kvSig) { kvSig = sig; ui.clear(kv).append(...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])); }
      const s = t.stats || {};
      for (const [k, o] of Object.entries(stats)) { o.b.textContent = String(s[k] ?? 0); o.box.classList.toggle('bad', (k === 'timeouts' || k === 'crcErrors') && (s[k] ?? 0) > 0); }
    };

    const paintPc = () => {
      const asking = pc.step >= 0 && pc.step < 4;
      ui.clear(pcBox);
      if (asking) {
        const step = pc.step;
        pcBox.append(h('p', { class: 'dg-step' }, `${slotName(device, step, PART_KEYS[step])}, step ${step + 1} of 4: which part did you hear?`),
          h('p', { style: { margin: 0, color: 'var(--text-2)' } }, `So far: ${pc.heard.length ? pc.heard.map((k, i) => `${slotName(device, i, PART_KEYS[i]).toLowerCase()} ${k === 'nothing' ? 'nothing' : k === 'missing' ? 'missing' : PART_NAMES[k]}`).join(', ') : 'nothing answered yet'}.`));
      } else {
        const pm = store.get().settings.portMap;
        const single = isSingle(device);
        // A check made on the other port layout (e.g. on firmware 1.0.x before an update) is not
        // what the app uses now. While nothing is connected the layout is not known: show it as is.
        const fits = pm && (!device.t?.ports || otherLayout(pm, device) === false);
        const last = fits && `Last check ${new Date(pm.checkedAt).toLocaleString()}: ${pm.layout === 'single'
          ? (pm.routing === 'channel' ? 'each channel played its own part' : pm.routing === 'active' ? 'every channel played the same part' : 'unclear')
          : (pm.ok && Array.isArray(pm.order) ? partList(pm.order) : 'not applied')}.`;
        pcBox.append(h('p', { style: { margin: 0, color: 'var(--text-2)' } }, last
          || `${single ? 'Not run yet. The Orba has one shared output, so the app picks each part by its channel (Lead 1, Chord 16, Bass 9, Drum 10). Not checked by ear yet.'
            : `Not run yet. The app uses the usual order: ${partList(PART_KEYS)} (seen in Windows’ own data, not checked by ear).`}${pm ? ' An earlier check was made on the other port layout and is not used now.' : ''}`));
      }
      answers.style.display = asking ? '' : 'none';
      replayBtn.style.display = stopBtn.style.display = asking ? '' : 'none';
      startBtn.style.display = asking ? 'none' : '';
      startBtn.querySelector('span').textContent = pc.step === 4 ? 'Run the check again' : 'Start the port map check';
      pcResult.style.display = pc.result && !asking ? '' : 'none';
      pcResult.className = `dg-result ${pc.result?.ok ? 'ok' : 'warn'}`;
      pcResult.textContent = pc.result?.text || '';
    };

    const paintMon = () => {
      if (!mon.dirty) return;
      mon.dirty = false;
      const list = monList();
      const mm = store.get().device.state?.midiMode;
      const end = list.length - mon.page * LINES;
      for (let i = 0; i < LINES; i++) {
        const e = list[end - 1 - i];
        const ln = lines[i];
        if (!e) { ln.t.textContent = ''; ln.m.textContent = ''; ln.p.textContent = ''; continue; }
        const part = partOfMsg(e.d, mm);
        ln.t.textContent = `${clock(e.t)}  `;
        ln.m.textContent = decodeMidi(e.d);
        ln.p.textContent = part ? `  · ${PART_NAMES[part]}` : '';
        ln.row.className = part ? `part-${part}` : '';
      }
      pauseBtn.style.display = mon.paused ? 'none' : '';
      resumeBtn.style.display = mon.paused ? '' : 'none';
      filterChips.set(mon.filter);
      monInfo.textContent = `${mon.paused ? `Paused${mon.missed ? ` · ${mon.missed} new not shown` : ''}` : 'Live'} · page ${mon.page + 1} of ${monPages()} · ${list.length} kept, ${mon.total} seen since start`;
      for (const b of monBox.parentElement.querySelectorAll('button[data-action]')) b.setAttribute('aria-disabled', String(!actions.isEnabled(b.dataset.action)));
    };

    let jSig = '';
    const paintJournal = () => {
      const j = device.journal;
      const pages = Math.max(1, Math.ceil(j.length / J_PAGE));
      jv.page = Math.min(jv.page, pages - 1);
      const sig = `${j.length}:${jv.page}:${j.at(-1)?.t}`;
      if (sig !== jSig) {
        jSig = sig;
        const newest = [...j].reverse();
        jRows.forEach((r, i) => {
          const e = newest[jv.page * J_PAGE + i];
          r.tr.style.visibility = e ? '' : 'hidden';
          if (!e) return;
          r.t.textContent = clock(e.t).slice(0, 8);
          r.w.textContent = e.id === 'keyscale' ? 'Key and scale' : e.id.startsWith('preset.') ? `${PART_NAMES[e.id.slice(7)] || e.id.slice(7)} sound` : (labelOf(e.id) || e.label);
          r.b.textContent = fmtValue(e.id, e.before);
          r.a.textContent = fmtValue(e.id, e.after);
        });
        jTable.style.display = j.length ? '' : 'none';
        jEmpty.style.display = j.length ? 'none' : '';
        jInfo.textContent = j.length ? `Page ${jv.page + 1} of ${pages} · ${j.length} change${j.length === 1 ? '' : 's'}` : '';
      }
    };

    const paintButtons = () => { for (const b of el.querySelectorAll('button[data-action]')) b.setAttribute('aria-disabled', String(!actions.isEnabled(b.dataset.action))); };
    const paintAll = () => { paintConn(); paintPc(); mon.dirty = true; paintMon(); paintJournal(); paintButtons(); };
    listeners.add(paintAll);
    offs.push(() => listeners.delete(paintAll));
    offs.push(store.subscribe(() => { paintConn(); paintJournal(); paintButtons(); }, ['device', 'settings']));
    offs.push(device.on('journal', () => { paintJournal(); paintButtons(); }));
    const tStats = setInterval(paintConn, 1000);
    const reduced = () => store.get().settings.motion === 'reduced';
    let tick = 0;
    const tMon = setInterval(() => { tick++; if (!reduced() || tick % 4 === 0) paintMon(); }, 250);
    offs.push(() => { clearInterval(tStats); clearInterval(tMon); });
    paintAll();

    // Test hook for --screenshot runs only (simulated Orba): "diag-portcheck" runs one full check
    // (one output answered "nothing"), logs the result and the report, then stops mid-way in a
    // second check so the screenshot shows the question.
    if (ctx.flags?.mock && /portcheck/i.test(ctx.flags.screenshot || '')) setTimeout(async () => {
      const log = (...a) => console.log('[shot-hook]', ...a);
      const wait = ms => new Promise(r => setTimeout(r, ms));
      const run = id => actions.run(id, {}, { source: 'click' });
      await device.set('metronome', 2); await device.set('quantize.drum', 2);
      await run('diag.portCheck.start');
      for (const k of ['lead', 'chord', 'nothing', 'drum']) { await wait(450); await run(`diag.portCheck.answer.${k}`); }
      log('port check result:', JSON.stringify(store.get().settings.portMap), '|', pc.result?.text);
      log('notes sent:', JSON.stringify((device.t.sentToParts || []).slice(-8)));
      const rep = await buildReport(ctx);
      log('report lines:', rep.split('\n').length, '| has user path:', /Users\\/i.test(rep), '\n' + rep.split('\n').slice(0, 14).join('\n'));
      // The ? buttons (help.js) are 44px by design: a small extra beside a heading, not a control of the screen.
      const small = [...el.querySelectorAll('button')].filter(b => b.offsetParent && !b.classList.contains('chip') && !b.classList.contains('help-q') && (b.offsetHeight < 64 || b.offsetWidth < 64));
      log('buttons under 64px:', small.length, small.slice(0, 6).map(b => `${b.textContent.trim()} ${b.offsetWidth}x${b.offsetHeight}`).join(' | '));
      const main = document.getElementById('main');
      log('horizontal overflow:', main.scrollWidth > main.clientWidth);
      await run('diag.portCheck.start'); await wait(450); await run('diag.portCheck.answer.lead');
      const sec = el.querySelectorAll('.section')[1];
      main.scrollTop += sec.getBoundingClientRect().top - main.getBoundingClientRect().top - 8;
    }, 1000);
  },
  unmount() { offs.forEach(f => f()); offs = []; },
};
