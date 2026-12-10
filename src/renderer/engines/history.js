// Note history additions (package history), shown on the Note history screen (views/capture.js + history-view.js):
// 1. A take's notes as a piano roll, with its start and its end cut one beat per press (both ways). Save as MIDI and
//    Replay then use the cut take, through the capture engine's buildRange / replayRange (the Orba only through
//    device.sendToPart, and Stop, Esc and Stop all sound end that replay like any other).
// 2. Save one pass of the loop the Orba is playing. The Orba sends its loop playback over USB MIDI (seen once, for a
//    Bass loop on firmware 1.1.17), so the capture buffer already holds it. The length is the looper engine's loop
//    (bars x tempo, known after Timed record in this session); without it, the last 4 bars at today's tempo, and the
//    status says so.
// 3. Record the sound from a PC input (history-rec.js) as a 48 kHz 16-bit WAV, with the notes played meanwhile as a
//    MIDI file of the same name, both in Documents > Orba 2 Studio > Captures (host.saveAuto, like every capture).
// The screen's state is the store key `history`. Nothing here writes to the Orba.
import { cutRange, loopPass, rollNotes, keptNotes, beatsWords, clockOf, bpmOf, wavBytes, MAX_REC_MS } from '../history-math.js';
import { createRecorder, plainAudioError } from '../history-rec.js';
import { partOf, fileStamp, oneShotFor } from './capture.js';
import { downloadPlace } from '../place.js';

const SUBDIR = 'Captures';
const TICK_MS = 250;
// A span ends just before its end time: a note that starts exactly there (the next loop pass's first note, the
// beat after an end cut) belongs to what comes next, not as a note of no length at the end of this file.
const EDGE = 1e-6;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const secs = ms => `${Math.max(1, Math.round(ms / 1000))} s`;
const where = path => { if (downloadPlace(path)) return downloadPlace(path); const s = String(path || ''); const i = s.search(/[\\/]Orba 2 Studio[\\/]/); return i >= 0 ? `Documents › ${s.slice(i + 1).split(/[\\/]+/).slice(0, -1).join(' › ')}` : 'Documents › Orba 2 Studio › Captures'; };

/**
 * @param opts.recorder  a stand-in recorder (tests); else history-rec.js, simulated on --mock runs
 * @param opts.timers    false: no intervals or timeouts (tests push by hand)
 */
export function createHistory(ctx, { recorder = null, timers = true, wallNow = () => Date.now() } = {}) {
  const { store, actions, device, host } = ctx;
  const status = (t, l) => ctx.ui?.status?.(t, l);
  const cap = () => ctx.engines?.capture?.history || null;
  const looper = () => ctx.engines?.looper || null;
  const simulated = !!ctx.flags?.mock;
  const rec = recorder || createRecorder({ simulated });
  const offs = [];

  let mode = 'list';          // 'list' | 'roll' | 'record'
  let roll = null;            // the take shown in the roll, as it was when it was opened
  const R = {                 // the sound recorder
    phase: 'idle',            // idle | looking | starting | recording | saving
    inputs: null, inputId: ctx.settings?.get?.()?.historyInputId ?? null, label: '',
    problem: '', elapsedMs: 0, peak: 0, clipped: false, notes: 0, number: 0, lastSaved: null,
  };
  let anchor = null;          // { at, bpm }: when the looper started the loop it knows (Timed record)

  // ---- state for the screen --------------------------------------------------------------------------------
  const cutModel = () => (roll ? cutRange({ t0: roll.t0, t1: roll.t1, bpm: roll.bpm, startCut: roll.startCut, endCut: roll.endCut }) : null);
  const inputOf = id => R.inputs?.find(i => i.id === id) || null;
  const chosenInput = () => inputOf(R.inputId) || R.inputs?.[0] || null;
  function snapshot() {
    const m = cutModel();
    const lp = looper()?.state?.loop || null;
    return {
      mode, simulated,
      roll: roll ? {
        id: roll.id, wall: roll.wall, open: roll.open, bpm: roll.bpm, notes: roll.notes.length, durationMs: roll.t1 - roll.t0,
        parts: [...new Set(roll.notes.map(n => n.part))], cut: m, kept: keptNotes(roll.notes, m.from, m.endCut > 0 ? m.to : Infinity),
      } : null,
      rec: {
        phase: R.phase, inputs: R.inputs ? R.inputs.map(i => ({ ...i })) : null, inputId: chosenInput()?.id ?? null, label: R.label,
        problem: R.problem, elapsedMs: R.elapsedMs, maxMs: MAX_REC_MS, peak: R.peak, clipped: R.clipped, notes: R.notes,
        number: R.number, lastSaved: R.lastSaved ? { ...R.lastSaved } : null,
      },
      loop: { known: !!lp, bars: lp?.bars ?? null, aligned: !!anchor },
    };
  }
  // Esc goes back to the takes from a sub-screen, but never during a recording (Stop and save ends that).
  let escOff = null;
  const syncEscape = () => {
    const want = mode !== 'list' && R.phase !== 'recording' && R.phase !== 'saving' && R.phase !== 'starting';
    if (want && !escOff) escOff = ctx.ui?.pushEscape?.(() => back()) || null;
    else if (!want && escOff) { const off = escOff; escOff = null; off(); }
  };
  function push() { syncEscape(); store.set({ history: snapshot() }); }
  // Shows the Note history screen when an action runs from another screen (a key, the pipe).
  const show = () => { if (store.get().ui?.view !== 'capture') ctx.showView?.('capture'); };

  // ---- 1. a take's notes, cut one beat at a time ---------------------------------------------------------------
  function openRoll(id) {
    const c = cap();
    if (!c) { status('Note history did not start, so there are no takes to show.', 'warn'); return false; }
    const takes = ctx.engines.capture.takes();
    let tid = id;
    if (tid == null || tid === '') tid = ([...takes].reverse().find(t => !t.open) || takes.at(-1))?.id;
    const raw = tid != null ? c.takeRaw(tid) : null;
    if (!raw) { status(takes.length ? 'That take is no longer in the note history.' : 'No takes yet. Play something on the Orba first.', 'warn'); return false; }
    const col = c.rangeOf(raw.start, raw.end, raw.ctx.midiMode);
    if (!col) { status(`Take ${raw.id} has no notes left in the note history.`, 'warn'); return false; }
    const notes = rollNotes(col.events, ch => partOf(ch, raw.ctx.midiMode) || `ch${ch + 1}`, oneShotFor(raw.ctx.midiMode));
    roll = { id: raw.id, wall: raw.wall, start: raw.start, end: raw.end, open: raw.open, ctx: raw.ctx, notes, t0: col.t0, t1: col.tEnd, bpm: bpmOf(raw.ctx.tempo), startCut: 0, endCut: 0 };
    mode = 'roll';
    push();
    show();
    const m = cutModel();
    status(`Take ${raw.id}: ${plural(notes.length, 'note')}, ${beatsWords(m.total)} at ${Math.round(roll.bpm)} BPM.${raw.open ? ' It is still being played: this shows it up to now.' : ''}`);
    return true;
  }
  const LIMIT_WORDS = {
    startEarlier: 'The start is at the first note already.',
    startLater: 'At least one beat has to stay.',
    endEarlier: 'At least one beat has to stay.',
    endLater: 'The end is at the last note already.',
  };
  const cutWords = m => {
    const kept = keptNotes(roll.notes, m.from, m.endCut > 0 ? m.to : Infinity);
    const s = m.startCut ? `starts at beat ${m.startBeat + 1}` : 'starts at the first note';
    const e = m.endCut ? `ends after beat ${m.endBeat}` : 'ends after the last note';
    return `Take ${roll.id} ${s} and ${e}. It keeps ${kept} of ${plural(roll.notes.length, 'note')} (${beatsWords(m.keptBeats)}).`;
  };
  function cut(which) {
    const m = cutModel();
    if (!m || mode !== 'roll') { status('Open a take first: press See a take’s notes.', 'warn'); return false; }
    const can = { startEarlier: m.canStartEarlier, startLater: m.canStartLater, endEarlier: m.canEndEarlier, endLater: m.canEndLater }[which];
    if (!can) { status(LIMIT_WORDS[which]); return false; }
    if (which === 'startEarlier') roll.startCut = m.startCut - 1;
    else if (which === 'startLater') roll.startCut = m.startCut + 1;
    else if (which === 'endEarlier') roll.endCut = m.endCut + 1;
    else roll.endCut = m.endCut - 1;
    const n = cutModel();
    roll.startCut = n.startCut; roll.endCut = n.endCut;
    push();
    status(cutWords(n));
    return true;
  }
  /** What a save or a replay of the roll reads: from..to of the buffer, notes held at the end let go at `until`. */
  const span = m => ({ from: m.from, to: m.endCut > 0 ? m.to - EDGE : roll.end, until: m.endCut > 0 ? m.to : roll.end });
  async function saveCut() {
    const c = cap();
    if (!roll || !c) { status('Open a take first: press See a take’s notes.', 'warn'); return null; }
    const m = cutModel(), sp = span(m);
    const stamp = fileStamp(roll.wall);
    const label = m.cut ? `take ${roll.id}, beats ${m.startBeat + 1}-${Math.ceil(m.endBeat - 1e-9)}` : `take ${roll.id}`;
    const b = c.buildRange({ ...sp, t0: m.from, endAt: m.endCut > 0 ? m.to : null, ctx: roll.ctx, title: `Orba 2 capture ${stamp.replace(/ (\d\d)-(\d\d)-(\d\d)$/, ' $1:$2:$3')} (${label})`, name: `Orba ${stamp} (${label}).mid`, what: label });
    if (b.empty) { status('No notes are left between the cuts. Put a beat back first.', 'warn'); return null; }
    return c.writeAuto(b);
  }
  function replayCut() {
    const c = cap();
    if (!roll || !c) { status('Open a take first: press See a take’s notes.', 'warn'); return false; }
    const sp = span(cutModel());
    return c.replayRange(roll.id, sp.from, sp.to, { until: sp.until });
  }

  // ---- 2. one pass of the playing loop ------------------------------------------------------------------------
  // The looper engine knows a loop's length after a full Timed record in this session. Where the loop starts is
  // known from the same take, until anything presses Play, Pause or Record outside the looper's own takes (or the
  // tempo changes), because the app cannot tell where the Orba's loop is after that.
  let lastPhase = 'idle', lastKind = null, recAt = null, loopKey = '';
  // The entry row says whether the loop's length (and start) is known: the screen hears of every change.
  const loopChanged = () => {
    const k = `${looper()?.state?.loop?.beats ?? 0}:${anchor ? anchor.at : ''}`;
    if (k !== loopKey) { loopKey = k; push(); }
  };
  const offLooper = looper()?.subscribe?.(s => {
    if (s.phase === 'recording' && s.kind === 'timed' && Number.isFinite(s.startAt) && s.startAt > 0) recAt = s.startAt;
    if (s.phase === 'idle' && lastPhase !== 'idle' && lastKind === 'timed') { anchor = s.loop && recAt != null ? { at: recAt, bpm: s.loop.bpm } : null; recAt = null; }
    if (!s.loop) anchor = null;
    if (s.phase !== 'idle') lastKind = s.kind ?? lastKind; else lastKind = null;
    lastPhase = s.phase;
    loopChanged();
  });
  if (offLooper) offs.push(offLooper);
  const offTransport = device?.on?.('transport', () => { if ((looper()?.state?.phase ?? 'idle') === 'idle') { anchor = null; loopChanged(); } });
  if (offTransport) offs.push(offTransport);

  async function saveLoopPass() {
    const c = cap();
    if (!c) { status('Note history did not start, so there is nothing to save.', 'warn'); return null; }
    const lp = looper()?.state?.loop || null;
    const bpm = bpmOf((device?.state?.tempo || 12000) / 100);
    const p = loopPass({ now: c.now(), bpm, loop: lp, anchor });
    const stamp = fileStamp(c.wallOf(p.from));
    const bars = `${p.bars} bar${p.bars === 1 ? '' : 's'}`;
    const label = `loop pass, ${bars}`;
    const b = c.buildRange({ from: p.from, to: p.to - EDGE, until: p.to, t0: p.from, endAt: p.to, ctx: { ...c.ctxAt(p.from), tempo: p.bpm },
      title: `Orba 2 capture ${stamp.replace(/ (\d\d)-(\d\d)-(\d\d)$/, ' $1:$2:$3')} (${label})`, name: `Orba ${stamp} (${label}).mid`, what: label });
    if (b.empty) {
      status(`No notes came from the Orba in the last ${bars} (${secs(p.ms)}). Is a loop playing? So far the Orba has been seen sending its loop over USB only for a Bass loop.`, 'warn');
      return null;
    }
    const out = await c.writeAuto(b);
    const head = `Saved one loop pass: ${bars} at ${Math.round(p.bpm)} BPM, ${plural(b.notes, 'note')}, as ${b.name} in ${where(out.path)}.`;
    if (!p.known) status(`The app does not know this loop’s length (it learns it from Timed record in this session), so it saved the last 4 bars at ${Math.round(p.bpm)} BPM instead: ${plural(b.notes, 'note')}, as ${b.name} in ${where(out.path)}.`, 'warn');
    else if (!p.aligned) status(`${head} It may start in the middle of the loop: the app does not know where the loop starts now.`);
    else status(head);
    push();
    return { ...out, pass: p };
  }

  // ---- 3. record the sound ------------------------------------------------------------------------------------
  let tickTimer = null;
  const startTicker = () => { if (timers && !tickTimer) tickTimer = setInterval(push, TICK_MS); };
  const stopTicker = () => { if (tickTimer) { clearInterval(tickTimer); tickTimer = null; } };
  const offMidi = device?.on?.('midi', d => { if (R.phase === 'recording' && d && (d[0] & 0xf0) === 0x90 && d[2] > 0) R.notes++; });
  if (offMidi) offs.push(offMidi);

  async function lookInputs() {
    if (R.phase !== 'idle') { status('The recorder is busy. Stop the recording first.', 'warn'); return null; }
    R.phase = 'looking'; R.problem = ''; push();
    try { R.inputs = await rec.listInputs(); }
    catch (e) { R.inputs = []; R.problem = plainAudioError(e); }
    if (!R.inputs.length && !R.problem) R.problem = 'No sound input was found. Plug in a microphone, or a cable into the line in, then press Look again.';
    if (!inputOf(R.inputId)) R.inputId = R.inputs[0]?.id ?? null;
    R.phase = 'idle';
    push();
    if (R.problem) status(R.problem, 'warn');
    return R.inputs;
  }
  function openRecorder() {
    mode = 'record';
    push();
    show();
    if (R.inputs == null && R.phase === 'idle') return lookInputs();
    return R.inputs;
  }
  function pickInput(id) {
    if (R.phase !== 'idle') { status('Stop the recording first, then pick another input.', 'warn'); return false; }
    const inp = inputOf(id);
    if (!inp) { status('That sound input is not in the list any more. Press Look again.', 'warn'); return false; }
    R.inputId = inp.id;
    if (!simulated) ctx.settings?.save?.({ historyInputId: inp.id });
    push();
    status(`Sound input: ${inp.label}.`);
    return true;
  }
  async function recStart() {
    if (R.phase !== 'idle') { status(R.phase === 'recording' ? 'The sound is being recorded already.' : 'One moment: the recorder is busy.', 'warn'); return false; }
    if (R.inputs == null) await lookInputs();
    const inp = chosenInput();
    if (!inp) { status(R.problem || 'No sound input was found.', 'warn'); return false; }
    R.phase = 'starting'; R.problem = ''; R.elapsedMs = 0; R.peak = 0; R.clipped = false; R.notes = 0;
    push();
    try {
      await rec.start(inp.id, {
        onBlock: b => { R.elapsedMs = b.elapsedMs; R.peak = b.peak; R.clipped = R.clipped || b.clipped; if (!timers) push(); },
        onLimit: () => { recStop('limit'); },
      });
    } catch (e) {
      R.phase = 'idle'; R.problem = e?.message || plainAudioError(e);
      push();
      status(R.problem, 'warn');
      return false;
    }
    R.phase = 'recording'; R.label = inp.label; R.number += 1;
    startTicker();
    push();
    status(`Recording the sound from ${inp.label}. Press Stop and save when you are done (at most ${MAX_REC_MS / 60000} minutes).`);
    return true;
  }
  /** Save a stopped recording: the WAV, then the notes played during it as a MIDI file with the same name. */
  async function saveRecording(res, why) {
    const c = cap();
    const startWall = c ? c.wallOf(res.startedAt) : wallNow();
    const stem = `Orba ${fileStamp(startWall)} (recording ${R.number})`;
    const wav = wavBytes(res.chunks, { channels: res.channels, sampleRate: res.sampleRate });
    const b = c?.buildRange({ from: res.startedAt, to: res.stoppedAt - EDGE, until: res.stoppedAt, t0: res.startedAt, endAt: res.stoppedAt, ctx: c.ctxAt(res.startedAt),
      title: `Orba 2 recording ${fileStamp(startWall).replace(/ (\d\d)-(\d\d)-(\d\d)$/, ' $1:$2:$3')}`, name: `${stem}.mid`, what: `recording ${R.number}` });
    // Both saves are asked for before either is waited on (a closing window still gets both requests out).
    const wavSaved = host.saveAuto({ subdir: SUBDIR, name: `${stem}.wav`, data: wav });
    const midSaved = b && !b.empty ? c.writeAuto(b) : null;
    midSaved?.catch?.(() => {});   // waited on below; this only keeps a failed WAV save from leaving it unwatched
    const wavPath = await wavSaved;
    const mid = midSaved ? await midSaved : null;
    const seconds = res.frames / res.sampleRate;
    R.lastSaved = { stem, wav: wavPath, mid: mid?.path || null, notes: mid?.notes || 0, seconds, clipped: !!res.clipped, why };
    return R.lastSaved;
  }
  async function recStop(why = 'stop') {
    if (R.phase !== 'recording') { status('Nothing is being recorded.'); return null; }
    R.phase = 'saving';
    push();
    let res = null;
    try { res = await rec.stop(); } catch (e) { console.error('recorder stop', e); }
    stopTicker();
    if (!res || !res.frames) {
      R.phase = 'idle'; push();
      status('No sound came from the input, so nothing was saved. Check the cable, or pick another input.', 'warn');
      return null;
    }
    try {
      const s = await saveRecording(res, why);
      R.phase = 'idle';
      push();
      const len = clockOf(s.seconds * 1000);
      const midText = s.mid ? ` and ${s.stem}.mid (${plural(s.notes, 'note')})` : ' (no notes were played, so there is no MIDI file)';
      const limit = why === 'limit' ? `The recording reached ${MAX_REC_MS / 60000} minutes and stopped by itself. ` : '';
      const loud = s.clipped ? ' It was too loud in places: turn the Orba down a little next time.' : '';
      status(`${limit}Saved ${s.stem}.wav (${len})${midText} in ${where(s.wav)}.${loud}`, s.clipped || why === 'limit' ? 'warn' : 'info');
      return s;
    } catch (e) {
      R.phase = 'idle'; push();
      status(`The recording could not be saved: ${e?.message || e}`, 'error');
      return null;
    }
  }
  function recToggle() {
    if (R.phase === 'recording') return recStop();
    if (R.phase !== 'idle') { status('One moment: the recorder is busy.'); return false; }
    if (mode !== 'record') { openRecorder(); status('The sound recorder: pick the sound input, then press Record.'); return false; }
    return recStart();
  }
  // The window closes during a recording: what is there is saved as it is (the save requests go out at once).
  function pagehide() {
    if (R.phase !== 'recording') return;
    const res = rec.takeNow?.();
    stopTicker();
    R.phase = 'idle';
    if (res && res.frames) saveRecording(res, 'closed').catch(() => {});
  }
  if (typeof window !== 'undefined') window.addEventListener('pagehide', pagehide);

  function back() {
    if (R.phase === 'recording' || R.phase === 'saving' || R.phase === 'starting') { status('Stop the recording first.', 'warn'); return false; }
    if (mode === 'list') return false;
    mode = 'list';
    roll = null;
    push();
    return true;
  }
  /** The Note history screen went away: the roll closes; the recorder stays only while it records. */
  function viewGone() {
    if (mode === 'roll' || (mode === 'record' && R.phase === 'idle')) { mode = 'list'; roll = null; push(); }
    else if (R.phase === 'recording') status(`Still recording the sound from ${R.label}. Go back to Note history and press Stop and save to keep it.`, 'warn');
  }

  // ---- actions ---------------------------------------------------------------------------------------------
  const def = d => actions.define({ group: 'Note history', ...d });
  const rollOpen = () => !!roll && mode === 'roll';
  const recBusy = () => R.phase === 'recording' || R.phase === 'saving' || R.phase === 'starting';
  def({ id: 'history.loopPass', label: 'Save one pass of the playing loop', keys: ['KeyO'], run: () => saveLoopPass() });
  def({ id: 'history.roll', label: 'See a take’s notes (the newest if none is given)', keys: ['KeyV'], burstMs: 150, run: ({ id } = {}) => openRoll(id) });
  def({ id: 'history.back', label: 'Back to the takes', burstMs: 150, enabled: () => mode !== 'list' && !recBusy(),
    whyNot: () => (recBusy() ? 'Stop the recording first.' : 'The takes are shown already.'), run: () => back() });
  const cutDef = (id, which, label, keys) => def({ id, label, keys, burstMs: 80,
    enabled: () => rollOpen() && !!cutModel()?.[`can${which[0].toUpperCase()}${which.slice(1)}`],
    whyNot: () => (rollOpen() ? LIMIT_WORDS[which] : 'Open a take first: press See a take’s notes.'), run: () => cut(which) });
  cutDef('history.startLater', 'startLater', 'Cut one more beat from the start', ['BracketRight']);
  cutDef('history.startEarlier', 'startEarlier', 'Put one beat back at the start', ['BracketLeft']);
  cutDef('history.endEarlier', 'endEarlier', 'Cut one more beat from the end', ['Shift+BracketLeft']);
  cutDef('history.endLater', 'endLater', 'Put one beat back at the end', ['Shift+BracketRight']);
  def({ id: 'history.saveCut', label: 'Save this take as MIDI, as cut', enabled: () => rollOpen(), whyNot: () => 'Open a take first: press See a take’s notes.', run: () => saveCut() });
  def({ id: 'history.replayCut', label: 'Replay this take as cut on the Orba',
    enabled: s => rollOpen() && !roll.open && s.device?.status === 'ready',
    whyNot: s => (!rollOpen() ? 'Open a take first: press See a take’s notes.' : roll.open ? 'This take was still being played when you opened it. Go back and open it again after a pause.' : s.device?.status !== 'ready' ? 'Connect your Orba 2 to replay a take.' : null),
    run: () => replayCut() });
  def({ id: 'history.recorder', label: 'Show the sound recorder', burstMs: 150, run: () => openRecorder() });
  // A sound input is opened only from the app window (a key or a click), never by the Remote, the pipe or the CLI.
  def({ id: 'history.recToggle', label: 'Record the sound, or stop and save it', keys: ['KeyW'], external: false, run: () => recToggle() });
  def({ id: 'history.recStart', label: 'Record the sound (WAV)', external: false, enabled: () => mode === 'record' && R.phase === 'idle' && !!chosenInput(),
    whyNot: () => (mode !== 'record' ? 'Open the sound recorder first.' : R.phase !== 'idle' ? 'The recorder is busy.' : R.problem || 'No sound input was found.'), run: () => recStart() });
  def({ id: 'history.recStop', label: 'Stop and save the sound recording', burstMs: 0, enabled: () => R.phase === 'recording', whyNot: () => 'Nothing is being recorded.', run: () => recStop() });
  def({ id: 'history.inputs', label: 'Look for sound inputs again', enabled: () => R.phase === 'idle', whyNot: () => 'Stop the recording first.', run: () => lookInputs() });
  def({ id: 'history.pickInput', label: 'Use this sound input', noKey: true, enabled: () => R.phase === 'idle', whyNot: () => 'Stop the recording first.', run: ({ id } = {}) => pickInput(id) });
  def({ id: 'history.showSaved', label: 'Show the last sound recording in its folder', enabled: () => !!R.lastSaved,
    whyNot: () => 'No sound has been recorded yet.', run: async () => { await host.reveal(R.lastSaved.wav); status(`Showing ${R.lastSaved.stem}.wav.`); } });

  // --mock --history-shot=roll|cut|record|recording: the screen in the state a picture needs (simulated runs only).
  const shot = ctx.flags?.mock ? ctx.flags?.historyShot : null;
  if (shot && timers) {
    if (shot === 'roll' || shot === 'cut') {
      setTimeout(async () => {
        // The simulated Orba plays without a pause, so its take never ends by itself.
        await actions.run('capture.newTake', {}, { source: 'click' });
        setTimeout(() => { openRoll(); if (shot === 'cut') { cut('startLater'); cut('startLater'); cut('endEarlier'); } }, 300);
      }, 4200);
    } else {
      setTimeout(async () => { await openRecorder(); if (shot === 'recording') setTimeout(() => { recStart(); }, 200); }, 1200);
    }
  }

  push();
  return {
    openRoll, cut, saveCut, replayCut, saveLoopPass, openRecorder, lookInputs, pickInput, recStart, recStop, recToggle, back, viewGone,
    /** What the roll draws: the take's notes and its cut. */
    rollModel: () => (roll ? { id: roll.id, notes: roll.notes, t0: roll.t0, t1: roll.t1, bpm: roll.bpm, cut: cutModel() } : null),
    isRecording: () => R.phase === 'recording',
    get anchor() { return anchor ? { ...anchor } : null; },
    _pagehide: pagehide,
    dispose() {
      stopTicker();
      for (const off of offs.splice(0)) { try { off(); } catch { /* ignore */ } }
      if (escOff) { escOff(); escOff = null; }
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', pagehide);
      rec.cancel?.();
    },
  };
}

export default {
  id: 'history',
  async install(ctx) { return createHistory(ctx); },
};
