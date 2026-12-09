// The drum kit screen's model (pure, no window): which step shows, its words and its presses. The engine
// (engines/drumkit.js) and the view (views/drumkit.js) both use it; test/drumkit.test.mjs checks it.
import { CONNECT_KIT } from '../core/drumkit.js';

const KIT = CONNECT_KIT.title;
export const FOLDERS = Object.freeze([
  Object.freeze({ key: 'toadd', label: 'Sounds to add' }), Object.freeze({ key: 'downloads', label: 'Downloads' }),
  Object.freeze({ key: 'documents', label: 'Documents' }), Object.freeze({ key: 'music', label: 'Music' }), Object.freeze({ key: 'desktop', label: 'Desktop' }),
]);
export const FILES_PER_PAGE = 6;
/** Shown on every step (the view's fixed honest line), and in short in the send questions. */
export const KIT_NOT_TRIED = 'Drum kits were tried on the simulated Orba only. A kit that the Orba does not like may make it restart again and again.';
export const KIT_NOT_TRIED_SHORT = 'Not tried on a real Orba yet.';

/**
 * Which screen the kit page shows (pure, for the view and the tests). d: store.drumKit.
 * -> 'busy' | 'check' | 'send' | 'load' | 'decide' | 'pads' | 'pick' | 'kit'.
 */
export function screenOf(d) {
  if (!d) return 'check';
  if (d.phase && d.phase !== 'idle') return 'busy';
  if (d.last && !d.last.decision) return 'decide';
  const m = d.marks || {};
  if (!m.d2PassedAt) return !m.d1At ? 'check' : !m.d2SentAt ? 'send' : 'load';
  if (d.kit) return 'kit';
  return d.picking != null ? 'pick' : 'pads';
}
/** The kit page's step line (one step per screen; the ladder has four, the kit maker three). */
export function stepOf(screen) {
  return { check: 'Step 1 of 4', send: 'Step 2 of 4', load: 'Step 3 of 4', decide: 'Step 4 of 4', pads: 'Your kit: pads', pick: 'Your kit: a sound', kit: 'Your kit: send and load' }[screen] || '';
}

/**
 * What a screen shows (pure, for the tests): { title, step, lines: [text], honest (the same line on every step),
 * main: { id, label, args } | null, why (when main is null), side: [{ id, label, args }], body: 'missing' | 'pads' | 'files' | 'kit' | null }.
 * d: store.drumKit; env: { drumName, mock, blocker: kind -> text | null }.
 */
export function screenModel(d, env = {}) {
  const sc = screenOf(d);
  const b = k => (env.blocker ? env.blocker(k) : null);
  const m = { screen: sc, title: 'Your drum kit', step: stepOf(sc), lines: [], honest: KIT_NOT_TRIED, main: null, why: null, side: [], body: null };
  const act = (id, label, args = {}) => ({ id, label, args });
  const withMain = (kind, a) => { const w = b(kind); if (w) m.why = w; else m.main = a; };
  if (sc === 'busy') {
    m.lines.push(d.note || 'Working on the Orba…', 'Do not unplug the Orba. Stop all sound (X) still works.');
    m.why = 'Wait: the Orba is busy with this step.';
    return m;
  }
  if (sc === 'check') {
    m.lines.push(`Your own kit has the shape of ${KIT}, the kit Artiphon Connect made with one of your sounds. It also plays 12 of the Orba's own drum sounds.`,
      'First the app checks, read only, that those 12 are on your Orba. Nothing is written.');
    if (d.missing?.length) { m.lines.push(`Not on your Orba: ${d.missing.length} of them. No kit is sent while one is missing.`); m.body = 'missing'; }
    withMain('verify', act('drumkit.check', 'Check the Orba'));
  } else if (sc === 'send') {
    m.lines.push(`All 12 drum sounds are on your Orba.`, `Next the app sends ${KIT} as Connect made it: the kit and its one sound of yours (pad 2), from your Artiphon folder. Nothing there is changed.`);
    if (env.mock) m.lines.push(`Simulated Orba: a stand-in for ${KIT} is sent.`);
    withMain('send', act('drumkit.sendConnect', `Send ${KIT}`));
  } else if (sc === 'load') {
    m.lines.push(`${KIT} is on your Orba.`, `Next: try it as your Drum sound. The app asks first, because no kit like it was ever loaded on an Orba 2.`);
    withMain('load', act('drumkit.loadConnect', `Load ${KIT}`));
  } else if (sc === 'decide') {
    const l = d.last;
    m.lines.push(`${l.title} is your Drum sound now.`, `Press Play pad ${l.pad}, or tap pad ${l.pad} on the Orba.`);
    m.main = act('drumkit.playPad', `Play pad ${l.pad}`, { pad: l.pad });
    if (l.played) m.side.push(act('drumkit.keep', l.kind === 'connect' ? `It played: keep ${l.title}` : `Keep ${l.title}`));
    else m.lines.push(`Keep comes once you played pad ${l.pad}.`);
    if (l.beforeFile && l.before) m.side.push(act('drumkit.putBack', `Put ${l.before} back`));
    else m.lines.push(`${l.before || 'The Drum sound before'} cannot be put back here: pick a Drum sound on the Sounds screen.`);
  } else if (sc === 'pads') {
    const n = Object.keys(d.pads || {}).length;
    m.lines.push('Tap a pad on the Orba or here, then pick a sound of yours for it.', n ? `${n} of 8 pads play your sounds. The others keep the Orba's drum sounds.` : 'Every pad plays the Orba\'s drum sounds now.');
    m.body = 'pads';
    if (n) m.main = act('drumkit.make', 'Make the kit'); else m.why = 'Give at least one pad a sound of yours first.';
  } else if (sc === 'pick') {
    const pad = d.picking + 1;
    m.title = `Pad ${pad}: a sound of yours`;
    m.lines.push(d.folder ? (d.note || '') : 'Pick a folder, then a sound in it.');
    m.body = 'files';
    if (d.chosen) m.main = act('drumkit.use', 'Use this sound'); else m.why = 'Pick a sound in the list first.';
    m.side.push(act('drumkit.backToPads', 'Back to the pads'));
    if (d.pads?.[d.picking]) m.side.push(act('drumkit.clearPad', `Pad ${pad}: Orba sound`, { pad }));
  } else if (sc === 'kit') {
    const k = d.kit;
    m.lines.push(`${k.title} is ready. Pad${k.pads.length === 1 ? '' : 's'} ${k.pads.map(p => p.pad).join(', ')} play${k.pads.length === 1 ? 's' : ''} your sound${k.pads.length === 1 ? '' : 's'}.`);
    m.body = 'kit';
    if (!k.sentAt) { m.lines.push('Next: send it to your Orba.'); withMain('send', act('drumkit.sendKit', `Send ${k.title}`)); }
    else { m.lines.push(`${k.title} is on your Orba. Next: load it as your Drum sound. The app asks first.`); withMain('load', act('drumkit.loadKit', `Load ${k.title}`)); }
    m.side.push(act('drumkit.newKit', 'Start a new kit'));
  }
  return m;
}

