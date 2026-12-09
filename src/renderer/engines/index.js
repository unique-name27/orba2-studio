import earconsEngine from './earcons.js';
import notesEngine from './notes.js';
import libraryEngine from './library.js';
import mixEngine from './mix.js';
import looperEngine from './looper.js';
import captureEngine from './capture.js';
import scenesEngine from './scenes.js';
import addsoundEngine from './addsound.js';
import bridgeEngine from './bridge.js';
// --- feature engines (merged 2026-12-08) ---
import historyEngine from './history.js';     // --- history --- piano roll and cuts, one loop pass, the sound recorder
import setlistEngine from './setlist.js';     // --- scenes --- the set list
import gesturesEngine from './gestures.js';   // --- scenes --- hands-free gestures
import songsEngine from './songs.js';         // --- songs ---
import practiceEngine from './practice.js';   // --- practice ---
import padsEngine from './pads.js';           // --- pads --- the PC pad player
import drumkitEngine from './drumkit.js';     // --- drumkit ---
// --- end feature engines ---

// Engines: non-UI features. Each default-exports { id, install(ctx) } and may define actions.
// install() returns the engine's public API, available as ctx.engines[id]. Installed in this order.
// The feature engines come after the ones they use (capture, looper, scenes, addsound) and before the bridge, so the
// Looper Remote, the pipe and the CLI can run their actions.
export const ENGINES = [earconsEngine, notesEngine, libraryEngine, mixEngine, looperEngine, captureEngine, scenesEngine, addsoundEngine,
  historyEngine, setlistEngine, gesturesEngine, songsEngine, practiceEngine, padsEngine, drumkitEngine,
  bridgeEngine];
