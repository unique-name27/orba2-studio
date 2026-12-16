// The "?" buttons (src/renderer/help.js): every id a screen uses has words, every entry is used, the words follow
// the plain-words rules, and the button opens and closes its note as it should (a tiny fake DOM, no browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HELP, createHelp, helpParagraphs } from '../src/renderer/help.js';

const ROOT = new URL('../src/renderer/', import.meta.url);
const read = rel => readFileSync(new URL(rel, ROOT), 'utf8');
const walk = dir => readdirSync(dir).flatMap(n => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const SOURCES = walk(fileURLToPath(ROOT)).filter(p => p.endsWith('.js'))
  .map(p => ({ p, s: readFileSync(p, 'utf8') }));
// Every ui.help('<id>') / ctx.ui.help('<id>') / help('<id>') call in the renderer.
const USED = new Map();
for (const { p, s } of SOURCES) for (const m of s.matchAll(/\bhelp\(\s*'([a-z0-9]+\.[a-zA-Z0-9.-]+)'/g)) USED.set(m[1], p);

test('every ? a screen shows has words, and every entry is shown somewhere', () => {
  assert.ok(USED.size >= 30, `a ? on every screen (found ${USED.size})`);
  for (const [id, p] of USED) assert.ok(HELP[id], `${id} (used in ${p}) has no words in help.js`);
  for (const id of Object.keys(HELP)) assert.ok(USED.has(id), `${id} is in help.js but no screen shows it`);
  // Every screen has its own ? beside its title.
  const views = readFileSync(new URL('views/index.js', ROOT), 'utf8');
  const screens = [...views.matchAll(/import (\w+)View from '\.\/(\w+)\.js'/g)].map(m => m[2]);
  assert.ok(screens.length >= 13);
  for (const f of screens) {
    const s = read(`views/${f}.js`);
    assert.match(s, /help\('[a-z]+\.screen'/, `views/${f}.js: the screen's title has a ?`);
  }
});

test('the words: short, plain, true to the rules (no claims about a real Orba, no banned words)', () => {
  assert.ok(Object.isFrozen(HELP));
  const BANNED = /\b(open source|simply|just|easy|easily|AI|seamless|powerful|magic|real Orba)\b/i;
  for (const [id, e] of Object.entries(HELP)) {
    assert.match(id, /^[a-z]+\.[a-zA-Z0-9.-]+$/, id);
    assert.equal(typeof e.label, 'string', id);
    assert.ok(e.label.length >= 3 && e.label.length <= 40, `${id}: label length`);
    assert.ok(!/[?.]$/.test(e.label), `${id}: the label reads inside "What is …?"`);
    if (e.web) assert.notDeepEqual(e.web, e.text, `${id}: web words differ`);
    for (const paras of [helpParagraphs(e), helpParagraphs(e, true)]) {
    assert.ok(paras.length >= 1 && paras.length <= 3, `${id}: 1 to 3 paragraphs`);
    const all = paras.join(' ');
    assert.ok(all.length <= 520, `${id}: ${all.length} characters is too long to read in a note`);
    for (const p of paras) {
      assert.equal(typeof p, 'string', id);
      assert.match(p, /[.!)]$/, `${id}: "${p.slice(-30)}" ends a sentence`);
      assert.doesNotMatch(p, BANNED, `${id}: plain words`);
      assert.doesNotMatch(p, /\p{Extended_Pictographic}/u, `${id}: no emoji`);
    }
    }
  }
  // The web version (docs/WEB.md) has no My sounds, no listing of the Orba and no song list: its words never name them.
  for (const [id, e] of Object.entries(HELP)) if (e.web) for (const p of e.web) assert.doesNotMatch(p, /My sounds|List what is on my Orba|Save my Orba/, id);
  for (const id of ['sounds.screen', 'sounds.badge', 'songs.screen', 'songs.midi']) assert.ok(HELP[id].web, `${id} has web words`);
});

// ---- a tiny fake DOM ----------------------------------------------------------------------------
class El {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.on = {}; this.parentNode = null; this.style = {}; this.offsetWidth = 360; this.offsetHeight = 140; this.className = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  get dataset() { return Object.fromEntries(Object.entries(this.attrs).filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5), v])); }
  get isConnected() { for (let x = this; x; x = x.parentNode) if (x.tagName === '#DOCUMENT') return true; return false; }
  append(...kids) { for (const k of kids) { if (k instanceof El) { k.remove(); k.parentNode = this; } this.children.push(k); } }
  remove() { const p = this.parentNode; if (!p) return; p.children.splice(p.children.indexOf(this), 1); this.parentNode = null; }
  contains(t) { for (let x = t; x; x = x.parentNode) if (x === this) return true; return false; }
  all() { return this.children.filter(k => k instanceof El).flatMap(k => [k, ...k.all()]); }
  querySelectorAll(sel) { const cls = sel.replace(/^\./, ''); return this.all().filter(k => k.className.split(' ').includes(cls)); }
  addEventListener(t, f) { (this.on[t] ||= []).push(f); }
  removeEventListener(t, f) { this.on[t] = (this.on[t] || []).filter(g => g !== f); }
  fire(t, e = {}) { for (const f of [...(this.on[t] || [])]) f({ target: this, stopPropagation() {}, ...e }); }
  get text() { return this.children.map(k => (k instanceof El ? k.text : String(k))).join(' '); }
  getBoundingClientRect() { return this.rect || { left: 20, top: 100, bottom: 134, right: 54, width: 34, height: 34 }; }
}
const fakeDoc = () => {
  const doc = new El('#document');
  doc.body = new El('body');
  doc.append(doc.body);
  doc.defaultView = { innerWidth: 1200, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
  return doc;
};
const fakeH = (tag, attrs = {}, ...kids) => {
  const e = new El(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat(Infinity).filter(k => k != null && k !== false));
  return e;
};
// A screen (host) in the page holds the ? buttons; the notes go in the page's body.
const rig = (opts = {}) => {
  const doc = fakeDoc(), said = [], spoken = [], esc = [], hushed = [];
  const host = new El('main');
  doc.body.append(host);
  const pushEscape = fn => { esc.push(fn); return () => { const i = esc.indexOf(fn); if (i >= 0) esc.splice(i, 1); }; };
  const help = createHelp({ h: fakeH, pushEscape, announce: t => said.push(t), speak: t => spoken.push(t), hush: () => hushed.push(1), doc, ...opts });
  const pops = () => doc.body.children.filter(k => k.className === 'help-pop');
  const make = (id, o) => { const b = help.button(id, o); host.append(b); return b; };
  return { doc, host, said, spoken, esc, hushed, help, pops, make };
};
const tick = () => new Promise(r => queueMicrotask(r));
// Two real ids (whatever the screens use), so the test does not hang on wording.
const [A, B] = Object.keys(HELP);

test('a ? opens its note under it, says it, and closes on a second press, Esc, a press elsewhere or Tab away', () => {
  const { doc, said, spoken, esc, hushed, help, pops, make } = rig();
  assert.throws(() => help.button('no.such'), /no help text for "no\.such"/);
  const a = make(A), b = make(B, { cls: 'x' });
  assert.equal(a.className, 'help-q');
  assert.equal(b.className, 'help-q x');
  assert.equal(a.getAttribute('aria-label'), `What is ${HELP[A].label}?`);
  assert.equal(a.getAttribute('aria-expanded'), 'false');
  assert.equal(a.getAttribute('data-help'), A);
  assert.equal(a.getAttribute('data-k'), `help:${A}`, 'screens that rebuild put the focus back on it by data-k');
  assert.equal(a.children.length, 0, 'no text in the button: the ? is drawn by CSS, a heading keeps its own words');
  // Open.
  a.fire('click');
  assert.equal(help.openId(), A);
  assert.equal(a.getAttribute('aria-expanded'), 'true');
  const [pop] = pops();
  assert.equal(pops().length, 1);
  assert.equal(pop.getAttribute('id'), a.getAttribute('aria-controls'));
  assert.equal(pop.getAttribute('role'), 'note');
  for (const p of [].concat(HELP[A].text)) assert.ok(pop.text.includes(p), 'every paragraph is shown');
  assert.equal(pop.style.top, '140px', 'under the button');
  assert.equal(pop.style.left, '20px');
  assert.equal(said.length, 1);
  assert.ok(said[0].endsWith([].concat(HELP[A].text).join(' ')));
  assert.deepEqual(spoken, said, 'said out loud too (speak() itself checks that speech is on)');
  assert.equal(esc.length, 1, 'Esc can close it');
  // A second press closes it, and stops it being read out.
  a.fire('click');
  assert.equal(help.openId(), null);
  assert.equal(pops().length, 0);
  assert.equal(a.getAttribute('aria-expanded'), 'false');
  assert.equal(esc.length, 0, 'nothing left on the Esc stack');
  assert.equal(hushed.length, 1);
  // Esc.
  a.fire('click'); esc.at(-1)();
  assert.equal(help.openId(), null);
  assert.equal(pops().length, 0);
  // A press inside the note or on its ? keeps it; a press elsewhere closes it.
  a.fire('click');
  doc.fire('pointerdown', { target: pops()[0].children[1] });
  doc.fire('pointerdown', { target: a });
  assert.equal(help.openId(), A);
  doc.fire('pointerdown', { target: new El('div') });
  assert.equal(help.openId(), null);
  // Tab to something else closes it.
  a.fire('click');
  doc.fire('focusin', { target: a });
  assert.equal(help.openId(), A);
  doc.fire('focusin', { target: new El('button') });
  assert.equal(help.openId(), null);
  // Scrolling inside a long note keeps it (a large Screen size); the page scrolling closes it.
  a.fire('click');
  doc.fire('scroll', { target: pops()[0] });
  assert.equal(help.openId(), A);
  doc.fire('scroll', { target: doc.body });
  assert.equal(help.openId(), null);
  // One note at a time: opening B closes A.
  a.fire('click'); b.fire('click');
  assert.equal(help.openId(), B);
  assert.equal(pops().length, 1);
  assert.equal(a.getAttribute('aria-expanded'), 'false');
  assert.equal(esc.length, 1);
  help.close();
  assert.equal(pops().length, 0);
  assert.deepEqual(Object.values(doc.on).flat(), [], 'no listener left behind');
});

test('a screen that rebuilds its ? keeps the open note on the new one (Esc on top again); a ? that is gone closes it', async () => {
  const { esc, help, pops, make, host } = rig();
  const a = make(A);
  a.fire('click');
  // The screen repaints: the old ? goes, its own Esc entry (a step's Back) is pushed, then a new ? of the same id comes.
  a.remove();
  const back = () => {};
  esc.push(back);
  const a2 = make(A);
  await tick();
  assert.equal(help.openId(), A, 'still open');
  assert.equal(pops().length, 1);
  assert.equal(a2.getAttribute('aria-expanded'), 'true');
  assert.equal(a2.getAttribute('aria-controls'), pops()[0].getAttribute('id'));
  assert.notEqual(esc.at(-1), back, 'Esc closes the note first, not the step');
  // Its new ? closes it; so does a press on a new ? of the same id while the old one is gone.
  a2.fire('click');
  assert.equal(help.openId(), null);
  assert.deepEqual(esc, [back]);
  esc.length = 0;
  a2.remove();
  // Repainted to another step: no ? of that id is left, so the note closes once the repaint is done.
  const a3 = make(A);
  a3.fire('click');
  a3.remove();
  make(B);
  assert.equal(help.openId(), A, 'not before the repaint is done');
  await tick();
  assert.equal(help.openId(), null);
  assert.equal(pops().length, 0);
  assert.equal(esc.length, 0);
  host.children.length = 0;
});

test('the web version shows an entry\'s web words', () => {
  const { said, help, pops, make } = rig({ web: true });
  make('songs.screen').fire('click');
  assert.ok(pops()[0].text.includes(HELP['songs.screen'].web[1]));
  assert.ok(!pops()[0].text.includes(HELP['songs.screen'].text[1]));
  assert.ok(said[0].includes('Drag a MIDI file'));
  help.close();
  assert.deepEqual(helpParagraphs(HELP['songs.screen']), HELP['songs.screen'].text);
  assert.deepEqual(helpParagraphs(HELP['songs.screen'], true), HELP['songs.screen'].web);
  assert.deepEqual(helpParagraphs(HELP['app.window'], true), HELP['app.window'].text, 'no web words: the same words');
});

test('the note stays inside the window: left of a ? near the right edge, above a ? near the bottom', () => {
  const { help, pops, make } = rig();
  const a = make(A);
  a.rect = { left: 1150, top: 700, bottom: 734, right: 1184, width: 34, height: 34 };
  a.fire('click');
  assert.equal(pops()[0].style.left, `${1200 - 360 - 8}px`);
  assert.equal(pops()[0].style.top, `${700 - 6 - 140}px`);
  help.close();
});

test('square and flat; Settings > Appearance hides every ? (on by default); the window has its own ?', () => {
  const css = read('look.css');
  const rule = sel => (css.match(new RegExp(`(^|\\n)${sel.replace(/[.[\]"=]/g, '\\$&')} \\{([^}]*)\\}`)) || [])[2] || '';
  assert.match(rule('.help-q'), /border-radius: 0;/);
  assert.match(rule('.help-pop'), /border-radius: 0;/);
  assert.match(rule('.help-pop'), /box-shadow: none;/);
  assert.doesNotMatch(css.slice(css.indexOf('"?" buttons')), /border-radius: (?!0;)/, 'no rounded corners anywhere in the ? styles');
  assert.match(css, /:root\[data-help="off"\] \.help-q \{ display: none; \}/);
  const app = read('app.js');
  assert.match(app, /leadAllNotes: false, showHelp: true,/);
  assert.match(app, /s\.settings\.showHelp !== false/);
  assert.match(app, /#brand'\)\?\.append\(ui\.help\('app\.window'/);
  const set = read('views/settings.js');
  for (const id of ['settings.showHelp.on', 'settings.showHelp.off']) assert.ok(set.includes(`id: '${id}'`), id);
  assert.match(set, /row\('\? buttons', /);
  const ui = read('ui.js');
  assert.match(ui, /help: \(id, opts\) => help\.button\(id, opts\)/);
  // Another screen, or All sounds / My sounds on the Sounds page, closes an open note.
  assert.match(ui, /const helpWhere = s => `\$\{s\.ui\?\.view\}\|\$\{s\.ui\?\.soundsMode\}`;/);
  assert.match(ui, /store\.subscribe\?\.\(s => \{ const now = helpWhere\(s\); if \(now !== helpAt\) \{ helpAt = now; help\.close\(\); \} \}, \['ui'\]\);/);
  // A note read out stops when it closes, unless something else was said after it.
  assert.match(ui, /hush: \(\) => \{ if \(noteSeq === saidSeq && store\.get\(\)\.settings\?\.speak\)/);
});
