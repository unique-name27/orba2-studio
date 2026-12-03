// The built-in stock preset list (src/core/vendor/stock-library.json) decides which files the
// Sounds screen may ask the Orba to load. It must name only presets the Orba really has, so it is
// checked against the file list of the 2026-11-29 Orba backup (firmware 1.1.17), kept as a fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readJson = rel => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const stock = readJson('../src/core/vendor/stock-library.json');
const backup = readJson('./fixtures/backup-2026-11-29-presets.json');
const PARTS = ['drum', 'bass', 'chord', 'lead'];
const filesOf = part => (stock.presets[part] || []).map(p => p.filename);

test('stock list: every stock preset is on the Orba, in its own part (2026-11-29 backup)', () => {
  for (const part of PARTS) {
    const onOrba = new Set(backup.presets[part]);
    const missing = filesOf(part).filter(f => !onOrba.has(f));
    assert.deepEqual(missing, [], `stock ${part} presets the Orba does not have`);
  }
});

test('stock list: it matches the backup part by part, with no duplicates', () => {
  for (const part of PARTS) {
    const files = filesOf(part);
    assert.equal(new Set(files).size, files.length, `no duplicate ${part} files`);
    assert.deepEqual([...files].sort(), [...backup.presets[part]].sort(), `stock ${part} list = backup ${part} folder`);
  }
  assert.deepEqual(Object.keys(stock.presets).sort(), [...PARTS].sort(), 'only the four parts');
  assert.equal(PARTS.reduce((n, p) => n + filesOf(p).length, 0), 177, '177 presets on this Orba');
});

test('stock list: the 6 presets this Orba does not have are gone', () => {
  const gone = {
    drum: ['FakearDrum_42d5ad2bff59427eac2cb9bb8575742b.artipreset', 'Pieces_1261f73a42f34cc9a8c781fafdff5c6e.artipreset'],
    bass: ['Micronoise_4b0cf415e885479dac1c68f709b851eb.artipreset'],
    lead: [
      'BackandFourth_1e50d8f3719148a89ac691bdf650ef94.artipreset',
      'BackRoads_3f37edd5a1b148e6b729e31c7e935b2f.artipreset',
      'ChordaLead_428be9212e5c4c95a5bc74e5302aa621.artipreset',
    ],
  };
  const all = new Set(PARTS.flatMap(filesOf));
  for (const [part, files] of Object.entries(gone)) {
    for (const f of files) assert.equal(all.has(f), false, `${part} ${f} is not in the stock list`);
  }
  // No stock song points at one of them either.
  const songFiles = new Set(stock.songs.flatMap(s => Object.values(s.presets || {}).map(p => p.filename)));
  for (const f of Object.values(gone).flat()) assert.equal(songFiles.has(f), false, `no stock song uses ${f}`);
});
