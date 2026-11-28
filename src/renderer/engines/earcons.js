// Earcons: short, quiet Web Audio tones so the app can be heard as well as seen.
//   play(name)  name = ok | refused | recordStart | loopClosed | battery | tick | tickAccent
// Respects settings.earcons (default on). Plays "refused" whenever the status line shows an
// error, and warns once per session when the Orba's battery drops to 15% or less.
//
// This engine is installed first, so it also installs the Settings and Diagnostics actions
// (src/renderer/views/settings.js, diagnostics.js): those must exist before their screens are
// opened, for keys, the Looper Remote, the named pipe and the CLI.
import { installSettings } from '../views/settings.js';
import { installDiagnostics } from '../views/diagnostics.js';

// notes: [frequency Hz, start s, length s]. Peaks are relative to MASTER, which keeps them quiet.
export const EARCONS = {
  ok:          { label: 'Done',               wave: 'sine',     peak: 0.5,  notes: [[880, 0, 0.07], [1175, 0.08, 0.1]] },
  refused:     { label: 'Refused',            wave: 'triangle', peak: 0.8,  notes: [[392, 0, 0.1], [277, 0.11, 0.2]] },
  recordStart: { label: 'Recording starts',   wave: 'triangle', peak: 0.6,  notes: [[784, 0, 0.05], [1046, 0.06, 0.05], [1568, 0.12, 0.14]] },
  loopClosed:  { label: 'Loop closed',        wave: 'sine',     peak: 0.55, notes: [[1568, 0, 0.12], [1046, 0.1, 0.35]] },
  battery:     { label: 'Battery low',        wave: 'sine',     peak: 0.6,  notes: [[988, 0, 0.16], [784, 0.2, 0.16], [523, 0.4, 0.3]] },
  tick:        { label: 'Count-in beat',      wave: 'triangle', peak: 0.35, notes: [[1046, 0, 0.035]] },
  tickAccent:  { label: 'Count-in first beat', wave: 'triangle', peak: 0.6, notes: [[1568, 0, 0.05]] },
};
const MASTER = 0.25;
const LOW_BATTERY = 15;

export default {
  id: 'earcons',
  async install(ctx) {
    const { store, ui } = ctx;
    let ac = null, master = null;
    const audio = () => {
      if (!ac) {
        try {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (!AC) return null;
          ac = new AC({ latencyHint: 'interactive' });
          master = ac.createGain();
          master.gain.value = MASTER;
          master.connect(ac.destination);
        } catch (e) { console.warn('earcons: no audio', e); ac = null; return null; }
      }
      if (ac.state === 'suspended') ac.resume().catch(() => {});
      return ac;
    };
    const enabled = () => store.get().settings?.earcons !== false;

    /**
     * Play an earcon. opts.force plays even when app sounds are off (previews).
     * opts.at = performance.now()-based time in ms to schedule it (default: now).
     * Returns true if a sound was scheduled.
     */
    function play(name, { force = false, at = null } = {}) {
      const e = EARCONS[name];
      if (!e || (!force && !enabled())) return false;
      const a = audio();
      if (!a) return false;
      try {
        const t0 = a.currentTime + 0.005 + (at != null ? Math.max(0, (at - performance.now()) / 1000) : 0);
        for (const [freq, start, len] of e.notes) {
          const when = t0 + start;
          const o = a.createOscillator(), g = a.createGain();
          o.type = e.wave;
          o.frequency.value = freq;
          g.gain.setValueAtTime(0.0001, when);
          g.gain.exponentialRampToValueAtTime(e.peak, when + 0.004);
          g.gain.exponentialRampToValueAtTime(0.0001, when + len);
          o.connect(g).connect(master);
          o.start(when);
          o.stop(when + len + 0.03);
        }
        return true;
      } catch (err) { console.warn('earcons', name, err); return false; }
    }

    // Errors on the status line → "refused" (at most one every 250 ms).
    let lastAt = 0, lastPlayed = -1e9;
    store.subscribe(s => {
      const st = s.status;
      if (!st || st.level !== 'error' || st.at === lastAt) return;
      lastAt = st.at;
      const now = performance.now();
      if (now - lastPlayed < 250) return;
      lastPlayed = now;
      play('refused');
    }, ['status']);

    // Low battery: once per session.
    let batteryWarned = false;
    store.subscribe(s => {
      const d = s.device, b = d?.state?.battery;
      if (batteryWarned || d?.status !== 'ready' || typeof b !== 'number' || b > LOW_BATTERY) return;
      batteryWarned = true;
      play('battery');
      ui.status(`Orba battery is low (${b}%). Plug it in to charge.`, 'warn');
    }, ['device']);

    const api = {
      play,
      enabled,
      names: Object.keys(EARCONS),
      labels: Object.fromEntries(Object.entries(EARCONS).map(([k, v]) => [k, v.label])),
    };
    try { installSettings(ctx, { play }); } catch (e) { console.error('settings actions', e); }
    try { installDiagnostics(ctx); } catch (e) { console.error('diagnostics actions', e); }
    return api;
  },
};
