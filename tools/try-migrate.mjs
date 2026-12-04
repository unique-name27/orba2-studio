#!/usr/bin/env node
// SPEC 7, the local check of the data migration. It READS ONLY: run it on a COPY of the app's data folder
// (settings.json and sounds\ copied somewhere else), never on the folder the app uses.
//   node tools/try-migrate.mjs <copy> [--bass=<the Bass name the Orba reports>]
// It prints what migrateUi and migrateRecords would save, the start screen, whether a question opens at the
// start (the engine's start check, by the Bass name), and My sounds' places (MINE). Nothing is written: the
// sound folders are read through a file system that refuses every write.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { migrateUi, migrateRecords } from '../src/core/mysounds-migrate.js';
import { rowState, cleanConnectSounds, cleanOrbaSeen, norm } from '../src/renderer/engines/addsound.js';
import { startUi } from '../src/renderer/soundsmode.js';

const require = createRequire(import.meta.url);

/** The reads soundstore.list() needs; every other call (and an open for writing) throws. */
export const readOnlyFs = Object.freeze({
  lstat: (...a) => fsp.lstat(...a),
  stat: (...a) => fsp.stat(...a),
  readdir: (...a) => fsp.readdir(...a),
  open: (p, flags = 'r', ...a) => {
    if (flags !== 'r') return Promise.reject(new Error(`try-migrate reads only (open ${flags})`));
    return fsp.open(p, 'r', ...a);
  },
});

const str = v => (typeof v === 'string' && v ? v : null);
/** One saved sound (host.sounds.list's { id, manifest }) as the engine's app row has it (the fields rowState reads). */
const appRow = ({ id, manifest: m = {} } = {}) => ({
  id, source: 'app', fileName: null, title: String(m.title || String(id).split('_')[0]), stem: String(m.stem || String(id).split('_')[0]),
  installedAt: str(m.installedAt), loadedAt: str(m.loadedAt), keptAt: str(m.keptAt), lastResult: str(m.lastResult),
  failedAt: str(m.failedAt), failedWhy: str(m.failedWhy), unclearAt: str(m.unclearAt), lastBassAt: str(m.lastBassAt),
  awayCheckedAt: str(m.awayCheckedAt), foundAt: str(m.foundAt), bassBefore: str(m.bassBefore), backRef: str(m.backRef),
});

/**
 * The migration of one user's data, worked out without saving anything. saved: settings.json as read;
 * list: [{ id, manifest }]; bass: the Bass name the Orba reports ('' when not known).
 * -> { start, patch, settings, listed, question, toneFailures, rows: [{ title, source, place, key }] }.
 * Connect rows come from the migrated connectSounds records (the Artiphon library is not read here).
 */
export function tryMigrate(saved, list = [], { bass = '' } = {}) {
  const ui = migrateUi(saved);
  const app = (Array.isArray(list) ? list : []).map(appRow);
  const m = migrateRecords(ui.settings, app);
  const patch = { ...(ui.patch || {}), ...(m?.patch || {}) };
  const settings = { ...ui.settings, ...(m?.patch || {}) };
  for (const t of m?.toneFailures || []) Object.assign(app.find(r => r.id === t.id) || {}, t.patch);
  const connect = Object.entries(cleanConnectSounds(settings.connectSounds)).map(([file, rec]) => ({
    id: `connect:${file}`, source: 'connect', fileName: file, title: file.split('_')[0], stem: file.split('_')[0], ...rec,
  }));
  // The engine's start check (checkStartUndecided, with no marker left by a cut-off load): a sound of this app
  // the Orba reports that was loaded here and not kept, else a Connect sound left undecided in addSoundPending.
  const b = norm(bass);
  const undecided = b ? app.find(r => norm(r.title) === b && !r.keptAt && (r.loadedAt || r.bassBefore)) : null;
  const pend = settings.addSoundPending;
  const question = undecided ? undecided.title : b && pend && typeof pend === 'object' && norm(pend.title) === b ? String(pend.title) : null;
  const rows = [...app, ...connect].map(r => {
    const st = rowState(r, bass);
    return { title: r.title, source: r.source, place: st.text, key: st.key };
  });
  return {
    start: startUi(null, settings.lastView, ui.startMode), patch, settings, listed: !!cleanOrbaSeen(settings.orbaSeen),
    question, toneFailures: m?.toneFailures || [], rows,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dir = args.find(a => !a.startsWith('--'));
  const bass = args.find(a => a.startsWith('--bass='))?.slice(7) || '';
  if (!dir) { console.error('usage: node tools/try-migrate.mjs <copy of the data folder> [--bass=<Bass name>]'); process.exit(2); }
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  const { createSoundStore } = require('../src/main/soundstore.js');
  const list = await createSoundStore(path.join(dir, 'sounds'), { fs: readOnlyFs }).list();
  const r = tryMigrate(saved, list, { bass });
  const keys = Object.keys(r.patch);
  console.log(`saved once on a real run: ${keys.length ? keys.join(', ') : 'nothing (migrated before)'}`);
  for (const k of ['lastView', 'keymap', 'connectSounds', 'orbaSeen']) if (Object.hasOwn(r.patch, k)) console.log(`  ${k}: ${JSON.stringify(r.patch[k])}`);
  if (r.toneFailures.length) console.log(`  test tones marked "did not work": ${r.toneFailures.map(t => t.id.split('_')[0]).join(', ')}`);
  console.log(`start: the ${r.start.view} page${r.start.view === 'sounds' ? `, ${r.start.soundsMode === 'mine' ? 'My sounds' : 'all sounds (the grid)'}` : ''}`);
  console.log(`the Orba: ${r.listed ? 'listed before' : 'not listed yet (Send, Use and Check wait for "List what is on my Orba…")'}`);
  console.log(`question at the start${bass ? ` (Bass ${bass})` : ' (no --bass given)'}: ${r.question ? `Keep ${r.question}, or put the old Bass back` : 'none'}`);
  console.log('My sounds:');
  for (const row of r.rows) console.log(`  ${row.title.padEnd(12)} ${row.place}${row.source === 'connect' ? ' (made in Artiphon Connect)' : ''}`);
}
