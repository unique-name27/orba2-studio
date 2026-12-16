// Shared UI plumbing (Add sound v1, G4): the confirm dialog keeps the focus inside, gives it back
// when it closes and says itself out loud once; ui.status has a speak option and holds its speech
// while a dialog is open. Undo and the library's sound.load are off while an Add sound job runs.
// Runs on a tiny fake document (no DOM library): only what ui.js touches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// ---- tiny fake document ----------------------------------------------------------------------
class FNode {
  constructor() { this.parentNode = null; this.childNodes = []; }
  get children() { return this.childNodes.filter(c => c.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  append(...ns) {
    for (const n of ns) {
      const node = n instanceof FNode ? n : new FText(String(n));
      node.remove();
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  remove() {
    const p = this.parentNode;
    if (!p) return;
    // Like Chromium: removing the focused element (or its box) leaves the focus on <body>.
    const hadFocus = this.contains(doc.activeElement);
    p.childNodes.splice(p.childNodes.indexOf(this), 1);
    this.parentNode = null;
    if (hadFocus) doc.activeElement = doc.body;
  }
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  get isConnected() { return doc.body.contains(this); }
  get textContent() { return this.childNodes.map(c => c.textContent).join(''); }
  set textContent(v) { for (const c of [...this.childNodes]) c.remove(); if (v != null && v !== '') this.append(String(v)); }
}
class FText extends FNode {
  constructor(t) { super(); this.nodeType = 3; this.data = t; }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
}
class FEl extends FNode {
  constructor(tag) { super(); this.nodeType = 1; this.tagName = tag.toUpperCase(); this.attrs = new Map(); this.listeners = new Map(); this.style = {}; this.dataset = {}; this.className = ''; }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_m, c) => c.toUpperCase())] = String(v);
  }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
  removeEventListener(t, fn) { const l = this.listeners.get(t) || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); }
  click() { for (const fn of [...(this.listeners.get('click') || [])]) fn({ target: this }); }
  focus() { if (!this.isConnected) return; doc.activeElement = this; doc.fire('focusin', { target: this }); }
}
const docListeners = new Map();
const doc = {
  body: null, activeElement: null,
  createElement: t => new FEl(t),
  createTextNode: t => new FText(t),
  addEventListener(t, fn) { if (!docListeners.has(t)) docListeners.set(t, []); docListeners.get(t).push(fn); },
  removeEventListener(t, fn) { const l = docListeners.get(t) || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
  fire(t, e) { for (const fn of [...(docListeners.get(t) || [])]) fn(e); return e; },
};
doc.body = new FEl('body');
doc.activeElement = doc.body;
globalThis.document = doc;
globalThis.Node = FNode;
globalThis.window = { innerWidth: 1200, addEventListener() {}, removeEventListener() {} };

const { createUI, plainText, spokenConfirm, focusablesIn, focusBackTarget } = await import('../src/renderer/ui.js');
const { runEscape, hasModal } = await import('../src/renderer/escape.js');
const { createActions } = await import('../src/renderer/actions.js');

const key = (code, extra = {}) => doc.fire('keydown', {
  code, key: code === 'Tab' ? 'Tab' : code, repeat: false, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
  target: doc.activeElement, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra,
});
const tick = () => new Promise(r => setTimeout(r, 0));

function makeUI({ speakOn = true, speakAll = false, keymap = {} } = {}) {
  let st = { settings: { speak: speakOn, speakAll }, status: {} };
  const store = { get: () => st, set: p => { st = { ...st, ...p }; } };
  const spoken = [];
  // Like app.js: speech goes out only while the speech setting is on.
  const speak = t => { if (st.settings.speak) spoken.push(t); };
  const statusEl = new FEl('div'), liveEl = new FEl('div');
  const actions = { get: () => null, isEnabled: () => true, run: async () => true };
  const ui = createUI({ actions, store, statusEl, liveEl, getKeymap: () => keymap, speak });
  return { ui, spoken, statusEl, liveEl, store, setSettings: s => { st = { ...st, settings: { ...st.settings, ...s } }; } };
}
/** A fresh screen: one button outside the dialog, bound to an action, with the focus on it. */
function screen(action = 'addsound.send') {
  for (const c of [...doc.body.childNodes]) c.remove();
  const b = new FEl('button');
  b.setAttribute('data-action', action);
  doc.body.append(b);
  b.focus();
  return b;
}
const dialogButtons = () => {
  const back = doc.body.children.find(c => c.getAttribute('role') === 'dialog');
  return back ? focusablesIn(back) : [];
};
const byText = t => dialogButtons().find(b => b.textContent === t);

test('confirm: Tab and Shift+Tab stay inside the dialog; focus that leaves is brought back; Esc gives it back', async () => {
  const { ui } = makeUI({ speakOn: false });
  const outside = screen();
  const p = ui.confirm({ title: 'Send it?', body: 'It sends ten files.', confirmLabel: 'Send', cancelLabel: 'Keep it here' });
  assert.equal(hasModal(), true);
  const [first, second] = dialogButtons();
  assert.equal(dialogButtons().length, 2, 'Cancel and the (locked, still focusable) confirm button');
  assert.equal(doc.activeElement.textContent, 'Keep it here', 'the focus starts on Cancel');
  assert.equal(first, doc.activeElement, 'a left-side click puts Cancel first');
  let e = key('Tab');
  assert.equal(e.defaultPrevented, true);
  assert.equal(doc.activeElement, second);
  assert.equal(second.getAttribute('aria-disabled'), 'true', 'the confirm button can take the focus while it is locked');
  key('Tab');
  assert.equal(doc.activeElement, first, 'Tab wraps to the first button');
  key('Tab', { shiftKey: true });
  assert.equal(doc.activeElement, second, 'Shift+Tab wraps to the last button');
  key('Tab', { shiftKey: true });
  assert.equal(doc.activeElement, first);
  // Something outside takes the focus (a repaint, a script): it comes back to the dialog.
  outside.focus();
  assert.equal(doc.activeElement, first);
  // The focus is lost to <body> (a click on the dimmed backdrop): Tab goes back into the dialog.
  doc.activeElement = doc.body;
  key('Tab');
  assert.equal(doc.activeElement, first);
  doc.activeElement = doc.body;
  key('Tab', { shiftKey: true });
  assert.equal(doc.activeElement, second);
  // Ctrl+Tab is not taken.
  assert.equal(key('Tab', { ctrlKey: true }).defaultPrevented, false);
  assert.equal(runEscape(), true);
  assert.equal(await p, false);
  assert.equal(hasModal(), false);
  assert.equal(dialogButtons().length, 0, 'the dialog is gone');
  assert.equal(doc.activeElement, outside, 'the focus is back on the button that asked');
  // Closed: Tab is the browser's again and focus moves freely.
  assert.equal(key('Tab').defaultPrevented, false);
});

test('confirm: the focus goes back to returnFocus (element or function), or to the one button for the same action', async () => {
  const { ui } = makeUI({ speakOn: false });
  // returnFocus as an element
  const outside = screen();
  const other = new FEl('button');
  doc.body.append(other);
  let p = ui.confirm({ title: 'A', body: 'b', returnFocus: other });
  byText('Cancel').click();
  assert.equal(await p, false);
  assert.equal(doc.activeElement, other);
  // returnFocus as a function, asked when the dialog closes
  outside.focus();
  let target = null;
  p = ui.confirm({ title: 'A', body: 'b', returnFocus: () => target });
  target = other;
  byText('Cancel').click();
  await p;
  assert.equal(doc.activeElement, other);
  // A returnFocus that is gone falls back to the element focused before.
  outside.focus();
  const gone = new FEl('button');
  p = ui.confirm({ title: 'A', body: 'b', returnFocus: gone });
  byText('Cancel').click();
  await p;
  assert.equal(doc.activeElement, outside);
  // The button that asked was replaced by a repaint: its twin (same action) gets the focus.
  outside.focus();
  p = ui.confirm({ title: 'A', body: 'b' });
  outside.remove();
  const twin = new FEl('button');
  twin.setAttribute('data-action', 'addsound.send');
  doc.body.append(twin);
  byText('Cancel').click();
  await p;
  assert.equal(doc.activeElement, twin);
  // Two buttons share that action (rows): no guess, the focus is left where the browser puts it.
  twin.focus();
  p = ui.confirm({ title: 'A', body: 'b' });
  twin.remove();
  for (let i = 0; i < 2; i++) { const r = new FEl('button'); r.setAttribute('data-action', 'addsound.send'); doc.body.append(r); }
  byText('Cancel').click();
  await p;
  assert.equal(doc.activeElement, doc.body);
  // Nothing was focused before (a key with no focus): nothing to give back, no error.
  doc.activeElement = doc.body;
  assert.equal(focusBackTarget(null, doc.body), null);
  assert.equal(focusBackTarget(() => { throw new Error('x'); }, null), null);
});

test('confirm: Yes works after it arms and still gives the focus back; actions.run danger confirms are unchanged', async () => {
  const { ui } = makeUI({ speakOn: false });
  const outside = screen('looper.eraseSong');
  const p = ui.confirm({ title: 'Erase the whole song?', body: 'This deletes the loops.', confirmLabel: 'Erase all 4 parts' });
  const yes = byText('Erase all 4 parts');
  yes.click();
  assert.equal(dialogButtons().length, 2, 'a press before it arms does nothing');
  await new Promise(r => setTimeout(r, 750));
  assert.equal(yes.getAttribute('aria-disabled'), 'false');
  yes.click();
  assert.equal(await p, true);
  assert.equal(doc.activeElement, outside);

  // The action registry's own confirm (danger: 'confirm') still opens the same dialog with title/body/label.
  const said = [];
  let ran = 0;
  const actions = createActions({ onStatus: t => said.push(t), onError: t => said.push(`error: ${t}`), burstMs: () => 0 });
  const ctx = { store: { get: () => ({}) }, ui };
  actions.setContext(ctx);
  actions.define({ id: 'x.erase', label: 'Erase', danger: 'confirm', confirmTitle: 'Erase it?', confirmBody: 'Gone for good.', confirmLabel: 'Erase it', run: () => { ran++; } });
  const run = actions.run('x.erase', {}, { source: 'click' });
  await tick();
  assert.ok(byText('Erase it'), 'confirm label');
  byText('Cancel').click();
  assert.equal(await run, false);
  assert.deepEqual(said, ['Cancelled.']);
  assert.equal(ran, 0);
});

test('confirm says "<title>. <body>" once when it opens (lines become sentences); only with speech on', async () => {
  const { ui, spoken, setSettings } = makeUI({ speakOn: true });
  screen();
  let p = ui.confirm({ title: 'Erase the whole song', body: 'This deletes the loops for all four parts on the Orba.' });
  assert.deepEqual(spoken, ['Erase the whole song. This deletes the loops for all four parts on the Orba.']);
  runEscape(); await p;
  assert.equal(spoken.length, 1, 'said once: closing says nothing more');
  // A title that ends in "?" gets no extra stop; engine bodies are lists of line spans.
  const line = t => { const s = new FEl('span'); s.style.display = 'block'; s.append(t); return s; };
  p = ui.confirm({ title: 'Send a test tone to your Orba?', body: [line('It sends 10 small files.'), line('Nothing is loaded.')] });
  assert.equal(spoken.at(-1), 'Send a test tone to your Orba? It sends 10 small files. Nothing is loaded.');
  runEscape(); await p;
  // A body node made of lines (textContent alone would glue the sentences together).
  const box = new FEl('div');
  box.append(line('First line.'), line('Second line.'));
  p = ui.confirm({ title: 'Check INCEPTION on your Orba?', body: box });
  assert.equal(spoken.at(-1), 'Check INCEPTION on your Orba? First line. Second line.');
  runEscape(); await p;
  // Speech off: nothing is said.
  setSettings({ speak: false });
  const n = spoken.length;
  p = ui.confirm({ title: 'Quiet?', body: 'Yes.' });
  runEscape(); await p;
  assert.equal(spoken.length, n);
  // The helpers on their own.
  assert.equal(plainText('  a \n b '), 'a b');
  assert.equal(plainText(null), '');
  assert.equal(plainText(['One.', null, 'Two.']), 'One. Two.');
  assert.equal(spokenConfirm('Title', ''), 'Title');
  assert.equal(spokenConfirm('Title', 'Body.'), 'Title. Body.');
  assert.equal(spokenConfirm('Move the P key?', 'P is taken.'), 'Move the P key? P is taken.');
});

test('status: speak option auto / never / now; the line and live region are always written; old two-argument calls unchanged', () => {
  const { ui, spoken, statusEl, liveEl, store, setSettings } = makeUI({ speakOn: true, speakAll: false });
  ui.status('Loaded Orba 2 Bass into Bass.');
  assert.equal(statusEl.textContent, 'Loaded Orba 2 Bass into Bass.');
  assert.equal(liveEl.textContent, 'Loaded Orba 2 Bass into Bass.');
  assert.equal(statusEl.className, '');
  assert.equal(store.get().status.text, 'Loaded Orba 2 Bass into Bass.');
  assert.equal(store.get().status.level, 'info');
  assert.deepEqual(spoken, [], 'info is not spoken without "speak all"');
  ui.status('Looking for your Orba 2.', 'warn');
  assert.equal(statusEl.className, 'warn');
  ui.status('Could not talk to the Orba.', 'error');
  assert.equal(statusEl.className, 'bad');
  assert.deepEqual(spoken, ['Looking for your Orba 2.', 'Could not talk to the Orba.'], 'warnings and errors are spoken (auto)');
  spoken.length = 0;
  ui.status('File 3 of 10, 30 percent.', 'info', { speak: 'never' });
  ui.status('A warning nobody should hear twice.', 'warn', { speak: 'never' });
  assert.deepEqual(spoken, [], "'never' never speaks");
  assert.equal(liveEl.textContent, 'A warning nobody should hear twice.', "'never' still writes the live region");
  assert.equal(statusEl.className, 'warn');
  ui.status('Add sound. Step 3: send.', 'info', { speak: 'now' });
  assert.deepEqual(spoken, ['Add sound. Step 3: send.'], "'now' speaks once without speak all");
  ui.status('Unknown option is auto.', 'info', { speak: 'loud' });
  ui.status('Null options are auto.', 'info', null);
  assert.equal(spoken.length, 1);
  setSettings({ speakAll: true });
  ui.status('Speak all: info is said.');
  assert.equal(spoken.at(-1), 'Speak all: info is said.');
  ui.status('Speak all still respects never.', 'info', { speak: 'never' });
  assert.equal(spoken.at(-1), 'Speak all: info is said.');
  setSettings({ speak: false, speakAll: true });
  const n = spoken.length;
  ui.status('Speech off.', 'warn');
  ui.status('Speech off, now.', 'info', { speak: 'now' });
  assert.equal(spoken.length, n, 'speech off: nothing, whatever the option');
});

test('status while a confirm is open: nothing is spoken over it; the newest warning is said once after it closes', async () => {
  const { ui, spoken, statusEl, setSettings } = makeUI({ speakOn: true, speakAll: true });
  screen();
  const p = ui.confirm({ title: 'Use the test tone as your Bass?', body: 'No fix is known.' });
  assert.deepEqual(spoken, ['Use the test tone as your Bass? No fix is known.']);
  ui.status('Looking for your Orba 2.', 'warn');
  ui.status('Progress line.', 'info');
  ui.status('The Orba is in read-only mode.', 'warn');
  ui.status('A quiet one.', 'error', { speak: 'never' });
  assert.equal(statusEl.textContent, 'A quiet one.', 'still written while the dialog is open');
  assert.equal(spoken.length, 1, 'the dialog is not cut off');
  assert.deepEqual(ui.confirmOpen(), { title: 'Use the test tone as your Bass?', text: 'Use the test tone as your Bass? No fix is known.' });
  // "Where am I" (speak 'now') during the dialog says the dialog again, not the status text.
  ui.status('Add sound. Step 5.', 'info', { speak: 'now' });
  assert.equal(spoken.at(-1), 'Use the test tone as your Bass? No fix is known.');
  assert.equal(ui.speakConfirm(), true);
  assert.equal(spoken.length, 3);
  runEscape();
  await p;
  // v1 fix S changes exactly this: the held warning is said only while the status line still says
  // it. Here later lines ('A quiet one.', then the "where am I" line) replaced it, so nothing is said
  // (the newest held warning that is still the line is said once: see the nested dialogs test and the
  // S test below).
  assert.equal(statusEl.textContent, 'Add sound. Step 5.');
  assert.equal(spoken.length, 3, 'a warning the line no longer says is not spoken');
  assert.equal(ui.confirmOpen(), null);
  assert.equal(ui.speakConfirm(), false);
  // Nothing is held any more: the next dialog closing says nothing extra.
  const p2 = ui.confirm({ title: 'Again?', body: 'Yes.' });
  runEscape(); await p2;
  assert.deepEqual(spoken.slice(3), ['Again? Yes.']);
  // Speech turned off while the dialog was open: the held warning is not forced out.
  const p3 = ui.confirm({ title: 'T', body: 'B' });
  assert.equal(spoken.at(-1), 'T. B');
  ui.status('Held.', 'warn');
  setSettings({ speak: false });
  runEscape(); await p3;
  assert.equal(spoken.at(-1), 'T. B');
});

test('confirm: the "say where I am" key says the dialog again; nested dialogs: only the top one traps and speaks', async () => {
  const { ui, spoken } = makeUI({ speakOn: true, keymap: { 'addsound.say': ['KeyI'], panic: 'KeyX' } });
  const outside = screen();
  const p1 = ui.confirm({ title: 'First', body: 'One.', cancelLabel: 'No one' });
  const e = key('KeyI');
  assert.equal(e.defaultPrevented, true);
  assert.deepEqual(spoken, ['First. One.', 'First. One.']);
  assert.equal(key('KeyI', { repeat: true }).defaultPrevented, false, 'auto-repeat is ignored');
  assert.equal(key('KeyJ').defaultPrevented, false, 'other keys are left alone');
  const lowerCancel = doc.activeElement;
  const p2 = ui.confirm({ title: 'Second', body: 'Two.', cancelLabel: 'No two' });
  assert.equal(doc.activeElement.textContent, 'No two');
  ui.status('Held while both are open.', 'warn');
  key('KeyI');
  assert.equal(spoken.at(-1), 'Second. Two.', 'the top dialog speaks');
  key('Tab'); key('Tab');
  assert.equal(doc.activeElement.textContent, 'No two', 'Tab cycles only the top dialog');
  runEscape();
  assert.equal(await p2, false);
  assert.equal(doc.activeElement, lowerCancel, 'focus back inside the dialog below');
  assert.equal(spoken.at(-1), 'Second. Two.', 'the held warning waits for the last dialog');
  key('Tab');
  assert.equal(doc.activeElement.textContent, 'Yes, do it', 'the dialog below traps again');
  runEscape();
  assert.equal(await p1, false);
  assert.equal(spoken.at(-1), 'Held while both are open.');
  assert.equal(doc.activeElement, outside);
  // No say key defined: the dialog takes no letter keys.
  const { ui: ui2, spoken: s2 } = makeUI({ speakOn: true, keymap: {} });
  const p3 = ui2.confirm({ title: 'T', body: 'B' });
  assert.equal(key('KeyI').defaultPrevented, false);
  assert.equal(s2.length, 1);
  runEscape(); await p3;
});

// ---- v1 fixes S and Q ------------------------------------------------------------------------------
test('S: a warning held while a dialog is open is said on close only if the status line still says it', async () => {
  const { ui, spoken, statusEl } = makeUI({ speakOn: true, speakAll: false });
  screen();
  // The Orba drops for a moment and comes back while the user listens to a long warning.
  let p = ui.confirm({ title: 'Use INCEPTION as your Bass sound?', body: 'Your Orba has played it before.' });
  ui.status('Looking for your Orba 2. Plug it in with USB and turn it on.', 'warn');
  ui.status('Orba 2 connected.');
  runEscape(); await p;
  assert.equal(statusEl.textContent, 'Orba 2 connected.');
  assert.deepEqual(spoken, ['Use INCEPTION as your Bass sound? Your Orba has played it before.'], 'warn then info: nothing is said on close');
  // A warning that is still the line is said once, after the dialog.
  p = ui.confirm({ title: 'T', body: 'B' });
  ui.status('Looking for your Orba 2.', 'warn');
  ui.status('Orba 2 connected.');
  ui.status('Artiphon Connect is open. Close it before you send or load a sound.', 'warn');
  runEscape(); await p;
  assert.deepEqual(spoken.slice(1), ['T. B', 'Artiphon Connect is open. Close it before you send or load a sound.']);
  // Said once: the next dialog says nothing extra.
  p = ui.confirm({ title: 'U', body: 'V' });
  runEscape(); await p;
  assert.deepEqual(spoken.slice(3), ['U. V']);
  const ui2 = readFileSync(new URL('../src/renderer/ui.js', import.meta.url), 'utf8');
  assert.match(ui2, /if \(statusEl\.textContent === t\) speak\?\.\(t\);/);
});

test('Q: the focus goes back only to a button that is shown; else its twin, else the screen\'s fallback, never <body>', async () => {
  const { ui } = makeUI({ speakOn: false });
  const { isShown } = await import('../src/renderer/ui.js');
  const had = Object.hasOwn(globalThis, 'getComputedStyle');
  globalThis.getComputedStyle = el => ({ visibility: el.style?.visibility || 'visible' });
  try {
    // What "shown" means: connected, laid out, not visibility:hidden, not inside [hidden].
    const opener = screen('addsound.keep');
    assert.equal(isShown(opener), true);
    opener.style.visibility = 'hidden';
    assert.equal(isShown(opener), false, 'visibility:hidden (a hidden Add sound button keeps its space)');
    opener.style.visibility = '';
    const box = new FEl('div'), inner = new FEl('button');
    box.append(inner); doc.body.append(box);
    box.setAttribute('hidden', '');
    assert.equal(isShown(inner), false, 'inside a [hidden] panel');
    box.removeAttribute('hidden');
    inner.getClientRects = () => [];
    assert.equal(isShown(inner), false, 'no box (display: none)');
    assert.equal(isShown(new FEl('button')), false, 'not connected');
    // Keep's confirm is open and the Orba reports another Bass: Keep hides meanwhile. No twin, so the
    // screen's fallback (the button beside it) gets the focus.
    const beside = new FEl('button');
    beside.setAttribute('data-action', 'addsound.load');
    doc.body.append(beside);
    opener.focus();
    const asked = [];
    const off = ui.setFocusFallback(o => { asked.push(o); return beside; });
    let p = ui.confirm({ title: 'Keep Kick as your Bass sound?', body: 'b' });
    opener.style.visibility = 'hidden';
    byText('Cancel').click();
    assert.equal(await p, false);
    assert.equal(doc.activeElement, beside, 'never <body>');
    assert.equal(asked[0], opener, 'the fallback is asked about the button that opened the dialog');
    // The same button shown again: the focus goes back to it, the fallback is not needed.
    opener.style.visibility = '';
    opener.focus();
    p = ui.confirm({ title: 'Keep Kick as your Bass sound?', body: 'b' });
    byText('Cancel').click();
    await p;
    assert.equal(doc.activeElement, opener);
    // Hidden, but one other shown button runs the same action: the twin comes first.
    const twin = new FEl('button');
    twin.setAttribute('data-action', 'addsound.keep');
    doc.body.append(twin);
    opener.focus();
    p = ui.confirm({ title: 'A', body: 'b' });
    opener.style.visibility = 'hidden';
    byText('Cancel').click();
    await p;
    assert.equal(doc.activeElement, twin);
    twin.remove();
    // A fallback that is itself hidden is not used; the focus is not forced anywhere then.
    off();
    ui.setFocusFallback(() => opener);
    beside.focus();
    p = ui.confirm({ title: 'A', body: 'b' });
    beside.remove();
    byText('Cancel').click();
    await p;
    assert.equal(doc.activeElement, doc.body);
    // Safety net: the element the focus goes back to refuses it (the browser would not focus it):
    // the screen's fallback gets it.
    const stubborn = new FEl('button');
    stubborn.focus = () => {};
    const ok = new FEl('button');
    doc.body.append(stubborn, ok);
    const off2 = ui.setFocusFallback(o => (o === stubborn ? ok : null));
    doc.activeElement = stubborn;
    p = ui.confirm({ title: 'A', body: 'b', returnFocus: stubborn });
    byText('Cancel').click();
    await p;
    assert.equal(doc.activeElement, ok);
    // Removed with the screen: the next dialog gets no fallback.
    off2();
    doc.activeElement = stubborn;
    p = ui.confirm({ title: 'A', body: 'b', returnFocus: stubborn });
    byText('Cancel').click();
    await p;
    assert.equal(doc.activeElement, doc.body, 'no fallback once the screen removed it');
    // focusBackTarget on its own: a hidden element is never returned.
    opener.style.visibility = 'hidden';
    assert.equal(focusBackTarget(opener, null), null);
    assert.equal(focusBackTarget(opener, null, () => ok), ok);
  } finally { if (!had) delete globalThis.getComputedStyle; }
});

// ---- Undo and the library's sound.load while an Add sound job runs -----------------------------
test('library: sound.load (and the . , keys) are off while the Add sound job is not idle', async () => {
  const library = (await import('../src/renderer/engines/library.js')).default;
  const defs = {};
  let st = { device: { status: 'ready', mode: 'control', state: {} }, settings: {}, library: { presets: [], songs: [] } };
  const ctx = {
    device: { state: {}, on: () => () => {}, selectPreset: async () => 'x' },
    store: { get: () => st, set: p => { st = { ...st, ...p }; }, subscribe: () => () => {} },
    actions: { define: d => { defs[d.id] = d; } },
    ui: { status() {}, pushEscape: () => () => {} },
    settings: { get: () => ({}), save() {} }, engines: {}, stockFiles: new Set(), allowedFiles: null,
  };
  await library.install(ctx);
  const on = s => ['sound.load', 'sound.next', 'sound.prev'].map(id => defs[id].enabled(s));
  assert.deepEqual(on(st), [true, true, true], 'no Add sound engine state: on');
  assert.deepEqual(on({ ...st, addSound: { job: { phase: 'idle' } } }), [true, true, true]);
  for (const phase of ['saving', 'sending', 'loading', 'checking']) {
    assert.deepEqual(on({ ...st, addSound: { job: { phase, kind: 'verify' } } }), [false, false, false], phase);
  }
  assert.deepEqual(on({ ...st, device: { ...st.device, mode: 'observe' }, addSound: { job: { phase: 'idle' } } }), [false, false, false], 'still needs control');
});

const stripComments = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

test('app.js: Undo is off unless the Add sound job is idle; closing or reloading asks during a check too', () => {
  const app = stripComments(readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8'));
  const idle = app.match(/const addSoundIdle = s => \{ const p = s\.addSound\?\.job\?\.phase; return \(!p \|\| p === 'idle'\) && !s\.addSound\?\.loadNext; \};/);
  assert.ok(idle, 'addSoundIdle: no job state or phase idle, and no new sound\'s load next');
  const start = app.indexOf("def({ id: 'undo'");
  assert.ok(start > app.indexOf('const addSoundIdle'), 'defined before Undo');
  const undo = app.slice(start, app.indexOf('run:', start));
  assert.match(undo, /enabled: s => control\(s\) && s\.device\.journal > 0 && addSoundIdle\(s\)/);
  // P1 (4.3): a listing reads the Orba too, so closing or reloading asks then as well. P4b2b (plan 2.14): and a remove.
  assert.match(app, /const UNLOAD_GUARDED = new Set\(\['sending', 'loading', 'checking', 'listing', 'removing'\]\);/);
  const bu = app.slice(app.indexOf("window.addEventListener('beforeunload'"));
  assert.match(bu.slice(0, 200), /if \(UNLOAD_GUARDED\.has\(jp\)\) \{ e\.preventDefault\(\); e\.returnValue = ''; \}/);
  // When a job starts or ends the action buttons show their availability again.
  assert.match(app, /store\.subscribe\(s => \{\s*const p = s\.addSound\?\.job\?\.phase;[\s\S]*?syncActionButtons\(\);\s*\}, \['addSound'\]\);/);
  // C1 (SPEC 3.3, P2, P3): never in the My sounds frame (.wz) or the Sounds grid (.snd), which hide a press they
  // cannot run instead of dimming it.
  assert.match(app, /function syncActionButtons\(\) \{\n  for \(const b of document\.querySelectorAll\('button\[data-action\]'\)\) if \(!b\.closest\('\.wz, \.snd'\)\) setActionDisabled\(b, !actions\.isEnabled\(b\.dataset\.action\)\);\n\}/);
  assert.equal(app.match(/setActionDisabled\(b, /g)?.length, 1, 'every generic loop goes through syncActionButtons');
  // The mode box tooltip holds the full text (the short-window box is one cut line).
  assert.match(app, /mode\.title = d\.mode === 'control' \? `Orba Control Enabled\. \$\{why\}` : held \? `Busy: \$\{why\}` : `Orba Control Disabled: the app can only watch your Orba\. \$\{why\}`;/);
});

// P1 (5.1): the new --mock-* flags act only on a simulated run; MockConn1 and the generated sounds are in
// place before the engines start (the first library scan and the first My sounds list see them).
test('P1 (5.1): app.js reads --mock-fault, --mock-connect, --mock-sounds and --mock-readonly only on a simulated run, before the engines', () => {
  const app = stripComments(readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8'));
  const heads = app.split('\n').filter(l => /^if \(.*flags\.mock(Fault|Connect|Sounds|Readonly)\b/.test(l));
  assert.deepEqual(heads.map(l => /flags\.mock(Fault|Connect|Sounds|Readonly)\b/.exec(l)[1]), ['Fault', 'Connect', 'Sounds', 'Readonly']);
  for (const l of heads) assert.match(l, /^if \(flags\.mock && flags\.mock(Fault|Connect|Sounds|Readonly)\b/, l);
  const engines = app.indexOf('for (const eng of ENGINES)');
  for (const at of ['await host.mockConnect({ presetName: mc.presetName, presetBytes: mc.presetBytes, samples: Object.fromEntries(mc.samples) });',
    'for (const s of mockStoreSounds(flags.mockSounds, { parts: flags.mockSoundParts || [] })) await host.sounds.save(s);', "device.observe('Simulated: read-only');"]) {
    assert.ok(app.includes(at), at);
    assert.ok(app.indexOf(at) < engines, `before the engines: ${at}`);
  }
  // P4b1 (1.13): the line also checks the name against MOCK_FAULTS and REMOVE_MOCK_FAULTS before applyMockFault.
  assert.match(app, /if \(flags\.mock && flags\.mockFault && !\(mockFaultKnown\(flags\.mockFault\) && applyMockFault\(transport, flags\.mockFault\)\)\) console\.error\(/);
  assert.ok(app.indexOf('applyMockFault(transport') > app.indexOf('const transport = flags.mock ? new MockTransport('), 'on the simulated transport');
});

test('look.css: the two-column nav and one-line mode box apply only to windows under 1041 px tall and wider than 900 px', () => {
  const css = readFileSync(new URL('../src/renderer/look.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  // Merged 2026-12-08: thirteen screens need two columns at 1360x860 (one column needs about 1010 px of height).
  const q = '@media (max-height: 1040px) and (min-width: 901px) {';
  assert.equal(css.split(q).length - 1, 1, 'one compact nav block');
  const block = css.slice(css.indexOf(q) + q.length, css.indexOf('\n}', css.indexOf(q)));
  assert.match(block, /#nav \.nav-list \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); grid-auto-rows: var\(--target\);/);
  assert.match(block, /#nav \.nav-list button \{ height: var\(--target\);/);
  assert.match(block, /#nav \.mode, #nav \.mode\.ctl \{[^}]*height: 32px;[^}]*white-space: nowrap; overflow: hidden; text-overflow: ellipsis;/);
  assert.match(block, /#nav \.mode \.why, #nav \.mode:not\(\.ctl\) \.why \{ display: inline;/);
  // Nothing else in look.css keys on the window height alone (the 92 px narrow nav stays as it is).
  assert.doesNotMatch(css.replace(q, ''), /@media \(max-height: (760|1040)px\)/);
  assert.doesNotMatch(block, /border-radius|box-shadow|purple|glow/);
});

// ---- P1 (4.9): the setup is gone, so nothing waits for a heard answer; a running job still keeps loads off --
test('P1 (4.9): library, scenes and Undo no longer wait for a heard answer; while a job runs (a listing too) no sound is loaded', async () => {
  const addsound = await import('../src/renderer/engines/addsound.js');
  const { STOCK_BASS_FILE } = addsound;
  for (const gone of ['AWAIT_HEARD_TEXT', 'heardWaitWhy']) assert.equal(Object.hasOwn(addsound, gone), false, `${gone} is gone`);
  // A state that the setup used to hold (its heard question waiting) now changes nothing.
  const oldWait = { addSound: { job: { phase: 'idle' }, rungs: { awaitingHeard: true } } };
  const library = (await import('../src/renderer/engines/library.js')).default;
  const defs = {}, selects = [];
  let st = { device: { status: 'ready', mode: 'control', state: {} }, settings: {}, library: { presets: [], songs: [] }, ...oldWait };
  const ctx = {
    device: { state: {}, on: () => () => {}, selectPreset: async (part, f) => { selects.push([part, f]); return 'Orba 2 Bass'; } },
    store: { get: () => st, set: p => { st = { ...st, ...p }; }, subscribe: () => () => {} },
    actions: { define: d => { defs[d.id] = d; } },
    ui: { status() {}, pushEscape: () => () => {} },
    settings: { get: () => ({}), save() {} }, engines: {}, stockFiles: new Set([STOCK_BASS_FILE]), allowedFiles: null,
  };
  await library.install(ctx);
  for (const id of ['sound.load', 'sound.next', 'sound.prev']) assert.equal(defs[id].enabled(st), true, id);
  await defs['sound.load'].run({ part: 'bass', fileName: STOCK_BASS_FILE });
  assert.deepEqual(selects, [['bass', STOCK_BASS_FILE]], 'the load runs: no heard wait');
  // While an Add sound job runs (sending, loading, checking or listing), no load is offered from here.
  for (const phase of ['sending', 'loading', 'checking', 'listing']) {
    st = { ...st, addSound: { job: { phase } } };
    for (const id of ['sound.load', 'sound.next', 'sound.prev']) assert.equal(defs[id].enabled(st), false, `${id} while ${phase}`);
  }
  const lib = readFileSync(new URL('../src/renderer/engines/library.js', import.meta.url), 'utf8');
  assert.doesNotMatch(lib, /heardWait|First time|Setup \d/);
  // P1 (4.9): the Sounds screen's line for a sound that is not on the Orba says so plainly.
  const { NOT_ON_ORBA } = await import('../src/renderer/engines/library.js');
  assert.equal(NOT_ON_ORBA, 'This sound is not on your Orba, so it cannot be loaded here.');
  // Scenes: Apply, Next, Previous and Undo recall run as before (no heard wait).
  const scenesEngine = (await import('../src/renderer/engines/scenes.js')).default;
  const sdefs = {};
  let ss = { library: { presets: [], songs: [] }, settings: {}, device: { status: 'ready', mode: 'control', state: { tempo: 12000, key: 24, scale: 0 } }, ...oldWait };
  const sdev = { status: 'ready', state: ss.device.state, snapshot: () => ({}), applySnapshot: async () => { selects.push(['snapshot']); }, selectPreset: async () => { selects.push(['scene']); }, set: async () => {}, setKeyScale: async () => {} };
  await scenesEngine.install({
    store: { get: () => ss, set: p => { ss = { ...ss, ...p }; }, subscribe: () => () => {} }, device: sdev,
    actions: { define: d => { sdefs[d.id] = d; }, get: id => sdefs[id] },
    host: { data: { read: async () => null, write: async () => {} } },
    ui: { status() {} }, settings: { get: () => ({}), save() {} }, allowedFiles: new Set(), allowedByPart: {},
  });
  await assert.rejects(Promise.resolve().then(() => sdefs['scene.recall'].run({})), { message: 'Pick a scene first.' }, 'as before');
  const scenes = readFileSync(new URL('../src/renderer/engines/scenes.js', import.meta.url), 'utf8');
  assert.doesNotMatch(scenes, /heardWait|First time|Setup \d/);
  // Undo (U): no heard wait; still off unless the Add sound job is idle (the test above).
  const app = stripComments(readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8'));
  assert.doesNotMatch(app, /heardWaitWhy|awaitingHeard/);
  const start = app.indexOf("def({ id: 'undo'");
  assert.match(app.slice(start, app.indexOf('const e = await device.undo();', start)), /^def\(\{ id: 'undo', label: 'Undo last change', group: 'General', enabled: s => control\(s\) && s\.device\.journal > 0 && addSoundIdle\(s\), run: async \(\) => \{\n {2}const top = device\.journal\.at\(-1\);\n {2}if \(top && ADVANCED_IDS\.has\(top\.id\)\) \{/);
});

// ---- final pass F: a confirm opened by keyboard puts Yes away from the button, as a click there does ----
test('confirm: Enter or Space on a button counts as a press in its middle, so a confirm from Main (right) has Yes on the left', async () => {
  const listeners = {};
  const was = globalThis.window.addEventListener;
  globalThis.window.addEventListener = (t, fn) => { (listeners[t] ??= []).push(fn); };
  let made;
  try { made = makeUI({ speakOn: false }); } finally { globalThis.window.addEventListener = was; }
  const { ui } = made;
  const fire = (t, e) => { for (const fn of listeners[t] || []) fn(e); };
  const btnAt = (left, width) => { const b = screen(); b.closest = sel => (sel === 'button' ? b : null); b.getBoundingClientRect = () => ({ left, top: 600, width, height: 96 }); return b; };
  const order = async () => {
    const p = ui.confirm({ title: 'Put Bass1 on your Orba?', body: 'x', confirmLabel: 'Put it on the Orba', cancelLabel: 'Not now' });
    const labels = dialogButtons().map(b => b.textContent);
    byText('Not now').click();
    await p;
    return labels;
  };
  // A click on the left half (a Back or an answer) last: Yes would be on the right.
  fire('pointerdown', { clientX: 100, clientY: 600 });
  assert.deepEqual(await order(), ['Not now', 'Put it on the Orba']);
  // Enter on Main (the right half): Yes on the left, away from Main.
  const main = btnAt(664, 400);
  fire('keydown', { key: 'Enter', target: main });
  assert.deepEqual(await order(), ['Put it on the Orba', 'Not now']);
  // Space on a left button: Yes on the right again; another key changes nothing.
  const left = btnAt(0, 400);
  fire('keydown', { key: ' ', target: left });
  fire('keydown', { key: 'a', target: main });
  assert.deepEqual(await order(), ['Not now', 'Put it on the Orba']);
  // Enter on the screen's frame (focused by a click on its text in the left half) does Main: the frame is
  // not a button, so the view notes a press in Main's middle, and Yes is on the left, away from Main.
  fire('pointerdown', { clientX: 200, clientY: 300 });
  const frame = screen(); frame.closest = () => null;
  fire('keydown', { key: 'Enter', target: frame });
  assert.deepEqual(await order(), ['Not now', 'Put it on the Orba'], 'the frame alone is not a press anywhere: the click still counts');
  fire('keydown', { key: 'Enter', target: frame });
  ui.notePressAt(main);
  assert.deepEqual(await order(), ['Put it on the Orba', 'Not now']);
  // A button that is not shown (no size) changes nothing.
  fire('pointerdown', { clientX: 100, clientY: 600 });
  const hidden = screen(); hidden.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
  ui.notePressAt(hidden);
  ui.notePressAt(null);
  assert.deepEqual(await order(), ['Not now', 'Put it on the Orba']);
});

test('the frame\'s Enter notes a press in Main\'s middle before it presses Main', () => {
  const view = readFileSync(new URL('../src/renderer/views/mysounds.js', import.meta.url), 'utf8');
  assert.match(view, /if \(cur\?\.enter === 'main' && !isGone\(spot\.main\)\) \{ ui\.notePressAt\?\.\(spot\.main\); press\(spot\.main\); \}/);
});

// ---- round 7 L4: Yes goes by the button row's own middle, never under the press ----
test('confirm: Yes is placed away from the press by the button row\'s own middle, so it never opens under the pointer', async () => {
  const listeners = {};
  const was = globalThis.window.addEventListener;
  globalThis.window.addEventListener = (t, fn) => { (listeners[t] ??= []).push(fn); };
  let made;
  try { made = makeUI({ speakOn: false }); } finally { globalThis.window.addEventListener = was; }
  const { ui } = made;
  const fire = (t, e) => { for (const fn of listeners[t] || []) fn(e); };
  // Add sound at 1088x688: the dialog is placed by the frame, its row is 448-848 x 408-492 (middle 648), right of
  // the window's middle (544). Every other box here has no size.
  const proto = Object.getPrototypeOf(doc.body);
  proto.getBoundingClientRect = function () { return this.className === 'actions' ? { left: 448, top: 408, width: 400, height: 84 } : { left: 0, top: 0, width: 0, height: 0 }; };
  globalThis.window.innerWidth = 1088;
  const order = async () => {
    const p = ui.confirm({ title: 'Use Bass1 as your Bass sound?', body: 'x', confirmLabel: 'Use Bass1', cancelLabel: 'Not now' });
    const labels = dialogButtons().map(b => b.textContent);
    assert.equal(doc.activeElement.textContent, 'Not now', 'the focus starts on Cancel');
    byText('Not now').click();
    await p;
    return labels;
  };
  try {
    // A click on the right part of Alt (232-632), between the two middles: Yes on the right (655-848), away from
    // it. By the window's middle it was on the left (448-641), right under the pointer.
    for (const x of [544, 600, 632, 647]) {
      fire('pointerdown', { clientX: x, clientY: 444 });
      assert.deepEqual(await order(), ['Not now', 'Use Bass1'], `a press at x ${x}`);
    }
    // Alt's middle (432): Yes on the right, as before. Main's middle (864) and the row's own middle: Yes on the left.
    fire('pointerdown', { clientX: 432, clientY: 444 });
    assert.deepEqual(await order(), ['Not now', 'Use Bass1']);
    for (const x of [648, 700, 864]) {
      fire('pointerdown', { clientX: x, clientY: 444 });
      assert.deepEqual(await order(), ['Use Bass1', 'Not now'], `a press at x ${x}`);
    }
    // At 1360x860 the row is 552-952 (middle 752): a click at 700 (window middle 680) puts Yes on the right.
    globalThis.window.innerWidth = 1360;
    proto.getBoundingClientRect = function () { return this.className === 'actions' ? { left: 552, top: 512, width: 400, height: 84 } : { left: 0, top: 0, width: 0, height: 0 }; };
    fire('pointerdown', { clientX: 700, clientY: 550 });
    assert.deepEqual(await order(), ['Not now', 'Use Bass1']);
    // A row with no size (not laid out): the window's middle decides, as before.
    proto.getBoundingClientRect = function () { return { left: 0, top: 0, width: 0, height: 0 }; };
    fire('pointerdown', { clientX: 700, clientY: 550 });
    assert.deepEqual(await order(), ['Use Bass1', 'Not now']);
  } finally {
    delete proto.getBoundingClientRect;
    globalThis.window.innerWidth = 1200;
  }
  // The rule in ui.js: the row is measured once the dialog is in the page.
  const src = readFileSync(new URL('../src/renderer/ui.js', import.meta.url), 'utf8');
  assert.match(src, /document\.body\.append\(back\);\n(\s+\/\/.*\n)+\s+const row = actionsRow\.getBoundingClientRect\?\.\(\);/);
  assert.match(src, /const yesLeft = lastPointer\.x >= row\.left \+ row\.width \/ 2;/);
});

test('P2 (P1 check watch item): a confirm whose Yes changes nothing (danger: false) has a plain Yes, not a red one; every Yes has data-yes; only the two listings and the restart statement ask so', async () => {
  const { ui } = makeUI({ speakOn: false });
  screen('addsound.listOrba');
  let p = ui.confirm({ title: 'List what is on your Orba?', body: 'The app only reads.', confirmLabel: 'List it', cancelLabel: 'Not now', danger: false });
  let yes = byText('List it');
  assert.ok(yes, 'the Yes button');
  assert.equal(yes.className, 'btn primary big');
  assert.equal(yes.getAttribute('data-yes'), '');
  assert.equal(yes.getAttribute('aria-disabled'), 'true', 'it still arms after 700 ms');
  runEscape();
  assert.equal(await p, false);
  // The default (any confirm that changes the Orba or deletes something): red.
  p = ui.confirm({ title: 'Send Bass1 to your Orba?', body: 'It sends 10 files.', confirmLabel: 'Send it', cancelLabel: 'Not now' });
  yes = byText('Send it');
  assert.equal(yes.className, 'btn danger big');
  assert.equal(yes.getAttribute('data-yes'), '');
  assert.equal(byText('Not now').getAttribute('data-yes'), null, 'Not now is not the Yes');
  runEscape();
  assert.equal(await p, false);
  // The engine: three confirms pass danger: false, each one that only reads or only notes the user's answer (P4b2a,
  // OWN_CONFIRM_IDS): "List what is on my Orba…" (LIST_CONFIRM, the one call that ends with it), "List what is left of
  // {t}…" and the statement "I switched my Orba off and on…". Every other confirm (a send, a load, a remove, Finish
  // removing) keeps the red Yes. confirmHere passes it on only when false.
  const engine = readFileSync(new URL('../src/renderer/engines/addsound.js', import.meta.url), 'utf8');
  assert.equal(engine.match(/danger: false \}\);/g)?.length, 1);
  const plainYes = engine.split('\n').filter(l => /confirmHere\(\{/.test(l) && /\bdanger: false\b/.test(l));
  assert.equal(plainYes.length, 3, plainYes.join('\n'));
  assert.ok(plainYes.some(l => l.includes('confirmHere({ title: LIST_CONFIRM.title,')), 'List what is on my Orba…');
  assert.ok(plainYes.some(l => l.includes('confirmHere({ title: `List what is left of ${t} on your Orba?`, danger: false,')), 'List what is left of {t}…');
  assert.ok(plainYes.some(l => l.includes('confirmHere({ title: `Did your Orba start again normally, and does it play ${sb.bassAfterBack} as the Bass?`, danger: false,')), 'the statement');
  const removes = engine.split('\n').filter(l => /confirmHere\(\{/.test(l) && l.includes('confirmLabel: `Remove ${t}`'));
  assert.equal(removes.length, 2, 'Remove and Finish removing');
  for (const l of removes) assert.doesNotMatch(l, /danger/, 'a remove keeps the red Yes');
  assert.match(engine, /confirmHere\(\{ title: LIST_CONFIRM\.title, lines: \[\.\.\.LIST_CONFIRM\.lines\], confirmLabel: LIST_CONFIRM\.confirmLabel, cancelLabel: LIST_CONFIRM\.cancelLabel, danger: false \}\);/);
  assert.match(engine, /async function confirmHere\(\{ title, lines: ls = null, body = null, confirmLabel, cancelLabel = 'Not now', danger = true, safety = false \}\)/);
  assert.match(engine, /\.\.\.\(danger \? \{\} : \{ danger: false \}\)/);
  // P3 (P2 check M): the focused answer shows its ring also after a click (focus starts on Not now), so the plain
  // Yes's white edge is never taken for the focus.
  const look = readFileSync(new URL('../src/renderer/look.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(look, /^\.modal-back \.btn:focus \{ outline: 3px solid var\(--focus\); outline-offset: 3px; \}$/m);
});
