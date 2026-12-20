// Songs (engine id 'songs'; the screen is views/songs.js). The Orba songs on this PC as one list, a song as a MIDI
// file, the Orba's own song saved to this PC, a MIDI file played on the Orba (or on the PC pad sounds), and a saved
// song played on the Orba from the PC.
//
// Safety:
//  - Notes go to the Orba only through device.sendToPart; everything this plays stops on Stop, Esc and Stop all
//    sound (app.js panicNow calls stop()), with a note-off for every note it started.
//  - Sounds change only through device.selectPreset and its allowedByPart rules (a sound that is not allowed is
//    skipped and named). Tempo and key only through the app's own actions (tempo.set, key.set). The song-select
//    register is never used, and no song or MIDI file is ever written to the Orba.
//  - The Orba's song is read only through the Add sound engine's readOrbaSong (soundtransfer.js readSavedSong: the
//    device hold, the read-only look session, two reads that must match). The copy goes to userData/songs (main).
import { parseArtisong, songSmfPlan, loopNotes, loopParts, songBars, keyText, songFileStem, toBase64, SONG_PARTS, LOOP_PPQ } from '../../core/artisong.js';
import { writeSmf, keySignature } from '../../core/smf.js';
import { createNotePlayer, readMidiForPlay, defaultRouting, midiPlayerLanes, msPerTickOf, TARGET_PARTS, LOOKAHEAD_MS } from '../songplay.js';
import { savedPlace } from '../place.js';
import { loadWords, norm } from './library.js';

export const AREA_MIDI = 'Songs as MIDI';
export const EAR_NOTE = "Playing on the Orba's sounds has not been checked by ear on firmware 1.1.17 yet. If a part plays the wrong sound, run the port check in Diagnostics.";
export const NOTES_ONLY = 'Only the notes of the loops are played and saved. The knob and bend moves recorded in a loop are left out.';
export const NOT_ON_ORBA_WORDS = 'not on your Orba';
export const NOT_CHECKED_WORDS = 'not checked on your Orba yet';
/**
 * A song whose sounds the Orba did not take is not played (feedback 2026-12-19, firmware 1.3.1: the 1981 song left
 * the Orba silent until a restart). names: the parts' names; putBack / notBack: the parts whose earlier sound was / was
 * not put back. web: the web version cannot list the Orba's files.
 */
export function notLoadedWords(title, names, { putBack = [], notBack = [], web = false } = {}) {
  const list = andList(names);
  return [
    `${title} was not played: your Orba did not load the ${list} sound${names.length === 1 ? '' : 's'}.`,
    `Your Orba may not have ${names.length === 1 ? 'it' : 'them'} (other firmware can carry other factory sounds).`,
    putBack.length ? `The earlier ${andList(putBack)} sound${putBack.length === 1 ? ' was' : 's were'} put back.` : '',
    notBack.length ? `Load another ${andList(notBack)} sound on the Sounds page.` : '',
    web ? 'The desktop app can list what is on your Orba.' : 'On the Sounds page, List what is on my Orba shows only the sounds it has.',
    'If your Orba stays silent, turn it off and on again.',
  ].filter(Boolean).join(' ');
}
/** Save my Orba's song has only read the simulated Orba so far. */
export const SAVE_NOT_TRIED = 'Not tried on a real Orba yet.';
export const MIDI_FOLDERS = Object.freeze([['music', 'Music'], ['documents', 'Documents'], ['downloads', 'Downloads'], ['desktop', 'Desktop']]);
/** The web version (docs/WEB.md): a page cannot list this computer's folders, so its one folder is the MIDI files dropped on it. */
export const WEB_MIDI_FOLDERS = Object.freeze([['dropped', 'Dropped on this page']]);
export const NO_DROPPED_MIDI = 'No MIDI files dropped yet. Drag a MIDI file (.mid) from your computer onto this page.';
export const ROUTE_CHOICES = Object.freeze(['drum', 'bass', 'chord', 'lead', 'off']);
const KIND_ORDER = { saved: 0, user: 1, factory: 2, backup: 3 };
const PART_WIRE = Object.fromEntries(SONG_PARTS.map(p => [p.part, p.wire]));
const PART_LABEL = { drum: 'Drums', bass: 'Bass', chord: 'Chords', lead: 'Lead', off: 'Off' };

const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const andList = xs => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const savedAtOf = file => {
  const m = /^orba-song-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(file || '');
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]) : null;
};
export const whenText = ms => {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * The song list from a scan ({ songs: [{ kind, label, file, text, mtimeMs }] }): one row per song text (the same file
 * with the same text in several folders is one row, its places listed), saved copies first (newest first), then the
 * user's, the factory songs and the songs only in a backup, each by title. A text that is not a song is left out.
 * -> { rows: [{ id, kind, label, places, file, title, song, savedAt, loops, bars }], skipped }
 */
export function buildRows(scan) {
  const byKey = new Map();
  let skipped = 0;
  for (const s of scan?.songs || []) {
    const song = parseArtisong(s.text);
    if (!song.ok) { skipped++; continue; }
    const key = s.kind === 'saved' ? `saved:${s.file}` : `${String(s.file).toLowerCase()}:${hash(s.text)}`;
    const have = byKey.get(key);
    if (have) {
      if (!have.places.includes(s.label)) have.places.push(s.label);
      if (KIND_ORDER[s.kind] < KIND_ORDER[have.kind]) { have.kind = s.kind; have.label = s.label; }
      continue;
    }
    byKey.set(key, { id: `song:${hash(key)}`, kind: s.kind, label: s.label, places: [s.label], file: s.file, title: song.name, song,
      savedAt: s.kind === 'saved' ? savedAtOf(s.file) : null, loops: loopParts(song).length, bars: songBars(song) });
  }
  const rows = [...byKey.values()].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || (a.kind === 'saved' ? (b.savedAt ?? 0) - (a.savedAt ?? 0) : a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.file.localeCompare(b.file)));
  return { rows, skipped };
}

/** The MIDI file of a song: { bytes, name, notes, bars } or { empty: true } when no loop holds notes. */
export function songMidi(song, { stamp = '' } = {}) {
  const plan = songSmfPlan(song, { keySignature });
  if (!plan.notes) return { empty: true };
  return { bytes: writeSmf(plan.smf), name: `${songFileStem(song.name)}${stamp ? ` ${stamp}` : ''}.mid`, notes: plan.notes, bars: plan.bars };
}

/** The player lanes of a song's loops (each part loops by its own length). */
export const songLanes = song => loopParts(song).map(p => ({ id: p.part, target: p.part, notes: loopNotes(p), lenTicks: p.loop.lenTicks }));
/** The song's tempo as the Orba takes it (50-200, whole BPM), or null. */
export const orbaBpmOf = tempo => (Number(tempo) > 0 ? Math.max(50, Math.min(200, Math.round(Number(tempo)))) : null);

// Stand-in MIDI files for a simulated run (main never lists a real folder there): made here, never read from disk.
function mockMidiFiles() {
  const bar = 1920;
  const drums = [], bass = [], chords = [], lead = [], extra = [];
  for (let b = 0; b < 4; b++) {
    for (let q = 0; q < 4; q++) { const t = b * bar + q * 480; drums.push({ tick: t, bytes: [0x99, q % 2 ? 38 : 36, 100] }, { tick: t + 120, bytes: [0x89, q % 2 ? 38 : 36, 0] }, { tick: t + 240, bytes: [0x99, 42, 70] }, { tick: t + 300, bytes: [0x89, 42, 0] }); }
    const root = [43, 41, 36, 38][b];
    bass.push({ tick: b * bar, bytes: [0x98, root, 96] }, { tick: b * bar + 900, bytes: [0x88, root, 0] });
    for (const n of [root + 24, root + 28, root + 31]) chords.push({ tick: b * bar, bytes: [0x9f, n, 70] }, { tick: b * bar + 1800, bytes: [0x8f, n, 0] });
    for (let k = 0; k < 4; k++) { const n = [67, 69, 71, 74][(b + k) % 4]; lead.push({ tick: b * bar + k * 480, bytes: [0x90, n, 90] }, { tick: b * bar + k * 480 + 400, bytes: [0x80, n, 0] }); }
    extra.push({ tick: b * bar + 960, bytes: [0x92, 79, 60] }, { tick: b * bar + 1400, bytes: [0x82, 79, 0] });
  }
  const groove = writeSmf({ tempoBpm: 96, name: 'Demo groove', tracks: [{ name: 'Drums', events: drums }, { name: 'Bass', events: bass }, { name: 'Pads', events: chords }, { name: 'Tune', events: lead }, { name: 'Bells', events: extra }] });
  const tune = writeSmf({ tempoBpm: 120, name: 'Demo tune', tracks: [{ name: 'Melody', events: lead }] });
  return [
    { token: 'mock-groove', name: 'Demo groove', where: 'Music', size: groove.length, mtimeMs: 0, bytes: groove },
    { token: 'mock-tune', name: 'Demo tune', where: 'Music › Practice', size: tune.length, mtimeMs: 0, bytes: tune },
  ];
}

export default {
  id: 'songs',
  install(ctx) {
    const { store, device, actions, host, ui, flags } = ctx;
    const def = d => actions.define({ group: 'Songs', ...d });
    const S = () => store.get().songs;
    const set = patch => store.set({ songs: { ...S(), ...patch } });
    store.set({ songs: { step: 'list', scan: { phase: 'idle', truncated: false, error: null, skipped: 0 }, rows: [], page: 0, pageSize: 4,
      openId: null, play: null, save: null,
      midi: { folder: null, phase: 'idle', files: [], page: 0, pageSize: 4, truncated: false, error: null, file: null, routing: [], tempo: 'file', target: 'orba', lanePage: 0, lanePageSize: 3 } } });
    const M = () => S().midi;
    const setMidi = patch => set({ midi: { ...M(), ...patch } });
    const status = (t, l) => ui.status(t, l);
    const log = m => { try { console.log('[songs]', m); } catch { /* none */ } };
    const mock = !!flags?.mock;
    const FOLDERS = flags?.web ? WEB_MIDI_FOLDERS : MIDI_FOLDERS;
    let mockFiles = null;
    let midiData = null;   // the open MIDI file's lanes (readMidiForPlay), kept out of the store

    // ---- the song list ------------------------------------------------------------------------------
    let scanning = null;
    function rescan() {
      if (scanning) return scanning;
      set({ scan: { ...S().scan, phase: 'scanning' } });
      scanning = (async () => {
        try {
          if (typeof host.songs?.scan !== 'function') throw new Error('This window cannot read the songs on this PC.');
          const res = await host.songs.scan();
          const { rows, skipped } = buildRows(res);
          const keep = S().openId && rows.some(r => r.id === S().openId) ? S().openId : null;
          set({ rows, scan: { phase: 'done', truncated: !!res?.truncated, error: null, skipped }, openId: keep, step: !keep && S().step === 'song' ? 'list' : S().step, page: Math.min(S().page, pageCount(rows.length, S().pageSize) - 1) });
          return rows;
        } catch (e) {
          log(`scan: ${e?.message || e}`);
          set({ scan: { phase: 'failed', truncated: false, error: 'The songs on this PC could not be read.', skipped: 0 } });
          return [];
        } finally { scanning = null; }
      })();
      return scanning;
    }
    const ensureScan = () => (S().scan.phase === 'idle' ? rescan() : Promise.resolve(S().rows));
    const pageCount = (n, size) => Math.max(1, Math.ceil(n / Math.max(1, size)));
    const rowById = id => S().rows.find(r => r.id === id) || null;
    const openRow = () => rowById(S().openId);

    /** One sound of a song, as this app knows it: { name, onOrba: true|false|null (not checked), words }. */
    function soundState(part, preset) {
      if (!preset?.fileName) return { name: '', onOrba: null, words: 'No sound named' };
      const lib = ctx.engines.library?.get?.(preset.fileName);
      const name = lib?.name || preset.name || preset.fileName.replace(/_[0-9a-f]{32}\.artipreset$/i, '');
      const allowed = !!ctx.allowedByPart?.[part]?.has?.(preset.fileName) && (!ctx.allowedFiles || ctx.allowedFiles.has(preset.fileName));
      if (allowed) return { name, onOrba: true, words: 'On your Orba' };
      if (!ctx.orbaListed && !lib?.stock) return { name, onOrba: null, words: 'Not checked yet' };
      return { name, onOrba: false, words: 'Not on your Orba' };
    }

    // ---- playing --------------------------------------------------------------------------------------
    let player = null, playInfo = null, escOff = null, starting = false, setupStopped = false;
    const holdEscape = on => {
      if (on && !escOff) escOff = ui.pushEscape?.(() => { stop('Stopped.'); }) || null;
      else if (!on && escOff) { const off = escOff; escOff = null; off(); }
    };
    const sendSafe = (part, bytes, at) => { try { return device.sendToPart(part, bytes, at) !== false; } catch { return false; } };
    const orbaOut = { on: (p, note, vel, at) => sendSafe(p, [0x90, note, vel], at), off: (p, note, at) => sendSafe(p, [0x80, note, 0], at) };
    const padsOk = () => typeof ctx.engines.pads?.hit === 'function' && typeof ctx.engines.pads?.noteToPad === 'function';
    const padsOut = {
      on: (p, note, vel) => {
        const pads = ctx.engines.pads;
        if (!padsOk()) return false;
        try { const pad = pads.noteToPad(note, PART_WIRE[p]); if (pad != null) pads.hit(pad, vel); } catch (e) { log(`pad: ${e?.message || e}`); }
        return true;
      },
      off: () => true,   // the pad sounds are one-shot hits
    };
    /** -> true when it stopped a note replay (its all-notes-off follows about 150 ms later). */
    const quietOthers = () => {
      let stopped = false;
      try { const cap = ctx.engines.capture; if (cap?.isReplaying?.()) { cap.stopReplay(); stopped = true; } } catch { /* none */ }
      try { ctx.engines.library?.stopAudition?.(); } catch { /* none */ }
      try { ctx.engines.addsound?.stopPreview?.(); } catch { /* none */ }
      return stopped;
    };
    // A player or replay that was just stopped still sends its last note-offs (and the replay an all-notes-off)
    // about 150 ms later: a new player that follows one starts after those, as the note history's replay does.
    const AFTER_STOP_MS = LOOKAHEAD_MS + 120;
    function onEnd(reason, { stopped }) {
      const info = playInfo;
      player = null; playInfo = null;
      holdEscape(false);
      if (info?.target === 'orba' && stopped) {
        try { device.panic(); } catch { /* not connected */ }
        setTimeout(() => { try { if (!player) device.panic(); } catch { /* ignore */ } }, 200);
      }
      if (info?.target === 'pc') { try { ctx.engines.pads?.stopAll?.(); } catch { /* none */ } }
      set({ play: null });
      if (info && reason) status(`${info.title}: ${reason}`, stopped && !/^Stopped/.test(reason) ? 'warn' : 'info');
    }
    /** Stop whatever plays. -> true when something was playing. Quiet when nothing was (panicNow calls it). */
    function stop(reason = 'Stopped.') {
      if (starting) setupStopped = true;   // a song still being set up does not start its loops
      if (!player) return starting;
      return player.stop(reason);
    }
    function startPlayer({ lanes, msPerTick, loop, target, title, kind, id, afterStop = false }) {
      // host.timers (the web version): a worker's timers, which a browser does not slow while the tab is hidden.
      const t = host.timers;
      const timers = t ? { setInterval: t.setInterval, clearInterval: t.clearInterval, setTimeout: t.setTimeout, clearTimeout: t.clearTimeout } : {};
      const p = createNotePlayer({ lanes, msPerTick, loop, mode: target === 'pc' ? 'onTime' : 'ahead', out: target === 'pc' ? padsOut : orbaOut, onEnd,
        ...timers, ...(afterStop ? { startInMs: AFTER_STOP_MS } : {}) });
      player = p; playInfo = { kind, id, title, target };
      if (!p.start()) { player = null; playInfo = null; return false; }
      holdEscape(true);
      set({ play: { kind, id, title, target, at: Date.now() } });
      return true;
    }

    /** Why the Orba cannot take notes now (plain), or null. */
    function orbaWhy(s = store.get()) {
      const dv = s.device || {};
      if (dv.status !== 'ready') return 'Connect your Orba 2 first.';
      if (device.held) return 'The Orba is busy with a sound transfer. Wait until it finishes.';
      return null;
    }
    /** Why the open song cannot be played on the Orba now (plain), or null. */
    function playWhy(s = store.get(), row = openRow()) {
      if (!row) return 'Open a song first.';
      const w = orbaWhy(s);
      if (w) return w;
      if (s.device?.mode !== 'control') return `The Orba is read-only right now${s.device?.modeReason ? `: ${String(s.device.modeReason).replace(/\.$/, '')}` : ''}. Its sounds cannot be changed.`;
      const job = s.addSound?.job?.phase;
      if ((job && job !== 'idle') || s.addSound?.loadNext) return 'Wait until the current job on the Orba finishes.';
      if (ctx.engines.scenes?.isBusy?.()) return 'A scene is being applied. Wait for it to finish.';
      if (starting) return 'The song is being set up. Wait a moment.';
      return null;
    }
    async function playSong(args = {}) {
      const row = args.id ? rowById(args.id) : openRow();
      const why = playWhy(store.get(), row);
      if (why) throw new Error(why);
      let afterStop = stop('Stopped.');
      if (quietOthers()) afterStop = true;
      starting = true;
      setupStopped = false;
      set({ play: { kind: 'setup', id: row.id, title: row.title, target: 'orba', at: Date.now() } });
      const song = row.song;
      const skipped = [], failed = [], changed = [], notTaken = [];
      try {
        // The four sounds: only those the device allows for that part; never the song select.
        for (const p of song.parts) {
          const file = p.preset?.fileName;
          if (!file) continue;
          const st = soundState(p.part, p.preset);
          if (!st.onOrba) { skipped.push(`${p.name} (${st.name}: ${st.onOrba === false ? NOT_ON_ORBA_WORDS : NOT_CHECKED_WORDS})`); continue; }
          // Already loaded: only when the Orba took it (device.noteNotTaken forgets a load it did not take).
          if (device.loadedFiles?.[p.part] === file) continue;
          if (setupStopped) break;
          try {
            const before = ctx.engines.library?.loadedFile?.(p.part) ?? null;
            const nameBefore = device.state?.[`${p.part}Name`] ?? '';
            const got = await device.selectPreset(p.part, file, { before });
            // The name read back is the only sign the Orba took it (library.js loadWords, the Sounds page's rule).
            // The song file's own name for the sound counts too; a file off the stock list may be named otherwise in
            // its settings file, so it gets the Sounds page's looser rule for sounds only on the Orba.
            const lib = ctx.engines.library?.get?.(file);
            const songKey = norm(p.preset?.name);
            const e = lib?._keys ? { ...lib, _keys: [...lib._keys, songKey].filter(Boolean) }
              : { name: st.name, stem: file.replace(/_[0-9a-f]{32}\.artipreset$/i, ''), _keys: [norm(st.name), songKey].filter(Boolean), source: ctx.stockFiles?.has?.(file) ? 'stock' : 'orba' };
            if (loadWords(e, p.part, nameBefore, got).ok) changed.push(p.name);
            else {
              device.noteNotTaken?.(p.part, file);
              notTaken.push({ part: p.part, name: p.name, before: before && before !== file ? before : null });
              log(`select ${p.part}: not taken (reports "${got ?? ''}")`);
            }
          } catch (e) { failed.push(`${p.name} (${e?.message || 'it did not change'})`); log(`select ${p.part}: ${e?.message || e}`); }
        }
        if (notTaken.length) {
          const putBack = [], notBack = [];
          for (const t of notTaken) {
            if (!t.before) { notBack.push(t.name); continue; }
            // journal: false, so U never reloads the sound that failed (the failed load's own entry leads back here).
            try { await device.selectPreset(t.part, t.before, { before: null, journal: false }); putBack.push(t.name); }
            catch (e) { notBack.push(t.name); log(`put back ${t.part}: ${e?.message || e}`); }
          }
          set({ play: null });
          // The action's error line shows it (actions.js onError), as for the other refusals here.
          throw new Error(notLoadedWords(row.title, notTaken.map(t => t.name), { putBack, notBack, web: !!ctx.flags?.web }));
        }
        // A sound change that failed after its select went out (no commit ACK, no name read-back: the 1981 symptom)
        // pauses Control (the device's _selectPreset calls observe), so nothing can be put back. Do not play loops into an
        // Orba that may be silent (review 2026-12-19).
        if (failed.length && device.mode !== 'control') {
          set({ play: null });
          throw new Error(`${row.title} was not played: a sound change stopped halfway (${andList(failed)}), so the app paused Control to be safe. If your Orba is silent, turn it off and on again.`);
        }
        if (setupStopped) { set({ play: null }); status(`${row.title}: stopped while its sounds were being set${changed.length ? ` (changed: ${andList(changed)})` : ''}.`, 'warn'); return false; }
        const bpm = orbaBpmOf(song.tempo);
        let tempoOk = true, keyOk = true;
        if (bpm != null) tempoOk = await actions.run('tempo.set', { bpm }, { source: 'songs' });
        if (song.root != null && song.scale != null) keyOk = await actions.run('key.set', { root: song.root, scale: song.scale }, { source: 'songs' });
        const lanes = songLanes(song);
        const notes = [skipped.length ? `Not changed: ${andList(skipped)}.` : '', failed.length ? `Could not change: ${andList(failed)}.` : '',
          !tempoOk ? 'The tempo was not set.' : '', !keyOk ? 'The key was not set.' : ''].filter(Boolean).join(' ');
        if (!lanes.length) {
          set({ play: null });
          status(`${row.title} is set up on your Orba${bpm ? ` (${bpm} BPM, ${keyText(song)})` : ''}. It has no loops to play. ${notes}`.trim(), notes ? 'warn' : 'info');
          return true;
        }
        if (setupStopped) { set({ play: null }); status(`${row.title}: stopped before its loops started. ${notes}`.trim(), 'warn'); return false; }
        if (orbaWhy()) { set({ play: null }); throw new Error(orbaWhy()); }
        const ok = startPlayer({ lanes, msPerTick: msPerTickOf(bpm ?? 120, LOOP_PPQ), loop: true, target: 'orba', title: row.title, kind: 'song', id: row.id, afterStop });
        if (!ok) { set({ play: null }); throw new Error('The song has no notes to play.'); }
        const parts = loopParts(song).map(p => p.name);
        status(`Playing ${row.title} on your Orba: ${andList(parts)} loop until you press Stop (or Esc, or Stop all sound). ${notes}`.trim(), notes ? 'warn' : 'info');
        return true;
      } finally {
        starting = false;
        if (S().play?.kind === 'setup') set({ play: null });
      }
    }

    // ---- a song as a MIDI file ----------------------------------------------------------------------
    const stampNow = () => { const d = new Date(); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`; };
    async function saveMidi(args = {}) {
      const row = args.id ? rowById(args.id) : openRow();
      if (!row) throw new Error('Open a song first.');
      const m = songMidi(row.song, { stamp: stampNow() });
      if (m.empty) throw new Error(`${row.title} has no loops with notes, so there is nothing to save as a MIDI file.`);
      if (typeof host.saveAuto !== 'function') throw new Error('This window cannot save files.');
      const path = await host.saveAuto({ subdir: AREA_MIDI, name: m.name, data: toBase64(m.bytes), encoding: 'base64' });
      status(`Saved ${m.name} (${plural(m.notes, 'note')}, ${plural(m.bars, 'bar')}) in ${savedPlace(flags, AREA_MIDI)}.`);
      set({ lastMidi: { name: m.name, path, at: Date.now() } });
      return { path, name: m.name, notes: m.notes };
    }

    // ---- save the Orba's song -------------------------------------------------------------------------
    const saveWhy = (s = store.get()) => {
      if (typeof ctx.engines.addsound?.readOrbaSong !== 'function') return 'The app cannot read from the Orba in this window.';
      if (S().save?.phase === 'reading') return 'The song is being read now.';
      try { return ctx.engines.addsound.songBlocker?.() || null; } catch { return null; }
    };
    async function saveFromOrba() {
      const why = saveWhy();
      if (why) throw new Error(why);
      const ok = await ui.confirm({
        title: 'Save the song on your Orba to this PC?',
        body: `The app reads the song your Orba keeps right now (its own saved song file), two times, and keeps a dated copy on this PC. It only reads: nothing on the Orba changes. For a few seconds the Orba does not take other changes. ${SAVE_NOT_TRIED}`,
        confirmLabel: 'Read and save it', cancelLabel: 'Cancel', danger: false,
      });
      if (!ok) { status('Cancelled. Nothing was read.'); return false; }
      const why2 = saveWhy();
      if (why2) { status(why2, 'warn'); return false; }
      stop('Stopped, because the Orba is being read.');
      set({ step: 'save', save: { phase: 'reading', text: 'Reading the song on your Orba…' } });
      let res;
      try {
        res = await ctx.engines.addsound.readOrbaSong({ onStep: p => { if (p?.label && S().save?.phase === 'reading') set({ save: { phase: 'reading', text: `${String(p.label).replace(/\.$/, '')}…` } }); } });
      } catch (e) {
        const kind = e?.kind;
        const text = kind === 'differs' ? 'The two reads of the song were not the same, so nothing was kept. The Orba may have been saving the song just then. Wait a moment, then try again.'
          : kind === 'nosong' ? 'Your Orba has no saved song yet, so there was nothing to read. Nothing on the Orba changed.'
          : e?.own ? String(e.message) : e?.details?.stopped ? `Reading the song stopped early: ${String(e.details.stopped).replace(/\.$/, '')}. Nothing was kept. Press Check the Orba on the Sounds screen before the next transfer.`
          : `The song could not be read: ${String(e?.message || e).replace(/^refused: /, '').replace(/\.$/, '')}. Nothing was kept.`;
        set({ save: { phase: 'failed', text } });
        status(text, 'warn');
        return false;
      }
      const bytes = res?.bytes instanceof Uint8Array ? res.bytes : null;
      const song = bytes ? parseArtisong(new TextDecoder().decode(bytes)) : { ok: false };
      if (!song.ok) {
        const text = 'The Orba answered, but what it sent is not a song the app can read. Nothing was kept.';
        set({ save: { phase: 'failed', text } });
        status(text, 'warn');
        return false;
      }
      let saved;
      try { saved = await host.songs.saveOrbaCopy(toBase64(bytes)); }
      catch (e) { const text = 'The song was read, but the copy could not be saved on this PC.'; log(`save: ${e?.message || e}`); set({ save: { phase: 'failed', text } }); status(text, 'warn'); return false; }
      const rows = await rescan();
      const row = rows.find(r => r.kind === 'saved' && r.file === saved?.name) || null;
      const text = `Saved "${song.name}" from your Orba (${plural(Number(res.size) || bytes.length, 'byte')}). It is first in the song list, under Saved from my Orba.`;
      set({ save: { phase: 'done', text, rowId: row?.id || null } });
      status(text);
      return true;
    }

    // ---- MIDI files -------------------------------------------------------------------------------------
    async function listFolder(key) {
      if (!FOLDERS.some(([k]) => k === key)) throw new Error('That folder is not offered here.');
      setMidi({ folder: key, phase: 'listing', files: [], page: 0, error: null, truncated: false });
      let res;
      try {
        if (typeof host.songs?.listMidi !== 'function') throw new Error('This window cannot list files.');
        res = await host.songs.listMidi(key);
      } catch (e) {
        setMidi({ phase: 'failed', error: String(e?.message || 'This folder could not be read.') });
        status(M().error, 'warn');
        return [];
      }
      let files = (res?.files || []).map(f => ({ token: f.token, name: f.name, where: f.where, size: f.size, mtimeMs: f.mtimeMs }));
      if (mock && !files.length && key === FOLDERS[0][0]) { mockFiles ||= mockMidiFiles(); files = mockFiles.map(({ bytes, ...f }) => f); }
      files.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      setMidi({ phase: 'listed', files, truncated: !!res?.truncated });
      const label = FOLDERS.find(([k]) => k === key)[1];
      status(files.length ? `${plural(files.length, 'MIDI file')} in ${label}${res?.truncated ? ' (the list stopped early: there may be more)' : ''}.`
        : key === 'dropped' ? NO_DROPPED_MIDI : `No MIDI files in ${label} or the folders in it.`);
      return files;
    }
    async function openMidi(token) {
      const f = M().files.find(x => x.token === token);
      if (!f) throw new Error('That file is no longer in the list. Press its folder again.');
      let got;
      if (mock && mockFiles?.some(x => x.token === token)) got = { name: f.name, bytes: mockFiles.find(x => x.token === token).bytes };
      else got = await host.songs.openMidi(token);
      if (got?.refused) throw new Error(got.refused);
      const bytes = got?.bytes instanceof Uint8Array ? got.bytes : got?.bytes ? Uint8Array.from(got.bytes) : null;
      const parsed = readMidiForPlay(bytes);
      if (!parsed.ok) throw new Error(parsed.problem);
      midiData = parsed;
      const routing = defaultRouting(parsed.lanes);
      const ticks = parsed.lengthTicks;
      setMidi({ file: { name: f.name, where: f.where, tempoBpm: Math.round(parsed.tempoBpm * 10) / 10, notes: parsed.notes, seconds: Math.round((ticks * msPerTickOf(parsed.tempoBpm, parsed.ppq)) / 1000),
        lanes: parsed.lanes.map(l => ({ id: l.id, name: l.name, channel: l.channel, count: l.count })) }, routing: [...routing.entries()], lanePage: 0, target: M().target === 'pc' && padsOk() ? 'pc' : 'orba' });
      set({ step: 'routes' });
      status(`${f.name}: ${plural(parsed.lanes.length, 'track')} with notes. Pick where each one plays, then press Play it.`);
      return true;
    }
    const orbaBpmNow = () => { const t = Number(store.get().device?.state?.tempo); return t > 0 ? Math.round(t) / 100 : null; };
    function midiWhy(s = store.get()) {
      if (!midiData || !M().file) return 'Pick a MIDI file first.';
      const routing = new Map(M().routing);
      if (!midiPlayerLanes(midiData, routing).length) return 'Every track is set to Off. Pick a part for at least one.';
      if (M().target === 'pc') return padsOk() ? null : 'The PC pad sounds are not in this version.';
      return orbaWhy(s);
    }
    function playMidi() {
      const why = midiWhy();
      if (why) throw new Error(why);
      let afterStop = stop('Stopped.');
      if (quietOthers()) afterStop = true;
      const m = M();
      const lanes = midiPlayerLanes(midiData, new Map(m.routing));
      const bpm = m.tempo === 'orba' && orbaBpmNow() ? orbaBpmNow() : midiData.tempoBpm;
      const ok = startPlayer({ lanes, msPerTick: msPerTickOf(bpm, midiData.ppq), loop: false, target: m.target, title: m.file.name, kind: 'midi', id: m.file.name, afterStop });
      if (!ok) throw new Error('This MIDI file has no notes to play.');
      status(`Playing ${m.file.name} ${m.target === 'pc' ? 'on the PC pad sounds' : 'on your Orba'} at ${Math.round(bpm * 10) / 10} BPM. Stop, Esc or Stop all sound ends it.`);
      return true;
    }

    // ---- actions ----------------------------------------------------------------------------------------
    const page = (d, size = S().pageSize) => { const n = pageCount(S().rows.length, size); set({ page: Math.max(0, Math.min(n - 1, S().page + d)) }); return S().page; };
    def({ id: 'songs.rescan', label: 'Look for songs again', burstMs: 600, noKey: true, run: async () => { const rows = await rescan(); status(S().scan.error || `${plural(rows.length, 'song')} on this PC.`, S().scan.error ? 'warn' : 'info'); } });
    def({ id: 'songs.pageNext', label: 'Songs: next page', burstMs: 150, noKey: true, run: () => { const p = page(+1); status(`Page ${p + 1} of ${pageCount(S().rows.length, S().pageSize)}.`); } });
    def({ id: 'songs.pagePrev', label: 'Songs: previous page', burstMs: 150, noKey: true, run: () => { const p = page(-1); status(`Page ${p + 1} of ${pageCount(S().rows.length, S().pageSize)}.`); } });
    def({ id: 'songs.open', label: 'Open a song', burstMs: 150, noKey: true, run: async ({ id } = {}) => {
      await ensureScan();
      const row = id ? rowById(id) : S().rows[S().page * S().pageSize] || null;
      if (!row) throw new Error('That song is no longer in the list.');
      set({ step: 'song', openId: row.id });
      status(`${row.title}. ${row.loops ? `${plural(row.loops, 'part')} with a loop.` : 'No loops.'}`);
    } });
    def({ id: 'songs.back', label: 'Songs: back', burstMs: 150, noKey: true, run: () => {
      const st = S().step;
      if (st === 'save' && S().save?.phase === 'reading') { status('The song is being read. Wait until it finishes.', 'warn'); return; }
      const to = st === 'routes' ? 'midi' : 'list';
      set({ step: to, ...(st === 'save' ? { save: null } : {}) });
      status(to === 'midi' ? 'MIDI files. Press a folder.' : 'Songs.');
    } });
    def({ id: 'songs.play', label: 'Play the song on my Orba', burstMs: 500, keys: ['Shift+KeyG'], enabled: s => !playWhy(s), whyNot: s => playWhy(s), run: (args = {}) => playSong(args) });
    def({ id: 'songs.stop', label: 'Stop the song or MIDI file', burstMs: 0, run: () => { if (!stop('Stopped.')) status('Nothing from the Songs screen is playing.'); } });
    def({ id: 'songs.saveMidi', label: 'Save the song as a MIDI file', burstMs: 800, noKey: true, run: (args = {}) => saveMidi(args) });
    def({ id: 'songs.saveFromOrba', label: 'Save the song on my Orba to this PC', burstMs: 800, noKey: true, external: false, whyNot: () => saveWhy(), run: () => saveFromOrba() });
    def({ id: 'songs.midi', label: 'Play a MIDI file', burstMs: 150, noKey: true, run: () => { set({ step: 'midi' }); status('Press a folder to see the MIDI files in it.'); } });
    def({ id: 'songs.midiFolder', label: 'MIDI files: look in a folder', burstMs: 400, noKey: true, run: ({ key } = {}) => listFolder(key) });
    def({ id: 'songs.midiPageNext', label: 'MIDI files: next page', burstMs: 150, noKey: true, run: () => { const n = pageCount(M().files.length, M().pageSize); setMidi({ page: Math.min(n - 1, M().page + 1) }); status(`Page ${M().page + 1} of ${n}.`); } });
    def({ id: 'songs.midiPagePrev', label: 'MIDI files: previous page', burstMs: 150, noKey: true, run: () => { const n = pageCount(M().files.length, M().pageSize); setMidi({ page: Math.max(0, M().page - 1) }); status(`Page ${M().page + 1} of ${n}.`); } });
    def({ id: 'songs.midiOpen', label: 'MIDI files: open a file', burstMs: 400, noKey: true, run: ({ token } = {}) => openMidi(token) });
    def({ id: 'songs.midiRoute', label: 'MIDI file: where a track plays', burstMs: 0, noKey: true, run: ({ lane, part } = {}) => {
      if (!ROUTE_CHOICES.includes(part)) throw new Error('Pick Drums, Bass, Chords, Lead or Off.');
      const r = new Map(M().routing);
      if (!r.has(lane)) throw new Error('That track is not in this file.');
      r.set(lane, part);
      setMidi({ routing: [...r.entries()] });
      const l = M().file?.lanes.find(x => x.id === lane);
      status(`${l?.name || 'Track'}: ${part === 'off' ? 'off' : `plays on ${PART_LABEL[part]}`}.`);
    } });
    def({ id: 'songs.routePageNext', label: 'MIDI file: next tracks', burstMs: 150, noKey: true, run: () => { const n = pageCount(M().file?.lanes.length || 0, M().lanePageSize); setMidi({ lanePage: Math.min(n - 1, M().lanePage + 1) }); status(`Tracks page ${M().lanePage + 1} of ${n}.`); } });
    def({ id: 'songs.routePagePrev', label: 'MIDI file: previous tracks', burstMs: 150, noKey: true, run: () => { const n = pageCount(M().file?.lanes.length || 0, M().lanePageSize); setMidi({ lanePage: Math.max(0, M().lanePage - 1) }); status(`Tracks page ${M().lanePage + 1} of ${n}.`); } });
    def({ id: 'songs.midiTempo', label: 'MIDI file: which tempo', burstMs: 0, noKey: true, run: ({ tempo } = {}) => {
      if (tempo !== 'file' && tempo !== 'orba') throw new Error('Pick the file’s tempo or the Orba’s.');
      if (tempo === 'orba' && !orbaBpmNow()) throw new Error('The Orba’s tempo is not known yet. Connect the Orba first.');
      setMidi({ tempo });
      status(tempo === 'orba' ? `It plays at the Orba’s tempo, ${orbaBpmNow()} BPM.` : `It plays at the file’s own tempo, ${M().file?.tempoBpm ?? 120} BPM.`);
    } });
    def({ id: 'songs.midiTarget', label: 'MIDI file: play on the Orba or the PC', burstMs: 0, noKey: true, run: ({ target } = {}) => {
      if (target === 'pc' && !padsOk()) throw new Error('The PC pad sounds are not in this version.');
      if (target !== 'pc' && target !== 'orba') throw new Error('Pick the Orba or this PC.');
      setMidi({ target });
      status(target === 'pc' ? 'It plays on the pad sounds of this PC.' : 'It plays on the Orba’s own sounds.');
    } });
    def({ id: 'songs.midiPlay', label: 'Play the MIDI file', burstMs: 500, noKey: true, enabled: s => !midiWhy(s), whyNot: s => midiWhy(s), run: () => playMidi() });

    // --mock --mock-songs=list|song|midi|routes[-zoom]: open that step at start, -zoom at UI scale 2 (screenshots of a
    // simulated run only; its settings live in a throwaway folder).
    if (mock && flags.mockSongs) {
      const shot = String(flags.mockSongs).replace(/-zoom$/, '');
      if (/-zoom$/.test(flags.mockSongs)) { try { ctx.settings.save({ uiScale: 2 }); } catch { /* none */ } }
      (async () => {
        const rows = await rescan();
        if (shot === 'list') return;
        if (shot === 'song') {
          const row = rows.find(r => /beach day/i.test(r.title) && r.loops) || rows.find(r => r.loops) || rows[0];
          if (row) set({ step: 'song', openId: row.id });
        } else {
          set({ step: 'midi' });
          await listFolder('music');
          if (shot === 'routes' && M().files[0]) await openMidi(M().files[0].token).catch(e => log(`mock open: ${e?.message || e}`));
        }
      })().catch(e => log(`mock songs: ${e?.message || e}`));
    }

    return {
      rescan, ensureScan, rowById, openRow, soundState, stop, isPlaying: () => !!player,
      /** A song or MIDI file plays on the Orba, or a song is being set up (a file transfer waits for it). */
      isBusy: () => (!!player && playInfo?.target !== 'pc') || starting, playing: () => (playInfo ? { ...playInfo } : null),
      playWhy: () => playWhy(), saveWhy: () => saveWhy(), midiWhy: () => midiWhy(), orbaWhy: () => orbaWhy(), padsOk, orbaBpmNow,
      pageCount, setPageSize(n) { const k = Math.max(1, Math.min(12, Math.floor(Number(n)) || 4)); if (k !== S().pageSize) set({ pageSize: k, page: Math.min(S().page, pageCount(S().rows.length, k) - 1) }); },
      setMidiPageSize(n) { const k = Math.max(1, Math.min(12, Math.floor(Number(n)) || 4)); if (k !== M().pageSize) setMidi({ pageSize: k, page: Math.min(M().page, pageCount(M().files.length, k) - 1) }); },
      setLanePageSize(n) { const k = Math.max(1, Math.min(8, Math.floor(Number(n)) || 3)); if (k !== M().lanePageSize) setMidi({ lanePageSize: k, lanePage: Math.min(M().lanePage, pageCount(M().file?.lanes.length || 0, k) - 1) }); },
      routeOf: id => new Map(M().routing).get(id) || 'off',
      TARGET_PARTS, PART_LABEL, MIDI_FOLDERS: FOLDERS,
    };
  },
};
