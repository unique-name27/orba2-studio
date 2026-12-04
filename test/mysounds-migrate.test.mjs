// My sounds data migration (SPEC 7, src/core/mysounds-migrate.js): pure functions, tested on hand-built
// data shaped like a user's settings (never on real files). P2 builds item 3: carryLoadedCounts, with
// versionOfBytes for the backup's copy of temari_factory_content_version.txt. P3 adds migrateUi and
// migrateRecords to this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carryLoadedCounts, versionOfBytes } from '../src/core/mysounds-migrate.js';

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
