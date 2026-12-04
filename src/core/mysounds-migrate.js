// My sounds data migration (SPEC 7). Pure functions: no fs, no device, no clock. P2 builds item 3
// (carryLoadedCounts); P3 adds the rest of the module (migrateUi, migrateRecords).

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
