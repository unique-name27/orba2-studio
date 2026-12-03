// Escape stack: one Esc press cancels exactly one thing, the newest thing that can be cancelled.
// Push a handler only while something is actually cancellable (a confirm dialog is open, a timed
// take or a replay is running, a check is asking, a search box has focus and text) and call the
// returned remove() as soon as it is not. input.js calls runEscape() on Esc; when nothing is on
// the stack it falls back to the legacy document event 'orba:escape'.
// A modal entry (the confirm dialog) always wins over plain entries: Esc closes what is on top
// of the screen, even if something else started while the dialog was open.
const stack = [];

/** pushEscape(fn, { modal }) -> remove(). */
export function pushEscape(fn, { modal = false } = {}) {
  if (typeof fn !== 'function') throw new Error('pushEscape needs a function');
  const entry = { fn, modal };
  stack.push(entry);
  return () => { const i = stack.indexOf(entry); if (i >= 0) stack.splice(i, 1); };
}

/** Run the newest handler (newest modal one first). Returns false when the stack is empty. */
export function runEscape() {
  if (!stack.length) return false;
  let entry = null;
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i].modal) { entry = stack[i]; break; }
  entry ??= stack[stack.length - 1];
  try { entry.fn(); } catch (e) { console.error('escape handler', e); }
  return true;
}

/** True while a modal entry (the confirm dialog) is open: input.js then runs no shortcut but Panic. */
export const hasModal = () => stack.some(e => e.modal);

/** Number of handlers waiting (for tests and diagnostics). */
export const escapeDepth = () => stack.length;
