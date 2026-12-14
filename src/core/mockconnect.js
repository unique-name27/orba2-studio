// MockConn1: the stand-in Connect sound of a --mock --mock-connect run (SPEC 5.1). Simulated runs never
// list this PC's own Connect sounds, so this one is built here, from a starter sound, with the same
// builder (and so the same settings text, from core/vendor/bass-template.js) a new sound gets, under
// fixed ids: the same bytes in every run. app.js hands it to main (library:mockConnect), which serves it
// as a Connect sound; with --mock-connect=orba|checked the engine also copies it onto the simulated Orba.
import { analyzeSource, buildBassSound, buildSound, wavBytesToFloat } from './soundbuild.js';
import { starterWav } from './starters.js';

export const MOCK_CONNECT_NAME = 'MockConn1';
/** "MockConn1" in hex: the head of every fixed id (then a 14-digit counter: 32 hex digits). */
const ID_HEAD = '4d6f636b436f6e6e31';
export const MOCK_CONNECT_MODES = Object.freeze(['pc', 'orba', 'checked']);

/**
 * -> { part: 'bass', presetName, presetBytes, samples: Map(fileName -> bytes), title, poolFolder, totalBytes }:
 * the transfer's sound form (soundtransfer planSound takes it as it is).
 */
export function mockConnectSound({ starter = 'square', now = new Date(Date.UTC(2026, 11, 2, 12)) } = {}) {
  let n = 0;
  const uuid = () => `${ID_HEAD}${String(n++).padStart(14, '0')}`;
  const analysis = analyzeSource(wavBytesToFloat(starterWav(starter)));
  const b = buildBassSound(analysis, { name: MOCK_CONNECT_NAME, now, uuid });
  return { part: 'bass', presetName: b.presetName, presetBytes: b.presetBytes, samples: b.samples, title: b.title, poolFolder: b.poolFolder, totalBytes: b.totalBytes };
}

/**
 * --mock --mock-sounds=<n> (SPEC 5.1): n generated sounds for the in-memory store of a simulated run (list
 * shots), built from the starter sounds in turn, named Mock1, Mock2…, under fixed ids. Each item is what
 * host.sounds.save takes: { id, presetBytes, poolFolder, samples: [{ name, bytes }], manifest }.
 * parts: the part of each sound in turn ('bass', 'lead' or 'chord'; parts[i] for sound i, Bass past its end), so
 * left out every sound is a Bass sound, as before Lead and Chord sounds existed. Each manifest carries its part.
 */
const SOUND_HEAD = '4d6f636b536f756e64';   // "MockSound" in hex
export function mockStoreSounds(count, { now = new Date(Date.UTC(2026, 11, 2, 12)), parts = [] } = {}) {
  if (!Array.isArray(parts)) throw new Error('mockStoreSounds: parts is a list of parts');
  const n = Math.max(0, Math.min(200, Math.floor(Number(count) || 0)));
  const starters = ['saw', 'deep', 'square', 'pluck'];
  const analyses = new Map();
  let k = 0;
  const uuid = () => `${SOUND_HEAD}${String(k++).padStart(14, '0')}`;
  const out = [];
  for (let i = 0; i < n; i++) {
    const st = starters[i % starters.length];
    if (!analyses.has(st)) analyses.set(st, analyzeSource(wavBytesToFloat(starterWav(st))));
    const b = buildSound(analyses.get(st), { part: parts[i] ?? 'bass', name: `Mock${i + 1}`, now: new Date(now.getTime() - i * 60000), uuid });
    const id = b.presetName.replace(/\.artipreset$/, '');
    out.push({
      id, presetBytes: b.presetBytes, poolFolder: b.poolFolder,
      samples: [...b.samples].map(([name, bytes]) => ({ name, bytes })),
      manifest: {
        title: b.title, stem: b.stem, part: b.part, f0: b.f0, T0: b.T0, count: b.count, noteName: b.noteName,
        totalBytes: b.totalBytes, createdAt: b.createdAt, source: { name: `${st} starter`, seconds: b.seconds || 0 },
        installedAt: null, loadedAt: null, lastResult: null,
      },
    });
  }
  return out;
}
