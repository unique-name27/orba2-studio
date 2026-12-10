// Mix engine: per-part volume / reverb / delay, mute + solo (volume stash), Mix Lock.
//
// Every device write goes through ctx.device.set (allowlist check, ACK, read-back, journal).
// Rapid changes are coalesced per register (150 ms debounce, latest value wins).
//
// Settings it keeps (persisted with the app settings):
//   mixStash[part] = volume (0-255) before mute. A stash present means "muted".
//   mixSolo        = { part, muted: [parts muted by this solo], wasMuted } or null.
//   mixLock[part]  = { volume, reverb, delay } kept across sound changes.
// Mute and Mix Lock are "held": when a sound change (or anything else) resets a held part's FX,
// the engine writes the wanted values back, at most once per 2 s per part, and says so.
// Success budget: after 5 re-applies within 60 s the Orba is clearly fighting back, so holding
// pauses for that part (status message) until the user locks, mutes, unmutes or sets a level again.
import { PART_NAMES } from '../../core/registers.js';

export const MIX_PARTS = ['drum', 'bass', 'chord', 'lead'];   // UI order = Orba pads 1-4
export const MIX_PARAMS = ['volume', 'reverb', 'delay'];       // pan stays hidden (encoding unverified)
export const QUICK_PCTS = [0, 25, 50, 75, 100];
export const DEFAULT_VOLUME = 200;                               // 78 %, the Orba's usual part volume
const DEBOUNCE_MS = 150;
const HOLD_GAP_MS = 2000;
const STEP_PCT = 5;
const MAX_HOLD_FAILS = 3;
const HOLD_BUDGET = 5;              // successful re-applies per part …
const HOLD_BUDGET_MS = 60000;       // … within this window, then holding pauses

export const toPct = raw => (raw == null ? null : Math.round((raw * 100) / 255));
export const fromPct = pct => Math.round((Math.max(0, Math.min(100, pct)) * 255) / 100);
const fxId = (part, param) => `fx.${part}.${param}`;
const FX_RE = /^fx\.(lead|chord|bass|drum)\.(volume|reverb|delay)$/;
const NAME_RE = /^(lead|chord|bass|drum)Name$/;
export const listNames = a => (a.length <= 1 ? (a[0] || '') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);

export default {
  id: 'mix',
  async install(ctx) {
    const { device, actions } = ctx;
    const N = p => PART_NAMES[p];
    const S = () => ctx.settings.get();
    const say = (text, level = 'info') => ctx.ui?.status(text, level);
    const control = () => device.status === 'ready' && device.mode === 'control';

    // ---- change listeners (the view) ---------------------------------------------------------
    const listeners = new Set();
    const notify = () => { for (const fn of [...listeners]) { try { fn(); } catch (e) { console.error('mix listener', e); } } };

    // ---- persisted state ---------------------------------------------------------------------
    const stashes = () => S().mixStash || {};
    const locks = () => S().mixLock || {};
    const soloState = () => (S().mixSolo?.part ? S().mixSolo : null);
    const isMuted = p => stashes()[p] != null;
    const isLocked = p => locks()[p] != null;
    const patchMap = (key, p, v) => {
      const m = { ...(S()[key] || {}) };
      if (v == null) delete m[p]; else m[p] = v;
      ctx.settings.save({ [key]: m });
    };
    const setStash = (p, v) => patchMap('mixStash', p, v);
    const setLock = (p, v) => patchMap('mixLock', p, v);
    const setSolo = v => ctx.settings.save({ mixSolo: v?.part ? v : null });

    // ---- coalescing writer: one queue per register, latest value wins ------------------------
    const regs = new Map();   // id -> { want, inflight, timer, busy, again, quiet, waiters }
    const reg = id => {
      let r = regs.get(id);
      if (!r) regs.set(id, (r = { want: null, inflight: null, timer: null, busy: false, again: false, quiet: false, waiters: [] }));
      return r;
    };
    const busyId = id => { const r = regs.get(id); return !!r && (r.want != null || r.inflight != null); };
    const labelOf = id => { const m = FX_RE.exec(id); return m ? `${N(m[1])} ${m[2]}` : id; };

    /** Queue a write; resolves { ok, value } or { ok:false, error } once it is on the Orba. */
    function write(id, value, { delay = DEBOUNCE_MS, quiet = false } = {}) {
      const r = reg(id);
      r.want = value;
      r.quiet = quiet;
      clearTimeout(r.timer);
      const done = new Promise(res => r.waiters.push(res));
      r.timer = setTimeout(() => pump(id), delay);
      notify();
      return done;
    }
    async function pump(id) {
      const r = reg(id);
      r.timer = null;
      if (r.busy) { r.again = true; return; }
      r.busy = true;
      try {
        do {
          r.again = false;
          if (r.want == null) break;
          const v = r.want, quiet = r.quiet, waiters = r.waiters.splice(0);
          r.want = null;
          r.inflight = v;
          notify();
          let res;
          try {
            if (device.state[id] !== v) await device.set(id, v);
            res = { ok: true, value: v };
            if (!quiet) say(`${labelOf(id)} ${toPct(v)}%.`);
          } catch (e) {
            res = { ok: false, error: e };
            if (!quiet) say(`Could not set ${labelOf(id)}: ${e?.message || e}`, 'error');
          }
          r.inflight = null;
          for (const w of waiters) w(res);
          notify();
        } while (r.again);
      } finally {
        r.busy = false;
      }
    }
    function cancelAll(reason) {
      for (const r of regs.values()) {
        clearTimeout(r.timer);
        r.timer = null;
        if (r.want != null) {
          r.want = null;
          for (const w of r.waiters.splice(0)) w({ ok: false, error: new Error(reason) });
        }
      }
      notify();
    }

    /** What the screen should show (0-255): the stash while muted, else the pending/in-flight/device value. */
    function shown(p, param) {
      if (param === 'volume' && isMuted(p)) return stashes()[p];
      const id = fxId(p, param), r = regs.get(id);
      if (r?.want != null) return r.want;
      if (r?.inflight != null) return r.inflight;
      return device.state[id] ?? null;
    }
    const checkPart = (p, param) => {
      if (!MIX_PARTS.includes(p)) throw new Error(`Unknown part "${p}". Use drum, bass, chord or lead.`);
      if (param != null && !MIX_PARAMS.includes(param)) throw new Error(`Unknown level "${param}". Use volume, reverb or delay.`);
    };

    // ---- levels ----------------------------------------------------------------------------------
    const holdFails = {};
    const holdPaused = {};   // part -> true while holding is paused by the success budget
    const holdApplied = {};  // part -> times (performance.now) of recent successful re-applies
    /** A user action on the part: clear the failure count and the success budget, resume holding. */
    const freshHold = p => {
      holdFails[p] = 0;
      holdApplied[p] = [];
      if (holdPaused[p]) { holdPaused[p] = false; notify(); }
    };
    /** Set a level (0-255). While muted, volume changes go to the stash (heard on unmute). */
    async function setLevel(p, param, raw, { delay = DEBOUNCE_MS, quiet = false } = {}) {
      checkPart(p, param);
      const v = Math.max(0, Math.min(255, Math.round(Number(raw))));
      if (!Number.isFinite(v)) throw new Error('That level is not a number.');
      freshHold(p);
      if (isLocked(p)) setLock(p, { ...locks()[p], [param]: v });
      if (param === 'volume' && isMuted(p)) {
        setStash(p, v);
        notify();
        if (!quiet) say(`${N(p)} is muted. Its volume will be ${toPct(v)}% when you unmute it.`);
        return { ok: true, value: v, stashed: true };
      }
      return write(fxId(p, param), v, { delay, quiet });
    }
    function step(p, param, dir) {
      checkPart(p, param);
      const cur = shown(p, param);
      if (cur == null) throw new Error('The Orba has not reported its levels yet.');
      const pc = toPct(cur);
      const next = dir > 0
        ? Math.min(100, Math.floor(pc / STEP_PCT) * STEP_PCT + STEP_PCT)
        : Math.max(0, Math.ceil(pc / STEP_PCT) * STEP_PCT - STEP_PCT);
      if (next === pc) { say(`${N(p)} ${param} is already at ${pc}%.`); return null; }
      return setLevel(p, param, fromPct(next));
    }
    function setFromArgs({ part, param, pct, value } = {}) {
      checkPart(part);
      if (!MIX_PARAMS.includes(param)) throw new Error('Say which level to set: volume, reverb or delay.');
      const raw = value != null ? Number(value) : pct != null ? fromPct(Number(pct)) : NaN;
      if (!Number.isFinite(raw)) throw new Error('Give the level as pct (0-100) or value (0-255).');
      return setLevel(part, param, raw);
    }

    // ---- mute / solo -------------------------------------------------------------------------
    const restored = new Set();   // parts that were muted when the app was last closed

    async function muteCore(p) {
      if (isMuted(p)) return stashes()[p];
      const id = fxId(p, 'volume');
      // A part already at 0 would "unmute" to silence; give it the usual level instead.
      const cur = shown(p, 'volume');
      const level = cur > 0 ? cur : DEFAULT_VOLUME;
      setStash(p, level);
      const r = await write(id, 0, { delay: 0, quiet: true });
      if (!r.ok) {
        if (device.state[id] !== 0) setStash(p, null);
        throw new Error(`Could not mute ${N(p)}: ${r.error?.message || 'no reply'}`);
      }
      return level;
    }
    async function unmuteCore(p) {
      const level = stashes()[p] ?? DEFAULT_VOLUME;
      const r = await write(fxId(p, 'volume'), level, { delay: 0, quiet: true });
      if (!r.ok) throw new Error(`Could not unmute ${N(p)}: ${r.error?.message || 'no reply'}`);
      setStash(p, null);
      restored.delete(p);
      return level;
    }

    async function mute(p) {
      checkPart(p);
      freshHold(p);
      const solo = soloState();
      if (isMuted(p)) {
        if (solo?.muted?.includes(p)) {
          setSolo({ ...solo, muted: solo.muted.filter(q => q !== p) });
          say(`${N(p)} is muted and will stay muted when the solo ends.`);
        } else say(`${N(p)} is already muted.`);
        return;
      }
      if (solo?.part === p && solo.wasMuted) setSolo({ ...solo, wasMuted: false });
      const level = await muteCore(p);
      say(`${N(p)} muted. Unmute puts it back at ${toPct(level)}%.`);
    }
    async function unmute(p) {
      checkPart(p);
      freshHold(p);
      if (!isMuted(p) && (shown(p, 'volume') ?? 1) !== 0) { say(`${N(p)} is not muted.`); return; }
      const level = await unmuteCore(p);
      const solo = soloState();
      if (solo) {
        const muted = (solo.muted || []).filter(q => q !== p);
        const next = { ...solo, muted, wasMuted: solo.part === p ? false : solo.wasMuted };
        const othersMuted = MIX_PARTS.some(q => q !== solo.part && isMuted(q));
        setSolo(muted.length || othersMuted ? next : null);
      }
      say(`${N(p)} unmuted: volume ${toPct(level)}%.`);
    }
    async function solo(p) {
      checkPart(p);
      const cur = soloState();
      if (cur?.part === p) { say(`${N(p)} is already on solo.`); return; }
      const muted = new Set(cur?.muted || []);
      let wasMuted = false, changed = false;
      try {
        if (cur && !isMuted(cur.part)) {          // switching solo: the old solo part goes quiet
          await muteCore(cur.part);
          changed = true;
          if (!cur.wasMuted) muted.add(cur.part);
        }
        for (const q of MIX_PARTS) {
          if (q !== p && !isMuted(q)) { await muteCore(q); changed = true; muted.add(q); }
        }
        if (isMuted(p)) {                           // soloing a muted part makes it heard
          wasMuted = !muted.has(p);
          await unmuteCore(p);
          changed = true;
          muted.delete(p);
        }
        changed = true;
      } finally {
        // Saved even after a partial failure, so Unsolo can put back what was changed.
        if (changed) setSolo({ part: p, muted: [...muted], wasMuted });
      }
      say(`${N(p)} on solo: ${listNames(MIX_PARTS.filter(q => q !== p).map(N))} muted. Unsolo brings them back.`);
    }
    async function unsolo() {
      const cur = soloState();
      if (!cur) { say('No part is on solo.'); return; }
      const back = [], failed = [];
      for (const q of cur.muted || []) {
        if (!isMuted(q)) continue;
        try { await unmuteCore(q); back.push(q); } catch { failed.push(q); }
      }
      if (cur.wasMuted && !isMuted(cur.part)) { try { await muteCore(cur.part); } catch { /* reported below */ } }
      setSolo(failed.length ? { ...cur, muted: failed } : null);
      if (failed.length) say(`Could not bring back ${listNames(failed.map(N))}. Try Unsolo again.`, 'error');
      else say(`Solo off.${back.length ? ` ${listNames(back.map(N))} ${back.length > 1 ? 'are' : 'is'} back on.` : ''}`);
    }

    // ---- Mix Lock ------------------------------------------------------------------------------
    function lock(p) {
      checkPart(p);
      if (isLocked(p) && holdPaused[p]) {   // "Lock again": resume with the saved levels
        freshHold(p);
        const lk = locks()[p];
        say(`Mix Lock for ${N(p)} is holding again: volume ${toPct(lk.volume)}%, reverb ${toPct(lk.reverb)}%, delay ${toPct(lk.delay)}%.`);
        checkSoon(p, 50);
        return;
      }
      const v = Object.fromEntries(MIX_PARAMS.map(k => [k, shown(p, k)]));
      if (MIX_PARAMS.some(k => v[k] == null)) throw new Error('The Orba has not reported this part’s levels yet.');
      freshHold(p);
      setLock(p, v);
      notify();
      say(`Mix Lock on for ${N(p)}: volume ${toPct(v.volume)}%, reverb ${toPct(v.reverb)}%, delay ${toPct(v.delay)}% come back when you change its sound.`);
    }
    function unlock(p) {
      checkPart(p);
      if (!isLocked(p)) { say(`Mix Lock is already off for ${N(p)}.`); return; }
      freshHold(p);
      setLock(p, null);
      notify();
      say(`Mix Lock off for ${N(p)}. A new sound will bring its own levels.`);
    }

    // ---- reset to the Original Baseline --------------------------------------------------------
    async function reset(p) {
      checkPart(p);
      const base = device.baseline?.state;
      if (!base) throw new Error('The original baseline has not been read yet, so there is nothing to reset to.');
      const vals = {};
      for (const k of MIX_PARAMS) {
        if (base[fxId(p, k)] == null) throw new Error(`The original baseline has no ${N(p)} ${k}.`);
        vals[k] = base[fxId(p, k)];
      }
      for (const k of MIX_PARAMS) {
        const r = await setLevel(p, k, vals[k], { delay: 0, quiet: true });
        if (!r.ok) throw new Error(`Could not reset ${N(p)} ${k}: ${r.error?.message || 'no reply'}`);
      }
      say(`${N(p)} back to its original levels: volume ${toPct(vals.volume)}%, reverb ${toPct(vals.reverb)}%, delay ${toPct(vals.delay)}%.${isMuted(p) ? ' It is still muted.' : ''}`);
    }

    // ---- holding mute + Mix Lock across sound changes ------------------------------------------
    const lastApply = {}, applyTimer = {}, applying = {}, recheck = {}, nameChangedAt = {}, prevName = {};
    let connects = 0, connectNotice = '', connectAt = -1e9;
    let sayBuf = [], sayLevel = 'info', sayTimer = null;
    const sayBatched = (msg, level = 'info') => {
      sayBuf.push(msg);
      if (level === 'error' || (level === 'warn' && sayLevel === 'info')) sayLevel = level;
      clearTimeout(sayTimer);
      sayTimer = setTimeout(() => {
        const pre = connectNotice && performance.now() - connectAt < 6000 ? `${connectNotice} ` : '';
        say(pre + sayBuf.join(' '), sayLevel);
        sayBuf = []; sayLevel = 'info';
      }, 250);
    };
    const needsHold = p => isLocked(p) || isMuted(p);
    /** The values a held part should have on the Orba. */
    function target(p) {
      const t = {};
      const lk = locks()[p];
      if (lk) for (const k of MIX_PARAMS) if (lk[k] != null) t[k] = lk[k];
      if (isMuted(p)) t.volume = 0;
      return t;
    }
    function checkSoon(p, ms) {
      clearTimeout(applyTimer[p]);
      applyTimer[p] = setTimeout(() => { applyTimer[p] = null; check(p); }, ms);
    }
    async function check(p) {
      if (!control() || !needsHold(p)) return;
      if (applying[p]) { recheck[p] = true; return; }
      if (holdPaused[p]) return;
      if ((holdFails[p] || 0) >= MAX_HOLD_FAILS) return;
      const t = target(p);
      const diffs = Object.keys(t).filter(k => {
        const id = fxId(p, k), dv = device.state[id];
        return dv != null && dv !== t[k] && !busyId(id);
      });
      if (!diffs.length) return;
      const wait = (lastApply[p] ?? -1e9) + HOLD_GAP_MS - performance.now();
      if (wait > 0) { checkSoon(p, wait + 20); return; }   // rate limit: deferred, never dropped
      const now = performance.now();
      holdApplied[p] = (holdApplied[p] || []).filter(t => now - t < HOLD_BUDGET_MS);
      if (holdApplied[p].length >= HOLD_BUDGET) {
        holdPaused[p] = true;
        notify();
        sayBatched(isLocked(p)
          ? `${N(p)}: the Orba keeps changing these levels back, so Mix Lock paused. Press Lock again to retry.`
          : `${N(p)}: the Orba keeps changing its volume back, so the app stopped holding the mute. Press Unmute, then Mute, to try again.`, 'warn');
        return;
      }
      lastApply[p] = now;
      applying[p] = true;
      try {
        for (const k of diffs) {
          const r = await write(fxId(p, k), t[k], { delay: 0, quiet: true });
          if (!r.ok) throw r.error || new Error('no reply');
        }
        holdFails[p] = 0;
        holdApplied[p].push(performance.now());
        const muteHeld = diffs.includes('volume') && isMuted(p);
        const locked = diffs.filter(k => !(k === 'volume' && muteHeld));
        const what = [];
        if (locked.length) what.push(`Mix Lock put back ${listNames(locked.map(k => `${k} ${toPct(t[k])}%`))}`);
        if (muteHeld) what.push(`${N(p)} stays muted`);
        const changed = performance.now() - (nameChangedAt[p] ?? -1e9) < 6000;
        sayBatched(`${changed ? `The ${N(p)} sound changed` : `${N(p)} levels on the Orba had changed`}, so ${what.join(' and ')}.`);
      } catch (e) {
        holdFails[p] = (holdFails[p] || 0) + 1;
        const stop = holdFails[p] >= MAX_HOLD_FAILS;
        sayBatched(`Could not put back the ${N(p)} levels: ${e?.message || e}.${stop ? ` Stopped retrying; it tries again after your next ${N(p)} change.` : ''}`, 'error');
      } finally {
        applying[p] = false;
        if (recheck[p]) { recheck[p] = false; checkSoon(p, HOLD_GAP_MS); }
      }
    }
    const checkAll = () => { for (const p of MIX_PARTS) check(p); };

    // ---- device events -------------------------------------------------------------------------
    device.on('change', (id, v) => {
      const m = NAME_RE.exec(id);
      if (!m) return;
      const p = m[1];
      if (prevName[p] !== undefined && prevName[p] !== v) {
        nameChangedAt[p] = performance.now();
        if (needsHold(p)) checkSoon(p, 1500);   // fallback in case no 'synced' follows
      }
      prevName[p] = v;
    });
    device.on('synced', () => { for (const p of MIX_PARTS) if (needsHold(p)) check(p); });
    device.on('mode', m => { if (m === 'control') setTimeout(checkAll, 50); notify(); });
    device.on('status', s => {
      if (s === 'ready') onReady();
      else if (s !== 'connecting') cancelAll('The Orba is not connected.');
      notify();
    });
    function onReady() {
      connects++;
      const muted = MIX_PARTS.filter(isMuted);
      const solo = soloState();
      if (!muted.length && !solo) return;
      const first = connects === 1;
      if (first) muted.forEach(p => restored.add(p));
      const when = first ? 'when you closed the app' : 'before the Orba disconnected';
      const msg = solo
        ? `${N(solo.part)} was on solo ${when}. Press Unsolo on the Mix screen to hear the other parts.`
        : `${listNames(muted.map(N))} ${muted.length > 1 ? 'were' : 'was'} muted ${when}. Press Unmute on the Mix screen to hear ${muted.length > 1 ? 'them' : 'it'}.`;
      connectNotice = `Orba 2 connected. ${msg}`;
      connectAt = performance.now();
      say(connectNotice);
    }
    // Undo (U) of a mix write: adopt the undone value so mute / Mix Lock do not fight the undo.
    let lastEntry = null;
    device.on('journal', e => {
      if (e) { lastEntry = e; return; }
      const popped = lastEntry;
      lastEntry = device.journal.at(-1) || null;
      const m = popped && FX_RE.exec(popped.id);
      if (!m) return;
      const [, p, k] = m;
      const now = device.state[popped.id];
      if (k === 'volume') {
        const solo = soloState();
        if (isMuted(p) && now !== 0) {                         // undid a mute
          setStash(p, null);
          restored.delete(p);
          if (solo?.muted?.includes(p)) setSolo({ ...solo, muted: solo.muted.filter(q => q !== p) });
        } else if (!isMuted(p) && now === 0 && popped.after > 0) {   // undid an unmute
          setStash(p, popped.after);
        }
      }
      if (isLocked(p) && now != null) setLock(p, { ...locks()[p], [k]: shown(p, k) });
      notify();
    });

    // ---- actions -------------------------------------------------------------------------------
    const ctl = s => s.device.status === 'ready' && s.device.mode === 'control';
    const rdy = s => s.device.status === 'ready';
    const def = d => actions.define({ group: 'Mix', external: true, ...d });
    for (const p of MIX_PARTS) {
      const n = N(p);
      def({ id: `mix.mute.${p}`, label: `Mute ${n}`, enabled: ctl, run: () => mute(p) });
      def({ id: `mix.unmute.${p}`, label: `Unmute ${n}`, enabled: ctl, run: () => unmute(p) });
      def({ id: `mix.muteToggle.${p}`, label: `Mute / unmute ${n}`, enabled: ctl, run: () => (isMuted(p) ? unmute(p) : mute(p)) });
      def({ id: `mix.solo.${p}`, label: `Solo ${n}`, enabled: ctl, run: () => solo(p) });
      def({ id: `mix.soloToggle.${p}`, label: `Solo / unsolo ${n}`, enabled: ctl, run: () => (soloState()?.part === p ? unsolo() : solo(p)) });
      def({ id: `mix.lock.${p}`, label: `Mix Lock ${n} on`, enabled: rdy, run: () => lock(p) });
      def({ id: `mix.unlock.${p}`, label: `Mix Lock ${n} off`, run: () => unlock(p) });
      def({ id: `mix.lockToggle.${p}`, label: `Mix Lock ${n} on / off`, enabled: s => isLocked(p) || rdy(s), run: () => (isLocked(p) ? unlock(p) : lock(p)) });
      def({ id: `mix.reset.${p}`, label: `Reset ${n} levels to the original`, enabled: s => ctl(s) && !!device.baseline?.state, run: () => reset(p) });
      for (const k of MIX_PARAMS) {
        def({ id: `mix.${k}Up.${p}`, label: `${n} ${k} up 5%`, enabled: ctl, burstMs: 120, run: () => step(p, k, +1) });
        def({ id: `mix.${k}Down.${p}`, label: `${n} ${k} down 5%`, enabled: ctl, burstMs: 120, run: () => step(p, k, -1) });
      }
    }
    def({ id: 'mix.unsolo', label: 'Solo off (all parts back)', enabled: ctl, run: () => unsolo() });
    // args: { part, param, pct } or { part, param, value (0-255) }. Burst guard off: chips on
    // different strips share this id, and repeating the same level is harmless (coalesced).
    def({ id: 'mix.set', label: 'Set a mix level', enabled: ctl, burstMs: 0, noKey: true, run: args => setFromArgs(args) });
    def({ id: 'mix.readMaster', label: 'Read master volume again', enabled: rdy, run: async () => {
      const v = await device.read('masterVolume');
      say(`Master volume on the Orba: ${v ?? 'unknown'}.`);
    } });

    return {
      PARTS: MIX_PARTS, PARAMS: MIX_PARAMS, QUICK: QUICK_PCTS, toPct, fromPct,
      shown,
      deviceValue: (p, k) => device.state[fxId(p, k)] ?? null,
      busy: (p, k) => busyId(fxId(p, k)),
      isMuted, isLocked,
      holdPaused: p => !!holdPaused[p],
      lockOf: p => locks()[p] || null,
      solo: soloState,
      soloMuted: p => !!soloState()?.muted?.includes(p),
      restored: p => restored.has(p),
      setLevel, step, mute, unmute, soloPart: solo, unsolo, lock, unlock, reset,
      check: checkAll,
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    };
  },
};
