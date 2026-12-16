// My sounds, one step at a time: the screen model (src/renderer/views/mysounds-model.js), in node. No DOM,
// no Orba, no engine instance: each fixture is a store state made with the engine's own preflightItems
// and recoverySteps, plus a stand-in env (whyNot from that checklist, unless a fixture names a reason).
// The matrix gives one row per screen and variant of the screen cards; the invariants are then checked
// on every fixture. The model versions of the old view-source tests (Esc, screen-6, T-view, U-view/V/Q,
// R, Help, final J/T-view, after-fix) are at the end. P1: no setup screens; the `orba` item and its
// ORBAWAIT screen, and the listing's RUN screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const E = await import('../src/renderer/engines/addsound.js');
const M = await import('../src/renderer/views/mysounds-model.js');
const VIEW = await import('../src/renderer/views/mysounds.js');
const { STARTERS, MOCK_LISTING, sawWav } = await import('../src/core/starters.js');

const NOW = 1_800_000_000_000;
const ID = 'Bass1_' + 'a'.repeat(32);
const ID2 = 'Deep_' + 'b'.repeat(32);
const CONNECT_ID = 'connect:Boomy_' + 'd'.repeat(32) + '.artipreset';
const BACKUP = { id: 'b', completedAt: '2026-11-29T22:21:09.036Z', files: 10, bytes: 1 };
const vn = M.visibleName;
/** The `orba` item as the engine hands it to preflightItems: listed (ok), or not listed yet. */
const ORBA_OK = Object.freeze({ ok: true, detail: 'Listed 1 Dec 2026.' });
const ORBA_NEW = Object.freeze({ ok: false, detail: 'Not listed yet.' });

// ---- fixtures ---------------------------------------------------------------------------------------
const row = (o = {}) => ({ id: ID, source: 'app', title: 'Bass1', stateKey: 'onorba', state: 'On your Orba', noteName: 'A1', count: 9, totalBytes: 1_000_000, createdAt: '2026-11-30T10:00:00Z', ...o });
const connectRow = (o = {}) => ({ id: CONNECT_ID, source: 'connect', title: 'Boomy', fileName: 'Boomy.artipreset', stateKey: 'connect', state: 'Made in Artiphon Connect', noteName: 'E1', count: 10, totalBytes: 800_000, ...o });
// R2: a ready draft whose part is chosen (Bass); PART_DRAFT is one before its part is chosen (the PART screen).
const READY = (o = {}) => ({ phase: 'ready', name: 'Bass1', nameStem: 'Bass1', shift: 0, error: null, part: 'bass',
  analysis: { f0: 55, rootNote: 33, seconds: 2, noteName: 'A1', cappedFrom: null, parts: ['bass', 'lead', 'chord'] }, source: { name: 'Bass1.wav', size: 192_044, seconds: 2 }, ...o });
/** A ready draft of a note (f0) before its part is chosen. 440 Hz is 6 sound files: too high for Bass (8 to 10). */
const PART_DRAFT = (f0 = 55, o = {}) => READY({ part: null, name: 'Wob', nameStem: 'Wob', analysis: { f0, rootNote: Math.round(69 + 12 * Math.log2(f0 / 440)), seconds: 2, noteName: f0 === 440 ? 'A4' : 'A1', cappedFrom: null }, ...o });

/**
 * One fixture: { s, V, env }. why: { [action id]: reason } (or a function returning a reason or
 * undefined) wins over the checklist; pf: what preflightItems is told (ticked, backup, connectOpen, orba…;
 * the `orba` item is listed unless pf.orba says otherwise); recovery: true computes addSound.recovery
 * with the engine's recoverySteps. The checklist is a gate (gated: true), as on a real Orba or with
 * --mock-gates.
 */
function fx({ device = {}, addSound = {}, V = {}, why = {}, pf = {}, env = {}, recovery = false } = {}) {
  const dev = { status: 'ready', mode: 'control', modeReason: '', ...device, state: { battery: 87, bassName: 'Epic', ...(device.state || {}) } };
  const s = {
    ui: { view: 'addsound' }, device: dev, looper: { phase: 'idle' },
    addSound: { draft: { phase: 'empty' }, job: { phase: 'idle', stopRequested: false }, mySounds: [], selected: null, lastLoad: null, latch: null, latchStopped: null,
      recovery: null, backWay: null, stoppedRun: null, lastCheck: null, helpSection: null, hearing: false, page: 0, pageSize: 4, listError: null, ...addSound },
  };
  const p = E.preflightItems(s, { backup: BACKUP, ticked: true, connectCheckedAt: 1, orba: ORBA_OK, ...pf });
  s.addSound.checklist = { auto: p.auto, tick: p.tick, spaceUsed: p.spaceUsed, spaceLimit: p.spaceLimit, backup: p.backup, gated: true };
  if (recovery) s.addSound.recovery = E.recoverySteps(s, NOW);
  const whyNot = (id, args) => {
    if (typeof why === 'function') { const w = why(id, args); if (w !== undefined) return w; } else if (Object.hasOwn(why, id)) return why[id];
    // P2: the Recycle Bin's rule (the engine's trashBlocker, SPEC 4.2) on the fixture's rows, by their place:
    // only an app sound on this PC only that is not `found`.
    if (id === 'addsound.trash') {
      const r = rows.find(x => x.id === s.addSound.selected);
      return !r ? 'Pick a sound in My sounds first.' : r.source !== 'app' ? 'Sounds made in Artiphon Connect stay in the Artiphon folder. This app does not remove them.'
        : r.stateKey !== 'pc' ? E.TRASH_ON_ORBA_WHY : r.found ? E.trashFoundWhy(r.title) : null;
    }
    // P2 check A: the engine's own first refusal of the stock Bass (stockNowBlocker): nothing undecided and no
    // sound of the user's that did not work is the Bass now.
    if (id === 'addsound.stockNow') {
      const ll = s.addSound.lastLoad;
      const waiting = !!ll?.title && ll.decision == null;
      if (!waiting && !rows.some(r => r.stateKey === 'failedbass' && E.isBassRow(r, dev.state.bassName))) return E.NO_STOCK_TEXT;
    }
    const k = M.kindOf(id);
    return k ? p.whyNot(k) : null;
  };
  const rows = s.addSound.mySounds;
  const out = {
    whyNot, isEnabled: id => !whyNot(id), selectedRow: () => rows.find(r => r.id === s.addSound.selected) || null,
    claimed: () => (s.addSound.draft.phase === 'ready' ? { f0: 55, count: 9, text: 'A1 (55.0 Hz)' } : null),
    takenBy: stem => {
      const k = E.norm(stem);
      if (!k) return null;
      if (E.norm(dev.state.bassName) === k) return { name: dev.state.bassName, stopped: false };
      const r = rows.find(x => E.norm(x.title) === k);
      return r ? { name: r.title, stopped: r.stateKey === 'stopped', stateKey: r.stateKey } : null;
    },
    rangeText: 'F#0 to F#3', rangeHz: 'about 23 to 180 Hz', flags: {}, now: NOW, ...env,
  };
  return { s, V: { place: 'flow', ...V }, env: out };
}
const screenOf = f => M.screenFor(f.s, f.V, f.env);
const bt = b => (b ? `${b.id || `wz:${b.wz}`}|${b.label}` : null);

const progress = { fraction: 0.4, valueNow: 40, valueText: '40 %, about 1 minute left', eta: 'about 1 minute left', phase: 'send', text: 'Sending file 4 of 10' };
const LOAD_LL = (o = {}) => ({ id: ID, title: 'Bass1', bassBefore: 'Epic', backKind: 'library', backRef: 'Orba2Bass_x.artipreset', decision: null, at: NOW - 5000, ...o });
const LATCH = (o = {}) => ({ reason: 'Sending Bass1 stopped early: the Orba stopped answering.', endedAt: NOW - 20_000, fileMayBeOpen: false, reconnected: false, rowId: ID, ...o });
const STOPPED_ROW = () => row({ stateKey: 'stopped', state: 'Stopped: 3 of 10 files on the Orba' });
/** SEND with its draft ready: the screen every gate case guards (its Main is a send). */
const SENDING = (o = {}) => fx({ ...o, addSound: { draft: READY(), ...(o.addSound || {}) } });

// ---- the matrix: one row per screen and variant -------------------------------------------------------
// want: key, main / alt / ans0 / ans1 / back as bt() strings (null: gone), report (the R spot).
// R3 (DESIGN D2): a Lead sound of this app (Wob) and the first load of its part; env.firstFor as the engine gives it.
const R3_ID = 'Wob_' + 'f'.repeat(32);
const R3_ROW = (o = {}) => row({ id: R3_ID, title: 'Wob', part: 'lead', noteName: 'A4', count: 6, ...o });
const R3_DRAFT = () => READY({ name: 'Wob', nameStem: 'Wob', part: 'lead' });
const FIRST_ENV = (o = {}) => ({ firstFor: p => p !== 'bass', firstBackKind: () => 'library', ...o });
const R3_LL = (o = {}) => LOAD_LL({ id: R3_ID, title: 'Wob', part: 'lead', first: true, heard: null, bassBefore: 'Orba 2 Lead', backRef: 'LeadPiano_b4fd5439e6104b59986e8d00f8295113.artipreset', ...o });
/** HEARD: the Orba names the first Lead sound of this app; nobody answered yet. */
const HEARING = ({ ll = {}, addSound = {}, ...o } = {}) => fx({ device: { state: { leadName: 'Wob' } }, ...o,
  addSound: { draft: R3_DRAFT(), mySounds: [R3_ROW({ stateKey: 'bass', state: 'Your Lead sound now' })], lastLoad: R3_LL(ll), backWay: 'putBack', ...addSound }, env: FIRST_ENV(o.env) });
const CASES = [
  // 4.5 gates, on SEND (a send needs every automatic check and the `orba` item). Simple screens (2026-12-07): the four
  // things are never a screen of their own (the first confirm asks them), and there is no Ready line.
  { name: 'send, the four things not asked yet', f: () => SENDING({ pf: { ticked: false } }), want: { key: 'send', main: 'addsound.send|Put Bass1 on my Orba…', back: 'wz:place|Back', report: false },
    more: sc => { assert.equal(sc.kicker, 'New sound 3 of 4'); assert.equal(sc.facts || '', ''); } },
  { name: 'orbawait-usb', f: () => SENDING({ device: { status: 'disconnected' } }), want: { key: 'orbawait-usb', main: null, alt: 'addsound.hear|Hear it on this PC', back: 'wz:place|Back', report: true },
    more: sc => { assert.equal(sc.kicker, 'New sound 3 of 4'); assert.equal(sc.title, 'Plug in your Orba'); assert.equal(sc.result, '', 'the text says it already'); assert.equal(sc.focus, 'frame'); assert.equal(sc.enter, 'where'); } },
  { name: 'orbawait-control', f: () => SENDING({ device: { mode: 'observe', modeReason: 'the Orba is busy' } }), want: { key: 'orbawait-control', main: null, report: true },
    more: sc => { assert.equal(sc.title, 'Waiting for the Orba'); assert.equal(sc.text, 'Read-only right now: the Orba is busy. This screen goes on by itself when control is back.'); assert.equal(sc.result, ''); } },
  { name: 'orbawait-control, restart', f: () => SENDING({ device: { mode: 'observe', modeReason: 'no control' }, pf: { restartForControl: true } }), want: { key: 'orbawait-control', main: null, report: true },
    more: sc => assert.equal(sc.title, 'Close the app and start it again') },
  { name: 'orbawait-battery', f: () => SENDING({ device: { state: { battery: 30 } } }), want: { key: 'orbawait-battery', main: null, report: true },
    more: sc => assert.equal(sc.text, 'Charge the Orba to at least 50 % (now 30 %). This screen goes on by itself at 50 %.') },
  { name: 'orbawait-connect', f: () => SENDING({ pf: { connectOpen: 'Artiphon Connect' } }), want: { key: 'orbawait-connect', main: 'wz:recheck|Check again', report: true },
    more: sc => { assert.equal(sc.title, 'Close Artiphon Connect'); assert.equal(sc.enter, 'main'); } },
  { name: 'orbawait-connect, the check did not work', f: () => SENDING({ pf: { connectOpen: 'This app could not check whether Artiphon Connect is open. Close Connect if it is open, then try again.' } }),
    want: { key: 'orbawait-connect', main: 'wz:recheck|Check again', report: true },
    // Never "Artiphon Connect is open. Close it." for a Connect that may not run: the check's own words.
    more: sc => { assert.equal(sc.title, M.CONNECT_UNCHECKED_TITLE); assert.equal(sc.text, M.CONNECT_UNCHECKED_CARD); assert.match(sc.text, /then press Check again./, 'only this card has Check again, so only it names it'); assert.doesNotMatch(sc.text, /Connect is open\. Close it/); } },
  { name: 'orbawait-busy', f: () => SENDING({ pf: { looperPhase: 'recording' } }), want: { key: 'orbawait-busy', main: null, report: true },
    more: sc => assert.equal(sc.text, 'The looper is busy with a take. Wait until it stops.') },
  { name: 'orbawait-backup', f: () => SENDING({ pf: { backup: null } }), want: { key: 'orbawait-backup', main: null, report: true },
    more: sc => assert.equal(sc.title, 'No Orba backup on this PC') },
  { name: 'orbawait-space', f: () => SENDING({ pf: { spaceUsed: 200e6 } }), want: { key: 'orbawait-space', main: null, report: true },
    more: sc => { assert.equal(sc.help, 'space'); assert.match(sc.text, / Help, Space on your Orba, says more\.$/); } },
  // B1: the Orba was not listed yet (or it changed): the read-only listing is this screen's Main.
  { name: 'orbawait-orba', f: () => SENDING({ pf: { orba: ORBA_NEW } }), want: { key: 'orbawait-orba', main: `addsound.listOrba|${E.LIST_ORBA_LABEL}`, alt: 'addsound.hear|Hear it on this PC', back: 'wz:place|Back', report: true },
    more: sc => { assert.equal(sc.title, 'List what is on your Orba first'); assert.equal(sc.text, E.ORBA_WHY); assert.equal(sc.result, '', 'the text says the reason once');
      assert.equal(sc.kicker, 'New sound 3 of 4'); assert.equal(sc.help, 'update'); assert.equal(sc.focus, 'main'); assert.equal(sc.enter, 'main'); assert.equal(sc.main.why, null, 'the listing needs no `orba` item');
      assert.equal(sc.main.confirm, undefined, 'the engine asks first (its own confirm), not the view'); } },
  { name: 'orbawait-orba, on one sound', f: () => fx({ addSound: { mySounds: [row()], selected: ID }, V: { place: 'sound' }, pf: { orba: { ok: false, detail: 'Changed since 1 Dec 2026.' } } }),
    want: { key: 'orbawait-orba', main: `addsound.listOrba|${E.LIST_ORBA_LABEL}`, back: 'wz:place|Back', report: true },
    more: sc => { assert.equal(sc.kicker, 'My sounds'); assert.deepEqual(sc.back.args, { place: 'sounds' }); assert.equal(bt(sc.alt), 'addsound.hearRow|Hear it on this PC', 'simple screens: Hear needs no listing (Check, which does, is not on this sound)'); } },
  { name: 'orbawait-orba refused itself', f: () => SENDING({ pf: { orba: ORBA_NEW }, why: { 'addsound.listOrba': 'Wait until the current job on the Orba finishes.' } }),
    want: { key: 'orbawait-orba', main: `addsound.listOrba|${E.LIST_ORBA_LABEL}`, report: true },
    more: sc => assert.equal(sc.main.why, 'Wait until the current job on the Orba finishes.', 'Main keeps its dimmed look with the reason') },
  // 4.4 adding a sound
  { name: 'files (Starter sounds first)', f: () => fx(), want: { key: 'files', main: 'wz:useRow|Use Saw bass A1', alt: null, ans0: null, ans1: null, back: 'wz:place|Back', report: false },
    more: sc => { assert.equal(sc.kicker, 'New sound 1 of 4 · Starter sounds, page 1 of 1'); assert.equal(sc.list.filter, 'starter'); assert.equal(sc.list.cells.filter(Boolean).length, 4);
      assert.equal(sc.facts, 'Pick one clear note that rings for 1 to 5 seconds. Not songs, drums or talking.', 'R2: part-neutral (the part is chosen next)'); assert.equal(sc.help, 'pick');
      assert.equal(sc.list.cells[0].sub, 'Made by the app · note A1 · 2 s'); assert.equal(sc.list.cells[1].sub, 'Made by the app · note E1 · 2 s'); assert.equal(sc.list.cells[2].sub, 'Made by the app · note C2 · 1.5 s');
      // D8 (SPEC 4.4): Back goes to My sounds; no Windows file picker.
      assert.deepEqual(sc.back.args, { place: 'sounds' }); assert.equal(sc.alt, null); } },
  { name: 'files-looking', f: () => fx({ V: { filter: 'downloads', listing: { downloads: { looking: true } } } }), want: { key: 'files-looking', report: false },
    more: sc => { assert.equal(sc.main.why, 'Looking for sound files…'); assert.equal(sc.list.msg, 'Looking for sound files…'); } },
  { name: 'files-empty', f: () => fx({ V: { filter: 'desktop', listing: { desktop: MOCK_LISTING.desktop } } }), want: { key: 'files-empty', main: 'wz:relist|Look again', alt: null, report: false },
    more: sc => { assert.equal(sc.list.cells[0].label, 'Open the Sounds to add folder'); assert.equal(sc.list.cells[0].wz, 'openToAdd');
      assert.equal(sc.list.cells[0].focused, true, 'in the Tab order, so the keyboard reaches it');
      assert.equal(M.where(sc, {}, {}), 'Choose a sound. Desktop: No sound files were found in Desktop. Put files in Documents › Orba 2 Studio › Sounds to add, or try a starter sound. Press Enter to look again. Or press Open the Sounds to add folder.');
      assert.equal(sc.list.msg, 'No sound files were found in Desktop. Put files in Documents › Orba 2 Studio › Sounds to add, or try a starter sound.'); } },
  { name: 'files-reading', f: () => fx({ addSound: { draft: { phase: 'reading', source: { name: 'x.wav' } } } }), want: { key: 'files-reading', report: false },
    // C1 (SPEC 4.4): the cells and Main are hidden, and the message over the cells names the file.
    more: sc => { assert.equal(sc.main.why, 'Reading x.wav…'); assert.equal(sc.main.gone, true); assert.equal(sc.list.msg, 'Reading x.wav…'); assert.equal(sc.list.msgSlot, 'listMsg');
      assert.equal(sc.list.cells.filter(Boolean).length, 4); assert.ok(sc.list.cells.filter(Boolean).every(c => c.gone === true), 'hidden, never dimmed');
      assert.equal(sc.focus, 'frame'); assert.equal(sc.enter, 'where'); } },
  { name: 'files (a folder, from SEND)', f: () => fx({ addSound: { draft: READY() }, V: { place: 'files', filter: 'downloads', listing: { downloads: MOCK_LISTING.downloads } } }),
    want: { key: 'files', main: 'wz:useRow|Use Bass pluck A1', back: 'wz:place|Back', report: false },
    more: sc => { assert.deepEqual(sc.back.args, { place: 'sounds' }, 'SPEC 4.4: Back goes to My sounds'); assert.equal(sc.esc, 'back'); assert.deepEqual(sc.list.cells.filter(Boolean).map(c => c.label), ['Bass pluck A1', 'Kick loop']);
      assert.match(sc.list.cells[0].sub, /^In Downloads · 1\.5 s · 0\.1 MB · /); assert.match(sc.list.cells[0].aria, /^Bass pluck A1, in Downloads, 1\.5 s, 0\.1 MB, /, 'F16: the place and line 2\'s facts'); } },
  { name: 'files, a dropped file could not be read', f: () => fx({ addSound: { draft: { phase: 'error', source: { name: 'song.mp3' }, error: 'This file could not be read as audio.' } } }),
    want: { key: 'files', report: false }, more: sc => { assert.equal(sc.facts, 'song.mp3: This file could not be read as audio.'); assert.equal(sc.factsCls, 'warn'); } },
  // R2 (DESIGN C1, ADDENDUM 4): PART, step 2 of 4. One square cell per part the note fits; a part that does not fit is
  // not there (never greyed); Main names the part; Back goes to the file list.
  { name: 'part, a low note: Bass, Lead and Chord', f: () => fx({ addSound: { draft: PART_DRAFT(55) } }),
    want: { key: 'part', main: 'wz:partPick|Make it a Bass sound', alt: 'addsound.hear|Hear it on this PC', ans0: null, ans1: null, back: 'wz:place|Back', report: false },
    more: sc => { assert.equal(sc.id, 'part'); assert.equal(sc.kicker, 'New sound 2 of 4 · Wob'); assert.equal(sc.title, 'Which part is Wob for?');
      assert.deepEqual(sc.steps.map(x => x.cls), ['done', 'now', '', '']);
      assert.deepEqual(sc.list.cells.map(x => x.label), ['Bass', 'Lead', 'Chord']);
      assert.deepEqual(sc.list.cells.map(x => x.wz), ['partPick', 'partPick', 'partPick']);
      assert.deepEqual(sc.list.cells.map(x => x.args), [{ part: 'bass' }, { part: 'lead' }, { part: 'chord' }]);
      assert.deepEqual(sc.list.cells.map(x => x.part), ['bass', 'lead', 'chord'], 'the view colours each cover by its part');
      // Lead and Chord: no sound of either from this app was loaded on this Orba yet (one of each played on one real
      // Orba 2, PART_TRIED), so "not tried on your Orba", never "not tried on an Orba".
      assert.deepEqual(sc.list.cells.map(x => x.sub), ['Low notes, one at a time', 'New. Not tried on your Orba yet', 'New. Not tried on your Orba yet']);
      assert.ok(sc.list.cells.every(x => !x.why && !x.gone), 'nothing greyed or hidden');
      assert.deepEqual(sc.list.cells.map(x => !!x.focused), [true, false, false]);
      assert.deepEqual(sc.main.args, { part: 'bass' });
      assert.deepEqual(sc.back.args, { place: 'files' });
      assert.equal(sc.facts, 'A sound is made for one part. For another part, make it again from the same file.');
      // R4: a tile shows only the start of its line; the panel says the focused part's line in full.
      assert.match(sc.text, /^Note A1\b.*\. Bass: Low notes, one at a time\.$/);
      assert.equal(sc.help, 'pick'); assert.equal(sc.focus, 'main'); assert.equal(sc.enter, 'main');
      assert.equal(sc.sayLine, 'Which part is Wob for? Bass. Press Enter to make it a Bass sound.'); } },
  { name: 'part, a 440 Hz note: only Lead and Chord', f: () => fx({ addSound: { draft: PART_DRAFT(440) } }),
    want: { key: 'part', main: 'wz:partPick|Make it a Lead sound', back: 'wz:place|Back', report: false },
    more: sc => { assert.deepEqual(sc.list.cells.map(x => x.label), ['Lead', 'Chord'], 'Bass is absent, not greyed');
      assert.equal(sc.list.cells.length, 2);
      // (The note itself comes from env.claimed, which this fixture keeps at A1.)
      assert.match(sc.text, /^Note .*\. Lead: New\. Not tried on your Orba yet\.$/, 'the focused part\'s line in full');
      assert.equal(sc.facts, 'A sound is made for one part. For another part, make it again from the same file. Too high for Bass: Bass sounds are made from F#0 to F3.'); } },
  { name: 'part, the Sounds tab is Chord', f: () => fx({ addSound: { draft: PART_DRAFT(55) }, env: { tabPart: () => 'chord' } }),
    want: { key: 'part', main: 'wz:partPick|Make it a Chord sound', report: false },
    more: sc => assert.deepEqual(sc.list.cells.map(x => !!x.focused), [false, false, true]) },
  { name: 'part, the Sounds tab is Bass but the note is too high for it', f: () => fx({ addSound: { draft: PART_DRAFT(440) }, env: { tabPart: () => 'bass' } }),
    want: { key: 'part', main: 'wz:partPick|Make it a Lead sound', report: false } },
  { name: 'part, the keyboard is on Chord', f: () => fx({ addSound: { draft: PART_DRAFT(440) }, V: { partFocus: 'chord' } }),
    want: { key: 'part', main: 'wz:partPick|Make it a Chord sound', report: false } },
  { name: 'part, back from SEND (a part is chosen)', f: () => fx({ addSound: { draft: READY({ part: 'lead' }) }, V: { place: 'part' } }),
    want: { key: 'part', main: 'wz:partPick|Make it a Lead sound', back: 'wz:place|Back', report: false },
    more: sc => assert.equal(sc.kicker, 'New sound 2 of 4 · Bass1') },
  { name: 'part, the first-time checks say a part was tried, or did not work', f: () => fx({ addSound: { draft: PART_DRAFT(55) }, env: { firstFor: () => false, firstFailed: p => p === 'chord' } }),
    want: { key: 'part', report: false },
    more: sc => { assert.deepEqual(sc.list.cells.map(x => x.sub), ['Low notes, one at a time', 'The tune, one note at a time', 'Did not work on your Orba last time']);
      assert.match(sc.text, /\. Bass: Low notes, one at a time\.$/); } },
  { name: 'edit', f: () => fx({ addSound: { draft: READY() }, V: { place: 'edit' } }), want: { key: 'edit', main: 'wz:editDone|Done', alt: 'addsound.hear|Hear it on this PC', back: null, report: false },
    // A usable name: the automatic focus is Done (I, X and Esc work); the box only when a name must be typed.
    more: sc => { assert.equal(sc.kicker, 'New sound 3 of 4'); assert.equal(sc.focus, 'main'); assert.equal(sc.esc, 'done'); assert.equal(sc.result, 'Saved as: Bass1.'); assert.equal(sc.editOk, true);
      assert.equal(sc.text, 'Note A1 (55.0 Hz), as detected. The Orba shows the name: letters and numbers only, up to 9.');
      assert.deepEqual(sc.extras.map(x => x.label || x.kind), ['input', 'Note lower', 'Note higher', 'Detected note']); } },
  { name: 'edit, hearing, shifted, a cut name', f: () => fx({ addSound: { draft: READY({ name: 'Bass1 Long Name', nameStem: 'Bass1Long', shift: -2 }), hearing: true }, V: { place: 'edit' } }),
    want: { key: 'edit', main: 'wz:editDone|Done', alt: 'addsound.hearStop|Stop hearing', report: false },
    more: sc => { assert.equal(sc.result, 'Only the first 9 letters and numbers are kept.'); assert.match(sc.text, /^Note A1 \(55\.0 Hz\), 2 semitones lower than detected\./); } },
  { name: 'edit, a name taken by another Bass', f: () => fx({ addSound: { draft: READY({ name: 'Epic', nameStem: 'Epic' }) }, V: { place: 'edit' } }), want: { key: 'edit', report: false },
    more: sc => { assert.equal(sc.result, 'There is already a sound called Epic. Pick another name.'); assert.equal(sc.resultCls, 'warn'); assert.equal(sc.editOk, false);
      assert.equal(sc.extras[0].aria, 'Name for the new sound'); } },
  // R2: after PART, a name taken for the chosen part goes to EDIT (never SEND with a refused Main).
  { name: 'edit, the name is taken for the chosen part', f: () => fx({ addSound: { draft: READY({ name: 'Epic', nameStem: 'Epic' }) } }), want: { key: 'edit', report: false },
    more: sc => { assert.equal(sc.kicker, 'New sound 3 of 4'); assert.equal(sc.result, 'There is already a sound called Epic. Pick another name.'); } },
  { name: 'edit, no stem', f: () => fx({ addSound: { draft: READY({ name: 'tmp', nameStem: '' }) } }), want: { key: 'edit', report: false },
    more: sc => { assert.equal(sc.result, 'Use letters or numbers (not “tmp”).'); assert.equal(sc.editOk, false); assert.equal(sc.focus, 'input', 'a name must be typed'); } },
  { name: 'edit, a Connect sound has that name', f: () => fx({ addSound: { draft: READY({ name: 'Boomy', nameStem: 'Boomy' }), mySounds: [connectRow()] } }), want: { key: 'edit', report: false },
    more: sc => { assert.equal(sc.result, 'Type another name.'); assert.equal(sc.resultCls, 'warn'); assert.equal(sc.editOk, false); } },
  { name: 'send', f: () => fx({ addSound: { draft: READY() } }), want: { key: 'send', main: 'addsound.send|Put Bass1 on my Orba…', alt: 'addsound.hear|Hear it on this PC', ans0: null, ans1: null, back: 'wz:place|Back', report: false },
    more: sc => { assert.equal(sc.kicker, 'New sound 3 of 4'); assert.equal(sc.title, 'Put Bass1 on your Orba'); assert.deepEqual(sc.back.args, { place: 'part' }, 'R2: Back goes to PART');
      assert.equal(sc.text, 'Note A1 (55.0 Hz), 2.0 s of sound. The app saves it on this PC, sends every file to the Orba, reads each one back, then uses it as your Bass so you can try it.');
      assert.equal(sc.result, 'Name Bass1 · note A1 · 2.0 s'); assert.equal(sc.extras[0].label, 'Change name or note'); assert.deepEqual(sc.extras[0].args, { place: 'edit' });
      assert.equal(sc.facts || '', ''); assert.equal(sc.help, 'pick'); } },
  { name: 'send, only the first 20 s', f: () => fx({ addSound: { draft: READY({ analysis: { f0: 55, rootNote: 33, seconds: 20, cappedFrom: 31 } }) } }), want: { key: 'send', report: false },
    more: sc => assert.equal(sc.result, 'Name Bass1 · note A1 · 20.0 s · only the first 20 s is used') },
  { name: 'send-stopped', f: () => fx({ addSound: { draft: READY(), mySounds: [STOPPED_ROW()] } }), want: { key: 'send-stopped', main: 'addsound.resume|Finish sending Bass1…', back: 'wz:place|Back', report: false },
    more: sc => { assert.deepEqual(sc.main.args, { id: ID }); assert.equal(sc.title, 'Finish sending Bass1'); } },
  { name: 'send-pc', f: () => fx({ addSound: { draft: READY(), mySounds: [row({ stateKey: 'pc', state: 'On this PC only' })] } }), want: { key: 'send-pc', main: 'addsound.resume|Send Bass1 to my Orba…', report: false },
    more: sc => assert.equal(sc.text, 'Bass1 is saved on this PC but not on your Orba yet. The app sends every file to the Orba, reads each one back, then uses it as your Bass so you can try it.') },
  // Simple screens review 2: a sound that did not work as the Bass is only sent (sendUsesIt), and the text says so.
  { name: 'send-pc, a sound that did not work', f: () => fx({ addSound: { draft: READY(), mySounds: [row({ stateKey: 'pc', state: 'On this PC only', failedAt: '2026-12-01T10:00:00.000Z' })] } }), want: { key: 'send-pc', main: 'addsound.resume|Send Bass1 to my Orba…', report: false },
    more: sc => assert.equal(sc.text, 'Bass1 is saved on this PC but not on your Orba yet. The app sends every file and reads each one back. Nothing is loaded.') },
  { name: 'send, refused for a reason of its own', f: () => fx({ addSound: { draft: READY() }, why: { 'addsound.send': 'This note is outside the range this app can make Bass sounds for (F#0 to F#3).' } }),
    want: { key: 'send', main: 'addsound.send|Put Bass1 on my Orba…', report: false },
    more: sc => { assert.equal(sc.main.why, 'This note is outside the range this app can make Bass sounds for (F#0 to F#3).'); assert.equal(sc.result, sc.main.why); assert.equal(sc.resultCls, 'warn'); } },
  { name: 'send, the last job failed', f: () => fx({ addSound: { draft: READY(), mySounds: [STOPPED_ROW()],
    job: { phase: 'idle', kind: 'install', current: { id: ID, title: 'Bass1' }, error: { text: 'Sending Bass1 stopped early.', next: 'Press Finish sending.' } } } }),
    want: { key: 'send-stopped', report: false }, more: sc => { assert.equal(sc.result, 'Sending Bass1 stopped early. Press Finish sending.'); assert.equal(sc.resultCls, 'bad'); } },
  { name: 'use', f: () => fx({ addSound: { draft: READY(), mySounds: [row()] } }), want: { key: 'use', main: 'addsound.load|Use Bass1 as my Bass…', alt: 'wz:later|Do it later', back: null, report: false },
    more: sc => { assert.deepEqual(sc.main.args, { id: ID }); assert.equal(sc.kicker, 'New sound 4 of 4'); assert.equal(sc.result, 'Your Bass sound now: Epic.'); assert.equal(sc.facts || '', ''); } },
  // R3: FIRST, the USE of the first Lead sound from this app (its warning, its way back), then HEARD.
  { name: 'first', f: () => fx({ device: { state: { leadName: 'Saw' } }, addSound: { draft: R3_DRAFT(), mySounds: [R3_ROW()] }, env: FIRST_ENV() }),
    want: { key: 'first', main: 'addsound.load|Load Wob as my Lead…', alt: 'wz:later|Do it later', back: null, report: false },
    more: sc => { assert.equal(sc.id, 'use'); assert.deepEqual(sc.main.args, { id: R3_ID }); assert.equal(sc.kicker, 'New sound 4 of 4'); assert.equal(sc.title, 'Load Wob: the first Lead sound from this app');
      assert.equal(sc.result, 'Your Lead now: Saw. After the load, one press puts it back.'); assert.equal(sc.resultCls, 'info'); } },
  { name: 'heard-wait', f: () => HEARING({ ll: { at: NOW - 1000 } }),
    want: { key: 'heard-wait', main: 'addsound.say|Say what to do', ans0: 'addsound.heardNo|No. Put Orba 2 Lead back…', ans1: 'addsound.heardYes|Yes, I hear it', alt: null, back: null, report: true },
    more: sc => { assert.equal(sc.id, 'heard'); assert.equal(sc.result, 'Play it first. Yes shows in 2 seconds.'); assert.equal(sc.ans1.why, sc.result); assert.equal(sc.ans1.gone, true, 'hidden, its place kept');
      assert.ok(!sc.ans0.gone, 'No needs no wait'); assert.equal(sc.repaintAt, NOW + 1000); } },
  { name: 'heard', f: () => HEARING(),
    want: { key: 'heard', main: 'addsound.say|Say what to do', ans0: 'addsound.heardNo|No. Put Orba 2 Lead back…', ans1: 'addsound.heardYes|Yes, I hear it', alt: null, back: null, report: true },
    more: sc => { assert.equal(sc.kicker, 'New sound 4 of 4'); assert.equal(sc.title, 'Do you hear Wob on the Lead?'); assert.equal(sc.result, 'If you close the app before you answer, it asks first.');
      assert.equal(sc.esc, 'say'); assert.equal(sc.sounds, null, 'refused: gone (a question is open)'); assert.ok(!sc.ans1.gone); } },
  { name: 'decide', f: () => fx({ device: { state: { bassName: 'Bass1' } }, addSound: { draft: READY(), mySounds: [row({ stateKey: 'bass', state: 'Your Bass sound now' })], lastLoad: LOAD_LL(), backWay: 'putBack' } }),
    want: { key: 'decide', main: 'addsound.say|Say what to do', ans0: 'addsound.putBack|Put Epic back…', ans1: 'addsound.keep|Keep Bass1…', alt: null, back: null, report: true },
    more: sc => { assert.equal(sc.kicker, 'New sound 4 of 4'); assert.equal(sc.title, 'Bass1 is your Bass now'); assert.equal(sc.result, 'If you close the app before you decide, it asks first.');
      assert.equal(sc.text, 'Play a few notes to try it. Then keep it, or put Epic back. Decide before you switch the Orba off.'); assert.equal(sc.esc, 'say');
      assert.equal(sc.escSay, 'Choose: keep Bass1, or Put Epic back.'); assert.equal(sc.sounds, null, 'refused: gone, not dimmed (F2)'); assert.equal(sc.spots.sounds, null); } },
  { name: 'decide-wait', f: () => fx({ device: { state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL({ at: NOW - 1000 }), backWay: 'putBack' } }),
    want: { key: 'decide-wait', main: 'addsound.say|Say what to do', ans0: 'addsound.putBack|Put Epic back…', ans1: 'addsound.keep|Keep Bass1…', report: true },
    more: sc => { assert.equal(sc.kicker, 'Try your new Bass'); assert.equal(sc.result, 'Try the sound first. Keep shows in 2 seconds.'); assert.equal(sc.ans1.why, sc.result); assert.equal(sc.ans1.gone, true, 'C1: hidden, its place kept');
      assert.equal(sc.repaintAt, NOW + 1000, 'repainted when the count says 1 second'); } },
  { name: 'decide-stock', f: () => fx({ device: { state: { bassName: 'Bass1', battery: 40 } }, addSound: { mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL(), backWay: 'stock' },
    why: { 'addsound.putBack': 'Charge the Orba to at least 50 % (now 40 %). Or use the stock Bass now.', 'addsound.stockNow': null } }),
    want: { key: 'decide-stock', main: 'addsound.say|Say what to do', ans0: 'addsound.stockNow|Use the stock Bass now…', ans1: 'addsound.keep|Keep Bass1…', report: true },
    // The title says "Bass1 is your Bass now": the text does not start with it again.
    more: sc => { assert.equal(sc.text, `${M.stockStep5Text(LOAD_LL(), 'Charge the Orba to at least 50 % (now 40 %). Or use the stock Bass now.', { lead: false })} Decide before you switch the Orba off.`);
      assert.match(sc.text, /^Putting Epic back cannot run now: /); } },
  { name: 'decide, no way back', f: () => fx({ device: { state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL({ bassBefore: '', backKind: null }) } }),
    want: { key: 'decide', main: 'addsound.say|Say what to do', ans0: null, ans1: 'addsound.keep|Keep Bass1…', report: true },
    more: sc => { assert.match(sc.text, /pick another Bass sound on the Sounds screen/); assert.equal(sc.escSay, 'Choose: keep Bass1, or pick another Bass sound on the Sounds screen.'); } },
  { name: 'decide, the Orba did not answer', f: () => fx({ device: { state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL({ unclear: true }), backWay: 'putBack' } }),
    want: { key: 'decide', report: true }, more: sc => { assert.equal(sc.result, E.LOAD_NO_ANSWER.text); assert.equal(sc.resultCls, 'warn'); } },
  { name: 'decide, after a restart', f: () => fx({ device: { state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL({ restored: true, at: 0 }), backWay: 'putBack' } }),
    want: { key: 'decide', report: true }, more: sc => assert.equal(sc.result, 'The app was closed before you decided.') },
  { name: 'donekept', f: () => fx({ device: { state: { bassName: 'Bass1' } }, addSound: { draft: READY(), mySounds: [row({ stateKey: 'bass', state: 'Your Bass sound now' })], lastLoad: LOAD_LL({ decision: 'kept' }) } }),
    want: { key: 'donekept', main: 'wz:mine|Back to my sounds', alt: 'wz:another|Add another sound', back: null, report: false },
    more: sc => { assert.equal(sc.title, 'Bass1 is your Bass sound'); assert.equal(sc.text, 'Your Orba starts with it next time too.'); } },
  { name: 'doneback', f: () => fx({ addSound: { draft: READY(), mySounds: [row()], lastLoad: LOAD_LL({ decision: 'putBack' }) } }),
    want: { key: 'doneback', main: 'wz:mine|Back to my sounds', alt: 'addsound.load|Use Bass1 as my Bass…', back: null, report: false },
    more: sc => { assert.equal(sc.title, 'Epic is your Bass again'); assert.equal(sc.text, 'Bass1 stays on your Orba. You can try it again here or from My sounds.'); } },
  { name: 'soundfailed', f: () => fx({ addSound: { draft: READY(), mySounds: [row({ stateKey: 'failed', state: 'Did not work as a Bass sound' })] } }),
    want: { key: 'soundfailed', main: 'wz:another|Add another sound', alt: null, report: true },
    more: sc => { assert.equal(sc.title, 'Bass1 did not work on your Orba'); assert.equal(sc.help, 'restart'); } },
  { name: 'finish', f: () => fx({ addSound: { mySounds: [STOPPED_ROW()], stoppedRun: { kind: 'install', rowId: ID } }, recovery: true }),
    want: { key: 'finish', main: 'addsound.resume|Finish sending Bass1…', alt: 'wz:skipFinish|Add a different sound', back: null, report: true },
    more: sc => { assert.equal(sc.kicker, 'Not finished'); assert.equal(sc.title, 'Bass1 is not finished'); assert.deepEqual(sc.main.args, { id: ID }); assert.equal(sc.help, 'stop'); assert.equal(sc.facts || '', ''); } },
  { name: 'finish, a Connect sound', f: () => fx({ addSound: { mySounds: [connectRow()], stoppedRun: { kind: 'install', rowId: CONNECT_ID } }, recovery: true }),
    want: { key: 'finish', main: 'addsound.resume|Send Boomy to my Orba…', report: true },
    more: sc => assert.equal(sc.text, 'The Orba passed the check. Press Send Boomy to my Orba: it reads every file and writes the ones that are missing. Nothing is loaded.') },
  { name: 'finish skipped: Add a different sound', f: () => fx({ addSound: { mySounds: [STOPPED_ROW()], stoppedRun: { kind: 'install', rowId: ID } }, recovery: true, V: { skipFinish: ID } }),
    want: { key: 'files', report: false } },
  // 4.4 jobs and stops
  { name: 'run-send', f: () => fx({ addSound: { draft: READY(), mySounds: [STOPPED_ROW()], job: { phase: 'sending', kind: 'install', current: { id: ID, title: 'Bass1' }, progress, stopRequested: false } } }),
    want: { key: 'run-send', main: null, alt: null, ans0: null, ans1: null, back: null, report: false },
    more: sc => { assert.equal(bt(sc.spots.stop), 'addsound.stop|Stop after this file'); assert.equal(sc.kicker, 'New sound 3 of 4'); assert.equal(sc.title, 'Sending Bass1 to your Orba');
      assert.equal(sc.focus, 'frame'); assert.equal(sc.enter, 'where'); assert.equal(sc.spots.sounds, null, 'refused: gone (F2)'); assert.equal(sc.progress.line, '40 %, about 1 minute left');
      assert.equal(M.where(sc, {}, {}), 'Sending Bass1 to your Orba. 40 %, about 1 minute left. Press Esc to stop after this file.'); } },
  { name: 'run-stopping', f: () => fx({ addSound: { job: { phase: 'sending', kind: 'install', current: { id: ID, title: 'Bass1' }, progress, stopRequested: true } } }),
    want: { key: 'run-stopping', main: null, report: false },
    more: sc => { assert.equal(sc.spots.stop, null, 'refused once pressed: gone, never dimmed (the text says it is stopping)'); assert.equal(sc.stop, null);
      assert.equal(M.where(sc, {}, {}), `Sending Bass1 to your Orba. 40 %, about 1 minute left. ${E.STOP_TEXT}`); assert.equal(sc.kicker, 'My sounds'); assert.equal(sc.text, 'Stopping after this file. Keep the Orba plugged in.'); } },
  { name: 'run-save', f: () => fx({ addSound: { draft: READY(), job: { phase: 'saving', kind: 'install', current: { title: 'Bass1' } } } }), want: { key: 'run-save', main: null, report: false },
    more: sc => { assert.equal(sc.title, 'Saving Bass1 on this PC'); assert.equal(sc.spots.stop, null, 'Stop only while sending'); assert.equal(sc.kicker, 'New sound 3 of 4', 'the draft\'s own job, before its row is listed'); } },
  { name: 'run-load', f: () => fx({ addSound: { draft: READY(), mySounds: [row()], job: { phase: 'loading', kind: 'load', current: { id: ID, title: 'Bass1' }, progress } } }), want: { key: 'run-load', main: null, report: false },
    more: sc => { assert.equal(sc.kicker, 'New sound 4 of 4'); assert.equal(sc.title, 'Loading Bass1 on your Orba'); } },
  { name: 'run-check', f: () => fx({ addSound: { job: { phase: 'checking', kind: 'check' } } }), want: { key: 'run-check', main: null, report: false },
    more: sc => { assert.equal(sc.title, 'Checking the Orba'); assert.equal(sc.text, 'It only reads. Nothing is written. If it answers, sending and loading are on again.'); } },
  { name: 'run-list', f: () => fx({ addSound: { job: { phase: 'listing', kind: 'list' } } }), want: { key: 'run-list', main: null, alt: null, ans0: null, ans1: null, back: null, report: false },
    more: sc => { assert.equal(sc.title, E.LISTING_TITLE); assert.equal(sc.text, E.LISTING_TEXT); assert.equal(sc.spots.stop, null, 'a listing only reads: no Stop'); assert.equal(sc.kicker, 'My sounds');
      assert.equal(sc.focus, 'frame'); assert.equal(sc.enter, 'where'); assert.equal(sc.spots.sounds, null, 'refused: gone (F2)');
      assert.equal(M.where(sc, {}, {}), `${E.LISTING_TITLE}. Starting. ${E.busyEscText({ phase: 'listing', kind: 'list' })}`.trim()); } },
  { name: 'stop-wait', f: () => fx({ addSound: { latch: LATCH({ endedAt: NOW - 2000 }), latchStopped: 'Sending Bass1 stopped early.', mySounds: [STOPPED_ROW()], stoppedRun: { kind: 'install', rowId: ID } }, recovery: true }),
    want: { key: 'stop-wait', main: 'addsound.check|Check the Orba', alt: null, ans0: null, ans1: null, back: null, report: true },
    more: sc => { assert.equal(sc.kicker, 'Stopped early'); assert.equal(sc.title, 'Wait 10 seconds'); assert.equal(sc.main.why, E.RECOVERY_TEXT.wait); assert.equal(sc.repaintAt, NOW - 2000 + 10_000);
      assert.equal(sc.text, `1. Now: ${E.RECOVERY_TEXT.wait}\n2. Next: ${E.RECOVERY_TEXT.check}\n3. Next: Press Finish sending Bass1.`);
      assert.equal(sc.result, 'Sending Bass1 stopped early: the Orba stopped answering. Keep the Orba plugged in unless a step says to unplug it.'); assert.equal(sc.esc, 'say'); assert.equal(sc.escSay, E.RECOVERY_TEXT.wait); } },
  { name: 'stop-check', f: () => fx({ addSound: { latch: LATCH(), latchStopped: 'Sending Bass1 stopped early.' }, recovery: true }), want: { key: 'stop-check', main: 'addsound.check|Check the Orba', report: true },
    more: sc => { assert.equal(sc.main.why, null); assert.equal(sc.title, 'Check the Orba'); } },
  { name: 'stop-unplug', f: () => fx({ addSound: { latch: LATCH({ fileMayBeOpen: true }), latchStopped: 'Sending Bass1 stopped early.' }, recovery: true }), want: { key: 'stop-unplug', main: 'addsound.check|Check the Orba', report: true },
    more: sc => { assert.equal(sc.title, 'Unplug the Orba, then plug it back in'); assert.equal(sc.main.why, null, 'an unplug the app did not see never locks Check'); } },
  { name: 'stop-restart', f: () => fx({ addSound: { latch: LATCH(), latchStopped: 'Sending Bass1 stopped early.', lastCheck: { at: 1, result: 'noControl' } }, recovery: true }), want: { key: 'stop-restart', main: null, report: true },
    more: sc => { assert.equal(sc.title, 'Close the app and start it again'); assert.equal(sc.help, 'restart'); } },
  // places
  { name: 'sounds', f: () => fx({ addSound: { mySounds: [row(), row({ id: ID2, title: 'Deep' }), connectRow(), row({ id: 'Sub_' + 'e'.repeat(32), title: 'Sub', stateKey: 'pc', state: 'On this PC only' }), row({ id: 'Low_' + 'f'.repeat(32), title: 'Low', stateKey: 'stopped', state: 'Stopped: 1 of 9 files on the Orba' })] }, V: { place: 'sounds' } }),
    want: { key: 'sounds', main: 'wz:addSound|Add a sound', alt: null, back: 'sounds.all|All sounds', report: false },
    more: sc => { assert.equal(sc.list.count, 'On your Orba now: Drum not read yet · Bass Epic · Chord not read yet · Lead not read yet.'); assert.equal(sc.list.cells.filter(Boolean).length, 4); assert.equal(sc.list.cells[0].aria, 'Bass1. On your Orba. Note A1.');
      // G3: My sounds on My sounds is gone; the kicker and the title differ. The kicker has the page and the space used.
      assert.equal(sc.spots.sounds, null); assert.match(sc.kicker, /^My sounds · page 1 of 2 · \d+\.\d MB of 200 MB used on your Orba$/); assert.equal(sc.title, 'Your sounds');
      assert.equal(sc.list.folder.aria, 'Open the folder with your sounds'); assert.equal(sc.back.args, undefined, 'All sounds is the app\'s own action');
      // C4: the notice says Main changed meaning, until Main was pressed here once.
      assert.equal(sc.facts, E.MINE_NOTICE); assert.equal(sc.focus, 'main'); assert.equal(sc.enter, 'main'); } },
  { name: 'sounds-empty', f: () => fx({ V: { place: 'sounds' } }), want: { key: 'sounds-empty', main: 'wz:addSound|Add a sound', back: 'sounds.all|All sounds', report: false },
    // The count line is one short line; the rest is in the cell area (never cut).
    more: sc => { assert.equal(sc.title, 'No sounds yet'); assert.match(sc.list.count, /^On your Orba now: /); assert.equal(sc.list.msg, 'Sounds you make here are listed here, and sounds made in Artiphon Connect.'); assert.equal(sc.list.msgSlot, 'listMsg');
      assert.equal(sc.kicker, 'My sounds · page 1 of 1 · 0 MB of 200 MB used on your Orba');
      // No sound to open: no C4 notice, and the line does not say "Press a sound".
      assert.equal(sc.facts, '');
      assert.equal(M.where(sc, {}, {}), 'My sounds, page 1 of 1, 0 sounds. On your Orba now: Drum not read yet · Bass Epic · Chord not read yet · Lead not read yet. Sounds you make here are listed here, and sounds made in Artiphon Connect. Press Enter to add a sound.'); } },
  { name: 'sound pc', f: () => fx({ addSound: { mySounds: [row({ stateKey: 'pc', state: 'On this PC only' })], selected: ID }, V: { place: 'sound' } }),
    want: { key: 'sound', main: 'addsound.resume|Send Bass1 to my Orba…', alt: `addsound.hearRow|Hear it on this PC`, back: 'wz:place|Back', report: false },
    more: sc => { assert.deepEqual(sc.back.args, { place: 'sounds' }); assert.equal(bt(sc.spots.ans0), 'addsound.trash|Move to the Recycle Bin…', 'the Recycle Bin is in the ans0 spot');
      assert.match(sc.text, /Saved on this PC\. Not on your Orba\.$/);
      assert.equal(sc.spots.sounds, null, 'G3: My sounds would do what Back does here'); assert.equal(sc.armKey, `sound:${ID}`); } },
  { name: 'sound stopped', f: () => fx({ addSound: { mySounds: [STOPPED_ROW()], selected: ID }, V: { place: 'sound' } }), want: { key: 'sound', main: 'addsound.resume|Finish sending Bass1…', alt: null, report: false } },
  { name: 'sound connect', f: () => fx({ addSound: { mySounds: [connectRow()], selected: CONNECT_ID }, V: { place: 'sound' } }), want: { key: 'sound', main: 'addsound.resume|Send Boomy to my Orba…', alt: 'addsound.verify|Check Boomy on my Orba…', ans0: null, report: false },
    more: sc => { assert.equal(sc.extras.length, 0, 'no Recycle Bin for a Connect sound'); assert.match(sc.text, /Made in Artiphon Connect\. Not checked on your Orba\.$/); } },
  { name: 'sound onorba', f: () => fx({ addSound: { mySounds: [row()], selected: ID }, V: { place: 'sound' } }), want: { key: 'sound', main: 'addsound.load|Use Bass1 as my Bass…', alt: 'addsound.hearRow|Hear it on this PC', ans0: null, report: false },
    more: sc => { assert.match(sc.text, /Every file was checked( .+)?\.$/); assert.equal(sc.result, E.TRASH_ON_ORBA_WHY, 'the hidden Recycle Bin says why (SPEC 4.2)'); } },
  { name: 'sound onorba, Connect', f: () => fx({ addSound: { mySounds: [connectRow({ stateKey: 'onorba', state: 'On your Orba' })], selected: CONNECT_ID }, V: { place: 'sound' } }),
    want: { key: 'sound', main: 'addsound.load|Use Boomy as my Bass…', alt: 'addsound.verify|Check Boomy on my Orba…', ans0: null, report: false } },
  { name: 'sound bass', f: () => fx({ device: { state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'bass', state: 'Your Bass sound now' })], selected: ID }, V: { place: 'sound' } }),
    want: { key: 'sound', main: 'addsound.hearRow|Hear it on this PC', alt: null, ans0: null, report: false },
    more: sc => assert.match(sc.text, /Bass1 is your Bass\.$/) },
  { name: 'sound failed', f: () => fx({ addSound: { mySounds: [row({ stateKey: 'failed', state: 'Did not work as a Bass sound' })], selected: ID }, V: { place: 'sound' } }),
    want: { key: 'sound', main: 'addsound.verify|Check Bass1 on my Orba…', alt: 'addsound.tryAgain|Try Bass1 again…', ans0: null, report: false },
    more: sc => { assert.equal(sc.focus, 'main'); assert.deepEqual(sc.alt.args, { id: ID }); assert.match(sc.text, /It did not work as your Bass.*: it gave an error\. Do not load it again unless you are at your Orba\.$/); } },
  { name: 'sound partial', f: () => fx({ addSound: { mySounds: [row({ stateKey: 'partial', state: E.PARTIAL_TEXT })], selected: ID }, V: { place: 'sound' } }),
    want: { key: 'sound', main: null, alt: null, ans0: null, report: false },
    // C1: the hidden Recycle Bin gives its reason too (SPEC 4.2).
    more: sc => { assert.ok(sc.text.endsWith(E.PARTIAL_TEXT), sc.text); assert.equal(sc.result, E.TRASH_ON_ORBA_WHY, 'P2 check D: PARTIAL_TEXT says to make it again; the line does not repeat it'); } },
  { name: 'sound, the load refused for a reason of its own', f: () => fx({ addSound: { mySounds: [row()], selected: ID }, V: { place: 'sound' }, why: { 'addsound.load': 'Wait until the current job on the Orba finishes.' } }),
    want: { key: 'sound', main: 'addsound.load|Use Bass1 as my Bass…', alt: 'addsound.hearRow|Hear it on this PC', report: false },
    more: sc => { assert.equal(sc.result, `Wait until the current job on the Orba finishes. ${E.TRASH_ON_ORBA_WHY}`); assert.equal(sc.resultCls, 'warn'); assert.equal(sc.main.why, 'Wait until the current job on the Orba finishes.');
      assert.equal(sc.main.gone, true, 'C1: Main is hidden, never dimmed; the result line says why'); assert.equal(sc.focus, 'frame'); assert.equal(sc.enter, 'where'); } },
  { name: 'sound, the four things not asked yet (the load confirm asks them)', f: () => fx({ addSound: { mySounds: [row()], selected: ID }, V: { place: 'sound' }, pf: { ticked: false } }),
    want: { key: 'sound', main: 'addsound.load|Use Bass1 as my Bass…', back: 'wz:place|Back' },
    more: sc => { assert.equal(sc.kicker, 'My sounds'); assert.deepEqual(sc.back.args, { place: 'sounds' }); } },
  { name: 'sound, the Orba is unplugged', f: () => fx({ device: { status: 'disconnected' }, addSound: { mySounds: [row()], selected: ID }, V: { place: 'sound' } }),
    want: { key: 'orbawait-usb', main: null, back: 'wz:place|Back', report: true } },
  { name: 'help', f: () => SENDING({ V: { place: 'help' } }), want: { key: 'help', main: 'wz:place|Back to Put Bass1 on your Orba', alt: null, back: 'wz:place|Back', report: true },
    more: sc => { assert.equal(sc.kicker, 'Help · 1 of 11'); assert.equal(sc.title, 'What to do now'); assert.equal(sc.focus, 'helpbox'); assert.equal(sc.result, '');
      assert.equal(sc.spots.help, null, 'G3: Help on Help is gone'); assert.deepEqual(sc.extras.map(x => x.label), ['Previous topic', 'Next topic'], 'P1: no Start the setup again');
      assert.deepEqual(sc.extras.map(x => x.args?.key ?? null), ['keys', 'pick']); assert.ok(sc.helpText.startsWith('New sound 3 of 4. Put Bass1 on your Orba.'), sc.helpText); } },
  { name: 'help over a send', f: () => fx({ V: { place: 'help', helpTopic: 'stop' }, addSound: { job: { phase: 'sending', kind: 'install', current: { title: 'Bass1' }, progress } } }),
    want: { key: 'help-stop', main: 'wz:place|Back to Sending Bass1 to your Orba', back: 'wz:place|Back', report: true },
    more: sc => { assert.equal(sc.result, 'Waiting for you: Sending Bass1 to your Orba. My sounds opens when the send ends.'); assert.equal(sc.resultCls, 'warn'); assert.equal(bt(sc.spots.stop), 'addsound.stop|Stop after this file');
      assert.equal(sc.spots.sounds, null, 'K1: the send covers every place, so Help has no My sounds');
      assert.equal(sc.extras.length, 2, 'Previous topic and Next topic only'); } },
  { name: 'help at the engine\'s section', f: () => fx({ addSound: { helpSection: 'restart' }, V: { place: 'help' } }), want: { key: 'help-restart', report: true },
    more: sc => { assert.equal(sc.title, 'If the Orba keeps restarting'); assert.match(sc.helpText, /Press Save a problem report at the top right\.$/); } },
  { name: 'nostart', f: () => fx({ env: { whyNot: undefined } }), want: { key: 'nostart', main: null, alt: null, ans0: null, ans1: null, back: null, report: false },
    more: sc => { assert.equal(sc.title, 'My sounds did not start'); assert.equal(sc.text, 'See Diagnostics.');
      assert.deepEqual(M.SPOT_NAMES.filter(n => sc.spots[n]), ['help', 'where'], 'every spot is gone except Help and Where am I?'); assert.equal(sc.enter, 'where'); } },
];

const ALL = () => CASES.map(c => { const f = c.f(); return { name: c.name, c, f, sc: screenOf(f) }; });

test('model matrix: every screen card of the redesign, with its key, buttons and report spot', () => {
  for (const { name, c, sc } of ALL()) {
    const w = c.want;
    assert.equal(sc.key, w.key, name);
    for (const n of ['main', 'alt', 'ans0', 'ans1', 'back']) if (n in w) assert.equal(bt(sc.spots[n]), w[n], `${name}: ${n}`);
    if ('report' in w) assert.equal(!!sc.report, w.report, `${name}: report`);
    if (sc.report) assert.equal(bt(sc.report), 'addsound.report|Save a problem report…', name);
    assert.equal(bt(sc.spots.where), 'wz:where|Where am I?', name);
    c.more?.(sc);
  }
  // Every screen id and variant of the cards is in the matrix.
  const keys = new Set(ALL().map(x => x.sc.key));
  for (const k of ['files', 'files-looking', 'files-empty', 'files-reading', 'part', 'edit', 'send', 'send-stopped', 'send-pc', 'use', 'first', 'heard', 'heard-wait', 'decide', 'decide-wait', 'decide-stock', 'donekept', 'doneback', 'soundfailed', 'finish',
    'orbawait-usb', 'orbawait-control', 'orbawait-battery', 'orbawait-connect', 'orbawait-busy', 'orbawait-backup', 'orbawait-space', 'orbawait-orba',
    'run-send', 'run-save', 'run-load', 'run-check', 'run-list', 'run-stopping', 'stop-wait', 'stop-unplug', 'stop-check', 'stop-restart', 'sounds', 'sounds-empty', 'sound', 'help', 'nostart']) {
    assert.ok(keys.has(k), k);
  }
  // P1: the setup screens are gone (4.9): no fixture can reach one.
  for (const k of ['s1', 's1-start', 's1-look', 's1-noinc', 'mismatch', 's2', 's3stock', 's3', 's4', 'answer', 'answer-wait', 's5', 's5-failed', 'setupnote', 'tonefailed', 'layout', 'setupdone']) assert.ok(!keys.has(k), k);
  // Simple screens (2026-12-07): the four things are never a screen of their own.
  assert.ok(!keys.has('checklist'));
  const ids = new Set(ALL().map(x => x.sc.id));
  assert.deepEqual([...ids].sort(), ['decide', 'donekept', 'doneback', 'edit', 'files', 'finish', 'heard', 'help', 'nostart', 'orbawait', 'part', 'run', 'send', 'sound', 'sounds', 'soundfailed', 'stop', 'use'].sort());
});

// ---- the invariants, on every fixture ------------------------------------------------------------
// R3: HEARD's two answers are answers too (No runs the way back, so it changes the Orba).
const ANSWER_IDS = new Set(['addsound.keep', 'addsound.heardYes', 'addsound.heardNo']);
// The Orba-changing presses (P1: the setup's own are gone).
const ORBA_IDS = new Set(['addsound.send', 'addsound.resume', 'addsound.load', 'addsound.tryAgain', 'addsound.putBack', 'addsound.stockNow', 'addsound.keep', 'addsound.remove', 'addsound.finishRemove', 'addsound.heardNo']);
const BIG = new Set(['main', 'alt', 'ans0', 'ans1']);
/** Every shown press on a screen with where it sits: { b, at } (at: a spot name, 'extras' or 'list'). */
function pressesOf(sc) {
  const out = [];
  for (const n of M.SPOT_NAMES) if (sc.spots[n]) out.push({ b: sc.spots[n], at: n });
  for (const x of sc.extras || []) if (x && x.kind !== 'input') out.push({ b: x, at: 'extras' });
  const l = sc.list;
  if (l) for (const x of [...(l.filters || []), ...(l.cells || []), l.prev, l.next, l.folder]) if (x) out.push({ b: x, at: 'list' });
  return out;
}
/** Every text the view shows or says for this screen (labels, lines, the where line, the help topics). */
function textsOf(sc, f) {
  const t = [sc.kicker, sc.title, sc.text, sc.result, sc.facts, sc.escSay, sc.helpText, sc.list?.msg, sc.list?.count, sc.progress?.line, sc.progress?.valueText, M.where(sc, f.s, f.env)];
  for (const x of sc.steps || []) t.push(x.sr);
  for (const { b } of pressesOf(sc)) t.push(b.label, b.sub, b.aria, b.why);
  for (const tp of M.HELP_TOPICS) t.push(tp.title, M.helpText(tp.key, f.s, f.V, f.env));
  return t.filter(x => typeof x === 'string' && x);
}
const BANNED = /\b(rung|latch|preset|sample pool|R13|transcript)\b|First time \d|first-time/i;

test('invariants 1 to 4: answers only in the answer row, Orba changes only in the big spots, Stop and the tick in their places, automatic focus never on an answer', () => {
  const targets = [...Object.values(E.BACK_TARGET), ...ORBA_IDS, ...M.OWN_CONFIRM_IDS];
  for (const { name, sc } of ALL()) {
    for (const { b, at } of pressesOf(sc)) {
      // 1. Keep only in ans0 / ans1.
      if (ANSWER_IDS.has(b.id)) assert.ok(at === 'ans0' || at === 'ans1', `${name}: ${b.id} in ${at}`);
      // 2. Orba-changing presses only in main, alt, ans0 or ans1 (each one opens the engine's confirm: below).
      if (ORBA_IDS.has(b.id)) { assert.ok(BIG.has(at), `${name}: ${b.id} in ${at}`); assert.ok(M.CONFIRMED_IDS.includes(b.id), b.id); }
      // The listing asks first too (its run holds the Orba's port): a big spot, never the answer row.
      if (M.OWN_CONFIRM_IDS.includes(b.id)) assert.ok(at === 'main' || at === 'alt' || (b.id === 'addsound.restarted' && at === 'ans0'), `${name}: ${b.id} in ${at}`);
      // 3. Stop only in the stop spot; the tick only as CHECKLIST's Main, behind the view's confirm.
      if (b.id === 'addsound.stop') assert.equal(at, 'stop', name);
      if (at === 'stop') { assert.equal(b.id, 'addsound.stop', name); assert.equal(sc.alt, null, `${name}: Stop and Alt share one rectangle`); }
      if (b.id === 'addsound.tick') { assert.equal(sc.id, 'checklist', name); assert.equal(at, 'main', name); assert.equal(b.confirm, 'tick', name); }
    }
    if (sc.id === 'decide' || sc.id === 'heard') assert.equal(sc.main.id, 'addsound.say', name);
    // 4. The automatic focus (a screen opens, Enter on the frame, "Go back to the app") never lands on an answer.
    assert.ok(!M.ANSWER_SPOTS.includes(sc.focus), `${name}: focus ${sc.focus}`);
    for (const t of targets) assert.ok(!M.ANSWER_SPOTS.includes(M.goBackSpot(sc, t)), `${name}: go back to ${t}`);
  }
  // The answers are ordinary buttons Tab can reach (the planner's amendment): the view writes a tab index
  // only on the frame, the Help text box, the filters and the list cells, never on a spot.
  const view = readFileSync(new URL('../src/renderer/views/mysounds.js', import.meta.url), 'utf8');
  const tabLines = view.split('\n').filter(l => /tabindex|tabIndex/.test(l) && !/^\s*(\/\/|\*)/.test(l));
  assert.ok(tabLines.length >= 4, tabLines.join('\n'));
  // (the last one is the empty cell's: cells.forEach, after c.focused)
  for (const l of tabLines) assert.match(l, /class: 'wz'|class: 'as-helpbox'|'as-filter'|f\.checked|class: 'btn as-cell'|c\.focused|^\s*\} else b\.tabIndex = -1;$/, l);
  assert.match(view, /const mkSpot = n => \{ const b = mkBtn\(`as-spot as-\$\{n\}`, \{ 'data-spot': n \}\);/);
  assert.doesNotMatch(view, /spot\[[^\]]*\]\.tabIndex|spot\.\w+\.tabIndex/);
});

test('invariant 2: each Orba-changing press, and each press in OWN_CONFIRM_IDS, opens the engine\'s own confirm first (engine source)', () => {
  const src = readFileSync(new URL('../src/renderer/engines/addsound.js', import.meta.url), 'utf8');
  assert.deepEqual([...M.CONFIRMED_IDS].sort(), [...ORBA_IDS].sort());
  // SPEC 4.3: the listing changes nothing on the Orba, so it is not in CONFIRMED_IDS, but it still asks first.
  assert.deepEqual([...M.OWN_CONFIRM_IDS], ['addsound.listOrba', 'addsound.listSound']);
  assert.ok(!M.CONFIRMED_IDS.includes('addsound.listOrba'));
  assert.ok(Object.isFrozen(M.OWN_CONFIRM_IDS));
  for (const id of [...M.CONFIRMED_IDS, ...M.OWN_CONFIRM_IDS]) {
    const line = src.split('\n').find(l => l.includes(`def({ id: '${id}'`));
    assert.ok(line, id);
    const fn = /run: quiet\((?:args => )?(\w+)/.exec(line)?.[1];
    assert.ok(fn, `${id}: its run`);
    const start = src.search(new RegExp(`\\n    (async )?function ${fn}\\(`));
    assert.ok(start > 0, `${id}: function ${fn}`);
    const rest = src.slice(start + 1);
    const end = rest.slice(1).search(/\n    (async )?function \w+\(/);
    const body = end > 0 ? rest.slice(0, end + 1) : rest;
    // R3: HEARD's No asks through the way back it runs (Put back, or the stock sound), each of which asks first.
    if (fn === 'heardNo') { assert.match(body, /return putBack\(\);/); assert.match(body, /return stockNow\(\);/); assert.doesNotMatch(body, /installAndVerify|loadAfterVerify|runLoad\(/); continue; }
    assert.match(body, /confirmHere\(/, `${id}: ${fn} asks first`);
  }
});

test('invariants 5 to 7: unique names, plain words, short texts', () => {
  for (const { name, sc, f } of ALL()) {
    // 5. Names are unique on each screen by visibleName (bar, extras and cells too); a file row by its full name.
    const names = pressesOf(sc).map(({ b }) => (b.wz === 'useRow' && b.aria ? b.aria : vn(b.label)));
    assert.equal(new Set(names).size, names.length, `${name}: ${names.join(' | ')}`);
    for (const { b } of pressesOf(sc)) {
      assert.ok(vn(b.label), `${name}: a press with no name`);
      if (b.aria) assert.ok(b.aria.startsWith(vn(b.label)), `${name}: "${b.aria}" starts with "${vn(b.label)}"`);
    }
    // 6. No engine words, no "First time N", nothing a program would print.
    for (const t of textsOf(sc, f)) {
      assert.doesNotMatch(t, BANNED, `${name}: ${t}`);
      assert.doesNotMatch(t, /undefined|\bnull\b|\[object|NaN/, `${name}: ${t}`);
    }
    assert.doesNotMatch(M.where(sc, f.s, f.env), /\.\s*\./, `${name}: no sentence ends with two dots`);
    // 7. Kicker and title, and their sizes.
    assert.ok(sc.kicker, `${name}: kicker`);
    assert.ok(sc.title, `${name}: title`);
    // FIRST's title is DESIGN D2's own words: at most 51 letters (a 9-letter name, Chord); the title box takes 3 lines.
    assert.ok(sc.title.length <= (sc.key === 'first' ? 51 : 40), `${name}: title "${sc.title}"`);
    if (!sc.block) assert.ok(sc.text.length <= 240, `${name}: text ${sc.text.length}`);
    if (sc.main) assert.ok(sc.main.label.length <= 60, `${name}: main "${sc.main.label}"`);
  }
});

test('invariant 8: gated() turns a refused forward step into the screen that says what to fix', () => {
  // Each automatic check failing alone, on SEND (a send needs every one of them, the `orba` item too).
  const each = {
    usb: { device: { status: 'disconnected' } }, control: { device: { mode: 'observe', modeReason: 'paused' } }, battery: { device: { state: { battery: 30 } } },
    connect: { pf: { connectOpen: 'open' } }, busy: { pf: { scenesBusy: true } }, backup: { pf: { backup: null } }, space: { pf: { spaceUsed: 250e6 } },
    orba: { pf: { orba: ORBA_NEW } },
  };
  for (const [id, o] of Object.entries(each)) {
    const f = SENDING(o);
    const failing = f.s.addSound.checklist.auto.filter(x => !x.ok).map(x => x.id);
    assert.ok(failing.includes(id), id);
    const sc = screenOf(f);
    assert.equal(sc.key, `orbawait-${id}`, id);
    assert.equal(sc.kicker, 'New sound 3 of 4', id);
    // The same through gated() itself, on a card that is not refused.
    const X = { id: 'send', key: 'send', kicker: 'New sound 3 of 4', title: 'Put Bass1 on your Orba', main: { label: 'Put Bass1 on my Orba…', id: 'addsound.send' } };
    assert.equal(M.gated(X, f.s, f.env).key, `orbawait-${id}`, id);
  }
  // 4.5: the `orba` item guards send, resume, load and verify; never the listing itself, nor the way back
  // (putBack: the engine's putBackBlocker adds it for a way back of the user's own, B2).
  const nl = SENDING({ pf: { orba: ORBA_NEW } });
  for (const id of ['addsound.send', 'addsound.resume', 'addsound.load', 'addsound.verify']) assert.equal(nl.env.whyNot(id, { id: ID }), E.ORBA_WHY, id);
  for (const id of ['addsound.listOrba', 'addsound.putBack']) assert.equal(nl.env.whyNot(id), null, id);
  // The stock Bass is never held by the `orba` item (here it is refused only for having nothing to replace, P2 check A).
  assert.equal(nl.env.whyNot('addsound.stockNow'), 'There is no new sound to replace.');
  // The listing needs the Orba plugged in, with control, Connect closed and nothing busy; not the battery,
  // the backup, the space or the tick.
  for (const [o, want] of [[{ device: { status: 'disconnected' } }, 'usb'], [{ pf: { connectOpen: 'open' } }, 'connect'], [{ pf: { scenesBusy: true } }, 'busy']]) {
    const g = SENDING({ ...o, pf: { orba: ORBA_NEW, ...(o.pf || {}) } });
    assert.equal(g.env.whyNot('addsound.listOrba'), g.s.addSound.checklist.auto.find(x => x.id === want).why, want);
  }
  for (const pf of [{ backup: null }, { spaceUsed: 250e6 }, { ticked: false }]) assert.equal(SENDING({ pf: { orba: ORBA_NEW, ...pf } }).env.whyNot('addsound.listOrba'), null, JSON.stringify(pf));
  assert.equal(SENDING({ device: { state: { battery: 30 } }, pf: { orba: ORBA_NEW } }).env.whyNot('addsound.listOrba'), null, 'battery');
  // A load's battery reason ends in "Or use the stock Bass now.": still the battery screen.
  const low = fx({ device: { state: { battery: 30 } } });
  const X = { id: 'use', key: 'use', kicker: 'New sound 4 of 4', main: { label: 'Use Bass1 as my Bass…', id: 'addsound.load', args: { id: ID } } };
  assert.equal(M.gated(X, low.s, { ...low.env, whyNot: () => E.loadBatteryWhy(low.s) }).key, 'orbawait-battery');
  // Simple screens (2026-12-07): the tick alone stops nothing (the confirm asks the four things).
  const tick = fx({ pf: { ticked: false } });
  const Y = { id: 'send', key: 'send', kicker: 'New sound 3 of 4', steps: [{ cls: 'done' }], back: { label: 'Back', wz: 'place', args: { place: 'files' } }, main: { label: 'Put Bass1 on my Orba…', id: 'addsound.send' } };
  assert.equal(M.gated(Y, tick.s, tick.env), Y);
  // Any other reason: the same screen, Main refused, and the reason is the result line.
  const other = M.gated(Y, tick.s, { ...tick.env, whyNot: () => 'This name is used by another Bass sound.' });
  assert.equal(other.key, 'send');
  assert.equal(other.main.why, 'This name is used by another Bass sound.');
  assert.equal(other.result, other.main.why);
  assert.equal(other.resultCls, 'warn');
  // Not refused, or no forward step: the screen as it is.
  assert.equal(M.gated(Y, tick.s, { ...tick.env, whyNot: () => null }), Y);
  const noMain = { id: 'decide', key: 'decide', main: { label: 'Say what to do', wz: 'say' } };
  assert.equal(M.gated(noMain, tick.s, tick.env), noMain);
  // The stop's own item is never an ORBAWAIT screen: STOP comes first.
  const latched = fx({ addSound: { draft: READY(), latch: LATCH(), latchStopped: 'Sending stopped early.' }, recovery: true });
  assert.ok(screenOf(latched).key.startsWith('stop-'));
});

test('invariant 9: the report spot is shown exactly on the R screens', () => {
  for (const { name, sc } of ALL()) assert.equal(!!sc.report, M.REPORT_SCREENS.includes(sc.id), `${name}: ${sc.id}`);
});

test('P1 (4.9): no screen offers a setup press, and no text names the setup, a test tone or a check of INCEPTION', () => {
  const seen = new Set();
  for (const { name, sc, f } of ALL()) {
    for (const { b } of pressesOf(sc)) {
      if (b.id) seen.add(b.id);
      assert.doesNotMatch(String(b.id || b.wz || ''), /rung|setup|rescan|answer/i, `${name}: ${b.id || b.wz}`);
      assert.notEqual(b.slot, 'helpReset', name);
    }
    for (const t of textsOf(sc, f)) assert.doesNotMatch(t, /\bSetup \d|\bsetup\b|test tone|Check INCEPTION|INCEPTION check|Add sound screen|heard it/i, `${name}: ${t}`);
  }
  // Every engine press the matrix shows is one the engine defines (no press is left from the setup).
  assert.ok(seen.has('addsound.listOrba') && !seen.has('addsound.tick'), [...seen].join(' '));
  // The model's own setup names are gone.
  for (const k of ['ANSWER_READY_SOON', 'RUNG_SCREENS', 'setupStep', 'rungScreen']) assert.equal(M[k], undefined, k);
  assert.ok(!M.REPORT_SCREENS.some(x => /^s\d|answer|setup|tone|layout|mismatch/.test(x)), M.REPORT_SCREENS.join(' '));
  assert.deepEqual([...M.REPORT_SCREENS], ['heard', 'decide', 'soundfailed', 'finish', 'orbawait', 'stop', 'help']);
  // The model source has no setup words left in its texts.
  const src = readFileSync(new URL('../src/renderer/views/mysounds-model.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /Setup \d|rungSteps|RUNG_|test tone|TestTone/);
});

// ---- the old view-source tests, as model tests ------------------------------------------------------
test('Esc (escapeFor): Stop while sending, even over a take and on Help; nothing over a take, replay or port check; the busy text; Back; the name box', () => {
  const run = screenOf(CASES.find(c => c.name === 'run-send').f());
  const help = screenOf(fx({ V: { place: 'help' } }));
  const send = screenOf(fx({ addSound: { draft: READY() } }));
  const edit = screenOf(fx({ addSound: { draft: READY() }, V: { place: 'edit' } }));
  const decide = screenOf(CASES.find(c => c.name === 'decide').f());
  const finishSc = screenOf(CASES.find(c => c.name === 'finish').f());
  assert.equal(M.escapeFor({ phase: 'sending', screen: run }), 'stop');
  assert.equal(M.escapeFor({ phase: 'sending', sideBusy: true, screen: run }), 'stop');
  // J1: Esc closes the topmost thing: on Help it leaves Help, never stops the send under it (Stop stays on Help).
  assert.equal(M.escapeFor({ phase: 'sending', screen: help }), 'back');
  assert.equal(M.escapeFor({ phase: 'sending', sideBusy: true, screen: help }), null, 'a take keeps Esc on Help, as on every screen but RUN');
  assert.equal(M.escapeFor({ phase: 'sending', stopRequested: true, screen: run }), 'busy');
  assert.equal(M.escapeFor({ phase: 'loading', screen: run }), 'busy');
  assert.equal(M.escapeFor({ sideBusy: true, screen: send }), null);
  assert.equal(M.escapeFor({ sideBusy: true, screen: edit }), null);
  assert.equal(M.escapeFor({ screen: send }), 'back');
  assert.equal(M.escapeFor({ screen: help }), 'back');
  // Esc never empties EDIT's name box (no way on without a typed name): it is Done, as Enter and Main.
  assert.equal(M.escapeFor({ screen: edit, inBox: true, boxText: 'Bass1' }), 'done');
  assert.equal(M.escapeFor({ screen: edit, inBox: true, boxText: '' }), 'done');
  assert.equal(M.escapeFor({ screen: edit }), 'done');
  assert.equal(M.escapeFor({ screen: decide }), 'say');
  assert.equal(M.escapeFor({ screen: finishSc }), null, 'FINISH has no Back: Esc does nothing');
  assert.equal(M.escapeFor({}), null);
});

test('screen-6: the focus falls back Main, then Alt, then the frame; the spots are one frozen table and no screen sets a rectangle', () => {
  const focusOf = c => screenOf(CASES.find(x => x.name === c).f()).focus;
  assert.equal(focusOf('send'), 'main');
  assert.equal(focusOf('orbawait-orba'), 'main', 'the listing is its Main');
  assert.equal(focusOf('run-list'), 'frame');
  assert.equal(focusOf('sound failed'), 'main', 'P2: Did not work has Main (Check), Try again is Alt');
  // C1: a hidden Main sends the focus to the frame, never to Alt (SPEC 3.3).
  assert.equal(focusOf('sound, the load refused for a reason of its own'), 'frame');
  assert.equal(focusOf('orbawait-usb'), 'frame');
  assert.equal(focusOf('run-send'), 'frame');
  assert.equal(focusOf('edit'), 'main', 'a usable name: Done (I, X and Esc work)');
  assert.equal(focusOf('edit, no stem'), 'input', 'a name must be typed');
  assert.equal(focusOf('help'), 'helpbox');
  // The layout (px): the 10 spots at both target sizes (the frame is #main's content box), never
  // overlapping, every target at least 64 px both ways, inside the frame; Main at the bottom right.
  assert.deepEqual(M.SPOT_NAMES, ['stop', 'ans0', 'ans1', 'alt', 'main', 'back', 'sounds', 'help', 'report', 'where']);
  assert.ok(Object.isFrozen(M.LAYOUT) && Object.isFrozen(M.SPOT_NAMES));
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  for (const [W, H, winW] of [[1092, 656, 1360], [820, 484, 1088], [700, 420, 980]]) {
    const L = M.frameLayout(W, H, winW), at = `${W}x${H}`;
    for (const n of M.SPOT_NAMES) {
      const r = L.spots[n];
      assert.ok(Object.isFrozen(r), `${at} ${n}`);
      assert.ok(r.w >= 64 && r.h >= 64, `${at} ${n} ${r.w}x${r.h}`);
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H, `${at} ${n}`);
    }
    // stop shares Alt's rectangle (they are never shown together); every other pair never touches.
    assert.deepEqual(L.spots.stop, L.spots.alt, `${at}: Stop in Alt's place`);
    for (const a of M.SPOT_NAMES) for (const b of M.SPOT_NAMES) {
      const shared = [a, b].includes('stop') && [a, b].includes('alt');
      if (a < b && !shared) assert.ok(!hit(L.spots[a], L.spots[b]), `${at}: ${a} and ${b}`);
    }
    assert.deepEqual([L.spots.main.x + L.spots.main.w, L.spots.main.y + L.spots.main.h], [W, H], `${at}: Main at the bottom right`);
    // The gaps that keep near misses safe: 8 px between the answers, Alt and Main; the panel ends 12 px above.
    assert.equal(L.spots.main.y - (L.spots.alt.y + L.spots.alt.h), 8);
    assert.equal(L.spots.alt.y - (L.spots.ans0.y + L.spots.ans0.h), 8);
    assert.equal(L.spots.ans1.x - (L.spots.ans0.x + L.spots.ans0.w), 8);
    assert.equal(L.spots.ans0.y - (L.areas.panel.y + L.areas.panel.h), 12);
    // A card with no answers (Help too: its topic buttons are the pager row's): the panel reaches down to 12 px above Alt.
    assert.equal(L.spots.alt.y - (L.areas.panelTall.y + L.areas.panelTall.h), 12);
    assert.deepEqual([L.areas.panelTall.x, L.areas.panelTall.y, L.areas.panelTall.w], [L.areas.panel.x, L.areas.panel.y, L.areas.panel.w]);
    assert.equal(M.panelFor(L, { id: 'edit', ans0: null, ans1: null }), L.areas.panelTall);
    assert.equal(M.panelFor(L, { id: 'help', ans0: null, ans1: null }), L.areas.panelTall);
    assert.equal(M.panelFor(L, { id: 'sound', ans0: { id: 'x' }, ans1: null }), L.areas.panel);
    // The bar is the header row's right end; Back is the pager row's right end, where the grid has My sounds.
    for (const n of ['sounds', 'help', 'report', 'where']) assert.equal(L.spots[n].y, 0, `${at} ${n}`);
    assert.equal(L.spots.where.x + L.spots.where.w, W);
    assert.equal(L.spots.back.x + L.spots.back.w, L.left);
    // The tiles: inside the left column, under the pager row, over the hint; at most 6 x 2.
    assert.ok(L.cols >= 1 && L.cols <= 6 && L.rows >= 1 && L.rows <= 2 && L.pageSize === L.cols * L.rows, at);
    for (const c of L.cells) {
      assert.ok(c.x >= 0 && c.x + c.w <= L.left && c.y >= L.top + 64 && c.y + c.h <= L.areas.hint.y, `${at}: a tile`);
      for (const n of M.SPOT_NAMES) assert.ok(!hit(c, L.spots[n]), `${at}: a tile and ${n}`);
    }
    // The same rectangles for the same size, whatever the screen (only chips move the tiles).
    assert.deepEqual(M.frameLayout(W, H, winW, 2).spots, L.spots);
  }
  assert.equal(M.frameLayout(1092, 656, 1360).P, 340);
  // The page line: between the arrows in a wide column; in a narrow one, the column's foot (in the hint's place).
  let N = M.frameLayout(1092, 656, 1360);
  assert.ok(N.wide && N.areas.info.y === N.top && N.areas.info.w > 120 && N.areas.hint.w === N.left);
  N = M.frameLayout(820, 484, 1088);
  assert.ok(!N.wide);
  assert.deepEqual({ ...N.areas.info }, { x: 0, y: 484 - 24, w: N.left, h: 24 });
  assert.equal(N.areas.hint.w, 0);
  // A window too short for a whole tile: one row, the tile fits the column (its cover shorter).
  N = M.frameLayout(698, 399, 966, 2);
  assert.equal(N.rows, 1);
  assert.ok(N.cells[0].y + N.cells[0].h <= N.areas.hint.y - 12 && N.cells[0].h >= M.LAYOUT.tileText + 8);
  // Under the smallest frame (a big Screen size) the rectangles stay those of the smallest frame: #main scrolls.
  assert.deepEqual(M.frameLayout(420, 260, 980), M.frameLayout(M.LAYOUT.minW, M.LAYOUT.minH, 980));
  assert.ok(M.frameLayout(698, 399, 980).W === 698 && M.LAYOUT.minW <= 698 && M.LAYOUT.minH <= 399, 'the app\'s smallest window never scrolls');
  assert.equal(M.frameLayout(820, 484, 1088).P, 300);
  assert.equal(M.frameLayout(1092, 656, 1360).pageSize, 12, '6 x 2 at 1360 x 860, as the Sounds grid');
  assert.equal(M.SCREEN_ARM_MS, 700);
  // No screen carries a rectangle; every slot a press names is one the view places.
  const SLOTS = [...M.EXTRA_SLOT_NAMES, 'folder', 'prev', 'next', ...[0, 1, 2, 3, 4, 5].map(i => `filter${i}`)];
  for (const { name, sc } of ALL()) {
    for (const { b } of pressesOf(sc)) {
      for (const k of ['x', 'y', 'w', 'h', 'left', 'top', 'width', 'height']) assert.ok(!(k in b), `${name}: ${b.label} has ${k}`);
      if (b.slot) assert.ok(SLOTS.includes(b.slot), `${name}: ${b.slot}`);
    }
    for (const x of sc.extras || []) if (x.slot) assert.ok(SLOTS.includes(x.slot), `${name}: ${x.slot}`);
    for (const k of ['x', 'y', 'w', 'h', 'rect']) assert.ok(!(k in sc), `${name}: ${k}`);
  }
  // The fallback helper itself, with stand-in nodes.
  const node = () => { const cls = new Set(); return { classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), has: c => cls.has(c) }, focus() { doc.activeElement = this; } }; };
  const doc = { activeElement: null };
  const main = node(), alt = node();
  doc.activeElement = main;
  M.showKeepingFocus(main, false, alt, doc);
  assert.equal(doc.activeElement, alt);
  assert.ok(main.classList.has('as-gone'));
  M.showKeepingFocus(main, true, alt, doc);
  assert.ok(!main.classList.has('as-gone'));
});

test('a refused send says the engine\'s own reason on SEND itself (no setup screen, no ORBAWAIT for a reason no check has)', () => {
  for (const why of ['Type a name: letters and numbers, up to 9.', 'This note is outside the range this app can make Bass sounds for (F#0 to F#3).']) {
    const sc = screenOf(fx({ addSound: { draft: READY() }, why: { 'addsound.send': why } }));
    assert.equal(sc.key, 'send');
    assert.equal(sc.main.why, why);
    assert.equal(sc.result, why);
  }
});

test('T-view: FINISH comes when the stop left a sound to finish and it is not skipped; one Finish press per row on a screen', () => {
  const f = CASES.find(c => c.name === 'finish').f();
  assert.deepEqual(M.step4Side(f.s.addSound.recovery), { id: 'addsound.resume', args: { id: ID } });
  const sc = screenOf(f);
  assert.equal(sc.key, 'finish');
  assert.equal(pressesOf(sc).filter(({ b }) => b.id === 'addsound.resume' && b.args?.id === ID).length, 1);
  // Skipped: the add flow; a new sound with a ready draft goes to SEND, the stopped one still in My sounds.
  assert.equal(screenOf({ ...f, V: { ...f.V, skipFinish: ID } }).key, 'files');
  const f2 = fx({ addSound: { draft: READY({ name: 'Deep', nameStem: 'Deep' }), mySounds: [STOPPED_ROW()], stoppedRun: { kind: 'install', rowId: ID } }, recovery: true, V: { skipFinish: ID } });
  assert.equal(screenOf(f2).key, 'send');
  // While latched, the stop comes first (Check the Orba), not FINISH.
  const latched = fx({ addSound: { mySounds: [STOPPED_ROW()], stoppedRun: { kind: 'install', rowId: ID }, latch: LATCH(), latchStopped: 'x' }, recovery: true });
  assert.equal(screenOf(latched).key, 'stop-check');
  // One press per (id, args) on every screen.
  for (const { name, sc: s } of ALL()) {
    const seen = pressesOf(s).filter(({ b }) => b.id).map(({ b }) => `${b.id} ${JSON.stringify(b.args || {})}`);
    assert.equal(new Set(seen).size, seen.length, `${name}: ${seen.join(' | ')}`);
  }
});

test('U-view, V, Q: each press\'s own row; Use and Check choose their row first; arrow keys in the 2 x 2 grid', () => {
  assert.deepEqual([...M.OWN_ARGS].sort(), ['addsound.finishRemove', 'addsound.listSound', 'addsound.load', 'addsound.remove', 'addsound.resume', 'addsound.tryAgain', 'addsound.verify']);
  assert.deepEqual(M.pressPlan({ id: 'addsound.tryAgain', args: { id: ID } }, ID2), [{ id: 'addsound.select', args: { id: ID } }, { id: 'addsound.tryAgain', args: { id: ID } }], 'Try again chooses its row first');
  assert.deepEqual(M.pressPlan({ id: 'addsound.load', args: { id: ID } }, null), [{ id: 'addsound.select', args: { id: ID } }, { id: 'addsound.load', args: { id: ID } }]);
  assert.deepEqual(M.pressPlan({ id: 'addsound.verify', args: { id: ID } }, ID2), [{ id: 'addsound.select', args: { id: ID } }, { id: 'addsound.verify', args: { id: ID } }]);
  assert.deepEqual(M.pressPlan({ id: 'addsound.load', args: { id: ID } }, ID), [{ id: 'addsound.load', args: { id: ID } }]);
  assert.deepEqual(M.pressPlan({ id: 'addsound.resume', args: { id: ID } }, ID2), [{ id: 'addsound.select', args: { id: ID } }, { id: 'addsound.resume', args: { id: ID } }], 'resume chooses its row first (resumeOk reads the chosen row)');
  assert.deepEqual(M.pressPlan({ id: 'addsound.resume', args: { id: ID } }, ID), [{ id: 'addsound.resume', args: { id: ID } }]);
  assert.deepEqual(M.pressPlan({ wz: 'later' }), []);
  // The refusal of a press with its own row is that row's.
  // The stub refuses a press asked without its row, and Bass1 is not the chosen row: only the press's own
  // args can give null here.
  const asked = [];
  const f = fx({ addSound: { mySounds: [row(), row({ id: ID2, title: 'Deep' })], selected: ID2 }, V: { place: 'sound' },
    env: { selectedRow: () => row() },
    why: (id, args) => { if (id !== 'addsound.load') return undefined; asked.push(args); return !args?.id ? 'no row' : args.id === ID2 ? 'not that one' : null; } });
  const sc = screenOf(f);
  assert.deepEqual(sc.main.args, { id: ID });
  assert.equal(sc.main.id, 'addsound.load');
  assert.equal(sc.main.why, null, 'Bass1\'s own reason, not Deep\'s');
  assert.ok(asked.length && asked.every(a => a?.id === ID), JSON.stringify(asked));
  // The grid: Right / Left inside a row, Down / Up between rows and pages; nothing else moves.
  assert.deepEqual(M.gridMove(0, 'ArrowRight'), { idx: 1, page: 0 });
  assert.equal(M.gridMove(1, 'ArrowRight'), null);
  assert.deepEqual(M.gridMove(1, 'ArrowLeft'), { idx: 0, page: 0 });
  assert.deepEqual(M.gridMove(1, 'ArrowDown'), { idx: 3, page: 0 });
  assert.equal(M.gridMove(1, 'ArrowDown', { count: 2 }), null, 'no cell below');
  assert.deepEqual(M.gridMove(2, 'ArrowDown', { page: 0, pages: 2 }), { idx: 0, page: 1 });
  assert.equal(M.gridMove(2, 'ArrowDown', { page: 1, pages: 2 }), null);
  assert.deepEqual(M.gridMove(1, 'ArrowUp', { page: 1, pages: 2 }), { idx: 3, page: 0 });
  assert.equal(M.gridMove(0, 'ArrowUp'), null);
  for (const k of ['PageUp', 'PageDown', 'Home', 'End', ' ', 'Enter']) assert.equal(M.gridMove(0, k, { pages: 3 }), null, k);
  // FILES and SOUNDS: 4 cells, 2 x 2.
  assert.equal(M.FILES_PAGE, 4);
  for (const c of ['files (Starter sounds first)', 'sounds']) assert.equal(screenOf(CASES.find(x => x.name === c).f()).list.cells.length, 4, c);
});

test('R: "Go back to the app" shows the flow and focuses the spot holding the way back; an answer is never focused by itself', () => {
  const pick = n => CASES.find(c => c.name === n).f();
  // From My sounds: the place becomes the flow.
  const from = fx({ addSound: { draft: READY(), mySounds: [row()] }, V: { place: 'sounds' } });
  const g = M.goBack(from.s, from.V, from.env, 'addsound.putBack');
  assert.equal(g.V.place, 'flow');
  assert.equal(g.screen.key, 'use');
  // DECIDE: the way back sits in the answer row, so the automatic focus is Main (the planner's amendment).
  for (const n of ['decide', 'decide-stock']) {
    const d = pick(n);
    for (const t of ['addsound.putBack', 'addsound.stockNow', 'addsound.keep', E.focusTargetFor('stock'), E.focusTargetFor('putBack')]) assert.equal(M.goBack(d.s, d.V, d.env, t).focus, 'main', `${n}: ${t}`);
  }
  // A target that is not on the screen: the screen's own focus.
  const send = pick('send');
  assert.equal(M.goBack(send.s, send.V, send.env, 'addsound.putBack').focus, 'main');
  const usb = pick('orbawait-usb');
  assert.equal(M.goBack(usb.s, usb.V, usb.env, 'addsound.send').focus, 'frame');
  // The listing is ORBAWAIT-orba's Main.
  const ob = pick('orbawait-orba');
  assert.equal(M.goBack(ob.s, ob.V, ob.env, 'addsound.listOrba').focus, 'main');
});

test('Help: the same sentences, from HELP_TOPICS (the update, the Recycle Bin, the checks), in order, with each screen\'s topic', () => {
  assert.deepEqual(M.HELP_TOPICS.map(t => t.key), ['now', 'pick', 'checks', 'stop', 'restart', 'update', 'space', 'remove', 'backups', 'report', 'keys']);
  // 4.7: the titles of the checks and the stop.
  assert.equal(M.HELP_TOPICS.find(t => t.key === 'checks').title, 'Checks before a change');
  assert.equal(M.HELP_TOPICS.find(t => t.key === 'stop').title, 'If a send, load or remove stops early');
  const f = SENDING();
  const text = k => M.helpText(k, f.s, f.V, f.env);
  // The update topic is the listing's (B1), the same on a real and a simulated Orba; no button under it.
  assert.equal(text('update'), E.UPDATE_HELP_TEXT);
  assert.equal(M.helpText('update', fx().s, {}, fx().env), E.UPDATE_HELP_TEXT);
  assert.match(text('update'), /press List what is on my Orba… before it sends, uses, checks or removes one of your sounds\. That list only reads\./);
  assert.deepEqual(screenOf(SENDING({ V: { place: 'help', helpTopic: 'update' } })).extras.map(x => x.slot), ['helpPrev', 'helpNext']);
  assert.equal(text('space'), 'Your sounds may use at most 200 MB on your Orba. This counts every sound of yours that is on it: the ones this app sent, a send that stopped part way, and sounds made in Artiphon Connect that were checked there. Only a sound with no files on your Orba can go to the Recycle Bin. Removing a sound from your Orba frees its space.');
  // The checks topic lists every automatic item, the `orba` item too, then the four ticks.
  const lines = text('checks').split('\n');
  assert.equal(lines.length, f.s.addSound.checklist.auto.length + 1);
  assert.equal(lines[0], 'Orba connected over USB: yes. Connected.');
  assert.ok(lines.includes(`${E.ORBA_LABEL}: yes. Listed 1 Dec 2026.`), lines.join('\n'));
  assert.match(text('checks'), /Your sounds use 0 MB of 200 MB on your Orba: yes\. There is room for more\.\n/);
  assert.doesNotMatch(text('checks'), /Recycle Bin still count/, 'a sound in the Recycle Bin has no files on the Orba (SPEC 4.2)');
  const nl = SENDING({ pf: { orba: ORBA_NEW } });
  assert.ok(M.helpText('checks', nl.s, nl.V, nl.env).split('\n').includes(`${E.ORBA_LABEL}: no. Not listed yet.`));
  assert.match(text('checks'), /The first send, load or remove each time asks you about these four: 1\. No phone or tablet/);
  assert.match(text('pick'), /The note must be from F#0 to F#3 \(about 23 to 180 Hz\)\./);
  assert.match(text('report'), /what this app knows of your Orba and the checks before a change/);
  assert.match(text('backups'), /^The Orba backup on this PC is from /);
  // Each screen opens Help at its own topic; the engine's section wins.
  const topicOf = n => screenOf(CASES.find(c => c.name === n).f()).help;
  const want = { 'stop-wait': 'stop', 'stop-restart': 'restart', soundfailed: 'restart', 'orbawait-orba': 'update', 'orbawait-orba, on one sound': 'update',
    'files (Starter sounds first)': 'pick', edit: 'pick', send: 'pick', 'orbawait-usb': 'checks', 'orbawait-space': 'space', decide: 'now', use: 'now', 'run-list': 'now' };
  for (const [n, k] of Object.entries(want)) assert.equal(topicOf(n), k, n);
  const sec = fx({ addSound: { draft: READY(), helpSection: 'restart' } });
  assert.deepEqual(screenOf(sec).spots.help.args, { topic: 'pick' }, 'SEND names its topic: it wins (F7)');
  const use = fx({ addSound: { draft: READY(), mySounds: [row()], helpSection: 'restart' } });
  assert.equal(screenOf(use).id, 'use');
  assert.deepEqual(screenOf(use).spots.help.args, { topic: 'restart' }, 'USE names none: the engine\'s section');
  assert.equal(M.helpTopicFor({ key: 'stop-restart', id: 'stop' }, { addSound: { helpSection: 'update' } }), 'update');
});

test('final J: DECIDE, with the stock Bass as the way back, says stockStep5Text once', () => {
  const sc = screenOf(CASES.find(c => c.name === 'decide-stock').f());
  assert.ok(sc.text.startsWith(M.stockStep5Text(LOAD_LL(), 'Charge the Orba to at least 50 % (now 40 %). Or use the stock Bass now.', { lead: false })));
  assert.doesNotMatch(sc.text, /is your Bass sound now/, 'the title says it (said once)');
  assert.equal(sc.text.split(/use the stock Bass/i).length - 1, 1, sc.text);
  assert.doesNotMatch(sc.text, /no earlier Bass/);
});

test('final T-view: RUN comes before STOP, STOP before DECIDE', () => {
  const base = { device: { state: { bassName: 'Bass1' } }, recovery: true };
  const addSound = { draft: READY(), mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL(), backWay: 'putBack', latch: LATCH(), latchStopped: 'x', job: { phase: 'checking', kind: 'check' } };
  assert.equal(screenOf(fx({ ...base, addSound })).id, 'run');
  assert.equal(screenOf(fx({ ...base, addSound: { ...addSound, job: { phase: 'listing', kind: 'list' } } })).key, 'run-list', 'the listing too');
  assert.equal(screenOf(fx({ ...base, addSound: { ...addSound, job: { phase: 'idle' } } })).id, 'stop');
  assert.equal(screenOf(fx({ ...base, addSound: { ...addSound, job: { phase: 'idle' }, latch: null, latchStopped: null } })).id, 'decide');
  // My sounds, the file list and the name box are covered by those screens; Help never is.
  for (const place of ['sounds', 'sound', 'files', 'edit']) {
    assert.equal(screenOf(fx({ ...base, addSound: { ...addSound, job: { phase: 'idle' }, latch: null, latchStopped: null }, V: { place } })).id, 'decide', place);
  }
  assert.equal(screenOf(fx({ ...base, addSound, V: { place: 'help' } })).id, 'help');
});

test('after-fix: USE says the Bass the Orba plays now; one button per (id, args) (above); the where line of ORBAWAIT-orba', () => {
  const use = b => screenOf(fx({ device: { state: { bassName: b } }, addSound: { draft: READY(), mySounds: [row()] } }));
  assert.equal(use('Epic').result, 'Your Bass sound now: Epic.');
  assert.equal(use('Orba 2 Bass').result, 'Your Bass sound now: Orba 2 Bass.');
  assert.equal(use('').result, 'Your Bass sound now: your Bass sound.');
  // A load of this sound that failed: its error, kept over a refused Main.
  const failed = screenOf(fx({ addSound: { draft: READY(), mySounds: [row()], job: { phase: 'idle', kind: 'load', current: { id: ID, title: 'Bass1' }, error: { text: 'The load did not finish.', next: 'Press Check the Orba.' } } },
    why: { 'addsound.load': 'Wait a moment.' } }));
  assert.equal(failed.result, 'The load did not finish. Press Check the Orba. Wait a moment.', 'C1: the hidden Main says why after the error');
  assert.equal(failed.main.why, 'Wait a moment.'); assert.equal(failed.main.gone, true);
  // The spoken line of the listing's gate: the reason once, then what Enter does, then Alt.
  const f = CASES.find(c => c.name === 'orbawait-orba').f();
  assert.equal(M.where(screenOf(f), f.s, f.env), `New sound 3 of 4. List what is on your Orba first. ${E.ORBA_WHY} Press Enter for List what is on my Orba. Or press Hear it on this PC.`);
  const mock = fx({ addSound: { draft: READY() }, env: { flags: { mock: true } } });
  const msc = screenOf(mock);
  assert.equal(msc.mock, true);
  assert.ok(M.where(msc, mock.s, mock.env).startsWith('Simulated Orba. New sound 3 of 4. Put Bass1 on your Orba.'));
  const refused = fx({ addSound: { draft: READY() }, why: { 'addsound.send': 'Choose a sound first.' } });
  // The reason is the result line already: said once.
  assert.match(M.where(screenOf(refused), refused.s, refused.env), / Choose a sound first\. Enter does nothing yet\. Or press Hear it on this PC\.$/);
  // Simple screens (2026-12-07): a sound of this app can still be heard on this PC while the Orba is unplugged.
  assert.match(M.where(screenOf(CASES.find(c => c.name === 'sound, the Orba is unplugged').f()), {}, {}), / Or press Hear it on this PC\.$/);
  // One answer alone is named after what Enter does, never with a leading "Or".
  const keepOnly = screenOf(CASES.find(c => c.name === 'decide, no way back').f());
  assert.match(M.where(keepOnly, {}, {}), /Decide before you switch the Orba off\. If you close the app before you decide, it asks first\. Press Keep Bass1\.$/);
  // FILES and SOUNDS say the list.
  const files = fx();
  assert.equal(M.where(screenOf(files), files.s, files.env), 'Choose a sound. Starter sounds, page 1 of 1, 4 files. Saw bass A1, Made by the app, 2.0 s. Press Enter to use it.');
  // MINE (SPEC 4.1): the page, the part line, the C4 notice (once: never "Press a sound" twice), and Enter adds a sound.
  const sounds = CASES.find(c => c.name === 'sounds').f();
  assert.equal(M.where(screenOf(sounds), sounds.s, sounds.env), `My sounds, page 1 of 2, 5 sounds. On your Orba now: Drum not read yet · Bass Epic · Chord not read yet · Lead not read yet. ${E.MINE_NOTICE} Press Enter to add a sound.`);
  const seen = { ...sounds, env: { ...sounds.env, mineMainSeen: true } };
  assert.equal(M.where(screenOf(seen), seen.s, seen.env), 'My sounds, page 1 of 2, 5 sounds. On your Orba now: Drum not read yet · Bass Epic · Chord not read yet · Lead not read yet. Press Enter to add a sound. Press a sound to open it.');
  assert.equal(screenOf(seen).facts, '', 'C4: the notice is gone once Main was pressed here');
});

test('the model is pure (no DOM, no logging, no native disabled), and the view re-exports it with the moved helpers and sawWav', () => {
  const src = readFileSync(new URL('../src/renderer/views/mysounds-model.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.doesNotMatch(src, /console\.|\.disabled\s*=|window\.|document\.|querySelector|addEventListener|innerHTML|localStorage|setTimeout|setInterval|ipcRenderer/);
  assert.doesNotMatch(src, /new FileSession\(|\.writeFile\s*\(|\.mkdir\s*\(|\.deleteFile\s*\(/);
  assert.match(src, /import \{[^}]*\bundecidedNow\b[^}]*\bdraftRow\b[^}]*\} from '\.\.\/engines\/addsound\.js'/, 'the engine\'s own undecidedNow and draftRow (E4), never a copy');
  for (const n of ['SPOT_NAMES', 'LAYOUT', 'frameLayout', 'panelFor', 'EXTRA_SLOT_NAMES', 'SCREEN_ARM_MS', 'OWN_ARGS', 'screenFor', 'gated', 'where', 'enterFor', 'escapeFor', 'HELP_TOPICS', 'helpTopicFor',
    'rowAction', 'step4Next', 'step4Side', 'step4NextLabel', 'stockStep5Text', 'visibleName', 'showKeepingFocus',
    'escapeKind', 'outMode', 'CONFIRMED_IDS', 'OWN_CONFIRM_IDS', 'REPORT_SCREENS', 'JOB_WORD', 'kindOf']) {
    assert.ok(n in M, `model exports ${n}`);
    assert.equal(VIEW[n], M[n], `the view re-exports ${n}`);
  }
  // P1: the setup's model helpers are gone.
  for (const n of ['firstButtons', 'rungWord', 'currentRung', 'TONE_FAILED_STEPS_TEXT']) assert.ok(!(n in M), `${n} is gone`);
  // The listing's job word (4.3).
  assert.equal(M.JOB_WORD.listing, 'list');
  assert.equal(VIEW.sawWav, sawWav);
  // P2 (SPEC 3.1): the view is the Sounds page's child in mode 'mine', with its own id; it is not in VIEWS.
  assert.equal(VIEW.default.id, 'mysounds');
  assert.equal(typeof VIEW.mountMySounds, 'function'); assert.equal(typeof VIEW.unmountMySounds, 'function');
  // escapeKind and outMode stay for their tests, marked for the cleanup.
  const raw = readFileSync(new URL('../src/renderer/views/mysounds-model.js', import.meta.url), 'utf8');
  for (const n of ['escapeKind', 'outMode']) {
    const i = raw.indexOf(`export function ${n}(`);
    assert.ok(i > 0, n);
    assert.match(raw.slice(raw.lastIndexOf('/**', i), i), /@deprecated kept for its test; remove in the cleanup/, n);
  }
  // The starter rows are the starters, in order.
  assert.deepEqual(M.fileRows({}).rows.map(r => r.name), STARTERS.map(x => x.name));
});

// ---- step 9: the screenshot hook's parser and tools/check-spots.mjs ----------------------------------
test('shot hook: the file name says the shot; sizes and "focus" are dropped, the old names map to the new ones, and each has a recipe', async () => {
  const p = VIEW.parseShot;
  assert.deepEqual(p('C:/x/shots/addsound-send-1088x688.png'), { name: 'send', raw: 'send', focus: false });
  assert.deepEqual(p('addsound-checklist-1360x860.png'), { name: 'checklist', raw: 'checklist', focus: false }, 'a name with no recipe stays itself');
  assert.equal(VIEW.SHOTS.checklist, undefined, 'simple screens: the four things are not a screen');
  // The old parser took "-1088x688" as part of the name; now every size form is dropped.
  for (const f of ['addsound-decide-1088.png', 'addsound-decide-688.png', 'addsound-decide-1360x860-1088x688.png', 'ADDSOUND-DECIDE-1360X860.PNG']) assert.equal(p(f)?.name, 'decide', f);
  assert.deepEqual(p('addsound-orbawait-orba-1088x688-focus.png'), { name: 'orbawait-orba', raw: 'orbawait-orba', focus: true });
  assert.deepEqual(p('C:/x/shots/mysounds-sounds-five-1360x860.png'), { name: 'sounds-five', raw: 'sounds-five', focus: false }, 'SPEC 8.2: the new prefix');
  assert.equal(p('mysounds-mine-1088x688.png').name, 'sounds', "'mine' aliases 'sounds'");
  for (const f of ['addsound-1088x688.png', 'addsound-focus.png', 'now-1088x688.png', 'addsound-send.jpg', '', null, undefined]) assert.equal(p(f), null, String(f));
  // P1 (4.9): the setup's old names have no alias and no recipe any more.
  const want = {
    ready: 'send', confirm: 'send-confirm', progress: 'run-send', loaded: 'decide', keep: 'donekept',
    help: 'help', recovery: 'stop-wait', 'recovery-checked': 'finish', mine: 'sounds',
  };
  assert.deepEqual({ ...VIEW.SHOT_ALIASES }, want);
  for (const [old, now] of Object.entries(want)) {
    assert.equal(p(`addsound-${old}-1088x688.png`).name, now, old);
    assert.ok(VIEW.SHOTS[now], `the new name ${now} has a recipe`);
  }
  for (const n of ['s1', 's1-start', 's1-noinc', 's2', 's2-confirm', 'run-s2', 's3stock', 's3', 's4', 'answer', 'answer-wait', 'answer-notright', 's5', 's5-failed', 'tonefailed', 'setupdone', 'help-answer', 'help-restart']) {
    assert.equal(VIEW.SHOTS[n], undefined, n);
  }
  assert.equal(p('addsound-first-r13b-1088x688.png').name, 'first-r13b', 'an old setup name stays itself (no recipe: the hook says so)');
  // The P1 shots, with the screen each capture must show (help shows help-pick: the P2 test below).
  for (const n of ['decide', 'files', 'send', 'orbawait-orba', 'run-list', 'sounds', 'sound', 'donekept', 'stop-wait']) assert.equal(VIEW.SHOTS[n][1], n, n);
  for (const n of ['checklist', 'checklist-confirm', 'use', 'use-confirm', 'use-confirm-first']) assert.equal(VIEW.SHOTS[n], undefined, n);
  assert.equal(VIEW.SHOTS.help[1], 'help-pick');
  assert.deepEqual(VIEW.SHOTS['list-confirm'], ['gates', 'orbawait-orba', true], 'the listing\'s confirm, left open over ORBAWAIT-orba');
  // P2 (SPEC 8.2): every new recipe of the step, with the screen it must show (SOUND: and its place).
  for (const n of ['sounds-five', 'sounds-empty', 'sound-pc', 'sound-found', 'sound-stopped', 'sound-partial', 'sound-onorba', 'sound-bass', 'sound-failed', 'sound-failedbass',
    'sound-connect', 'sound-connect-onorba', 'list-confirm', 'run-list', 'sounds-listed', 'orbawait-orba', 'files-nouse', 'decide-failed', 'try-confirm',
    'help-update', 'help-space', 'help-keys']) assert.ok(VIEW.SHOTS[n], `P2 recipe ${n}`);
  for (const [n, place] of Object.entries({ 'sound-pc': 'pc', 'sound-found': 'pc', 'sound-stopped': 'stopped', 'sound-partial': 'partial', 'sound-onorba': 'onorba', 'sound-bass': 'bass',
    'sound-failed': 'failed', 'sound-failedbass': 'failedbass', 'sound-connect': 'connect', 'sound-connect-onorba': 'onorba', 'try-confirm': 'failed' })) {
    assert.equal(VIEW.SHOTS[n][1], 'sound', n); assert.equal(VIEW.SHOTS[n][4], place, n);
  }
  assert.equal(VIEW.SHOTS['try-confirm'][2], true, 'the Try again confirm is left open');
  for (const [n, [walk, key]] of Object.entries(VIEW.SHOTS)) {
    assert.ok(['gates', 'add', 'files', 'help', 'stop', 'mine'].includes(walk), n);
    assert.match(key, /^[a-z0-9]+(-[a-z0-9]+)*$/, n);
  }
  // The hook runs only on the simulated Orba.
  const src = readFileSync(new URL('../src/renderer/views/mysounds.js', import.meta.url), 'utf8');
  assert.match(src, /const want = ctx\.flags\?\.mock \? parseShot\(ctx\.flags\.screenshot\) : null;/);
  // P2: sounds-five waits for the simulated rows (they arrive after mount) before it says the flag is missing.
  assert.match(src, /if \(to === 'sounds-five'\) \{ if \(!\(await until\(\(\) => \(A\(\)\.mySounds \|\| \[\]\)\.length >= 5, 8000\)\)\) log\('sounds-five needs --mock-sounds=5'\); return; \}/);
});

test('tools/check-spots.mjs: one rectangle per spot per window size; drift and a missing report fail', async () => {
  const { checkSpots, readShotLog, SPOT_NAMES } = await import('../tools/check-spots.mjs');
  assert.deepEqual(SPOT_NAMES, [...M.SPOT_NAMES]);
  // The frame at each target size (#main's content box) and its spots in px.
  const FRAMES = { '1088x688': [820, 484, 1088], '1360x860': [1092, 656, 1360] };
  const line = (vp, o = {}) => `[renderer] [shot-hook] spots ${M.SPOT_NAMES.map(n => {
    const r = M.frameLayout(...FRAMES[vp]).spots[n], v = o[n] || [r.x, r.y, r.w, r.h];
    return `${n}=${v.join(',')}|-|${n === 'main' ? 'Put Bass1 on my Orba: ready' : ''}|${n === 'main' ? 'on' : 'gone'}`;
  }).join(' ')}`;
  const log = (vp, o, drift = 'none') => [`[renderer] [shot-hook] screen=send want=send ok`, line(vp, o), `[renderer] [shot-hook] spot drift: ${drift}`,
    `[renderer] [shot-hook] #main scroll: 0 | horizontal: 0 | viewport ${vp} | frame ${FRAMES[vp][0]}x${FRAMES[vp][1]} | tiles 5 x 2 | frame at 242,86`].join('\r\n');
  const r = readShotLog(log('1088x688'));
  assert.equal(r.size, '1088x688');
  assert.equal(r.spots.main, '520,412,300,72', 'a label with spaces and a colon does not break the line');
  assert.equal(r.drift, 'none');
  assert.equal(r.origin, '242,86');
  const good = checkSpots([{ name: 'a', text: log('1088x688') }, { name: 'b', text: log('1088x688') }, { name: 'c', text: log('1360x860') }]);
  assert.equal(good.ok, true, good.problems.join('\n'));
  assert.deepEqual(Object.values(good.groups).map(x => x.length), [2, 1]);
  const moved = checkSpots([{ name: 'a', text: log('1088x688') }, { name: 'b', text: log('1088x688', { alt: [520, 342, 300, 64] }) }]);
  assert.equal(moved.ok, false);
  assert.deepEqual(moved.problems, ['1088x688: alt is 520,340,300,64 in a but 520,342,300,64 in b']);
  assert.match(checkSpots([{ name: 'a', text: log('1088x688', {}, 'main 0,2,0,0') }]).problems.join(), /a: spot drift main 0,2,0,0/);
  assert.match(checkSpots([{ name: 'a', text: '[renderer] [shot-hook] screen=send want=send ok' }]).problems.join(), /a: no spots line/);
  assert.equal(checkSpots([]).ok, false);
  // An older log's --u still goes into its size.
  assert.equal(readShotLog('[renderer] [shot-hook] #main scroll: 0 | horizontal: 0 | viewport 1088x688 | --u 8px | frame at 232,76').size, '1088x688 (--u 8px)');
  // It only reads.
  const src = readFileSync(new URL('../tools/check-spots.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /writeFile|appendFile|mkdir|rmSync|unlink|child_process/);
});

test('P2 tools/check-spots.mjs (SPEC 8.3): one frame origin and one nav Stop all sound per window size', async () => {
  const { checkSpots, readShotLog } = await import('../tools/check-spots.mjs');
  const FRAMES = { '1088x688': [820, 484, 1088], '1360x860': [1092, 656, 1360] };
  const spots = vp => `[renderer] [shot-hook] spots ${M.SPOT_NAMES.map(n => { const r = M.frameLayout(...FRAMES[vp]).spots[n]; return `${n}=${[r.x, r.y, r.w, r.h].join(',')}|-||gone`; }).join(' ')}`;
  const log = (vp, { at = '242,86', origin = null, nav = '12,606,191,44' } = {}) => [
    '[renderer] [shot-hook] screen=sounds want=sounds-five ok', spots(vp), '[renderer] [shot-hook] spot drift: none',
    ...(nav ? [`[renderer] [shot-hook] nav stop: ${nav} Stop all soundX`] : []),
    ...(origin ? [`[renderer] [shot-hook] frame origin: ${origin}`] : []),
    `[renderer] [shot-hook] #main scroll: 0 | horizontal: 0 | viewport ${vp} | frame ${FRAMES[vp][0]}x${FRAMES[vp][1]} | frame at ${at}`].join('\r\n');
  // Read from the lines: the nav's Stop all sound, and the frame's top left ("frame origin:" before "frame at").
  let r = readShotLog(log('1088x688'));
  assert.equal(r.origin, '242,86');
  assert.equal(r.navStop, '12,606,191,44');
  assert.equal(readShotLog(log('1088x688', { origin: '240,80' })).origin, '240,80');
  r = readShotLog(log('1088x688', { at: null, nav: null }).replace(' | frame at null', ''));
  assert.equal(r.origin, null);
  assert.equal(r.navStop, null);
  // The same in every shot of one size: ok; a size of its own may differ.
  const ok = checkSpots([{ name: 'a', text: log('1088x688') }, { name: 'b', text: log('1088x688') }, { name: 'c', text: log('1360x860', { nav: '12,762,191,44' }) }]);
  assert.equal(ok.ok, true, ok.problems.join('\n'));
  // The frame moved in one shot, or the nav's Stop all sound did: each is named.
  const moved = checkSpots([{ name: 'a', text: log('1088x688') }, { name: 'b', text: log('1088x688', { at: '242,94' }) }]);
  assert.deepEqual(moved.problems, ['1088x688: the frame origin is 242,86 in a but 242,94 in b']);
  const nav = checkSpots([{ name: 'a', text: log('1088x688') }, { name: 'b', text: log('1088x688', { nav: '12,598,191,44' }) }]);
  assert.deepEqual(nav.problems, ['1088x688: the nav stop is 12,606,191,44 in a but 12,598,191,44 in b']);
  // A log without the lines is not compared on them (the older logs).
  const older = checkSpots([{ name: 'a', text: log('1088x688') }, { name: 'b', text: log('1088x688', { nav: null }) }]);
  assert.equal(older.ok, true, older.problems.join('\n'));
});

// ---- the fixes after the read-only check (F1 to F13 and the reviewers' findings) ---------------------
const VIEW_SRC = () => readFileSync(new URL('../src/renderer/views/mysounds.js', import.meta.url), 'utf8');
const ENGINE_SRC = () => readFileSync(new URL('../src/renderer/engines/addsound.js', import.meta.url), 'utf8');
const pickCase = n => CASES.find(c => c.name === n).f();
const sentenceOf = t => String(t).replace(/\.$/, '');
const someFiles = n => Array.from({ length: n }, (_, i) => ({ token: `f${i}`, name: `Low${i}`, where: 'Downloads', ext: 'wav', seconds: 2, size: 1000, mtimeMs: NOW - i }));

test('fix F1: a page spot that cannot be used is gone, never dimmed (FILES and My sounds)', () => {
  const files = (n, page) => screenOf(fx({ V: { filter: 'downloads', page, listing: { downloads: { files: someFiles(n) } } } })).list;
  let l = files(3, 0);
  assert.equal(l.pages, 1);
  assert.equal(l.prev, null); assert.equal(l.next, null);
  l = files(9, 0); assert.equal(l.prev, null); assert.equal(bt(l.next), 'wz:filesPage|Next page');
  l = files(9, 1); assert.equal(bt(l.prev), 'wz:filesPage|Previous page'); assert.equal(bt(l.next), 'wz:filesPage|Next page');
  l = files(9, 2); assert.equal(bt(l.prev), 'wz:filesPage|Previous page'); assert.equal(l.next, null);
  l = screenOf(fx()).list;
  assert.equal(l.prev, null, 'the starter sounds are one page'); assert.equal(l.next, null);
  const rows = n => Array.from({ length: n }, (_, i) => row({ id: `S${i}_${'a'.repeat(32)}`, title: `S${i}` }));
  const sounds = (n, page) => screenOf(fx({ addSound: { mySounds: rows(n), page }, V: { place: 'sounds' } })).list;
  l = sounds(3, 0); assert.equal(l.prev, null); assert.equal(l.next, null);
  l = sounds(5, 0); assert.equal(l.prev, null); assert.equal(bt(l.next), 'addsound.pageNext|Next page');
  l = sounds(5, 1); assert.equal(bt(l.prev), 'addsound.pagePrev|Previous page'); assert.equal(l.next, null);
  for (const { name, sc } of ALL()) for (const n of ['prev', 'next']) assert.ok(!sc.list?.[n]?.why, `${name}: ${n} shown refused`);
});

test('fix F2: a refused bar spot is gone, not dimmed; Main and the timed answers are hidden (C1), with the reason on the line', () => {
  assert.deepEqual([...M.BAR_SPOTS], ['back', 'sounds', 'help', 'report', 'where']);
  for (const { name, sc } of ALL()) for (const n of M.BAR_SPOTS) assert.ok(!sc.spots[n]?.why, `${name}: ${n} shown refused`);
  for (const n of ['decide', 'decide-wait', 'run-send', 'stop-wait']) {
    const sc = screenOf(pickCase(n));
    assert.equal(sc.spots.sounds, null, n);
    assert.equal(sc.sounds, null, n);
  }
  // The report refused (the engine refuses it while a job runs): gone.
  const rep = screenOf(SENDING({ device: { status: 'disconnected' }, why: { 'addsound.report': 'Wait until the current job on the Orba finishes.' } }));
  assert.equal(rep.key, 'orbawait-usb', 'a screen with the report spot');
  assert.equal(rep.spots.report, null);
  assert.equal(rep.report, null);
  // Main refused: hidden (C1, SPEC 3.3), with its reason as the result line; Enter then says why.
  const send = screenOf(fx({ addSound: { draft: READY() }, why: { 'addsound.send': 'Type a name: letters and numbers, up to 9.' } }));
  assert.equal(send.spots.main.why, 'Type a name: letters and numbers, up to 9.');
  assert.equal(send.spots.main.gone, true);
  assert.equal(send.result, send.spots.main.why);
  assert.equal(send.focus, 'frame', 'never Alt: the frame');
  assert.equal(send.enter, 'where');
  // Keep during its short wait: hidden, and the line says when it shows.
  const wait = screenOf(pickCase('decide-wait'));
  assert.match(wait.spots.ans1.why, /^Try the sound first\. Keep shows in \d seconds?\.$/);
  assert.equal(wait.spots.ans1.gone, true);
  assert.equal(wait.result, wait.spots.ans1.why);
  // No screen of the matrix has a shown press with a reason but not hidden (no dimmed look is left).
  for (const { name, sc } of ALL()) for (const n of ['main', 'ans0', 'ans1']) assert.ok(!sc.spots[n]?.why || sc.spots[n].gone, `${name}: ${n} shown refused`);
  // The view never dims Back for a library load either.
  assert.match(VIEW_SRC(), /const libGuarded = b => armedNode\(b\) && b\.dataset\.spot !== 'back' && !\(cur\?\.id === 'help' && b\.dataset\.spot === 'main'\);/, 'nor Help\'s "Back to X" (F)');
});

test('fix F3: on FILES the cell Main will use is marked (aria-current), and the mark follows the arrow keys and the pages', () => {
  const sc = V => screenOf(fx({ V: { filter: 'downloads', listing: { downloads: { files: someFiles(6) } }, ...V } }));
  const marked = s => s.list.cells.map((c, i) => (c?.current ? i : null)).filter(x => x != null);
  let s = sc({});
  assert.deepEqual(marked(s), [0]);
  assert.equal(s.main.label, 'Use Low0');
  s = sc({ focusIdx: 3 });
  assert.deepEqual(marked(s), [3]);
  assert.equal(s.main.label, `Use ${s.list.cells[3].label}`);
  s = sc({ page: 1, focusIdx: 1 });
  assert.deepEqual(marked(s), [1]);
  assert.equal(s.main.label, `Use ${s.list.cells[1].label}`);
  s = sc({ page: 1, focusIdx: 3 });
  assert.deepEqual(marked(s), [1], 'the last cell of a short page');
  assert.equal(s.main.label, `Use ${s.list.cells[1].label}`);
  // My sounds (SPEC 4.1): Main adds a sound, so the mark is the cell the keyboard is on, and only that one.
  assert.deepEqual(marked(screenOf(pickCase('sounds'))), []);
  const mf = pickCase('sounds');
  assert.deepEqual(marked(screenOf({ ...mf, V: { ...mf.V, soundFocus: ID2 } })), [1]);
  // The view: aria-current on the row Main uses (FILES and My sounds), no aria-pressed; a thick flat border
  // in the text colour, no radius, shadow or glow.
  const view = VIEW_SRC();
  assert.match(view, /attr\(b, 'aria-current', c\.current \? 'true' : null\);/);
  assert.doesNotMatch(view, /aria-pressed/);
  const rule = view.split('\n').find(l => l.includes('[aria-current="true"]'));
  // 2026-12-08: the Sounds grid's mark (a 2 px line border, 4 px in the lit colour on the chosen cover).
  assert.match(rule, /\{ border: 4px solid var\(--lit\); \}$/);
  assert.doesNotMatch(rule, /radius|shadow|glow|outline/);
  assert.match(view, /\.wz \.btn\.as-cell \{[^}]*border: 2px solid var\(--line\);/, "as the grid's .snd-card");
});

test('fix F4: DONEBACK and DONEKEPT name only the Bass the Orba reports', () => {
  const at = (bass, ll) => screenOf(fx({ device: { state: { bassName: bass } },
    addSound: { draft: READY(), mySounds: [row(bass === 'Bass1' ? { stateKey: 'bass', state: 'Your Bass sound now' } : {})], lastLoad: LOAD_LL(ll) } }));
  assert.equal(at('Epic', { decision: 'putBack' }).title, 'Epic is your Bass again');
  // "Use the stock Bass now" records the decision as putBack too: the stock Bass is named, never the old one.
  let sc = at('Orba 2 Bass', { decision: 'putBack' });
  assert.equal(sc.key, 'doneback');
  assert.equal(sc.title, 'Orba 2 Bass is your Bass now');
  assert.equal(at('Deep', { decision: 'putBack' }).title, 'Deep is your Bass now', 'another Bass picked on the Orba');
  assert.equal(at('', { decision: 'putBack' }).title, 'Bass1 is not your Bass now', 'the Orba names none');
  assert.equal(at('Bass1', { decision: 'kept' }).key, 'donekept');
  // Kept, then another Bass loaded on the Sounds screen: never "is your Bass sound" (the row says what is true).
  sc = at('Epic', { decision: 'kept' });
  assert.equal(sc.key, 'use');
  assert.doesNotMatch(`${sc.title} ${sc.text}`, /is your Bass/);
});

test('fix F5: while the way back loads through the library, DECIDE says so and refuses its own presses', () => {
  const f = pickCase('decide');
  const busy = screenOf({ ...f, V: { ...f.V, libLoad: 'addsound.putBack' } });
  assert.equal(busy.key, 'decide', 'the same screen: nothing moves');
  assert.equal(busy.result, 'Putting Epic back… The buttons come back when it is done.');
  for (const n of ['ans0', 'ans1', 'main']) { assert.equal(busy.spots[n].why, busy.result, n); assert.equal(busy.spots[n].gone, true, n); }
  assert.equal(busy.focus, 'frame');
  const s = pickCase('decide-stock');
  const stock = screenOf({ ...s, V: { ...s.V, libLoad: 'addsound.stockNow' } });
  assert.equal(stock.result, 'Loading the stock Bass… The buttons come back when it is done.');
  for (const n of ['ans0', 'ans1', 'main']) { assert.equal(stock.spots[n].why, stock.result, n); assert.equal(stock.spots[n].gone, true, n); }
  // The view: Put back is a library load too; no new Orba action; the line and the waiting spots show once
  // the press's own confirm is closed.
  const view = VIEW_SRC();
  assert.match(view, /const LIBRARY_LOADS = new Set\(\['addsound\.stockNow', 'addsound\.putBack'\]\);/);
  assert.match(view, /const libNow = \(\) => libraryBusy && !ui\.confirmOpen\?\.\(\);/);
  assert.match(view, /if \(libraryBusy && libGuarded\(b\)\) \{ ui\.status\(LIBRARY_BUSY, 'warn'\); return; \}/);
});

test('fix F6: FINISH, SOUND and DECIDE show the last job error for their own sound in the result line', () => {
  const job = (id, kind, text, next) => ({ phase: 'idle', kind, current: { id, title: 'Bass1' }, error: { text, next } });
  const finAt = j => screenOf(fx({ addSound: { mySounds: [STOPPED_ROW()], stoppedRun: { kind: 'install', rowId: ID }, job: j }, recovery: true }));
  let sc = finAt(job(ID, 'install', 'Sending Bass1 stopped early.', 'Press Check the Orba.'));
  assert.equal(sc.key, 'finish');
  assert.equal(sc.result, 'Sending Bass1 stopped early. Press Check the Orba.');
  assert.equal(sc.resultCls, 'bad');
  assert.equal(finAt(job(ID2, 'install', 'x.', 'y.')).result, '', 'another sound\'s error is not this one\'s');
  sc = screenOf(fx({ addSound: { mySounds: [row()], selected: ID, job: job(ID, 'verify', 'A file of Bass1 on the Orba is not the same as the copy on this PC.', 'Nothing was written or loaded.') }, V: { place: 'sound' } }));
  assert.equal(sc.key, 'sound');
  assert.equal(sc.result, `A file of Bass1 on the Orba is not the same as the copy on this PC. Nothing was written or loaded. ${E.TRASH_ON_ORBA_WHY}`, 'the error first');
  assert.equal(sc.resultCls, 'bad');
  // DECIDE: Put back of a sound of this app that failed (its own load job).
  const OLD = 'Old_' + 'd'.repeat(32);
  const dec = (j, ll = {}) => screenOf(fx({ device: { state: { bassName: 'Bass1' } },
    addSound: { mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL({ backKind: 'mine', backRef: OLD, ...ll }), backWay: 'putBack', job: j } }));
  sc = dec({ ...job(OLD, 'load', 'The load of Epic did not finish.', 'Press Check the Orba.'), current: { id: OLD, title: 'Epic' } });
  assert.equal(sc.key, 'decide');
  assert.equal(sc.result, 'The load of Epic did not finish. Press Check the Orba.');
  assert.equal(sc.resultCls, 'bad');
  // ... or reading its copy before the confirm (the last job is still the new sound's load).
  sc = dec(job(ID, 'load', 'The copy of Epic on this PC could not be read. Nothing was loaded.', 'Use the stock Bass instead.'));
  assert.equal(sc.resultCls, 'bad');
  assert.match(sc.result, /^The copy of Epic on this PC could not be read\./);
  // The new sound's own load that got no clear answer: that is the unclear line, not an error.
  sc = dec(job(ID, 'load', E.LOAD_NO_ANSWER.text, E.LOAD_NO_ANSWER.next), { unclear: true });
  assert.equal(sc.result, E.LOAD_NO_ANSWER.text);
  assert.equal(sc.resultCls, 'warn');
});

test('fix F7: Help opens at the card\'s own topic; the engine\'s section only when the card names none; ORBAWAIT-orba opens "After an Orba update"', () => {
  const base = { addSound: { draft: READY(), helpSection: 'restart' }, pf: { orba: ORBA_NEW } };
  const ob = screenOf(fx(base));
  assert.equal(ob.key, 'orbawait-orba');
  assert.deepEqual(ob.spots.help.args, { topic: 'update' }, 'the card names its topic: it wins over the engine\'s section');
  const h = screenOf(fx({ ...base, V: { place: 'help', helpTopic: 'update' } }));
  assert.equal(h.title, 'After an Orba update');
  assert.equal(h.help, 'update');
  assert.equal(h.helpText, E.UPDATE_HELP_TEXT);
  assert.match(VIEW_SRC(), /V\.place = 'help'; V\.helpTopic = a\.topic \|\| null;/);
});

test('fix F10, F11: Help paging is never dropped by the arm guard, the focus stays on the same screen, and Back is armed', () => {
  assert.deepEqual([...M.ARMED_SPOTS], ['main', 'alt', 'ans0', 'ans1', 'back'], 'Back too: where it goes changes with the screen');
  assert.deepEqual([...M.UNARMED_EXTRAS], ['helpPrev', 'helpNext']);
  // They are the pager row's Previous and Next on Help (the tiles beside Help never page): placed there by the view.
  assert.match(VIEW_SRC(), /const IN_PAGER = \{ helpPrev: 'prev', helpNext: 'next' \};/);
  assert.match(VIEW_SRC(), /for \(const \[n, at\] of Object\.entries\(IN_PAGER\)\) place\(extra\[n\], L\.areas\[at\]\);/);
  const help = screenOf(SENDING({ V: { place: 'help' } }));
  assert.deepEqual(help.extras.filter(x => x.wz === 'helpTopic').map(x => x.slot), ['helpPrev', 'helpNext']);
  const view = VIEW_SRC();
  assert.match(view, /\(EXTRA_SLOTS\.includes\(b\.dataset\.area\) && !UNARMED\.has\(b\.dataset\.area\)\)/);
  const next = screenOf(SENDING({ V: { place: 'help', helpTopic: 'pick' } }));
  assert.equal(next.key, 'help-pick');
  assert.equal(M.focusStays(help, next), true, 'Next topic keeps the focus where it is');
  assert.equal(M.focusStays(screenOf(pickCase('decide-wait')), screenOf(pickCase('decide'))), true);
  assert.equal(M.focusStays(screenOf(pickCase('decide')), screenOf(pickCase('decide-wait'))), false);
  assert.equal(M.focusStays(screenOf(pickCase('decide')), screenOf(pickCase('decide'))), false, 'no change');
  assert.equal(M.focusStays(screenOf(pickCase('send')), screenOf(pickCase('orbawait-usb'))), false);
  assert.equal(M.focusStays(screenOf(pickCase('orbawait-orba')), screenOf(pickCase('run-list'))), false, 'the listing starts: a new screen');
  assert.equal(M.focusStays(screenOf(pickCase('send')), screenOf(pickCase('files (Starter sounds first)'))), false);
  assert.equal(M.focusStays(null, help), false);
  // The view keeps a focused shown button in the frame then; the arm guard still re-arms (armedAt is set on every change).
  assert.match(view, /const stays = focusStays\(prev, sc\) && !!ae && ae !== frame && frame\.contains\(ae\) && !isGone\(ae\);/);
  assert.match(view, /const ak = sc\.armKey \|\| sc\.key;\n\s+const changed = ak !== curKey;/);
  assert.match(view, /if \(changed\) \{\n\s+curKey = ak;\n\s+armedAt = performance\.now\(\);/);
});

test('fix F13 (P1): the report spot on CHECKLIST and every ORBAWAIT, the `orba` one too; never on RUN, the listing\'s included', () => {
  for (const n of ['orbawait-usb', 'orbawait-orba', 'orbawait-orba, on one sound', 'orbawait-space']) {
    assert.equal(bt(screenOf(pickCase(n)).spots.report), 'addsound.report|Save a problem report…', n);
  }
  for (const n of ['run-list', 'run-send']) assert.equal(screenOf(pickCase(n)).spots.report, null, n);
});

test('fix: SEND\'s Main for a saved sound chooses its row first, so the engine never refuses what the screen shows as ready', () => {
  // A pc row X, and another sound C chosen in My sounds: Main is allowed (X's own reason), and the press chooses X first.
  const f = fx({ addSound: { draft: READY(), mySounds: [row({ stateKey: 'pc', state: 'On this PC only' }), row({ id: ID2, title: 'Deep' })], selected: ID2 } });
  const sc = screenOf(f);
  assert.equal(sc.key, 'send-pc');
  assert.equal(sc.main.why, null);
  assert.deepEqual(M.pressPlan(sc.main, f.s.addSound.selected), [{ id: 'addsound.select', args: { id: ID } }, { id: 'addsound.resume', args: { id: ID } }]);
});

test('fix (P1): the setup\'s quiet reads are gone from the engine; no step names a setup step', () => {
  const src = ENGINE_SRC();
  assert.doesNotMatch(src, /quietRead\(|'r13[a-e]'|Press Setup \d/);
});

test('fix: DECIDE says why its way back is refused (Orba unplugged)', () => {
  const f = fx({ device: { status: 'disconnected', state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL(), backWay: 'putBack' } });
  const sc = screenOf(f);
  assert.equal(sc.id, 'decide');
  const why = f.env.whyNot('addsound.putBack');
  assert.ok(why, 'Put Epic back is refused');
  // G1: refused for a reason that is not a wait: gone (not dimmed), and the line says why and what to do.
  assert.equal(sc.spots.ans0, null);
  assert.equal(sc.ans0, null);
  assert.equal(sc.result, why);
  assert.equal(sc.resultCls, 'warn');
  assert.equal(M.where(sc, f.s, f.env).split(sentenceOf(sc.result)).length - 1, 1, 'said once');
  assert.doesNotMatch(M.where(sc, f.s, f.env), /Put Epic back/, 'a gone answer is not named');
  assert.equal(sc.escSay, `Choose: keep Bass1. ${why}`);
});

test('fix: "Add a different sound" on FINISH opens the file list, also while the stopped sound is the draft', () => {
  const f = fx({ addSound: { draft: READY(), mySounds: [STOPPED_ROW()], stoppedRun: { kind: 'install', rowId: ID } }, recovery: true });
  assert.equal(screenOf(f).key, 'finish');
  assert.equal(screenOf({ ...f, V: { ...f.V, skipFinish: ID, place: 'files' } }).key, 'files');
  // Back from the file list goes to that sound's own send screen.
  assert.equal(screenOf({ ...f, V: { ...f.V, skipFinish: ID } }).key, 'send-stopped');
  assert.match(VIEW_SRC(), /case 'skipFinish': V\.skipFinish = a\.id \|\| null; V\.place = 'files'; break;/);
});

test('fix: the job error after a send that sent nothing names SEND\'s own Main; STOP names FINISH\'s Main', () => {
  const next = E.sendAgainNext('Close it, then try again.', 'Bass1');
  const sc = screenOf(fx({ addSound: { draft: READY(), mySounds: [row({ stateKey: 'pc', state: 'On this PC only' })],
    job: { phase: 'idle', kind: 'install', current: { id: ID, title: 'Bass1' }, error: { text: 'Artiphon Connect is open. Nothing was sent.', next } } } }));
  assert.equal(sc.key, 'send-pc');
  assert.equal(sc.resultCls, 'bad');
  assert.ok(sc.result.endsWith(`press ${vn(sc.main.label)}.`), sc.result);
  assert.doesNotMatch(sc.result, /in My sounds/);
  const stop = screenOf(pickCase('stop-wait'));
  const fin = screenOf(pickCase('finish'));
  assert.ok(stop.text.endsWith(`3. Next: Press ${vn(fin.main.label)}.`), stop.text);
  for (const { name, sc: s } of ALL()) if (s.id === 'stop') assert.doesNotMatch(s.text, /Next: Then|Now: Then/, name);
});

test('fix: the where line says a file that could not be read (FILES) and never says a sentence twice (ORBAWAIT, decide-wait)', () => {
  const f = fx({ addSound: { draft: { phase: 'error', source: { name: 'song.mp3' }, error: 'This file could not be read as audio.' } } });
  assert.match(M.where(screenOf(f), f.s, f.env), /^Choose a sound\. song\.mp3: This file could not be read as audio\. Starter sounds, page 1 of 1, 4 files\./);
  for (const [n, t] of [['orbawait-backup', 'There is no complete backup of your Orba on this PC'], ['orbawait-connect', 'Artiphon Connect is open'], ['orbawait-orba', E.ORBA_TEXT], ['decide-wait', 'Keep shows in 2 seconds'], ['decide-wait', 'Play a few notes'], ['stop-wait', E.RECOVERY_TEXT.wait]]) {
    const g = pickCase(n);
    const w = M.where(screenOf(g), g.s, g.env);
    assert.equal(w.split(t).length - 1, 1, `${n}: ${w}`);
  }
});

test('fix: RUN says "New sound 3 of 4" while the draft is saved, before its row is listed', () => {
  const sc = screenOf(fx({ addSound: { draft: READY(), job: { phase: 'saving', kind: 'install', current: { id: ID, title: 'Bass1' } } } }));
  assert.equal(sc.key, 'run-save');
  assert.equal(sc.kicker, 'New sound 3 of 4');
  // Another sound's send from My sounds stays "My sounds".
  const other = screenOf(fx({ addSound: { draft: READY(), job: { phase: 'saving', kind: 'install', current: { id: ID2, title: 'Deep' } } } }));
  assert.equal(other.kicker, 'My sounds');
});

test('fix (recheck): a refused Alt or extra is gone, never dimmed; only Main and the answers show a refusal', () => {
  for (const { name, sc } of ALL()) {
    assert.ok(!sc.spots.alt?.why, `${name}: alt shown refused`);
    for (const x of sc.extras) assert.ok(x.kind === 'input' || !x.why, `${name}: ${x.slot} shown refused`);
  }
  // Help: the paging only (P1: no "Start the setup again…").
  const slots = sc => sc.extras.map(x => x.slot);
  assert.deepEqual(slots(screenOf(SENDING({ V: { place: 'help' } }))), ['helpPrev', 'helpNext']);
  // DONEBACK with the Orba unplugged (or the four things not ticked): "Use Bass1 as my Bass…" is gone.
  const f = pickCase('doneback');
  const db = screenOf({ ...f, env: { ...f.env, whyNot: id => (id === 'addsound.load' ? 'Connect your Orba with USB first.' : f.env.whyNot(id)) } });
  assert.equal(db.key, 'doneback');
  assert.equal(db.spots.alt, null);
  assert.equal(db.alt, null);
  assert.equal(db.focus, 'main');
  assert.doesNotMatch(M.where(db, f.s, f.env), /Use Bass1/);
  // EDIT: "Detected note" while the note is the detected one, "Note lower" at the lowest note: gone; the name box stays.
  const ed = screenOf(fx({ addSound: { draft: READY() }, V: { place: 'edit' }, why: { 'addsound.detected': 'The note is already the detected one.', 'addsound.lower': 'This is the lowest note this app can make a Bass sound for (F#0 to F#3).' } }));
  assert.deepEqual(ed.extras.map(x => x.slot), ['edInput', 'edHigher']);
  // The timed Keep is hidden with its reason (C1).
  const dw = screenOf(pickCase('decide-wait')).spots.ans1;
  assert.match(dw.why, /^Try the sound first\. Keep shows in \d seconds?\.$/); assert.equal(dw.gone, true);
  // The view: a note button that hides hands the focus to its pair, never to Main ("Done").
  assert.match(VIEW_SRC(), /\[extra\.edLower, extra\.edHigher\], \[extra\.edHigher, extra\.edLower\]/);
});

// ---- step 11: the full file list (spec §5) ----------------------------------------------------------
const MOCK_V = key => ({ filter: key, listing: { [key]: MOCK_LISTING[key] } });
const dayText = ms => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const mockRow = (key, name) => MOCK_LISTING[key].files.find(f => f.name === name);

test('step 11: FILES offers all six filters as one radio group; a folder shows its rows sorted, with line 2 as §5.2 says', () => {
  const sc = screenOf(fx());
  assert.deepEqual(sc.list.filters.map(f => [f.args.key, f.label, f.wz, f.slot, !!f.checked]), [
    ['starter', 'Starter sounds', 'filter', 'filter0', true], ['toadd', 'Sounds to add', 'filter', 'filter1', false], ['downloads', 'Downloads', 'filter', 'filter2', false],
    ['documents', 'Documents', 'filter', 'filter3', false], ['music', 'Music', 'filter', 'filter4', false], ['desktop', 'Desktop', 'filter', 'filter5', false]]);
  for (const f of sc.list.filters) assert.equal(f.why, null, `${f.label} is never refused`);
  assert.equal(screenOf(fx({ V: MOCK_V('music') })).list.filters.find(f => f.checked).args.key, 'music');
  // The simulated folders (§5.6).
  const rows = key => screenOf(fx({ V: MOCK_V(key) })).list.cells.filter(Boolean).map(c => `${c.label}: ${c.sub}`);
  const d = (key, name) => dayText(mockRow(key, name).mtimeMs);
  assert.deepEqual(rows('toadd'), [`Sub bass E1: In Sounds to add · 2.0 s · 0.2 MB · ${d('toadd', 'Sub bass E1')}`]);
  assert.deepEqual(rows('downloads'), [`Bass pluck A1: In Downloads · 1.5 s · 0.1 MB · ${d('downloads', 'Bass pluck A1')}`,
    `Kick loop: In Downloads · 4.0 s · 0.4 MB · ${d('downloads', 'Kick loop')}`], 'newest first');
  assert.deepEqual(rows('documents'), [`Voice memo: In Sound Recordings · 0.3 MB · ${d('documents', 'Voice memo')}`,
    `Long recording: In Audacity · 5.8 MB · ${d('documents', 'Long recording')}`], 'a compressed file shows no length until it is read (J3)');
  assert.deepEqual([59.94, 60, 89, 720].map(M.durText), ['59.9 s', '1 min', '1 min', '12 min']);
  assert.deepEqual(rows('music'), [`Low hum G1: In Music · 3.0 s · 0.3 MB · ${d('music', 'Low hum G1')}`]);
  assert.equal(screenOf(fx({ V: MOCK_V('desktop') })).key, 'files-empty');
  // Line 2 names the place inside the chosen folder (so it fits a cell); the accessible name says the whole
  // place, so two files of one name stay apart.
  const place = (key, where) => M.fileRows({ filter: key, listing: { [key]: { files: [{ token: 'x', name: 'Low', where, ext: 'wav', seconds: 1.4, size: 2e5, mtimeMs: NOW }] } } }).rows[0].line2.split(' · ')[0];
  assert.equal(place('documents', 'Documents › orba'), 'In orba');
  assert.equal(place('documents', 'Documents › orba › old'), 'In orba › old');
  assert.equal(place('downloads', 'Downloads'), 'In Downloads');
  assert.equal(place('music', ''), 'In Music');
  assert.equal(screenOf(fx({ V: MOCK_V('documents') })).list.cells[0].aria, `Voice memo, in Documents › Sound Recordings, 0.3 MB, ${d('documents', 'Voice memo')}`);
  // The sort: WAVs of 20 s or less, then other files, then files over 60 s; newest first in each group.
  const mixed = [
    { token: 'a', name: 'Long', where: 'Music', ext: 'wav', seconds: 90, size: 5e6, mtimeMs: NOW },
    { token: 'b', name: 'Song', where: 'Music', ext: 'mp3', seconds: null, size: 3e6, mtimeMs: NOW - 1 },
    { token: 'c', name: 'Old short', where: 'Music', ext: 'wav', seconds: 2, size: 2e5, mtimeMs: NOW - 9 },
    { token: 'd', name: 'New short', where: 'Music', ext: 'wav', seconds: 20, size: 2e5, mtimeMs: NOW - 2 },
    { token: 'e', name: 'Mid wav', where: 'Music', ext: 'wav', seconds: 30, size: 2e5, mtimeMs: NOW - 3 },
  ];
  assert.deepEqual(M.fileRows({ filter: 'music', listing: { music: { files: mixed } } }).rows.map(r => r.name), ['New short', 'Old short', 'Song', 'Mid wav', 'Long']);
  // Big files the main process left out are named in the kicker.
  const big = screenOf(fx({ V: { filter: 'downloads', listing: { downloads: { files: someFiles(2), skippedBig: 2 } } } }));
  assert.equal(big.kicker, 'New sound 1 of 4 · Downloads, page 1 of 1 · 2 big files not shown');
  // Paging: 4 a page, the pager only where it can be used; Main follows the cell.
  const paged = V => screenOf(fx({ V: { filter: 'downloads', listing: { downloads: { files: someFiles(6) } }, ...V } }));
  assert.equal(paged({}).kicker, 'New sound 1 of 4 · Downloads, page 1 of 2');
  assert.deepEqual(paged({ page: 1 }).list.cells.map(c => c?.label ?? null), ['Low4', 'Low5', null, null]);
  assert.equal(paged({ page: 1, focusIdx: 1 }).main.label, 'Use Low5');
  assert.deepEqual(M.gridMove(3, 'ArrowDown', { count: 4, page: 0, pages: 2 }), { idx: 1, page: 1 }, 'down from the bottom row: the next page');
  assert.deepEqual(M.gridMove(1, 'ArrowUp', { count: 2, page: 1, pages: 2 }), { idx: 3, page: 0 }, 'up from the top row: the page before');
});

test('step 11: files-empty never covers "Open the Sounds to add folder"; nothing on a FILES screen overlaps', () => {
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  // At both target sizes (the frame is #main's content box), with the chip rows the view uses there.
  const SIZES = [[1092, 656, 1360], [820, 484, 1088]];
  const layOf = ([W, H, winW]) => { const L0 = M.frameLayout(W, H, winW); return M.frameLayout(W, H, winW, L0.left >= 664 ? 1 : 2); };
  const boxesOf = (sc, L) => {
    const out = [['head', L.areas.head], ['filters', L.areas.filters], ['panel', M.panelFor(L, sc)]];
    const l = sc.list;
    l.cells.forEach((c, i) => { if (c && !c.gone && L.cells[i]) out.push([`cell${i}`, L.cells[i]]); });
    if (l.msg) out.push([l.msgSlot, L.areas[l.msgSlot]]);
    for (const n of ['prev', 'next']) if (l[n]) out.push([n, L.areas[n]]);
    for (const n of M.SPOT_NAMES) if (sc.spots[n]) out.push([n, L.spots[n]]);
    return out;
  };
  const empty = screenOf(fx({ V: MOCK_V('desktop') }));
  assert.equal(empty.key, 'files-empty');
  assert.equal(empty.list.msgSlot, 'emptyMsg');
  assert.equal(empty.list.cells[0].label, 'Open the Sounds to add folder');
  assert.deepEqual(empty.list.cells.slice(1), [null, null, null]);
  for (const size of SIZES) {
    const L = layOf(size);
    assert.ok(!hit(L.areas.emptyMsg, L.cells[0]), 'the message sits beside the folder cell');
    assert.equal(L.areas.emptyMsg.x, L.cells[0].x + L.cells[0].w + 12);
    assert.ok(L.areas.emptyMsg.w >= 360 && L.areas.emptyMsg.h >= 132, `${size}: room for 6 lines of about 40 letters`);
  }
  // Looking: no cell is shown, so the message has the whole cell area.
  const looking = screenOf(fx({ V: { filter: 'music', listing: { music: { looking: true } } } }));
  assert.equal(looking.key, 'files-looking');
  assert.equal(looking.list.msgSlot, 'listMsg');
  assert.ok(looking.list.cells.every(c => c === null));
  // A list with rows has no message.
  assert.equal(screenOf(fx({ V: MOCK_V('documents') })).list.msgSlot, null);
  const all = [...ALL().filter(x => x.sc.id === 'files').map(x => x.sc), empty, looking,
    ...['toadd', 'downloads', 'documents', 'music'].map(k => screenOf(fx({ V: MOCK_V(k) }))),
    ...[0, 1].map(page => screenOf(fx({ V: { filter: 'downloads', page, listing: { downloads: { files: someFiles(6) } } } })))];
  for (const sc of all) for (const size of SIZES) {
    const b = boxesOf(sc, layOf(size));
    for (let i = 0; i < b.length; i++) for (let k = i + 1; k < b.length; k++) assert.ok(!hit(b[i][1], b[k][1]), `${sc.key}: ${b[i][0]} and ${b[k][0]}`);
  }
  // The empty message fits its box: 5 lines of about 34 letters (18 px on 24 px lines, 320 px wide).
  for (const k of ['toadd', 'downloads', 'documents', 'music', 'desktop']) {
    const sc = screenOf(fx({ V: { filter: k, listing: { [k]: { files: [] } } } }));
    assert.ok(sc.list.msg.length <= 5 * 30, `${k}: ${sc.list.msg.length}`);
  }
  // A folder that could not be read: its plain error, the folder cell and Look again.
  const err = screenOf(fx({ V: { filter: 'downloads', listing: { downloads: { key: 'downloads', files: [], error: 'This folder could not be read.' } } } }));
  assert.equal(err.key, 'files-empty');
  assert.equal(err.list.msg, 'This folder could not be read. Put files in Documents › Orba 2 Studio › Sounds to add, or try a starter sound.');
  assert.equal(bt(err.main), 'wz:relist|Look again');
  assert.equal(err.list.cells[0].wz, 'openToAdd');
  const ew = fx({ V: { filter: 'downloads', listing: { downloads: { files: [], error: 'This folder could not be read.' } } } });
  assert.match(M.where(screenOf(ew), ew.s, ew.env), /^Choose a sound\. Downloads: This folder could not be read\. Put files in /);
});

test('step 11: a row that gave a problem keeps it this session (also after its folder is listed again), with the mark on it', () => {
  const memo = mockRow('documents', 'Voice memo');
  // A problem a retry can fix (the file could not be read: busy, locked, only in the cloud): kind 'read'.
  const tried = { [M.fileKey(memo)]: { text: 'This file could not be opened.', kind: 'read' } };
  let sc = screenOf(fx({ V: { ...MOCK_V('documents'), tried } }));
  const [c0, c1] = sc.list.cells;
  assert.equal(c0.label, 'Voice memo');
  assert.equal(c0.sub, 'This file could not be opened.');
  assert.equal(c0.cls, 'warn');
  assert.equal(c0.current, true, 'the row Main uses keeps its mark');
  assert.equal(sc.main.label, 'Try Voice memo again', 'trying it again takes one press, and Main says so (G4)');
  assert.equal(c0.aria, `Voice memo, in Documents › Sound Recordings, 0.3 MB, ${dayText(memo.mtimeMs)}. This file could not be opened.`, 'the problem is in the name a screen reader says');
  assert.equal(c1.cls, '');
  // A new listing gives new tokens: the problem stays with the file...
  const again = { key: 'documents', files: MOCK_LISTING.documents.files.map(x => ({ ...x, token: `new-${x.token}` })) };
  sc = screenOf(fx({ V: { filter: 'documents', listing: { documents: again }, tried } }));
  assert.equal(sc.list.cells[0].sub, 'This file could not be opened.');
  // ...until the file itself changes (a new date or size).
  const changed = { key: 'documents', files: again.files.map(x => ({ ...x, mtimeMs: x.mtimeMs + 1 })) };
  assert.equal(screenOf(fx({ V: { filter: 'documents', listing: { documents: changed }, tried } })).list.cells[0].cls, '');
  // Where am I? says the problem of the row Main uses, and that Enter tries it again.
  const w = fx({ V: { ...MOCK_V('documents'), tried } });
  assert.match(M.where(screenOf(w), w.s, w.env), /Voice memo, Documents › Sound Recordings: This file could not be opened\. Press Enter to try it again\.$/);
  const w2 = fx({ V: { ...MOCK_V('documents'), tried, focusIdx: 1 } });
  assert.match(M.where(screenOf(w2), w2.s, w2.env), /Long recording, Documents › Audacity\. Press Enter to use it\./);
  // Keys: a starter by its id; the mock rows all differ.
  assert.equal(M.fileKey(M.fileRows({}).rows[0]), 'starter:saw', 'Saw bass A1 is first: 9 sound files, as the test tone');
  const keys = Object.values(MOCK_LISTING).flatMap(l => l.files.map(M.fileKey));
  assert.equal(new Set(keys).size, keys.length);
  // While a file is read (C1, SPEC 4.4): the rows and Main are hidden, the message over the cells names the
  // file; the row read keeps its mark for when the cells come back; the filters stay.
  const rd = screenOf(fx({ V: { ...MOCK_V('downloads'), reading: 'mock-kick', focusIdx: 1 } }));
  assert.equal(rd.key, 'files-reading');
  assert.equal(rd.list.cells[1].label, 'Kick loop');
  assert.equal(rd.list.cells[1].sub, 'Reading…');
  assert.equal(rd.list.cells[1].current, true);
  for (const c of rd.list.cells.filter(Boolean)) { assert.equal(c.why, 'Reading the file…', c.label); assert.equal(c.gone, true, c.label); }
  assert.equal(rd.main.why, 'Reading Kick loop…'); assert.equal(rd.main.gone, true);
  assert.equal(rd.list.msg, 'Reading Kick loop…'); assert.equal(rd.list.msgSlot, 'listMsg');
  for (const f of rd.list.filters) { assert.equal(f.why, null, f.label); assert.ok(!f.gone, f.label); }
  // Where am I? says what is read, never "Press Enter" (Main waits).
  const rdf = fx({ V: { ...MOCK_V('downloads'), reading: 'mock-kick', focusIdx: 1 } });
  assert.equal(M.where(screenOf(rdf), rdf.s, rdf.env), 'Choose a sound. Downloads. Reading Kick loop… Enter does nothing yet.');
  const other = fx({ addSound: { draft: { phase: 'reading', source: { name: 'song.wav' } } } });
  assert.equal(M.where(screenOf(other), other.s, other.env), 'Choose a sound. Starter sounds. Reading song.wav… Enter does nothing yet.');
  // Looking: the same (Main waits for the list).
  const lk = fx({ V: { filter: 'music', listing: { music: { looking: true } } } });
  assert.equal(M.where(screenOf(lk), lk.s, lk.env), 'Choose a sound. Music: Looking for sound files… Enter does nothing yet.');
});

test('step 11: the file list is one screen for the focus (a pressed filter or row keeps it); the plain words of a main-process error', () => {
  const a = screenOf(fx({ V: MOCK_V('downloads') }));
  const looking = screenOf(fx({ V: { filter: 'downloads', listing: { downloads: { looking: true } } } }));
  const reading = screenOf(fx({ V: { ...MOCK_V('downloads'), reading: 'mock-kick' } }));
  const empty = screenOf(fx({ V: MOCK_V('desktop') }));
  for (const [p, n] of [[a, looking], [looking, a], [a, reading], [reading, a], [looking, empty], [empty, looking], [empty, a]]) assert.equal(M.focusStays(p, n), true, `${p.key} -> ${n.key}`);
  assert.equal(M.focusStays(a, a), false, 'no change');
  assert.equal(M.focusStays(a, screenOf(pickCase('send'))), false);
  assert.equal(M.focusStays(screenOf(pickCase('send')), a), false);
  // Electron's prefix goes; a message that names a path never reaches the screen.
  const ipc = (ch, m) => new Error(`Error invoking remote method '${ch}': Error: ${m}`);
  assert.equal(M.ipcMessage(ipc('audio:openListed', 'This file could not be opened.'), 'x'), 'This file could not be opened.');
  assert.equal(M.ipcMessage(ipc('audio:openListed', 'This file is no longer in the list. Press its folder again.'), 'x'), 'This file is no longer in the list. Press its folder again.');
  assert.equal(M.ipcMessage(ipc('audio:list', 'This folder could not be read.'), 'x'), 'This folder could not be read.');
  assert.equal(M.ipcMessage(new Error('This file is too big (over 64 MB).'), 'x'), 'This file is too big (over 64 MB).');
  assert.equal(M.ipcMessage(new Error("ENOENT: no such file or directory, open 'C:\\Users\\me\\Music\\a.wav'"), 'Plain.'), 'Plain.');
  assert.equal(M.ipcMessage(new Error('EACCES: permission denied, open "/home/me/a.wav"'), 'Plain.'), 'Plain.');
  assert.equal(M.ipcMessage(null, 'Plain.'), 'Plain.');
  assert.equal(M.ipcMessage(new Error(''), 'Plain.'), 'Plain.');
});

test('step 11 (view, in node): fileSource lists a folder only through the main process, never on the simulated Orba, and reads a row by its token', async () => {
  const calls = [];
  const host = {
    listAudio: async key => {
      calls.push(['list', key]);
      if (key === 'music') throw new Error("Error invoking remote method 'audio:list': Error: This folder could not be read.");
      return { key, files: [{ token: 't1', name: 'Low', where: 'Downloads', ext: 'wav', size: 2000, mtimeMs: 1, seconds: 2 }], skippedBig: 3, truncated: true };
    },
    openListedAudio: async token => {
      calls.push(['open', token]);
      if (token === 'gone') throw new Error("Error invoking remote method 'audio:openListed': Error: This file is no longer in the list. Press its folder again.");
      if (token === 'path') throw new Error("Error invoking remote method 'audio:openListed': Error: EBUSY: resource busy, open 'C:\\x\\a.wav'");
      return { name: 'Low.wav', size: 3, bytes: new Uint8Array([1, 2, 3]) };
    },
  };
  const mock = VIEW.fileSource({ mock: true, host });
  assert.equal(await mock.list('documents'), MOCK_LISTING.documents);
  assert.deepEqual((await mock.list('desktop')).files, []);
  const memo = mockRow('documents', 'Voice memo');
  const r = await mock.read(memo);
  assert.equal(r.name, 'Voice memo.m4a');
  assert.equal(r.size, memo.size);
  assert.equal(r.bytes.length, memo.size);
  const saw = M.fileRows({}).rows.find(x => x.starter === 'saw');
  const s = await mock.read(saw);
  assert.equal(s.name, 'SawBassA1.wav');
  assert.deepEqual(s.bytes, sawWav(55, 2));
  await assert.rejects(mock.read({ token: 'nope', name: 'x', ext: 'wav' }), /This file is no longer in the list/);
  assert.deepEqual(calls, [], 'the simulated Orba never asks the main process');
  const real = VIEW.fileSource({ mock: false, host });
  const l = await real.list('downloads');
  assert.deepEqual(calls, [['list', 'downloads']]);
  assert.equal(l.skippedBig, 3);
  assert.equal(l.truncated, true);
  assert.equal(l.files[0].token, 't1');
  assert.deepEqual({ ...(await real.list('music')) }, { key: 'music', files: [], skippedBig: 0, truncated: false, error: 'This folder could not be read.' });
  const got = await real.read(l.files[0]);
  assert.deepEqual(calls.at(-1), ['open', 't1']);
  assert.equal(got.name, 'Low.wav');
  assert.equal(got.size, 3);
  await assert.rejects(real.read({ token: 'gone', name: 'x', ext: 'wav' }), e => e.message === 'This file is no longer in the list. Press its folder again.');
  await assert.rejects(real.read({ token: 'path', name: 'x', ext: 'wav' }), e => e.message === 'This file could not be opened.', 'never a path');
  calls.length = 0;
  await real.read(saw);
  assert.deepEqual(calls, [], 'a starter is made here');
  // The screenshot hold: nothing answers until it is let go.
  let release;
  const held = VIEW.fileSource({ mock: true, hold: { list: new Promise(res => { release = res; }), read: null } });
  let done = false;
  const p = held.list('toadd').then(() => { done = true; });
  await new Promise(res => setTimeout(res, 20));
  assert.equal(done, false);
  release();
  await p;
  assert.equal(done, true);
});

test('step 11 (view, in node): listFolder keeps only the newest listing; an older press that answers late is dropped', async () => {
  const answer = {};
  const source = { list: key => new Promise(res => { answer[key] = () => res({ key, files: [] }); }) };
  const state = { seq: 0, key: null, res: null, job: null };
  const a = VIEW.listFolder(source, 'downloads', state);
  assert.equal(state.key, 'downloads');
  assert.equal(state.res, null);
  const b = VIEW.listFolder(source, 'music', state);
  answer.downloads();
  assert.equal(await a, null, 'overtaken by the newer press');
  assert.equal(state.key, 'music');
  assert.equal(state.res, null);
  answer.music();
  assert.deepEqual(await b, { key: 'music', files: [] });
  assert.deepEqual(state.res, { key: 'music', files: [] });
});

test('step 11 (view): every filter is shown; a folder is read only on a press; "Open the Sounds to add folder"; a drop waits; files-* shots', () => {
  const view = VIEW_SRC();
  assert.doesNotMatch(view, /args\?\.key === 'starter'|the folders come with the full file list/, 'no filter is held back');
  assert.match(view, /if \(a\.key !== 'starter'\) \{ await showFolder\(a\.key\); return; \}/);
  assert.match(view, /case 'relist': if \(V\.filter !== 'starter'\) \{ V\.page = 0; V\.focusIdx = 0; await showFolder\(V\.filter\); \} return;/);
  // A folder is listed only by showFolder, which only presses call (a filter, Look again, the folder cell).
  assert.equal(view.split('listFolder(files, ').length - 1, 1);
  const callers = view.split('\n').filter(x => /showFolder\(/.test(x) && !/async function showFolder/.test(x)).map(x => x.trim());
  assert.equal(callers.length, 3, callers.join('\n'));
  // Back on the screen: the listing that is there (or on its way), never a new read.
  assert.match(view, /if \(folders\.key === V\.filter && folders\.res\) V\.listing = \{ \[V\.filter\]: folders\.res \};/);
  assert.match(view, /openFolder\?\.\('Sounds to add'\)/);
  assert.match(view, /if \(V\.reading \|\| A\(\)\.draft\?\.phase === 'reading'\) \{ ui\.status\('Reading the file…', 'warn'\); return; \}/);
  assert.match(view, /if \(cur\?\.id !== 'files' && cur\?\.id !== 'send'\) \{ ui\.status\('Finish this step first\. Then choose a sound\.'\); return; \}/);
  // A row that gave a problem: line 2 in the warning colour (this rule comes after the plain line 2 rule, so it wins).
  const css = view.slice(view.indexOf('const CSS = `'), view.indexOf('`;', view.indexOf('const CSS = `')));
  assert.ok(css.indexOf('.wz .as-cell.warn small { color: var(--warn); }') > css.indexOf('.wz .as-cell small {'), 'the warn colour wins');
  // ...on one line, as the grid's covers; the panel says the file's name and its whole reason (the file Main uses).
  assert.match(view, /const text = isFiles \? \(useCell \? `\$\{useCell\.label\}\\n\$\{useCell\.sub \|\| ''\}`\.trim\(\) : ''\) :/);
  // The message areas: one per slot, each placed once.
  assert.match(view, /const emptyMsg = area\('emptyMsg', 'p', \{ class: 'as-msg' \}\);/);
  // Nothing outside the screenshot hook logs (a file's name, path or token is never logged).
  const hookEnd = view.indexOf('let offs = [];');
  assert.ok(hookEnd > 0);
  for (const l of view.slice(hookEnd).split('\n').filter(x => /console\./.test(x))) assert.match(l, /console\.error\(e\)|console\.error\('my sounds paint', e\)|console\.log\('\[shot-hook\] failed:'/, l);
  // The looking / reading hold is set only by the screenshot hook's files walk.
  const holds = view.split('\n').filter(x => /hold\.(list|read) = /.test(x));
  assert.equal(holds.length, 2);
  for (const l of holds) assert.match(l, /view\.hold\.(list|read) = new Promise\(\(\) => \{\}\);/);
  // The shots: every FILES variant.
  for (const [n, k, f] of [['files', 'files', undefined], ['files-documents', 'files', 'documents'], ['files-error', 'files', 'documents'], ['files-empty', 'files-empty', 'desktop'],
    ['files-looking', 'files-looking', 'music'], ['files-reading', 'files-reading', 'downloads']]) {
    assert.equal(VIEW.SHOTS[n][1], k, n);
    assert.equal(VIEW.SHOTS[n][3], f, n);
    if (n !== 'files') assert.equal(VIEW.SHOTS[n][0], 'files', n);
  }
});

// ---- step 12: the places (My sounds, one sound, Help) -----------------------------------------------
const FIVE = () => [row(), row({ id: ID2, title: 'Deep' }), connectRow(), row({ id: 'Sub_' + 'e'.repeat(32), title: 'Sub', stateKey: 'pc', state: 'On this PC only' }),
  row({ id: 'Low_' + 'f'.repeat(32), title: 'Low', stateKey: 'stopped', state: 'Stopped: 1 of 9 files on the Orba' })];

test('step 12: My sounds (MINE, SPEC 4.1) lists 4 rows a page; Main adds a sound; the mark is the cell the keyboard is on', () => {
  const f = fx({ addSound: { mySounds: FIVE() }, V: { place: 'sounds' } });
  let sc = screenOf(f);
  // The kicker has the page and the space used; the title is short; the count area is the part line.
  assert.match(sc.kicker, /^My sounds · page 1 of 2 · \d+(\.\d)? MB of 200 MB used on your Orba$/);
  assert.equal(sc.title, 'Your sounds', 'G3: not My sounds twice');
  assert.equal(sc.list.count, 'On your Orba now: Drum not read yet · Bass Epic · Chord not read yet · Lead not read yet.');
  assert.deepEqual(sc.list.cells.map(c => c.label), ['Bass1', 'Deep', 'Boomy', 'Sub']);
  assert.equal(sc.list.cells[0].sub, 'On your Orba · A1 · 9 files, 1.0 MB', 'line 2: place · note · files, size');
  assert.equal(sc.list.cells[0].aria, 'Bass1. On your Orba. Note A1.');
  assert.equal(sc.list.cells[3].cls, '', 'a sound on this PC only is no warning');
  assert.equal(bt(sc.list.folder), 'addsound.openFolder|Open the folder');
  assert.equal(sc.list.folder.aria, 'Open the folder with your sounds');
  assert.equal(sc.list.prev, null, 'the first page: no Previous page');
  assert.equal(bt(sc.list.next), 'addsound.pageNext|Next page');
  for (const c of sc.list.cells) { assert.equal(c.wz, 'openSound', c.label); assert.ok(!('pressed' in c), 'no aria-pressed mark'); }
  // Main adds a sound (C4); no Alt (simple screens: a remove lists the Orba by itself; a send or load has its gate screen); Back is All sounds; no My sounds spot.
  assert.equal(bt(sc.main), 'wz:addSound|Add a sound');
  assert.equal(sc.alt, null);
  assert.equal(bt(sc.back), 'sounds.all|All sounds');
  assert.equal(sc.spots.sounds, null);
  // The mark (SPEC 4.1): the focused cell, never the chosen row, and it never names Main.
  const marked = s => s.list.cells.map((c, i) => (c?.current ? i : null)).filter(x => x != null);
  // P2 check B: Tab reaches exactly one cell of every page (focused: tabindex 0), also before any key was
  // pressed and after a page turn: the keyboard's own row, else the page's first, which is not marked.
  const tabbable = s => s.list.cells.map((c, i) => (c?.focused ? i : null)).filter(x => x != null);
  assert.deepEqual(marked(sc), []);
  assert.deepEqual(tabbable(sc), [0], 'on first open Tab reaches the first sound');
  sc = screenOf(fx({ addSound: { mySounds: FIVE(), selected: CONNECT_ID }, V: { place: 'sounds' } }));
  assert.deepEqual(marked(sc), [], 'the chosen row is not marked by itself');
  assert.deepEqual(tabbable(sc), [0]);
  sc = screenOf(fx({ addSound: { mySounds: FIVE(), selected: CONNECT_ID }, V: { place: 'sounds', soundFocus: ID2 } }));
  assert.deepEqual(marked(sc), [1]);
  assert.equal(bt(sc.main), 'wz:addSound|Add a sound', 'Main still adds a sound');
  assert.deepEqual(tabbable(sc), [1], 'the keyboard\'s own row, and only it');
  // Page 2: the row the keyboard left on page 1 is not there: no mark, and Tab reaches the page's first.
  sc = screenOf(fx({ addSound: { mySounds: FIVE(), page: 1, selected: 'Low_' + 'f'.repeat(32) }, V: { place: 'sounds', soundFocus: ID2 } }));
  assert.deepEqual(sc.list.cells.map(c => c?.label ?? null), ['Low', null, null, null]);
  assert.deepEqual(marked(sc), []);
  assert.deepEqual(tabbable(sc), [0], 'after paging Tab still reaches a sound');
  // The view gives tabindex 0 to the focused cell only (no other source of it).
  assert.match(readFileSync(new URL('../src/renderer/views/mysounds.js', import.meta.url), 'utf8'), /b\.tabIndex = c\.focused \? 0 : -1;/);
  assert.equal(sc.list.cells[0].cls, 'warn', 'a stopped sound');
  assert.match(sc.kicker, /^My sounds · page 2 of 2 · /);
  // The part line: the four sounds the Orba plays now; one of the user's own is "(yours)"; no part colours.
  const parts = screenOf(fx({ device: { state: { drumName: 'Kit', bassName: 'Bass1', chordName: 'Pad', leadName: 'Saw' } }, addSound: { mySounds: FIVE() }, V: { place: 'sounds' } }));
  assert.equal(parts.list.count, 'On your Orba now: Drum Kit · Bass Bass1 (yours) · Chord Pad · Lead Saw.');
  assert.equal(M.partLine({ device: { state: { bassName: 'Epic' } }, addSound: { mySounds: FIVE() } }), 'On your Orba now: Drum not read yet · Bass Epic · Chord not read yet · Lead not read yet.');
  // R2: "(yours)" on any part whose sound now is one of My sounds of that part; never on Drum.
  const leadRow = row({ id: 'Wob_' + 'e'.repeat(32), title: 'Wob', part: 'lead', stateKey: 'bass' });
  const chordRow = row({ id: 'Pad_' + 'c'.repeat(32), title: 'Pad', part: 'chord', stateKey: 'onorba' });
  assert.equal(M.partLine({ device: { state: { drumName: 'Wob', bassName: 'Epic', chordName: 'Pad', leadName: 'Wob' } }, addSound: { mySounds: [leadRow, chordRow] } }),
    'On your Orba now: Drum Wob · Bass Epic · Chord Pad (yours) · Lead Wob (yours).');
  assert.equal(M.partLine({ device: { state: { bassName: 'Wob' } }, addSound: { mySounds: [leadRow] } }), 'On your Orba now: Drum not read yet · Bass Wob · Chord not read yet · Lead not read yet.',
    'a Lead sound of that name is not the Bass');
  // The space used: the checklist's count, in the kicker.
  const used = screenOf(fx({ addSound: { mySounds: FIVE() }, V: { place: 'sounds' }, pf: { spaceUsed: 3_000_000 } }));
  assert.equal(used.kicker, 'My sounds · page 1 of 2 · 3.0 MB of 200 MB used on your Orba');
  // One sound, and the five-sound page (the two P2 counts of 8.2).
  const one = screenOf(fx({ addSound: { mySounds: [row()] }, V: { place: 'sounds' } }));
  assert.match(one.kicker, /^My sounds · page 1 of 1 · /);
  assert.deepEqual(one.list.cells.map(c => c?.label ?? null), ['Bass1', null, null, null]);
  assert.equal(one.list.next, null);
  // Where am I?, the Help topic.
  assert.equal(M.where(screenOf(f), f.s, f.env), `My sounds, page 1 of 2, 5 sounds. On your Orba now: Drum not read yet · Bass Epic · Chord not read yet · Lead not read yet. ${E.MINE_NOTICE} Press Enter to add a sound.`);
  assert.deepEqual(screenOf(f).spots.help.args, { topic: 'now' });
  assert.equal(screenOf(f).enter, 'main');
  // The result line (SPEC 4.1): the list error, else the notice (simple screens: no listing line, no list press).
  const listed = screenOf(fx({ addSound: { mySounds: FIVE(), lastList: { line: 'Listed just now: 2 of your sounds are on your Orba.' } }, V: { place: 'sounds' } }));
  assert.equal(listed.facts, E.MINE_NOTICE);
  // Empty: the engine's list error on the result line; Main still adds a sound; Open the folder stays.
  const empty = fx({ addSound: { listError: 'My sounds could not be read.' }, V: { place: 'sounds' } });
  const e = screenOf(empty);
  assert.equal(e.key, 'sounds-empty');
  assert.equal(e.title, 'No sounds yet');
  assert.equal(e.facts, 'My sounds could not be read.'); assert.equal(e.factsCls, 'warn');
  assert.equal(e.list.msg, '', 'the error is said once');
  assert.equal(bt(e.main), 'wz:addSound|Add a sound');
  assert.equal(e.focus, 'main');
  assert.equal(bt(e.list.folder), 'addsound.openFolder|Open the folder');
  assert.equal(M.where(e, empty.s, empty.env), 'My sounds, page 1 of 1, 0 sounds. On your Orba now: Drum not read yet · Bass Epic · Chord not read yet · Lead not read yet. My sounds could not be read. Press Enter to add a sound.');
});

test('step 12: one sound: its own presses go through the engine (each with its confirm), Recycle Bin, facts, Back to the list', () => {
  const at = (r, o = {}) => screenOf(fx({ addSound: { mySounds: [r], selected: r.id }, V: { place: 'sound' }, ...o }));
  const on = at(row());
  assert.equal(on.kicker, 'My sounds');
  assert.equal(on.title, 'Bass1');
  assert.match(on.text, /^9 sound files, 1\.0 MB · made .+\. Note A1\. Every file was checked\.$/);
  assert.equal(on.spots.sounds, null, 'G3: Back goes to My sounds here');
  assert.deepEqual(on.main.args, { id: ID });
  assert.deepEqual(on.alt.args, { id: ID });
  assert.equal(on.facts || '', '', 'simple screens: no Ready line');
  // Every Orba-changing press here is one of the engine's confirmed ones; Check and the Recycle Bin ask too.
  for (const sc of [on, at(row({ stateKey: 'pc', state: 'On this PC only' })), at(STOPPED_ROW()), at(connectRow()), at(connectRow({ stateKey: 'onorba', state: 'On your Orba' }))]) {
    for (const { b, at: where } of pressesOf(sc)) if (ORBA_IDS.has(b.id)) assert.ok(['main', 'alt'].includes(where) && M.CONFIRMED_IDS.includes(b.id), `${sc.title}: ${b.id}`);
  }
  const src = ENGINE_SRC();
  for (const fn of ['verifyRow', 'trash']) {
    const start = src.indexOf(`async function ${fn}(`);
    const body = src.slice(start, src.indexOf('\n    }\n', start));
    assert.match(body, /await confirmHere\(\{/, `${fn} asks first`);
  }
  // The Recycle Bin is in the ans0 spot (SPEC 3.2), for a sound on this PC only; hidden with its reason otherwise.
  const pc = at(row({ stateKey: 'pc', state: 'On this PC only' }));
  const trash = pc.spots.ans0;
  assert.equal(bt(trash), 'addsound.trash|Move to the Recycle Bin…');
  assert.equal(trash.cls, 'danger');
  assert.equal(pc.extras.length, 0, 'no longer an extra (the trash area is gone)');
  assert.notEqual(pc.focus, 'ans0'); assert.notEqual(pc.enter, 'ans0');
  assert.equal(on.spots.ans0, null); assert.equal(on.result, E.TRASH_ON_ORBA_WHY);
  assert.deepEqual(on.back.args, { place: 'sounds' });
  assert.equal(on.esc, 'back');
  // A sound that did not work (SPEC 4.2): Check is Main, Try again is Alt; the line above says what Check needs.
  const failed = at(row({ stateKey: 'failed', state: 'Did not work as a Bass sound' }));
  assert.equal(bt(failed.main), 'addsound.verify|Check Bass1 on my Orba…');
  assert.equal(bt(failed.alt), 'addsound.tryAgain|Try Bass1 again…');
  assert.equal(failed.facts || '', '');
  // A refused Recycle Bin is gone, never dimmed; its reason is on the result line.
  const busyTrash = at(row({ stateKey: 'pc', state: 'On this PC only' }), { why: { 'addsound.trash': 'Wait until the current job on the Orba finishes.' } });
  assert.equal(busyTrash.spots.ans0, null);
  assert.match(busyTrash.result, /Wait until the current job on the Orba finishes\./);
});

test('step 12: Help has 11 topics that wrap, and goes back to the place it was opened from', () => {
  const keys = M.HELP_TOPICS.map(t => t.key);
  for (const [i, k] of keys.entries()) {
    const sc = screenOf(SENDING({ V: { place: 'help', helpTopic: k } }));
    assert.equal(sc.kicker, `Help · ${i + 1} of 11`, k);
    assert.equal(sc.key, k === 'now' ? 'help' : `help-${k}`);
    assert.equal(sc.help, k);
    assert.equal(sc.focus, 'helpbox');
    assert.ok(sc.helpText.length > 20, k);
    const [prev, next] = sc.extras;
    assert.deepEqual([prev.args.key, next.args.key], [keys[(i + 10) % 11], keys[(i + 1) % 11]], k);
    assert.deepEqual([prev.slot, next.slot], ['helpPrev', 'helpNext']);
  }
  // From My sounds: Back and "Back to My sounds" go there; "What to do now" says My sounds' line.
  const from = (place, o = {}) => fx({ addSound: { mySounds: FIVE(), selected: ID, ...o }, V: { place: 'help', helpFrom: place } });
  let f = from('sounds'), sc = screenOf(f);
  assert.equal(bt(sc.main), 'wz:place|Back to My sounds');
  assert.deepEqual(sc.main.args, { place: 'sounds' });
  assert.deepEqual(sc.back.args, { place: 'sounds' });
  assert.equal(sc.result, '', 'nothing waits behind My sounds');
  // The line behind Help, its Enter sentence said as it is true on Help (Enter goes back first, G4).
  assert.equal(sc.helpText, `My sounds, page 1 of 2, 5 sounds. On your Orba now: Drum not read yet · Bass Epic · Chord not read yet · Lead not read yet. ${E.MINE_NOTICE} Press Enter to go back, then press Enter again to add a sound.`);
  assert.equal(M.helpText('now', f.s, f.V, f.env), sc.helpText);
  f = from('sound'); sc = screenOf(f);
  assert.equal(sc.main.label, 'Back to Bass1');
  assert.deepEqual(sc.back.args, { place: 'sound' });
  // A job that covers the place: Help says it waits; Back still goes to the place (the job covers it there).
  sc = screenOf(from('sounds', { job: { phase: 'sending', kind: 'install', current: { id: ID, title: 'Bass1' }, progress } }));
  assert.equal(sc.main.label, 'Back to Sending Bass1 to your Orba');
  assert.deepEqual(sc.main.args, { place: 'sounds' });
  assert.equal(sc.result, 'Waiting for you: Sending Bass1 to your Orba. Press Back to see it.');
  // No place, or one Help cannot go back to: the flow.
  for (const p of [undefined, 'help', 'nowhere']) assert.deepEqual(screenOf(from(p)).back.args, { place: 'flow' }, String(p));
  // The view opens Help from My sounds by default (V.helpFrom 'sounds', below).
  // On the simulated Orba "Simulated Orba." is said once: by Help's own line, not again by the topic text.
  const mock = SENDING({ V: { place: 'help' }, env: { flags: { mock: true } } });
  const ms = screenOf(mock);
  assert.ok(ms.helpText.startsWith('New sound 3 of 4. Put Bass1 on your Orba.'), ms.helpText);
  assert.equal(M.where(ms, mock.s, mock.env).split('Simulated Orba.').length - 1, 1);
  assert.ok(M.where(ms, mock.s, mock.env).startsWith('Simulated Orba. Help, 1 of 11: What to do now. New sound 3 of 4.'));
  // P1: Help has only its paging, from anywhere; the engine has no "Start the setup again".
  assert.equal(screenOf(from('sounds')).extras.length, 2);
  assert.equal(ms.extras.length, 2);
  assert.doesNotMatch(ENGINE_SRC(), /function rungReset\(|'addsound\.rungReset'/);
  // What sound to pick: the range in plain words, also when it is not known.
  // R2: the engine's notes and Hz for the draft's part (before a part is chosen: any part's, F#0 to F6).
  const pick = (rt, hz) => M.helpText('pick', {}, {}, { rangeText: rt, rangeHz: hz });
  assert.match(pick('F#0 to F#3', 'about 23 to 180 Hz'), /The note must be from F#0 to F#3 \(about 23 to 180 Hz\)\./);
  assert.match(pick(() => 'F#0 to F6', () => 'about 23 to 1440 Hz'), /The note must be from F#0 to F6 \(about 23 to 1440 Hz\)\./);
  assert.match(pick('F#0 to F6'), /The note must be from F#0 to F6\. /, 'no Hz known: the notes alone');
  for (const rt of ['', 'the low Bass notes', undefined]) {
    assert.match(pick(rt), /The note must be from about 23 to 1440 Hz\. For a Bass sound, up to about 180 Hz\./, String(rt));
    assert.doesNotMatch(pick(rt), /from the low|between/);
  }
  assert.match(pick('F#0 to F6'), /Each sound is made for one part: Bass, Lead or Chord\./);
  assert.doesNotMatch(pick('F#0 to F6'), /low note|like a bass note/, 'part-neutral');
});

test('step 12 (view): Help remembers where it was opened; a row opens only when chosen; the Recycle Bin goes back to the list; shots', () => {
  const view = VIEW_SRC();
  assert.match(view, /if \(V\.place !== 'help'\) V\.helpFrom = V\.place;\n\s+V\.place = 'help'; V\.helpTopic = a\.topic \|\| null; break;/);
  // P2: the default place is My sounds (SPEC 3.1), and Help opened with no place goes back there.
  assert.match(view, /V \|\|= \{ place: 'sounds', [^}]*helpTopic: null, helpFrom: 'sounds', mineMainSeen: false \};/);
  assert.match(view, /Object\.assign\(V, \{ filter: lastFilter, .*libLoad: null, libError: null \}\);/);
  // C4: Main pressed on My sounds once ends the notice, for good (settings.mineMainSeen).
  assert.match(view, /case 'addSound':\n\s+if \(!V\.mineMainSeen\) \{ V\.mineMainSeen = true; try \{ ctx\.settings\?\.save\?\.\(\{ mineMainSeen: 1 \}\); \}/);
  assert.match(view, /mineMainSeen: !!ctx\.settings\?\.get\?\.\(\)\?\.mineMainSeen,/);
  assert.match(view, /await run\('addsound\.select', \{ id: a\.id \}\); if \(A\(\)\.selected === a\.id\) V\.place = 'sound'; break;/);
  assert.match(view, /if \(trashed && V\.place === 'sound' && !\(A\(\)\.mySounds \|\| \[\]\)\.some\(r => r\.id === trashed\)\) \{\n\s+const said = store\.get\(\)\.status;\n\s+V\.place = 'sounds';/);
  // ...and the engine's "Moved X to the Recycle Bin." stays the line (the list's name does not replace it).
  assert.match(view, /paint\(\);\n\s+if \(said\?\.text\) ui\.status\(said\.text, said\.level \|\| 'info'\);\n\s+return;/);
  // "Go back to the app" still goes to the flow (a row read of the list ends first when the flow is not the list).
  assert.match(view, /backTarget = eng\?\.takeFocusTarget\?\.\(\) \?\? null;\n\s+endReadFor\('flow'\);\n\s+V\.place = 'flow';/);
  // The shots of the places, and the hook's check of Help's ans0 rectangle.
  assert.deepEqual(VIEW.SHOTS.sounds, ['add', 'sounds']);
  assert.deepEqual(VIEW.SHOTS.sound, ['add', 'sound']);
  // P2: Help on SEND opens at "What sound to pick" (6.1): the shot's screen is help-pick (P1's 'help' never matched).
  assert.deepEqual(VIEW.SHOTS.help, ['help', 'help-pick']);
  assert.equal(`help-${M.helpTopicFor({ id: 'send', key: 'send' })}`, VIEW.SHOTS.help[1]);
  assert.deepEqual(VIEW.SHOTS['help-update'], ['help', 'help-update']);
  for (const n of ['help-restart', 'help-answer']) assert.equal(VIEW.SHOTS[n], undefined, `${n}: a setup shot, gone (4.9)`);
  assert.doesNotMatch(view, /help-answer|'setup'/);
  assert.match(view, /helpOverAns0\.length && `Help has \$\{helpOverAns0\.join\(', '\)\} in the ans0 rectangle`/);
});

// ---- step 13: the gates and the rest (CHECKLIST, ORBAWAIT, FINISH, DONE*) ---------------------------------
const ENGINE_IDS = () => new Set([...ENGINE_SRC().matchAll(/def\(\{ id: '(addsound\.\w+)'/g)].map(m => m[1]));

test('step 13: ORBAWAIT with no Main gives the automatic focus to the frame (Enter says where), never to Alt or Back', () => {
  // SEND's "Hear it on this PC" stays Alt on a gate with no Main, but is never focused by itself.
  const stock = screenOf(pickCase('orbawait-usb'));
  assert.equal(stock.key, 'orbawait-usb');
  assert.equal(bt(stock.spots.alt), 'addsound.hear|Hear it on this PC');
  assert.equal(stock.focus, 'frame');
  assert.equal(stock.enter, 'where');
  // A gate over one sound keeps its Back, which is never the automatic focus either.
  const sound = screenOf(pickCase('sound, the Orba is unplugged'));
  assert.equal(bt(sound.spots.back), 'wz:place|Back');
  assert.equal(sound.focus, 'frame');
  // "Close Artiphon Connect" has a Main (Check again): the focus and Enter are on it.
  const connect = screenOf(pickCase('orbawait-connect'));
  assert.equal(connect.focus, 'main');
  assert.equal(connect.enter, 'main');
  // Every ORBAWAIT of the matrix: the frame without Main, Main with it.
  // A hidden Main (C1) counts as none: the frame.
  for (const { name, sc } of ALL()) if (sc.id === 'orbawait') assert.equal(sc.focus, sc.spots.main && !sc.spots.main.gone ? 'main' : 'frame', name);
  // "Go back to the app" (the close question's own choice to put the old Bass back) still goes to the spot
  // that holds that way back (§2.6, the R test); any other target on a gate with no Main: the frame.
  for (const t of ['addsound.send', 'addsound.putBack', null]) assert.equal(M.goBackSpot(stock, t), 'frame', String(t));
  // ORBAWAIT-orba has a Main (the listing): the focus, Enter and "Go back" to it are on it.
  const ob = screenOf(pickCase('orbawait-orba'));
  assert.equal(ob.focus, 'main');
  assert.equal(M.goBackSpot(ob, 'addsound.listOrba'), 'main');
});

test('step 13 (view): every view-only press of every screen does something; every engine press is an engine action', () => {
  const view = VIEW_SRC();
  const body = view.slice(view.indexOf('async function doWz(p)'), view.indexOf('// ---- ORBAWAIT-connect "Check again"'));
  assert.ok(body.length > 200, 'doWz found');
  const cases = new Set([...body.matchAll(/case '(\w+)':/g)].map(m => m[1]));
  const ids = ENGINE_IDS();
  // MINE's Back, All sounds, is the app's own action (app.js), as the nav's.
  const APP_IDS = new Set(['sounds.all']);
  const app = readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  for (const id of APP_IDS) assert.ok(app.includes(`def({ id: '${id}'`), id);
  const seen = new Set();
  for (const { name, sc } of ALL()) {
    for (const { b } of pressesOf(sc)) {
      if (b.wz) { assert.ok(cases.has(b.wz), `${name}: ${vn(b.label)} (${b.wz}) has no case in doWz`); seen.add(b.wz); }
      if (b.id) assert.ok(ids.has(b.id) || /^view\.\w+$/.test(b.id) || APP_IDS.has(b.id), `${name}: ${b.id}`);
    }
  }
  // The step 13 screens' own view presses are among them.
  for (const w of ['recheck', 'another', 'later', 'skipFinish', 'help', 'mine', 'addSound', 'openSound']) assert.ok(seen.has(w), w);
  // P1: the setup's own view presses have no case any more.
  for (const w of ['rescan', 'setupDone']) assert.ok(!cases.has(w), w);
});

test('step 13 (view): Check again (E5) reads once at a time and says a plain warning when nothing changed; Look again (E6) is gone with the setup', () => {
  const view = VIEW_SRC();
  assert.match(view, /case 'recheck': await checkAgain\(\); return;/);
  const check = view.slice(view.indexOf('async function checkAgain()'), view.indexOf("// ---- the confirm of the view's own"));
  assert.ok(check.length > 100, 'checkAgain found');
  assert.match(check, /if \(checking\) \{ ui\.status\(CHECKING_CONNECT\); return; \}/);
  assert.match(check, /await eng\?\.recheckConnect\?\.\(\);/);
  // Still open, or the check itself still did not work: its own words, never "still open" (F).
  assert.match(check, /if \(alive && cur\?\.key === 'orbawait-connect'\) ui\.status\(cur\.title === CONNECT_UNCHECKED_TITLE \? STILL_UNCHECKED : STILL_CONNECT, 'warn'\);/);
  // The words: plain, and none of the banned ones.
  for (const n of ['CHECKING_CONNECT', 'STILL_CONNECT', 'STILL_UNCHECKED', 'PRESS_BUSY']) {
    const t = new RegExp(`const ${n} = '([^']+)';`).exec(view)?.[1];
    assert.ok(t, n);
    assert.doesNotMatch(t, BANNED, n);
  }
  assert.equal(/const STILL_CONNECT = '([^']+)';/.exec(view)[1], 'Artiphon Connect is still open. Close it, then press Check again.');
  // 4.9: INCEPTION's "Look again" is gone (the view no longer looks for INCEPTION).
  assert.doesNotMatch(view, /lookAgain|LOOKING_INC|NO_RESCAN|STILL_NO_INC|case 'rescan'/);
});

test('step 13 (view), simple screens: the view has no tick confirm of its own (the engine\'s confirms ask the four things); SETUPDONE outlives the screen', () => {
  const view = VIEW_SRC();
  assert.doesNotMatch(view, /async function tick\(\)|p\.confirm === 'tick'|Are all four true/);
  // 4.9: the setup state of the view is gone (setupWalk, justUnlocked, setupSeen).
  assert.doesNotMatch(view, /setupSeen|justUnlocked|setupDone|setupWalk/);
});

test('P3 (P2 check C): the send press has one name everywhere: "Send {t} to my Orba…"; every text that names it names that button', () => {
  // One name: SEND's, SOUND's and FINISH's Main, the Connect sound's Main, and the next-step texts.
  assert.equal(E.sendLabel('Wob'), 'Send Wob to my Orba…');
  assert.equal(`${E.connectResumeName('Wob')}…`, E.sendLabel('Wob'), 'a Connect sound\'s send has the same words');
  assert.equal(E.RESUME_LABEL.pc, 'Send it to my Orba…');
  assert.equal(E.sendAgainNext('Try again in a moment.', 'Wob'), 'Press Send Wob to my Orba.');
  assert.equal(M.rowAction(row({ stateKey: 'pc' })).label, E.sendLabel('Bass1'));
  // P3 fixes 2, round 2 (N3): a found row's press is SOUND's Main, Check (F1); the helper never offers Send then.
  const foundAction = M.rowAction(row({ stateKey: 'pc', state: 'On this PC only', found: true }));
  assert.deepEqual(foundAction, { id: 'addsound.verify', label: E.verifyLabel('Bass1') });
  assert.equal(`${foundAction.id}|${foundAction.label}`, bt(screenOf(P2_SOUNDS.found()).spots.main), 'the same press as the found screen\'s Main');
  const sendPc = screenOf(CASES.find(c => c.name === 'send-pc').f());
  assert.equal(sendPc.spots.main.label, E.sendLabel('Bass1'));
  assert.equal(screenOf(P2_SOUNDS.pc()).spots.main.label, E.sendLabel('Bass1'));
  assert.equal(screenOf(P2_SOUNDS.connect()).spots.main.label, E.sendLabel('Boomy'));
  // Every user text of every screen: a send press is always "Send … to my Orba", and the one a text tells you
  // to press is a button shown on that screen or the sound's own Main (SOUND's "Send {t} to my Orba…").
  // A send that sent nothing: its next step names the sound's own Main (sendAgainNext).
  const sentNothing = soundAt(row({ stateKey: 'pc', state: 'On this PC only' }), { addSound: { job: { phase: 'idle', kind: 'install', progress: null, current: { id: ID, title: 'Bass1' }, stopRequested: false,
    error: { text: 'Artiphon Connect is open. Nothing was sent.', next: E.sendAgainNext('Close it, then try again.', 'Bass1') } } } });
  assert.equal(screenOf(sentNothing).result, 'Artiphon Connect is open. Nothing was sent. Close it, then press Send Bass1 to my Orba.');
  const fixtures = [...ALL().map(x => ({ name: x.name, f: x.f })), ...Object.entries(P2_SOUNDS).map(([name, mk]) => ({ name, f: mk() })), { name: 'sent nothing', f: sentNothing }];
  let named = 0;
  for (const { name, f } of fixtures) {
    const sc = screenOf(f);
    const labels = new Set(pressesOf(sc).map(({ b }) => vn(b.label).replace(/…$/, '')));
    const titles = (f.s.addSound.mySounds || []).map(r => r.title);
    for (const t of textsOf(sc, f)) {
      assert.doesNotMatch(t, /\bSend (?:it|[A-Z][\w ]*?) to the Orba\b/, `${name}: ${t}`);
      assert.doesNotMatch(t, /Finish putting/, `${name}: ${t}`);
      for (const m of t.matchAll(/[Pp]ress (Send ([\w ]+?) to my Orba)/g)) {
        named++;
        assert.ok(labels.has(m[1]) || titles.includes(m[2]), `${name}: "${m[0]}" names no button (${[...labels].join(' | ')})`);
      }
    }
  }
  assert.ok(named > 0, 'some screen names the send press');
  // The sources: no other spelling of the send press is left.
  for (const p of ['../src/renderer/engines/addsound.js', '../src/renderer/views/mysounds-model.js', '../src/renderer/views/mysounds.js']) {
    const src = readFileSync(new URL(p, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /Send \$\{[^}]+\} to the Orba/, p);
    assert.doesNotMatch(src, /Finish putting it on the Orba/, p);
  }
});

test('step 13: the gate screens and the rest say only plain words, keep the report spot where the cards say, and name real buttons', () => {
  const ids = ['orbawait', 'finish', 'donekept', 'doneback', 'soundfailed'];
  const seen = new Set();
  for (const { name, sc, f } of ALL()) {
    if (!ids.includes(sc.id)) continue;
    seen.add(sc.id);
    for (const t of textsOf(sc, f)) assert.doesNotMatch(t, BANNED, `${name}: ${t}`);
    assert.equal(!!sc.report, !['donekept', 'doneback'].includes(sc.id), `${name}: report`);
    // A "press X" in the screen's own words names a button that is on the screen.
    const labels = pressesOf(sc).map(({ b }) => vn(b.label));
    for (const m of `${sc.text} ${sc.result}`.matchAll(/press ([A-Z][^.,:]*)/g)) {
      const said = m[1].trim();
      assert.ok(labels.some(l => l === said || l.startsWith(`${said}`)), `${name}: "press ${said}" names no button (${labels.join(' | ')})`);
    }
  }
  assert.deepEqual([...seen].sort(), [...ids].sort());
});

test('step 13: the last shots have recipes (the unplugged Orba, the name screen, a stop on its way, the listing)', () => {
  assert.deepEqual(VIEW.SHOTS['orbawait-usb'], ['gates', 'orbawait-usb']);
  assert.deepEqual(VIEW.SHOTS['orbawait-orba'], ['gates', 'orbawait-orba']);
  assert.deepEqual(VIEW.SHOTS['run-list'], ['gates', 'run-list']);
  assert.deepEqual(VIEW.SHOTS.edit, ['add', 'edit']);
  assert.deepEqual(VIEW.SHOTS['run-stopping'], ['add', 'run-stopping']);
  // Every shot of P1 (SPEC 9) and the rest of the table has a recipe.
  for (const n of ['orbawait-usb', 'orbawait-orba', 'list-confirm', 'run-list', 'files', 'files-documents', 'files-error', 'files-empty', 'edit', 'send', 'send-confirm', 'run-send', 'run-stopping',
    'deep-confirm', 'run-load', 'decide-wait', 'decide', 'donekept', 'doneback', 'stop-wait', 'stop-check', 'finish', 'sounds', 'sound', 'help', 'help-update']) {
    assert.ok(VIEW.SHOTS[n], n);
  }
  const view = VIEW_SRC();
  // The job screens: only the simulated Orba's answer delay changes (never a state of the store); the hook
  // runs only on the simulated Orba (the shot hook test).
  assert.match(view, /const slow = ms => \{\n\s+const t = ctx\.device\?\.t;\n\s+if \(!t\?\.fopts\) \{[^\n]*\}\n\s+t\.fopts\.latencyMs = ms;/);
  assert.match(view, /if \(to === 'orbawait-usb'\) \{[\s\S]{0,300}t\.emit\('disconnected'\);/);
  // The gates walk needs --mock-gates; the listing's shots need --mock-orba=new (said in the log).
  assert.match(view, /if \(!ctx\.flags\?\.mockGates\) \{ log\(`\$\{want\.name\} needs --mock-gates/);
  assert.match(view, /if \(ctx\.flags\?\.mockOrba !== 'new' && ctx\.flags\?\.mockOrba !== 'changed'\) log\(/);
  assert.doesNotMatch(view, /mockRungs/);
});

// ---- final pass: G1 to G7 and the reviewers' findings ---------------------------------------------------
test('final G1: an answer refused for a reason that is not a wait is gone, and the line says why; the timed ones are hidden in place (C1)', () => {
  // DECIDE during its wait with the Orba unplugged: Keep is hidden in place (timed), Put back is gone, and the line says both.
  const dw = fx({ device: { status: 'disconnected', state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL({ at: NOW - 1000 }), backWay: 'putBack' } });
  const d = screenOf(dw);
  assert.equal(d.key, 'decide-wait');
  assert.equal(d.spots.ans0, null);
  assert.equal(d.spots.ans1.why, 'Try the sound first. Keep shows in 2 seconds.');
  assert.equal(d.spots.ans1.timed, true);
  assert.equal(d.spots.ans1.gone, true);
  const backWhy = dw.env.whyNot('addsound.putBack');
  assert.ok(backWhy);
  assert.equal(d.result, `Try the sound first. Keep shows in 2 seconds. ${backWhy}`);
  // Keep refused for another reason (not the wait): gone too, the line says why.
  const k = screenOf(fx({ device: { state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL(), backWay: 'putBack' },
    why: { 'addsound.keep': 'Bass1 is not your Bass sound now.' } }));
  assert.equal(k.spots.ans1, null);
  assert.match(k.result, /Bass1 is not your Bass sound now\.$/);
  // A library load running: both answers wait in place (timed), with its line.
  const busy = screenOf(fx({ device: { state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL(), backWay: 'putBack' }, V: { libLoad: 'addsound.putBack' } }));
  assert.equal(busy.spots.ans0.timed, true);
  assert.equal(busy.spots.ans1.timed, true);
  assert.equal(busy.result, 'Putting Epic back… The buttons come back when it is done.');
  // Every screen of the matrix: an answer kept with a reason is a timed one, and hidden.
  for (const { name, sc } of ALL()) for (const n of M.ANSWER_SPOTS) if (sc.spots[n]?.why) { assert.equal(sc.spots[n].timed, true, `${name}: ${n}`); assert.equal(sc.spots[n].gone, true, `${name}: ${n}`); }
});

test('final G2: a button that becomes pressable without a screen change gets its own 700 ms guard; Help paging never', () => {
  assert.equal(VIEW.becamePressable(false, true, 5000), 5000, 'off -> on: guarded from now');
  assert.equal(VIEW.becamePressable(true, true, 5000, 100), 100, 'on -> on: unchanged');
  assert.equal(VIEW.becamePressable(undefined, true, 5000, 100), 100, 'first paint: the screen change covers it');
  assert.equal(VIEW.becamePressable(false, false, 5000, 100), 100);
  const view = VIEW_SRC();
  assert.match(view, /const guardAt = b => Math\.max\(armedAt, becameAt\.get\(b\) \?\? -1e9\);/);
  assert.match(view, /const at = guardAt\(b\);\n\s+const t = performance\.now\(\);\n\s+if \(t < at \+ SCREEN_ARM_MS\) return true;\n\s+return !!e && e\.type === 'click' && e\.detail > 0 && lastDown\.el === b && lastDown\.t < at;/);
  // C1: a frame button is pressable when it is shown (no frame button has aria-disabled any more).
  assert.match(view, /for \(const n of ARMED_NODES\) \{\n\s+const now = !isGone\(n\);/);
  // Help's Previous / Next topic are not armed nodes, so paging is never dropped. Open the folder is one (it
  // shows on My sounds, where a tile sat a moment before).
  assert.match(view, /const ARMED_NODES = \[\.\.\.ARMED_SPOTS\.map\(n => spot\[n\]\), \.\.\.cells, \.\.\.EXTRA_SLOTS\.filter\(n => !UNARMED\.has\(n\)\)\.map\(n => extra\[n\]\), folderBtn\];/);
  assert.match(view, /\|\| b === input \|\| b === folderBtn\);/);
  // The focus moved onto another button when one hid (Note higher after the lowest note): guarded, and said.
  assert.match(view, /if \(had && to !== frame && armedNode\(to\)\) \{\n\s+becameAt\.set\(to, performance\.now\(\)\);/);
  assert.match(view, /'Lowest note reached\. The focus is on Note higher\.'/);
});

test('final G3: no bar spot opens the screen already shown or does what Back does there', () => {
  for (const { name, sc } of ALL()) {
    if (sc.id === 'sounds') assert.equal(sc.spots.sounds, null, name);
    if (sc.id === 'help') assert.equal(sc.spots.help, null, name);
    if (sc.spots.back?.args?.place === 'sounds') assert.equal(sc.spots.sounds, null, name);
    assert.notEqual(vn(sc.kicker), vn(sc.title), `${name}: kicker and title`);
  }
  // Help opened from My sounds: Back goes there, so My sounds is gone; from the flow it stays.
  const fromSounds = screenOf(fx({ addSound: { mySounds: [row()] }, V: { place: 'help', helpFrom: 'sounds' } }));
  assert.equal(fromSounds.spots.sounds, null);
  assert.equal(bt(screenOf(fx({ addSound: { mySounds: [row()] }, V: { place: 'help' } })).spots.sounds), 'wz:place|My sounds');
});

test('final G4: plain words: sound files, never samples; minutes; Help says Enter as it is on Help; nothing twice', () => {
  for (const { name, sc, f } of ALL()) {
    for (const t of [sc.title, sc.text, sc.result, sc.facts, sc.helpText || '', M.where(sc, f.s, f.env)]) assert.doesNotMatch(t, /\bsamples?\b/i, `${name}: ${t}`);
  }
  for (const t of M.HELP_TOPICS) assert.doesNotMatch(t.text({ s: SENDING().s, env: {}, behind: null }), /\bsamples?\b/i, t.key);
  // Help's "What to do now": the screen behind's Enter sentence is true on Help.
  const h = SENDING({ V: { place: 'help' } });
  assert.match(screenOf(h).helpText, /Press Enter to go back, then press Enter again for Put Bass1 on my Orba\. Or press Hear it on this PC\.$/);
  assert.equal(M.onHelp('A. Press Enter to use it. Or press Next page.'), 'A. Press Enter to go back, then press Enter again to use it. Or press Next page.');
  // Help over DECIDE: "choose" is said once.
  const hd = pickCase('decide');
  const hdHelp = screenOf({ ...hd, V: { ...hd.V, place: 'help' } }).helpText;
  assert.equal(hdHelp.split(/choose/i).length - 1, 1, hdHelp);
  // A sentence that repeats the title is dropped (G4).
  assert.equal(M.dropSentence('Bass1 is your Bass now. Play a few notes to try it.', 'Bass1 is your Bass now'), 'Play a few notes to try it.');
  // The dead panel helpers are gone.
  assert.ok(!('rungLoadText' in M) && !('firstText' in M));
  assert.equal(M.durText(720), '12 min');
  assert.equal(M.durText(1.44), '1.4 s');
});

test('final G5: a way back through the library that failed shows its error on DECIDE (bad), for that load only', () => {
  const base = { device: { state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL(), backWay: 'putBack' } };
  const msg = 'Orba 2 Bass: this sound is not on the Orba.';
  const sc = screenOf(fx({ ...base, V: { libError: { at: LOAD_LL().at, text: msg } } }));
  assert.equal(sc.key, 'decide');
  assert.equal(sc.result, msg);
  assert.equal(sc.resultCls, 'bad');
  // Another load (its own ll.at): not this one's error.
  assert.equal(screenOf(fx({ ...base, V: { libError: { at: 1, text: msg } } })).result, 'If you close the app before you decide, it asks first.');
  const view = VIEW_SRC();
  assert.match(view, /const backLl = lp === 'addsound\.putBack' \|\| lp === 'addsound\.stockNow' \? A\(\)\.lastLoad : null;/);
  assert.match(view, /st\.level === 'error' && st\.text && ll && ll\.at === backLl\.at[^\n]*V\.libError = \{ at: ll\.at, text: st\.text \};/);
});

test('final G6: on one sound a refused Alt or extra is gone, never dimmed (the recheck fix already did it)', () => {
  const sc = screenOf(fx({ addSound: { mySounds: [row()], selected: ID }, V: { place: 'sound' }, why: { 'addsound.hearRow': 'Wait.', 'addsound.verify': 'Connect your Orba with USB first.', 'addsound.trash': 'Wait.' } }));
  assert.equal(sc.key, 'sound');
  assert.equal(sc.spots.alt, null);
  assert.equal(sc.alt, null);
  assert.equal(sc.extras.length, 0);
});

test('final G7 and the cut-text findings: the shots orbawait-connect, files-long and sounds-empty', () => {
  assert.deepEqual(VIEW.SHOTS['orbawait-connect'], ['gates', 'orbawait-connect'], 'the checklist gates only with --mock-gates');
  assert.equal(VIEW.SHOTS['s1-noinc'], undefined, 'a setup shot, gone (4.9)');
  assert.deepEqual(VIEW.SHOTS['files-long'], ['files', 'files', false, 'documents']);
  assert.deepEqual(VIEW.SHOTS['sounds-empty'], ['mine', 'sounds-empty'], 'P2: My sounds is reached by the mine walk');
  const view = VIEW_SRC();
  // sounds-empty: only the store of this window (simulated); nothing on disk. The view no longer knows INCEPTION.
  assert.match(view, /store\.set\(\{ library: \{ \.\.\.lib, presets: \(lib\.presets \|\| \[\]\)\.filter\(x => x\?\.source !== 'user'\) \} \}\);/);
  assert.doesNotMatch(view, /INCEPTION/);
  assert.match(view, /if \(!ctx\.flags\?\.mockConnectOpen\) log\('orbawait-connect needs --mock-connect-open'\);/);
  // While Add sound is up the header's status line holds two lines (a result said only there is read in full).
  assert.match(view, /body:has\(\.as\) #statusLine \{[^}]*-webkit-line-clamp: 2;/);
});

test('final F: a slow row read is used only when nothing else was chosen meanwhile; a second press waits for the first', () => {
  const ok = { alive: true, reading: 't1', token: 't1', seq: 3, mySeq: 3, draftAtPress: 'A', draftNow: 'A' };
  assert.equal(VIEW.readStillWanted(ok), true);
  assert.equal(VIEW.readStillWanted({ ...ok, alive: false }), false, 'left Add sound (a remount)');
  assert.equal(VIEW.readStillWanted({ ...ok, reading: null }), false, 'a filter or another place cleared it');
  assert.equal(VIEW.readStillWanted({ ...ok, seq: 4 }), false, 'a newer read or drop');
  assert.equal(VIEW.readStillWanted({ ...ok, draftNow: 'B' }), false, 'a drop gave B meanwhile: B stays');
  const view = VIEW_SRC();
  // D8 (SPEC 4.4): no "Other file…" and no Windows file picker; a row read and a drop each start a newer read.
  assert.doesNotMatch(view, /addsound\.pick|openAudio|pickAudio/);
  assert.equal((view.match(/const mySeq = \+\+readSeq, draftAtPress = A\(\)\.draft;/g) || []).length, 2);
  assert.match(view, /if \(!wanted\(\)\) \{ dropRead\(\); return; \}\n\s+\/\/ The user went on/);
  assert.match(view, /const dropRead = \(\) => \{ if \(alive && V\.reading === token && readSeq === mySeq\) \{ V\.reading = null; paint\(\); \} \};/, 'never stuck on "Reading…"');
  assert.match(view, /if \(d\.phase === 'ready'\) \{ if \(V\.place === 'files' \|\| V\.place === 'flow'\) V\.place = 'flow';/);
  assert.match(view, /if \(!alive \|\| readSeq !== mySeq \|\| A\(\)\.draft !== draftAtPress\) return;/, 'the drop handler too');
  // A second press of the screen's own spots while the first still runs (reads before its confirm).
  assert.match(view, /if \(pressWaits\(\{ pressing, armed: armedNode\(b\), id: p\.id \}\)\) \{ ui\.status\(PRESS_BUSY, 'warn'\); return; \}/);
  assert.match(view, /const holds = HOLDS_PRESSES\.has\(p\.id\);\n\s+if \(holds\) pressing = true;\n\s+try \{\n\s+for \(const step of pressPlan/);
  assert.match(view, /\} finally \{\n\s+if \(holds\) pressing = false;/);
  assert.equal((view.match(/pressing = (true|false);/g) || []).length, 2, 'only a holding press sets it');
});

test('recheck: hearing on this PC never makes the screen wait, and Stop hearing runs while it plays', () => {
  // Every press that opens a confirm or changes the Orba holds the screen's own spots while it runs.
  for (const id of [...M.CONFIRMED_IDS, ...M.OWN_CONFIRM_IDS, 'addsound.stockNow', 'addsound.putBack', 'addsound.verify', 'addsound.trash', 'addsound.report']) {
    assert.ok(VIEW.HOLDS_PRESSES.has(id), id);
  }
  // 4.3: the listing holds the presses while its run goes; no setup press is left in the set.
  assert.ok(VIEW.HOLDS_PRESSES.has('addsound.listOrba'));
  for (const id of VIEW.HOLDS_PRESSES) assert.doesNotMatch(id, /rung/, id);
  // Hearing runs as long as the sound plays (up to about 5 s): it holds nothing, nor do the edit presses.
  for (const id of ['addsound.hear', 'addsound.hearRow', 'addsound.hearStop', 'addsound.lower', 'addsound.higher', 'addsound.detected', 'addsound.setName', 'addsound.say']) {
    assert.ok(!VIEW.HOLDS_PRESSES.has(id), id);
  }
  // During a hear: the Alt is Stop hearing, and a press on it runs addsound.hearStop (nothing holds the spots).
  const sc = screenOf(fx({ addSound: { draft: READY(), hearing: true }, V: { place: 'edit' } }));
  assert.equal(bt(sc.spots.alt), 'addsound.hearStop|Stop hearing');
  const pressing = VIEW.HOLDS_PRESSES.has('addsound.hear');
  assert.equal(pressing, false);
  assert.equal(VIEW.pressWaits({ pressing, armed: true, id: sc.spots.alt.id }), false);
  assert.deepEqual(M.pressPlan(sc.spots.alt, null).map(x => x.id), ['addsound.hearStop']);
  // Stop hearing runs even while a holding press runs.
  assert.equal(VIEW.pressWaits({ pressing: true, armed: true, id: 'addsound.hearStop' }), false);
  // While a holding press runs (a send's confirm and job, the listing): the screen's own engine presses wait
  // (a second confirm of the same step never opens), and a bar spot never waits.
  for (const id of ['addsound.send', 'addsound.load', 'addsound.putBack', 'addsound.listOrba']) assert.equal(VIEW.pressWaits({ pressing: true, armed: true, id }), true, id);
  assert.equal(VIEW.pressWaits({ pressing: true, armed: false, id: 'addsound.send' }), false, 'a bar spot (My sounds, Help) never waits');
  // Round 3: a view-only press never waits: Help opened over a send is left by its "Back to X", its Back or
  // Enter in its text box (all view-only), never only by waiting for the send or by Esc (which stops it).
  const overRun = screenOf(fx({ addSound: { draft: READY(), job: { phase: 'sending', kind: 'install', current: { id: ID, title: 'Bass1' }, progress } }, V: { place: 'help', helpFrom: 'flow' } }));
  assert.equal(overRun.id, 'help');
  assert.match(overRun.spots.main.label, /^Back to Sending Bass1 to your Orba$/);
  for (const b of [overRun.spots.main, overRun.spots.back]) {
    assert.equal(b.wz, 'place', b.label);
    assert.equal(VIEW.pressWaits({ pressing: true, armed: true, id: b.id }), false, b.label);
  }
  for (const b of [sc.spots.main, ...sc.extras.filter(x => x && x.kind !== 'input' && x.wz)]) assert.equal(VIEW.pressWaits({ pressing: true, armed: true, id: b.id }), false, `${b.label} (view-only)`);
  const view = VIEW_SRC();
  assert.match(view, /export const pressWaits = \(\{ pressing, armed, id \}\) => !!pressing && !!armed && !!id && id !== 'addsound\.hearStop';/);
});

test('final F: Put back that did not take is never DONEKEPT; the engine decides only when the Orba no longer reports the new sound', () => {
  // Put back recorded, but the Orba still reports Bass1: DONEBACK names the Bass it reports, never a Keep.
  const sc = screenOf(fx({ device: { state: { bassName: 'Bass1' } }, addSound: { draft: READY(), mySounds: [row({ stateKey: 'bass', state: 'Your Bass sound now' })], lastLoad: LOAD_LL({ decision: 'putBack' }) } }));
  assert.equal(sc.key, 'doneback');
  assert.equal(sc.title, 'Bass1 is your Bass now');
  assert.doesNotMatch(`${sc.title} ${sc.text}`, /starts with it next time/);
  const src = ENGINE_SRC();
  assert.doesNotMatch(src, /if \(done\) decide\('putBack'\);/);
  assert.equal(src.split('if (done) await settleLibraryBack(ll, ').length - 1, 2, 'Put back and Use the stock Bass now');
  // Lead and Chord sounds (R1): the line names the load's own part (Bass for a Bass load, as before).
  assert.match(src, /if \(!plays\(\)\) \{ decide\('putBack'\); return; \}\n\s+ui\.status\(`The Orba still reports \$\{ll\.title\} as its \$\{wordOf\(partOf\(ll\)\)\} sound\. \$\{what\} did not work\. Try again, or keep \$\{ll\.title\}\.`, 'error'\);/);
});

test('final F: SOUND re-arms when its row changes; EDIT opens on Done; Help\'s Enter; the empty folder and the arrow keys', () => {
  const view = VIEW_SRC();
  // A row change under one sound's screen is a new screen for the arm guard (armKey).
  const a = screenOf(fx({ addSound: { mySounds: [row(), row({ id: ID2, title: 'Deep' })], selected: ID }, V: { place: 'sound' } }));
  const b = screenOf(fx({ addSound: { mySounds: [row(), row({ id: ID2, title: 'Deep' })], selected: ID2 }, V: { place: 'sound' } }));
  assert.equal(a.key, b.key);
  assert.notEqual(a.armKey, b.armKey);
  assert.equal(M.focusStays(a, b), false, 'the focus goes to Main');
  // Esc in EDIT's box is Done (the clearBox case is gone from the view too).
  assert.doesNotMatch(view, /case 'clearBox'/);
  // The I hint is off the Where spot while the name box has the focus.
  assert.match(view, /if \(n === 'where'\) return document\.activeElement === input \? '' :/);
  // Enter in Help's text box presses Main ("Back to X").
  assert.match(view, /\(e\.target !== frame && e\.target !== helpBox && e\.target !== pbody && e\.target !== panel\)\) return;/);
  // The arrow keys onto a last page with fewer rows: a cell, never Main.
  assert.match(view, /const n = \[cells\[pendingCell\], cells\[tiles\?\.focusIdx \| 0\], \.\.\.\[\.\.\.cells\]\.reverse\(\)\]\.find\(x => x && !isGone\(x\)\);/);
  // The same screen in another state says no new title (a where line asked for during the wait is not cut).
  assert.match(view, /if \(changed && \(!focusStays\(prev, sc\) \|\| sc\.id === 'help'\)\) \{/);
  // Where am I? with the focus on another button names what Enter does there.
  assert.equal(VIEW.whereForFocus('Choose a sound. Documents, page 1 of 2, 6 files. X. Press Enter to use it. Or press Next page.', 'Documents'),
    'Choose a sound. Documents, page 1 of 2, 6 files. X. Or press Next page. Enter presses Documents.');
  assert.equal(VIEW.whereForFocus('Line.', ''), 'Line.');
});

test('final F: the words the reviewers found: battery on a load, Connect not checked, the same sentence once, RUN after Stop', () => {
  // ORBAWAIT-battery over USE (no stock Bass button there): never "Or use the stock Bass now."
  const lowUse = screenOf(fx({ device: { state: { battery: 40 } }, addSound: { draft: READY(), mySounds: [row()] }, why: { 'addsound.load': 'Charge the Orba to at least 50 % (now 40 %). Or use the stock Bass now.' } }));
  assert.equal(lowUse.key, 'orbawait-battery');
  assert.equal(bt(lowUse.spots.alt), 'wz:later|Do it later');
  assert.doesNotMatch(`${lowUse.text} ${lowUse.result} ${M.where(lowUse, {}, {})}`, /stock Bass/);
  // STOP's wait: the where line says "Wait 10 seconds" once.
  const sw = pickCase('stop-wait');
  const w = M.where(screenOf(sw), sw.s, sw.env);
  assert.equal(w.split(E.RECOVERY_TEXT.wait).length - 1, 1, w);
  assert.match(w, /Enter does nothing yet\.$/);
  // ORBAWAIT-control and SETUPNOTE restart: the title says "Close the app and start it again", the text not again.
  const ctl = screenOf(pickCase('orbawait-control, restart'));
  assert.equal(ctl.text.split(E.RESTART_TEXT).length - 1, 0, ctl.text);
  // RUN after Stop while the Orba rests (recover): the line on screen, never a time left from the bytes.
  const rec = { ...progress, phase: 'recover', text: 'Waiting 10 seconds for the Orba, then tidying up. Keep it plugged in.', valueText: '0 percent, about 6 minutes left' };
  const run = screenOf(fx({ addSound: { job: { phase: 'sending', kind: 'install', current: { id: ID, title: 'Bass1' }, progress: rec, stopRequested: true } } }));
  assert.equal(run.text, 'Stopping after this file.');
  assert.doesNotMatch(M.where(run, {}, {}), /minutes left/);
  assert.match(M.where(run, {}, {}), /Waiting 10 seconds for the Orba, then tidying up\. Keep it plugged in\./);
  // The fourth check holds for a send and a load alike: it never names a screen only a send has. Simple screens
  // (2026-12-07): no press waits for the tick (TICK_NEEDS is empty); the first confirm asks the four things.
  assert.equal(E.TICK_STATEMENTS[3], 'I will keep my hands off the cable while the app sends, loads or removes a sound.');
  assert.equal(E.TICK_NEEDS.rungLoad, undefined, 'the setup kinds are gone (4.5)');
  for (const k of ['send', 'resume', 'load', 'remove', 'verify', 'list', 'putBack']) assert.equal(E.TICK_NEEDS[k], false, k);
  for (const t of E.TICK_STATEMENTS) assert.doesNotMatch(t, /sending screen/);
  // The connect check that did not work: its own reason on the checklist and the way back.
  const unchecked = 'This app could not check whether Artiphon Connect is open. Close Connect if it is open, then try again.';
  assert.equal(E.connectWhy(unchecked), E.CONNECT_UNCHECKED_WHY);
  assert.equal(E.connectWhy('Artiphon Connect is open. Close it, then try again.'), E.CONNECT_OPEN_WHY);
  assert.equal(E.wayBackPreflight({ device: { status: 'ready', mode: 'control' }, addSound: {} }, { connectOpen: unchecked }), E.CONNECT_UNCHECKED_WHY);
});

// ---- round 3 -----------------------------------------------------------------------------------------
test('round 3 H2: a row whose problem will not go away (by its kind) is never Main; Main uses the next row with no known problem', () => {
  const memo = mockRow('documents', 'Voice memo'), long = mockRow('documents', 'Long recording');
  const TOO_LONG = { text: 'This file is too long (over 10 minutes). Cut it shorter first.', kind: 'tooLong' };
  // Long recording (row 1) was too long and has the focus: the mark and Main move to Voice memo (the next
  // row on the page, wrapping), and the where line says both the problem and what Enter does now.
  const f1 = fx({ V: { ...MOCK_V('documents'), focusIdx: 1, tried: { [M.fileKey(long)]: TOO_LONG } } });
  const sc = screenOf(f1);
  assert.equal(bt(sc.main), 'wz:useRow|Use Voice memo');
  assert.deepEqual(sc.main.args, { token: memo.token });
  assert.deepEqual(sc.list.cells.filter(Boolean).map(c => [c.label, !!c.current, !!c.focused, c.cls]), [['Voice memo', true, false, ''], ['Long recording', false, true, 'warn']]);
  assert.equal(sc.list.cells[1].sub, TOO_LONG.text, 'its problem stays on its row');
  assert.equal(sc.alt, null, 'D8: no Other file…');
  assert.match(M.where(sc, f1.s, f1.env), /Long recording, Documents › Audacity: This file is too long \(over 10 minutes\)\. Cut it shorter first\. Press Enter to use Voice memo, Documents › Sound Recordings\.$/);
  // Every kind the engine gives a file it read cannot be fixed by a retry; only a read problem can.
  for (const kind of ['empty', 'tooBig', 'tooLong', 'notAudio', 'sound', 'file']) {
    const s2 = screenOf(fx({ V: { ...MOCK_V('documents'), focusIdx: 1, tried: { [M.fileKey(long)]: { text: 'The words do not decide.', kind } } } }));
    assert.equal(s2.main.label, 'Use Voice memo', kind);
  }
  // The same words with the read kind (a busy or online-only file): "Try X again" stays.
  const s3 = screenOf(fx({ V: { ...MOCK_V('documents'), focusIdx: 1, tried: { [M.fileKey(long)]: { ...TOO_LONG, kind: 'read' } } } }));
  assert.equal(s3.main.label, 'Try Long recording again');
  assert.equal(s3.list.cells[1].current, true);
  assert.equal(M.canRetry({ text: 'x', kind: 'read' }), true);
  assert.equal(M.canRetry('This file could not be opened.'), false, 'a plain string has no known kind');
  assert.equal(M.triedText({ text: 'x', kind: 'read' }), 'x');
  assert.equal(M.triedText('y'), 'y');
  // A row with a known problem, even one a retry may fix, is never the row Main moves to. No row on the
  // page without a known problem: Main is Use a starter sound (D8, SPEC 4.4): starters can always be used.
  const both = { [M.fileKey(long)]: TOO_LONG, [M.fileKey(memo)]: { text: 'This file could not be opened.', kind: 'read' } };
  const f4 = fx({ V: { ...MOCK_V('documents'), focusIdx: 1, tried: both } });
  const s4 = screenOf(f4);
  assert.equal(bt(s4.main), 'wz:filter|Use a starter sound');
  assert.deepEqual(s4.main.args, { key: 'starter' });
  assert.equal(s4.alt, null);
  assert.equal(s4.spots.alt, null);
  assert.equal(s4.enter, 'main');
  assert.ok(s4.list.cells.filter(Boolean).every(c => !c.current), 'no row is marked: Main uses none');
  assert.match(M.where(s4, f4.s, f4.env), /Cut it shorter first\. No other file on this page can be used\. Press Enter to use a starter sound\.$/);
  // A longer list: the next page is named when there is one.
  const many = { key: 'downloads', files: someFiles(6) };
  const triedMany = Object.fromEntries(many.files.slice(0, 4).map(f => [M.fileKey(f), { text: 'This file is silent.', kind: 'sound' }]));
  const f5 = fx({ V: { filter: 'downloads', listing: { downloads: many }, tried: triedMany } });
  assert.match(M.where(screenOf(f5), f5.s, f5.env), /Press Enter to use a starter sound\. Or press Next page\.$/);
  // While a row is read, the mark is on it (Main waits for it), whatever the focus.
  const rd = screenOf(fx({ V: { ...MOCK_V('documents'), focusIdx: 1, reading: memo.token, tried: { [M.fileKey(long)]: TOO_LONG } } }));
  assert.equal(rd.list.cells[0].current, true);
  assert.equal(rd.main.why, 'Reading Voice memo…');
});

test('round 3 H2 (view): a row problem is recorded with its kind (a read error can be tried again; the engine kinds cannot)', () => {
  const view = VIEW_SRC();
  assert.match(view, /setTried\(k, \{ text: e\?\.message \|\| NO_FILE, kind: e\?\.kind \|\| 'read' \}\);/);
  assert.match(view, /setTried\(k, \{ text: d\.error \|\| 'This file could not be read as audio\.', kind: d\.errorKind \|\| 'file' \}\);/);
  // Where am I? with the focus on a row Main moved away from names that row (Enter there tries it).
  // Only on the file list is the marked cell Main's own (the line names it already); on My sounds and beside
  // a card (the open sound) Where am I? names the cell too.
  assert.match(view, /\(ae\.dataset\?\.cell == null \|\| \(!!cellAt && \(!cellAt\.current \|\| cur\?\.id !== 'files'\)\)\)/);
  const engine = ENGINE_SRC();
  for (const k of ["'empty'", "'tooBig'", "'tooLong'", "'notAudio'"]) assert.ok(engine.includes(`, ${k})`), k);
  assert.match(engine, /errorKind: problems\.length \? 'sound' : null/);
  assert.match(engine, /nameStem: '', error: null, errorKind: null \}\);/);
});

test('round 3 H1 (2026-12-08 tiles): a tile\'s name and line fit under its cover with room below, at both sizes', () => {
  const view = VIEW_SRC();
  // The text under the cover: 6 px of padding, the name (20 px line), 1 px, the line (17 px line), each on one line.
  assert.match(view, /\.wz \.as-ctext \{ flex: none; height: \$\{LAYOUT\.tileText\}px; box-sizing: border-box;[^}]*gap: 1px;[^}]*padding: 6px 8px 0;/);
  assert.match(view, /\.wz \.as-cell b, \.wz \.as-cell small \{ display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/);
  assert.match(view, /\.wz \.as-cell b \{ font: 600 15px\/20px var\(--font\);/);
  assert.match(view, /\.wz \.as-cell small \{ font: 400 13px\/17px var\(--font\);/);
  // The cover fills the tile above the text (tileText px high): a full tile (tileText px taller than wide) has a
  // square cover whatever the border (2 px, or the 4 px mark); the text takes 44 px, and 8 px stay below.
  assert.match(view, /\.wz \.as-cover \{[^}]*flex: 1 1 auto; min-height: 0;/);
  assert.doesNotMatch(view, /aspect-ratio/);
  const text = 6 + 20 + 1 + 17;
  assert.ok(M.LAYOUT.tileText - text >= 5, `${M.LAYOUT.tileText - text} px below`);
  for (const [W, H, winW] of [[1092, 656, 1360], [820, 484, 1088]]) {
    for (const c of M.frameLayout(W, H, winW).cells) assert.equal(c.h - c.w, M.LAYOUT.tileText, `${W}x${H}`);
  }
  // The shot report measures it: the room above and below every tile's text, and fails a tile that touches its border.
  assert.match(view, /log\('cell text room \(above\/below px\):'/);
  assert.match(view, /tight\.length && `row text touches its border: \$\{tight\.join\(', '\)\}`/);
});

test('round 3 F1: Enter on the file list picks Saw bass A1 (9 sound files, the test tone layout), never Deep sub E1 (10)', () => {
  assert.equal(STARTERS[0].id, 'saw');
  const sc = screenOf(fx());
  assert.equal(bt(sc.main), 'wz:useRow|Use Saw bass A1');
  assert.equal(sc.list.cells[0].label, 'Saw bass A1');
  assert.equal(sc.list.cells[0].current, true);
  // The shot walks use the same row (useStarter's default).
  assert.match(VIEW_SRC(), /const useStarter = async \(name = 'Saw bass A1', \{ part = 'bass' \} = \{\}\) =>/);
});

test('round 3 F3: "Put X back…" from DECIDE as a load job is shown under the kicker of DECIDE, titled Putting X back', () => {
  // The way back is one of the user's own (a Connect row): 'mine', a load job that RUN covers.
  const job = { phase: 'loading', kind: 'load', current: { id: CONNECT_ID, title: 'Boomy', putBack: true }, progress };
  const ll = LOAD_LL({ bassBefore: 'Boomy', backKind: 'mine', backRef: CONNECT_ID });
  const f = fx({ device: { state: { bassName: 'Bass1' } }, addSound: { draft: READY(), mySounds: [row({ stateKey: 'bass', state: 'Your Bass sound now' })], lastLoad: ll, job } });
  const sc = screenOf(f);
  assert.equal(sc.key, 'run-load');
  assert.equal(sc.kicker, 'New sound 4 of 4');
  assert.equal(sc.title, 'Putting Boomy back');
  assert.deepEqual(sc.steps.map(x => x.cls), ['done', 'done', 'done', 'now']);
  // A load started from My sounds (not this draft's): the kicker DECIDE has for it ("Try your new Bass").
  const other = screenOf(fx({ device: { state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'bass' })], lastLoad: ll, job } }));
  assert.equal(other.kicker, 'Try your new Bass');
  assert.equal(other.title, 'Putting Boomy back');
  // Any other load of a sound that is not the draft's is still "My sounds".
  const plain = screenOf(fx({ addSound: { draft: READY(), job: { ...job, current: { id: CONNECT_ID, title: 'Boomy' } } } }));
  assert.equal(plain.kicker, 'My sounds');
  assert.equal(plain.title, 'Loading Boomy on your Orba');
  const engine = ENGINE_SRC();
  assert.match(engine, /current: \{ id: row\.id, title, \.\.\.\(mode === 'putBack' \? \{ putBack: true \} : \{\}\) \}/);
});

test('round 3 F6: leaving the file list while a row is read drops that read (Back, My sounds); Help does not', () => {
  assert.equal(VIEW.placeEndsRead({ reading: 'tok', toScreen: 'send' }), true, 'Back to SEND of the earlier sound');
  assert.equal(VIEW.placeEndsRead({ reading: 'tok', toScreen: 'sounds' }), true, 'My sounds');
  assert.equal(VIEW.placeEndsRead({ reading: 'tok', toScreen: 'help' }), false);
  assert.equal(VIEW.placeEndsRead({ reading: 'tok', toScreen: 'files' }), false);
  assert.equal(VIEW.placeEndsRead({ reading: null, toScreen: 'send' }), false);
  assert.equal(VIEW.placeEndsRead({ reading: 'tok', toScreen: 'files' }), false, 'Help: Back to Choose a sound comes back to the list');
  // FILES' Back stays pressable while a row is read (only the rows and Main wait).
  const memo = mockRow('documents', 'Voice memo');
  const sc = screenOf(fx({ addSound: { draft: READY() }, V: { ...MOCK_V('documents'), place: 'files', reading: memo.token } }));
  assert.equal(sc.key, 'files-reading');
  assert.equal(sc.back?.why ?? null, null);
  assert.deepEqual(sc.back.args, { place: 'sounds' }, 'SPEC 4.4: Back goes to My sounds');
  const view = VIEW_SRC();
  assert.match(view, /case 'place':\n\s+endReadFor\(a\.place \|\| 'flow'\);\n\s+V\.place = a\.place \|\| 'flow';/);
  assert.match(view, /function endReadFor\(place\) \{\n\s+if \(V\.reading && placeEndsRead\(\{ reading: V\.reading, decoding: V\.decoding, toScreen: screenFor\(store\.get\(\), \{ \.\.\.V, place \}, env\(\)\)\.id \}\)\) \{ readSeq\+\+; V\.reading = null; \}/);
});

test('round 4 F6: a row read also ends on Help, then My sounds: the screen the user goes to decides, not the one left', () => {
  const memo = mockRow('documents', 'Voice memo');
  // An earlier ready draft: the list is the place 'files', and Help opened over it goes back there.
  const onList = { ...MOCK_V('documents'), reading: memo.token, helpFrom: 'files' };
  const dest = place => screenOf(fx({ addSound: { draft: READY() }, V: { ...onList, place } })).id;
  const help = screenOf(fx({ addSound: { draft: READY() }, V: { ...onList, place: 'help' } }));
  assert.equal(help.id, 'help');
  assert.deepEqual(help.main.args, { place: 'files' });
  assert.deepEqual(help.spots.sounds.args, { place: 'sounds' }, 'Help has My sounds');
  assert.equal(VIEW.placeEndsRead({ reading: memo.token, toScreen: dest('sounds') }), true, "Help's My sounds");
  assert.equal(VIEW.placeEndsRead({ reading: memo.token, toScreen: dest('flow') }), true, 'the earlier draft\'s screen');
  assert.equal(VIEW.placeEndsRead({ reading: memo.token, toScreen: dest('files') }), false, "Help's Back to Choose a sound");
  // No draft yet: the list is the flow itself, and Help's "Back to Choose a sound" (place flow) keeps the read.
  const first = screenOf(fx({ V: { ...MOCK_V('documents'), reading: memo.token, place: 'flow' } }));
  assert.equal(first.id, 'files');
  assert.equal(VIEW.placeEndsRead({ reading: memo.token, toScreen: first.id }), false);
  // "Go back to the app" (the close question) goes to the flow the same way.
  assert.match(VIEW_SRC(), /backTarget = eng\?\.takeFocusTarget\?\.\(\) \?\? null;\n\s+endReadFor\('flow'\);\n\s+V\.place = 'flow';/);
});

test('round 4: Where am I? with the focus off Main takes the Enter sentence out whole ("1.5 s", a dot in a name)', () => {
  const kick = mockRow('downloads', 'Kick loop');
  // H2 on Downloads: Kick loop has the focus and a problem a retry does not fix; Main uses Bass pluck A1.
  const f = fx({ V: { ...MOCK_V('downloads'), focusIdx: 1, tried: { [M.fileKey(kick)]: { text: 'No clear note was found in this sound.', kind: 'sound' } } } });
  const sc = screenOf(f);
  assert.equal(sc.main.label, 'Use Bass pluck A1');
  const line = M.where(sc, f.s, f.env);
  assert.equal(M.enterSentence(sc), 'Press Enter to use Bass pluck A1, Downloads, 1.5 s.');
  assert.ok(line.includes(M.enterSentence(sc)), line);
  const said = 'Choose a sound. Downloads, page 1 of 1, 2 files. Kick loop, Downloads, 4.0 s: No clear note was found in this sound.';
  assert.equal(VIEW.whereForFocus(line, 'Kick loop', M.enterSentence(sc)), `${said} Enter presses Kick loop.`);
  assert.equal(VIEW.whereForFocus(line, 'Downloads', M.enterSentence(sc)), `${said} Enter presses Downloads.`, 'a filter');
  // Found by its words when the screen does not name it: still whole.
  assert.equal(VIEW.whereForFocus(line, 'Kick loop'), `${said} Enter presses Kick loop.`);
  assert.doesNotMatch(VIEW.whereForFocus(line, 'Kick loop'), /\.5 s|Press Enter/);
  // A dot and a capital inside a name: the exact sentence comes out whole.
  assert.equal(VIEW.whereForFocus('Choose a sound. X. Press Enter to use St. Louis bass, Downloads, 2.0 s. Or press Next page.', 'Documents', 'Press Enter to use St. Louis bass, Downloads, 2.0 s.'),
    'Choose a sound. X. Or press Next page. Enter presses Documents.');
  // Help over that list says the list's line ("then press Enter again to use … 1.5 s."): no ".5 s" is left.
  const h = fx({ V: { ...f.V, place: 'help', helpFrom: 'flow', helpTopic: 'now' } });
  const hs = screenOf(h), hl = M.where(hs, h.s, h.env);
  assert.match(hl, /Press Enter to go back, then press Enter again to use Bass pluck A1, Downloads, 1\.5 s\./);
  // J7: Help names the Enter sentence of the screen under it, as Help says it.
  assert.equal(M.enterSentence(hs), 'Press Enter to go back, then press Enter again to use Bass pluck A1, Downloads, 1.5 s.');
  assert.ok(hl.includes(M.enterSentence(hs)), hl);
  assert.doesNotMatch(VIEW.whereForFocus(hl, 'Next topic', M.enterSentence(hs)), /\.5 s|Press Enter/);
  // Every screen's Enter sentence is the one its where line says.
  for (const c of CASES) {
    const x = c.f(), s2 = screenOf(x), e = M.enterSentence(s2);
    if (e) assert.ok(M.where(s2, x.s, x.env).includes(e), c.name);
  }
  // The view passes it.
  assert.match(VIEW_SRC(), /whereForFocus\(line, vn\([^)]*\), enterSentence\(sc\), '', mainSentence\(sc\)\)/);
});

test('round 3 F7: DECIDE and the status line never name "Check again" for a Connect check that did not run; ORBAWAIT-connect does', () => {
  assert.equal(E.CONNECT_UNCHECKED_WHY, 'This app could not check whether Artiphon Connect is open. Close Connect if it is open. The app checks again every 10 seconds.');
  assert.doesNotMatch(E.CONNECT_UNCHECKED_WHY, /Check again/);
  const f = pickCase('decide');
  const d = fx({ device: { state: { bassName: 'Bass1' } }, addSound: { ...f.s.addSound }, why: { 'addsound.putBack': E.CONNECT_UNCHECKED_WHY } });
  const sc = screenOf(d);
  assert.equal(sc.key, 'decide');
  assert.equal(sc.spots.ans0, null, 'the way back is gone (G1)');
  assert.equal(sc.result, E.CONNECT_UNCHECKED_WHY);
  for (const t of [sc.result, sc.escSay, M.where(sc, d.s, d.env)]) assert.doesNotMatch(t, /Check again/, t);
  assert.match(M.CONNECT_UNCHECKED_CARD, /then press Check again\./);
});

// ---- round 4 fixes (planner items J1 to J7 and the confirmed findings) -------------------------------
// Round 5: the J1, J6 and F11 checks read their numbers from the source they describe, never typed here.
/** The view's armedNode (it lives inside mount()), run on its own source line with the model's lists. */
function viewArmedNode() {
  const src = VIEW_SRC();
  assert.match(src, /const ARMED = new Set\(ARMED_SPOTS\);/);
  assert.match(src, /const UNARMED = new Set\(UNARMED_EXTRAS\);/);
  const body = src.match(/const armedNode = (b => [^\n]+);\n/)?.[1];
  const slots = src.match(/const EXTRA_SLOTS = (\[[^\]\n]*\]);/)?.[1];
  assert.ok(body && slots, 'armedNode and EXTRA_SLOTS are in the view');
  return new Function('ARMED', 'UNARMED', 'input', 'folderBtn', `const EXTRA_SLOTS = ${slots}; return ${body};`)(new Set(M.ARMED_SPOTS), new Set(M.UNARMED_EXTRAS), {}, {});
}
const spotNode = n => ({ dataset: { spot: n }, classList: { contains: () => false } });
/** The stylesheets index.html loads, in order (a later rule wins). */
const SHEETS = () => [...readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8').matchAll(/<link rel="stylesheet" href="\.\/([\w.-]+\.css)">/g)]
  .map(m => readFileSync(new URL(`../src/renderer/${m[1]}`, import.meta.url), 'utf8'));
/** The declarations of the rules whose selector is exactly sel, outside @media, over all sheets in order. */
function cssDecls(sheets, sel) {
  const out = {};
  for (const css of sheets) {
    const top = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
    for (const m of top.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (m[1].trim() !== sel) continue;
      for (const d of m[2].split(';')) { const i = d.indexOf(':'); if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim(); }
    }
  }
  return out;
}
/** --u at a window size, from the view's own rules (8 px, 10 px from 1300x830, 7 px below 1088x688). */
function viewU(W, H) {
  const view = VIEW_SRC();
  const base = Number(view.match(/\.as \{ --u: (\d+)px;/)?.[1]);
  const big = view.match(/@media \(min-width: (\d+)px\) and \(min-height: (\d+)px\) \{ \.as \{ --u: (\d+)px; \} \}/).slice(1).map(Number);
  const small = view.match(/@media \(max-width: (\d+)px\), \(max-height: (\d+)px\) \{ \.as \{ --u: (\d+)px; \} \}/).slice(1).map(Number);
  if (W <= small[0] || H <= small[1]) return small[2];
  return W >= big[0] && H >= big[1] ? big[2] : base;
}
/** A CSS length in the view's source: 0, Npx or ${u(n)}, in px at u. */
const viewLen = (t, u) => (t === '0' ? 0 : /^[\d.]+px$/.test(t) ? parseFloat(t) : Number(t.match(/^\$\{u\(([\d.]+)\)\}$/)?.[1]) * u);

test('round 4 J1: Esc on Help during a job leaves Help; the Stop spot stays on Help, pressable, without the Esc key', () => {
  const job = { phase: 'sending', kind: 'install', current: { title: 'Bass1' }, progress };
  const f = fx({ V: { place: 'help', helpTopic: 'now' }, addSound: { job } });
  const sc = screenOf(f);
  assert.equal(sc.id, 'help');
  assert.equal(M.escapeFor({ phase: 'sending', screen: sc }), 'back');
  assert.equal(sc.esc, 'back');
  assert.equal(bt(sc.spots.stop), 'addsound.stop|Stop after this file');
  assert.equal(sc.spots.stop.why, null, 'pressable from Help');
  // Stop is not an armed spot, so it never waits: armed as the view's own armedNode sets it for that spot.
  assert.ok(!M.ARMED_SPOTS.includes('stop'));
  const armedNode = viewArmedNode();
  assert.equal(armedNode(spotNode('stop')), false);
  assert.equal(VIEW.pressWaits({ pressing: true, armed: armedNode(spotNode('stop')), id: sc.spots.stop.id }), false, 'Stop never waits');
  // The same formula makes Main wait while a holding press runs (so the check above can fail).
  assert.equal(VIEW.pressWaits({ pressing: true, armed: armedNode(spotNode('main')), id: 'addsound.load' }), true);
  // The job's screen itself: Esc still stops the send there.
  const run = screenOf(fx({ addSound: { job } }));
  assert.equal(M.escapeFor({ phase: 'sending', screen: run }), 'stop');
  // A load, a check, a setup step under Help: Esc leaves Help too.
  for (const phase of ['loading', 'checking', 'saving']) assert.equal(M.escapeFor({ phase, screen: sc }), 'back', phase);
  // Help says how to stop from Help (never "press Esc"), and the keys topic says what Esc does on Help.
  assert.doesNotMatch(sc.helpText, /Press Esc/);
  assert.match(sc.helpText, /To stop after this file, press Stop after this file, above the big button\./);
  assert.equal(M.onHelp('Saving. Then it is sent; Esc stops it after the file it is on.'), 'Saving. Then it is sent; Stop after this file stops it after the file it is on.');
  assert.match(M.helpText('keys'), /On Help, Esc only closes Help\./);
  // The view shows the Esc key on Stop only where Esc stops.
  assert.match(VIEW_SRC(), /if \(n === 'stop'\) return p\.id === 'addsound\.stop' && !p\.why && sc\.id !== 'help' \? 'Esc' : '';/);
});

test('round 4 J2: a row the main process no longer lists gets Look again; type and size are lasting; busy and the like keep Try again', () => {
  const pluck = mockRow('downloads', 'Bass pluck A1'), kick = mockRow('downloads', 'Kick loop');
  const NL = { text: 'This file is no longer in the list. Press its folder again.', kind: 'notListed' };
  const f = fx({ V: { ...MOCK_V('downloads'), tried: { [M.fileKey(pluck)]: NL } } });
  const sc = screenOf(f);
  assert.equal(bt(sc.main), 'wz:relist|Look again');
  assert.deepEqual(sc.main.args, { key: 'downloads' });
  assert.equal(sc.list.cells[0].current, true, 'the mark stays on the row: a new listing may fix it');
  assert.equal(sc.list.cells[0].sub, NL.text);
  assert.equal(M.enterSentence(sc), 'Press Enter to look again in Downloads.');
  assert.match(M.where(sc, f.s, f.env), /: This file is no longer in the list\. Press its folder again\. Press Enter to look again in Downloads\.$/);
  assert.equal(screenOf(fx({ V: { ...MOCK_V('downloads'), tried: { [M.fileKey(pluck)]: { ...NL, kind: 'gone' } } } })).main.label, 'Look again');
  // Lasting kinds from the main process: the mark and Main move on, as for the engine's own kinds (H2).
  for (const kind of ['type', 'size']) {
    const s2 = screenOf(fx({ V: { ...MOCK_V('downloads'), tried: { [M.fileKey(pluck)]: { text: 'x', kind } } } }));
    assert.equal(s2.main.label, 'Use Kick loop', kind);
    assert.deepEqual(s2.main.args, { token: kick.token });
  }
  assert.equal(screenOf(fx({ V: { ...MOCK_V('downloads'), tried: { [M.fileKey(pluck)]: { text: 'x', kind: 'read' } } } })).main.label, 'Try Bass pluck A1 again');
  assert.deepEqual([M.needsRelist(NL), M.lastingProblem(NL), M.lastingProblem({ kind: 'size' }), M.lastingProblem({ kind: 'read' }), M.canRetry(NL)], [true, false, true, false, false]);
  const view = VIEW_SRC();
  // The new listing ends "no longer in the list" for its rows.
  assert.match(view, /const keep = Object\.entries\(V\.tried \|\| \{\}\)\.filter\(\(\[, t\]\) => !needsRelist\(t\)\);/);
  // The main process's refusal carries its code; the view keeps it as the row's kind.
  assert.match(view, /if \(r\?\.refused\) throw readError\(ipcMessage\(r\.refused\.text, NO_FILE\), READ_KINDS\.has\(r\.refused\.code\) \? r\.refused\.code : 'read'\);/);
});

test('round 4 J2 (view, in node): fileSource gives each read error its kind, from the main process\'s code, never from the words', async () => {
  const host = {
    openListedAudio: async token => {
      if (token === 'nl') return { refused: { code: 'notListed', text: 'This file is no longer in the list. Press its folder again.' } };
      if (token === 'big') return { refused: { code: 'size', text: 'This file is too big (over 64 MB).' } };
      if (token === 'odd') return { refused: { code: 'nope', text: 'This file is busy.' } };
      if (token === 'path') return { refused: { code: 'read', text: "EBUSY: open 'C:\\x\\a.wav'" } };
      throw new Error("Error invoking remote method 'audio:openListed': Error: This file could not be opened.");
    },
  };
  const real = VIEW.fileSource({ mock: false, host });
  const kindOf = async token => { try { await real.read({ token, name: 'x', ext: 'wav' }); return null; } catch (e) { return [e.kind, e.message]; } };
  assert.deepEqual(await kindOf('nl'), ['notListed', 'This file is no longer in the list. Press its folder again.']);
  assert.deepEqual(await kindOf('big'), ['size', 'This file is too big (over 64 MB).']);
  assert.deepEqual(await kindOf('odd'), ['read', 'This file is busy.'], 'an unknown code can be tried again');
  assert.deepEqual(await kindOf('path'), ['read', 'This file could not be opened.'], 'never a path');
  assert.deepEqual(await kindOf('thrown'), ['read', 'This file could not be opened.']);
  // The simulated list: a token it does not have is "no longer in the list"; a recipe's hold.fail gives one once.
  const hold = { fail: 'notListed' };
  const mock = VIEW.fileSource({ mock: true, hold });
  await assert.rejects(mock.read({ token: 'nope', name: 'x', ext: 'wav' }), e => e.kind === 'notListed');
  hold.fail = 'notListed';
  await assert.rejects(mock.read(mockRow('downloads', 'Bass pluck A1')), e => e.kind === 'notListed' && /no longer in the list/.test(e.message));
  assert.equal(hold.fail, null, 'used once');
  assert.equal((await mock.read(mockRow('downloads', 'Bass pluck A1'))).name, 'Bass pluck A1.wav');
});

test('round 4 J3: a row whose listed length is over the limit shows its problem up front and never gets the mark or Main', () => {
  const over = { token: 'o', name: 'Tape', where: 'Downloads', ext: 'wav', seconds: 601, size: 1000, mtimeMs: NOW };
  const fine = { token: 'f', name: 'Sub', where: 'Downloads', ext: 'wav', seconds: 2, size: 1000, mtimeMs: NOW - 1 };
  const f = fx({ V: { filter: 'downloads', listing: { downloads: { key: 'downloads', files: [fine, over] } }, focusIdx: 1 } });
  const sc = screenOf(f);
  const tape = sc.list.cells.find(c => c?.label === 'Tape');
  assert.equal(tape.sub, 'This file is too long (over 10 minutes). Cut it shorter first.');
  assert.equal(tape.cls, 'warn');
  assert.equal(tape.current, false, 'never the mark, also with the focus on it');
  assert.equal(bt(sc.main), 'wz:useRow|Use Sub');
  assert.deepEqual(M.listedProblem(over), { text: 'This file is too long (over 10 minutes). Cut it shorter first.', kind: 'tooLong' });
  assert.equal(M.listedProblem({ ...over, seconds: 600 }), null, '10 minutes is still allowed');
  assert.equal(M.listedProblem({ ...over, seconds: null }), null, 'a length not known is no problem yet');
  // Alone on the page: Main is Use a starter sound (D8), and no row is marked.
  const alone = screenOf(fx({ V: { filter: 'downloads', listing: { downloads: { key: 'downloads', files: [over] } } } }));
  assert.equal(bt(alone.main), 'wz:filter|Use a starter sound');
  assert.ok(!alone.list.cells[0].current);
  // The mock long recording is a compressed file: its length is found only when it is read (as in the real list).
  const long = mockRow('documents', 'Long recording');
  assert.deepEqual([long.ext, long.seconds], ['mp3', null]);
  assert.equal(M.listedProblem(long), null);
  // A press on a row whose problem no press can change is not read again: its problem is said.
  assert.match(VIEW_SRC(), /const known = V\.tried\?\.\[fileKey\(f\)\] \|\| listedProblem\(f\);\n\s+if \(lastingProblem\(known\)\) \{ ui\.status\(triedText\(known\) \|\| NO_FILE, 'warn'\); return; \}/);
});

test('round 4 J4, F1, F2: another filter drops a row read; a read the engine decodes already finishes; the focus follows Main after a lasting problem', () => {
  assert.equal(VIEW.filterEndsRead({ reading: 'tok' }), true);
  assert.equal(VIEW.filterEndsRead({ reading: null }), false);
  assert.equal(VIEW.filterEndsRead({ reading: 'tok', decoding: 'tok' }), false, 'F2: its bytes are with the engine');
  assert.equal(VIEW.placeEndsRead({ reading: 'tok', decoding: 'tok', toScreen: 'sounds' }), false, 'F2: My sounds while decoding');
  assert.equal(VIEW.placeEndsRead({ reading: 'tok', decoding: 'other', toScreen: 'sounds' }), true);
  const view = VIEW_SRC();
  assert.match(view, /case 'filter':\n\s+if \(!FILTERS\.some\(f => f\.key === a\.key\)\) return;\n\s+\/\/ J4[^\n]*\n\s+if \(filterEndsRead\(\{ reading: V\.reading, decoding: V\.decoding \}\)\) \{ readSeq\+\+; V\.reading = null; \}/);
  assert.match(view, /V\.decoding = token;\n\s+try \{ await run\('addsound\.drop', file\); \} finally \{ if \(V\.reading === token\) V\.reading = null; if \(V\.decoding === token\) V\.decoding = null; \}/);
  // F1: Main moved to another row (a problem a retry does not fix): Enter on the row would read it again, so
  // the focus goes to Main when it was on that row.
  assert.match(view, /const followMain = problem => \{ if \(!canRetry\(problem\) && at >= 0 && document\.activeElement === cells\[at\]\) focusName\('main'\); \};/);
  assert.equal((view.match(/followMain\(V\.tried\[k\]\)/g) || []).length, 2, 'after a read error and after the engine refused the bytes');
});

test('round 4 J6 (2026-12-08 tiles): the marked tile keeps at least 5 px under its text; the shot report fails it otherwise', () => {
  const view = VIEW_SRC();
  // The mark changes the border only (2 px to 4 px): the square cover shrinks with it, the text keeps its room.
  assert.match(view, /\.wz \.btn\.as-cell\[aria-current="true"\], [^{]*\{ border: 4px solid var\(--lit\); \}/);
  assert.ok(M.LAYOUT.tileText - (6 + 20 + 1 + 17) >= 5);
  // The shot report fails a marked tile under 5 px.
  assert.match(view, /const tightMarked = below \? \[\] : cellRoom\.filter\(c => c\.current && \(c\.above < 5 \|\| c\.below < 5\)\)\.map\(c => c\.name\);/);
  assert.match(view, /tightMarked\.length && `marked row text within 5 px of its border: \$\{tightMarked\.join\(', '\)\}`/);
  // Its shot: a row the main process no longer lists (the marked tile, Main Look again).
  assert.deepEqual(VIEW.SHOTS['files-notlisted'], ['files', 'files', false, 'downloads']);
});

test('round 4 J7: Help names the exact Enter sentence of the screen under it, so a dot in a name stays whole', () => {
  // H2: Kick has the focus and a problem a retry does not fix, so Main uses St. Louis bass (a dot and a capital in its name).
  const kick = { token: 'k', name: 'Kick', where: 'Downloads', ext: 'wav', seconds: 1, size: 1000, mtimeMs: NOW };
  const st = { token: 'st', name: 'St. Louis bass', where: 'Downloads', ext: 'wav', seconds: 2, size: 1000, mtimeMs: NOW - 1 };
  const V0 = { filter: 'downloads', listing: { downloads: { key: 'downloads', files: [kick, st] } }, tried: { [M.fileKey(kick)]: { text: 'No clear note was found in this sound.', kind: 'sound' } } };
  const list = screenOf(fx({ V: V0 }));
  assert.equal(M.enterSentence(list), 'Press Enter to use St. Louis bass, Downloads, 2.0 s.');
  const h = fx({ V: { ...V0, place: 'help', helpFrom: 'flow', helpTopic: 'now' } });
  const hs = screenOf(h), line = M.where(hs, h.s, h.env);
  assert.equal(M.enterSentence(hs), 'Press Enter to go back, then press Enter again to use St. Louis bass, Downloads, 2.0 s.');
  assert.ok(line.includes(M.enterSentence(hs)), line);
  const said = VIEW.whereForFocus(line, 'Next topic', M.enterSentence(hs));
  assert.doesNotMatch(said, /Louis|Press Enter/, said);
  assert.match(said, /No clear note was found in this sound\. Press Next topic for the next one\./);
  assert.match(said, /Enter presses Next topic\.$/);
  // The pattern alone would cut it at "St.": the exact sentence is what makes it whole.
  assert.match(VIEW.whereForFocus(line, 'Next topic'), /Louis bass/);
  // A topic other than "What to do now" names no Enter sentence.
  assert.equal(M.enterSentence(screenOf(fx({ V: { place: 'help', helpTopic: 'keys' } }))), '');
});

test('round 4 F6, F7, F8, F14: the screens say Close Connect, the not-answering Orba, a closed load, a stock Bass load', () => {
  // F6: Connect open while STOP says to check: closing Connect is the step now; the check comes next.
  const st = fx({ addSound: { latch: LATCH(), latchStopped: 'Sending Bass1 stopped early.' }, recovery: true, pf: { connectOpen: 'Artiphon Connect is open. Close it, then try again.' } });
  const stop = screenOf(st);
  assert.equal(stop.key, 'stop-connect');
  assert.equal(stop.title, 'Close Artiphon Connect');
  assert.deepEqual(stop.text.split('\n'), ['1. Done: Wait 10 seconds. Keep the Orba plugged in.', '2. Now: Close Artiphon Connect.', '3. Next: Press Check the Orba.']);
  assert.equal(bt(stop.main), 'addsound.check|Check the Orba');
  assert.equal(stop.main.why, null, 'pressable: the check says it again if Connect is still open');
  assert.equal(stop.escSay, M.CLOSE_CONNECT_STEP);
  assert.equal(screenOf(fx({ addSound: { latch: LATCH(), latchStopped: 'Sending Bass1 stopped early.' }, recovery: true })).key, 'stop-check', 'Connect closed: as before');
  // F7: plugged in but not answering: its own card, and STOP says the reason Main cannot run.
  const wait = screenOf(SENDING({ device: { status: 'error' } }));
  assert.equal(wait.key, 'orbawait-usb');
  assert.equal(wait.title, 'Plug the Orba in again');
  assert.equal(wait.text, `${E.NO_ANSWER_PLUGGED} This screen goes on by itself when the Orba answers.`);
  assert.equal(screenOf(SENDING({ device: { status: 'disconnected' } })).title, 'Plug in your Orba');
  const stopErr = screenOf(fx({ device: { status: 'error' }, addSound: { latch: LATCH(), latchStopped: 'Sending Bass1 stopped early.' }, recovery: true, why: { 'addsound.check': E.NO_ANSWER_PLUGGED } }));
  assert.equal(stopErr.main.why, E.NO_ANSWER_PLUGGED);
  assert.equal(stopErr.result, `Sending Bass1 stopped early: the Orba stopped answering. ${E.NO_ANSWER_PLUGGED}`);
  assert.equal(stopErr.main.gone, true);
  assert.match(M.where(stopErr, {}, {}), /plug it back in\. Enter does nothing yet\.$/);
  assert.equal(M.where(stopErr, {}, {}).split(E.NO_ANSWER_PLUGGED).length - 1, 1, 'the reason once');
  // F8: a load the app was closed in: DECIDE never says the Orba did not answer.
  const d = screenOf(fx({ device: { state: { bassName: 'Bass1' } }, addSound: { draft: READY(), mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL({ at: 0, restored: true, unclear: true, cut: true }), backWay: 'putBack' } }));
  assert.equal(d.result, 'The app was closed while it loaded. Try it, then decide.');
  assert.notEqual(d.result, E.LOAD_NO_ANSWER.text);
  // F14: DECIDE while the stock Bass loads: the line says so, and its presses wait with that reason.
  const ds = pickCase('decide-stock');
  const lib = screenOf({ ...ds, V: { ...ds.V, libLoad: 'addsound.stockNow' } });
  assert.equal(lib.key, 'decide-stock');
  assert.equal(lib.result, 'Loading the stock Bass… The buttons come back when it is done.');
  assert.equal(lib.main.why, lib.result);
  assert.equal(lib.spots.ans0.why, lib.result);
  assert.equal(lib.spots.ans0.timed, true);
  assert.equal(lib.spots.ans0.gone, true);
});

test('round 4 F11, F12, F15, F16: confirm buttons off the spots\' middles; Where am I? on itself or outside; filter and page lines; the row\'s name', () => {
  const view = VIEW_SRC();
  // F11: the shot report fails a confirm button over a spot's middle. Round 6 (K2) places the whole dialog by the
  // frame instead of the window; its geometry is checked in the "round 6 K2" test below.
  assert.doesNotMatch(view, /margin-left: auto; \}/, 'the old row at the window\'s right edge is gone');
  assert.match(view, /overMid\.length && `confirm buttons over a spot's middle: \$\{overMid\.join\(', '\)\}`/);
  // F12: the focus on Where am I? itself, or outside the screen.
  const line = 'New sound 3 of 4. List what is on your Orba first. Press Enter for List what is on my Orba.';
  assert.equal(VIEW.whereForFocus(line, '', 'Press Enter for List what is on my Orba.', 'again'), 'New sound 3 of 4. List what is on your Orba first. Enter says this again.');
  assert.equal(VIEW.whereForFocus(line, 'Sounds', 'Press Enter for List what is on my Orba.', 'outside'), 'New sound 3 of 4. List what is on your Orba first. The focus is not on this screen. Enter presses Sounds.');
  assert.match(view, /if \(ae === spot\.where && !isGone\(ae\)\) return whereForFocus\(line, '', enterSentence\(sc\), 'again', mainSentence\(sc\)\);/);
  // F15: the starter filter and the page buttons say what is shown.
  assert.match(view, /ui\.status\(`Starter sounds: \$\{STARTERS\.length === 1 \? '1 file' : `\$\{STARTERS\.length\} files`\}\.`\);/);
  assert.match(view, /if \(l && cur\.id === 'files'\) ui\.status\(`Page \$\{\(l\.page \| 0\) \+ 1\} of \$\{l\.pages \|\| 1\}\.`\);/);
  // F16: a row's accessible name says what the row shows: a starter is "made by the app", with its note and length.
  const cells = screenOf(fx()).list.cells;
  assert.equal(cells[0].aria, 'Saw bass A1, made by the app, note A1, 2 s');
  assert.ok(cells.filter(Boolean).every(c => !/in Made by the app/.test(c.aria)));
  const docs = screenOf(fx({ V: MOCK_V('documents') })).list.cells;
  assert.match(docs[1].aria, /^Long recording, in Documents › Audacity, 5\.8 MB, /);
});

// ---- round 5 fixes (the recheck of round 4) -----------------------------------------------------------
test('round 5: Where am I? with the focus off Main (a click on it, a filter, the nav) still names Main by its place', () => {
  // A click on Where am I? puts the focus there: the Enter claim changes, and the next step stays in the line.
  const f = fx();
  const sc = screenOf(f), line = M.where(sc, f.s, f.env);
  assert.equal(sc.id, 'files');
  assert.equal(M.mainSentence(sc), 'Press Use Saw bass A1 at the bottom right.');
  const files = 'Choose a sound. Starter sounds, page 1 of 1, 4 files. Saw bass A1, Made by the app, 2.0 s.';
  assert.equal(line, `${files} Press Enter to use it.`);
  assert.equal(VIEW.whereForFocus(line, '', M.enterSentence(sc), 'again', M.mainSentence(sc)),
    `${files} Press Use Saw bass A1 at the bottom right. Enter says this again.`);
  assert.equal(VIEW.whereForFocus(line, 'Sounds', M.enterSentence(sc), 'outside', M.mainSentence(sc)),
    `${files} Press Use Saw bass A1 at the bottom right. The focus is not on this screen. Enter presses Sounds.`);
  assert.equal(VIEW.whereForFocus(line, 'Documents', M.enterSentence(sc), '', M.mainSentence(sc)),
    `${files} Press Use Saw bass A1 at the bottom right. Enter presses Documents.`, 'a filter');
  // H2: the focus on a row Main moved away from: the line says Main uses the other row.
  const kick = mockRow('downloads', 'Kick loop');
  const h2 = fx({ V: { ...MOCK_V('downloads'), focusIdx: 1, tried: { [M.fileKey(kick)]: { text: 'No clear note was found in this sound.', kind: 'sound' } } } });
  const hs = screenOf(h2);
  assert.equal(VIEW.whereForFocus(M.where(hs, h2.s, h2.env), 'Kick loop', M.enterSentence(hs), '', M.mainSentence(hs)),
    'Choose a sound. Downloads, page 1 of 1, 2 files. Kick loop, Downloads, 4.0 s: No clear note was found in this sound. Press Use Bass pluck A1 at the bottom right. Enter presses Kick loop.');
  // USE: Main's own words, then Alt.
  const u = pickCase('use'), us = screenOf(u);
  assert.match(VIEW.whereForFocus(M.where(us, u.s, u.env), '', M.enterSentence(us), 'again', M.mainSentence(us)),
    /Your Bass sound now: Epic\. Press Use Bass1 as my Bass at the bottom right\. Or press Do it later\. Enter says this again\.$/);
  // A name with "$&" is said as it is (never read as a pattern).
  assert.equal(VIEW.whereForFocus('A. Press Enter for X. B.', '', 'Press Enter for X.', 'again', 'Press Use $& at the bottom right.'), 'A. Press Use $& at the bottom right. B. Enter says this again.');
  // Not said: no Main, "Say what to do" (ANSWER, DECIDE), a Main that cannot run now. On Help (round 6, K3) it is
  // the next step of the screen behind ("What to do now"; the round 6 K3 test has the rest).
  assert.equal(M.mainSentence(screenOf(pickCase('help'))), 'Press Back to go back, then press Put Bass1 on my Orba.');
  assert.equal(M.mainSentence({ id: 'x', spots: { main: { id: 'addsound.say', label: 'Say what to do' } } }), '');
  assert.equal(M.mainSentence({ id: 'x', spots: { main: { id: 'addsound.send', label: 'Send', why: 'Wait.' } } }), '');
  assert.equal(M.mainSentence({ id: 'x', spots: {} }), '');
  // Every screen: with the focus on Where am I?, a line that named Main's Enter sentence still names Main,
  // never claims Enter presses it, and ends "Enter says this again."; one with no Main still says so.
  for (const c of CASES) {
    const x = c.f(), s2 = screenOf(x), l2 = M.where(s2, x.s, x.env);
    const again = VIEW.whereForFocus(l2, '', M.enterSentence(s2), 'again', M.mainSentence(s2));
    assert.match(again, /Enter says this again\.$/, c.name);
    assert.doesNotMatch(again, /Press Enter (for|to) /, c.name);
    const m = s2.spots?.main, ms = M.mainSentence(s2);
    if (ms) assert.ok(again.includes(ms), `${c.name}: ${again}`);
    if (ms && s2.id !== 'help') assert.equal(ms, `Press ${vn(m.label)} at the bottom right.`, c.name);
    else if (m && !m.gone && m.id !== 'addsound.say' && !s2.sayLine) assert.ok(again.includes(vn(m.label)), `${c.name}: Main is named: ${again}`);
    if (m?.gone) { assert.ok(!again.includes(`Press ${vn(m.label)} at the bottom right`), `${c.name}: a hidden Main is never named as a press`); assert.match(l2, /Enter does nothing yet[.:]/, c.name); }
    if (!m && !s2.spots?.alt && !s2.spots?.ans0 && !s2.spots?.ans1 && !s2.sayLine) assert.match(again, /Nothing to press now\./, c.name);
  }
  // The view passes it in all three cases.
  const view = VIEW_SRC();
  assert.equal((view.match(/enterSentence\(sc\), ('again'|'outside'|''), mainSentence\(sc\)\)/g) || []).length, 3);
});

test('round 5 (2026-12-08): the old --u unit is gone from the view; sizes are px from frameLayout()', () => {
  const view = VIEW_SRC();
  assert.doesNotMatch(view, /\$\{u\(|--u\b|6\.25u|5\.75u/);
  assert.match(view, /frameLayout\(/);
});

// ---- round 6 fixes (the recheck of round 5) -----------------------------------------------------------
test('round 6 K1: while a job, a stop or the Keep question covers every place, Help has no My sounds and says when it opens', () => {
  const job = { phase: 'sending', kind: 'install', current: { id: ID, title: 'Bass1' }, progress };
  // The engine refuses these while a job runs (BUSY_TEXT): hidden, as on every screen.
  const BUSY = 'Wait until the current job on the Orba finishes.';
  const busy = { 'addsound.report': BUSY };
  // Help opened over a send started on SEND (the flow).
  const over = (addSound, o = {}) => fx({ V: { place: 'help', helpFrom: 'flow' }, addSound: { draft: READY(), ...addSound }, why: busy, ...o });
  const f = over({ job });
  const sc = screenOf(f);
  assert.equal(sc.key, 'help');
  assert.equal(sc.spots.sounds, null, 'My sounds would only change the place under the send');
  assert.equal(sc.sounds, null);
  assert.equal(sc.result, 'Waiting for you: Sending Bass1 to your Orba. My sounds opens when the send ends.');
  assert.equal(sc.resultCls, 'warn');
  assert.match(M.where(sc, f.s, f.env), /Press Back to go back to Sending Bass1 to your Orba\. My sounds opens when the send ends\.$/);
  // Every other press on Help during the job: none goes to a place the job covers over. Back and "Back to X" go
  // to the place Help was opened from, Stop stops the send, the rest only page Help or say where you are.
  const shown = M.buttonsOf(sc);
  assert.deepEqual(shown.map(b => bt(b)), ['addsound.stop|Stop after this file', 'wz:place|Back to Sending Bass1 to your Orba', 'wz:place|Back', 'wz:where|Where am I?',
    'wz:helpTopic|Previous topic', 'wz:helpTopic|Next topic']);
  for (const b of shown) if (b.wz === 'place') assert.deepEqual(b.args, { place: 'flow' }, b.label);
  assert.deepEqual(shown.filter(b => b.wz && !['place', 'where', 'helpTopic'].includes(b.wz)), []);
  // The other jobs say their own word; Help over a check from one sound goes back to that sound.
  assert.match(screenOf(over({ job: { ...job, phase: 'saving' } })).result, / My sounds opens when the send ends\.$/);
  assert.match(screenOf(over({ mySounds: [row()], job: { ...job, phase: 'loading', kind: 'load' } })).result, / My sounds opens when the load ends\.$/);
  const chk = screenOf(fx({ V: { place: 'help', helpFrom: 'sound' }, addSound: { mySounds: [row()], selected: ID, job: { ...job, phase: 'checking', kind: 'verify' } }, why: busy }));
  assert.match(chk.result, / My sounds opens when the check ends\.$/);
  assert.equal(chk.spots.sounds, null);
  assert.deepEqual(chk.main.args, { place: 'sound' });
  // A stop and the Keep question cover every place too (pick): the same rule.
  const st = screenOf(fx({ V: { place: 'help' }, addSound: { latch: LATCH(), latchStopped: 'Sending Bass1 stopped early.' }, recovery: true }));
  assert.equal(st.spots.sounds, null);
  assert.equal(st.result, 'Waiting for you: Check the Orba. My sounds opens when the check has passed.');
  const dc = screenOf(fx({ V: { place: 'help' }, device: { state: { bassName: 'Bass1' } }, addSound: { draft: READY(), mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL(), backWay: 'putBack' } }));
  assert.equal(dc.spots.sounds, null);
  assert.equal(dc.result, 'Waiting for you: Bass1 is your Bass now. My sounds opens when you have decided.');
  // The listing covers every place too: its own word (4.3).
  const ls = screenOf(fx({ V: { place: 'help' }, addSound: { job: { phase: 'listing', kind: 'list' } }, why: busy }));
  assert.equal(ls.spots.sounds, null);
  assert.equal(ls.result, `Waiting for you: ${E.LISTING_TITLE}. My sounds opens when the list ends.`);
  // Not said where My sounds is gone for another reason: Help opened from My sounds.
  const fromSounds = screenOf(fx({ V: { place: 'help', helpFrom: 'sounds' }, addSound: { mySounds: [row()], job } }));
  assert.equal(fromSounds.result, 'Waiting for you: Sending Bass1 to your Orba. Press Back to see it.');
  // The job ends while Help is open: Back and "Back to X" go to the job's next screen (USE after a send),
  // and My sounds is back on Help.
  const after = over({ mySounds: [row()] });
  const sa = screenOf(after);
  assert.equal(sa.main.label, 'Back to Use Bass1 as your Bass');
  assert.deepEqual(sa.main.args, { place: 'flow' });
  assert.deepEqual(sa.back.args, { place: 'flow' });
  assert.equal(M.screenFor(after.s, { ...after.V, place: sa.main.args.place }, after.env).key, 'use');
  assert.equal(bt(sa.spots.sounds), 'wz:place|My sounds');
  assert.equal(sa.result, '');
  // The view: Help's Back and "Back to X" set the place they name, and the place Help goes back to is set only
  // when Help opens (a job that ends never changes it).
  const view = VIEW_SRC();
  assert.match(view, /case 'place':\n\s+endReadFor\(a\.place \|\| 'flow'\);\n\s+V\.place = a\.place \|\| 'flow';/);
  assert.equal((view.match(/V\.helpFrom = /g) || []).length, 1);
  assert.match(view, /if \(V\.place !== 'help'\) V\.helpFrom = V\.place;/);
});

test('round 6 K2 (2026-12-08): a confirm over My sounds sits over the tile column, its foot at the frame\'s foot; its row of buttons never reaches a spot\'s middle', () => {
  const view = VIEW_SRC();
  const css = view.match(/const CSS = `([\s\S]*?)`;\n/)[1];
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = sel => {
    const m = css.match(new RegExp(`^${esc(sel)} \\{ ([^}]*) \\}$`, 'm'));
    assert.ok(m, sel);
    return Object.fromEntries(m[1].split(/;\s*/).filter(Boolean).map(d => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]; }));
  };
  const styles = readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  const sheets = SHEETS();
  // The feature packages each link one more sheet after look.css (merged 2026-12-08); the first two stay, and no
  // feature sheet has a rule for the selectors measured here (*, .modal-back, .modal, .modal .actions, .btn.big).
  const sheetNames = [...readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8').matchAll(/<link rel="stylesheet" href="\.\/([\w.-]+\.css)">/g)].map(m => m[1]);
  assert.deepEqual(sheetNames.slice(0, 2), ['styles.css', 'look.css']);
  assert.equal(sheets.length, sheetNames.length);
  for (let i = 2; i < sheets.length; i++) {
    const top = sheets[i].replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/(^|[},]\s*)(\*|\.modal(-back)?|\.modal \.actions|\.btn\.big)\s*[{,]/m.test(top), `${sheetNames[i]} styles none of the rules measured here`);
  }
  assert.equal(cssDecls(sheets, '*')['box-sizing'], 'border-box');
  const back = cssDecls(sheets, '.modal-back');
  assert.deepEqual([back.position, back.inset], ['fixed', '0']);
  const dlg = cssDecls(sheets, '.modal');
  const pads = dlg.padding.split(/\s+/).map(parseFloat), padX = pads[1] ?? pads[0], padB = pads[2] ?? pads[0];
  const border = parseFloat(dlg.border);
  const big = Number(styles.match(/\.btn\.big \{ min-height: (\d+)px;/)[1]);
  const gap = parseFloat(cssDecls(sheets, '.modal .actions').gap);
  // The dialog: placed by the frame (the view sets --as-mx, --as-mw, --as-mb), anchored by its bottom (no top),
  // so a longer text makes it grow upward and never moves the row; past the top of the window its text scrolls.
  const d = rule('body:has(.as) .modal');
  assert.equal(d.position, 'absolute');
  assert.ok(!('top' in d) && !('transform' in d), 'the bottom anchors it');
  assert.match(d.left, /^var\(--as-mx, /); assert.match(d.width, /^var\(--as-mw, /); assert.match(d.bottom, /^var\(--as-mb, /);
  assert.match(d['max-height'], /^calc\(100vh - var\(--as-mb, \d+px\) - 8px\)$/);
  assert.deepEqual([d.display, d['flex-direction']], ['flex', 'column']);
  assert.deepEqual(rule('body:has(.as) .modal > p'), { flex: '0 1 auto', 'min-height': '0', 'overflow-y': 'auto' });
  assert.deepEqual(rule('body:has(.as) .modal > h3, body:has(.as) .modal > .actions'), { flex: 'none' });
  const a = rule('body:has(.as) .modal .actions');
  const rowPx = Number(a.width.match(/^min\((\d+)px, 100%\)$/)[1]);
  assert.equal(a.margin, '0 auto');
  // The view: the frame's left, the tile column's width (at most 760 px), the frame's foot.
  assert.match(view, /bs\.setProperty\('--as-mx', `\$\{Math\.round\(fr\.left\)\}px`\);/);
  assert.match(view, /bs\.setProperty\('--as-mw', `\$\{Math\.min\(lay\.left, 760\)\}px`\);/);
  assert.match(view, /bs\.setProperty\('--as-mb', `\$\{Math\.max\(8, Math\.round\(innerHeight - fr\.bottom\)\)\}px`\);/);
  // Every spot's middle at the two target sizes and at maximized windows: none is inside the row of buttons
  // (Yes, the gap, No), and the row stays over the tile column.
  for (const [Wwin, Hwin] of [[1088, 688], [1360, 860], [1920, 1080], [1536, 800]]) {
    const fx0 = 216 + 26, fy0 = 64 + 22, W = Wwin - 216 - 52, H = Hwin - 64 - 96 - 44;
    const L = M.frameLayout(W, H, Wwin);
    const mw = Math.min(L.left, 760), inner = mw - 2 * padX - 2 * border;
    const rowW = Math.min(rowPx, inner), cx = fx0 + mw / 2, bottom = fy0 + H - padB - border;
    const row = { left: cx - rowW / 2, right: cx + rowW / 2, top: bottom - big, bottom };
    assert.ok(fx0 + mw <= Wwin, `${Wwin}x${Hwin}: the dialog is in the window`);
    assert.ok((rowW - gap) / 2 >= 64, `${Wwin}x${Hwin}: each button at least 64 px wide`);
    assert.ok(row.right <= fx0 + L.left, `${Wwin}x${Hwin}: the row is over the tile column`);
    for (const n of M.SPOT_NAMES) {
      const s = L.spots[n], x = fx0 + s.x + s.w / 2, y = fy0 + s.y + s.h / 2;
      assert.ok(!(x >= row.left && x <= row.right && y >= row.top && y <= row.bottom), `${Wwin}x${Hwin}: ${n}'s middle (${x}, ${y}) is in the row`);
    }
  }
  // The shot report: every spot's middle, shown or hidden, and a confirm text that scrolls, fail the audit.
  assert.match(view, /const spotMid = SPOT_NAMES\.map\(n => frame\.querySelector\(`\[data-spot="\$\{n\}"\]`\)\)\.filter\(Boolean\)\n/);
  assert.doesNotMatch(view, /const spotMid = [^\n]*as-gone/);
  assert.match(view, /textCut && 'the confirm\\'s text scrolls',/);
  // The two new shots: the load confirm of a sound made of 10 sound files, and the longest one (the widest name).
  // Simple screens (2026-12-07): the send's confirm has the load's lines too.
  assert.deepEqual(VIEW.SHOTS['deep-confirm'], ['add', 'send', true]);
  assert.deepEqual(VIEW.SHOTS['longest-confirm'], ['add', 'send', true]);
  assert.match(view, /useStarter\(tenFiles \? 'Deep sub E1' : 'Saw bass A1'\)/);
  assert.match(view, /box\.value = 'WWWWWWWWW';/);
  assert.ok(STARTERS.some(s => s.name === 'Deep sub E1'));
  // B1: the first-load line (loadedCountsBy of this Orba's version).
  assert.ok(E.loadWording({ title: 'WWWWWWWWW' }, { count: 10, countLoaded: false }).lines.includes('No sound with 10 sound files has been loaded on this Orba yet.'));
});

test('round 6 K3: Help\'s "What to do now" with the focus off Main still says the next step on the screen behind', () => {
  // FILES behind Help, the focus on Where am I? (a click on it): Enter says the line again, so the screen behind's
  // "Press Enter to go back, then press Enter again to use it." becomes its next step by name.
  const f = fx({ V: { place: 'help' } });
  const sc = screenOf(f), line = M.where(sc, f.s, f.env);
  const files = 'Help, 1 of 11: What to do now. Choose a sound. Starter sounds, page 1 of 1, 4 files. Saw bass A1, Made by the app, 2.0 s.';
  const tail = 'Press Next topic for the next one. Press Back to go back to Choose a sound.';
  assert.equal(line, `${files} Press Enter to go back, then press Enter again to use it. ${tail}`, 'with the focus on Main or the text box: as before');
  assert.equal(M.mainSentence(sc), 'Press Back to go back, then press Use Saw bass A1.');
  assert.equal(VIEW.whereForFocus(line, '', M.enterSentence(sc), 'again', M.mainSentence(sc)),
    `${files} Press Back to go back, then press Use Saw bass A1. ${tail} Enter says this again.`);
  assert.equal(VIEW.whereForFocus(line, 'Next topic', M.enterSentence(sc), '', M.mainSentence(sc)),
    `${files} Press Back to go back, then press Use Saw bass A1. ${tail} Enter presses Next topic.`);
  assert.equal(VIEW.whereForFocus(line, 'Add sound', M.enterSentence(sc), 'outside', M.mainSentence(sc)),
    `${files} Press Back to go back, then press Use Saw bass A1. ${tail} The focus is not on this screen. Enter presses Add sound.`);
  // Other screens behind: the listing's gate, USE, My sounds, a stop.
  assert.equal(M.mainSentence(screenOf(SENDING({ pf: { orba: ORBA_NEW }, V: { place: 'help' } }))), 'Press Back to go back, then press List what is on my Orba.');
  const use = fx({ V: { place: 'help' }, addSound: { draft: READY(), mySounds: [row()] } });
  const us = screenOf(use);
  assert.equal(M.mainSentence(us), 'Press Back to go back, then press Use Bass1 as my Bass.');
  assert.match(VIEW.whereForFocus(M.where(us, use.s, use.env), '', M.enterSentence(us), 'again', M.mainSentence(us)),
    /Your Bass sound now: Epic\. Press Back to go back, then press Use Bass1 as my Bass\. Or press Do it later\. Press Next topic/);
  assert.equal(M.mainSentence(screenOf(fx({ V: { place: 'help', helpFrom: 'sounds' }, addSound: { mySounds: [row()] } }))), 'Press Back to go back, then press Add a sound.');
  assert.equal(M.mainSentence(screenOf(fx({ V: { place: 'help' }, addSound: { latch: LATCH(), latchStopped: 'Sending Bass1 stopped early.' }, recovery: true }))),
    'Press Back to go back, then press Check the Orba.');
  // Not said where the screen behind has no such step (a job, "Say what to do", a Main that cannot run now), nor
  // on another topic (its text names no step).
  assert.equal(M.mainSentence(screenOf(fx({ V: { place: 'help' }, addSound: { draft: READY(), job: { phase: 'sending', kind: 'install', current: { title: 'Bass1' }, progress } } }))), '');
  assert.equal(M.mainSentence(screenOf(fx({ V: { place: 'help' }, device: { state: { bassName: 'Bass1' } }, addSound: { draft: READY(), mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL(), backWay: 'putBack' } }))), '');
  assert.equal(M.mainSentence(screenOf(fx({ V: { place: 'help', helpTopic: 'pick' } }))), '');
  assert.equal(M.mainSentence(screenOf(fx({ V: { place: 'help' }, addSound: { draft: READY() }, why: { 'addsound.send': 'Wait.' } }))), '');
  // The view passes it in all three focus cases (round 5).
  assert.equal((VIEW_SRC().match(/enterSentence\(sc\), ('again'|'outside'|''), mainSentence\(sc\)\)/g) || []).length, 3);
});

// ---- round 7 fixes (the recheck and the real-run walk of round 6) ---------------------------------------
test('round 7 L1: Help\'s one-line result over a job, a stop or the Keep question fits, for every title and a 9-letter name', () => {
  // The line is .as-facts: one line, 104u wide, its font 2u (832 px and 16 px at 1088x688; the same ratio at
  // 1360x860). The widths below are the app's font ("Segoe UI Variable Text") at 16 px for ' ' to '~', measured on
  // this PC; their sum gave 775 px for the 106-character send line, as the help-send shot measures it, and 854 px
  // for the unplug line that was cut. Every line here keeps 32 px of the 832 spare.
  const CW = [4.38, 4.55, 6.27, 9.45, 8.63, 13.09, 12.8, 3.68, 4.83, 4.83, 6.67, 10.95, 3.47, 6.4, 3.47, 6.23, 8.63, 6.06, 8.63, 8.63, 8.63, 8.63, 8.63, 8.63,
    8.63, 8.63, 3.47, 3.47, 10.95, 10.95, 10.95, 7.17, 15.28, 10.32, 9.17, 9.91, 11.22, 8.09, 7.81, 10.98, 11.36, 4.26, 5.71, 9.28, 7.53, 14.37, 11.97, 12.06,
    8.96, 12.06, 9.57, 8.5, 8.38, 10.99, 9.94, 14.95, 9.44, 8.84, 9.13, 4.83, 6.06, 4.83, 10.95, 6.64, 4.29, 8.14, 9.41, 7.39, 9.42, 8.37, 5.01, 9.42, 9.05,
    3.88, 3.88, 7.95, 3.88, 13.78, 9.05, 9.38, 9.41, 9.42, 5.56, 6.79, 5.42, 9.05, 7.66, 11.56, 7.34, 7.74, 7.23, 4.83, 3.83, 4.83, 10.95];
  const px = s => [...s].reduce((a, ch) => a + (CW[ch.charCodeAt(0) - 32] ?? 16), 0);
  assert.ok(Math.abs(px('Waiting for you: Sending SawBassA1 to your Orba. Press Back to see it. My sounds opens when the send ends.') - 775) < 3);
  assert.ok(px('Waiting for you: Unplug the Orba, then plug it back in. Press Back to see it. My sounds opens when the check has passed.') > 832, 'the line that was cut');
  const W = 'WWWWWWWWW';
  const MAX = 800;
  const lines = [];
  const helpOver = (o, V = {}) => {
    const f = fx({ ...o, V: { place: 'help', helpFrom: 'flow', ...V } });
    const sc = screenOf(f);
    assert.equal(sc.id, 'help');
    assert.equal(sc.spots.sounds, null, 'My sounds is gone while this covers every place');
    assert.match(sc.result, /^Waiting for you: .+ My sounds opens when .+\.$/);
    assert.doesNotMatch(sc.result, /Press Back to see it/, 'the way back is Main\'s own name ("Back to X")');
    assert.match(sc.main.label, /^Back to /);
    // The where line still says the way back and when My sounds opens.
    assert.match(M.where(sc, f.s, f.env), /Press Back to go back to .+\. My sounds opens when .+\.$/);
    lines.push(sc.result);
    return sc;
  };
  // Every RUN title with the widest name the Orba takes.
  const job = (phase, kind, o = {}) => ({ addSound: { draft: READY(), job: { phase, kind, current: { id: ID, title: W, ...o }, progress } } });
  helpOver(job('saving', 'install'));
  helpOver(job('sending', 'install'));
  helpOver(job('loading', 'load'));
  helpOver(job('loading', 'load', { putBack: true }));
  helpOver(job('checking', 'verify'));
  helpOver(job('checking', 'check'));
  helpOver({ addSound: { draft: READY(), job: { phase: 'listing', kind: 'list' } } });
  // Every STOP title: wait, check, unplug, restart, and Close Artiphon Connect.
  const stop = (o = {}, x = {}) => ({ addSound: { latch: LATCH(o), latchStopped: 'Sending Bass1 stopped early.', ...x }, recovery: true });
  helpOver(stop({ endedAt: NOW - 2000 }));
  helpOver(stop());
  const unplug = helpOver(stop({ fileMayBeOpen: true }));
  assert.equal(unplug.result, 'Waiting for you: Unplug the Orba, then plug it back in. My sounds opens when the check has passed.');
  helpOver(stop({}, { lastCheck: { at: 1, result: 'noControl' } }));
  helpOver({ ...stop(), pf: { connectOpen: 'Artiphon Connect' } });
  // DECIDE with the widest name (the stock way too).
  helpOver({ device: { state: { bassName: W } }, addSound: { draft: READY({ name: W, nameStem: W }), mySounds: [row({ title: W, stateKey: 'bass' })], lastLoad: LOAD_LL({ title: W }), backWay: 'putBack' } });
  helpOver({ device: { state: { bassName: W } }, addSound: { draft: READY({ name: W, nameStem: W }), mySounds: [row({ title: W, stateKey: 'bass' })], lastLoad: LOAD_LL({ title: W }), backWay: 'stock' } });
  const titles = new Set(lines.map(l => l.replace(/^Waiting for you: /, '').replace(/\. My sounds .*$/, '')));
  for (const t of ['Unplug the Orba, then plug it back in', 'Close the app and start it again', 'Close Artiphon Connect', 'Wait 10 seconds', 'Check the Orba',
    `Sending ${W} to your Orba`, `Checking ${W} on your Orba`, `${W} is your Bass now`, E.LISTING_TITLE]) assert.ok(titles.has(t), t);
  for (const l of lines) assert.ok(px(l) <= MAX, `${Math.round(px(l))} px: ${l}`);
  // Without the My sounds sentence (Help opened from My sounds) the line keeps "Press Back to see it.".
  const fromSounds = screenOf(fx({ V: { place: 'help', helpFrom: 'sounds' }, addSound: { mySounds: [row()], job: { phase: 'sending', kind: 'install', current: { id: ID, title: 'Bass1' }, progress } } }));
  assert.equal(fromSounds.result, 'Waiting for you: Sending Bass1 to your Orba. Press Back to see it.');
});

test('round 7 L3: Put back is a library load only when the way back is a library sound; a way back of the user\'s own (a Connect row) is a job', () => {
  assert.equal(VIEW.libraryLoad('addsound.putBack', { backKind: 'library' }), true);
  assert.equal(VIEW.libraryLoad('addsound.putBack', { backKind: 'mine' }), false);
  assert.equal(VIEW.libraryLoad('addsound.putBack', null), false);
  assert.equal(VIEW.libraryLoad('addsound.stockNow', { backKind: 'mine' }), true);
  assert.equal(VIEW.libraryLoad('addsound.rungStock', null), false, 'the setup\'s stock load is gone');
  assert.equal(VIEW.libraryLoad('addsound.keep', { backKind: 'library' }), false);
  // A Connect row's way back is 'mine', a load job that RUN covers.
  assert.equal(E.backKindOf(CONNECT_ID), 'mine');
  assert.equal(E.backKindOf(ID), 'mine');
  // runPress asks with the load the press is about, so DECIDE never says "Putting Boomy back…" before the
  // confirm, and DONEBACK's buttons are never held as a library load after the job.
  const view = VIEW_SRC();
  assert.match(view, /const lp = loadPressOf\(p\.id, A\(\)\.backWay\);\n\s+const lib = libraryLoad\(lp, A\(\)\.lastLoad\);\n\s+\/\/ G5:/);
  // R3: HEARD's No loads the way back on screen, so the view holds and names it as that press's own load.
  assert.equal(VIEW.loadPressOf('addsound.heardNo', 'putBack'), 'addsound.putBack');
  assert.equal(VIEW.loadPressOf('addsound.heardNo', null), 'addsound.putBack');
  assert.equal(VIEW.loadPressOf('addsound.heardNo', 'stock'), 'addsound.stockNow');
  assert.equal(VIEW.loadPressOf('addsound.keep', 'stock'), 'addsound.keep');
  assert.ok(VIEW.HOLDS_PRESSES.has('addsound.heardNo'));
  assert.equal((view.match(/LIBRARY_LOADS\.has\(/g) || []).length, 1, 'only libraryLoad asks the set itself');
  // Put back still makes the screen's own presses wait while it runs (its read, its confirm, its job).
  assert.ok(VIEW.HOLDS_PRESSES.has('addsound.putBack'));
  // DECIDE's busy line stays for the library way back.
  const f = pickCase('decide');
  assert.equal(f.s.addSound.lastLoad.backKind, 'library');
  assert.equal(screenOf({ ...f, V: { ...f.V, libLoad: 'addsound.putBack' } }).result, 'Putting Epic back… The buttons come back when it is done.');
});

// ---- P2 (SPEC 4.1, 4.2, 3.3, 8.6): one sound's places, DECIDE for a load that did not work, plain words ----
const PLAIN_P2 = /\b(presets?|samples?|rungs?|latch|transcripts?)\b|\bSetup \d|INCEPTION check|Add sound screen/i;
const soundAt = (r, { addSound = {}, ...o } = {}) => fx({ addSound: { mySounds: [r], selected: r.id, ...addSound }, V: { place: 'sound' }, ...o });
const P2_SOUNDS = {
  pc: () => soundAt(row({ stateKey: 'pc', state: 'On this PC only' })),
  found: () => soundAt(row({ stateKey: 'pc', state: 'On this PC only', found: true })),
  stopped: () => soundAt(STOPPED_ROW()),
  partial: () => soundAt(row({ stateKey: 'partial', state: E.PARTIAL_TEXT })),
  onorba: () => soundAt(row({ installedAt: '2026-11-30T10:00:00Z' })),
  bass: () => soundAt(row({ stateKey: 'bass', state: 'Your Bass sound now' }), { device: { state: { bassName: 'Bass1' } } }),
  failed: () => soundAt(row({ stateKey: 'failed', state: 'Did not work as a Bass sound', failedAt: '2026-12-01T10:00:00Z', failedWhy: 'noAnswer' })),
  failedbass: () => soundAt(row({ stateKey: 'failedbass', state: 'Did not work as a Bass sound', failedWhy: 'mismatch' }), { device: { state: { bassName: 'Bass1' } } }),
  connect: () => soundAt(connectRow()),
  'connect onorba': () => soundAt(connectRow({ stateKey: 'onorba', state: 'On your Orba' })),
  notfound: () => soundAt(row({ stateKey: 'notfound', recordKey: 'onorba', state: 'Not found on this Orba' })),
};

test('P2 SOUND: every place of the part 1 table (4.2): the sentence, Main, Alt, and the Recycle Bin in ans0 only under its rule', () => {
  const want = {
    pc: ['Saved on this PC. Not on your Orba.', 'addsound.resume|Send Bass1 to my Orba…', 'addsound.hearRow|Hear it on this PC', 'addsound.trash|Move to the Recycle Bin…'],
    // P3 fixes 2 (F1): while found, Main is Check (its sentence names it) and Alt is Hear it on this PC; no Send.
    found: [E.FOUND_TEXT('Bass1'), 'addsound.verify|Check Bass1 on my Orba…', 'addsound.hearRow|Hear it on this PC', null],
    stopped: ['Part of it is on your Orba.', 'addsound.resume|Finish sending Bass1…', null, null],
    partial: [E.PARTIAL_TEXT, null, null, null],
    // Simple screens (2026-12-07): a sound of this app has Hear it on this PC, no Check (a Connect sound keeps Check).
    bass: ['Bass1 is your Bass.', 'addsound.hearRow|Hear it on this PC', null, null],
    failedbass: ['It did not work as your Bass: the Orba named another sound.', 'addsound.stockNow|Use the stock Bass now…', 'addsound.verify|Check Bass1 on my Orba…', null],
    connect: ['Made in Artiphon Connect. Not checked on your Orba.', 'addsound.resume|Send Boomy to my Orba…', 'addsound.verify|Check Boomy on my Orba…', null],
    'connect onorba': ['Every file was checked.', 'addsound.load|Use Boomy as my Bass…', 'addsound.verify|Check Boomy on my Orba…', null],
    notfound: [E.NOT_FOUND_TEXT, 'addsound.load|Use Bass1 as my Bass…', 'addsound.verify|Check Bass1 on my Orba…', null],
  };
  for (const [name, [text, main, alt, ans0]] of Object.entries(want)) {
    const sc = screenOf(P2_SOUNDS[name]());
    assert.equal(sc.key, 'sound', name);
    assert.ok(sc.text.endsWith(text), `${name}: ${sc.text}`);
    assert.equal(bt(sc.spots.main), main, `${name}: main`);
    assert.equal(bt(sc.spots.alt), alt, `${name}: alt`);
    assert.equal(bt(sc.spots.ans0), ans0, `${name}: ans0`);
    assert.equal(sc.kicker, 'My sounds', name);
    // The place SOUND shows (the shot hook's want check): the record's for a row not found this session.
    assert.equal(sc.place, { found: 'pc', 'connect onorba': 'onorba', notfound: 'onorba' }[name] || name, `${name}: place`);
    assert.deepEqual(sc.back.args, { place: 'sounds' }, name);
    // ans0 is never the automatic focus nor Enter's target (ANSWER_SPOTS).
    assert.notEqual(sc.focus, 'ans0', name); assert.notEqual(sc.enter, 'ans0', name);
  }
  // On your Orba, with its check's date; Did not work, with its date and why (B3).
  assert.match(screenOf(P2_SOUNDS.onorba()).text, /Every file was checked .*2026\.$/);
  assert.equal(screenOf(P2_SOUNDS.onorba()).place, 'onorba');
  assert.equal(screenOf(P2_SOUNDS.failed()).place, 'failed');
  assert.equal(screenOf(fx({ V: { place: 'sounds' } })).place, null, 'only SOUND has a place');
  const failed = screenOf(P2_SOUNDS.failed());
  assert.match(failed.text, /It did not work as your Bass on .*2026: your Orba did not answer\. Do not load it again unless you are at your Orba\.$/);
  assert.equal(bt(failed.spots.alt), 'addsound.tryAgain|Try Bass1 again…');
  for (const [k, words] of Object.entries(E.FAILED_WHY_TEXT)) assert.match(screenOf(soundAt(row({ stateKey: 'failed', failedWhy: k }))).text, new RegExp(`: ${words}\\.`), k);
  // Found (4.2): the Recycle Bin is hidden and says why; Check is offered.
  const found = screenOf(P2_SOUNDS.found());
  // P2 check D: the text names Check already, so the line adds only the rule (the engine's refusal is trashFoundWhy).
  assert.ok(found.text.endsWith(E.FOUND_TEXT('Bass1')), found.text);
  assert.equal(found.result, E.TRASH_ON_ORBA_WHY);
  assert.equal(`${found.text} ${found.result}`.split('Press Check Bass1 on my Orba…').length - 1, 1, 'the Check press is named once');
  assert.doesNotMatch(found.result, /Your Orba has files of/);
  assert.equal(found.spots.ans0, null, 'the Recycle Bin stays hidden');
  // Did not work + Bass now: Put {before} back… when the last load was this one (B2); else the stock Bass.
  const fbRow = row({ stateKey: 'failedbass', state: 'Did not work as a Bass sound', failedWhy: 'error' });
  const pb = screenOf(soundAt(fbRow, { device: { state: { bassName: 'Bass1' } }, addSound: { lastLoad: LOAD_LL({ decision: 'kept' }) } }));
  assert.equal(pb.key, 'sound');
  assert.equal(bt(pb.spots.main), 'addsound.putBack|Put Epic back…');
  const refusedBack = screenOf(soundAt(fbRow, { device: { state: { bassName: 'Bass1' } }, addSound: { lastLoad: LOAD_LL({ decision: 'kept' }) }, why: { 'addsound.putBack': E.ORBA_WHY } }));
  assert.equal(bt(refusedBack.spots.main), 'addsound.stockNow|Use the stock Bass now…', 'B2: a refused Put back gives the stock Bass in its place');
  // Every Orba-changing press of SOUND is confirmed and in a big spot; the Recycle Bin never in Main or Alt.
  for (const [name, mk] of Object.entries(P2_SOUNDS)) {
    const sc = screenOf(mk());
    for (const { b, at } of pressesOf(sc)) {
      if (ORBA_IDS.has(b.id)) assert.ok(['main', 'alt'].includes(at) && M.CONFIRMED_IDS.includes(b.id), `${name}: ${b.id} in ${at}`);
      if (b.id === 'addsound.trash') assert.equal(at, 'ans0', name);
    }
  }
});

test('P3 fixes 2 F1: a found sound (On this PC only, its files found on the Orba): Main is Check, its sentence names Main, Alt is Hear it on this PC, no Send; a Check that cannot run is hidden with its reason, as on every Check screen', () => {
  assert.equal(E.FOUND_TEXT('Bass1'), 'Found on your Orba. Press Check Bass1 on my Orba… to make sure all of it is there.');
  const sc = screenOf(P2_SOUNDS.found());
  assert.equal(sc.key, 'sound');
  assert.equal(sc.place, 'pc');
  assert.equal(bt(sc.spots.main), 'addsound.verify|Check Bass1 on my Orba…');
  assert.equal(sc.spots.main.why, null, 'Check can run');
  assert.equal(bt(sc.spots.alt), 'addsound.hearRow|Hear it on this PC');
  assert.equal(sc.spots.ans0, null, 'the Recycle Bin stays hidden while found');
  assert.equal(sc.result, E.TRASH_ON_ORBA_WHY);
  // The line that tells the user what to press names what Enter (Main) does.
  assert.equal(sc.enter, 'main');
  assert.equal(sc.focus, 'main');
  assert.ok(sc.text.includes(`Press ${sc.spots.main.label}`), sc.text);
  const where = M.where(sc, P2_SOUNDS.found().s, P2_SOUNDS.found().env);
  assert.match(where, /Press Enter for Check Bass1 on my Orba\./, where);
  assert.doesNotMatch(where, /Send Bass1/, where);
  // Send is not offered while found: no press of the screen sends.
  for (const { b } of pressesOf(sc)) assert.notEqual(b.id, 'addsound.resume', `${b.id} ${b.label}`);
  assert.doesNotMatch(`${sc.text} ${sc.result}`, /Send Bass1/);
  // Check reads only: the screen's Orba-changing presses are none.
  assert.ok(pressesOf(sc).every(({ b }) => !ORBA_IDS.has(b.id)), 'nothing on the found screen changes the Orba');
  // A plain On this PC only row keeps Send as Main and Hear it on this PC as Alt.
  const pc = screenOf(P2_SOUNDS.pc());
  assert.equal(bt(pc.spots.main), 'addsound.resume|Send Bass1 to my Orba…');
  assert.equal(bt(pc.spots.alt), 'addsound.hearRow|Hear it on this PC');
  assert.ok(pc.text.endsWith('Saved on this PC. Not on your Orba.'), pc.text);
  // Check cannot run (no Orba, Control off, a job on the Orba): the found screen does what every Check screen does
  // (a sound that did not work has Check as Main too): Main hidden, or the waiting screen, with the reason said.
  const bassRow = o => soundAt(row({ stateKey: 'failed', state: 'Did not work as a Bass sound' }), { ...(o.device ? { device: o.device } : {}), ...(o.why ? { why: o.why } : {}) });
  const foundRow = o => soundAt(row({ stateKey: 'pc', state: 'On this PC only', found: true }), { ...(o.device ? { device: o.device } : {}), ...(o.why ? { why: o.why } : {}) });
  let hiddenSeen = 0;
  for (const [name, o] of Object.entries({
    unplugged: { device: { status: 'disconnected' } },
    'control off': { device: { mode: 'observe', modeReason: 'Simulated: read-only' } },
    busy: { why: { 'addsound.verify': 'Wait until the current job on the Orba finishes.' } },
  })) {
    const a = screenOf(foundRow(o)), b = screenOf(bassRow(o));
    assert.equal(a.key, b.key, `${name}: the same screen as a Check Main elsewhere`);
    if (a.key === 'sound') {
      assert.equal(a.spots.main?.id, 'addsound.verify', name);
      assert.ok(a.spots.main.gone && a.spots.main.why, `${name}: Main hidden with its reason`);
      assert.ok(a.result.includes(a.spots.main.why.replace(/\.$/, '')), `${name}: the reason on the result line: ${a.result}`);
      assert.notEqual(a.enter, 'main', `${name}: Enter does not press a hidden Main`);
      // Round 3 (N-e): with Main hidden, the place sentence names no press: it says what Check does once it can run.
      assert.ok(a.text.endsWith(E.FOUND_LATER_TEXT('Bass1')), `${name}: ${a.text}`);
      assert.doesNotMatch(`${a.text} ${a.result}`, /\bPress Check\b/, `${name}: no line asks for the hidden press`);
      hiddenSeen++;
    } else {
      assert.equal(a.main, null, `${name}: the waiting screen has no Main`);
      assert.ok(a.text, `${name}: it says why`);
    }
    for (const { b: p } of pressesOf(a)) assert.notEqual(p.id, 'addsound.resume', `${name}: no Send`);
  }
  assert.ok(hiddenSeen >= 1, 'at least one case shows the found screen with Main hidden');
  // Round 3 (N-e): the two sentences, in plain words; the one with Main shown asks for it, the other does not.
  assert.equal(E.FOUND_LATER_TEXT('Bass1'), 'Found on your Orba. When your Orba is ready, Check Bass1 on my Orba… makes sure all of it is there.');
  for (const t of [E.FOUND_TEXT('Bass1'), E.FOUND_LATER_TEXT('Bass1')]) assert.doesNotMatch(t, PLAIN_P2, t);
  assert.ok(sc.text.endsWith(E.FOUND_TEXT('Bass1')), 'Main shown: the sentence asks for it');
});

test('P2 SOUND: Hear it on this PC plays the chosen row (hearRow, with its own row); Stop hearing while it plays', () => {
  const sc = screenOf(P2_SOUNDS.pc());
  assert.deepEqual(sc.spots.alt.args, { id: ID });
  assert.ok(M.OWN_ARGS.has('addsound.tryAgain'));
  const hearing = screenOf(soundAt(row({ stateKey: 'pc', state: 'On this PC only' }), { addSound: { hearing: true } }));
  assert.equal(bt(hearing.spots.alt), 'addsound.hearStop|Stop hearing');
  // A Connect sound has no PC copy this app can play: no Hear.
  assert.notEqual(screenOf(soundAt(connectRow({ stateKey: 'bass', state: 'Your Bass sound now' }), { device: { state: { bassName: 'Boomy' } } })).spots.alt?.id, 'addsound.hearRow');
});

test('P2 DECIDE (A3): a load that did not work is never kept: Keep is gone and the line says why', () => {
  const f = fx({ device: { state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'failedbass', state: 'Did not work as a Bass sound' })], lastLoad: LOAD_LL(), backWay: 'putBack' } });
  const sc = screenOf(f);
  assert.equal(sc.id, 'decide');
  assert.equal(sc.spots.ans1, null, 'Keep is gone (not timed: it never comes back for this load)');
  assert.equal(sc.result, E.KEEP_FAILED_TEXT);
  assert.equal(bt(sc.spots.ans0), 'addsound.putBack|Put Epic back…', 'the way back stays');
  assert.match(M.where(sc, f.s, f.env), /It did not work, so keeping it is not offered\./);
  // P2 shot decide-failed: no line offers what is hidden. The text and Say what to do name only the way back.
  assert.equal(sc.text, 'Put Epic back before you switch the Orba off.');
  assert.equal(sc.escSay, 'It did not work, so keeping it is not offered. Next: Put Epic back.');
  for (const t of [sc.text, sc.escSay, M.where(sc, f.s, f.env)]) assert.doesNotMatch(t, /keep it|keep Bass1/i);
  // With no way back: the Sounds screen is named instead.
  const none = screenOf(fx({ device: { state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'failedbass', state: 'Did not work as a Bass sound' })], lastLoad: LOAD_LL({ bassBefore: null, backKind: null }), backWay: 'putBack' } }));
  assert.equal(none.id, 'decide');
  assert.equal(none.spots.ans0, null);
  assert.equal(none.text, 'Pick another Bass sound on the Sounds screen before you switch the Orba off.');
  assert.equal(none.escSay, 'It did not work, so keeping it is not offered. Next: pick another Bass sound on the Sounds screen.');
  // A load that worked keeps its words.
  const ok = screenOf(fx({ device: { state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'bass', state: 'Your Bass sound now' })], lastLoad: LOAD_LL(), backWay: 'putBack' } }));
  assert.equal(ok.text, 'Play a few notes to try it. Then keep it, or put Epic back. Decide before you switch the Orba off.');
  assert.equal(ok.escSay, 'Choose: keep Bass1, or Put Epic back.');
});

test('P2 C1: no screen shows a press with a reason: every refused press is hidden (gone, place kept) or not on the screen, and the line says why', () => {
  const extra = Object.values(P2_SOUNDS).map(mk => mk());
  const fixtures = [...ALL().map(x => x.f), ...extra];
  for (const f of fixtures) {
    const sc = screenOf(f);
    for (const { b, at } of pressesOf(sc)) if (b.why) assert.equal(b.gone, true, `${sc.key}: ${vn(b.label)} in ${at} shown with a reason`);
    const m = sc.spots.main;
    if (m?.gone) {
      assert.notEqual(sc.focus, 'main', sc.key); assert.notEqual(sc.focus, 'alt', `${sc.key}: never Alt (SPEC 3.3)`);
      assert.equal(sc.enter, 'where', sc.key);
      const all = `${sc.text} ${sc.result} ${sc.facts} ${sc.list?.msg || ''} ${sc.sayLine || ''}`;
      assert.ok(all.includes(m.why.replace(/\.$/, '')), `${sc.key}: the line says why Main is hidden: ${m.why}`);
      assert.match(M.where(sc, f.s, f.env), /Enter does nothing yet[.:]/, sc.key);
    }
  }
  // The where line says a hidden Main's reason once ("the same sentence once").
  const r = screenOf(fx({ addSound: { draft: READY() }, why: { 'addsound.send': 'Wait until the current job on the Orba finishes.' } }));
  assert.equal(M.where(r, {}, {}).split('Wait until the current job on the Orba finishes.').length - 1, 1);
  assert.equal(M.enterNothing(r), 'Enter does nothing yet.');
  assert.equal(M.enterNothing({ text: '', result: '', spots: { main: { gone: true, why: 'Wait 10 seconds' } } }), 'Enter does nothing yet: Wait 10 seconds.');
  assert.equal(M.enterNothing({ spots: { main: { why: 'x' } } }), '', 'only a hidden Main');
});

test('P2 plain words (8.6): no screen, label, line or Help topic says preset, sample, rung, latch, transcript, "Setup N", "INCEPTION check" or "Add sound screen"', () => {
  const extra = Object.values(P2_SOUNDS).map(mk => ({ name: 'p2', f: mk() }));
  for (const { name, f } of [...ALL().map(x => ({ name: x.name, f: x.f })), ...extra]) {
    const sc = screenOf(f);
    for (const t of textsOf(sc, f)) assert.doesNotMatch(t, PLAIN_P2, `${name}: ${t}`);
    // 4.8: titles and lines say My sounds, never Add sound.
    for (const t of [sc.kicker, sc.title, M.where(sc, f.s, f.env)]) assert.doesNotMatch(t, /\bAdd sound\b/, `${name}: ${t}`);
  }
  // Help: the restart and backups topics name no single sound; restart says what the PC copies cannot do.
  const s = SENDING();
  const restart = M.helpText('restart', s.s, s.V, s.env);
  assert.match(restart, /The copies on this PC \(the Orba backup, the Artiphon folder and My sounds\) cannot repair it\./);
  assert.doesNotMatch(restart, /INCEPTION/);
  const withConnect = fx({ addSound: { mySounds: [connectRow(), connectRow({ id: 'connect:Two_' + 'e'.repeat(32) + '.artipreset', title: 'Two' })] } });
  const backups = M.helpText('backups', withConnect.s, withConnect.V, withConnect.env);
  assert.match(backups, /2 sounds made in Artiphon Connect are in the Artiphon folder on this PC\./);
  assert.doesNotMatch(backups, /INCEPTION/);
  assert.doesNotMatch(M.helpText('backups', s.s, s.V, s.env), /Artiphon folder/, 'none: not said');
  assert.match(M.helpText('keys', s.s, s.V, s.env), /^Key A opens My sounds\./);
});

// =====================================================================================================
// P5 (SPEC 6.7, 4.7; plan 4.1-4.5): the remove screens, the statement's home in ans0, Help topic 11
// =====================================================================================================
const { REMOVE_REFUSALS } = await import('../src/core/install.js');
const RM_AT = new Date(NOW).toISOString();
const NOT_SEEN = Object.freeze({ key: 'notSeen', text: E.RESTART_DUE_TEXT });
/**
 * A P5 fixture: fx() with the engine's remove keys. keys: { [id]: { key, text } | null } give whyNotKey and whyNot
 * (the statement is refused, notSeen, unless keys name it); rs: removeState; info: removeInfo (undefined: 10 files, exact).
 */
function p5({ keys = {}, rs = {}, info, ...o } = {}) {
  const K = { 'addsound.restarted': NOT_SEEN, ...keys };
  const why = (id, args) => {
    if (Object.hasOwn(K, id)) return K[id] ? K[id].text : null;
    if (typeof o.why === 'function') return o.why(id, args);
    return o.why && Object.hasOwn(o.why, id) ? o.why[id] : undefined;
  };
  return fx({ ...o, why, pf: { listedThisRun: true, ...(o.pf || {}) }, env: {
    whyNotKey: id => (Object.hasOwn(K, id) ? K[id] : null),
    removeState: () => ({ removeProven: null, removesPassed: 0, lastRemoveAt: null, firstRemove: null, seen: false, stated: false, bassAfterBack: null, due: false, ...rs }),
    removeInfo: () => (info === undefined ? { title: 'Bass1', fileCount: 10, totalBytes: 1_000_000, presetName: `${ID}.artipreset`, key: null, exact: true } : info),
    ...(o.env || {}) } });
}
const onSound = (r, o = {}) => p5({ ...o, addSound: { mySounds: [r], selected: r.id, ...(o.addSound || {}) }, V: { place: 'sound', ...(o.V || {}) } });
const onRemove = (r, o = {}) => p5({ ...o, addSound: { mySounds: [r], selected: r.id, ...(o.addSound || {}) }, V: { place: 'remove', removeAfter: NOW - 1000, ...(o.V || {}) } });
/** addSound.lastRemove as recordRemove sets it (plan 4.2). */
const LR = (o = {}) => ({ id: ID, title: 'Bass1', mode: 'remove', outcome: 'removed', key: null, hint: null, subject: null, text: null, next: null, n: 10, deleted: 10, left: 0,
  leftFiles: [], leftDifferent: 0, presetThere: true, wouldDelete: 0, totalBytes: 1_000_000, at: RM_AT, mustList: false, firstStop: false, restartDue: true, stopped: false, ...o });
const PC_REMOVED = () => row({ stateKey: 'pc', state: 'On this PC only (removed 7 December 2026)', removed: true, lastResult: 'removed', removedAt: RM_AT, installedAt: null });
const PARTLY_ROW = (k = 9) => row({ stateKey: 'partlyremoved', state: 'Partly removed', lastResult: `partly removed ${k} of 10` });
const REMOVING_ROW = () => row({ stateKey: 'removing', state: 'Removing stopped', lastResult: `removing ${RM_AT}` });
const FIRST = Object.freeze({ id: ID, title: 'Bass1', startedAt: RM_AT, presetGoneAt: RM_AT, finishedAt: null });
const REMOVE_ANS0 = 'wz:removeOpen|Remove from my Orba…';
const LIST_LEFT = 'addsound.listSound|List what is left of Bass1…';
const BASS_NOW = Object.freeze({ 'addsound.remove': { key: 'bassNow', text: 'To remove Bass1, pick another Bass first.' } });
const jobOf = (phase, kind, progress) => ({ phase, kind, current: { id: ID, title: 'Bass1' }, progress });
const P5_CASES = [
  // SOUND (plan 4.1): Remove in ans0 from the places a remove may start from; the statement first whenever it can be said.
  { name: 'p5 sound onorba', f: () => onSound(row()), want: { key: 'sound', main: 'addsound.load|Use Bass1 as my Bass…', alt: 'addsound.hearRow|Hear it on this PC', ans0: REMOVE_ANS0 } },
  { name: 'p5 sound failed', f: () => onSound(row({ stateKey: 'failed', state: 'Did not work', failedAt: RM_AT, failedWhy: 'noAnswer' })), want: { key: 'sound', ans0: REMOVE_ANS0 } },
  { name: 'p5 sound stopped', f: () => onSound(STOPPED_ROW()), want: { key: 'sound', main: 'addsound.resume|Finish sending Bass1…', alt: LIST_LEFT, ans0: REMOVE_ANS0 } },
  { name: 'p5 sound partial', f: () => onSound(row({ stateKey: 'partial', state: 'Cannot be finished' })), want: { key: 'sound', main: null, alt: LIST_LEFT, ans0: REMOVE_ANS0 } },
  { name: 'p5 sound bass', f: () => onSound(row({ stateKey: 'bass', state: 'Your Bass sound now' }), { keys: BASS_NOW }),
    want: { key: 'sound', ans0: null }, more: sc => assert.match(sc.result, /To remove Bass1, pick another Bass first\./) },
  { name: 'p5 sound failedbass', f: () => onSound(row({ stateKey: 'failedbass', state: 'Did not work' }), { keys: BASS_NOW }),
    want: { key: 'sound', ans0: null }, more: sc => assert.match(sc.result, /To remove Bass1, pick another Bass first\./) },
  { name: 'p5 sound restart due', f: () => onSound(row(), { keys: { 'addsound.remove': { key: 'restartDue', text: E.RESTART_DUE_TEXT } } }),
    want: { key: 'sound', ans0: null }, more: sc => assert.ok(sc.result.includes(E.RESTART_DUE_TEXT), sc.result) },
  { name: 'p5 sound plan pending', f: () => onSound(row(), { keys: { 'addsound.remove': { key: 'planPending', text: 'Reading the copy of Bass1 on this PC.' } } }),
    want: { key: 'sound', ans0: null }, more: sc => assert.match(sc.result, /Reading the copy of Bass1 on this PC\./) },
  { name: 'p5 sound gate key keeps Remove', f: () => onSound(row(), { keys: { 'addsound.remove': { key: 'gate', text: E.TICK_TEXT } } }), want: { key: 'sound', ans0: REMOVE_ANS0 } },
  { name: 'p5 sound device key keeps Remove', f: () => onSound(row(), { keys: { 'addsound.remove': { key: 'device', text: 'Plug in your Orba.' } } }), want: { key: 'sound', ans0: REMOVE_ANS0 } },
  { name: 'p5 sound not listed keeps Remove', f: () => onSound(row(), { keys: { 'addsound.remove': { key: 'orbaNotListed', text: E.ORBA_NEXT } } }), want: { key: 'sound', ans0: REMOVE_ANS0 } },
  { name: 'p5 sound statement', f: () => onSound(row(), { rs: { due: true }, keys: { 'addsound.restarted': null } }), want: { key: 'sound', ans0: REMOVE_ANS0 } },
  { name: 'p5 sound pc statement before the Recycle Bin', f: () => onSound(row({ stateKey: 'pc', state: 'On this PC only', installedAt: null }), { rs: { due: true }, keys: { 'addsound.restarted': null } }), want: { key: 'sound', ans0: 'addsound.trash|Move to the Recycle Bin…' } },
  // The review's STATEMENT-HIDES-RECYCLE-BIN: after an unplug and plug back in that no remove needs, the statement
  // could be said but hides neither Remove nor the Recycle Bin.
  { name: 'p5 sound statement not needed keeps Remove', f: () => onSound(row(), { keys: { 'addsound.restarted': null } }), want: { key: 'sound', ans0: REMOVE_ANS0 } },
  { name: 'p5 sound pc statement not needed keeps the Recycle Bin', f: () => onSound(row({ stateKey: 'pc', state: 'On this PC only', installedAt: null }), { keys: { 'addsound.restarted': null } }),
    want: { key: 'sound', ans0: 'addsound.trash|Move to the Recycle Bin…' } },
  { name: 'p5 sound statement for the rule of this row', f: () => onSound(row(), { keys: { 'addsound.restarted': null, 'addsound.remove': { key: 'restartState', text: E.RESTART_STATE_TEXT } } }), want: { key: 'sound', ans0: null } },
  { name: 'p5 sound connect first', f: () => onSound(connectRow({ stateKey: 'onorba', state: 'On your Orba' }), { keys: { 'addsound.remove': { key: 'connectFirst', text: E.CONNECT_FIRST_TEXT } } }),
    want: { key: 'sound', ans0: null }, more: sc => assert.ok(sc.result.includes(E.CONNECT_FIRST_TEXT), sc.result) },
  { name: 'p5 sound removing', f: () => onSound(REMOVING_ROW()), want: { key: 'sound', main: LIST_LEFT, alt: null, ans0: null },
    more: sc => { assert.equal(sc.text, 'Removing Bass1 did not end. Some of its files may still be on your Orba.'); assert.equal(sc.spots.help.args.topic, 'remove'); } },
  { name: 'p5 sound removing, its listing odd', f: () => onSound(REMOVING_ROW(), { addSound: { lastListSound: { id: ID, at: RM_AT, result: 'odd', found: 0, of: 10, versionOk: true, complete: true, changed: null } } }),
    want: { key: 'sound', main: LIST_LEFT, ans0: null },
    more: sc => { assert.equal(sc.text, `The files of Bass1 on your Orba are not the ones this app has, so the app cannot tell what is left of it. Press ${E.LIST_ORBA_LABEL}`); assert.equal(bt(sc.alt), `addsound.listOrba|${E.LIST_ORBA_LABEL}`); } },
  { name: 'p5 sound removing, another sound\'s listing odd', f: () => onSound(REMOVING_ROW(), { addSound: { lastListSound: { id: ID2, at: RM_AT, result: 'odd' } } }),
    want: { key: 'sound', main: LIST_LEFT }, more: sc => assert.equal(sc.text, 'Removing Bass1 did not end. Some of its files may still be on your Orba.') },
  { name: 'p5 sound removing statement', f: () => onSound(REMOVING_ROW(), { rs: { due: true }, keys: { 'addsound.restarted': null } }), want: { key: 'sound', main: LIST_LEFT, ans0: null } },
  // Simple screens review: My sounds has no listing press, so while the Orba changed since it was listed (a List what is
  // left would only say "Press List what is on my Orba… first"), that press takes its spot.
  { name: 'p5 sound removing, the Orba changed since it was listed', f: () => onSound(REMOVING_ROW(), { pf: { orba: { ok: false, detail: 'Changed since it was listed.' } } }),
    want: { key: 'sound', main: `addsound.listOrba|${E.LIST_ORBA_LABEL}`, alt: null, ans0: null } },
  { name: 'p5 sound removing, its listing odd, the Orba changed', f: () => onSound(REMOVING_ROW(), { pf: { orba: { ok: false, detail: 'Changed since it was listed.' } }, addSound: { lastListSound: { id: ID, at: RM_AT, result: 'odd' } } }),
    want: { key: 'sound', main: `addsound.listOrba|${E.LIST_ORBA_LABEL}`, alt: null } },
  { name: 'p5 sound partly removed, the Orba changed since it was listed', f: () => onSound(PARTLY_ROW(3), { rs: { removeProven: RM_AT, removesPassed: 1 }, pf: { orba: { ok: false, detail: 'Changed since it was listed.' } } }),
    want: { key: 'orbawait-orba', main: `addsound.listOrba|${E.LIST_ORBA_LABEL}`, alt: null } },
  { name: 'p5 sound partly removed, first time', f: () => onSound(PARTLY_ROW(), { rs: { firstRemove: FIRST }, keys: { 'addsound.finishRemove': { key: 'restartDue', text: E.RESTART_DUE_TEXT } } }),
    want: { key: 'sound', main: 'addsound.finishRemove|Finish removing Bass1…', alt: LIST_LEFT, ans0: null },
    more: sc => { assert.equal(sc.main.gone, true); assert.equal(sc.result, 'Finish removing Bass1 shows after that.'); assert.ok(!sc.result.includes(E.RESTART_DUE_TEXT));
      assert.equal(sc.text, `First time only: play your Orba. Then, with this app open, unplug it, switch it off and on, and plug it back in. If it starts and the Bass still plays Epic, press ${E.RESTARTED_LABEL}, then Finish removing Bass1….`); } },
  { name: 'p5 sound partly removed, first time, the statement', f: () => onSound(PARTLY_ROW(), { rs: { firstRemove: FIRST, seen: true }, keys: { 'addsound.restarted': null, 'addsound.finishRemove': { key: 'restartState', text: E.RESTART_STATE_TEXT } } }),
    want: { key: 'sound', alt: LIST_LEFT, ans0: null } },
  { name: 'p5 sound partly removed, first time, unplugged', f: () => onSound(PARTLY_ROW(), { device: { status: 'disconnected' }, rs: { firstRemove: FIRST }, keys: { 'addsound.finishRemove': { key: 'device', text: E.usbWhy({ status: 'disconnected' }) } } }),
    want: { key: 'orbawait-usb' } },
  { name: 'p5 sound partly removed', f: () => onSound(PARTLY_ROW(3), { rs: { removeProven: RM_AT, removesPassed: 1 } }),
    want: { key: 'sound', main: 'addsound.finishRemove|Finish removing Bass1…', alt: LIST_LEFT, ans0: null }, more: sc => { assert.equal(sc.text, '3 files of Bass1 are still on your Orba.'); assert.ok(!sc.main.gone); } },
  { name: 'p5 sound removed, on this PC only', f: () => onSound(PC_REMOVED()), want: { key: 'sound', main: 'addsound.resume|Send Bass1 to my Orba…', ans0: 'addsound.trash|Move to the Recycle Bin…' },
    more: sc => assert.ok(sc.text.endsWith('On this PC only (removed 7 December 2026). Not on your Orba.'), sc.text) },
  // REMOVE (Remove 1 of 2): "up to" where fewer files may be there; Main through gated().
  { name: 'p5 remove', f: () => onRemove(row()), want: { key: 'remove', main: 'addsound.remove|Remove', alt: 'wz:place|Keep it', back: 'wz:place|Back', ans0: null },
    more: sc => { assert.equal(sc.title, 'Remove Bass1 from your Orba?'); assert.equal(sc.kicker, 'Remove 1 of 2'); assert.equal(sc.focus, 'main'); assert.equal(sc.help, 'remove');
      assert.equal(sc.text, 'This frees 1.0 MB on your Orba. Bass1 stays on this PC, so you can send it again later.');
      assert.equal(sc.main.args.sure, true, 'this screen is the question: the press does not ask again');
      assert.deepEqual(sc.alt.args, { place: 'sound' }); assert.deepEqual(sc.back.args, { place: 'sound' }); assert.equal(sc.result, ''); assert.equal(M.enterFor(sc), 'main'); } },
  { name: 'p5 remove, up to', f: () => onRemove(STOPPED_ROW(), { info: { title: 'Bass1', fileCount: 10, totalBytes: 1_000_000, presetName: 'x', key: null, exact: false } }), want: { key: 'remove' },
    more: sc => assert.equal(sc.text, 'This frees up to 1.0 MB on your Orba. Bass1 stays on this PC, so you can send it again later.') },
  { name: 'p5 remove, plan not read yet', f: () => onRemove(row(), { info: null }), want: { key: 'remove' },
    more: sc => assert.equal(sc.text, 'Bass1 stays on this PC, so you can send it again later.') },
  { name: 'p5 remove, the four things not asked yet', f: () => onRemove(row(), { pf: { ticked: false } }), want: { key: 'remove', main: 'addsound.remove|Remove' },
    more: sc => { assert.equal(sc.kicker, 'Remove 1 of 2'); assert.equal(sc.text, `This frees 1.0 MB on your Orba. Bass1 stays on this PC, so you can send it again later. ${E.SAFETY_LINE}`); } },
  // Simple removing: no listing in this app run is no extra step; the Remove press lists first by itself.
  { name: 'p5 remove, not listed in this app run', f: () => onRemove(row(), { pf: { listedThisRun: false } }),
    want: { key: 'remove', main: 'addsound.remove|Remove' }, more: sc => assert.ok(!sc.main.gone) },
  { name: 'p5 remove, no version', f: () => onRemove(row(), { keys: { 'addsound.remove': { key: 'orbaNotListed', text: E.ORBA_NEXT } } }), want: { key: 'orbawait-listed', main: `addsound.listOrba|${E.LIST_ORBA_LABEL}` } },
  { name: 'p5 remove, unplugged', f: () => onRemove(row(), { device: { status: 'disconnected' }, keys: { 'addsound.remove': { key: 'device', text: E.usbWhy({ status: 'disconnected' }) } } }), want: { key: 'orbawait-usb' } },
  { name: 'p5 remove, another reason', f: () => onRemove(row(), { keys: { 'addsound.remove': { key: 'bassNow', text: 'To remove Bass1, pick another Bass first.' } } }), want: { key: 'remove' },
    more: sc => { assert.equal(sc.main.gone, true); assert.equal(sc.result, 'To remove Bass1, pick another Bass first.'); assert.equal(M.enterFor(sc), 'where'); } },
  { name: 'p5 remove, Keep it in the confirm', f: () => onRemove(row(), { addSound: { lastRemove: LR({ mode: 'check', outcome: 'checked', deleted: 0, wouldDelete: 10 }) } }), want: { key: 'remove' },
    more: sc => assert.equal(sc.result, 'Nothing was removed.') },
  { name: 'p5 remove, an older result', f: () => onRemove(row(), { addSound: { lastRemove: LR({ at: new Date(NOW - 5000).toISOString() }) } }), want: { key: 'remove' }, more: sc => assert.equal(sc.result, '') },
  { name: 'p5 remove, another sound\'s result', f: () => onRemove(row(), { addSound: { lastRemove: LR({ id: ID2, title: 'Deep' }) } }), want: { key: 'remove' } },
  // RUN: the pre-check reads only; the remove counts files and has no Stop.
  { name: 'p5 run remove check', f: () => p5({ addSound: { mySounds: [row()], selected: ID, job: jobOf('checking', 'removeCheck', { ...E.progressView({ phase: 'check', label: 'Checking Bass1 on the Orba…' }), text: 'Checking Bass1 on the Orba…' }) }, V: { place: 'remove', removeAfter: NOW - 1000 } }),
    want: { key: 'run-remove-check', main: null }, more: sc => { assert.equal(sc.title, 'Checking Bass1 on your Orba'); assert.equal(sc.text, 'It only reads. Nothing is written.'); assert.equal(sc.spots.stop, null); assert.equal(sc.kicker, 'Remove 1 of 2'); } },
  { name: 'p5 run remove', f: () => p5({ addSound: { mySounds: [row()], selected: ID, job: jobOf('removing', 'remove', E.progressView({ phase: 'delete', file: { i: 3, n: 10 }, bytesDone: 3, bytesTotal: 10 })) }, V: { place: 'remove', removeAfter: NOW - 1000 } }),
    want: { key: 'run-remove', main: null }, more: sc => { assert.equal(sc.title, 'Removing Bass1'); assert.equal(sc.progress.line, 'File 3 of 10'); assert.equal(sc.spots.stop, null); assert.equal(sc.text, M.REMOVE_RUN_TEXT);
      assert.equal(M.escapeFor({ phase: 'removing', screen: sc }), 'busy'); assert.match(sc.sayLine, /A remove cannot be stopped\./); assert.equal(sc.kicker, 'Remove 2 of 2'); } },
  { name: 'p5 run list what is left', f: () => p5({ addSound: { mySounds: [row()], selected: ID, job: jobOf('listing', 'listSound', { ...E.progressView({ phase: 'check', label: 'Listing what is left of Bass1…' }), text: 'Listing what is left of Bass1…' }) }, V: { place: 'sound' } }),
    want: { key: 'run-list', main: null }, more: sc => { assert.equal(sc.title, 'Listing what is left of Bass1'); assert.equal(sc.text, 'It only reads. Nothing is written.'); } },
  // REMOVED (Remove 2 of 2) and its variants.
  { name: 'p5 removed', f: () => onRemove(PC_REMOVED(), { addSound: { lastRemove: LR() } }), want: { key: 'removed', main: 'wz:place|Back to my sounds', alt: 'addsound.trash|Move Bass1 to the Recycle Bin…', ans0: null },
    more: sc => { assert.equal(sc.title, 'Bass1 is off your Orba'); assert.equal(sc.kicker, 'Remove 2 of 2');
      assert.match(sc.text, /^Your sounds now use [\d.]+ MB of 200 MB\. Bass1 stays on this PC, so you can send it again later\.$/); } },
  { name: 'p5 removed, a proof due', f: () => onRemove(PC_REMOVED(), { rs: { due: true, lastRemoveAt: RM_AT }, addSound: { lastRemove: LR() } }), want: { key: 'removed', ans0: null },
    more: sc => assert.doesNotMatch(`${sc.text} ${sc.result}`, /off and on/) },
  { name: 'p5 removed, the statement', f: () => onRemove(PC_REMOVED(), { rs: { due: true, seen: true }, keys: { 'addsound.restarted': null }, addSound: { lastRemove: LR() } }), want: { key: 'removed', ans0: null } },
  { name: 'p5 removed, files left', f: () => onRemove(PC_REMOVED(), { addSound: { lastRemove: LR({ leftDifferent: 2, leftFiles: [{ words: 'sound file 3 of 9', different: true }, { words: 'sound file 4 of 9', different: true }] }) } }),
    want: { key: 'removed' }, more: sc => assert.equal(sc.result, '2 sound files on your Orba were not the ones this app has, so they stay: sound file 3 of 9, sound file 4 of 9.') },
  { name: 'p5 removed, nothing there', f: () => onRemove(PC_REMOVED(), { addSound: { lastRemove: LR({ outcome: 'nothing', deleted: 0 }) } }), want: { key: 'removed', main: 'wz:place|Back to my sounds' },
    more: sc => assert.equal(sc.text, 'None of Bass1’s files were on your Orba, so nothing was deleted.') },
  { name: 'p5 removed, first time', f: () => onRemove(PARTLY_ROW(), { rs: { firstRemove: FIRST, due: true }, addSound: { lastRemove: LR({ outcome: 'partly', firstStop: true, deleted: 1, left: 9 }) } }),
    want: { key: 'removed-first', main: 'wz:place|Back to Bass1', alt: null, ans0: null },
    more: sc => { assert.equal(sc.title, 'Bass1 is partly removed'); assert.equal(sc.result, 'Only the settings file of Bass1 was deleted.'); assert.ok(sc.text.startsWith('First time only: play your Orba.'), sc.text); } },
  { name: 'p5 removed, partly', f: () => onRemove(PARTLY_ROW(2), { addSound: { lastRemove: LR({ outcome: 'partly', deleted: 8, left: 2 }) } }),
    want: { key: 'removed-partly', main: 'wz:place|Back to Bass1' }, more: sc => assert.equal(sc.text, '2 files of Bass1 are still on your Orba.') },
  // REFUSED ("Nothing was removed"), a stop and the remove forms.
  { name: 'p5 refused', f: () => onRemove(row(), { addSound: { lastRemove: LR({ mode: 'check', outcome: 'refused', key: 'songUses', subject: 'Mock Song 2', deleted: 0 }) } }), want: { key: 'refused', main: 'wz:place|Back to Bass1', back: 'wz:place|Back', ans0: null },
    more: sc => { assert.equal(sc.title, 'Nothing was removed'); assert.equal(sc.text, 'Mock Song 2 uses Bass1, or a sound with the same name. To be safe, Bass1 stays.'); assert.equal(sc.help, 'remove'); } },
  { name: 'p5 refused, held back', f: () => onRemove(PARTLY_ROW(), { addSound: { lastRemove: LR({ mode: 'check', outcome: 'heldBack', deleted: 0 }) } }),
    want: { key: 'refused', main: 'wz:place|Back to Bass1' }, more: sc => assert.equal(sc.text, M.heldBackText('Bass1')) },
  { name: 'p5 refused, the statement', f: () => onRemove(row(), { keys: { 'addsound.restarted': null }, addSound: { lastRemove: LR({ outcome: 'refused', key: 'bassIsThis', deleted: 0 }) } }), want: { key: 'refused', ans0: null } },
  // The review's REFUSED-AFTER-DELETES: files were deleted before the refusal, or only a listing can tell what is left:
  // never "Nothing was removed". SOUND shows the row's remove form, the refusal's words on its result line.
  { name: 'p5 refused after deletes: SOUND, partly removed', f: () => onRemove(PARTLY_ROW(7), { rs: { removeProven: RM_AT, removesPassed: 1 }, addSound: { lastRemove: LR({ outcome: 'refused', key: 'changedAtDelete', subject: 'sound file 3 of 9', deleted: 3, left: 7 }) } }),
    want: { key: 'sound', main: 'addsound.finishRemove|Finish removing Bass1…' },
    more: sc => { assert.notEqual(sc.title, 'Nothing was removed'); assert.equal(sc.result, M.refusedText(LR({ outcome: 'refused', key: 'changedAtDelete', subject: 'sound file 3 of 9', deleted: 3, left: 7 }), 'Bass1')); assert.doesNotMatch(sc.result, /Nothing was removed/); } },
  { name: 'p5 refused, must list: SOUND, removing stopped', f: () => onRemove(REMOVING_ROW(), { addSound: { lastRemove: LR({ outcome: 'refused', key: 'internal', mustList: true, deleted: 1 }) } }),
    want: { key: 'sound', main: LIST_LEFT }, more: sc => { assert.notEqual(sc.title, 'Nothing was removed'); assert.match(sc.result, /List what is left of Bass1…/); } },
  { name: 'p5 a stopped remove: SOUND after the check', f: () => onRemove(REMOVING_ROW(), { addSound: { lastRemove: LR({ outcome: 'stopped', key: 'internal', mustList: true, stopped: true }) } }),
    want: { key: 'sound', main: LIST_LEFT } },
  // A stop in the pre-check (nothing was deleted, the row still On your Orba): SOUND, never REMOVE's Main again.
  { name: 'p5 a stopped pre-check: SOUND', f: () => onRemove(row(), { addSound: { lastRemove: LR({ mode: 'check', outcome: 'stopped', key: 'internal', deleted: 0, stopped: true }) } }),
    want: { key: 'sound', main: 'addsound.load|Use Bass1 as my Bass…', ans0: REMOVE_ANS0 } },
  { name: 'p5 finish asked, Keep it: SOUND', f: () => onRemove(PARTLY_ROW()), want: { key: 'sound', main: 'addsound.finishRemove|Finish removing Bass1…' } },
  { name: 'p5 Help on the remove place', f: () => onRemove(row(), { V: { place: 'help', helpFrom: 'remove', helpTopic: 'remove' } }), want: { key: 'help-remove', main: 'wz:place|Back to Remove Bass1 from your Orba?' },
    more: sc => { assert.deepEqual(sc.back.args, { place: 'remove' }); assert.equal(sc.helpText, M.REMOVE_HELP_TEXT); } },
];
const P5_ALL = () => P5_CASES.map(c => { const f = c.f(); return { name: c.name, c, f, sc: screenOf(f) }; });

test('P5 (SPEC 6.7, plan 4.1-4.4): every remove screen and place, as the table says', () => {
  for (const { name, c, f, sc } of P5_ALL()) {
    const w = c.want;
    assert.equal(sc.key, w.key, `${name}: key`);
    for (const k of ['main', 'alt', 'ans0', 'ans1', 'back']) if (k in w) assert.equal(bt(sc.spots[k]), w[k], `${name}: ${k}`);
    c.more?.(sc, f);
  }
});

test('P5: Remove is never Main and never Alt on SOUND; ans0 is never what Enter or the automatic focus presses', () => {
  const targets = [...Object.values(E.BACK_TARGET), ...ORBA_IDS, ...M.OWN_CONFIRM_IDS, 'addsound.remove', 'addsound.restarted'];
  for (const { name, f, sc } of P5_ALL()) {
    if (sc.id === 'sound') {
      for (const n of ['main', 'alt']) {
        const b = sc.spots[n];
        assert.ok(!b || (b.id !== 'addsound.remove' && b.wz !== 'removeOpen'), `${name}: ${n} is ${b?.id || b?.wz}`);
      }
      const a = sc.spots.ans0;
      if (a) assert.ok(a.wz === 'removeOpen' || a.id === 'addsound.restarted' || a.id === 'addsound.trash', `${name}: ans0 ${a.id || a.wz}`);
    }
    assert.ok(!M.ANSWER_SPOTS.includes(sc.focus), `${name}: focus ${sc.focus}`);
    assert.ok(['main', 'where'].includes(M.enterFor(sc)), name);
    for (const t of targets) assert.ok(!M.ANSWER_SPOTS.includes(M.goBackSpot(sc, t)), `${name}: go back to ${t}`);
    // Enter on the frame never presses ans0: with Main hidden it says where you are.
    if (sc.spots.main?.gone) assert.equal(M.enterFor(sc), 'where', name);
    assert.ok(M.where(sc, f.s, f.env), name);
  }
  // Without the engine's remove keys (part 1's env) SOUND has no remove press at all: the Recycle Bin rule, as before.
  const old = fx({ addSound: { mySounds: [row()], selected: ID }, V: { place: 'sound' } });
  assert.equal(screenOf(old).spots.ans0, null);
  assert.ok(screenOf(old).result.includes(E.TRASH_ON_ORBA_WHY), screenOf(old).result);
  // ... and the remove place is SOUND there.
  assert.equal(screenOf(fx({ addSound: { mySounds: [row()], selected: ID }, V: { place: 'remove', removeAfter: NOW } })).key, 'sound');
  // No sound chosen: My sounds.
  assert.equal(screenOf(p5({ addSound: { mySounds: [row()], selected: null }, V: { place: 'remove' } })).id, 'sounds');
  // An engine whose whyNotKey throws: Remove is hidden (a refusal), never shown by mistake.
  const thrown = onSound(row(), { env: { whyNotKey: id => { if (id === 'addsound.remove') throw new Error('x'); return id === 'addsound.restarted' ? NOT_SEEN : null; } } });
  assert.equal(screenOf(thrown).spots.ans0, null);
  assert.match(screenOf(thrown).result, /This cannot run now\. See Diagnostics\./);
});

test('P5: the invariants on every remove screen (places, words, sizes, presses, the report spot)', () => {
  const view = VIEW_SRC();
  const body = view.slice(view.indexOf('async function doWz(p)'), view.indexOf('// ---- ORBAWAIT-connect "Check again"'));
  const cases = new Set([...body.matchAll(/case '(\w+)':/g)].map(m => m[1]));
  const ids = ENGINE_IDS();
  for (const { name, sc, f } of P5_ALL()) {
    for (const { b, at } of pressesOf(sc)) {
      if (ORBA_IDS.has(b.id)) assert.ok(['main', 'alt'].includes(at) && M.CONFIRMED_IDS.includes(b.id), `${name}: ${b.id} in ${at}`);
      if (M.OWN_CONFIRM_IDS.includes(b.id)) assert.ok(at === 'main' || at === 'alt', `${name}: ${b.id} in ${at}`);
      assert.notEqual(b.id, 'addsound.restarted', `${name}: simple removing never offers the off-and-on statement`);
      if (b.wz) assert.ok(cases.has(b.wz), `${name}: ${vn(b.label)} (${b.wz}) has no case in doWz`);
      if (b.id) assert.ok(ids.has(b.id), `${name}: ${b.id}`);
      if (b.aria) assert.ok(b.aria.startsWith(vn(b.label)), name);
    }
    const names = pressesOf(sc).map(({ b }) => vn(b.label));
    assert.equal(new Set(names).size, names.length, `${name}: ${names.join(' | ')}`);
    for (const t of textsOf(sc, f)) {
      assert.doesNotMatch(t, BANNED, `${name}: ${t}`);
      assert.doesNotMatch(t, PLAIN_P2, `${name}: ${t}`);
      assert.doesNotMatch(t, /undefined|\bnull\b|\[object|NaN|internal:|[0-9a-f]{32}/, `${name}: ${t}`);
    }
    assert.doesNotMatch(M.where(sc, f.s, f.env), /\.\s*\./, `${name}: no sentence ends with two dots`);
    assert.ok(sc.kicker && sc.title, name);
    assert.ok(sc.title.length <= 40, `${name}: title "${sc.title}"`);
    if (!sc.block) assert.ok(sc.text.length <= 240, `${name}: text ${sc.text.length}`);
    if (sc.main) assert.ok(sc.main.label.length <= 60, `${name}: main "${sc.main.label}"`);
    assert.equal(!!sc.report, M.REPORT_SCREENS.includes(sc.id), `${name}: ${sc.id}`);
  }
  // The widest name the Orba takes (9 letters) and a longer Bass name: the remove texts still fit.
  const W = 'WWWWWWWWW', wide = r => ({ ...r, title: W });
  for (const f of [onRemove(wide(row())), onRemove(wide(PARTLY_ROW()), { device: { state: { bassName: 'Orba 2 Bass' } }, rs: { firstRemove: { ...FIRST, title: W } }, addSound: { lastRemove: LR({ title: W, outcome: 'partly', firstStop: true }) } }),
    onSound(wide(PARTLY_ROW()), { device: { state: { bassName: 'Orba 2 Bass' } }, rs: { firstRemove: { ...FIRST, title: W } } }),
    onRemove(wide(PARTLY_ROW()), { addSound: { lastRemove: LR({ title: W, outcome: 'heldBack' }) } }),
    onRemove(wide(PC_REMOVED()), { addSound: { lastRemove: LR({ title: W }) } })]) {
    const sc = screenOf(f);
    assert.ok(sc.title.length <= 40, sc.title);
    assert.ok(sc.text.length <= 240, `${sc.key}: ${sc.text.length} ${sc.text}`);
    if (sc.main) assert.ok(sc.main.label.length <= 60, sc.main.label);
  }
});

test('P5 REFUSED (SPEC 6.7, plan 4.3-4.4): a text for every reason key, never a key, an internal message or a file name', () => {
  const keys = [...REMOVE_REFUSALS, 'onlyDifferent', 'notStarted', 'restartDue', 'restartState', 'bassNow'];
  const seen = new Map();
  const kinds = [...keys.map(k => [k, {}]), ['bassUnsure', { hint: 'bassLike' }], ['bassUnsure', { hint: 'bassNotPlain' }], ['restartDue', { hint: 'timeUnread' }],
    ['restartDue', { hint: 'bassNotAnother' }], ['internal', { mustList: true }], ['notStarted', { text: 'The Orba was unplugged.', next: 'Plug it in and try again.' }],
    ['otherUses', { subject: 'Other Bass' }], ['songUnread', { subject: 'Mock Song 3' }], ['changedAtDelete', { subject: 'sound file 3 of 9' }]];
  for (const [key, o] of kinds) {
    const lr = LR({ outcome: 'refused', key, deleted: 0, ...o });
    const t = M.refusedText(lr, 'Bass1');
    assert.ok(t && t.length > 10, `${key}: ${t}`);
    assert.notEqual(t, 'The app did not remove it.', `${key}: its own text`);
    // Never a key (camelCase), an 'internal: …' message, a file name or a 32-hex id.
    assert.doesNotMatch(t, /\b[a-z]+[A-Z][A-Za-z]*\b|internal:|\.artipreset|\.wav\b|[0-9a-f]{32}/, `${key}: ${t}`);
    assert.doesNotMatch(t, PLAIN_P2, `${key}: ${t}`);
    const sc = screenOf(onRemove(row(), { addSound: { lastRemove: lr } }));
    if (o.mustList) {
      // REFUSED-AFTER-DELETES: only a listing can tell what is left, so never "Nothing was removed": SOUND, the words on its line.
      assert.equal(sc.key, 'sound', key);
      assert.equal(sc.result, t, key);
    } else {
      assert.equal(sc.key, 'refused', key);
      assert.equal(sc.text, t, key);
      assert.equal(bt(sc.main), 'wz:place|Back to Bass1', key);
    }
    if (!Object.keys(o).length || o.hint) seen.set(`${key}${o.hint ? `/${o.hint}` : ''}`, t);
  }
  // The texts the SPEC and the plan name.
  assert.equal(M.refusedText(LR({ outcome: 'refused', key: 'notPlain' }), 'Bass1'), 'Bass1 has signs in its files that this app cannot check, so it cannot remove it.');
  assert.equal(seen.get('bassIsThis'), 'Pick another Bass first.');
  assert.equal(seen.get('bassChanged'), 'Pick another Bass first.');
  assert.equal(seen.get('bassUnread'), 'The app could not read which sound is your Bass. Try again in a moment.');
  assert.equal(seen.get('presetDiffers'), 'The files on your Orba are not the ones this app has.');
  assert.equal(seen.get('extraFile'), 'The files on your Orba are not the ones this app has.');
  assert.equal(seen.get('onlyDifferent'), 'The files on your Orba are not the ones this app has.');
  assert.equal(seen.get('restartDue'), E.RESTART_DUE_TEXT);
  assert.equal(seen.get('restartState'), E.RESTART_STATE_TEXT);
  assert.equal(seen.get('restartDue/timeUnread'), E.timeUnreadText('Bass1'));
  assert.equal(seen.get('guards'), 'The app could not read your Orba’s list of built-in files.');
  assert.equal(seen.get('noPcCopy'), 'The copy on this PC is missing, so the app cannot check the Orba’s files.');
  assert.equal(seen.get('stateUnread'), 'The app could not read your Orba’s saved settings.');
  assert.equal(seen.get('notMine'), 'This is not one of your sounds that the app can remove.');
  assert.equal(seen.get('factory'), 'Bass1 is one of your Orba’s own sounds.');
  assert.match(seen.get('orbaChanged'), /^Your Orba changed since it was listed\. Press List what is on my Orba… first\.$/);
  assert.equal(seen.get('internal'), 'The app stopped the remove: something in it was not as expected.');
  assert.equal(M.refusedText(LR({ outcome: 'refused', key: 'internal', mustList: true, left: 3 }), 'Bass1'),
    'The app stopped the remove: something in it was not as expected. Press List what is left of Bass1… to see what is still there.', 'never a count after internal');
  assert.equal(M.refusedText(LR({ outcome: 'refused', key: 'notStarted', text: 'The Orba was unplugged.', next: 'Plug it in and try again.' }), 'Bass1'), 'The Orba was unplugged. Plug it in and try again.');
  assert.equal(M.refusedText(LR({ outcome: 'refused', key: 'otherUses', subject: 'Other Bass' }), 'Bass1'), 'Other Bass uses Bass1’s sound files.');
  assert.equal(M.refusedText(LR({ outcome: 'refused', key: 'changedAtDelete', subject: 'sound file 3 of 9' }), 'Bass1'), 'Sound file 3 of 9 changed on your Orba just before it was to be removed, so it stayed.');
  // The over-refusals (plan 4.4) say the app keeps the sound to be safe.
  for (const k of ['stateUses', 'songUses', 'otherUnread', 'songUnread']) assert.match(seen.get(k), /To be safe, Bass1 stays\.$/, k);
  assert.match(seen.get('bassUnsure/bassLike'), /Pick a Bass whose name does not start like Bass1’s\.$/);
  assert.match(seen.get('bassUnsure/bassNotPlain'), /Pick another Bass first\.$/);
  assert.match(seen.get('restartDue/bassNotAnother'), /must play another Bass than Bass1\./);
  // The engine says the same notPlain words where Remove is hidden (planKeyText).
  assert.equal(E.planKeyText('notPlain', 'Bass1'), M.refusedText(LR({ outcome: 'refused', key: 'notPlain' }), 'Bass1'));
  // heldBack: its own text, naming both presses.
  assert.equal(M.heldBackText('Bass1'), `Bass1’s settings file is already gone. First time only: play your Orba. Then, with this app open, unplug it, switch it off and on, and plug it back in. Then press ${E.RESTARTED_LABEL}, and Finish removing Bass1….`);
});

test('P5 Help and words (SPEC 4.7, 6.7 C5): 11 topics, topic remove, the space, stop and update words, tick statement 4', () => {
  assert.equal(M.HELP_TOPICS.length, 11);
  const tp = M.HELP_TOPICS.find(t => t.key === 'remove');
  assert.equal(tp.title, 'Removing a sound');
  assert.equal(M.HELP_TOPICS.indexOf(tp), 7, 'after Space on your Orba');
  const f = SENDING();
  const text = M.helpText('remove', f.s, f.V, f.env);
  assert.equal(text, M.REMOVE_HELP_TEXT);
  // Simple removing: the two presses, what is checked, the Bass, and that the PC copy stays; no off and on.
  assert.match(text, /press Remove from my Orba…, then Remove\./);
  assert.match(text, /no song, saved slot or other sound uses it/);
  assert.match(text, /A sound that is your Bass, Lead or Chord now cannot be removed: pick another one for that part first\./, 'R2: every part');
  assert.doesNotMatch(text, /off and on/);
  assert.match(text, /The copy on this PC stays in My sounds, so you can send it again later\.$/);
  assert.doesNotMatch(text, PLAIN_P2);
  assert.doesNotMatch(text, BANNED);
  assert.match(M.helpText('space', f.s, f.V, f.env), / Removing a sound from your Orba frees its space\.$/);
  assert.equal(M.HELP_TOPICS.find(t => t.key === 'stop').title, 'If a send, load or remove stops early');
  assert.match(M.helpText('stop', f.s, f.V, f.env), /After a remove, press List what is left: it only reads\.$/);
  assert.match(E.UPDATE_HELP_TEXT, /before it sends, uses, checks or removes one of your sounds\./);
  assert.equal(E.TICK_STATEMENTS[3], 'I will keep my hands off the cable while the app sends, loads or removes a sound.');
  // Help opens at 'remove' from every remove screen, and from ORBAWAIT-listed.
  for (const { name, sc } of P5_ALL()) {
    if (['remove', 'removed', 'refused'].includes(sc.id) || sc.key === 'orbawait-listed') assert.equal(sc.spots.help?.args?.topic, 'remove', name);
  }
  assert.equal(M.helpTopicFor({ id: 'removed', key: 'removed-first' }), 'remove');
  assert.equal(M.helpTopicFor({ id: 'orbawait', key: 'orbawait-listed' }), 'remove');
  // Help from the remove place goes back there (helpFrom 'remove').
  assert.equal(M.helpFrom({ helpFrom: 'remove' }), 'remove');
});

test('P5 (view): the remove keys reach the model; Remove {t}… opens the remove place; Finish removing shows its result there', () => {
  const view = VIEW_SRC();
  assert.match(view, /whyNotKey: \(id, args\) => \{ try \{ return eng\.whyNotKey\(id, args\) \|\| null; \} catch \(e\) \{ console\.error\(e\); return \{ key: 'other', text: 'This cannot run now\. See Diagnostics\.' \}; \} \}/);
  assert.match(view, /removeState: \(\) => \{ try \{ return eng\.removeState\?\.\(\) \|\| null;/);
  assert.match(view, /removeInfo: id => \{ try \{ return eng\.removeInfo\?\.\(id\) \|\| null;/);
  assert.match(view, /case 'removeOpen': if \(a\.id && A\(\)\.selected !== a\.id\) return; V\.place = 'remove'; V\.removeAfter = Date\.now\(\); break;/);
  assert.match(view, /const finishFrom = p\.id === 'addsound\.finishRemove' && V\.place === 'sound' \? A\(\)\.selected \?\? null : undefined;\n\s+if \(finishFrom !== undefined\) \{ V\.place = 'remove'; V\.removeAfter = Date\.now\(\); \}/);
  // The review's STALE-REMOVE-PLACE-AFTER-FINISH-CANCEL: a Finish removing with no result of its own (Keep it, or
  // refused before the run) goes back to SOUND, in the press's finally (also when the press throws).
  const fin = view.slice(view.indexOf('} finally {', view.indexOf('const finishFrom')));
  assert.match(fin.slice(0, 900), /if \(finishFrom !== undefined && V\.place === 'remove'\) \{\n\s+const lr = A\(\)\.lastRemove;\n\s+if \(!\(lr && lr\.id === finishFrom && Date\.parse\(lr\.at\) >= V\.removeAfter\)\) V\.place = 'sound';\n\s+\}/);
  // A sound moved to the Recycle Bin from REMOVED goes back to the list too.
  assert.match(view, /if \(trashed && V\.place === 'remove' && !\(A\(\)\.mySounds \|\| \[\]\)\.some\(r => r\.id === trashed\)\) V\.place = 'sound';\n\s+if \(trashed && V\.place === 'sound' && /);
});

test('P5 (SPEC 8.2): every remove shot has a recipe from MINE, with the screen, the confirm and the place it must show; the recipe only presses', () => {
  const want = {
    remove: ['mine', 'remove'], 'run-remove-check': ['mine', 'run-remove-check'], 'run-remove': ['mine', 'run-remove'], removed: ['mine', 'removed'],
    'refused-bass': ['mine', 'refused'], 'refused-song': ['mine', 'refused'],
    'sound-removehidden': ['mine', 'sound', false, null, 'bass'], 'stop-remove': ['mine', 'stop-wait'],
  };
  for (const [n, w] of Object.entries(want)) assert.deepEqual(VIEW.SHOTS[n], w, n);
  // Simple removing: no shot of a second question, a first remove or the off-and-on statement.
  for (const n of ['remove-confirm', 'removed-first', 'partly-removed', 'finish-confirm', 'restart-confirm', 'refused-restart']) assert.equal(VIEW.SHOTS[n], undefined, n);
  assert.deepEqual(VIEW.parseShot('C:/x/mysounds-run-remove-check-1360x860.png'), { name: 'run-remove-check', raw: 'run-remove-check', focus: false });
  const src = readFileSync(new URL('../src/renderer/views/mysounds.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('  async function removeWalk(to) {'), src.indexOf('  // ---- what the capture should show'));
  assert.ok(body.length > 1000, 'removeWalk is there');
  // Only on the simulated Orba; the remove, the statement and the finish are pressed as a user does (the spots and the
  // confirm's Yes), never called on the engine. removeInfo only reads the plan cache.
  assert.match(body, /if \(!ctx\.flags\?\.mock \|\| !t\?\.fs\) \{ log\(`\$\{want\.name\} needs --mock \(the simulated Orba\)`\); return; \}/);
  assert.deepEqual([...body.matchAll(/engines\.addsound\?\.(\w+)/g)].map(m => m[1]).filter(n => n !== 'removeInfo'), []);
  assert.doesNotMatch(body, /actions\.|\.run\(|deleteFile|removeAndVerify|host\.sounds|settings/);
  assert.match(src, /async function mineWalk\(to\) \{\n    if \(REMOVE_SHOTS\.has\(to\)\) return removeWalk\(to\);/);
});

// ---- Simple screens (2026-12-07): swap then remove, hear it, no list press, the four things in the confirm ----
const OLD_ROW = (o = {}) => row({ id: ID2, title: 'Deep', stateKey: 'onorba', state: 'On your Orba', ...o });
const SWAPPED = (o = {}) => ({ device: { state: { bassName: 'Bass1' } },
  addSound: { mySounds: [row({ stateKey: 'bass', state: 'Your Bass sound now' }), OLD_ROW(o.old)], lastLoad: LOAD_LL({ decision: 'kept', backKind: 'mine', backRef: ID2, bassBefore: 'Deep', ...(o.ll || {}) }) } });
test('simple: after a swap, the new Bass screen and Done offer to remove the old sound', () => {
  const s1 = screenOf(onSound(row({ stateKey: 'bass', state: 'Your Bass sound now' }), SWAPPED()));
  assert.equal(s1.place, 'bass');
  assert.match(s1.text, /Bass1 is your Bass\. Deep is still on your Orba\.$/);
  assert.equal(bt(s1.ans0), 'wz:removeOld|Remove Deep from my Orba…'); assert.deepEqual(s1.ans0.args, { id: ID2 }); assert.equal(s1.ans0.cls, 'danger');
  assert.equal(bt(s1.main), 'addsound.hearRow|Hear it on this PC', 'Main hears the Bass on this PC');
  const done = screenOf(p5({ ...SWAPPED(), addSound: { ...SWAPPED().addSound, draft: READY(), selected: ID } }));
  assert.equal(done.key, 'donekept');
  assert.equal(done.text, 'Your Orba starts with it next time too. Deep is still on your Orba.');
  assert.equal(bt(done.ans0), 'wz:removeOld|Remove Deep from my Orba…');
  // No offer: the old Bass came from the library, the answer was Put back, the old sound is gone or not removable.
  const none = [
    ['library way back', SWAPPED({ ll: { backKind: 'library', backRef: 'Orba2Bass_x.artipreset' } })],
    ['put back', SWAPPED({ ll: { decision: 'putBack' } })],
    ['the old one is on this PC only', SWAPPED({ old: { stateKey: 'pc', state: 'On this PC only' } })],
  ];
  for (const [name, o] of none) {
    const sc = screenOf(onSound(row({ stateKey: 'bass', state: 'Your Bass sound now' }), o));
    assert.notEqual(sc.ans0?.wz, 'removeOld', name); assert.equal(sc.text.includes('still on your Orba'), false, name);
  }
  const refused = screenOf(onSound(row({ stateKey: 'bass', state: 'Your Bass sound now' }), { ...SWAPPED(), keys: { 'addsound.remove': { key: 'inUse', text: 'A song uses Deep.' } } }));
  assert.notEqual(refused.ans0?.wz, 'removeOld', 'a remove the engine refuses for good is not offered');
  // The view's removeOld: chooses the old row and opens its Remove screen.
  const src = VIEW_SRC();
  assert.match(src, /case 'removeOld':\n\s+await clearDraft\(\); V\.soundFocus = a\.id \|\| null; await run\('addsound\.select', \{ id: a\.id \}\);\n\s+if \(A\(\)\.selected === a\.id\) \{ V\.place = 'remove'; V\.removeAfter = Date\.now\(\); \}/);
});
test('simple: a sound on the Orba has Hear it beside Use; My sounds has no list press; no Ready line', () => {
  const on = screenOf(onSound(row()));
  assert.equal(bt(on.main), 'addsound.load|Use Bass1 as my Bass…'); assert.equal(bt(on.alt), 'addsound.hearRow|Hear it on this PC');
  const list = screenOf(fx({ addSound: { mySounds: [row()] }, V: { place: 'sounds' } }));
  assert.equal(list.key, 'sounds'); assert.equal(list.alt, null);
  for (const sc of [on, screenOf(SENDING()), screenOf(fx({ addSound: { draft: READY(), mySounds: [row()] } }))]) assert.ok(!/^Ready: /.test(sc.facts || ''), sc.key);
  assert.equal(M.facts || '', ''); assert.equal(M.factWords, undefined);
});
test('simple: the four things are never a screen; the Remove screen says them until they were asked', () => {
  assert.equal(screenOf(SENDING({ pf: { ticked: false } })).key, 'send');
  assert.equal(screenOf(onSound(row(), { pf: { ticked: false } })).key, 'sound');
  const first = screenOf(onRemove(row(), { pf: { ticked: false } }));
  assert.equal(first.key, 'remove'); assert.ok(first.text.endsWith(` ${E.SAFETY_LINE}`), first.text);
  assert.ok(!screenOf(onRemove(row())).text.includes(E.SAFETY_LINE));
  assert.match(E.SAFETY_LINE, /no hub/); assert.match(E.SAFETY_LINE, /Bluetooth/);
});
test('simple: between a new sound\'s send and its load (loadNext), RUN stays up as the load, never USE or the send\'s Done', () => {
  const f = fx({ addSound: { draft: READY(), mySounds: [row()], loadNext: ID,
    job: { phase: 'idle', kind: 'install', current: { id: ID, title: 'Bass1' }, progress: { done: true, text: 'Bass1 is on your Orba. Every file was checked. Nothing is loaded yet.' } } } });
  const sc = screenOf(f);
  assert.equal(sc.key, 'run-load');
  assert.equal(sc.title, 'Loading Bass1 on your Orba');
  assert.equal(sc.kicker, 'New sound 4 of 4');
  assert.equal(sc.progress.valueText, 'Starting');
  assert.doesNotMatch(`${sc.progress.line} ${sc.sayLine}`, /Nothing is loaded/);
  // Without loadNext: USE, as before.
  assert.equal(screenOf(fx({ addSound: { draft: READY(), mySounds: [row()] } })).key, 'use');
});

// ---- R2: the PART screen and the part words (DESIGN C1, C4; ADDENDUM 4) ----------------------------------
test('R2 part words: SEND, USE, DECIDE, DONE, SOUND and REFUSED name the sound\'s own part; badges read "{Part} now"', () => {
  const LEAD_ID = 'Wob_' + 'e'.repeat(32);
  const lead = (o = {}) => row({ id: LEAD_ID, title: 'Wob', part: 'lead', ...o });
  // SEND of a new Lead sound: the load after it is its Lead (no first-time checks in this env).
  const send = screenOf(fx({ addSound: { draft: READY({ name: 'Wob', nameStem: 'Wob', part: 'lead' }) } }));
  assert.equal(send.key, 'send');
  assert.equal(send.text, 'Note A1 (55.0 Hz), 2.0 s of sound. The app saves it on this PC, sends every file to the Orba, reads each one back, then uses it as your Lead so you can try it.');
  // With the first-time checks (env.firstFor): nothing is loaded in this step.
  const first = screenOf(fx({ addSound: { draft: READY({ name: 'Wob', nameStem: 'Wob', part: 'lead' }) }, env: { firstFor: p => p === 'lead' } }));
  assert.equal(first.text, 'Note A1 (55.0 Hz), 2.0 s of sound. The app saves it on this PC, sends every file to the Orba, reads each one back. Nothing is loaded yet. The first Lead sound from this app is loaded in its own step.');
  // USE.
  const use = screenOf(fx({ device: { state: { leadName: 'Saw' } }, addSound: { draft: READY({ name: 'Wob', nameStem: 'Wob', part: 'lead' }), mySounds: [lead()] } }));
  assert.equal(use.key, 'use');
  assert.equal(use.title, 'Use Wob as your Lead');
  assert.equal(bt(use.main), 'addsound.load|Use Wob as my Lead…');
  assert.equal(use.result, 'Your Lead sound now: Saw.');
  assert.match(use.text, /load it as your Lead sound to try it/);
  // DECIDE of a Lead load.
  const ll = LOAD_LL({ id: LEAD_ID, title: 'Wob', part: 'lead', backKind: null, bassBefore: '' });
  const dec = screenOf(fx({ device: { state: { leadName: 'Wob' } }, addSound: { draft: READY({ name: 'Wob', nameStem: 'Wob', part: 'lead' }), mySounds: [lead({ stateKey: 'bass', state: 'Your Lead sound now' })], lastLoad: ll } }));
  assert.equal(dec.id, 'decide');
  assert.equal(dec.title, 'Wob is your Lead now');
  assert.match(dec.text, /pick another Lead sound on the Sounds screen/);
  assert.equal(dec.kicker, 'New sound 4 of 4');
  const other = screenOf(fx({ device: { state: { leadName: 'Wob' } }, addSound: { mySounds: [lead({ stateKey: 'bass' })], lastLoad: ll } }));
  assert.equal(other.kicker, 'Try your new Lead');
  // DONEKEPT of a Lead sound.
  const kept = screenOf(fx({ device: { state: { leadName: 'Wob' } }, addSound: { draft: READY({ name: 'Wob', nameStem: 'Wob', part: 'lead' }), mySounds: [lead({ stateKey: 'bass' })], lastLoad: { ...ll, decision: 'kept' } } }));
  assert.equal(kept.key, 'donekept');
  assert.equal(kept.title, 'Wob is your Lead sound');
  // DONEBACK names the Lead the Orba reports.
  const back = screenOf(fx({ device: { state: { leadName: 'Saw' } }, addSound: { draft: READY({ name: 'Wob', nameStem: 'Wob', part: 'lead' }), mySounds: [lead({ stateKey: 'onorba' })], lastLoad: { ...ll, decision: 'putBack', bassBefore: 'Saw' } } }));
  assert.equal(back.key, 'doneback');
  assert.equal(back.title, 'Saw is your Lead again');
  assert.equal(bt(back.alt), 'addsound.load|Use Wob as my Lead…');
  // SOUND of a Lead sound on the Orba.
  const plan = M.soundPlan(lead(), { A: {}, env: {}, ll: null, dev: { state: {} } });
  assert.equal(plan.main.label, 'Use Wob as my Lead…');
  assert.equal(M.soundPlan(lead({ stateKey: 'bass' }), { A: {}, env: {}, ll: null, dev: { state: {} } }).text, 'Wob is your Lead.');
  // REFUSED: the remove's "pick another" names the row's part.
  assert.equal(M.refusedText({ key: 'bassNow' }, 'Wob', 'lead'), 'Pick another Lead first.');
  assert.equal(M.refusedText({ key: 'bassNow' }, 'Bass1'), 'Pick another Bass first.', 'a row with no part is a Bass one');
  assert.match(M.refusedText({ key: 'bassUnsure' }, 'Wob', 'chord'), /^The name of your Chord now starts like Wob’s/);
  // The stock way back of a Chord load.
  assert.equal(M.stockStep5Text({ title: 'Pad', part: 'chord', bassBefore: '' }), 'Pad is your Chord sound now. The old Chord is not known. Use the stock Chord, or keep Pad.');
  // Badges: "{Part} now" on the sound its part plays now, lit by that state (never by the words).
  const bass = row({ stateKey: 'bass', state: 'Your Bass sound now' });
  const deep = row({ id: ID2, title: 'Deep', stateKey: 'onorba' });
  const sc = screenOf(fx({ addSound: { mySounds: [bass, lead({ stateKey: 'bass', state: 'Your Lead sound now' }), deep] }, V: { place: 'sounds' } }));
  const cells = sc.list.cells.filter(Boolean);
  assert.deepEqual(cells.map(c => c.badge), ['Bass now', 'Lead now', 'On your Orba']);
  assert.deepEqual(cells.map(c => c.lit), [true, true, false]);
  assert.deepEqual(cells.map(c => c.part), ['bass', 'lead', 'bass'], 'the cover colour of each part');
  assert.equal(M.BADGE.bass, 'Bass now');
  // R4: a Lead or Chord tile says its part in words, line and name (a colour alone never says it); a Bass tile's are as before.
  assert.equal(cells[1].line, 'Lead · A1', 'part and note only: the line fits the tile');
  assert.equal(cells[0].line, 'A1 · 1.0 MB', 'a Bass tile: note and size, as before');
  assert.match(cells[1].aria, /^Wob\. Lead sound\. /);
  assert.doesNotMatch(`${cells[0].line} ${cells[0].aria} ${cells[2].line} ${cells[2].aria}`, /Bass sound\.|\bBass ·/);
  const chord = screenOf(fx({ addSound: { mySounds: [lead({ part: 'chord', stateKey: 'onorba', state: 'On your Orba' })] }, V: { place: 'sounds' } })).list.cells[0];
  assert.match(chord.line, /^Chord\b/);
  assert.match(chord.aria, /^Wob\. Chord sound\. On your Orba\./);
});

test('R2 oldBassOffer: the swap\'s old sound is offered for removing only when it is of the same part', () => {
  const OLD = 'Old_' + 'f'.repeat(32);
  const removable = { whyNotKey: () => null };
  const c = (oldPart, selPart) => ({ ll: { id: ID, decision: 'kept', backKind: 'mine', backRef: OLD }, env: removable,
    A: { mySounds: [row({ id: OLD, title: 'Old', stateKey: 'onorba', part: oldPart }), row({ part: selPart, stateKey: 'bass' })] } });
  const sel = p => row({ part: p, stateKey: 'bass' });
  assert.equal(M.oldBassOffer(c('bass', 'bass'), sel('bass'))?.title, 'Old');
  assert.equal(M.oldBassOffer(c('lead', 'lead'), sel('lead'))?.title, 'Old');
  assert.equal(M.oldBassOffer(c('bass', 'lead'), sel('lead')), null, 'a Bass is not the old Lead');
  assert.equal(M.oldBassOffer(c(undefined, 'chord'), sel('chord')), null);
});

test('R2 PART in the view: square cells from the same grid, the part colour, the badge light by state, no greyed parts', () => {
  const view = VIEW_SRC();
  assert.match(view, /case 'partPick': \{/);
  assert.match(view, /await run\('addsound\.partPick', \{ part: a\.part \}\);/);
  assert.match(view, /klass\(b\._badge, `as-badge\$\{c\.lit \? ' lit' : c\.cls === 'warn' \? ' warn' : ''\}`\);/);
  assert.match(view, /b\._cover\.style\.background = c\.part \? artColor\(c\.part\) : '';/);
  assert.match(view, /\.as \{ --lead-flat: #8f949b; \}/, 'Lead is a neutral grey here too (the global --lead is lavender)');
  assert.doesNotMatch(view, /BADGE\.bass/);
  assert.match(view, /const FLOW_IDS = new Set\(\['send', 'part', /);
  assert.match(view, /'aria-label': 'Name for the new sound'/);
  assert.match(view, /\.replace\(\/\^\(New sound 1 of \\d\) · /);
  assert.equal(VIEW.SHOTS.part[1], 'part');
  // Every PART cell can be pressed (a part that does not fit is not in the list at all).
  for (const f0 of [30, 55, 110, 200, 440, 1000]) {
    const sc = screenOf(fx({ addSound: { draft: PART_DRAFT(f0) } }));
    assert.equal(sc.id, 'part', String(f0));
    assert.ok(sc.list.cells.length >= 1 && sc.list.cells.every(x => x && !x.why && !x.gone), String(f0));
    assert.deepEqual(sc.list.cells.map(x => x.args.part), E.draftParts(sc && { analysis: { f0 }, shift: 0 }), String(f0));
    for (const t of [sc.title, sc.facts, sc.sayLine, ...sc.list.cells.map(x => `${x.label} ${x.sub} ${x.aria}`)]) {
      assert.doesNotMatch(t, /\btried on (a|your) real Orba\b|\bworks on\b|R13|R15|test tone|\bspec\b/i, t);
    }
  }
});

test('part-focus-follows-orba: PART starts on the Sounds tab\'s part once per sound; a later change of the Orba\'s part never moves Main; Main\'s part is in the arm key', () => {
  // The start (ADDENDUM 4): the Sounds tab's part, which follows the Orba's part. The arm key names Main's part.
  const first = screenOf(fx({ addSound: { draft: PART_DRAFT(55) }, env: { tabPart: () => 'lead' } }));
  assert.equal(bt(first.main), 'wz:partPick|Make it a Lead sound');
  assert.equal(first.armKey, 'part:lead');
  assert.equal(first.key, 'part', 'the screen key stays (the help, the shots and the where line use it)');
  assert.equal(M.partFocusOf(first), 'lead');
  // The view keeps that start (V.partFocus) when PART is shown. The Orba then goes to Chord mode: Main stays on Lead,
  // and its arm key does not change, so nothing moves under the user.
  const later = screenOf(fx({ addSound: { draft: PART_DRAFT(55) }, V: { partFocus: M.partFocusOf(first) }, env: { tabPart: () => 'chord' } }));
  assert.equal(bt(later.main), 'wz:partPick|Make it a Lead sound');
  assert.equal(later.armKey, first.armKey);
  assert.deepEqual(later.list.cells.map(x => !!x.focused), [false, true, false]);
  // Main that changed its part is a new screen for the arm guard; the user's own move sets the key first (the view).
  const moved = screenOf(fx({ addSound: { draft: PART_DRAFT(55) }, V: { partFocus: 'chord' } }));
  assert.equal(moved.armKey, M.partArmKey('chord'));
  assert.notEqual(moved.armKey, first.armKey);
  assert.equal(M.partArmKey(null), 'part');
  assert.equal(M.partFocusOf(screenOf(fx({ addSound: { draft: READY() } }))), null, 'only PART has one');
  // The view: PART's first paint keeps its start, before the arm key is read; a cell the user moves to (keys or pointer)
  // sets the arm key first, so the click that focused it is never dropped as a screen change.
  const view = VIEW_SRC();
  assert.match(view, /const sc = screenNow\(\);\n(\s+\/\/.*\n)+\s+const pinned = partFocusOf\(sc\);\n\s+if \(pinned && V\.partFocus !== pinned\) V\.partFocus = pinned;\n(\s+\/\/.*\n)+\s+const ak = sc\.armKey \|\| sc\.key;/);
  assert.match(view, /else if \(cur\?\.id === 'part' && c\.args\?\.part && V\.partFocus !== c\.args\.part\) \{ V\.partFocus = c\.args\.part; curKey = partArmKey\(c\.args\.part\); paint\(\); \}/);
});

// ---- R3: FIRST and HEARD (DESIGN D2, D3, D5; ADDENDUM: claim only what really ran, no octaves) -----------------
test('heard-gone-keep, unclear-first-skips-heard: a first Lead load with no Yes is never kept: DECIDE hides Keep, names only the way back, and says why', () => {
  const noKeep = 'It is not known if Wob plays, so keeping it is not offered.';
  // The Orba went away while HEARD waited.
  const g = screenOf(HEARING({ ll: { heard: 'gone' } }));
  assert.deepEqual([g.id, g.spots.ans1, bt(g.ans0)], ['decide', null, 'addsound.putBack|Put Orba 2 Lead back…']);
  assert.deepEqual([g.result, g.resultCls], [`Your Orba went away while you tried Wob. ${noKeep}`, 'warn']);
  assert.equal(g.text, 'Put Orba 2 Lead back before you switch the Orba off.');
  assert.equal(g.escSay, `Your Orba went away while you tried Wob. ${noKeep} Next: Put Orba 2 Lead back.`);
  assert.equal(g.soundsWhy, 'First put the old Lead back.');
  // The load did not end clean (the engine's unclear load): the load's line, then why Keep is hidden.
  const u = screenOf(HEARING({ ll: { heard: 'unclear', unclear: true } }));
  assert.deepEqual([u.id, u.spots.ans1, u.result], ['decide', null, `${E.LOAD_NO_ANSWER.text} ${noKeep}`]);
  // Its row marked as not working: the words from before.
  const fr = screenOf(HEARING({ ll: { heard: 'unclear', unclear: true }, addSound: { mySounds: [R3_ROW({ stateKey: 'failedbass', state: 'Your Lead sound now, but it did not work', failedWhy: 'noAnswer' })] } }));
  assert.deepEqual([fr.spots.ans1, fr.result], [null, `${E.LOAD_NO_ANSWER.text} ${E.KEEP_FAILED_TEXT}`]);
  // After a restart, and a load the app was closed in.
  const r = screenOf(HEARING({ ll: { heard: 'unclear', restored: true, at: 0 } }));
  assert.deepEqual([r.id, r.spots.ans1, r.result], ['decide', null, noKeep]);
  const cut = screenOf(HEARING({ ll: { heard: 'unclear', restored: true, at: 0, unclear: true, cut: true } }));
  assert.deepEqual([cut.spots.ans1, cut.result], [null, `The app was closed while it loaded. ${noKeep}`]);
  // The stock way back: only it is named.
  const pbWhy = 'Charge the Orba to at least 50 % (now 40 %). Or use the stock Lead now.';
  const st = screenOf(HEARING({ ll: { heard: 'gone' }, addSound: { backWay: 'stock' }, why: { 'addsound.putBack': pbWhy, 'addsound.stockNow': null } }));
  assert.deepEqual([st.key, st.spots.ans1, bt(st.ans0)], ['decide-stock', null, 'addsound.stockNow|Use the stock Lead now…']);
  assert.equal(st.text, 'Putting Orba 2 Lead back cannot run now: Charge the Orba to at least 50 % (now 40 %). Use the stock Lead now. Do it before you switch the Orba off.');
  // Nothing on these screens offers Keep.
  for (const sc of [g, u, fr, r, cut, st]) {
    for (const t of [sc.title, sc.text, sc.result, sc.escSay, sc.soundsWhy]) assert.doesNotMatch(t, /\bkeep (it|Wob)\b|Choose: keep/i, t);
    assert.ok(!['ans0', 'ans1', 'main', 'alt'].some(n => sc.spots[n]?.id === 'addsound.keep'), sc.key);
  }
  // The where-am-I fallback names only the way back.
  const fs = HEARING({ ll: { heard: 'gone' } });
  assert.match(E.describeState({ ...fs.s, ui: { view: 'sounds', soundsMode: 'mine' } }), /Next: press Put Orba 2 Lead back\.$/);
  // A Bass load is not touched: Keep as before (no first, no heard).
  const bass = screenOf(fx({ device: { state: { bassName: 'Bass1' } }, addSound: { mySounds: [row({ stateKey: 'bass' })], lastLoad: LOAD_LL(), backWay: 'putBack' } }));
  assert.equal(bt(bass.ans1), 'addsound.keep|Keep Bass1…');
});

test('R3 FIRST: the first Lead or Chord sound from this app loads in its own step: the plain warning, the way back or the last failure, Main kept with the reason', () => {
  const at = (o = {}, env = {}, dev = { leadName: 'Saw', chordName: 'Orba 2 Chord' }) => screenOf(fx({ device: { state: dev }, addSound: { draft: R3_DRAFT(), mySounds: [R3_ROW(o)] }, env: FIRST_ENV(env) }));
  const f = at();
  assert.equal(f.text, `Wob is on your Orba. Every file was checked. ${E.notTriedLine('lead')} It can make the Orba crash, and if it then keeps restarting, no fix is known.`);
  assert.equal(f.text, 'Wob is on your Orba. Every file was checked. A Lead sound made by this app has loaded and played on one real Orba 2 (firmware 1.1.17), but not on yours yet. It can make the Orba crash, and if it then keeps restarting, no fix is known.');
  // The Chord's own words.
  const c = at({ part: 'chord' });
  assert.deepEqual([c.key, c.title, bt(c.main), c.result], ['first', 'Load Wob: the first Chord sound from this app', 'addsound.load|Load Wob as my Chord…', 'Your Chord now: Orba 2 Chord. After the load, one press puts it back.']);
  assert.match(c.text, /A Chord sound made by this app has loaded and played on one real Orba 2 \(firmware 1\.1\.17\), but not on yours yet\./);
  // F2: "one press puts it back" only with a way back by name (env.firstBackKind 'mine' or 'library'); with only the stock
  // sound of the part, that press loads the stock sound, and the line says so. With none known: the part's sound only.
  assert.equal(at({}, { firstBackKind: () => 'mine' }).result, 'Your Lead now: Saw. After the load, one press puts it back.');
  const stock = at({}, { firstBackKind: () => 'stock' });
  assert.deepEqual([stock.key, stock.result, stock.resultCls], ['first', 'Your Lead now: Saw. The app cannot put it back by name. After the load, one press loads the stock Orba 2 Lead.', 'info']);
  assert.equal(at({ part: 'chord' }, { firstBackKind: () => 'stock' }, { leadName: 'Saw', chordName: 'Pads' }).result,
    'Your Chord now: Pads. The app cannot put it back by name. After the load, one press loads the stock Orba 2 Chord.');
  assert.equal(at({}, { firstBackKind: () => null }).result, 'Your Lead now: Saw.');
  assert.equal(at({}, { firstBackKind: undefined }).result, 'Your Lead now: Saw.', 'an env that does not say: no promise');
  // The last first load of the part did not work: the result says what, as a warning.
  const failed = at({}, { firstFailure: p => (p === 'lead' ? { title: 'Zap', why: 'notHeard' } : null) });
  assert.deepEqual([failed.result, failed.resultCls], ['Last time Zap did not work as your Lead: you did not hear it.', 'warn']);
  assert.equal(bt(failed.main), 'addsound.load|Load Wob as my Lead…', 'no hard lock: FIRST stays, with the failure said');
  // No way back (D3): Main stays in its place with the reason (hidden, never greyed); the result says it.
  const noWay = at({}, { whyNot: id => (id === 'addsound.load' ? E.firstWayText('lead') : null) });
  assert.deepEqual([noWay.key, noWay.spots.main.id, noWay.spots.main.why, noWay.result], ['first', 'addsound.load', E.firstWayText('lead'), E.firstWayText('lead')]);
  assert.equal(noWay.spots.main.gone, true);
  assert.match(M.where(noWay, fx().s, fx().env), /Enter does nothing yet/);
  // A part that passed (or an env without the engine's checks): USE, as before. A Bass row never gets FIRST.
  assert.equal(at({}, { firstFor: () => false }).key, 'use');
  assert.equal(screenOf(fx({ device: { state: { leadName: 'Saw' } }, addSound: { draft: R3_DRAFT(), mySounds: [R3_ROW()] } })).key, 'use');
  assert.equal(screenOf(fx({ addSound: { draft: READY(), mySounds: [row()] }, env: { firstFor: () => true } })).key, 'use', 'a Bass sound never gets FIRST');
  // Only notTriedLine (from PART_TRIED, set by hand after R15 and R16b passed) names a real Orba; nothing names a spec
  // step or an octave.
  const tried = ['lead', 'chord'].map(E.notTriedLine);
  for (const sc of [f, c, failed, noWay, stock]) for (const t of [sc.title, sc.text, sc.result]) {
    assert.doesNotMatch(t, /R1[356]|test tone|octave|higher than/i, t);
    assert.doesNotMatch(tried.reduce((s, l) => s.split(l).join(''), String(t ?? '')), /real Orba/i, t);
  }
});

test('R3 HEARD: after the first load of a part the Orba names, the user says if they hear it; Yes waits a moment as Keep does; No is the way back', () => {
  const h = screenOf(HEARING());
  assert.equal(h.text, 'Play a few Lead pads, also two at once. This is the first Lead sound from this app on your Orba, so your answer counts.');
  assert.equal(h.escSay, 'Do you hear Wob? Press Yes, I hear it, or No.');
  assert.equal(h.soundsWhy, 'Answer first: do you hear Wob?');
  assert.equal(h.focus, 'main', 'the automatic focus is never an answer');
  // The Chord's text.
  const chordLl = { part: 'chord', bassBefore: 'Orba 2 Chord' };
  const ch = screenOf(HEARING({ device: { state: { chordName: 'Wob' } }, ll: chordLl, addSound: { mySounds: [R3_ROW({ part: 'chord', stateKey: 'bass' })] } }));
  assert.deepEqual([ch.key, ch.title, ch.text, bt(ch.ans0)], ['heard', 'Do you hear Wob on the Chord?', 'Play a few Chord pads. Each pad should play a chord of Wob.', 'addsound.heardNo|No. Put Orba 2 Chord back…']);
  // No way back by name, or Put back refused (the stock way): "No. Use the stock Lead now…".
  assert.equal(bt(screenOf(HEARING({ ll: { bassBefore: '', backKind: null } })).ans0), 'addsound.heardNo|No. Use the stock Lead now…');
  assert.equal(bt(screenOf(HEARING({ addSound: { backWay: 'stock' } })).ans0), 'addsound.heardNo|No. Use the stock Lead now…');
  // The engine's wait (a click burst) hides Yes too, and it comes back by itself.
  const burst = screenOf(HEARING({ why: { 'addsound.heardYes': E.HEARD_WAIT_TEXT } }));
  assert.deepEqual([burst.ans1.why, burst.ans1.timed, burst.ans1.gone], [E.HEARD_WAIT_TEXT, true, true]);
  // After a restart: the line says the app was closed before the answer; the kicker of a load not of this draft.
  const restored = screenOf(HEARING({ ll: { restored: true, at: 0 }, addSound: { draft: { phase: 'empty' } } }));
  assert.deepEqual([restored.key, restored.result, restored.kicker], ['heard', 'The app was closed before you answered.', 'Try your new Lead']);
  // No question once answered, after the Orba went away, for a row that did not work, or when the Orba names another Lead.
  for (const [name, f] of [
    ['yes', HEARING({ ll: { heard: 'yes' } })], ['no', HEARING({ ll: { heard: 'no' } })], ['gone', HEARING({ ll: { heard: 'gone' } })],
    ['failed', HEARING({ addSound: { mySounds: [R3_ROW({ stateKey: 'failedbass', state: 'Your Lead sound now, but it did not work', failedWhy: 'notHeard' })] } })],
    ['not first', HEARING({ ll: { first: undefined } })],
  ]) assert.equal(screenOf(f).id, 'decide', name);
  assert.equal(screenOf(HEARING({ device: { state: { leadName: 'Saw' } } })).id !== 'heard', true, 'another Lead now: no question');
  // DECIDE after Yes: Keep is offered as for any sound.
  const yes = screenOf(HEARING({ ll: { heard: 'yes' } }));
  assert.equal(bt(yes.ans1), 'addsound.keep|Keep Wob…');
  // F5: "Go back to the app" from the close question's 'heard' way: Main (Say what to do), never an answer.
  const hf = HEARING();
  assert.equal(E.focusTargetFor('heard'), 'addsound.putBack');
  assert.equal(M.goBack(hf.s, hf.V, hf.env, E.focusTargetFor('heard')).focus, 'main');
  // Nothing here claims a try on a real Orba or says anything about octaves (ADDENDUM).
  for (const sc of [h, ch, restored]) for (const t of [sc.title, sc.text, sc.result, sc.escSay]) assert.doesNotMatch(t, /real Orba|R1[356]|test tone|octave|higher than/i, t);
  // The wait screens: Help says when My sounds opens again.
  assert.ok(M.REPORT_SCREENS.includes('heard'));
});
