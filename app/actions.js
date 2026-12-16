// Action registry: every user-triggerable thing has an id, so keys, clicks, the Looper Remote,
// the named pipe and the CLI all run the same code with the same guards.
const UI_SOURCES = new Set(['key', 'click']);

export function createActions({ onStatus = () => {}, onError = () => {}, burstMs = () => 350, controlWhy = null } = {}) {
  const defs = new Map();
  const lastRun = new Map();
  let ctx = null;
  // A def may say why it is refused (whyNot(state, ctx) -> a sentence or null; P3, SPEC 3.4): that sentence goes
  // on the status line instead of the plain "{label} is not available right now."
  // controlWhy(def, state) -> a sentence or null: why Control is off. Used for a def without its own whyNot, and only
  // when the def would be enabled with the Orba connected and Control on (so it is off only because of Control).
  const offOnlyForControl = (d, s) => {
    if (typeof d.enabled !== 'function' || !s?.device) return false;
    try { return !!d.enabled({ ...s, device: { ...s.device, status: 'ready', mode: 'control' } }, ctx); } catch { return false; }
  };
  const refusalOf = d => {
    try { const w = typeof d.whyNot === 'function' ? d.whyNot(ctx.store.get(), ctx) : null; if (w) return String(w); } catch { /* the plain line */ }
    try {
      const s = ctx.store.get();
      if (typeof controlWhy === 'function' && offOnlyForControl(d, s)) { const w = controlWhy(d, s); if (w) return String(w); }
    } catch { /* the plain line */ }
    return `${d.label} is not available right now.`;
  };
  return {
    setContext(c) { ctx = c; },
    define(def) {
      if (!def.id || !def.run) throw new Error('action needs id and run');
      defs.set(def.id, { group: 'General', external: true, ...def });
    },
    get: id => defs.get(id),
    list: () => [...defs.values()],
    isEnabled(id) {
      const d = defs.get(id);
      if (!d) return false;
      try { return d.enabled ? !!d.enabled(ctx.store.get(), ctx) : true; } catch { return false; }
    },
    /** Run an action. Returns a promise; never throws (errors go to onError). */
    async run(id, args = {}, { source = 'click' } = {}) {
      const d = defs.get(id);
      if (!d) { onError(`Unknown action "${id}"`); return false; }
      if (!UI_SOURCES.has(source) && (d.danger || d.external === false)) {
        onError(`"${d.label}" can only be done from the app window, to keep it safe.`);
        return false;
      }
      const now = performance.now();
      const guard = d.burstMs ?? burstMs();
      if (guard > 0 && now - (lastRun.get(id) || -1e9) < guard) return false;   // burst guard (auto-repeat / click streams)
      lastRun.set(id, now);
      if (!this.isEnabled(id)) { onStatus(refusalOf(d), 'warn'); return false; }
      try {
        if (d.danger) {
          const ok = await ctx.ui.confirm({ title: d.confirmTitle || d.label, body: d.confirmBody || 'Are you sure?', confirmLabel: d.confirmLabel || d.label });
          if (!ok) { onStatus('Cancelled.'); return false; }
        }
        await d.run(args, ctx);
        return true;
      } catch (e) {
        onError(e?.message || String(e));
        return false;
      }
    },
  };
}
