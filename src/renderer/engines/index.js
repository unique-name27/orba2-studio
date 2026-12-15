import earconsEngine from './earcons.js';
import notesEngine from './notes.js';
import libraryEngine from './library.js';
import mixEngine from './mix.js';
import looperEngine from './looper.js';
import captureEngine from './capture.js';
import scenesEngine from './scenes.js';
import addsoundEngine from './addsound.js';
import bridgeEngine from './bridge.js';
// --- history --- the Note history additions (piano roll and cuts, one loop pass, the sound recorder)
import historyEngine from './history.js';
// --- end history ---

// Engines: non-UI features. Each default-exports { id, install(ctx) } and may define actions.
// install() returns the engine's public API, available as ctx.engines[id]. Installed in this order.
export const ENGINES = [earconsEngine, notesEngine, libraryEngine, mixEngine, looperEngine, captureEngine, scenesEngine, addsoundEngine,
  historyEngine,   // --- history --- after capture and looper (it uses both), before bridge
  bridgeEngine];

