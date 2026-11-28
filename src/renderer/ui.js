// DOM helpers and shared components. Plain DOM, no framework.
// Action buttons are never given the native `disabled` property: Chromium moves the focus to
// <body> when a focused button becomes disabled. They use aria-disabled="true" instead, and
// actionButton ignores clicks while it is set.
import { prettyKey } from './input.js';
import { pushEscape } from './escape.js';

/** Mark an action button available or not without ever moving the focus. */
export const setActionDisabled = (b, off) => b.setAttribute('aria-disabled', String(!!off));
export const isAriaDisabled = b => b.getAttribute('aria-disabled') === 'true';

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
export const inClickBurst = () => clickTimes.length >= 3;

export function createUI({ actions, store, statusEl, liveEl, getKeymap, speak }) {
  let lastPointer = { x: 0, y: 0 };
  window.addEventListener('pointerdown', e => { lastPointer = { x: e.clientX, y: e.clientY }; }, true);

  const ui = {
    h, clear, setActionDisabled,
    /**
     * Escape stack: pushEscape(fn) -> remove(). Esc runs only the newest handler. Push only while
     * something can really be cancelled, and remove it as soon as it cannot.
     */
    pushEscape: (fn, opts) => pushEscape(fn, opts),
    /** Fixed status line + screen reader announcement (+ optional speech). */
    status(text, level = 'info') {
      statusEl.textContent = text;
      statusEl.className = level === 'warn' ? 'warn' : level === 'error' ? 'bad' : '';
      liveEl.textContent = text;
      store.set({ status: { text, level, at: Date.now() } });
      if (speak && (level !== 'info' || store.get().settings?.speakAll)) speak(text);
    },

    /**
     * A button bound to an action id. Shows its key (the hint follows remaps). Never blurs after
     * a click: availability is shown with aria-disabled, and clicks are ignored while it is set.
     */
    actionButton(id, { label, cls = '', args = {}, showKey = true, title } = {}) {
      const def = actions.get(id);
      const key = getKeymap()[id];
      const b = h('button', { class: `btn ${cls}`, type: 'button', title: title || def?.label, 'data-action': id },
        h('span', {}, label ?? def?.label ?? id),
        showKey ? h('span', { class: 'kb', 'data-keyhint': '' }, prettyKey(key)) : null);
      if (def) setActionDisabled(b, !actions.isEnabled(id));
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
     * from where the user last clicked, accepts only after 700 ms, and locks during click bursts.
     */
    confirm({ title, body, confirmLabel = 'Yes, do it', cancelLabel = 'Cancel' }) {
      return new Promise(resolve => {
        const leftSideClick = lastPointer.x < window.innerWidth / 2;
        // The confirm button starts locked (aria-disabled, so it never steals or drops focus) and
        // arms after 700 ms; it locks again during click bursts.
        const yes = h('button', { class: 'btn danger big', type: 'button', 'aria-disabled': 'true' }, confirmLabel);
        const no = h('button', { class: 'btn big', type: 'button' }, cancelLabel);
        const actionsRow = h('div', { class: 'actions' }, ...(leftSideClick ? [no, yes] : [yes, no]));
        const back = h('div', { class: 'modal-back', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
          h('div', { class: 'modal' }, h('h3', {}, title), h('p', {}, body), actionsRow));
        let open = true, armTimer = null;
        const removeEsc = pushEscape(() => done(false), { modal: true });
        function done(v) {
          if (!open) return;
          open = false;
          clearTimeout(armTimer);
          removeEsc();
          back.remove();
          resolve(v);
        }
        no.addEventListener('click', () => done(false));
        yes.addEventListener('click', () => { if (!isAriaDisabled(yes) && !inClickBurst()) done(true); });
        document.body.append(back);
        no.focus();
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
