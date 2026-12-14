// The My drum kit screen's model (pure, no window): which screen shows, its words and its presses. The engine
// (engines/drumkit.js) and the view (views/drumkit.js) both use it; test/drumkit.test.mjs checks it.
// Screens, one step per screen: start (the 8 pads and what each plays), pick (one pad's sound), kit (the whole kit,
// then Put my kit on my Orba), busy (the run, in words), done (Keep my kit, or put the old Drum sound back).
import { PAD_COUNT, ORBA_PAD_SOUNDS, ORBA_KIT_NAME } from '../core/drumkit.js';

/** Where a pad's sound can come from (the Pads pick screen's choices; Orba drums only when Artiphon's library is on this PC). */
export const SOURCES = Object.freeze([
  { key: 'orba', label: 'Orba drums' }, { key: 'builtin', label: 'Built-in' }, { key: 'mine', label: 'My sounds' },
  { key: 'toadd', label: 'Sounds to add' }, { key: 'downloads', label: 'Downloads' }, { key: 'documents', label: 'Documents' },
  { key: 'music', label: 'Music' }, { key: 'desktop', label: 'Desktop' },
].map(Object.freeze));
export const FOLDER_KEYS = Object.freeze(['toadd', 'downloads', 'documents', 'music', 'desktop']);
export const sourcesFor = ({ hasOrbaDrums = false } = {}) => SOURCES.filter(s => s.key !== 'orba' || hasOrbaDrums);

export const INTRO = `Pick a sound for each of the 8 drum pads, then put the kit on your Orba. Pads you do not change keep the ${ORBA_KIT_NAME} sound.`;
/** Shown on every screen (the view's fixed honest line), and in short in the question. */
export const KIT_NOT_TRIED = 'A kit from this app has loaded on one real Orba 2 (firmware 1.1.17), not on yours yet. A kit that your Orba does not like may make it restart again and again.';
export const KIT_NOT_TRIED_SHORT = 'Not tried on your Orba yet.';
/** The honest line once a kit from this app has loaded on this Orba (marks.firstKitLoadAt). */
export const KIT_LOADED_BEFORE = 'A kit from this app has loaded on your Orba before. A new kit the Orba does not like may still make it restart again and again.';
export const KIT_LOADED_BEFORE_SHORT = 'A new kit can still make the Orba restart.';
/** The question's restart warning, the first time in each app run. */
export const KIT_RESTART_WARNING = 'A kit made by this app has loaded on one real Orba 2 (firmware 1.1.17), but not on yours yet. If your Orba does not like it, it may restart, or keep restarting, and no fix for that is known. Keep it plugged in and charged.';
/** The same warning once a kit from this app has loaded on this Orba (marks.firstKitLoadAt): still true for a new kit. */
export const KIT_RESTART_WARNING_AFTER = 'A kit made by this app has loaded on your Orba before. A new kit the Orba does not like may still make it restart, or keep restarting, and no fix for that is known. Keep it plugged in and charged.';
export const PUT_ON = 'Put my kit on my Orba';
/** Why a kit's last load did not work, or is not known (kit.failedWhy). Only set once its assign went out. */
export const FAILED_WHY = Object.freeze({
  mismatch: 'the Orba named another Drum sound after it',
  noName: 'the Orba did not say its Drum sound after it',
  noAnswer: 'the Orba did not answer after the load',
  error: 'the load gave an error',
});
/** Only 'mismatch' is known not to have loaded: the Orba named another sound. The others are not known. */
const knownNot = why => why === 'mismatch';
/** The question's first line for a kit with failedAt. */
export const lastTryLine = (title, why) => `${knownNot(why) ? `Last time ${title} did not load as your Drum sound` : `Last time it is not known whether ${title} loaded as your Drum sound`}: ${FAILED_WHY[why] || FAILED_WHY.error}. Loading it again may do the same.`;
/** The kit screen's line for the same (when no error line shows). */
export const lastTryScreenLine = (title, why) => `${knownNot(why) ? `${title} did not load as your Drum sound last time.` : `It is not known whether ${title} loaded as your Drum sound last time.`} ${PUT_ON} asks before it tries again.`;
export const DONE_LINE = 'Tap the pads to hear it.';

/** The sound pad k (0-7) will play: the user's pick, or the Orba 2 Drum sound. -> { name, mine }. */
export function padSound(d, k) {
  const p = d?.picks?.[k];
  return p ? { name: p.name, mine: true } : { name: ORBA_PAD_SOUNDS[k].name, mine: false };
}
export const pickCount = d => (d?.picks || []).filter(Boolean).length;

/** Which screen shows (pure). d: store.drumKit. -> 'busy' | 'done' | 'start' | 'pick' | 'kit'. */
export function screenOf(d) {
  if (!d) return 'start';
  if (d.phase && d.phase !== 'idle') return 'busy';
  if (d.last && !d.last.decision) return 'done';
  if (d.screen === 'pick' && Number.isInteger(d.picking) && d.picking >= 0 && d.picking < PAD_COUNT) return 'pick';
  if (d.screen === 'kit') return 'kit';
  return 'start';
}

/**
 * What a screen shows (pure, for the tests): { screen, title, lines: [text], honest, main: { id, label, args } | null,
 * why (in the main button's place when main is null), side: [{ id, label, args }], body: 'pads' | 'list' | 'kit' | null,
 * clickPads (the drawn pads open that pad's pick) }.
 * d: store.drumKit. env: { blocker(kind, { except }) -> text | null, drumName, hasOrbaDrums, pcPads (the Pads screen has
 * 8 sounds), pcPadsKnown (the Pads screen runs), kit: { title, sentAt, failedAt, failedWhy, sameRecipe } | null }.
 */
export function screenModel(d = {}, env = {}) {
  const sc = screenOf(d);
  const act = (id, label, args = {}) => ({ id, label, args });
  const m = { screen: sc, title: 'My drum kit', lines: [], honest: d.marks?.firstKitLoadAt ? KIT_LOADED_BEFORE : KIT_NOT_TRIED, main: null, why: null, side: [], body: null, clickPads: false };
  const n = pickCount(d);
  const drum = String(env.drumName || '');
  const kit = env.kit && env.kit.sameRecipe ? env.kit : null;
  const isDrum = !!kit?.sentAt && drum.trim().toLowerCase() === String(kit.title).toLowerCase();
  if (sc === 'busy') {
    m.title = d.phase === 'putting' ? 'Putting your old Drum sound back' : 'Putting your kit on your Orba';
    m.lines.push(d.note || 'Working on the Orba…');
    if (d.progress) m.lines.push(d.progress);
    m.lines.push('Do not unplug the Orba. Stop all sound (X) still works.');
    m.why = 'Wait: the Orba is busy.';
    m.body = 'kit';
    return m;
  }
  if (sc === 'done') {
    const l = d.last;
    m.title = 'Your kit is on your Orba';
    m.lines.push(DONE_LINE, `${l.title} is your Drum sound now.`);
    m.body = 'kit';
    m.main = act('drumkit.keep', 'Keep my kit');
    if (l.beforeFile && l.before) m.side.push(act('drumkit.putBack', `Put ${l.before} back`));
    else m.lines.push(`${l.before || 'Your Drum sound before'} cannot be put back from here, because it is not a stock kit. To change it, pick a Drum sound on the Sounds screen (F2).`);
    return m;
  }
  if (sc === 'start') {
    m.lines.push(INTRO, 'Click a pad to pick its sound, or tap it on your Orba while Drum is the active part.');
    if (isDrum) m.lines.push(`Your kit ${kit.title} is your Drum sound now.`);
    m.body = 'pads';
    m.clickPads = true;
    m.main = n ? act('drumkit.toKit', 'Change my kit') : act('drumkit.pad', 'Pick pad 1’s sound', { pad: 1 });
    if (env.pcPads) m.side.push(act('drumkit.fromPcPads', 'Use my PC pads’ sounds'));
    else if (env.pcPadsKnown) m.lines.push('Use my PC pads’ sounds comes here when all 8 pads on the Pads screen (Alt+0) have a sound.');
    return m;
  }
  if (sc === 'pick') {
    const k = d.picking, now = padSound(d, k);
    m.title = `Pad ${k + 1} of 8: pick a sound`;
    m.lines.push(`Now: ${now.name}.`, d.listNote || 'Pick one, press Hear to try it, then press Use this sound.');
    if (!env.hasOrbaDrums) m.lines.push('Orba drums is not here: the Artiphon sound library is not on this PC.');
    m.body = 'list';
    const has = Number.isInteger(d.sel) && d.sel >= 0 && !!d.rows?.[d.sel];
    if (d.busyPick) m.why = d.busyPick;
    else if (d.loading) m.why = 'Reading the list…';
    else if (has) m.main = act('drumkit.use', 'Use this sound');
    else m.why = 'Pick a sound in the list first.';
    m.side.push(act('drumkit.back', 'Back'));
    if (has && !d.busyPick) m.side.push(act('drumkit.hear', 'Hear'));
    m.side.push(act('drumkit.keepPad', `Keep ${now.name}`));
    return m;
  }
  // kit
  m.title = 'Your kit';
  m.lines.push(n ? `You changed ${n} of the 8 pads. The others keep the ${ORBA_KIT_NAME} sound.` : `No pad is changed yet: all 8 play the ${ORBA_KIT_NAME} sound.`,
    'Click a pad to change it again.');
  if (kit?.sentAt && !isDrum) m.lines.push(`${kit.title} is on your Orba already, so nothing is sent again: it only loads.`);
  if (d.error) m.lines.push(d.error);
  else if (kit?.failedAt && !isDrum) m.lines.push(lastTryScreenLine(kit.title, kit.failedWhy));
  m.body = 'kit';
  m.clickPads = true;
  const w = env.blocker ? env.blocker(kit?.sentAt ? 'load' : 'send', { except: ['orba'] }) : null;
  if (!n) m.why = 'Change at least one pad first: click it above.';
  else if (isDrum) m.why = `${kit.title} is your Drum sound now. Change a pad to make a new kit.`;
  else if (w) m.why = w;
  else m.main = act('drumkit.putOn', PUT_ON);
  m.side.push(act('drumkit.back', 'Back'));
  if (n) m.side.push(act('drumkit.clear', 'Clear all pads'));
  return m;
}
