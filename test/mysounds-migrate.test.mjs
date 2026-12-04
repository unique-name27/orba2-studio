// My sounds data migration (SPEC 7, src/core/mysounds-migrate.js): pure functions, tested on hand-built
// data shaped like a user's settings (never on real files). P2 builds item 3: carryLoadedCounts, with
// versionOfBytes for the backup's copy of temari_factory_content_version.txt. P3 adds migrateUi (item 1),
// migrateRecords (item 2) and tools/try-migrate.mjs (the local check), tested on a fixture with the shape of
// the data the old setup left (made-up ids; the times are the ones SPEC 1.1 lists).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carryLoadedCounts, versionOfBytes, migrateUi, migrateRecords, LEGACY_SETUP1_FILE } from '../src/core/mysounds-migrate.js';

const V1 = 'a'.repeat(40), V2 = '0123456789abcdef0123456789abcdef01234567';
const bytes = t => new TextEncoder().encode(t);
// The shape of the record kept before versions were known: { [sound file count]: ISO }.
const OLD = Object.freeze({ 9: '2026-12-03T01:54:43.000Z', 11: '2026-12-03T01:56:26.000Z' });

test('versionOfBytes: 40 hex digits (trimmed, lower case), or null for anything else', () => {
  assert.equal(versionOfBytes(bytes(V2)), V2);
  assert.equal(versionOfBytes(bytes(`${V2.toUpperCase()}\r\n`)), V2, 'a line end and upper case');
  assert.equal(versionOfBytes(bytes(`  ${V2}\n`)), V2);
  assert.equal(versionOfBytes([...bytes(V2)]), V2, 'an array of bytes');
  assert.equal(versionOfBytes(bytes(V2.slice(1))), null, '39 digits');
  assert.equal(versionOfBytes(bytes(`${V2}0`)), null, '41 digits');
  assert.equal(versionOfBytes(bytes(`${V2.slice(1)}g`)), null, 'not hex');
  assert.equal(versionOfBytes(bytes(`${V2} ${V2}`)), null, 'two versions');
  assert.equal(versionOfBytes(new Uint8Array([0, ...bytes(V2)])), null, 'not text');
  assert.equal(versionOfBytes(new Uint8Array(300).fill(0x61)), null, 'too long');
  assert.equal(versionOfBytes(new Uint8Array(0)), null);
  assert.equal(versionOfBytes(null), null);
  assert.equal(versionOfBytes(undefined), null);
  assert.equal(versionOfBytes(42), null);
  assert.equal(versionOfBytes({ length: 2 }), null, 'not bytes');
});

test('carryLoadedCounts (SPEC 7 item 3): the old first-load record counts for the listed version only when the latest backup is of that version', () => {
  // The same version: the counts are carried over, with their own times.
  assert.deepEqual(carryLoadedCounts({ loadedCounts: { ...OLD } }, V1, V1), { [V1]: { 9: OLD[9], 11: OLD[11] } });
  assert.deepEqual(carryLoadedCounts({ loadedCounts: { ...OLD } }, V1.toUpperCase(), ` ${V1}\n`), { [V1]: { 9: OLD[9], 11: OLD[11] } }, 'trimmed, any case');
  // Another version, no backup version, or no version: the first load of each size warns again.
  assert.equal(carryLoadedCounts({ loadedCounts: { ...OLD } }, V1, V2), null);
  assert.equal(carryLoadedCounts({ loadedCounts: { ...OLD } }, V1, null), null);
  assert.equal(carryLoadedCounts({ loadedCounts: { ...OLD } }, V1, undefined), null);
  assert.equal(carryLoadedCounts({ loadedCounts: { ...OLD } }, null, null), null, 'two missing versions are not the same version');
  assert.equal(carryLoadedCounts({ loadedCounts: { ...OLD } }, 'not a version', 'not a version'), null);
  // No old record, or one with nothing usable in it.
  assert.equal(carryLoadedCounts({}, V1, V1), null);
  assert.equal(carryLoadedCounts(undefined, V1, V1), null);
  assert.equal(carryLoadedCounts({ loadedCounts: [] }, V1, V1), null);
  assert.equal(carryLoadedCounts({ loadedCounts: 'x' }, V1, V1), null);
  assert.equal(carryLoadedCounts({ loadedCounts: { nine: OLD[9], 1234: OLD[9], 10: '', 8: 5 } }, V1, V1), null, 'no count with a time');
  assert.deepEqual(carryLoadedCounts({ loadedCounts: { nine: OLD[9], 10: OLD[11] } }, V1, V1), { [V1]: { 10: OLD[11] } }, 'only counts with a time');
  assert.deepEqual(carryLoadedCounts({ loadedCounts: { 9: 'x'.repeat(60) } }, V1, V1), { [V1]: { 9: 'x'.repeat(40) } }, 'a time is cut to 40 characters');
});

test('carryLoadedCounts: other versions stay; a count this version has already keeps its own time; nothing new gives null', () => {
  const other = { [V2]: { 10: '2026-12-01T10:00:00.000Z' } };
  // Other versions' records stay as they were.
  assert.deepEqual(carryLoadedCounts({ loadedCounts: { ...OLD }, loadedCountsBy: other }, V1, V1), { ...other, [V1]: { 9: OLD[9], 11: OLD[11] } });
  // The version has the 9 already (a load since): it keeps its own time; 11 is added.
  const mine = { [V1]: { 9: '2026-12-04T09:00:00.000Z' } };
  assert.deepEqual(carryLoadedCounts({ loadedCounts: { ...OLD }, loadedCountsBy: mine }, V1, V1), { [V1]: { 9: '2026-12-04T09:00:00.000Z', 11: OLD[11] } });
  // Every count is there already: nothing changes (no save).
  const full = { [V1]: { 9: 'a', 11: 'b' } };
  assert.equal(carryLoadedCounts({ loadedCounts: { ...OLD }, loadedCountsBy: full }, V1, V1), null);
  // A broken loadedCountsBy is read as empty.
  assert.deepEqual(carryLoadedCounts({ loadedCounts: { 9: OLD[9] }, loadedCountsBy: [] }, V1, V1), { [V1]: { 9: OLD[9] } });
  assert.deepEqual(carryLoadedCounts({ loadedCounts: { 9: OLD[9] }, loadedCountsBy: { [V1]: 'x' } }, V1, V1), { [V1]: { 9: OLD[9] } });
  // Pure: the settings given are not changed.
  const s = { loadedCounts: { ...OLD }, loadedCountsBy: structuredClone(other) };
  const before = structuredClone(s);
  carryLoadedCounts(s, V1, V1);
  assert.deepEqual(s, before);
});

test('mysounds-migrate.js is pure: no fs, no device, no clock', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/core/mysounds-migrate.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bimport\b|\brequire\(|Date\.now|new Date|process\./);
});

// ---- P3: items 1 and 2, on data shaped like the user's (SPEC 1.1) ------------------------------------
const LEGACY_REF = `connect:${LEGACY_SETUP1_FILE}`;
const R13A = '2026-12-03T01:52:15.712Z', R13E = '2026-12-03T01:55:30.684Z';
const DEEP_LOADED = '2026-12-03T01:56:26.129Z', TONE_LOADED = '2026-12-03T01:54:43.871Z';
/** settings.json as the old setup left it: lastView sounds, an empty keymap, the setup's steps and its test tone. */
const USER_SETTINGS = () => ({
  lastView: 'sounds', keymap: {}, confirmedFiles: [], transferRate: 70.27,
  inAppRungs: {
    layout: 'single', tones: ['TestTone1'],
    steps: {
      r13a: { transcript: 'app-verify-x.json', passedAt: R13A },
      r13b: { id: `TestTone1_${'1'.repeat(32)}`, passedAt: '2026-12-03T01:54:02.027Z' },
      r13c: { bassBefore: 'INCEPTION', passedAt: '2026-12-03T01:54:32.128Z' },
      r13d: { loadedAt: TONE_LOADED, passedAt: '2026-12-03T01:55:09.387Z', heard: true },
      r13e: { passedAt: R13E },
    },
  },
  loadedCounts: { 9: '2026-12-03T01:54:32.000Z', 10: '2026-12-03T01:56:26.000Z' },
});
const DEEP_ID = `DeepSubE1_${'2'.repeat(32)}`, TONE_ID = `TestTone1_${'1'.repeat(32)}`;
/** The two sounds this app made, as host.sounds.list gives them. */
const USER_LIST = () => [
  { id: DEEP_ID, manifest: { title: 'DeepSubE1', stem: 'DeepSubE1', count: 10, totalBytes: 393974, createdAt: '2026-12-03T01:55:56.959Z', installedAt: '2026-12-03T01:56:10.454Z',
    loadedAt: DEEP_LOADED, lastResult: 'on the Orba', keptAt: '2026-12-03T02:20:05.519Z', bassBefore: 'INCEPTION', backRef: LEGACY_REF } },
  { id: TONE_ID, manifest: { title: 'TestTone1', stem: 'TestTone1', count: 9, totalBytes: 393587, createdAt: '2026-12-03T01:53:45.879Z', installedAt: '2026-12-03T01:54:01.779Z',
    loadedAt: TONE_LOADED, lastResult: 'on the Orba', keptAt: null, bassBefore: 'INCEPTION', backRef: LEGACY_REF } },
];
const rowsOf = list => list.map(({ id, manifest: m }) => ({ id, title: m.title, backRef: m.backRef, loadedAt: m.loadedAt, failedAt: m.failedAt ?? null }));

test('migrateUi (SPEC 7 item 1): a saved Add sound screen opens My sounds once; its key moves to My sounds; the patch is written once', () => {
  // The user's settings: lastView sounds, keymap {}: only the mark is written; the start is the grid.
  const u = migrateUi(USER_SETTINGS());
  assert.deepEqual(u.patch, { migratedMySounds: 1 });
  assert.equal(u.startMode, null);
  assert.equal(u.settings.lastView, 'sounds');
  assert.deepEqual(u.settings.keymap, {});
  // The old screen: lastView becomes sounds, the start mode is mine (this start only).
  const a = migrateUi({ lastView: 'addsound', keymap: { 'view.addsound': 'KeyQ', 'sound.next': 'Period' } });
  assert.deepEqual(a.patch, { migratedMySounds: 1, lastView: 'sounds', keymap: { 'sound.next': 'Period', 'sounds.mine': 'KeyQ' } });
  assert.equal(a.startMode, 'mine');
  assert.equal(a.settings.lastView, 'sounds');
  assert.deepEqual(a.settings.keymap, { 'sound.next': 'Period', 'sounds.mine': 'KeyQ' });
  // A key the user set for My sounds already wins; the old id is dropped either way.
  assert.deepEqual(migrateUi({ keymap: { 'view.addsound': 'KeyQ', 'sounds.mine': 'KeyM' } }).patch.keymap, { 'sounds.mine': 'KeyM' });
  assert.deepEqual(migrateUi({ keymap: { 'view.addsound': '' } }).patch.keymap, {}, 'an empty key moves nowhere');
  assert.deepEqual(migrateUi({ keymap: { 'view.addsound': null, 'sounds.mine': null } }).patch.keymap, { 'sounds.mine': null }, 'an unset My sounds key stays as it was');
  assert.equal(Object.hasOwn(migrateUi({ keymap: { 'x.y': 'KeyZ' } }).patch, 'keymap'), false, 'no old key: the keymap is not written');
  // Migrated before: nothing changes, nothing is written (a later lastView 'addsound' would be the user's flag).
  const again = migrateUi({ ...a.settings, migratedMySounds: 1, lastView: 'addsound' });
  assert.deepEqual([again.patch, again.startMode, again.settings.lastView], [null, null, 'addsound']);
  // Nothing or junk read: the mark only.
  for (const v of [undefined, null, [], 'x', 5]) assert.deepEqual(migrateUi(v), { settings: { migratedMySounds: 1 }, startMode: null, patch: { migratedMySounds: 1 } }, String(v));
  assert.deepEqual(migrateUi({ keymap: [] }).patch, { migratedMySounds: 1 }, 'a broken keymap is left alone');
  // Pure: the settings given are not changed.
  const s = { lastView: 'addsound', keymap: { 'view.addsound': 'KeyQ' } };
  const before = structuredClone(s);
  migrateUi(s);
  assert.deepEqual(s, before);
});

test('migrateRecords (SPEC 7 item 2, D6): the old step 1\'s Connect sound checked, INCEPTION\'s time as the Bass kept, the layout seen without a version', () => {
  const m = migrateRecords(USER_SETTINGS(), rowsOf(USER_LIST()));
  assert.deepEqual(m.patch, {
    migratedRecords: 1,
    // lastBassAt: the latest of r13e (INCEPTION put back) and DeepSubE1's loadedAt (the moment it replaced INCEPTION).
    connectSounds: { [LEGACY_SETUP1_FILE]: { checkedAt: R13A, lastBassAt: DEEP_LOADED } },
    orbaSeen: { layout: 'single', contentVersion: null, at: null },
  });
  assert.deepEqual(m.toneFailures, [], 'testToneFailed is null on this PC');
  assert.equal(LEGACY_SETUP1_FILE, 'INCEPTION_f8d425ce77c8407d9c805dbd446ec6ef.artipreset');
  // Without a later load from INCEPTION, r13e is the time it was last the Bass.
  assert.equal(migrateRecords(USER_SETTINGS(), []).patch.connectSounds[LEGACY_SETUP1_FILE].lastBassAt, R13E);
  // No time at all: no lastBassAt (only checkedAt).
  const noE = USER_SETTINGS(); delete noE.inAppRungs.steps.r13e;
  assert.deepEqual(migrateRecords(noE, []).patch.connectSounds, { [LEGACY_SETUP1_FILE]: { checkedAt: R13A } });
  // r13a never passed, or a record of that file exists: no Connect record is seeded; other records stay.
  const noA = USER_SETTINGS(); delete noA.inAppRungs.steps.r13a;
  assert.equal(Object.hasOwn(migrateRecords(noA, rowsOf(USER_LIST())).patch, 'connectSounds'), false);
  const had = { ...USER_SETTINGS(), connectSounds: { [LEGACY_SETUP1_FILE]: { checkedAt: '2026-12-04T00:00:00.000Z' } } };
  assert.equal(Object.hasOwn(migrateRecords(had, []).patch, 'connectSounds'), false);
  const other = `Other_${'3'.repeat(32)}.artipreset`;
  assert.deepEqual(migrateRecords({ ...USER_SETTINGS(), connectSounds: { [other]: { checkedAt: 'x' } } }, []).patch.connectSounds,
    { [other]: { checkedAt: 'x' }, [LEGACY_SETUP1_FILE]: { checkedAt: R13A, lastBassAt: R13E } });
  // An orbaSeen already there, or no layout: none is written.
  assert.equal(Object.hasOwn(migrateRecords({ ...USER_SETTINGS(), orbaSeen: { layout: 'single', contentVersion: 'a'.repeat(40) } }, []).patch, 'orbaSeen'), false);
  const noLayout = USER_SETTINGS(); delete noLayout.inAppRungs.layout;
  assert.equal(Object.hasOwn(migrateRecords(noLayout, []).patch, 'orbaSeen'), false);
  // Migrated before: null (nothing runs twice).
  assert.equal(migrateRecords({ ...USER_SETTINGS(), migratedRecords: 1 }, rowsOf(USER_LIST())), null);
  // Nothing left by the setup: only the mark.
  assert.deepEqual(migrateRecords({}, []), { patch: { migratedRecords: 1 }, toneFailures: [] });
  assert.deepEqual(migrateRecords(null, null), { patch: { migratedRecords: 1 }, toneFailures: [] });
  // inAppRungs, testToneFailed and loadedCounts are not in the patch (they stay on disk, ignored).
  for (const k of ['inAppRungs', 'testToneFailed', 'loadedCounts']) assert.equal(Object.hasOwn(m.patch, k), false, k);
  // Pure: neither input is changed.
  const s = USER_SETTINGS(), rows = rowsOf(USER_LIST());
  const sb = structuredClone(s), rb = structuredClone(rows);
  migrateRecords(s, rows);
  assert.deepEqual([s, rows], [sb, rb]);
});

test('migrateRecords: a test tone that did not work (testToneFailed) gets failedAt through sounds.update; a row that has failedAt keeps it', () => {
  const at = '2026-12-03T01:55:00.000Z';
  const s = { ...USER_SETTINGS(), testToneFailed: { at } };
  assert.deepEqual(migrateRecords(s, rowsOf(USER_LIST())).toneFailures, [{ id: TONE_ID, patch: { failedAt: at, failedWhy: 'error' } }]);
  const failed = rowsOf(USER_LIST()).map(r => (r.id === TONE_ID ? { ...r, failedAt: '2026-12-03T01:56:00.000Z' } : r));
  assert.deepEqual(migrateRecords(s, failed).toneFailures, []);
  assert.deepEqual(migrateRecords({ ...s, testToneFailed: {} }, rowsOf(USER_LIST())).toneFailures, [], 'no time: nothing marked');
  assert.deepEqual(migrateRecords({ ...s, inAppRungs: { ...s.inAppRungs, tones: ['Nope'] } }, rowsOf(USER_LIST())).toneFailures, [], 'only the setup\'s tones');
});

test('tools/try-migrate.mjs (the local check): the user\'s shape of data gives the grid, no question, and the three expected places; it reads only', async () => {
  const { tryMigrate, readOnlyFs } = await import('../tools/try-migrate.mjs');
  const r = tryMigrate(USER_SETTINGS(), USER_LIST(), { bass: 'DeepSubE1' });
  assert.deepEqual(r.start, { view: 'sounds', soundsMode: 'all' });
  assert.equal(r.question, null, 'no question opens');
  assert.equal(r.listed, false, 'not listed yet: Send, Use and Check wait for the listing');
  assert.deepEqual(r.rows.map(x => [x.title, x.source, x.place]), [
    ['DeepSubE1', 'app', 'Your Bass sound now'],
    ['TestTone1', 'app', 'On your Orba'],
    ['INCEPTION', 'connect', 'On your Orba'],
  ]);
  assert.deepEqual(Object.keys(r.patch).sort(), ['connectSounds', 'migratedMySounds', 'migratedRecords', 'orbaSeen']);
  // E1: with TestTone1 as the Bass, its load (not kept) is asked about at the start.
  assert.equal(tryMigrate(USER_SETTINGS(), USER_LIST(), { bass: 'TestTone1' }).question, 'TestTone1');
  assert.equal(tryMigrate(USER_SETTINGS(), USER_LIST(), { bass: 'INCEPTION' }).question, null);
  // A saved Add sound screen opens My sounds.
  assert.deepEqual(tryMigrate({ ...USER_SETTINGS(), lastView: 'addsound' }, USER_LIST()).start, { view: 'sounds', soundsMode: 'mine' });
  // Its file system refuses every write.
  assert.deepEqual(Object.keys(readOnlyFs).sort(), ['lstat', 'open', 'readdir', 'stat']);
  await assert.rejects(readOnlyFs.open('x', 'w'), /reads only/);
  await assert.rejects(readOnlyFs.open('x', 'r+'), /reads only/);
});
