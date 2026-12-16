// Hands-free looper engine: timed record (count-in -> record N bars -> auto close -> play),
// overdub one pass, and an observation log so the Orba's real transport behaviour can be learned.
//
// Everything goes through ctx.device.transport / set / read. The record toggle (value 01) is
// believed to work like this (per the spec, NOT yet confirmed on hardware): 1st press starts
// recording, 2nd press closes the loop and carries on overdubbing, 3rd press stops overdubbing.
// So the default close sequence is two presses; it can be changed in settings.looperCloseSequence.
// Seen once on the user's unit (RESEARCH.md): if NO notes were played, the 2nd press throws the
// take away (state back to 0, loopPresent 0). A further press would then start a NEW recording,
// so before every later record press of a close sequence we check for that and stop sending.
// Timed record only starts on a stopped looper with no loop: on an existing loop the first press
// would overdub instead, and the close sequence could leave the Orba overdubbing.
import { PART_KEYS, PART_NAMES, TRANSPORT_STATE_NAMES, isRecordingState } from '../../core/registers.js';

export const BARS = [1, 2, 4, 8, 16];
export const COUNT_INS = [0, 1, 2];
export const PART_CHOICES = ['active', 'drum', 'bass', 'chord', 'lead'];
export const DEFAULT_CLOSE = ['recordOverdub', 'recordOverdub'];
export const DEFAULT_OVERDUB_STOP = ['recordOverdub'];
/** Close-sequence presets offered on the Looper screen (hardware learning). */
export const CLOSE_PRESETS = [
  { id: 'rr', seq: ['recordOverdub', 'recordOverdub'], label: '2 presses: close, then stop overdub (default)', endsPlaying: true },
  { id: 'r', seq: ['recordOverdub'], label: '1 press: close only', endsPlaying: false },
  { id: 'rp', seq: ['recordOverdub', 'play'], label: 'Close, then Play', endsPlaying: true },
];
// Only these may appear in a configured sequence. Erase commands can never be sent from a sequence.
const SAFE_STEPS = new Set(['recordOverdub', 'play', 'pause']);
const BEATS_PER_BAR = 4;
const LEAD_MS = 200;        // Start press -> first count-in beat (room to schedule the audio clicks)
const SPIN_MS = 25;         // timer wakes this early, then busy-waits to the exact moment
const READ_AFTER_MS = 300;  // transport state is read this long after every command we log
const KEEP_OBS = 8;

export const STEP_NAMES = { recordOverdub: 'Record / overdub', play: 'Play', pause: 'Pause', eraseActiveLoop: 'Erase part', eraseSong: 'Erase song' };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** Args can come from clicks (booleans) or the pipe / CLI (strings). */
const isOn = on => on === true || on === 'on' || on === 'true' || on === 1 || on === '1';
export const transportName = ts => (ts == null ? 'unknown' : TRANSPORT_STATE_NAMES[ts] ?? `State ${ts}`);
/** Why a timed take cannot start from this looper state, or '' when it can (stopped, no loop). */
export function timedRecordBlock({ transportState, loopPresent } = {}) {
  if (transportState != null && transportState !== 0) {
    return `Timed record only starts when the Orba’s looper is stopped, and it reports “${transportName(transportState)}”. ${isRecordingState(transportState) ? 'Press Record / overdub (Space) to stop recording' : 'Press Pause'}, then try again.`;
  }
  if (loopPresent) return 'This part already has a loop. Timed record only works on an empty part for now; use Overdub one pass, or erase the part first.';
  return '';
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** A configured sequence, or the fallback if it is missing or contains anything unsafe. */
export function validSequence(seq, fallback = DEFAULT_CLOSE) {
  if (Array.isArray(seq) && seq.length >= 1 && seq.length <= 4 && seq.every(s => SAFE_STEPS.has(s))) return [...seq];
  return fallback ? [...fallback] : null;
}

/** Pure timing plan for a take (all times in performance.now() milliseconds). */
export function planTake({ bpm, bars, countInBars, now, lead = LEAD_MS }) {
  const beatMs = 60000 / bpm;
  const countInBeats = countInBars * BEATS_PER_BAR;
  const t0 = now + lead;
  const downbeat = t0 + countInBeats * beatMs;
  const loopBeats = bars * BEATS_PER_BAR;
  const loopMs = loopBeats * beatMs;
  return { beatMs, countInBeats, t0, downbeat, loopBeats, loopMs, closeAt: downbeat + loopMs };
}

/** One running take: cancellable timers and precise waits. */
class Take {
  constructor(kind) { this.kind = kind; this.cancelled = false; this.timers = new Set(); this.waiters = new Set(); this.nodes = []; }
  later(ms, fn) {
    const id = setTimeout(() => { this.timers.delete(id); if (!this.cancelled) fn(); }, Math.max(0, ms));
    this.timers.add(id);
  }
  /** Resolves true at `target` (coarse timer, then a short busy-wait), or false if cancelled first. */
  at(target) {
    return new Promise(resolve => {
      if (this.cancelled) return resolve(false);
      const done = v => { this.waiters.delete(done); resolve(v); };
      this.waiters.add(done);
      const fire = () => {
        if (this.cancelled) return;
        while (performance.now() < target) { /* spin for at most SPIN_MS */ }
        done(true);
      };
      const wait = target - performance.now() - SPIN_MS;
      if (wait > 0) this.later(wait, fire); else fire();
    });
  }
  cancel() {
    if (this.cancelled) return;
    this.cancelled = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const w of [...this.waiters]) w(false);
    for (const n of this.nodes) { try { n.stop(0); } catch { /* already played */ } }
    this.nodes = [];
  }
}

export default {
  id: 'looper',
  async install(ctx) {
    const { device, store, actions, host, ui } = ctx;
    const settings = () => ctx.settings.get();
    const status = (t, l) => ui.status(t, l);
    const control = s => s.device.status === 'ready' && s.device.mode === 'control';

    // ---- state ---------------------------------------------------------------------------
    const state = {
      phase: 'idle',          // idle | countin | recording | closing | overdub
      kind: null,             // 'timed' | 'overdub'
      beat: 0, bar: 0, bars: 0, countInBars: 0, number: null,
      part: null, partName: '', bpm: 0, beatMs: 0,
      countInStart: 0, downbeat: 0, startAt: 0, endAt: 0,
      loop: null,             // { bars, beats, part, partName, bpm } from the last full timed take this session
      observations: [],       // newest first, last KEEP_OBS
      warning: '',
    };
    const subs = new Set();
    const snapshot = () => ({ ...state, loop: state.loop && { ...state.loop }, observations: [...state.observations] });
    const emit = patch => {
      if (patch) Object.assign(state, patch);
      const snap = snapshot();
      store.set({ looper: snap });
      for (const fn of [...subs]) { try { fn(snap); } catch (e) { console.error('looper subscriber', e); } }
    };
    let cur = null;           // running Take
    let ownSends = 0;
    const idle = () => state.phase === 'idle';
    // Esc cancels a take only while one can be cancelled (count-in, recording, overdub). The
    // newest Esc handler wins, so a confirm dialog opened on top still gets Esc first.
    let escOff = null;
    const holdEscape = on => {
      if (on && !escOff) escOff = ui.pushEscape(() => { cancel(); });
      else if (!on && escOff) { const off = escOff; escOff = null; off(); }
    };

    // ---- options (persisted in settings) -------------------------------------------------
    const opt = {
      bars: () => (BARS.includes(settings().looperBars) ? settings().looperBars : 4),
      countIn: () => (COUNT_INS.includes(settings().looperCountIn) ? settings().looperCountIn : 1),
      snap: () => !!settings().looperSnap,
      part: () => (PART_CHOICES.includes(settings().looperPart) ? settings().looperPart : 'active'),
      closeSeq: () => validSequence(settings().looperCloseSequence, DEFAULT_CLOSE),
      closeGapMs: () => { const g = Number(settings().looperCloseGapMs); return Number.isFinite(g) && g >= 0 && g <= 1000 ? g : 100; },
      overdubStop: () => validSequence(settings().looperOverdubStopSequence, DEFAULT_OVERDUB_STOP),
    };
    const closePreset = () => { const s = opt.closeSeq().join(','); return CLOSE_PRESETS.find(p => p.seq.join(',') === s) || null; };
    const resolvePart = choice => {
      if (PART_KEYS.includes(choice)) return choice;
      return PART_KEYS[device.state.activePart ?? 0] || 'lead';
    };
    const deviceBpm = () => (device.state.tempo || 12000) / 100;

    // ---- audio: our own clock for count-in clicks ----------------------------------------
    let ac = null;
    const audio = () => {
      if (!ac) { try { ac = new AudioContext({ latencyHint: 'interactive' }); } catch { ac = null; } }
      if (ac && ac.state === 'suspended') ac.resume().catch(() => {});
      return ac;
    };
    /** performance.now() ms -> AudioContext time, compensating output latency when the browser tells us. */
    const audioTime = perfMs => {
      const ts = ac.getOutputTimestamp?.();
      const t = ts && ts.performanceTime > 0
        ? ts.contextTime + (perfMs - ts.performanceTime) / 1000
        : ac.currentTime + (perfMs - performance.now()) / 1000 - (ac.outputLatency || ac.baseLatency || 0);
      return Math.max(ac.currentTime + 0.005, t);
    };
    const tone = (take, perfMs, freq, peak, len = 0.06) => {
      if (!audio()) return;
      try {
        const when = audioTime(perfMs);
        const o = ac.createOscillator(), g = ac.createGain();
        o.type = 'triangle';
        o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, when);
        g.gain.exponentialRampToValueAtTime(peak, when + 0.003);
        g.gain.exponentialRampToValueAtTime(0.0001, when + len);
        o.connect(g).connect(ac.destination);
        o.start(when);
        o.stop(when + len + 0.02);
        take?.nodes.push(o);
      } catch (e) { console.warn('looper click', e); }
    };
    const click = (take, perfMs, accent) => tone(take, perfMs, accent ? 1568 : 1046, accent ? 0.7 : 0.35);
    const goClick = (take, perfMs) => tone(take, perfMs, 2093, 0.7, 0.09);
    const chime = () => {
      if (settings().earcons === false) return;
      const now = performance.now() + 30;
      tone(null, now, 1318, 0.35, 0.12);
      tone(null, now + 110, 1760, 0.35, 0.18);
    };
    const say = text => {
      if (!settings().speak || !window.speechSynthesis) return;
      try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.rate = 1.4; speechSynthesis.speak(u); } catch { /* speech unavailable */ }
    };

    // ---- observation log -----------------------------------------------------------------
    const observe = rec => {
      const entry = {
        t: new Date().toISOString(), mock: !!ctx.flags?.mock, ...rec,
        bpm: deviceBpm(), stateBefore: rec.stateBefore ?? null, loopPresentBefore: rec.loopPresentBefore ?? null,
      };
      setTimeout(async () => {
        try { entry.stateAfter = await device.read('transportState'); } catch (e) { entry.readError = e.message; }
        try { entry.loopPresentAfter = await device.read('loopPresent'); } catch { /* reported above */ }
        entry.readAfterMs = Math.round(performance.now() - (rec.sentAt ?? performance.now()));
        delete entry.sentAt;
        host.data?.append?.('looper', 'observations.ndjson', JSON.stringify(entry) + '\n').catch?.(() => {});
        state.observations = [entry, ...state.observations].slice(0, KEEP_OBS);
        emit();
      }, READ_AFTER_MS);
    };

    /** Send one transport command and log it. Returns the performance.now() time it went out. */
    const send = async (action, meta = {}) => {
      const stateBefore = device.state.transportState ?? null;
      const loopPresentBefore = device.state.loopPresent ?? null;
      const sentAt = performance.now();
      ownSends++;
      try { await device.transport(action); } finally { ownSends--; }
      observe({ source: 'looper', action, ...meta, sentAt, ackMs: Math.round(performance.now() - sentAt), stateBefore, loopPresentBefore });
      return sentAt;
    };

    // Notes the Orba sent us while a take or overdub was running (evidence that something was played).
    let notes = 0;
    device.on('midi', d => { if (d && (d[0] & 0xf0) === 0x90 && d[2] > 0 && (state.phase === 'recording' || state.phase === 'overdub')) notes++; });

    /** True when the Orba seems to have thrown the take away: nothing was played and it reports stopped + no loop. */
    const takeDropped = async () => {
      if (notes > 0) return false;
      try {
        const ts = await device.read('transportState');
        const lp = await device.read('loopPresent');
        return ts === 0 && lp === 0 ? { ts, lp } : false;
      } catch { return false; }
    };

    /** Send a close / stop sequence. Returns { dropped } when the guard stopped it early. */
    const runSequence = async (seq, context, meta = {}) => {
      for (let i = 0; i < seq.length; i++) {
        if (i) {
          await sleep(opt.closeGapMs());
          const drop = seq[i] === 'recordOverdub' ? await takeDropped() : false;
          if (drop) {
            const skip = { t: new Date().toISOString(), mock: !!ctx.flags?.mock, source: 'looper', context, skipped: seq.slice(i), reason: 'takeDropped', notes, state: drop.ts, loopPresent: drop.lp, ...meta };
            host.data?.append?.('looper', 'observations.ndjson', JSON.stringify(skip) + '\n').catch?.(() => {});
            return { dropped: true };
          }
        }
        device.pausePolling(600);
        await send(seq[i], { context, step: i + 1, of: seq.length, notes, ...meta });
      }
      return { dropped: false };
    };

    // The device emits 'transport' after every transport write, so looper commands sent by
    // anything else (Space, Play, the Remote, the pipe, hotkeys…) are logged too. Our own presses
    // are skipped through the ownSends counter.
    device.on('transport', (action) => {
      if (ownSends > 0) return;
      const a = typeof action === 'string' ? action : action?.action;
      if (!a) return;
      observe({ source: 'other', action: a, context: 'manual', sentAt: performance.now(), stateBefore: device.state.transportState ?? null, loopPresentBefore: device.state.loopPresent ?? null });
      if (a === 'eraseSong' || a === 'eraseActiveLoop') { if (a === 'eraseSong') emit({ loop: null }); return; }
      // During the count-in nothing has been sent yet: stop the take rather than press record
      // on a looper whose state just changed under us.
      if (state.phase === 'countin' && cur && !cur.cancelled) { cur.foreign = a; cur.cancel(); return; }
      if (!idle() && state.phase !== 'closing') {
        status('Another looper button was pressed during the timed take, so the automatic stop may be off. Check the Orba.', 'warn');
        emit({ warning: 'Another looper button was pressed during this take.' });
      }
    });
    // When the Orba stops reporting a loop (erased, here or on the Orba), the remembered length is stale.
    device.on('change', (id, v) => { if (id === 'loopPresent' && v === 0 && state.loop && idle()) emit({ loop: null }); });

    const resetPhase = () => { holdEscape(false); emit({ phase: 'idle', kind: null, number: null, beat: 0, bar: 0, countInStart: 0, downbeat: 0, startAt: 0, endAt: 0 }); };
    const toClosing = () => { holdEscape(false); emit({ phase: 'closing', number: null }); };

    // ---- timed record --------------------------------------------------------------------
    async function timedRecord(opts = {}) {
      if (!idle()) { status('A timed recording is already running. Press Esc or Cancel to stop it.', 'warn'); return false; }
      if (!control(store.get())) { status('Connect your Orba (with control on) to record.', 'warn'); return false; }
      const blocked = timedRecordBlock(device.state);
      if (blocked) { status(blocked, 'warn'); return false; }
      const bars = opts.bars != null && BARS.includes(Number(opts.bars)) ? Number(opts.bars) : opt.bars();
      const countInBars = opts.countIn != null && opts.countIn !== '' && COUNT_INS.includes(Number(opts.countIn)) ? Number(opts.countIn) : opt.countIn();
      const snap = opts.snap != null ? isOn(opts.snap) : opt.snap();
      const part = resolvePart(opts.part ?? opt.part());
      const partName = PART_NAMES[part];
      const closeSeq = opt.closeSeq();
      const bpm = deviceBpm();
      const take = cur = new Take('timed');
      let restore = null;
      let stage = 'prep';     // prep | starting (start press in flight) | started
      emit({ phase: 'countin', kind: 'timed', bars, countInBars, part, partName, bpm, beatMs: 60000 / bpm, number: null, beat: 0, bar: 0, warning: '' });
      holdEscape(true);
      const cancelledText = () => (take.foreign
        ? `Timed recording cancelled: “${STEP_NAMES[take.foreign] || take.foreign}” was pressed during the count-in. Nothing was recorded.`
        : 'Timed recording cancelled. Nothing was recorded.');

      try {
        // 1. the part to record on
        const idx = PART_KEYS.indexOf(part);
        if (device.state.activePart !== idx) {
          await device.set('activePart', idx, { journal: false });
          // A newer part switch (a part key pressed meanwhile) can take over the read-back (device LAGGING_READBACK):
          // never record on a part other than the one the take names.
          if (device.state.activePart !== idx) { status(`The Orba was switched to another part, so the take on ${partName} did not start. Nothing was recorded.`, 'warn'); return false; }
        }
        // The switch can take a moment on a real Orba: Esc during it cancels before anything else is sent.
        if (take.cancelled) { status(cancelledText()); return false; }
        // Fresh read after the part switch (the loop flag may be per part); cached values if it fails.
        let fresh = { transportState: device.state.transportState, loopPresent: device.state.loopPresent };
        try { fresh = { transportState: await device.read('transportState'), loopPresent: await device.read('loopPresent') }; } catch { /* keep the cached values */ }
        const blockedNow = timedRecordBlock(fresh);
        if (blockedNow) { status(blockedNow, 'warn'); return false; }
        // 2. snap to the grid for this take only
        if (snap) {
          const q = `quantize.${part}`;
          const before = device.state[q];
          if (before == null) status(`Could not read ${partName} quantize, so snapping is skipped for this take.`, 'warn');
          else if (before !== 1) { await device.set(q, 1, { journal: false }); restore = { id: q, value: before }; }
        }
        if (take.cancelled) { status(cancelledText()); return false; }

        // 3. schedule count-in clicks, numerals and speech on one clock
        const plan = planTake({ bpm, bars, countInBars, now: performance.now() });
        const { beatMs, countInBeats, t0, downbeat, loopBeats, loopMs } = plan;
        emit({ beatMs, countInStart: t0, downbeat, startAt: downbeat, endAt: plan.closeAt });
        audio();
        for (let i = 0; i < countInBeats; i++) {
          const at = t0 + i * beatMs;
          const beat = (i % BEATS_PER_BAR) + 1;
          click(take, at, beat === 1);
          take.later(at - performance.now(), () => { emit({ number: beat, beat, bar: Math.floor(i / BEATS_PER_BAR) + 1 }); say(String(beat)); });
        }
        goClick(take, downbeat);
        const pauseLead = downbeat - performance.now() - 300;
        if (pauseLead > 0) take.later(pauseLead, () => device.pausePolling(600));
        else device.pausePolling(Math.max(600, downbeat - performance.now() + 300));
        status(countInBars
          ? `Count-in: ${plural(countInBars, 'bar')} at ${Math.round(bpm)} BPM, then recording ${plural(bars, 'bar')} of ${partName}${restore ? ' (snapping to the grid)' : ''}. Esc cancels.`
          : `Recording ${plural(bars, 'bar')} of ${partName} now${restore ? ' (snapping to the grid)' : ''}. Esc stops early.`);

        // 4. the downbeat: start recording
        if (!(await take.at(downbeat))) { status(cancelledText()); return false; }
        // Last check before the start press (cached state; polling is paused around the downbeat).
        const blockedAtStart = timedRecordBlock(device.state);
        if (blockedAtStart) { status(`Nothing was sent. ${blockedAtStart}`, 'warn'); return false; }
        stage = 'starting';
        notes = 0;
        const startedAt = await send('recordOverdub', { context: 'timedRecord', step: 'start', lateMs: +(performance.now() - downbeat).toFixed(1), bars, part, countInBars });
        stage = 'started';
        // The loop length is measured from the moment the start press actually went out.
        const closeAt = startedAt + loopMs;
        emit({ phase: 'recording', number: 1, bar: 1, beat: 1, startAt: startedAt, endAt: closeAt });
        if (countInBars) { say('Go'); status(`Recording ${plural(bars, 'bar')} of ${partName}…`); }
        for (let b = 1; b < loopBeats; b++) {
          const at = startedAt + b * beatMs;
          take.later(at - performance.now(), () => emit({ bar: Math.floor(b / BEATS_PER_BAR) + 1, beat: (b % BEATS_PER_BAR) + 1, number: Math.floor(b / BEATS_PER_BAR) + 1 }));
        }
        take.later(closeAt - performance.now() - 300, () => device.pausePolling(600));

        // 5. after bars x 4 beats: close the loop (or sooner, if cancelled)
        const full = await take.at(closeAt);
        const stoppedInBar = state.bar || 1;
        take.cancel();   // stop any leftover timers either way
        toClosing();
        const { dropped } = await runSequence(closeSeq, 'timedRecord', { reason: full ? 'loopEnd' : 'cancel', bars, part, lateMs: full ? +(performance.now() - closeAt).toFixed(1) : null });
        if (dropped) {
          emit({ loop: null });
          status(`No notes reached the app during the take and the Orba reports no loop, so it seems the Orba threw the ${partName} take away (it does this when nothing is played). I stopped there so it would not start a new recording.`, 'warn');
          return false;
        }
        chime();
        const preset = closePreset();
        if (full) {
          emit({ loop: { bars, beats: loopBeats, part, partName, bpm } });
          status(preset && !preset.endsPlaying
            ? `Loop closed: ${plural(bars, 'bar')} of ${partName}. With the “close only” setting the Orba may still be overdubbing; press Record / overdub to stop.`
            : `Loop recorded: ${plural(bars, 'bar')} of ${partName}. Playing.`);
        } else {
          emit({ loop: null });
          status(`Stopped early in bar ${stoppedInBar} of ${bars}; the loop was closed there. Its length is unknown, so Overdub one pass will ask you to stop by hand.`);
        }
        return full;
      } catch (e) {
        status(stage === 'started'
          ? `Something went wrong during the take: ${e.message}. Check the Orba; if it is still recording, press Record / overdub (Space) to stop.`
          : stage === 'starting'
            ? `The Orba did not confirm the start of the take: ${e.message}. If it is recording anyway, press Record / overdub (Space) to stop.`
            : take.cancelled ? cancelledText() : `Could not start the timed recording: ${e.message}`, take.cancelled && stage === 'prep' ? 'info' : 'error');
        return false;
      } finally {
        take.cancel();
        if (cur === take) cur = null;
        if (restore) {
          try { await device.set(restore.id, restore.value, { journal: false }); }
          catch (e) { status(`Could not put ${partName} quantize back: ${e.message}`, 'warn'); }
        }
        resetPhase();
      }
    }

    // ---- overdub one pass ----------------------------------------------------------------
    async function overdubPass() {
      if (!idle()) { status('The looper is busy. Press Esc or Cancel first.', 'warn'); return false; }
      if (!control(store.get())) { status('Connect your Orba (with control on) to overdub.', 'warn'); return false; }
      const loop = state.loop;
      if (!device.state.loopPresent && !loop) { status('There is no loop to overdub yet. Record one first (Timed record).', 'warn'); return false; }
      if (isRecordingState(device.state.transportState)) { status('The Orba is recording right now. Press Record / overdub (Space) to stop it, then try Overdub one pass again.', 'warn'); return false; }
      const part = resolvePart('active');
      const partName = PART_NAMES[part];
      if (!loop) {
        await send('recordOverdub', { context: 'overdubManual', step: 'start', part });
        status(`Overdub started on ${partName}. I do not know this loop’s length (it was not made with Timed record in this session), so I cannot stop it for you: press Record / overdub (Space) when you are done.`, 'warn');
        return true;
      }
      const bpm = deviceBpm();
      const beatMs = 60000 / bpm;
      const loopMs = loop.beats * beatMs;   // the Orba keeps the loop in beats, so use today's tempo
      const take = cur = new Take('overdub');
      let started = false;
      try {
        emit({ phase: 'overdub', kind: 'overdub', bars: loop.bars, countInBars: 0, part, partName, bpm, beatMs, number: 1, bar: 1, beat: 1, warning: '' });
        holdEscape(true);
        device.pausePolling(600);
        notes = 0;
        const startAt = await send('recordOverdub', { context: 'overdubPass', step: 'start', part, bars: loop.bars });
        started = true;
        const endAt = startAt + loopMs;
        emit({ startAt, endAt });
        status(`Overdubbing one pass (${plural(loop.bars, 'bar')}) on ${partName}. Esc stops early.`);
        for (let b = 1; b < loop.beats; b++) {
          const at = startAt + b * beatMs;
          take.later(at - performance.now(), () => emit({ bar: Math.floor(b / BEATS_PER_BAR) + 1, beat: (b % BEATS_PER_BAR) + 1, number: Math.floor(b / BEATS_PER_BAR) + 1 }));
        }
        take.later(endAt - performance.now() - 300, () => device.pausePolling(600));
        const full = await take.at(endAt);
        take.cancel();
        toClosing();
        await runSequence(opt.overdubStop(), 'overdubPass', { reason: full ? 'loopEnd' : 'cancel', part });
        chime();
        status(full ? `Overdub pass done: one time round the ${plural(loop.bars, 'bar')} loop on ${partName}. Playing.` : `Overdub stopped early on ${partName}.`);
        return full;
      } catch (e) {
        status(started
          ? `Something went wrong during the overdub: ${e.message}. If the Orba is still overdubbing, press Record / overdub (Space) to stop.`
          : `Could not start the overdub: ${e.message}`, 'error');
        return false;
      } finally {
        take.cancel();
        if (cur === take) cur = null;
        resetPhase();
      }
    }

    // ---- cancel ----------------------------------------------------------------------------
    function cancel() {
      if (idle() || !cur) { status('Nothing to cancel.'); return false; }
      if (state.phase === 'closing') { status('Closing the loop now; one moment.'); return false; }
      cur.cancel();   // count-in: nothing is sent. Recording / overdub: the flow closes cleanly.
      return true;
    }

    // ---- option setters --------------------------------------------------------------------
    const nextOf = (list, v) => list[(list.indexOf(v) + 1) % list.length];
    const setBars = v => {
      const bars = BARS.includes(Number(v)) ? Number(v) : nextOf(BARS, opt.bars());
      ctx.settings.save({ looperBars: bars });
      status(`Timed record length: ${plural(bars, 'bar')}.`);
    };
    const setCountIn = v => {
      const n = COUNT_INS.includes(Number(v)) && v !== '' && v != null ? Number(v) : nextOf(COUNT_INS, opt.countIn());
      ctx.settings.save({ looperCountIn: n });
      status(n ? `Count-in: ${plural(n, 'bar')}.` : 'Count-in: none. Recording starts the moment you press Start.');
    };
    const setSnap = on => {
      const v = on == null ? !opt.snap() : isOn(on);
      ctx.settings.save({ looperSnap: v });
      status(v ? 'Snap to the grid during timed takes: on. The part’s quantize goes back afterwards.' : 'Snap to the grid during timed takes: off. Quantize stays as it is.');
    };
    const setPart = p => {
      const part = PART_CHOICES.includes(p) ? p : nextOf(PART_CHOICES, opt.part());
      ctx.settings.save({ looperPart: part });
      status(part === 'active' ? 'Timed record uses the active part.' : `Timed record uses the ${PART_NAMES[part]} part.`);
    };
    const setCloseSequence = (arg = {}) => {
      const preset = CLOSE_PRESETS.find(p => p.id === arg.preset) || null;
      const seq = preset ? preset.seq : validSequence(arg.sequence, null);
      if (!seq || !seq.length) { status('That close sequence is not allowed. Only Record / overdub, Play and Pause can be used.', 'warn'); return; }
      ctx.settings.save({ looperCloseSequence: seq });
      status(`Timed takes will end with: ${seq.map(s => STEP_NAMES[s]).join(', then ')}.`);
    };

    // ---- actions -----------------------------------------------------------------------------
    const def = d => actions.define({ group: 'Looper', ...d });
    // Long-running flows are not awaited, so the Remote / pipe / CLI get an answer at once.
    const bg = p => { p.catch(e => status(e?.message || String(e), 'error')); };
    def({ id: 'looper.timedRecord', label: 'Timed record', enabled: s => control(s) && idle(), run: args => { bg(timedRecord(args || {})); } });
    def({ id: 'looper.cancel', label: 'Cancel timed record', burstMs: 200, enabled: () => !idle() && state.phase !== 'closing', run: () => { cancel(); } });
    def({ id: 'looper.overdubPass', label: 'Overdub one pass', keys: ['Shift+KeyR'], enabled: s => control(s) && idle(), run: () => { bg(overdubPass()); } });
    def({ id: 'looper.setBars', label: 'Timed record: bars', burstMs: 150, run: ({ bars } = {}) => setBars(bars) });
    def({ id: 'looper.setCountIn', label: 'Timed record: count-in', burstMs: 150, run: ({ bars } = {}) => setCountIn(bars) });
    def({ id: 'looper.setSnap', label: 'Timed record: snap to grid', burstMs: 150, run: ({ on } = {}) => setSnap(on) });
    def({ id: 'looper.snapOn', label: 'Timed record: snap to grid on', run: () => setSnap(true) });
    def({ id: 'looper.snapOff', label: 'Timed record: snap to grid off', run: () => setSnap(false) });
    def({ id: 'looper.setPart', label: 'Timed record: part', burstMs: 150, run: ({ part } = {}) => setPart(part) });
    def({ id: 'looper.setCloseSequence', label: 'Timed record: how the take ends', noKey: true, run: (args = {}) => setCloseSequence(args) });
    def({ id: 'looper.revealObservations', label: 'Show the looper notes file', run: async () => {
      const text = await host.data?.read?.('looper', 'observations.ndjson');
      if (!text) { status('No looper notes yet. They are written the first time Timed record or Overdub one pass sends a command.'); return; }
      const dir = await host.userData();
      const sep = dir.includes('\\') ? '\\' : '/';
      await host.reveal(`${dir}${sep}looper${sep}observations.ndjson`);
      status(`Looper notes: ${text.trim().split('\n').length} entries.`);
    } });

    emit();
    return {
      timedRecord, cancel, overdubPass,
      get state() { return snapshot(); },
      subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
      options: () => ({ bars: opt.bars(), countIn: opt.countIn(), snap: opt.snap(), part: opt.part(), closeSequence: opt.closeSeq(), closePreset: closePreset()?.id ?? null }),
      resolvePart,
      blockReason: () => timedRecordBlock(device.state),
    };
  },
};
