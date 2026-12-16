// DOM helpers and shared components. Plain DOM, no framework.
// Action buttons are never given the native `disabled` property: Chromium moves the focus to
// <body> when a focused button becomes disabled. They use aria-disabled="true" instead, and
// actionButton ignores clicks while it is set.
import { prettyKey, chordOf } from './input.js';
import { pushEscape } from './escape.js';
import { createHelp } from './help.js';

/** Mark an action button available or not without ever moving the focus. */
export const setActionDisabled = (b, off) => b.setAttribute('aria-disabled', String(!!off));
export const isAriaDisabled = b => b.getAttribute('aria-disabled') === 'true';

// ---- dialog helpers (pure enough to test with a tiny fake document) --------------------------
// aria-disabled buttons stay focusable on purpose (the locked confirm button is one).
const FOCUSABLE_TAGS = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA']);
const isFocusable = el => {
  if (el.disabled || el.getAttribute('tabindex') === '-1') return false;
  if (FOCUSABLE_TAGS.has(el.tagName)) return true;
  if (el.tagName === 'A' && el.hasAttribute('href')) return true;
  const ti = el.getAttribute('tabindex');
  return ti != null && Number(ti) >= 0;
};
/** The elements Tab can reach inside `root`, in document order (hidden subtrees left out). */
export function focusablesIn(root) {
  const out = [];
  const walk = el => {
    for (const c of el?.children || []) {
      if (c.hasAttribute('hidden')) continue;
      if (isFocusable(c)) out.push(c);
      walk(c);
    }
  };
  walk(root);
  return out;
}
/** Plain text of a dialog body: a string, a node, or a list of them. Lines become separate sentences. */
export function plainText(body) {
  const one = b => {
    if (b == null || b === false) return '';
    if (Array.isArray(b)) return b.map(one).filter(Boolean).join(' ');
    if (typeof b !== 'object') return String(b);
    const kids = [...(b.childNodes || [])];
    // A node made of line elements (engine confirm bodies): keep a space between the lines.
    if (kids.length > 1 && kids.every(k => k.nodeType === 1)) return kids.map(k => k.textContent).join(' ');
    return b.textContent ?? '';
  };
  return one(body).replace(/\s+/g, ' ').trim();
}
/**
 * Can this element take the focus where the user sees it: connected, laid out (it has a box), not
 * visibility:hidden, and not inside a [hidden] part. A button a repaint hid (Add sound keeps hidden
 * buttons' space with visibility:hidden) is not shown: focus() on it would do nothing.
 */
export function isShown(el) {
  if (!el || !el.isConnected || typeof el.focus !== 'function') return false;
  if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
  try { if (typeof getComputedStyle === 'function' && getComputedStyle(el).visibility === 'hidden') return false; } catch { /* not an element */ }
  for (let x = el; x && x !== document.body; x = x.parentNode) if (typeof x.hasAttribute === 'function' && x.hasAttribute('hidden')) return false;
  return true;
}
/**
 * Where the focus goes when a dialog closes: `returnFocus` (an element or a function returning one),
 * else the element focused before it opened, when it is still shown. A button a repaint replaced or
 * hid is found again by its action when that is unambiguous. Then `fallback` (an element, or a
 * function returning one: the screen's own choice, such as the button beside it). Null when there is
 * nowhere sensible to go.
 */
export function focusBackTarget(returnFocus, before, fallback = null) {
  const pickOf = v => { try { return typeof v === 'function' ? v() : v; } catch { return null; } };
  const usable = el => !!el && el !== document.body && typeof el.focus === 'function';
  for (const el of [pickOf(returnFocus), before]) {
    if (!usable(el)) continue;
    if (isShown(el)) return el;
    const id = el.dataset?.action;
    if (id) {
      // Only when exactly one shown button has that action (row buttons share one: never guess a row).
      const twins = focusablesIn(document.body).filter(b => b !== el && b.dataset?.action === id && isShown(b));
      if (twins.length === 1) return twins[0];
    }
  }
  const fb = pickOf(fallback);
  return usable(fb) && isShown(fb) ? fb : null;
}
/** What a confirm says when it opens: "<title>. <body>" (no doubled stop after a "?" or "."). */
export function spokenConfirm(title, bodyText) {
  const t = String(title ?? '').trim(), b = String(bodyText ?? '').trim();
  if (!b) return t;
  if (!t) return b;
  return /[.?!:]$/.test(t) ? `${t} ${b}` : `${t}. ${b}`;
}

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const clear = el => { while (el.firstChild) el.firstChild.remove(); return el; };

// Click-burst tracking (auto-clickers): used to lock destructive confirms.
const clickTimes = [];
window.addEventListener('pointerdown', () => {
  const now = performance.now();
  clickTimes.push(now);
  while (clickTimes.length && now - clickTimes[0] > 1000) clickTimes.shift();
}, true);
// Time-based: a burst ends a second after its last click, with or without another click (a keyboard
// user's Enter fires no pointerdown, so a count that only shrinks on the next click would lock for ever).
export const inClickBurst = () => { const now = performance.now(); return clickTimes.filter(t => now - t <= 1000).length >= 3; };

export function createUI({ actions, store, statusEl, liveEl, getKeymap, speak, web = false }) {
  let lastPointer = { x: 0, y: 0 };
  let confirmSeq = 0;
  window.addEventListener('pointerdown', e => { lastPointer = { x: e.clientX, y: e.clientY }; }, true);
  // A press by keyboard (Enter or Space on a button) counts as a press in that button's middle, so a
  // confirm opened from Main (bottom right) puts Yes on the left, away from Main, as a click there does.
  const pressAt = el => {
    const r = el?.getBoundingClientRect?.();
    if (r && (r.width || r.height)) lastPointer = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  window.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    pressAt(e.target?.closest?.('button'));
  }, true);
  // Open confirm dialogs, newest last: { title, text } (text = what the dialog says out loud).
  const confirms = [];
  // The newest warning that came while a dialog was open: said once when the last dialog closes, and
  // only if the status line still says it (a later line, such as "Orba 2 connected.", replaced it).
  let heldWarning = null;
  const sayDialog = () => { const c = confirms.at(-1); if (!c) return false; speak?.(c.text); return true; };
  // A screen's own rule for where the focus goes when a dialog closes and the button that opened it
  // is gone or hidden: fn(opener) -> element (set while that screen is shown).
  let focusFallback = null;
  // The "?" buttons (help.js): the note is said to a screen reader, and out loud when speech is on. Another screen closes it.
  // Another screen, or the Sounds page switching between All sounds and My sounds, closes an open note.
  // A note read out loud stops when it closes, unless something else was said after it (a warning is never cut).
  let saidSeq = 0, noteSeq = -1;
  const speakRaw = speak;
  speak = speakRaw ? t => { saidSeq++; speakRaw(t); } : speakRaw;
  const help = createHelp({ h, pushEscape, announce: t => { liveEl.textContent = t; }, web,
    speak: t => { speak?.(t); noteSeq = saidSeq; },
    hush: () => { if (noteSeq === saidSeq && store.get().settings?.speak) { try { window.speechSynthesis?.cancel(); } catch { /* none */ } } noteSeq = -1; } });
  const helpWhere = s => `${s.ui?.view}|${s.ui?.soundsMode}`;
  let helpAt = helpWhere(store.get());
  store.subscribe?.(s => { const now = helpWhere(s); if (now !== helpAt) { helpAt = now; help.close(); } }, ['ui']);

  const ui = {
    h, clear, setActionDisabled,
    /** A square "?" button that opens HELP[id]'s short note (help.js). closeHelp() closes an open one. */
    help: (id, opts) => help.button(id, opts),
    closeHelp: () => help.close(),
    /**
     * A key press that presses a button it is not on (Enter on a screen's frame does its Main): counts as a
     * press in that button's middle, so a confirm it opens puts Yes away from it, as a click there does.
     */
    notePressAt: el => pressAt(el),
    /**
     * Escape stack: pushEscape(fn) -> remove(). Esc runs only the newest handler. Push only while
     * something can really be cancelled, and remove it as soon as it cannot.
     */
    pushEscape: (fn, opts) => pushEscape(fn, opts),
    /**
     * Fixed status line + screen reader announcement (+ optional speech).
     * opts.speak: 'auto' (default: warnings and errors, everything with "speak all"), 'never' (the
     * line and the live region only), 'now' (said once whenever speech is on, even without "speak all").
     * While a confirm dialog is open nothing is spoken over it: the line is still written, the newest
     * warning is said once after the dialog closes if the line still says it (never a warning a later
     * line replaced), and 'now' says the dialog's title and body again.
     */
    status(text, level = 'info', opts = {}) {
      statusEl.textContent = text;
      statusEl.className = level === 'warn' ? 'warn' : level === 'error' ? 'bad' : '';
      liveEl.textContent = text;
      store.set({ status: { text, level, at: Date.now() } });
      const mode = opts?.speak === 'never' || opts?.speak === 'now' ? opts.speak : 'auto';
      if (!speak || mode === 'never') return;
      if (confirms.length) {
        if (mode === 'now') sayDialog();
        else if (level !== 'info') heldWarning = text;
        return;
      }
      if (mode === 'now' || level !== 'info' || store.get().settings?.speakAll) speak(text);
    },
    /** The open confirm dialog (newest): { title, text } where text is what it says out loud; null when none. */
    confirmOpen: () => { const c = confirms.at(-1); return c ? { title: c.title, text: c.text } : null; },
    /** Say the open dialog's title and body again. False when no dialog is open. */
    speakConfirm: () => sayDialog(),
    /**
     * While a screen is shown: where the focus goes when a dialog closes and the element to go back
     * to is gone or hidden. fn(opener) returns an element (the button beside it, the panel's first
     * button). Returns a function that removes it.
     */
    setFocusFallback(fn) {
      const mine = typeof fn === 'function' ? fn : null;
      focusFallback = mine;
      return () => { if (focusFallback === mine) focusFallback = null; };
    },

    /**
     * A button bound to an action id. Shows its key (the hint follows remaps). Never blurs after
     * a click: availability is shown with aria-disabled, and clicks are ignored while it is set.
     * aria: false (SPEC 3.3, C1): never marked aria-disabled here, for a screen that hides a press it cannot
     * run and says why instead of dimming it (actions.run still refuses a disabled action with its reason).
     */
    actionButton(id, { label, cls = '', args = {}, showKey = true, title, aria = true } = {}) {
      const def = actions.get(id);
      const key = getKeymap()[id];
      const b = h('button', { class: `btn ${cls}`, type: 'button', title: title || def?.label, 'data-action': id },
        h('span', {}, label ?? def?.label ?? id),
        showKey ? h('span', { class: 'kb', 'data-keyhint': '' }, prettyKey(key)) : null);
      if (def && aria) setActionDisabled(b, !actions.isEnabled(id));
      b.addEventListener('click', () => { if (!isAriaDisabled(b)) actions.run(id, args, { source: 'click' }); });
      return b;
    },

    /** Stepper: [-] value [+]. format(v) returns {main, sub}. */
    stepper({ value, min, max, step = 1, format = v => ({ main: v }), onChange, label }) {
      const val = h('div', { class: 'val', role: 'status', 'aria-label': label });
      const minus = h('button', { type: 'button', 'aria-label': `${label} down` }, '−');
      const plus = h('button', { type: 'button', 'aria-label': `${label} up` }, '+');
      const el = h('div', { class: 'stepper' }, minus, val, plus);
      let v = value;
      // aria-disabled, not disabled: pressing + up to the maximum must not throw the focus away.
      const paint = () => { const f = format(v); clear(val).append(String(f.main)); if (f.sub) val.append(h('small', {}, f.sub)); setActionDisabled(minus, v <= min); setActionDisabled(plus, v >= max); };
      minus.addEventListener('click', () => { if (v > min) { v = Math.max(min, v - step); paint(); onChange(v); } });
      plus.addEventListener('click', () => { if (v < max) { v = Math.min(max, v + step); paint(); onChange(v); } });
      paint();
      return { el, set(nv) { v = nv; paint(); } };
    },

    /** Single-choice chips (radio group). */
    chips({ options, value, onChange, label }) {
      const el = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': label });
      const btns = options.map(o => {
        const b = h('button', { class: 'chip', type: 'button', role: 'radio', 'aria-pressed': String(o.value === value), 'aria-checked': String(o.value === value) }, o.label);
        b.addEventListener('click', () => onChange(o.value));
        el.append(b);
        return [o.value, b];
      });
      return { el, set(nv) { for (const [ov, b] of btns) { b.setAttribute('aria-pressed', String(ov === nv)); b.setAttribute('aria-checked', String(ov === nv)); } } };
    },

    /**
     * Confirm dialog for destructive actions. The confirm button is placed on the opposite side
     * from where the user last clicked (of the button row's own middle), accepts only after 700 ms,
     * and locks during click bursts.
     * Tab and Shift+Tab stay inside the dialog. When it closes, the focus goes back to `returnFocus`
     * (an element, or a function that returns one) or else to the element that had it before, when it
     * is still shown; if a repaint replaced or hid that button, to the one button for the same action,
     * else to the screen's fallback (setFocusFallback). The focus is never left on <body> while the
     * screen has a shown button. With speech on, the dialog says its title and body once when it
     * opens; the "say where I am" key says them again. danger: false for a confirm whose Yes changes nothing
     * (a read-only listing that only holds the port): its Yes is not red. The Yes button always has data-yes.
     */
    confirm({ title, body, confirmLabel = 'Yes, do it', cancelLabel = 'Cancel', returnFocus = null, danger = true }) {
      return new Promise(resolve => {
        const before = document.activeElement;
        const leftSideClick = lastPointer.x < window.innerWidth / 2;
        // The confirm button starts locked (aria-disabled, so it never steals or drops focus) and
        // arms after 700 ms; it locks again during click bursts.
        const yes = h('button', { class: `btn ${danger ? 'danger' : 'primary'} big`, type: 'button', 'aria-disabled': 'true', 'data-yes': '' }, confirmLabel);
        const no = h('button', { class: 'btn big', type: 'button' }, cancelLabel);
        const actionsRow = h('div', { class: 'actions' }, ...(leftSideClick ? [no, yes] : [yes, no]));
        // The body is the dialog's description, so a screen reader reads the warning, not just the title.
        const bodyId = `confirm-body-${++confirmSeq}`;
        const bodyEl = h('p', { id: bodyId }, body);
        const back = h('div', { class: 'modal-back', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, 'aria-describedby': bodyId },
          h('div', { class: 'modal' }, h('h3', {}, title), bodyEl, actionsRow));
        const entry = { title: String(title ?? ''), text: spokenConfirm(title, plainText(body)) };
        let open = true, armTimer = null, lastInside = no;
        const removeEsc = pushEscape(() => done(false), { modal: true });
        const onTop = () => confirms.at(-1) === entry;
        // input.js runs no shortcut but Panic while the dialog is open, so the dialog handles Tab
        // and the "say where I am" key itself.
        const onKey = e => {
          if (!open || !onTop() || e.repeat) return;
          if ((e.key === 'Tab' || e.code === 'Tab') && !e.ctrlKey && !e.altKey && !e.metaKey) {
            const list = focusablesIn(back);
            if (!list.length) return;
            e.preventDefault();
            const i = list.indexOf(document.activeElement);
            const j = i < 0 ? (e.shiftKey ? list.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + list.length) % list.length;
            list[j].focus();
            return;
          }
          const sayKeys = [].concat(getKeymap?.()['addsound.say'] ?? []).filter(Boolean);
          if (sayKeys.length && sayKeys.includes(chordOf(e))) { e.preventDefault(); sayDialog(); }
        };
        // Focus that lands outside (a repaint, a script) is brought back to the dialog.
        const onFocusIn = e => {
          if (!open || !onTop()) return;
          if (back.contains(e.target)) { lastInside = e.target; return; }
          const to = lastInside?.isConnected ? lastInside : no;
          if (to !== e.target) to.focus();
        };
        function done(v) {
          if (!open) return;
          open = false;
          clearTimeout(armTimer);
          removeEsc();
          document.removeEventListener('keydown', onKey, true);
          document.removeEventListener('focusin', onFocusIn, true);
          const at = confirms.indexOf(entry);
          if (at >= 0) confirms.splice(at, 1);
          back.remove();
          const fallback = () => (focusFallback ? focusFallback(before) : null);
          const to = focusBackTarget(returnFocus, before, fallback);
          try { to?.focus({ preventScroll: true }); } catch { /* gone */ }
          // Safety net: the focus did not land (the element refused it): the screen's fallback.
          if (!confirms.length && (!document.activeElement || document.activeElement === document.body)) {
            const fb = focusBackTarget(null, null, fallback);
            try { if (fb && fb !== to) fb.focus({ preventScroll: true }); } catch { /* gone */ }
          }
          // The held warning is said only while the status line still says it.
          if (!confirms.length && heldWarning) { const t = heldWarning; heldWarning = null; if (statusEl.textContent === t) speak?.(t); }
          resolve(v);
        }
        no.addEventListener('click', () => done(false));
        yes.addEventListener('click', () => { if (!isAriaDisabled(yes) && !inClickBurst()) done(true); });
        document.body.append(back);
        // L4: the side is decided by the middle of the button row itself, not the window's: a dialog placed off
        // the window's middle (Add sound places it by its frame) would otherwise open Yes right under a press
        // between the two middles. Yes then never lies under the press.
        const row = actionsRow.getBoundingClientRect?.();
        if (row && row.width > 0) {
          const yesLeft = lastPointer.x >= row.left + row.width / 2;
          if (yesLeft !== (actionsRow.firstChild === yes)) actionsRow.append(actionsRow.firstChild);
        }
        confirms.push(entry);
        document.addEventListener('keydown', onKey, true);
        document.addEventListener('focusin', onFocusIn, true);
        no.focus();
        speak?.(entry.text);
        const arm = () => { if (!open) return; const locked = inClickBurst(); setActionDisabled(yes, locked); if (locked) armTimer = setTimeout(arm, 400); };
        armTimer = setTimeout(arm, 700);
      });
    },
  };
  return ui;
}

export const PARTS_UI = [
  { key: 'drum', name: 'Drum', idx: 3, pad: 1 },
  { key: 'bass', name: 'Bass', idx: 2, pad: 2 },
  { key: 'chord', name: 'Chord', idx: 1, pad: 3 },
  { key: 'lead', name: 'Lead', idx: 0, pad: 4 },
];
