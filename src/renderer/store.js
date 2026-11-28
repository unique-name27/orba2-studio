// Tiny observable store. Top-level keys are replaced on set(); subscribers get (state, changedKeys).
export function createStore(initial = {}) {
  let state = { ...initial };
  const subs = new Set();
  let pending = null;
  const flush = () => {
    const keys = pending; pending = null;
    for (const fn of [...subs]) { try { fn(state, keys); } catch (e) { console.error('store subscriber', e); } }
  };
  return {
    get: () => state,
    set(partial) {
      state = { ...state, ...partial };
      const ks = Object.keys(partial);
      if (!pending) { pending = new Set(ks); queueMicrotask(flush); } else ks.forEach(k => pending.add(k));
    },
    update(key, fn) { this.set({ [key]: fn(state[key]) }); },
    /** subscribe(fn, keys?) — keys limits notifications to those top-level keys. */
    subscribe(fn, keys = null) {
      const wrapped = keys ? (s, changed) => { if (keys.some(k => changed.has(k))) fn(s, changed); } : fn;
      subs.add(wrapped);
      return () => subs.delete(wrapped);
    },
  };
}
