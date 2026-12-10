// My sounds data migration (SPEC 7). Pure functions: no fs, no device, no clock. Item 1 (migrateUi: the start
// screen and the key of the old Add sound screen), item 2 (migrateRecords: the records the setup steps left)
// and item 3 (carryLoadedCounts). Nothing here touches the Orba; the callers write the results.

const VERSION_RE = /^[0-9a-f]{40}$/;

/**
 * The content version in the bytes of a temari_factory_content_version.txt (the Orba's file, or its copy in
 * a backup): 40 hex digits, lower case, or null for anything else (empty, too long, not text, not a version).
 */
export function versionOfBytes(bytes) {
  let b;
  try { b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? []); } catch { return null; }
  if (!b.length || b.length > 256 || b.some(x => (x < 0x20 || x > 0x7e) && x !== 0x09 && x !== 0x0a && x !== 0x0d)) return null;
  const t = String.fromCharCode(...b).trim().toLowerCase();
  return VERSION_RE.test(t) ? t : null;
}

/**
 * SPEC 7 item 3: the first listing that records a content version carries the old first-load record
 * (settings.loadedCounts, { [sound file count]: ISO }, kept before versions were known) over to that version,
 * but only when the latest complete backup was taken of the same version (backupVersion), so the counts
 * are known to be of this Orba as it is now. Otherwise the first load of each size warns again.
 * settings: { loadedCounts, loadedCountsBy }. -> the new loadedCountsBy, or null when nothing changes
 * (another version, no old record, or that version has every count already). A count already recorded for
 * the version keeps its own time.
 */
export function carryLoadedCounts(settings = {}, version, backupVersion) {
  const v = typeof version === 'string' ? version.trim().toLowerCase() : '';
  const bv = typeof backupVersion === 'string' ? backupVersion.trim().toLowerCase() : '';
  if (!VERSION_RE.test(v) || v !== bv) return null;
  const old = settings?.loadedCounts;
  if (!old || typeof old !== 'object' || Array.isArray(old)) return null;
  const carried = {};
  for (const [c, at] of Object.entries(old)) if (/^\d{1,3}$/.test(c) && typeof at === 'string' && at) carried[c] = at.slice(0, 40);
  if (!Object.keys(carried).length) return null;
  const by = settings?.loadedCountsBy && typeof settings.loadedCountsBy === 'object' && !Array.isArray(settings.loadedCountsBy) ? settings.loadedCountsBy : {};
  const now = by[v] && typeof by[v] === 'object' && !Array.isArray(by[v]) ? by[v] : {};
  const next = { ...carried, ...now };
  if (Object.keys(next).length === Object.keys(now).length) return null;
  return { ...by, [v]: next };
}

const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const str = (v, max = 40) => (typeof v === 'string' && v ? v.slice(0, max) : null);

/**
 * SPEC 7 item 1, app.js before it reads lastView: the old Add sound screen became My sounds on the Sounds page.
 * saved: the settings as read. -> { settings, startMode, patch }: lastView 'addsound' becomes 'sounds' with the
 * start mode 'mine' (this start only); keymap['view.addsound'] moves to keymap['sounds.mine'] unless that is set
 * already (the old id is dropped either way). patch is what to write back once on a real run (it always holds
 * migratedMySounds: 1), or null when the settings were migrated before (then nothing changes).
 */
export function migrateUi(saved) {
  const s = obj(saved);
  if (s.migratedMySounds) return { settings: s, startMode: null, patch: null };
  const patch = { migratedMySounds: 1 };
  let startMode = null;
  if (s.lastView === 'addsound') { patch.lastView = 'sounds'; startMode = 'mine'; }
  const km = obj(s.keymap);
  if (Object.hasOwn(km, 'view.addsound')) {
    const next = { ...km };
    const old = next['view.addsound'];
    delete next['view.addsound'];
    if (!Object.hasOwn(next, 'sounds.mine') && old != null && old !== '') next['sounds.mine'] = old;
    patch.keymap = next;
  }
  return { settings: { ...s, ...patch }, startMode, patch };
}

/** The Connect sound the setup's step 1 checked on the Orba (SPEC 7 item 2). Used only here. */
export const LEGACY_SETUP1_FILE = 'INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef.artipreset';
const latestOf = times => {
  let best = null, bestT = -Infinity;
  for (const t of times) { const v = Date.parse(t); if (Number.isFinite(v) && v > bestT) { best = t; bestT = v; } }
  return best;
};

/**
 * SPEC 7 item 2, the engine at init: the records the removed setup steps left (settings.inAppRungs,
 * settings.testToneFailed) become My sounds records, once (settings.migratedRecords).
 * rows: the app's own My sounds rows ({ id, title, backRef, loadedAt, failedAt }).
 * -> null when migrated before, else { patch, toneFailures }:
 * - patch.connectSounds: the old step 1's Connect sound (LEGACY_SETUP1_FILE) checked at r13a's passedAt, with
 *   lastBassAt the latest of r13e's passedAt (it was put back as the Bass) and the loadedAt of every app row whose
 *   backRef is connect:<that file> (the moment another sound replaced it); only when r13a passed and no record
 *   of it exists;
 * - patch.orbaSeen: { layout: inAppRungs.layout, contentVersion: null, at: null } when there is none (the version
 *   is not seeded, so the first real use is a listing);
 * - toneFailures: [{ id, patch: { failedAt, failedWhy: 'error' } }] for each test tone (inAppRungs.tones, by
 *   title) when testToneFailed is set, for sounds.update; a row that has failedAt keeps it;
 * - patch.migratedRecords: 1.
 * inAppRungs, testToneFailed and loadedCounts stay as they are (ignored after this).
 */
export function migrateRecords(settings, rows = []) {
  const s = obj(settings);
  if (s.migratedRecords) return null;
  const patch = { migratedRecords: 1 };
  const rungs = obj(s.inAppRungs), steps = obj(rungs.steps);
  const passed = k => str(obj(steps[k]).passedAt);
  const list = Array.isArray(rows) ? rows.filter(r => r && typeof r === 'object') : [];
  const cs = obj(s.connectSounds);
  const r13a = passed('r13a');
  if (r13a && !cs[LEGACY_SETUP1_FILE]) {
    const ref = `connect:${LEGACY_SETUP1_FILE}`;
    const lastBassAt = latestOf([passed('r13e'), ...list.filter(r => r.backRef === ref).map(r => str(r.loadedAt))].filter(Boolean));
    patch.connectSounds = { ...cs, [LEGACY_SETUP1_FILE]: { checkedAt: r13a, ...(lastBassAt ? { lastBassAt } : {}) } };
  }
  const layout = str(rungs.layout, 20);
  if (!s.orbaSeen && layout) patch.orbaSeen = { layout, contentVersion: null, at: null };
  const toneFailures = [];
  const tf = obj(s.testToneFailed);
  const at = str(tf.at);
  if (at) {
    const tones = (Array.isArray(rungs.tones) ? rungs.tones : []).filter(t => typeof t === 'string' && t);
    for (const t of tones) {
      for (const r of list.filter(x => x.title === t && !x.failedAt && typeof x.id === 'string')) toneFailures.push({ id: r.id, patch: { failedAt: at, failedWhy: 'error' } });
    }
  }
  return { patch, toneFailures };
}
